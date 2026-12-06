package dev.pistudio.remote;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.text.Layout;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.AbsoluteSizeSpan;
import android.text.style.BackgroundColorSpan;
import android.text.style.ForegroundColorSpan;
import android.text.style.LeadingMarginSpan;
import android.text.style.LineBackgroundSpan;
import android.text.style.StrikethroughSpan;
import android.text.style.StyleSpan;
import android.text.style.TypefaceSpan;
import android.text.style.URLSpan;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 轻量 Markdown → Spannable。只做聊天里常见的几类：
 * 围栏代码、标题、列表、引用、分隔线、行内代码、粗斜体、删除线、链接。
 * 目标不是完整解析，而是让模型输出在手机上读起来舒服。
 *
 * 表格是例外：{@link #render} 只会把它当普通文字排出来（管道符原样显示），
 * 聊天气泡必须走 {@link #renderBody} —— 它把正文切成文本块与表格块，
 * 表格块交给 {@link TableView} 自己画网格与折行。
 */
public final class Markdown {
    private static final int MAX_CHARS = 48000;
    private static final Pattern ORDERED = Pattern.compile("^(\\s*)(\\d{1,3})[.)]\\s+(.*)$");
    private static final Pattern BARE_URL = Pattern.compile("https?://[^\\s)】]+");
    private static final Pattern HEADING = Pattern.compile("^(#{1,6})\\s+(.*)$");
    /** 分隔行的一格：至少一个 - 或 —，两端可带对齐冒号。中文模型常把 --- 写成 ——，一并接受 */
    private static final Pattern SEPARATOR_CELL = Pattern.compile("^:?[-—–]{1,}:?$");

    private Markdown() {}

    public interface LinkHandler {
        void open(String url);
    }

    public static CharSequence render(Context context, String source, float baseSp, int color,
                                      boolean assistant, LinkHandler links) {
        String text = source == null ? "" : source.replace("\r\n", "\n").replace('\r', '\n');
        if (text.length() > MAX_CHARS) {
            text = text.substring(0, MAX_CHARS) + "\n\n…（内容过长，已截断）";
        }
        int basePx = sp(context, baseSp);
        SpannableStringBuilder out = new SpannableStringBuilder();
        String[] lines = text.split("\n", -1);
        boolean inCode = false;
        int codeStart = -1;
        boolean firstLine = true;

        for (String raw : lines) {
            String line = raw;
            String trimmed = line.trim();

            if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
                if (inCode) {
                    // 收尾：给整块补一层浅底，行内已经逐行加过了
                    int end = out.length();
                    if (codeStart >= 0 && end > codeStart) {
                        out.setSpan(new TypefaceSpan("monospace"), codeStart, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    }
                    out.append("\n");
                    inCode = false;
                    codeStart = -1;
                } else {
                    if (out.length() > 0) out.append("\n");
                    inCode = true;
                    codeStart = out.length();
                }
                firstLine = false;
                continue;
            }

            if (inCode) {
                int start = out.length();
                out.append(line.isEmpty() ? " " : line);
                int end = out.length();
                out.setSpan(new TypefaceSpan("monospace"), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new AbsoluteSizeSpan(Math.max(11, Math.round(baseSp * 0.94f)), true),
                        start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new ForegroundColorSpan(0xFF3C4048), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new LineBackgroundSpan() {
                    @Override
                    public void drawBackground(Canvas canvas, Paint paint, int left, int right,
                                               int top, int baseline, int bottom, CharSequence lineText,
                                               int lineStart, int lineEnd, int lineNumber) {
                        int oldColor = paint.getColor();
                        Paint.Style oldStyle = paint.getStyle();
                        paint.setStyle(Paint.Style.FILL);
                        paint.setColor(Ui.CODE_BG);
                        canvas.drawRect(left, top - 2, right, bottom + 2, paint);
                        paint.setColor(oldColor);
                        paint.setStyle(oldStyle);
                    }
                }, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.append("\n");
                firstLine = false;
                continue;
            }

            if (trimmed.isEmpty()) {
                out.append("\n");
                firstLine = true;
                continue;
            }

            // 分隔线
            if (trimmed.matches("^([-*_])\\1{2,}$")) {
                int start = out.length();
                out.append("────────────────");
                out.setSpan(new ForegroundColorSpan(Ui.LINE), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.append("\n");
                firstLine = false;
                continue;
            }

            // 标题
            Matcher heading = HEADING.matcher(trimmed);
            if (heading.matches()) {
                int level = heading.group(1).length();
                String content = heading.group(2);
                float scale = level == 1 ? 1.34f : level == 2 ? 1.2f : 1.08f;
                int start = out.length();
                inline(out, content, baseSp, color, links);
                out.setSpan(new AbsoluteSizeSpan(Math.round(baseSp * scale), true),
                        start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new StyleSpan(Typeface.BOLD), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                if (level >= 3) {
                    out.setSpan(new ForegroundColorSpan(color), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                }
                out.append("\n");
                firstLine = false;
                continue;
            }

            // 引用
            if (trimmed.startsWith(">")) {
                String content = trimmed.substring(1).trim();
                int start = out.length();
                inline(out, content, baseSp, Ui.INK2, links);
                out.setSpan(new ForegroundColorSpan(Ui.INK2), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new LeadingMarginSpan.Standard(dp(context, 12), dp(context, 12)),
                        start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.append("\n");
                firstLine = false;
                continue;
            }

            // 任务列表 / 无序列表
            if (trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("+ ")) {
                String content = trimmed.substring(2).trim();
                int start = out.length();
                if (content.startsWith("[ ]") || content.startsWith("[x]") || content.startsWith("[X]")) {
                    boolean done = !content.startsWith("[ ]");
                    out.append(done ? "☑ " : "☐ ");
                    content = content.substring(3).trim();
                } else {
                    out.append("• ");
                }
                inline(out, content, baseSp, color, links);
                out.setSpan(new LeadingMarginSpan.Standard(0, dp(context, 15)),
                        start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.append("\n");
                firstLine = false;
                continue;
            }

            Matcher ordered = ORDERED.matcher(line);
            if (ordered.matches()) {
                String content = ordered.group(3);
                int start = out.length();
                out.append(ordered.group(2)).append(". ");
                out.setSpan(new ForegroundColorSpan(Ui.INK2), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                inline(out, content, baseSp, color, links);
                out.setSpan(new LeadingMarginSpan.Standard(0, dp(context, 18)),
                        start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.append("\n");
                firstLine = false;
                continue;
            }

            inline(out, line, baseSp, color, links);
            out.append("\n");
            firstLine = false;
        }

        if (inCode) {
            out.append("\n");
        }
        // 去掉末尾多余空行，避免气泡底部留白过大
        while (out.length() > 1 && out.charAt(out.length() - 1) == '\n'
                && out.charAt(out.length() - 2) == '\n') {
            out.delete(out.length() - 1, out.length());
        }
        if (out.length() > 0 && out.charAt(out.length() - 1) == '\n') {
            out.delete(out.length() - 1, out.length());
        }
        return out;
    }

    /**
     * 把一段正文塞进容器：连续的普通文字合成一个 TextView，表格单独变成可横向滚动的 TableView。
     *
     * @param maxWidthPx 表格最多铺开多宽；超过就横向滚动，不要指望 6 列的表格能塞进手机窄屏
     */
    public static void renderBody(Context context, LinearLayout container, String source,
                                  float baseSp, int color, LinkHandler links, int maxWidthPx) {
        container.removeAllViews();
        String text = source == null ? "" : source.replace("\r\n", "\n").replace('\r', '\n');
        if (text.length() > MAX_CHARS) {
            text = text.substring(0, MAX_CHARS) + "\n\n…（内容过长，已截断）";
        }
        int count = 0;
        for (Block block : splitBlocks(text)) {
            if (block.table) {
                if (block.rows.isEmpty()) continue;
                HorizontalScrollView scroll = new HorizontalScrollView(context);
                scroll.setHorizontalScrollBarEnabled(false);
                scroll.setVerticalScrollBarEnabled(false);
                scroll.setFillViewport(false);
                scroll.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);
                TableView table = new TableView(context, block.rows, baseSp - 1.5f, maxWidthPx);
                scroll.addView(table, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                params.topMargin = count == 0 ? 0 : Ui.dp(context, 5);
                params.bottomMargin = Ui.dp(context, 5);
                container.addView(scroll, params);
                // 宽表在手机上一屏放不下，右侧那一列被截断看起来像「渲染坏了」，
                // 因此明确告诉用户还能横向滑动
                if (table.getTableWidth() > maxWidthPx) {
                    TextView hint = Ui.text(context,
                            "共 " + table.getColumnCount() + " 列，左右滑动查看", 11f, Ui.INK3, false);
                    hint.setGravity(android.view.Gravity.END);
                    LinearLayout.LayoutParams hintParams = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    hintParams.bottomMargin = Ui.dp(context, 5);
                    container.addView(hint, hintParams);
                }
                count += 1;
            } else {
                if (block.text.trim().isEmpty()) continue;
                TextView view = Ui.text(context, "", baseSp, color, false);
                view.setText(render(context, block.text, baseSp, color, true, links));
                bindLinks(view);
                container.addView(view, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                count += 1;
            }
        }
    }

    /** 一块内容：要么是普通文本，要么是一张表（第一行为表头）。 */
    private static final class Block {
        boolean table;
        String text;
        List<String[]> rows;
    }

    /**
     * 按「表格 vs 文本」切开正文。
     *
     * 判定一个表格必须同时满足：当前行含 |，且下一行是 |---| 形式的分隔行。
     * 代码块里的内容一律不认，否则 bash 里的 | 管道会被吃掉。
     */
    private static List<Block> splitBlocks(String text) {
        List<Block> blocks = new ArrayList<>();
        String[] lines = text.split("\n", -1);
        StringBuilder buffer = new StringBuilder();
        boolean inCode = false;

        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            String trimmed = line.trim();

            if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
                inCode = !inCode;
                buffer.append(line).append('\n');
                continue;
            }

            if (!inCode && isTableHead(lines, i)) {
                flush(blocks, buffer);
                int columns = splitRow(line).length;
                List<String[]> rows = new ArrayList<>();
                rows.add(normalizeRow(splitRow(line), columns));
                i += 2; // 跳过表头与分隔行
                for (; i < lines.length; i++) {
                    String rowLine = lines[i];
                    String rowTrim = rowLine.trim();
                    if (rowTrim.isEmpty() || rowTrim.indexOf('|') < 0
                            || rowTrim.startsWith("```") || rowTrim.startsWith("~~~")) {
                        break;
                    }
                    rows.add(normalizeRow(splitRow(rowLine), columns));
                }
                i -= 1; // 外层循环还要 +1
                Block block = new Block();
                block.table = true;
                block.rows = rows;
                blocks.add(block);
                continue;
            }

            buffer.append(line).append('\n');
        }
        flush(blocks, buffer);
        return blocks;
    }

    private static void flush(List<Block> blocks, StringBuilder buffer) {
        if (buffer.length() == 0) return;
        Block block = new Block();
        block.text = buffer.toString();
        blocks.add(block);
        buffer.setLength(0);
    }

    private static boolean isTableHead(String[] lines, int index) {
        if (index + 1 >= lines.length) return false;
        String head = lines[index].trim();
        if (head.isEmpty() || head.indexOf('|') < 0) return false;
        String separator = lines[index + 1].trim();
        if (separator.indexOf('|') < 0) return false;
        String[] parts = splitRow(separator);
        if (parts.length < 1) return false;
        for (String part : parts) {
            if (!SEPARATOR_CELL.matcher(part.trim()).matches()) return false;
        }
        return true;
    }

    /** 拆一行：去掉首尾竖线，按 | 切分（\| 视为内容里的竖线） */
    private static String[] splitRow(String line) {
        String value = line.trim();
        if (value.startsWith("|")) value = value.substring(1);
        if (value.endsWith("|")) value = value.substring(0, value.length() - 1);
        String[] parts = value.split("\\|", -1);
        for (int i = 0; i < parts.length; i++) {
            parts[i] = cellText(parts[i]);
        }
        return parts;
    }

    private static String[] normalizeRow(String[] row, int columns) {
        if (row.length == columns) return row;
        String[] fixed = new String[columns];
        for (int c = 0; c < columns; c++) fixed[c] = c < row.length ? row[c] : "";
        return fixed;
    }

    /** 单元格里的行内标记（**粗体**、`代码`、[文字](链接)）只留文字，表格里不叠 span */
    private static String cellText(String value) {
        String out = value.trim().replace("\\|", "|");
        out = out.replace("**", "").replace("__", "").replace("~~", "");
        Matcher link = Pattern.compile("\\[([^\\]]*)\\]\\(([^)]*)\\)").matcher(out);
        out = link.replaceAll("$1");
        // 反引号必须全部去掉：模型常在单元格里包一层行内代码，
        // 只处理「整格都是 `x`」的情况会漏掉 "`ok-script 3.0.14` 128 处" 这种半包
        out = out.replace("`", "");
        return out.trim();
    }

    /** 行内标记：代码、粗体、斜体、删除线、链接与裸链接。 */
    private static void inline(SpannableStringBuilder out, String line, float baseSp, int color,
                               LinkHandler links) {
        int i = 0;
        int length = line.length();
        while (i < length) {
            char c = line.charAt(i);

            if (c == '`') {
                int end = line.indexOf('`', i + 1);
                if (end > i + 0) {
                    int start = out.length();
                    out.append(line, i + 1, end);
                    int stop = out.length();
                    out.setSpan(new TypefaceSpan("monospace"), start, stop, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    out.setSpan(new BackgroundColorSpan(Ui.CODE_BG), start, stop, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    out.setSpan(new AbsoluteSizeSpan(Math.max(11, Math.round(baseSp * 0.94f)), true),
                            start, stop, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    i = end + 1;
                    continue;
                }
            }

            if (c == '*' && i + 1 < length && line.charAt(i + 1) == '*') {
                int end = line.indexOf("**", i + 2);
                if (end > i + 2) {
                    int start = out.length();
                    out.append(line, i + 2, end);
                    out.setSpan(new StyleSpan(Typeface.BOLD), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    i = end + 2;
                    continue;
                }
            }

            if (c == '~' && i + 1 < length && line.charAt(i + 1) == '~') {
                int end = line.indexOf("~~", i + 2);
                if (end > i + 2) {
                    int start = out.length();
                    out.append(line, i + 2, end);
                    out.setSpan(new StrikethroughSpan(), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    i = end + 2;
                    continue;
                }
            }

            if (c == '*') {
                int end = line.indexOf('*', i + 1);
                if (end > i + 1 && end - i < 60 && line.charAt(end - 1) != ' ') {
                    int start = out.length();
                    out.append(line, i + 1, end);
                    out.setSpan(new StyleSpan(Typeface.ITALIC), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    i = end + 1;
                    continue;
                }
            }

            if (c == '[') {
                int close = line.indexOf("](", i + 1);
                if (close > i) {
                    int end = line.indexOf(')', close + 2);
                    if (end > close + 2) {
                        String label = line.substring(i + 1, close);
                        final String url = line.substring(close + 2, end).trim();
                        int start = out.length();
                        out.append(label);
                        int stop = out.length();
                        out.setSpan(new URLSpan(url) {
                            @Override
                            public void onClick(android.view.View widget) {
                                if (links != null) links.open(url);
                            }
                        }, start, stop, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        out.setSpan(new ForegroundColorSpan(Ui.BRAND), start, stop, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        i = end + 1;
                        continue;
                    }
                }
            }

            if (c == 'h' && line.startsWith("http", i)) {
                Matcher matcher = BARE_URL.matcher(line);
                if (matcher.find(i) && matcher.start() == i) {
                    final String url = matcher.group();
                    int start = out.length();
                    out.append(url);
                    out.setSpan(new URLSpan(url) {
                        @Override
                        public void onClick(android.view.View widget) {
                            if (links != null) links.open(url);
                        }
                    }, start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    out.setSpan(new ForegroundColorSpan(Ui.BRAND), start, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    i = matcher.end();
                    continue;
                }
            }

            out.append(line.charAt(i));
            i += 1;
        }
    }

    private static int sp(Context context, float value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_SP, value, context.getResources().getDisplayMetrics()));
    }

    private static int dp(Context context, float value) {
        return Ui.dp(context, value);
    }

    /** 让链接可点，同时不影响列表滚动 */
    public static void bindLinks(android.widget.TextView view) {
        view.setMovementMethod(android.text.method.LinkMovementMethod.getInstance());
        view.setHighlightColor(0x00000000);
        view.setLinksClickable(true);
        view.setFocusable(false);
    }
}
