package dev.pistudio.remote.app

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 一行日志的三个去处：logcat（连着调试桥时看）+ 内存环形缓冲 + **本机文件**。
 *
 * 为什么要落文件（2026-12-12，第一次真机上报就暴露出来）：上报里那个「App 内日志」只放内存的话，
 * **崩溃之后永远是空的**——崩溃把进程杀了，下一个进程从空缓冲开始，正好在最需要看它的时候没内容。
 * 所以运行中的日志必须留在进程外面；`Diagnostics.build()` 取的是这份文件的尾部。
 *
 * 顺带一条：每次启动往文件里写一行「— 启动 版本 —」当**运行边界**。
 * 有了边界，一份日志才看得出「上一次运行停在哪一行、什么时候断的」，不然只是一堆没有时间序的字符串。
 *
 * 只留过程，不当状态用：这份日志**不写进任何界面判据**（状态行仍然只读 `Store.syncLabel()`）。
 */
object AppLog {

    private const val TAG = "pi-remote"
    private const val MAX_MEM = 240
    /** 文件超过这个大小就裁（留尾部）；这种日志不该把磁盘吃满 */
    private const val MAX_FILE = 200 * 1024
    private const val KEEP_FILE = 100 * 1024

    private val lines = ArrayDeque<String>()
    private var file: File? = null
    /** 第二落点：外部应用专属目录，adb 不 root 就能读（为什么要有两份见 `init`） */
    private var extFile: File? = null
    // SimpleDateFormat 不是线程安全的，但这里所有写入都在 `synchronized(this)` 里 / 调用方自己串行，够用
    private val timeFormat = SimpleDateFormat("MM-dd HH:mm:ss", Locale.US)

    /** 在 `AppLocals.init` 末尾调一次；版本名显式传进来，不依赖那个对象初始化到哪一步 */
    fun init(context: Context, versionName: String) {
        val f = synchronized(this) {
            if (file != null) return
            val dir = File(context.filesDir, "logs")
            if (!dir.exists()) dir.mkdirs()
            val target = File(dir, "pi-remote.log")
            trim(target)
            file = target
            // 第二落点：`getExternalFilesDir()` → `/sdcard/Android/data/<包名>/files/logs/`，**adb 不 root 就能读**。
            // 上面那份在 `filesDir`：要 root，而正式版连 `run-as` 都不给（`package not debuggable`）。
            // 于是「手机连不上桌面」这种故障，我恰好读不到它的日志——2026-12-12 21:45 就是这个现场：
            // 唯一能读到日志的那条通道（设备通道 / root），正是坏了的那一条。这份是留给 adb 的，不参与任何界面判据。
            extFile = context.getExternalFilesDir(null)?.let { d ->
                val xd = File(d, "logs")
                if (!xd.exists()) xd.mkdirs()
                File(xd, "pi-remote.log").also { trim(it) }
            }
            target
        }
        boot("— 启动 ${versionName.ifEmpty { "?" }} —", f)
    }

    /** 和原来直接写 `Log.w` 一样的调用形状（少一个 TAG 参数），换过来不改语义 */
    fun w(msg: String, t: Throwable? = null) {
        if (t != null) Log.w(TAG, msg, t) else Log.w(TAG, msg)
        add("W $msg" + (t?.let { " ← ${it.javaClass.simpleName}: ${it.message}" } ?: ""))
    }

    /** 只留痕、不算警告的事（设备指令审计）：文件里一定要有，logcat 也带一份（root logcat 能看到） */
    fun note(msg: String) {
        Log.i(TAG, msg)
        add(msg)
    }

    /** 只写进文件、不刷 logcat 用（启动边界那种） */
    private fun boot(msg: String, f: File) {
        add(msg, f)
    }

    private fun add(line: String, forced: File? = null) {
        // 行首必须带时刻。16:20 他问“偶尔断连是多久一次、断几秒”，我拿着这份文件答不出来：
        // 之前只有 logcat 自带前缀，落成文件后每一行都不知是何时写的。时间是**本机本地时间**（与 logcat 一致，不是 UTC）。
        val text = timeFormat.format(Date()) + " " + line.take(400)
        val target = forced ?: synchronized(this) { file }
        synchronized(this) {
            lines.addLast(text)
            while (lines.size > MAX_MEM) lines.removeFirst()
        }
        // 两个落点各写一次、各自 try：一份写失败不能连累另一份（外部目录在极少数机器上会被拒）
        for (f in listOfNotNull(target, synchronized(this) { extFile })) {
            // 日志行都是「出事了才写」，量很小；直接追加，不值得为它起一条队列
            runCatching {
                FileOutputStream(f, true).use { it.write((text + "\n").toByteArray()) }
            }
        }
    }

    /** 按字节裁。注意 `ByteArray.takeLast()` 返回的是 `List<Byte>`，不是字节数组——上一版写错了编译不过。 */
    private fun trim(f: File) {
        if (!f.exists() || f.length() <= MAX_FILE) return
        runCatching {
            val all = f.readBytes()
            var cut = (all.size - KEEP_FILE).coerceAtLeast(0)
            while (cut < all.size && all[cut] != '\n'.code.toByte()) cut++
            val from = (cut + 1).coerceAtMost(all.size)
            FileOutputStream(f).use { it.write(all, from, (all.size - from).coerceAtLeast(0)) }
        }
    }

    /**
     * 给诊断上报用的日志尾巴。**优先读文件**——崩溃之后内存里什么都没有，
     * 而文件里正好留着上一次运行到崩溃之前那几行。
     */
    fun tail(limit: Int = 150): List<String> {
        val f = synchronized(this) { file }
        if (f != null && f.exists() && f.length() > 0L) {
            val fromFile = runCatching {
                // Sequence 没有 takeLast（上一版直接在这编译不过）：先 lines() 成 List 再取尾部
                f.readText().lines().filter { it.isNotBlank() }.takeLast(limit)
            }.getOrNull()
            if (!fromFile.isNullOrEmpty()) return fromFile
        }
        return synchronized(this) { lines.takeLast(limit) }
    }
}
