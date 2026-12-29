package com.local.ar44.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.InputStream;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.Duration;
import java.util.concurrent.*;
import java.util.function.Consumer;
import java.util.function.LongConsumer;

/** Un compte de stockage dans le cloud, reconnu par son numéro. Créé par {@link CloudAccounts}. */
public abstract class CloudAccount {

    private static final Logger log = LoggerFactory.getLogger(CloudAccount.class);
    static final int CHUNK = 8 * 1024 * 1024; // multiple de 256 Ko, exigé par Google
    static final int MAX_ATTEMPTS = 6;

    /** Le service a répondu une erreur (réessayer n'y changerait rien). 401 : accès à refaire. */
    public static class ServiceException extends IOException {
        final int status;
        ServiceException(int status, String message) { super(message); this.status = status; }
    }

    /** Le service est injoignable : l'opération pourra reprendre plus tard. */
    public static class OfflineException extends IOException {
        OfflineException(String message, Throwable cause) { super(message, cause); }
    }

    /** Le service a oublié cet envoi (session expirée) : il faut le recommencer. */
    public static class SessionExpired extends IOException {
        SessionExpired() { super("le cloud a oublié l'envoi commencé"); }
    }

    /** md5 : empreinte du fichier entier calculée par le service ; null s'il a déjà contrôlé chaque morceau reçu. */
    public record Uploaded(String id, String md5, long size) {}

    public record Usage(long used, long limit) {
        /** Part occupée, de 0 à 1 : sert à choisir le compte le moins chargé. */
        public double load() { return limit <= 0 ? 0 : (double) used / limit; }

        public long free() { return limit <= 0 ? Long.MAX_VALUE : Math.max(0, limit - used); }
    }

    final int slot;
    final TransferMeter meter;
    final Path dir;
    private final long retryDelayMs;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(20)).build();

    CloudAccount(int slot, TransferMeter meter, String dir, long retryDelayMs) {
        this.slot = slot;
        this.meter = meter;
        this.dir = Paths.get(dir).toAbsolutePath().normalize();
        this.retryDelayMs = retryDelayMs;
    }

    public int slot() { return slot; }

    /** « google » ou « s3 ». */
    public abstract String kind();

    public abstract boolean isConnected();

    /** Nom à montrer, connu même déconnecté. */
    public abstract String label();

    /** Oublie l'accès sur ce PC (les fichiers du cloud ne sont pas touchés). */
    public abstract void disconnect() throws IOException;

    /** Place prise et place totale ; échoue si le compte est injoignable ou refuse l'accès. */
    public abstract Usage usage() throws IOException;

    /**
     * Envoie un flux de taille connue, sous un nom aléatoire. resume : repère d'un envoi commencé plus tôt avec
     * exactement le même contenu, ou null. onSession reçoit le repère d'un nouvel envoi. Un progress qui lève une
     * exception arrête l'envoi, qui reste reprenable.
     */
    public abstract Uploaded upload(InputStream data, long total, Long videoId, LongConsumer progress,
                                    String resume, Consumer<String> onSession) throws IOException;

    /** Envoi commencé qui ne sera pas repris : libère la place des morceaux déjà reçus. */
    void abandon(String session) throws IOException {}

    /** Le fichier est toujours là, avec la bonne taille. */
    public abstract boolean exists(String id, long size) throws IOException;

    /** Suppression définitive. Un fichier déjà disparu n'est pas une erreur. */
    public abstract void delete(String id) throws IOException;

    /** Suppression d'une vidéo dans l'application : par la corbeille si le service en a une. */
    abstract void trash(String id) throws IOException;

    /** Octets from à to compris. */
    abstract byte[] fetch(String id, long from, long to) throws IOException;

    public void trashInBackground(String id) {
        inBackground("suppression de " + id, () -> trash(id));
    }

    void abandonInBackground(String session) {
        inBackground("abandon d'un envoi commencé", () -> abandon(session));
    }

    private interface Task { void run() throws IOException; }

    private void inBackground(String what, Task task) {
        Thread t = new Thread(() -> {
            try {
                task.run();
            } catch (IOException | RuntimeException e) {
                log.warn("[CLOUD] {} ({}) impossible : {}", what, label(), e.getMessage());
            }
        }, "cloud-trash");
        t.setDaemon(true);
        t.start();
    }

    /** Contenu d'un fichier, lu par morceaux ; un morceau coupé est redemandé. */
    public InputStream download(String id, long total) {
        return new InputStream() {
            private byte[] chunk = new byte[0];
            private int at;
            private long next; // début du prochain morceau

            private void more() throws IOException {
                long end = Math.min(total, next + CHUNK) - 1;
                long t0 = System.nanoTime();
                chunk = fetch(id, next, end);
                meter.chunk(false, slot, chunk.length, (System.nanoTime() - t0) / 1_000_000);
                if (chunk.length != end - next + 1) throw new IOException("fichier du cloud incomplet");
                next = end + 1;
                at = 0;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                if (len == 0) return 0;
                if (at == chunk.length) {
                    if (next >= total) return -1;
                    more();
                }
                int n = Math.min(len, chunk.length - at);
                System.arraycopy(chunk, at, b, off, n);
                at += n;
                return n;
            }

            @Override
            public int read() throws IOException {
                byte[] one = new byte[1];
                return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
            }
        };
    }

    /** Le délai couvre toute la réponse, contenu compris : une connexion figée ne bloque pas la tâche. */
    HttpResponse<byte[]> send(HttpRequest request, HttpResponse.BodyHandler<byte[]> handler) throws IOException {
        CompletableFuture<HttpResponse<byte[]>> f = http.sendAsync(request, handler);
        try {
            return f.get(request.timeout().orElse(Duration.ofSeconds(60)).toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            f.cancel(true);
            Thread.currentThread().interrupt();
            throw new IOException("interrompu");
        } catch (TimeoutException e) {
            f.cancel(true);
            throw new IOException("délai dépassé", e);
        } catch (ExecutionException e) {
            throw new IOException(e.getCause());
        }
    }

    void pause(int attempt) throws IOException {
        try {
            Thread.sleep(retryDelayMs * (1L << Math.min(attempt - 1, 5)));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("interrompu");
        }
    }
}
