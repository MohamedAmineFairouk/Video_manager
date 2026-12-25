package com.local.ar44.service;

import com.local.ar44.repo.VideoRepository;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Base64;
import java.util.HexFormat;

/**
 * Clé de chiffrement des vidéos du cloud, dans cloud/ar44_cle_cloud.txt. Sans elle, ces vidéos sont
 * irrécupérables : l'envoi reste bloqué tant que l'utilisateur n'a pas confirmé l'avoir sauvegardée, et
 * elle n'est jamais recréée si des vidéos en dépendent déjà.
 */
@Service
public class CloudKeyService {

    public static final String FILE_NAME = "ar44_cle_cloud.txt";
    private static final String SAVED_FILE = "cle_sauvegardee.txt";
    private static final String PREFIX = "AR44-CLE:";

    private final GoogleDriveService drive;
    private final VideoRepository videoRepository;

    public CloudKeyService(GoogleDriveService drive, VideoRepository videoRepository) {
        this.drive = drive;
        this.videoRepository = videoRepository;
    }

    private Path file() { return drive.dir().resolve(FILE_NAME); }

    /** Des vidéos du cloud existent mais la clé n'est plus là. */
    public boolean isMissing() {
        return !Files.isRegularFile(file()) && videoRepository.existsByCloudFileIdIsNotNull();
    }

    public synchronized byte[] key() throws IOException {
        Path file = file();
        if (!Files.isRegularFile(file)) {
            if (isMissing()) throw new IOException("clé de chiffrement absente : remets " + FILE_NAME + " dans " + drive.dir());
            Files.createDirectories(drive.dir());
            String text = "Clé de chiffrement des vidéos Ar44 envoyées dans le cloud.\r\n"
                    + "À garder en lieu sûr, hors de ce PC : sans elle, ces vidéos sont irrécupérables.\r\n"
                    + "Pour la restaurer : remettre ce fichier dans le dossier « cloud » de l'application.\r\n\r\n"
                    + PREFIX + Base64.getEncoder().encodeToString(CloudCrypto.newKey()) + "\r\n";
            Path tmp = drive.dir().resolve(FILE_NAME + ".tmp");
            Files.writeString(tmp, text, StandardCharsets.UTF_8);
            Files.move(tmp, file); // n'écrase jamais une clé existante
        }
        for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
            if (!line.startsWith(PREFIX)) continue;
            try {
                byte[] key = Base64.getDecoder().decode(line.substring(PREFIX.length()).trim());
                if (key.length == CloudCrypto.KEY_BYTES) return key;
            } catch (IllegalArgumentException ignored) {
                // ligne abîmée
            }
        }
        throw new IOException("le fichier " + FILE_NAME + " est abîmé : remets ta sauvegarde");
    }

    public byte[] fileContent() throws IOException {
        key();
        return Files.readAllBytes(file());
    }

    /** La sauvegarde a été confirmée pour cette clé précise. */
    public boolean isSaved() {
        try {
            Path marker = drive.dir().resolve(SAVED_FILE);
            return Files.isRegularFile(file()) && Files.isRegularFile(marker)
                    && Files.readString(marker).trim().equals(fingerprint());
        } catch (IOException e) {
            return false;
        }
    }

    public void confirmSaved() throws IOException {
        Files.writeString(drive.dir().resolve(SAVED_FILE), fingerprint());
    }

    private String fingerprint() throws IOException {
        return HexFormat.of().formatHex(CloudCrypto.fingerprint(key()));
    }
}
