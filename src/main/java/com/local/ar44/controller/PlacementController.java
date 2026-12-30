package com.local.ar44.controller;

import com.local.ar44.service.PlacementService;
import com.local.ar44.service.StorageService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/** Répartition PC / iPad / Drive d'après la note. */
@RestController
@RequestMapping("/api/placement")
public class PlacementController {

    public record Limits(Integer pc, Integer ipad) {}

    public record Ipad(List<Long> ids, boolean on) {}

    public record Ids(List<Long> ids) {}

    private final PlacementService placement;
    private final StorageService storage;

    public PlacementController(PlacementService placement, StorageService storage) {
        this.placement = placement;
        this.storage = storage;
    }

    @GetMapping
    public Map<String, Object> plan() {
        return placement.plan();
    }

    @PostMapping("/limits")
    public Map<String, Object> limits(@RequestBody Limits l) {
        placement.saveLimits(l.pc(), l.ipad());
        return placement.plan();
    }

    @PostMapping("/ipad")
    public Map<String, Object> ipad(@RequestBody Ipad body) {
        return Map.of("updated", placement.markIpad(body.ids(), body.on()));
    }

    /** Ne garde que la copie de l'iPad : le fichier du PC va dans a_supprimer, celle du cloud est retirée. */
    @PostMapping("/ipad-only")
    public Map<String, Object> ipadOnly(@RequestBody Ids body) {
        return storage.startIpadOnly(body.ids()).toMap();
    }

    /** Fichier rapporté de l'iPad, envoyé tel quel dans le corps de la requête. */
    @PutMapping("/{id}/file")
    public void restore(@PathVariable Long id, jakarta.servlet.http.HttpServletRequest request) throws java.io.IOException {
        storage.restoreFromIpad(id, request.getInputStream());
    }

    @ExceptionHandler({IllegalArgumentException.class, IllegalStateException.class})
    public ResponseEntity<String> refused(RuntimeException e) {
        return ResponseEntity.badRequest().body(e.getMessage());
    }
}
