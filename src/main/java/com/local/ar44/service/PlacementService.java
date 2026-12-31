package com.local.ar44.service;

import com.local.ar44.dto.AppConfig;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Où devrait être chaque vidéo d'après sa note : les meilleures sur le PC, les suivantes sur l'iPad, le reste
 * dans un Drive. Une vidéo qu'on ne regarde plus change de place quand sa note descend. Ce service calcule seulement : les déplacements
 * sont faits par SyncService. Tailles en Go de 1000 Mo, comme sur l'iPad.
 */
@Service
public class PlacementService {

    private static final int PC_GB = 10, IPAD_GB = 50;
    /** Points d'avance pour rester à sa place : deux notes voisines ne font pas des allers-retours. */
    private static final double STAY = 0.3;

    private final long gb; // plus petit seulement pour les tests
    private final VideoRepository videos;
    private final NoteService notes;
    private final StorageService storage;
    private final AppConfigService config;
    private final TempDownloadRepository temp;

    public PlacementService(VideoRepository videos, NoteService notes, StorageService storage, AppConfigService config, TempDownloadRepository temp,
                            @Value("${app.placement.gb:1000000000}") long gb) {
        this.videos = videos;
        this.notes = notes;
        this.storage = storage;
        this.config = config;
        this.temp = temp;
        this.gb = gb;
    }

    /** Une vidéo et où elle est. temporary : sur le PC le temps d'une lecture, elle en partira seule. */
    record Spot(Video video, long size, boolean pc, boolean temporary, double note) {
        String cloud() {
            return video.isInCloud() ? "drive" : null;
        }

        /** Sa place actuelle ; une copie de sécurité dans un cloud ne compte pas si elle est aussi ailleurs. */
        String home() {
            return video.isOnIpad() ? "ipad" : pc && !temporary ? "pc" : cloud() != null ? "drive" : null;
        }

        boolean placed(String goal) {
            return switch (goal) {
                case "pc" -> pc && !temporary;
                case "ipad" -> video.isOnIpad();
                default -> cloud() != null;
            };
        }
    }

    private static class Tier {
        long bytes, placedBytes;
        int count, placed;
        Double minNote;

        Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("bytes", bytes);
            m.put("count", count);
            m.put("placedBytes", placedBytes);
            m.put("placed", placed);
            m.put("minNote", minNote);
            return m;
        }
    }

    /** Une vidéo, sa place prévue et sa note arrondie. */
    record Placed(Spot spot, String tier, double note) {
        long size() { return spot.size(); }

        Video video() { return spot.video(); }
    }

    /** Toutes les vidéos, la mieux notée d'abord. */
    record Layout(int pcGb, int ipadGb, Tier[] tiers, List<Placed> videos, int unknown, double fullViews) {}

    static final String[] NAMES = {"pc", "ipad", "drive"};

    Layout layout() {
        AppConfig c = config.getConfig();
        int pcGb = c.getPlacePcGb() == null ? PC_GB : c.getPlacePcGb();
        int ipadGb = c.getPlaceIpadGb() == null ? IPAD_GB : c.getPlaceIpadGb();
        long[] limits = {pcGb * gb, ipadGb * gb, Long.MAX_VALUE};
        Tier[] tiers = {new Tier(), new Tier(), new Tier()};
        List<Spot> all = new ArrayList<>();

        NoteService.Views views = notes.views();
        Set<Long> temporary = new HashSet<>(temp.heldVideoIds());
        List<Spot> left = new ArrayList<>();
        int unknown = 0;
        for (Video v : videos.findAll()) {
            long size = storage.sizeOf(v);
            if (size < 0 && v.getCloudSize() != null) size = v.getCloudSize();
            if (size < 0) unknown++; // fichier introuvable : rien à ranger
            else left.add(new Spot(v, size, !Boolean.TRUE.equals(v.getExported()) && storage.hasLocalFile(v),
                    v.isInCloud() && temporary.contains(v.getId()), views.exact(v)));
        }
        Map<Long, String> goal = new HashMap<>();
        for (int t = 0; t < NAMES.length; t++) {
            String name = NAMES[t];
            left.sort(Comparator.comparingDouble((Spot s) -> -(s.note() + (name.equals(s.home()) ? STAY : 0)))
                    .thenComparing(s -> -views.of(s.video())).thenComparing(s -> s.video().getId()));
            // Dès qu'une vidéo ne tient plus, on passe à la place suivante : l'ordre des notes est respecté.
            int n = 0;
            for (; n < left.size() && tiers[t].bytes + left.get(n).size() <= limits[t]; n++) {
                Spot s = left.get(n);
                Tier tier = tiers[t];
                tier.bytes += s.size();
                tier.count++;
                double note = views.note(s.video());
                tier.minNote = tier.minNote == null ? note : Math.min(tier.minNote, note);
                if (s.placed(name)) {
                    tier.placed++;
                    tier.placedBytes += s.size();
                }
                goal.put(s.video().getId(), name);
                all.add(s);
            }
            left = new ArrayList<>(left.subList(n, left.size()));
        }

        all.sort(Comparator.comparingDouble((Spot s) -> -s.note()).thenComparing(s -> -views.of(s.video())).thenComparing(s -> s.video().getId()));
        return new Layout(pcGb, ipadGb, tiers, all.stream().map(s -> new Placed(s, goal.get(s.video().getId()), views.note(s.video()))).toList(),
                unknown, views.full());
    }

    public Map<String, Object> plan() {
        Layout layout = layout();
        List<Map<String, Object>> list = new ArrayList<>();
        for (Placed p : layout.videos()) {
            Spot s = p.spot();
            Video v = s.video();
            String tier = p.tier();
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", v.getId());
            m.put("rank", list.size() + 1);
            m.put("title", v.getTitle());
            m.put("fileName", v.getFileName());
            m.put("note", p.note());
            m.put("size", s.size());
            m.put("tier", tier);
            m.put("placed", s.placed(tier));
            m.put("pc", s.pc());
            m.put("ipad", v.isOnIpad());
            m.put("cloud", s.cloud());
            list.add(m);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("limits", Map.of("pc", layout.pcGb(), "ipad", layout.ipadGb()));
        out.put("fullViews", Math.round(layout.fullViews()));
        out.put("halfLifeDays", NoteService.HALF_LIFE_DAYS);
        out.put("unknown", layout.unknown());
        Map<String, Object> summary = new LinkedHashMap<>();
        for (int i = 0; i < NAMES.length; i++) summary.put(NAMES[i], layout.tiers()[i].toMap());
        out.put("tiers", summary);
        out.put("videos", list);
        return out;
    }

    public void saveLimits(Integer pcGb, Integer ipadGb) {
        if (pcGb == null || ipadGb == null || pcGb < 0 || ipadGb < 0 || pcGb > 10_000 || ipadGb > 10_000) {
            throw new IllegalArgumentException("Taille invalide.");
        }
        AppConfig c = config.getConfig();
        c.setPlacePcGb(pcGb);
        c.setPlaceIpadGb(ipadGb);
        config.saveConfig(c);
    }

    /** Note que cette vidéo est sur l'iPad, ou n'y est plus. */
    void markIpad(Video v, boolean on) {
        Video fresh = videos.findById(v.getId()).orElse(null);
        if (fresh == null) return;
        fresh.setIpadForFile(on ? v.getFileName() : null);
        videos.save(fresh);
    }
}
