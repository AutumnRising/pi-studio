package dev.pistudio.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Typeface;
import android.net.Uri;
import android.provider.OpenableColumns;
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

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * 项目文件浏览：翻目录、看/改文本、上传下载、改名删除。
 *
 * 手机端不自己拼路径，所有 path 都用服务端回给的那一份原样回传；
 * 越界由电脑端 assertProjectPath 拦，这里只做界面。
 */
public class Files {

    interface Listener {
        /** 已在项目根还想返回时，交回给宿主页面 */
        void onBack();

        /** 让宿主去拉起系统文件选择器，选完回调 uploadUri */
        void onPickUpload(String dir);
    }

    private final Activity activity;
    private final Api api;
    private final Listener listener;

    private final LinearLayout root;
    private final TextView titleView;
    private final TextView subtitleView;
    private final ListView list;
    private final LinearLayout emptyView;
    private final TextView emptyTitle;
    private final TextView emptySub;
    private final TextView uploadButton;
    private final TextView newFolderButton;

    private final List<Data.FileEntry> entries = new ArrayList<>();
    private Data.FileList current = new Data.FileList();
    private boolean loading;

    Files(Activity activity, Api api, Listener listener) {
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

        ImageView back = Ui.iconButton(activity, R.drawable.ic_back, Ui.INK, new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                goUp();
            }
        });
        top.addView(back);

        LinearLayout titles = Ui.column(activity);
        titleView = Ui.text(activity, "文件", 15.5f, Ui.INK, true);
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

        newFolderButton = headerAction("新建");
        newFolderButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                askNewFolder();
            }
        });
        top.addView(newFolderButton);

        uploadButton = headerAction("上传");
        uploadButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                if (current.path.isEmpty()) {
                    Ui.toast(activity, "先进入一个项目再上传");
                    return;
                }
                listener.onPickUpload(current.path);
            }
        });
        top.addView(uploadButton);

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
                    final Data.FileList result = api.listFiles(target);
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
        }, "pi-files").start();
    }

    private void apply(Data.FileList result) {
        current = result;
        entries.clear();
        entries.addAll(result.entries);
        if (result.path.isEmpty()) {
            titleView.setText("文件");
            subtitleView.setText("选一个项目开始");
            newFolderButton.setVisibility(View.GONE);
            uploadButton.setVisibility(View.GONE);
        } else {
            titleView.setText(lastSegment(result.path));
            subtitleView.setText(result.path);
            newFolderButton.setVisibility(View.VISIBLE);
            uploadButton.setVisibility(View.VISIBLE);
        }
        if (entries.isEmpty()) {
            emptyView.setVisibility(View.VISIBLE);
            list.setVisibility(View.GONE);
            emptyTitle.setText(result.path.isEmpty() ? "电脑上还没有项目" : "这个目录是空的");
            emptySub.setText(result.path.isEmpty()
                    ? "先在电脑上添加一个项目，手机就能在这里翻它的文件。"
                    : "上传一个文件，或者回电脑上往里放东西。");
        } else {
            emptyView.setVisibility(View.GONE);
            list.setVisibility(View.VISIBLE);
        }
        ((BaseAdapter) list.getAdapter()).notifyDataSetChanged();
        list.setSelection(0);
    }

    private void renderEmpty(String title, String subtitle) {
        if (!loading && entries.isEmpty()) {
            emptyView.setVisibility(View.VISIBLE);
        }
        emptyView.setVisibility(View.VISIBLE);
        list.setVisibility(View.GONE);
        emptyTitle.setText(title);
        emptySub.setText(subtitle == null ? "" : subtitle);
    }

    private static String lastSegment(String path) {
        if (path == null || path.isEmpty()) return "";
        String trimmed = path.replace('\\', '/');
        String name = trimmed.substring(trimmed.lastIndexOf('/') + 1);
        return name.isEmpty() ? path : name;
    }

    /** 当前所在目录；在项目根列表时为空 */
    String currentDir() {
        return current.path;
    }

    private void goUp() {
        if (back()) return;
        listener.onBack();
    }

    /** 返回上一级；已经在项目根列表时返回 false，交给宿主收起整个页面 */
    boolean back() {
        if (current.path.isEmpty()) return false;
        if (current.parent == null || current.parent.isEmpty()) {
            load(""); // 回到项目列表
            return true;
        }
        load(current.parent);
        return true;
    }

    private void refresh() {
        load(current.path);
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
            final Data.FileEntry entry = entries.get(position);
            LinearLayout wrap = Ui.row(activity);
            wrap.setGravity(Gravity.CENTER_VERTICAL);
            wrap.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 11), Ui.dp(activity, 12), Ui.dp(activity, 11));
            wrap.setBackground(Ui.pressable(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 14)), 0x14000000));

            ImageView icon = Ui.icon(activity, entry.dir ? R.drawable.ic_folder : R.drawable.ic_file, 18,
                    entry.dir ? Ui.BRAND : Ui.INK3);
            wrap.addView(icon);

            LinearLayout texts = Ui.column(activity);
            TextView name = Ui.text(activity, entry.name, 14f, Ui.INK, entry.dir);
            name.setMaxLines(1);
            name.setEllipsize(TextUtils.TruncateAt.MIDDLE);
            texts.addView(name);
            TextView meta = Ui.text(activity, entry.dir ? "目录" : Data.bytes(entry.size), 11f, Ui.INK3, false);
            Ui.m(activity, meta, 0, 3, 0, 0);
            texts.addView(meta);
            LinearLayout.LayoutParams textParams = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            textParams.leftMargin = Ui.dp(activity, 10);
            wrap.addView(texts, textParams);

            if (entry.dir) {
                ImageView chevron = Ui.icon(activity, R.drawable.ic_arrow_right, 14, Ui.INK3);
                wrap.addView(chevron);
            }

            wrap.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    if (entry.dir) load(entry.path);
                    else openFile(entry);
                }
            });
            wrap.setOnLongClickListener(new View.OnLongClickListener() {
                @Override
                public boolean onLongClick(View view) {
                    entryMenu(entry);
                    return true;
                }
            });
            Ui.m(activity, wrap, 0, 0, 0, 6);
            // ListView 不会给行铺满宽度，显式给 MATCH_PARENT，否则名字被压成一两个字
            wrap.setLayoutParams(new android.widget.AbsListView.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            return wrap;
        }
    }

    // ---- 文件操作 ----

    private void openFile(final Data.FileEntry entry) {
        Ui.toast(activity, "正在打开…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.FileContent content = api.readFile(entry.path);
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (content.binary || content.truncated) showBinary(content);
                            else showEditor(content);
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
        }, "pi-file-read").start();
    }

    /** 文本预览 + 就地编辑保存 */
    private void showEditor(final Data.FileContent content) {
        LinearLayout body = Ui.column(activity);
        body.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 14), Ui.dp(activity, 16), Ui.dp(activity, 8));

        TextView name = Ui.text(activity, content.name, 15f, Ui.INK, true);
        name.setMaxLines(1);
        name.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        body.addView(name);
        TextView meta = Ui.text(activity, Data.bytes(content.size) + " · " + content.path, 11f, Ui.INK3, false);
        meta.setMaxLines(1);
        meta.setEllipsize(TextUtils.TruncateAt.START);
        Ui.m(activity, meta, 0, 4, 0, 10);
        body.addView(meta);

        final EditText editor = new EditText(activity);
        editor.setText(content.text);
        editor.setTypeface(Typeface.MONOSPACE);
        editor.setTextSize(12.5f);
        editor.setTextColor(Ui.INK);
        editor.setGravity(Gravity.TOP | Gravity.START);
        editor.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        editor.setBackground(Ui.solid(Ui.CODE_BG, Ui.dpf(activity, 12)));
        editor.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 10), Ui.dp(activity, 12), Ui.dp(activity, 10));
        body.addView(editor, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(activity, 360)));

        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setView(body)
                .setNegativeButton("关闭", null)
                .setPositiveButton("保存", null)
                .create();
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                final String text = editor.getText().toString();
                Ui.toast(activity, "正在保存…");
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            api.writeFile(content.path, text);
                            activity.runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    Ui.toast(activity, "已保存");
                                    dialog.dismiss();
                                    refresh();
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
                }, "pi-file-write").start();
            }
        });
    }

    /** 图片/压缩包/超大文本：不硬塞进编辑器，只给下载 */
    private void showBinary(final Data.FileContent content) {
        String reason = content.binary ? "这不是文本文件" : "文件太大，只读取了前一段";
        new AlertDialog.Builder(activity)
                .setTitle(content.name)
                .setMessage(Data.bytes(content.size) + "\n" + content.path + "\n\n" + reason + "，可以在手机上直接下载。")
                .setNegativeButton("关闭", null)
                .setPositiveButton("下载", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        download(content.path, content.name);
                    }
                })
                .show();
    }

    private void entryMenu(final Data.FileEntry entry) {
        new AlertDialog.Builder(activity)
                .setTitle(entry.name)
                .setItems(entry.dir
                                ? new String[]{"重命名", "删除"}
                                : new String[]{"重命名", "下载", "删除"},
                        new android.content.DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(android.content.DialogInterface dialogInterface, int which) {
                                String[] labels = entry.dir
                                        ? new String[]{"重命名", "删除"}
                                        : new String[]{"重命名", "下载", "删除"};
                                String choice = labels[which];
                                if ("重命名".equals(choice)) askRename(entry);
                                else if ("下载".equals(choice)) download(entry.path, entry.name);
                                else askDelete(entry);
                            }
                        })
                .setNegativeButton("取消", null)
                .show();
    }

    private EditText askInput(String hint, String initial) {
        EditText input = new EditText(activity);
        input.setHint(hint);
        input.setText(initial == null ? "" : initial);
        input.setSingleLine(true);
        input.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 10), Ui.dp(activity, 14), Ui.dp(activity, 10));
        return input;
    }

    private void askRename(final Data.FileEntry entry) {
        final EditText input = askInput("新名字", entry.name);
        input.selectAll();
        new AlertDialog.Builder(activity)
                .setTitle("重命名")
                .setView(input)
                .setNegativeButton("取消", null)
                .setPositiveButton("保存", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        final String name = input.getText().toString().trim();
                        if (name.isEmpty()) return;
                        inBackground(new Op() {
                            @Override
                            public void run() throws Api.Failure {
                                api.renameEntry(entry.path, name);
                            }
                        }, "已重命名");
                    }
                })
                .show();
    }

    private void askDelete(final Data.FileEntry entry) {
        new AlertDialog.Builder(activity)
                .setTitle(entry.dir ? "删除目录？" : "删除文件？")
                .setMessage("「" + entry.name + "」会移到电脑的回收站，之后还能捞回来。")
                .setNegativeButton("取消", null)
                .setPositiveButton("删除", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        inBackground(new Op() {
                            @Override
                            public void run() throws Api.Failure {
                                api.deleteEntry(entry.path);
                            }
                        }, "已移到回收站");
                    }
                })
                .show();
    }

    private void askNewFolder() {
        if (current.path.isEmpty()) {
            Ui.toast(activity, "先进入一个项目");
            return;
        }
        final EditText input = askInput("文件夹名字", "");
        new AlertDialog.Builder(activity)
                .setTitle("新建文件夹")
                .setView(input)
                .setNegativeButton("取消", null)
                .setPositiveButton("创建", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        final String name = input.getText().toString().trim();
                        if (name.isEmpty()) return;
                        inBackground(new Op() {
                            @Override
                            public void run() throws Api.Failure {
                                api.makeDirectory(current.path + java.io.File.separator + name);
                            }
                        }, "已创建");
                    }
                })
                .show();
    }

    /** 后台执行 + 成功后 toast 并刷新；Api.Failure 是受检异常，所以单独定一个接口 */
    private interface Op {
        void run() throws Api.Failure;
    }

    private void inBackground(final Op work, final String doneMessage) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    work.run();
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(activity, doneMessage);
                            refresh();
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
        }, "pi-file-op").start();
    }

    /**
     * 下载：不用 DownloadManager —— 它在部分机型上会静默失败，而且带 cookie 的请求
     * 走系统进程更容易被拦。这里自己拉流写进 MediaStore 的「下载」集合，
     * API 29+ 不需要任何存储权限。
     */
    private void download(final String path, final String name) {
        Ui.toast(activity, "正在下载…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                java.net.HttpURLConnection conn = null;
                InputStream input = null;
                android.content.ContentResolver resolver = activity.getContentResolver();
                android.net.Uri target = null;
                try {
                    conn = (java.net.HttpURLConnection) new java.net.URL(api.downloadUrl(path)).openConnection();
                    conn.setConnectTimeout(15_000);
                    conn.setReadTimeout(120_000);
                    conn.setRequestProperty("Cookie", "pi_remote=" + api.token());
                    conn.setRequestProperty("ngrok-skip-browser-warning", "1");
                    conn.setRequestProperty("x-device-name", Uri.encode(api.deviceName()));
                    int status = conn.getResponseCode();
                    if (status >= 400) throw new java.io.IOException("电脑端拒绝了这次下载（" + status + "）");

                    android.content.ContentValues values = new android.content.ContentValues();
                    values.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name);
                    values.put(android.provider.MediaStore.Downloads.MIME_TYPE, "application/octet-stream");
                    target = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (target == null) throw new java.io.IOException("手机没有可写的下载目录");

                    java.io.OutputStream out = resolver.openOutputStream(target);
                    if (out == null) throw new java.io.IOException("写不进下载目录");
                    input = conn.getInputStream();
                    byte[] chunk = new byte[64 * 1024];
                    int read;
                    while ((read = input.read(chunk)) > 0) out.write(chunk, 0, read);
                    out.flush();
                    out.close();

                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(activity, "已保存到「下载」：" + name);
                        }
                    });
                } catch (final Exception error) {
                    // 写了一半的条目要清掉，否则下载目录里留个空文件
                    if (target != null) {
                        try {
                            resolver.delete(target, null, null);
                        } catch (Exception ignored) {
                            // 清不掉就算了，不值得再弹一个错
                        }
                    }
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(activity, "下载失败：" + (error.getMessage() == null ? "未知错误" : error.getMessage()));
                        }
                    });
                } finally {
                    try {
                        if (input != null) input.close();
                    } catch (Exception ignored) {
                        // 关流失败不影响结果
                    }
                    if (conn != null) conn.disconnect();
                }
            }
        }, "pi-file-download").start();
    }

    /** 小工具：宿主需要把选中的 uri 交给这里上传 */
    void uploadUri(final Uri uri) {
        if (current.path.isEmpty()) {
            Ui.toast(activity, "先进入一个项目再上传");
            return;
        }
        final String dir = current.path;
        Ui.toast(activity, "正在上传…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    String name = displayName(uri);
                    InputStream input = activity.getContentResolver().openInputStream(uri);
                    if (input == null) throw new Api.Failure(0, "读不到这个文件");
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    byte[] chunk = new byte[64 * 1024];
                    int read;
                    while ((read = input.read(chunk)) > 0) buffer.write(chunk, 0, read);
                    input.close();
                    api.upload(dir, name, buffer.toByteArray());
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(activity, "已上传");
                            refresh();
                        }
                    });
                } catch (final Api.Failure failure) {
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
                            Ui.toast(activity, "上传失败：" + (error.getMessage() == null ? "未知错误" : error.getMessage()));
                        }
                    });
                }
            }
        }, "pi-file-upload").start();
    }

    private String displayName(Uri uri) {
        String name = null;
        Cursor cursor = activity.getContentResolver().query(uri, null, null, null, null);
        if (cursor != null) {
            try {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0 && cursor.moveToFirst()) name = cursor.getString(index);
            } finally {
                cursor.close();
            }
        }
        if (name == null || name.isEmpty()) {
            name = uri.getLastPathSegment();
        }
        if (name == null || name.isEmpty()) name = "upload.bin";
        int cut = name.lastIndexOf('/');
        return cut >= 0 ? name.substring(cut + 1) : name;
    }

    /** 启动系统文件选择器，返回 false 表示没启动起来 */
    boolean pickUpload() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try {
            activity.startActivityForResult(intent, MainActivity.REQUEST_UPLOAD);
            return true;
        } catch (Exception error) {
            Ui.toast(activity, "这台手机没有文件选择器");
            return false;
        }
    }
}
