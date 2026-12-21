package com.local.ar44.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;

/**
 * Corbeille « a_supprimer » à côté du jar (même dossier que la suppression de vidéos dans
 * VideoController) : les fichiers remplacés y sont déplacés plutôt que supprimés, préfixés par
 * l'id de la vidéo. Réessaie quelques fois car, sous Windows, un fichier qui vient d'être lu
 * en streaming peut rester verrouillé un court instant.
 */
@Service
public class TrashService {

    private static final Logger log = LoggerFactory.getLogger(TrashService.class);
    private static final String TRASH_DIR_NAME = "a_supprimer";

    public void moveToTrash(Path source, Long videoId, String label) {
        if (source == null || !Files.isRegularFile(source)) return;
        try {
            Path trashDir = Paths.get(System.getProperty("user.dir"), TRASH_DIR_NAME);
            Files.createDirectories(trashDir);
            Path target = trashDir.resolve(videoId + "_" + source.getFileName());
            for (int attempt = 1; attempt <= 8; attempt++) {
                try {
                    Files.move(source, target, StandardCopyOption.REPLACE_EXISTING);
                    log.info("[TRASH] {} déplacé vers la corbeille: {}", label, target);
                    return;
                } catch (FileSystemException e) {
                    if (attempt == 8) throw e;
                    Thread.sleep(500);
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            log.error("[TRASH] Impossible de déplacer {} vers la corbeille ({}): {}", label, source, e.getMessage());
        }
    }
}
