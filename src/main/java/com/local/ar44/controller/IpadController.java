package com.local.ar44.controller;

import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoRepository;
import com.local.ar44.service.IpadService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

/** Partage de l'iPad : adresse, état, et vidéos qu'on peut y lire maintenant. */
@RestController
@RequestMapping("/api/ipad")
public class IpadController {

    public record Address(String url) {}

    private final IpadService ipad;
    private final VideoRepository videos;

    public IpadController(IpadService ipad, VideoRepository videos) {
        this.ipad = ipad;
        this.videos = videos;
    }

    /** { url, online, count, cable } */
    @GetMapping
    public Map<String, Object> state() {
        Map<String, Object> m = new HashMap<>();
        m.put("url", ipad.url());
        try {
            if (!ipad.reachable()) throw new IOException(IpadService.OFF); // la liste gardée ne prouve rien
            m.put("count", ipad.list().size());
            m.put("online", true);
            m.put("cable", ipad.byCable());
        } catch (IOException e) {
            m.put("online", false);
        }
        return m;
    }

    /** { known, online, cable } pour le voyant, sans lire la liste. */
    @GetMapping("/link")
    public Map<String, Object> link() {
        boolean online = ipad.reachable();
        return Map.of("known", ipad.url() != null, "online", online, "cable", online && ipad.byCable());
    }

    @PostMapping
    public Map<String, Object> save(@RequestBody Address body) {
        ipad.saveUrl(body.url());
        return state();
    }

    /** { ready, error } : la vidéo peut-elle être lue sur l'iPad maintenant ? */
    @GetMapping("/videos/{id}")
    public Map<String, Object> ready(@PathVariable Long id) {
        Video v = videos.findById(id).orElse(null);
        if (v == null || !v.isOnIpad()) return Map.of("ready", false, "error", "Cette vidéo n'est pas sur l'iPad.");
        try {
            ipad.find(v);
            return Map.of("ready", true);
        } catch (IOException e) {
            return Map.of("ready", false, "error", e.getMessage());
        }
    }

    @ExceptionHandler(IllegalArgumentException.class)
    public ResponseEntity<String> refused(IllegalArgumentException e) {
        return ResponseEntity.badRequest().body(e.getMessage());
    }
}
