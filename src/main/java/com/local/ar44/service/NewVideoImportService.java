package com.local.ar44.service;

import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoRepository;
import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Chargement des nouvelles vidéos déposées dans le dossier « new_videos » (même résultat que
 * ingest_videos.py : nom interne aléatoire, titre ZAr_xxx, miniature et storyboard), choisi depuis
 * la page Statistiques et traité en tâche de fond, une vidéo à la fois.
 *
 * L'original n'est supprimé qu'en tout dernier : la copie brouillée est écrite dans un fichier
 * provisoire, relue et comparée à l'original (SHA-256), puis la fiche est créée. Au moindre
 * problème, l'original reste dans le dossier et rien n'est ajouté à la bibliothèque.
 */
@Service
public class NewVideoImportService {

    private static final Logger log = LoggerFactory.getLogger(NewVideoImportService.class);
    private static final Set<String> VIDEO_EXTENSIONS = Set.of("mp4", "mkv", "avi", "mov", "webm", "m4v");
    private static final Set<String> DOWNLOAD_EXTENSIONS = Set.of("crdownload", "part", "download", "tmp", "opdownload");
    private static final String TEMP_SUFFIX = ".import";
    private static final Pattern ZAR_TITLE = Pattern.compile("^ZAr_(\\d{1,9})$");
    private static final int THUMB_WIDTH = 320;
    private static final long STILL_WRITING_MS = 5_000;
    private static final long FREE_SPACE_MARGIN = 300L * 1024 * 1024;

    /** Une vidéo choisie : waiting | running | done | error. */
    public static class Item {
        final String name;
        final long size;
        volatile String status = "waiting";
        volatile String step;
        volatile double progress;
        volatile String error;
        volatile String warning;
        volatile Long videoId;
        volatile String title;

        Item(String name, long size) {
            this.name = name;
            this.size = size;
        }

        boolean finished() { return "done".equals(status) || "error".equals(status); }

        Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", name);
            m.put("size", size);
            m.put("status", status);
            m.put("step", step);
            m.put("progress", progress);
            m.put("error", error);
            m.put("warning", warning);
            m.put("videoId", videoId);
            m.put("title", title);
            return m;
        }
    }

    private static class Batch {
        final String id = UUID.randomUUID().toString();
        final List<Item> items = new CopyOnWriteArrayList<>();

        boolean finished() { return items.stream().allMatch(Item::finished); }
    }

    private record Probe(Long durationMs) {}

    /** Rattache le fichier copié (nom interne, durée) à une fiche, nouvelle ou existante. */
    @FunctionalInterface
    interface Registrar {
        Video register(String fileName, Long durationMs);
    }

    private final VideoRepository videoRepository;
    private final FileObfuscationService obfuscation;
    private final ThumbnailStorageService thumbnails;
    private final Path newVideosDir;
    private final Path videosDir;

    private final Map<String, Probe> probeCache = new ConcurrentHashMap<>();
    private final Set<String> reserved = ConcurrentHashMap.newKeySet(); // prises par un remplacement de fichier
    private final Semaphore previewSlots = new Semaphore(2);
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "new-videos-import");
        t.setDaemon(true);
        return t;
    });
    private volatile Batch batch;

    public NewVideoImportService(VideoRepository videoRepository,
                                 FileObfuscationService obfuscation,
                                 ThumbnailStorageService thumbnails,
                                 @Value("${app.newvideos.dir}") String newVideosDir,
                                 @Value("${app.videos.dir}") String videosDir) {
        this.videoRepository = videoRepository;
        this.obfuscation = obfuscation;
        this.thumbnails = thumbnails;
        this.newVideosDir = Paths.get(newVideosDir).toAbsolutePath().normalize();
        this.videosDir = Paths.get(videosDir).toAbsolutePath().normalize();
    }

    /** Copies provisoires laissées par un arrêt brutal (l'original est toujours dans new_videos). */
    @PostConstruct
    void cleanInterruptedCopies() {
        if (!Files.isDirectory(videosDir)) return;
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(videosDir, "*" + TEMP_SUFFIX)) {
            for (Path p : stream) {
                // Pas les récentes : une autre instance (dev / prod) peut être en train de les écrire.
                if (System.currentTimeMillis() - Files.getLastModifiedTime(p).toMillis() > 24 * 3600_000L) deleteQuietly(p);
            }
        } catch (IOException e) {
            log.warn("[NEW] Nettoyage des copies provisoires impossible : {}", e.getMessage());
        }
    }

    // ------------------------------------------------------------------ contenu du dossier

    public Map<String, Object> list() {
        List<Map<String, Object>> files = new ArrayList<>();
        Set<String> busy = busyNames();
        for (Path p : folderFiles()) {
            try {
                BasicFileAttributes attrs = Files.readAttributes(p, BasicFileAttributes.class);
                String name = p.getFileName().toString();
                if (busy.contains(name)) continue; // déjà affichée dans le chargement en cours
                String problem = problemOf(p, attrs);
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("name", name);
                m.put("size", attrs.size());
                m.put("modifiedAt", attrs.lastModifiedTime().toMillis());
                m.put("problem", problem);
                m.put("durationMs", problem == null ? durationOf(p, attrs) : null);
                files.add(m);
            } catch (IOException e) {
                // fichier déplacé entre-temps
            }
        }
        // Les plus récentes d'abord, celles qu'on ne peut pas charger à la fin.
        files.sort(Comparator.<Map<String, Object>, Boolean>comparing(m -> m.get("problem") != null)
                .thenComparing(m -> -(Long) m.get("modifiedAt")));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("dir", newVideosDir.toString());
        result.put("available", Files.isDirectory(newVideosDir));
        result.put("free", freeSpace());
        result.put("files", files);
        return result;
    }

    /** Nombre de vidéos à charger (sans analyse des fichiers : appelé à l'affichage de la page). */
    public int count() {
        return (int) folderFiles().stream().filter(p -> VIDEO_EXTENSIONS.contains(extensionOf(p)) && notEmpty(p)).count();
    }

    private List<Path> folderFiles() {
        if (!Files.isDirectory(newVideosDir)) return List.of();
        try (Stream<Path> stream = Files.list(newVideosDir)) {
            return stream.filter(Files::isRegularFile)
                    .filter(p -> !p.getFileName().toString().startsWith("."))
                    .toList();
        } catch (IOException e) {
            log.warn("[NEW] Lecture de {} impossible : {}", newVideosDir, e.getMessage());
            return List.of();
        }
    }

    private String problemOf(Path p, BasicFileAttributes attrs) {
        String ext = extensionOf(p);
        if (DOWNLOAD_EXTENSIONS.contains(ext)) return "Téléchargement en cours";
        if (!VIDEO_EXTENSIONS.contains(ext)) return "Format non géré";
        if (attrs.size() == 0) return "Fichier vide";
        if (Math.abs(System.currentTimeMillis() - attrs.lastModifiedTime().toMillis()) < STILL_WRITING_MS) return "Copie en cours";
        return null;
    }

    /** Fichier du dossier portant exactement ce nom (jamais un chemin extérieur). */
    private Path resolve(String name) {
        return folderFiles().stream().filter(p -> p.getFileName().toString().equals(name)).findFirst().orElse(null);
    }

    /** Image d'aperçu (JPEG) d'une vidéo du dossier, ou null. */
    public byte[] preview(String name) throws InterruptedException {
        Path source = resolve(name);
        if (source == null || !VIDEO_EXTENSIONS.contains(extensionOf(source))) return null;
        previewSlots.acquire();
        Path out = null;
        try {
            out = Files.createTempFile("ar44-preview-", ".jpg");
            Long duration = durationOf(source, Files.readAttributes(source, BasicFileAttributes.class));
            return createThumbnail(source, out, duration) ? Files.readAllBytes(out) : null;
        } catch (IOException e) {
            return null;
        } finally {
            previewSlots.release();
            deleteQuietly(out);
        }
    }

    // ------------------------------------------------------------------ tâche de fond

    /** Ajoute les vidéos choisies à la file (au lot en cours s'il y en a un). */
    public synchronized Map<String, Object> start(List<String> names) {
        Set<String> busy = busyNames();
        List<Item> items = new ArrayList<>();
        for (String name : new LinkedHashSet<>(names == null ? List.<String>of() : names)) {
            Path p = resolve(name);
            if (p == null || busy.contains(name)) continue;
            try {
                BasicFileAttributes attrs = Files.readAttributes(p, BasicFileAttributes.class);
                if (problemOf(p, attrs) == null) items.add(new Item(name, attrs.size()));
            } catch (IOException e) {
                // disparu entre-temps
            }
        }
        if (items.isEmpty()) throw new IllegalArgumentException("Aucune vidéo à charger : actualise la liste.");
        Batch current = batch;
        if (current == null || current.finished()) {
            current = new Batch();
            current.items.addAll(items);
            batch = current;
        } else {
            current.items.addAll(items);
        }
        for (Item item : items) executor.submit(() -> run(item));
        return job();
    }

    public Map<String, Object> job() {
        Batch b = batch;
        if (b == null) return null;
        List<Item> items = List.copyOf(b.items);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", b.id);
        m.put("finished", items.stream().allMatch(Item::finished));
        m.put("total", items.size());
        m.put("done", items.stream().filter(i -> "done".equals(i.status)).count());
        m.put("failed", items.stream().filter(i -> "error".equals(i.status)).count());
        m.put("items", items.stream().map(Item::toMap).toList());
        return m;
    }

    private Set<String> busyNames() {
        Set<String> names = new HashSet<>(reserved);
        Batch b = batch;
        if (b != null) for (Item i : b.items) if (!i.finished()) names.add(i.name);
        return names;
    }

    /** Réserve une vidéo du dossier pour remplacer le fichier d'une vidéo existante. */
    synchronized Item reserve(String name) {
        Path p = name == null ? null : resolve(name);
        if (p == null || busyNames().contains(name)) {
            throw new IllegalArgumentException("Cette nouvelle vidéo n'est plus disponible : actualise la liste.");
        }
        try {
            BasicFileAttributes attrs = Files.readAttributes(p, BasicFileAttributes.class);
            String problem = problemOf(p, attrs);
            if (problem != null) throw new IllegalArgumentException(problem + " : « " + name + " »");
            reserved.add(name);
            return new Item(name, attrs.size());
        } catch (IOException e) {
            throw new IllegalArgumentException("Lecture de « " + name + " » impossible");
        }
    }

    /** Charge une vidéo réservée : mêmes vérifications qu'un chargement, mais la fiche est celle de {@code registrar}. */
    void importReserved(Item item, Registrar registrar) throws Exception {
        try {
            importOne(item, registrar);
        } finally {
            reserved.remove(item.name);
        }
    }

    private Video createVideo(String fileName, Long durationMs) {
        Video video = new Video();
        video.setTitle(nextTitle());
        video.setFileName(fileName);
        video.setDurationMs(durationMs);
        video.setCreatedAt(LocalDateTime.now());
        return videoRepository.save(video);
    }

    private void run(Item item) {
        item.status = "running";
        try {
            importOne(item, this::createVideo);
            item.progress = 1;
            item.status = "done";
            log.warn("[NEW] Vidéo {} chargée ({}) depuis « {} »", item.videoId, item.title, item.name);
        } catch (Throwable e) {
            item.error = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            item.status = "error";
            log.error("[NEW] « {} » non chargée (original conservé) : {}", item.name, item.error);
        }
    }

    private void importOne(Item item, Registrar registrar) throws Exception {
        Path source = resolve(item.name);
        if (source == null) throw new IOException("fichier introuvable dans le dossier");
        BasicFileAttributes before = Files.readAttributes(source, BasicFileAttributes.class);

        Path thumb = null, storyboard = null, copy = null, finalVideo = null, finalThumb = null;
        boolean registered = false;
        try {
            item.step = "Analyse";
            Long duration = durationOf(source, before);
            thumb = Files.createTempFile("ar44-thumb-", ".jpg");
            if (!createThumbnail(source, thumb, duration)) throw new IOException("vidéo illisible (aucune image)");
            item.progress = 0.05;

            item.step = "Aperçus";
            storyboard = Files.createTempFile("ar44-sb-", ".jpg");
            boolean storyboardOk = createStoryboard(source, storyboard, duration);
            if (!storyboardOk) item.warning = "aperçu au survol non généré";
            item.progress = 0.25;

            Files.createDirectories(videosDir);
            long free = freeSpace();
            if (free >= 0 && free < before.size() + FREE_SPACE_MARGIN) throw new IOException("pas assez de place sur le disque");

            item.step = "Copie";
            String fileName = newFileName();
            copy = videosDir.resolve(fileName + TEMP_SUFFIX);
            byte[] expected = copyObfuscated(source, copy, item, before.size());

            item.step = "Vérification";
            byte[] actual = digestRestored(copy, item, before.size());
            BasicFileAttributes after = Files.readAttributes(source, BasicFileAttributes.class);
            if (after.size() != before.size() || !after.lastModifiedTime().equals(before.lastModifiedTime())) {
                throw new IOException("le fichier a changé pendant la copie");
            }
            if (Files.size(copy) != before.size() || !MessageDigest.isEqual(expected, actual)) {
                throw new IOException("la copie est différente de l'original");
            }

            item.step = "Enregistrement";
            finalVideo = videosDir.resolve(fileName);
            Files.move(copy, finalVideo, StandardCopyOption.ATOMIC_MOVE);
            finalThumb = thumbnails.getThumbPath(fileName);
            Files.write(finalThumb, obfuscation.transform(Files.readAllBytes(thumb)));

            Video video = registrar.register(fileName, duration);
            registered = true;
            item.videoId = video.getId();
            item.title = video.getTitle();

            if (storyboardOk) {
                try {
                    Files.write(thumbnails.getStoryboardPath(video.getId()), obfuscation.transform(Files.readAllBytes(storyboard)));
                } catch (IOException e) {
                    item.warning = "aperçu au survol non enregistré";
                }
            }
            if (!deleteWithRetry(source)) {
                item.warning = "chargée, mais l'original n'a pas pu être supprimé du dossier : supprime-le à la main";
            }
            probeCache.keySet().removeIf(k -> k.startsWith(item.name + "|"));
        } finally {
            deleteQuietly(thumb);
            deleteQuietly(storyboard);
            deleteQuietly(copy);
            if (!registered) {
                deleteQuietly(finalVideo);
                deleteQuietly(finalThumb);
            }
        }
    }

    /** Écrit la copie brouillée et renvoie l'empreinte de l'original lu. */
    private byte[] copyObfuscated(Path source, Path target, Item item, long size) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(source);
             FileChannel channel = FileChannel.open(target, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
            OutputStream out = Channels.newOutputStream(channel);
            byte[] buffer = new byte[1024 * 1024];
            long pos = 0;
            int n;
            while ((n = in.read(buffer)) != -1) {
                digest.update(buffer, 0, n);
                obfuscation.transform(buffer, 0, n, pos);
                out.write(buffer, 0, n);
                pos += n;
                item.progress = 0.25 + 0.45 * Math.min(1, (double) pos / size);
            }
            channel.force(true);
        }
        return digest.digest();
    }

    /** Empreinte de la vidéo telle qu'elle sera relue par l'application. */
    private byte[] digestRestored(Path copy, Item item, long size) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(copy)) {
            byte[] buffer = new byte[1024 * 1024];
            long pos = 0;
            int n;
            while ((n = in.read(buffer)) != -1) {
                obfuscation.transform(buffer, 0, n, pos);
                digest.update(buffer, 0, n);
                pos += n;
                item.progress = 0.70 + 0.27 * Math.min(1, (double) pos / size);
            }
        }
        return digest.digest();
    }

    private String newFileName() {
        String name;
        do {
            name = UUID.randomUUID().toString().replace("-", "") + "." + FileObfuscationService.VIDEO_EXTENSION;
        } while (Files.exists(videosDir.resolve(name)));
        return name;
    }

    /** Titre ZAr_xxx suivant (convention des vidéos sans créateur, comme ingest_videos.py). */
    private String nextTitle() {
        int max = 0;
        for (Video v : videoRepository.findAll()) {
            if (v.getTitle() == null) continue;
            Matcher m = ZAR_TITLE.matcher(v.getTitle());
            if (m.matches()) max = Math.max(max, Integer.parseInt(m.group(1)));
        }
        return String.format("ZAr_%03d", max + 1);
    }

    // ------------------------------------------------------------------ ffmpeg

    private Long durationOf(Path p, BasicFileAttributes attrs) {
        String key = p.getFileName() + "|" + attrs.size() + "|" + attrs.lastModifiedTime().toMillis();
        return probeCache.computeIfAbsent(key, k -> new Probe(probeDuration(p))).durationMs();
    }

    private Long probeDuration(Path p) {
        Path out = null;
        try {
            out = Files.createTempFile("ar44-probe-", ".txt");
            if (!runTool(List.of("ffprobe", "-v", "error", "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1", p.toString()), out, 60)) return null;
            double seconds = Double.parseDouble(Files.readString(out, StandardCharsets.UTF_8).trim());
            return seconds > 0 ? Math.round(seconds * 1000) : null;
        } catch (Exception e) {
            return null;
        } finally {
            deleteQuietly(out);
        }
    }

    private boolean createThumbnail(Path video, Path out, Long durationMs) {
        String seek = durationMs == null || durationMs <= 6000 ? "0" : durationMs > 10 * 60 * 1000L ? "35" : "3";
        return runTool(List.of("ffmpeg", "-y", "-ss", seek, "-i", video.toString(), "-frames:v", "1",
                "-vf", "scale=" + THUMB_WIDTH + ":-1", "-q:v", "4", out.toString()), null, 120) && notEmpty(out);
    }

    private boolean createStoryboard(Path video, Path out, Long durationMs) {
        if (durationMs == null || durationMs <= 0) return false;
        double fps = StoryboardService.FRAME_COUNT / (durationMs / 1000.0);
        return runTool(List.of("ffmpeg", "-y", "-i", video.toString(), "-vf",
                String.format(Locale.ROOT, "fps=%f,scale=%d:%d,tile=%dx%d", fps,
                        StoryboardService.TILE_WIDTH, StoryboardService.TILE_HEIGHT,
                        StoryboardService.COLS, StoryboardService.ROWS),
                "-frames:v", "1", "-update", "1", "-q:v", "4", out.toString()), null, 1200) && notEmpty(out);
    }

    /** Lance ffmpeg/ffprobe avec une durée maximale : un fichier abîmé ne doit pas bloquer la file. */
    private boolean runTool(List<String> cmd, Path stdout, int timeoutSeconds) {
        Process process = null;
        try {
            process = new ProcessBuilder(cmd)
                    .redirectInput(ProcessBuilder.Redirect.PIPE)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectOutput(stdout == null ? ProcessBuilder.Redirect.DISCARD : ProcessBuilder.Redirect.to(stdout.toFile()))
                    .start();
            process.getOutputStream().close();
            return process.waitFor(timeoutSeconds, TimeUnit.SECONDS) && process.exitValue() == 0;
        } catch (IOException e) {
            log.warn("[NEW] {} indisponible : {}", cmd.get(0), e.getMessage());
            return false;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
        }
    }

    // ------------------------------------------------------------------ fichiers

    private long freeSpace() {
        try {
            return Files.getFileStore(videosDir).getUsableSpace();
        } catch (IOException e) {
            return -1;
        }
    }

    private static boolean notEmpty(Path p) {
        try {
            return Files.size(p) > 0;
        } catch (IOException e) {
            return false;
        }
    }

    private static String extensionOf(Path p) {
        String name = p.getFileName().toString();
        int dot = name.lastIndexOf('.');
        return dot >= 0 ? name.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
    }

    /** Sous Windows, le fichier peut rester verrouillé un court instant (aperçu, antivirus...). */
    private static boolean deleteWithRetry(Path p) throws InterruptedException {
        for (int i = 0; i < 8; i++) {
            try {
                Files.deleteIfExists(p);
                return true;
            } catch (IOException e) {
                Thread.sleep(500);
            }
        }
        return false;
    }

    private static void deleteQuietly(Path p) {
        if (p == null) return;
        try {
            Files.deleteIfExists(p);
        } catch (IOException ignored) {
            // fichier provisoire
        }
    }
}
