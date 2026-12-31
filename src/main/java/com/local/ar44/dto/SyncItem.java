package com.local.ar44.dto;

import jakarta.persistence.*;
import lombok.Data;

/** Déplacement validé par l'utilisateur, fait à l'heure de la synchro dans l'ordre des ids (voir SyncService). */
@Entity
@Data
public class SyncItem {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(unique = true, nullable = false)
    private Long videoId;

    @Column(nullable = false)
    private String goal; // pc | ipad | drive

    private boolean backup; // iPad : garder aussi une copie dans un Drive

    private Integer slot; // Drive prévu pour sa copie, si elle est à envoyer

    private long size;

    private boolean done;

    private Boolean auto; // choisi par la synchro automatique, pas par l'utilisateur

    @Column(length = 1000)
    private String error; // null : pas de problème ; sinon laissée où elle est
}
