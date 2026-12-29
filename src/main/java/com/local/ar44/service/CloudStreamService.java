package com.local.ar44.service;

import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoRepository;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.util.*;
import java.util.concurrent.*;

/**
 * Lecture d'une vidéo directement depuis un compte S3, sans l'écrire sur le PC : seuls les blocs demandés par le
 * lecteur sont téléchargés, puis déchiffrés et contrôlés. Les derniers restent en mémoire.
 */
@Service
public class CloudStreamService {

    private static final int KEPT_BLOCKS = 24; // environ 100 Mo
    private static final int AHEAD = 4;        // blocs demandés d'avance

    private static final int PARTS = 4;

    private final VideoRepository videos;
    private final CloudAccounts accounts;
    private final CloudKeyService keys;

    /** Clé : fichier du cloud et numéro du bloc (-1 : en-tête). Protégé par lui-même. */
    private final Map<String, CompletableFuture<byte[]>> blocks = new LinkedHashMap<>(16, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, CompletableFuture<byte[]>> eldest) { return size() > KEPT_BLOCKS; }
    };
    private final ExecutorService executor = pool(6);     // blocs
    private final ExecutorService partExecutor = pool(12); // morceaux de blocs et en-têtes : n'attendent rien d'autre

    private static ExecutorService pool(int threads) {
        return Executors.newFixedThreadPool(threads, r -> {
            Thread t = new Thread(r, "cloud-stream");
            t.setDaemon(true);
            return t;
        });
    }

    public CloudStreamService(VideoRepository videos, CloudAccounts accounts, CloudKeyService keys) {
        this.videos = videos;
        this.accounts = accounts;
        this.keys = keys;
    }

    /** La vidéo de ce fichier si elle peut être lue depuis son compte S3. */
    public Optional<Video> find(String fileName) {
        return videos.findFirstByFileNameAndCloudFileIdIsNotNull(fileName)
                .filter(v -> v.isInCloud() && CloudAccounts.isS3(v.cloudSlot()) && accounts.of(v).isConnected());
    }

    /**
     * Demande d'avance le début et la fin : beaucoup de MP4 ont leur index à la fin, et le lecteur a besoin des deux
     * avant de démarrer.
     */
    public void prepare(Video v) {
        block(v, 0, true);
        block(v, (v.getCloudSize() - 1) / CloudCrypto.CHUNK, true);
    }

    /** Contenu du fichier d'origine à partir de position. */
    public InputStream open(Video v, long position) {
        long size = v.getCloudSize();
        if (!headers.containsKey(v.getCloudFileId())) prepare(v);
        return new InputStream() {
            private final long first = position / CloudCrypto.CHUNK;
            private long pos = position;

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                if (len == 0) return 0;
                if (pos >= size) return -1;
                long index = pos / CloudCrypto.CHUNK;
                CompletableFuture<byte[]> wanted = block(v, index, true);
                // Pas d'avance pour le premier bloc : il doit arriver le plus vite possible.
                if (index > first) for (long i = index + 1; i <= index + AHEAD && i * CloudCrypto.CHUNK < size; i++) block(v, i, false);
                byte[] block = get(wanted);
                int at = (int) (pos % CloudCrypto.CHUNK);
                int n = Math.min(len, block.length - at);
                System.arraycopy(block, at, b, off, n);
                pos += n;
                return n;
            }

            @Override
            public int read() throws IOException {
                byte[] one = new byte[1];
                return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
            }
        };
    }

    private CompletableFuture<byte[]> block(Video v, long index, boolean urgent) {
        String key = v.getCloudFileId() + "#" + index;
        synchronized (blocks) {
            CompletableFuture<byte[]> f = blocks.get(key);
            if (f != null && !f.isCompletedExceptionally()) return f; // un échec est redemandé
            f = async(() -> load(v, index, urgent), executor);
            blocks.put(key, f);
            return f;
        }
    }

    /** Un bloc attendu tout de suite est demandé en plusieurs morceaux à la fois : plus rapide quand le serveur est loin. */
    private byte[] load(Video v, long index, boolean urgent) throws IOException {
        long size = v.getCloudSize();
        long from = CloudCrypto.blockStart(index);
        long to = Math.min(CloudCrypto.blockStart(index + 1), CloudCrypto.encryptedSize(size)) - 1;
        CompletableFuture<byte[]> header = header(v);
        int length = (int) (to - from + 1), step = urgent ? Math.max(256 * 1024, length / PARTS + 1) : length;
        List<CompletableFuture<byte[]>> parts = new ArrayList<>();
        for (long at = from; at <= to; at += step) {
            long a = at, b = Math.min(to, at + step - 1);
            parts.add(urgent ? async(() -> fetch(v, a, b), partExecutor) : CompletableFuture.completedFuture(fetch(v, a, b)));
        }
        java.nio.ByteBuffer data = java.nio.ByteBuffer.allocate(length);
        for (CompletableFuture<byte[]> p : parts) data.put(get(p));
        return CloudCrypto.decryptBlock(get(header), keys.key(), size, index, data.array());
    }

    private final Map<String, CompletableFuture<byte[]>> headers = Collections.synchronizedMap(new LinkedHashMap<>() {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, CompletableFuture<byte[]>> eldest) { return size() > 500; }
    });

    private CompletableFuture<byte[]> header(Video v) {
        return headers.compute(v.getCloudFileId(), (id, f) -> f != null && !f.isCompletedExceptionally() ? f
                : async(() -> fetch(v, 0, CloudCrypto.HEADER - 1), partExecutor));
    }

    private static CompletableFuture<byte[]> async(Callable<byte[]> task, Executor on) {
        return CompletableFuture.supplyAsync(() -> {
            try {
                return task.call();
            } catch (Exception e) {
                throw new CompletionException(e);
            }
        }, on);
    }

    private byte[] fetch(Video v, long from, long to) throws IOException {
        CloudAccount account = accounts.of(v);
        long t0 = System.nanoTime();
        byte[] data = account.fetch(v.getCloudFileId(), from, to);
        if (data.length != to - from + 1) throw new IOException("fichier du cloud incomplet");
        account.meter.chunk(false, account.slot(), data.length, (System.nanoTime() - t0) / 1_000_000);
        return data;
    }

    private static byte[] get(CompletableFuture<byte[]> f) throws IOException {
        try {
            return f.get(2, TimeUnit.MINUTES);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("interrompu");
        } catch (TimeoutException e) {
            throw new IOException("le cloud ne répond pas", e);
        } catch (ExecutionException e) {
            throw new IOException(e.getCause().getMessage(), e.getCause());
        }
    }
}
