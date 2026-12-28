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

/** Les comptes Google Drive de l'application, numérotés à partir de 1. Une vidéo note le numéro du sien. */
@Service
public class GoogleDrives {

    private static final int MAX = 5;

    private final List<GoogleDriveService> accounts = new ArrayList<>();
    private final VideoRepository videos;

    private GoogleDriveService.PendingAuth pending; // protégé par « this »
    private Integer pendingSlot; // compte à reconnecter ; null : un compte de plus

    public GoogleDrives(ObjectMapper json, TransferMeter meter, VideoRepository videos,
                        @Value("${app.cloud.dir}") String dir,
                        @Value("${app.cloud.folder}") String folderName,
                        @Value("${app.cloud.google.api:https://www.googleapis.com}") String apiBase,
                        @Value("${app.cloud.google.auth:https://accounts.google.com/o/oauth2/v2/auth}") String authUrl,
                        @Value("${app.cloud.google.token:https://oauth2.googleapis.com/token}") String tokenUrl,
                        @Value("${app.cloud.retry-delay-ms:1500}") long retryDelayMs) {
        this.videos = videos;
        for (int slot = 1; slot <= MAX; slot++) {
            accounts.add(new GoogleDriveService(slot, meter, json, dir, folderName, apiBase, authUrl, tokenUrl, retryDelayMs));
        }
    }

    public GoogleDriveService get(int slot) {
        if (slot < 1 || slot > MAX) throw new IllegalArgumentException("Compte Google Drive inconnu.");
        return accounts.get(slot - 1);
    }

    /** Le compte où se trouve la copie de cette vidéo. */
    public GoogleDriveService of(Video v) { return get(v.cloudSlot()); }

    public List<GoogleDriveService> connected() {
        return accounts.stream().filter(GoogleDriveService::isConnected).toList();
    }

    public boolean isConnected() { return !connected().isEmpty(); }

    public Path dir() { return get(1).dir(); }

    public boolean hasClient() { return get(1).hasClient(); }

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
    public List<GoogleDriveService> known() {
        Map<Integer, long[]> contents = contents();
        return accounts.stream().filter(a -> a.isConnected() || contents.containsKey(a.slot())).toList();
    }

    public synchronized String startAuth(int port, Integer slot) throws IOException {
        if (slot != null) get(slot);
        GoogleDriveService.PendingAuth p = GoogleDriveService.newAuth(port);
        String page = get(1).authPage(p);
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
        JsonNode token = get(1).exchange(p, code);
        String email = get(1).emailOf(token);
        GoogleDriveService same = accounts.stream().filter(a -> email.equals(a.email())).findFirst().orElse(null);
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
            target = accounts.stream().filter(a -> !a.isConnected() && !contents.containsKey(a.slot())).findFirst()
                    .orElseThrow(() -> new IOException("pas plus de " + MAX + " comptes"));
        }
        target.adopt(token, email);
        return target;
    }
}
