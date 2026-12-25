package com.local.ar44.service;

import com.local.ar44.dto.Video;
import com.local.ar44.dto.VideoAnchor;
import com.local.ar44.dto.VideoWatchLog;
import com.local.ar44.repo.VideoAnchorRepository;
import com.local.ar44.repo.VideoRepository;
import com.local.ar44.repo.VideoWatchLogRepository;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Montage de vidéos (éditeur du lecteur), en tâche de fond :
 *  - une suite de clips pris dans une ou plusieurs vidéos, avec coupe franche ou fondu enchaîné
 *    entre deux clips, fondu au noir au début / à la fin et réglage du son ;
 *  - le résultat devient une nouvelle vidéo (métadonnées de la vidéo éditée reprises) ou
 *    remplace le fichier de la vidéo éditée (sa fiche est conservée : titre, tags, étoiles,
 *    vues, playlists ; l'ancien fichier part dans la corbeille) ;
 *  - « échange de fichier » : le fichier d'une vidéo est remplacé par une copie de celui d'une
 *    autre vidéo de la bibliothèque (fiche conservée, ancien fichier à la corbeille).
 *
 * Les fichiers étant brouillés sur disque (FileObfuscationService), chaque source est restaurée
 * dans un fichier temporaire, ffmpeg assemble les clips (réencodage H.264/AAC, toutes les sources
 * ramenées à la taille et à la cadence de la première), puis le résultat est brouillé à son
 * emplacement définitif. Les ancres comprises dans les clips sont recalées sur la nouvelle timeline.
 *
 * Une tâche à la fois (les suivantes attendent leur tour) ; le front suit l'avancement via
 * {@link #listJobs()}.
 */
@Service
public class VideoClipService {

    private static final Logger log = LoggerFactory.getLogger(VideoClipService.class);
    private static final double MIN_CLIP = 0.5;

    public record Segment(double start, double end) {
        double duration() { return end - start; }
    }

    /** Un clip de la timeline : un passage d'une vidéo, et la transition qui le précède. */
    public record Clip(Long videoId, double start, double end, boolean crossfade, double transition) {
        double duration() { return end - start; }
    }

    public record Montage(Long mainVideoId, List<Clip> clips, String title, boolean replaceOriginal,
                          double volume, double fadeIn, double fadeOut) {}

    public static class ClipJob {
        public final String id;
        public final Long sourceVideoId;
        public final String title;
        public final String kind; // clip | replace | swap
        public final long createdAt = System.currentTimeMillis();
        public volatile long finishedAt;
        public volatile String status = "pending"; // pending | running | done | error
        public volatile double progress = 0;      // 0..1
        public volatile Long newVideoId;
        public volatile String error;
        public volatile String warning;
        volatile NewVideoImportService.Item newFile; // remplacement par une nouvelle vidéo : porte l'avancement

        ClipJob(String id, Long sourceVideoId, String title, String kind) {
            this.id = id;
            this.sourceVideoId = sourceVideoId;
            this.title = title;
            this.kind = kind;
        }

        boolean finished() { return "done".equals(status) || "error".equals(status); }

        public Map<String, Object> toMap() {
            Map<String, Object> map = new java.util.LinkedHashMap<>();
            map.put("id", id);
            map.put("sourceVideoId", sourceVideoId);
            map.put("title", title);
            map.put("kind", kind);
            map.put("createdAt", createdAt);
            map.put("status", status);
            NewVideoImportService.Item item = newFile;
            map.put("progress", item != null && !finished() ? item.progress : progress);
            map.put("newVideoId", newVideoId);
            map.put("error", error);
            map.put("warning", warning);
            return map;
        }
    }

    private final VideoRepository videoRepository;
    private final VideoAnchorRepository videoAnchorRepository;
    private final VideoWatchLogRepository videoWatchLogRepository;
    private final ThumbnailStorageService thumbnailStorageService;
    private final FileObfuscationService fileObfuscationService;
    private final TrashService trashService;
    private final NewVideoImportService newVideoImportService;
    private final Path videosDir;
    private final int thumbWidth;
    private final TransactionTemplate transactionTemplate;

    private final Map<String, ClipJob> jobs = new ConcurrentHashMap<>();
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "video-clip");
        t.setDaemon(true);
        return t;
    });

    public VideoClipService(VideoRepository videoRepository,
                            VideoAnchorRepository videoAnchorRepository,
                            VideoWatchLogRepository videoWatchLogRepository,
                            ThumbnailStorageService thumbnailStorageService,
                            FileObfuscationService fileObfuscationService,
                            TrashService trashService,
                            NewVideoImportService newVideoImportService,
                            @Value("${app.videos.dir}") String videosDir,
                            @Value("${thumbnail.width:180}") int thumbWidth,
                            PlatformTransactionManager transactionManager) {
        this.videoRepository = videoRepository;
        this.videoAnchorRepository = videoAnchorRepository;
        this.videoWatchLogRepository = videoWatchLogRepository;
        this.thumbnailStorageService = thumbnailStorageService;
        this.fileObfuscationService = fileObfuscationService;
        this.trashService = trashService;
        this.newVideoImportService = newVideoImportService;
        this.videosDir = Paths.get(videosDir);
        this.thumbWidth = thumbWidth;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
    }

    @PreDestroy
    void shutdown() {
        executor.shutdownNow();
    }

    public ClipJob getJob(String jobId) {
        return jobs.get(jobId);
    }

    /** Tâches en attente / en cours, et celles terminées depuis moins d'une heure (les plus anciennes d'abord). */
    public List<ClipJob> listJobs() {
        long expiry = System.currentTimeMillis() - 60 * 60 * 1000L;
        jobs.values().removeIf(j -> j.finished() && j.finishedAt < expiry);
        List<ClipJob> list = new ArrayList<>(jobs.values());
        list.sort((a, b) -> Long.compare(a.createdAt, b.createdAt));
        return list;
    }

    // ==================================================================================
    // Demandes
    // ==================================================================================

    /** Ancien découpage : segments d'une seule vidéo, assemblés dans l'ordre chronologique. */
    public ClipJob start(Long sourceVideoId, List<Segment> rawSegments, String title, double rawVolume) {
        Video source = requireVideoWithFile(sourceVideoId);
        double maxSeconds = source.getDurationMs() != null ? source.getDurationMs() / 1000.0 : Double.MAX_VALUE;
        double volume = clampVolume(rawVolume);
        // Aucun segment mais un volume modifié : toute la vidéo est reprise avec le nouveau son.
        if ((rawSegments == null || rawSegments.isEmpty()) && Math.abs(volume - 1.0) > 0.005 && source.getDurationMs() != null) {
            rawSegments = List.of(new Segment(0, maxSeconds));
        }
        List<Segment> segments = normalize(rawSegments, maxSeconds);
        if (segments.isEmpty()) {
            throw new IllegalArgumentException("Aucun segment valide (au moins 0,5 s chacun)");
        }
        List<Clip> clips = segments.stream().map(s -> new Clip(sourceVideoId, s.start(), s.end(), false, 0)).toList();
        String finalTitle = title == null || title.isBlank() ? source.getTitle() + "_extrait" : title.trim();
        return submitMontage(new Montage(sourceVideoId, clips, finalTitle, false, volume, 0, 0));
    }

    /** Montage libre : clips de n'importe quelles vidéos, dans l'ordre donné. */
    public ClipJob startMontage(Montage raw) {
        Video main = requireVideoWithFile(raw.mainVideoId());
        if (raw.clips() == null || raw.clips().isEmpty()) throw new IllegalArgumentException("La timeline est vide");

        Map<Long, Double> durations = new HashMap<>();
        List<Clip> clips = new ArrayList<>();
        for (Clip c : raw.clips()) {
            if (c.videoId() == null) throw new IllegalArgumentException("Clip sans vidéo");
            double max = durations.computeIfAbsent(c.videoId(), id -> {
                Video v = requireVideoWithFile(id);
                return v.getDurationMs() != null ? v.getDurationMs() / 1000.0 : Double.MAX_VALUE;
            });
            double start = Math.max(0, c.start());
            double end = Math.min(max, c.end());
            if (end - start < MIN_CLIP) throw new IllegalArgumentException("Chaque clip doit durer au moins 0,5 s");
            clips.add(new Clip(c.videoId(), start, end, false, 0));
        }
        // Fondu enchaîné : jamais avant le premier clip, entre 0,2 et 3 s, et au plus 45 % du plus
        // court des deux clips (sinon coupe franche).
        for (int i = 1; i < clips.size(); i++) {
            Clip asked = raw.clips().get(i);
            if (!asked.crossfade()) continue;
            Clip cur = clips.get(i);
            double limit = Math.min(clips.get(i - 1).duration(), cur.duration()) * 0.45;
            double wanted = Double.isFinite(asked.transition()) ? asked.transition() : 1;
            double t = Math.min(Math.min(3, Math.max(0.2, wanted)), limit);
            if (t >= 0.2) clips.set(i, new Clip(cur.videoId(), cur.start(), cur.end(), true, t));
        }
        double total = timelineLength(clips);
        double fadeIn = clampFade(raw.fadeIn(), total);
        double fadeOut = clampFade(raw.fadeOut(), total);

        String title = raw.title() == null || raw.title().isBlank()
                ? (raw.replaceOriginal() ? main.getTitle() : main.getTitle() + "_montage")
                : raw.title().trim();
        return submitMontage(new Montage(main.getId(), clips, title, raw.replaceOriginal(), clampVolume(raw.volume()), fadeIn, fadeOut));
    }

    /** Remplace le fichier de la vidéo {@code targetId} par une copie de celui de {@code fromId}. */
    public ClipJob startFileSwap(Long targetId, Long fromId) {
        if (targetId == null || fromId == null || targetId.equals(fromId)) throw new IllegalArgumentException("Choisis une autre vidéo");
        Video target = requireVideoWithFile(targetId);
        requireVideoWithFile(fromId);
        ClipJob job = new ClipJob(UUID.randomUUID().toString(), targetId, target.getTitle(), "swap");
        jobs.put(job.id, job);
        executor.submit(() -> runSwap(job, targetId, fromId));
        return job;
    }

    /** Remplace le fichier de la vidéo {@code targetId} par une vidéo du dossier « new_videos ». */
    public ClipJob startNewFileSwap(Long targetId, String newVideoName) {
        Video target = requireVideoWithFile(targetId);
        requireNotExported(target);
        ClipJob job = new ClipJob(UUID.randomUUID().toString(), targetId, target.getTitle(), "swap");
        job.newFile = newVideoImportService.reserve(newVideoName);
        jobs.put(job.id, job);
        executor.submit(() -> runNewFileSwap(job, targetId));
        return job;
    }

    private static void requireNotExported(Video v) {
        if (Boolean.TRUE.equals(v.getExported())) {
            throw new IllegalArgumentException("« " + v.getTitle() + " » est exportée : récupère-la d'abord");
        }
    }

    private ClipJob submitMontage(Montage m) {
        ClipJob job = new ClipJob(UUID.randomUUID().toString(), m.mainVideoId(), m.title(), m.replaceOriginal() ? "replace" : "clip");
        jobs.put(job.id, job);
        executor.submit(() -> runMontage(job, m));
        return job;
    }

    private Video requireVideoWithFile(Long id) {
        Video v = videoRepository.findById(id).orElseThrow(() -> new IllegalArgumentException("Vidéo introuvable : " + id));
        if (v.getFileName() == null || v.getFileName().isBlank()) {
            throw new IllegalArgumentException("La vidéo « " + v.getTitle() + " » n'a pas de fichier associé");
        }
        return v;
    }

    private static double clampVolume(double raw) {
        return Double.isFinite(raw) ? Math.max(0.1, Math.min(4.0, raw)) : 1.0;
    }

    private static double clampFade(double raw, double total) {
        if (!Double.isFinite(raw) || raw <= 0) return 0;
        return Math.min(Math.min(5, raw), total / 3);
    }

    /** Durée finale : somme des clips moins les chevauchements des fondus enchaînés. */
    private static double timelineLength(List<Clip> clips) {
        double total = 0;
        for (int i = 0; i < clips.size(); i++) {
            total += clips.get(i).duration();
            if (i > 0 && clips.get(i).crossfade()) total -= clips.get(i).transition();
        }
        return total;
    }

    /** Position de début de chaque clip dans la vidéo finale. */
    private static double[] clipOffsets(List<Clip> clips) {
        double[] offsets = new double[clips.size()];
        double end = 0;
        for (int i = 0; i < clips.size(); i++) {
            Clip c = clips.get(i);
            offsets[i] = i > 0 && c.crossfade() ? end - c.transition() : end;
            end = offsets[i] + c.duration();
        }
        return offsets;
    }

    /** Trie, borne à la durée de la vidéo, fusionne les chevauchements et écarte les segments trop courts. */
    private List<Segment> normalize(List<Segment> raw, double maxSeconds) {
        List<Segment> sorted = new ArrayList<>();
        if (raw == null) return sorted;
        for (Segment s : raw) {
            double start = Math.max(0, s.start());
            double end = Math.min(maxSeconds, s.end());
            if (end - start >= MIN_CLIP) sorted.add(new Segment(start, end));
        }
        sorted.sort((a, b) -> Double.compare(a.start(), b.start()));
        List<Segment> merged = new ArrayList<>();
        for (Segment s : sorted) {
            if (!merged.isEmpty() && s.start() <= merged.get(merged.size() - 1).end()) {
                Segment last = merged.remove(merged.size() - 1);
                merged.add(new Segment(last.start(), Math.max(last.end(), s.end())));
            } else {
                merged.add(s);
            }
        }
        return merged;
    }

    // ==================================================================================
    // Traitement : montage
    // ==================================================================================

    private void runMontage(ClipJob job, Montage m) {
        job.status = "running";
        Map<Long, Path> tempSources = new LinkedHashMap<>();
        Path tempOutput = null;
        Path tempThumb = null;
        Path tempStoryboard = null;
        Path finalVideo = null;
        try {
            // 0 → 10 % : restauration des fichiers sources en clair
            List<Long> sourceIds = m.clips().stream().map(Clip::videoId).distinct().toList();
            for (int i = 0; i < sourceIds.size(); i++) {
                Video v = videoRepository.findById(sourceIds.get(i)).orElseThrow();
                Path path = videosDir.resolve(v.getFileName()).toAbsolutePath();
                if (!Files.exists(path)) throw new IllegalStateException("Fichier introuvable pour « " + v.getTitle() + " »");
                Path temp = Files.createTempFile(videosDir, "clip-src-", ".mp4");
                tempSources.put(v.getId(), temp);
                transformFile(path, temp);
                job.progress = 0.10 * (i + 1) / sourceIds.size();
            }

            // 10 → 90 % : assemblage
            tempOutput = Files.createTempFile(videosDir, "clip-out-", ".mp4");
            double totalSeconds = timelineLength(m.clips());
            runFfmpegMontage(job, m, tempSources, tempOutput, totalSeconds);
            for (Path p : tempSources.values()) deleteQuietly(p);
            tempSources.clear();

            long durationMs = Math.round(totalSeconds * 1000);

            // 90 → 97 % : miniature + storyboard
            tempThumb = Files.createTempFile(videosDir, "clip-thumb-", ".jpg");
            boolean thumbOk = generateThumbnail(tempOutput, tempThumb, durationMs);
            tempStoryboard = Files.createTempFile(videosDir, "clip-sb-", ".jpg");
            boolean storyboardOk = generateStoryboard(tempOutput, tempStoryboard, durationMs);
            job.progress = 0.97;

            // Fichier définitif brouillé, nom interne aléatoire (comme ingest_videos.py)
            String fileName = newVideoFileName();
            finalVideo = videosDir.resolve(fileName);
            transformFile(tempOutput, finalVideo);

            List<Integer> anchorSeconds = remapAnchors(m.clips());
            String storedName = fileName;
            Long resultId;

            if (m.replaceOriginal()) {
                // La fiche de la vidéo est conservée ; seul son fichier change.
                String[] previous = new String[1];
                resultId = transactionTemplate.execute(status -> {
                    Video main = videoRepository.findById(m.mainVideoId()).orElseThrow();
                    previous[0] = main.getFileName();
                    main.setFileName(storedName);
                    main.setDurationMs(durationMs);
                    if (m.title() != null && !m.title().isBlank()) main.setTitle(m.title());
                    videoRepository.save(main);
                    videoAnchorRepository.deleteByVideoId(main.getId());
                    saveAnchors(main, anchorSeconds);
                    return main.getId();
                });
                finalVideo = null; // la vidéo pointe désormais dessus
                // Anciens fichiers à la corbeille (le storyboard d'abord : son nom ne dépend que de l'id).
                trashService.moveToTrash(thumbnailStorageService.getStoryboardPath(resultId), resultId, "Storyboard remplacé");
                if (previous[0] != null) {
                    trashService.moveToTrash(thumbnailStorageService.getThumbPath(previous[0]), resultId, "Miniature remplacée");
                    trashService.moveToTrash(videosDir.resolve(previous[0]).toAbsolutePath(), resultId, "Fichier vidéo remplacé");
                }
            } else {
                // Source rechargée dans la transaction : ses tags/créateurs y sont gérés par JPA
                // (sinon la cascade PERSIST des tags échoue sur des entités détachées).
                Video created = transactionTemplate.execute(status -> {
                    Video main = videoRepository.findById(m.mainVideoId()).orElseThrow();
                    Video saved = videoRepository.save(copyMetadata(main, m.title(), storedName, durationMs));
                    copyWatchLogs(main.getId(), saved.getId());
                    saveAnchors(saved, anchorSeconds);
                    return saved;
                });
                finalVideo = null;
                resultId = created.getId();
            }

            if (thumbOk) {
                Files.write(thumbnailStorageService.getThumbPath(fileName),
                        fileObfuscationService.transform(Files.readAllBytes(tempThumb)));
            }
            if (storyboardOk) {
                Files.write(thumbnailStorageService.getStoryboardPath(resultId),
                        fileObfuscationService.transform(Files.readAllBytes(tempStoryboard)));
            }

            job.newVideoId = resultId;
            job.progress = 1;
            job.status = "done";
            log.warn("[CLIP] Vidéo {} {} ({} clip(s) de {} source(s), {} s)", resultId,
                    m.replaceOriginal() ? "remplacée" : "créée", m.clips().size(), sourceIds.size(), Math.round(totalSeconds));
        } catch (Exception e) {
            log.error("[CLIP] Échec du montage de la vidéo {}: {}", m.mainVideoId(), e.getMessage());
            job.error = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            job.status = "error";
        } finally {
            job.finishedAt = System.currentTimeMillis();
            for (Path p : tempSources.values()) deleteQuietly(p);
            deleteQuietly(tempOutput);
            deleteQuietly(tempThumb);
            deleteQuietly(tempStoryboard);
            deleteQuietly(finalVideo);
        }
    }

    // ==================================================================================
    // Traitement : échange de fichier
    // ==================================================================================

    private void runSwap(ClipJob job, Long targetId, Long fromId) {
        job.status = "running";
        Path newFile = null;
        try {
            Video from = videoRepository.findById(fromId).orElseThrow();
            Path fromPath = videosDir.resolve(from.getFileName()).toAbsolutePath();
            if (!Files.exists(fromPath)) throw new IllegalStateException("Fichier introuvable pour « " + from.getTitle() + " »");

            // Le brouillage ne dépend que de la position dans le fichier : une copie brute reste lisible.
            String fileName = newVideoFileName();
            newFile = videosDir.resolve(fileName);
            Files.copy(fromPath, newFile);
            job.progress = 0.7;

            List<Integer> fromAnchors = videoAnchorRepository.findByVideoIdOrderBySecondsAsc(fromId)
                    .stream().map(VideoAnchor::getSeconds).toList();
            Long fromDuration = from.getDurationMs();
            String[] previous = new String[1];
            transactionTemplate.execute(status -> {
                Video target = videoRepository.findById(targetId).orElseThrow();
                previous[0] = target.getFileName();
                target.setFileName(fileName);
                target.setDurationMs(fromDuration);
                videoRepository.save(target);
                videoAnchorRepository.deleteByVideoId(targetId);
                saveAnchors(target, fromAnchors);
                return null;
            });
            newFile = null; // conservé : la vidéo pointe dessus

            Path targetStoryboard = thumbnailStorageService.getStoryboardPath(targetId);
            trashService.moveToTrash(targetStoryboard, targetId, "Storyboard remplacé");
            copyIfExists(thumbnailStorageService.getStoryboardPath(fromId), targetStoryboard);
            copyIfExists(thumbnailStorageService.getThumbPath(from.getFileName()), thumbnailStorageService.getThumbPath(fileName));
            if (previous[0] != null) {
                trashService.moveToTrash(thumbnailStorageService.getThumbPath(previous[0]), targetId, "Miniature remplacée");
                trashService.moveToTrash(videosDir.resolve(previous[0]).toAbsolutePath(), targetId, "Fichier vidéo remplacé");
            }

            job.newVideoId = targetId;
            job.progress = 1;
            job.status = "done";
            log.warn("[CLIP] Fichier de la vidéo {} remplacé par celui de la vidéo {}", targetId, fromId);
        } catch (Exception e) {
            log.error("[CLIP] Échec du remplacement du fichier de la vidéo {}: {}", targetId, e.getMessage());
            job.error = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            job.status = "error";
        } finally {
            job.finishedAt = System.currentTimeMillis();
            deleteQuietly(newFile);
        }
    }

    private void runNewFileSwap(ClipJob job, Long targetId) {
        job.status = "running";
        NewVideoImportService.Item item = job.newFile;
        try {
            newVideoImportService.importReserved(item, (fileName, durationMs) -> {
                String[] previous = new String[1];
                Video saved = transactionTemplate.execute(status -> {
                    Video target = videoRepository.findById(targetId)
                            .orElseThrow(() -> new IllegalArgumentException("la vidéo à remplacer n'existe plus"));
                    requireNotExported(target); // elle a pu être exportée pendant la copie
                    previous[0] = target.getFileName();
                    target.setFileName(fileName);
                    target.setDurationMs(durationMs);
                    videoAnchorRepository.deleteByVideoId(targetId); // ancres de l'ancien contenu
                    return videoRepository.save(target);
                });
                // La fiche pointe sur le nouveau fichier : les anciens partent à la corbeille.
                trashService.moveToTrash(thumbnailStorageService.getStoryboardPath(targetId), targetId, "Storyboard remplacé");
                if (previous[0] != null) {
                    trashService.moveToTrash(thumbnailStorageService.getThumbPath(previous[0]), targetId, "Miniature remplacée");
                    trashService.moveToTrash(videosDir.resolve(previous[0]).toAbsolutePath(), targetId, "Fichier vidéo remplacé");
                }
                return saved;
            });
            job.warning = item.warning;
            job.newVideoId = targetId;
            job.progress = 1;
            job.status = "done";
            log.warn("[CLIP] Fichier de la vidéo {} remplacé par la nouvelle vidéo « {} »", targetId, item.name);
        } catch (Throwable e) {
            log.error("[CLIP] Vidéo {} non remplacée par « {} » (original conservé) : {}", targetId, item.name, e.getMessage());
            job.error = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            job.status = "error";
        } finally {
            job.finishedAt = System.currentTimeMillis();
        }
    }

    private void copyIfExists(Path src, Path dest) {
        try {
            if (Files.exists(src)) Files.copy(src, dest, StandardCopyOption.REPLACE_EXISTING);
        } catch (Exception e) {
            log.warn("[CLIP] Copie de {} impossible: {}", src, e.getMessage());
        }
    }

    private String newVideoFileName() {
        String fileName;
        do {
            fileName = UUID.randomUUID().toString().replace("-", "") + "." + FileObfuscationService.VIDEO_EXTENSION;
        } while (Files.exists(videosDir.resolve(fileName)));
        return fileName;
    }

    // ==================================================================================
    // Métadonnées
    // ==================================================================================

    private Video copyMetadata(Video source, String title, String fileName, long durationMs) {
        Video v = new Video();
        v.setTitle(title);
        v.setFileName(fileName);
        v.setDurationMs(durationMs);
        v.setCreators(new HashSet<>(source.getCreators()));
        v.setTags(new HashSet<>(source.getTags()));
        v.setSourceIndex(source.getSourceIndex());
        v.setComment(source.getComment());
        v.setFavorite(Boolean.TRUE.equals(source.getFavorite()));
        v.setFavoriteAt(Boolean.TRUE.equals(source.getFavorite()) ? LocalDateTime.now() : null);
        v.setArchived(false);
        v.setLastWatchedAt(source.getLastWatchedAt());
        v.setCreatedAt(LocalDateTime.now());
        return v;
    }

    // Le nombre de vues est calculé depuis video_watch_log : on duplique l'historique.
    private void copyWatchLogs(Long sourceId, Long targetId) {
        List<VideoWatchLog> copies = new ArrayList<>();
        for (VideoWatchLog log : videoWatchLogRepository.findByVideoId(sourceId)) {
            VideoWatchLog copy = new VideoWatchLog();
            copy.setVideoId(targetId);
            copy.setPage(log.getPage());
            copy.setUsername(log.getUsername());
            copy.setWatchedSeconds(log.getWatchedSeconds());
            copy.setWatchedAt(log.getWatchedAt());
            copies.add(copy);
        }
        videoWatchLogRepository.saveAll(copies);
    }

    // Ancres des vidéos sources comprises dans un clip, recalées sur la timeline finale.
    private List<Integer> remapAnchors(List<Clip> clips) {
        double[] offsets = clipOffsets(clips);
        Map<Long, List<VideoAnchor>> bySource = new HashMap<>();
        TreeSet<Integer> result = new TreeSet<>();
        for (int i = 0; i < clips.size(); i++) {
            Clip c = clips.get(i);
            List<VideoAnchor> anchors = bySource.computeIfAbsent(c.videoId(), videoAnchorRepository::findByVideoIdOrderBySecondsAsc);
            for (VideoAnchor a : anchors) {
                if (a.getSeconds() >= c.start() && a.getSeconds() < c.end()) {
                    result.add((int) Math.floor(offsets[i] + a.getSeconds() - c.start()));
                }
            }
        }
        return new ArrayList<>(result);
    }

    private void saveAnchors(Video target, List<Integer> seconds) {
        List<VideoAnchor> copies = new ArrayList<>();
        for (Integer s : seconds) {
            VideoAnchor copy = new VideoAnchor();
            copy.setVideo(target);
            copy.setSeconds(s);
            copy.setCreatedAt(LocalDateTime.now());
            copies.add(copy);
        }
        videoAnchorRepository.saveAll(copies);
    }

    // ==================================================================================
    // ffmpeg
    // ==================================================================================

    private void runFfmpegMontage(ClipJob job, Montage m, Map<Long, Path> sources, Path output, double totalSeconds) throws Exception {
        List<Clip> clips = m.clips();
        List<String> cmd = new ArrayList<>(List.of("ffmpeg", "-y", "-hide_banner", "-nostats"));
        // Une entrée par clip avec -ss/-t avant -i : saut rapide dans les longues vidéos.
        for (Clip c : clips) {
            cmd.addAll(List.of(
                    "-ss", String.format(Locale.ROOT, "%.3f", c.start()),
                    "-t", String.format(Locale.ROOT, "%.3f", c.duration()),
                    "-i", sources.get(c.videoId()).toString()));
        }

        Map<Long, Boolean> audioBySource = new HashMap<>();
        for (Map.Entry<Long, Path> e : sources.entrySet()) audioBySource.put(e.getKey(), hasAudioStream(e.getValue()));
        boolean anyAudio = audioBySource.containsValue(true);
        boolean singleSource = sources.size() == 1;
        boolean anyCrossfade = clips.stream().anyMatch(Clip::crossfade);

        StringBuilder f = new StringBuilder();
        String vLabel;
        String aLabel = null;

        if (singleSource && !anyCrossfade) {
            // Cas simple (découpe d'une seule vidéo) : concaténation directe, sans mise à l'échelle.
            for (int i = 0; i < clips.size(); i++) {
                f.append('[').append(i).append(":v:0]");
                if (anyAudio) f.append('[').append(i).append(":a:0]");
            }
            f.append("concat=n=").append(clips.size()).append(":v=1:a=").append(anyAudio ? 1 : 0)
                    .append("[vcat]").append(anyAudio ? "[acat]" : "");
            vLabel = "[vcat]";
            if (anyAudio) aLabel = "[acat]";
        } else {
            // Plusieurs sources ou fondus : toutes les images ramenées à la taille / cadence de la
            // première source (bandes noires si besoin), son en stéréo 48 kHz (silence si absent).
            double[] geometry = probeVideo(sources.get(clips.get(0).videoId()));
            int w = (int) geometry[0];
            int h = (int) geometry[1];
            String fps = String.format(Locale.ROOT, "%.4f", geometry[2]);
            for (int i = 0; i < clips.size(); i++) {
                Clip c = clips.get(i);
                f.append(String.format(Locale.ROOT,
                        "[%d:v:0]scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=%s,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v%d];",
                        i, w, h, w, h, fps, i));
                if (anyAudio) {
                    if (Boolean.TRUE.equals(audioBySource.get(c.videoId()))) {
                        f.append(String.format(Locale.ROOT,
                                "[%d:a:0]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[a%d];", i, i));
                    } else {
                        f.append(String.format(Locale.ROOT,
                                "anullsrc=r=48000:cl=stereo,atrim=duration=%.3f,asetpts=PTS-STARTPTS[a%d];", c.duration(), i));
                    }
                }
            }
            String cv = "[v0]";
            String ca = anyAudio ? "[a0]" : null;
            double length = clips.get(0).duration();
            for (int i = 1; i < clips.size(); i++) {
                Clip c = clips.get(i);
                String nv = "[vx" + i + "]";
                String na = "[ax" + i + "]";
                if (c.crossfade()) {
                    f.append(String.format(Locale.ROOT, "%s[v%d]xfade=transition=fade:duration=%.3f:offset=%.3f%s;",
                            cv, i, c.transition(), Math.max(0, length - c.transition()), nv));
                    if (anyAudio) f.append(String.format(Locale.ROOT, "%s[a%d]acrossfade=d=%.3f%s;", ca, i, c.transition(), na));
                    length += c.duration() - c.transition();
                } else {
                    if (anyAudio) {
                        f.append(cv).append(ca).append("[v").append(i).append("][a").append(i).append("]concat=n=2:v=1:a=1")
                                .append(nv).append(na).append(';');
                    } else {
                        f.append(cv).append("[v").append(i).append("]concat=n=2:v=1:a=0").append(nv).append(';');
                    }
                    length += c.duration();
                }
                cv = nv;
                if (anyAudio) ca = na;
            }
            f.setLength(f.length() - 1); // dernier ';'
            vLabel = cv;
            aLabel = ca;
        }

        // Fondus au noir, puis réglage du son (1.0 = inchangé).
        List<String> vFilters = new ArrayList<>();
        List<String> aFilters = new ArrayList<>();
        if (m.fadeIn() > 0) {
            vFilters.add(String.format(Locale.ROOT, "fade=t=in:st=0:d=%.3f", m.fadeIn()));
            aFilters.add(String.format(Locale.ROOT, "afade=t=in:st=0:d=%.3f", m.fadeIn()));
        }
        if (m.fadeOut() > 0) {
            double st = Math.max(0, totalSeconds - m.fadeOut());
            vFilters.add(String.format(Locale.ROOT, "fade=t=out:st=%.3f:d=%.3f", st, m.fadeOut()));
            aFilters.add(String.format(Locale.ROOT, "afade=t=out:st=%.3f:d=%.3f", st, m.fadeOut()));
        }
        if (Math.abs(m.volume() - 1.0) > 0.005) aFilters.add(String.format(Locale.ROOT, "volume=%.3f:precision=float", m.volume()));
        if (!vFilters.isEmpty()) {
            f.append(';').append(vLabel).append(String.join(",", vFilters)).append("[vout]");
            vLabel = "[vout]";
        }
        if (aLabel != null && !aFilters.isEmpty()) {
            f.append(';').append(aLabel).append(String.join(",", aFilters)).append("[aout]");
            aLabel = "[aout]";
        }

        cmd.addAll(List.of("-filter_complex", f.toString(), "-map", vLabel));
        if (aLabel != null) cmd.addAll(List.of("-map", aLabel, "-c:a", "aac", "-b:a", "160k"));
        cmd.addAll(List.of(
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                "-movflags", "+faststart",
                "-progress", "pipe:1",
                output.toString()));

        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.redirectErrorStream(true);
        Process process = pb.start();
        StringBuilder tail = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.startsWith("out_time_us=") || line.startsWith("out_time_ms=")) {
                    try {
                        double seconds = Long.parseLong(line.substring(line.indexOf('=') + 1).trim()) / 1_000_000.0;
                        double ratio = totalSeconds > 0 ? Math.min(1, seconds / totalSeconds) : 0;
                        job.progress = 0.10 + 0.80 * ratio;
                    } catch (NumberFormatException ignored) {
                        // "N/A" au tout début
                    }
                } else if (!line.contains("=")) {
                    tail.append(line).append('\n');
                    if (tail.length() > 4000) tail.delete(0, tail.length() - 4000);
                }
            }
        }
        int exit = process.waitFor();
        if (exit != 0 || !Files.exists(output) || Files.size(output) == 0) {
            log.error("[CLIP] ffmpeg a échoué (code {}):\n{}\nFiltre : {}", exit, tail, f);
            throw new IllegalStateException("ffmpeg a échoué (code " + exit + ")");
        }
        job.progress = 0.90;
    }

    /** Largeur, hauteur (paires) et cadence de la première piste vidéo ; 1280x720 à 30 i/s par défaut. */
    private double[] probeVideo(Path file) {
        double[] result = {1280, 720, 30};
        try {
            Process p = new ProcessBuilder("ffprobe", "-v", "error", "-select_streams", "v:0",
                    "-show_entries", "stream=width,height,r_frame_rate", "-of", "csv=p=0", file.toString())
                    .redirectErrorStream(true).start();
            String out;
            try (InputStream in = p.getInputStream()) {
                out = new String(in.readAllBytes(), StandardCharsets.UTF_8).trim();
            }
            if (p.waitFor() != 0 || out.isEmpty()) return result;
            String[] parts = out.split("\\R")[0].split(",");
            int w = Integer.parseInt(parts[0].trim());
            int h = Integer.parseInt(parts[1].trim());
            if (w > 0 && h > 0) {
                result[0] = w - (w % 2);
                result[1] = h - (h % 2);
            }
            if (parts.length > 2) {
                String[] rate = parts[2].trim().split("/");
                double fps = rate.length == 2 ? Double.parseDouble(rate[0]) / Double.parseDouble(rate[1]) : Double.parseDouble(rate[0]);
                if (Double.isFinite(fps) && fps >= 10 && fps <= 120) result[2] = fps;
            }
        } catch (Exception e) {
            log.warn("[CLIP] ffprobe impossible sur {}: {}", file, e.getMessage());
        }
        return result;
    }


    private boolean hasAudioStream(Path file) {
        try {
            Process p = new ProcessBuilder("ffprobe", "-v", "error", "-select_streams", "a",
                    "-show_entries", "stream=index", "-of", "csv=p=0", file.toString())
                    .redirectErrorStream(true).start();
            String out;
            try (InputStream in = p.getInputStream()) {
                out = new String(in.readAllBytes(), StandardCharsets.UTF_8).trim();
            }
            return p.waitFor() == 0 && !out.isEmpty();
        } catch (Exception e) {
            return true;
        }
    }

    private boolean generateThumbnail(Path video, Path out, long durationMs) {
        String seek = durationMs < 10 * 60 * 1000L ? (durationMs > 6000 ? "3" : "0") : "35";
        return runQuietly(List.of("ffmpeg", "-y", "-ss", seek, "-i", video.toString(),
                "-frames:v", "1", "-vf", "scale=" + thumbWidth + ":-1", "-q:v", "4", out.toString()), out);
    }

    private boolean generateStoryboard(Path video, Path out, long durationMs) {
        if (durationMs <= 0) return false;
        double fps = StoryboardService.FRAME_COUNT / (durationMs / 1000.0);
        return runQuietly(List.of("ffmpeg", "-y", "-i", video.toString(),
                "-vf", String.format(Locale.ROOT, "fps=%f,scale=%d:%d,tile=%dx%d", fps,
                        StoryboardService.TILE_WIDTH, StoryboardService.TILE_HEIGHT,
                        StoryboardService.COLS, StoryboardService.ROWS),
                "-frames:v", "1", "-update", "1", "-q:v", "4", out.toString()), out);
    }

    private boolean runQuietly(List<String> cmd, Path expectedOutput) {
        try {
            Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
            try (InputStream in = p.getInputStream()) {
                in.readAllBytes();
            }
            return p.waitFor() == 0 && Files.exists(expectedOutput) && Files.size(expectedOutput) > 0;
        } catch (Exception e) {
            log.warn("[CLIP] {} a échoué: {}", cmd.get(0), e.getMessage());
            return false;
        }
    }

    /** Brouille ou restaure un fichier (XOR symétrique), par blocs. */
    private void transformFile(Path src, Path dest) throws Exception {
        try (InputStream in = Files.newInputStream(src); OutputStream out = Files.newOutputStream(dest)) {
            byte[] buffer = new byte[1024 * 1024];
            long pos = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                fileObfuscationService.transform(buffer, 0, read, pos);
                out.write(buffer, 0, read);
                pos += read;
            }
        }
    }

    private void deleteQuietly(Path path) {
        if (path == null) return;
        try {
            Files.deleteIfExists(path);
        } catch (Exception ignored) {
        }
    }
}
