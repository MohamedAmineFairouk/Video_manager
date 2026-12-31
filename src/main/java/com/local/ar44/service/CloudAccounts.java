package com.local.ar44.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Path;
import java.util.*;

/** Les comptes Google Drive, de 1 à 5. Une vidéo note le numéro du sien. */
@Service
public class CloudAccounts {

    private static final int MAX = 5;

    private final List<GoogleDriveService> google = new ArrayList<>();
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
        }
    }

    public GoogleDriveService get(int slot) {
        return google.stream().filter(a -> a.slot() == slot).findFirst().orElseThrow(() -> new IllegalArgumentException("Compte cloud inconnu."));
    }

    /** Le compte où se trouve la copie de cette vidéo. */
    public CloudAccount of(Video v) { return get(v.cloudSlot()); }

    public List<? extends CloudAccount> connected() { return google.stream().filter(CloudAccount::isConnected).toList(); }

    public boolean isConnected() { return google.stream().anyMatch(CloudAccount::isConnected); }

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

    /** Comptes à montrer : connectés, ou déconnectés mais contenant encore des vidéos. */
    public List<? extends CloudAccount> known() {
        Map<Integer, long[]> contents = contents();
        return google.stream().filter(a -> a.isConnected() || contents.containsKey(a.slot())).toList();
    }

    // ------------------------------------------------------------------ Google Drive

    public synchronized String startAuth(int port, Integer slot) throws IOException {
        if (slot != null) get(slot);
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
            target = get(pendingSlot);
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
}
