package com.local.ar44.service;

import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoWatchLogRepository;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Note sur 10 d'une vidéo : ses étoiles (1 à 5 points) plus ses vues (0 à 5 points).
 * Une vue compte de moins en moins avec le temps : la note d'une vidéo qu'on ne regarde plus descend toute seule.
 * Les 5 % de vidéos les plus vues ont tous les points de vues : quelques records n'écrasent pas les autres,
 * et la note suit l'usage sans réglage à refaire.
 */
@Service
public class NoteService {

    private static final double TOP = 0.95;
    /** Une vue vaut moitié moins au bout de ce nombre de jours. */
    static final int HALF_LIFE_DAYS = 60;

    private final VideoWatchLogRepository logs;

    public NoteService(VideoWatchLogRepository logs) {
        this.logs = logs;
    }

    /**
     * Vues de toutes les vidéos à un instant donné. counts : toutes les vues, comme à l'écran ;
     * recent : les mêmes, vieillies ; full : vues vieillies qui donnent tous les points.
     */
    public record Views(Map<Long, Long> counts, Map<Long, Double> recent, double full) {
        public long of(Video v) { return counts.getOrDefault(v.getId(), 0L); }

        /** Non arrondie, pour classer. */
        public double exact(Video v) { return stars(v) + 5 * Math.min(1, recent.getOrDefault(v.getId(), 0.0) / full); }

        public double note(Video v) { return Math.round(exact(v) * 10) / 10.0; }
    }

    public Views views() {
        return views(logs.viewDates(), LocalDateTime.now());
    }

    static Views views(List<Object[]> dates, LocalDateTime now) {
        Map<Long, Long> counts = new HashMap<>();
        Map<Long, Double> recent = new HashMap<>();
        for (Object[] r : dates) {
            counts.merge((Long) r[0], 1L, Long::sum);
            double days = r[1] == null ? 0 : Math.max(0, Duration.between((LocalDateTime) r[1], now).toMinutes() / 1440.0);
            recent.merge((Long) r[0], Math.pow(0.5, days / HALF_LIFE_DAYS), Double::sum);
        }
        List<Double> sorted = recent.values().stream().sorted().toList();
        double full = sorted.isEmpty() ? 1 : Math.max(1, sorted.get((int) (TOP * (sorted.size() - 1))));
        return new Views(counts, recent, full);
    }

    /** sourceIndex est inversé : 1 = 5 étoiles. Sans valeur, 5 étoiles, comme à l'écran. */
    static int stars(Video v) {
        Integer level = v.getSourceIndex();
        return level != null && level >= 1 && level <= 5 ? 6 - level : 5;
    }
}
