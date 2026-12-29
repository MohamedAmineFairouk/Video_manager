package com.local.ar44.dto;

import jakarta.persistence.*;
import lombok.Data;

import java.time.LocalDateTime;

/** Vidéo à envoyer dans le cloud. Retirée de la file une fois envoyée ; l'ordre est celui des ids. */
@Entity
@Data
public class CloudQueueItem {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(unique = true, nullable = false)
    private Long videoId;

    private boolean keepLocal; // false : « expédier », le fichier local est supprimé après vérification

    private Integer account; // compte cloud choisi ; null : le Google Drive le moins chargé

    private Boolean move; // déjà dans l'autre sorte de cloud (Drive ou S3) : elle en est retirée une fois arrivée

    @Column(length = 1000)
    private String error; // null : en attente ; sinon mise de côté jusqu'à ce qu'on la relance

    private LocalDateTime addedAt;
}
