package com.local.ar44.controller;

import com.local.ar44.service.StorageService;
import com.local.ar44.service.TempDownloadService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/** Vidéos du cloud téléchargées le temps d'une lecture. {id} : numéro négatif choisi par le lecteur. */
@RestController
@RequestMapping("/api/player/{id}")
public class PlayerController {

    private final StorageService storage;
    private final TempDownloadService temps;

    public PlayerController(StorageService storage, TempDownloadService temps) {
        this.storage = storage;
        this.temps = temps;
    }

    /** Tâche lancée, 204 s'il n'y a rien à télécharger, 409 si une autre opération est en cours. */
    @PostMapping("/download")
    public ResponseEntity<?> download(@PathVariable long id, @RequestBody Map<String, List<Long>> body) {
        if (id >= 0) return ResponseEntity.badRequest().build();
        try {
            StorageService.StorageJob job = storage.startPlayerDownload(id, body.getOrDefault("ids", List.of()));
            return job == null ? ResponseEntity.noContent().build() : ResponseEntity.ok(job.toMap());
        } catch (IllegalStateException e) {
            return ResponseEntity.status(409).body(e.getMessage());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    /** Appelé régulièrement tant que le lecteur est ouvert, avec les vidéos de sa liste. */
    @PostMapping("/alive")
    public ResponseEntity<Void> alive(@PathVariable long id, @RequestBody Map<String, List<Long>> body) {
        if (id >= 0) return ResponseEntity.badRequest().build();
        temps.playerAlive(id, body.getOrDefault("ids", List.of()));
        return ResponseEntity.ok().build();
    }

    @PostMapping("/close")
    public ResponseEntity<Void> close(@PathVariable long id) {
        if (id >= 0) return ResponseEntity.badRequest().build();
        temps.closePlayer(id);
        return ResponseEntity.ok().build();
    }
}
