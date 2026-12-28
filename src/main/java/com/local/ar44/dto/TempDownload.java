package com.local.ar44.dto;

import jakarta.persistence.*;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * Vidéo du cloud téléchargée pour une playlist : elle quitte le PC quand la playlist est supprimée. Une ligne
 * par playlist qui l'a demandée ; sans ligne, la vidéo est sur le PC parce que l'utilisateur l'a voulu.
 */
@Entity
@Data
@Table(uniqueConstraints = @UniqueConstraint(columnNames = {"video_id", "playlist_id"}))
public class TempDownload {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "video_id", nullable = false)
    private Long videoId;

    @Column(name = "playlist_id", nullable = false)
    private Long playlistId;

    private boolean released; // playlist supprimée : fichier local à retirer
    private LocalDateTime createdAt;
}
