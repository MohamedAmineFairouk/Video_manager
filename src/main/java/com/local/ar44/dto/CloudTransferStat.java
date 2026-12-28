package com.local.ar44.dto;

import jakarta.persistence.*;
import lombok.Data;

import java.time.LocalDateTime;

/** Transferts avec un compte Google Drive pendant une heure, dans un sens. */
@Entity
@Data
@Table(uniqueConstraints = @UniqueConstraint(columnNames = {"hour_at", "upload", "account"}))
public class CloudTransferStat {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "hour_at", nullable = false)
    private LocalDateTime hourAt;

    private boolean upload;
    private int account;

    private long bytes;
    private long activeMs; // temps passé à transférer, pour la vitesse moyenne
    private long peak; // meilleur débit d'un morceau, en octets par seconde
    private int files;
    private int failures;
}
