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
    // Envois vers le cloud (voir CloudQueueService) ; null = valeur par défaut
    private String cloudMode; // now | window | manual
    private String cloudFrom; // plage horaire, HH:mm
    private String cloudTo;
    private Boolean cloudPaused;
    private Long cloudLimit; // octets par seconde
    private Boolean cloudKeepAwake; // garder le PC éveillé en attendant la plage
    private Boolean syncAuto; // synchro automatique à chaque plage horaire ; null = oui
    private String syncNight; // début de la dernière plage où elle a été décidée
    private Integer cloudTarget; // compte cloud de destination
    // Répartition d'après la note (voir PlacementService), en Go ; null = valeur par défaut
    private Integer placePcGb;
    private Integer placeIpadGb;
    private String ipadUrl; // partage WebDAV de l'iPad (voir IpadService)
    private String theme; // thème de couleurs de l'interface (null = thème par défaut)
}
