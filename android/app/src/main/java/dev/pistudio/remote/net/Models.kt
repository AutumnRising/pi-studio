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
    val noteKind: String
) {
    val isUser get() = role == "user"
    val isNote get() = role == "note"
    val isAssistant get() = role == "assistant"

    companion object {
        fun from(o: JSONObject) = Msg(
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
            noteKind = o.optString("noteKind")
        )
    }
}

data class LiveState(
    val text: String,
    val thinking: String,
    val tools: List<ToolRef>,
    val streaming: Boolean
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
            streaming = o.optBoolean("streaming")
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
