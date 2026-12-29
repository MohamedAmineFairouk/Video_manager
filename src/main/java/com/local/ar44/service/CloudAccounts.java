package com.local.ar44.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Path;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/** Les comptes cloud : Google Drive de 1 à 5, S3 de 6 à 10. Une vidéo note le numéro du sien. */
@Service
public class CloudAccounts {

    private static final int MAX = 5; // de chaque sorte

    private final List<GoogleDriveService> google = new ArrayList<>();
    private final List<S3Service> s3 = new ArrayList<>();
    private final VideoRepository videos;

    private GoogleDriveService.PendingAuth pending; // protégé par « this »
    private Integer pendingSlot; // compte à reconnecter ; null : un compte de plus

    public CloudAccounts(ObjectMapper json, TransferMeter meter, VideoRepository videos,
                         @Value("${app.cloud.dir}") String dir,
                         @Value("${app.cloud.folder}") String folderName,
                         @Value("${app.cloud.google.api:https://www.googleapis.com}") String apiBase,
                         @Value("${app.cloud.google.auth:https://accounts.google.com/o/oauth2/v2/auth}") String authUrl,
                         @Value("${app.cloud.google.token:https://oauth2.googleapis.com/token}") String tokenUrl,
                         @Value("${app.cloud.retry-delay-ms:1500}") long retryDelayMs) {
        this.videos = videos;
        for (int i = 1; i <= MAX; i++) {
            google.add(new GoogleDriveService(i, meter, json, dir, folderName, apiBase, authUrl, tokenUrl, retryDelayMs));
            int slot = MAX + i;
            s3.add(new S3Service(slot, meter, json, dir, folderName, () -> stored(slot), retryDelayMs));
        }
    }

    public static boolean isS3(int slot) { return slot > MAX; }

    private Stream<CloudAccount> all() { return Stream.concat(google.stream(), s3.stream()); }

    public CloudAccount get(int slot) {
        return all().filter(a -> a.slot() == slot).findFirst().orElseThrow(() -> new IllegalArgumentException("Compte cloud inconnu."));
    }

    private static <T extends CloudAccount> T in(List<T> accounts, int slot) {
        return accounts.stream().filter(a -> a.slot() == slot).findFirst().orElseThrow(() -> new IllegalArgumentException("Compte cloud inconnu."));
    }

    /** Le compte où se trouve la copie de cette vidéo. */
    public CloudAccount of(Video v) { return get(v.cloudSlot()); }

    public List<CloudAccount> connected() { return all().filter(CloudAccount::isConnected).toList(); }

    /** Ceux où l'application range d'elle-même ; un S3 ne reçoit que ce que l'utilisateur y envoie. */
    public List<CloudAccount> connectedDrives() { return connected().stream().filter(a -> !isS3(a.slot())).toList(); }

    public boolean isConnected() { return all().anyMatch(CloudAccount::isConnected); }

    public Path dir() { return google.get(0).dir; }

    public boolean hasClient() { return google.get(0).hasClient(); }

    /** { nombre, octets } des vidéos de chaque compte. */
    public Map<Integer, long[]> contents() {
        Map<Integer, long[]> m = new HashMap<>();
        for (Object[] r : videos.countByCloudAccount()) {
            long[] c = m.computeIfAbsent(r[0] == null ? 1 : (Integer) r[0], k -> new long[2]);
            c[0] += (Long) r[1];
            c[1] += r[2] == null ? 0 : (Long) r[2];
        }
        return m;
    }

    /** Octets occupés par les vidéos de ce compte (le chiffrement ajoute quelques octets, comptés large). */
    private long stored(int slot) {
        long[] c = contents().getOrDefault(slot, new long[2]);
        return c[1] + c[1] / 100_000 + c[0] * 100;
    }

    /** Comptes à montrer : connectés, ou déconnectés mais contenant encore des vidéos. */
    public List<CloudAccount> known() {
        Map<Integer, long[]> contents = contents();
        return all().filter(a -> a.isConnected() || contents.containsKey(a.slot())).toList();
    }

    // ------------------------------------------------------------------ Google Drive

    public synchronized String startAuth(int port, Integer slot) throws IOException {
        if (slot != null) in(google, slot);
        GoogleDriveService.PendingAuth p = GoogleDriveService.newAuth(port);
        String page = google.get(0).authPage(p);
        pending = p;
        pendingSlot = slot;
        return page;
    }

    /** Range l'autorisation au bon numéro : les vidéos déjà envoyées doivent rester avec leur compte. */
    public synchronized GoogleDriveService finishAuth(String state, String code) throws IOException {
        GoogleDriveService.PendingAuth p = pending;
        if (p == null || !p.state().equals(state) || System.currentTimeMillis() - p.createdAt() > 15 * 60_000L) {
            throw new IOException("demande de connexion expirée : recommence depuis l'application");
        }
        pending = null;
        JsonNode token = google.get(0).exchange(p, code);
        String email = google.get(0).emailOf(token);
        GoogleDriveService same = google.stream().filter(a -> email.equals(a.email())).findFirst().orElse(null);
        Map<Integer, long[]> contents = contents();
        GoogleDriveService target;
        if (pendingSlot != null) {
            target = in(google, pendingSlot);
            if (same != null && same != target && (same.isConnected() || contents.containsKey(same.slot()))) {
                throw new IOException(email + " est déjà un autre de tes comptes");
            }
            if (same != target && target.email() != null && contents.containsKey(target.slot())) {
                throw new IOException("choisis le compte " + target.email() + " sur la page Google : c'est là que sont ses vidéos");
            }
        } else if (same != null) {
            target = same;
        } else {
            target = google.stream().filter(a -> !a.isConnected() && !contents.containsKey(a.slot())).findFirst()
                    .orElseThrow(() -> new IOException("pas plus de " + MAX + " comptes Google"));
        }
        target.adopt(token, email);
        return target;
    }

    // ------------------------------------------------------------------ S3

    /** Formulaire S3. slot null : un compte de plus ; secretKey vide : celle déjà enregistrée. */
    public record S3Form(Integer slot, String name, String endpoint, String region, String bucket, String accessKey, String secretKey, Double limitGb) {}

    public synchronized S3Service connectS3(S3Form f) throws IOException {
        String endpoint = clean(f.endpoint()), bucket = clean(f.bucket());
        if (endpoint.isEmpty()) throw new IllegalArgumentException("L'adresse S3 est vide.");
        if (!endpoint.matches("(?i)https?://.*")) endpoint = "https://" + endpoint;
        URI uri;
        try {
            uri = URI.create(endpoint);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Adresse S3 invalide.");
        }
        if (uri.getHost() == null || uri.getRawUserInfo() != null) throw new IllegalArgumentException("Adresse S3 invalide.");
        // Cloudflare montre l'adresse suivie du nom du bucket.
        String path = uri.getPath() == null ? "" : uri.getPath().replaceAll("^/+|/+$", "");
        if (bucket.isEmpty()) bucket = path;
        if (!bucket.matches("[A-Za-z0-9][A-Za-z0-9._-]{1,62}")) throw new IllegalArgumentException("Nom de bucket invalide.");
        if (!path.isEmpty() && !path.equals(bucket)) throw new IllegalArgumentException("L'adresse S3 ne doit rien contenir après le nom du serveur.");
        endpoint = (uri.getScheme() + "://" + uri.getRawAuthority()).toLowerCase(Locale.ROOT);
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        if (host.startsWith(bucket + ".")) throw new IllegalArgumentException("Enlève le nom du bucket du début de l'adresse S3.");
        String region = clean(f.region()).isEmpty() ? regionOf(host) : clean(f.region());
        if (!region.matches("[A-Za-z0-9-]+")) throw new IllegalArgumentException("Région invalide.");
        if (f.limitGb() != null && !(f.limitGb() >= 1 && f.limitGb() <= 1_000_000)) throw new IllegalArgumentException("La place maximum doit être d'au moins 1 Go, ou vide.");
        long limit = f.limitGb() == null ? 0 : (long) (f.limitGb() * 1024 * 1024 * 1024); // 0 : aucune
        String name = clean(f.name()).isEmpty() ? "S3 · " + bucket : clean(f.name());
        if (name.length() > 60) throw new IllegalArgumentException("Nom trop long.");

        S3Service.Config place = new S3Service.Config(name, endpoint, region, bucket, null, null, limit);
        Map<Integer, long[]> contents = contents();
        S3Service same = s3.stream().filter(a -> a.config() != null && a.config().samePlace(place)
                && (a.isConnected() || contents.containsKey(a.slot()))).findFirst().orElse(null);
        S3Service target;
        if (f.slot() != null) {
            target = in(s3, f.slot());
            if (same != null && same != target) throw new IllegalArgumentException("Ce bucket est déjà le compte « " + same.label() + " ».");
            if (same == null && contents.containsKey(target.slot())) {
                throw new IllegalArgumentException("Ce compte contient des vidéos : garde la même adresse et le même bucket, ou ajoute un autre compte.");
            }
        } else if (same != null) {
            if (same.isConnected()) throw new IllegalArgumentException("Ce bucket est déjà le compte « " + same.label() + " ».");
            target = same;
        } else {
            target = s3.stream().filter(a -> !a.isConnected() && !contents.containsKey(a.slot())).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("Pas plus de " + MAX + " comptes S3."));
        }
        S3Service.Config old = target.config();
        String accessKey = clean(f.accessKey()), secret = clean(f.secretKey());
        // La clé enregistrée n'est jamais envoyée ailleurs que là où elle a été donnée.
        if (secret.isEmpty() && accessKey.isEmpty() && f.slot() != null && target.isConnected() && old.samePlace(place)) {
            accessKey = old.accessKey();
            secret = old.secretKey();
        }
        if (accessKey.isEmpty() || secret.isEmpty()) throw new IllegalArgumentException("Il faut la clé d'accès et la clé secrète.");
        if (!accessKey.matches("[\\x21-\\x7e]+")) throw new IllegalArgumentException("Clé d'accès invalide.");
        target.connect(new S3Service.Config(name, endpoint, region, bucket, accessKey, secret, limit));
        return target;
    }

    /** Où est ce compte S3, sans les clés ; null pour les autres. */
    public Map<String, Object> s3Place(int slot) {
        S3Service.Config c = slot <= MAX ? null : in(s3, slot).config();
        return c == null ? null : Map.of("name", c.name(), "endpoint", c.endpoint(), "region", c.region(), "bucket", c.bucket(), "limitGb", c.limit() / 1073741824.0);
    }

    private static String clean(String s) { return s == null ? "" : s.trim(); }

    /** s3.eu-west-3.amazonaws.com, s3.eu-central-003.backblazeb2.com, s3.fr-par.scw.cloud… */
    private static String regionOf(String host) {
        if (host.endsWith(".r2.cloudflarestorage.com")) return "auto";
        Matcher m = Pattern.compile("^s3[.-]([a-z]+-[a-z0-9-]+|[a-z]{3})\\.(?=.*\\.)").matcher(host);
        return m.find() ? m.group(1) : "us-east-1";
    }
}
