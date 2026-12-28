package com.local.ar44.service;

import com.local.ar44.dto.TempDownload;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Retire du PC les vidéos téléchargées pour une playlist une fois celle-ci supprimée, ou pour une lecture une
 * fois le lecteur fermé. Le fichier local n'est
 * effacé qu'après avoir vérifié que la copie du cloud est bien là ; sinon on réessaie plus tard.
 */
@Slf4j
@Service
public class TempDownloadService {

    private static final long RETRY_SECONDS = 300;
    private static final long CHECK_SECONDS = 60;
    private static final int MISSED_MAX = 10;

    private final TempDownloadRepository temps;
    private final VideoRepository videos;
    private final StorageService storage;
    private final GoogleDrives drives;
    private final AtomicBoolean asked = new AtomicBoolean();
    // Lecteurs ouverts -> contrôles passés sans nouvelles. Compter les contrôles plutôt que l'heure évite de
    // croire un lecteur fermé quand le PC sort de veille.
    private final Map<Long, Integer> players = new ConcurrentHashMap<>();
    private volatile int cleaned; // depuis le démarrage

    public TempDownloadService(TempDownloadRepository temps, VideoRepository videos, StorageService storage, GoogleDrives drives) {
        this.temps = temps;
        this.videos = videos;
        this.storage = storage;
        this.drives = drives;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void cleanSoon() {
        if (temps.countByReleasedTrue() > 0 && asked.compareAndSet(false, true)) storage.runNext(this::clean);
    }

    @EventListener(ApplicationReadyEvent.class)
    public void watchPlayers() {
        storage.runLater(this::checkPlayers, CHECK_SECONDS);
    }

    /** Un lecteur qui ne donne plus signe de vie (navigateur planté, PC éteint) est considéré comme fermé. */
    private void checkPlayers() {
        try {
            List<Long> open = temps.openPlayers();
            players.keySet().retainAll(open);
            for (Long player : open) {
                if (players.merge(player, 1, Integer::sum) >= MISSED_MAX) closePlayer(player);
            }
        } catch (RuntimeException e) {
            log.warn("[CLOUD] Lectures en cours non vérifiées : {}", e.getMessage());
        } finally {
            storage.runLater(this::checkPlayers, CHECK_SECONDS);
        }
    }

    /** Le lecteur est toujours ouvert avec ces vidéos ; celles qui n'y sont plus quittent le PC. */
    public void playerAlive(Long player, List<Long> ids) {
        if (ids.isEmpty()) {
            closePlayer(player);
            return;
        }
        players.put(player, 0);
        if (temps.releaseOthers(player, ids) > 0) cleanSoon();
    }

    public void closePlayer(Long player) {
        players.remove(player);
        temps.release(player);
        cleanSoon();
    }

    public int cleaned() { return cleaned; }

    /** Vidéos qui doivent encore quitter le PC. */
    public long remaining() { return temps.countByReleasedTrue(); }

    private void clean() {
        asked.set(false);
        temps.findByReleasedTrue().stream().map(TempDownload::getVideoId).distinct().forEach(this::clean);
        if (temps.countByReleasedTrue() > 0) storage.runLater(this::cleanSoon, RETRY_SECONDS);
    }

    private void clean(Long id) {
        try {
            Video v = videos.findById(id).orElse(null);
            boolean leaves = v != null && !Boolean.TRUE.equals(v.getExported()) && v.isInCloud() && storage.hasLocalFile(v)
                    && !temps.existsByVideoIdAndReleasedFalse(id); // demandée aussi ailleurs (playlist, autre lecteur)
            if (leaves && !drives.of(v).exists(v.getCloudFileId(), CloudCrypto.encryptedSize(v.getCloudSize()))) {
                log.warn("[CLOUD] Vidéo {} gardée sur le PC : sa copie n'est plus dans Google Drive", id);
                leaves = false;
            }
            if (leaves) {
                storage.removeLocal(v);
                cleaned++;
                log.warn("[CLOUD] Vidéo {} retirée du PC : sa playlist ou sa lecture est finie (elle reste dans le cloud)", id);
            }
            temps.deleteByVideoIdAndReleasedTrue(id);
        } catch (Exception e) {
            log.warn("[CLOUD] Vidéo {} pas encore retirée du PC, nouvel essai plus tard : {}", id, e.getMessage());
        }
    }
}
