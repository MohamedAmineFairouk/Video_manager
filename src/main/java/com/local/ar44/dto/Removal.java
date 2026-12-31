package com.local.ar44.dto;

import jakarta.persistence.*;
import lombok.Data;

/** Copie d'une vidéo supprimée de l'application, encore à effacer de l'iPad ou d'un Drive (voir RemovalService). */
@Entity
@Data
public class Removal {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private Long videoId;

    private Integer slot; // compte Drive ; null : l'iPad

    private String fileId; // fichier dans ce Drive
}
