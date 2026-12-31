package com.local.ar44.service;

import com.local.ar44.dto.AppConfig;
import com.local.ar44.dto.CloudQueueItem;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.CloudQueueRepository;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.time.*;
import java.time.format.DateTimeParseException;
import java.util.*;
import java.util.concurrent.*;

/**
 * File d'attente des envois vers le cloud, gardée en base : elle reprend après un redémarrage.
 * Une vidéo à la fois, sur le même fil que les autres opérations de stockage (qui passent entre deux envois).
 * Rien ne part hors des moments permis (tout de suite, plage horaire ou à la main) : un envoi en cours s'arrête
 * alors, et reprend au même endroit la fois suivante.
 * Selon le problème : cloud injoignable, la file attend et réessaie seule ; compte, clé ou place, elle se
 * met en pause jusqu'à « Reprendre » ; vidéo en cause, celle-ci est mise de côté et les autres continuent.
 */
@Slf4j
@Service
public class CloudQueueService {

    private static final long[] WAIT_SECONDS = {30, 60, 120, 300};

    private final CloudQueueRepository queue;
    private final VideoRepository videos;
    private final StorageService storage;
    private final CloudAccounts drives;
    private final CloudKeyService keys;
    private final AppConfigService config;
    private final TransferMeter meter;
    private final KeepAwake keepAwake;
    private final TempDownloadRepository temps;
    private final TempDownloadService tempService;
    private final ScheduledExecutorService clock = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "cloud-clock");
        t.setDaemon(true);
        return t;
    });

    /** Quand les envois peuvent partir. mode : now | window | manual ; limit en octets par seconde (0 : aucune). */
    public record Settings(String mode, String from, String to, Long limit, Boolean keepAwake, Integer target, Boolean auto) {
        LocalTime start() { return LocalTime.parse(from); }
        LocalTime end() { return LocalTime.parse(to); }

        boolean open(LocalTime now) {
            LocalTime a = start(), b = end();
            if (a.equals(b)) return true;
            return a.isBefore(b) ? !now.isBefore(a) && now.isBefore(b) : !now.isBefore(a) || now.isBefore(b);
        }

        /** Début de la plage en cours. */
        String night(LocalDateTime now) {
            LocalDateTime begin = now.toLocalDate().atTime(start());
            return (begin.isAfter(now) ? begin.minusDays(1) : begin).toString();
        }
    }

    private volatile Settings settings = new Settings("now", "02:00", "07:00", 0L, false, null, true);
    private volatile boolean paused;            // par l'utilisateur, même après un redémarrage
    private volatile boolean sendAll;           // « Envoyer maintenant » : jusqu'à ce que la file soit vide
    private final Set<Long> sendNow = Collections.synchronizedSet(new LinkedHashSet<>()); // vidéos à envoyer sans attendre

    // Protégés par « this ».
    private long ticket;       // seule la dernière étape programmée s'exécute
    private boolean inStep;
    private int waits;         // attentes de suite, pour les espacer
    private String state = "idle"; // idle | running | waiting | blocked | paused | scheduled
    private String reason;
    private long retryAt;

    private volatile Long currentId;
    private volatile StorageService.StorageJob progress;
    private volatile Long cancelled;
    private volatile int sent; // depuis le démarrage
    private volatile SyncService sync; // suit le même horaire

    /** Rien ne partira tant que l'utilisateur n'a pas agi. */
    static class Blocked extends IOException {
        Blocked(String message) { super(message); }
    }

    /** Le cloud est injoignable pour l'instant. */
    static class Offline extends IOException {
        Offline(String message) { super(message); }
    }

    public CloudQueueService(CloudQueueRepository queue, VideoRepository videos, StorageService storage,
                             CloudAccounts drives, CloudKeyService keys, AppConfigService config, TransferMeter meter,
                             KeepAwake keepAwake, TempDownloadRepository temps, TempDownloadService tempService) {
        this.queue = queue;
        this.videos = videos;
        this.storage = storage;
        this.drives = drives;
        this.keys = keys;
        this.config = config;
        this.meter = meter;
        this.keepAwake = keepAwake;
        this.temps = temps;
        this.tempService = tempService;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onStart() {
        AppConfig c = config.getConfig();
        settings = new Settings(c.getCloudMode() == null ? "now" : c.getCloudMode(),
                c.getCloudFrom() == null ? "02:00" : c.getCloudFrom(), c.getCloudTo() == null ? "07:00" : c.getCloudTo(),
                c.getCloudLimit() == null ? 0 : c.getCloudLimit(), Boolean.TRUE.equals(c.getCloudKeepAwake()), c.getCloudTarget(),
                !Boolean.FALSE.equals(c.getSyncAuto()));
        paused = Boolean.TRUE.equals(c.getCloudPaused());
        meter.setLimit(settings.limit());
        resume();
        clock.scheduleWithFixedDelay(this::tick, 5, 15, TimeUnit.SECONDS);
    }

    // ------------------------------------------------------------------ quand envoyer

    private boolean allowed() {
        return sendAll || !paused && onTime();
    }

    /** L'horaire choisi permet de travailler maintenant. */
    boolean onTime() {
        return switch (settings.mode()) {
            case "window" -> settings.open(LocalTime.now());
            case "manual" -> false;
            default -> true;
        };
    }

    Settings settings() { return settings; }

    void attach(SyncService s) { sync = s; }

    /** Le Drive qui recevra cette vidéo : « planned » s'il convient, sinon le moins chargé. margin reste toujours libre. */
    int driveFor(Video v, Integer planned, long margin) throws IOException {
        checkReady();
        long needed = needed(v);
        if (needed == 0) return target(v, new CloudQueueItem(), 0);
        if (planned != null && storage.startedUpload(v) == null && drives.get(planned).isConnected() && account(planned).free() >= needed + margin) return planned;
        int slot = target(v, new CloudQueueItem(), needed + margin);
        if (account(slot).free() < needed + margin) throw new NoRoom("Plus assez de place dans les Drive pour cette vidéo (" + StorageService.human(needed) + ").");
        return slot;
    }

    static class NoRoom extends IOException {
        NoRoom(String message) { super(message); }
    }

    /** Prochaine vidéo qui a le droit de partir. */
    private CloudQueueItem pick() {
        for (Long id : List.copyOf(sendNow)) {
            CloudQueueItem i = queue.findByVideoId(id).orElse(null);
            if (i != null && i.getError() == null) return i;
            sendNow.remove(id);
        }
        return allowed() ? queue.findFirstByErrorIsNullOrderByIdAsc().orElse(null) : null;
    }

    /** Rien à lancer pour l'instant : file vide, ou en attente de l'heure ou de l'utilisateur. */
    private void rest() {
        reason = null;
        waits = 0;
        if (queue.findFirstByErrorIsNullOrderByIdAsc().isEmpty()) {
            state = "idle";
            sendAll = false;
        } else {
            state = paused || !settings.mode().equals("window") ? "paused" : "scheduled";
        }
    }

    /** L'heure d'envoyer est arrivée ? Et Windows peut-il se mettre en veille ? */
    private void tick() {
        try {
            synchronized (this) {
                if (!inStep && state.equals("scheduled") && pick() != null) schedule(0);
            }
            SyncService s = sync;
            if (s != null) s.auto();
            keepAwake.set(inStep || storage.isBusy() || s != null && s.isWorking()
                    || settings.keepAwake() && (state.equals("scheduled") || state.equals("waiting") || s != null && s.isWaiting() || autoSoon()));
        } catch (RuntimeException e) {
            log.error("[CLOUD] Horloge de la file : {}", e.getMessage());
        }
    }

    /** La synchro automatique part dans moins de 8 h : le PC ne doit pas s'endormir avant. */
    private boolean autoSoon() {
        return settings.auto() && settings.mode().equals("window") && untilStart() < 8 * 3600_000L;
    }

    public synchronized Map<String, Object> saveSettings(Settings s) {
        if (s.mode() == null || !List.of("now", "window", "manual").contains(s.mode())) throw new IllegalArgumentException("Mode inconnu.");
        try {
            s.start();
            s.end();
        } catch (DateTimeParseException | NullPointerException e) {
            throw new IllegalArgumentException("Heure invalide.");
        }
        long limit = s.limit() == null ? 0 : s.limit();
        if (limit != 0 && limit < 50 * 1024) throw new IllegalArgumentException("Limite de débit trop basse.");
        if (s.target() != null && !drives.get(s.target()).isConnected()) throw new IllegalArgumentException("Ce compte n'est pas connecté.");
        Settings next = new Settings(s.mode(), s.from(), s.to(), limit, Boolean.TRUE.equals(s.keepAwake()), s.target(), !Boolean.FALSE.equals(s.auto()));
        AppConfig c = config.getConfig();
        c.setCloudMode(next.mode());
        c.setCloudFrom(next.from());
        c.setCloudTo(next.to());
        c.setCloudLimit(next.limit());
        c.setCloudKeepAwake(next.keepAwake());
        c.setCloudTarget(next.target());
        c.setSyncAuto(next.auto());
        boolean rules = !next.mode().equals(settings.mode());
        if (rules) c.setCloudPaused(false); // un nouveau mode annule « Pause » et « Envoyer maintenant »
        config.saveConfig(c);
        if (rules) {
            sendAll = false;
            paused = false;
        }
        settings = next;
        meter.setLimit(limit);
        if (state.equals("paused") || state.equals("scheduled")) resume();
        if (sync != null) sync.wake();
        return status();
    }

    private void savePaused(boolean value) {
        paused = value;
        AppConfig c = config.getConfig();
        c.setCloudPaused(value);
        config.saveConfig(c);
    }

    /** L'envoi en cours s'arrête à la fin du morceau (8 Mo) et reprendra au même endroit. */
    public synchronized Map<String, Object> pause() {
        savePaused(true);
        sendAll = false;
        sendNow.clear();
        resume();
        return status();
    }

    /** Envoie sans attendre l'heure : ces vidéos, ou toute la file si ids est vide. */
    public synchronized Map<String, Object> sendNow(List<Long> ids) {
        if (ids.isEmpty()) {
            savePaused(false);
            sendAll = true;
        } else {
            sendNow.addAll(ids);
        }
        resume();
        return status();
    }

    /** Fin de la pause : la file suit de nouveau son horaire. */
    public synchronized Map<String, Object> unpause() {
        savePaused(false);
        resume();
        return status();
    }

    // ------------------------------------------------------------------ actions

    /**
     * account : compte voulu pour ces vidéos ; 0 : le Google Drive le moins chargé ; null : celui des réglages.
     * Celles déjà dans un cloud restent où elles sont.
     */
    public synchronized Map<String, Object> add(List<Long> ids, boolean keepLocal, Integer account) {
        checkReady();
        if (account != null && account != 0 && !drives.get(account).isConnected()) throw new IllegalArgumentException("Ce compte n'est pas connecté.");
        List<Video> toSend = videos.findAllById(ids).stream().filter(v -> v.getFileName() != null && !Boolean.TRUE.equals(v.getExported())).toList();
        if (toSend.isEmpty()) throw new IllegalArgumentException("Aucune vidéo à envoyer.");

        Integer target = account != null ? (account == 0 ? null : account)
                : settings.target() != null && drives.get(settings.target()).isConnected() ? settings.target() : null;
        Set<Long> known = new HashSet<>();
        long needed = 0;
        for (CloudQueueItem i : queue.findAll()) {
            known.add(i.getVideoId());
            if (i.getError() == null && (target == null || target.equals(i.getAccount()))) needed += videos.findById(i.getVideoId()).map(this::needed).orElse(0L);
        }
        long added = toSend.stream().filter(v -> !known.contains(v.getId())).mapToLong(this::needed).sum();
        if (added > 0) {
            try {
                long free = 0;
                for (CloudAccount d : target == null ? drives.connected() : List.of(drives.get(target))) {
                    long f = d.usage().free();
                    free = f == Long.MAX_VALUE || free == Long.MAX_VALUE ? Long.MAX_VALUE : free + f;
                }
                if (needed + added > free) {
                    throw new IllegalArgumentException("Pas assez de place dans le cloud : il faut " + StorageService.human(needed + added)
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
            item.setAccount(target);
            item.setKeepLocal(keepLocal);
            item.setError(null);
            queue.save(item);
        }
        if (keepLocal) storage.keepOnPc(ids); // « Copier » : gardée sur le PC, même téléchargée pour une playlist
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
            sendNow.remove(id);
            if (id.equals(currentId)) cancelled = id;
            else storage.abandonStarted(id);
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
        Set<Long> first = Set.copyOf(sendNow);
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
            m.put("account", i.getAccount());
            m.put("now", first.contains(v.getId()));
            long[] begun = current ? null : storage.startedUpload(v);
            m.put("sentBytes", begun == null ? 0 : begun[1]);
            items.add(m);
            if (i.getError() == null) pendingBytes += needed(v);
        }
        StorageService.StorageJob p = progress;
        Map<String, Object> m = new LinkedHashMap<>();
        // L'arrêt demandé attend la fin du morceau en cours.
        boolean stopping = currentId != null && !allowed() && !first.contains(currentId);
        m.put("state", stopping ? "stopping" : state);
        m.put("reason", reason);
        m.put("paused", paused);
        m.put("settings", settings);
        m.put("startsInMs", state.equals("scheduled") ? untilStart() : null);
        m.put("speed", Map.of("up", meter.speed(true), "down", meter.speed(false)));
        m.put("cleaned", tempService.cleaned());
        m.put("toClean", tempService.remaining());
        m.put("retryInMs", state.equals("waiting") ? Math.max(0, retryAt - System.currentTimeMillis()) : null);
        m.put("bytesDone", p == null ? 0 : p.bytesDone);
        m.put("pendingBytes", pendingBytes);
        m.put("sent", sent);
        m.put("items", items);
        return m;
    }

    long untilStart() {
        LocalDateTime now = LocalDateTime.now(), next = now.toLocalDate().atTime(settings.start());
        if (!next.isAfter(now)) next = next.plusDays(1);
        return Duration.between(now, next).toMillis();
    }

    // ------------------------------------------------------------------ déroulement

    private void schedule(long seconds) {
        long mine = ++ticket;
        if (seconds == 0) {
            reason = null;
            if (pick() == null) {
                rest();
                return;
            }
            state = "running";
        }
        storage.runLater(() -> step(mine), seconds);
    }

    private void step(long mine) {
        CloudQueueItem item;
        synchronized (this) {
            if (mine != ticket) return;
            item = pick();
            if (item == null) {
                rest();
                return;
            }
            reason = null;
            state = "running";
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
        if (problem instanceof StorageService.PausedException) {
            schedule(0); // continue après l'opération en attente, ou à la prochaine occasion
            return;
        }
        if (problem instanceof CancellationException) storage.abandonStarted(item.getVideoId());
        sendNow.remove(item.getVideoId());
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
        if (v == null) { // vidéo supprimée depuis
            storage.abandonStarted(id);
            return;
        }
        if (Boolean.TRUE.equals(v.getExported()) && !storage.hasLocalFile(v)) {
            if (v.isInCloud()) return; // déjà expédiée
            throw new IOException("elle n'est plus sur ce PC (autre disque)");
        }
        try {
            checkReady();
        } catch (IllegalArgumentException e) {
            throw new Blocked(e.getMessage());
        }
        long needed = needed(v);
        int account = target(v, item, needed);
        long free = account(account).free();
        if (needed > free) {
            throw new Blocked(drives.get(account).label() + " est plein : il faut " + StorageService.human(needed) + " pour la prochaine vidéo, il reste " + StorageService.human(free) + ".");
        }

        StorageService.StorageJob j = new StorageService.StorageJob("cloud", 1, Math.max(0, storage.sizeOf(v)));
        progress = j;
        try {
            Runnable check = () -> {
                if (id.equals(cancelled)) throw new CancellationException();
                if (storage.hasWaiting() || !(allowed() || sendNow.contains(id))) throw new StorageService.PausedException();
            };
            storage.copyToCloud(v, account, j, check);
            if (!v.isInCloud()) meter.file(true, account, true); // sinon rien n'a été envoyé
            CloudQueueItem fresh = queue.findById(item.getId()).orElse(null);
            if (fresh == null) return; // retirée pendant l'envoi : le fichier local reste
            if (!fresh.isKeepLocal()) {
                storage.removeLocal(v);
                temps.deleteByVideoId(id);
            }
            sent++;
            log.warn("[CLOUD] Vidéo {} {} {}", id, fresh.isKeepLocal() ? "copiée dans" : "expédiée dans", drives.get(account).label());
        } catch (CancellationException | StorageService.PausedException e) {
            throw e;
        } catch (CloudAccount.OfflineException e) {
            throw new Offline(e.getMessage());
        } catch (Exception e) {
            // La vidéo, ou le cloud ? account() lève Offline ou Blocked si c'est le cloud.
            if (needed > account(account).free()) throw new Blocked(e.getMessage());
            meter.file(true, account, false);
            throw e;
        }
    }

    /** Compte où envoyer : celui de l'ancienne copie ou de l'envoi commencé, sinon celui choisi, sinon le Drive le moins chargé où elle tient. */
    private int target(Video v, CloudQueueItem item, long needed) throws IOException {
        if (v.isInCloud()) {
            if (!drives.of(v).isConnected()) throw new IOException("sa copie est dans " + drives.of(v).label() + ", qui n'est pas connecté");
            return v.cloudSlot();
        }
        long[] begun = storage.startedUpload(v);
        if (begun != null && drives.get((int) begun[0]).isConnected()
                && (item.getAccount() == null || begun[0] == item.getAccount())) return (int) begun[0];
        if (item.getAccount() != null) {
            CloudAccount d = drives.get(item.getAccount());
            if (!d.isConnected()) throw new IOException("le compte choisi, " + d.label() + ", n'est pas connecté");
            return d.slot();
        }
        CloudAccount.Usage best = null;
        int slot = 0;
        IOException problem = null;
        for (CloudAccount d : drives.connected()) {
            try {
                CloudAccount.Usage a = account(d.slot());
                if (best == null || better(a, best, needed)) {
                    best = a;
                    slot = d.slot();
                }
            } catch (IOException e) {
                if (problem == null || e instanceof Offline) problem = e;
            }
        }
        if (best == null) throw problem == null ? new Blocked("Aucun Google Drive connecté : reconnecte-le.") : problem;
        return slot;
    }

    private static boolean better(CloudAccount.Usage a, CloudAccount.Usage b, long size) {
        boolean fits = a.free() >= size;
        if (fits != (b.free() >= size)) return fits;
        return fits ? a.load() < b.load() : a.free() > b.free();
    }

    private CloudAccount.Usage account(int slot) throws IOException {
        try {
            return drives.get(slot).usage();
        } catch (CloudAccount.ServiceException e) {
            if (e.status == 429 || e.status >= 500) throw new Offline(e.getMessage());
            throw new Blocked(e.getMessage());
        } catch (IOException e) {
            throw new Offline(e.getMessage());
        }
    }

    void checkReady() {
        if (!drives.isConnected()) throw new IllegalArgumentException("Connecte d'abord un compte cloud.");
        if (keys.isMissing()) throw new IllegalArgumentException("La clé de chiffrement est absente : remets-la dans " + drives.dir());
        if (!keys.isSaved()) throw new IllegalArgumentException("Sauvegarde d'abord la clé de chiffrement.");
    }

    /** Place que prendra encore cette vidéo dans le cloud. */
    private long needed(Video v) {
        return v.isInCloud() ? 0 : CloudCrypto.encryptedSize(Math.max(0, storage.sizeOf(v)));
    }
}
