package com.local.ar44.controller;

import com.local.ar44.service.VideoClipService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Éditeur du lecteur : découpe, montage multi-vidéos et remplacement de fichier (tâches de fond). */
@RestController
@RequestMapping("/api/videos")
public class VideoClipController {

    private final VideoClipService videoClipService;

    public VideoClipController(VideoClipService videoClipService) {
        this.videoClipService = videoClipService;
    }

    // Corps : { "title": "...", "volume": 1.5, "segments": [ { "start": 12.5, "end": 40 }, ... ] }
    // (secondes ; volume = multiplicateur du son, 1 = inchangé ; sans segment, toute la vidéo)
    @PostMapping("/{id}/clip")
    public ResponseEntity<?> createClip(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        List<VideoClipService.Segment> segments = new ArrayList<>();
        if (body.get("segments") instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof Map<?, ?> m && m.get("start") instanceof Number s && m.get("end") instanceof Number e) {
                    segments.add(new VideoClipService.Segment(s.doubleValue(), e.doubleValue()));
                }
            }
        }
        String title = body.get("title") instanceof String t ? t : null;
        double volume = body.get("volume") instanceof Number v ? v.doubleValue() : 1.0;
        try {
            return ResponseEntity.ok(videoClipService.start(id, segments, title, volume).toMap());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    // Montage libre. Corps :
    // { "title": "...", "mode": "new" | "replace", "volume": 1, "fadeIn": 0, "fadeOut": 0,
    //   "clips": [ { "videoId": 12, "start": 0, "end": 40, "transition": "cut" | "fade", "transitionDuration": 1 }, ... ] }
    @PostMapping("/{id}/montage")
    public ResponseEntity<?> createMontage(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        List<VideoClipService.Clip> clips = new ArrayList<>();
        if (body.get("clips") instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof Map<?, ?> m && m.get("videoId") instanceof Number vid
                        && m.get("start") instanceof Number s && m.get("end") instanceof Number e) {
                    boolean fade = "fade".equals(m.get("transition"));
                    double t = m.get("transitionDuration") instanceof Number d ? d.doubleValue() : 1.0;
                    clips.add(new VideoClipService.Clip(vid.longValue(), s.doubleValue(), e.doubleValue(), fade, t));
                }
            }
        }
        String title = body.get("title") instanceof String t ? t : null;
        boolean replace = "replace".equals(body.get("mode"));
        double volume = body.get("volume") instanceof Number v ? v.doubleValue() : 1.0;
        double fadeIn = body.get("fadeIn") instanceof Number v ? v.doubleValue() : 0;
        double fadeOut = body.get("fadeOut") instanceof Number v ? v.doubleValue() : 0;
        try {
            return ResponseEntity.ok(videoClipService.startMontage(
                    new VideoClipService.Montage(id, clips, title, replace, volume, fadeIn, fadeOut)).toMap());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    // Remplace le fichier de la vidéo {id} par une copie de celui de la vidéo {fromVideoId}
    // (la fiche de {id} est conservée, son ancien fichier part dans la corbeille).
    @PostMapping("/{id}/replace-file")
    public ResponseEntity<?> replaceFile(@PathVariable Long id, @RequestParam Long fromVideoId) {
        try {
            return ResponseEntity.ok(videoClipService.startFileSwap(id, fromVideoId).toMap());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    // Même chose avec une vidéo du dossier new_videos. Corps : { "name": "fichier.mp4" }
    @PostMapping("/{id}/replace-file/new")
    public ResponseEntity<?> replaceFileWithNew(@PathVariable Long id, @RequestBody Map<String, String> body) {
        try {
            return ResponseEntity.ok(videoClipService.startNewFileSwap(id, body.get("name")).toMap());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @GetMapping("/clip-jobs")
    public List<Map<String, Object>> listJobs() {
        return videoClipService.listJobs().stream().map(VideoClipService.ClipJob::toMap).toList();
    }

    @GetMapping("/clip-jobs/{jobId}")
    public ResponseEntity<Map<String, Object>> getJob(@PathVariable String jobId) {
        VideoClipService.ClipJob job = videoClipService.getJob(jobId);
        return job == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(job.toMap());
    }
}
