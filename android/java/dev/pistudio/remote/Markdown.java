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

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 轻量 Markdown → Spannable。只做聊天里常见的几类：
 * 围栏代码、标题、列表、引用、分隔线、行内代码、粗斜体、删除线、链接。
 * 目标不是完整解析，而是让模型输出在手机上读起来舒服。
 */
public final class Markdown {
    private static final int MAX_CHARS = 48000;
    private static final Pattern ORDERED = Pattern.compile("^(\\s*)(\\d{1,3})[.)]\\s+(.*)$");
    private static final Pattern BARE_URL = Pattern.compile("https?://[^\\s)】]+");
    private static final Pattern HEADING = Pattern.compile("^(#{1,6})\\s+(.*)$");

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
