package com.local.ar44.service;

import com.local.ar44.dto.AppConfig;
import com.local.ar44.dto.Creator;
import com.local.ar44.dto.PlaylistItem;
import com.local.ar44.dto.TempDownload;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.PlaylistItemRepository;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.file.*;
import java.time.LocalDateTime;
import java.util.*;
import java.security.MessageDigest;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;

/**
 * Gestion de l'espace disque : statistiques d'occupation, export de vidéos vers un autre disque
 * (la fiche reste dans l'application, marquée « exportée ») et réintégration des fichiers revenus.
 * Les fichiers gardent leur nom (déjà brouillé) : c'est ce nom qui permet de les reconnaître au retour.
 */
@Slf4j
@Service
public class StorageService {

    private final VideoRepository videoRepository;
    private final AppConfigService appConfigService;
    private static final String CLOUD = "Google Drive"; // valeur de exportedTo pour une vidéo expédiée, quel que soit le compte

    private final CloudAccounts drives;
    private final CloudKeyService cloudKeys;
    private final TransferMeter meter;
    private final TempDownloadRepository tempDownloads;
    private final PlaylistItemRepository playlistItems;
    private final ObjectMapper json;
    private final AtomicInteger waiting = new AtomicInteger(); // opérations qui attendent la fin d'un envoi
    private final Path videosDir;
    private final Path thumbnailsDir;
    private final ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "storage-job");
        t.setDaemon(true);
        return t;
    });

    private volatile StorageJob job;

    public StorageService(VideoRepository videoRepository,
                          AppConfigService appConfigService,
                          CloudAccounts drives,
                          CloudKeyService cloudKeys,
                          TransferMeter meter,
                          TempDownloadRepository tempDownloads,
                          PlaylistItemRepository playlistItems,
                          ObjectMapper json,
                          @Value("${app.videos.dir}") String videosDir,
                          @Value("${app.thumbnails.dir}") String thumbnailsDir) {
        this.videoRepository = videoRepository;
        this.appConfigService = appConfigService;
        this.drives = drives;
        this.meter = meter;
        this.tempDownloads = tempDownloads;
        this.playlistItems = playlistItems;
        this.json = json;
        this.cloudKeys = cloudKeys;
        this.videosDir = Paths.get(videosDir).toAbsolutePath();
        this.thumbnailsDir = Paths.get(thumbnailsDir).toAbsolutePath();
    }

    // ------------------------------------------------------------------ réglages

    public Path trashDir() {
        return Paths.get(System.getProperty("user.dir"), "a_supprimer").toAbsolutePath();
    }

    public Path defaultReturnDir() {
        return Paths.get(System.getProperty("user.dir"), "a_reintegrer").toAbsolutePath();
    }

    private Path exportDir() {
        String dir = appConfigService.getConfig().getExportDir();
        return dir == null || dir.isBlank() ? null : Paths.get(dir.trim()).toAbsolutePath();
    }

    private Path returnDir() {
        String dir = appConfigService.getConfig().getReturnDir();
        return dir == null || dir.isBlank() ? defaultReturnDir() : Paths.get(dir.trim()).toAbsolutePath();
    }

    public Map<String, Object> settings() {
        Map<String, Object> m = new LinkedHashMap<>();
        Path export = exportDir();
        Path ret = returnDir();
        m.put("exportDir", export == null ? "" : export.toString());
        m.put("exportDirAvailable", export != null && Files.isDirectory(export));
        m.put("returnDir", ret.toString());
        m.put("returnDirAvailable", Files.isDirectory(ret));
        m.put("defaultReturnDir", defaultReturnDir().toString());
        m.put("videosDir", videosDir.toString());
        return m;
    }

    public Map<String, Object> saveSettings(String exportDir, String returnDir) {
        AppConfig config = appConfigService.getConfig();
        if (exportDir != null) {
            String d = exportDir.trim();
            if (!d.isEmpty()) {
                Path p = Paths.get(d).toAbsolutePath();
                if (p.normalize().equals(videosDir.normalize())) {
                    throw new IllegalArgumentException("Le dossier d'export doit être différent du dossier des vidéos.");
                }
                try {
                    Files.createDirectories(p);
                } catch (IOException e) {
                    throw new IllegalArgumentException("Dossier d'export inaccessible : " + p);
                }
            }
            config.setExportDir(d.isEmpty() ? null : d);
        }
        if (returnDir != null) {
            String d = returnDir.trim();
            config.setReturnDir(d.isEmpty() ? null : d);
        }
        appConfigService.saveConfig(config);
        try {
            Files.createDirectories(returnDir());
        } catch (IOException ignored) {
            // le dossier de retour sera créé plus tard
        }
        return settings();
    }

    // ------------------------------------------------------------------ statistiques

    /** Taille du fichier de chaque vidéo présente sur le disque (taille enregistrée pour les exportées). */
    public Map<Long, Long> sizes() {
        Map<Long, Long> sizes = new HashMap<>();
        for (Video v : videoRepository.findAll()) {
            long size = sizeOf(v);
            if (size >= 0) sizes.put(v.getId(), size);
        }
        return sizes;
    }

    long sizeOf(Video v) {
        if (Boolean.TRUE.equals(v.getExported())) return v.getExportedSize() == null ? -1 : v.getExportedSize();
        if (v.getFileName() == null) return -1;
        try {
            return Files.size(videosDir.resolve(v.getFileName()));
        } catch (Exception e) {
            return -1;
        }
    }

    public Map<String, Object> overview() {
        List<Video> videos = videoRepository.findAll();
        Set<String> knownFiles = new HashSet<>();

        long libraryBytes = 0, archivedBytes = 0, favoriteBytes = 0, exportedBytes = 0;
        int libraryCount = 0, archivedCount = 0, favoriteCount = 0, exportedCount = 0, missingCount = 0;
        // { octets, nombre } : Drive + PC, Drive seulement, S3 + PC, S3 seulement
        long[] drivePc = new long[2], drive = new long[2], s3Pc = new long[2], s3 = new long[2];
        Map<String, long[]> byCreator = new HashMap<>();
        List<Map<String, Object>> biggest = new ArrayList<>();

        for (Video v : videos) {
            if (v.getFileName() != null) knownFiles.add(v.getFileName());
            boolean exported = Boolean.TRUE.equals(v.getExported());
            long size = sizeOf(v);
            if (v.isInCloud()) {
                boolean local = !exported && size >= 0;
                long[] at = CloudAccounts.isS3(v.cloudSlot()) ? (local ? s3Pc : s3) : (local ? drivePc : drive);
                at[0] += v.getCloudSize();
                at[1]++;
                if (!local && (CLOUD.equals(v.getExportedTo()) || !exported)) continue;
            }
            if (exported) {
                exportedCount++;
                exportedBytes += Math.max(0, size);
                continue;
            }
            if (size < 0) {
                missingCount++;
                continue;
            }
            libraryCount++;
            libraryBytes += size;
            if (Boolean.TRUE.equals(v.getArchived())) {
                archivedCount++;
                archivedBytes += size;
            }
            if (Boolean.TRUE.equals(v.getFavorite())) {
                favoriteCount++;
                favoriteBytes += size;
            }
            Set<Creator> creators = v.getCreators();
            if (creators == null || creators.isEmpty()) {
                byCreator.computeIfAbsent("Sans créateur", k -> new long[2]);
                long[] a = byCreator.get("Sans créateur");
                a[0] += size;
                a[1]++;
            } else {
                for (Creator c : creators) {
                    long[] a = byCreator.computeIfAbsent(c.getName(), k -> new long[2]);
                    a[0] += size;
                    a[1]++;
                }
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", v.getId());
            item.put("title", v.getTitle());
            item.put("size", size);
            item.put("durationMs", v.getDurationMs());
            biggest.add(item);
        }
        biggest.sort((a, b) -> Long.compare((Long) b.get("size"), (Long) a.get("size")));

        // Fichiers présents dans le dossier mais inconnus de l'application.
        long orphanBytes = 0;
        int orphanCount = 0;
        if (Files.isDirectory(videosDir)) {
            try (DirectoryStream<Path> stream = Files.newDirectoryStream(videosDir)) {
                for (Path p : stream) {
                    if (!Files.isRegularFile(p) || knownFiles.contains(p.getFileName().toString())) continue;
                    try {
                        orphanBytes += Files.size(p);
                        orphanCount++;
                    } catch (IOException ignored) {
                        // fichier verrouillé : ignoré
                    }
                }
            } catch (IOException e) {
                log.warn("[STORAGE] Lecture du dossier vidéos impossible : {}", e.getMessage());
            }
        }

        long[] trash = folderSize(trashDir());
        long[] thumbs = folderSize(thumbnailsDir);
        long[] returned = folderSize(returnDir());

        Map<String, Object> m = new LinkedHashMap<>();
        m.put("videosDisk", diskInfo(videosDir));
        Path export = exportDir();
        m.put("exportDisk", export != null && Files.isDirectory(export) ? diskInfo(export) : null);
        m.put("library", Map.of("bytes", libraryBytes, "count", libraryCount));
        m.put("archived", Map.of("bytes", archivedBytes, "count", archivedCount));
        m.put("favorites", Map.of("bytes", favoriteBytes, "count", favoriteCount));
        m.put("exported", Map.of("bytes", exportedBytes, "count", exportedCount));
        m.put("missing", Map.of("count", missingCount));
        // Où sont les vidéos : chacune n'est que dans un cloud, avec ou sans le fichier du PC.
        Map<String, Object> places = new LinkedHashMap<>();
        places.put("pc", Map.of("bytes", libraryBytes - drivePc[0] - s3Pc[0], "count", libraryCount - drivePc[1] - s3Pc[1]));
        places.put("drivePc", Map.of("bytes", drivePc[0], "count", drivePc[1]));
        places.put("drive", Map.of("bytes", drive[0], "count", drive[1]));
        places.put("s3Pc", Map.of("bytes", s3Pc[0], "count", s3Pc[1]));
        places.put("s3", Map.of("bytes", s3[0], "count", s3[1]));
        m.put("places", places);
        m.put("orphans", Map.of("bytes", orphanBytes, "count", orphanCount));
        m.put("trash", Map.of("bytes", trash[0], "count", trash[1], "path", trashDir().toString()));
        m.put("thumbnails", Map.of("bytes", thumbs[0], "count", thumbs[1]));
        m.put("returnFolder", Map.of("bytes", returned[0], "count", returned[1]));
        m.put("topCreators", byCreator.entrySet().stream()
                .sorted((a, b) -> Long.compare(b.getValue()[0], a.getValue()[0]))
                .limit(10)
                .map(e -> Map.<String, Object>of("name", e.getKey(), "bytes", e.getValue()[0], "count", e.getValue()[1]))
                .toList());
        m.put("biggest", biggest.subList(0, Math.min(10, biggest.size())));
        m.put("settings", settings());
        return m;
    }

    private Map<String, Object> diskInfo(Path dir) {
        Map<String, Object> m = new LinkedHashMap<>();
        try {
            FileStore store = Files.getFileStore(dir);
            m.put("path", dir.toString());
            m.put("root", dir.getRoot() == null ? dir.toString() : dir.getRoot().toString());
            m.put("total", store.getTotalSpace());
            m.put("free", store.getUsableSpace());
        } catch (IOException e) {
            m.put("path", dir.toString());
            m.put("error", e.getMessage());
        }
        return m;
    }

    private long[] folderSize(Path dir) {
        long[] r = new long[2];
        if (!Files.isDirectory(dir)) return r;
        try (Stream<Path> walk = Files.walk(dir)) {
            walk.filter(Files::isRegularFile).forEach(p -> {
                try {
                    r[0] += Files.size(p);
                    r[1]++;
                } catch (IOException ignored) {
                    // ignoré
                }
            });
        } catch (IOException | UncheckedIOException e) {
            log.warn("[STORAGE] Taille de {} impossible : {}", dir, e.getMessage());
        }
        return r;
    }

    /** Vidéos exportées, avec l'endroit où leur fichier est retrouvé. */
    public List<Map<String, Object>> exportedList() {
        Path ret = returnDir();
        Path export = exportDir();
        List<Map<String, Object>> list = new ArrayList<>();
        for (Video v : videoRepository.findAll()) {
            if (!Boolean.TRUE.equals(v.getExported()) || CLOUD.equals(v.getExportedTo())) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", v.getId());
            m.put("title", v.getTitle());
            m.put("size", v.getExportedSize());
            m.put("exportedAt", v.getExportedAt());
            m.put("exportedTo", v.getExportedTo());
            m.put("location", locate(v, ret, export).getKey());
            list.add(m);
        }
        list.sort(Comparator.comparing(m -> String.valueOf(m.get("exportedAt")), Comparator.reverseOrder()));
        return list;
    }

    /** Vidéos ayant une copie dans le cloud, encore sur ce PC ou non. */
    public List<Map<String, Object>> cloudList() {
        Set<Long> temporary = new HashSet<>();
        for (TempDownload t : tempDownloads.findAll()) if (!t.isReleased()) temporary.add(t.getVideoId());
        List<Map<String, Object>> list = new ArrayList<>();
        for (Video v : videoRepository.findAll()) {
            if (v.getCloudFileId() == null) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", v.getId());
            m.put("title", v.getTitle());
            m.put("size", v.getCloudSize());
            m.put("sentAt", v.getCloudAt());
            m.put("local", !Boolean.TRUE.equals(v.getExported()) && hasLocalFile(v));
            m.put("outdated", !v.isInCloud());
            m.put("account", v.cloudSlot());
            m.put("temporary", temporary.contains(v.getId()));
            list.add(m);
        }
        list.sort(Comparator.comparing(m -> String.valueOf(m.get("sentAt")), Comparator.reverseOrder()));
        return list;
    }

    /** { bytes, seconds } pour télécharger ces vidéos du cloud ; seconds vaut 0 si la vitesse n'est pas connue. */
    public Map<String, Long> downloadTime(List<Long> ids) {
        long bytes = 0;
        double seconds = 0;
        boolean known = true;
        Map<Integer, Long> speeds = new HashMap<>();
        for (Video v : videoRepository.findAllById(ids)) {
            if (!v.isInCloud() || hasLocalFile(v)) continue;
            long speed = speeds.computeIfAbsent(v.cloudSlot(), meter::usualDown);
            bytes += v.getCloudSize();
            if (speed > 0) seconds += (double) v.getCloudSize() / speed;
            else known = false;
        }
        return Map.of("bytes", bytes, "seconds", known ? (long) Math.ceil(seconds) : 0L);
    }

    boolean hasLocalFile(Video v) {
        return v.getFileName() != null && Files.isRegularFile(videosDir.resolve(v.getFileName()));
    }

    /** Où se trouve le fichier d'une vidéo exportée : library | return | export | cloud | missing. */
    private Map.Entry<String, Path> locate(Video v, Path ret, Path export) {
        String name = v.getFileName();
        if (name == null) return Map.entry("missing", Paths.get(""));
        Path inLibrary = videosDir.resolve(name);
        if (Files.isRegularFile(inLibrary)) return Map.entry("library", inLibrary);
        if (ret != null) {
            Path p = ret.resolve(name);
            if (Files.isRegularFile(p)) return Map.entry("return", p);
        }
        if (export != null) {
            Path p = export.resolve(name);
            if (Files.isRegularFile(p)) return Map.entry("export", p);
        }
        if (v.getExportedTo() != null) {
            Path p = Paths.get(v.getExportedTo()).resolve(name);
            if (Files.isRegularFile(p)) return Map.entry("export", p);
        }
        if (v.isInCloud()) return Map.entry("cloud", Paths.get(""));
        return Map.entry("missing", Paths.get(""));
    }

    // ------------------------------------------------------------------ tâches

    public synchronized StorageJob startExport(List<Long> ids) {
        ensureIdle();
        Path export = exportDir();
        if (export == null) throw new IllegalArgumentException("Choisis d'abord le dossier d'export (sur l'autre disque).");
        try {
            Files.createDirectories(export);
        } catch (IOException e) {
            throw new IllegalArgumentException("Dossier d'export inaccessible : " + export + " (disque branché ?)");
        }
        List<Video> videos = videoRepository.findAllById(ids).stream()
                .filter(v -> !Boolean.TRUE.equals(v.getExported()) && v.getFileName() != null)
                .toList();
        if (videos.isEmpty()) throw new IllegalArgumentException("Aucune vidéo à exporter.");
        long needed = videos.stream().mapToLong(this::sizeOf).filter(s -> s > 0).sum();
        try {
            long free = Files.getFileStore(export).getUsableSpace();
            if (!sameStore(videosDir, export) && needed > free) {
                throw new IllegalArgumentException("Pas assez de place sur le disque d'export : il faut "
                        + human(needed) + ", il reste " + human(free) + ".");
            }
        } catch (IOException ignored) {
            // on tente quand même
        }
        StorageJob j = new StorageJob("export", videos.size(), needed);
        job = j;
        submit(j, () -> runExport(j, videos, export));
        return j;
    }

    /** Remet des vidéos sur le PC à la demande de l'utilisateur : elles y restent. */
    public StorageJob startReintegrate(List<Long> ids) {
        return startReintegrate(ids, null);
    }

    /**
     * Télécharge les vidéos d'une playlist (toutes, ou ids) qui ne sont que dans le cloud. Elles quitteront le
     * PC à la suppression de la playlist, sauf si une autre les a aussi demandées.
     */
    public synchronized StorageJob startPlaylistDownload(Long playlistId, List<Long> ids) {
        List<Video> inPlaylist = playlistItems.findByPlaylistIdOrderByPositionAsc(playlistId).stream().map(PlaylistItem::getVideo)
                .filter(v -> ids.isEmpty() || ids.contains(v.getId())).toList();
        List<Long> away = inPlaylist.stream().filter(v -> Boolean.TRUE.equals(v.getExported()) && v.isInCloud()).map(Video::getId).toList();
        if (away.isEmpty()) throw new IllegalArgumentException("Aucune vidéo de cette playlist n'est à télécharger.");
        StorageJob j = startReintegrate(away, playlistId);
        // Déjà là pour une autre playlist : celle-ci en a besoin aussi.
        inPlaylist.stream().filter(v -> !away.contains(v.getId()) && tempDownloads.existsByVideoIdAndReleasedFalse(v.getId()))
                .forEach(v -> hold(v.getId(), playlistId));
        return j;
    }

    /**
     * Télécharge des vidéos du cloud pour une lecture en cours (player négatif, voir TempDownload), dans l'ordre
     * donné. null s'il n'y a rien à télécharger.
     */
    public synchronized StorageJob startPlayerDownload(Long player, List<Long> ids) {
        Map<Long, Video> byId = new HashMap<>();
        videoRepository.findAllById(ids).forEach(v -> byId.put(v.getId(), v));
        List<Long> away = ids.stream().distinct().filter(id -> {
            Video v = byId.get(id);
            return v != null && Boolean.TRUE.equals(v.getExported()) && v.isInCloud();
        }).toList();
        StorageJob j = away.isEmpty() ? null : startReintegrate(away, player);
        // Déjà là pour une playlist ou une autre lecture : celle-ci en a besoin aussi.
        byId.keySet().stream().filter(id -> !away.contains(id) && tempDownloads.existsByVideoIdAndReleasedFalse(id))
                .forEach(id -> hold(id, player));
        return j;
    }

    private void hold(Long videoId, Long playlistId) {
        TempDownload t = tempDownloads.findByVideoIdAndPlaylistId(videoId, playlistId).orElseGet(TempDownload::new);
        if (t.getId() != null && !t.isReleased()) return;
        t.setReleased(false); // une lecture peut redemander une vidéo qu'elle avait libérée
        t.setVideoId(videoId);
        t.setPlaylistId(playlistId);
        t.setCreatedAt(LocalDateTime.now());
        tempDownloads.save(t);
    }

    /** Ces vidéos ne sont plus liées à une playlist : elles restent sur le PC. */
    public void keepOnPc(List<Long> ids) {
        ids.forEach(tempDownloads::deleteByVideoId);
    }

    private synchronized StorageJob startReintegrate(List<Long> ids, Long playlistId) {
        ensureIdle();
        Path ret = returnDir();
        Path export = exportDir();
        List<Video> candidates = (ids == null || ids.isEmpty() ? videoRepository.findAll() : videoRepository.findAllById(ids))
                .stream()
                // Un fichier local disparu dont le cloud a une copie se récupère aussi.
                .filter(v -> Boolean.TRUE.equals(v.getExported()) || (v.isInCloud() && !hasLocalFile(v))).toList();
        boolean onlyReturnFolder = ids == null || ids.isEmpty();
        if (!onlyReturnFolder) candidates = candidates.stream().sorted(Comparator.comparingInt(v -> ids.indexOf(v.getId()))).toList();
        List<Map.Entry<Video, Path>> found = new ArrayList<>();
        long bytes = 0, fromCloud = 0;
        for (Video v : candidates) {
            Map.Entry<String, Path> loc = locate(v, ret, export);
            if (loc.getKey().equals("missing")) continue;
            if (onlyReturnFolder && !loc.getKey().equals("return") && !loc.getKey().equals("library")) continue;
            found.add(Map.entry(v, loc.getValue()));
            if (loc.getKey().equals("cloud")) {
                bytes += v.getCloudSize();
                fromCloud += v.getCloudSize();
                continue;
            }
            try {
                bytes += Files.size(loc.getValue());
            } catch (IOException ignored) {
                // taille inconnue
            }
        }
        if (found.isEmpty()) {
            throw new IllegalArgumentException(onlyReturnFolder
                    ? "Aucune vidéo exportée trouvée dans le dossier de retour : " + ret
                    : "Fichier introuvable (dossier de retour ou disque d'export non branché).");
        }
        // Toute la liste doit tenir : mieux vaut le dire avant que de s'arrêter au milieu.
        try {
            Files.createDirectories(videosDir);
            long free = Files.getFileStore(videosDir).getUsableSpace();
            if (fromCloud > 0 && fromCloud + 200L * 1024 * 1024 > free) {
                throw new IllegalArgumentException("Pas assez de place sur le PC : il faut " + human(fromCloud) + ", il reste " + human(free) + ".");
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("Dossier des vidéos inaccessible : " + e.getMessage());
        }
        if (playlistId != null) {
            found.stream().filter(e -> e.getValue().toString().isEmpty()).forEach(e -> hold(e.getKey().getId(), playlistId));
        }
        StorageJob j = new StorageJob("reintegrate", found.size(), bytes);
        job = j;
        submit(j, () -> runReintegrate(j, found, playlistId));
        return j;
    }

    /** Supprime la copie du cloud, seulement si la vidéo existe ailleurs (ce PC ou disque d'export). */
    public synchronized StorageJob startCloudRemove(List<Long> ids) {
        ensureIdle();
        if (!drives.isConnected()) throw new IllegalArgumentException("Connecte d'abord un compte cloud.");
        List<Video> videos = videoRepository.findAllById(ids).stream().filter(v -> v.getCloudFileId() != null).toList();
        if (videos.isEmpty()) throw new IllegalArgumentException("Aucune de ces vidéos n'est dans le cloud.");
        StorageJob j = new StorageJob("cloud-remove", videos.size(), 0);
        job = j;
        submit(j, () -> runCloudRemove(j, videos));
        return j;
    }

    private void submit(StorageJob j, Runnable task) {
        runNext(() -> {
            j.started = true;
            task.run();
        });
    }

    /** Même fil que CloudQueueService : l'envoi en cours se met de côté puis reprend après. */
    void runNext(Runnable task) {
        waiting.incrementAndGet();
        executor.submit(() -> {
            waiting.decrementAndGet();
            try {
                task.run();
            } catch (RuntimeException e) {
                log.error("[STORAGE] Opération interrompue", e);
            }
        });
    }

    boolean hasWaiting() { return waiting.get() > 0; }

    boolean isBusy() { return job != null && !job.finished; }

    void runLater(Runnable task, long seconds) {
        executor.schedule(task, seconds, TimeUnit.SECONDS);
    }

    private void ensureIdle() {
        if (job != null && !job.finished) throw new IllegalStateException("Une opération est déjà en cours.");
    }

    public Map<String, Object> currentJob() {
        return job == null ? null : job.toMap();
    }

    private void runExport(StorageJob j, List<Video> videos, Path export) {
        for (Video v : videos) {
            j.current = v.getTitle();
            Path source = videosDir.resolve(v.getFileName());
            Path target = export.resolve(v.getFileName());
            try {
                if (!Files.isRegularFile(source)) throw new IOException("fichier absent du dossier des vidéos");
                long size = Files.size(source);
                moveFile(source, target, j);
                Video fresh = videoRepository.findById(v.getId()).orElse(v);
                fresh.setExported(true);
                fresh.setExportedAt(LocalDateTime.now());
                fresh.setExportedSize(size);
                fresh.setExportedTo(export.toString());
                videoRepository.save(fresh);
                j.ok++;
                log.info("[STORAGE] Exportée : {} -> {}", v.getId(), target);
            } catch (Exception e) {
                j.errors.add(v.getTitle() + " : " + e.getMessage());
                log.warn("[STORAGE] Export impossible pour {} : {}", v.getId(), e.getMessage());
            }
            j.done++;
        }
        j.finish();
    }

    /** Copie vérifiée (taille et empreinte contrôlées par le service) ; rien à renvoyer si le cloud a déjà ce contenu. */
    void copyToCloud(Video v, int account, StorageJob j, Runnable checkCancelled) throws Exception {
        CloudAccount drive = drives.get(account);
        Path source = videosDir.resolve(v.getFileName());
        if (!Files.isRegularFile(source)) throw new IOException("fichier absent du dossier des vidéos");
        long size = Files.size(source);
        long total = CloudCrypto.encryptedSize(size);
        if (v.isInCloud() && v.cloudSlot() == account && v.getCloudSize() == size && drive.exists(v.getCloudFileId(), total)
                && sha256(source).equals(v.getCloudSha256())) return;

        CloudAccount.Uploaded up;
        String sha256, md5;
        while (true) {
            Started old = started(v);
            if (old != null && old.account() != account) {
                abandonStarted(v.getId());
                old = null;
            }
            byte[] key = cloudKeys.key();
            byte[] salt = old == null ? CloudCrypto.newSalt() : HexFormat.of().parseHex(old.salt());
            long modified = Files.getLastModifiedTime(source).toMillis();
            String keyId = HexFormat.of().formatHex(CloudCrypto.fingerprint(key));
            String[] session = {old == null ? null : old.session()};
            try (CloudCrypto.EncryptingStream in = new CloudCrypto.EncryptingStream(Files.newInputStream(source), size, key, salt)) {
                up = drive.upload(in, total, v.getId(), sent -> {
                    j.bytesDone = Math.min(size, sent);
                    noteStarted(v, new Started(account, v.getFileName(), size, modified, keyId, HexFormat.of().formatHex(salt), session[0], j.bytesDone));
                    if (sent < total) checkCancelled.run();
                }, session[0], s -> session[0] = s);
                sha256 = HexFormat.of().formatHex(in.sha256());
                md5 = HexFormat.of().formatHex(in.md5());
                forgetStarted(v.getId());
                break;
            } catch (PausedException | CloudAccount.OfflineException e) {
                throw e; // reprendra là où il en est
            } catch (CloudAccount.SessionExpired e) {
                abandonStarted(v.getId());
                if (old == null) throw e;
                j.bytesDone = 0;
            } catch (Exception e) {
                if (!(e instanceof CloudAccount.ServiceException d && d.status == 401)) abandonStarted(v.getId());
                throw e;
            }
        }
        String previous;
        int previousAccount;
        try {
            if (up.id().isEmpty() || up.size() != total || (up.md5() != null && !md5.equalsIgnoreCase(up.md5()))) {
                throw new IOException("le fichier reçu par le cloud est différent");
            }
            Video fresh = videoRepository.findById(v.getId()).orElseThrow(() -> new IOException("vidéo supprimée pendant l'envoi"));
            if (!v.getFileName().equals(fresh.getFileName())) throw new IOException("fichier remplacé pendant l'envoi");
            previous = fresh.getCloudFileId();
            previousAccount = fresh.cloudSlot();
            fresh.setCloudAccount(account);
            fresh.setCloudFileId(up.id());
            fresh.setCloudSha256(sha256);
            fresh.setCloudSize(size);
            fresh.setCloudAt(LocalDateTime.now());
            fresh.setCloudForFile(fresh.getFileName());
            videoRepository.save(fresh);
        } catch (Exception e) {
            discardCloudFile(account, up.id());
            throw e;
        }
        discardCloudFile(previousAccount, previous); // ancienne version, remplacée
    }

    /** Avant de changer de cloud : le fichier est sur ce PC (récupéré s'il le faut) et identique à la copie qui sera supprimée. */
    void fetchToMove(Video v, StorageJob j, Runnable check) throws Exception {
        if (!hasLocalFile(v)) {
            if (!drives.of(v).isConnected()) throw new IOException("elle est dans " + drives.of(v).label() + ", qui n'est pas connecté");
            downloadFromCloud(v, videosDir.resolve(v.getFileName()), j, check);
        } else if (!sha256(videosDir.resolve(v.getFileName())).equals(v.getCloudSha256())) {
            throw new IOException("le fichier du PC est différent de celui du cloud (abîmé ?) : rien n'a été déplacé");
        }
    }

    /** Déplacement abandonné : le fichier récupéré exprès repart du PC, sa copie du cloud n'a pas bougé. */
    void dropFetched(Long id) {
        Video v = videoRepository.findById(id).orElse(null);
        if (v == null || !Boolean.TRUE.equals(v.getExported()) || !v.isInCloud() || !hasLocalFile(v)) return;
        try {
            Path file = videosDir.resolve(v.getFileName());
            if (sha256(file).equals(v.getCloudSha256())) Files.delete(file);
        } catch (Exception e) {
            log.warn("[CLOUD] Fichier récupéré de {} non supprimé du PC : {}", id, e.getMessage());
        }
    }

    /** L'envoi laisse passer autre chose, ou attend son heure ; il reprendra au même endroit. */
    static class PausedException extends RuntimeException {}

    /**
     * Envoi commencé, noté dans cloud/envoi_ID.json pour reprendre même après un redémarrage. Le sel redonne le
     * même contenu chiffré : il ne ressert que si le fichier n'a pas changé (nom, taille, date).
     */
    private record Started(int account, String fileName, long size, long modified, String keyId, String salt, String session, long sent) {}

    private Path startedFile(Long id) { return drives.dir().resolve("envoi_" + id + ".json"); }

    private Started started(Video v) {
        Path file = startedFile(v.getId());
        if (!Files.isRegularFile(file)) return null;
        try {
            Started s = json.readValue(Files.readAllBytes(file), Started.class);
            Path source = videosDir.resolve(v.getFileName());
            boolean same = s.session() != null && s.fileName().equals(v.getFileName()) && s.size() == Files.size(source)
                    && s.modified() == Files.getLastModifiedTime(source).toMillis()
                    && s.keyId().equals(HexFormat.of().formatHex(CloudCrypto.fingerprint(cloudKeys.key())));
            if (same) return s;
        } catch (Exception e) {
            log.warn("[CLOUD] Envoi commencé de {} illisible, recommencé : {}", v.getId(), e.getMessage());
        }
        abandonStarted(v.getId());
        return null;
    }

    private void noteStarted(Video v, Started s) {
        try {
            Path tmp = drives.dir().resolve("envoi_" + v.getId() + ".tmp");
            Files.write(tmp, json.writeValueAsBytes(s));
            Files.move(tmp, startedFile(v.getId()), StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            log.warn("[CLOUD] Avancement de {} non noté : {}", v.getId(), e.getMessage());
        }
    }

    /** Envoi commencé qui ne sera pas repris : ses morceaux sont aussi effacés du cloud. */
    void abandonStarted(Long id) {
        if (!Files.isRegularFile(startedFile(id))) return;
        try {
            Started s = json.readValue(Files.readAllBytes(startedFile(id)), Started.class);
            if (s.session() != null) drives.get(s.account()).abandonInBackground(s.session());
        } catch (IOException | IllegalArgumentException e) {
            log.warn("[CLOUD] Envoi commencé de {} illisible : {}", id, e.getMessage());
        }
        forgetStarted(id);
    }

    private void forgetStarted(Long id) {
        try {
            Files.deleteIfExists(startedFile(id));
        } catch (IOException e) {
            log.warn("[CLOUD] {} non supprimé : {}", startedFile(id), e.getMessage());
        }
    }

    /** Compte et octets déjà reçus d'un envoi interrompu, ou null. */
    long[] startedUpload(Video v) {
        Started s = v.getFileName() == null ? null : started(v);
        return s == null ? null : new long[]{s.account(), s.sent()};
    }

    /** Fin d'une expédition. Si le fichier ne peut pas être supprimé, la vidéo reste sur le PC et dans le cloud. */
    void removeLocal(Video v) throws IOException {
        Video fresh = videoRepository.findById(v.getId()).orElseThrow(() -> new IOException("vidéo supprimée pendant l'envoi"));
        if (!fresh.isInCloud()) throw new IOException("fichier remplacé pendant l'envoi");
        fresh.setExported(true);
        fresh.setExportedAt(LocalDateTime.now());
        fresh.setExportedSize(fresh.getCloudSize());
        fresh.setExportedTo(CLOUD);
        videoRepository.save(fresh);
        try {
            deleteWithRetry(videosDir.resolve(fresh.getFileName()));
        } catch (IOException e) {
            markLocal(v);
            throw new IOException("copiée dans le cloud, mais gardée aussi sur le PC car son fichier est utilisé (vidéo en cours de lecture ?)");
        }
    }

    private void runCloudRemove(StorageJob j, List<Video> videos) {
        for (Video asked : videos) {
            // Relue : un envoi a pu passer entre la demande et maintenant.
            Video v = videoRepository.findById(asked.getId()).orElse(asked);
            j.current = v.getTitle();
            try {
                if (v.getCloudFileId() == null) throw new IOException("elle n'est plus dans le cloud");
                checkOtherCopy(v);
                drives.of(v).delete(v.getCloudFileId());
                Video fresh = videoRepository.findById(v.getId()).orElse(null);
                if (fresh != null) {
                    fresh.setCloudFileId(null);
                    fresh.setCloudAccount(null);
                    fresh.setCloudSha256(null);
                    fresh.setCloudSize(null);
                    fresh.setCloudAt(null);
                    fresh.setCloudForFile(null);
                    videoRepository.save(fresh);
                }
                tempDownloads.deleteByVideoId(v.getId()); // plus que sur le PC : elle y reste
                j.ok++;
                log.warn("[CLOUD] Vidéo {} supprimée du cloud", v.getId());
            } catch (Exception e) {
                j.errors.add(v.getTitle() + " : " + e.getMessage());
                log.warn("[CLOUD] Vidéo {} non supprimée du cloud : {}", v.getId(), e.getMessage());
            }
            j.done++;
        }
        j.finish();
    }

    /** Avant de supprimer la copie du cloud : l'autre existe et son contenu est intact. */
    private void checkOtherCopy(Video v) throws Exception {
        Map.Entry<String, Path> other = locate(v, returnDir(), exportDir());
        if (other.getValue().toString().isEmpty()) throw new IOException("elle n'existe que dans le cloud : récupère-la d'abord");
        if (v.isInCloud() && !sha256(other.getValue()).equals(v.getCloudSha256())) {
            throw new IOException("le fichier du PC est différent de celui du cloud (abîmé ?) : copie du cloud gardée");
        }
    }

    private static String sha256(Path file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(file)) {
            byte[] buffer = new byte[1024 * 1024];
            for (int n; (n = in.read(buffer)) > 0; ) digest.update(buffer, 0, n);
        }
        return HexFormat.of().formatHex(digest.digest());
    }

    private void discardCloudFile(int account, String id) {
        if (id == null || id.isEmpty()) return;
        try {
            drives.get(account).delete(id);
        } catch (IOException e) {
            log.warn("[CLOUD] Fichier inutile {} non supprimé du cloud : {}", id, e.getMessage());
        }
    }

    /** Récupère, déchiffre et vérifie le fichier avant de le mettre en place. */
    private void downloadFromCloud(Video v, Path target, StorageJob j, Runnable check) throws Exception {
        long size = v.getCloudSize();
        long base = j.bytesDone;
        Files.createDirectories(videosDir);
        long free = Files.getFileStore(videosDir).getUsableSpace();
        if (free < size + 200L * 1024 * 1024) throw new IOException("pas assez de place sur le disque (" + human(free) + " libres)");
        Path part = target.resolveSibling(target.getFileName() + ".part");
        try {
            byte[] sha;
            try (InputStream in = drives.of(v).download(v.getCloudFileId(), CloudCrypto.encryptedSize(size));
                 java.nio.channels.FileChannel channel = java.nio.channels.FileChannel.open(part, StandardOpenOption.CREATE,
                         StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE)) {
                sha = CloudCrypto.decrypt(in, java.nio.channels.Channels.newOutputStream(channel), cloudKeys.key(), n -> {
                    j.bytesDone = base + n;
                    check.run();
                });
                channel.force(true);
            }
            if (v.getCloudSha256() == null || !MessageDigest.isEqual(sha, HexFormat.of().parseHex(v.getCloudSha256()))) {
                throw new IOException("le fichier récupéré est différent de l'original");
            }
            Files.move(part, target, StandardCopyOption.ATOMIC_MOVE);
            meter.file(false, v.cloudSlot(), true);
        } catch (PausedException | java.util.concurrent.CancellationException e) {
            throw e;
        } catch (Exception e) {
            meter.file(false, v.cloudSlot(), false);
            throw e;
        } finally {
            Files.deleteIfExists(part);
        }
    }

    void markLocal(Video v) {
        Video fresh = videoRepository.findById(v.getId()).orElse(v);
        fresh.setExported(false);
        fresh.setExportedAt(null);
        fresh.setExportedSize(null);
        fresh.setExportedTo(null);
        videoRepository.save(fresh);
    }

    private void runReintegrate(StorageJob j, List<Map.Entry<Video, Path>> found, Long playlistId) {
        for (Map.Entry<Video, Path> e : found) {
            Video v = e.getKey();
            j.current = v.getTitle();
            Path target = videosDir.resolve(v.getFileName());
            boolean fromCloud = e.getValue().toString().isEmpty();
            // Playlist supprimée ou lecteur fermé entre-temps : plus la peine.
            if (playlistId != null && fromCloud && !tempDownloads.existsByVideoIdAndPlaylistIdAndReleasedFalse(v.getId(), playlistId)) {
                j.done++;
                continue;
            }
            try {
                // La copie du cloud est gardée : elle se supprime à part.
                if (fromCloud) downloadFromCloud(v, target, j, () -> {});
                else if (!e.getValue().equals(target)) moveFile(e.getValue(), target, j);
                markLocal(v);
                if (playlistId == null) tempDownloads.deleteByVideoId(v.getId());
                j.ok++;
                log.info("[STORAGE] Réintégrée : {}", v.getId());
            } catch (Exception ex) {
                j.errors.add(v.getTitle() + " : " + ex.getMessage());
                log.warn("[STORAGE] Réintégration impossible pour {} : {}", v.getId(), ex.getMessage());
            }
            j.done++;
        }
        j.finish();
    }

    /**
     * Déplace un fichier, même vers un autre disque : copie avec suivi de progression, vérification de
     * la taille, puis suppression de l'original. Si l'original ne peut pas être supprimé (fichier en
     * cours de lecture), la copie est retirée et rien n'est changé.
     */
    private void moveFile(Path source, Path target, StorageJob j) throws IOException {
        long size = Files.size(source);
        if (Files.exists(target)) {
            if (Files.size(target) == size) {
                deleteWithRetry(source);
                j.bytesDone += size;
                return;
            }
            throw new IOException("un autre fichier du même nom existe déjà dans " + target.getParent());
        }
        Files.createDirectories(target.getParent());
        if (sameStore(source.getParent(), target.getParent())) {
            Files.move(source, target);
            j.bytesDone += size;
            return;
        }
        Path part = target.resolveSibling(target.getFileName() + ".part");
        try (InputStream in = Files.newInputStream(source);
             OutputStream out = Files.newOutputStream(part, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING)) {
            byte[] buffer = new byte[4 * 1024 * 1024];
            int n;
            while ((n = in.read(buffer)) > 0) {
                out.write(buffer, 0, n);
                j.bytesDone += n;
            }
        } catch (IOException e) {
            Files.deleteIfExists(part);
            throw e;
        }
        if (Files.size(part) != size) {
            Files.deleteIfExists(part);
            throw new IOException("copie incomplète");
        }
        Files.move(part, target, StandardCopyOption.ATOMIC_MOVE);
        try {
            deleteWithRetry(source);
        } catch (IOException e) {
            Files.deleteIfExists(target);
            throw new IOException("le fichier d'origine est utilisé (vidéo en cours de lecture ?)");
        }
    }

    private void deleteWithRetry(Path p) throws IOException {
        IOException last = null;
        for (int i = 0; i < 8; i++) {
            try {
                Files.deleteIfExists(p);
                return;
            } catch (IOException e) {
                last = e;
                try {
                    Thread.sleep(500);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        throw last == null ? new IOException("suppression impossible") : last;
    }

    private boolean sameStore(Path a, Path b) {
        try {
            Path ra = a.toAbsolutePath().getRoot();
            Path rb = b.toAbsolutePath().getRoot();
            return ra != null && ra.equals(rb) && Files.getFileStore(a).equals(Files.getFileStore(b));
        } catch (IOException e) {
            return false;
        }
    }

    static String human(long bytes) {
        double gb = bytes / (1024.0 * 1024 * 1024);
        return gb >= 1 ? String.format(Locale.FRANCE, "%.1f Go", gb) : String.format(Locale.FRANCE, "%.0f Mo", bytes / (1024.0 * 1024));
    }

    // ------------------------------------------------------------------ état d'une tâche

    public static class StorageJob {
        final String kind;
        final int total;
        final long bytesTotal;
        volatile int done;
        volatile int ok;
        volatile long bytesDone;
        volatile String current;
        volatile boolean started;
        volatile boolean finished;
        final List<String> errors = Collections.synchronizedList(new ArrayList<>());
        final long startedAt = System.currentTimeMillis();

        StorageJob(String kind, int total, long bytesTotal) {
            this.kind = kind;
            this.total = total;
            this.bytesTotal = bytesTotal;
        }

        void finish() {
            current = null;
            finished = true;
        }

        public Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("kind", kind);
            m.put("total", total);
            m.put("done", done);
            m.put("ok", ok);
            m.put("bytesTotal", bytesTotal);
            m.put("bytesDone", bytesDone);
            m.put("current", current);
            m.put("started", started);
            m.put("finished", finished);
            m.put("errors", new ArrayList<>(errors));
            m.put("startedAt", startedAt);
            return m;
        }
    }
}
