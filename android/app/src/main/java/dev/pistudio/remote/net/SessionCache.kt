package dev.pistudio.remote.net

import android.content.Context
import android.util.Log
import org.json.JSONArray
import java.io.File

/**
 * 本机会话缓存。
 *
 * 为什么要有：pi 的 `session.messages` 只给「**最近一次压缩（compaction）之后**」的投影，
 * 一压缩，更早的消息接口就不返回了（jsonl 文件里还在，桌面「历史」页读文件能看到）。
 * 手机在压缩之前已经见过那些消息 —— 在本机存一份，就能继续往上翻，不用怕被压缩掉。
 *
 * 合并规则（关键）：**只把比服务端窗口更早的缓存消息接在前面**，窗口内的全部以服务端为准。
 * 这样电脑上删掉、回退、改写过的消息不会被缓存「复活」——它们一定落在窗口里或窗口之后。
 *
 * 对齐靠 [Msg.key]（角色+时间戳+内容指纹）：服务端给的 id 是位置编号，压缩后会变，不能用。
 *
 * 键是「电脑地址 + 会话文件路径」的哈希：调试期反复配对、甚至换电脑重连是常态，
 * 退出配对**不清缓存**（清了等于功能没做），但两台电脑的路径碰巧一样也不能混在一起。
 */
class SessionCache(private val context: Context) {

    private val dir = File(context.filesDir, "sess-cache").apply { mkdirs() }

    /** 单个会话最多留多少条：再往上手机也翻不到那么多，留多了只是占空间 */
    private val maxKeep = 3000

    private fun fileFor(sessionFile: String): File {
        val d = java.security.MessageDigest.getInstance("SHA-1")
            .digest(sessionFile.toByteArray(Charsets.UTF_8))
        val name = StringBuilder()
        for (i in 0 until 12) name.append(String.format("%02x", d[i]))
        return File(dir, name.toString() + ".json")
    }

    fun load(sessionFile: String): List<Msg> {
        if (sessionFile.isEmpty()) return emptyList()
        return try {
            val f = fileFor(sessionFile)
            if (!f.isFile) return emptyList()
            val a = JSONArray(f.readText(Charsets.UTF_8))
            (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let { Msg.from(it, true) } }
        } catch (e: Exception) {
            // 缓存文件坏了不能影响看消息：丢掉重来
            Log.w(TAG, "缓存读取失败，忽略", e)
            emptyList()
        }
    }

    /**
     * 与服务端返回的列表合并，并把结果写回缓存。
     *
     * @return 要显示的列表（旧的在前）+ 从缓存补进来的条数
     */
    fun merge(sessionFile: String, fresh: List<Msg>, enabled: Boolean): Pair<List<Msg>, Int> {
        if (sessionFile.isEmpty()) return fresh to 0
        if (!enabled) {
            fileFor(sessionFile).delete()
            return fresh to 0
        }
        return try {
            val keys = fresh.mapTo(HashSet()) { it.key }
            // 窗口最早的一条之前才算「压缩掉的历史」；窗口之内一律用服务端的
            val floor = fresh.minOfOrNull { it.timestamp } ?: Long.MAX_VALUE
            val seen = HashSet(keys)
            val older = ArrayList<Msg>()
            for (m in load(sessionFile)) {
                if (m.timestamp < floor && m.key.isNotEmpty() && seen.add(m.key)) older += m
            }
            val merged = if (older.isEmpty()) fresh else older + fresh
            if (!older.isEmpty() || fresh.isNotEmpty()) save(sessionFile, merged)
            merged to older.size
        } catch (e: Exception) {
            Log.w(TAG, "缓存合并失败，按无缓存处理", e)
            fresh to 0
        }
    }

    private fun save(sessionFile: String, msgs: List<Msg>) {
        try {
            val seen = HashSet<String>()
            val arr = JSONArray()
            for (m in msgs.sortedBy { it.timestamp }) {
                if (m.key.isEmpty() || !seen.add(m.key)) continue
                arr.put(m.toJson())
            }
            val keep = if (arr.length() <= maxKeep) arr else {
                JSONArray().apply {
                    for (i in arr.length() - maxKeep until arr.length()) put(arr.get(i))
                }
            }
            // 先写临时文件再改名：中途被杀不会留下半截 JSON
            val f = fileFor(sessionFile)
            val tmp = File(dir, f.name + ".tmp")
            tmp.writeText(keep.toString(), Charsets.UTF_8)
            if (f.exists()) f.delete()
            tmp.renameTo(f)
        } catch (e: Exception) {
            Log.w(TAG, "缓存写入失败", e)
        }
    }

    /** 会话数 / 消息条数 / 占用字节 */
    fun stats(): Triple<Int, Int, Long> {
        val files = dir.listFiles { f: File -> f.isFile && f.name.endsWith(".json") }
            ?: return Triple(0, 0, 0L)
        var count = 0
        var bytes = 0L
        for (f in files) {
            bytes += f.length()
            count += try {
                JSONArray(f.readText(Charsets.UTF_8)).length()
            } catch (e: Exception) {
                0
            }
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
