package dev.pistudio.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 管理面（第一批）的原生界面：改名/删会话、用量、模型与思考等级、能力开关、常用设置。
 * 全部走同一套约定：网络在后台线程，结果回主线程弹窗或 toast，失败直接显示服务端的原话。
 */
public final class Admin {
    private Admin() {}

    /** 操作成功后让上层刷新（重新拉 state/library） */
    public interface Refresh {
        void onRefresh();
    }

    private interface Work {
        void run() throws Exception;
    }

    private static void inBackground(final Activity activity, final Work work, final Runnable done) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    work.run();
                    if (done != null) activity.runOnUiThread(done);
                } catch (final Api.Failure failure) {
                    android.util.Log.w("piadmin", "failure " + failure.getMessage());
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(activity, failure.getMessage());
                        }
                    });
                } catch (final Exception error) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(activity, "操作失败：" + (error.getMessage() == null ? "未知错误" : error.getMessage()));
                        }
                    });
                }
            }
        }, "pi-admin").start();
    }

    private static LinearLayout card(Activity activity) {
        LinearLayout card = Ui.column(activity);
        card.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 18)));
        card.setPadding(Ui.dp(activity, 18), Ui.dp(activity, 16), Ui.dp(activity, 18), Ui.dp(activity, 8));
        return card;
    }

    private static TextView title(Activity activity, String text) {
        TextView view = Ui.text(activity, text, 16f, Ui.INK, true);
        Ui.m(activity, view, 0, 0, 0, 6);
        return view;
    }

    private static TextView note(Activity activity, String text) {
        TextView view = Ui.text(activity, text, 12f, Ui.INK3, false);
        view.setLineSpacing(Ui.dpf(activity, 2), 1f);
        return view;
    }

    private static View.OnClickListener dismiss(final AlertDialog dialog) {
        return new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                dialog.dismiss();
            }
        };
    }

    // ---- 会话：改名 / 删除 ----

    public static void sessionMenu(
            final Activity activity,
            final Api api,
            final Data.Session session,
            final String paneId,
            final Refresh refresh) {
        if (activity.isFinishing()) return;
        final String[] items = {"重命名", "删除会话"};
        new AlertDialog.Builder(activity)
                .setTitle(session.title)
                .setItems(items, (dialog, which) -> {
                    if (which == 0) rename(activity, api, session, paneId, refresh);
                    else confirmDelete(activity, api, session, refresh);
                })
                .setNegativeButton("取消", null)
                .show();
    }

    /** 「打开的对话」长按菜单：改名 / 关闭窗口 / 删除会话。没有会话文件（还没落盘的新对话）就只给关闭 */
    public static void paneMenu(
            final Activity activity,
            final Api api,
            final Data.Pane pane,
            final Refresh refresh) {
        if (activity.isFinishing()) return;
        final boolean hasSession = pane.sessionFile != null && !pane.sessionFile.isEmpty();
        final List<String> items = new ArrayList<>();
        if (hasSession) items.add("重命名");
        items.add("关闭窗口");
        if (hasSession) items.add("删除会话");

        new AlertDialog.Builder(activity)
                .setTitle(pane.title)
                .setItems(items.toArray(new String[0]), (dialog, which) -> {
                    String action = items.get(which);
                    if ("重命名".equals(action)) {
                        Data.Session target = new Data.Session();
                        target.file = pane.sessionFile;
                        target.title = pane.title;
                        rename(activity, api, target, pane.id, refresh);
                    } else if ("关闭窗口".equals(action)) {
                        confirmClose(activity, api, pane, refresh);
                    } else {
                        Data.Session target = new Data.Session();
                        target.file = pane.sessionFile;
                        target.title = pane.title;
                        confirmDeleteOpen(activity, api, pane, target, refresh);
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private static void confirmClose(
            final Activity activity,
            final Api api,
            final Data.Pane pane,
            final Refresh refresh) {
        String extra = pane.streaming ? "它正在生成，关掉会先停掉这一轮。\n\n" : "";
        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle("关闭这个对话？")
                .setMessage("电脑上会关掉「" + pane.title + "」的窗口。\n\n" + extra
                        + "只是关窗口，不会删记录 —— 之后在「历史」里还能重新打开。")
                .setPositiveButton("关闭窗口", null)
                .setNegativeButton("取消", null)
                .create();
        dialog.setOnShowListener(ignored -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                dialog.dismiss();
                inBackground(activity, () -> api.closePane(pane.id), () -> {
                    Ui.toast(activity, "已在电脑上关闭");
                    if (refresh != null) refresh.onRefresh();
                });
            });
        });
        dialog.show();
    }

    private static void rename(
            final Activity activity,
            final Api api,
            final Data.Session session,
            final String paneId,
            final Refresh refresh) {
        final EditText input = new EditText(activity);
        input.setText(session.title);
        input.setSelectAllOnFocus(true);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT);
        LinearLayout wrap = Ui.column(activity);
        wrap.setPadding(Ui.dp(activity, 20), Ui.dp(activity, 8), Ui.dp(activity, 20), 0);
        wrap.addView(input);

        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle("重命名会话")
                .setView(wrap)
                .setPositiveButton("保存", null)
                .setNegativeButton("取消", null)
                .create();
        dialog.setOnShowListener(ignored -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                String name = input.getText().toString().trim();
                if (name.isEmpty()) {
                    Ui.toast(activity, "名称不能为空");
                    return;
                }
                hideKeyboard(activity, input);
                dialog.dismiss();
                inBackground(activity, () -> {
                    api.renameSession(session.file, paneId, name);
                }, () -> {
                    Ui.toast(activity, "已重命名");
                    if (refresh != null) refresh.onRefresh();
                });
            });
            input.requestFocus();
        });
        dialog.show();
    }

    /** 删一个正开着的对话：先在电脑上关窗（否则 pi 还在往这个文件里写），再把记录移进回收站 */
    private static void confirmDeleteOpen(
            final Activity activity,
            final Api api,
            final Data.Pane pane,
            final Data.Session session,
            final Refresh refresh) {
        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle("删除会话？")
                .setMessage("「" + session.title + "」会先在电脑上关掉，然后记录移进回收站，之后不能再打开。")
                .setPositiveButton("删除", null)
                .setNegativeButton("取消", null)
                .create();
        dialog.setOnShowListener(ignored -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(Ui.DANGER);
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                dialog.dismiss();
                inBackground(activity, () -> {
                    try {
                        api.closePane(pane.id);
                    } catch (Api.Failure failure) {
                        // 窗口可能已经被关掉了，这不影响删记录
                    }
                    api.deleteSession(session.file);
                }, () -> {
                    Ui.toast(activity, "已删除");
                    if (refresh != null) refresh.onRefresh();
                });
            });
        });
        dialog.show();
    }

    private static void confirmDelete(
            final Activity activity,
            final Api api,
            final Data.Session session,
            final Refresh refresh) {
        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle("删除会话？")
                .setMessage("「" + session.title + "」的记录会移到回收站，之后不能在 Pi Studio 里再打开。\n\n"
                        + "如果这个会话正在电脑上跑，先回电脑上把它关掉再删更稳妥。")
                .setPositiveButton("删除", null)
                .setNegativeButton("取消", null)
                .create();
        dialog.setOnShowListener(ignored -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(Ui.DANGER);
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                dialog.dismiss();
                inBackground(activity, () -> {
                    api.deleteSession(session.file);
                }, () -> {
                    Ui.toast(activity, "已删除");
                    if (refresh != null) refresh.onRefresh();
                });
            });
        });
        dialog.show();
    }

    // ---- 用量 ----

    public static void usage(final Activity activity, final Api api) {
        inBackground(activity, () -> {
            final JSONObject report = api.usage(7);
            activity.runOnUiThread(() -> showUsage(activity, report));
        }, null);
    }

    private static void showUsage(Activity activity, JSONObject report) {
        if (activity.isFinishing()) return;
        LinearLayout body = card(activity);
        body.addView(title(activity, "最近 7 天"));

        TextView total = Ui.text(activity,
                Data.tokens((int) report.optLong("totalTokens", 0)) + " tokens  ·  $" + String.format(java.util.Locale.US, "%.2f", report.optDouble("totalCost", 0)),
                20f, Ui.INK, true);
        Ui.m(activity, total, 0, 2, 0, 10);
        body.addView(total);

        List<Data.UsageDay> days = Data.usage(report);
        long max = 1;
        for (Data.UsageDay day : days) max = Math.max(max, day.tokens);
        if (days.isEmpty()) {
            body.addView(note(activity, "最近没有使用记录。"));
        }
        for (Data.UsageDay day : days) {
            LinearLayout row = Ui.row(activity);
            row.setGravity(Gravity.CENTER_VERTICAL);
            TextView label = Ui.text(activity, day.date.length() >= 5 ? day.date.substring(5) : day.date, 11.5f, Ui.INK3, false);
            label.setWidth(Ui.dp(activity, 42));
            row.addView(label);

            View bar = new View(activity);
            int width = (int) (Ui.dp(activity, 150) * (day.tokens / (float) max));
            bar.setBackground(Ui.solid(Ui.BRAND, Ui.dpf(activity, 3)));
            LinearLayout.LayoutParams barParams = new LinearLayout.LayoutParams(
                    Math.max(Ui.dp(activity, 3), width), Ui.dp(activity, 7));
            row.addView(bar, barParams);

            TextView value = Ui.text(activity, Data.tokens((int) day.tokens), 11.5f, Ui.INK2, false);
            LinearLayout.LayoutParams valueParams = Ui.lp(ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT);
            valueParams.leftMargin = Ui.dp(activity, 8);
            row.addView(value, valueParams);
            Ui.m(activity, row, 0, 3, 0, 3);
            body.addView(row);
        }

        ScrollView scroll = new ScrollView(activity);
        scroll.addView(body);
        new AlertDialog.Builder(activity)
                .setView(scroll)
                .setPositiveButton("关闭", null)
                .show();
    }

    // ---- 模型与思考等级 ----

    public static void models(final Activity activity, final Api api, final String paneId, final Refresh refresh) {
        inBackground(activity, () -> {
            final JSONObject payload = api.models();
            activity.runOnUiThread(() -> showModels(activity, api, paneId, payload, refresh));
        }, null);
    }

    private static void showModels(
            final Activity activity,
            final Api api,
            final String paneId,
            JSONObject payload,
            final Refresh refresh) {
        if (activity.isFinishing()) return;
        Data.PaneModel pane = null;
        org.json.JSONArray array = payload.optJSONArray("panes");
        if (array != null) {
            for (int i = 0; i < array.length(); i += 1) {
                JSONObject item = array.optJSONObject(i);
                if (item == null) continue;
                Data.PaneModel candidate = Data.paneModel(item);
                if (candidate.paneId.equals(paneId)) {
                    pane = candidate;
                    break;
                }
            }
        }
        if (pane == null) {
            Ui.toast(activity, "这个对话已经不在电脑上打开了");
            return;
        }

        // 切换后要按服务端的最新状态重画，否则高亮停在旧选项上
        final AlertDialog[] holder = new AlertDialog[1];

        LinearLayout body = card(activity);
        body.addView(title(activity, "模型"));
        if (pane.models.isEmpty()) {
            body.addView(note(activity, "这个对话还没有可用的模型列表，先在电脑上看一眼模型配置。"));
        }
        for (final Data.ModelOption option : pane.models) {
            boolean current = option.key.equals(pane.model);
            LinearLayout row = Ui.row(activity);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(Ui.dp(activity, 10), Ui.dp(activity, 10), Ui.dp(activity, 10), Ui.dp(activity, 10));
            row.setBackground(Ui.pressable(Ui.solid(current ? Ui.BRAND_SOFT : 0x00000000, Ui.dpf(activity, 10)), 0x0F000000));
            TextView name = Ui.text(activity, option.name, 14f, current ? Ui.BRAND : Ui.INK, current);
            row.addView(name, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            TextView provider = Ui.text(activity, option.provider, 11f, Ui.INK3, false);
            row.addView(provider);
            row.setOnClickListener(view -> {
                if (current) return;
                inBackground(activity, () -> api.selectModel(paneId, option.key), () -> {
                    Ui.toast(activity, "已切换到 " + option.name);
                    if (refresh != null) refresh.onRefresh();
                    if (holder[0] != null) holder[0].dismiss();
                    models(activity, api, paneId, refresh);
                });
            });
            Ui.m(activity, row, 0, 2, 0, 2);
            body.addView(row);
        }

        body.addView(Ui.space(activity, 10));
        body.addView(title(activity, "思考等级"));
        body.addView(note(activity, "只有这个模型真的支持的档位才会出现在这里（由 pi 判定）。"));
        LinearLayout chips = Ui.row(activity);
        chips.setGravity(Gravity.CENTER_VERTICAL);
        Ui.m(activity, chips, 0, 6, 0, 4);
        for (final String level : pane.levels) {
            boolean current = level.equals(pane.thinking);
            TextView chip = Ui.text(activity, Data.thinkingLabel(level), 12.5f, current ? 0xFFFFFFFF : Ui.INK2, current);
            chip.setPadding(Ui.dp(activity, 11), Ui.dp(activity, 7), Ui.dp(activity, 11), Ui.dp(activity, 7));
            chip.setBackground(Ui.pressable(Ui.solid(current ? Ui.BRAND : Ui.SURFACE2, Ui.dpf(activity, 20)), 0x1F000000));
            chip.setOnClickListener(view -> {
                if (current) return;
                inBackground(activity, () -> api.selectThinking(paneId, level), () -> {
                    Ui.toast(activity, "思考等级：" + Data.thinkingLabel(level));
                    if (refresh != null) refresh.onRefresh();
                    if (holder[0] != null) holder[0].dismiss();
                    models(activity, api, paneId, refresh);
                });
            });
            LinearLayout.LayoutParams params = Ui.lp(ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT);
            params.rightMargin = Ui.dp(activity, 6);
            chips.addView(chip, params);
        }
        if (pane.levels.isEmpty()) chips.addView(note(activity, "这个模型不支持思考等级。"));
        body.addView(chips);

        ScrollView scroll = new ScrollView(activity);
        scroll.addView(body);
        AlertDialog dialog = new AlertDialog.Builder(activity)
                .setView(scroll)
                .setPositiveButton("完成", null)
                .create();
        dialog.show();
        holder[0] = dialog;
    }

    // ---- 能力开关 ----

    public static void capabilities(
            final Activity activity,
            final Api api,
            final String projectPath,
            final Refresh refresh) {
        inBackground(activity, () -> {
            final JSONObject payload = api.capabilities(projectPath);
            activity.runOnUiThread(() -> showCapabilities(activity, api, payload, refresh));
        }, null);
    }

    private static void showCapabilities(
            final Activity activity,
            final Api api,
            JSONObject payload,
            final Refresh refresh) {
        if (activity.isFinishing()) return;
        final Data.Caps caps = Data.caps(payload);
        LinearLayout body = card(activity);
        body.addView(title(activity, "分类总开关"));
        body.addView(note(activity, "关掉后 pi 下次启动就不再加载这一类，子项状态保持不变。"));
        body.addView(categoryRow(activity, "技能", caps.skills, (value) ->
                inBackground(activity, () -> api.updateSettings(new JSONObject().put("enableSkills", value)),
                        () -> afterChange(activity, "技能分类已" + (value ? "打开" : "关闭"), refresh))));
        body.addView(categoryRow(activity, "插件", caps.plugins, (value) ->
                inBackground(activity, () -> api.updateSettings(new JSONObject().put("enablePlugins", value)),
                        () -> afterChange(activity, "插件分类已" + (value ? "打开" : "关闭"), refresh))));
        body.addView(categoryRow(activity, "MCP", caps.mcp, (value) ->
                inBackground(activity, () -> api.updateSettings(new JSONObject().put("enableMcp", value)),
                        () -> afterChange(activity, "MCP 分类已" + (value ? "打开" : "关闭"), refresh))));

        body.addView(Ui.space(activity, 8));
        body.addView(title(activity, "逐项开关"));
        body.addView(note(activity, caps.projectPath.isEmpty()
                ? "没有选中项目，这里显示的是用户级能力。"
                : "项目：" + caps.projectPath));

        String[] groups = {"skill", "plugin", "mcp", "tool"};
        String[] groupNames = {"技能", "插件", "MCP", "工具"};
        for (int g = 0; g < groups.length; g += 1) {
            List<Data.CapItem> group = new ArrayList<>();
            for (Data.CapItem item : caps.items) if (item.kind.equals(groups[g])) group.add(item);
            if (group.isEmpty()) continue;
            TextView heading = Ui.text(activity, groupNames[g] + " · " + group.size(), 12f, Ui.INK3, true);
            Ui.m(activity, heading, 0, 10, 0, 4);
            body.addView(heading);
            for (final Data.CapItem item : group) {
                body.addView(capRow(activity, api, item, caps.projectPath, refresh));
            }
        }

        ScrollView scroll = new ScrollView(activity);
        scroll.addView(body);
        new AlertDialog.Builder(activity)
                .setView(scroll)
                .setPositiveButton("完成", null)
                .show();
    }

    private static void afterChange(Activity activity, String message, Refresh refresh) {
        Ui.toast(activity, message + "，重开对话后生效");
        if (refresh != null) refresh.onRefresh();
    }

    private interface OnSwitch {
        void onChanged(boolean value);
    }

    private static View categoryRow(Activity activity, String label, boolean enabled, final OnSwitch onChange) {
        LinearLayout row = Ui.row(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 6));
        row.addView(Ui.text(activity, label, 14f, Ui.INK, false), Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        final Switch toggle = new Switch(activity);
        toggle.setChecked(enabled);
        toggle.setOnCheckedChangeListener((button, checked) -> onChange.onChanged(checked));
        row.addView(toggle);
        return row;
    }

    private static View capRow(
            final Activity activity,
            final Api api,
            final Data.CapItem item,
            final String projectPath,
            final Refresh refresh) {
        LinearLayout wrap = Ui.column(activity);
        wrap.setPadding(0, Ui.dp(activity, 5), 0, Ui.dp(activity, 5));

        LinearLayout row = Ui.row(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        TextView name = Ui.text(activity, item.name, 13.5f, Ui.INK, false);
        name.setMaxLines(1);
        row.addView(name, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        final Switch toggle = new Switch(activity);
        toggle.setChecked(item.enabled);
        toggle.setOnCheckedChangeListener((button, checked) -> inBackground(activity, () -> {
            api.setCapability(item.kind, item.id, item.scope, checked, projectPath);
        }, () -> {
            if (refresh != null) refresh.onRefresh();
        }));
        row.addView(toggle);
        wrap.addView(row);

        String detail = item.detail == null ? "" : item.detail.trim();
        if (!detail.isEmpty()) {
            TextView sub = Ui.text(activity, detail, 11f, Ui.INK3, false);
            sub.setMaxLines(2);
            sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
            wrap.addView(sub);
        }
        return wrap;
    }

    // ---- 常用设置 ----

    public static void settings(final Activity activity, final Api api, final Refresh refresh) {
        inBackground(activity, () -> {
            final JSONObject settings = api.settings();
            activity.runOnUiThread(() -> showSettings(activity, api, settings, refresh));
        }, null);
    }

    private static void showSettings(
            final Activity activity,
            final Api api,
            JSONObject settings,
            final Refresh refresh) {
        if (activity.isFinishing()) return;
        LinearLayout body = card(activity);

        body.addView(title(activity, "主题"));
        final JSONObject patch = new JSONObject();
        final String theme = settings.optString("theme", "system");
        LinearLayout themes = Ui.row(activity);
        themes.setGravity(Gravity.CENTER_VERTICAL);
        String[] values = {"light", "dark", "system"};
        String[] labels = {"浅色", "深色", "跟随系统"};
        final List<TextView> themeChips = new ArrayList<>();
        for (int i = 0; i < values.length; i += 1) {
            final String value = values[i];
            final boolean current = value.equals(theme);
            final TextView chip = Ui.text(activity, labels[i], 12.5f, current ? 0xFFFFFFFF : Ui.INK2, current);
            chip.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 7), Ui.dp(activity, 12), Ui.dp(activity, 7));
            chip.setBackground(Ui.pressable(Ui.solid(current ? Ui.BRAND : Ui.SURFACE2, Ui.dpf(activity, 20)), 0x1F000000));
            chip.setOnClickListener(view -> {
                try {
                    patch.put("theme", value);
                } catch (Exception ignored) {
                    // JSONObject.put 只在 key 为 null 时抛，这里不会发生
                }
                for (TextView other : themeChips) {
                    boolean active = other == chip;
                    other.setTextColor(active ? 0xFFFFFFFF : Ui.INK2);
                    other.setBackground(Ui.pressable(Ui.solid(active ? Ui.BRAND : Ui.SURFACE2, Ui.dpf(activity, 20)), 0x1F000000));
                }
            });
            themeChips.add(chip);
            LinearLayout.LayoutParams params = Ui.lp(ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT);
            params.rightMargin = Ui.dp(activity, 6);
            themes.addView(chip, params);
        }
        body.addView(themes);

        body.addView(Ui.space(activity, 10));
        body.addView(title(activity, "发送"));
        final String sendKey = settings.optString("sendKey", "enter");
        body.addView(switchRow(activity, "回车直接发送", "Ctrl+Enter 换行", "enter".equals(sendKey),
                value -> putQuietly(patch, "sendKey", value ? "enter" : "ctrl-enter")));

        body.addView(Ui.space(activity, 10));
        body.addView(title(activity, "显示"));
        body.addView(switchRow(activity, "显示思考过程", "助手回复里的思考折叠块", settings.optBoolean("showThinking", true),
                value -> putQuietly(patch, "showThinking", value)));
        body.addView(switchRow(activity, "默认展开工具调用", "消息流里的工具卡片", settings.optBoolean("expandTools", false),
                value -> putQuietly(patch, "expandTools", value)));

        body.addView(Ui.space(activity, 10));
        body.addView(title(activity, "这台手机能做什么"));
        body.addView(note(activity, "管理面：改会话名、删会话、切模型与思考等级、开关技能、改设置。"));
        body.addView(note(activity, "文件：翻项目目录、看改文件、上传下载。"));
        body.addView(note(activity, "终端：在电脑上敲任意命令、看实时输出。"));
        body.addView(note(activity, "文件与终端涉及把电脑交出去，只能在电脑的「设置 → 手机接入 → 手机能做什么」里打开，手机不能给自己提权。"));

        ScrollView scroll = new ScrollView(activity);
        scroll.addView(body);
        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setView(scroll)
                .setPositiveButton("保存", null)
                .setNegativeButton("取消", null)
                .create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            android.util.Log.i("piadmin", "save clicked patch=" + patch);
            dialog.dismiss();
            inBackground(activity, () -> {
                android.util.Log.i("piadmin", "posting settings");
                JSONObject result = api.updateSettings(patch);
                android.util.Log.i("piadmin", "posted settings -> " + result);
            }, () -> {
                Ui.toast(activity, "设置已同步到电脑");
                if (refresh != null) refresh.onRefresh();
            });
        }));
        dialog.show();
    }

    private interface OnToggle {
        void onChanged(boolean value);
    }

    private static View switchRow(
            Activity activity,
            String label,
            String hint,
            boolean checked,
            final OnToggle onChange) {
        LinearLayout column = Ui.column(activity);
        column.setPadding(0, Ui.dp(activity, 5), 0, Ui.dp(activity, 5));
        LinearLayout row = Ui.row(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.addView(Ui.text(activity, label, 13.5f, Ui.INK, false), Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Switch toggle = new Switch(activity);
        toggle.setChecked(checked);
        toggle.setOnCheckedChangeListener((button, value) -> onChange.onChanged(value));
        row.addView(toggle);
        column.addView(row);
        column.addView(Ui.text(activity, hint, 11f, Ui.INK3, false));
        return column;
    }

    private static void putQuietly(JSONObject target, String key, Object value) {
        try {
            target.put(key, value);
        } catch (Exception ignored) {
            // 同上
        }
    }

    private static void hideKeyboard(Activity activity, View view) {
        InputMethodManager manager = (InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
        if (manager != null) manager.hideSoftInputFromWindow(view.getWindowToken(), 0);
    }
}
