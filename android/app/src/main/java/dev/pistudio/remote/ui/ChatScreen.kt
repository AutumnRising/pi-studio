@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package dev.pistudio.remote.ui

import android.content.Context
import dev.pistudio.remote.app.AppLog
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.isActive
import java.util.Locale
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
fun ChatScreen(paneId: String, onOpenDrawer: () -> Unit) {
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

    // 选择文字期间，系统返回键 = 退出选择，**不是退出这一页**（他实测：按返回直接离开会话，白选了）
    BackHandler(enabled = store.selectingKey.isNotEmpty()) { store.selectingKey = "" }

    LaunchedEffect(paneId) {
        store.enterChat(paneId)
        store.loadModels(paneId)
    }
    LaunchedEffect(input) { AppLocals.prefs.setDraft(paneId, input) }
    // 「翻离最新」只算**用户自己拖**。
    // 不能直接监听 canScrollBackward：流式回复长过一屏时没人碰它也会从 false 变 true
    // （顶部那一截滚得到），自动跟随就会在半程被关掉、pill 乱弹。
    // 也不能看 isScrollInProgress：那是一次性瞬时值，snapshotFlow 合并采样会整帧漏掉（实测）。
    // nestedScroll 的 onPreScroll / onPostFling 只在手指真的动了时回调，判一次就够。
    val followScroll = remember(listState) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput) follow = !listState.canScrollBackward
                return Offset.Zero
            }

            override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
                // 惯性滑行结束再判一次：停在最新端就重新跟上
                follow = !listState.canScrollBackward
                return Velocity.Zero
            }
        }
    }

    LaunchedEffect(follow, chat.messages.size, chat.live.text.length, chat.live.tools.size) {
        // 停在最新一条 → 新消息与流式文字都把页面顶上去；在翻历史就别推他。
        // 正在滚的时候别抢，否则用户往上翻会被拽回去。
        if (follow && !listState.isScrollInProgress) listState.scrollToItem(0)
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

    // 生成中每 5 秒补一次上下文占用（与电脑右侧边栏同源）；空闲时不轮询，
    // 旧版桌面端没这接口时 contextInfo 保持 null，下面那行不显示
    LaunchedEffect(paneId, streaming) {
        if (!streaming) return@LaunchedEffect
        while (isActive) {
            store.refreshContext(paneId)
            kotlinx.coroutines.delay(5_000)
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .imePadding()
    ) {
        // 换个会话就别再选看的那条了（key 是上一个会话里的项，留在状态里只会让人不知怎么退）
        LaunchedEffect(paneId) { store.selectingKey = "" }

        PiTopBar(
            title = pane?.title ?: "对话",
            subtitle = if (store.selectingKey.isNotEmpty())
                "选择文字中 · 拖手柄选出要的那段，再点弹出的「复制」"
            else listOf(pane?.projectName ?: "", relTime(pane?.updatedAt ?: 0), store.syncLabel())
                .filter { it.isNotEmpty() }
                .joinToString(" · "),
            // 左上角是会话列表（侧边栏），不是返回：对话页本身是第一个页签
            onBack = onOpenDrawer,
            backIcon = Icons.Filled.Menu,
            actions = {
                if (store.selectingKey.isNotEmpty()) {
                    // 出口放在永远看得见的顶栏上：藏在消息里就变成「不知道怎么退出」
                    IconText(
                        Icons.Filled.Check,
                        "退出选择",
                        onClick = { store.selectingKey = "" }
                    )
                } else {
                    AddButton { store.newChatPicker = true }
                    IconText(Icons.Filled.MoreVert, "更多", onClick = {
                        sheet = chatMenu(store, paneId, pane?.sessionFile ?: "")
                    })
                }
            }
        )

        // 上下文一行（与电脑右侧边栏同源）：占用 token / 窗口 + 百分比；右侧常驻显示最近一次
        // 解码/预填充速率。速率只在 message_end 算得出（生成中是 0），所以显示 lastSpeeds（上一步
        // 的非零值）：每一步结束刷新、生成期间也不消失。进度条按用户要求去掉，位置让给速率。
        chat.contextInfo?.let { ctx ->
            if (ctx.contextWindow > 0) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "上下文 ${fmtTokens(ctx.tokens)} / ${fmtTokens(ctx.contextWindow)} · ${
                            String.format(Locale.US, "%.0f", ctx.percent)
                        }%",
                        style = Pi.Caption,
                        color = if (ctx.percent >= 85) Pi.Danger else Pi.Text3
                    )
                    Spacer(Modifier.width(8.dp))
                    val sp = chat.lastSpeeds
                    if (sp.decode > 0 || sp.prefill > 0) {
                        val parts = ArrayList<String>()
                        if (sp.decode > 0) parts += "解码 ${String.format(Locale.US, "%.0f", sp.decode)}"
                        if (sp.prefill > 0) parts += "预填充 ${String.format(Locale.US, "%.0f", sp.prefill)}"
                        Text(
                            parts.joinToString(" · ") + " tok/s",
                            style = Pi.Caption,
                            color = Pi.Text3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false)
                        )
                    }
                }
            }
        }

        if (store.isDown()) {
            // 断线必须说清楚并可一键重试：以前只能对着旧消息猜「到底有没有新的」
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(Pi.BgSoft)
                    .clickable { store.retrySync() }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("连不上电脑，点按重试", style = Pi.Small, color = Pi.Danger)
            }
            Spacer(Modifier.height(6.dp))
        }

        // 反向列表：最新消息锚在底部，生成中的文字往上长，
        // 这样进会话天然停在最新一条，流式输出也不会把阅读位置顶走。
        // 列表项要先在外面算好：LazyColumn 的内容 lambda 不是 @Composable 上下文，remember 不能写在里面
        val rows = remember(chat.messages, chat.live, chat.cachedCount) {
            uniqueKeys(buildChatItems(chat.messages, chat.live, chat.cachedCount))
        }
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .nestedScroll(followScroll)
                .padding(horizontal = Pi.PagePad),
            reverseLayout = true,
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            items(rows, key = { it.key }) { row ->
                when (row) {
                    is ChatItem.Single -> MessageRow(
                        message = row.msg,
                        projectPath = projectPath,
                        selecting = store.selectingKey == row.key,
                        onImage = { viewer = it },
                        onLong = { sheet = messageMenu(store, context, paneId, pane?.sessionFile ?: "", row.key, row.msg) }
                    )

                    is ChatItem.Turn -> TurnBlock(
                        row.steps, row.live, paneId,
                        onToggle = { want -> store.stepOpen[row.key] = want },
                        // 补偿滚动必须等这一帧布局完再做：
                        // ① 布局阶段直接改滚动会抛「performMeasureAndLayout called during measure layout」（实测直接崩）；
                        // ② 在点击回调里提前 dispatchRawDelta 也不行——那一刻块还没长高，滚动范围不够，
                        //    增量会被边界夹成 0，头部白被顶走一次（实测偏 364px）
                        onShift = { d ->
                            if (d != 0) scope.launch { listState.scroll { scrollBy(d.toFloat()) } }
                        }
                    )
                    is ChatItem.Live -> LiveHeader(row.live, paneId)
                    is ChatItem.Stream -> MarkdownBody(row.text + " ▍", projectPath)
                    is ChatItem.CachedNote -> CachedNote(row.count)
                }
            }
            if (chat.loading && chat.messages.isEmpty()) {
                item(key = "loading") { LoadingBlock() }
            }
        }

        if (!follow) {
            // 居中放在输入框上方：右下角那个位置拇指够不着，还会被键盘挡住
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                Text(
                    "↓ 最新消息",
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
            model = chat.model.substringAfterLast('/'),
            thinking = "思考 " + thinkingLabel(chat.thinking),
            hasLevels = chat.levels.isNotEmpty(),
            onPickModel = {
                showModels = true
                store.loadModels(paneId)
            },
            onPickThinking = {
                showLevels = true
                store.loadModels(paneId)
            },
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
private fun MessageRow(
    message: Msg,
    projectPath: String,
    onImage: (String) -> Unit,
    onLong: () -> Unit,
    selecting: Boolean = false
) {
    // 选择期间的长按一律不弹那个菜单：它是浮层，会盖在选择手柄上（他 13:40 的截图就是这样）。
    // 上一版我只挡了「正在被选的那条」，漏了「选期间长按别条」——那才弹出菜单挡住选区。
    val inSelect = AppLocals.store.selectingKey.isNotEmpty()
    when {
        // 读图类工具的结果：只有图、没有文字，之前会渲染成一个空灰块
        message.isNote && message.text.isBlank() && message.images.isNotEmpty() ->
            ImageStrip(message.images, onImage)

        message.isNote && message.text.isBlank() -> Unit
        message.isNote -> NoteBlock(message)
        message.isUser -> Selectable(selecting) { UserBubble(message, onImage, onLong, selecting, inSelect) }
        else -> {
            // 只有一步、又没有正文的中间消息：整条不渲染。
            // 长任务里这种「想一句 + 调一个工具」一条接一条，就是刷屏的主体，
            // 它们本身没有任何信息量（用户：那些永远只有 1 步，就别显示了）。
            val noise = message.tools.size <= 1 && message.text.isBlank() && message.images.isEmpty()
            if (!noise) Selectable(selecting) { AssistantBlock(message, projectPath, onLong, onImage, selecting, inSelect) }
        }
    }
}

@Composable
private fun UserBubble(
    message: Msg,
    onImage: (String) -> Unit,
    onLong: () -> Unit,
    selecting: Boolean = false,
    // 默认值直接读全局状态：**所有**调用点（普通消息、整轮、流式块）一起生效。
    // 上一版我从 MessageRow 里显式传这个值，漏掉了流式块那条路径 —— 他 13:47 长按的正是
    // 正在生成的那条，菜单照样弹出来盖住选区。默认值读 state 会跟着重组，不用调用点操心。
    longBlocked: Boolean = AppLocals.store.selectingKey.isNotEmpty()
) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Column(
            Modifier
                .widthIn(max = 300.dp)
                .clip(RoundedCornerShape(14.dp, 14.dp, 4.dp, 14.dp))
                .background(Pi.AccentSoft)
                // 选择模式下不挂长按：那个手势要让给选区手柄，否则“长按菜单”会抢走“拖动选择”
                .then(if (selecting || longBlocked) Modifier else Modifier.combinedClickable(onClick = {}, onLongClick = onLong))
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
    onImage: (String) -> Unit,
    selecting: Boolean = false,
    // 默认值直接读全局状态：**所有**调用点（普通消息、整轮、流式块）一起生效。
    // 上一版我从 MessageRow 里显式传这个值，漏掉了流式块那条路径 —— 他 13:47 长按的正是
    // 正在生成的那条，菜单照样弹出来盖住选区。默认值读 state 会跟着重组，不用调用点操心。
    longBlocked: Boolean = AppLocals.store.selectingKey.isNotEmpty()
) {
    Column(
        Modifier
            .fillMaxWidth()
            .then(if (selecting || longBlocked) Modifier else Modifier.combinedClickable(onClick = {}, onLongClick = onLong))
    ) {
        val thinking = message.thinking
        val usage = if (message.input > 0 || message.output > 0) {
            "↑${fmtTokens(message.input)} ↓${fmtTokens(message.output)}" +
                (if (message.cost > 0) " · ${fmtCost(message.cost)}" else "")
        } else ""
        val meta = listOf(clock(message.timestamp), usage).filter { it.isNotEmpty() }.joinToString(" ")
        val multiStep = message.tools.size >= 2
        // 有思考就必须给入口，不管这条调了几个工具（2026-12-10 修「回答一出，前面的思考就看不见了」）。
        // 原来这里要求「≥2 个工具」才渲染折叠块，而「是不是中间步骤」的判据是「有没有正文」
        // （isStepMessage）：两条线不一致，于是**凡是带正文的回答**——想一句直接答、或想一句再跑一个命令——
        // 一落库就没有任何地方能看思考；而生成中走的是 live 那条路径，它只看 thinking 非空，照样看得见。
        // 单工具时故意不传 tools：那次调用仍然单独显示在下面，不在折叠块里重复一遍。
        val hasThinking = thinking.isNotBlank()
        if (multiStep || hasThinking) {
            StepRow(thinking, if (multiStep) message.tools else emptyList(), key = "m:" + message.id, meta = meta)
            if (message.text.isNotBlank() || message.images.isNotEmpty()) Spacer(Modifier.height(8.dp))
        }
        if (message.text.isNotEmpty()) {
            // **正文的手势不在这一层**：`Markdown.kt` 的 `ParagraphText` 自己挂了 `detectTapGestures`
            // （要点链接、要长按菜单），那才是他 13:40 / 13:54 拍到的那个菜单的来源 ——
            // 我前两版挡的都是外面这层的 `combinedClickable`，压根没挡到它。
            // 选择文字期间把 `onLong` 传 null：`ParagraphText` 就不注册 `onLongPress`，
            // 那个长按整个让给选区（实测：`onLongPress` 为 null 时长按能起选区，文件页就是这么走的）。
            MarkdownBody(message.text, projectPath, onImage, if (selecting || longBlocked) null else onLong)
        }
        if (message.images.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            ImageStrip(message.images, onImage)
        }
        // 正文 + 只一个工具调用的那条消息不算「中间步」，走的是这里；不补这一行，
        // 那次调用在手机上根本看不见（实测：模型「说一句 + 跑一个命令」时工具丢了）
        if (!multiStep) {
            message.tools.forEach { tool ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(top = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    ToolStatus(tool.status)
                    Spacer(Modifier.width(7.dp))
                    Text("执行命令 · ${tool.name}", style = Pi.Caption, color = Pi.Text3)
                }
            }
        }
        // 回复下面不挂「思考」入口：入口统一在上面那一行。上面那一行存在时，时间与 token 已经写在它的右边，
        // 这里就不再写一遍（否则同一条消息的「12:58 ↑30 ↓976」会出现两次）。
        if (!(multiStep || hasThinking)) {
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
private fun StepRow(
    thinking: String,
    tools: List<dev.pistudio.remote.net.ToolRef>,
    key: String,
    live: Boolean = false,
    meta: String = ""
) {
    val store = AppLocals.store
    // 展开状态存 Store：流式期间 thinking.length 每帧都在变，以前 remember(length)
    // 会把用户刚点开的思考正文重新折叠掉——就是「看思考时老是自己关」的根因。
    // 生成中也一律默认折叠：思考全文一个字一个字刷在手机上，会把止经回复顶出屏幕。
    val expanded = store.stepOpen[key] ?: false
    val parts = ArrayList<String>()
    // 回复之前只显示一个「正在工作」+ 实时步数，不报思考字数（刷屏的那个刷屏）
    if (live) parts += "正在工作" else if (thinking.isNotBlank()) parts += "思考 ${fmtTokens(thinking.length)} 字"
    if (tools.isNotEmpty()) parts += "${tools.size} 步"
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(if (expanded) Pi.BgSoft else Color.Transparent)
            .clickable { store.stepOpen[key] = !expanded }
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
            if (meta.isNotEmpty()) {
                // 时间与 token 挤到右边，不再单独占一行
                Spacer(Modifier.weight(1f))
                Text(meta, style = Pi.Caption, color = Pi.Text3, maxLines = 1)
            }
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
private fun ThinkingText(thinking: String, onClose: () -> Unit) {
    // 思考正文自己滚（上面的「深度思考」标题钉住不动），点正文任意处直接收起
    Text(
        thinking,
        style = Pi.Small,
        color = Pi.Text2,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = LocalConfiguration.current.screenHeightDp.dp * 0.32f)
            .verticalScroll(rememberScrollState())
            .clip(RoundedCornerShape(8.dp))
            .background(Pi.BgSoft)
            .clickable { onClose() }
            .padding(11.dp)
    )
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
                // 状态用和步骤行同一套图标（✓ / 转圈 / ✕），别只靠颜色区分
                ToolStatus(tool.status)
                Spacer(Modifier.width(4.dp))
                Text(tool.name, style = Pi.Caption, color = color)
            }
        }
    }
}

// ———— 一轮 = 一个折叠块 ————

/** 列表里的一行：一条消息 / 一轮（多条中间步骤合并）/ 生成中的头部 / 正在流的正文 */
private sealed class ChatItem {
    abstract val keyBase: String

    /**
     * 只在“同一个 key 出现了第二次”时才加后缀（见 [uniqueKeys]），正常情况是空的。
     * LazyColumn 拿到重复 key 是**直接崩整个会话**，不能赌上游永远不算错（16:45 就崩过一次）。
     */
    var keySuffix: String = ""

    val key: String get() = keyBase + keySuffix

    class Single(val msg: Msg) : ChatItem() {
        // key 用稳定指纹不是 msg.id：服务端 id 是位置编号，一压缩就全体变号，
        // key 一变 LazyColumn 就整列重建、列表会跳回底部
        override val keyBase get() = "m:" + msg.key
    }

    class Turn(val steps: List<Msg>, val live: dev.pistudio.remote.net.LiveState?) : ChatItem() {
        // key 用第一条步骤的指纹：本轮还在长（步骤在涨）时 key 不能变，否则整项重建、列表会跳
        override val keyBase get() = "t:" + steps.first().key
    }

    /** 本机缓存与电脑上当活列表的分界线 */
    class CachedNote(val count: Int) : ChatItem() {
        override val keyBase get() = "cached-note"
    }

    class Live(val live: dev.pistudio.remote.net.LiveState) : ChatItem() {
        override val keyBase get() = "live"
    }

    class Stream(val text: String) : ChatItem() {
        override val keyBase get() = "stream"
    }
}

/** 这条消息是不是「中间步骤」：没有正文也没有图，只有思考与工具 */
private fun isStepMessage(m: Msg): Boolean =
    !m.isUser && !m.isNote && m.text.isBlank() && m.images.isEmpty()

/**
 * live 的内容是不是**已经作为正式消息进了列表**（同一条消息的两份副本）。
 *
 * 桌面端只在整轮结束（turn_end）才清 live，而消息列表在 message_end 后 120ms 就拿到了这条
 * 完整消息 —— 工具执行期间这个窗口特别长（整段工具时间），同一段话就会出现两遍：一份是列表里
 * 那条（带 token 数与真实工具状态，是权威），一份是 live 的流式副本（就是用户看到的「两段一样
 * 的话」，带光标）。所以入库副本一到，就不再渲染 live。
 *
 * 为什么不在桌面端 message_end 就清 live：那样正文会先消失、几百毫秒后才从列表里回来（闪一下），
 * 而且修不到点子上 —— live 的「思考 + 工具」行还是会和入库那条里的重复一遍。
 *
 * 三项全一致才算同一份（正文/思考/工具 id+名字）：工具状态不算 —— live 里是 running，列表里
 * 已回填 done，回填不该改变一条消息的身份（同 [Msg.key] 的口径）。
 *
 * 文本比的是**去掉所有空白**后的内容：入库时正文按 ''、思考按 '\n\n' 拼接（format.ts），而
 * live 是逐 delta 直连，多个块时两端就差在分隔符上。只差分隔符还是同一条消息；若因此判不出，
 * 就是退回「显示两份」的老行为，不会多屏蔽掉什么。
 */
private fun isSettled(msgs: List<Msg>, live: dev.pistudio.remote.net.LiveState): Boolean {
    if (live.text.isBlank() && live.thinking.isBlank() && live.tools.isEmpty()) return false
    // 图片/命令输出会被转成 note 消息挂在助手消息后面，要跳过它们看最后那条真消息
    val last = msgs.lastOrNull { !it.isNote } ?: return false
    if (!last.isAssistant) return false
    if (flat(last.text) != flat(live.text)) return false
    if (flat(last.thinking) != flat(live.thinking)) return false
    val stored = last.tools.map { it.id + ":" + it.name }.toSet()
    val current = live.tools.map { it.id + ":" + it.name }.toSet()
    return stored == current
}

/** 去掉所有空白后再比（见 [isSettled]：两端拼接块时的分隔符不同） */
private fun flat(s: String): String = s.filterNot { it.isWhitespace() }

/**
 * 把消息列表压成列表项，**从最新到最旧**（LazyColumn 是 reverseLayout）。
 * 连续的中间步骤 = 一轮，合并成一个折叠块——这才是「刷屏」的正解：
 * 一轮里几十条「想一下 + 调一个工具」在手机上就该是一行，展开才看每一步。
 */
private fun buildChatItems(
    msgs: List<Msg>,
    live: dev.pistudio.remote.net.LiveState,
    cachedCount: Int = 0
): List<ChatItem> {
    val groups = ArrayList<ChatItem>()
    val run = ArrayList<Msg>()
    fun flush() {
        if (run.isEmpty()) return
        groups += ChatItem.Turn(run.toList(), null)
        run.clear()
    }
    for (m in msgs) {
        if (isStepMessage(m)) {
            run += m
        } else {
            flush()
            groups += ChatItem.Single(m)
        }
    }
    flush()

    val out = ArrayList<ChatItem>()
    // 生成中才挂 live：正文/思考/工具/流式标志任一非空。生成结束后（全空 + streaming=false）
    // 不再挂 Live 项——速率已改到顶部上下文行常驻显示（见 ChatState.lastSpeeds），聊天流里不重复。
    // isSettled 再挡一层：这条消息已经进列表了，就别再渲染 live 那份副本（两段一样的话）。
    val liveOn = !isSettled(msgs, live) &&
        (live.text.isNotEmpty() || live.thinking.isNotBlank() ||
            live.tools.isNotEmpty() || live.streaming)
    if (liveOn) {
        // 正文是本轮最新的东西，排在最底下（reverseLayout 的 index 0 侧）
        if (live.text.isNotEmpty()) out += ChatItem.Stream(live.text)
        val last = groups.lastOrNull()
        if (last is ChatItem.Turn) {
            // 生成中的这一步并进本轮头部，不另起一行（否则会出现两个「正在工作」）
            groups[groups.size - 1] = ChatItem.Turn(last.steps, live)
        } else if (live.thinking.isNotBlank() || live.tools.isNotEmpty() || live.streaming) {
            out += ChatItem.Live(live)
        }
    }
    for (g in groups.asReversed()) out += g
    // out 是从新到旧，所以这条落在最后、显示在屏幕最上面：上面那些只有本机还有
    if (cachedCount > 0) out += ChatItem.CachedNote(cachedCount)
    return out
}

/** 缓存边界提示：上面那些是电脑上已经压缩掉、只有本机还留着的历史 */
@Composable
private fun CachedNote(count: Int) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.Center
    ) {
        Text("以上 $count 条来自本机缓存（电脑上已压缩）", style = Pi.Caption, color = Pi.Text3)
    }
}

/**
 * 保证列表 key 唯一。这里不判“谁算错了”，只给后到的加后缀——
 * 一个 key 不该把整个会话弄没了（16:45：乐观气泡没算 key，两条排队的用户消息都是 `"m:"` → 整列崩）。
 * 真重复的两行本来就该是两个不同的项，重建它们是正确行为。
 */
private fun uniqueKeys(items: List<ChatItem>): List<ChatItem> {
    val seen = HashMap<String, Int>()
    items.forEach { item ->
        val base = item.keyBase.ifBlank { "row" }
        val n = (seen[base] ?: 0) + 1
        seen[base] = n
        item.keySuffix = if (n == 1) "" else "#$n"
    }
    return items
}

/** 折叠时只有一行状态；展开是每一步；再点开某一步才看到那一步的思考正文 */
@Composable
private fun TurnBlock(
    steps: List<Msg>,
    live: dev.pistudio.remote.net.LiveState?,
    paneId: String,
    onToggle: (Boolean) -> Unit,
    onShift: (Int) -> Unit
) {
    val store = AppLocals.store
    val key = "t:" + steps.first().key
    val open = store.stepOpen[key] ?: false
    val working = live != null &&
        (live.streaming || live.thinking.isNotBlank() || live.tools.isNotEmpty())
    // 正文一开始输出就把刚展开的思考收回去：用户要看的是回复
    LaunchedEffect(live?.text?.isNotEmpty()) {
        if (live != null && live.text.isNotEmpty()) store.stepOpen.remove("live:$paneId")
    }
    var stepCount = 0
    // 0＝没有待补偿；1＝整块刚展开（补满额）；2＝块内部变化（补差值）
    var pending by remember(key) { mutableIntStateOf(0) }
    var cost = 0.0
    for (s in steps) {
        stepCount += if (s.tools.isEmpty()) 1 else s.tools.size
        cost += s.cost
    }
    stepCount += live?.tools?.size ?: 0
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(if (open) Pi.BgSoft else Color.Transparent)
                .clickable {
                    // reverseLayout 的 LazyColumn 项是往上长的：块长多少，头部就被顶走多少，
                    // 所以要把外层列表反向补掉同样的量，头部才能原地不动。
                    // 点开：等量完真实高度再补（onSizeChanged）；收起：内容节点直接离开组合，
                    // 不会再有布局回调，只能拿 Store 里缓存的高度当场排一次反向滚动。
                    val want = !open
                    val h = store.turnH[key] ?: 0
                    if (want) pending = 1 else if (h > 0) onShift(-h)
                    onToggle(want)
                }
                // 内边距不随 open 变：头部高度恒定的话，「块长了多少」就等于「内容区长多少」，
                // 补偿量才能精确对上（之前差 26px 就是这 10dp 不对称造成的）
                .padding(vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(if (open) "▾" else "▸", style = Pi.Small, color = Pi.Text3)
            Spacer(Modifier.width(6.dp))
            Text(
                (if (working) "正在工作" else "已完成") + " · $stepCount 步",
                style = Pi.Small,
                color = if (working) Pi.Accent else Pi.Text2
            )
            Spacer(Modifier.weight(1f))
            Text(
                listOf(
                    clock(steps.last().timestamp),
                    if (cost > 0.0) "⬦ ${fmtCost(cost)}" else ""
                ).filter { it.isNotEmpty() }.joinToString(" "),
                style = Pi.Caption,
                color = Pi.Text3,
                maxLines = 1
            )
        }
        if (open) {
            // 固定高度 + 内部独立滚动：头部留在块顶部，块不再把整屏撑爆；
            // 内部滑到底后剩下的滚动自动交给外层对话列表（verticalScroll 默认参与嵌套滚动）
            // 上下留白写在内容区**内部**：块外的任何高度变化都不在补偿量的测量范围内，会把头部带跑
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = LocalConfiguration.current.screenHeightDp.dp * 0.45f)
                    // 量的是这一块**真正占的高度**（已被 maxH 截断）：挂在 verticalScroll 外侧才行，
                    // 挂内侧量到的是未截断的内容高，十步的轮会补偿过量、把头部反向弹飞
                    .onSizeChanged {
                        // 只在用户刚点过的情况下补偿：滚进视口时的首次布局不能补，否则列表会自己动
                        when (pending) {
                            // 整块从 0 长到 h：外层列表往下补满额 h（不是和缓存比差值，
                            // 缓存里存的就是 h，比差值会算出 0，头部就白被顶走一次）
                            1 -> onShift(it.height)
                            // 块内部（某步的思考）展开/收起：只补变化的那一截
                            2 -> onShift(it.height - (store.turnH[key] ?: it.height))
                        }
                        if (pending != 0) pending = 0
                        store.turnH[key] = it.height
                    }
                    .verticalScroll(rememberScrollState())
                    .padding(top = 4.dp, bottom = 8.dp)
            ) {
                steps.forEach { StepDetail(it) { pending = 2 } }
                if (working) live?.let { LiveStepDetail(it, paneId) { pending = 2 } }
            }
        }
    }
}

/** 展开后的一小步：`▸ 深度思考`（点开才是思考正文）+ 这步调了哪些工具 */
@Composable
private fun StepDetail(msg: Msg, onInnerToggle: () -> Unit = {}) {
    val store = AppLocals.store
    val key = "s:" + msg.key
    val open = store.stepOpen[key] ?: false
    Column(Modifier.fillMaxWidth().padding(start = 6.dp)) {
        if (msg.thinking.isNotBlank()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .clickable {
                        onInnerToggle()
                        store.stepOpen[key] = !open
                    }
                    .padding(vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(if (open) "▾" else "▸", style = Pi.Small, color = Pi.Text3)
                Spacer(Modifier.width(6.dp))
                Text("深度思考", style = Pi.Small, color = Pi.Text2)
            }
            if (open) {
                Spacer(Modifier.height(4.dp))
                ThinkingText(msg.thinking) {
                    onInnerToggle()
                    store.stepOpen[key] = false
                }
                Spacer(Modifier.height(4.dp))
            }
        }
        msg.tools.forEach { tool ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                ToolStatus(tool.status)
                Spacer(Modifier.width(7.dp))
                Text("执行命令 · ${tool.name}", style = Pi.Small, color = Pi.Text3)
            }
        }
    }
}

/** 工具执行状态：跑完 ✓ / 进行中转圈 / 报错 ✗ */
@Composable
private fun ToolStatus(status: String) {
    when (status) {
        "error" -> Text("✕", style = Pi.Small, color = Pi.Danger)
        "running" -> CircularProgressIndicator(
            modifier = Modifier.size(13.dp),
            strokeWidth = 1.7.dp,
            color = Pi.Text3,
            trackColor = Color.Transparent
        )

        else -> Text("✓", style = Pi.Small, color = Pi.Ok)
    }
}

@Composable
private fun LiveStepDetail(
    live: dev.pistudio.remote.net.LiveState,
    paneId: String,
    onInnerToggle: () -> Unit = {}
) {
    val store = AppLocals.store
    val key = "live:$paneId"
    val open = store.stepOpen[key] ?: false
    Column(Modifier.fillMaxWidth().padding(start = 6.dp)) {
        if (live.thinking.isNotBlank()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .clickable {
                        onInnerToggle()
                        store.stepOpen[key] = !open
                    }
                    .padding(vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(if (open) "▾" else "▸", style = Pi.Small, color = Pi.Text3)
                Spacer(Modifier.width(6.dp))
                Text("深度思考", style = Pi.Small, color = Pi.Text2)
            }
            if (open) {
                Spacer(Modifier.height(4.dp))
                ThinkingText(live.thinking) {
                    onInnerToggle()
                    store.stepOpen[key] = false
                }
                Spacer(Modifier.height(4.dp))
            }
        }
        live.tools.forEach { tool ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                ToolStatus(tool.status)
                Spacer(Modifier.width(7.dp))
                Text("执行命令 · ${tool.name}", style = Pi.Small, color = Pi.Text3)
            }
        }
    }
}

/** 本轮还没有任何已提交的中间步骤时，生成中自己就是那一行头部 */
@Composable
private fun LiveHeader(live: dev.pistudio.remote.net.LiveState, paneId: String) {
    Column(Modifier.fillMaxWidth()) {
        if (live.thinking.isNotBlank() || live.tools.isNotEmpty()) {
            StepRow(live.thinking, live.tools, key = "live:$paneId", live = true)
        } else if (live.streaming) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(
                    color = Pi.Accent,
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(13.dp)
                )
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
    model: String,
    thinking: String,
    hasLevels: Boolean,
    onPickModel: () -> Unit,
    onPickThinking: () -> Unit,
    onSend: (String) -> Unit,
    onStop: () -> Unit
) {
    val hasContent = input.isNotBlank() || picks.isNotEmpty()
    var focused by remember { mutableStateOf(false) }
    // 平时就是一条矮胶囊（图3）；点进去 / 有内容 / 正在生成才展开成
    // 「输入框 + 模型与思考等级」（图1）。生成中一定要看得见模型和停止键，
    // 所以 streaming 也算展开。
    val expanded = focused || hasContent || streaming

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

        Column(
            Modifier
                .fillMaxWidth()
                .clip(Pi.FieldShape)
                .background(Pi.Fill)
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 6.dp, end = 6.dp, top = 2.dp, bottom = 2.dp),
                verticalAlignment = Alignment.Bottom
            ) {
                IconText(Icons.Filled.Image, "添加图片", onPickImages, tint = Pi.Text2)
                Box(Modifier.weight(1f)) {
                    Field(
                        value = input,
                        onValueChange = onInput,
                        placeholder = if (streaming) "补充一句（排队或打断）" else "发消息…",
                        singleLine = false,
                        minLines = if (expanded) 2 else 1,
                        maxLines = if (expanded) 8 else 1,
                        contentPadding = PaddingValues(
                            start = 6.dp,
                            // 右侧多留一截：字排到边上时手指容易按到旁边的停止键
                            end = 16.dp,
                            top = if (expanded) 8.dp else 12.dp,
                            bottom = if (expanded) 8.dp else 12.dp
                        ),
                        onFocusChange = { focused = it },
                        modifier = Modifier.background(Color.Transparent)
                    )
                }
                Spacer(Modifier.width(12.dp))
                Box(
                    Modifier
                        .size(30.dp)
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
                        Icon(Icons.Filled.Stop, "停止", tint = Color.White, modifier = Modifier.size(14.dp))
                    } else {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowForward,
                            "发送",
                            tint = Color.White,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }

            // 模型与思考等级收在输入框里，只在展开时占一行
            if (expanded) {
                HorizontalDivider(thickness = 0.5.dp, color = Pi.Line)
                Row(
                    Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Chip(text = model.ifEmpty { "模型" }, onClick = onPickModel)
                    if (hasLevels) Chip(text = thinking, onClick = onPickThinking)
                    if (streaming) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            CircularProgressIndicator(
                                color = Pi.Accent,
                                strokeWidth = 1.6.dp,
                                modifier = Modifier.size(12.dp)
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                if (aborting) "正在停止" else "生成中",
                                style = Pi.Caption,
                                color = Pi.Accent
                            )
                        }
                    }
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
    val store = AppLocals.store
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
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
            // 大图是唯一看得清整张图的地方，「存下来」就放在这一层。
            // 三种图片来源（附件 / 正文里的图 / 内联 data:）到这里已经是一个 URL，不用再分头做。
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 34.dp)
                    .background(Color(0x80_00_00_00), RoundedCornerShape(999.dp))
                    .clickable(enabled = !saving) {
                        saving = true
                        scope.launch {
                            try {
                                // 取图（网络）与写相册（磁盘）都不许占主线程：Api.bytes 是同步 execute()
                                val where = kotlinx.coroutines.withContext(
                                    kotlinx.coroutines.Dispatchers.IO
                                ) { dev.pistudio.remote.net.PhoneSave.save(url) }
                                store.toast(where)
                            } catch (e: Exception) {
                                // 一定带上原因：有些异常 message 是 null（主线程网络就是一条空 toast），
                                // 只说一句「保存失败」等于没报错，用户只会以为按钮坏了。
                                store.toast("保存失败：" + (e.message ?: e.javaClass.simpleName))
                            } finally {
                                saving = false
                            }
                        }
                    }
                    .padding(horizontal = 20.dp, vertical = 11.dp)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (saving) {
                        CircularProgressIndicator(
                            color = Color.White,
                            strokeWidth = 2.dp,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(
                        if (saving) "正在保存" else "保存到手机",
                        style = Pi.Small,
                        color = Color.White
                    )
                }
            }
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
    items += SheetItem("重新读取消息", hint = "只让手机再拉一次") { store.reloadChat(paneId) }
    items += SheetItem("重新加载这个会话", hint = "让电脑重启这个对话，会重读技能配置") {
        store.reloadSession(paneId)
    }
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
    key: String,
    message: Msg
): Pair<String, List<SheetItem>> {
    val items = ArrayList<SheetItem>()
    items += SheetItem("复制整条") { copyText(context, message.text) }
    if (message.text.isNotBlank()) {
        // 他要的是「只复制其中一段」，不是整段（2026-12-12）：选中后系统会弹自己的「复制」条
        items += SheetItem("选择这段文字", hint = "拖手柄选要的那部分") { store.selectingKey = key }
    }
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
            AppLog.w("解码不出图 $uri (${raw.size}B)")
            return null
        }
        val out = java.io.ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 82, out)
        bitmap.recycle()
        val data = out.toByteArray()
        android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP) to data.size
    } catch (e: Exception) {
        AppLog.w("图片读取失败 $uri", e)
        null
    }
}
