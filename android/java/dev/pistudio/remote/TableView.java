package dev.pistudio.remote;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.util.TypedValue;
import android.view.View;

import java.util.ArrayList;
import java.util.List;

/**
 * GFM 表格的绘制视图。
 *
 * 为什么不用 TextView：表格靠空格/padding 对齐在等宽字体之外根本对不齐，
 * 而且模型输出的中文列宽度差异极大，一个 TextView 塞不下就会像截图里那样
 * 露出原始的 | --- |。这里自己量列宽、自己用 StaticLayout 折行、自己画网格，
 * 宽度超了就交给外面的 HorizontalScrollView 横向滚动。
 */
public final class TableView extends View {
    private static final int HEADER_BG = 0xFFF2F3F6;
    private static final int BODY_BG = 0xFFFFFFFF;
    private static final int BORDER = 0xFFE4E6EC;

    private final List<String[]> rows;
    private final int columns;
    private final int[] colWidths;
    private final int[] rowHeights;
    private final List<StaticLayout[]> cells = new ArrayList<>();

    private final TextPaint headerPaint;
    private final TextPaint cellPaint;
    private final Paint borderPaint;
    private final int padH;
    private final int padV;
    private final int totalWidth;
    private final int totalHeight;

    /**
     * @param maxWidthPx 允许铺开的最大宽度（一般就是气泡内容宽度）。超过它就让外面滚动。
     */
    public TableView(Context context, List<String[]> source, float textSp, int maxWidthPx) {
        super(context);
        rows = source == null ? new ArrayList<String[]>() : source;
        int cols = 1;
        for (String[] row : rows) cols = Math.max(cols, row.length);
        columns = cols;

        float sp = Math.max(9f, textSp);
        headerPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        headerPaint.setTextSize(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_SP, sp, context.getResources().getDisplayMetrics()));
        headerPaint.setColor(Ui.INK);
        headerPaint.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);

        cellPaint = new TextPaint(headerPaint);
        cellPaint.setTypeface(android.graphics.Typeface.DEFAULT);
        cellPaint.setColor(Ui.INK);

        borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        borderPaint.setStyle(Paint.Style.STROKE);
        borderPaint.setStrokeWidth(Math.max(1f, Ui.dpf(context, 0.6f)));
        borderPaint.setColor(BORDER);

        padH = Ui.dp(context, 9);
        padV = Ui.dp(context, 7);

        // 1. 每列先按「不折行的自然宽度」量一遍
        int[] natural = new int[cols];
        for (int r = 0; r < rows.size(); r++) {
            String[] row = rows.get(r);
            TextPaint paint = r == 0 ? headerPaint : cellPaint;
            for (int c = 0; c < row.length; c++) {
                natural[c] = Math.max(natural[c], Math.round(paint.measureText(row[c] == null ? "" : row[c])));
            }
        }

        // 2. 夹住上下限：太窄会变竖排单字，太宽会把整张表推成横向滚动
        int minCol = Ui.dp(context, 46);
        int maxCol = Math.max(Ui.dp(context, 96), Math.round(maxWidthPx * 0.44f));
        colWidths = new int[cols];
        int sum = 0;
        for (int c = 0; c < cols; c++) {
            int width = natural[c] + padH * 2;
            colWidths[c] = Math.min(Math.max(width, minCol), maxCol);
            sum += colWidths[c];
        }

        // 3. 比可视区窄就按比例摊开，避免两列表格缩在左上角一小块
        if (sum < maxWidthPx && sum > 0) {
            int extra = maxWidthPx - sum;
            int used = 0;
            for (int c = 0; c < cols; c++) {
                int add = c == cols - 1 ? extra - used : Math.round((float) extra * colWidths[c] / sum);
                colWidths[c] += add;
                used += add;
            }
        }

        // 4. 逐格做 StaticLayout 折行，行高取该行最高的格子
        int spacingAdd = Ui.dp(context, 2);
        rowHeights = new int[rows.size()];
        int height = 0;
        for (int r = 0; r < rows.size(); r++) {
            String[] row = rows.get(r);
            StaticLayout[] layouts = new StaticLayout[cols];
            int rowHeight = 0;
            for (int c = 0; c < cols; c++) {
                String value = c < row.length && row[c] != null ? row[c] : "";
                if (value.length() > 320) value = value.substring(0, 320) + "…";
                int width = Math.max(1, colWidths[c] - padH * 2);
                StaticLayout layout = StaticLayout.Builder
                        .obtain(value, 0, value.length(), r == 0 ? headerPaint : cellPaint, width)
                        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
                        .setIncludePad(false)
                        .setLineSpacing(spacingAdd, 1f)
                        .build();
                layouts[c] = layout;
                rowHeight = Math.max(rowHeight, layout.getHeight());
            }
            rowHeights[r] = rowHeight + padV * 2;
            height += rowHeights[r];
            cells.add(layouts);
        }

        // 表格整体算一个可长按的块，长按命中面积别太小
        int width = 0;
        for (int c = 0; c < cols; c++) width += colWidths[c];
        totalWidth = Math.max(width, Ui.dp(context, 40));
        totalHeight = Math.max(height, Ui.dp(context, 12));
        setContentDescription(plainText());
    }

    /** 表格铺开后的总宽度：比可视区宽时，调用方要给一句「可左右滑动」的提示 */
    public int getTableWidth() {
        return totalWidth;
    }

    public int getColumnCount() {
        return columns;
    }

    private String plainText() {        StringBuilder out = new StringBuilder();
        for (String[] row : rows) {
            for (int c = 0; c < row.length; c++) {
                if (c > 0) out.append('\t');
                out.append(row[c] == null ? "" : row[c]);
            }
            out.append('\n');
        }
        return out.toString();
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        setMeasuredDimension(totalWidth, totalHeight);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (rows.isEmpty()) return;
        int count = rows.size();

        // 底色：表头浅灰，正文纯白
        Paint fill = new Paint();
        fill.setStyle(Paint.Style.FILL);
        int y = 0;
        for (int r = 0; r < count; r++) {
            fill.setColor(r == 0 ? HEADER_BG : BODY_BG);
            canvas.drawRect(0, y, totalWidth, y + rowHeights[r], fill);
            y += rowHeights[r];
        }

        // 网格线：先横后竖，最后补外框
        int top = 0;
        for (int r = 0; r < count; r++) {
            top += rowHeights[r];
            if (r + 1 < count) canvas.drawLine(0, top, totalWidth, top, borderPaint);
        }
        int x = 0;
        for (int c = 0; c < columns - 1; c++) {
            x += colWidths[c];
            canvas.drawLine(x, 0, x, totalHeight, borderPaint);
        }
        canvas.drawRect(0.5f, 0.5f, totalWidth - 0.5f, totalHeight - 0.5f, borderPaint);

        // 文字
        y = 0;
        for (int r = 0; r < count; r++) {
            StaticLayout[] layouts = cells.get(r);
            x = 0;
            for (int c = 0; c < columns; c++) {
                canvas.save();
                canvas.translate(x + padH, y + padV);
                layouts[c].draw(canvas);
                canvas.restore();
                x += colWidths[c];
            }
            y += rowHeights[r];
        }
    }
}
