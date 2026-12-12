package dev.pistudio.remote.net

import android.content.Context
import android.provider.Settings
import java.util.Locale
import java.util.UUID

/**
 * 本机持久化：配对信息、Cookie、证书指纹、输入草稿。
 * 只存设备标识与服务端 cookie，不存任何账号密码。
 */
class Prefs(context: Context) {

    private val ctx = context.applicationContext

    /** 给会话缓存用（它要在 filesDir 下读写文件） */
    val appContext: Context get() = ctx
    private val sp = ctx.getSharedPreferences("pi-remote", Context.MODE_PRIVATE)

    /** 稳定设备标识：同一台手机重新配对会复用电脑上的那条设备记录 */
    val clientId: String
        get() {
            var v = sp.getString("clientId", "")
            if (v.isNullOrBlank()) {
                v = UUID.randomUUID().toString().replace("-", "").take(32)
                sp.edit().putString("clientId", v).apply()
            }
            return v
        }

    /**
     * 手机名：机型 + 系统版本。**必须 ASCII** —— 它要进 `x-device-name` 请求头，
     * OkHttp 对 header 里的非 ASCII 字符直接抛异常（中文机型名、`·` 都会踩）。
     * 真正的展示名由电脑端按 UA 生成（Android SM-S9180 · Chrome），这里只当补充线索。
     */
    val deviceName: String
        get() {
            val model = Settings.System.getString(ctx.contentResolver, "device_name")
            val base = if (model.isNullOrBlank()) {
                android.os.Build.MODEL?.trim().orEmpty().ifBlank { "Android" }
            } else {
                model
            }
            val raw = "$base Android ${android.os.Build.VERSION.RELEASE}"
            return raw.filter { it.code in 32..126 }.replace(Regex("[ \t]+"), " ").trim().take(40)
        }

    var baseUrl: String
        get() = sp.getString("baseUrl", "") ?: ""
        set(v) = sp.edit().putString("baseUrl", v.trimEnd('/')).apply()

    var paired: Boolean
        get() = sp.getBoolean("paired", false)
        set(v) = sp.edit().putBoolean("paired", v).apply()

    /**
     * 本机缓存会话记录（默认开）：电脑上上下文一压缩，更早的消息接口就不给了，
     * 手机把见过的存一份就能继续往上翻。关掉会立刻清掉已有缓存。
     */
    var cacheOn: Boolean
        get() = sp.getBoolean("cacheOn", true)
        set(v) = sp.edit().putBoolean("cacheOn", v).apply()

    /**
     * **他要求**开着远程浮窗（跟 `Store.controlOn` 不是一回事：那是“服务此刻在不在”）。
     * 为什么要单独存：那个意图以前只活在前台服务里，进程被系统一杀就随它没了 →
     * 手机从此再也不可被驱动（2026-12-13 00:30 现场），而唯一出口是让用户去点那颗按钮。
     * 只有他本人的动作能改它（开/关/浮窗上的 ✕）；系统杀进程、崩溃都不清它。
     */
    var controlWanted: Boolean
        get() = sp.getBoolean("controlWanted", false)
        set(v) = sp.edit().putBoolean("controlWanted", v).apply()

    var deviceId: String
        get() = sp.getString("deviceId", "") ?: ""
        set(v) = sp.edit().putString("deviceId", v).apply()

    var deviceLabel: String
        get() = sp.getString("deviceLabel", "") ?: ""
        set(v) = sp.edit().putString("deviceLabel", v).apply()

    /** 上次停留在哪个对话，重开 App 直接回到那里 */
    var lastPaneId: String
        get() = sp.getString("lastPaneId", "") ?: ""
        set(v) = sp.edit().putString("lastPaneId", v).apply()

    /** 上一次「把诊断发给电脑」的时刻（0 = 从没报过）。只给界面看。 */
    var lastReportAt: Long
        get() = sp.getLong("lastReportAt", 0L)
        set(v) = sp.edit().putLong("lastReportAt", v).apply()

    /**
     * 已经上报过的**最新那条**异常退出的时刻。自动上报只在「有比它更新的异常退出」时做，
     * 否则每次开 App 都会把同一段历史崩溃重传一遍（上报不是免费的：它要跑 `su`、读堆栈）。
     */
    var lastExitReportedAt: Long
        get() = sp.getLong("lastExitReportedAt", 0L)
        set(v) = sp.edit().putLong("lastExitReportedAt", v).apply()

    // —— Cookie：服务端只发 HttpOnly cookie，OkHttp 交给我们存 ——

    fun cookies(host: String): String = sp.getString("ck:$host", "") ?: ""

    fun saveCookies(host: String, value: String) {
        if (value.isBlank()) sp.edit().remove("ck:$host").apply()
        else sp.edit().putString("ck:$host", value).apply()
    }

    // —— 证书指纹：自签隧道确认一次就记住 ——
    // **同一个地址要能记住不止一张**：免费 frp 的入口会落到不同边缘节点，每台用的是各自那张共享证书。
    // 2026-12-11 真机：同一分钟电脑那侧拿到 F7z3IQ…、手机拿到 JTOmVg…，两张都是 CN=*.relmtlsvy.nyat.app。
    // 只存一张的话，落到另一台就被判成不匹配，而当时界面又没有「信任这张」的出口 → 用户直接卡死。

    fun pins(hostPort: String): Set<String> =
        (sp.getString("pin:$hostPort", "") ?: "")
            .split('\n').map { it.trim() }.filter { it.isNotEmpty() }.toSet()

    /** 这台地址有没有固定过证书（决定证书弹窗要说「第一次见」还是「换了证书」） */
    fun hasPinned(hostPort: String): Boolean = pins(hostPort).isNotEmpty()

    /** **故意不提供「取一张」的 `pin()`**：它是这次真机 bug 的根源（存储改成集合后，
     * `hostnameVerifier` 还在拿“第一张”去比，用户点了信任也永远对不上）。
     * 要判“固定过没有”用 `hasPinned()`，要比指纹用 `pins()…contains(...)`。 */

    /** **追加，不覆盖**：旧的那张仍然算数（节点会来回换，两张都要认） */
    fun setPin(hostPort: String, fingerprint: String) {
        val all = pins(hostPort) + fingerprint
        sp.edit().putString("pin:$hostPort", all.joinToString("\n")).apply()
    }

    fun clearPin(hostPort: String) {
        sp.edit().remove("pin:$hostPort").apply()
    }

    // —— 输入草稿：切走再回来不丢字 ——

    fun draft(paneId: String): String = sp.getString("draft:$paneId", "") ?: ""

    fun setDraft(paneId: String, text: String) {
        val e = sp.edit()
        if (text.isEmpty()) e.remove("draft:$paneId") else e.putString("draft:$paneId", text)
        e.apply()
    }

    /** 退出配对：清掉凭据，保留草稿、证书指纹与 clientId */
    fun forget() {
        val keep = sp.all.filterKeys { it.startsWith("pin:") || it.startsWith("draft:") || it == "clientId" }
        val e = sp.edit().clear()
        for ((k, v) in keep) if (v is String) e.putString(k, v)
        e.apply()
    }

    companion object {
        /** 本机/局域网地址：状态栏要显示「局域网直连」，也决定要不要提示改用 http */
        fun isLocalUrl(url: String): Boolean {
            val host = url.substringAfter("://").substringBefore("/").substringBefore(":")
            return host == "127.0.0.1" || host == "localhost" || host == "10.0.2.2" ||
                host.startsWith("192.168.") || host.startsWith("10.") || host.endsWith(".local")
        }
    }
}

fun fmtSize(bytes: Long): String {
    if (bytes <= 0) return "0 B"
    val k = 1024.0
    if (bytes < k) return "$bytes B"
    if (bytes < k * k) return String.format(Locale.US, "%.1f KB", bytes / k)
    if (bytes < k * k * k) return String.format(Locale.US, "%.1f MB", bytes / k / k)
    return String.format(Locale.US, "%.2f GB", bytes / k / k / k)
}
