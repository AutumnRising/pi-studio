package dev.pistudio.remote.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/**
 * 第 2 层「设备指令」的手机侧执行器：电脑下一条动作，这里做掉，**必带回执**。
 *
 * 后端只有 root（`su -c`）：不用 Shizuku（这台本来就 rooted，白装一个会被省电杀的 APK），
 * 也不用无障碍服务（先按“可插后端”的协议写，真要开放给无 root 用户时再换实现——
 * 正因如此，**动作名和参数就是协议**，与电脑侧 `~/.pi/agent/extensions/phone.ts` 那套工具同名，
 * 换传输时上层用法不变）。
 *
 * 三条不可省略的规则：
 * 1. **没 root 要说清**：返回 `needsRoot`，不是笼统的“失败”——电脑那边的措辞要能区分“这台没授权”和“这条做错了”。
 * 2. **每条都进日志**（`AppLog.note`）：这是会改变他手机状态的动作，事后要能回答“刚才谁点了什么”。
 * 3. **不猜屏幕**：读不到控件树就把 uiautomator 的原话带回去（第 0 层定过的规矩：不许自己编“屏幕锁了”）。
 */
object DeviceCmd {

    private const val TMP_XML = "/sdcard/uidump.xml"
    private const val TMP_PNG = "/data/local/tmp/pi-shot.png"
    private const val MAX_OUT = 40_000
    /**
     * 图另有一个上限：它不是日志，不需要被 `MAX_OUT` 截断（截了一半的 base64 只能解坏）。
     * 900K 是特意留在桌面端那道上限（`/api/device-result` 读 `MAX_JSON_BODY * 8`，只收 1,000,000 字的 image）下面的：
     * 图太大要在手机上就说完，不要把“做成了”变成回执被拒。
     */
    private const val MAX_IMG = 900_000

    /** root 探测的结果留一小会儿：逐条指令都跑一次 `su -c id` 太浪费，但也不能永久缓存（他会中途授权/撤销） */
    private var rootOk = false
    private var rootProbedAt = 0L

    fun run(context: Context, action: String, args: JSONObject): JSONObject {
        val started = System.currentTimeMillis()
        val result = try {
            dispatch(context, action, args)
        } catch (t: Throwable) {
            // 执行器自己崩了也不能让 SSE 回调消失——没有回执电脑只能等满超时，那是最难查的一种失败
            reply(false, null, "执行器异常：${t.javaClass.simpleName}: ${t.message}", false)
        }
        AppLog.note("设备指令 $action → ${if (result.optBoolean("ok")) "ok" else "失败：" + result.optString("error")}" + " · ${args}" + " · ${System.currentTimeMillis() - started}ms")
        return result
    }

    private fun dispatch(context: Context, action: String, args: JSONObject): JSONObject {
        if (action != "info" && !hasRoot()) {
            return reply(
                false,
                null,
                "这条要 root（读屏、点按、别的进程的日志都得越过本应用的沙箱）。请在 SukiSU 里给 Pi Studio 授权后重试。",
                true
            )
        }
        return when (action) {
            "info" -> info()
            "ui" -> dumpUi()
            "tap" -> press(args, long = false)
            "long" -> press(args, long = true)
            "key" -> key(args.optString("key"))
            "swipe" -> swipe(args)
            "type" -> type(context, args.optString("text"))
            "launch" -> launch(args.optString("pkg"))
            "logs" -> logs(args)
            "shot" -> shot(args)
            "shell" -> {
                val cmd = args.optString("cmd").trim()
                if (cmd.isEmpty()) reply(false, null, "shell 要带 cmd", false)
                else {
                    // 只有本机的控制器能发这一条：等于把这台手机的 root 交给电脑上的工具，所以一定要留痕
                    val r = sh(cmd, 20_000)
                    if (r.code == 0) reply(true, r.out, null, false)
                    else reply(false, r.out.take(4_000), "退出码 ${r.code}", false)
                }
            }
            else -> reply(false, null, "这台不认识动作「$action」", false)
        }
    }

    // ——— root ———

    private fun hasRoot(): Boolean {
        val now = System.currentTimeMillis()
        if (rootOk && now - rootProbedAt < 5 * 60_000L) return true
        val r = sh("id", 4_000)
        rootOk = r.code == 0 && r.out.contains("uid=0")
        rootProbedAt = now
        return rootOk
    }

    private class Sh(val code: Int, val out: String)

    private fun sh(cmd: String, timeoutMs: Long): Sh {
        return try {
            val proc = ProcessBuilder(listOf("su", "-c", cmd)).redirectErrorStream(true).start()
            // 看门狗：命令不再往外写但也不退出时（例如忘了加 -d 的 logcat），读会一直阻塞，只能从外面杀
            val killer = Thread {
                try {
                    Thread.sleep(timeoutMs)
                    if (proc.isAlive) proc.destroyForcibly()
                } catch (_: Exception) {
                }
            }
            killer.isDaemon = true
            killer.start()
            val text = proc.inputStream.readBytes().toString(Charsets.UTF_8)
            val code = proc.waitFor()
            Sh(code, text.take(MAX_OUT))
        } catch (t: Throwable) {
            Sh(-1, "su 起不来：${t.javaClass.simpleName} ${t.message}")
        }
    }

    // ——— 各动作 ———

    private fun info(): JSONObject {
        val r = sh(
            "getprop ro.product.model; getprop ro.build.version.release; getprop ro.product.cpu.abi; " +
                "wm size; wm density; dumpsys window 2>/dev/null | grep -a -m2 -E 'mCurrentFocus|mFocusedApp'",
            12_000
        )
        return reply(true, r.out, null, false)
    }

    private fun dumpUi(): JSONObject {
        // 协议（第 0 层定的）：先 rm 掉旧的，否则“上一次 dump 还在”会把这一次的失败盖住；
        // 并且要看到 uiautomator 自己的 "dumped to"，重试一次还不行就把它的原话带回去。
        var raw = readRawXml()
        if (raw == null) raw = readRawXml()
        if (raw == null) return reply(false, null, "uiautomator 没吐出树（它的原文）：$lastDumpMessage", false)
        return reply(true, renderTree(raw), null, false)
    }

    private var lastDumpMessage = ""

    /** 拿原始 XML（渲染给电脑要它、按文案找节点也要它）。拿不到返回 null，原因在 lastDumpMessage */
    private fun readRawXml(): String? {
        val dump = sh("rm -f $TMP_XML; uiautomator dump $TMP_XML 2>&1", 15_000)
        lastDumpMessage = dump.out.trim()
        if (!dump.out.contains("dumped to")) return null
        val xml = sh("cat $TMP_XML", 10_000).out
        if (!xml.contains("<node")) return null
        return xml
    }

    /**
     * 把 uiautomator 的 XML 压成**给电脑读的**精简 JSON（不带样式、不带节点树，只留能定位的东西）。
     * 正则够用：节点标签是平铺的属性，不需要 XML 解析器（也不该为这个引一个库）。
     */
    private fun renderTree(xml: String): String {
        val out = JSONArray()
        val re = Regex("<node\\b[^>]*>")
        for (m in re.findAll(xml)) {
            val tag = m.value
            fun attr(key: String): String {
                val m2 = Regex("$key=\"([^\"]*)\"").find(tag) ?: return ""
                return m2.groupValues[1]
            }
            val text = attr("text")
            val desc = attr("content-desc")
            val id = attr("resource-id").substringAfterLast('/')
            val clickable = attr("clickable") == "true"
            val bounds = attr("bounds")
            // **空的输入框也得留**：还没输字的 EditText 没 text、没 desc、常常也没 id，
            // 上一版按“有文字才留”把它们全部过滤掉了，结果“想往输入框里输字”这件事根本定位不到目标（15:51 实测）。
            val editable = attr("class").contains("EditText") || attr("class").contains("TextField")
            if (text.isEmpty() && desc.isEmpty() && id.isEmpty() && !clickable && !editable) continue
            out.put(
                JSONObject()
                    .put("t", text.take(120))
                    .put("d", desc.take(120))
                    .put("i", id.take(80))
                    .put("c", clickable)
                    .put("b", bounds)
                    .apply {
                        if (editable) put("k", "edit")
                    }
            )
        }
        return out.toString()
    }

    private fun press(args: JSONObject, long: Boolean): JSONObject {
        val text = args.optString("text")
        if (text.isNotEmpty()) {
            val xml = readRawXml() ?: return reply(false, null, "读不到控件树：$lastDumpMessage", false)
            val hits = ArrayList<Pair<IntArray, String>>()
            for (m in Regex("<node\\b[^>]*>").findAll(xml)) {
                val tag = m.value
                fun attr(key: String): String {
                    val m2 = Regex("$key=\"([^\"]*)\"").find(tag) ?: return ""
                    return m2.groupValues[1]
                }
                val label = listOf(attr("text"), attr("content-desc"), attr("resource-id")).firstOrNull { it.isNotEmpty() } ?: continue
                if (!label.contains(text, ignoreCase = true)) continue
                val b = Regex("\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]").find(attr("bounds")) ?: continue
                val n = b.groupValues.drop(1).map { it.toInt() }
                hits.add(Pair(intArrayOf((n[0] + n[2]) / 2, (n[1] + n[3]) / 2), label))
            }
            if (hits.isEmpty()) return reply(false, null, "屏幕上没有含「$text」的东西（可以用 ui 先看一眼现在有什么）", false)
            if (hits.size > 1) {
                val list = hits.take(6).mapIndexed { i, h -> "  ${i + 1}. ${h.second} @${h.first[0]},${h.first[1]}" }.joinToString("\n")
                return reply(false, null, "「$text」有 ${hits.size} 处，别替你猜。用坐标点其中一处：\n$list", false)
            }
            val at = hits[0].first
            val r = sh(tapCmd(at[0], at[1], long), 10_000)
            return if (r.code == 0) reply(true, "点了「${hits[0].second}」@${at[0]},${at[1]}", null, false)
            else reply(false, r.out.take(500), "点按没执行：${r.out.take(200)}", false)
        }
        if (!args.has("x") || !args.has("y")) return reply(false, null, "要么给 text，要么给 x,y", false)
        val x = args.optInt("x")
        val y = args.optInt("y")
        val r = sh(tapCmd(x, y, long), 10_000)
        return if (r.code == 0) reply(true, "$x,$y", null, false) else reply(false, r.out.take(500), "点按没执行：${r.out.take(200)}", false)
    }

    private fun tapCmd(x: Int, y: Int, long: Boolean): String =
        if (long) "input swipe $x $y $x $y 700" else "input tap $x $y"

    private fun key(name: String): JSONObject {
        val code = when (name.trim().lowercase()) {
            "back" -> "KEYCODE_BACK"
            "home" -> "KEYCODE_HOME"
            "enter" -> "KEYCODE_ENTER"
            "appswitch", "recents" -> "KEYCODE_APP_SWITCH"
            "menu" -> "KEYCODE_MENU"
            "delete", "backspace" -> "KEYCODE_DEL"
            "tab" -> "KEYCODE_TAB"
            "space" -> "KEYCODE_SPACE"
            "up" -> "KEYCODE_DPAD_UP"
            "down" -> "KEYCODE_DPAD_DOWN"
            "left" -> "KEYCODE_DPAD_LEFT"
            "right" -> "KEYCODE_DPAD_RIGHT"
            "power" -> "KEYCODE_POWER"
            else -> ""
        }
        if (code.isEmpty()) return reply(false, null, "不支持的键「$name」（可：back/home/enter/appswitch/menu/delete/tab/space/方向键/power）", false)
        val r = sh("input keyevent $code", 8_000)
        return if (r.code == 0) reply(true, code, null, false) else reply(false, r.out.take(300), "按键没执行：${r.out.take(200)}", false)
    }

    private fun swipe(args: JSONObject): JSONObject {
        val x = args.optInt("x")
        val y = args.optInt("y")
        val x2 = args.optInt("x2")
        val y2 = args.optInt("y2")
        val cmd = if (x2 > 0 || y2 > 0) {
            "input swipe $x $y $x2 $y2 ${args.optInt("durationMs", 400)}"
        } else {
            val size = screenSize() ?: return reply(false, null, "读不到屏幕尺寸，改用显式坐标", false)
            val cx = size[0] / 2
            val cy = size[1] / 2
            val span = size[1] / 3
            when (args.optString("dir")) {
                // 注意语义：dir=up 是“看更新的内容”=手指往上移 = 内容往下滚。与第 0 层的工具一致。
                "up" -> "input swipe $cx ${cy + span / 2} $cx ${cy - span / 2} 400"
                "down" -> "input swipe $cx ${cy - span / 2} $cx ${cy + span / 2} 400"
                "left" -> "input swipe ${size[0] * 3 / 4} $cy ${size[0] / 4} $cy 400"
                "right" -> "input swipe ${size[0] / 4} $cy ${size[0] * 3 / 4} $cy 400"
                else -> ""
            }
        }
        if (cmd.isEmpty()) return reply(false, null, "要么给 dir，要么给 x,y,x2,y2", false)
        val r = sh(cmd, 12_000)
        return if (r.code == 0) reply(true, cmd, null, false) else reply(false, r.out.take(300), "滑动没执行：${r.out.take(200)}", false)
    }

    private var screen: IntArray? = null

    private fun screenSize(): IntArray? {
        screen?.let { return it }
        val r = sh("wm size", 6_000).out
        val m = Regex("(\\d+)x(\\d+)").find(r) ?: return null
        val pair = intArrayOf(m.groupValues[1].toInt(), m.groupValues[2].toInt())
        screen = pair
        return pair
    }

    private fun type(context: Context, text: String): JSONObject {
        if (text.isEmpty()) return reply(false, null, "没有要输入的文本", false)
        val ascii = text.all { it.code in 32..126 }
        if (ascii) {
            val r = sh("input text ${shellQuote(text)}", 12_000)
            return if (r.code == 0) reply(true, "input text（${text.length} 字符）", null, false)
            else reply(false, r.out.take(300), "输入没执行：${r.out.take(200)}", false)
        }
        // 中文：`input text` 只收 ASCII，这是系统 limit，不是我们偷懒。可行的替代是把文本放进剪贴板再按“粘贴”。
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            ?: return reply(false, null, "这台没有剪贴板服务", false)
        val put = PutClipboard(cm, text)
        // ClipboardManager 主线程用；而这条本身已经在 IO 线程上，所以 post 过去再等它一下
        Handler(Looper.getMainLooper()).post(put)
        if (!put.done.await(3, TimeUnit.SECONDS)) return reply(false, null, "写剪贴板没完成（主线程没响应）", false)
        val r = sh("input keyevent KEYCODE_PASTE", 8_000)
        return if (r.code == 0) reply(true, "已放进剪贴板并按了粘贴（焦点要在输入框里才会真的进文本框）", null, false)
        else reply(false, r.out.take(300), "粘贴键没执行：${r.out.take(200)}", false)
    }

    private class PutClipboard(
        private val cm: ClipboardManager,
        private val text: String
    ) : Runnable {
        val done = CountDownLatch(1)
        override fun run() {
            try {
                cm.setPrimaryClip(ClipData.newPlainText("Pi Studio", text))
            } catch (_: Throwable) {
            }
            done.countDown()
        }
    }

    private fun launch(pkg: String): JSONObject {
        if (!Regex("^[A-Za-z0-9._/]+$").matches(pkg)) return reply(false, null, "包名不合法：「$pkg」", false)
        val cmd = if (pkg.contains('/')) "am start -n $pkg" else "monkey -p $pkg -c android.intent.category.LAUNCHER 1"
        val r = sh(cmd, 15_000)
        val ok = r.code == 0 && !r.out.contains("Error:") && !r.out.contains("No activities")
        // 不要把 monkey 的调试输出当回执（16:12 实测：“bash arg: -p / args: [...]” 把一行回执刷成了十几行）
        return if (ok) reply(true, "已拉起 $pkg", null, false)
        else reply(false, r.out.take(600), "拉不起来：${pkg}", false)
    }

    private fun logs(args: JSONObject): JSONObject {
        val lines = args.optInt("lines", 200).coerceIn(1, 2_000)
        val pkg = args.optString("pkg")
        val pid = if (pkg.isNotEmpty()) sh("pidof $pkg", 6_000).out.trim().split(' ').firstOrNull() else null
        val cmd = if (pkg.isNotEmpty() && pid != null) "logcat -d --pid=$pid -t $lines" else "logcat -d -t $lines"
        val r = sh(cmd, 15_000)
        return if (r.code == 0) reply(true, r.out, null, false) else reply(false, r.out.take(500), "读日志失败：${r.out.take(200)}", false)
    }

    /** 单引号包住，里面的单号换成 '\'' 的老写法；`su -c` 的那端 shell 能正确还原 */
    private fun shellQuote(s: String): String = "'" + s.replace("'", "'\\''") + "'"

    /**
     * 截图：`screencap` → 整数缩放 → JPEG → base64 放在 `image` 字段里带回去。
     *
     * 为什么在手机上压：全屏 PNG 实测 1.4 MB，base64 回电脑要 47 次分段（`shell` 一次最多带 4 万字）；
     * 缩一半 + q60 是一张几十 KB 的图，一次带回。`inSampleSize` 是系统级的廉价缩放，不自己画 Bitmap。
     * 为什么非要图：浮窗挂在别人的窗口上，`uiautomator dump` 只给活动窗口——**没有像素就没法核对一个浮窗长什么样**。
     * 默认 1/2 + q60：读得清界面文字，又不是原图（原图在这里没有用途，只会把隧道堵死）。
     */
    private fun shot(args: JSONObject): JSONObject {
        val scale = args.optInt("scale", 2).coerceIn(1, 4)
        val quality = args.optInt("quality", 60).coerceIn(30, 95)
        val r = sh("screencap -p $TMP_PNG", 15_000)
        if (r.code != 0) return reply(false, r.out.take(300), "截屏没执行：${r.out.take(200)}", false)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(TMP_PNG, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            return reply(false, null, "截出来的图读不出来", false)
        }
        val bmp = BitmapFactory.decodeFile(TMP_PNG, BitmapFactory.Options().apply { inSampleSize = scale })
            ?: return reply(false, null, "缩放到 1/$scale 时解不出图", false)
        val bytes = ByteArrayOutputStream().use { bo ->
            bmp.compress(Bitmap.CompressFormat.JPEG, quality, bo)
            bo.toByteArray()
        }
        val w = bmp.width
        val h = bmp.height
        bmp.recycle()
        runCatching { sh("rm -f $TMP_PNG", 3_000) }   // 不留在手机上：下一次会整体重写，但没必要常驻 1.4 MB
        if (bytes.isEmpty()) return reply(false, null, "压缩后是空的（换 scale/quality 再试）", false)
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        if (b64.length > MAX_IMG) {
            return reply(false, "base64 ${b64.length}", "图还是太大（${bytes.size / 1024}KB）：scale 调大或 quality 调低", false)
        }
        AppLog.note("截图 ${w}x$h · JPEG ${bytes.size / 1024}KB（scale=1/$scale q=$quality）")
        return reply(
            true,
            "${bounds.outWidth}x${bounds.outHeight} → ${w}x$h · JPEG ${bytes.size / 1024}KB",
            null,
            false
        ).put("image", b64)
    }

    private fun reply(ok: Boolean, output: String?, error: String?, needsRoot: Boolean): JSONObject {
        val o = JSONObject().put("ok", ok)
        if (output != null) o.put("output", output)
        if (error != null) o.put("error", error)
        if (needsRoot) o.put("needsRoot", true)
        return o
    }
}
