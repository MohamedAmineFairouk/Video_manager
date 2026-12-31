package com.local.ar44.service;

import com.local.ar44.dto.AppConfig;
import com.local.ar44.dto.Video;
import com.local.ar44.repo.VideoRepository;
import org.springframework.stereotype.Service;
import org.springframework.web.util.UriUtils;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.Duration;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.function.LongConsumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Lecture des vidéos copiées sur l'iPad, par le partage WebDAV d'une application ouverte sur celui-ci,
 * à travers le câble USB s'il est branché, sinon par le Wi-Fi.
 * Les fichiers y sont en clair et se terminent par « [numéro].mp4 » . Seule la synchro (SyncService) y écrit.
 */
@Service
public class IpadService {

    public static final String OFF = "L'iPad ne répond pas : ouvre l'application de partage sur l'iPad et garde l'écran allumé.";

    private static final Pattern ID = Pattern.compile("\\[(\\d+)]\\.mp4$");
    private static final long KEPT_MS = 20_000, FAILED_MS = 2_000;

    public record Item(String path, long size) {}

    private record Listing(String url, Map<Long, Item> items, long at) {}

    private final AppConfigService config;
    private final VideoRepository videos;
    private final StorageService storage;
    private final IpadCable cable;
    // HTTP/1.1 : le serveur de l'iPad ne connaît rien d'autre.
    private final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(3)).build();
    private Listing last; // items null : l'iPad ne répondait pas

    public IpadService(AppConfigService config, VideoRepository videos, StorageService storage, IpadCable cable) {
        this.config = config;
        this.videos = videos;
        this.storage = storage;
        this.cable = cable;
    }

    public String url() {
        return config.getConfig().getIpadUrl();
    }

    /** Vrai si l'iPad est lu par le câble USB en ce moment. */
    public boolean byCable() {
        String url = url();
        return url != null && cableUrl(url) != null;
    }

    /** Le partage de l'iPad est-il ouvert à l'instant ? Simple connexion : ne gêne pas un envoi en cours. */
    public boolean reachable() {
        if (byCable()) return true;
        String url = url();
        if (url == null) return false;
        URI u = URI.create(url);
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(u.getHost(), u.getPort() < 0 ? 80 : u.getPort()), 2_000);
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private String cableUrl(String url) {
        int port = URI.create(url).getPort();
        return cable.url(port < 0 ? 80 : port);
    }

    /** L'adresse à utiliser maintenant : le câble s'il est branché, sinon le Wi-Fi. */
    private String route(String url) {
        String c = cableUrl(url);
        return c != null ? c : url;
    }

    /** « 192.168.1.20:8989 » suffit ; vide pour ne plus utiliser l'iPad. */
    public synchronized void saveUrl(String typed) {
        String url = typed == null ? "" : typed.trim().replaceAll("/+$", "");
        if (!url.isEmpty()) {
            if (!url.contains("://")) url = "http://" + url;
            try {
                URI u = new URI(url);
                if (!"http".equals(u.getScheme()) || u.getHost() == null || u.getUserInfo() != null || !u.getPath().isEmpty() || u.getQuery() != null) throw new IllegalArgumentException();
            } catch (Exception e) {
                throw new IllegalArgumentException("Adresse invalide. Exemple : 192.168.1.20:8989");
            }
        }
        AppConfig c = config.getConfig();
        c.setIpadUrl(url.isEmpty() ? null : url);
        config.saveConfig(c);
        last = null;
    }

    /** Vidéos présentes sur l'iPad, par numéro. */
    public Map<Long, Item> list() throws IOException {
        return list(KEPT_MS);
    }

    synchronized Map<Long, Item> list(long maxAge) throws IOException {
        String url = url();
        if (url == null) throw new IOException("L'adresse de l'iPad n'est pas renseignée (page Réglages).");
        long now = System.currentTimeMillis();
        if (last == null || !last.url.equals(url) || now - last.at > (last.items == null ? FAILED_MS : maxAge)) {
            Map<Long, Item> items = null;
            try {
                items = read(url);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (Exception e) {
                // éteint, en veille ou application fermée
            }
            last = new Listing(url, items, System.currentTimeMillis());
        }
        if (last.items == null) throw new IOException(OFF);
        return last.items;
    }

    private Map<Long, Item> read(String url) throws Exception {
        HttpResponse<byte[]> r = http.send(HttpRequest.newBuilder(URI.create(route(url) + "/")).timeout(Duration.ofSeconds(8))
                .header("Depth", "1").method("PROPFIND", HttpRequest.BodyPublishers.noBody()).build(), HttpResponse.BodyHandlers.ofByteArray());
        if (r.statusCode() != 207) throw new IOException("réponse " + r.statusCode());
        DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
        f.setNamespaceAware(true);
        f.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        NodeList list = f.newDocumentBuilder().parse(new java.io.ByteArrayInputStream(r.body())).getElementsByTagNameNS("DAV:", "response");
        Map<Long, Item> items = new HashMap<>();
        for (int i = 0; i < list.getLength(); i++) {
            Element e = (Element) list.item(i);
            String path = UriUtils.decode(text(e, "href").replaceFirst("^https?://[^/]+", ""), StandardCharsets.UTF_8);
            String size = text(e, "getcontentlength");
            Matcher m = ID.matcher(path);
            if (m.find() && !size.isEmpty()) items.put(Long.parseLong(m.group(1)), new Item(path, Long.parseLong(size)));
        }
        return items;
    }

    private static String text(Element e, String name) {
        NodeList l = e.getElementsByTagNameNS("DAV:", name);
        return l.getLength() == 0 ? "" : l.item(0).getTextContent().trim();
    }

    /** Le fichier de cette vidéo sur l'iPad. Lève une erreur expliquée si elle ne peut pas être lue maintenant. */
    public Item find(Video v) throws IOException {
        Item item = list().get(v.getId());
        if (item == null) item = list(0).get(v.getId()); // copiée à l'instant ?
        if (item == null) throw new IOException("Cette vidéo n'est pas dans le dossier partagé de l'iPad.");
        long expected = storage.sizeOf(v);
        if (expected > 0 && expected != item.size()) throw new IOException("La copie de l'iPad est incomplète : refais une synchro.");
        return item;
    }

    /** Nom du fichier sur l'iPad : trié par note, sans accents (son application les refuse). */
    static String fileName(Video v, double note) {
        String title = v.getTitle() == null || v.getTitle().isBlank() ? "sans titre" : v.getTitle();
        title = title.replaceAll("[<>:\"/\\\\|?*\\x00-\\x1f]", "_").replaceAll("^[. ]+|[. ]+$", "");
        if (title.length() > 120) title = title.substring(0, 120);
        return Normalizer.normalize(String.format(Locale.ROOT, "%04.1f %s [%d].mp4", note, title, v.getId()), Normalizer.Form.NFD).replaceAll("\\p{M}", "");
    }

    /** Écrit un fichier entier sur l'iPad, à la place de l'ancien s'il existe. progress reçoit les octets envoyés. */
    void put(String path, InputStream plain, long size, LongConsumer progress) throws IOException {
        HttpURLConnection c = connect(path, "PUT", 120_000);
        c.setDoOutput(true);
        c.setFixedLengthStreamingMode(size);
        c.setRequestProperty("Content-Type", "video/mp4");
        try {
            try (OutputStream out = c.getOutputStream()) {
                byte[] buffer = new byte[256 * 1024];
                long sent = 0;
                for (int n; (n = plain.read(buffer)) > 0; ) {
                    out.write(buffer, 0, n);
                    progress.accept(sent += n);
                }
            }
            int code = c.getResponseCode();
            if (code == 507) throw new IOException("plus de place sur l'iPad");
            if (code != 200 && code != 201 && code != 204) throw new IOException("refusée par l'iPad (réponse " + code + ")");
        } finally {
            c.disconnect();
            forget();
        }
    }

    void delete(Item item) throws IOException {
        HttpURLConnection c = connect(item.path(), "DELETE", 20_000);
        try {
            int code = c.getResponseCode();
            if (code != 200 && code != 204 && code != 404) throw new IOException("non effacée de l'iPad (réponse " + code + ")");
        } finally {
            c.disconnect();
            forget();
        }
    }

    private synchronized void forget() { last = null; }

    private HttpURLConnection connect(String path, String method, int readTimeout) throws IOException {
        String url = url();
        if (url == null) throw new IOException(OFF);
        HttpURLConnection c = (HttpURLConnection) URI.create(route(url) + UriUtils.encodePath(path, StandardCharsets.UTF_8)).toURL().openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(3_000);
        c.setReadTimeout(readTimeout);
        return c;
    }

    /** La vidéo de ce fichier si elle a été copiée sur l'iPad. */
    public Optional<Video> video(String fileName) {
        return videos.findFirstByIpadForFile(fileName).filter(Video::isOnIpad);
    }

    /** Contenu en clair, de from à to compris. */
    public InputStream open(Item item, long from, long to) throws IOException {
        HttpURLConnection c = connect(item.path(), "GET", 15_000);
        c.setRequestProperty("Range", "bytes=" + from + "-" + to);
        try {
            int code = c.getResponseCode();
            if (code != 206 && !(code == 200 && from == 0)) throw new IOException("réponse " + code + " de l'iPad");
            return new FilterInputStream(c.getInputStream()) {
                @Override
                public void close() {
                    c.disconnect(); // coupe sans lire le reste quand le lecteur change de position
                }
            };
        } catch (IOException e) {
            c.disconnect();
            throw e;
        }
    }
}
