package com.local.ar44.dto;

import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import lombok.Data;

@Entity
@Data
public class AppConfig {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String mediaHost;
    private String pin;
    private String exportDir; // dossier sur l'autre disque où partent les vidéos exportées
    private String returnDir; // dossier où l'on dépose les vidéos à réintégrer
    private String theme; // thème de couleurs de l'interface (null = thème par défaut)
}
