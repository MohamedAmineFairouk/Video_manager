package com.local.ar44.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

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
import java.util.function.LongConsumer;

/**
 * Accès à Google Drive par son API web, limité aux fichiers créés par l'application (portée drive.file).
 *
 * Dossier « cloud » (à côté du jar) : client_secret*.json, le fichier d'identification téléchargé par
 * l'utilisateur depuis Google Cloud ; google_token.json, l'autorisation obtenue à la connexion.
 */
@Service
public class GoogleDriveService {

    private static final Logger log = LoggerFactory.getLogger(GoogleDriveService.class);
    private static final String SCOPE = "https://www.googleapis.com/auth/drive.file";
    private static final String TOKEN_FILE = "google_token.json";
    private static final int CHUNK = 8 * 1024 * 1024; // multiple de 256 Ko, exigé par Google
    private static final int MAX_ATTEMPTS = 6;

    /** Google a répondu une erreur (réessayer n'y changerait rien). */
    public static class DriveException extends IOException {
        final int status;
        DriveException(int status, String message) { super(message); this.status = status; }
    }

    public record Uploaded(String id, String md5, long size) {}
    public record Account(String email, long used, long limit) {
        public long free() { return limit <= 0 ? Long.MAX_VALUE : Math.max(0, limit - used); }
    }
    private record Client(String id, String secret) {}
    private record PendingAuth(String state, String verifier, String redirect, long createdAt) {}

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(20)).build();
    private final ObjectMapper json;
    private final Path dir;
    private final String folderName;
    private final String apiBase;
    private final String authUrl;
    private final String tokenUrl;
    private final long retryDelayMs;

    private volatile PendingAuth pending;
    private volatile String accessToken;
    private volatile long accessExpiresAt;
    private volatile String folderId;

    public GoogleDriveService(ObjectMapper json,
                              @Value("${app.cloud.dir}") String dir,
                              @Value("${app.cloud.folder}") String folderName,
                              @Value("${app.cloud.google.api:https://www.googleapis.com}") String apiBase,
                              @Value("${app.cloud.google.auth:https://accounts.google.com/o/oauth2/v2/auth}") String authUrl,
                              @Value("${app.cloud.google.token:https://oauth2.googleapis.com/token}") String tokenUrl,
                              @Value("${app.cloud.retry-delay-ms:1500}") long retryDelayMs) {
        this.json = json;
        this.dir = Paths.get(dir).toAbsolutePath().normalize();
        this.folderName = folderName;
        this.apiBase = apiBase;
        this.authUrl = authUrl;
        this.tokenUrl = tokenUrl;
        this.retryDelayMs = retryDelayMs;
    }

    public Path dir() { return dir; }

    // ------------------------------------------------------------------ connexion

    public boolean hasClient() { return findClientFile() != null; }

    public boolean isConnected() { return Files.isRegularFile(dir.resolve(TOKEN_FILE)); }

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
    public String startAuth(int port) throws IOException {
        Client client = client();
        String redirect = "http://127.0.0.1:" + port + "/api/cloud/oauth/callback";
        PendingAuth p = new PendingAuth(random(), random(), redirect, System.currentTimeMillis());
        pending = p;
        try {
            byte[] challenge = MessageDigest.getInstance("SHA-256").digest(p.verifier().getBytes(StandardCharsets.US_ASCII));
            return authUrl + "?" + form(Map.of(
                    "client_id", client.id(), "redirect_uri", redirect, "response_type", "code", "scope", SCOPE,
                    "access_type", "offline", "prompt", "consent", "state", p.state(),
                    "code_challenge", b64(challenge), "code_challenge_method", "S256"));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    public synchronized void finishAuth(String state, String code) throws IOException {
        PendingAuth p = pending;
        if (p == null || state == null || !p.state().equals(state) || System.currentTimeMillis() - p.createdAt() > 15 * 60_000L) {
            throw new IOException("demande de connexion expirée : recommence depuis l'application");
        }
        pending = null;
        Client client = client();
        JsonNode token = tokenRequest(Map.of("grant_type", "authorization_code", "code", code, "client_id", client.id(),
                "client_secret", client.secret(), "redirect_uri", p.redirect(), "code_verifier", p.verifier()));
        String refresh = token.path("refresh_token").asText("");
        if (refresh.isEmpty()) throw new IOException("Google n'a pas donné d'accès durable");
        if (!Arrays.asList(token.path("scope").asText("").split(" ")).contains(SCOPE)) {
            throw new IOException("l'accès à Drive n'a pas été coché sur la page Google");
        }
        Files.createDirectories(dir);
        Path tmp = dir.resolve(TOKEN_FILE + ".tmp");
        Files.write(tmp, json.writeValueAsBytes(Map.of("refresh_token", refresh)));
        Files.move(tmp, dir.resolve(TOKEN_FILE), StandardCopyOption.REPLACE_EXISTING);
        folderId = null;
        useToken(token);
    }

    /** Oublie l'autorisation sur ce PC (les fichiers du cloud ne sont pas touchés). */
    public synchronized void disconnect() throws IOException {
        Files.deleteIfExists(dir.resolve(TOKEN_FILE));
        accessToken = null;
        folderId = null;
    }

    private void useToken(JsonNode token) {
        accessToken = token.path("access_token").asText();
        accessExpiresAt = System.currentTimeMillis() + (token.path("expires_in").asLong(3600) - 120) * 1000;
    }

    private synchronized String token(boolean renew) throws IOException {
        if (!renew && accessToken != null && System.currentTimeMillis() < accessExpiresAt) return accessToken;
        if (!isConnected()) throw new DriveException(401, "Google Drive n'est pas connecté");
        String refresh = json.readTree(Files.readAllBytes(dir.resolve(TOKEN_FILE))).path("refresh_token").asText();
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
        CompletableFuture<HttpResponse<byte[]>> f = http.sendAsync(request, HttpResponse.BodyHandlers.ofByteArray());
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
        return call(method, url, body, headers, Duration.ofSeconds(60));
    }

    private HttpResponse<byte[]> call(String method, String url, Object body, Map<String, String> headers, Duration timeout) throws IOException {
        byte[] payload = body == null ? null : json.writeValueAsBytes(body);
        IOException last = null;
        boolean renew = false;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
                HttpRequest.Builder b = request(url, renew).timeout(timeout);
                if (payload != null) b.header("Content-Type", "application/json; charset=UTF-8");
                headers.forEach(b::header);
                b.method(method, payload == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofByteArray(payload));
                HttpResponse<byte[]> r = send(b.build());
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
        if (cause instanceof DriveException) return cause;
        return new IOException("Google Drive injoignable (connexion Internet ?)", cause);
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
        return new Account(n.path("user").path("emailAddress").asText(""), q.path("usage").asLong(), q.path("limit").asLong());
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
     */
    public Uploaded upload(InputStream data, long total, Long videoId, LongConsumer progress) throws IOException {
        Map<String, Object> meta = Map.of("name", UUID.randomUUID() + ".bin", "parents", List.of(folder()),
                "appProperties", Map.of("ar44Id", String.valueOf(videoId)));
        String session = call("POST", apiBase + "/upload/drive/v3/files?uploadType=resumable&fields=id,md5Checksum,size", meta,
                Map.of("X-Upload-Content-Type", "application/octet-stream", "X-Upload-Content-Length", String.valueOf(total)))
                .headers().firstValue("Location").orElseThrow(() -> new IOException("Google n'a pas ouvert l'envoi"));

        long start = 0;
        while (true) {
            byte[] chunk = data.readNBytes((int) Math.min(CHUNK, total - start));
            if (chunk.length == 0) throw new IOException("envoi incomplet");
            int sent = 0;       // partie de ce morceau déjà reçue par Google
            int failures = 0;
            boolean ask = false; // après une erreur : demander où en est Google avant de renvoyer
            while (sent < chunk.length) {
                HttpResponse<byte[]> r = null;
                IOException problem = null;
                try {
                    HttpRequest.Builder b = request(session, false);
                    if (ask) {
                        b.timeout(Duration.ofSeconds(60)).header("Content-Range", "bytes */" + total).PUT(HttpRequest.BodyPublishers.noBody());
                    } else {
                        long from = start + sent;
                        b.timeout(Duration.ofMinutes(20))
                                .header("Content-Range", "bytes " + from + "-" + (start + chunk.length - 1) + "/" + total)
                                .PUT(HttpRequest.BodyPublishers.ofByteArray(chunk, sent, chunk.length - sent));
                    }
                    r = send(b.build());
                } catch (DriveException e) {
                    throw e;
                } catch (IOException e) {
                    problem = e;
                }
                if (r != null && (r.statusCode() == 200 || r.statusCode() == 201)) {
                    progress.accept(total);
                    JsonNode n = json.readTree(r.body());
                    return new Uploaded(n.path("id").asText(), n.path("md5Checksum").asText(), n.path("size").asLong(-1));
                }
                if (r != null && r.statusCode() == 308) {
                    // « Range: bytes=0-N » : N est le dernier octet reçu.
                    long received = r.headers().firstValue("Range").map(v -> Long.parseLong(v.substring(v.indexOf('-') + 1).trim()) + 1).orElse(0L);
                    if (received < start || received > start + chunk.length) throw new IOException("reprise de l'envoi impossible");
                    int now = (int) (received - start);
                    if (now > sent) failures = 0;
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

    /** Contenu d'un fichier, lu par morceaux ; un morceau coupé est redemandé. */
    public InputStream download(String id, long total) {
        return new InputStream() {
            private byte[] chunk = new byte[0];
            private int at;
            private long next; // début du prochain morceau

            private void fetch() throws IOException {
                long end = Math.min(total, next + CHUNK) - 1;
                chunk = call("GET", apiBase + "/drive/v3/files/" + id + "?alt=media", null, Map.of("Range", "bytes=" + next + "-" + end),
                        Duration.ofMinutes(20)).body();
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
