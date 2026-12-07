package dev.pistudio.remote.net

import org.json.JSONArray
import org.json.JSONObject

/**
 * 服务端返回结构的最小镜像。字段与 `src/shared/types.ts` 的 Remote* 对齐，
 * 只取界面真正用到的；服务端加字段不会让这里崩，缺字段给默认值。
 */

data class DeviceInfo(val id: String, val name: String)

data class Permissions(val manage: Boolean, val files: Boolean, val terminal: Boolean) {
    companion object {
        val none = Permissions(false, false, false)
        fun from(o: JSONObject?): Permissions {
            if (o == null) return none
            return Permissions(o.optBoolean("manage"), o.optBoolean("files"), o.optBoolean("terminal"))
        }
    }
}

data class PaneInfo(
    val id: String,
    val title: String,
    val projectName: String,
    val projectPath: String,
    val status: String,
    val streaming: Boolean,
    val model: String,
    val sessionFile: String,
    val updatedAt: Long
) {
    companion object {
        fun from(o: JSONObject) = PaneInfo(
            id = o.optString("id"),
            title = o.optString("title").ifBlank { "新对话" },
            projectName = o.optString("projectName"),
            projectPath = o.optString("projectPath"),
            status = o.optString("status"),
            streaming = o.optBoolean("streaming"),
            model = o.optString("model"),
            sessionFile = o.optString("sessionFile"),
            updatedAt = o.optLong("updatedAt")
        )
    }
}

data class ProjectInfo(val id: String, val name: String, val path: String) {
    companion object {
        fun from(o: JSONObject) =
            ProjectInfo(o.optString("id"), o.optString("name").ifBlank { o.optString("path") }, o.optString("path"))
    }
}

data class SessionInfo(
    val file: String,
    val cwd: String,
    val title: String,
    val updatedAt: Long,
    val messageCount: Int,
    val model: String,
    val preview: String
) {
    companion object {
        fun from(o: JSONObject) = SessionInfo(
            file = o.optString("file"),
            cwd = o.optString("cwd"),
            title = o.optString("title").ifBlank { "未命名会话" },
            updatedAt = o.optLong("updatedAt"),
            messageCount = o.optInt("messageCount"),
            model = o.optString("model"),
            preview = o.optString("preview")
        )
    }
}

data class Library(val projects: List<ProjectInfo>, val sessions: List<SessionInfo>) {
    companion object {
        fun from(o: JSONObject) = Library(
            projects = o.optJSONArray("projects").toList { ProjectInfo.from(it) },
            sessions = o.optJSONArray("sessions").toList { SessionInfo.from(it) }
        )
    }
}

data class ToolRef(val id: String, val name: String, val status: String)

data class Msg(
    val id: String,
    val role: String,
    val text: String,
    val thinking: String,
    val tools: List<ToolRef>,
    val images: List<String>,
    val timestamp: Long,
    val input: Int,
    val output: Int,
    val cost: Double,
    val noteKind: String,
    /**
     * 稳定指纹：`角色 + 毫秒时间戳 + 内容摘要`。
     *
     * 为什么不用服务端的 id：那是 `a-0 / u-1` 这种**位置编号**，上下文一压缩、
     * 窗口起点一变，同一条消息就换个 id（实测）。本机缓存要跟服务端列表对齐、
     * LazyColumn 也要靠它当 key（id 变了会整列重建、列表会跳），所以自己算一个。
     * 工具只取 id+名字、**不含状态**：状态回填不该改变一条消息的身份。
     */
    val key: String = "",
    /** 这条只来自本机缓存（电脑上已经把它压缩掉了） */
    val fromCache: Boolean = false
) {
    val isUser get() = role == "user"
    val isNote get() = role == "note"
    val isAssistant get() = role == "assistant"

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("role", role)
        put("text", text)
        if (thinking.isNotEmpty()) put("thinking", thinking)
        if (tools.isNotEmpty()) {
            put("tools", JSONArray(tools.map {
                JSONObject().put("id", it.id).put("name", it.name).put("status", it.status)
            }))
        }
        if (images.isNotEmpty()) put("images", JSONArray(images))
        put("timestamp", timestamp)
        if (input > 0 || output > 0 || cost > 0.0) {
            put("usage", JSONObject().put("input", input).put("output", output).put("cost", cost))
        }
        if (noteKind.isNotEmpty()) put("noteKind", noteKind)
    }

    companion object {
        fun from(o: JSONObject, cached: Boolean = false) = Msg(
            id = o.optString("id"),
            role = o.optString("role"),
            text = o.optString("text"),
            thinking = o.optString("thinking"),
            tools = o.optJSONArray("tools").toList {
                ToolRef(it.optString("id"), it.optString("name"), it.optString("status"))
            },
            // images 是站内地址的字符串数组（/api/image/<sha1>），不是对象数组
            images = o.optJSONArray("images").toStringList(),
            timestamp = o.optLong("timestamp"),
            input = o.optJSONObject("usage")?.optInt("input") ?: 0,
            output = o.optJSONObject("usage")?.optInt("output") ?: 0,
            cost = o.optJSONObject("usage")?.optDouble("cost") ?: 0.0,
            noteKind = o.optString("noteKind"),
            key = keyOf(
                o.optString("role"),
                o.optLong("timestamp"),
                o.optString("text"),
                o.optString("thinking"),
                o.optJSONArray("tools").toList {
                    ToolRef(it.optString("id"), it.optString("name"), it.optString("status"))
                },
                o.optJSONArray("images").toStringList()
            ),
            fromCache = cached
        )

        /** 算稳定指纹（见 [Msg.key]） */
        fun keyOf(
            role: String,
            ts: Long,
            text: String,
            thinking: String,
            tools: List<ToolRef>,
            images: List<String>
        ): String {
            val body = text + "\u0001" + thinking + "\u0001" +
                tools.joinToString(",") { it.id + ":" + it.name } + "\u0001" + images.joinToString(",")
            val d = java.security.MessageDigest.getInstance("SHA-1")
                .digest(body.toByteArray(Charsets.UTF_8))
            val sb = StringBuilder(role.take(1) + "-").append(ts).append('-')
            for (i in 0 until 6) sb.append(String.format("%02x", d[i]))
            return sb.toString()
        }
    }
}

data class LiveState(
    val text: String,
    val thinking: String,
    val tools: List<ToolRef>,
    val streaming: Boolean,
    /** 生成中的 token 速率（tok/s）：decode=解码，prefill=预填充；旧版桌面端不带，默认 0 */
    val speeds: Speeds = Speeds(0.0, 0.0)
) {
    companion object {
        val empty = LiveState("", "", emptyList(), false)
        fun from(o: JSONObject) = LiveState(
            text = o.optString("text"),
            thinking = o.optString("thinking"),
            tools = o.optJSONArray("tools").toList {
                // 旧版桌面端不带 status，默认当成进行中（本轮结束它就会进历史块，那里有真实状态）
                ToolRef(it.optString("id"), it.optString("name"), it.optString("status", "running"))
            },
            streaming = o.optBoolean("streaming"),
            speeds = o.optJSONObject("speeds")?.let {
                Speeds(it.optDouble("decode", 0.0), it.optDouble("prefill", 0.0))
            } ?: Speeds(0.0, 0.0)
        )
    }
}

data class Speeds(val decode: Double, val prefill: Double)

/** 上下文占用：手机端对话页那行小字（与电脑右侧边栏同源，pi 的 get_session_stats） */
data class ContextInfo(val tokens: Int, val contextWindow: Int, val percent: Double) {
    companion object {
        fun from(o: JSONObject) = ContextInfo(
            o.optInt("tokens", 0),
            o.optInt("contextWindow", 0),
            o.optDouble("percent", 0.0)
        )
    }
}

data class ModelEntry(val key: String, val name: String, val provider: String, val reasoning: Boolean)

data class PaneModel(
    val paneId: String,
    val title: String,
    val model: String,
    val thinking: String,
    val levels: List<String>,
    val models: List<ModelEntry>
)

data class CapItem(
    val kind: String,
    val id: String,
    val name: String,
    val detail: String,
    val enabled: Boolean,
    val scope: String
)

data class Capabilities(
    val skillsOn: Boolean,
    val pluginsOn: Boolean,
    val mcpOn: Boolean,
    val items: List<CapItem>,
    val projectPath: String
)

data class RemoteSettings(
    val theme: String,
    val sendKey: String,
    val showThinking: Boolean,
    val expandTools: Boolean,
    val enableSkills: Boolean,
    val enablePlugins: Boolean,
    val enableMcp: Boolean,
    val permissions: Permissions
)

data class UsagePoint(val date: String, val tokens: Int, val cost: Double)

data class Usage(
    val totalTokens: Int,
    val totalCost: Double,
    val last7Days: Int,
    val peak: Int,
    val points: List<UsagePoint>
)

data class FileEntry(val name: String, val path: String, val dir: Boolean, val size: Long, val mtime: Long)

data class FileList(val path: String, val parent: String, val root: String, val entries: List<FileEntry>)

data class FileContent(
    val path: String,
    val name: String,
    val size: Long,
    val text: String,
    val binary: Boolean,
    val truncated: Boolean
)

data class DirEntry(val name: String, val path: String, val hint: String)

data class DirListing(val path: String, val parent: String, val entries: List<DirEntry>)

data class UpdateInfo(
    val desktop: String,
    val apkName: String,
    val apkCode: Int,
    val apkSize: Long,
    val hasUpdate: Boolean
)

// —— 小工具：把 JSONArray 变成 List，元素解析失败就跳过（服务端加字段/半截数据不至于整页崩） ——

fun JSONArray?.toStringList(): List<String> {
    if (this == null) return emptyList()
    val out = ArrayList<String>(length())
    for (i in 0 until length()) {
        val s = optString(i)
        if (s.isNotEmpty()) out += s
    }
    return out
}

inline fun <T> JSONArray?.toList(transform: (JSONObject) -> T): List<T> {
    if (this == null) return emptyList()
    val out = ArrayList<T>(length())
    for (i in 0 until length()) {
        val item = optJSONObject(i) ?: continue
        try {
            out += transform(item)
        } catch (_: Exception) {
        }
    }
    return out
}
