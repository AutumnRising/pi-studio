package dev.pistudio.remote.app

import android.util.Log

/**
 * 一行日志的两个去处：logcat（连着调试桥时看）+ **内存里留最近这些行**（没调试桥时由诊断上报带给电脑）。
 *
 * 为什么要把日志抄一份在内存里：Android 7 之后，普通 App 读不到日志流（`logcat` 要 `READ_LOGS`，
 * 那是签名级/开发用权限），所以「把自己的日志取回来」这条路只有拿到 root 之后才通
 * （见 `Diagnostics.probeRoot`）。没有 root 的用户也想让我看到崩溃前后发生了什么，就只能自己留一份。
 *
 * 只留过程，不当状态用：这份缓冲**不写进任何界面判据**（状态行仍然只读 `Store.syncLabel()`）。
 */
object AppLog {

    private const val TAG = "pi-remote"
    private const val MAX = 240
    private val lines = ArrayDeque<String>()

    /** 和原来直接写 `Log.w` 一样的调用形状（少一个 TAG 参数），换过来不改语义 */
    fun w(msg: String, t: Throwable? = null) {
        if (t != null) Log.w(TAG, msg, t) else Log.w(TAG, msg)
        add("W $msg" + (t?.let { " ← ${it.javaClass.simpleName}: ${it.message}" } ?: ""))
    }

    private fun add(line: String) {
        synchronized(lines) {
            lines.addLast(line.take(400))
            while (lines.size > MAX) lines.removeFirst()
        }
    }

    /** 给诊断上报用；复制出去，别让调用方碰到正在写的队列 */
    fun snapshot(): List<String> = synchronized(lines) { lines.toList() }
}
