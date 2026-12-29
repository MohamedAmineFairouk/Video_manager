package com.local.ar44.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.web.util.HtmlUtils;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.function.Consumer;
import java.util.function.LongConsumer;
import java.util.function.LongSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Un espace de stockage S3 : AWS, Cloudflare R2, Backblaze B2, Scaleway, OVH… Requêtes signées à la main
 * (Signature Version 4), sans la bibliothèque d'Amazon.
 *
 * Dossier « cloud » : s3_compte_N.json, l'adresse et les clés ; la clé secrète en est retirée à la déconnexion.
 * S3 n'a pas de taille maximum et facture ce qu'on y met : la limite est celle choisie par l'utilisateur (0 : aucune), et la
 * place prise est calculée d'après les vidéos de l'application.
 */
public class S3Service extends CloudAccount {

    public record Config(String name, String endpoint, String region, String bucket, String accessKey, String secretKey, long limit) {
        boolean samePlace(Config o) { return endpoint.equals(o.endpoint) && bucket.equals(o.bucket); }
    }

    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'");
    private static final int MAX_PARTS = 10_000; // limite de S3
    private static final long CHECK_EVERY_MS = 60_000;
    private static final Set<String> BAD_KEY = Set.of("InvalidAccessKeyId", "SignatureDoesNotMatch", "InvalidSecurity", "ExpiredToken", "InvalidToken", "Unauthorized");

    private final ObjectMapper json;
    private final String prefix;
    private final LongSupplier used;
    private volatile Config config;
    private volatile long checkedAt; // dernière réponse correcte du service, 0 après un échec

    S3Service(int slot, TransferMeter meter, ObjectMapper json, String dir, String folderName, LongSupplier used, long retryDelayMs) {
        super(slot, meter, dir, retryDelayMs);
        this.json = json;
        this.prefix = folderName + "/";
        this.used = used;
        Path file = file();
        if (!Files.isRegularFile(file)) return;
        try {
            config = json.readValue(Files.readAllBytes(file), Config.class);
        } catch (IOException e) {
            org.slf4j.LoggerFactory.getLogger(S3Service.class).error("[CLOUD] {} illisible : {}", file, e.getClass().getSimpleName());
        }
    }

    private Path file() { return dir.resolve("s3_compte_" + slot + ".json"); }

    Config config() { return config; }

    @Override
    public String kind() { return "s3"; }

    @Override
    public boolean isConnected() {
        Config c = config;
        return c != null && c.secretKey() != null;
    }

    @Override
    public String label() {
        Config c = config;
        return c == null ? "S3 " + slot : c.name();
    }

    /** Vérifie que l'accès permet tout ce dont l'application a besoin, puis le garde. */
    synchronized void connect(Config c) throws IOException {
        check(c);
        save(c);
    }

    void save(Config c) throws IOException {
        Files.createDirectories(dir);
        Path tmp = dir.resolve(file().getFileName() + ".tmp");
        Files.write(tmp, json.writeValueAsBytes(c));
        Files.move(tmp, file(), StandardCopyOption.REPLACE_EXISTING);
        config = c;
        checkedAt = 0;
    }

    /** L'adresse et le nom restent : on sait encore où sont les vidéos. */
    @Override
    public synchronized void disconnect() throws IOException {
        Config c = config;
        if (c != null) save(new Config(c.name(), c.endpoint(), c.region(), c.bucket(), c.accessKey(), null, c.limit()));
    }

    private Config access() throws IOException {
        Config c = config;
        if (c == null || c.secretKey() == null) throw new ServiceException(401, "le compte " + label() + " n'est pas connecté");
        return c;
    }

    private void check(Config c) throws IOException {
        byte[] probe = "Test de connexion Ar44".getBytes(StandardCharsets.UTF_8);
        String key = prefix + "test-" + UUID.randomUUID();
        list(c, 1);
        call(c, 2, "PUT", key, Map.of(), probe, Map.of());
        try {
            byte[] back = call(c, 2, "GET", key, Map.of(), null, Map.of()).body();
            if (!Arrays.equals(back, probe)) throw new IOException("le fichier de test relu est différent");
        } finally {
            delete(c, 2, key);
        }
    }

    // ------------------------------------------------------------------ requêtes

    private void list(Config c, int attempts) throws IOException {
        call(c, attempts, "GET", null, Map.of("list-type", "2", "max-keys", "1", "prefix", prefix), null, Map.of());
    }

    private HttpResponse<byte[]> call(String method, String key, Map<String, String> query, byte[] body) throws IOException {
        return call(access(), MAX_ATTEMPTS, method, key, query, body, Map.of());
    }

    /** Requête réessayée si le service est momentanément indisponible ou demande de ralentir. key null : le bucket. */
    private HttpResponse<byte[]> call(Config c, int attempts, String method, String key, Map<String, String> query, byte[] body,
                                      Map<String, String> headers) throws IOException {
        boolean video = query.containsKey("partNumber"); // compté et freiné par la limite de débit
        IOException last = null;
        for (int attempt = 1; attempt <= attempts; attempt++) {
            if (attempt > 1) pause(attempt - 1);
            HttpResponse<byte[]> r;
            try {
                HttpRequest.Builder b = signed(c, method, key, query, body, headers)
                        .timeout(video || headers.containsKey("range") ? Duration.ofMinutes(20) : Duration.ofSeconds(60));
                b.method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                        : !video ? HttpRequest.BodyPublishers.ofByteArray(body)
                        : HttpRequest.BodyPublishers.fromPublisher(HttpRequest.BodyPublishers.ofInputStream(() -> meter.uploading(body, 0)), body.length));
                r = send(b.build(), headers.containsKey("range") ? meter.downloading() : HttpResponse.BodyHandlers.ofByteArray());
            } catch (IOException e) {
                last = e;
                continue;
            }
            int status = r.statusCode();
            // Fin d'envoi : S3 peut répondre 200 puis une erreur dans le contenu.
            if (status < 300 && !(method.equals("POST") && text(r).contains("<Error>"))) return r;
            if (status != 404) checkedAt = 0;
            ServiceException error = error(status, text(r));
            if (status >= 300 && status < 500 && status != 429 && status != 408 && !text(r).contains("<Code>RequestTimeout<")) throw error;
            last = error;
        }
        checkedAt = 0;
        if (last instanceof ServiceException) throw new OfflineException(last.getMessage(), last);
        throw new OfflineException(c.name() + " injoignable (connexion Internet ou adresse ?)", last);
    }

    private static HttpRequest.Builder signed(Config c, String method, String key, Map<String, String> query, byte[] body,
                                              Map<String, String> extra) {
        String now = ZonedDateTime.now(ZoneOffset.UTC).format(STAMP), day = now.substring(0, 8);
        URI base = URI.create(c.endpoint());
        String path = "/" + encode(c.bucket()) + (key == null ? "" : "/" + String.join("/", Arrays.stream(key.split("/")).map(S3Service::encode).toList()));
        StringBuilder params = new StringBuilder();
        new TreeMap<>(query).forEach((k, v) -> params.append(params.isEmpty() ? "" : "&").append(encode(k)).append('=').append(encode(v)));
        String hash = hex(digest("SHA-256", body == null ? new byte[0] : body));

        TreeMap<String, String> headers = new TreeMap<>(extra);
        headers.put("x-amz-content-sha256", hash);
        headers.put("x-amz-date", now);
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(c.endpoint() + path + (params.isEmpty() ? "" : "?" + params)));
        headers.forEach(b::header);

        headers.put("host", base.getRawAuthority()); // envoyé par HttpClient
        StringBuilder canonical = new StringBuilder(method + "\n" + path + "\n" + params + "\n");
        headers.forEach((k, v) -> canonical.append(k).append(':').append(v).append('\n'));
        String names = String.join(";", headers.keySet());
        canonical.append('\n').append(names).append('\n').append(hash);

        String scope = day + "/" + c.region() + "/s3/aws4_request";
        String toSign = "AWS4-HMAC-SHA256\n" + now + "\n" + scope + "\n" + hex(digest("SHA-256", canonical.toString().getBytes(StandardCharsets.UTF_8)));
        byte[] k = ("AWS4" + c.secretKey()).getBytes(StandardCharsets.UTF_8);
        for (String s : List.of(day, c.region(), "s3", "aws4_request", toSign)) k = hmac(k, s);
        return b.header("Authorization", "AWS4-HMAC-SHA256 Credential=" + c.accessKey() + "/" + scope + ", SignedHeaders=" + names + ", Signature=" + hex(k));
    }

    private static ServiceException error(int status, String text) {
        String code = tag(text, "Code"), message = tag(text, "Message");
        if (BAD_KEY.contains(code) || (status == 401 && code.isEmpty())) return new ServiceException(401, "clé d'accès ou clé secrète refusée par S3");
        return switch (code) {
            case "NoSuchBucket" -> new ServiceException(400, "ce bucket n'existe pas");
            case "AccessDenied" -> new ServiceException(403, "S3 refuse l'accès : la clé doit pouvoir lister, lire, écrire et supprimer dans ce bucket");
            case "RequestTimeTooSkewed" -> new ServiceException(400, "l'heure de ce PC n'est pas juste");
            case "PermanentRedirect", "AuthorizationHeaderMalformed", "IllegalLocationConstraintException" -> new ServiceException(400, "la région ou l'adresse ne correspond pas au bucket");
            case "QuotaExceeded", "XMinioStorageFull" -> new ServiceException(status, "l'espace S3 est plein");
            default -> status == 404 ? new ServiceException(404, "fichier introuvable dans S3")
                    : new ServiceException(status, "S3 a répondu " + status + (message.isEmpty() ? "" : " : " + message));
        };
    }

    // ------------------------------------------------------------------ fichiers

    @Override
    public Usage usage() throws IOException {
        Config c = access();
        if (System.currentTimeMillis() - checkedAt > CHECK_EVERY_MS) { // chaque demande peut être facturée
            list(c, MAX_ATTEMPTS);
            checkedAt = System.currentTimeMillis();
        }
        return new Usage(used.getAsLong(), c.limit());
    }

    /** Même taille pour tous les morceaux d'un fichier (exigé par R2), sans dépasser leur nombre maximum. */
    private static int partSize(long total) {
        long mb = 1024 * 1024;
        return (int) Math.max(CHUNK, (total / (MAX_PARTS - 1) + mb) / mb * mb);
    }

    /** Repère d'un envoi : « nom du fichier|numéro donné par S3 ». Chaque morceau est contrôlé par S3 à l'arrivée. */
    @Override
    public Uploaded upload(InputStream data, long total, Long videoId, LongConsumer progress,
                           String resume, Consumer<String> onSession) throws IOException {
        String key, uploadId;
        List<String> tags = new ArrayList<>();
        if (resume == null) {
            key = prefix + UUID.randomUUID() + ".bin";
            uploadId = tag(text(call("POST", key, Map.of("uploads", ""), new byte[0])), "UploadId");
            if (uploadId.isEmpty()) throw new IOException("S3 n'a pas ouvert l'envoi");
            onSession.accept(key + "|" + uploadId);
        } else {
            key = resume.substring(0, resume.indexOf('|'));
            uploadId = resume.substring(key.length() + 1);
        }

        int size = partSize(total);
        List<String> received = resume == null ? List.of() : parts(key, uploadId, size, total);
        if (received == null) { // S3 ne connaît plus cet envoi : terminé juste avant une coupure, ou oublié
            if (!exists(key, total)) throw new SessionExpired();
            data.skipNBytes(total); // relu en entier pour les empreintes
            progress.accept(total);
            return new Uploaded(key, null, total);
        }
        long done = 0;
        for (int n = 1; done < total; n++) {
            byte[] part = data.readNBytes((int) Math.min(size, total - done));
            if (part.length == 0) throw new IOException("envoi incomplet");
            byte[] md5 = digest("MD5", part);
            if (n <= received.size()) {
                // Rechiffré à l'identique ; sinon le fichier assemblé serait illisible.
                if (!received.get(n - 1).equalsIgnoreCase("\"" + hex(md5) + "\"")) throw new SessionExpired();
                tags.add(received.get(n - 1));
            } else {
                long t0 = System.nanoTime();
                HttpResponse<byte[]> r = call(access(), MAX_ATTEMPTS, "PUT", key, Map.of("partNumber", String.valueOf(n), "uploadId", uploadId),
                        part, Map.of("content-md5", Base64.getEncoder().encodeToString(md5)));
                meter.chunk(true, slot, part.length, (System.nanoTime() - t0) / 1_000_000);
                tags.add(r.headers().firstValue("ETag").orElseThrow(() -> new IOException("S3 n'a pas confirmé un morceau")));
            }
            done += part.length;
            progress.accept(done);
        }
        complete(key, uploadId, tags, total);
        return new Uploaded(key, null, exists(key, total) ? total : -1);
    }

    private void complete(String key, String uploadId, List<String> tags, long total) throws IOException {
        StringBuilder xml = new StringBuilder("<CompleteMultipartUpload xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">");
        for (int i = 0; i < tags.size(); i++) {
            xml.append("<Part><PartNumber>").append(i + 1).append("</PartNumber><ETag>").append(HtmlUtils.htmlEscape(tags.get(i))).append("</ETag></Part>");
        }
        try {
            call("POST", key, Map.of("uploadId", uploadId), xml.append("</CompleteMultipartUpload>").toString().getBytes(StandardCharsets.UTF_8));
        } catch (ServiceException e) {
            // Réponse perdue puis redemandée : l'envoi est déjà terminé.
            if (e.status != 404 || !exists(key, total)) throw e;
        }
    }

    /** Empreintes des premiers morceaux déjà reçus, sans trou ; null si l'envoi n'existe plus. */
    private List<String> parts(String key, String uploadId, int size, long total) throws IOException {
        List<String> tags = new ArrayList<>();
        String marker = "0";
        while (true) {
            String page;
            try {
                page = text(call("GET", key, Map.of("uploadId", uploadId, "part-number-marker", marker), null));
            } catch (ServiceException e) {
                if (e.status == 404) return null;
                throw e;
            }
            Matcher m = Pattern.compile("<Part>(.*?)</Part>", Pattern.DOTALL).matcher(page);
            while (m.find()) {
                long expected = Math.min(size, total - (long) tags.size() * size);
                if (!tag(m.group(1), "PartNumber").equals(String.valueOf(tags.size() + 1))
                        || !tag(m.group(1), "Size").equals(String.valueOf(expected))) return tags;
                tags.add(tag(m.group(1), "ETag"));
            }
            String next = tag(page, "NextPartNumberMarker");
            if (!tag(page, "IsTruncated").equals("true") || next.isEmpty() || next.equals(marker)) return tags;
            marker = next;
        }
    }

    /** Les morceaux d'un envoi inachevé sont facturés, sans apparaître dans le bucket. */
    @Override
    void abandon(String session) throws IOException {
        int cut = session.indexOf('|');
        try {
            call("DELETE", session.substring(0, cut), Map.of("uploadId", session.substring(cut + 1)), null);
        } catch (ServiceException e) {
            if (e.status != 404) throw e;
        }
    }

    @Override
    byte[] fetch(String id, long from, long to) throws IOException {
        return call(access(), MAX_ATTEMPTS, "GET", id, Map.of(), null, Map.of("range", "bytes=" + from + "-" + to)).body();
    }

    @Override
    public boolean exists(String id, long size) throws IOException {
        try {
            return call("HEAD", id, Map.of(), null).headers().firstValueAsLong("Content-Length").orElse(-1) == size;
        } catch (ServiceException e) {
            if (e.status == 404) return false;
            throw e;
        }
    }

    @Override
    public void delete(String id) throws IOException { delete(access(), MAX_ATTEMPTS, id); }

    /** Avec un bucket « versionné » (réglage d'origine de Backblaze), il faut viser la version, sinon elle reste et prend de la place. */
    private void delete(Config c, int attempts, String key) throws IOException {
        try {
            String version = call(c, attempts, "HEAD", key, Map.of(), null, Map.of()).headers().firstValue("x-amz-version-id").orElse("null");
            if (!version.equals("null")) {
                try {
                    call(c, attempts, "DELETE", key, Map.of("versionId", version), null, Map.of());
                    return;
                } catch (ServiceException e) {
                    if (e.status == 404) return;
                    // pas le droit de viser une version : suppression simple
                }
            }
            call(c, attempts, "DELETE", key, Map.of(), null, Map.of());
        } catch (ServiceException e) {
            if (e.status != 404) throw e;
        }
    }

    /** S3 n'a pas de corbeille. */
    @Override
    void trash(String id) throws IOException { delete(id); }

    // ------------------------------------------------------------------ outils

    private static String text(HttpResponse<byte[]> r) {
        return r.body() == null ? "" : new String(r.body(), StandardCharsets.UTF_8);
    }

    /** Contenu de la première balise de ce nom, ou "". */
    private static String tag(String xml, String name) {
        Matcher m = Pattern.compile("<" + name + ">(.*?)</" + name + ">", Pattern.DOTALL).matcher(xml);
        return m.find() ? HtmlUtils.htmlUnescape(m.group(1).trim()) : "";
    }

    private static String encode(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20").replace("*", "%2A").replace("%7E", "~");
    }

    private static String hex(byte[] b) { return HexFormat.of().formatHex(b); }

    private static byte[] digest(String algorithm, byte[] data) {
        try {
            return MessageDigest.getInstance(algorithm).digest(data);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] hmac(byte[] key, String data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
