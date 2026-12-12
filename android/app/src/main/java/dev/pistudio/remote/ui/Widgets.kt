@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package dev.pistudio.remote.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.PersonOutline
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusEvent
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.pistudio.remote.app.Toast

// ———— 顶栏 ————

@Composable
fun PiTopBar(
    title: String,
    subtitle: String = "",
    onBack: (() -> Unit)? = null,
    /** 传 `Icons.Filled.Menu` 就是把返回键换成「开侧边栏」（对话页的会话列表在抽屉里） */
    backIcon: ImageVector? = null,
    actions: @Composable RowScope.() -> Unit = {}
) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(Pi.Bg)
            .statusBarsPadding()
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .height(52.dp)
                .padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (onBack != null) {
                IconText(
                    backIcon ?: Icons.AutoMirrored.Filled.ArrowBack,
                    if (backIcon != null) "会话列表" else "返回",
                    onBack
                )
            } else {
                Spacer(Modifier.width(12.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(
                    title,
                    style = Pi.H2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = if (onBack == null) TextAlign.Left else TextAlign.Left
                )
                if (subtitle.isNotEmpty()) {
                    Text(
                        subtitle,
                        style = Pi.Caption,
                        color = Pi.Text3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically,
                content = actions
            )
        }
    }
}

/**
 * “选择文字”包壳：只在开启时包 `SelectionContainer`，否则原样返回。
 *
 * 为什么不全局开：`SelectionContainer` 会接管文字上的手势，而我们这里长按菜单、链接点击、
 * 图片点开三样用的都是同一批事件（全局开会它们互相抢）。所以做成“要选才开”的模式，
 * 一次只让一个区域可选（会话里是一条消息，文件页是一份文件）。聊天与文件页共用这一份。
 */
@Composable
fun Selectable(on: Boolean, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    if (on) SelectionContainer(modifier = modifier.fillMaxWidth()) { content() } else content()
}

@Composable
fun IconText(icon: ImageVector, contentDescription: String, onClick: () -> Unit, tint: Color = Pi.Text) {
    Box(
        Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(icon, contentDescription, tint = tint, modifier = Modifier.size(21.dp))
    }
}

// ———— 底部导航 ————

data class TabItem(val key: String, val label: String, val icon: ImageVector)

val MainTabs = listOf(
    TabItem("chats", "对话", Icons.Filled.ChatBubbleOutline),
    TabItem("files", "文件", Icons.Filled.Folder),
    TabItem("me", "我的", Icons.Filled.PersonOutline)
)

@Composable
fun PiBottomBar(selected: String, onSelect: (String) -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(Pi.Bg)
            .navigationBarsPadding()
    ) {
        HorizontalDivider(thickness = 0.5.dp, color = Pi.Line)
        Row(Modifier.fillMaxWidth().height(56.dp)) {
            MainTabs.forEach { tab ->
                val active = tab.key == selected
                val tint by animateColorAsState(if (active) Pi.Accent else Pi.Text3, label = tab.key)
                Column(
                    Modifier
                        .weight(1f)
                        .clickable { onSelect(tab.key) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Icon(tab.icon, tab.label, tint = tint, modifier = Modifier.size(21.dp))
                    Spacer(Modifier.height(3.dp))
                    Text(tab.label, style = Pi.Caption, color = tint)
                }
            }
        }
    }
}

// ———— 卡片与列表 ————

@Composable
fun Panel(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit
) {
    Column(
        modifier
            .fillMaxWidth()
            .clip(Pi.CardShape)
            .background(Pi.Surface)
            .border(0.5.dp, Pi.Line, Pi.CardShape)
    ) { content() }
}

@Composable
fun SectionLabel(text: String, action: String = "", onAction: () -> Unit = {}) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(text, style = Pi.Small, color = Pi.Text3)
        Spacer(Modifier.weight(1f))
        if (action.isNotEmpty()) {
            Text(
                action,
                style = Pi.Small,
                color = Pi.Accent,
                modifier = Modifier.clickable(onClick = onAction)
            )
        }
    }
}

@Composable
fun ListRow(
    title: String,
    subtitle: String = "",
    caption: String = "",
    leading: @Composable (() -> Unit)? = null,
    trailing: @Composable (() -> Unit)? = null,
    detail: String = "",
    danger: Boolean = false,
    enabled: Boolean = true,
    onClick: (() -> Unit)? = null,
    onLongClick: (() -> Unit)? = null
) {
    val contentColor = if (danger) Pi.Danger else if (enabled) Pi.Text else Pi.Text3
    Row(
        Modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.45f)
            .combinedClickable(
                enabled = enabled && (onClick != null || onLongClick != null),
                onClick = { onClick?.invoke() },
                onLongClick = { onLongClick?.invoke() }
            )
            .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (leading != null) {
            leading()
            Spacer(Modifier.width(12.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = Pi.Body, color = contentColor, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (subtitle.isNotEmpty()) {
                Text(
                    subtitle,
                    style = Pi.Small,
                    color = Pi.Text3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 2.dp)
                )
            }
            if (caption.isNotEmpty()) {
                Text(caption, style = Pi.Caption, modifier = Modifier.padding(top = 2.dp))
            }
        }
        if (detail.isNotEmpty()) {
            Spacer(Modifier.width(8.dp))
            Text(detail, style = Pi.Small, color = Pi.Text3, maxLines = 1)
        }
        if (trailing != null) {
            Spacer(Modifier.width(8.dp))
            trailing()
        } else if (onClick != null) {
            Spacer(Modifier.width(4.dp))
            Icon(
                Icons.AutoMirrored.Filled.KeyboardArrowRight,
                null,
                tint = Pi.Text3,
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

@Composable
fun RowDivider() = HorizontalDivider(thickness = 0.5.dp, color = Pi.Line, modifier = Modifier.padding(start = 16.dp))

// ———— 按钮 ————

@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    loading: Boolean = false,
    modifier: Modifier = Modifier
) {
    val bg = if (enabled) Pi.Accent else Pi.Fill
    val fg = if (enabled) Color.White else Pi.Text3
    Row(
        modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(Pi.FieldShape)
            .background(bg)
            .clickable(enabled = enabled && !loading, onClick = onClick),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (loading) {
            CircularProgressIndicator(color = fg, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, style = Pi.Body, color = fg)
    }
}

@Composable
fun GhostButton(text: String, onClick: () -> Unit, icon: ImageVector? = null) {
    Row(
        Modifier
            .clip(Pi.FieldShape)
            .background(Pi.Fill)
            .clickable(onClick = onClick)
            .heightIn(min = 40.dp)
            .padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        if (icon != null) Icon(icon, null, tint = Pi.Text2, modifier = Modifier.size(17.dp))
        Text(text, style = Pi.Small, color = Pi.Text)
    }
}

@Composable
fun TextButton(text: String, onClick: () -> Unit, color: Color = Pi.Accent) {
    Text(
        text,
        style = Pi.Body,
        color = color,
        modifier = Modifier
            .clip(Pi.FieldShape)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp)
    )
}

// ———— 输入 ————

@Composable
fun Field(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String = "",
    singleLine: Boolean = true,
    maxLines: Int = 1,
    minLines: Int = 1,
    imeAction: ImeAction = ImeAction.Next,
    onDone: () -> Unit = {},
    keyboardType: androidx.compose.ui.text.input.KeyboardType = androidx.compose.ui.text.input.KeyboardType.Text,
    /** 改名这类「替换原有名字」的输入框：预填内容整段选中，直接打字就是覆盖 */
    selectAll: Boolean = false,
    /** 内边距：对话输入框要比普通表单矮一截，展开时再撑高 */
    contentPadding: PaddingValues = PaddingValues(horizontal = 14.dp, vertical = 13.dp),
    /** 对话输入框靠这个决定「展开不展开」（模型与思考等级只在聚焦时显示） */
    onFocusChange: (Boolean) -> Unit = {},
    modifier: Modifier = Modifier
) {
    // BasicTextField 给 String 时光标固定在 0，预填内容会被「插到前面」而不是接着写
    val selection = remember {
        mutableStateOf(
            if (selectAll && value.isNotEmpty()) androidx.compose.ui.text.TextRange(0, value.length)
            else androidx.compose.ui.text.TextRange(value.length)
        )
    }
    BasicTextField(
        value = TextFieldValue(value, selection.value),
        onValueChange = { next ->
            selection.value = next.selection
            onValueChange(next.text)
        },
        singleLine = singleLine,
        maxLines = maxLines,
        minLines = minLines,
        textStyle = Pi.Body.copy(color = Pi.Text),
        cursorBrush = SolidColor(Pi.Accent),
        keyboardOptions = KeyboardOptions(imeAction = imeAction, keyboardType = keyboardType),
        keyboardActions = KeyboardActions(onDone = { onDone() }, onSearch = { onDone() }),
        modifier = modifier
            .fillMaxWidth()
            .clip(Pi.FieldShape)
            .background(Pi.Fill)
            .onFocusEvent { onFocusChange(it.hasFocus) }
            .padding(contentPadding),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) Text(placeholder, style = Pi.Body, color = Pi.Text3)
                inner()
            }
        }
    )
}

@Composable
fun SearchField(value: String, onValueChange: (String) -> Unit, placeholder: String = "搜索") {
    Row(
        Modifier
            .fillMaxWidth()
            .height(42.dp)
            .clip(Pi.FieldShape)
            .background(Pi.Fill)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(Icons.Filled.Search, null, tint = Pi.Text3, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Box(Modifier.weight(1f)) {
            Field(
                value = value,
                onValueChange = onValueChange,
                placeholder = placeholder,
                imeAction = ImeAction.Search,
                modifier = Modifier.background(Color.Transparent)
            )
        }
        if (value.isNotEmpty()) {
            IconText(Icons.Filled.Close, "清空", { onValueChange("") })
        }
    }
}

// ———— 开关 ————

@Composable
fun Toggle(checked: Boolean, onChange: (Boolean) -> Unit, enabled: Boolean = true) {
    val track by animateColorAsState(if (checked) Pi.Accent else Pi.LineStrong, label = "track")
    Box(
        Modifier
            .width(44.dp)
            .height(26.dp)
            .clip(CircleShape)
            .background(track)
            .alpha(if (enabled) 1f else 0.4f)
            .clickable(enabled = enabled) { onChange(!checked) }
    ) {
        Box(
            Modifier
                .padding(3.dp)
                .size(20.dp)
                .align(if (checked) Alignment.CenterEnd else Alignment.CenterStart)
                .clip(CircleShape)
                .background(Color.White)
        )
    }
}

// ———— 状态 ————

@Composable
fun EmptyState(icon: ImageVector, title: String, hint: String = "", action: String = "", onAction: () -> Unit = {}) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 46.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Box(
            Modifier
                .size(64.dp)
                .clip(CircleShape)
                .background(Pi.Fill),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, null, tint = Pi.Text3, modifier = Modifier.size(26.dp))
        }
        Spacer(Modifier.height(14.dp))
        Text(title, style = Pi.Body, color = Pi.Text2, textAlign = TextAlign.Center)
        if (hint.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text(
                hint,
                style = Pi.Caption,
                color = Pi.Text3,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = 30.dp)
            )
        }
        if (action.isNotEmpty()) {
            Spacer(Modifier.height(16.dp))
            GhostButton(action, onAction)
        }
    }
}

@Composable
fun LoadingBlock() {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 26.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        CircularProgressIndicator(color = Pi.Accent, strokeWidth = 2.dp, modifier = Modifier.size(17.dp))
        Spacer(Modifier.width(8.dp))
        Text("加载中", style = Pi.Small, color = Pi.Text3)
    }
}

@Composable
fun StatusDot(color: Color, size: androidx.compose.ui.unit.Dp = 7.dp) {
    Box(
        Modifier
            .size(size)
            .clip(CircleShape)
            .background(color)
    )
}

@Composable
fun Tag(text: String, color: Color = Pi.Text2, bg: Color = Pi.Fill) {
    Text(
        text,
        style = Pi.Caption,
        color = color,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .clip(androidx.compose.foundation.shape.RoundedCornerShape(Pi.RadiusChip))
            .background(bg)
            .padding(horizontal = 7.dp, vertical = 3.dp)
    )
}

// ———— 弹窗 ————

@Composable
fun PiDialog(
    title: String,
    message: String = "",
    confirm: String = "确定",
    dismiss: String = "取消",
    danger: Boolean = false,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    content: @Composable (() -> Unit)? = null
) {
    Dialog(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(Pi.CardShape)
                .background(Pi.Surface)
                .padding(20.dp)
        ) {
            Text(title, style = Pi.H2)
            if (message.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(message, style = Pi.Small, color = Pi.Text2)
            }
            if (content != null) {
                Spacer(Modifier.height(14.dp))
                content()
            }
            Spacer(Modifier.height(18.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                if (dismiss.isNotEmpty()) {
                    Box(
                        Modifier
                            .weight(1f)
                            .clip(Pi.FieldShape)
                            .background(Pi.Fill)
                            .clickable(onClick = onDismiss)
                            .height(44.dp),
                        contentAlignment = Alignment.Center
                    ) { Text(dismiss, style = Pi.Body, color = Pi.Text2) }
                }
                Box(
                    Modifier
                        .weight(1f)
                        .clip(Pi.FieldShape)
                        .background(if (danger) Pi.Danger else Pi.Accent)
                        .clickable(onClick = onConfirm)
                        .height(44.dp),
                    contentAlignment = Alignment.Center
                ) { Text(confirm, style = Pi.Body, color = Color.White) }
            }
        }
    }
}

/** 长按菜单：底部动作面板，比锚点小菜单好点、也不会被裁切 */
@Composable
fun ActionSheet(title: String, items: List<SheetItem>, onDismiss: () -> Unit) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Box(
            Modifier
                .fillMaxSize()
                // 点灰色区域（面板以外）= 取消。usePlatformDefaultWidth=false 之后整个屏幕
                // 都是弹窗内容，系统那层「点外面关闭」已经不存在了，得自己接。
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onDismiss
                ),
            contentAlignment = Alignment.BottomCenter
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(androidx.compose.foundation.shape.RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
                    .background(Pi.Surface)
                    // 面板自身的空白处不算「外面」：把点击吃掉，别穿透到遮罩上把面板关掉
                    .pointerInput(Unit) { detectTapGestures { } }
                    .navigationBarsPadding()
                    .imePadding()
            ) {
                if (title.isNotEmpty()) {
                    Text(
                        title,
                        style = Pi.Caption,
                        color = Pi.Text3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 6.dp)
                    )
                }
                items.forEachIndexed { index, item ->
                    if (index > 0) HorizontalDivider(thickness = 0.5.dp, color = Pi.Line, modifier = Modifier.padding(horizontal = 20.dp))
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clickable {
                                onDismiss()
                                item.onClick()
                            }
                            .padding(horizontal = 20.dp, vertical = 15.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(item.text, style = Pi.Body, color = if (item.danger) Pi.Danger else Pi.Text)
                        if (item.hint.isNotEmpty()) {
                            Spacer(Modifier.width(8.dp))
                            Text(item.hint, style = Pi.Caption, color = Pi.Text3)
                        }
                    }
                }
                HorizontalDivider(thickness = 6.dp, color = Pi.BgSoft)
                Box(
                    Modifier
                        .fillMaxWidth()
                        .clickable(onClick = onDismiss)
                        .padding(vertical = 15.dp),
                    contentAlignment = Alignment.Center
                ) { Text("取消", style = Pi.Body, color = Pi.Text2) }
                Spacer(Modifier.height(4.dp))
            }
        }
    }
}

data class SheetItem(val text: String, val danger: Boolean = false, val hint: String = "", val onClick: () -> Unit)
@Composable
fun InputDialog(
    title: String,
    label: String,
    initial: String,
    confirm: String = "保存",
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit
) {
    var text by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(initial) }
    PiDialog(
        title = title,
        confirm = confirm,
        dismiss = "取消",
        onConfirm = { onConfirm(text.trim()) },
        onDismiss = onDismiss
    ) {
        Column {
            if (label.isNotEmpty()) {
                Text(label, style = Pi.Caption, color = Pi.Text3, modifier = Modifier.padding(bottom = 6.dp))
            }
            Field(
                value = text,
                onValueChange = { text = it },
                placeholder = "",
                selectAll = true,
                imeAction = ImeAction.Done,
                onDone = { onConfirm(text.trim()) }
            )
        }
    }
}

// ———— Toast ————

@Composable
fun ToastHost(toasts: List<Toast>) {
    val latest = toasts.lastOrNull() ?: return
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        Box(
            Modifier
                .padding(bottom = 92.dp)
                .widthIn(max = 320.dp)
                .clip(Pi.FieldShape)
                .background(Color(0xE6_1B_1D_22))
                .padding(horizontal = 14.dp, vertical = 10.dp)
        ) {
            Text(latest.text, style = Pi.Small, color = Color.White)
        }
    }
}

@Composable
fun RefreshButton(onClick: () -> Unit) {
    IconText(Icons.Filled.Refresh, "刷新", onClick, tint = Pi.Text2)
}

@Composable
fun AddButton(onClick: () -> Unit) {
    IconText(Icons.Filled.Add, "新建", onClick)
}

@Composable
fun Chip(text: String, onClick: () -> Unit, selected: Boolean = false) {
    Row(
        Modifier
            .clip(CircleShape)
            .background(if (selected) Pi.AccentSoft else Pi.Fill)
            .clickable(onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text,
            style = Pi.Caption.copy(color = if (selected) Pi.Accent else Pi.Text2),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
