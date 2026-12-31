package com.local.ar44.service;

import com.local.ar44.dto.Removal;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.RemovalRepository;
import com.local.ar44.repo.SyncItemRepository;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.Map;

/**
 * Efface de l'iPad et des Drive les copies des vidéos supprimées de l'application. Gardé en base : si l'iPad est éteint
 * ou Internet coupé, c'est fait plus tard. Sur le fil des opérations de stockage, donc jamais pendant une copie.
 */
@Slf4j
@Service
public class RemovalService {

    private static final int RETRY_SECONDS = 60;

    private final RemovalRepository removals;
    private final VideoRepository videos;
    private final SyncItemRepository syncItems;
    private final CloudAccounts drives;
    private final IpadService ipad;
    private final StorageService storage;

    public RemovalService(RemovalRepository removals, VideoRepository videos, SyncItemRepository syncItems,
                          CloudAccounts drives, IpadService ipad, StorageService storage) {
        this.removals = removals;
        this.videos = videos;
        this.syncItems = syncItems;
        this.drives = drives;
        this.ipad = ipad;
        this.storage = storage;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onStart() {
        storage.runLater(this::loop, 10);
    }

    /** À appeler dans la transaction qui supprime la vidéo. */
    public void add(Video v) {
        if (v.getCloudFileId() != null) save(v.getId(), v.cloudSlot(), v.getCloudFileId());
        // Une synchro a pu commencer à la copier sur l'iPad sans l'avoir encore noté.
        if (v.getIpadForFile() != null || ipad.url() != null && syncItems.existsByVideoId(v.getId())) save(v.getId(), null, null);
        storage.runLater(this::run, 2);
    }

    private void save(Long videoId, Integer slot, String fileId) {
        Removal r = new Removal();
        r.setVideoId(videoId);
        r.setSlot(slot);
        r.setFileId(fileId);
        removals.save(r);
    }

    public Map<String, Long> left() {
        long pad = removals.countBySlotIsNull();
        return Map.of("ipad", pad, "drive", removals.count() - pad);
    }

    private void loop() {
        run();
        storage.runLater(this::loop, RETRY_SECONDS);
    }

    private void run() {
        try {
            boolean ipadOff = false;
            for (Removal r : removals.findAll()) {
                if (videos.existsById(r.getVideoId())) { // toujours dans l'application : on n'y touche pas
                    removals.delete(r);
                    continue;
                }
                if (r.getSlot() == null && ipadOff) continue;
                try {
                    if (r.getSlot() == null) fromIpad(r.getVideoId());
                    else fromDrive(r);
                    removals.delete(r);
                    log.warn("[DELETE] Vidéo {} effacée de {}", r.getVideoId(), r.getSlot() == null ? "l'iPad" : drives.get(r.getSlot()).label());
                } catch (IOException e) {
                    if (r.getSlot() == null) ipadOff = true;
                    log.info("[DELETE] Copie de {} à effacer plus tard : {}", r.getVideoId(), e.getMessage());
                }
            }
        } catch (RuntimeException e) { // base injoignable : on réessaie au prochain tour
            log.warn("[DELETE] {}", e.getMessage());
        }
    }

    private void fromIpad(Long id) throws IOException {
        IpadService.Item item = ipad.list(0).get(id);
        if (item != null) ipad.delete(item);
    }

    /** Par la corbeille de Google Drive : récupérable 30 jours. */
    private void fromDrive(Removal r) throws IOException {
        try {
            drives.get(r.getSlot()).trash(r.getFileId());
        } catch (CloudAccount.ServiceException e) {
            if (e.status != 404) throw e;
        }
    }
}
