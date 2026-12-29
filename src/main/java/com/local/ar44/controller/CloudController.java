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
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Comptes cloud (Google Drive, S3) : connexion, clé de chiffrement, envoi (la récupération passe par /api/storage/reintegrate). */
@RestController
@RequestMapping("/api/cloud")
public class CloudController {

    private final CloudAccounts drives;
    private final CloudKeyService keys;
    private final StorageService storage;
    private final AppConfigService config;
    private final CloudQueueService queue;
    private final TransferMeter meter;

    public CloudController(CloudAccounts drives, CloudKeyService keys, StorageService storage, AppConfigService config,
                           CloudQueueService queue, TransferMeter meter) {
        this.meter = meter;
        this.drives = drives;
        this.keys = keys;
        this.storage = storage;
        this.config = config;
        this.queue = queue;
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("dir", drives.dir().toString());
        m.put("hasClient", drives.hasClient());
        m.put("connected", drives.isConnected());
        m.put("keySaved", keys.isSaved());
        m.put("keyMissing", keys.isMissing());
        // used et limit additionnent les comptes joignables ; error : aucun ne l'est.
        Map<Integer, long[]> contents = drives.contents();
        List<Map<String, Object>> accounts = new ArrayList<>();
        long used = 0, limit = 0;
        boolean unlimited = false, reachable = false;
        String error = null;
        for (CloudAccount d : drives.known()) {
            Map<String, Object> a = new LinkedHashMap<>();
            long[] content = contents.getOrDefault(d.slot(), new long[2]);
            a.put("slot", d.slot());
            a.put("kind", d.kind());
            a.put("connected", d.isConnected());
            a.put("videos", content[0]);
            a.put("bytes", content[1]);
            if (d.isConnected()) {
                try {
                    CloudAccount.Usage info = d.usage();
                    a.put("used", info.used());
                    a.put("limit", info.limit());
                    used += info.used();
                    limit += info.limit();
                    unlimited |= info.limit() <= 0;
                    reachable = true;
                } catch (IOException e) {
                    a.put("error", e.getMessage());
                    error = e.getMessage();
                }
            }
            a.put("label", d.label());
            a.put("s3", drives.s3Place(d.slot())); // pour préremplir le formulaire, sans les clés
            accounts.add(a);
        }
        m.put("accounts", accounts);
        m.put("used", used);
        m.put("limit", unlimited ? 0 : limit);
        if (!reachable && error != null) m.put("error", error);
        return m;
    }

    @PostMapping("/connect")
    public ResponseEntity<?> connect(@RequestParam(required = false) Integer slot, HttpServletRequest request) {
        if (!isLocal(request)) return ResponseEntity.status(403).body("À faire depuis le PC où tourne l'application.");
        try {
            return ResponseEntity.ok(Map.of("url", drives.startAuth(request.getLocalPort(), slot)));
        } catch (IOException | IllegalArgumentException e) {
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
            String account = drives.finishAuth(state, code).label();
            queue.resume();
            message = "Google Drive est connecté : " + account + ". Tu peux fermer cet onglet et revenir à l'application.";
            ok = true;
        } catch (IOException e) {
            message = "Connexion impossible : " + e.getMessage() + ".";
        }
        return ResponseEntity.status(ok ? 200 : 400).body("<!doctype html><meta charset=utf-8><title>Ar44</title>"
                + "<body style='background:#111;color:#eee;font:18px system-ui;display:grid;place-items:center;height:90vh;text-align:center'><p>"
                + (ok ? "✅ " : "⚠️ ") + HtmlUtils.htmlEscape(message) + "</p>");
    }

    /** Ajoute, reconnecte ou modifie un compte S3 ; l'accès est essayé avant d'être gardé. */
    @PostMapping("/s3")
    public ResponseEntity<?> connectS3(@RequestBody CloudAccounts.S3Form body, HttpServletRequest request) {
        if (!isLocal(request)) return ResponseEntity.status(403).body("À faire depuis le PC où tourne l'application.");
        try {
            drives.connectS3(body);
            queue.resume();
            return ResponseEntity.ok(status());
        } catch (IOException | IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @PostMapping("/disconnect")
    public ResponseEntity<?> disconnect(@RequestParam int slot) throws IOException {
        drives.get(slot).disconnect();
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
    public record UploadRequest(List<Long> ids, Boolean keepLocal, Integer account) {}

    public record IdsRequest(List<Long> ids) {}

    @GetMapping("/videos")
    public List<Map<String, Object>> videos() {
        return storage.cloudList();
    }

    @GetMapping("/download-time")
    public Map<String, Long> downloadTime(@RequestParam List<Long> ids) {
        return storage.downloadTime(ids);
    }

    /** Ajoute à la file d'attente des envois. */
    @PostMapping("/upload")
    public ResponseEntity<?> upload(@RequestBody UploadRequest body) {
        try {
            return ResponseEntity.ok(queue.add(body.ids() == null ? List.of() : body.ids(), !Boolean.FALSE.equals(body.keepLocal()), body.account()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @GetMapping("/queue")
    public Map<String, Object> queue() {
        return queue.status();
    }

    @GetMapping("/stats")
    public Map<String, Object> stats() {
        return meter.summary();
    }

    /** Quand envoyer, à quelle vitesse et vers quel compte. */
    @PostMapping("/settings")
    public ResponseEntity<?> settings(@RequestBody CloudQueueService.Settings body) {
        try {
            return ResponseEntity.ok(queue.saveSettings(body));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @PostMapping("/queue/pause")
    public Map<String, Object> pauseQueue() {
        return queue.pause();
    }

    /** Envoie sans attendre l'heure prévue : toute la file, ou seulement ids. */
    @PostMapping("/queue/now")
    public Map<String, Object> sendNow(@RequestBody IdsRequest body) {
        return queue.sendNow(body.ids() == null ? List.of() : body.ids());
    }

    /** Fin de la pause : retour à l'horaire. */
    @PostMapping("/queue/unpause")
    public Map<String, Object> unpauseQueue() {
        return queue.unpause();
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
