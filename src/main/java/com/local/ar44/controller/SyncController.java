package com.local.ar44.controller;

import com.local.ar44.service.SyncService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/** Synchro PC / iPad / Drive : liste proposée, validation, avancement. */
@RestController
@RequestMapping("/api/sync")
public class SyncController {

    public record Ids(List<Long> ids) {}

    private final SyncService sync;

    public SyncController(SyncService sync) {
        this.sync = sync;
    }

    @GetMapping
    public Map<String, Object> status() {
        return sync.status();
    }

    /** Déplacements conseillés d'après les notes, les tailles choisies et la place des Drive. */
    @GetMapping("/proposal")
    public Map<String, Object> proposal() {
        return sync.proposal();
    }

    /** Valide ces déplacements : ils partent à l'heure de la synchro. */
    @PostMapping
    public Map<String, Object> program(@RequestBody Ids body) {
        return sync.program(body.ids());
    }

    @PostMapping("/now")
    public Map<String, Object> now() {
        return sync.now();
    }

    /** Annule ce qui reste à faire ; ce qui est déjà déplacé le reste. */
    @DeleteMapping
    public Map<String, Object> cancel() {
        return sync.cancel();
    }

    @ExceptionHandler({IllegalArgumentException.class, IllegalStateException.class})
    public ResponseEntity<String> refused(RuntimeException e) {
        return ResponseEntity.badRequest().body(e.getMessage());
    }
}
