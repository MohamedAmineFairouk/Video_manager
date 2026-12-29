package com.local.ar44.service;

import com.local.ar44.dto.CloudTransferStat;
import com.local.ar44.repo.CloudTransferStatRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;
import java.util.function.Consumer;

/** Mesure les transferts avec le cloud : vitesse du moment, historique par heure en base, limite de débit des envois. */
@Component
public class TransferMeter {

    private static final Logger log = LoggerFactory.getLogger(TransferMeter.class);
    private static final long WINDOW_MS = 6000;
    private static final int PEAK_MIN_BYTES = 1024 * 1024; // trop court en dessous pour donner un débit fiable

    private final CloudTransferStatRepository stats;
    private final Deque<long[]> up = new ArrayDeque<>(); // { instant, octets }
    private final Deque<long[]> down = new ArrayDeque<>();
    private volatile long limit; // octets par seconde, 0 : sans limite
    private long nextSendAt; // nanosecondes, protégé par « this »

    public TransferMeter(CloudTransferStatRepository stats) {
        this.stats = stats;
    }

    public void setLimit(long bytesPerSecond) { limit = Math.max(0, bytesPerSecond); }

    // ------------------------------------------------------------------ vitesse du moment

    private void live(Deque<long[]> samples, long bytes) {
        synchronized (samples) {
            samples.addLast(new long[]{System.currentTimeMillis(), bytes});
            while (samples.getFirst()[0] < System.currentTimeMillis() - WINDOW_MS) samples.removeFirst();
        }
    }

    /** Octets par seconde sur les dernières secondes ; 0 si rien ne passe. */
    public long speed(boolean upload) {
        Deque<long[]> samples = upload ? up : down;
        long now = System.currentTimeMillis();
        synchronized (samples) {
            while (!samples.isEmpty() && samples.getFirst()[0] < now - WINDOW_MS) samples.removeFirst();
            if (samples.isEmpty()) return 0;
            long bytes = samples.stream().mapToLong(s -> s[1]).sum();
            return bytes * 1000 / Math.max(1000, now - samples.getFirst()[0]);
        }
    }

    /** Morceau à envoyer, compté et freiné à mesure qu'il est lu. */
    InputStream uploading(byte[] chunk, int from) {
        return new ByteArrayInputStream(chunk, from, chunk.length - from) {
            @Override
            public int read(byte[] b, int off, int len) {
                int n = super.read(b, off, len);
                if (n > 0) {
                    slowDown(n);
                    live(up, n);
                }
                return n;
            }
        };
    }

    private void slowDown(int bytes) {
        long wait;
        synchronized (this) {
            long max = limit;
            if (max <= 0) return;
            long now = System.nanoTime();
            if (nextSendAt - now < 0) nextSendAt = now;
            wait = nextSendAt - now;
            nextSendAt += bytes * 1_000_000_000L / max;
        }
        if (wait <= 0) return;
        try {
            Thread.sleep(wait / 1_000_000, (int) (wait % 1_000_000));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /** Réponse reçue en mémoire, comptée à mesure qu'elle arrive. */
    HttpResponse.BodyHandler<byte[]> downloading() {
        return info -> {
            HttpResponse.BodySubscriber<byte[]> to = HttpResponse.BodySubscribers.ofByteArray();
            return new HttpResponse.BodySubscriber<>() {
                @Override public CompletionStage<byte[]> getBody() { return to.getBody(); }
                @Override public void onSubscribe(Flow.Subscription s) { to.onSubscribe(s); }
                @Override public void onNext(List<ByteBuffer> item) {
                    live(down, item.stream().mapToLong(ByteBuffer::remaining).sum());
                    to.onNext(item);
                }
                @Override public void onError(Throwable t) { to.onError(t); }
                @Override public void onComplete() { to.onComplete(); }
            };
        };
    }

    // ------------------------------------------------------------------ historique

    void chunk(boolean upload, int account, long bytes, long ms) {
        if (bytes <= 0) return;
        update(upload, account, s -> {
            s.setBytes(s.getBytes() + bytes);
            s.setActiveMs(s.getActiveMs() + Math.max(1, ms));
            if (bytes >= PEAK_MIN_BYTES) s.setPeak(Math.max(s.getPeak(), bytes * 1000 / Math.max(1, ms)));
        });
    }

    void file(boolean upload, int account, boolean ok) {
        update(upload, account, s -> {
            if (ok) s.setFiles(s.getFiles() + 1);
            else s.setFailures(s.getFailures() + 1);
        });
    }

    /** Un problème de statistiques ne doit jamais arrêter un transfert. */
    private synchronized void update(boolean upload, int account, Consumer<CloudTransferStat> change) {
        try {
            LocalDateTime hour = LocalDateTime.now().truncatedTo(ChronoUnit.HOURS);
            CloudTransferStat s = stats.findByHourAtAndUploadAndAccount(hour, upload, account).orElseGet(() -> {
                CloudTransferStat n = new CloudTransferStat();
                n.setHourAt(hour);
                n.setUpload(upload);
                n.setAccount(account);
                return n;
            });
            change.accept(s);
            stats.save(s);
        } catch (RuntimeException e) {
            log.warn("[CLOUD] Statistiques non notées : {}", e.getMessage());
        }
    }

    /** Débit habituel en réception depuis ce compte (7 derniers jours, sinon depuis le début) ; 0 s'il n'a jamais servi. */
    long usualDown(int account) {
        LocalDateTime recent = LocalDateTime.now().minusDays(7);
        Total last = new Total(), all = new Total();
        for (CloudTransferStat s : stats.findAll()) {
            if (s.isUpload() || s.getAccount() != account) continue;
            all.add(s);
            if (s.getHourAt().isAfter(recent)) last.add(s);
        }
        return last.ms > 0 ? last.speed() : all.speed();
    }

    private static class Total {
        long bytes, ms, peak, files, failures;

        void add(CloudTransferStat s) {
            bytes += s.getBytes();
            ms += s.getActiveMs();
            peak = Math.max(peak, s.getPeak());
            files += s.getFiles();
            failures += s.getFailures();
        }

        long speed() { return ms == 0 ? 0 : bytes * 1000 / ms; }

        Map<String, Object> toMap() {
            return Map.of("bytes", bytes, "speed", speed(), "peak", peak, "files", files, "failures", failures);
        }
    }

    /** Totaux, 30 derniers jours, vitesse moyenne selon l'heure et cumul par compte. */
    public Map<String, Object> summary() {
        LocalDate today = LocalDate.now();
        LocalDate first = today.minusDays(29);
        Total[] all = {new Total(), new Total()}, now = {new Total(), new Total()};
        Total[][] hours = new Total[24][], days = new Total[30][];
        Arrays.setAll(hours, i -> new Total[]{new Total(), new Total()});
        Arrays.setAll(days, i -> new Total[]{new Total(), new Total()});
        Map<Integer, Total[]> accounts = new TreeMap<>();
        Map<Integer, Long> month = new HashMap<>(); // reçu de chaque compte depuis le 1er du mois
        for (CloudTransferStat s : stats.findAll()) {
            int way = s.isUpload() ? 0 : 1;
            LocalDate day = s.getHourAt().toLocalDate();
            all[way].add(s);
            accounts.computeIfAbsent(s.getAccount(), k -> new Total[]{new Total(), new Total()})[way].add(s);
            if (day.equals(today)) now[way].add(s);
            if (way == 1 && !day.isBefore(today.withDayOfMonth(1))) month.merge(s.getAccount(), s.getBytes(), Long::sum);
            hours[s.getHourAt().getHour()][way].add(s);
            if (!day.isBefore(first) && !day.isAfter(today)) days[(int) ChronoUnit.DAYS.between(first, day)][way].add(s);
        }
        List<Map<String, Object>> byDay = new ArrayList<>(), byHour = new ArrayList<>(), byAccount = new ArrayList<>();
        for (int i = 0; i < 30; i++) byDay.add(Map.of("date", first.plusDays(i).toString(), "up", days[i][0].bytes, "down", days[i][1].bytes));
        for (int h = 0; h < 24; h++) byHour.add(Map.of("hour", h, "up", hours[h][0].speed(), "down", hours[h][1].speed()));
        accounts.forEach((slot, t) -> byAccount.add(Map.of("slot", slot, "up", t[0].toMap(), "down", t[1].toMap(), "monthDown", month.getOrDefault(slot, 0L))));
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("up", all[0].toMap());
        m.put("down", all[1].toMap());
        m.put("today", Map.of("up", now[0].toMap(), "down", now[1].toMap()));
        m.put("days", byDay);
        m.put("hours", byHour);
        m.put("accounts", byAccount);
        return m;
    }
}
