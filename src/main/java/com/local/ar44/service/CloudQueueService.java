package com.local.ar44.service;

import com.local.ar44.dto.CloudQueueItem;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.CloudQueueRepository;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.CancellationException;

/**
 * File d'attente des envois vers le cloud, gardée en base : elle reprend après un redémarrage.
 * Une vidéo à la fois, sur le même fil que les autres opérations de stockage (qui passent entre deux envois).
 * Selon le problème : Google injoignable, la file attend et réessaie seule ; compte, clé ou place, elle se
 * met en pause jusqu'à « Reprendre » ; vidéo en cause, celle-ci est mise de côté et les autres continuent.
 */
@Slf4j
@Service
public class CloudQueueService {

    private static final long[] WAIT_SECONDS = {30, 60, 120, 300};

    private final CloudQueueRepository queue;
    private final VideoRepository videos;
    private final StorageService storage;
    private final GoogleDriveService drive;
    private final CloudKeyService keys;

    // Protégés par « this ».
    private long ticket;       // seule la dernière étape programmée s'exécute
    private boolean inStep;
    private int waits;         // attentes de suite, pour les espacer
    private String state = "idle"; // idle | running | waiting | blocked
    private String reason;
    private long retryAt;

    private volatile Long currentId;
    private volatile StorageService.StorageJob progress;
    private volatile Long cancelled;
    private volatile int sent; // depuis le démarrage

    /** Rien ne partira tant que l'utilisateur n'a pas agi. */
    private static class Blocked extends IOException {
        Blocked(String message) { super(message); }
    }

    /** Google est injoignable pour l'instant. */
    private static class Offline extends IOException {
        Offline(String message) { super(message); }
    }

    public CloudQueueService(CloudQueueRepository queue, VideoRepository videos, StorageService storage,
                             GoogleDriveService drive, CloudKeyService keys) {
        this.queue = queue;
        this.videos = videos;
        this.storage = storage;
        this.drive = drive;
        this.keys = keys;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onStart() {
        resume();
    }

    // ------------------------------------------------------------------ actions

    public synchronized Map<String, Object> add(List<Long> ids, boolean keepLocal) {
        checkReady();
        List<Video> toSend = videos.findAllById(ids).stream()
                .filter(v -> !Boolean.TRUE.equals(v.getExported()) && v.getFileName() != null).toList();
        if (toSend.isEmpty()) throw new IllegalArgumentException("Aucune vidéo à envoyer.");

        Set<Long> known = new HashSet<>();
        long needed = 0;
        for (CloudQueueItem i : queue.findAll()) {
            known.add(i.getVideoId());
            if (i.getError() == null) needed += videos.findById(i.getVideoId()).map(this::needed).orElse(0L);
        }
        long added = toSend.stream().filter(v -> !known.contains(v.getId())).mapToLong(this::needed).sum();
        if (added > 0) {
            try {
                long free = drive.account().free();
                if (needed + added > free) {
                    throw new IllegalArgumentException("Pas assez de place dans Google Drive : il faut " + StorageService.human(needed + added)
                            + (needed > 0 ? " avec la file d'attente" : "") + ", il reste " + StorageService.human(free) + ".");
                }
            } catch (IOException e) {
                log.warn("[CLOUD] Place libre inconnue, vérifiée au moment de l'envoi : {}", e.getMessage());
            }
        }
        Map<Long, Video> byId = new HashMap<>();
        toSend.forEach(v -> byId.put(v.getId(), v));
        for (Long id : new LinkedHashSet<>(ids)) { // dans l'ordre demandé
            if (!byId.containsKey(id)) continue;
            CloudQueueItem item = queue.findByVideoId(id).orElseGet(CloudQueueItem::new);
            if (item.getId() == null) {
                item.setVideoId(id);
                item.setAddedAt(LocalDateTime.now());
            }
            item.setKeepLocal(keepLocal);
            item.setError(null);
            queue.save(item);
        }
        resume();
        return status();
    }

    /** Relance les vidéos en échec (toutes si ids est vide), puis la file. */
    public synchronized Map<String, Object> retry(List<Long> ids) {
        for (CloudQueueItem i : queue.findAll()) {
            if (i.getError() == null || !(ids.isEmpty() || ids.contains(i.getVideoId()))) continue;
            i.setError(null);
            queue.save(i);
        }
        resume();
        return status();
    }

    /** Retire des vidéos de la file ; un envoi commencé s'arrête et le fichier reste sur le PC. */
    public synchronized Map<String, Object> remove(List<Long> ids) {
        for (Long id : ids) {
            queue.findByVideoId(id).ifPresent(queue::delete);
            if (id.equals(currentId)) cancelled = id;
        }
        resume();
        return status();
    }

    /** (Re)démarre la file tout de suite, sans effet si un envoi est en cours. */
    public synchronized void resume() {
        if (!inStep) schedule(0);
    }

    // ------------------------------------------------------------------ état

    public synchronized Map<String, Object> status() {
        List<Map<String, Object>> items = new ArrayList<>();
        long pendingBytes = 0;
        for (CloudQueueItem i : queue.findAllByOrderByIdAsc()) {
            Video v = videos.findById(i.getVideoId()).orElse(null);
            if (v == null) continue;
            boolean current = v.getId().equals(currentId);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", v.getId());
            m.put("title", v.getTitle());
            m.put("size", Math.max(0, storage.sizeOf(v)));
            m.put("keepLocal", i.isKeepLocal());
            m.put("status", current ? "running" : i.getError() != null ? "error" : "pending");
            m.put("error", i.getError());
            items.add(m);
            if (i.getError() == null) pendingBytes += needed(v);
        }
        StorageService.StorageJob p = progress;
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("state", state);
        m.put("reason", reason);
        m.put("retryInMs", state.equals("waiting") ? Math.max(0, retryAt - System.currentTimeMillis()) : null);
        m.put("bytesDone", p == null ? 0 : p.bytesDone);
        m.put("pendingBytes", pendingBytes);
        m.put("sent", sent);
        m.put("items", items);
        return m;
    }

    // ------------------------------------------------------------------ déroulement

    private void schedule(long seconds) {
        long mine = ++ticket;
        if (seconds == 0) {
            reason = null;
            state = queue.findFirstByErrorIsNullOrderByIdAsc().isPresent() ? "running" : "idle";
        }
        storage.runLater(() -> step(mine), seconds);
    }

    private void step(long mine) {
        CloudQueueItem item;
        synchronized (this) {
            if (mine != ticket) return;
            item = queue.findFirstByErrorIsNullOrderByIdAsc().orElse(null);
            reason = null;
            waits = item == null ? 0 : waits;
            state = item == null ? "idle" : "running";
            if (item == null) return;
            inStep = true;
            cancelled = null;
            currentId = item.getVideoId();
        }
        Exception problem = null;
        try {
            send(item);
        } catch (Exception e) {
            problem = e;
        }
        synchronized (this) {
            inStep = false;
            currentId = null;
            progress = null;
            try {
                next(item, problem);
            } catch (RuntimeException e) { // base injoignable : la file ne doit pas s'arrêter en silence
                log.error("[CLOUD] File d'attente : {}", e.getMessage());
                pauseFor(e.getMessage());
            }
        }
    }

    private void next(CloudQueueItem item, Exception problem) {
        if (problem instanceof Offline) {
            pauseFor(problem.getMessage());
            return;
        }
        if (problem instanceof Blocked) {
            state = "blocked";
            reason = problem.getMessage();
            log.warn("[CLOUD] File d'attente en pause : {}", reason);
            return;
        }
        waits = 0;
        // Relue : elle a pu être retirée, ou remise en file avec une autre option, pendant l'envoi.
        CloudQueueItem fresh = queue.findById(item.getId()).orElse(null);
        if (fresh != null && problem != null && !(problem instanceof CancellationException)) {
            String message = String.valueOf(problem.getMessage());
            fresh.setError(message.length() > 1000 ? message.substring(0, 1000) : message);
            queue.save(fresh);
            log.warn("[CLOUD] Envoi impossible pour {} (fichier local conservé) : {}", item.getVideoId(), message);
        } else if (fresh != null && problem == null) {
            queue.delete(fresh);
        }
        schedule(0);
    }

    private void pauseFor(String message) {
        long seconds = WAIT_SECONDS[Math.min(waits++, WAIT_SECONDS.length - 1)];
        state = "waiting";
        reason = message;
        retryAt = System.currentTimeMillis() + seconds * 1000;
        schedule(seconds);
    }

    private void send(CloudQueueItem item) throws Exception {
        Long id = item.getVideoId();
        Video v = videos.findById(id).orElse(null);
        if (v == null) return; // vidéo supprimée depuis
        if (Boolean.TRUE.equals(v.getExported()) && !storage.hasLocalFile(v)) {
            if (v.isInCloud()) return; // déjà expédiée
            throw new IOException("elle n'est plus sur ce PC (autre disque)");
        }
        try {
            checkReady();
        } catch (IllegalArgumentException e) {
            throw new Blocked(e.getMessage());
        }
        long free = account().free();
        if (needed(v) > free) {
            throw new Blocked("Google Drive est plein : il faut " + StorageService.human(needed(v)) + " pour la prochaine vidéo, il reste " + StorageService.human(free) + ".");
        }

        StorageService.StorageJob j = new StorageService.StorageJob("cloud", 1, Math.max(0, storage.sizeOf(v)));
        progress = j;
        try {
            storage.copyToCloud(v, j, 0, () -> {
                if (id.equals(cancelled)) throw new CancellationException();
            });
            CloudQueueItem fresh = queue.findById(item.getId()).orElse(null);
            if (fresh == null) return; // retirée pendant l'envoi : le fichier local reste
            if (!fresh.isKeepLocal()) storage.removeLocal(v);
            sent++;
            log.warn("[CLOUD] Vidéo {} {} Google Drive", id, fresh.isKeepLocal() ? "copiée dans" : "expédiée dans");
        } catch (CancellationException e) {
            throw e;
        } catch (Exception e) {
            // La vidéo, ou Google ? account() lève Offline ou Blocked si c'est Google.
            if (needed(v) > account().free()) throw new Blocked(e.getMessage());
            throw e;
        }
    }

    private GoogleDriveService.Account account() throws IOException {
        try {
            return drive.account();
        } catch (GoogleDriveService.DriveException e) {
            if (e.status == 429 || e.status >= 500) throw new Offline(e.getMessage());
            throw new Blocked(e.getMessage());
        } catch (IOException e) {
            throw new Offline(e.getMessage());
        }
    }

    private void checkReady() {
        if (!drive.isConnected()) throw new IllegalArgumentException("Connecte d'abord Google Drive.");
        if (keys.isMissing()) throw new IllegalArgumentException("La clé de chiffrement est absente : remets-la dans " + drive.dir());
        if (!keys.isSaved()) throw new IllegalArgumentException("Sauvegarde d'abord la clé de chiffrement.");
    }

    /** Place que prendra encore cette vidéo dans le cloud. */
    private long needed(Video v) {
        return v.isInCloud() ? 0 : CloudCrypto.encryptedSize(Math.max(0, storage.sizeOf(v)));
    }
}
