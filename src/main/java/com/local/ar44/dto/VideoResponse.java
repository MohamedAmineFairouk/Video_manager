package com.local.ar44.dto;

import lombok.Data;
import java.util.List;

@Data
public class VideoResponse {
    private Long id;
    private String title;
    private String fileName;
    private String url;
    private Long durationMs;
    private List<String> creators;
    private List<String> tags;
    private Integer sourceIndex;
    private Boolean favorite;
    private Integer favoriteOrder; // nouvellement exposé au front-end
    private Boolean archived;
    private Long viewCount;
    private String comment;
    private Boolean exported;
    private Boolean cloud; // copie à jour dans le cloud
    private Boolean streamable; // lisible directement depuis le cloud, sans la télécharger d'abord
    private Boolean temporary; // sur ce PC le temps d'une playlist (voir TempDownload)
    private java.time.LocalDateTime lastWatchedAt;

    // getters/setters
}