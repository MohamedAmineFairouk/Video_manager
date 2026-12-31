package com.local.ar44.service;

import java.util.*;

/**
 * Ce que devient chaque vidéo : sa place d'après sa note, et pour celles de l'iPad une copie de secours dans la
 * place qui reste dans les Drive, les mieux notées d'abord. Calcul seul, sans rien lire ni déplacer.
 */
final class SyncPlanner {

    /** Points d'avance d'une copie de secours déjà faite : deux notes voisines ne s'échangent pas sans arrêt. */
    static final double STAY = 0.3;

    /** pc, ipad : la vidéo y est. slot : son Drive, ou null. busy : là le temps d'une lecture, on n'y touche pas. */
    record In(long id, String tier, double note, long size, boolean pc, boolean ipad, Integer slot, boolean busy) {}

    /** to : Drive prévu si une copie est à y envoyer. step : ordre de travail (libérer la place avant de la remplir). */
    record Move(In video, boolean backup, Integer to, int step) {}

    record Result(List<Move> moves, List<In> saved, List<In> alone, List<In> noRoom) {}

    private SyncPlanner() {}

    /** videos : la mieux notée d'abord. free : place utilisable de chaque Drive ; modifiée. */
    static Result plan(List<In> videos, Map<Integer, Long> free) {
        List<In> pads = videos.stream().filter(v -> v.tier().equals("ipad")).toList();
        for (In v : videos) if (v.tier().equals("pc") && v.slot() != null && !v.busy()) give(free, v);

        // Copies de secours actuelles, la moins bien notée en tête : la première à laisser sa place.
        Deque<In> backed = new ArrayDeque<>();
        pads.stream().filter(v -> v.slot() != null).forEach(backed::addFirst);
        Set<Long> kept = new HashSet<>();
        backed.forEach(v -> kept.add(v.id()));

        // D'abord celles qui n'auront que Drive.
        List<In> noRoom = new ArrayList<>();
        Map<Long, Integer> to = new HashMap<>();
        for (In v : videos) {
            if (v.tier().equals("drive") && v.slot() == null && !take(free, v, backed, kept, to, Double.MAX_VALUE)) noRoom.add(v);
        }
        for (In v : pads) {
            if (v.slot() == null && take(free, v, backed, kept, to, v.note() - STAY)) kept.add(v.id());
        }

        List<Move> moves = new ArrayList<>();
        List<In> saved = new ArrayList<>(), alone = new ArrayList<>();
        for (In v : videos) {
            boolean cloud = v.slot() != null, backup = kept.contains(v.id());
            if (v.tier().equals("ipad")) (backup ? saved : alone).add(v);
            if (v.busy() || noRoom.contains(v)) continue;
            switch (v.tier()) {
                case "pc" -> { if (!v.pc() || v.ipad() || cloud) moves.add(new Move(v, false, null, 1)); }
                case "drive" -> { if (!cloud || v.pc() || v.ipad()) moves.add(new Move(v, false, to.get(v.id()), 3)); }
                default -> {
                    if (!v.ipad() || v.pc() || backup != cloud) moves.add(new Move(v, backup, to.get(v.id()), backup ? 4 : cloud ? 2 : 5));
                }
            }
        }
        moves.sort(Comparator.comparingInt(Move::step)); // garde l'ordre des notes dans chaque étape
        return new Result(moves, saved, alone, noRoom);
    }

    /** Réserve la place de v dans un Drive, en retirant s'il le faut des copies de secours notées moins de « below ». */
    private static boolean take(Map<Integer, Long> free, In v, Deque<In> backed, Set<Long> kept, Map<Long, Integer> to, double below) {
        long need = CloudCrypto.encryptedSize(v.size());
        Map<Integer, Long> trial = new HashMap<>(free);
        List<In> out = new ArrayList<>();
        Iterator<In> it = backed.iterator();
        Integer slot;
        while ((slot = fit(trial, need)) == null) {
            In w = it.hasNext() ? it.next() : null;
            if (w == null || w.note() >= below) return false;
            if (w.busy()) continue;
            give(trial, w);
            out.add(w);
        }
        free.putAll(trial);
        free.merge(slot, -need, Long::sum);
        to.put(v.id(), slot);
        for (In w : out) {
            backed.remove(w);
            kept.remove(w.id());
        }
        return true;
    }

    private static Integer fit(Map<Integer, Long> free, long need) {
        return free.entrySet().stream().filter(e -> e.getValue() >= need).max(Map.Entry.comparingByValue()).map(Map.Entry::getKey).orElse(null);
    }

    /** Un Drive injoignable n'est pas dans la liste : sa place ne compte pas. */
    private static void give(Map<Integer, Long> free, In v) {
        free.computeIfPresent(v.slot(), (k, f) -> f + CloudCrypto.encryptedSize(v.size()));
    }
}
