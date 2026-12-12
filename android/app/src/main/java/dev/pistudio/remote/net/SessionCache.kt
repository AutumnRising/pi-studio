package dev.pistudio.remote.net

import android.content.Context
import dev.pistudio.remote.app.AppLog
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 本机会话记录：这台手机**收到过**的消息，一个会话一份本地文件。
 *
 * 为什么要有：pi 的 `session.messages` 只给「最近一次压缩（compaction）之后」的投影，
 * 一压缩，更早的消息接口就不再返回（jsonl 文件里还在，桌面读文件能看到）。手机在压缩之前
 * 已经见过那些消息 —— 存在本机就能继续往上翻，不用怕被压缩掉。
 *
 * 2026-12-08 重做，因为旧写法有三处让它在关键时刻靠不住（用户报「明明收到过却看不到」）：
 * 1. 文件名里带**电脑地址**：重新配对、换隧道地址、端口一变，整份记录就成了孤儿——文件还在、
 *    还在被统计进「几个会话」，但这条会话再也查不到它。地址本来就会变，不该拿它当"是哪台电脑"。
 * 2. 每次回读都把整份序列化成一个大 JSON 数组**整个重写**：上千条就是每次写几 MB。
 * 3. 上限按条数从**最前面**砍，砍掉的正好是大家想翻的那一段。
 *
 * 现在：
 * - 格式是 **JSON Lines**（头一行 `{v:2,session:…}`，之后一条消息一行），**只追加不重写**；
 *   半截的最后一行读的时候跳过，写坏了也不影响读（和电脑端 jsonl 一样的取向）。
 * - 文件名只按**会话路径**算；文件头里记着路径与见过的地址。
 * - 查不到当前键时按内容**认领**旧记录：v2 文件头里的路径相同，或 v1 老文件（纯数组、没头）
 *   与当前窗口有相同的消息指纹 → 认定是同一条会话换了键，改成新键继续用。
 * - 上限改成按**体积**，并且只在这种情况下才重写（保留最新的），不做静默截断。
 *
 * 显示规则不变：**只把比服务端窗口更早的接在前面**，窗口内一律以服务端为准——
 * 电脑上删掉、回退、改写过的消息不会被我「复活」。改的是怎么存，不是这条。
 */
class SessionCache(private val context: Context) {

    private val dir = File(context.filesDir, "sess-cache").apply { mkdirs() }

    /** 单个会话最多占多少空间。到边只重写一次、保留最近的，不会像旧版那样按条数从最前面悄悄砍掉 */
    private val maxBytes = 24L * 1024 * 1024

    private fun hash(s: String): String {
        val d = java.security.MessageDigest.getInstance("SHA-1").digest(s.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder()
        for (i in 0 until 12) sb.append(String.format("%02x", d[i]))
        return sb.toString()
    }

    /** v2 的文件名只取决于会话路径——换地址、重连、换隧道都不该把它冲掉 */
    private fun fileFor(sessionPath: String): File = File(dir, hash("v2|" + sessionPath) + ".jsonl")

    /** 文件头；旧格式（纯数组）返回 null */
    private fun header(f: File): JSONObject? = try {
        f.bufferedReader().use { r ->
            val first = r.readLine() ?: return null
            if (!first.startsWith("{\"v\"")) null else JSONObject(first)
        }
    } catch (e: Exception) {
        null
    }

    private fun readLines(f: File): List<Msg> = try {
        val out = ArrayList<Msg>()
        f.forEachLine { line ->
            if (line.isEmpty() || line[0] != '{') return@forEachLine
            if (line.startsWith("{\"v\"")) return@forEachLine
            try {
                val o = JSONObject(line)
                if (o.has("role")) out += Msg.from(o, true)
            } catch (_: Exception) {
                // 半截行、坏行：跳过，不能让一条坏记录挡住整段历史
            }
        }
        out
    } catch (e: Exception) {
        AppLog.w("本机记录读取失败，忽略", e)
        emptyList()
    }

    /** v1 老格式：整个文件是一个消息数组，没有文件头，也就没有路径可对照 */
    private fun readLegacy(f: File): List<Msg> = try {
        val a = JSONArray(f.readText(Charsets.UTF_8))
        (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let { Msg.from(it, true) } }
    } catch (_: Exception) {
        emptyList()
    }

    /**
     * 找出「其实属于这条会话、只是存在别的键下」的历史记录，全部并进来。
     *
     * 判据只有一个：**与当前窗口有相同的消息指纹**（[Msg.key] = 角色+时间戳+内容哈希，
     * 跨会话撞上的可能性可以忽略）。为什么不用"路径相同"或"最近改过"来认：
     * 路径相同的可能是另一台电脑的同名项目，按时间猜会把不相干的对话接进来——
     * 猜错的代价比"看不到"更大。反过来，只要有一条消息指纹相同，就一定是同一条会话。
     *
     * 为什么是「全部」而不是「重叠最多的那一个」：用户手机上正是「当前地址一份 +
     * 更早地址若干份」，只挑最好的一份会把它其余的记录继续留在外面（2026-12-08 差点这么写）。
     *
     * @return 要并入的消息 + 已经认领掉的文件（调用方负责并入后删除）
     */
    private fun collectForeign(sessionPath: String, fresh: List<Msg>): Pair<List<Msg>, List<File>> {
        val files = dir.listFiles { f: File ->
            f.isFile && !f.name.endsWith(".tmp") && f != fileFor(sessionPath)
        } ?: return emptyList<Msg>() to emptyList()
        val windowKeys = fresh.mapTo(HashSet()) { it.key }
        val extra = ArrayList<Msg>()
        val taken = ArrayList<File>()
        for (f in files) {
            val msgs = if (header(f) != null) readLines(f) else readLegacy(f)
            val hit = msgs.any { it.key.isNotEmpty() && windowKeys.contains(it.key) }
            if (!hit) continue
            extra += msgs
            taken += f
        }
        return extra to taken
    }

    /**
     * 与服务端窗口合并，并把这条会话补齐到本机记录里。
     *
     * @return 要显示的列表（旧的在前）+ 从本机补进来的条数
     */
    fun merge(sessionPath: String, fresh: List<Msg>, enabled: Boolean): Pair<List<Msg>, Int> {
        if (sessionPath.isEmpty()) return fresh to 0
        if (!enabled) {
            fileFor(sessionPath).delete()
            return fresh to 0
        }
        return try {
            val f = fileFor(sessionPath)
            // 只在稳定键下还没有记录时扫一次目录认领旧记录：新代码只会往稳定键写，
            // 迁移一次就再也不会有旧格式文件出现，所以没必要每次回读都全目录重扫
            // （这条会话的记录有 400 多 KB，全扫一遍等于每次刷新多读几 MB）。
            if (!f.isFile || f.length() == 0L) {
                val (foreign, adopted) = collectForeign(sessionPath, fresh)
                if (foreign.isNotEmpty()) writeFresh(f, sessionPath, foreign, emptySet())
                for (old in adopted) old.delete()
            }

            val stored = readLines(f)
            val seen = HashSet<String>()
            for (m in stored) if (m.key.isNotEmpty()) seen.add(m.key)
            writeFresh(f, sessionPath, fresh, seen)

            val floor = fresh.map { it.timestamp }.filter { it > 0L }.minOrNull() ?: Long.MAX_VALUE
            val windowKeys = fresh.mapTo(HashSet()) { it.key }
            val older = ArrayList<Msg>()
            val taken = HashSet<String>()
            for (m in stored) {
                // 必须真的更早，而且不能已经在窗口里（窗口内以服务端为准）；
                // 时间戳为 0 的条目证明不了先后，不接
                if (m.timestamp in 1 until floor && m.key.isNotEmpty() &&
                    !windowKeys.contains(m.key) && taken.add(m.key)
                ) {
                    older += m
                }
            }
            older.sortBy { it.timestamp }
            val merged = if (older.isEmpty()) fresh else older + fresh
            if (f.length() > maxBytes) trimToBudget(f, sessionPath, merged)
            merged to older.size
        } catch (e: Exception) {
            AppLog.w("本机记录合并失败，按无记录处理", e)
            fresh to 0
        }
    }

    /** 追加还没写过的消息；返回追加了几条（-1 = 没有新内容） */
    private fun writeFresh(f: File, sessionPath: String, msgs: List<Msg>, seen: Set<String>): Int {
        val add = ArrayList<Msg>()
        val mine = HashSet(seen)
        for (m in msgs) {
            if (m.key.isEmpty() || !mine.add(m.key)) continue
            add += m
        }
        if (add.isEmpty()) return -1
        val sb = StringBuilder()
        if (!f.isFile || f.length() == 0L) {
            sb.append(JSONObject().put("v", 2).put("session", sessionPath)).append('\n')
        }
        for (m in add) sb.append(m.toJson().toString()).append('\n')
        val out = java.io.FileOutputStream(f, f.isFile && f.length() > 0L)
        out.use { it.write(sb.toString().toByteArray(Charsets.UTF_8)) }
        return add.size
    }

    /** 只有超预算才重写一次，保留最新的；界面据此能说「更早的不在本机」 */
    private fun trimToBudget(f: File, sessionPath: String, all: List<Msg>) {
        val keep = ArrayList<Msg>()
        var bytes = 0L
        for (m in all.sortedByDescending { it.timestamp }) {
            bytes += m.text.length + m.thinking.length + 96
            if (bytes > maxBytes) break
            keep += m
        }
        keep.reverse()
        if (f.exists()) f.delete()
        // 删掉重建时路径要照写回去——文件头是「这条记录属于哪条会话」的唯一依据
        writeFresh(f, sessionPath, keep, emptySet())
    }

    /** 会话数 / 消息条数 / 占用字节 */
    fun stats(): Triple<Int, Int, Long> {
        val files = dir.listFiles { f: File -> f.isFile && !f.name.endsWith(".tmp") }
            ?: return Triple(0, 0, 0L)
        var count = 0
        var bytes = 0L
        for (f in files) {
            bytes += f.length()
            count += if (header(f) != null) readLines(f).size else readLegacy(f).size
        }
        return Triple(files.size, count, bytes)
    }

    fun clear() {
        dir.listFiles()?.forEach { it.delete() }
    }

    private companion object {
        const val TAG = "pi-remote"
    }
}
