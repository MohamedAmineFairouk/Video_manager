package com.local.ar44.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import java.util.function.LongConsumer;

/**
 * Accès à un compte Google Drive par son API web, limité aux fichiers créés par l'application (portée
 * drive.file). Un objet par compte, créé par {@link GoogleDrives}.
 *
 * Dossier « cloud » (à côté du jar) : client_secret*.json, le fichier d'identification téléchargé par
 * l'utilisateur depuis Google Cloud (commun à tous les comptes) ; google_token.json (puis google_token_2.json…),
 * l'autorisation obtenue à la connexion ; google_compte_N.txt, l'adresse du compte, gardée après déconnexion.
 */
public class GoogleDriveService {

    private static final Logger log = LoggerFactory.getLogger(GoogleDriveService.class);
    private static final String SCOPE = "https://www.googleapis.com/auth/drive.file";
    private static final int CHUNK = 8 * 1024 * 1024; // multiple de 256 Ko, exigé par Google
    private static final int MAX_ATTEMPTS = 6;

    /** Google a répondu une erreur (réessayer n'y changerait rien). */
    public static class DriveException extends IOException {
        final int status;
        DriveException(int status, String message) { super(message); this.status = status; }
    }

    /** Google est injoignable : l'opération pourra reprendre plus tard. */
    public static class OfflineException extends IOException {
        OfflineException(String message, Throwable cause) { super(message, cause); }
    }

    /** Google a oublié cet envoi (session expirée) : il faut le recommencer. */
    public static class SessionExpired extends IOException {
        SessionExpired() { super("Google a oublié l'envoi commencé"); }
    }

    public record Uploaded(String id, String md5, long size) {}
    public record Account(String email, long used, long limit) {
        /** Part occupée, de 0 à 1 : sert à choisir le compte le moins chargé. */
        public double load() { return limit <= 0 ? 0 : (double) used / limit; }

        public long free() { return limit <= 0 ? Long.MAX_VALUE : Math.max(0, limit - used); }
    }
    private record Client(String id, String secret) {}
    record PendingAuth(String state, String verifier, String redirect, long createdAt) {}

    private final int slot;
    private final String tokenFile;
    private final TransferMeter meter;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(20)).build();
    private final ObjectMapper json;
    private final Path dir;
    private final String folderName;
    private final String apiBase;
    private final String authUrl;
    private final String tokenUrl;
    private final long retryDelayMs;

    private volatile String accessToken;
    private volatile long accessExpiresAt;
    private volatile String folderId;

    GoogleDriveService(int slot, TransferMeter meter, ObjectMapper json, String dir, String folderName,
                       String apiBase, String authUrl, String tokenUrl, long retryDelayMs) {
        this.slot = slot;
        this.tokenFile = slot == 1 ? "google_token.json" : "google_token_" + slot + ".json";
        this.meter = meter;
        this.json = json;
        this.dir = Paths.get(dir).toAbsolutePath().normalize();
        this.folderName = folderName;
        this.apiBase = apiBase;
        this.authUrl = authUrl;
        this.tokenUrl = tokenUrl;
        this.retryDelayMs = retryDelayMs;
    }

    public Path dir() { return dir; }

    public int slot() { return slot; }

    private Path emailFile() { return dir.resolve("google_compte_" + slot + ".txt"); }

    /** Adresse du compte, même déconnecté ; null si elle n'a jamais été lue. */
    public String email() {
        try {
            return Files.isRegularFile(emailFile()) ? Files.readString(emailFile()).trim() : null;
        } catch (IOException e) {
            return null;
        }
    }

    private void rememberEmail(String email) {
        if (email.isEmpty() || email.equals(email())) return;
        try {
            Files.writeString(emailFile(), email);
        } catch (IOException e) {
            log.warn("[CLOUD] Adresse du compte {} non notée : {}", slot, e.getMessage());
        }
    }

    public String label() {
        String email = email();
        return email == null ? "Google Drive " + slot : email;
    }

    // ------------------------------------------------------------------ connexion

    public boolean hasClient() { return findClientFile() != null; }

    public boolean isConnected() { return Files.isRegularFile(dir.resolve(tokenFile)); }

    private Path findClientFile() {
        if (!Files.isDirectory(dir)) return null;
        try (DirectoryStream<Path> s = Files.newDirectoryStream(dir, "client_secret*.json")) {
            Iterator<Path> it = s.iterator();
            return it.hasNext() ? it.next() : null;
        } catch (IOException e) {
            return null;
        }
    }

    private Client client() throws IOException {
        Path file = findClientFile();
        if (file == null) throw new IOException("fichier client_secret….json absent du dossier " + dir);
        JsonNode node = json.readTree(Files.readAllBytes(file)).path("installed");
        String id = node.path("client_id").asText("");
        if (id.isEmpty()) throw new IOException("le fichier client_secret doit venir d'un identifiant de type « Application de bureau »");
        return new Client(id, node.path("client_secret").asText(""));
    }

    /** Adresse de la page d'autorisation Google à ouvrir dans le navigateur. */
    String authPage(PendingAuth p) throws IOException {
        Client client = client();
        try {
            byte[] challenge = MessageDigest.getInstance("SHA-256").digest(p.verifier().getBytes(StandardCharsets.US_ASCII));
            return authUrl + "?" + form(Map.of(
                    "client_id", client.id(), "redirect_uri", p.redirect(), "response_type", "code", "scope", SCOPE,
                    "access_type", "offline", "prompt", "select_account consent", "state", p.state(),
                    "code_challenge", b64(challenge), "code_challenge_method", "S256"));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static PendingAuth newAuth(int port) {
        return new PendingAuth(random(), random(), "http://127.0.0.1:" + port + "/api/cloud/oauth/callback", System.currentTimeMillis());
    }

    /** Échange le code reçu de Google contre un accès durable. */
    JsonNode exchange(PendingAuth p, String code) throws IOException {
        Client client = client();
        JsonNode token = tokenRequest(Map.of("grant_type", "authorization_code", "code", code, "client_id", client.id(),
                "client_secret", client.secret(), "redirect_uri", p.redirect(), "code_verifier", p.verifier()));
        String refresh = token.path("refresh_token").asText("");
        if (refresh.isEmpty()) throw new IOException("Google n'a pas donné d'accès durable");
        if (!Arrays.asList(token.path("scope").asText("").split(" ")).contains(SCOPE)) {
            throw new IOException("l'accès à Drive n'a pas été coché sur la page Google");
        }
        return token;
    }

    /** Adresse du compte qui vient d'autoriser l'application. */
    String emailOf(JsonNode token) throws IOException {
        HttpResponse<byte[]> r = send(HttpRequest.newBuilder(URI.create(apiBase + "/drive/v3/about?fields=user(emailAddress)"))
                .timeout(Duration.ofSeconds(60)).header("Authorization", "Bearer " + token.path("access_token").asText()).build());
        if (r.statusCode() != 200) throw error(r.statusCode(), r.body());
        return json.readTree(r.body()).path("user").path("emailAddress").asText("");
    }

    synchronized void adopt(JsonNode token, String email) throws IOException {
        Files.createDirectories(dir);
        Path tmp = dir.resolve(tokenFile + ".tmp");
        Files.write(tmp, json.writeValueAsBytes(Map.of("refresh_token", token.path("refresh_token").asText())));
        Files.move(tmp, dir.resolve(tokenFile), StandardCopyOption.REPLACE_EXISTING);
        rememberEmail(email);
        folderId = null;
        useToken(token);
    }

    /** Oublie l'autorisation sur ce PC (les fichiers du cloud ne sont pas touchés). */
    public synchronized void disconnect() throws IOException {
        Files.deleteIfExists(dir.resolve(tokenFile));
        accessToken = null;
        folderId = null;
    }

    private void useToken(JsonNode token) {
        accessToken = token.path("access_token").asText();
        accessExpiresAt = System.currentTimeMillis() + (token.path("expires_in").asLong(3600) - 120) * 1000;
    }

    private synchronized String token(boolean renew) throws IOException {
        if (!renew && accessToken != null && System.currentTimeMillis() < accessExpiresAt) return accessToken;
        if (!isConnected()) throw new DriveException(401, "le compte " + label() + " n'est pas connecté");
        String refresh = json.readTree(Files.readAllBytes(dir.resolve(tokenFile))).path("refresh_token").asText();
        Client client = client();
        useToken(tokenRequest(Map.of("grant_type", "refresh_token", "refresh_token", refresh,
                "client_id", client.id(), "client_secret", client.secret())));
        return accessToken;
    }

    private JsonNode tokenRequest(Map<String, String> params) throws IOException {
        IOException last = null;
        for (int attempt = 1; attempt <= 3; attempt++) {
            try {
                HttpResponse<byte[]> r = send(HttpRequest.newBuilder(URI.create(tokenUrl)).timeout(Duration.ofSeconds(60))
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .POST(HttpRequest.BodyPublishers.ofString(form(params))).build());
                if (r.statusCode() == 200) return json.readTree(r.body());
                if (r.statusCode() < 500) {
                    String error = json.readTree(r.body()).path("error").asText("");
                    throw new DriveException(401, error.equals("invalid_grant")
                            ? "l'autorisation Google a expiré : reconnecte Google Drive"
                            : "connexion refusée par Google (" + error + ")");
                }
                last = new IOException("Google est indisponible (" + r.statusCode() + ")");
            } catch (DriveException e) {
                throw e;
            } catch (IOException e) {
                last = e;
            }
            pause(attempt);
        }
        throw offline(last);
    }

    // ------------------------------------------------------------------ requêtes

    /** Le délai couvre toute la réponse, contenu compris : une connexion figée ne bloque pas la tâche. */
    private HttpResponse<byte[]> send(HttpRequest request) throws IOException {
        return send(request, HttpResponse.BodyHandlers.ofByteArray());
    }

    private HttpResponse<byte[]> send(HttpRequest request, HttpResponse.BodyHandler<byte[]> handler) throws IOException {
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

    private HttpRequest.Builder request(String url, boolean renew) throws IOException {
        return HttpRequest.newBuilder(URI.create(url)).header("Authorization", "Bearer " + token(renew));
    }

    /** Requête courte, réessayée si Google est momentanément indisponible ou demande de ralentir. */
    private HttpResponse<byte[]> call(String method, String url, Object body, Map<String, String> headers) throws IOException {
        return call(method, url, body, headers, Duration.ofSeconds(60), HttpResponse.BodyHandlers.ofByteArray());
    }

    private HttpResponse<byte[]> call(String method, String url, Object body, Map<String, String> headers, Duration timeout,
                                      HttpResponse.BodyHandler<byte[]> handler) throws IOException {
        byte[] payload = body == null ? null : json.writeValueAsBytes(body);
        IOException last = null;
        boolean renew = false;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
                HttpRequest.Builder b = request(url, renew).timeout(timeout);
                if (payload != null) b.header("Content-Type", "application/json; charset=UTF-8");
                headers.forEach(b::header);
                b.method(method, payload == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofByteArray(payload));
                HttpResponse<byte[]> r = send(b.build(), handler);
                if (r.statusCode() < 300) return r;
                if (r.statusCode() == 401 && !renew) { renew = true; continue; }
                last = error(r.statusCode(), r.body());
                if (!retryable(r.statusCode(), r.body())) throw last;
            } catch (DriveException e) {
                if (e != last || !retryable(e.status, null)) throw e;
            } catch (IOException e) {
                last = e;
            }
            pause(attempt);
        }
        throw offline(last);
    }

    private boolean retryable(int status, byte[] body) {
        if (status == 429 || status >= 500) return true;
        return status == 403 && body != null && new String(body, StandardCharsets.UTF_8).matches("(?s).*(rateLimitExceeded|userRateLimitExceeded).*");
    }

    private DriveException error(int status, byte[] body) {
        String text = body == null ? "" : new String(body, StandardCharsets.UTF_8);
        if (text.contains("storageQuotaExceeded")) return new DriveException(status, "Google Drive est plein");
        if (status == 404) return new DriveException(status, "fichier introuvable dans Google Drive");
        if (status == 401) return new DriveException(status, "l'autorisation Google a expiré : reconnecte Google Drive");
        if (text.contains("accessNotConfigured") || text.contains("SERVICE_DISABLED")) {
            return new DriveException(status, "l'API Google Drive n'est pas activée dans ton projet Google Cloud");
        }
        String message = "";
        try { message = json.readTree(text).path("error").path("message").asText(""); } catch (Exception ignored) { /* réponse non JSON */ }
        return new DriveException(status, "Google Drive a répondu " + status + (message.isEmpty() ? "" : " : " + message));
    }

    private static IOException offline(IOException cause) {
        if (cause instanceof DriveException) return new OfflineException(cause.getMessage(), cause); // panne ou trop de demandes
        return new OfflineException("Google Drive injoignable (connexion Internet ?)", cause);
    }

    private void pause(int attempt) throws IOException {
        try {
            Thread.sleep(retryDelayMs * (1L << Math.min(attempt - 1, 5)));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("interrompu");
        }
    }

    // ------------------------------------------------------------------ fichiers

    public Account account() throws IOException {
        JsonNode n = json.readTree(call("GET", apiBase + "/drive/v3/about?fields=user(emailAddress),storageQuota", null, Map.of()).body());
        JsonNode q = n.path("storageQuota");
        String email = n.path("user").path("emailAddress").asText("");
        rememberEmail(email);
        return new Account(email, q.path("usage").asLong(), q.path("limit").asLong());
    }

    private String folder() throws IOException {
        String id = folderId;
        if (id != null) return id;
        String q = "name = '" + folderName.replace("\\", "\\\\").replace("'", "\\'") + "' and mimeType = 'application/vnd.google-apps.folder' and trashed = false";
        JsonNode found = json.readTree(call("GET", apiBase + "/drive/v3/files?" + form(Map.of("q", q, "fields", "files(id)")), null, Map.of()).body()).path("files");
        id = found.isEmpty()
                ? json.readTree(call("POST", apiBase + "/drive/v3/files?fields=id",
                    Map.of("name", folderName, "mimeType", "application/vnd.google-apps.folder"), Map.of()).body()).path("id").asText()
                : found.get(0).path("id").asText();
        folderId = id;
        return id;
    }

    /**
     * Envoie un flux de taille connue en plusieurs morceaux. Après une coupure, on demande à Google où il en
     * est et on repart de là. Le nom est aléatoire ; seul l'id de la fiche est noté, dans une propriété privée.
     * resume : adresse d'un envoi commencé plus tôt avec exactement le même contenu, ou null. onSession reçoit
     * l'adresse d'un nouvel envoi. Un progress qui lève une exception arrête l'envoi, qui reste reprenable.
     */
    public Uploaded upload(InputStream data, long total, Long videoId, LongConsumer progress,
                           String resume, Consumer<String> onSession) throws IOException {
        if (resume != null) {
            Progress p = progressOf(resume, total);
            // Relu et rechiffré sans être envoyé : les empreintes portent sur tout le fichier.
            byte[] buffer = new byte[1024 * 1024];
            for (long left = p.received(); left > 0; ) {
                int n = data.read(buffer, 0, (int) Math.min(buffer.length, left));
                if (n < 0) throw new IOException("envoi incomplet");
                left -= n;
                if (left == 0 || (left / buffer.length) % 32 == 0) progress.accept(p.received());
            }
            return p.finished() != null ? p.finished() : send(data, resume, p.received(), total, progress);
        }
        Map<String, Object> meta = Map.of("name", UUID.randomUUID() + ".bin", "parents", List.of(folder()),
                "appProperties", Map.of("ar44Id", String.valueOf(videoId)));
        String session = call("POST", apiBase + "/upload/drive/v3/files?uploadType=resumable&fields=id,md5Checksum,size", meta,
                Map.of("X-Upload-Content-Type", "application/octet-stream", "X-Upload-Content-Length", String.valueOf(total)))
                .headers().firstValue("Location").orElseThrow(() -> new IOException("Google n'a pas ouvert l'envoi"));
        onSession.accept(session);
        return send(data, session, 0, total, progress);
    }

    private Uploaded send(InputStream data, String session, long start, long total, LongConsumer progress) throws IOException {
        while (true) {
            byte[] chunk = data.readNBytes((int) Math.min(CHUNK, total - start));
            if (chunk.length == 0) throw new IOException("envoi incomplet");
            int sent = 0;       // partie de ce morceau déjà reçue par Google
            int failures = 0;
            boolean ask = false; // après une erreur : demander où en est Google avant de renvoyer
            while (sent < chunk.length) {
                HttpResponse<byte[]> r = null;
                IOException problem = null;
                int already = sent;
                long took = 0;
                try {
                    HttpRequest.Builder b = request(session, false);
                    if (ask) {
                        b.timeout(Duration.ofSeconds(60)).header("Content-Range", "bytes */" + total).PUT(HttpRequest.BodyPublishers.noBody());
                    } else {
                        long from = start + sent;
                        b.timeout(Duration.ofMinutes(20))
                                .header("Content-Range", "bytes " + from + "-" + (start + chunk.length - 1) + "/" + total)
                                .PUT(HttpRequest.BodyPublishers.fromPublisher(
                                        HttpRequest.BodyPublishers.ofInputStream(() -> meter.uploading(chunk, already)), chunk.length - already));
                    }
                    long t0 = System.nanoTime();
                    r = send(b.build());
                    took = (System.nanoTime() - t0) / 1_000_000;
                } catch (DriveException e) {
                    throw e;
                } catch (IOException e) {
                    problem = e;
                }
                if (r != null && (r.statusCode() == 404 || r.statusCode() == 410)) throw new SessionExpired();
                if (r != null && (r.statusCode() == 200 || r.statusCode() == 201)) {
                    if (!ask) meter.chunk(true, slot, chunk.length - already, took);
                    progress.accept(total);
                    return uploaded(r);
                }
                if (r != null && r.statusCode() == 308) {
                    long received = received(r);
                    if (received < start || received > start + chunk.length) throw new IOException("reprise de l'envoi impossible");
                    int now = (int) (received - start);
                    if (now > sent) {
                        failures = 0;
                        if (!ask) meter.chunk(true, slot, now - sent, took);
                    }
                    else if (!ask && ++failures >= MAX_ATTEMPTS) throw new IOException("l'envoi n'avance plus");
                    sent = now;
                    ask = false;
                    progress.accept(received);
                    continue;
                }
                if (r != null) {
                    problem = error(r.statusCode(), r.body());
                    if (r.statusCode() == 401) token(true);
                    else if (!retryable(r.statusCode(), r.body())) throw problem;
                }
                if (++failures >= MAX_ATTEMPTS) throw offline(problem);
                ask = true;
                pause(failures);
            }
            start += chunk.length;
            if (start >= total) throw new IOException("Google n'a pas confirmé la fin de l'envoi");
        }
    }

    private Uploaded uploaded(HttpResponse<byte[]> r) throws IOException {
        JsonNode n = json.readTree(r.body());
        return new Uploaded(n.path("id").asText(), n.path("md5Checksum").asText(), n.path("size").asLong(-1));
    }

    /** Où en est un envoi commencé plus tôt : octets reçus, et le fichier s'il était en fait terminé. */
    private record Progress(long received, Uploaded finished) {}

    private Progress progressOf(String session, long total) throws IOException {
        IOException last = null;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
                HttpResponse<byte[]> r = send(request(session, false).timeout(Duration.ofSeconds(60))
                        .header("Content-Range", "bytes */" + total).PUT(HttpRequest.BodyPublishers.noBody()).build());
                int status = r.statusCode();
                if (status == 200 || status == 201) return new Progress(total, uploaded(r));
                if (status == 308) return new Progress(received(r), null);
                if (status == 404 || status == 410) throw new SessionExpired();
                last = error(status, r.body());
                if (status == 401 && attempt == 1) token(true);
                else if (!retryable(status, r.body())) throw last;
            } catch (DriveException | SessionExpired e) {
                throw e;
            } catch (IOException e) {
                last = e;
            }
            pause(attempt);
        }
        throw offline(last);
    }

    /** « Range: bytes=0-N » : N est le dernier octet reçu. */
    private static long received(HttpResponse<byte[]> r) {
        return r.headers().firstValue("Range").map(v -> Long.parseLong(v.substring(v.indexOf('-') + 1).trim()) + 1).orElse(0L);
    }

    /** Contenu d'un fichier, lu par morceaux ; un morceau coupé est redemandé. */
    public InputStream download(String id, long total) {
        return new InputStream() {
            private byte[] chunk = new byte[0];
            private int at;
            private long next; // début du prochain morceau

            private void fetch() throws IOException {
                long end = Math.min(total, next + CHUNK) - 1;
                long t0 = System.nanoTime();
                chunk = call("GET", apiBase + "/drive/v3/files/" + id + "?alt=media", null, Map.of("Range", "bytes=" + next + "-" + end),
                        Duration.ofMinutes(20), meter.downloading()).body();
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
                    fetch();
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

    /** Le fichier est toujours dans Drive, hors corbeille et avec la bonne taille. */
    public boolean exists(String id, long size) throws IOException {
        try {
            JsonNode n = json.readTree(call("GET", apiBase + "/drive/v3/files/" + id + "?fields=size,trashed", null, Map.of()).body());
            return !n.path("trashed").asBoolean() && n.path("size").asLong(-1) == size;
        } catch (DriveException e) {
            if (e.status == 404) return false;
            throw e;
        }
    }

    /** Suppression définitive. Un fichier déjà disparu de Drive n'est pas une erreur. */
    public void delete(String id) throws IOException {
        try {
            call("DELETE", apiBase + "/drive/v3/files/" + id, null, Map.of());
        } catch (DriveException e) {
            if (e.status != 404) throw e;
        }
    }

    /** Corbeille de Google Drive (récupérable 30 jours), sans bloquer l'appelant. */
    public void trashInBackground(String id) {
        Thread t = new Thread(() -> {
            try {
                call("PATCH", apiBase + "/drive/v3/files/" + id, Map.of("trashed", true), Map.of());
            } catch (IOException e) {
                log.warn("[CLOUD] {} non mis à la corbeille de Google Drive : {}", id, e.getMessage());
            }
        }, "cloud-trash");
        t.setDaemon(true);
        t.start();
    }

    // ------------------------------------------------------------------ outils

    private static String form(Map<String, String> params) {
        StringBuilder sb = new StringBuilder();
        params.forEach((k, v) -> sb.append(sb.isEmpty() ? "" : "&").append(URLEncoder.encode(k, StandardCharsets.UTF_8))
                .append('=').append(URLEncoder.encode(v, StandardCharsets.UTF_8)));
        return sb.toString();
    }

    private static String random() {
        byte[] b = new byte[32];
        new SecureRandom().nextBytes(b);
        return b64(b);
    }

    private static String b64(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
}
