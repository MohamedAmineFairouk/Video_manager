package com.local.ar44.service;

import com.local.ar44.dto.AppConfig;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoRepository;
import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Où devrait être chaque vidéo d'après sa note : les meilleures sur le PC, les suivantes sur l'iPad, le reste
 * dans un cloud. Une vidéo qu'on ne regarde plus change de place quand sa note descend. Ce service calcule et note ce qui est sur l'iPad ; il ne déplace rien de lui-même
 * (voir reorganiser.py). Tailles en Go de 1000 Mo, comme sur l'iPad.
 */
@Service
public class PlacementService {

    private static final long GB = 1_000_000_000L;
    private static final int PC_GB = 10, IPAD_GB = 50;
    /** Points d'avance pour rester à sa place : deux notes voisines ne font pas des allers-retours. */
    private static final double STAY = 0.3;

    private final VideoRepository videos;
    private final NoteService notes;
    private final StorageService storage;
    private final AppConfigService config;
    private final TempDownloadRepository temp;

    public PlacementService(VideoRepository videos, NoteService notes, StorageService storage, AppConfigService config, TempDownloadRepository temp) {
        this.videos = videos;
        this.notes = notes;
        this.storage = storage;
        this.config = config;
        this.temp = temp;
    }

    /** Une vidéo et où elle est. temporary : sur le PC le temps d'une lecture, elle en partira seule. */
    record Spot(Video video, long size, boolean pc, boolean temporary, double note) {
        String cloud() {
            return !video.isInCloud() ? null : CloudAccounts.isS3(video.cloudSlot()) ? "s3" : "drive";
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

        /**
         * Prochaine chose à faire pour qu'elle soit à sa place et plus à l'ancienne, null si tout est bon :
         * fetch (cloud vers PC), send (vers le cloud, puis hors du PC), copy (vers l'iPad),
         * unpad (à supprimer de l'iPad), bring (seule copie sur l'iPad : à rapporter sur le PC).
         */
        String action(String goal) {
            if (temporary) return null;
            boolean ipad = video.isOnIpad(), saved = cloud() != null;
            return switch (goal) {
                case "pc" -> !pc ? (saved ? "fetch" : ipad ? "bring" : null) : ipad ? "unpad" : null;
                case "ipad" -> !ipad ? "copy" : pc && saved ? "send" : null;
                default -> pc ? "send" : !ipad ? null : saved ? "unpad" : "bring";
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

    public Map<String, Object> plan() {
        AppConfig c = config.getConfig();
        int pcGb = c.getPlacePcGb() == null ? PC_GB : c.getPlacePcGb();
        int ipadGb = c.getPlaceIpadGb() == null ? IPAD_GB : c.getPlaceIpadGb();
        long[] limits = {pcGb * GB, ipadGb * GB, Long.MAX_VALUE};
        String[] names = {"pc", "ipad", "drive"};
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
        for (int t = 0; t < names.length; t++) {
            String name = names[t];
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
        List<Map<String, Object>> list = new ArrayList<>();
        for (Spot s : all) {
            Video v = s.video();
            String tier = goal.get(v.getId());
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", v.getId());
            m.put("rank", list.size() + 1);
            m.put("title", v.getTitle());
            m.put("fileName", v.getFileName());
            m.put("note", views.note(v));
            m.put("size", s.size());
            m.put("tier", tier);
            m.put("placed", s.placed(tier));
            m.put("pc", s.pc());
            m.put("ipad", v.isOnIpad());
            m.put("cloud", s.cloud());
            m.put("home", s.home());
            m.put("action", s.action(tier));
            m.put("lastSeen", v.getLastWatchedAt());
            list.add(m);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("limits", Map.of("pc", pcGb, "ipad", ipadGb));
        out.put("fullViews", Math.round(views.full()));
        out.put("halfLifeDays", NoteService.HALF_LIFE_DAYS);
        out.put("unknown", unknown);
        Map<String, Object> summary = new LinkedHashMap<>();
        for (int i = 0; i < names.length; i++) summary.put(names[i], tiers[i].toMap());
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

    /** L'utilisateur a copié ces vidéos sur son iPad, ou les en a retirées. */
    public int markIpad(List<Long> ids, boolean on) {
        List<Video> list = videos.findAllById(ids);
        if (!on && list.stream().anyMatch(v -> v.isOnIpad() && Boolean.TRUE.equals(v.getExported()) && !v.isInCloud())) {
            throw new IllegalArgumentException("Une de ces vidéos n'est que sur l'iPad : remets-la d'abord sur le PC.");
        }
        list.forEach(v -> v.setIpadForFile(on ? v.getFileName() : null));
        videos.saveAll(list);
        return list.size();
    }
}
