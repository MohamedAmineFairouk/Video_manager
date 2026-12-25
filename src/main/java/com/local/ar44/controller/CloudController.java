package com.local.ar44.controller;

import com.local.ar44.service.*;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.util.HtmlUtils;

import java.io.IOException;
import java.net.InetAddress;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Google Drive : connexion, clé de chiffrement, envoi (la récupération passe par /api/storage/reintegrate). */
@RestController
@RequestMapping("/api/cloud")
public class CloudController {

    private final GoogleDriveService drive;
    private final CloudKeyService keys;
    private final StorageService storage;
    private final AppConfigService config;
    private final CloudQueueService queue;

    public CloudController(GoogleDriveService drive, CloudKeyService keys, StorageService storage, AppConfigService config,
                           CloudQueueService queue) {
        this.drive = drive;
        this.keys = keys;
        this.storage = storage;
        this.config = config;
        this.queue = queue;
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("dir", drive.dir().toString());
        m.put("hasClient", drive.hasClient());
        m.put("connected", drive.isConnected());
        m.put("keySaved", keys.isSaved());
        m.put("keyMissing", keys.isMissing());
        if (drive.isConnected()) {
            try {
                GoogleDriveService.Account a = drive.account();
                m.put("email", a.email());
                m.put("used", a.used());
                m.put("limit", a.limit());
            } catch (IOException e) {
                m.put("error", e.getMessage());
            }
        }
        return m;
    }

    @PostMapping("/connect")
    public ResponseEntity<?> connect(HttpServletRequest request) {
        if (!isLocal(request)) return ResponseEntity.status(403).body("À faire depuis le PC où tourne l'application.");
        try {
            return ResponseEntity.ok(Map.of("url", drive.startAuth(request.getLocalPort())));
        } catch (IOException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    /** Google renvoie ici le navigateur après l'autorisation. */
    @GetMapping(value = "/oauth/callback", produces = MediaType.TEXT_HTML_VALUE + ";charset=UTF-8")
    public ResponseEntity<String> callback(@RequestParam(required = false) String state, @RequestParam(required = false) String code,
                                           @RequestParam(required = false) String error) {
        String message;
        boolean ok = false;
        try {
            if (error != null || code == null) throw new IOException("autorisation refusée");
            drive.finishAuth(state, code);
            queue.resume();
            message = "Google Drive est connecté. Tu peux fermer cet onglet et revenir à l'application.";
            ok = true;
        } catch (IOException e) {
            message = "Connexion impossible : " + e.getMessage() + ".";
        }
        return ResponseEntity.status(ok ? 200 : 400).body("<!doctype html><meta charset=utf-8><title>Ar44</title>"
                + "<body style='background:#111;color:#eee;font:18px system-ui;display:grid;place-items:center;height:90vh;text-align:center'><p>"
                + (ok ? "✅ " : "⚠️ ") + HtmlUtils.htmlEscape(message) + "</p>");
    }

    @PostMapping("/disconnect")
    public ResponseEntity<?> disconnect() throws IOException {
        drive.disconnect();
        return ResponseEntity.ok(status());
    }

    /** Fichier de la clé, à sauvegarder : seulement depuis ce PC et avec le code PIN. */
    @PostMapping("/key")
    public ResponseEntity<?> key(@RequestBody Map<String, String> body, HttpServletRequest request) {
        if (!isLocal(request)) return ResponseEntity.status(403).body("À faire depuis le PC où tourne l'application.");
        if (!config.verifyPin(body.get("pin"))) return ResponseEntity.status(401).body("Code incorrect");
        try {
            return ResponseEntity.ok()
                    .header(HttpHeaders.CACHE_CONTROL, "no-store")
                    .contentType(MediaType.APPLICATION_OCTET_STREAM)
                    .body(keys.fileContent());
        } catch (IOException e) {
            return ResponseEntity.badRequest().contentType(MediaType.TEXT_PLAIN).body(e.getMessage().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
    }

    @PostMapping("/key/saved")
    public ResponseEntity<?> keySaved() {
        try {
            keys.confirmSaved();
            queue.resume();
            return ResponseEntity.ok(status());
        } catch (IOException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    /** keepLocal = false : « expédier », le fichier local est supprimé après vérification. */
    public record UploadRequest(List<Long> ids, Boolean keepLocal) {}

    public record IdsRequest(List<Long> ids) {}

    @GetMapping("/videos")
    public List<Map<String, Object>> videos() {
        return storage.cloudList();
    }

    /** Ajoute à la file d'attente des envois. */
    @PostMapping("/upload")
    public ResponseEntity<?> upload(@RequestBody UploadRequest body) {
        try {
            return ResponseEntity.ok(queue.add(body.ids() == null ? List.of() : body.ids(), !Boolean.FALSE.equals(body.keepLocal())));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @GetMapping("/queue")
    public Map<String, Object> queue() {
        return queue.status();
    }

    /** Reprend la file, avec les vidéos en échec (toutes, ou seulement ids). */
    @PostMapping("/queue/retry")
    public Map<String, Object> retryQueue(@RequestBody IdsRequest body) {
        return queue.retry(body.ids() == null ? List.of() : body.ids());
    }

    @PostMapping("/queue/remove")
    public Map<String, Object> removeFromQueue(@RequestBody IdsRequest body) {
        return queue.remove(body.ids() == null ? List.of() : body.ids());
    }

    /** Retire des vidéos du cloud ; refusé pour celles qui n'existent plus que là. */
    @PostMapping("/remove")
    public ResponseEntity<?> remove(@RequestBody IdsRequest body) {
        try {
            return ResponseEntity.ok(storage.startCloudRemove(body.ids() == null ? List.of() : body.ids()).toMap());
        } catch (IllegalArgumentException | IllegalStateException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    private static boolean isLocal(HttpServletRequest request) {
        try {
            return InetAddress.getByName(request.getRemoteAddr()).isLoopbackAddress();
        } catch (IOException e) {
            return false;
        }
    }
}
