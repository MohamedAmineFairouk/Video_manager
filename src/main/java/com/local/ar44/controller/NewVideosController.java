package com.local.ar44.controller;

import com.local.ar44.service.NewVideoImportService;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.Duration;
import java.util.List;
import java.util.Map;

/** Nouvelles vidéos déposées dans le dossier new_videos : liste, aperçu, chargement en tâche de fond. */
@RestController
@RequestMapping("/api/new-videos")
public class NewVideosController {

    private final NewVideoImportService service;

    public NewVideosController(NewVideoImportService service) {
        this.service = service;
    }

    @GetMapping
    public Map<String, Object> list() {
        return service.list();
    }

    @GetMapping("/count")
    public Map<String, Object> count() {
        return Map.of("count", service.count());
    }

    @GetMapping("/preview")
    public ResponseEntity<byte[]> preview(@RequestParam String name) throws InterruptedException {
        byte[] image = service.preview(name);
        if (image == null) return ResponseEntity.notFound().build();
        return ResponseEntity.ok()
                .contentType(MediaType.IMAGE_JPEG)
                .cacheControl(CacheControl.maxAge(Duration.ofHours(1)).cachePrivate())
                .body(image);
    }

    @PostMapping("/import")
    public ResponseEntity<?> start(@RequestBody Map<String, List<String>> body) {
        try {
            return ResponseEntity.ok(service.start(body.get("names")));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @GetMapping("/job")
    public ResponseEntity<?> job() {
        Map<String, Object> job = service.job();
        return job == null ? ResponseEntity.noContent().build() : ResponseEntity.ok(job);
    }
}
