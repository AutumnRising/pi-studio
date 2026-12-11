@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package dev.pistudio.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AdminPanelSettings
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Extension
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pistudio.remote.app.AppLocals

/** 「我的」页与它的子页。 */
@Composable
fun MeScreen() {
    when (AppLocals.store.mePage) {
        "caps" -> CapabilitiesPage()
        "usage" -> UsagePage()
        "settings" -> SettingsPage()
        "cache" -> CachePage()
        else -> MeHome()
    }
}

@Composable
private fun MeHome() {
    val store = AppLocals.store
    val context = LocalContext.current
    val prefs = AppLocals.prefs
    LaunchedEffect(Unit) {
        store.refreshState(silent = true)
        store.checkUpdate(AppLocals.versionCode)
        store.refreshCacheStats()
    }

    LazyColumn(
        Modifier
            .fillMaxSize()
            .padding(horizontal = Pi.PagePad),
        verticalArrangement = Arrangement.spacedBy(Pi.Gap)
    ) {
        item { Spacer(Modifier.height(6.dp)) }
        item {
            Column(
                Modifier
                    .fillMaxWidth()
                    .padding(vertical = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Box(
                    Modifier
                        .size(58.dp)
                        .clip(RoundedCornerShape(18.dp))
                        .background(Pi.AccentSoft),
                    contentAlignment = Alignment.Center
                ) {
                    Text("π", color = Pi.Accent, fontSize = 28.sp, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(10.dp))
                Text(prefs.deviceLabel.ifEmpty { store.panes.size.toString() + " 个对话" }, style = Pi.H2)
                Spacer(Modifier.height(4.dp))
                Text(prefs.baseUrl, style = Pi.Caption, textAlign = TextAlign.Center)
                Spacer(Modifier.height(8.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    // 判据必须是「距最后一次成功同步多久」，不能只问 offline：
                    // 两个循环停摆时没有任何请求会抛错，只看 offline 就会永远写着「已连接」。
                    // 2026-12-11 那个「一直是轮询模式」的报告一直挂着，就是这一行在说谎。
                    modifier = Modifier.clickable { store.retrySync() }
                ) {
                    StatusDot(
                        when {
                            store.offline || store.showStalled() -> Pi.Danger
                            store.streamingBySse -> Pi.Ok
                            else -> Pi.Warn
                        }
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        when {
                            store.offline || store.showStalled() -> "连不上电脑 · 点按重试"
                            store.streamingBySse -> "已连接 · 实时推送"
                            else -> "已连接 · 轮询模式"
                        },
                        style = Pi.Caption
                    )
                }
            }
        }

        item { SectionLabel("手机权限") }
        item {
            Panel {
                PermissionRow(
                    "管理",
                    store.permissions.manage,
                    "改名 / 删除 / 切模型 / 改设置",
                    Icons.Filled.AdminPanelSettings
                )
                RowDivider()
                PermissionRow(
                    "文件",
                    store.permissions.files,
                    "浏览项目、读写文本",
                    Icons.Filled.Folder
                )
                // 终端行已删：手机上明确不开放命令行，摆一行「已开放」反而让人误会
                // （权限字段本身还在 Models.kt，服务端契约不动）
                Box(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 10.dp)
                ) {
                    Text(
                        "手机只能收紧权限，想放开请回电脑：设置 → 手机接入 → 手机权限。",
                        style = Pi.Caption
                    )
                }
            }
        }

        item { SectionLabel("电脑上") }
        item {
            Panel {
                ListRow(
                    title = "技能与插件",
                    subtitle = "技能 / 插件 / MCP / 内置工具开关",
                    leading = { Icon(Icons.Filled.Extension, null, tint = Pi.Text3, modifier = Modifier.size(19.dp)) },
                    onClick = { store.mePage = "caps" }
                )
                RowDivider()
                ListRow(
                    title = "用量",
                    subtitle = "最近 7 天 token 与费用",
                    leading = { Icon(Icons.Filled.BarChart, null, tint = Pi.Text3, modifier = Modifier.size(19.dp)) },
                    onClick = { store.mePage = "usage" }
                )
                RowDivider()
                ListRow(
                    title = "对话设置",
                    subtitle = "思考过程、工具展开、发送键",
                    leading = { Icon(Icons.Filled.Settings, null, tint = Pi.Text3, modifier = Modifier.size(19.dp)) },
                    onClick = { store.mePage = "settings" }
                )
            }
        }

        item { SectionLabel("本机") }
        item {
            val cache = store.cacheStats
            Panel {
                ListRow(
                    title = "会话缓存",
                    subtitle = "电脑上压缩掉的历史，手机上还能往上翻",
                    detail = if (store.cacheOn) "${cache.first} 个 · ${fmtSizeLocal(cache.third)}" else "已关闭",
                    leading = {
                        Icon(Icons.Filled.Folder, null, tint = Pi.Text3, modifier = Modifier.size(19.dp))
                    },
                    onClick = { store.mePage = "cache" }
                )
            }
        }

        item { SectionLabel("关于") }
        item {
            val info = store.update
            Panel {
                ListRow(
                    title = "检查更新",
                    subtitle = "App ${AppLocals.versionName} · 电脑端 ${info?.desktop?.ifEmpty { "—" } ?: "…"}" +
                        (if (info?.apkName?.isNotEmpty() == true) " · 安装包 ${info.apkName}" else ""),
                    detail = when {
                        store.updateChecking -> "检查中…"
                        info?.hasUpdate == true -> "有新版"
                        else -> ""
                    },
                    leading = {
                        Icon(Icons.Filled.SystemUpdate, null, tint = Pi.Text3, modifier = Modifier.size(19.dp))
                    },
                    onClick = {
                        // 发现新版直接开始下载；没新版 Store 会弹一句「当前已是最新版」
                        store.checkUpdate(AppLocals.versionCode, AppLocals.versionName, announce = true) { _ ->
                            openUrl(context, AppLocals.prefs.baseUrl + "/app.apk")
                        }
                    }
                )
                if (info?.hasUpdate == true) {
                    RowDivider()
                    ListRow(
                        title = "下载安装包",
                        subtitle = if (info.apkSize > 0) "${fmtSizeLocal(info.apkSize)}，覆盖安装后配对保留" else "",
                        onClick = {
                            openUrl(context, AppLocals.prefs.baseUrl + "/app.apk")
                        }
                    )
                }
                RowDivider()
                ListRow(
                    title = "退出配对",
                    danger = true,
                    onClick = { store.leave() }
                )
            }
        }
        item { Spacer(Modifier.height(20.dp)) }
    }
}

/** 本机会话缓存：开关、占用、清空 */
@Composable
private fun CachePage() {
    val store = AppLocals.store
    var tick by remember { mutableStateOf(0) }
    var askClear by remember { mutableStateOf(false) }
    LaunchedEffect(tick) {
        store.refreshCacheStats()
    }
    val cache = store.cacheStats
    Column(Modifier.fillMaxSize()) {
        PiTopBar(title = "会话缓存", onBack = { store.mePage = "" })
        LazyColumn(
            Modifier
                .fillMaxSize()
                .padding(horizontal = Pi.PagePad),
            verticalArrangement = Arrangement.spacedBy(Pi.Gap)
        ) {
            item { SectionLabel("留存") }
            item {
                Panel {
                    ToggleRow("缓存会话记录", store.cacheOn) { store.enableCache(it) }
                }
            }
            item {
                Text(
                    "电脑上上下文一压缩，更早的消息接口就不再返回（桌面端也一样）。手机把自己见过的消息" +
                        "存在本机，就能继续往上翻；翻到旧历史时列表里会标出来。" +
                        "只存文字与思考，图片还是回电脑上取。退出配对、断开连接都不会清；要清用下面那个按钮。",
                    style = Pi.Caption
                )
            }
            item { SectionLabel("占用") }
            item {
                Panel {
                    ListRow(title = "会话", subtitle = "${cache.first} 个")
                    RowDivider()
                    ListRow(title = "消息", subtitle = "${cache.second} 条")
                    RowDivider()
                    ListRow(title = "空间", subtitle = fmtSizeLocal(cache.third))
                    RowDivider()
                    ListRow(title = "清空缓存", danger = true, onClick = { askClear = true })
                }
            }
            item { Spacer(Modifier.height(20.dp)) }
        }
    }
    if (askClear) {
        PiDialog(
            title = "清空本机缓存？",
            message = "已缓存的历史记录会从这台手机上删掉（电脑上当前的对话不受影响）。",
            confirm = "清空",
            danger = true,
            onConfirm = {
                store.clearCache()
                askClear = false
                tick++
            },
            onDismiss = { askClear = false }
        )
    }
}

@Composable
private fun PermissionRow(
    name: String,
    granted: Boolean,
    hint: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector
) {
    Row(
        Modifier
            .fillMaxWidth()
            .alpha(if (granted) 1f else 0.5f)
            .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            if (granted) icon else Icons.Filled.Lock,
            null,
            tint = if (granted) Pi.Ok else Pi.Text3,
            modifier = Modifier.size(18.dp)
        )
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(name, style = Pi.Body)
            Text(hint, style = Pi.Caption)
        }
        Tag(
            if (granted) "已开放" else "未授权",
            color = if (granted) Pi.Ok else Pi.Text3,
            bg = if (granted) Pi.OkSoft else Pi.Fill
        )
    }
}

@Composable
private fun CapabilitiesPage() {
    val store = AppLocals.store
    val projectPath = remember(store.chatPaneId, store.library) {
        store.chatPaneId?.let { id -> store.panes.firstOrNull { it.id == id }?.projectPath }
            ?: store.library.projects.firstOrNull()?.path
            ?: ""
    }
    LaunchedEffect(projectPath) { store.loadCapabilities(projectPath) }

    Column(Modifier.fillMaxSize()) {
        PiTopBar(title = "技能与插件", subtitle = basename(projectPath), onBack = { store.mePage = "" })
        val caps = store.capabilities
        if (caps == null) {
            LoadingBlock()
            return
        }
        LazyColumn(
            Modifier
                .fillMaxSize()
                .padding(horizontal = Pi.PagePad),
            verticalArrangement = Arrangement.spacedBy(Pi.Gap)
        ) {
            item { SectionLabel("分类总开关") }
            item {
                Panel {
                    ToggleRow("技能", caps.skillsOn) {
                        store.updateSettings(
                            org.json.JSONObject().put("enableSkills", it)
                        ) { store.loadCapabilities(projectPath) }
                    }
                    RowDivider()
                    ToggleRow("插件", caps.pluginsOn) {
                        store.updateSettings(
                            org.json.JSONObject().put("enablePlugins", it)
                        ) { store.loadCapabilities(projectPath) }
                    }
                    RowDivider()
                    ToggleRow("MCP", caps.mcpOn) {
                        store.updateSettings(
                            org.json.JSONObject().put("enableMcp", it)
                        ) { store.loadCapabilities(projectPath) }
                    }
                }
            }
            item {
                Text(
                    "总开关关闭时子开关保留各自状态但不可操作；改动要等新对话或「重新加载」才生效。",
                    style = Pi.Caption
                )
            }
            val groups = caps.items.groupBy { it.kind }
            groups.forEach { (kind, items) ->
                item { SectionLabel(kindLabel(kind)) }
                item {
                    Panel {
                        items.forEachIndexed { index, item ->
                            val groupOn = when (kind) {
                                "skill" -> caps.skillsOn
                                "plugin" -> caps.pluginsOn
                                "mcp" -> caps.mcpOn
                                else -> true
                            }
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(item.name, style = Pi.Body)
                                    if (item.detail.isNotEmpty()) {
                                        Text(
                                            item.detail,
                                            style = Pi.Caption,
                                            maxLines = 1,
                                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
                                        )
                                    }
                                }
                                Spacer(Modifier.width(10.dp))
                                Toggle(
                                    checked = item.enabled,
                                    enabled = groupOn,
                                    onChange = {
                                        store.setCapability(kind, item.id, item.scope, it, projectPath)
                                    }
                                )
                            }
                            if (index < items.lastIndex) RowDivider()
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(20.dp)) }
        }
    }
}

@Composable
private fun UsagePage() {
    val store = AppLocals.store
    LaunchedEffect(Unit) { store.loadUsage(7) }
    Column(Modifier.fillMaxSize()) {
        PiTopBar(title = "用量", subtitle = "最近 7 天", onBack = { store.mePage = "" })
        val usage = store.usage
        if (usage == null) {
            LoadingBlock()
            return@Column
        }
        LazyColumn(
            Modifier
                .fillMaxSize()
                .padding(horizontal = Pi.PagePad),
            verticalArrangement = Arrangement.spacedBy(Pi.Gap)
        ) {
            item {
                Panel {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(16.dp)
                    ) {
                        StatCell("7 天", fmtTokensLocal(usage.last7Days), Modifier.weight(1f))
                        StatCell("总量", fmtTokensLocal(usage.totalTokens), Modifier.weight(1f))
                        StatCell("费用", fmtCostLocal(usage.totalCost), Modifier.weight(1f))
                    }
                }
            }
            item { SectionLabel("每天") }
            item {
                Panel {
                    Column(Modifier.padding(16.dp)) {
                        val peak = usage.points.maxOfOrNull { it.tokens }?.coerceAtLeast(1) ?: 1
                        usage.points.reversed().forEach { point ->
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    point.date.substringAfter('-').replace('-', '/'),
                                    style = Pi.Caption,
                                    modifier = Modifier.width(52.dp)
                                )
                                Box(
                                    Modifier
                                        .weight(1f)
                                        .height(8.dp)
                                        .clip(RoundedCornerShape(4.dp))
                                        .background(Pi.Fill)
                                ) {
                                    Box(
                                        Modifier
                                            .fillMaxWidth(
                                                // 0 也画一小截会看着像「有量」，直接留空
                                                fraction = if (point.tokens <= 0) 0f else
                                                    (point.tokens.toFloat() / peak).coerceIn(0.02f, 1f)
                                            )
                                            .height(8.dp)
                                            .clip(RoundedCornerShape(4.dp))
                                            .background(Pi.Accent)
                                    )
                                }
                                Spacer(Modifier.width(8.dp))
                                Text(fmtTokensLocal(point.tokens), style = Pi.Caption, modifier = Modifier.width(48.dp))
                            }
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(20.dp)) }
        }
    }
}

@Composable
private fun SettingsPage() {
    val store = AppLocals.store
    LaunchedEffect(Unit) { store.loadSettings() }
    Column(Modifier.fillMaxSize()) {
        PiTopBar(title = "对话设置", onBack = { store.mePage = "" })
        val settings = store.settings
        if (settings == null) {
            LoadingBlock()
            return@Column
        }
        LazyColumn(
            Modifier
                .fillMaxSize()
                .padding(horizontal = Pi.PagePad),
            verticalArrangement = Arrangement.spacedBy(Pi.Gap)
        ) {
            item { SectionLabel("电脑上生效的设置") }
            item {
                Panel {
                    ToggleRow("显示思考过程", settings.showThinking) {
                        store.updateSettings(org.json.JSONObject().put("showThinking", it))
                    }
                    RowDivider()
                    ToggleRow("默认展开工具调用", settings.expandTools) {
                        store.updateSettings(org.json.JSONObject().put("expandTools", it))
                    }
                    RowDivider()
                    ToggleRow("回车发送（否则 Ctrl+Enter）", settings.sendKey == "enter") {
                        store.updateSettings(
                            org.json.JSONObject().put("sendKey", if (it) "enter" else "ctrl-enter")
                        )
                    }
                }
            }
            item {
                Text("这些改动会立刻同步到电脑端 Pi Studio；手机端输入框始终用回车发送。", style = Pi.Caption)
            }
            item { Spacer(Modifier.height(20.dp)) }
        }
    }
}

@Composable
private fun ToggleRow(title: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(title, style = Pi.Body, modifier = Modifier.weight(1f))
        Toggle(checked = checked, onChange = onChange)
    }
}

@Composable
private fun StatCell(label: String, value: String, modifier: Modifier = Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, style = Pi.Body.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold))
        Spacer(Modifier.height(2.dp))
        Text(label, style = Pi.Caption)
    }
}

private fun kindLabel(kind: String) = when (kind) {
    "skill" -> "技能"
    "plugin" -> "插件"
    "mcp" -> "MCP 服务"
    "tool" -> "内置工具"
    else -> kind
}

private fun fmtSizeLocal(bytes: Long) = dev.pistudio.remote.net.fmtSize(bytes)
private fun fmtTokensLocal(value: Int) = fmtTokens(value)
private fun fmtCostLocal(value: Double) = fmtCost(value)
