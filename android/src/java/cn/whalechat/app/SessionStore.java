package cn.whalechat.community;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class SessionStore {
    private static final String KEY_ALIAS = "WhaleChat.session.v1";
    private static final Object LOCK = new Object();
    private final SharedPreferences preferences;

    SessionStore(Context context) {
        preferences = context.getApplicationContext().getSharedPreferences("whale_chat", Context.MODE_PRIVATE);
    }

    String address() { return preferences.getString("origin", ""); }

    String fingerprint() { return preferences.getString("fingerprint", ""); }

    boolean hasSession() { return preferences.contains("session"); }

    boolean backgroundEnabled() { return preferences.getBoolean("background", false); }

    void setBackgroundEnabled(boolean enabled) { preferences.edit().putBoolean("background", enabled).apply(); }

    long cursor() { return preferences.getLong("cursor", -1); }

    void advanceCursor(long cursor) {
        synchronized (LOCK) {
            if (cursor > cursor()) preferences.edit().putLong("cursor", cursor).apply();
        }
    }

    void saveSession(ChatApi api, String cookie) throws IOException {
        try {
            preferences.edit().putString("origin", api.origin).putString("fingerprint", api.fingerprint)
                    .putString("session", seal(cookie, api.origin)).remove("cursor").apply();
        } catch (GeneralSecurityException error) {
            throw new IOException("无法在手机上保护登录会话。", error);
        }
    }

    ChatApi active() throws IOException {
        String cookie = preferences.getString("session", "");
        if (cookie.isEmpty()) return null;
        try {
            String address = address();
            return new ChatApi(address, fingerprint(), unseal(cookie, address));
        } catch (Exception error) {
            throw new IOException("登录会话需要更新，请重新登录。", error);
        }
    }

    void forgetSession() {
        synchronized (LOCK) {
            preferences.edit().remove("session").remove("cursor").remove("background").apply();
        }
    }

    private static SecretKey key() throws GeneralSecurityException, IOException {
        synchronized (LOCK) {
            KeyStore android = KeyStore.getInstance("AndroidKeyStore");
            android.load(null);
            if (android.containsAlias(KEY_ALIAS)) return (SecretKey) android.getKey(KEY_ALIAS, null);
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256).build());
            return generator.generateKey();
        }
    }

    private static String seal(String session, String origin) throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        byte[] data = cipher.doFinal(session.getBytes(StandardCharsets.UTF_8));
        byte[] packet = ByteBuffer.allocate(1 + iv.length + data.length).put((byte) iv.length).put(iv).put(data).array();
        return Base64.encodeToString(packet, Base64.NO_WRAP);
    }

    private static String unseal(String session, String origin) throws GeneralSecurityException, IOException {
        ByteBuffer packet = ByteBuffer.wrap(Base64.decode(session, Base64.NO_WRAP));
        if (packet.remaining() < 30) throw new IOException("Encrypted session too short");
        int ivSize = packet.get() & 0xFF;
        if (ivSize != 12) throw new IOException("Invalid session nonce");
        byte[] iv = new byte[ivSize];
        packet.get(iv);
        byte[] data = new byte[packet.remaining()];
        packet.get(data);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
        cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(data), StandardCharsets.UTF_8);
    }
}
