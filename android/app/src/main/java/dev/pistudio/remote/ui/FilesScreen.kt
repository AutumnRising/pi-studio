@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package dev.pistudio.remote.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pistudio.remote.app.AppLocals
import dev.pistudio.remote.net.FileEntry
import dev.pistudio.remote.net.fmtSize
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 文件页（第二个 tab）：项目 → 目录 → 文本文件，能改能存、能上传下载。
 * 一切读写都只在电脑的项目列表内进行，越界由服务端拦下。
 */
@Composable
fun FilesScreen() {
    val store = AppLocals.store
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var sheet by remember { mutableStateOf<Pair<String, List<SheetItem>>?>(null) }
    var mkdirName by remember { mutableStateOf<String?>(null) }
    var renameEntry by remember { mutableStateOf<Pair<String, String>?>(null) }
    var pendingDownload by remember { mutableStateOf<Pair<String, String>?>(null) }
    var pendingUpload by remember { mutableStateOf<String?>(null) }

    val downloadLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream")
    ) { uri ->
        val target = pendingDownload ?: return@rememberLauncherForActivityResult
        if (uri == null) {
            pendingDownload = null
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            try {
                val bytes = store.downloadFile(target.first)
                context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                store.toast("已导出 ${target.second}")
            } catch (e: Exception) {
                store.toast(e.message ?: "下载失败")
            }
            pendingDownload = null
        }
    }

    val uploadLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val dir = pendingUpload ?: return@rememberLauncherForActivityResult
        if (uri == null) {
            pendingUpload = null
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            try {
                val name = displayName(context, uri)
                val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                if (bytes == null) {
                    store.toast("读不到这个文件")
                } else {
                    store.uploadFile(dir, name, bytes)
                    store.loadFiles(dir)
                    store.toast("已上传 $name")
                }
            } catch (e: Exception) {
                store.toast(e.message ?: "上传失败")
            }
            pendingUpload = null
        }
    }

    val content = store.fileContent
    if (content != null) {
        FileEditor(content)
        return
    }

    if (!store.permissions.files) {
        Column(Modifier.fillMaxSize()) {
            PiTopBar(title = "文件")
            EmptyState(
                icon = Icons.Filled.Lock,
                title = "手机上还没开放文件",
                hint = "在电脑上打开：设置 → 手机接入 → 手机权限 → 文件。手机只能收紧权限，不能自己提权。"
            )
        }
        return
    }

    val list = store.fileList
    Column(Modifier.fillMaxSize()) {
        PiTopBar(
            title = if (list?.path.isNullOrEmpty()) "文件" else basename(list?.path ?: ""),
            subtitle = list?.path?.ifEmpty { "选择项目" } ?: "",
            // 只要打开了目录就必须能回去。以前只在「子目录」画返回箭头，项目根给的是 null——
            // 而项目根恰恰是最容易停住的地方：那儿既没箭头，系统返回又没接上，直接退出整个应用。
            onBack = if (list?.path.isNullOrEmpty()) null else {{ store.filesUp() }},
            actions = {
                if (list?.path.isNullOrEmpty()) {
                    IconText(Icons.Filled.Add, "绑定磁盘文件夹", { store.dirPicker = true })
                }
                if (!list?.path.isNullOrEmpty()) {
                    IconText(Icons.Filled.CreateNewFolder, "新建文件夹", { mkdirName = "" })
                    IconText(Icons.Filled.UploadFile, "上传", {
                        pendingUpload = list?.path ?: ""
                        uploadLauncher.launch(arrayOf("*/*"))
                    })
                }
                RefreshButton { store.loadFiles(store.fileList?.path ?: "") }
            }
        )

        if (store.fileLoading && list == null) {
            LoadingBlock()
        } else if (list == null || list.path.isEmpty()) {
            LazyColumn(
                Modifier
                    .fillMaxSize()
                    .padding(horizontal = Pi.PagePad),
                verticalArrangement = Arrangement.spacedBy(Pi.Gap)
            ) {
                item { SectionLabel("项目") }
                item {
                    Panel {
                        store.library.projects.forEachIndexed { index, project ->
                            ListRow(
                                title = project.name,
                                caption = shortPath(project.path),
                                leading = {
                                    Icon(Icons.Filled.Folder, null, tint = Pi.Text3, modifier = Modifier.size(19.dp))
                                },
                                onClick = { store.loadFiles(project.path) }
                            )
                            if (index < store.library.projects.lastIndex) RowDivider()
                        }
                    }
                }
                if (store.library.projects.isEmpty()) {
                    item {
                        EmptyState(
                            icon = Icons.Filled.Folder,
                            title = "电脑上还没有项目",
                            hint = "回「对话」页新建对话并绑定一个磁盘文件夹。"
                        )
                    }
                }
                item { Spacer(Modifier.height(16.dp)) }
            }
        } else {
            LazyColumn(Modifier.fillMaxSize()) {
                if (list.parent.isNotEmpty()) {
                    item {
                        ListRow(
                            title = "..",
                            subtitle = "上一级",
                            onClick = { store.loadFiles(list.parent) },
                            trailing = {}
                        )
                    }
                }
                items(list.entries) { entry ->
                    FileRow(
                        entry = entry,
                        onClick = {
                            if (entry.dir) store.loadFiles(entry.path) else store.openFile(entry.path)
                        },
                        onLong = {
                            sheet = entry.name to entryMenu(
                                store = store,
                                entry = entry,
                                onRename = { renameEntry = it },
                                onDownload = { target ->
                                    pendingDownload = target
                                    downloadLauncher.launch(basename(target.second))
                                }
                            )
                        }
                    )
                }
                item { Spacer(Modifier.height(20.dp)) }
            }
        }
    }

    sheet?.let { (title, items) -> ActionSheet(title, items) { sheet = null } }
    mkdirName?.let {
        InputDialog(
            title = "新建文件夹",
            label = list?.path ?: "",
            initial = "",
            confirm = "创建",
            onConfirm = { name ->
                mkdirName = null
                if (name.isNotEmpty() && list != null) {
                    store.makeDirectory(joinLinux(list.path, name))
                }
            },
            onDismiss = { mkdirName = null }
        )
    }
    renameEntry?.let { (path, name) ->
        InputDialog(
            title = "改名",
            label = shortPath(path),
            initial = name,
            onConfirm = { next ->
                renameEntry = null
                if (next.isNotEmpty()) store.renameFile(path, next)
            },
            onDismiss = { renameEntry = null }
        )
    }
}

@Composable
private fun FileRow(entry: FileEntry, onClick: () -> Unit, onLong: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLong)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            if (entry.dir) Icons.Filled.Folder else Icons.Filled.Description,
            null,
            tint = Pi.Text3,
            modifier = Modifier.size(19.dp)
        )
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(entry.name, style = Pi.Body, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val detail = if (entry.dir) "" else listOf(
                fmtSize(entry.size),
                if (entry.mtime > 0) SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US).format(Date(entry.mtime)) else ""
            ).filter { it.isNotEmpty() }.joinToString(" · ")
            if (detail.isNotEmpty()) Text(detail, style = Pi.Caption)
        }
    }
}

private fun entryMenu(
    store: dev.pistudio.remote.app.Store,
    entry: FileEntry,
    onRename: (Pair<String, String>) -> Unit,
    onDownload: (Pair<String, String>) -> Unit
): List<SheetItem> {
    val items = ArrayList<SheetItem>()
    if (!entry.dir) {
        items += SheetItem("导出到手机") { onDownload(entry.path to entry.name) }
    }
    items += SheetItem("改名") { onRename(entry.path to entry.name) }
    items += SheetItem("删除", danger = true, hint = if (entry.dir) "仅限空目录" else "进回收站") {
        store.deleteFile(entry.path)
    }
    return items
}

/**
 * 打开的文件：**只读预览**（`.md` 渲染成文档，其他文本逐行）+ 复制。
 *
 * 这里以前有个「编辑」，2026-12-12 他点一下就闪退，然后说「用不到，删掉吧，能复制就行了」。
 * **删干净而不是修小**：整份编辑必然要把整篇塞进一个输入框，而那正是崩溃的来源
 * （`Can't represent a width of 0 and height of 307985 in Constraints`）；而且保存是整份写回，
 * 手机上只看到前半就存，后半会被默默抹掉。要改文件在电脑上改；手机上给两样：看、复制（整份 + 长按某一段）。
 */
@Composable
private fun FileEditor(content: dev.pistudio.remote.net.FileContent) {
    val store = AppLocals.store
    val context = androidx.compose.ui.platform.LocalContext.current
    var choosing by remember(content.path) { mutableStateOf(false) }
    // 选择文字期间，系统返回键 = 退出选择，**不是退出这一页**（和会话页同一条规则：白选了就太亏）
    BackHandler(enabled = choosing) { choosing = false }
    val ext = content.name.substringAfterLast('.', "").lowercase()
    val isMarkdown = ext == "md" || ext == "markdown" || ext == "mdx"

    Column(
        Modifier
            .fillMaxSize()
    ) {
        PiTopBar(
            title = content.name,
            subtitle = when {
                content.binary -> "二进制文件"
                choosing -> "选择文字中 · 拖手柄选出要的那段，再点弹出的「复制」"
                content.truncated -> "内容过长，只显示开头"
                else -> fmtSize(content.size) + " · 只读"
            },
            onBack = { store.closeFile() },
            actions = {
                if (!content.binary) {
                    // 两个入口：整份复制（一键）与选一段（要拖手柄的才需要模式）
                    IconText(
                        if (choosing) Icons.Filled.Check else Icons.Filled.Tune,
                        if (choosing) "退出选择" else "选择文字",
                        onClick = { choosing = !choosing }
                    )
                    IconText(
                        Icons.Filled.ContentCopy,
                        "复制全文",
                        {
                            copyText(context, content.text)
                            store.toast("已复制整份 · " + fmtSize(content.size))
                        }
                    )
                }
            }
        )
        if (content.binary) {
            EmptyState(
                icon = Icons.Filled.Description,
                title = "这是二进制文件",
                hint = "长按文件可以导出到手机，再用手机里的应用打开（Word/PDF 这类文件由那些应用负责）。"
            )
        } else if (isMarkdown) {
            // 选择期间不再挂「长按复制这一段」：那个 combinedClickable 会和拖动选择抢同一批手势
            // （会话页同样的问题，他 13:40 报的就是抢手势）。要复制整段等退出选择后再长按。
            Selectable(choosing) { DocBlocks(content.text, copyOnLong = !choosing) }
        } else {
            Selectable(choosing) { DocLines(content.text, isCodeish(content.name)) }
        }
    }
}

/** 把一块还原成纯文本，用来「长按复制这一段」。 */
private fun blockPlain(block: MdBlock): String = when (block) {
    is MdBlock.Heading -> block.text
    is MdBlock.Paragraph -> block.text
    is MdBlock.Quote -> block.text
    is MdBlock.Bullet -> block.text
    is MdBlock.Code -> block.code
    is MdBlock.Table -> (listOf(block.header) + block.rows).joinToString("\n") { it.joinToString(" | ") }
    is MdBlock.Image -> block.path
    MdBlock.Divider -> ""
}

/** Markdown 文档：逐块渲染。长段落/代码块先切成小段，避免单块本身太高。 */
@Composable
private fun DocBlocks(text: String, copyOnLong: Boolean = true) {
    val store = AppLocals.store
    val context = androidx.compose.ui.platform.LocalContext.current
    val blocks = remember(text) {
        splitMarkdown(text).flatMap { block ->
            when (block) {
                is MdBlock.Paragraph ->
                    if (block.text.length <= CHUNK) listOf(block)
                    else block.text.chunked(CHUNK).map { MdBlock.Paragraph(it) }

                is MdBlock.Code ->
                    if (block.code.length <= CHUNK) listOf(block)
                    else block.code.chunked(CHUNK).map { MdBlock.Code(block.lang, it) }

                else -> listOf(block)
            }
        }
    }
    LazyColumn(
        Modifier
            .fillMaxSize()
            .padding(horizontal = Pi.PagePad),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = PaddingValues(vertical = Pi.PagePad)
    ) {
        items(blocks.size) { index ->
            val block = blocks[index]
            val plain = blockPlain(block)
            Column(
                Modifier
                    .fillMaxWidth()
                    .then(
                        if (plain.isBlank() || !copyOnLong) Modifier else Modifier.combinedClickable(onClick = {}, onLongClick = {
                            copyText(context, plain)
                            store.toast("已复制这一段 · " + fmtSize(plain.length.toLong()))
                        })
                    )
            ) { MdBlockView(block) }
        }
    }
}

/** 单块再切小段：一个超长段落/代码块本身也可能高到撑爆约束（30 万像素级就抛）。 */
private const val CHUNK = 2_400

/** 代码类后缀用等宽字体；文档类保持正文字体。 */
private fun isCodeish(name: String): Boolean {
    val ext = name.substringAfterLast('.', "").lowercase()
    return ext in setOf(
        "ts", "tsx", "mts", "js", "jsx", "cjs", "mjs", "json", "jsonc", "kt", "kts", "java",
        "py", "go", "rs", "c", "h", "cpp", "hpp", "cs", "rb", "php", "sh", "bash", "bat", "cmd",
        "ps1", "mjs", "css", "scss", "html", "xml", "yml", "yaml", "toml", "ini", "conf", "gradle", "lock"
    )
}

/** 普通文本/代码：逐行渲染（一行一块），长文件也不崩。 */
@Composable
private fun DocLines(text: String, mono: Boolean) {
    val lines = remember(text) { text.split("\n") }
    val style = if (mono) Pi.Small.copy(fontFamily = FontFamily.Monospace) else Pi.Small
    LazyColumn(
        Modifier
            .fillMaxSize()
            .padding(horizontal = Pi.PagePad),
        contentPadding = PaddingValues(vertical = Pi.PagePad)
    ) {
        items(lines.size) { index ->
            // 空行要给个空字符，否则 LazyColumn 里那一行高度为 0，看上去代码错位
            Text(lines[index].ifEmpty { " " }, style = style, color = Pi.Text)
        }
    }
}

private fun displayName(context: android.content.Context, uri: Uri): String {
    var name = uri.lastPathSegment ?: "file.txt"
    name = name.substringAfterLast('/')
    try {
        val cursor = context.contentResolver.query(uri, null, null, null, null)
        cursor?.use {
            val index = it.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
            if (index >= 0 && it.moveToFirst()) name = it.getString(index)
        }
    } catch (_: Exception) {
    }
    return name.ifBlank { "file.txt" }
}

private fun joinLinux(base: String, name: String): String {
    val separator = if (base.contains('\\')) '\\' else '/'
    return base.trimEnd('/', '\\') + separator + name
}
