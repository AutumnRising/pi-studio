package dev.pistudio.remote.net

import android.util.Base64
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

class ApiError(val code: Int, message: String) : Exception(message)

/** 自签 / 域名不匹配的证书：让界面摆出证书信息，用户确认后固定下来 */
class CertPinNeeded(
    val hostPort: String,
    val subject: String,
    val sans: String,
    val validUntil: String,
    val fingerprint: String,
    /** true = 链本身可信、只是名字对不上（免费隧道节点一张证书给多个用户共用） */
    val mismatch: Boolean
) : Exception("服务器证书没有被信任")

/** 两次握手都拿不到证书（常见于把 https 地址填在只有明文的 TCP 隧道上） */
class CertUnknown(val hostPort: String, val reason: String) : Exception("证书校验没通过：$reason")

/** 证书固定：先按系统信任链校验，失败时只认这台主机上用户确认过的那张指纹 */
class PinTrustManager(private val prefs: Prefs) : X509TrustManager {

    companion object {
        /** 握手发生在发起请求的那条线程上，用 ThreadLocal 把 host:port 带进 TrustManager */
        val current = ThreadLocal<String?>()

        /**
         * 这台主机握手时看到的证书。
         * 域名对不上时，异常是 OkHttp 在**我们返回之后**才抛的，那时拿不到证书链，
         * 所以握手时先留一份，翻译异常才能把指纹摆给用户确认。
         */
        val lastSeen = java.util.concurrent.ConcurrentHashMap<String, X509Certificate>()

        fun fingerprintOf(cert: X509Certificate): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(cert.encoded)
            return digest.joinToString("") { "%02x".format(it) }
        }

        private fun systemDelegate(): X509TrustManager {
            val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
            factory.init(null as java.security.KeyStore?)
            return factory.trustManagers.first { it is X509TrustManager } as X509TrustManager
        }

        /** 下面三个是把证书讲成人话，弹窗与异常翻译都要用 */
        fun commonName(cert: X509Certificate): String {
            val dn = cert.subjectX500Principal.name
            return Regex("CN=([^,]+)").find(dn)?.groupValues?.get(1) ?: dn
        }

        fun names(cert: X509Certificate): String = try {
            cert.subjectAlternativeNames
                ?.mapNotNull { if (it[0] as? Int == 2) it[1] as? String else null }
                ?.take(3)?.joinToString(" 等 ") ?: ""
        } catch (_: Exception) {
            ""
        }

        fun validUntil(cert: X509Certificate): String =
            SimpleDateFormat("yyyy-MM-dd", Locale.US).format(cert.notAfter)
    }

    private val delegate = systemDelegate()

    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) =
        delegate.checkClientTrusted(chain, authType)

    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val hostPort = current.get()
        val leaf = chain.firstOrNull()
        if (hostPort != null && leaf != null) lastSeen[hostPort] = leaf
        // 用户确认过的指纹优先，链和域名都不再管。
        // 必须判在 delegate 之前：免费节点的证书是公网 CA 签的、只是名字对不上，
        // 先走 delegate 会被域名校验拒掉，固定就等于白做。
        // 比对的是**集合**（见 Prefs.pins：同一个地址可能记住多张，因为会落到不同节点）。
        if (hostPort != null && leaf != null && prefs.pins(hostPort).contains(fingerprintOf(leaf))) return
        try {
            delegate.checkServerTrusted(chain, authType)
            return
        } catch (e: CertificateException) {
            if (hostPort == null || leaf == null) {
                // 不要把 JDK 的英文原文当说明：这里能给的就是「没拿到可用证书」
                throw CertUnknown(hostPort ?: "未知地址", "握手没有返回可用的证书")
            }
            throw CertPinNeeded(
                hostPort, commonName(leaf), names(leaf), validUntil(leaf), fingerprintOf(leaf),
                mismatch = prefs.hasPinned(hostPort)
            )
        }
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = delegate.acceptedIssuers
}

/**
 * 遥控服务的唯一出口。
 * 约定：只走白名单接口；cookie 手工按主机存（服务端是 HttpOnly，OkHttp 的 CookieJar 校验
 * 对 token 字符太挑，容易整条丢掉）；401 一律当「设备被移除」处理。
 */
class Api(val prefs: Prefs) {

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private val trustManager = PinTrustManager(prefs)

    private val baseClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .sslSocketFactory(sslContext().socketFactory, trustManager)
            // 域名校验：固定过这台主机就只按指纹放行，否则走系统默认。
            // 免费隧道节点的证书常常是别人域名的（一张证书多用户共用），
            // 用户确认过一次之后不该再被域名卡住；没确认过的一律按系统规则拒。
            .hostnameVerifier { hostname, session ->
                val port = session.peerPort
                val hostPort = if (port == 443 || port == 80) session.peerHost else "${session.peerHost}:$port"
                // **这里也要用集合**。上一版把存储改成了多张，却只改了 `checkServerTrusted`，
                // 这里还在拿 `pin()`（只能给一张）去比：于是用户点了「信任这张证书」，
                // 写进去的是第二张，这里还是拿第一张去对 → 弹窗关掉不到一秒又弹，无限循环（2026-12-11 真机）。
                val pins = prefs.pins(hostPort)
                if (pins.isEmpty()) {
                    javax.net.ssl.HttpsURLConnection.getDefaultHostnameVerifier().verify(hostname, session)
                } else {
                    val leaf = session.peerCertificates.firstOrNull() as? X509Certificate
                    // 固定的那几张直接放行；没固定的（例如地址换成了正规模域名）还是走系统规则
                    (leaf != null && PinTrustManager.fingerprintOf(leaf) in pins) ||
                        javax.net.ssl.HttpsURLConnection.getDefaultHostnameVerifier().verify(hostname, session)
                }
            }
            .addInterceptor { chain ->
                val request = chain.request()
                val url = request.url
                val standard = (url.scheme == "https" && url.port == 443) ||
                    (url.scheme == "http" && url.port == 80)
                PinTrustManager.current.set(if (standard) url.host else "${url.host}:${url.port}")
                val builder = request.newBuilder()
                    .header("accept", "application/json")
                    .header("x-device-name", prefs.deviceName)
                val cookie = prefs.cookies(url.host)
                if (cookie.isNotEmpty()) builder.header("cookie", cookie)
                // 免费 ngrok 会给无 cookie 的浏览器请求插一层提示页
                if (url.host.endsWith("ngrok-free.app") || url.host.endsWith("ngrok.io")) {
                    builder.header("ngrok-skip-browser-warning", "1")
                }
                chain.proceed(builder.build()).also { captureCookies(it) }
            }
            .build()
    }

    /**
     * SSE 单独一个客户端。读超时不能设 0：服务端心跳 15 秒一次，45 秒没动静就是这条流已经死了
     * （手机后台被冻、WiFi 切 4G 之后 socket 多半是半开的，永远不会报错也永远收不到）。
     * 不设超时的话事件协程就卡在那里，整个会话再也不会重连——「回前台后新消息不出现」就是这么来的。
     */
    private val streamClient: OkHttpClient by lazy {
        baseClient.newBuilder()
            .readTimeout(45, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
            .build()
    }

    /** 网络切换后池里的连接基本是半开的，重试前先丢掉，否则每个请求都要先等满超时 */
    /**
     * 关连接必须离主线程。2026-12-12 20:58 实测：**点「我的」页顶部状态行（小绿点）必崩**——
     * `retrySync()` 从点击（主线程）里调到这里，`evictAll()` 去 `close()` 一个活着的 TLS socket，
     * Conscrypt 在 `drainOutgoingQueue → writeInternal` 上撞了 StrictMode → `NetworkOnMainThreadException`。
     * 它只在**真的关得到一条连接**时才报，所以这个入口从写下那天起就是坏的，而它平时“看起来能用”。
     * 不改成 suspend：那要动三个调用点（其中两个在生命周期回调里），反而把顺序（先拆流、后清池）改风险了；
     * 放在一个常驻后台线程里执行，语义不变、也不会再有人忘了开协程。
     */
    private val closeExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread(r, "pi-close").apply { isDaemon = true }
    }

    fun evictConnections() {
        val pool = baseClient.connectionPool
        closeExecutor.execute { runCatching { pool.evictAll() } }
    }

    private fun sslContext(): SSLContext {
        val context = SSLContext.getInstance("TLS")
        context.init(null, arrayOf(trustManager), SecureRandom())
        return context
    }

    /** 给 Coil 用：图片也要带 cookie 与证书指纹，必须共用这个客户端 */
    fun imageClient(): OkHttpClient = baseClient

    fun absolute(pathOrUrl: String): String {
        if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) return pathOrUrl
        val base = prefs.baseUrl
        // 地址为空就**别发**：以前是把 "/api/update" 这种裸路径原样交给 OkHttp，
        // 它抛的「Expected URL scheme 'http' or 'https' …」会被 toast 原样甩给用户看（2026-12-11 真机截图就是这句英文）。
        // 这件事我们自己在门口判掉就行，而且要说人话。
        if (base.isBlank()) throw ApiError(0, "还没填电脑的地址：在「连接你的电脑」里把电脑上「设置 → 手机接入」那串原样填进来")
        return base + (if (pathOrUrl.startsWith("/")) pathOrUrl else "/$pathOrUrl")
    }

    private fun captureCookies(response: Response) {
        val host = response.request.url.host
        val sets = response.headers("set-cookie")
        if (sets.isEmpty()) return
        val merged = LinkedHashMap<String, String>()
        prefs.cookies(host).split(";").forEach {
            val pair = it.trim()
            val eq = pair.indexOf('=')
            if (eq > 0) merged[pair.substring(0, eq)] = pair.substring(eq + 1)
        }
        for (raw in sets) {
            val pair = raw.substringBefore(';').trim()
            val eq = pair.indexOf('=')
            if (eq <= 0) continue
            val name = pair.substring(0, eq)
            val value = pair.substring(eq + 1)
            if (value.isBlank() || raw.contains("Max-Age=0", true)) merged.remove(name)
            else merged[name] = value
        }
        prefs.saveCookies(host, merged.entries.joinToString("; ") { "${it.key}=${it.value}" })
    }

    /** 配对用的 token：cookie 里那条 pi_remote，同时以 Bearer 再发一次，抗中间层剥 cookie */
    private fun token(): String =
        prefs.cookies(prefs.baseUrl.substringAfter("://").substringBefore("/").substringBefore(":"))
            .split(";")
            .map { it.trim() }
            .firstOrNull { it.startsWith("pi_remote=") }
            ?.substringAfter('=')
            .orEmpty()

    private fun run(request: Request): Pair<Int, String> {
        try {
            baseClient.newCall(request).execute().use { response ->
                val body = response.body?.string() ?: ""
                return response.code to body
            }
        } catch (e: Exception) {
            throw translate(e)
        }
    }

    private fun translate(e: Throwable): Throwable {
        var cause: Throwable? = e
        while (cause != null) {
            if (cause is CertPinNeeded || cause is CertUnknown) return cause
            cause = cause.cause
        }
        if (e is SSLException) {
            val hostPort = PinTrustManager.current.get() ?: "服务器"
            // 链可信、域名对不上：摆出指纹让用户确认，等价于浏览器那条「继续访问」
            val seen = PinTrustManager.lastSeen[hostPort]
            // **只要能拿到呈现的证书就一律给「信任这张」的出口**。
            // 旧写法多了个条件「只有从没固定过才给」（`prefs.pins(...)` 为空才给），于是
            // 「以前固定过 A、这次落到另一台节点给了 B」被降级成 CertUnknown，
            // 界面只剩「改用 http」和「稍后」两条死路（2026-12-11 真机：同一个地址两张共享证书）。
            // mismatch = 你之前固定过别的证书，让弹窗能把话说对。
            if (seen != null) {
                return CertPinNeeded(
                    hostPort,
                    PinTrustManager.commonName(seen),
                    PinTrustManager.names(seen),
                    PinTrustManager.validUntil(seen),
                    PinTrustManager.fingerprintOf(seen),
                    mismatch = prefs.hasPinned(hostPort)
                )
            }
            // 真的连证书都没拿到（常见于对方其实是 TCP 明文的免费隧道）才走下面那条
            // 真的连证书都没拿到（常见于对方其实是 TCP 明文的免费隧道）才走下面那条
            return CertUnknown(hostPort, "TLS 握手没拿到证书（对方可能只提供明文 http）")
        }
        val message = e.message ?: e.javaClass.simpleName
        val host = PinTrustManager.current.get() ?: ""
        return when {
            message.contains("ECONNREFUSED", true) || message.contains("Failed to connect", true) ->
                ApiError(0, "连不上 $host：电脑上的服务或隧道可能没起来")
            message.contains("timeout", true) || message.contains("timed out", true) ->
                ApiError(0, "连接超时：网络或隧道太慢")
            message.contains("Unable to resolve host", true) ->
                ApiError(0, "域名解析失败：地址可能填错了")
            message.contains("Canceled", true) -> ApiError(0, "已取消")
            else -> ApiError(0, message)
        }
    }

    private fun request(method: String, path: String, body: okhttp3.RequestBody?): Request {
        val builder = Request.Builder().url(absolute(path))
        val auth = token()
        if (auth.isNotEmpty()) builder.header("authorization", "Bearer $auth")
        builder.method(method, body)
        return builder.build()
    }

    private fun decode(code: Int, text: String): JSONObject {
        val json = try {
            if (text.isBlank()) JSONObject() else JSONObject(text)
        } catch (_: Exception) {
            JSONObject()
        }
        if (code in 200..299) return json
        // 电脑上的 Pi Studio 一定回 JSON `{error}`。没有 error 字段就不是它在说话，
        // 而是中间的隧道节点——只写「服务返回 501」用户会去翻电脑，其实电脑根本没收到请求。
        val ours = json.optString("error")
        val message = when {
            ours.isNotBlank() -> ours
            code in 500..599 ->
                "隧道节点返回 $code，电脑上的 Pi Studio 没收到这个请求。" +
                    "地址要照电脑上「设置 → 手机接入」显示的原样填（形如 http://一串前缀.节点域名:端口，只填节点域名不行），并确认隧道正在运行。"
            code == 404 -> "404：地址指向的不是电脑上的 Pi Studio，或电脑端版本太旧（旧版没有这个接口）。"
            else -> "服务返回 $code"
        }
        throw ApiError(code, message)
    }

    // —— 请求基元 ——

    suspend fun get(path: String): JSONObject {
        val (code, text) = run(request("GET", path, null))
        return decode(code, text)
    }

    suspend fun post(path: String, body: JSONObject): JSONObject {
        val (code, text) = run(request("POST", path, body.toString().toRequestBody(jsonMedia)))
        return decode(code, text)
    }

    suspend fun postEmpty(path: String): JSONObject {
        val (code, text) = run(request("POST", path, "".toRequestBody(jsonMedia)))
        return decode(code, text)
    }

    suspend fun postRaw(path: String, bytes: ByteArray): JSONObject {
        val (code, text) = run(request("POST", path, bytes.toRequestBody("application/octet-stream".toMediaType())))
        return decode(code, text)
    }

    suspend fun bytes(path: String): ByteArray {
        try {
            baseClient.newCall(request("GET", path, null)).execute().use { response ->
                if (!response.isSuccessful) throw ApiError(response.code, "下载失败 ${response.code}")
                return response.body?.bytes() ?: ByteArray(0)
            }
        } catch (e: Exception) {
            throw translate(e)
        }
    }

    // —— 配对与状态 ——

    suspend fun pair(code: String): DeviceInfo {
        val body = JSONObject()
            .put("code", code)
            .put("name", prefs.deviceName)
            .put("clientId", prefs.clientId)
        val (status, text) = run(request("POST", "/api/pair", body.toString().toRequestBody(jsonMedia)))
        val json = decode(status, text)
        val device = json.optJSONObject("device") ?: JSONObject()
        return DeviceInfo(device.optString("id"), device.optString("name"))
    }

    suspend fun state(): ServerState {
        val json = get("/api/state")
        val device = json.optJSONObject("device") ?: JSONObject()
        return ServerState(
            device = DeviceInfo(device.optString("id"), device.optString("name")),
            panes = json.optJSONArray("panes").toList { PaneInfo.from(it) },
            permissions = Permissions.from(json.optJSONObject("permissions"))
        )
    }

    suspend fun leave() = postEmpty("/api/leave")

    suspend fun update(versionCode: Int): UpdateInfo {
        val json = get("/api/update?code=$versionCode")
        val app = json.optJSONObject("app") ?: JSONObject()
        return UpdateInfo(
            desktop = json.optString("desktop"),
            apkName = app.optString("versionName"),
            apkCode = app.optInt("versionCode"),
            apkSize = app.optLong("size"),
            hasUpdate = json.optBoolean("hasUpdate")
        )
    }

    // —— 会话 ——

    suspend fun library(): Library = Library.from(get("/api/library"))

    suspend fun openSession(file: String, cwd: String, title: String): String {
        val body = JSONObject().put("file", file).put("cwd", cwd)
        if (title.isNotEmpty()) body.put("title", title)
        return post("/api/open", body).optString("paneId")
    }

    suspend fun newSession(projectId: String): String =
        post("/api/new", JSONObject().put("projectId", projectId)).optString("paneId")

    suspend fun closePane(paneId: String) = post("/api/pane/close", JSONObject().put("paneId", paneId))

    /** 让电脑重新加载这个对话（重启它的 pi 进程）。电脑端 0.1.24 起才有，旧版回 404 */
    suspend fun reloadPane(paneId: String) = post("/api/pane/reload", JSONObject().put("paneId", paneId))

    suspend fun messages(paneId: String): List<Msg> =
        get("/api/messages?paneId=${java.net.URLEncoder.encode(paneId, "UTF-8")}")
            .optJSONArray("messages").toList { Msg.from(it) }

    suspend fun live(paneId: String): LiveState =
        LiveState.from(get("/api/live?paneId=${java.net.URLEncoder.encode(paneId, "UTF-8")}"))

    /** 上下文占用（进会话拉一次、生成中每 5 秒拉一次；旧版桌面端没这个接口，返回 null） */
    suspend fun contextStats(paneId: String): ContextInfo? = try {
        ContextInfo.from(get("/api/context-stats?paneId=${java.net.URLEncoder.encode(paneId, "UTF-8")}"))
    } catch (e: Exception) {
        null
    }

    /**
     * 发送。mode 回执说明这条实际怎么进去的：direct / steer / followUp。
     * queue=true 带 steer（不打断），interrupt=true 先中止当前轮再发。
     */
    suspend fun prompt(
        paneId: String,
        text: String,
        images: List<Pair<String, String>>,
        queue: Boolean,
        interrupt: Boolean
    ): String {
        val body = JSONObject().put("paneId", paneId).put("text", text)
        if (queue) body.put("queue", true)
        if (interrupt) body.put("interrupt", true)
        if (images.isNotEmpty()) {
            val array = JSONArray()
            for ((base64, mime) in images) {
                array.put(JSONObject().put("type", "image").put("data", base64).put("mimeType", mime))
            }
            body.put("images", array)
        }
        return post("/api/prompt", body).optString("mode", "direct")
    }

    suspend fun abort(paneId: String) = post("/api/abort", JSONObject().put("paneId", paneId))

    suspend fun respondUi(paneId: String, id: String, payload: JSONObject) {
        val body = JSONObject().put("paneId", paneId).put("id", id)
        for (key in listOf("confirmed", "cancelled")) {
            if (payload.has(key)) body.put(key, payload.getBoolean(key))
        }
        if (payload.has("value")) body.put("value", payload.getString("value"))
        post("/api/ui", body)
    }

    // 设备指令的回执（第 2 层）。与 /api/ui 分开：那是替桌面回答“扩展的提问”，这是替手机回答“我做完了什么”。
    suspend fun deviceResult(id: String, result: org.json.JSONObject) {
        val body = JSONObject().put("id", id).put("ok", result.optBoolean("ok"))
        if (result.has("output")) body.put("output", result.getString("output"))
        // image 必须在这里拄到：2026-12-12 17:40 给 `shot` 加了图，只改了 `DeviceCmd`（它把 image 放进结果）
        // 与电脑端（它读 image），**却没回到这条逐字段手抄的链上** → 手机把图做出来了、回执里就是没它，
        // 工具只能报“没有图”。以后一律：**新增一个回执字段，必须同时改这条抄写字段的地方**（或者直接整份带）。
        if (result.has("image")) body.put("image", result.getString("image"))
        if (result.has("error")) body.put("error", result.getString("error"))
        if (result.has("needsRoot")) body.put("needsRoot", true)
        post("/api/device-result", body)
    }

    // —— 管理面 ——

    suspend fun renameSession(file: String, name: String, paneId: String?) {
        val body = JSONObject().put("file", file).put("name", name)
        if (!paneId.isNullOrBlank()) body.put("paneId", paneId)
        post("/api/session/rename", body)
    }

    suspend fun deleteSession(file: String) = post("/api/session/delete", JSONObject().put("file", file))

    suspend fun forkSession(file: String, role: String, timestamp: Long, text: String?): JSONObject {
        val body = JSONObject()
            .put("file", file)
            .put("role", role)
            .put("timestamp", timestamp)
        if (!text.isNullOrEmpty()) body.put("text", text)
        return post("/api/session/fork", body)
    }

    suspend fun models(): List<PaneModel> =
        get("/api/models").optJSONArray("panes").toList { pane ->
            PaneModel(
                paneId = pane.optString("paneId"),
                title = pane.optString("title"),
                model = pane.optString("model"),
                thinking = pane.optString("thinking"),
                levels = pane.optJSONArray("levels").toStringList(),
                models = pane.optJSONArray("models").toList { m ->
                    ModelEntry(
                        key = m.optString("key"),
                        name = m.optString("name"),
                        provider = m.optString("provider"),
                        reasoning = m.optBoolean("reasoning")
                    )
                }
            )
        }

    suspend fun setModel(paneId: String, key: String) =
        post("/api/pane-model", JSONObject().put("paneId", paneId).put("model", key))

    suspend fun setThinking(paneId: String, level: String) =
        post("/api/pane-model", JSONObject().put("paneId", paneId).put("thinking", level))

    suspend fun capabilities(projectPath: String): Capabilities = capabilitiesFrom(
        get("/api/capabilities?projectPath=${q(projectPath)}")
    )

    suspend fun setCapability(
        kind: String,
        id: String,
        scope: String,
        enabled: Boolean,
        projectPath: String
    ): Capabilities = capabilitiesFrom(
        post(
            "/api/capability",
            JSONObject()
                .put("kind", kind)
                .put("id", id)
                .put("scope", scope)
                .put("enabled", enabled)
                .put("projectPath", projectPath)
        )
    )

    /** 分类总开关与单项开关都回一份最新快照 */
    private fun capabilitiesFrom(json: JSONObject) = capabilitiesOf(json)

    suspend fun settings(): RemoteSettings = settingsFrom(get("/api/settings"))

    suspend fun updateSettings(patch: JSONObject): RemoteSettings =
        settingsFrom(post("/api/settings", patch))

    private fun settingsFrom(json: JSONObject) = RemoteSettings(
        theme = json.optString("theme"),
        sendKey = json.optString("sendKey"),
        showThinking = json.optBoolean("showThinking"),
        expandTools = json.optBoolean("expandTools"),
        enableSkills = json.optBoolean("enableSkills"),
        enablePlugins = json.optBoolean("enablePlugins"),
        enableMcp = json.optBoolean("enableMcp"),
        permissions = Permissions.from(json.optJSONObject("permissions"))
    )

    suspend fun usage(days: Int): Usage {
        val json = get("/api/usage?days=$days")
        return Usage(
            totalTokens = json.optInt("totalTokens"),
            totalCost = json.optDouble("totalCost", 0.0),
            last7Days = json.optInt("last7Days"),
            peak = json.optInt("peak"),
            points = json.optJSONArray("points").toList { p ->
                UsagePoint(p.optString("date"), p.optInt("tokens"), p.optDouble("cost", 0.0))
            }
        )
    }

    // —— 目录与项目 ——

    private fun q(path: String) = java.net.URLEncoder.encode(path, "UTF-8")

    suspend fun dirs(path: String): DirListing = dirListingFrom(get("/api/dirs?path=${q(path)}"))

    suspend fun makeDir(path: String, name: String): DirListing =
        dirListingFrom(post("/api/dir/mkdir", JSONObject().put("path", path).put("name", name)))

    suspend fun createProject(path: String): ProjectInfo =
        ProjectInfo.from(post("/api/project/create", JSONObject().put("path", path)))

    // —— 文件面 ——

    suspend fun files(path: String): FileList {
        val json = get("/api/files?path=${q(path)}")
        return FileList(
            path = json.optString("path"),
            parent = json.optString("parent"),
            root = json.optString("root"),
            entries = json.optJSONArray("entries").toList { e ->
                FileEntry(
                    name = e.optString("name"),
                    path = e.optString("path"),
                    dir = e.optBoolean("dir"),
                    size = e.optLong("size"),
                    mtime = e.optLong("mtime")
                )
            }
        )
    }

    suspend fun readFile(path: String): FileContent {
        val json = get("/api/file?path=${q(path)}")
        return FileContent(
            path = json.optString("path"),
            name = json.optString("name"),
            size = json.optLong("size"),
            text = json.optString("text"),
            binary = json.optBoolean("binary"),
            truncated = json.optBoolean("truncated")
        )
    }

    suspend fun writeFile(path: String, content: String): FileContent {
        val json = post("/api/file", JSONObject().put("path", path).put("content", content))
        return FileContent(
            path = json.optString("path"),
            name = json.optString("name"),
            size = json.optLong("size"),
            text = json.optString("text"),
            binary = json.optBoolean("binary"),
            truncated = json.optBoolean("truncated")
        )
    }

    suspend fun makeDirectory(path: String) = post("/api/file/mkdir", JSONObject().put("path", path))

    suspend fun renameEntry(path: String, name: String) =
        post("/api/file/rename", JSONObject().put("path", path).put("name", name))

    suspend fun deleteEntry(path: String) = post("/api/file/delete", JSONObject().put("path", path))

    suspend fun download(path: String): ByteArray = bytes("/api/file/download?path=${q(path)}")

    suspend fun upload(dir: String, name: String, data: ByteArray): FileList =
        fileListFrom(postRaw("/api/file/upload?dir=${q(dir)}&name=${q(name)}", data))

    // —— SSE：阻塞读流，交给调用方决定重连 ——

    /** 当前事件流。留着是为了能**主动**关它，见 `cancelStream()`。 */
    @Volatile
    private var streamCall: okhttp3.Call? = null

    /**
     * 主动结束事件流。
     * 不这样做的话只能靠 `evictConnections()` 把连接一并拆掉，而那条流是被我们自己杀的，
     * 事件循环却会把它记成「事件流断开，降级轮询」——界面跟着抖一下「轮询模式」（2026-12-12 就是这条）。
     */
    fun cancelStream() {
        streamCall?.cancel()
        streamCall = null
    }

    fun events(onEvent: (String, JSONObject) -> Boolean): Boolean {
        val call = streamClient.newCall(request("GET", "/api/events", null))
        streamCall = call
        var source: okio.BufferedSource? = null
        try {
            val response = call.execute()
            if (!response.isSuccessful) {
                response.close()
                throw ApiError(response.code, "事件流返回 ${response.code}")
            }
            source = response.body?.source() ?: throw ApiError(0, "事件流没有内容")
            var event = ""
            while (true) {
                val line = source.readUtf8Line() ?: break
                if (line.isEmpty()) {
                    event = ""
                    continue
                }
                if (line.startsWith(":")) {
                    // 心跳也算「流还活着」，否则 15 秒一条 ping 的空档会被判成静默
                    if (!onEvent("ping", JSONObject())) {
                        call.cancel()
                        return false
                    }
                    continue
                }
                if (line.startsWith("event:")) {
                    event = line.substring(6).trim()
                } else if (line.startsWith("data:")) {
                    val data = line.substring(5).trim()
                    if (event.isNotEmpty() && data.isNotEmpty()) {
                        val json = try {
                            JSONObject(data)
                        } catch (_: Exception) {
                            JSONObject()
                        }
                        if (!onEvent(event, json)) {
                            call.cancel()
                            return false
                        }
                    }
                }
            }
            return false
        } catch (e: Exception) {
            if (e is ApiError) throw e
            throw translate(e)
        } finally {
            try {
                source?.close()
            } catch (_: Exception) {
            }
            if (streamCall === call) streamCall = null
        }
    }

    companion object {
        fun encodeImage(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
    }
}

data class ServerState(val device: DeviceInfo, val panes: List<PaneInfo>, val permissions: Permissions)

// —— JSON → 模型的小解析器（多处复用：读接口与写接口的回执结构一样） ——

private fun fileListFrom(json: JSONObject) = FileList(
    path = json.optString("path"),
    parent = json.optString("parent"),
    root = json.optString("root"),
    entries = json.optJSONArray("entries").toList { e ->
        FileEntry(
            name = e.optString("name"),
            path = e.optString("path"),
            dir = e.optBoolean("dir"),
            size = e.optLong("size"),
            mtime = e.optLong("mtime")
        )
    }
)

private fun dirListingFrom(json: JSONObject) = DirListing(
    path = json.optString("path"),
    parent = json.optString("parent"),
    entries = json.optJSONArray("entries").toList { d ->
        DirEntry(d.optString("name"), d.optString("path"), d.optString("hint"))
    }
)

private fun capabilitiesOf(json: JSONObject): Capabilities {
    val categories = json.optJSONObject("categories") ?: JSONObject()
    return Capabilities(
        skillsOn = categories.optBoolean("skills"),
        pluginsOn = categories.optBoolean("plugins"),
        mcpOn = categories.optBoolean("mcp"),
        items = json.optJSONArray("items").toList { item ->
            CapItem(
                kind = item.optString("kind"),
                id = item.optString("id"),
                name = item.optString("name"),
                detail = item.optString("detail"),
                enabled = item.optBoolean("enabled"),
                scope = item.optString("scope")
            )
        },
        projectPath = json.optString("projectPath")
    )
}
