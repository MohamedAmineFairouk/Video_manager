package com.local.ar44.service;

import com.local.ar44.dto.TempDownload;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Retire du PC les vidéos téléchargées pour une playlist une fois celle-ci supprimée. Le fichier local n'est
 * effacé qu'après avoir vérifié que la copie du cloud est bien là ; sinon on réessaie plus tard.
 */
@Slf4j
@Service
public class TempDownloadService {

    private static final long RETRY_SECONDS = 300;

    private final TempDownloadRepository temps;
    private final VideoRepository videos;
    private final StorageService storage;
    private final GoogleDrives drives;
    private final AtomicBoolean asked = new AtomicBoolean();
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
                    && !temps.existsByVideoIdAndReleasedFalse(id); // demandée aussi par une autre playlist
            if (leaves && !drives.of(v).exists(v.getCloudFileId(), CloudCrypto.encryptedSize(v.getCloudSize()))) {
                log.warn("[CLOUD] Vidéo {} gardée sur le PC : sa copie n'est plus dans Google Drive", id);
                leaves = false;
            }
            if (leaves) {
                storage.removeLocal(v);
                cleaned++;
                log.warn("[CLOUD] Vidéo {} retirée du PC avec sa playlist (elle reste dans le cloud)", id);
            }
            temps.deleteByVideoIdAndReleasedTrue(id);
        } catch (Exception e) {
            log.warn("[CLOUD] Vidéo {} pas encore retirée du PC, nouvel essai plus tard : {}", id, e.getMessage());
        }
    }
}
