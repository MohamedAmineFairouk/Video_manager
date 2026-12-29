package com.local.ar44.service;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.function.LongConsumer;

/**
 * Chiffrement des vidéos envoyées dans le cloud (AES-256-GCM, au fil de l'eau : aucun fichier provisoire).
 *
 * Format : en-tête (magie 8 | empreinte de la clé 4 | sel 32 | taille d'origine 8), puis des blocs de 4 Mo
 * chiffrés, chacun suivi de son sceau de 16 octets. Chaque fichier a sa propre clé, dérivée de la clé
 * principale et du sel. Le numéro du bloc et le repère « dernier bloc » entrent dans le nonce, et l'en-tête
 * est authentifié avec chaque bloc : un fichier modifié, coupé ou réordonné est refusé.
 */
public final class CloudCrypto {

    public static final int KEY_BYTES = 32;
    private static final byte[] MAGIC = "AR44CLD1".getBytes(StandardCharsets.US_ASCII);
    static final int HEADER = 8 + 4 + 32 + 8;
    static final int CHUNK = 4 * 1024 * 1024;
    private static final int TAG = 16;

    private CloudCrypto() {}

    public static byte[] newKey() {
        byte[] key = new byte[KEY_BYTES];
        new SecureRandom().nextBytes(key);
        return key;
    }

    public static byte[] newSalt() {
        byte[] salt = new byte[32];
        new SecureRandom().nextBytes(salt);
        return salt;
    }

    /** Empreinte courte de la clé : permet de dire « ce n'est pas la bonne clé » sans la révéler. */
    public static byte[] fingerprint(byte[] key) {
        return Arrays.copyOf(hmac(key, "ar44-key-id".getBytes(StandardCharsets.US_ASCII)), 4);
    }

    public static long encryptedSize(long plainSize) {
        return HEADER + plainSize + chunks(plainSize) * TAG;
    }

    private static long chunks(long plainSize) {
        return Math.max(1, (plainSize + CHUNK - 1) / CHUNK);
    }

    private static byte[] hmac(byte[] key, byte[] data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(data);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static Cipher cipher(int mode, SecretKeySpec key, long index, boolean last, byte[] header) throws GeneralSecurityException {
        byte[] nonce = ByteBuffer.allocate(12).put(new byte[3]).putLong(index).put((byte) (last ? 1 : 0)).array();
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(mode, key, new GCMParameterSpec(TAG * 8, nonce));
        c.updateAAD(header);
        return c;
    }

    /** Flux chiffré d'un fichier ; calcule au passage l'empreinte SHA-256 de l'original et MD5 du chiffré. */
    public static class EncryptingStream extends InputStream {
        private final InputStream in;
        private final byte[] header;
        private final SecretKeySpec fileKey;
        private final long total;
        private final long size;
        private final MessageDigest sha256;
        private final MessageDigest md5;
        private long index;
        private long read;
        private byte[] current;
        private int pos;

        /** Le même sel ne doit resservir que pour reprendre l'envoi du même fichier, inchangé. */
        public EncryptingStream(InputStream in, long size, byte[] key, byte[] salt) throws GeneralSecurityException {
            this.in = in;
            this.size = size;
            this.total = chunks(size);
            this.header = ByteBuffer.allocate(HEADER).put(MAGIC).put(fingerprint(key)).put(salt).putLong(size).array();
            this.fileKey = new SecretKeySpec(hmac(key, salt), "AES");
            this.sha256 = MessageDigest.getInstance("SHA-256");
            this.md5 = MessageDigest.getInstance("MD5");
            this.current = header;
            md5.update(header);
        }

        private boolean fill() throws IOException {
            if (pos < current.length) return true;
            if (index >= total) return false;
            int n = (int) Math.min(CHUNK, size - read);
            byte[] plain = in.readNBytes(n);
            boolean last = index == total - 1;
            if (plain.length != n || (last && in.read() != -1)) throw new IOException("le fichier a changé pendant l'envoi");
            try {
                current = cipher(Cipher.ENCRYPT_MODE, fileKey, index, last, header).doFinal(plain);
                // Relu tout de suite : ce qui part est bien déchiffrable.
                if (!Arrays.equals(plain, cipher(Cipher.DECRYPT_MODE, fileKey, index, last, header).doFinal(current))) {
                    throw new IOException("contrôle du chiffrement échoué");
                }
            } catch (GeneralSecurityException e) {
                throw new IOException("chiffrement impossible", e);
            }
            sha256.update(plain);
            md5.update(current);
            read += n;
            index++;
            pos = 0;
            return true;
        }

        @Override
        public int read() throws IOException {
            return fill() ? current[pos++] & 0xff : -1;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (len == 0) return 0;
            if (!fill()) return -1;
            int n = Math.min(len, current.length - pos);
            System.arraycopy(current, pos, b, off, n);
            pos += n;
            return n;
        }

        @Override
        public void close() throws IOException {
            in.close();
        }

        /** À appeler une fois tout lu. */
        public byte[] sha256() { return sha256.digest(); }

        public byte[] md5() { return md5.digest(); }
    }

    /** Position du bloc dans le fichier chiffré. */
    static long blockStart(long index) { return HEADER + index * (CHUNK + TAG); }

    /** Un seul bloc, pour lire au milieu du fichier. Échoue s'il a été altéré. */
    static byte[] decryptBlock(byte[] header, byte[] key, long size, long index, byte[] block) throws IOException {
        SecretKeySpec fileKey = fileKey(header, key);
        if (ByteBuffer.wrap(header, 44, 8).getLong() != size) throw new IOException("fichier du cloud illisible");
        try {
            return cipher(Cipher.DECRYPT_MODE, fileKey, index, index == chunks(size) - 1, header).doFinal(block);
        } catch (GeneralSecurityException e) {
            throw new IOException("fichier du cloud altéré (contrôle du chiffrement échoué)", e);
        }
    }

    private static SecretKeySpec fileKey(byte[] header, byte[] key) throws IOException {
        if (header.length != HEADER || !Arrays.equals(Arrays.copyOf(header, 8), MAGIC)) throw new IOException("fichier du cloud illisible");
        if (!Arrays.equals(Arrays.copyOfRange(header, 8, 12), fingerprint(key))) {
            throw new IOException("la clé de chiffrement n'est pas celle utilisée pour cette vidéo");
        }
        return new SecretKeySpec(hmac(key, Arrays.copyOfRange(header, 12, 44)), "AES");
    }

    /** Déchiffre et écrit l'original ; renvoie son SHA-256. Échoue si le contenu a été altéré ou coupé. */
    public static byte[] decrypt(InputStream in, OutputStream out, byte[] key, LongConsumer progress) throws IOException {
        byte[] header = in.readNBytes(HEADER);
        SecretKeySpec fileKey = fileKey(header, key);
        long size = ByteBuffer.wrap(header, 44, 8).getLong();
        if (size < 0) throw new IOException("fichier du cloud illisible");
        long total = chunks(size);
        long written = 0;
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            for (long i = 0; i < total; i++) {
                int n = (int) Math.min(CHUNK, size - written) + TAG;
                byte[] block = in.readNBytes(n);
                if (block.length != n) throw new EOFException("fichier du cloud incomplet");
                byte[] plain = cipher(Cipher.DECRYPT_MODE, fileKey, i, i == total - 1, header).doFinal(block);
                sha.update(plain);
                out.write(plain);
                written += plain.length;
                progress.accept(written);
            }
            if (in.read() != -1) throw new IOException("fichier du cloud plus long que prévu");
            return sha.digest();
        } catch (GeneralSecurityException e) {
            throw new IOException("fichier du cloud altéré (contrôle du chiffrement échoué)", e);
        }
    }
}
