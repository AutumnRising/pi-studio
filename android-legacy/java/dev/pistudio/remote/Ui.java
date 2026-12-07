package dev.pistudio.remote;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** 界面基础件：尺寸、颜色、圆角背景、图标与文字的快捷构造。 */
public final class Ui {
    public static final int BG = 0xFFF6F7F9;
    public static final int SURFACE = 0xFFFFFFFF;
    public static final int SURFACE2 = 0xFFF2F3F6;
    public static final int SURFACE3 = 0xFFE8EAF0;
    public static final int LINE = 0xFFECEDF1;
    public static final int INK = 0xFF16181D;
    public static final int INK2 = 0xFF5B6068;
    public static final int INK3 = 0xFF9096A0;
    public static final int BRAND = 0xFF6C5CE7;
    public static final int BRAND_SOFT = 0xFFEFEDFD;
    public static final int BRAND_PRESS = 0x1F6C5CE7;
    public static final int DANGER = 0xFFD2453F;
    public static final int DANGER_SOFT = 0xFFFDECEB;
    public static final int OK = 0xFF2E9E6B;
    public static final int OK_SOFT = 0xFFE8F6EF;
    public static final int WARN = 0xFFC9821F;
    public static final int CODE_BG = 0xFFF3F4F7;

    private Ui() {}

    public static int dp(Context context, float value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, context.getResources().getDisplayMetrics()));
    }

    public static float dpf(Context context, float value) {
        return TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, context.getResources().getDisplayMetrics());
    }

    public static GradientDrawable solid(int color, float radiusPx) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.RECTANGLE);
        drawable.setColor(color);
        drawable.setCornerRadius(radiusPx);
        return drawable;
    }

    public static GradientDrawable stroke(int fill, float radiusPx, int strokeColor, int strokeWidthPx) {
        GradientDrawable drawable = solid(fill, radiusPx);
        drawable.setStroke(Math.max(1, strokeWidthPx), strokeColor);
        return drawable;
    }

    public static GradientDrawable circle(int color) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.OVAL);
        drawable.setColor(color);
        return drawable;
    }

    /** 带按压水波纹的背景；内容自绘时用得上 */
    public static Drawable pressable(Drawable content, int rippleColor) {
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), content, null);
    }

    public static Drawable pressable(int fill, float radiusPx, int rippleColor) {
        return pressable(solid(fill, radiusPx), rippleColor);
    }

    public static TextView text(Context context, CharSequence value, float sp, int color, boolean bold) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        view.setTextColor(color);
        view.setIncludeFontPadding(false);
        view.setLineSpacing(dpf(context, 3f), 1f);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    public static TextView caption(Context context, CharSequence value) {
        return text(context, value, 12f, INK3, false);
    }

    /**
     * 固定尺寸的圆角方块里放一个字或符号，由这个 TextView 自己负责居中。
     *
     * 不要用「LinearLayout + setGravity(CENTER) + 子 TextView」的写法：子 View 会拿到
     * MATCH_PARENT 宽度、文字仍按默认 START 绘制，看起来就是贴着左边被裁掉（π 头像踩过）。
     * 同时把行距归零，避免 text() 默认的 3dp 行距把字顶偏。
     */
    public static TextView badge(Context context, CharSequence value, float sp, int color,
                                 int background, float radiusDp, int sizeDp) {
        TextView view = text(context, value, sp, color, true);
        view.setGravity(Gravity.CENTER);
        view.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        view.setLineSpacing(0f, 1f);
        view.setBackground(solid(background, dpf(context, radiusDp)));
        view.setLayoutParams(new LinearLayout.LayoutParams(dp(context, sizeDp), dp(context, sizeDp)));
        return view;
    }

    public static ImageView icon(Context context, int res, int sizeDp, int tint) {
        ImageView view = new ImageView(context);
        view.setImageResource(res);
        view.setColorFilter(tint);
        view.setScaleType(ImageView.ScaleType.FIT_CENTER);
        view.setLayoutParams(new LinearLayout.LayoutParams(dp(context, sizeDp), dp(context, sizeDp)));
        return view;
    }

    /** 40dp 的圆形图标按钮，带水波纹 */
    public static ImageView iconButton(Context context, int res, int tint, View.OnClickListener click) {
        ImageView view = new ImageView(context);
        view.setImageResource(res);
        view.setColorFilter(tint);
        view.setScaleType(ImageView.ScaleType.CENTER);
        view.setBackground(pressable(circle(0x00000000), BRAND_PRESS));
        view.setLayoutParams(new LinearLayout.LayoutParams(dp(context, 40), dp(context, 40)));
        if (click != null) view.setOnClickListener(click);
        return view;
    }

    public static LinearLayout column(Context context) {
        LinearLayout layout = new LinearLayout(context);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    public static LinearLayout row(Context context) {
        LinearLayout layout = new LinearLayout(context);
        layout.setOrientation(LinearLayout.HORIZONTAL);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }

    public static View line(Context context) {
        View view = new View(context);
        view.setBackgroundColor(LINE);
        // 纯 View 没有内容尺寸：若调用方用 wrap_content 覆盖布局参数，
        // LinearLayout 在 AT_MOST 下会把「剩余空间」全部分给它，兄弟节点就被挤出屏幕。
        // 因此这里固定 1dp，调用方直接 addView(view) 即可，不要传新的 LayoutParams。
        view.setMinimumHeight(Math.max(1, dp(context, 1)));
        view.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(context, 1))));
        return view;
    }

    public static View space(Context context, float heightDp) {
        View view = new View(context);
        view.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(context, heightDp)));
        return view;
    }

    public static void margin(View view, int left, int top, int right, int bottom) {
        ViewGroup.LayoutParams params = view.getLayoutParams();
        if (params == null) {
            // 还没加入父容器时也要能记住间距；addView 时会按父容器类型再转换
            params = new ViewGroup.MarginLayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            view.setLayoutParams(params);
        }
        if (params instanceof ViewGroup.MarginLayoutParams) {
            ((ViewGroup.MarginLayoutParams) params).setMargins(left, top, right, bottom);
            view.setLayoutParams(params);
        }
    }

    public static void m(Context context, View view, float l, float t, float r, float b) {
        margin(view, dp(context, l), dp(context, t), dp(context, r), dp(context, b));
    }

    public static void pad(View view, int left, int top, int right, int bottom) {
        view.setPadding(left, top, right, bottom);
    }

    public static void p(Context context, View view, float l, float t, float r, float b) {
        pad(view, dp(context, l), dp(context, t), dp(context, r), dp(context, b));
    }

    public static LinearLayout.LayoutParams lp(int width, int height) {
        return new LinearLayout.LayoutParams(width, height);
    }

    public static LinearLayout.LayoutParams lp(int width, int height, float weight) {
        return new LinearLayout.LayoutParams(width, height, weight);
    }

    public static void weight(View view, float weight) {
        ViewGroup.LayoutParams params = view.getLayoutParams();
        if (params instanceof LinearLayout.LayoutParams) {
            ((LinearLayout.LayoutParams) params).weight = weight;
            view.setLayoutParams(params);
        }
    }

    private static Toast current;

    /**
     * 复用一个 Toast 实例：重试、断线这类提示会连着来几条，
     * 每次新建会互相排队甚至抛 BadTokenException（日志里的 "Toast already killed"）。
     */
    public static void toast(Context context, String message) {
        if (message == null || message.isEmpty()) return;
        if (current != null) {
            current.setText(message);
            current.setDuration(Toast.LENGTH_SHORT);
            current.show();
            return;
        }
        current = Toast.makeText(context.getApplicationContext(), message, Toast.LENGTH_SHORT);
        current.show();
    }

    public static int statusBarHeight(Context context) {
        int id = context.getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? context.getResources().getDimensionPixelSize(id) : dp(context, 24);
    }
}
