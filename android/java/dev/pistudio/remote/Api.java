package dev.pistudio.remote;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.net.UnknownHostException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/** 与电脑端 RemoteServer 的全部通信：配对、读取、发送与事件流。 */
public class Api {
    public static final String PREFS = "pi_remote";
    public static final String KEY_BASE = "base_url";
    public static final String KEY_TOKEN = "token";
    public static final String KEY_CLIENT = "client_id";
    public static final String APP_VERSION = "2.1.2";
    /** 与 AndroidManifest 的 versionCode 保持一致；「检查更新」靠它判断服务器上的包是不是更新 */
    public static final int APP_VERSION_CODE = 14;

    private static final int CONNECT_TIMEOUT = 15_000;
    private static final int READ_TIMEOUT = 30_000;

    /** 固定证书的 SSL 工厂缓存：每张证书建一次就够了 */
    private static String cachedPin;
    private static SSLSocketFactory cachedFactory;

    public static class Failure extends Exception {
        public final int status;

        Failure(int status, String message) {
            super(message);
            this.status = status;
        }

        public boolean unauthorized() {
            return status == 401;
        }
    }

    /** 服务器证书的可读信息：证书校验过不去时，让用户看着实物决定要不要继续。 */
    public static class CertInfo {
        public String subject = "";
        public String alternative = "";
        public String notAfter = "";
        public String sha256 = "";
        public String target = "";

        /** 证书实际签发给谁，优先用 SAN 里的域名。 */
        public String issuedTo() {
            if (!alternative.isEmpty()) {
                String[] names = alternative.split("\\s*,\\s*");
                if (names.length > 1) return names[0] + " 等 " + names.length + " 个域名";
                return names[0];
            }
            return subject;
        }

        /** 指纹只显示前 8 个字节，够人眼核对，又不至于占满一行。 */
        public String fingerprint() {
            if (sha256.length() < 16) return sha256;
            StringBuilder out = new StringBuilder();
            for (int i = 0; i < 16; i += 2) {
                if (i > 0) out.append(' ');
                out.append(sha256.substring(i, i + 2).toUpperCase(Locale.ROOT));
            }
            return out.append(" …").toString();
        }
    }

    /** 证书校验失败，且已经拿到是哪一张证书。界面确认后固定信任这一张。 */
    public static class CertFailure extends Failure {
        public final CertInfo info;
        /** true 表示之前固定过证书，这次是证书变了 */
        public final boolean changed;

        CertFailure(String message, CertInfo info, boolean changed) {
            super(0, message);
            this.info = info;
            this.changed = changed;
        }
    }

    /**
     * 证书校验失败，而且连「这是哪一张证书」都读不出来。
     * 常见于端口根本没跑 TLS（明文隧道）、或者地址/端口写错。
     * reason 是底层原因，界面直接摆给用户看，别再让人去猜。
     */
    public static class CertUnknown extends Failure {
        public final String reason;

        CertUnknown(String message, String reason) {
            super(0, message);
            this.reason = reason;
        }
    }

    private final SharedPreferences prefs;
    private String base;
    private String token;
    private String deviceName;
    private String clientId;

    public Api(Context context) {
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        base = prefs.getString(KEY_BASE, "");
        token = prefs.getString(KEY_TOKEN, "");
        deviceName = buildDeviceName();
        clientId = prefs.getString(KEY_CLIENT, "");
        if (clientId.isEmpty()) {
            clientId = randomId();
            prefs.edit().putString(KEY_CLIENT, clientId).apply();
        }
    }

    private static String buildDeviceName() {
        String vendor = String.valueOf(Build.MANUFACTURER);
        if (!vendor.isEmpty()) {
            vendor = vendor.substring(0, 1).toUpperCase(Locale.ROOT) + vendor.substring(1);
        }
        String model = String.valueOf(Build.MODEL);
        String name = model.toLowerCase(Locale.ROOT).startsWith(vendor.toLowerCase(Locale.ROOT))
                ? model
                : (vendor.isEmpty() ? model : vendor + " " + model);
        name = name.replaceAll("\\s+", " ").trim();
        return name.length() > 36 ? name.substring(0, 36) : (name.isEmpty() ? "Android" : name);
    }

    private static String randomId() {
        byte[] bytes = new byte[8];
        new SecureRandom().nextBytes(bytes);
        StringBuilder out = new StringBuilder();
        for (byte value : bytes) out.append(String.format(Locale.ROOT, "%02x", value));
        return out.toString();
    }

    public boolean hasSession() {
        return !base.isEmpty() && !token.isEmpty();
    }

    public String base() {
        return base;
    }

    public String token() {
        return token;
    }

    public String deviceName() {
        return deviceName;
    }

    public String hostLabel() {
        if (base.isEmpty()) return "";
        try {
            URL url = new URL(base);
            String host = url.getHost();
            int port = url.getPort();
            return port > 0 && port != url.getDefaultPort() ? host + ":" + port : host;
        } catch (Exception error) {
            return base.replaceFirst("^https?://", "");
        }
    }

    /** 规范化用户粘贴的地址：补协议、去掉尾部斜杠。返回 null 表示不可用。 */
    public static String normalize(String raw) {
        String text = raw == null ? "" : raw.trim();
        while (text.endsWith("/")) text = text.substring(0, text.length() - 1);
        if (text.isEmpty()) return null;
        if (text.startsWith("//")) text = "https:" + text;
        if (!text.matches("(?i)^https?://.+")) {
            // 局域网 IP / 主机名默认明文 http，公网域名默认 https
            String hostPart = text.split("[/:]")[0];
            boolean local = hostPart.equalsIgnoreCase("localhost")
                    || hostPart.matches("\\d{1,3}(\\.\\d{1,3}){3}")
                    || !hostPart.contains(".");
            text = (local ? "http://" : "https://") + text;
        }
        try {
            URL url = new URL(text);
            String host = url.getHost();
            if (host == null || host.isEmpty()) return null;
        } catch (Exception error) {
            return null;
        }
        return text;
    }

    public void setBase(String value) {
        base = value == null ? "" : value;
        prefs.edit().putString(KEY_BASE, base).apply();
    }

    public void clearSession() {
        token = "";
        prefs.edit().remove(KEY_TOKEN).apply();
    }

    private void saveToken(String value) {
        token = value;
        prefs.edit().putString(KEY_TOKEN, value).apply();
    }

    // ---- 证书固定 ----

    /** 固定的证书按「主机:端口」存，换地址不会互相干扰。 */
    private static String hostPort(String baseUrl) {
        try {
            URL url = new URL(baseUrl);
            int port = url.getPort() > 0 ? url.getPort() : url.getDefaultPort();
            return url.getHost().toLowerCase(Locale.ROOT) + ":" + port;
        } catch (Exception error) {
            return "";
        }
    }

    private String pinKey(String baseUrl) {
        String key = hostPort(baseUrl);
        return key.isEmpty() ? null : "cert_pin:" + key;
    }

    public String pinnedFor(String baseUrl) {
        String key = pinKey(baseUrl);
        return key == null ? null : prefs.getString(key, null);
    }

    public boolean hasPin() {
        return pinnedFor(base) != null;
    }

    public void savePin(String target, String sha256) {
        if (target == null || target.isEmpty() || sha256 == null || sha256.isEmpty()) return;
        prefs.edit().putString("cert_pin:" + target, sha256).apply();
    }

    public void clearPin() {
        String key = pinKey(base);
        if (key != null) prefs.edit().remove(key).apply();
    }

    private static SSLSocketFactory pinnedFactory(final String pin) throws Exception {
        synchronized (Api.class) {
            if (pin.equals(cachedPin) && cachedFactory != null) return cachedFactory;
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[] { new X509TrustManager() {
                @Override
                public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                    throw new CertificateException("不校验客户端证书");
                }

                @Override
                public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                    if (chain == null || chain.length == 0) throw new CertificateException("服务器没有提供证书");
                    String actual;
                    try {
                        actual = sha256(chain[0].getEncoded());
                    } catch (Exception error) {
                        throw new CertificateException("证书读取失败");
                    }
                    if (!actual.equalsIgnoreCase(pin)) throw new CertificateException("PI_CERT_CHANGED");
                }

                @Override
                public X509Certificate[] getAcceptedIssuers() {
                    return new X509Certificate[0];
                }
            } }, new SecureRandom());
            cachedPin = pin;
            cachedFactory = context.getSocketFactory();
            return cachedFactory;
        }
    }

    /**
     * 打开一个连接。固定过证书的地址只认那一张证书（相当于把证书钉死），
     * 没固定过的地址仍然走系统默认的严格校验。
     */
    private HttpURLConnection open(String target) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(target).openConnection();
        if (!(conn instanceof HttpsURLConnection)) return conn;
        // 只对同一台服务器用固定证书；图片等绝对地址落在别的域名时不套用
        String pin = pinnedFor(target);
        if (pin == null) return conn;
        // 指纹已钉死，主机名不必再比；证书一旦变化，上面的 TrustManager 会拒掉
        HttpsURLConnection https = (HttpsURLConnection) conn;
        https.setSSLSocketFactory(pinnedFactory(pin));
        https.setHostnameVerifier(new javax.net.ssl.HostnameVerifier() {
            @Override
            public boolean verify(String host, javax.net.ssl.SSLSession session) {
                return true;
            }
        });
        return conn;
    }

    private static String sha256(byte[] data) throws Exception {
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder out = new StringBuilder(hash.length * 2);
        for (byte value : hash) out.append(String.format(Locale.ROOT, "%02x", value));
        return out.toString();
    }

    /**
     * 只做一次 TLS 握手把证书读出来，不发送任何凭据，也不使用固定过的信任。
     * 用于在严格校验失败后告诉用户「这张证书到底签给了谁」。
     */
    public CertInfo inspectCert() throws Exception {
        URL url = new URL(base);
        if (!"https".equalsIgnoreCase(url.getProtocol())) throw new Exception("不是 https 地址");
        String host = url.getHost();
        int port = url.getPort() > 0 ? url.getPort() : url.getDefaultPort();

        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[] { new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) { }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) { }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        } }, new SecureRandom());

        SSLSocket socket = (SSLSocket) context.getSocketFactory().createSocket();
        try {
            socket.connect(new InetSocketAddress(host, port), 8000);
            socket.setSoTimeout(8000);
            try {
                SSLParameters params = socket.getSSLParameters();
                params.setServerNames(Collections.singletonList(new SNIHostName(host)));
                socket.setSSLParameters(params);
            } catch (Exception ignored) {
                // IP 地址没有 SNI，或者系统太老
            }
            socket.startHandshake();
            java.security.cert.Certificate[] chain = socket.getSession().getPeerCertificates();
            if (chain == null || chain.length == 0 || !(chain[0] instanceof X509Certificate)) {
                throw new Exception("服务器没有提供证书");
            }
            X509Certificate leaf = (X509Certificate) chain[0];
            CertInfo info = new CertInfo();
            info.target = hostPort(base);
            info.subject = commonName(leaf.getSubjectX500Principal().getName());
            info.notAfter = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(leaf.getNotAfter());
            info.sha256 = sha256(leaf.getEncoded());
            info.alternative = sanSummary(leaf);
            return info;
        } finally {
            try {
                socket.close();
            } catch (Exception ignored) {
                // 关不掉也无所谓
            }
        }
    }

    private static String commonName(String dn) {
        if (dn == null) return "";
        for (String part : dn.split(",")) {
            String piece = part.trim();
            if (piece.startsWith("CN=")) return piece.substring(3);
        }
        return dn;
    }

    private static String sanSummary(X509Certificate cert) {
        try {
            java.util.Collection<List<?>> names = cert.getSubjectAlternativeNames();
            if (names == null) return "";
            List<String> dns = new ArrayList<>();
            for (List<?> entry : names) {
                if (entry == null || entry.size() < 2) continue;
                if (!(entry.get(0) instanceof Integer) || ((Integer) entry.get(0)) != 2) continue;
                if (entry.get(1) != null) dns.add(String.valueOf(entry.get(1)));
            }
            StringBuilder out = new StringBuilder();
            for (String name : dns) {
                if (out.length() > 0) out.append(", ");
                out.append(name);
            }
            return out.toString();
        } catch (Exception error) {
            return "";
        }
    }

    /** 把网络异常翻译成能看懂的话；证书类异常带上实物信息。 */
    private Failure translate(Exception error) {
        String message = error.getMessage() == null ? "" : error.getMessage();
        String lower = message.toLowerCase(Locale.ROOT);
        boolean cert = error instanceof CertificateException
                || error instanceof javax.net.ssl.SSLPeerUnverifiedException
                || error instanceof javax.net.ssl.SSLHandshakeException
                || lower.contains("certificate") || lower.contains("cert") || lower.contains("trust anchor");
        if (!cert) return new Failure(0, friendly(error));
        boolean changed = pinnedFor(base) != null;
        // 握手偶尔会被网络抖动打断，再试一次；两次都读不出来才认定「拿不到证书」
        Exception last = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                CertInfo info = inspectCert();
                String text = changed
                        ? "服务器换了一张证书（现在签发给 " + info.issuedTo() + "）"
                        : "服务器证书校验没通过";
                return new CertFailure(text, info, changed);
            } catch (Exception second) {
                last = second;
            }
        }
        String reason = last == null ? "" : last.getClass().getSimpleName()
                + (last.getMessage() == null || last.getMessage().isEmpty() ? "" : "：" + last.getMessage());
        return new CertUnknown("拿不到这台服务器的证书", reason);
    }

    // ---- 请求 ----

    private String exec(String method, String path, String body, int readTimeout) throws Failure {
        HttpURLConnection conn = null;
        try {
            conn = open(base + path);
            conn.setRequestMethod(method);
            conn.setConnectTimeout(CONNECT_TIMEOUT);
            conn.setReadTimeout(readTimeout);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "PiStudio/" + APP_VERSION + " (Android " + Build.VERSION.RELEASE + ")");
            // ngrok 免费域名会拦非浏览器请求，带上这个头直接放行
            conn.setRequestProperty("ngrok-skip-browser-warning", "1");
            conn.setRequestProperty("x-device-name", URLEncoder.encode(deviceName, "UTF-8"));
            if (!token.isEmpty()) conn.setRequestProperty("Cookie", "pi_remote=" + token);
            if (body != null) {
                byte[] bytes = body.getBytes("UTF-8");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                OutputStream out = conn.getOutputStream();
                out.write(bytes);
                out.flush();
                out.close();
            }
            int status = conn.getResponseCode();
            captureCookie(conn);
            String payload = readAll(status >= 400 ? conn.getErrorStream() : conn.getInputStream());
            if (status >= 400) throw new Failure(status, messageOf(payload, status));
            return payload;
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw translate(error);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void captureCookie(HttpURLConnection conn) {
        for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
            String key = entry.getKey();
            if (key == null || !key.equalsIgnoreCase("Set-Cookie") || entry.getValue() == null) continue;
            for (String raw : entry.getValue()) {
                if (raw == null) continue;
                int at = raw.indexOf("pi_remote=");
                if (at < 0) continue;
                String rest = raw.substring(at + "pi_remote=".length());
                int end = rest.indexOf(';');
                String value = end >= 0 ? rest.substring(0, end) : rest;
                if (!value.isEmpty()) {
                    saveToken(value);
                    return;
                }
            }
        }
    }

    private static String messageOf(String payload, int status) {
        try {
            String text = new JSONObject(payload == null ? "{}" : payload).optString("error", "");
            if (!text.isEmpty()) return text;
        } catch (Exception ignored) {
            // 不是 JSON 就按状态码说话
        }
        if (status == 401) return "设备未配对或已被移除";
        if (status == 429) return "操作太频繁，请稍后再试";
        return "请求失败（" + status + "）";
    }

    private static String friendly(Exception error) {
        if (error instanceof UnknownHostException) return "找不到这台电脑的地址，检查是否拼错";
        if (error instanceof ConnectException) return "连不上这台电脑，确认 Pi Studio 正在运行且地址可访问";
        if (error instanceof SocketTimeoutException) return "连接超时，网络可能不通";
        String message = error.getMessage() == null ? "" : error.getMessage();
        if (message.contains("CERT") || message.contains("certificate") || message.contains("Cert")) {
            return "证书校验没通过，请核对地址是否正确";
        }
        return "网络请求失败：" + (message.isEmpty() ? error.getClass().getSimpleName() : message);
    }

    private static String readAll(InputStream stream) throws Exception {
        if (stream == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = stream.read(buffer)) >= 0) out.write(buffer, 0, count);
        stream.close();
        return new String(out.toByteArray(), "UTF-8");
    }

    // ---- 接口 ----

    public JSONObject pair(String code) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("code", code);
            body.put("name", deviceName);
            body.put("clientId", clientId);
            String payload = exec("POST", "/api/pair", body.toString(), 25_000);
            if (token.isEmpty()) throw new Failure(0, "配对成功但没拿到凭据，请重试");
            return new JSONObject(payload);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "配对失败：" + error.getMessage());
        }
    }

    public JSONObject state() throws Failure {
        return parse(exec("GET", "/api/state", null, READ_TIMEOUT));
    }

    public JSONObject library() throws Failure {
        return parse(exec("GET", "/api/library", null, READ_TIMEOUT));
    }

    public JSONObject messages(String paneId) throws Failure {
        return parse(exec("GET", "/api/messages?paneId=" + enc(paneId), null, READ_TIMEOUT));
    }

    public JSONObject live(String paneId) throws Failure {
        return parse(exec("GET", "/api/live?paneId=" + enc(paneId), null, 15_000));
    }

    /** 检查更新：带上本机 versionCode，服务端据此算出 hasUpdate */
    public JSONObject update(int versionCode) throws Failure {
        return parse(exec("GET", "/api/update?code=" + versionCode, null, READ_TIMEOUT));
    }

    // ---- 管理面（第一批）----

    public JSONObject usage(int days) throws Failure {
        return parse(exec("GET", "/api/usage?days=" + days, null, READ_TIMEOUT));
    }

    public JSONObject models() throws Failure {
        return parse(exec("GET", "/api/models", null, 20_000));
    }

    public JSONObject capabilities(String projectPath) throws Failure {
        String query = projectPath == null || projectPath.isEmpty() ? "" : "?projectPath=" + enc(projectPath);
        return parse(exec("GET", "/api/capabilities" + query, null, 20_000));
    }

    public JSONObject settings() throws Failure {
        return parse(exec("GET", "/api/settings", null, READ_TIMEOUT));
    }

    public JSONObject updateSettings(JSONObject patch) throws Failure {
        return post("/api/settings", patch, READ_TIMEOUT);
    }

    /** 改名：带上 paneId 时由 pi 写入 session_info，避免和它同时写同一个会话文件 */
    public void renameSession(String file, String paneId, String name) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("file", file);
            body.put("name", name);
            if (paneId != null && !paneId.isEmpty()) body.put("paneId", paneId);
            exec("POST", "/api/session/rename", body.toString(), 20_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "改名失败：" + error.getMessage());
        }
    }

    public void deleteSession(String file) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("file", file);
            exec("POST", "/api/session/delete", body.toString(), 20_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "删除失败：" + error.getMessage());
        }
    }

    /** 让电脑关掉一个打开中的对话：只关窗口，会话记录还在 */
    public void closePane(String paneId) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("paneId", paneId);
            exec("POST", "/api/pane/close", body.toString(), 20_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "关闭失败：" + error.getMessage());
        }
    }

    public JSONObject forkSession(String file, String role, long timestamp, String text) throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("file", file);
            body.put("role", role);
            body.put("timestamp", timestamp);
            if (text != null && !text.isEmpty()) body.put("text", text);
        } catch (Exception error) {
            throw new Failure(0, "分叉参数错误");
        }
        return post("/api/session/fork", body, 30_000);
    }

    // ---- 项目：手机自己绑定磁盘文件夹 ----

    public Data.DirListing listDirs(String path) throws Failure {
        String query = path == null || path.isEmpty() ? "" : "?path=" + enc(path);
        return Data.dirListing(parse(exec("GET", "/api/dirs" + query, null, 20_000)));
    }

    public Data.DirListing makeDir(String dir, String name) throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("path", dir);
            body.put("name", name);
        } catch (Exception error) {
            throw new Failure(0, "新建文件夹参数错误");
        }
        return Data.dirListing(post("/api/dir/mkdir", body, 20_000));
    }

    /** 把一个已存在的磁盘文件夹登记成电脑上的项目 */
    public Data.Project createProject(String path, String name) throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("path", path);
            if (name != null && !name.isEmpty()) body.put("name", name);
        } catch (Exception error) {
            throw new Failure(0, "绑定项目参数错误");
        }
        JSONObject result = post("/api/project/create", body, 30_000);
        Data.Project project = new Data.Project();
        if (result != null) {
            project.id = result.optString("id", "");
            project.name = result.optString("name", "");
            project.path = result.optString("path", path);
            project.archived = result.optBoolean("archived", false);
        }
        if (project.id.isEmpty()) throw new Failure(0, "电脑端没有返回项目");
        return project;
    }

    // ---- 第二批：项目面（文件） ----

    public Data.FileList listFiles(String path) throws Failure {
        String query = path == null || path.isEmpty() ? "" : "?path=" + enc(path);
        return Data.fileList(parse(exec("GET", "/api/files" + query, null, 20_000)));
    }

    public Data.FileContent readFile(String path) throws Failure {
        return Data.fileContent(parse(exec("GET", "/api/file?path=" + enc(path), null, 40_000)));
    }

    public Data.FileContent writeFile(String path, String content) throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("path", path);
            body.put("content", content == null ? "" : content);
        } catch (Exception error) {
            throw new Failure(0, "写入参数错误");
        }
        return Data.fileContent(post("/api/file", body, 40_000));
    }

    public void makeDirectory(String path) throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("path", path);
        } catch (Exception error) {
            throw new Failure(0, "新建目录参数错误");
        }
        post("/api/file/mkdir", body, 20_000);
    }

    public Data.FileList renameEntry(String path, String name) throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("path", path);
            body.put("name", name);
        } catch (Exception error) {
            throw new Failure(0, "重命名参数错误");
        }
        return Data.fileList(post("/api/file/rename", body, 25_000));
    }

    public void deleteEntry(String path) throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("path", path);
        } catch (Exception error) {
            throw new Failure(0, "删除参数错误");
        }
        post("/api/file/delete", body, 25_000);
    }

    /** 上传：body 就是文件字节，名字和目录走查询参数 */
    public void upload(String dir, String name, byte[] data) throws Failure {
        execRaw("POST", "/api/file/upload?dir=" + enc(dir) + "&name=" + enc(name), data, 120_000);
    }

    public String downloadUrl(String path) {
        return base + "/api/file/download?path=" + enc(path);
    }

    /** 和 exec 一样的鉴权与错误处理，只是 body 换成原始字节 */
    private String execRaw(String method, String path, byte[] body, int readTimeout) throws Failure {
        HttpURLConnection conn = null;
        try {
            conn = open(base + path);
            conn.setRequestMethod(method);
            conn.setConnectTimeout(CONNECT_TIMEOUT);
            conn.setReadTimeout(readTimeout);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "PiStudio/" + APP_VERSION + " (Android " + Build.VERSION.RELEASE + ")");
            conn.setRequestProperty("ngrok-skip-browser-warning", "1");
            conn.setRequestProperty("x-device-name", URLEncoder.encode(deviceName, "UTF-8"));
            if (!token.isEmpty()) conn.setRequestProperty("Cookie", "pi_remote=" + token);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/octet-stream");
            conn.setFixedLengthStreamingMode(body.length);
            OutputStream out = conn.getOutputStream();
            out.write(body);
            out.flush();
            out.close();
            int status = conn.getResponseCode();
            captureCookie(conn);
            String payload = readAll(status >= 400 ? conn.getErrorStream() : conn.getInputStream());
            if (status >= 400) throw new Failure(status, messageOf(payload, status));
            return payload;
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "上传失败：" + (error.getMessage() == null ? "未知错误" : error.getMessage()));
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public void selectModel(String paneId, String key) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("paneId", paneId);
            body.put("model", key);
            exec("POST", "/api/pane-model", body.toString(), 25_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "切换模型失败：" + error.getMessage());
        }
    }

    public void selectThinking(String paneId, String level) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("paneId", paneId);
            body.put("thinking", level);
            exec("POST", "/api/pane-model", body.toString(), 20_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "切换思考等级失败：" + error.getMessage());
        }
    }

    public JSONObject setCapability(String kind, String id, String scope, boolean enabled, String projectPath)
            throws Failure {
        JSONObject body = new JSONObject();
        try {
            body.put("kind", kind);
            body.put("id", id);
            body.put("scope", scope);
            body.put("enabled", enabled);
            body.put("projectPath", projectPath == null ? "" : projectPath);
        } catch (Exception error) {
            throw new Failure(0, "开关参数错误");
        }
        return post("/api/capability", body, 25_000);
    }

    private JSONObject post(String path, JSONObject body, int timeout) throws Failure {
        try {
            return parse(exec("POST", path, body == null ? "{}" : body.toString(), timeout));
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "操作失败：" + error.getMessage());
        }
    }

    /** 终端状态：带 since 就只要增量，不带就取最近一段完整输出 */
    public Data.TermState terminal(Integer since) throws Failure {
        String path = since == null ? "/api/terminal" : "/api/terminal?since=" + since;
        return Data.termState(parse(exec("GET", path, null, 20_000)));
    }

    public Data.TermState terminalRun(String line) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("line", line);
            return Data.termState(parse(exec("POST", "/api/terminal/run", body.toString(), 25_000)));
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "发送命令失败：" + error.getMessage());
        }
    }

    public Data.TermState terminalStop() throws Failure {
        return Data.termState(parse(exec("POST", "/api/terminal/stop", "{}", 20_000)));
    }

    public void terminalClear() throws Failure {
        exec("POST", "/api/terminal/clear", "{}", 15_000);
    }

    public String open(String file, String cwd, String title) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("file", file);
            body.put("cwd", cwd);
            if (title != null && !title.isEmpty()) body.put("title", title);
            JSONObject result = parse(exec("POST", "/api/open", body.toString(), 90_000));
            String paneId = result.optString("paneId", "");
            if (paneId.isEmpty()) throw new Failure(0, "电脑端没有返回对话");
            return paneId;
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "打开会话失败：" + error.getMessage());
        }
    }

    public String newSession(String projectId) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("projectId", projectId);
            JSONObject result = parse(exec("POST", "/api/new", body.toString(), 90_000));
            String paneId = result.optString("paneId", "");
            if (paneId.isEmpty()) throw new Failure(0, "电脑端没有返回对话");
            return paneId;
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "新建对话失败：" + error.getMessage());
        }
    }

    public void prompt(String paneId, String text, JSONArray images) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("paneId", paneId);
            body.put("text", text == null ? "" : text);
            if (images != null && images.length() > 0) body.put("images", images);
            exec("POST", "/api/prompt", body.toString(), 120_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "发送失败：" + error.getMessage());
        }
    }

    public void abort(String paneId) throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("paneId", paneId);
            exec("POST", "/api/abort", body.toString(), 20_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "中止失败：" + error.getMessage());
        }
    }

    public void respond(String paneId, String id, Boolean confirmed, Boolean cancelled, String value)
            throws Failure {
        try {
            JSONObject body = new JSONObject();
            body.put("paneId", paneId);
            body.put("id", id);
            if (confirmed != null) body.put("confirmed", confirmed);
            if (cancelled != null) body.put("cancelled", cancelled);
            if (value != null) body.put("value", value);
            exec("POST", "/api/ui", body.toString(), 20_000);
        } catch (Failure failure) {
            throw failure;
        } catch (Exception error) {
            throw new Failure(0, "提交失败：" + error.getMessage());
        }
    }

    public void leave() {
        try {
            JSONObject body = new JSONObject();
            body.put("paneId", "");
            exec("POST", "/api/leave", body.toString(), 6_000);
        } catch (Exception ignored) {
            // 只是尽力通知电脑端挂断，失败不影响本地清除
        }
    }

    /** 事件流：调用方负责读取并关闭。 */
    public HttpURLConnection openEvents() throws Exception {
        HttpURLConnection conn = open(base + "/api/events");
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(CONNECT_TIMEOUT);
        // 服务端每 15 秒 ping 一次，读超时留出三倍余量
        conn.setReadTimeout(45_000);
        conn.setRequestProperty("Accept", "text/event-stream");
        conn.setRequestProperty("Cache-Control", "no-cache");
        conn.setRequestProperty("User-Agent", "PiStudio/" + APP_VERSION + " (Android " + Build.VERSION.RELEASE + ")");
        conn.setRequestProperty("ngrok-skip-browser-warning", "1");
        conn.setRequestProperty("x-device-name", URLEncoder.encode(deviceName, "UTF-8"));
        conn.setRequestProperty("Cookie", "pi_remote=" + token);
        conn.connect();
        return conn;
    }

    /** 取图片等二进制内容，path 可以是 /api/image/xxx 或完整 URL。 */
    public byte[] fetch(String path, int limit) throws Exception {
        String target = path.startsWith("http://") || path.startsWith("https://") ? path : base + path;
        HttpURLConnection conn = open(target);
        try {
            conn.setConnectTimeout(CONNECT_TIMEOUT);
            conn.setReadTimeout(READ_TIMEOUT);
            conn.setRequestProperty("ngrok-skip-browser-warning", "1");
            conn.setRequestProperty("x-device-name", URLEncoder.encode(deviceName, "UTF-8"));
            if (!token.isEmpty()) conn.setRequestProperty("Cookie", "pi_remote=" + token);
            int status = conn.getResponseCode();
            if (status != 200) throw new Failure(status, "图片读取失败（" + status + "）");
            InputStream stream = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int count;
            int total = 0;
            while ((count = stream.read(buffer)) >= 0) {
                total += count;
                if (total > limit) throw new Failure(0, "图片太大");
                out.write(buffer, 0, count);
            }
            stream.close();
            return out.toByteArray();
        } finally {
            conn.disconnect();
        }
    }

    private static JSONObject parse(String payload) throws Failure {
        try {
            return new JSONObject(payload == null || payload.isEmpty() ? "{}" : payload);
        } catch (Exception error) {
            throw new Failure(0, "电脑端返回了无法识别的内容");
        }
    }

    private static String enc(String value) {
        try {
            return URLEncoder.encode(value == null ? "" : value, "UTF-8");
        } catch (Exception error) {
            return "";
        }
    }

    /** 生成一次请求的时间戳，调试与节流用得上 */
    public static long now() {
        return SystemClock.elapsedRealtime();
    }
}
