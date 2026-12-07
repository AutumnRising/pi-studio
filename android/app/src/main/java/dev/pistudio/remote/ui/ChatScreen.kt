@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package dev.pistudio.remote.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.launch
import dev.pistudio.remote.app.AppLocals
import dev.pistudio.remote.app.ChatState
import dev.pistudio.remote.app.UiRequest
import dev.pistudio.remote.net.Msg
import org.json.JSONObject

/** 待发图片：base64 交给服务端，预览用本地图。 */
data class ImagePick(val base64: String, val mime: String, val uri: Uri, val bytes: Int)

/**
 * 对话页。手机只是遥控器：pi、工具、模型都在电脑上。
 *
 * 生成中补充消息的两种语义与桌面端一致 ——
 * 排队发送 = 带 queue:true（steer，不打断，排在当前工具批次之后）；
 * 打断再发 = 带 interrupt:true（先 abort 再发）。主按钮在生成中始终是「停止」。
 */
@Composable
fun ChatScreen(paneId: String) {
    val store = AppLocals.store
    val context = LocalContext.current
    val chat = store.chat(paneId)
    val pane = store.panes.firstOrNull { it.id == paneId }
    val projectPath = pane?.projectPath ?: ""
    var input by remember(paneId) { mutableStateOf(AppLocals.prefs.draft(paneId)) }
    var picks by remember(paneId) { mutableStateOf(listOf<ImagePick>()) }
    var sheet by remember { mutableStateOf<Pair<String, List<SheetItem>>?>(null) }
    var viewer by remember { mutableStateOf<String?>(null) }
    var showModels by remember { mutableStateOf(false) }
    var showLevels by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var follow by remember(paneId) { mutableStateOf(true) }

    LaunchedEffect(paneId) {
        store.enterChat(paneId)
        store.loadModels(paneId)
    }
    LaunchedEffect(input) { AppLocals.prefs.setDraft(paneId, input) }
    LaunchedEffect(listState) {
        // 只看「用户真的滚完了一下」。跟着 canScrollBackward 一起监听的话，
        // 键盘弹起把视口挤窄也会被判成「在往上翻」，发完消息就不跟到底了。
        snapshotFlow { listState.isScrollInProgress }.collect { moving ->
            if (!moving) follow = !listState.canScrollBackward
        }
    }

    val picker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(4)
    ) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        val added = ArrayList(picks)
        for (uri in uris.take(4 - picks.size)) {
            val encoded = encodeImage(context, uri)
            if (encoded == null) {
                store.toast("这张图读不出来")
                continue
            }
            if (encoded.second > 8 * 1024 * 1024) {
                store.toast("单张图片请控制在 8MB 内")
                continue
            }
            added += ImagePick(encoded.first, "image/jpeg", uri, encoded.second)
        }
        picks = added
    }

    val streaming = chat.live.streaming || (pane?.streaming ?: false)
    val busy = streaming || chat.aborting

    Column(
        Modifier
            .fillMaxSize()
            .imePadding()
    ) {
        PiTopBar(
            title = pane?.title ?: "对话",
            subtitle = listOf(pane?.projectName ?: "", relTime(pane?.updatedAt ?: 0))
                .filter { it.isNotEmpty() }
                .joinToString(" · "),
            onBack = { store.closeChat() },
            actions = {
                IconText(Icons.Filled.MoreVert, "更多", onClick = {
                    sheet = chatMenu(store, paneId, pane?.sessionFile ?: "")
                })
            }
        )

        // 模型 / 思考等级 / 状态
        Row(
            Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = Pi.PagePad)
                .padding(bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Chip(
                text = chat.model.substringAfterLast('/').ifEmpty { "模型" },
                onClick = {
                    showModels = true
                    store.loadModels(paneId)
                }
            )
            if (chat.levels.isNotEmpty()) {
                Chip(
                    text = "思考 " + thinkingLabel(chat.thinking),
                    onClick = {
                        showLevels = true
                        store.loadModels(paneId)
                    }
                )
            }
            if (busy) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(
                        color = Pi.Accent,
                        strokeWidth = 1.6.dp,
                        modifier = Modifier.size(12.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        if (chat.aborting) "正在停止" else "生成中",
                        style = Pi.Caption,
                        color = Pi.Accent
                    )
                }
            }
        }

        // 反向列表：最新消息锚在底部，生成中的文字往上长，
        // 这样进会话天然停在最新一条，流式输出也不会把阅读位置顶走。
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .padding(horizontal = Pi.PagePad),
            reverseLayout = true,
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            if (chat.live.text.isNotEmpty() || chat.live.thinking.isNotEmpty() || chat.live.tools.isNotEmpty()) {
                item(key = "live") { StreamingBlock(chat.live, projectPath) }
            }
            items(chat.messages.asReversed(), key = { it.id + it.timestamp }) { message ->
                MessageRow(
                    message = message,
                    projectPath = projectPath,
                    onImage = { viewer = it },
                    onLong = { sheet = messageMenu(store, context, paneId, pane?.sessionFile ?: "", message) }
                )
            }
            if (chat.loading && chat.messages.isEmpty()) {
                item(key = "loading") { LoadingBlock() }
            }
        }

        if (!follow) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                Text(
                    "↓ 最新",
                    style = Pi.Caption,
                    color = Pi.Accent,
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(Pi.Surface)
                        .clickable {
                            follow = true
                            scope.launch { listState.scrollToItem(0) }
                        }
                        .padding(horizontal = 10.dp, vertical = 5.dp)
                )
            }
        }

        Composer(
            input = input,
            onInput = { input = it },
            picks = picks,
            onRemovePick = { index -> picks = picks.filterIndexed { i, _ -> i != index } },
            onPickImages = {
                picker.launch(
                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                )
            },
            streaming = streaming,
            sending = chat.sending,
            aborting = chat.aborting,
            onSend = { mode ->
                if (picks.isEmpty() && input.isBlank()) return@Composer
                val images = picks.map { it.base64 to it.mime }
                val text = input
                picks = emptyList()
                // 三种发送方式都清空输入框：消息已经在路上了，留着只会让人再点一次
                input = ""
                // 键盘弹起会把视口挤窄，跟随判定可能被算成「用户在往上翻」；
                // 刚发出去的内容一定要看得见
                follow = true
                store.send(paneId, text, images, queue = mode == "queue", interrupt = mode == "interrupt")
            },
            onStop = { store.stop(paneId) }
        )
    }

    sheet?.let { (title, items) -> ActionSheet(title, items) { sheet = null } }

    if (showModels) {
        val items = chat.models.map { entry ->
            SheetItem(
                entry.name,
                hint = if (entry.key == chat.model) "当前" else "",
            ) {
                store.setModel(paneId, entry.key)
            }
        }
        ActionSheet("切换模型", if (items.isEmpty()) listOf(SheetItem("正在读取…") {}) else items) {
            showModels = false
        }
    }

    if (showLevels) {
        val items = chat.levels.map { level ->
            SheetItem(thinkingLabel(level), hint = if (level == chat.thinking) "当前" else "") {
                store.setThinking(paneId, level)
            }
        }
        ActionSheet("思考等级", items) { showLevels = false }
    }

    chat.ui?.let { request ->
        UiRequestDialog(request) { payload -> store.respondUi(paneId, payload) }
    }

    viewer?.let { target ->
        ImageViewer(AppLocals.api.absolute(resolveImageUrl(target, projectPath) .ifEmpty { target })) { viewer = null }
    }
}

// ———— 消息 ————

@Composable
private fun MessageRow(message: Msg, projectPath: String, onImage: (String) -> Unit, onLong: () -> Unit) {
    when {
        // 读图类工具的结果：只有图、没有文字，之前会渲染成一个空灰块
        message.isNote && message.text.isBlank() && message.images.isNotEmpty() ->
            ImageStrip(message.images, onImage)

        message.isNote && message.text.isBlank() -> Unit
        message.isNote -> NoteBlock(message)
        message.isUser -> UserBubble(message, onImage, onLong)
        else -> AssistantBlock(message, projectPath, onLong, onImage)
    }
}

@Composable
private fun UserBubble(message: Msg, onImage: (String) -> Unit, onLong: () -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Column(
            Modifier
                .widthIn(max = 300.dp)
                .clip(RoundedCornerShape(14.dp, 14.dp, 4.dp, 14.dp))
                .background(Pi.AccentSoft)
                .combinedClickable(onClick = {}, onLongClick = onLong)
                .padding(horizontal = 13.dp, vertical = 10.dp)
        ) {
            if (message.text.isNotEmpty()) {
                Text(message.text, style = Pi.Body, color = Pi.Text)
            }
            if (message.images.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                ImageStrip(message.images, onImage)
            }
            Text(
                clock(message.timestamp),
                style = Pi.Caption,
                color = Pi.Text3,
                modifier = Modifier.padding(top = 4.dp)
            )
        }
    }
}

@Composable
private fun AssistantBlock(
    message: Msg,
    projectPath: String,
    onLong: () -> Unit,
    onImage: (String) -> Unit
) {
    Column(
        Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = {}, onLongClick = onLong)
    ) {
        // 一轮里常见的是「想了一下 + 调了几个工具 + 说一句话」。
        // 前两件压成一行可展开的摘要，否则整屏都是灰块，读不动正题。
        val thinking = message.thinking
        if (thinking.isNotBlank() || message.tools.isNotEmpty()) {
            StepRow(thinking, message.tools)
            if (message.text.isNotBlank()) Spacer(Modifier.height(8.dp))
        }
        if (message.text.isNotEmpty()) {
            MarkdownBody(message.text, projectPath, onImage, onLong)
        }
        if (message.images.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            ImageStrip(message.images, onImage)
        }
        val usage = if (message.input > 0 || message.output > 0) {
            "↑${fmtTokens(message.input)} ↓${fmtTokens(message.output)}" +
                (if (message.cost > 0) " · ${fmtCost(message.cost)}" else "")
        } else ""
        Row(
            Modifier
                .fillMaxWidth()
                .padding(top = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(clock(message.timestamp), style = Pi.Caption)
            if (usage.isNotEmpty()) {
                Spacer(Modifier.width(8.dp))
                Text(usage, style = Pi.Caption)
            }
        }
    }
}

@Composable
private fun NoteBlock(message: Msg) {
    var expanded by remember(message.id) { mutableStateOf(false) }
    val long = message.text.length > 420 || message.text.count { it == '\n' } > 8
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(Pi.BgSoft)
            .clickable { if (long) expanded = !expanded }
            .padding(11.dp)
    ) {
        Text(
            if (long && !expanded) message.text.take(400) + " …" else message.text,
            style = Pi.Mono,
            color = Pi.Text2
        )
        if (long) {
            Text(
                if (expanded) "收起" else "展开",
                style = Pi.Caption,
                color = Pi.Accent,
                modifier = Modifier.padding(top = 4.dp)
            )
        }
    }
}

/** 「思考 1.1k 字 · 3 步」一行；点开看思考正文与工具明细 */
@Composable
private fun StepRow(thinking: String, tools: List<dev.pistudio.remote.net.ToolRef>) {
    var expanded by remember(thinking.length, tools.size) { mutableStateOf(false) }
    val parts = ArrayList<String>()
    if (thinking.isNotBlank()) parts += "思考 ${fmtTokens(thinking.length)} 字"
    if (tools.isNotEmpty()) parts += "${tools.size} 步"
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(if (expanded) Pi.BgSoft else Color.Transparent)
            .clickable { expanded = !expanded }
            .padding(vertical = if (expanded) 11.dp else 0.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (expanded) "▾" else "▸",
                style = Pi.Small,
                color = Pi.Text3
            )
            Spacer(Modifier.width(6.dp))
            Text(parts.joinToString(" · "), style = Pi.Small, color = Pi.Text2)
        }
        if (expanded) {
            if (thinking.isNotBlank()) {
                Spacer(Modifier.height(8.dp))
                Text(thinking, style = Pi.Small, color = Pi.Text2)
            }
            if (tools.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                ToolChips(tools)
            }
        }
    }
}

@Composable
private fun ThinkingBlock(thinking: String) {
    var expanded by remember(thinking.length) { mutableStateOf(false) }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(Pi.BgSoft)
            .clickable { expanded = !expanded }
            .padding(11.dp)
    ) {
        Text(
            if (expanded) "思考过程" else "思考过程 · ${thinking.length} 字",
            style = Pi.Caption,
            color = Pi.Text2,
            fontWeight = FontWeight.Medium
        )
        if (expanded) {
            Spacer(Modifier.height(6.dp))
            Text(thinking, style = Pi.Small, color = Pi.Text2)
        }
    }
}

@Composable
private fun ToolChips(tools: List<dev.pistudio.remote.net.ToolRef>) {
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        tools.forEach { tool ->
            val color = when (tool.status) {
                "error" -> Pi.Danger
                "running" -> Pi.Accent
                else -> Pi.Text3
            }
            Row(
                Modifier
                    .clip(CircleShape)
                    .background(Pi.Fill)
                    .padding(horizontal = 9.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Filled.Build, null, tint = color, modifier = Modifier.size(12.dp))
                Spacer(Modifier.width(4.dp))
                Text(tool.name, style = Pi.Caption, color = color)
            }
        }
    }
}

@Composable
private fun StreamingBlock(live: dev.pistudio.remote.net.LiveState, projectPath: String) {
    Column(Modifier.fillMaxWidth()) {
        if (live.thinking.isNotBlank() || live.tools.isNotEmpty()) {
            StepRow(live.thinking, live.tools)
            Spacer(Modifier.height(6.dp))
        }
        if (live.text.isNotEmpty()) {
            MarkdownBody(live.text + " ▍", projectPath)
        } else if (live.streaming) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(color = Pi.Accent, strokeWidth = 2.dp, modifier = Modifier.size(13.dp))
                Spacer(Modifier.width(8.dp))
                Text("正在生成", style = Pi.Small, color = Pi.Text3)
            }
        }
    }
}

@Composable
private fun ImageStrip(images: List<String>, onImage: (String) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        images.take(4).forEach { path ->
            Box(
                Modifier
                    .size(74.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(Pi.BgSoft)
                    .clickable { onImage(path) }
            ) {
                coil.compose.AsyncImage(
                    model = AppLocals.api.absolute(resolveImageUrl(path, "")),
                    contentDescription = null,
                    modifier = Modifier.fillMaxSize(),
                    contentScale = ContentScale.Crop
                )
            }
        }
    }
}

// ———— 输入区 ————

@Composable
private fun Composer(
    input: String,
    onInput: (String) -> Unit,
    picks: List<ImagePick>,
    onRemovePick: (Int) -> Unit,
    onPickImages: () -> Unit,
    streaming: Boolean,
    sending: Boolean,
    aborting: Boolean,
    onSend: (String) -> Unit,
    onStop: () -> Unit
) {
    val hasContent = input.isNotBlank() || picks.isNotEmpty()
    Column(
        Modifier
            .fillMaxWidth()
            .background(Pi.Bg)
            .padding(horizontal = Pi.PagePad)
            .padding(bottom = 10.dp)
    ) {
        if (streaming && hasContent) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("当前生成中", style = Pi.Caption, modifier = Modifier.weight(1f))
                Text(
                    "排队发送",
                    style = Pi.Caption.copy(color = Color.White),
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(Pi.Accent)
                        .clickable(enabled = !sending) { onSend("queue") }
                        .padding(horizontal = 11.dp, vertical = 5.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    "打断再发",
                    style = Pi.Caption.copy(color = Pi.Danger),
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(Pi.DangerSoft)
                        .clickable(enabled = !sending) { onSend("interrupt") }
                        .padding(horizontal = 11.dp, vertical = 5.dp)
                )
            }
        }

        if (picks.isNotEmpty()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                picks.forEachIndexed { index, pick ->
                    Box(
                        Modifier
                            .size(48.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(Pi.BgSoft)
                    ) {
                        coil.compose.AsyncImage(
                            model = pick.uri,
                            contentDescription = null,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = ContentScale.Crop
                        )
                        Box(
                            Modifier
                                .align(Alignment.TopEnd)
                                .padding(2.dp)
                                .size(16.dp)
                                .clip(CircleShape)
                                .background(Color(0x99_00_00_00))
                                .clickable { onRemovePick(index) },
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                Icons.Filled.Close,
                                null,
                                tint = Color.White,
                                modifier = Modifier.size(11.dp)
                            )
                        }
                    }
                }
            }
        }

        Row(
            Modifier
                .fillMaxWidth()
                .clip(Pi.FieldShape)
                .background(Pi.Fill)
                .padding(start = 6.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.Bottom
        ) {
            IconText(Icons.Filled.Image, "添加图片", onPickImages, tint = Pi.Text2)
            Box(Modifier.weight(1f)) {
                Field(
                    value = input,
                    onValueChange = onInput,
                    placeholder = if (streaming) "补充一句（排队或打断）" else "发消息…",
                    singleLine = false,
                    maxLines = 5,
                    modifier = Modifier
                        .heightIn(max = 120.dp)
                        .background(Color.Transparent)
                )
            }
            Box(
                Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(
                        when {
                            streaming -> Pi.Danger
                            hasContent && !sending -> Pi.Accent
                            else -> Pi.LineStrong
                        }
                    )
                    .clickable(enabled = streaming || (hasContent && !sending)) {
                        if (streaming) onStop() else onSend("direct")
                    },
                contentAlignment = Alignment.Center
            ) {
                if (sending) {
                    CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                } else if (streaming) {
                    Icon(
                        Icons.Filled.Stop,
                        if (aborting) "停止中" else "停止",
                        tint = Color.White,
                        modifier = Modifier.size(17.dp)
                    )
                } else {
                    Icon(
                        Icons.AutoMirrored.Filled.ArrowForward,
                        "发送",
                        tint = Color.White,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        }
    }
}

// ———— 扩展请求 ————

@Composable
private fun UiRequestDialog(request: UiRequest, onRespond: (JSONObject) -> Unit) {
    var text by remember(request.id) { mutableStateOf(request.prefill) }
    when (request.method) {
        "confirm" -> PiDialog(
            title = request.title.ifEmpty { "需要确认" },
            message = request.message,
            confirm = "确定",
            dismiss = "取消",
            onConfirm = { onRespond(JSONObject().put("confirmed", true)) },
            onDismiss = { onRespond(JSONObject().put("cancelled", true)) }
        )

        "select" -> PiDialog(
            title = request.title.ifEmpty { "请选择" },
            message = request.message,
            confirm = "",
            dismiss = "取消",
            onConfirm = {},
            onDismiss = { onRespond(JSONObject().put("cancelled", true)) },
            content = {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(max = 320.dp)
                        .verticalScroll(rememberScrollState())
                ) {
                    request.options.forEach { option ->
                        Text(
                            option,
                            style = Pi.Body,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(Pi.FieldShape)
                                .clickable { onRespond(JSONObject().put("value", option)) }
                                .padding(vertical = 12.dp)
                        )
                    }
                }
            }
        )

        else -> PiDialog(
            title = request.title.ifEmpty { "请输入" },
            message = request.message,
            confirm = "提交",
            dismiss = "取消",
            onConfirm = { onRespond(JSONObject().put("value", text)) },
            onDismiss = { onRespond(JSONObject().put("cancelled", true)) },
            content = {
                Field(
                    value = text,
                    onValueChange = { text = it },
                    placeholder = request.placeholder,
                    singleLine = false,
                    maxLines = 8
                )
            }
        )
    }
}

@Composable
private fun ImageViewer(url: String, onDismiss: () -> Unit) {
    Dialog(onDismissRequest = onDismiss) {
        Box(
            Modifier
                .fillMaxSize()
                .background(Color(0xF2_00_00_00))
                .clickable(onClick = onDismiss),
            contentAlignment = Alignment.Center
        ) {
            coil.compose.AsyncImage(
                model = url,
                contentDescription = null,
                modifier = Modifier.fillMaxWidth(),
                contentScale = ContentScale.Fit
            )
        }
    }
}

// ———— 菜单与工具 ————

private fun chatMenu(
    store: dev.pistudio.remote.app.Store,
    paneId: String,
    sessionFile: String
): Pair<String, List<SheetItem>> {
    val items = ArrayList<SheetItem>()
    items += SheetItem("重新读取消息") { store.enterChat(paneId) }
    if (sessionFile.isNotEmpty()) {
        items += SheetItem("重命名") {
            store.renameTarget = dev.pistudio.remote.app.RenameTarget(
                sessionFile,
                store.panes.firstOrNull { it.id == paneId }?.title ?: "",
                paneId
            )
        }
        items += SheetItem(
            "从这里分叉新会话",
            hint = "整段复制一份"
        ) {
            val messages = store.chat(paneId).messages
            val last = messages.lastOrNull { it.role == "assistant" || it.role == "user" }
            if (last != null) {
                store.forkSession(paneId, sessionFile, last.role, last.timestamp, last.text)
            } else {
                store.toast("还没有可以分叉的消息")
            }
        }
        items += SheetItem("删除会话记录", danger = true) {
            store.deleteTarget = dev.pistudio.remote.app.DeleteTarget(
                sessionFile,
                store.panes.firstOrNull { it.id == paneId }?.title ?: "",
                paneId
            )
        }
    }
    items += SheetItem("在电脑上关闭这个窗口") { store.closePane(paneId) }
    return (store.panes.firstOrNull { it.id == paneId }?.title ?: "对话") to items
}

private fun messageMenu(
    store: dev.pistudio.remote.app.Store,
    context: Context,
    paneId: String,
    sessionFile: String,
    message: Msg
): Pair<String, List<SheetItem>> {
    val items = ArrayList<SheetItem>()
    items += SheetItem("复制这段文字") { copyText(context, message.text) }
    if (sessionFile.isNotEmpty() && (message.role == "user" || message.role == "assistant")) {
        items += SheetItem(
            "从这里回溯",
            hint = if (message.role == "user") "回到提问之前" else "连同这条继续"
        ) {
            store.forkSession(paneId, sessionFile, message.role, message.timestamp, message.text)
        }
    }
    return "这条消息" to items
}

fun copyText(context: Context, text: String) {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
    clipboard.setPrimaryClip(android.content.ClipData.newPlainText("pi-studio", text))
}

private fun thinkingLabel(level: String): String = when (level) {
    "", "off" -> "关闭"
    "minimal" -> "极简"
    "low" -> "低"
    "medium" -> "中"
    "high" -> "高"
    "xhigh" -> "超高"
    "max" -> "最高"
    else -> level
}

/**
 * 读图并压到 1600px 以内：手机拍出来常有 4–8MB，直接传会撞 8MB 上限，
 * 而且模型侧也会自己缩放，没必要传原图。
 *
 * **必须先把字节读全再 `decodeByteArray`**：相册选择器给的
 * `content://media/picker/...` 流不支持 mark/reset，直接 `decodeStream`
 * 会安静地返回 null，表现就是「选完图没反应」。
 */
private fun encodeImage(context: Context, uri: Uri): Pair<String, Int>? {
    return try {
        val raw = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
        if (raw == null || raw.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
        var sample = 1
        val longest = maxOf(bounds.outWidth, bounds.outHeight)
        while (longest / sample > 1600) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        val bitmap = BitmapFactory.decodeByteArray(raw, 0, raw.size, options)
        if (bitmap == null) {
            android.util.Log.w("pi-remote", "解码不出图 $uri (${raw.size}B)")
            return null
        }
        val out = java.io.ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 82, out)
        bitmap.recycle()
        val data = out.toByteArray()
        android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP) to data.size
    } catch (e: Exception) {
        android.util.Log.w("pi-remote", "图片读取失败 $uri", e)
        null
    }
}
