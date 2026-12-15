package cn.whalechat.community;

import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.SocketException;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

final class ChatApi {
    static final String APP = "app";
    static final String QQ = "qq";
    private static final int JSON_LIMIT = 8 * 1024 * 1024;
    private static final int ATTACHMENT_LIMIT = 24 * 1024 * 1024;
    private static final Pattern COOKIE = Pattern.compile("[A-Za-z0-9_.-]+=[A-Za-z0-9_-]{32,}");

    static class ApiError extends IOException {
        final int status;

        ApiError(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    static class AuthStatus {
        final boolean ownerConfigured;
        final boolean bootstrapRequired;
        final boolean registrationOpen;
        final boolean emailVerificationRequired;
        final boolean emailDeliveryConfigured;

        AuthStatus() {
            ownerConfigured = false;
            bootstrapRequired = false;
            registrationOpen = true;
            emailVerificationRequired = false;
            emailDeliveryConfigured = false;
        }

        AuthStatus(JSONObject data) {
            ownerConfigured = data.optBoolean("ownerConfigured");
            bootstrapRequired = data.optBoolean("bootstrapRequired");
            registrationOpen = data.optBoolean("registrationOpen");
            emailVerificationRequired = data.optBoolean("emailVerificationRequired");
            emailDeliveryConfigured = data.optBoolean("emailDeliveryConfigured");
        }
    }

    static class ProfileSummary {
        final long id;
        final String displayName;
        final String avatarUrl;

        ProfileSummary(JSONObject data) {
            id = data.optLong("id");
            displayName = data.optString("displayName", "鲸鲸的朋友");
            avatarUrl = data.optString("avatarUrl");
        }

        static ProfileSummary from(JSONObject data) {
            return data == null ? null : new ProfileSummary(data);
        }
    }

    static class Profile extends ProfileSummary {
        final String gender;
        final String birthday;
        final String signature;
        final String memberRole;

        Profile(JSONObject data) {
            super(data);
            gender = data.optString("gender");
            birthday = data.optString("birthday");
            signature = data.optString("signature");
            memberRole = data.optString("memberRole");
        }
    }

    static class Account extends Profile {
        final String email;
        final String role;
        final boolean owner;
        final boolean shareGender;
        final boolean shareBirthday;
        final boolean profilePending;

        Account(JSONObject data) {
            super(data);
            email = data.optString("email");
            shareGender = data.optBoolean("shareGender");
            shareBirthday = data.optBoolean("shareBirthday");
            profilePending = data.optBoolean("profilePending");
            role = data.optString("role");
            owner = data.optBoolean("isOwner") || "owner".equals(role);
        }
    }

    static class Group {
        final long id;
        final String name;
        final String memberRole;
        final String joinedAt;
        final long lastMessageId;
        final int memberCount;
        final boolean owner;

        Group(JSONObject data) {
            id = data.optLong("id");
            name = data.optString("name", "未命名群聊");
            memberRole = data.optString("memberRole");
            joinedAt = data.optString("joinedAt");
            lastMessageId = data.optLong("lastMessageId");
            memberCount = data.optInt("memberCount");
            owner = data.optBoolean("isOwner") || "owner".equals(memberRole);
        }
    }

    static class Invitation {
        final long id;
        final long groupId;
        final String groupName;
        final String inviterName;
        final String createdAt;

        Invitation(JSONObject data) {
            id = data.optLong("id");
            groupId = data.optLong("groupId");
            groupName = data.optString("groupName", "群聊");
            inviterName = data.optString("inviterName", "主人");
            createdAt = data.optString("createdAt");
        }
    }

    static class Member {
        final long id;
        final String email;
        final String displayName;
        final String memberRole;
        final String joinedAt;

        Member(JSONObject data) {
            id = data.optLong("id");
            email = data.optString("email");
            displayName = data.optString("displayName", "群友");
            memberRole = data.optString("memberRole");
            joinedAt = data.optString("joinedAt");
        }

        boolean owner() { return "owner".equals(memberRole); }
    }

    static class Groups {
        final List<Group> groups = new ArrayList<>();
        final List<Invitation> invitations = new ArrayList<>();

        final ProfileSummary selfProfile;

        Groups(JSONObject data) {
            selfProfile = ProfileSummary.from(data.optJSONObject("selfProfile"));
            JSONArray groupRows = data.optJSONArray("groups");
            if (groupRows != null) {
                for (int index = 0; index < groupRows.length(); index++) {
                    JSONObject row = groupRows.optJSONObject(index);
                    if (row != null && row.optLong("id") > 0) groups.add(new Group(row));
                }
            }
            JSONArray invitationRows = data.optJSONArray("invitations");
            if (invitationRows != null) {
                for (int index = 0; index < invitationRows.length(); index++) {
                    JSONObject row = invitationRows.optJSONObject(index);
                    if (row != null && row.optLong("id") > 0) invitations.add(new Invitation(row));
                }
            }
        }
    }

    static class Attachment {
        final long id;
        final String kind;
        final int offset;
        final int durationMs;
        final String url;
        final String mime;
        final boolean available;

        Attachment(JSONObject data) {
            id = data.optLong("id");
            kind = data.optString("kind");
            offset = data.optInt("offset", -1);
            durationMs = data.optInt("durationMs", 0);
            url = data.optString("url");
            mime = data.optString("mime");
            available = "available".equals(data.optString("status")) && isAttachmentPath(url);
        }
    }

    static class Message {
        final long id;
        final String text;
        final boolean assistant;
        final String source;
        final String clientId;
        final long senderAccountId;
        final long whaleId;
        final String speakerName;
        final Instant time;
        final List<Attachment> attachments;

        Message(JSONObject data) {
            id = data.optLong("id");
            text = data.optString("text");
            assistant = "assistant".equals(data.optString("role"));
            source = QQ.equals(data.optString("source")) ? QQ : APP;
            clientId = data.optString("clientId");
            senderAccountId = data.optLong("senderAccountId");
            whaleId = data.optLong("whaleId");
            speakerName = data.optString("speakerName");
            time = parseTime(data.optString("createdAt"));
            attachments = new ArrayList<>();
            JSONArray array = data.optJSONArray("attachments");
            if (array == null) return;
            for (int index = 0; index < array.length(); index++) {
                JSONObject value = array.optJSONObject(index);
                if (value == null) continue;
                Attachment attachment = new Attachment(value);
                if ("image".equals(attachment.kind) || "audio".equals(attachment.kind) || "video".equals(attachment.kind)) {
                    attachments.add(attachment);
                }
            }
        }

        private static Instant parseTime(String value) {
            try {
                return Instant.parse(value);
            } catch (RuntimeException ignored) {
                return Instant.EPOCH;
            }
        }
    }

    static class Page {
        final String replyStatus;
        final List<Message> messages;
        final long cursor;
        final boolean hasMore;

        final ProfileSummary selfProfile;
        final List<ProfileSummary> profiles = new ArrayList<>();

        Page(JSONObject body, long priorCursor) throws JSONException {
            replyStatus = body.optString("replyStatus", null);
            selfProfile = ProfileSummary.from(body.optJSONObject("selfProfile"));
            JSONArray profileRows = body.optJSONArray("profiles");
            if (profileRows != null) {
                for (int index = 0; index < profileRows.length(); index++) {
                    ProfileSummary profile = ProfileSummary.from(profileRows.optJSONObject(index));
                    if (profile != null && profile.id > 0) profiles.add(profile);
                }
            }
            JSONArray rows = body.getJSONArray("messages");
            messages = new ArrayList<>(rows.length());
            long latest = priorCursor;
            for (int index = 0; index < rows.length(); index++) {
                Message message = new Message(rows.getJSONObject(index));
                if (message.id < 1) throw new JSONException("Invalid message ID");
                latest = Math.max(latest, message.id);
                messages.add(message);
            }
            cursor = Math.max(latest, body.optLong("cursor", latest));
            hasMore = body.optBoolean("hasMore");
        }
    }

    final String origin;
    final String fingerprint;
    private final String cookie;
    private final SSLSocketFactory customSockets;

    ChatApi(String address, String fingerprint, String cookie) throws IOException {
        origin = normalizeOrigin(address);
        this.fingerprint = normalizePin(fingerprint);
        if (!this.fingerprint.isEmpty() && !origin.startsWith("https://")) {
            throw new IOException("证书指纹需要 HTTPS 地址。");
        }
        if (cookie != null && !COOKIE.matcher(cookie).matches()) {
            throw new IOException("登录会话有误，请重新登录。");
        }
        this.cookie = cookie;
        if (!this.fingerprint.isEmpty()) {
            customSockets = pinnedFactory(this.fingerprint);
        } else if (origin.startsWith("https://")) {
            customSockets = splitClientHelloFactory();
        } else {
            customSockets = null;
        }
    }

    static String normalizeOrigin(String address) throws IOException {
        try {
            URI raw = new URI(address.trim());
            String host = raw.getHost();
            String scheme = raw.getScheme() == null ? "" : raw.getScheme().toLowerCase(Locale.ROOT);
            String path = raw.getRawPath();
            if (host == null || raw.getRawUserInfo() != null || raw.getRawQuery() != null
                    || raw.getRawFragment() != null || (path != null && !path.isEmpty() && !"/".equals(path))
                    || raw.getPort() == 0 || raw.getPort() > 65535) {
                throw new IllegalArgumentException();
            }
            host = host.toLowerCase(Locale.ROOT);
            if (!"https".equals(scheme) && !("http".equals(scheme)
                    && ("localhost".equals(host) || "127.0.0.1".equals(host)))) {
                throw new IllegalArgumentException();
            }
            int port = raw.getPort();
            if (("https".equals(scheme) && port == 443) || ("http".equals(scheme) && port == 80)) port = -1;
            return new URI(scheme, null, host, port, null, null, null).toString();
        } catch (Exception error) {
            throw new IOException("请输入服务器的 HTTPS 地址，例如 https://chat.example.com。");
        }
    }

    static String normalizePin(String value) throws IOException {
        String pin = value == null ? "" : value.replace(":", "").replaceAll("\\s+", "").toUpperCase(Locale.ROOT);
        if (!pin.isEmpty() && !pin.matches("[0-9A-F]{64}")) {
            throw new IOException("证书 SHA-256 指纹需要 64 个十六进制字符。");
        }
        return pin;
    }

    AuthStatus status() throws IOException, JSONException {
        return new AuthStatus(json("GET", "/api/status", null));
    }

    String login(String email, String password) throws IOException, JSONException {
        return auth("POST", "/api/auth/login",
                new JSONObject().put("email", email).put("password", password));
    }

    String register(String email, String password, String displayName, String bootstrapToken)
            throws IOException, JSONException {
        JSONObject body = new JSONObject()
                .put("email", email)
                .put("password", password)
                .put("displayName", displayName)
                .put("bootstrapToken", bootstrapToken == null || bootstrapToken.isEmpty()
                        ? JSONObject.NULL : bootstrapToken);
        return auth("POST", "/api/auth/register", body);
    }

    void registerRequest(String email, String password, String displayName, String bootstrapToken)
            throws IOException, JSONException {
        JSONObject body = new JSONObject()
                .put("email", email)
                .put("password", password)
                .put("displayName", displayName)
                .put("bootstrapToken", bootstrapToken == null || bootstrapToken.isEmpty()
                        ? JSONObject.NULL : bootstrapToken);
        auth("POST", "/api/auth/register/request", body);
    }

    String registerVerify(String email, String code) throws IOException, JSONException {
        return auth("POST", "/api/auth/register/verify",
                new JSONObject().put("email", email).put("code", code));
    }

    void resetRequest(String email) throws IOException, JSONException {
        auth("POST", "/api/auth/reset/request", new JSONObject().put("email", email));
    }

    void resetVerify(String email, String code, String password) throws IOException, JSONException {
        auth("POST", "/api/auth/reset/verify",
                new JSONObject().put("email", email).put("code", code).put("password", password));
    }

    Account me() throws IOException, JSONException {
        return new Account(json("GET", "/api/me", null).getJSONObject("account"));
    }

    Account saveProfile(JSONObject body) throws IOException, JSONException {
        return new Account(json("PUT", "/api/me", body).getJSONObject("account"));
    }

    Profile memberProfile(long groupId, long memberId) throws IOException, JSONException {
        return new Profile(json("GET", "/api/groups/" + groupId + "/members/" + memberId, null)
                .getJSONObject("profile"));
    }

    byte[] avatar(String path) throws IOException {
        if (!isAvatarPath(path)) throw new IOException("无法读取头像地址。");
        int limit = 256 * 1024;
        HttpURLConnection connection = open("GET", path, null);
        try {
            if (connection.getResponseCode() != 200 || !java.util.Arrays.asList("image/jpeg", "image/png", "image/webp").contains(connection.getContentType())
                    || connection.getContentLengthLong() > limit) throw new IOException("头像暂时无法打开。");
            try (InputStream input = connection.getInputStream();
                 ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                copyBounded(input, bytes, limit);
                return bytes.toByteArray();
            }
        } finally {
            connection.disconnect();
        }
    }

    private static boolean isAvatarPath(String path) {
        return path != null && path.matches("/api/(?:(?:attachments/avatar/[1-9]\\d*|groups/[1-9]\\d*/members/[1-9]\\d*/avatar)/[a-f0-9]{24}|whales/[1-9]\\d*/avatar\\?group=\\d+)");
    }

    Groups groups() throws IOException, JSONException {
        return new Groups(json("GET", "/api/groups", null));
    }

    Group createGroup(String name) throws IOException, JSONException {
        return new Group(json("POST", "/api/groups", new JSONObject().put("name", name))
                .getJSONObject("group"));
    }

    void invite(long groupId, String email) throws IOException, JSONException {
        json("POST", "/api/groups/" + groupId + "/invitations",
                new JSONObject().put("email", email));
    }

    void acceptInvitation(long invitationId) throws IOException, JSONException {
        json("POST", "/api/invitations/" + invitationId + "/accept", new JSONObject());
    }

    void declineInvitation(long invitationId) throws IOException, JSONException {
        json("POST", "/api/invitations/" + invitationId + "/decline", new JSONObject());
    }

    List<Member> members(long groupId) throws IOException, JSONException {
        JSONArray rows = json("GET", "/api/groups/" + groupId + "/members", null)
                .getJSONArray("members");
        List<Member> result = new ArrayList<>(rows.length());
        for (int index = 0; index < rows.length(); index++) {
            JSONObject row = rows.optJSONObject(index);
            if (row != null && row.optLong("id") > 0) result.add(new Member(row));
        }
        return result;
    }

    void removeMember(long groupId, long accountId) throws IOException, JSONException {
        json("DELETE", "/api/groups/" + groupId + "/members/" + accountId, new JSONObject());
    }

    Page recent() throws IOException, JSONException {
        return new Page(json("GET", "/api/messages?limit=50", null), 0);
    }

    Page before(long id) throws IOException, JSONException {
        return new Page(json("GET", "/api/messages?limit=50&before=" + id, null), 0);
    }

    Page after(long id) throws IOException, JSONException {
        return new Page(json("GET", "/api/messages?limit=100&after=" + id, null), id);
    }

    Message send(String clientId, String text, String image, long stickerId) throws IOException, JSONException {
        return sendMessage("/api/messages", clientId, text, image, stickerId);
    }

    Page groupRecent(long groupId) throws IOException, JSONException {
        return new Page(json("GET", "/api/groups/" + groupId + "/messages?limit=50", null), 0);
    }

    Page groupBefore(long groupId, long id) throws IOException, JSONException {
        return new Page(json("GET", "/api/groups/" + groupId + "/messages?limit=50&before=" + id, null), 0);
    }

    Page groupAfter(long groupId, long id) throws IOException, JSONException {
        return new Page(json("GET", "/api/groups/" + groupId + "/messages?limit=100&after=" + id, null), id);
    }

    Message sendGroup(long groupId, String clientId, String text, String image, long stickerId)
            throws IOException, JSONException {
        return sendMessage("/api/groups/" + groupId + "/messages", clientId, text, image, stickerId);
    }

    private Message sendMessage(String route, String clientId, String text, String image, long stickerId)
            throws IOException, JSONException {
        JSONObject body = new JSONObject().put("clientId", clientId).put("text", text);
        if (image != null) body.put("image", image);
        if (stickerId > 0) body.put("stickerId", stickerId);
        return new Message(json("POST", route, body).getJSONObject("message"));
    }

    Message sendMedia(long group, String clientId, String text, JSONArray media) throws IOException, JSONException {
        String route = group > 0 ? "/api/groups/" + group + "/messages" : "/api/messages";
        JSONObject body = new JSONObject().put("clientId", clientId).put("text", text).put("media", media);
        return new Message(json("POST", route, body).getJSONObject("message"));
    }

    Message sendVoice(long group, String clientId, byte[] wav) throws IOException, JSONException {
        String route = group > 0 ? "/api/groups/" + group + "/messages" : "/api/messages";
        JSONObject audio = new JSONObject().put("data", Base64.encodeToString(wav, Base64.NO_WRAP));
        JSONObject body = new JSONObject().put("clientId", clientId).put("text", "").put("audio", audio);
        return new Message(json("POST", route, body).getJSONObject("message"));
    }

    void saveUploadedSticker(String uploadId) throws IOException, JSONException {
        json("POST", "/api/attachments/stickers", new JSONObject().put("uploadId", uploadId));
    }

    String upload(File file, String kind, String existing, java.util.function.Consumer<String> remember)
            throws IOException, JSONException {
        String route = "/api/attachments/uploads";
        JSONObject ticket = null;
        if (existing != null) {
            try { ticket = json("GET", route + "/" + existing, null); }
            catch (ApiError error) { if (error.status != 404) throw error; }
        }
        if (ticket == null) {
            ticket = json("POST", route, new JSONObject().put("kind", kind).put("size", file.length()));
            existing = ticket.getString("id");
            if (!existing.matches("[a-f0-9-]{36}")) throw new IOException("服务器返回了无效的上传编号。");
            remember.accept(existing);
        }
        if (ticket.optBoolean("ready")) return existing;
        int partSize = ticket.getInt("partSize");
        long offset = ticket.getLong("received");
        if (partSize != 1024 * 1024 || offset < 0 || offset > file.length()) throw new IOException("上传进度有误。");
        String path = route + "/" + existing;
        byte[] buffer = new byte[partSize];
        try (java.io.RandomAccessFile input = new java.io.RandomAccessFile(file, "r")) {
            input.seek(offset);
            while (offset < input.length()) {
                int size = (int) Math.min(buffer.length, input.length() - offset);
                input.readFully(buffer, 0, size);
                HttpURLConnection request = open(path + "?offset=" + offset, "PUT");
                try {
                    request.setRequestProperty("Origin", origin);
                    request.setRequestProperty("Content-Type", "application/octet-stream");
                    request.setDoOutput(true);
                    request.setFixedLengthStreamingMode(size);
                    try (OutputStream sink = request.getOutputStream()) { sink.write(buffer, 0, size); }
                    readJson(request);
                } finally { request.disconnect(); }
                offset += size;
            }
        }
        json("POST", path + "/finish", new JSONObject());
        return existing;
    }

    List<Attachment> stickers() throws IOException, JSONException {
        JSONArray list = json("GET", "/api/attachments/stickers", null).getJSONArray("stickers");
        List<Attachment> result = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) {
            Attachment sticker = new Attachment(list.getJSONObject(i));
            if (sticker.id > 0 && sticker.available) result.add(sticker);
        }
        return result;
    }

    boolean saveSticker(long attachmentId) throws IOException, JSONException {
        return json("POST", "/api/attachments/stickers", new JSONObject().put("attachmentId", attachmentId))
                .getJSONObject("saved").getBoolean("already");
    }

    void deleteSticker(long id) throws IOException, JSONException {
        json("DELETE", "/api/attachments/stickers/" + id, new JSONObject());
    }

    void logout() throws IOException, JSONException {
        json("POST", "/api/logout", new JSONObject());
    }

    File download(Attachment attachment, File directory) throws IOException {
        if (!attachment.available) throw new IOException("这份附件目前无法取回。");
        HttpURLConnection connection = open("GET", attachment.url, null);
        File temporary = null;
        try {
            int code = connection.getResponseCode();
            if (code != 200) throw new ApiError(code, "这份附件目前无法打开。");
            String contentType = connection.getContentType();
            String expected = attachment.kind + "/";
            int limit = "video".equals(attachment.kind) ? 200 * 1024 * 1024 : ATTACHMENT_LIMIT;
            if (contentType == null || !(contentType.startsWith(expected)
                    || ("audio".equals(attachment.kind) && contentType.startsWith("application/ogg")))) {
                throw new IOException("服务器返回了不支持的附件格式。");
            }
            if (connection.getContentLengthLong() > limit) {
                throw new IOException("附件过大，无法打开。");
            }
            temporary = File.createTempFile("whale-media-", ".bin", directory);
            try (InputStream source = connection.getInputStream();
                 OutputStream sink = new FileOutputStream(temporary)) {
                copyBounded(source, sink, limit);
            }
            return temporary;
        } catch (IOException error) {
            if (temporary != null) temporary.delete();
            throw error;
        } finally {
            connection.disconnect();
        }
    }

    static boolean isAttachmentPath(String path) {
        return path != null && path.matches("/api/attachments/(?:[A-Za-z0-9_-]{1,160}(?:\\.[A-Za-z0-9]{1,8})?|(?:stickers|whale-stickers)/[1-9]\\d*)");
    }

    private String auth(String method, String path, JSONObject data) throws IOException, JSONException {
        HttpURLConnection connection = open(method, path, data);
        try {
            readJson(connection);
            return captureCookie(connection);
        } finally {
            connection.disconnect();
        }
    }

    private static String captureCookie(HttpURLConnection connection) throws IOException {
        for (Map.Entry<String, List<String>> header : connection.getHeaderFields().entrySet()) {
            if (header.getKey() == null || !"Set-Cookie".equalsIgnoreCase(header.getKey())) continue;
            for (String value : header.getValue()) {
                String candidate = value.split(";", 2)[0].trim();
                if (COOKIE.matcher(candidate).matches()) return candidate;
            }
        }
        throw new IOException("服务器没有返回有效的登录会话。");
    }

    JSONObject saveNestEvent(JSONObject event) throws IOException, JSONException {
        return json("POST", "/api/private/messages?view=nest&v=2", event);
    }

    JSONObject nestEvent(String id) throws IOException, JSONException {
        return json("GET", "/api/private/messages?view=nest&v=2&id=" + id, null);
    }

    JSONObject nestPresence() throws IOException, JSONException {
        return json("GET", "/api/private/messages?view=nest&v=2&presence=1", null);
    }

    JSONObject json(String method, String path, JSONObject data) throws IOException, JSONException {
        HttpURLConnection connection = open(method, path, data);
        try {
            return readJson(connection);
        } finally {
            connection.disconnect();
        }
    }

    private HttpURLConnection open(String path, String method) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) URI.create(origin + path).toURL().openConnection();
        if (customSockets != null) ((HttpsURLConnection) connection).setSSLSocketFactory(customSockets);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(7000);
        connection.setReadTimeout("/api/whales/model/test".equals(path) ? 90000 : 12000);
        connection.setRequestMethod(method);
        if (cookie != null) connection.setRequestProperty("Cookie", cookie);
        return connection;
    }

    private HttpURLConnection open(String method, String path, JSONObject data) throws IOException {
        HttpURLConnection connection = open(path, method);
        if (!"GET".equals(method) && !"HEAD".equals(method)) connection.setRequestProperty("Origin", origin);
        connection.setRequestProperty("Accept",
                data == null && (isAttachmentPath(path) || isAvatarPath(path)) ? "*/*" : "application/json");
        if (data != null) {
            byte[] bytes = data.toString().getBytes(StandardCharsets.UTF_8);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream sink = connection.getOutputStream()) {
                sink.write(bytes);
            } catch (IOException error) {
                connection.disconnect();
                throw error;
            }
        }
        return connection;
    }

    private static JSONObject readJson(HttpURLConnection connection) throws IOException, JSONException {
        int code = connection.getResponseCode();
        boolean success = code >= 200 && code < 300;
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        InputStream stream = success ? connection.getInputStream() : connection.getErrorStream();
        if (stream != null) {
            try (InputStream source = stream) {
                copyBounded(source, bytes, JSON_LIMIT);
            }
        }
        String response = bytes.toString(StandardCharsets.UTF_8.name());
        if (success) return new JSONObject(response);
        String message = "服务器暂时无法处理请求（" + code + "）。";
        try {
            String details = new JSONObject(response).optString("error");
            if (!details.isEmpty() && details.length() <= 180) message = details;
        } catch (JSONException ignored) {
            // The server may fail before producing JSON.
        }
        throw new ApiError(code, message);
    }

    private static void copyBounded(InputStream input, OutputStream output, int limit) throws IOException {
        byte[] buffer = new byte[8192];
        int total = 0;
        for (int bytes = input.read(buffer); bytes != -1; bytes = input.read(buffer)) {
            total += bytes;
            if (total > limit) throw new IOException("服务器返回的数据过大。");
            output.write(buffer, 0, bytes);
        }
    }

    private static SSLSocketFactory pinnedFactory(String pin) throws IOException {
        byte[] expected = new byte[32];
        for (int index = 0; index < expected.length; index++) {
            expected[index] = (byte) Integer.parseInt(pin.substring(index * 2, index * 2 + 2), 16);
        }
        try {
            SSLContext tls = SSLContext.getInstance("TLS");
            tls.init(null, new TrustManager[]{new X509TrustManager() {
                @Override
                public void checkClientTrusted(X509Certificate[] chain, String authType)
                        throws CertificateException {
                    throw new CertificateException("Unexpected client trust check");
                }

                @Override
                public void checkServerTrusted(X509Certificate[] chain, String authType)
                        throws CertificateException {
                    if (chain == null || chain.length == 0) {
                        throw new CertificateException("Missing server certificate");
                    }
                    chain[0].checkValidity();
                    try {
                        byte[] actual = MessageDigest.getInstance("SHA-256")
                                .digest(chain[0].getEncoded());
                        if (!MessageDigest.isEqual(expected, actual)) {
                            throw new CertificateException("Server certificate fingerprint mismatch");
                        }
                    } catch (java.security.NoSuchAlgorithmException error) {
                        throw new CertificateException(error);
                    }
                }

                @Override
                public X509Certificate[] getAcceptedIssuers() {
                    return new X509Certificate[0];
                }
            }}, null);
            return tls.getSocketFactory();
        } catch (java.security.GeneralSecurityException error) {
            throw new IOException("无法配置证书验证。", error);
        }
    }

    // Some networks reset Android's first TLS record before the server can answer.
    // Splitting only the ClientHello framing keeps the normal hostname and certificate checks.
    private static SSLSocketFactory splitClientHelloFactory() {
        SSLSocketFactory delegate = (SSLSocketFactory) SSLSocketFactory.getDefault();
        return new SSLSocketFactory() {
            @Override
            public String[] getDefaultCipherSuites() {
                return delegate.getDefaultCipherSuites();
            }

            @Override
            public String[] getSupportedCipherSuites() {
                return delegate.getSupportedCipherSuites();
            }

            @Override
            public Socket createSocket() throws IOException {
                return delegate.createSocket();
            }

            @Override
            public Socket createSocket(String host, int port) throws IOException, UnknownHostException {
                return delegate.createSocket(host, port);
            }

            @Override
            public Socket createSocket(String host, int port, InetAddress localHost, int localPort)
                    throws IOException, UnknownHostException {
                return delegate.createSocket(host, port, localHost, localPort);
            }

            @Override
            public Socket createSocket(InetAddress host, int port) throws IOException {
                return delegate.createSocket(host, port);
            }

            @Override
            public Socket createSocket(InetAddress address, int port,
                                       InetAddress localAddress, int localPort) throws IOException {
                return delegate.createSocket(address, port, localAddress, localPort);
            }

            @Override
            public Socket createSocket(Socket socket, String host, int port, boolean autoClose)
                    throws IOException {
                Socket segmented = new ClientHelloSplitSocket(socket);
                return delegate.createSocket(segmented, host, port, autoClose);
            }
        };
    }

    private static final class ClientHelloSplitSocket extends Socket {
        private final Socket delegate;
        private final OutputStream output;

        ClientHelloSplitSocket(Socket delegate) throws IOException {
            this.delegate = delegate;
            delegate.setTcpNoDelay(true);
            output = new FirstRecordSplitOutputStream(delegate.getOutputStream());
        }

        @Override
        public InputStream getInputStream() throws IOException {
            return delegate.getInputStream();
        }

        @Override
        public OutputStream getOutputStream() {
            return output;
        }

        @Override
        public void close() throws IOException {
            delegate.close();
        }

        @Override
        public void shutdownInput() throws IOException {
            delegate.shutdownInput();
        }

        @Override
        public void shutdownOutput() throws IOException {
            delegate.shutdownOutput();
        }

        @Override
        public boolean isConnected() {
            return delegate.isConnected();
        }

        @Override
        public boolean isClosed() {
            return delegate.isClosed();
        }

        @Override
        public boolean isInputShutdown() {
            return delegate.isInputShutdown();
        }

        @Override
        public boolean isOutputShutdown() {
            return delegate.isOutputShutdown();
        }

        @Override
        public InetAddress getInetAddress() {
            return delegate.getInetAddress();
        }

        @Override
        public InetAddress getLocalAddress() {
            return delegate.getLocalAddress();
        }

        @Override
        public int getPort() {
            return delegate.getPort();
        }

        @Override
        public int getLocalPort() {
            return delegate.getLocalPort();
        }

        @Override
        public SocketAddress getRemoteSocketAddress() {
            return delegate.getRemoteSocketAddress();
        }

        @Override
        public SocketAddress getLocalSocketAddress() {
            return delegate.getLocalSocketAddress();
        }

        @Override
        public void setSoTimeout(int timeout) throws SocketException {
            delegate.setSoTimeout(timeout);
        }

        @Override
        public int getSoTimeout() throws SocketException {
            return delegate.getSoTimeout();
        }

        @Override
        public void setTcpNoDelay(boolean on) throws SocketException {
            delegate.setTcpNoDelay(on);
        }

        @Override
        public boolean getTcpNoDelay() throws SocketException {
            return delegate.getTcpNoDelay();
        }

        @Override
        public void setKeepAlive(boolean on) throws SocketException {
            delegate.setKeepAlive(on);
        }

        @Override
        public boolean getKeepAlive() throws SocketException {
            return delegate.getKeepAlive();
        }

        @Override
        public void setReuseAddress(boolean on) throws SocketException {
            delegate.setReuseAddress(on);
        }

        @Override
        public boolean getReuseAddress() throws SocketException {
            return delegate.getReuseAddress();
        }

        @Override
        public void setReceiveBufferSize(int size) throws SocketException {
            delegate.setReceiveBufferSize(size);
        }

        @Override
        public int getReceiveBufferSize() throws SocketException {
            return delegate.getReceiveBufferSize();
        }

        @Override
        public void setSendBufferSize(int size) throws SocketException {
            delegate.setSendBufferSize(size);
        }

        @Override
        public int getSendBufferSize() throws SocketException {
            return delegate.getSendBufferSize();
        }
    }

    private static final class FirstRecordSplitOutputStream extends OutputStream {
        private final OutputStream delegate;
        private final ByteArrayOutputStream pending = new ByteArrayOutputStream();
        private boolean firstRecordHandled;

        FirstRecordSplitOutputStream(OutputStream delegate) {
            this.delegate = delegate;
        }

        @Override
        public void write(int value) throws IOException {
            write(new byte[]{(byte) value}, 0, 1);
        }

        @Override
        public void write(byte[] bytes, int offset, int length) throws IOException {
            if (firstRecordHandled) {
                delegate.write(bytes, offset, length);
                return;
            }
            pending.write(bytes, offset, length);
            byte[] data = pending.toByteArray();
            if (data.length < 5) return;
            int recordLength = read16(data, 3);
            if (data.length < recordLength + 5) return;
            int firstRecordLength = recordLength + 5;
            // Split the first ClientHello across TLS records so it remains split
            // even if the phone or network combines consecutive TCP writes.
            int firstPart = Math.min(15, recordLength - 1);
            boolean split = firstPart > 0 && data[0] == 22 && data[5] == 1;
            if (split) {
                byte[] header = data.clone();
                header[3] = 0;
                header[4] = (byte) firstPart;
                delegate.write(header, 0, 5);
                delegate.write(data, 5, firstPart);
            } else {
                delegate.write(data, 0, 5);
            }
            delegate.flush();
            try {
                // Keep the two TCP writes distinct across the network path.
                Thread.sleep(40);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
            if (split) {
                int remaining = recordLength - firstPart;
                delegate.write(new byte[]{data[0], data[1], data[2], (byte) (remaining >> 8), (byte) remaining});
                delegate.write(data, 5 + firstPart, remaining);
            } else {
                delegate.write(data, 5, recordLength);
            }
            if (data.length > firstRecordLength) {
                delegate.write(data, firstRecordLength, data.length - firstRecordLength);
            }
            delegate.flush();
            pending.reset();
            firstRecordHandled = true;
        }

        @Override
        public void flush() throws IOException {
            if (firstRecordHandled) delegate.flush();
        }

        private static int read16(byte[] data, int offset) {
            return ((data[offset] & 0xFF) << 8) | (data[offset + 1] & 0xFF);
        }
    }
}
