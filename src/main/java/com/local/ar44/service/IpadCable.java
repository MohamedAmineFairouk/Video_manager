package com.local.ar44.service;

import org.springframework.stereotype.Component;

import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Le partage de l'iPad par le câble USB. Le service d'Apple installé avec « Appareils Apple » relie une connexion
 * du PC à un port de l'iPad ; ici, une adresse locale (127.0.0.1) y mène, à utiliser comme celle du Wi-Fi.
 */
@Component
public class IpadCable {

    private static final InetSocketAddress APPLE = new InetSocketAddress("127.0.0.1", 27015);
    private static final long KEPT_MS = 3_000;
    private static final int MAX_REPLY = 1024 * 1024;
    private static final Pattern DEVICE = Pattern.compile("<key>DeviceID</key>\\s*<integer>(\\d+)</integer>");
    private static final Pattern USB = Pattern.compile("<key>ConnectionType</key>\\s*<string>USB</string>");
    private static final Pattern RESULT = Pattern.compile("<key>Number</key>\\s*<integer>(\\d+)</integer>");

    private ServerSocket door;
    private volatile int port; // port du partage sur l'iPad
    private int checkedPort;
    private long checkedAt;
    private boolean open;

    /** Adresse locale du partage si l'iPad est branché et son partage ouvert, sinon null. */
    public synchronized String url(int ipadPort) {
        long now = System.currentTimeMillis();
        if (ipadPort != checkedPort || now - checkedAt > KEPT_MS) {
            try (Socket s = dial(ipadPort)) {
                port = ipadPort;
                if (door == null) listen();
                open = true;
            } catch (IOException e) {
                open = false; // pas branché, partage fermé, ou service d'Apple absent
            }
            checkedPort = ipadPort;
            checkedAt = System.currentTimeMillis();
        }
        return open ? "http://127.0.0.1:" + door.getLocalPort() : null;
    }

    private void listen() throws IOException {
        ServerSocket s = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        door = s;
        thread("ipad-cable", () -> {
            while (true) {
                Socket client;
                try {
                    client = s.accept();
                } catch (IOException e) {
                    continue;
                }
                thread("ipad-cable-in", () -> join(client));
            }
        });
    }

    private void join(Socket client) {
        Socket ipad;
        try {
            ipad = dial(port);
        } catch (IOException e) {
            close(client);
            return;
        }
        thread("ipad-cable-out", () -> copy(client, ipad));
        copy(ipad, client);
    }

    /** Recopie jusqu'à la fin d'un des deux côtés, puis ferme les deux. */
    private static void copy(Socket from, Socket to) {
        try {
            from.getInputStream().transferTo(to.getOutputStream());
        } catch (IOException e) {
            // lecture arrêtée ou câble débranché
        } finally {
            close(from);
            close(to);
        }
    }

    /** Connexion à ce port de l'iPad, à travers le câble. */
    private static Socket dial(int ipadPort) throws IOException {
        for (String device : devices()) {
            Socket s = new Socket();
            try {
                s.connect(APPLE, 500);
                s.setSoTimeout(3_000);
                int swapped = (ipadPort & 0xff) << 8 | ipadPort >> 8; // le service attend l'ordre des octets du réseau
                Matcher m = RESULT.matcher(ask(s, "<key>MessageType</key><string>Connect</string><key>DeviceID</key><integer>" + device
                        + "</integer><key>PortNumber</key><integer>" + swapped + "</integer>"));
                if (m.find() && m.group(1).equals("0")) {
                    s.setSoTimeout(0); // les délais sont ceux de l'appelant
                    s.setTcpNoDelay(true);
                    return s;
                }
            } catch (IOException e) {
                close(s);
                throw e;
            }
            close(s);
        }
        throw new IOException("iPad non joignable par câble");
    }

    /** Appareils branchés en USB (le service liste aussi ceux du Wi-Fi). */
    private static List<String> devices() throws IOException {
        try (Socket s = new Socket()) {
            s.connect(APPLE, 500);
            s.setSoTimeout(3_000);
            List<String> ids = new ArrayList<>();
            for (String part : ask(s, "<key>MessageType</key><string>ListDevices</string>").split("<key>Properties</key>")) {
                String properties = part.split("</dict>", 2)[0];
                Matcher m = DEVICE.matcher(properties);
                if (USB.matcher(properties).find() && m.find()) ids.add(m.group(1));
            }
            return ids;
        }
    }

    /** Un message : 4 entiers (longueur, version 1, type 8, numéro) puis le texte. Même forme pour la réponse. */
    private static String ask(Socket s, String keys) throws IOException {
        byte[] body = ("<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict>" + keys
                + "<key>ClientVersionString</key><string>ar44</string><key>ProgName</key><string>ar44</string>"
                + "<key>kLibUSBMuxVersion</key><integer>3</integer></dict></plist>").getBytes(StandardCharsets.UTF_8);
        s.getOutputStream().write(ByteBuffer.allocate(16 + body.length).order(ByteOrder.LITTLE_ENDIAN)
                .putInt(16 + body.length).putInt(1).putInt(8).putInt(1).put(body).array());
        DataInputStream in = new DataInputStream(s.getInputStream());
        byte[] head = new byte[16];
        in.readFully(head);
        int size = ByteBuffer.wrap(head).order(ByteOrder.LITTLE_ENDIAN).getInt() - 16;
        if (size < 0 || size > MAX_REPLY) throw new IOException("réponse inattendue du service d'Apple");
        byte[] reply = new byte[size];
        in.readFully(reply);
        return new String(reply, StandardCharsets.UTF_8);
    }

    private static void thread(String name, Runnable work) {
        Thread t = new Thread(work, name);
        t.setDaemon(true);
        t.start();
    }

    private static void close(Closeable c) {
        try {
            c.close();
        } catch (IOException e) {
            // déjà fermée
        }
    }
}
