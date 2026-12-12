package dev.pistudio.remote.app

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 手机侧的诊断采集（「手机代理」第 1 层）。
 *
 * 要解决的问题：App 崩了、或者被系统/厂商省电策略静默杀掉，**在没有调试桥的手机上什么都取不回来**。
 * 系统其实留了证据（`ApplicationExitInfo`，API 30+：退出原因 + 崩溃堆栈 + 当时的内存），
 * 但它只躺在手机上，所以这里整包 POST 回电脑（`/api/device-report` → 电脑 `%APPDATA%\pi-studio\device-diagnostics\`）。
 *
 * **root 是可选增强，不是依赖**：探得到就多带一份真·logcat，探不到照样能报——
 * 这条产品不许依赖 root（他这台有 SukiSU，别人没有）。
 */
object Diagnostics {

    /** 这些退出原因都值得看一眼；正常退出/用户主动停掉不算 */
    private val NOTABLE = setOf(
        ApplicationExitInfo.REASON_ANR,
        ApplicationExitInfo.REASON_CRASH,
        ApplicationExitInfo.REASON_CRASH_NATIVE,
        ApplicationExitInfo.REASON_SIGNALED,
        ApplicationExitInfo.REASON_LOW_MEMORY,
        ApplicationExitInfo.REASON_FREEZER,
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE
    )

    /**
     * 原因码 → 能说给人看的一句话。显式写 `Map<Int, String>`：
     * 不写的话某个常量名对不上时，Kotlin 会把整张表报成“Pair 类型不匹配”，看不出是哪个名字错了。
     * **不列全**：`REASON_INITIALIZING` 在这台的 SDK 里根本没有（写了就编译不过），对不上的走下面的「原因码 N」。
     */
    private val REASONS: Map<Int, String> = mapOf(
        ApplicationExitInfo.REASON_UNKNOWN to "未知",
        ApplicationExitInfo.REASON_EXIT_SELF to "自己正常退出",
        ApplicationExitInfo.REASON_SIGNALED to "被信号杀掉（常见是内存压力或后台清理）",
        ApplicationExitInfo.REASON_LOW_MEMORY to "内存不足被杀",
        ApplicationExitInfo.REASON_CRASH to "崩溃（Java 异常）",
        ApplicationExitInfo.REASON_CRASH_NATIVE to "崩溃（本地代码）",
        ApplicationExitInfo.REASON_ANR to "界面无响应（ANR）",
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE to "启动过程中失败",
        ApplicationExitInfo.REASON_PERMISSION_CHANGE to "权限变化导致重启",
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE to "资源超额被系统结束",
        ApplicationExitInfo.REASON_USER_REQUESTED to "用户要求退出",
        ApplicationExitInfo.REASON_USER_STOPPED to "用户停止",
        ApplicationExitInfo.REASON_DEPENDENCY_DIED to "依赖进程没了",
        ApplicationExitInfo.REASON_OTHER to "其它",
        ApplicationExitInfo.REASON_FREEZER to "被冻结后回收",
        ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE to "包状态变化",
        ApplicationExitInfo.REASON_PACKAGE_UPDATED to "包更新"
    )

    private fun fmt(ms: Long): String =
        SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(ms))

    /**
     * 最近一次「值得看」的退出；没有就返回 null（自动上报只在这种时候自己动）。
     * **窗口要大**（30，不是 5）：每次覆盖安装都会新增一条「包更新」，把真的崩溃顶出窗口——
     * 15:12 就是这么漏报的：13:36 那条崩溃还在，只是排到第 5 条以后了。
     */
    fun latestNotable(context: Context): Pair<Long, String>? {
        val rows = recentExits(context, 30)
        val first = rows.firstOrNull { it.optBoolean("notable") } ?: return null
        return (first.optLong("atMs")) to first.optString("reasonLabel")
    }

    /** 最近几次退出各是什么。界面上也要直接列（不只为了上报），所以 public。 */
    fun recentExits(context: Context, limit: Int): List<JSONObject> {
        if (Build.VERSION.SDK_INT < 30) return emptyList()
        return try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            am.getHistoricalProcessExitReasons(context.packageName, 0, limit).map { info ->
                val label = REASONS[info.reason] ?: "原因码 ${info.reason}"
                JSONObject()
                    .put("at", fmt(info.timestamp))
                    .put("atMs", info.timestamp)
                    .put("reason", info.reason)
                    .put("reasonLabel", label)
                    .put("notable", NOTABLE.contains(info.reason))
                    .put("importance", importanceLabel(info.importance))
                    .put("pssMb", info.pss / 1024 / 1024)
                    .put("description", info.description?.take(300) ?: "")
                    .put("trace", traceOf(info, 1600))
            }
        } catch (e: Exception) {
            listOf(JSONObject().put("error", "${e.javaClass.simpleName}: ${e.message}"))
        }
    }

    private fun importanceLabel(v: Int): String = when (v) {
        100 -> "前台"
        200 -> "可见"
        300, 400 -> "后台服务"
        700 -> "缓存（后台可回收）"
        0 -> "未知"
        else -> "级别 $v"
    }

    /** 堆栈只留开头：崩溃的原因就在最前面几行，后面全是框架调用。
     *  **方法名是 `getTraceInputStream()`**，不是文档里写的 `getTraceStream()`（SDK 34 的桩里只前者，写了后者编译不过）。*/
    private fun traceOf(info: ApplicationExitInfo, maxChars: Int): String = try {
        info.getTraceInputStream()?.readBytes()?.toString(Charsets.UTF_8).orEmpty().trim().lines()
            .take(40).joinToString("\n").take(maxChars)
    } catch (e: Exception) {
        ""
    }

    /**
     * 有没有 root。**只在后台线程调用**（它会起进程等结果）。
     * 判据只有「跑起来了 + 输出里有 uid=0」；探不到就写清楚是哪种探不到，
     * 不要把它写成「没有 root」——本机就是反例：调试桥里看不到 su，但 App 被单独授权了。
     */
    fun probeRoot(): JSONObject {
        val out = JSONObject()
        val box = JSONObject()
        val t = Thread {
            try {
                val p = ProcessBuilder("su", "-c", "id 2>&1").redirectErrorStream(true).start()
                val text = p.inputStream.readBytes().toString(Charsets.UTF_8).trim()
                val code = p.waitFor()
                box.put("state", if (code == 0 && text.contains("uid=0")) "granted" else "refused")
                    .put("exit", code)
                    .put("output", text.lines().firstOrNull().orEmpty().take(160))
            } catch (e: Exception) {
                box.put("state", "unavailable").put("error", "${e.javaClass.simpleName}: ${e.message}")
            }
        }
        t.start()
        t.join(3000)
        if (t.isAlive) {
            out.put("state", "timeout").put("note", "su 起了进程但三秒没回（授权弹窗没点？），没有杀它")
            return out
        }
        return if (box.length() > 0) box else out.put("state", "unknown")
    }

    /** 有 root 才带这份日志：它能把崩溃前后整个系统的日志都带回来，是 adb 那条路的替代 */
    private fun rootLogcat(state: JSONObject): String? {
        if (state.optString("state") != "granted") return null
        val pid = android.os.Process.myPid()
        // **crash 缓冲排第一，而且不能按 pid 筛**：2026-12-12 20:58 他“点小绿点就退”，报告里却没有任何堆栈——
        // 两个原因叠在一起：① 只读了主缓冲（`-b crash` 没取）；② `--pid=` 取的是**当前进程**，
        // 而崩溃属于**已经死了的上一个进程**，所以就算取了 crash 缓冲也永远筛不到。
        // 堆栈恰恰是最想要的时候拿不到——同 16:25 那条：“能自证的通道”要在出事之前就好。
        val cmds = listOf(
            "logcat -b crash -d -t 120 2>&1",
            "logcat -d -t 150 --pid=$pid 2>&1",
            "logcat -d -t 120 2>&1"
        )
        for (c in cmds) {
            val r = runSu(c, 6000) ?: continue
            val lines = r.lines().filter { it.isNotBlank() }.takeLast(100)
            if (lines.isNotEmpty()) return lines.joinToString("\n") { it.take(300) }
        }
        return null
    }

    private fun runSu(cmd: String, timeoutMs: Long): String? {
        val box = arrayOfNulls<String>(1)
        val t = Thread {
            try {
                val p = ProcessBuilder("su", "-c", cmd).redirectErrorStream(true).start()
                box[0] = p.inputStream.readBytes().toString(Charsets.UTF_8)
                p.waitFor()
            } catch (_: Exception) {
            }
        }
        t.start()
        t.join(timeoutMs)
        return if (t.isAlive) null else box[0]
    }

    /** 整包内容。调用方在 IO 线程上跑（里面有进程调用与文件流）。 */
    fun build(context: Context): JSONObject {
        val root = probeRoot()
        // 上报里的退出列表要和 `latestNotable` 的口径一致（它扫 30 条）。
        // 上一版这里取 6 条，自相矛盾地发出一份「因崩溃而报」却写着「没有值得看的退出」的报表（15:15 实测）。
        val exits = recentExits(context, 20)
        val o = JSONObject()
            .put("kind", "device-diagnostics")
            .put("collectedAt", fmt(System.currentTimeMillis()))
            .put("timezone", "本机时区")
            .put(
                "app", JSONObject()
                    .put("package", context.packageName)
                    .put("versionName", AppLocals.versionName)
                    .put("versionCode", AppLocals.versionCode)
            )
            .put(
                "device", JSONObject()
                    .put("brand", Build.BRAND).put("model", Build.MODEL)
                    .put("release", Build.VERSION.RELEASE).put("sdk", Build.VERSION.SDK_INT)
            )
            .put("screen", AppLocals.store.tab)
            .put("paired", AppLocals.prefs.paired)
            .put("root", root)
            .put("exits", JSONArray(exits))
            .put("log", JSONArray(AppLog.tail(150)))
        if (Build.VERSION.SDK_INT < 30) o.put("exitsNote", "这台系统的 API 低于 30，取不到历史退出原因")
        rootLogcat(root)?.let { o.put("logcat", it) }
        return o
    }
}
