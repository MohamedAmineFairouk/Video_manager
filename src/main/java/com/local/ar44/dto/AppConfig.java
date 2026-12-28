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
    // Envois vers le cloud (voir CloudQueueService) ; null = valeur par défaut
    private String cloudMode; // now | window | manual
    private String cloudFrom; // plage horaire, HH:mm
    private String cloudTo;
    private Boolean cloudPaused;
    private Long cloudLimit; // octets par seconde
    private Boolean cloudKeepAwake; // garder le PC éveillé en attendant la plage
    private Integer cloudTarget; // compte Google Drive de destination
    private String theme; // thème de couleurs de l'interface (null = thème par défaut)
}
