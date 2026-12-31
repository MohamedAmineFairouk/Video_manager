package com.local.ar44.service;

import com.local.ar44.dto.SyncItem;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.SyncItemRepository;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.util.*;
import java.util.concurrent.CancellationException;

/**
 * Met les vidéos à leur place (PC, iPad, Drive). L'application propose une liste ; validée, elle attend l'heure des
 * envois puis se fait seule, une vidéo à la fois, sur le même fil que les autres opérations de stockage.
 * Chaque vidéo est reprise d'après l'endroit où elle est vraiment : on peut arrêter et relancer à tout moment.
 * Une copie n'est retirée qu'une fois une autre vérifiée ; celles que l'iPad sera seul à garder sont comparées en
 * entier et leur fichier va dans a_supprimer, jamais vidé d'ici.
 */
@Slf4j
@Service
public class SyncService {

    private static final long MB = 1_000_000;
    private static final long DRIVE_MARGIN = 300 * MB; // laissés libres dans chaque Drive
    private static final int PART = 16 * 1024 * 1024;
    private static final int CHECK_SECONDS = 15, RETRY_SECONDS = 60, PART_TRIES = 5;
    private static final int AUTO_ROUNDS = 3; // la place libérée par un passage permet parfois d'en faire plus
    // Vitesses habituelles, en octets par seconde, tant qu'on n'a pas mesuré mieux.
    private static final double READ_IPAD = 7.5 * MB, WRITE_IPAD = 5.5 * MB, DOWN = 3.3 * MB, UP = 8.0 * MB;

    private final SyncItemRepository items;
    private final VideoRepository videos;
    private final TempDownloadRepository temps;
    private final PlacementService placement;
    private final StorageService storage;
    private final CloudQueueService queue;
    private final CloudAccounts drives;
    private final IpadService ipad;
    private final NoteService notes;
    private final TransferMeter meter;
    private final AppConfigService config;
    private final RemovalService removals;

    // Protégés par « this ».
    private long ticket; // seule la dernière étape programmée s'exécute
    private String state = "idle"; // idle | scheduled | running | waiting
    private String reason;
    private boolean forced; // « Lancer maintenant » : jusqu'à la fin de la liste
    private final Set<Long> later = new HashSet<>(); // à réessayer au prochain tour
    private boolean ipadOff, network, moved; // ce qui s'est passé pendant ce tour
    private long busyMs, busyBytes; // pour estimer la fin

    private volatile Long currentId;
    private volatile String currentTitle, doing;
    private volatile StorageService.StorageJob progress;
    private volatile boolean cancelled;

    /** L'iPad ne répond pas : à refaire quand il sera là. */
    private static class IpadOff extends IOException {
        IpadOff(String message) { super(message); }
    }

    public SyncService(SyncItemRepository items, VideoRepository videos, TempDownloadRepository temps, PlacementService placement,
                       StorageService storage, CloudQueueService queue, CloudAccounts drives, IpadService ipad, NoteService notes,
                       TransferMeter meter, AppConfigService config, RemovalService removals) {
        this.items = items;
        this.videos = videos;
        this.temps = temps;
        this.placement = placement;
        this.storage = storage;
        this.queue = queue;
        this.drives = drives;
        this.ipad = ipad;
        this.notes = notes;
        this.meter = meter;
        this.config = config;
        this.removals = removals;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onStart() {
        queue.attach(this);
        wake();
    }

    // ------------------------------------------------------------------ proposition

    private record Proposal(SyncPlanner.Result result, Map<Long, PlacementService.Placed> byId, List<String> warnings, boolean driveOff) {}

    private Proposal propose() {
        List<String> warnings = new ArrayList<>();
        Map<Integer, Long> free = new HashMap<>();
        boolean driveOff = false;
        for (CloudAccount d : drives.connected()) {
            try {
                long f = d.usage().free();
                free.put(d.slot(), f == Long.MAX_VALUE ? Long.MAX_VALUE / 4 : f - DRIVE_MARGIN);
            } catch (IOException e) {
                driveOff = true;
                warnings.add(d.label() + " ne répond pas : sa place libre n'est pas comptée.");
            }
        }
        Set<Long> busy = new HashSet<>(temps.heldVideoIds());
        Map<Long, PlacementService.Placed> byId = new LinkedHashMap<>();
        List<SyncPlanner.In> in = new ArrayList<>();
        for (PlacementService.Placed p : placement.layout().videos()) {
            Video v = p.video();
            byId.put(v.getId(), p);
            in.add(new SyncPlanner.In(v.getId(), p.tier(), p.spot().note(), p.size(), p.spot().pc(), v.isOnIpad(),
                    v.isInCloud() ? v.cloudSlot() : null, busy.contains(v.getId()) && v.isInCloud()));
        }
        SyncPlanner.Result r = SyncPlanner.plan(in, free);
        if (!r.noRoom().isEmpty()) {
            warnings.add(r.noRoom().size() + " vidéo(s) devraient aller dans un Drive mais il n'y a plus de place : elles restent où elles sont. Ajoute un compte Google.");
        }
        if (ipad.url() == null && r.moves().stream().anyMatch(SyncService::usesIpad)) {
            warnings.add("Donne l'adresse de l'iPad dans les Réglages : sans elle, rien ne peut y être copié.");
        }
        return new Proposal(r, byId, warnings, driveOff);
    }

    /** Ce déplacement demande que l'iPad réponde. */
    private static boolean usesIpad(SyncPlanner.Move m) {
        SyncPlanner.In v = m.video();
        return v.ipad() ? !v.tier().equals("ipad") || !m.backup() || !v.pc() && v.slot() == null : v.tier().equals("ipad");
    }

    public Map<String, Object> proposal() {
        Proposal p = propose();
        List<Map<String, Object>> list = new ArrayList<>();
        for (SyncPlanner.Move move : p.result().moves()) {
            PlacementService.Placed placed = p.byId().get(move.video().id());
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", move.video().id());
            m.put("title", placed.video().getTitle());
            m.put("note", placed.note());
            m.put("size", placed.size());
            m.put("goal", move.video().tier());
            m.put("backup", move.backup());
            m.put("pc", move.video().pc());
            m.put("ipad", move.video().ipad());
            m.put("cloud", move.video().slot() != null);
            m.put("needsIpad", usesIpad(move));
            m.put("seconds", Math.round(seconds(move)));
            m.put("lastSeen", placed.video().getLastWatchedAt());
            list.add(m);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("moves", list);
        out.put("saved", sum(p.result().saved()));
        out.put("alone", sum(p.result().alone()));
        out.put("warnings", p.warnings());
        return out;
    }

    private static Map<String, Object> sum(List<SyncPlanner.In> list) {
        return Map.of("count", list.size(), "bytes", list.stream().mapToLong(SyncPlanner.In::size).sum());
    }

    private double seconds(SyncPlanner.Move m) {
        SyncPlanner.In v = m.video();
        boolean cloud = v.slot() != null, toIpad = v.tier().equals("ipad"), pc = v.pc();
        double s = 4;
        boolean needsPc = v.tier().equals("pc") || toIpad && (!v.ipad() || !m.backup() || !cloud) || v.tier().equals("drive") && !cloud;
        if (needsPc && !pc) s += v.size() / (cloud ? speed(false, v.slot(), DOWN) : READ_IPAD);
        if (toIpad && !v.ipad()) s += v.size() / WRITE_IPAD + v.size() / READ_IPAD;
        else if (toIpad && !m.backup() || v.tier().equals("pc") && v.ipad() && !cloud) s += v.size() / READ_IPAD;
        if (!cloud && (m.backup() || v.tier().equals("drive"))) s += v.size() / drives.connected().stream().mapToDouble(d -> speed(true, d.slot(), UP)).average().orElse(UP);
        return s;
    }

    private final Map<String, double[]> speeds = new HashMap<>(); // { valeur, instant } : l'historique ne se relit pas pour chaque vidéo

    private synchronized double speed(boolean upload, int slot, double fallback) {
        double now = System.currentTimeMillis();
        double[] s = speeds.compute(upload + ":" + slot, (k, old) -> old != null && now - old[1] < 60_000 ? old : new double[]{meter.usual(upload, slot), now});
        return s[0] > 0 ? s[0] : fallback;
    }

    // ------------------------------------------------------------------ actions

    public Map<String, Object> program(List<Long> ids) {
        Set<Long> wanted = new HashSet<>(ids);
        Proposal p = propose();
        List<SyncPlanner.Move> moves = p.result().moves().stream().filter(m -> wanted.contains(m.video().id())).toList();
        if (moves.isEmpty()) throw new IllegalArgumentException("Aucun de ces déplacements n'est encore utile.");
        if (moves.stream().anyMatch(m -> m.video().slot() == null && (m.backup() || m.video().tier().equals("drive")))) queue.checkReady();
        if (ipad.url() == null && moves.stream().anyMatch(SyncService::usesIpad)) {
            throw new IllegalArgumentException("Donne d'abord l'adresse de l'iPad dans les Réglages.");
        }
        synchronized (this) {
            if (currentId != null) throw new IllegalStateException("Une synchro est déjà en cours.");
            start(moves, false);
        }
        return status();
    }

    private void start(List<SyncPlanner.Move> moves, boolean auto) {
        clear();
        List<SyncItem> list = new ArrayList<>();
        for (SyncPlanner.Move m : moves) {
            SyncItem i = new SyncItem();
            i.setVideoId(m.video().id());
            i.setGoal(m.video().tier());
            i.setBackup(m.backup());
            i.setSlot(m.to());
            i.setSize(m.video().size());
            i.setAuto(auto);
            list.add(i);
        }
        items.saveAll(list);
        state = allowed() ? "running" : "scheduled";
        schedule(0);
    }

    // Synchro automatique, appelée par l'horloge des envois.
    private int rounds; // passages faits pendant cette plage
    private long autoAfter; // un Drive ne répondait pas : pas de nouvel essai avant

    /**
     * Au début de chaque plage horaire, décide et lance seule les déplacements. Une liste validée par l'utilisateur
     * passe d'abord, et suffit pour cette fois ; annuler pendant la plage arrête tout jusqu'à la suivante.
     */
    void auto() {
        CloudQueueService.Settings s = queue.settings();
        if (!s.auto() || !s.mode().equals("window") || !queue.onTime() || System.currentTimeMillis() < autoAfter) return;
        String night = s.night(java.time.LocalDateTime.now());
        boolean first;
        long seen;
        synchronized (this) {
            if (currentId != null) return;
            first = !night.equals(config.getConfig().getSyncNight());
            List<SyncItem> all = items.findAllByOrderByIdAsc(), left = pending(all);
            boolean chosen = left.stream().anyMatch(i -> !Boolean.TRUE.equals(i.getAuto()));
            if (first && chosen) {
                noteNight(night);
                return;
            }
            boolean next = rounds < AUTO_ROUNDS && !all.isEmpty() && all.stream().allMatch(i -> i.isDone() && Boolean.TRUE.equals(i.getAuto()));
            if (!first && !next) return;
            seen = ticket;
        }
        Proposal p = propose();
        // Sans la place libre de tous les Drive, le calcul retirerait des copies de secours pour rien.
        if (p.driveOff()) {
            autoAfter = System.currentTimeMillis() + RETRY_SECONDS * 1000L;
            return;
        }
        List<SyncPlanner.Move> moves = p.result().moves().stream().filter(m -> ipad.url() != null || !usesIpad(m)).toList();
        synchronized (this) {
            if (currentId != null || ticket != seen) return; // l'utilisateur ou la synchro a agi entre-temps
            noteNight(night);
            rounds = first ? 1 : rounds + 1;
            if (moves.isEmpty()) {
                rounds = AUTO_ROUNDS;
                if (first) {
                    clear(); // reste d'une nuit passée, devenu inutile
                    ticket++;
                }
                return;
            }
            log.warn("[SYNC] Synchro automatique : {} vidéo(s) à déplacer", moves.size());
            start(moves, true);
        }
    }

    private void noteNight(String night) {
        rounds = AUTO_ROUNDS;
        com.local.ar44.dto.AppConfig c = config.getConfig();
        c.setSyncNight(night);
        config.saveConfig(c);
    }

    /** Sans attendre l'heure. */
    public synchronized Map<String, Object> now() {
        if (pending(items.findAllByOrderByIdAsc()).isEmpty()) throw new IllegalArgumentException("Rien à synchroniser.");
        forced = true;
        later.clear();
        ipadOff = false;
        if (currentId == null) {
            state = "running";
            schedule(0);
        }
        return status();
    }

    /** Oublie la liste. La vidéo en cours s'arrête et garde ses copies. */
    public synchronized Map<String, Object> cancel() {
        if (currentId != null) cancelled = true;
        CloudQueueService.Settings s = queue.settings();
        if (s.mode().equals("window") && queue.onTime()) noteNight(s.night(java.time.LocalDateTime.now()));
        clear();
        ticket++;
        return status();
    }

    /** Nouvelles tailles : la liste validée ne vaut plus rien, une autre sera proposée. */
    public synchronized void changeLimits(Integer pc, Integer pad) {
        if (currentId != null) throw new IllegalStateException("Une synchro est en cours : attends la fin ou annule-la pour changer les tailles.");
        placement.saveLimits(pc, pad);
        clear();
        ticket++;
    }

    private void clear() {
        items.deleteAllInBatch();
        forced = false;
        later.clear();
        ipadOff = network = moved = false;
        busyMs = busyBytes = 0;
        reason = null;
        state = "idle";
    }

    /** L'horaire a changé, ou l'application démarre. */
    synchronized void wake() {
        if (currentId == null) schedule(0);
    }

    synchronized boolean isWorking() { return currentId != null; }

    synchronized boolean isWaiting() { return state.equals("scheduled") || state.equals("waiting"); }

    // ------------------------------------------------------------------ état

    private static List<SyncItem> pending(List<SyncItem> all) {
        return all.stream().filter(i -> !i.isDone() && i.getError() == null).toList();
    }

    public synchronized Map<String, Object> status() {
        List<SyncItem> all = items.findAllByOrderByIdAsc(), left = pending(all);
        long total = all.stream().filter(i -> i.getError() == null).mapToLong(SyncItem::getSize).sum();
        long todo = left.stream().mapToLong(SyncItem::getSize).sum();
        StorageService.StorageJob p = progress;
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("state", left.isEmpty() ? "idle" : state);
        m.put("reason", reason);
        m.put("total", all.size());
        m.put("done", all.stream().filter(SyncItem::isDone).count());
        m.put("left", left.size());
        m.put("leftBytes", todo);
        m.put("pct", total == 0 ? 100 : (total - todo) * 100.0 / total);
        m.put("etaMs", busyBytes > 0 ? Math.round((double) todo * busyMs / busyBytes) : null);
        m.put("startsInMs", state.equals("scheduled") && queue.settings().mode().equals("window") ? queue.untilStart() : null);
        Map<String, Object> current = null;
        if (currentId != null) {
            current = new LinkedHashMap<>();
            current.put("title", currentTitle);
            current.put("doing", doing);
            current.put("bytes", p == null ? 0 : p.bytesDone);
            current.put("size", p == null ? 0 : p.bytesTotal);
            long ms = p == null ? 0 : System.currentTimeMillis() - p.startedAt;
            current.put("speed", ms < 1000 ? 0 : p.bytesDone * 1000 / ms);
        }
        m.put("current", current);
        m.put("removing", removals.left());
        Map<String, Integer> goals = new LinkedHashMap<>();
        left.forEach(i -> goals.merge(i.getGoal(), 1, Integer::sum));
        m.put("goals", goals);
        m.put("errors", all.stream().filter(i -> i.getError() != null).map(i -> Map.of("id", i.getVideoId(),
                "title", videos.findById(i.getVideoId()).map(Video::getTitle).orElse("?"), "error", i.getError())).toList());
        return m;
    }

    // ------------------------------------------------------------------ déroulement

    private boolean allowed() { return forced || queue.onTime(); }

    private void schedule(long seconds) {
        long mine = ++ticket;
        storage.runLater(() -> {
            try {
                step(mine);
            } catch (RuntimeException e) { // base injoignable : la synchro ne doit pas s'arrêter en silence
                log.error("[SYNC] {}", e.getMessage());
                synchronized (this) {
                    currentId = null;
                    if (mine == ticket) schedule(RETRY_SECONDS);
                }
            }
        }, seconds);
    }

    private void step(long mine) {
        SyncItem item;
        synchronized (this) {
            if (mine != ticket) return;
            List<SyncItem> todo = pending(items.findAllByOrderByIdAsc());
            if (todo.isEmpty()) {
                if (!state.equals("idle")) log.warn("[SYNC] Synchro terminée");
                state = "idle";
                reason = null;
                forced = false;
                return;
            }
            if (!allowed()) {
                state = "scheduled";
                reason = null;
                later.clear();
                ipadOff = network = moved = false;
                schedule(CHECK_SECONDS);
                return;
            }
            item = todo.stream().filter(i -> !later.contains(i.getId()) && !(ipadOff && usesIpad(i))).findFirst().orElse(null);
            if (item == null) {
                endOfTurn(todo);
                return;
            }
            state = "running";
            cancelled = false;
            currentTitle = null;
            doing = null;
            currentId = item.getVideoId();
        }
        long start = System.currentTimeMillis();
        Exception problem = null;
        try {
            work(item);
        } catch (Exception e) {
            problem = e;
        }
        synchronized (this) {
            currentId = null;
            progress = null;
            finish(item, problem, System.currentTimeMillis() - start);
            if (ticket == mine) schedule(0);
            else if (cancelled) state = "idle";
        }
    }

    /** Tout ce qui pouvait se faire l'est. Le reste attend l'iPad ou Internet ; s'il manque juste de la place, il s'arrête là. */
    private void endOfTurn(List<SyncItem> todo) {
        if (!moved && !ipadOff && !network) {
            for (SyncItem i : todo) {
                i.setError("Plus assez de place dans les Drive.");
                items.save(i);
            }
            schedule(0);
            return;
        }
        boolean again = moved && !ipadOff && !network;
        later.clear();
        ipadOff = network = moved = false;
        if (!again) state = "waiting";
        schedule(again ? 0 : RETRY_SECONDS);
    }

    private void finish(SyncItem item, Exception problem, long ms) {
        SyncItem fresh = items.findById(item.getId()).orElse(null);
        if (fresh == null || problem instanceof StorageService.PausedException) return; // liste annulée, ou simple pause
        if (problem == null) {
            fresh.setDone(true);
            items.save(fresh);
            moved = true;
            busyMs += ms;
            busyBytes += item.getSize();
            return;
        }
        if (!videos.existsById(item.getVideoId())) { // supprimée pendant le déplacement
            items.delete(fresh);
            return;
        }
        String message = problem.getMessage() == null ? problem.getClass().getSimpleName() : problem.getMessage();
        if (problem instanceof IpadOff || problem instanceof CloudQueueService.NoRoom || problem instanceof CloudQueueService.Offline
                || problem instanceof CloudQueueService.Blocked || problem instanceof CloudAccount.OfflineException) {
            later.add(item.getId());
            if (problem instanceof CloudQueueService.NoRoom) return;
            if (problem instanceof IpadOff) ipadOff = true;
            else network = true;
            reason = message;
            return;
        }
        fresh.setError(message.length() > 1000 ? message.substring(0, 1000) : message);
        items.save(fresh);
        log.warn("[SYNC] Vidéo {} laissée où elle est : {}", item.getVideoId(), message);
    }

    // ------------------------------------------------------------------ une vidéo

    private Video now(Long id) {
        return videos.findById(id).orElse(null);
    }

    private boolean onPc(Video v) { return !Boolean.TRUE.equals(v.getExported()) && storage.hasLocalFile(v); }

    /** Sans l'iPad, ce travail ne peut pas avancer. */
    private boolean usesIpad(SyncItem i) {
        Video v = now(i.getVideoId());
        if (v == null) return false;
        if (!v.isOnIpad()) return i.getGoal().equals("ipad");
        return !i.getGoal().equals("ipad") || !i.isBackup() || !onPc(v) && !v.isInCloud();
    }

    private void check() {
        if (cancelled) throw new CancellationException("annulée");
        if (storage.hasWaiting() || !allowed()) throw new StorageService.PausedException();
    }

    private StorageService.StorageJob phase(String name, long size) {
        doing = name;
        return progress = new StorageService.StorageJob("sync", 1, size);
    }

    private void work(SyncItem item) throws Exception {
        Video v = now(item.getVideoId());
        if (v == null) return; // supprimée depuis
        currentTitle = v.getTitle();
        if (v.isInCloud() && temps.existsByVideoIdAndReleasedFalse(v.getId())) {
            throw new IOException("elle sert à une playlist ou à une lecture : laissée où elle est");
        }
        switch (item.getGoal()) {
            case "pc" -> {
                v = bring(v);
                if (v.isOnIpad()) v = removeFromIpad(v);
                if (v.getCloudFileId() != null) {
                    phase("Copie du Drive retirée", 0);
                    storage.removeCloud(v);
                }
            }
            case "drive" -> {
                if (!v.isInCloud()) v = bring(v);
                if (onPc(v)) v = send(v, item);
                if (v.isOnIpad()) removeFromIpad(v);
            }
            default -> {
                if (item.isBackup()) {
                    if (!v.isOnIpad()) v = copyToIpad(v);
                    if (!v.isInCloud()) v = bring(v);
                    if (onPc(v)) send(v, item);
                } else {
                    if (!v.isOnIpad()) v = copyToIpad(v);
                    else if (onPc(v) || v.isInCloud()) {
                        v = bring(v);
                        if (!same(v, onIpad(v))) throw new IOException("la copie de l'iPad est différente : rien n'a été retiré");
                    }
                    if (onPc(v)) storage.keepOnlyOnIpad(v);
                }
            }
        }
    }

    private Video again(Video v) throws IOException {
        Video fresh = now(v.getId());
        if (fresh == null || !Objects.equals(fresh.getFileName(), v.getFileName())) throw new IOException("vidéo modifiée pendant la synchro");
        return fresh;
    }

    /** La vidéo est sur le PC, rapportée de Drive ou de l'iPad s'il le faut. */
    private Video bring(Video v) throws Exception {
        if (onPc(v)) return v;
        if (v.isInCloud()) {
            storage.bringFromCloud(v, phase("Retour depuis Drive", v.getCloudSize()), this::check);
        } else if (v.isOnIpad()) {
            IpadService.Item item = onIpad(v);
            StorageService.StorageJob j = phase("Retour depuis l'iPad", item.size());
            try (InputStream in = new IpadStream(item, j)) {
                storage.restoreFromIpad(v.getId(), in);
            }
        }
        v = again(v);
        if (!onPc(v)) throw new IOException("elle n'est pas revenue sur le PC");
        return v;
    }

    /** Copie vérifiée dans un Drive, puis fichier du PC retiré. */
    private Video send(Video v, SyncItem item) throws Exception {
        int slot = queue.driveFor(v, item.getSlot(), DRIVE_MARGIN);
        boolean fresh = !v.isInCloud();
        try {
            storage.copyToCloud(v, slot, phase("Envoi dans Drive", Math.max(0, storage.sizeOf(v))), this::check);
        } catch (CancellationException e) {
            storage.abandonStarted(v.getId());
            throw e;
        }
        if (fresh) meter.file(true, slot, true);
        storage.removeLocal(v);
        return again(v);
    }

    private Map<Long, IpadService.Item> ipadFiles() throws IpadOff {
        try {
            return ipad.list(0);
        } catch (IOException e) {
            throw new IpadOff(e.getMessage());
        }
    }

    private IpadService.Item onIpad(Video v) throws IOException {
        IpadService.Item item = ipadFiles().get(v.getId());
        if (item == null) throw new IOException("elle n'est plus dans le dossier partagé de l'iPad");
        return item;
    }

    private Video copyToIpad(Video v) throws Exception {
        ipadFiles(); // avant de la rapporter de Drive pour rien
        v = bring(v);
        long size = storage.sizeOf(v);
        IpadService.Item old = ipadFiles().get(v.getId());
        if (old == null || old.size() != size || !same(v, old)) {
            StorageService.StorageJob j = phase("Copie sur l'iPad", size);
            String path = old != null ? old.path() : "/" + IpadService.fileName(v, notes.views().note(v));
            try (InputStream in = storage.openPlain(v)) {
                ipad.put(path, in, size, n -> {
                    j.bytesDone = n;
                    check();
                });
            } catch (IOException e) {
                ipadFiles(); // IpadOff s'il est parti
                throw e;
            }
            if (!same(v, onIpad(v))) throw new IOException("arrivée abîmée sur l'iPad : à refaire");
        }
        again(v);
        placement.markIpad(v, true);
        return again(v);
    }

    /** Efface de l'iPad une vidéo dont une autre copie est sûre. */
    private Video removeFromIpad(Video v) throws Exception {
        IpadService.Item item = ipadFiles().get(v.getId());
        if (item != null) {
            if (onPc(v)) {
                if (!v.isInCloud() && !same(v, item)) throw new IOException("le fichier du PC et celui de l'iPad sont différents : rien n'a été effacé");
            } else if (!v.isInCloud() || !drives.of(v).exists(v.getCloudFileId(), CloudCrypto.encryptedSize(v.getCloudSize()))) {
                throw new IOException("sa copie dans Drive est introuvable : gardée sur l'iPad");
            }
            phase("Retrait de l'iPad", 0);
            ipad.delete(item);
        } else if (!onPc(v) && !v.isInCloud()) {
            throw new IOException("elle n'est plus dans le dossier partagé de l'iPad");
        }
        placement.markIpad(v, false);
        return again(v);
    }

    /** Le fichier du PC et celui de l'iPad sont identiques, du début à la fin. */
    private boolean same(Video v, IpadService.Item item) throws IOException {
        if (item.size() != storage.sizeOf(v)) return false;
        StorageService.StorageJob j = phase("Comparaison PC et iPad", item.size());
        try (InputStream a = storage.openPlain(v); IpadStream b = new IpadStream(item, j)) {
            byte[] x;
            do {
                x = b.readNBytes(1024 * 1024);
                if (!Arrays.equals(x, a.readNBytes(1024 * 1024))) return false;
            } while (x.length > 0);
            return true;
        }
    }

    /** Fichier de l'iPad lu par morceaux ; un morceau coupé est redemandé. */
    private class IpadStream extends InputStream {
        private final IpadService.Item item;
        private final StorageService.StorageJob job;
        private byte[] part = new byte[0];
        private int at;
        private long next;

        IpadStream(IpadService.Item item, StorageService.StorageJob job) {
            this.item = item;
            this.job = job;
        }

        private void more() throws IOException {
            check();
            int size = (int) Math.min(PART, item.size() - next);
            for (int tries = 1; ; tries++) {
                try (InputStream in = ipad.open(item, next, next + size - 1)) {
                    part = in.readNBytes(size);
                    if (part.length != size) throw new IOException("lecture coupée sur l'iPad");
                    break;
                } catch (IOException e) {
                    ipadFiles(); // IpadOff s'il est parti
                    if (tries == PART_TRIES) throw e;
                    try {
                        Thread.sleep(2000);
                    } catch (InterruptedException x) {
                        Thread.currentThread().interrupt();
                        throw e;
                    }
                }
            }
            next += size;
            job.bytesDone = next;
            at = 0;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (len == 0) return 0;
            if (at == part.length) {
                if (next >= item.size()) return -1;
                more();
            }
            int n = Math.min(len, part.length - at);
            System.arraycopy(part, at, b, off, n);
            at += n;
            return n;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
        }
    }
}
