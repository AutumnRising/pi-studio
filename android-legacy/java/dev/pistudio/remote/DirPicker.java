package dev.pistudio.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/**
 * 「绑定磁盘文件夹」的目录选择页：逐级翻电脑上的文件夹，选定后交给宿主登记成项目。
 *
 * 手机端不自己造路径，path 一律用服务端回的那一份原样回传；
 * 服务端只列文件夹名（不读文件内容），越权与系统目录都拦在电脑那边。
 */
public class DirPicker {

    interface Listener {
        /** 已经在起始页还想返回时，交回给宿主页面 */
        void onCancel();

        /** 选定了某个文件夹，宿主去把它绑成项目 */
        void onPicked(String path);
    }

    private final Activity activity;
    private final Api api;
    private final Listener listener;

    private final LinearLayout root;
    private final TextView titleView;
    private final TextView subtitleView;
    private final TextView pickButton;
    private final ListView list;
    private final LinearLayout emptyView;
    private final TextView emptyTitle;
    private final TextView emptySub;

    private final List<Data.DirEntry> entries = new ArrayList<>();
    private Data.DirListing current = new Data.DirListing();
    private boolean loading;

    DirPicker(Activity activity, Api api, Listener listener) {
        this.activity = activity;
        this.api = api;
        this.listener = listener;

        root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.BG);

        // ---- 顶栏 ----
        LinearLayout top = Ui.row(activity);
        top.setPadding(Ui.dp(activity, 6), Ui.dp(activity, 6), Ui.dp(activity, 6), Ui.dp(activity, 6));
        top.setBackgroundColor(Ui.BG);

        top.addView(Ui.iconButton(activity, R.drawable.ic_back, Ui.INK, new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                goUp();
            }
        }));

        LinearLayout titles = Ui.column(activity);
        titleView = Ui.text(activity, "绑定文件夹", 15.5f, Ui.INK, true);
        titleView.setMaxLines(1);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(titleView);
        subtitleView = Ui.text(activity, "", 11.5f, Ui.INK3, false);
        subtitleView.setMaxLines(1);
        subtitleView.setEllipsize(TextUtils.TruncateAt.START);
        Ui.m(activity, subtitleView, 0, 3, 0, 0);
        titles.addView(subtitleView);
        LinearLayout.LayoutParams titleParams = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titleParams.leftMargin = Ui.dp(activity, 2);
        top.addView(titles, titleParams);

        TextView pathButton = headerAction("输入路径");
        pathButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                askPath();
            }
        });
        top.addView(pathButton);

        TextView newButton = headerAction("新建");
        newButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                askNewFolder();
            }
        });
        top.addView(newButton);

        root.addView(top, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(Ui.line(activity));

        // ---- 列表 ----
        FrameLayout content = new FrameLayout(activity);
        list = new ListView(activity);
        list.setDivider(null);
        list.setDividerHeight(0);
        list.setSelector(new android.graphics.drawable.ColorDrawable(0x00000000));
        list.setClipToPadding(false);
        list.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 8), Ui.dp(activity, 12), Ui.dp(activity, 12));
        list.setVerticalScrollBarEnabled(false);
        list.setCacheColorHint(0x00000000);
        list.setBackgroundColor(Ui.BG);
        list.setAdapter(new Rows());
        content.addView(list, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        emptyView = Ui.column(activity);
        emptyView.setGravity(Gravity.CENTER);
        emptyView.setPadding(Ui.dp(activity, 36), 0, Ui.dp(activity, 36), Ui.dp(activity, 60));
        emptyView.setVisibility(View.GONE);
        emptyTitle = Ui.text(activity, "", 15f, Ui.INK, true);
        emptyTitle.setGravity(Gravity.CENTER);
        emptyView.addView(emptyTitle);
        emptySub = Ui.text(activity, "", 12.5f, Ui.INK3, false);
        emptySub.setGravity(Gravity.CENTER);
        Ui.m(activity, emptySub, 0, 8, 0, 0);
        emptyView.addView(emptySub);
        content.addView(emptyView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(content, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // ---- 底栏 ----
        root.addView(Ui.line(activity));
        LinearLayout bar = Ui.row(activity);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 10), Ui.dp(activity, 14), Ui.dp(activity, 12));
        bar.setBackgroundColor(Ui.BG);

        TextView hint = Ui.text(activity, "选中后会成为电脑上的新项目", 11.5f, Ui.INK3, false);
        hint.setMaxLines(2);
        bar.addView(hint, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        pickButton = Ui.text(activity, "用这个文件夹", 13f, 0xFFFFFFFF, true);
        pickButton.setGravity(Gravity.CENTER);
        pickButton.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 9), Ui.dp(activity, 16), Ui.dp(activity, 9));
        pickButton.setBackground(Ui.pressable(Ui.solid(Ui.BRAND, Ui.dpf(activity, 12)), Ui.BRAND_PRESS));
        pickButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                pick();
            }
        });
        LinearLayout.LayoutParams pickParams = Ui.lp(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        pickParams.leftMargin = Ui.dp(activity, 10);
        bar.addView(pickButton, pickParams);

        root.addView(bar, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    View view() {
        return root;
    }

    private TextView headerAction(String label) {
        TextView view = Ui.text(activity, label, 12.5f, Ui.BRAND, true);
        view.setPadding(Ui.dp(activity, 11), Ui.dp(activity, 6), Ui.dp(activity, 11), Ui.dp(activity, 6));
        view.setBackground(Ui.pressable(Ui.solid(Ui.BRAND_SOFT, Ui.dpf(activity, 10)), Ui.BRAND_PRESS));
        Ui.m(activity, view, 0, 0, 5, 0);
        return view;
    }

    // ---- 数据 ----

    void load(String path) {
        loading = true;
        renderEmpty("正在读取…", "");
        final String target = path == null ? "" : path;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.DirListing result = api.listDirs(target);
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            loading = false;
                            apply(result);
                        }
                    });
                } catch (final Api.Failure failure) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            loading = false;
                            renderEmpty("读不到这个目录", failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-dirs").start();
    }

    private void apply(Data.DirListing result) {
        current = result;
        entries.clear();
        entries.addAll(result.entries);
        if (result.path.isEmpty()) {
            titleView.setText("绑定文件夹");
            subtitleView.setText("选一个位置开始");
            pickButton.setVisibility(View.GONE);
        } else {
            titleView.setText(lastSegment(result.path));
            subtitleView.setText(result.path);
            pickButton.setVisibility(View.VISIBLE);
        }
        if (entries.isEmpty()) {
            emptyView.setVisibility(View.VISIBLE);
            list.setVisibility(View.GONE);
            emptyTitle.setText(result.path.isEmpty() ? "没有可用的位置" : "这个文件夹里没有子文件夹");
            emptySub.setText(result.path.isEmpty()
                    ? "电脑上暂时读不到常用位置，可以用右上角「输入路径」直接填绝对路径。"
                    : "可以直接选它，或者用右上角「新建」在里面建一个。");
        } else {
            emptyView.setVisibility(View.GONE);
            list.setVisibility(View.VISIBLE);
        }
        ((BaseAdapter) list.getAdapter()).notifyDataSetChanged();
        list.setSelection(0);
    }

    private void renderEmpty(String title, String subtitle) {
        emptyView.setVisibility(View.VISIBLE);
        list.setVisibility(View.GONE);
        emptyTitle.setText(title);
        emptySub.setText(subtitle == null ? "" : subtitle);
    }

    private static String lastSegment(String path) {
        if (path == null || path.isEmpty()) return "";
        String trimmed = path.replace('\\', '/');
        String name = trimmed.substring(trimmed.lastIndexOf('/') + 1);
        if (name.isEmpty()) return path; // 盘符根，例如 C:\
        return name;
    }

    String currentDir() {
        return current.path;
    }

    private void goUp() {
        if (back()) return;
        listener.onCancel();
    }

    /** 返回上一级；已经在起始页时返回 false，交给宿主收起整个页面 */
    boolean back() {
        if (current.path.isEmpty()) return false;
        if (current.parent == null || current.parent.isEmpty()) {
            load("");
            return true;
        }
        load(current.parent);
        return true;
    }

    private void pick() {
        if (current.path.isEmpty()) {
            Ui.toast(activity, "先进入一个文件夹");
            return;
        }
        listener.onPicked(current.path);
    }

    // ---- 行 ----

    private class Rows extends BaseAdapter {
        @Override
        public int getCount() {
            return entries.size();
        }

        @Override
        public Object getItem(int position) {
            return entries.get(position);
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            final Data.DirEntry entry = entries.get(position);
            LinearLayout wrap = Ui.row(activity);
            wrap.setGravity(Gravity.CENTER_VERTICAL);
            wrap.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 11), Ui.dp(activity, 12), Ui.dp(activity, 11));
            wrap.setBackground(Ui.pressable(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 14)), 0x14000000));

            wrap.addView(Ui.icon(activity, R.drawable.ic_folder, 18, Ui.BRAND));

            LinearLayout texts = Ui.column(activity);
            TextView name = Ui.text(activity, entry.name, 14f, Ui.INK, true);
            name.setMaxLines(1);
            name.setEllipsize(TextUtils.TruncateAt.MIDDLE);
            texts.addView(name);
            TextView meta = Ui.text(activity, entry.hint.isEmpty() ? "文件夹" : entry.hint, 11f, Ui.INK3, false);
            meta.setMaxLines(1);
            meta.setEllipsize(TextUtils.TruncateAt.MIDDLE);
            Ui.m(activity, meta, 0, 3, 0, 0);
            texts.addView(meta);
            LinearLayout.LayoutParams textParams = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            textParams.leftMargin = Ui.dp(activity, 10);
            wrap.addView(texts, textParams);

            wrap.addView(Ui.icon(activity, R.drawable.ic_arrow_right, 14, Ui.INK3));

            wrap.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    load(entry.path);
                }
            });
            Ui.m(activity, wrap, 0, 0, 0, 6);
            wrap.setLayoutParams(new android.widget.AbsListView.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            return wrap;
        }
    }

    // ---- 输入路径 / 新建 ----

    private void askPath() {
        final EditText input = new EditText(activity);
        input.setText(current.path);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setTextSize(13f);
        input.setTextColor(Ui.INK);
        input.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 10), Ui.dp(activity, 14), Ui.dp(activity, 10));
        input.setBackground(Ui.solid(Ui.CODE_BG, Ui.dpf(activity, 12)));
        LinearLayout body = Ui.column(activity);
        body.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 14), Ui.dp(activity, 16), Ui.dp(activity, 6));
        body.addView(Ui.text(activity, "电脑上的绝对路径，例如 E:\\work\\demo", 11.5f, Ui.INK3, false));
        Ui.m(activity, input, 0, 8, 0, 0);
        body.addView(input);
        new AlertDialog.Builder(activity)
                .setTitle("输入文件夹路径")
                .setView(body)
                .setPositiveButton("前往", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        load(input.getText().toString().trim());
                    }
                })
                // 路径还不存在时最常见的诉求就是「照这个路径建一个」
                .setNeutralButton("新建它", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        createAlongPath(input.getText().toString().trim());
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    /** 按用户填的绝对路径补建最后一级文件夹，然后直接进去 */
    private void createAlongPath(final String rawTarget) {
        final String target = trimSeparators(rawTarget);
        if (target.isEmpty()) {
            Ui.toast(activity, "先填一个绝对路径");
            return;
        }
        int cut = Math.max(target.lastIndexOf('\\'), target.lastIndexOf('/'));
        if (cut <= 0) {
            Ui.toast(activity, "需要完整路径，例如 E:\\work\\demo");
            return;
        }
        final String parent = target.substring(0, cut + 1);
        final String name = target.substring(cut + 1);
        if (name.isEmpty()) {
            Ui.toast(activity, "路径末尾要带文件夹名");
            return;
        }
        Ui.toast(activity, "正在新建…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    api.makeDir(parent, name);
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            load(target);
                        }
                    });
                } catch (final Api.Failure failure) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(activity, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-mkdir-path").start();
    }

    private static String trimSeparators(String path) {
        if (path == null) return "";
        String out = path.trim();
        while (out.length() > 3 && (out.endsWith("\\") || out.endsWith("/"))) {
            out = out.substring(0, out.length() - 1);
        }
        // 盘符根 E:\ 与 E:/ 保留带分隔符的形式
        if (out.length() == 2 && out.charAt(1) == ':') out = out + "\\";
        return out;
    }

    private void askNewFolder() {
        if (current.path.isEmpty()) {
            Ui.toast(activity, "先进入一个位置，再在里面新建");
            return;
        }
        final EditText input = new EditText(activity);
        input.setSingleLine(true);
        input.setHint("文件夹名称");
        input.setTextSize(14f);
        input.setTextColor(Ui.INK);
        input.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 10), Ui.dp(activity, 14), Ui.dp(activity, 10));
        input.setBackground(Ui.solid(Ui.CODE_BG, Ui.dpf(activity, 12)));
        LinearLayout body = Ui.column(activity);
        body.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 14), Ui.dp(activity, 16), Ui.dp(activity, 6));
        body.addView(Ui.text(activity, "建在 " + current.path, 11.5f, Ui.INK3, false));
        Ui.m(activity, input, 0, 8, 0, 0);
        body.addView(input);
        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle("新建文件夹")
                .setView(body)
                .setNegativeButton("取消", null)
                .setPositiveButton("新建", null)
                .create();
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                final String name = input.getText().toString().trim();
                if (name.isEmpty()) {
                    Ui.toast(activity, "名称不能为空");
                    return;
                }
                final String parent = current.path;
                Ui.toast(activity, "正在新建…");
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            final Data.DirListing result = api.makeDir(parent, name);
                            activity.runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    dialog.dismiss();
                                    apply(result);
                                    load(join(parent, name));
                                }
                            });
                        } catch (final Api.Failure failure) {
                            activity.runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    Ui.toast(activity, failure.getMessage());
                                }
                            });
                        }
                    }
                }, "pi-mkdir").start();
            }
        });
    }

    private static String join(String dir, String name) {
        if (dir.endsWith("\\") || dir.endsWith("/")) return dir + name;
        return dir + (dir.indexOf('\\') >= 0 ? "\\" : "/") + name;
    }
}
