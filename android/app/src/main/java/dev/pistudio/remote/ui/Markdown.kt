package dev.pistudio.remote.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.ClickableText
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 轻量 markdown：只处理模型输出里真会出现的语法（标题、列表、引用、分隔线、代码块、
 * GFM 表格、粗斜体、行内代码、删除线、链接、图片）。
 * 不做完整 CommonMark —— 解析越简单，越不会把 bash 输出里的 `| --- |` 当成表格。
 */

sealed class MdBlock {
    data class Heading(val level: Int, val text: String) : MdBlock()
    data class Paragraph(val text: String) : MdBlock()
    data class Bullet(val text: String, val index: Int, val depth: Int) : MdBlock()
    data class Quote(val text: String) : MdBlock()
    data class Code(val lang: String, val code: String) : MdBlock()
    object Divider : MdBlock()
    data class Table(val header: List<String>, val rows: List<List<String>>) : MdBlock()
    data class Image(val alt: String, val path: String) : MdBlock()
}

private val FENCE = Regex("^\\s*```(.*)$")
private val HEADING = Regex("^(#{1,6})\\s+(.*)$")
private val BULLET = Regex("^(\\s*)([-*+]|\\d+[.)])\\s+(.*)$")
// 中文习惯「-要点」不空格：只在中文字符紧跟标记时才放宽，避免把「-5°C」当成列表
private val BULLET_TIGHT = Regex("^(\\s*)([-*+])([\u4e00-\u9fff].*)$")
private val BARE_MARK = Regex("^\\s*[-*+]$")
private val QUOTE = Regex("^>\\s?(.*)$")
private val HR = Regex("^\\s*([-*_])\\s*(\\1\\s*){2,}$")
private val IMG_ONLY = Regex("^!\\[(.*)]\\((.*)\\)$")
private val TABLE_SEP = Regex("^\\s*\\|?\\s*:?[-—]{1,}:?\\s*(\\|\\s*:?[-—]{1,}:?\\s*)*\\|?\\s*$")

fun splitMarkdown(text: String): List<MdBlock> {
    val lines = text.replace("\r\n", "\n").split("\n")
    val out = ArrayList<MdBlock>()
    val paragraph = ArrayList<String>()
    val code = ArrayList<String>()
    var inCode = false
    var codeLang = ""
    var index = 0
    // 有序列表的编号**自己数**，不照抄标记里的数字。两个真实原因：
    // ① 2026-12-11 真机：`10.` 被 `marker.firstOrNull()` 截成「1.」，第 10、11 项显示成 1、1；
    // ② 模型常把每一项都写成「1.」，照抄就整屏都是 1.——网页版走原生 <ol>，浏览器是顺序编号的，
    //    正确行为跟它一致：第一项用标记里的数字（没有就 1），后面接着往下数。
    // 空行**不**重置（同类型列表中间空一行是 CommonMark 的松散列表，编号要继续）；
    // 出现别的块类型、或换成另一种标记，才算换了一个列表；回到浅一层，深一层的编号作废。
    val ordCounter = HashMap<Int, Int>()
    val dropOrd: (Int) -> Unit = { depth ->
        ordCounter.keys.filter { it >= depth }.forEach { ordCounter.remove(it) }
    }

    fun flushParagraph() {
        if (paragraph.isEmpty()) return
        val joined = paragraph.joinToString("\n")
        paragraph.clear()
        val image = IMG_ONLY.find(joined.trim())
        out += if (image != null) MdBlock.Image(image.groupValues[1], image.groupValues[2])
        else MdBlock.Paragraph(joined)
    }

    fun flushCode() {
        out += MdBlock.Code(codeLang, code.joinToString("\n"))
        code.clear()
        codeLang = ""
    }

    while (index < lines.size) {
        val line = lines[index]
        val fence = FENCE.find(line)
        if (fence != null) {
            if (inCode) {
                flushCode()
                inCode = false
            } else {
                flushParagraph()
                ordCounter.clear()
                inCode = true
                codeLang = fence.groupValues[1].trim()
            }
            index++
            continue
        }
        if (inCode) {
            code += line
            index++
            continue
        }
        if (line.isBlank()) {
            flushParagraph()
            index++
            continue
        }
        // 表格：本行含 |，下一行是 |---| 形态的分隔行（全角破折号也认）
        if (line.contains('|') && index + 1 < lines.size && TABLE_SEP.matches(lines[index + 1])) {
            flushParagraph()
            ordCounter.clear()
            val header = splitRow(line)
            val rows = ArrayList<List<String>>()
            index += 2
            while (index < lines.size && lines[index].contains('|') && lines[index].isNotBlank()) {
                rows += splitRow(lines[index])
                index++
            }
            out += MdBlock.Table(header, rows)
            continue
        }
        if (HR.matches(line)) {
            flushParagraph()
            ordCounter.clear()
            out += MdBlock.Divider
            index++
            continue
        }
        val heading = HEADING.find(line)
        if (heading != null) {
            flushParagraph()
            ordCounter.clear()
            out += MdBlock.Heading(heading.groupValues[1].length, heading.groupValues[2].trim())
            index++
            continue
        }
        val quote = QUOTE.find(line)
        if (quote != null) {
            flushParagraph()
            ordCounter.clear()
            out += MdBlock.Quote(quote.groupValues[1])
            index++
            continue
        }
        if (BARE_MARK.matches(line)) {
            // 只有标记没有内容（常见于「-」单独成行），画个孤零零的点更难看
            flushParagraph()
            index++
            continue
        }
        val tight = BULLET_TIGHT.find(line)
        if (tight != null) {
            flushParagraph()
            ordCounter.clear() // 「-紧跟中文」这种紧排的是无序列表，编号作废
            out += MdBlock.Bullet(tight.groupValues[3].trim(), 0, tight.groupValues[1].length / 2)
            index++
            continue
        }
        val bullet = BULLET.find(line)
        if (bullet != null) {
            flushParagraph()
            val marker = bullet.groupValues[2]
            val depth = bullet.groupValues[1].length / 2
            var num = 0
            if (marker.first().isDigit()) {
                dropOrd(depth + 1)
                // 整段数字都要（`filter {}.toIntOrNull()`），不是只取第一位
                num = ordCounter[depth]?.plus(1) ?: (marker.filter { it.isDigit() }.toIntOrNull() ?: 1)
                ordCounter[depth] = num
            } else {
                dropOrd(depth) // 同层换成了无序列表：这一层及更深的编号作废
            }
            out += MdBlock.Bullet(text = bullet.groupValues[3].trim(), index = num, depth = depth)
            index++
            continue
        }
        ordCounter.clear() // 普通文本行会结束列表
        paragraph += line.trim()
        index++
    }
    if (inCode) flushCode()
    flushParagraph()
    return out
}

private fun splitRow(line: String): List<String> {
    var body = line.trim()
    if (body.startsWith("|")) body = body.substring(1)
    if (body.endsWith("|")) body = body.substring(0, body.length - 1)
    return body.split("|").map { cleanCell(it.trim()) }
}

/** 单元格只留文字：模型爱在格里塞 ** 和半截反引号，全剥掉最干净 */
private fun cleanCell(text: String): String =
    text.replace("**", "").replace("__", "").replace("~~", "").replace("`", "")

// ———— 行内语法 ————

private val CODE_SPAN = Regex("`([^`]+)`")
private val LINK = Regex("\\[([^\\]]+)]\\(([^)\\s]+)\\)")
private val BOLD = Regex("\\*\\*([^*]+)\\*\\*|__([^_]+)__")
private val ITALIC = Regex("(?<!\\*)\\*([^*\\n]+)\\*(?!\\*)")
private val UNDER = Regex("(?<![A-Za-z0-9])_([^_\\n]+)_(?![A-Za-z0-9])")
private val STRIKE = Regex("~~([^~]+)~~")

private val StyleCode = SpanStyle(fontFamily = FontFamily.Monospace, background = Pi.Fill)
private val StyleBold = SpanStyle(fontWeight = FontWeight.Bold)
private val StyleItalic = SpanStyle(fontStyle = androidx.compose.ui.text.font.FontStyle.Italic)
private val StyleStrike = SpanStyle(textDecoration = TextDecoration.LineThrough)
private val StyleLink = SpanStyle(color = Pi.Accent, textDecoration = TextDecoration.Underline)

/**
 * 行内语法 → AnnotatedString。
 * 先按反引号切段（代码里的 * 不再解析），段内再按「最早出现的标记」递归展开，
 * 顺序偏移天然正确 —— 不做占位符替换，那种写法一遇到嵌套就错位。
 */
fun inlineMarkdown(text: String): AnnotatedString = buildAnnotatedString {
    var rest = text
    while (true) {
        val match = CODE_SPAN.find(rest) ?: break
        if (match.range.first > 0) appendInline(rest.substring(0, match.range.first))
        withStyle(StyleCode) { append(match.groupValues[1]) }
        rest = rest.substring(match.range.last + 1)
    }
    if (rest.isNotEmpty()) appendInline(rest)
}

private fun AnnotatedString.Builder.appendInline(text: String) {
    if (text.isEmpty()) return
    val marks = listOfNotNull(
        LINK.find(text)?.let { Mark(it, Kind.LINK) },
        BOLD.find(text)?.let { Mark(it, Kind.BOLD) },
        STRIKE.find(text)?.let { Mark(it, Kind.STRIKE) },
        ITALIC.find(text)?.let { Mark(it, Kind.ITALIC) },
        UNDER.find(text)?.let { Mark(it, Kind.ITALIC) }
    ).filter { it.match.value.isNotEmpty() }.minByOrNull { it.match.range.first }

    if (marks == null) {
        append(text)
        return
    }
    val match = marks.match
    if (match.range.first > 0) append(text.substring(0, match.range.first))
    when (marks.kind) {
        Kind.LINK -> {
            val label = match.groupValues[1]
            val url = match.groupValues[2]
            pushStringAnnotation("url", url)
            withStyle(StyleLink) { append(label) }
            pop()
        }

        Kind.BOLD -> withStyle(StyleBold) { appendInline(match.groupValues[1].ifEmpty { match.groupValues[2] }) }
        Kind.ITALIC -> withStyle(StyleItalic) { appendInline(match.groupValues[1]) }
        Kind.STRIKE -> withStyle(StyleStrike) { appendInline(match.groupValues[1]) }
    }
    appendInline(text.substring(match.range.last + 1))
}

private enum class Kind { LINK, BOLD, ITALIC, STRIKE }
private data class Mark(val match: MatchResult, val kind: Kind)

// ———— 渲染 ————

@Composable
fun MarkdownBody(
    text: String,
    projectPath: String = "",
    onImageTap: (String) -> Unit = {},
    onLong: (() -> Unit)? = null
) {
    val blocks = remember(text) { splitMarkdown(text) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block -> MdBlockView(block, projectPath, onImageTap, onLong) }
    }
}

/**
 * 只渲染**一个** Markdown 块。
 * 公开是为了「文档视图」能在 LazyColumn 里逐块渲染：整篇塑成一个 Column 时，
 * 大文件会被测成一条几万像素高的东西，Compose 的约束直接表示不了就崩
 * （2026-12-12：点 `README.md` 闪退 `Can't represent a width of 0 and height of 307985 in Constraints`）。
 * 聊天里不曝这个险是因为每条消息本来就短。
 */
@Composable
fun MdBlockView(
    block: MdBlock,
    projectPath: String = "",
    onImageTap: (String) -> Unit = {},
    onLong: (() -> Unit)? = null
) {
    when (block) {
        is MdBlock.Heading -> {
            val size = when (block.level) {
                1 -> 20.sp
                2 -> 18.sp
                3 -> 16.sp
                else -> 15.sp
            }
            Text(
                remember(block.text) { inlineMarkdown(block.text) },
                style = Pi.Body.copy(
                    fontSize = size,
                    fontWeight = FontWeight.SemiBold,
                    lineHeight = size * 1.45f
                )
            )
        }

        is MdBlock.Paragraph -> ParagraphText(block.text, onLong = onLong)
        is MdBlock.Bullet -> BulletRow(block, onLong)
        is MdBlock.Quote -> Row(Modifier.fillMaxWidth()) {
            Box(
                Modifier
                    .width(3.dp)
                    .background(Pi.LineStrong)
            )
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) { ParagraphText(block.text, color = Pi.Text2) }
        }

        is MdBlock.Code -> CodeBlock(block.code, block.lang)
        MdBlock.Divider -> Box(
            Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(Pi.Line)
        )

        is MdBlock.Table -> TableBlock(block.header, block.rows)
        is MdBlock.Image -> MdImage(block.path, block.alt, projectPath, onImageTap)
    }
}

@Composable
fun ParagraphText(text: String, color: Color = Pi.Text, onLong: (() -> Unit)? = null) {
    val context = LocalContext.current
    val annotated = remember(text) { inlineMarkdown(text) }
    // detectTapGestures 给的是坐标，要经 TextLayoutResult 换算成字符下标才能查链接标注
    var layout by remember(text) { mutableStateOf<TextLayoutResult?>(null) }
    Text(
        annotated,
        style = Pi.Body.copy(color = color),
        onTextLayout = { layout = it },
        modifier = Modifier.pointerInput(annotated, onLong) {
            // 自己接管手势：ClickableText 会把长按整段吞掉，消息级的「复制/回溯」就废了
            detectTapGestures(
                onTap = { position ->
                    val result = layout ?: return@detectTapGestures
                    val offset = result.getOffsetForPosition(position)
                    annotated.getStringAnnotations("url", offset, offset).firstOrNull()
                        ?.let { openUrl(context, it.item) }
                },
                onLongPress = { onLong?.invoke() }
            )
        }
    )
}

fun openUrl(context: Context, url: String) {
    try {
        val target = if (url.startsWith("http://") || url.startsWith("https://")) url else "https://$url"
        context.startActivity(
            android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(target))
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        )
    } catch (_: Exception) {
    }
}

@Composable
private fun BulletRow(block: MdBlock.Bullet, onLong: (() -> Unit)? = null) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = (block.depth * 14).dp)
    ) {
        Text(
            if (block.index > 0) "${block.index}." else "•",
            style = Pi.Body,
            color = Pi.Text3,
            // 死宽 20.dp 时两位数编号（10.、99.）会被挤掉/折行——只给最小宽度，不够就自己撑开；
            // 一位数时最小宽度仍然让正文对齐。
            maxLines = 1,
            modifier = Modifier.widthIn(min = 20.dp).padding(end = 4.dp)
        )
        Column(Modifier.weight(1f)) { ParagraphText(block.text, onLong = onLong) }
    }
}

@Composable
fun CodeBlock(code: String, lang: String) {
    val context = LocalContext.current
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(Pi.BgSoft)
            .padding(vertical = 10.dp)
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
            Text(lang.ifEmpty { "code" }, style = Pi.Caption, color = Pi.Text3, modifier = Modifier.weight(1f))
            Text(
                "复制",
                style = Pi.Caption,
                color = Pi.Accent,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable {
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("code", code))
                    }
                    .padding(horizontal = 6.dp, vertical = 2.dp)
            )
        }
        Spacer(Modifier.height(6.dp))
        Text(
            code,
            style = Pi.Mono,
            color = Pi.Text,
            modifier = Modifier
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp)
        )
    }
}

@Composable
private fun TableBlock(header: List<String>, rows: List<List<String>>) {
    if (header.isEmpty()) return
    val width = if (header.size <= 3) 118.dp else 150.dp
    Row(
        Modifier
            .horizontalScroll(rememberScrollState())
            .clip(RoundedCornerShape(10.dp))
            .border(0.5.dp, Pi.Line, RoundedCornerShape(10.dp))
    ) {
        Column(Modifier.background(Pi.Surface)) {
            Row(Modifier.background(Pi.BgSoft)) {
                header.forEach { cell ->
                    Text(
                        cell,
                        style = Pi.Small.copy(color = Pi.Text, fontWeight = FontWeight.SemiBold),
                        modifier = Modifier
                            .width(width)
                            .padding(horizontal = 10.dp, vertical = 8.dp)
                    )
                }
            }
            rows.forEach { row ->
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(0.5.dp)
                        .background(Pi.Line)
                )
                Row {
                    repeat(header.size) { column ->
                        Text(
                            row.getOrElse(column) { "" },
                            style = Pi.Small,
                            color = Pi.Text,
                            modifier = Modifier
                                .width(width)
                                .padding(horizontal = 10.dp, vertical = 8.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MdImage(path: String, alt: String, projectPath: String, onTap: (String) -> Unit) {
    val url = resolveImageUrl(path, projectPath)
    if (url.isEmpty()) {
        Text("[图片 $alt]", style = Pi.Small, color = Pi.Text3)
        return
    }
    coil.compose.AsyncImage(
        model = url,
        contentDescription = alt,
        modifier = Modifier
            .fillMaxWidth()
            .height(220.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable { onTap(path) }
            .background(Pi.BgSoft)
    )
}

/**
 * 图片地址：http/data 直连；电脑上的路径交给 /api/local-image 读盘直出
 * （手机不碰你的磁盘）；相对路径按会话项目目录拼。
 */
fun resolveImageUrl(raw: String, projectPath: String): String {
    val value = raw.trim().removeSurrounding("<", ">")
    if (value.isEmpty()) return ""
    if (value.startsWith("http://") || value.startsWith("https://") || value.startsWith("data:") ||
        value.startsWith("/api/")
    ) return value
    val cleaned = value.removePrefix("file://")
    val absolute = cleaned.startsWith("/") || cleaned.startsWith("\\\\") ||
        Regex("^[A-Za-z]:[\\\\/]").matches(cleaned)
    val target = when {
        absolute -> cleaned
        projectPath.isNotEmpty() -> joinPath(projectPath, cleaned)
        else -> return ""
    }
    return "/api/local-image?p=" + android.net.Uri.encode(target)
}

private fun joinPath(base: String, rest: String): String {
    val separator = if (base.contains('\\')) '\\' else '/'
    return base.trimEnd('/', '\\') + separator + rest.trimStart('/', '\\')
}
