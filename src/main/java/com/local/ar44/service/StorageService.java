package com.local.ar44.service;

import com.local.ar44.dto.AppConfig;
import com.local.ar44.dto.Creator;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.file.*;
import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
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
    private final Path videosDir;
    private final Path thumbnailsDir;
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "storage-job");
        t.setDaemon(true);
        return t;
    });

    private volatile StorageJob job;

    public StorageService(VideoRepository videoRepository,
                          AppConfigService appConfigService,
                          @Value("${app.videos.dir}") String videosDir,
                          @Value("${app.thumbnails.dir}") String thumbnailsDir) {
        this.videoRepository = videoRepository;
        this.appConfigService = appConfigService;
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

    private long sizeOf(Video v) {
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
        Map<String, long[]> byCreator = new HashMap<>();
        List<Map<String, Object>> biggest = new ArrayList<>();

        for (Video v : videos) {
            if (v.getFileName() != null) knownFiles.add(v.getFileName());
            boolean exported = Boolean.TRUE.equals(v.getExported());
            long size = sizeOf(v);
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
            if (!Boolean.TRUE.equals(v.getExported())) continue;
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

    /** Où se trouve le fichier d'une vidéo exportée : library | return | export | missing. */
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
        executor.submit(() -> runExport(j, videos, export));
        return j;
    }

    public synchronized StorageJob startReintegrate(List<Long> ids) {
        ensureIdle();
        Path ret = returnDir();
        Path export = exportDir();
        List<Video> candidates = (ids == null || ids.isEmpty() ? videoRepository.findAll() : videoRepository.findAllById(ids))
                .stream().filter(v -> Boolean.TRUE.equals(v.getExported())).toList();
        boolean onlyReturnFolder = ids == null || ids.isEmpty();
        List<Map.Entry<Video, Path>> found = new ArrayList<>();
        long bytes = 0;
        for (Video v : candidates) {
            Map.Entry<String, Path> loc = locate(v, ret, export);
            if (loc.getKey().equals("missing")) continue;
            if (onlyReturnFolder && !loc.getKey().equals("return") && !loc.getKey().equals("library")) continue;
            found.add(Map.entry(v, loc.getValue()));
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
        StorageJob j = new StorageJob("reintegrate", found.size(), bytes);
        job = j;
        executor.submit(() -> runReintegrate(j, found));
        return j;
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

    private void runReintegrate(StorageJob j, List<Map.Entry<Video, Path>> found) {
        for (Map.Entry<Video, Path> e : found) {
            Video v = e.getKey();
            j.current = v.getTitle();
            Path target = videosDir.resolve(v.getFileName());
            try {
                if (!e.getValue().equals(target)) moveFile(e.getValue(), target, j);
                Video fresh = videoRepository.findById(v.getId()).orElse(v);
                fresh.setExported(false);
                fresh.setExportedAt(null);
                fresh.setExportedSize(null);
                fresh.setExportedTo(null);
                videoRepository.save(fresh);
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

    private static String human(long bytes) {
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
            m.put("finished", finished);
            m.put("errors", new ArrayList<>(errors));
            m.put("startedAt", startedAt);
            return m;
        }
    }
}
