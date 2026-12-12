@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package dev.pistudio.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.FolderOpen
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pistudio.remote.app.AppLocals
import dev.pistudio.remote.app.DeleteTarget
import dev.pistudio.remote.app.RenameTarget
import dev.pistudio.remote.net.PaneInfo
import dev.pistudio.remote.net.ProjectInfo
import dev.pistudio.remote.net.SessionInfo

/**
 * 会话列表（侧边栏）：电脑上打开着的对话 + 按项目分组的历史会话。
 * 长按任意一条出动作面板：改名 / 在电脑上关窗 / 删除记录。
 *
 * 3.1 起从第一个页签挪进抽屉，`onPick` 用来在选中会话后把抽屉收起。
 */
@Composable
fun ChatsScreen(onPick: () -> Unit = {}) {
    val store = AppLocals.store
    var query by remember { mutableStateOf("") }
    // 默认只展开最近使用的那个项目；其余点开再看
    var expanded by remember { mutableStateOf(listOf<String>()) }
    var groupInit by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<Pair<String, List<SheetItem>>?>(null) }

    LaunchedEffect(Unit) {
        if (store.panes.isEmpty()) store.refreshState(silent = true)
        if (store.library.sessions.isEmpty()) store.refreshLibrary()
    }

    Column(Modifier.fillMaxSize()) {
        PiTopBar(
            title = "对话",
            subtitle = if (store.isDown()) "连不上电脑，显示的是上次的内容" else AppLocals.prefs.deviceLabel,
            actions = {
                RefreshButton {
                    store.refreshState()
                    store.refreshLibrary()
                }
                AddButton { store.newChatPicker = true }
            }
        )

        val sessions = remember(store.library, query) {
            val needle = query.trim().lowercase()
            store.library.sessions.filter {
                needle.isEmpty() ||
                    it.title.lowercase().contains(needle) ||
                    it.preview.lowercase().contains(needle) ||
                    basename(it.cwd).lowercase().contains(needle)
            }
        }
        val openPanes = store.panes
        // 同一个会话不要在两处各出现一次：已经在「打开的对话」里的那条，就从项目分组里去掉。
        // 判据是会话文件路径（长按菜单 `sessionMenu` 认的也是它，两边必须同一把尺子）；
        // 路径先统一分隔符再裁尾部斜杠、统一大小写，空路径（还没落盘的新对话）不参与去重。
        // 不丢功能：打开项的长按菜单（`paneMenu`）本来就含重命名/删除/在电脑上关闭窗口。
        // 搜索时同样去重——那条会话在上方「打开的对话」里照样能看到，出现两遍只会更乱。
        fun pathKey(p: String): String = p.replace('\\', '/').trimEnd('/').lowercase()
        val openFiles = openPanes.map { pathKey(it.sessionFile) }.filter { it.isNotEmpty() }.toSet()
        // 上面那条只该去掉**重复的那一行**，不能去掉**整个项目**：
        // 项目（会话目录）本身要和电脑上一致。上一版把一个项目只剩开着的那条会话时整组抽掉了，
        // 他 00:17 就是看到「GPI」这个目录连本会话的工作目录都不见了。
        // 所以这里算两份：整组（用来显示项目、计数、回退菜单）+ 过滤后的行（不重复）。
        val groups = remember(sessions, openFiles) {
            sessions.groupBy { it.cwd }.mapValues { (_, all) ->
                all to all.filterNot { pathKey(it.file) in openFiles }
            }
        }

        LazyColumn(
            Modifier
                .fillMaxSize()
                .padding(horizontal = Pi.PagePad),
            verticalArrangement = Arrangement.spacedBy(Pi.Gap)
        ) {
            item {
                SearchField(query, { query = it }, "搜索会话、项目")
            }

            if (openPanes.isNotEmpty()) {
                item { SectionLabel("打开的对话 · ${openPanes.size}") }
                item {
                    Panel {
                        openPanes.forEachIndexed { index, pane ->
                            PaneRow(
                                pane = pane,
                                onClick = {
                                    store.enterChat(pane.id)
                                    onPick()
                                },
                                onLong = { sheet = paneMenu(store, pane) }
                            )
                            if (index < openPanes.lastIndex) RowDivider()
                        }
                    }
                }
            }

            if (store.libraryLoading && sessions.isEmpty()) {
                item { LoadingBlock() }
            }

            if (sessions.isEmpty() && !store.libraryLoading) {
                item {
                    EmptyState(
                        icon = Icons.Filled.ChatBubbleOutline,
                        title = if (query.isEmpty()) "还没有会话" else "没有匹配的会话",
                        hint = if (query.isEmpty()) "点右上角 + 在电脑上开一个新对话，或绑定一个磁盘文件夹当项目。" else "",
                        action = if (query.isEmpty()) "新建对话" else "",
                        onAction = { store.newChatPicker = true }
                    )
                }
            }

            if (!groupInit && groups.isNotEmpty()) {
                groupInit = true
                expanded = listOf(groups.keys.first())
            }

            groups.forEach { (cwd, group) ->
                val (all, items) = group
                val key = cwd
                val opened = expanded.contains(key) || query.isNotEmpty()
                item(key = "group-$key") {
                    GroupHeader(
                        name = projectName(store.library.projects, cwd),
                        count = all.size,
                        expanded = opened,
                        onToggle = {
                            expanded = if (opened) expanded - key else expanded + key
                        }
                    )
                }
                if (opened) {
                    item(key = "rows-$key") {
                        Panel {
                            items.forEachIndexed { index, session ->
                                SessionRow(
                                    session = session,
                                    onClick = {
                                        store.openSession(session.file, session.cwd, session.title)
                                        onPick()
                                    },
                                    onLong = {
                                        sheet = sessionMenu(store, session, openPanes)
                                    }
                                )
                                if (index < items.lastIndex) RowDivider()
                            }
                            // 被抽掉的那些不是没了，是在上方「打开的对话」里 —— 写出来，项目就不能是个空壳。
                            // 这一行还是可点（打开那条会话）/ 可长按（那条会话的菜单），功能不丢。
                            if (all.size > items.size) {
                                val hidden = all.first { pathKey(it.file) in openFiles }
                                if (items.isNotEmpty()) RowDivider()
                                OpenedElsewhereRow(
                                    text = when {
                                        items.isEmpty() && all.size == 1 -> "这个会话在上方「打开的对话」里"
                                        items.isEmpty() -> "这些会话都在上方「打开的对话」里（${all.size} 个）"
                                        else -> "另有 ${all.size - items.size} 个在上方「打开的对话」里"
                                    },
                                    onClick = {
                                        store.openSession(hidden.file, hidden.cwd, hidden.title)
                                        onPick()
                                    },
                                    onLong = { sheet = sessionMenu(store, hidden, openPanes) }
                                )
                            }
                        }
                    }
                }
            }

            item { Spacer(Modifier.height(16.dp)) }
        }
    }

    sheet?.let { (title, items) ->
        ActionSheet(title, items) { sheet = null }
    }
}

/**
 * 对话页签在「还没打开任何会话」时的主页。
 * 会话列表在侧边栏，所以这里只给两个入口，不放第二份列表（同屏两份列表会让人分不清在哪）。
 */
@Composable
fun ChatsHome(onOpenDrawer: () -> Unit) {
    val store = AppLocals.store
    Column(Modifier.fillMaxSize()) {
        PiTopBar(
            title = "对话",
            subtitle = if (store.isDown()) "连不上电脑，显示的是上次的内容" else AppLocals.prefs.deviceLabel,
            actions = {
                RefreshButton {
                    store.refreshState()
                    store.refreshLibrary()
                }
                AddButton { store.newChatPicker = true }
            }
        )
        Box(Modifier.fillMaxSize().padding(horizontal = Pi.PagePad), contentAlignment = Alignment.Center) {
            EmptyState(
                icon = Icons.Filled.ChatBubbleOutline,
                title = "还没打开会话",
                hint = "从左上角的菜单挑一个会话，或者新建一个对话。",
                action = "打开会话列表",
                onAction = onOpenDrawer
            )
        }
    }
}

@Composable
private fun PaneRow(pane: PaneInfo, onClick: () -> Unit, onLong: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLong)
            .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        StatusDot(
            when {
                pane.streaming -> Pi.Accent
                pane.status == "error" -> Pi.Danger
                else -> Pi.Ok
            }
        )
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(
                pane.title,
                style = Pi.Body,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            val detail = listOf(
                pane.projectName,
                if (pane.streaming) "生成中" else "",
                relTime(pane.updatedAt)
            ).filter { it.isNotEmpty() }.joinToString(" · ")
            if (detail.isNotEmpty()) {
                Text(detail, style = Pi.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun SessionRow(session: SessionInfo, onClick: () -> Unit, onLong: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLong)
            .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f)) {
            Text(session.title, style = Pi.Body, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val detail = listOf(
                if (session.messageCount > 0) "${session.messageCount} 条" else "",
                relTime(session.updatedAt)
            ).filter { it.isNotEmpty() }.joinToString(" · ")
            if (detail.isNotEmpty()) {
                Text(detail, style = Pi.Caption)
            }
            if (session.preview.isNotEmpty()) {
                Text(
                    session.preview,
                    style = Pi.Small,
                    color = Pi.Text3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 2.dp)
                )
            }
        }
    }
}

/**
 * 项目还在、会话在上方「打开的对话」里 —— 给一行说明，而不是把整个目录从列表里抹掉。
 * 可点（打开那条会话）、可长按（那条会话的菜单），所以去重不会少功能。
 */
@Composable
private fun OpenedElsewhereRow(text: String, onClick: () -> Unit, onLong: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLong)
            .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(text, style = Pi.Small, color = Pi.Text3)
    }
}

@Composable
private fun GroupHeader(name: String, count: Int, expanded: Boolean, onToggle: () -> Unit) {    Row(
        Modifier
            .fillMaxWidth()
            .clip(Pi.FieldShape)
            .clickable(onClick = onToggle)
            .padding(horizontal = 6.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            if (expanded) Icons.Filled.FolderOpen else Icons.Filled.Folder,
            null,
            tint = Pi.Text3,
            modifier = Modifier.size(17.dp)
        )
        Spacer(Modifier.width(8.dp))
        Text(name, style = Pi.Small.copy(color = Pi.Text2), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.width(6.dp))
        Text("$count", style = Pi.Caption)
    }
}

private fun projectName(projects: List<ProjectInfo>, cwd: String): String {
    val key = cwd.trimEnd('/', '\\').lowercase()
    projects.firstOrNull { it.path.trimEnd('/', '\\').lowercase() == key }?.let { return it.name }
    return basename(cwd)
}

private fun paneMenu(
    store: dev.pistudio.remote.app.Store,
    pane: PaneInfo
): Pair<String, List<SheetItem>> {
    val items = ArrayList<SheetItem>()
    items += SheetItem("打开") { store.enterChat(pane.id) }
    if (pane.sessionFile.isNotEmpty()) {
        items += SheetItem("重命名") {
            store.renameTarget = RenameTarget(pane.sessionFile, pane.title, pane.id)
        }
    }
    items += SheetItem("在电脑上关闭这个窗口") { store.closePane(pane.id) }
    if (pane.sessionFile.isNotEmpty()) {
        items += SheetItem(
            "删除会话记录",
            danger = true,
            hint = "先关窗再进回收站"
        ) { store.deleteTarget = DeleteTarget(pane.sessionFile, pane.title, pane.id) }
    }
    return pane.title to items
}

private fun sessionMenu(
    store: dev.pistudio.remote.app.Store,
    session: SessionInfo,
    openPanes: List<PaneInfo>
): Pair<String, List<SheetItem>> {
    val pane = openPanes.firstOrNull { it.sessionFile == session.file }
    return session.title to listOf(
        SheetItem("打开") { store.openSession(session.file, session.cwd, session.title) },
        SheetItem("重命名") { store.renameTarget = RenameTarget(session.file, session.title, pane?.id) },
        SheetItem(
            "删除会话记录",
            danger = true,
            hint = if (pane != null) "会先关掉窗口" else ""
        ) { store.deleteTarget = DeleteTarget(session.file, session.title, pane?.id) }
    )
}

@Composable
fun NewChatSheet(
    projects: List<ProjectInfo>,
    onProject: (String) -> Unit,
    onBindFolder: () -> Unit,
    onDismiss: () -> Unit
) {
    ActionSheet(
        title = "新建对话",
        items = projects.map { project ->
            SheetItem(project.name, hint = shortPath(project.path)) { onProject(project.id) }
        } + SheetItem("绑定磁盘文件夹…", hint = "新建项目") { onBindFolder() }
    ) { onDismiss() }
}

