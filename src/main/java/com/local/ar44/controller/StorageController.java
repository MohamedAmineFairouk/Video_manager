package com.local.ar44.controller;

import com.local.ar44.service.StorageService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/** Espace disque et retour des vidéos sur le PC. */
@RestController
@RequestMapping("/api/storage")
public class StorageController {

    private final StorageService storageService;

    public StorageController(StorageService storageService) {
        this.storageService = storageService;
    }

    @GetMapping("/overview")
    public Map<String, Object> overview() {
        return storageService.overview();
    }

    @GetMapping("/sizes")
    public Map<Long, Long> sizes() {
        return storageService.sizes();
    }

    @PostMapping("/reintegrate")
    public ResponseEntity<?> reintegrate(@RequestBody Map<String, List<Long>> body) {
        try {
            return ResponseEntity.ok(storageService.startReintegrate(body.getOrDefault("ids", List.of())).toMap());
        } catch (IllegalArgumentException | IllegalStateException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    /** Des vidéos téléchargées pour une playlist restent finalement sur ce PC. */
    @PostMapping("/keep")
    public ResponseEntity<Void> keep(@RequestBody Map<String, List<Long>> body) {
        storageService.keepOnPc(body.getOrDefault("ids", List.of()));
        return ResponseEntity.ok().build();
    }

    @GetMapping("/job")
    public ResponseEntity<?> job() {
        Map<String, Object> job = storageService.currentJob();
        return job == null ? ResponseEntity.noContent().build() : ResponseEntity.ok(job);
    }
}
