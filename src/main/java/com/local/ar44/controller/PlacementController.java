package com.local.ar44.controller;

import com.local.ar44.service.PlacementService;
import com.local.ar44.service.SyncService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

/** Répartition PC / iPad / Drive d'après la note. */
@RestController
@RequestMapping("/api/placement")
public class PlacementController {

    public record Limits(Integer pc, Integer ipad) {}

    private final PlacementService placement;
    private final SyncService sync;

    public PlacementController(PlacementService placement, SyncService sync) {
        this.placement = placement;
        this.sync = sync;
    }

    @GetMapping
    public Map<String, Object> plan() {
        return placement.plan();
    }

    @PostMapping("/limits")
    public Map<String, Object> limits(@RequestBody Limits l) {
        sync.changeLimits(l.pc(), l.ipad());
        return placement.plan();
    }

    @ExceptionHandler({IllegalArgumentException.class, IllegalStateException.class})
    public ResponseEntity<String> refused(RuntimeException e) {
        return ResponseEntity.badRequest().body(e.getMessage());
    }
}
