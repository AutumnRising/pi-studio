@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package dev.pistudio.remote.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
 * 打开的文件：默认是**只读文档预览**，想改再点「编辑」。
 *
 * 为什么默认不是编辑器：`Field`（TextField）会把整篇文本测成**一个**超高元素，
 * 42KB 的 README 就是 30 万像素高，Compose 的约束表示不了直接抛
 * `Can't represent a width of 0 and height of 307985 in Constraints` ——
 * 这就是 2026-12-12 他点文件闪退的原因（不是“某些文件坏了”，是任何足够大的文件都会碰）。
 * 预览改成逐块/逐行的 LazyColumn，只渲染屏上那几条 → 多大都不崩；
 * 整份编辑仍然卡在 `EDIT_LIMIT` 以内：**不是怕崩，是保存会整份写回**，
 * 手机上只看到前半却存回去，等于把后半抹掉了（宁可不给编辑，不可默默丢内容）。
 */
private const val EDIT_LIMIT = 200_000

/** 单块再切小段：一个超长段落/代码块本身也可能高到撑爆约束。 */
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

@Composable
private fun FileEditor(content: dev.pistudio.remote.net.FileContent) {
    val store = AppLocals.store
    var text by remember(content.path, content.text) { mutableStateOf(content.text) }
    var dirty by remember(content.path) { mutableStateOf(false) }
    var editing by remember(content.path) { mutableStateOf(false) }
    var warnedDiscard by remember(content.path) { mutableStateOf(false) }
    val editable = !content.binary && !content.truncated
    val tooBig = text.length > EDIT_LIMIT
    val ext = content.name.substringAfterLast('.', "").lowercase()
    val isMarkdown = ext == "md" || ext == "markdown" || ext == "mdx"

    Column(
        Modifier
            .fillMaxSize()
            .imePadding()
    ) {
        PiTopBar(
            title = content.name,
            subtitle = when {
                content.binary -> "二进制文件"
                content.truncated -> "内容过长，只显示开头（不能直接保存）"
                editing -> "编辑中 · 改完点保存"
                tooBig -> fmtSize(content.size) + " · 手机上只做查看"
                else -> fmtSize(content.size)
            },
            onBack = {
                // 有没保存的改动时，返回不默不作声丢掉：第一次只提醒，再点一次才真的走
                if (editing && dirty && !warnedDiscard) {
                    warnedDiscard = true
                    store.toast("改动还没保存 · 再点一次返回就放弃（或先点保存）")
                } else {
                    store.closeFile()
                }
            },
            actions = {
                if (editable && !editing) {
                    // 不置灰成一个“点了没反应”的钮：太大了也要说出口
                    IconText(
                        Icons.Filled.Edit,
                        if (tooBig) "文件太大，手机上不编辑" else "编辑",
                        {
                            if (tooBig) store.toast(
                                "这个文件 " + fmtSize(content.size) + "，手机上只做查看；要改请在电脑上改"
                            ) else {
                                editing = true
                                warnedDiscard = false
                            }
                        },
                        tint = if (tooBig) Pi.Text3 else Pi.Text2
                    )
                }
                if (editing) {
                    IconText(
                        Icons.Filled.Save,
                        "保存",
                        {
                            store.saveFile(content.path, text)
                            editing = false
                            dirty = false
                        },
                        tint = if (dirty) Pi.Accent else Pi.Text3
                    )
                }
            }
        )
        when {
            content.binary -> EmptyState(
                icon = Icons.Filled.Description,
                title = "这是二进制文件",
                hint = "长按文件可以导出到手机，再用手机里的应用打开（Word/PDF 这类文件由那些应用负贡）。"
            )

            editing -> Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(Pi.PagePad)
            ) {
                Field(
                    value = text,
                    onValueChange = {
                        text = it
                        dirty = true
                    },
                    singleLine = false,
                    maxLines = 4000,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(androidx.compose.ui.graphics.Color.Transparent)
                )
            }

            isMarkdown -> DocBlocks(text)
            else -> DocLines(text, isCodeish(content.name))
        }
    }
}

/** Markdown 文档：逐块渲染。长段落/代码块先切成小段，避免单块本身太高。 */
@Composable
private fun DocBlocks(text: String) {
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
        items(blocks.size) { MdBlockView(blocks[it]) }
    }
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
