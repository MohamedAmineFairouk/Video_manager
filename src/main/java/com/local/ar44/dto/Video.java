package com.local.ar44.dto;

import com.local.ar44.converter.TitleObfuscationConverter;
import jakarta.persistence.*;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.ToString;

import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.Set;

@Entity
@Data
@EqualsAndHashCode(exclude = "tags")
@ToString(exclude = "tags")
public class Video {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Convert(converter = TitleObfuscationConverter.class)
    @Column(length = 500)
    private String title;
    private String fileName;
    private Long durationMs;
    private String url;
    @ManyToMany(fetch = FetchType.EAGER)
    @JoinTable(
        name = "video_creator",
        joinColumns = @JoinColumn(name = "video_id"),
        inverseJoinColumns = @JoinColumn(name = "creator_id")
    )
    private Set<Creator> creators = new HashSet<>();

    @ManyToMany(cascade = CascadeType.PERSIST, fetch = FetchType.EAGER)
    @JoinTable(
        name = "video_tags",
        joinColumns = @JoinColumn(name = "video_id"),
        inverseJoinColumns = @JoinColumn(name = "tag_id")
    )
    private Set<Tag> tags = new HashSet<>();

    private Integer sourceIndex; // vlc:id
    private String thumbnailUrl;
    private LocalDateTime createdAt;
    private Boolean favorite = false;
    private LocalDateTime favoriteAt;
    private LocalDateTime lastWatchedAt;
    private Integer favoriteOrder; // new field to store explicit order in favorites/playlists
    private Boolean archived = false;
    private LocalDateTime archivedAt;

    // Fichier déplacé sur un autre disque (gestion de l'espace) : la fiche reste, le fichier est ailleurs.
    private Boolean exported = false;
    private LocalDateTime exportedAt;
    private Long exportedSize;
    @Column(length = 1000)
    private String exportedTo;

    // Copie chiffrée dans Google Drive, que le fichier local soit gardé (exported = false) ou non.
    // Taille et empreinte SHA-256 sont celles du fichier d'origine.
    private String cloudFileId;
    private Integer cloudAccount; // compte Google Drive où elle est (null = le premier)
    private String cloudSha256;
    private Long cloudSize;
    private LocalDateTime cloudAt;
    private String cloudForFile; // fileName au moment de l'envoi : s'il a changé (découpe), la copie est périmée

    @com.fasterxml.jackson.annotation.JsonIgnore
    public int cloudSlot() {
        return cloudAccount == null ? 1 : cloudAccount;
    }

    /** Une copie à jour de cette vidéo est dans le cloud. */
    @com.fasterxml.jackson.annotation.JsonIgnore
    public boolean isInCloud() {
        return cloudFileId != null && fileName != null && fileName.equals(cloudForFile);
    }

    @Column(columnDefinition = "TEXT")
    private String comment;
}
