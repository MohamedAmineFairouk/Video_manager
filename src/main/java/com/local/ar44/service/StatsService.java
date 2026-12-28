package com.local.ar44.service;

import com.local.ar44.dto.AppAccessLog;
import com.local.ar44.dto.Video;
import com.local.ar44.dto.VideoWatchLog;
import com.local.ar44.repo.AppAccessLogRepository;
import com.local.ar44.repo.VideoRepository;
import com.local.ar44.repo.VideoWatchLogRepository;
import org.springframework.stereotype.Service;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.time.temporal.TemporalAdjusters;
import java.util.*;
import java.util.function.Function;
import java.util.stream.Collectors;

@Service
public class StatsService {
    private final AppAccessLogRepository appAccessLogRepository;
    private final VideoWatchLogRepository videoWatchLogRepository;
    private final VideoRepository videoRepository;

    public StatsService(AppAccessLogRepository appAccessLogRepository,
                        VideoWatchLogRepository videoWatchLogRepository,
                        VideoRepository videoRepository) {
        this.appAccessLogRepository = appAccessLogRepository;
        this.videoWatchLogRepository = videoWatchLogRepository;
        this.videoRepository = videoRepository;
    }

    public void logAccess(String page, String username) {
        AppAccessLog log = new AppAccessLog();
        log.setPage(page);
        log.setUsername(username);
        log.setAccessedAt(LocalDateTime.now());
        appAccessLogRepository.save(log);
    }

    public void logWatchSession(Long videoId, String page, String username, Integer watchedSeconds) {
        VideoWatchLog log = new VideoWatchLog();
        log.setVideoId(videoId);
        log.setPage(page);
        log.setUsername(username);
        log.setWatchedSeconds(Math.max(0, watchedSeconds == null ? 0 : watchedSeconds));
        log.setWatchedAt(LocalDateTime.now());
        videoWatchLogRepository.save(log);
    }

    public void resetCounters() {
        appAccessLogRepository.deleteAll();
        videoWatchLogRepository.deleteAll();
    }

    private static Map<String, Object> point(String label, long value) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("label", label);
        row.put("value", value);
        return row;
    }

    /**
     * Nombre de vidéos à la fin de chaque jour, depuis la première ajoutée : total, sur le PC, exportées
     * (cloud ou autre disque). Reconstruit depuis les fiches actuelles : une vidéo supprimée ou réintégrée
     * ne laisse pas de trace. Une vidéo sans date d'ajout compte dès le premier jour.
     */
    private List<Map<String, Object>> videoProgress(LocalDate today) {
        List<Object[]> rows = videoRepository.findProgressRows();
        LocalDate first = rows.stream()
                .filter(r -> r[0] != null)
                .map(r -> ((LocalDateTime) r[0]).toLocalDate())
                .min(Comparator.naturalOrder()).orElse(today);
        if (rows.isEmpty() || first.isAfter(today)) return List.of();

        Map<LocalDate, Integer> added = new HashMap<>();
        Map<LocalDate, Integer> shipped = new HashMap<>();
        for (Object[] r : rows) {
            LocalDate addedOn = r[0] == null ? first : ((LocalDateTime) r[0]).toLocalDate();
            if (addedOn.isAfter(today)) addedOn = today;
            added.merge(addedOn, 1, Integer::sum);
            if (Boolean.TRUE.equals(r[1])) {
                LocalDate shippedOn = r[2] == null ? addedOn : ((LocalDateTime) r[2]).toLocalDate();
                if (shippedOn.isBefore(addedOn)) shippedOn = addedOn;
                if (shippedOn.isAfter(today)) shippedOn = today;
                shipped.merge(shippedOn, 1, Integer::sum);
            }
        }

        List<Map<String, Object>> out = new ArrayList<>();
        int total = 0, exported = 0;
        for (LocalDate d = first; !d.isAfter(today); d = d.plusDays(1)) {
            total += added.getOrDefault(d, 0);
            exported += shipped.getOrDefault(d, 0);
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("date", d.toString());
            row.put("total", total);
            row.put("local", total - exported);
            row.put("exported", exported);
            out.add(row);
        }
        return out;
    }

    public Map<String, Object> getOverview() {
        List<AppAccessLog> accesses = appAccessLogRepository.findAll();
        List<VideoWatchLog> watches = videoWatchLogRepository.findAll();

        LocalDate today = LocalDate.now();
        LocalDate thisWeekStart = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        YearMonth thisMonth = YearMonth.now();

        DateTimeFormatter dayFmt = DateTimeFormatter.ofPattern("dd/MM");
        DateTimeFormatter monthFmt = DateTimeFormatter.ofPattern("MM/yy");

        long totalAppAccesses = accesses.size();
        long todayAppAccesses = accesses.stream()
                .filter(a -> a.getAccessedAt() != null && a.getAccessedAt().toLocalDate().equals(today))
                .count();

        long totalVideoViews = watches.size();
        long todayVideoViews = watches.stream()
                .filter(w -> w.getWatchedAt() != null && w.getWatchedAt().toLocalDate().equals(today))
                .count();

        long totalWatchSeconds = watches.stream()
                .map(VideoWatchLog::getWatchedSeconds)
                .filter(Objects::nonNull)
                .mapToLong(Integer::longValue)
                .sum();

        double averageWatchSeconds = totalVideoViews > 0 ? (double) totalWatchSeconds / totalVideoViews : 0d;

        // Connexions par jour (30 derniers jours)
        Map<LocalDate, Long> accessByDay = accesses.stream()
                .filter(a -> a.getAccessedAt() != null)
                .collect(Collectors.groupingBy(a -> a.getAccessedAt().toLocalDate(), Collectors.counting()));
        List<Map<String, Object>> connectionsByDay = new ArrayList<>();
        for (int i = 29; i >= 0; i--) {
            LocalDate d = today.minusDays(i);
            connectionsByDay.add(point(d.format(dayFmt), accessByDay.getOrDefault(d, 0L)));
        }

        // Connexions par semaine (12 dernières semaines, début lundi)
        Map<LocalDate, Long> accessByWeek = accesses.stream()
                .filter(a -> a.getAccessedAt() != null)
                .map(a -> a.getAccessedAt().toLocalDate().with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)))
                .collect(Collectors.groupingBy(Function.identity(), Collectors.counting()));
        List<Map<String, Object>> connectionsByWeek = new ArrayList<>();
        for (int i = 11; i >= 0; i--) {
            LocalDate wStart = thisWeekStart.minusWeeks(i);
            connectionsByWeek.add(point(wStart.format(dayFmt), accessByWeek.getOrDefault(wStart, 0L)));
        }

        // Connexions par mois (12 derniers mois)
        Map<YearMonth, Long> accessByMonth = accesses.stream()
                .filter(a -> a.getAccessedAt() != null)
                .map(a -> YearMonth.from(a.getAccessedAt()))
                .collect(Collectors.groupingBy(Function.identity(), Collectors.counting()));
        List<Map<String, Object>> connectionsByMonth = new ArrayList<>();
        for (int i = 11; i >= 0; i--) {
            YearMonth m = thisMonth.minusMonths(i);
            connectionsByMonth.add(point(m.format(monthFmt), accessByMonth.getOrDefault(m, 0L)));
        }

        // Répartition des connexions par heure (historique complet) — "quand je me connecte"
        Map<Integer, Long> accessByHour = accesses.stream()
                .filter(a -> a.getAccessedAt() != null)
                .collect(Collectors.groupingBy(a -> a.getAccessedAt().getHour(), Collectors.counting()));
        List<Map<String, Object>> connectionsByHour = new ArrayList<>();
        for (int h = 0; h < 24; h++) {
            connectionsByHour.add(point(String.format("%02dh", h), accessByHour.getOrDefault(h, 0L)));
        }

        // Minutes regardées par jour (30 derniers jours)
        Map<LocalDate, Long> secondsByDay = watches.stream()
                .filter(w -> w.getWatchedAt() != null)
                .collect(Collectors.groupingBy(w -> w.getWatchedAt().toLocalDate(),
                        Collectors.summingLong(w -> w.getWatchedSeconds() == null ? 0 : w.getWatchedSeconds())));
        List<Map<String, Object>> watchMinutesByDay = new ArrayList<>();
        for (int i = 29; i >= 0; i--) {
            LocalDate d = today.minusDays(i);
            watchMinutesByDay.add(point(d.format(dayFmt), Math.round(secondsByDay.getOrDefault(d, 0L) / 60.0)));
        }

        // Minutes regardées par semaine (12 dernières semaines)
        Map<LocalDate, Long> secondsByWeek = watches.stream()
                .filter(w -> w.getWatchedAt() != null)
                .collect(Collectors.groupingBy(
                        w -> w.getWatchedAt().toLocalDate().with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)),
                        Collectors.summingLong(w -> w.getWatchedSeconds() == null ? 0 : w.getWatchedSeconds())));
        List<Map<String, Object>> watchMinutesByWeek = new ArrayList<>();
        for (int i = 11; i >= 0; i--) {
            LocalDate wStart = thisWeekStart.minusWeeks(i);
            watchMinutesByWeek.add(point(wStart.format(dayFmt), Math.round(secondsByWeek.getOrDefault(wStart, 0L) / 60.0)));
        }

        // Top vidéos par temps regardé (graphe, pas de tableau)
        Map<Long, List<VideoWatchLog>> groupedByVideo = watches.stream()
                .filter(w -> w.getVideoId() != null)
                .collect(Collectors.groupingBy(VideoWatchLog::getVideoId));
        List<Long> ids = new ArrayList<>(groupedByVideo.keySet());
        Map<Long, String> titlesById = videoRepository.findAllById(ids).stream()
                .collect(Collectors.toMap(Video::getId, v -> v.getTitle() == null ? "(Sans titre)" : v.getTitle()));
        List<Map<String, Object>> topVideosByWatchTime = groupedByVideo.entrySet().stream()
                .map(e -> {
                    long seconds = e.getValue().stream()
                            .map(VideoWatchLog::getWatchedSeconds)
                            .filter(Objects::nonNull)
                            .mapToLong(Integer::longValue)
                            .sum();
                    Map<String, Object> row = point(titlesById.getOrDefault(e.getKey(), "Vidéo #" + e.getKey()), Math.round(seconds / 60.0));
                    if (titlesById.containsKey(e.getKey())) row.put("id", e.getKey()); // pour sa miniature
                    return row;
                })
                .sorted((a, b) -> Long.compare((Long) b.get("value"), (Long) a.get("value")))
                .limit(8)
                .toList();

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("totalAppAccesses", totalAppAccesses);
        out.put("todayAppAccesses", todayAppAccesses);
        out.put("totalVideoViews", totalVideoViews);
        out.put("todayVideoViews", todayVideoViews);
        out.put("totalWatchSeconds", totalWatchSeconds);
        out.put("averageWatchSeconds", averageWatchSeconds);

        out.put("videoProgress", videoProgress(today));
        out.put("connectionsByDay", connectionsByDay);
        out.put("connectionsByWeek", connectionsByWeek);
        out.put("connectionsByMonth", connectionsByMonth);
        out.put("connectionsByHour", connectionsByHour);
        out.put("watchMinutesByDay", watchMinutesByDay);
        out.put("watchMinutesByWeek", watchMinutesByWeek);
        out.put("topVideosByWatchTime", topVideosByWatchTime);

        return out;
    }
}
