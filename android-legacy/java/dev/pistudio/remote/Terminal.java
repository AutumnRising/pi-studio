package dev.pistudio.remote;

import android.app.Activity;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/**
 * 手机端终端：敲命令、看流式输出、随时中止。
 *
 * 电脑端没有伪终端，每条命令是独立进程，所以这里不做提示符和光标，
 * 只当「一条一条发命令 + 看日志」用；cd 由服务端记着，界面上只显示当前目录。
 */
public class Terminal {

    interface Listener {
        /** 顶栏返回 */
        void onBack();
    }

    private final Activity activity;
    private final Api api;
    private final Listener listener;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private final LinearLayout root;
    private final TextView cwdView;
    private final TextView statusView;
    private final TextView outputView;
    private final ScrollView scroll;
    private final EditText input;
    private final TextView actionButton;
    private final TextView clearButton;

    private final List<String> history = new ArrayList<>();
    private int since = 0;
    private boolean running;
    private boolean polling;
    private boolean busy;

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            poll();
        }
    };

    Terminal(Activity activity, Api api, Listener listener) {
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
                listener.onBack();
            }
        });
        top.addView(back);

        LinearLayout titles = Ui.column(activity);
        TextView title = Ui.text(activity, "终端", 15.5f, Ui.INK, true);
        titles.addView(title);
        cwdView = Ui.text(activity, "~", 11.5f, Ui.INK3, false);
        cwdView.setMaxLines(1);
        cwdView.setEllipsize(TextUtils.TruncateAt.START);
        cwdView.setSingleLine(true);
        Ui.m(activity, cwdView, 0, 3, 0, 0);
        titles.addView(cwdView);
        LinearLayout.LayoutParams titleParams = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titleParams.leftMargin = Ui.dp(activity, 2);
        top.addView(titles, titleParams);

        clearButton = headerAction("清空");
        clearButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                clearScreen();
            }
        });
        top.addView(clearButton);

        TextView historyButton = headerAction("记录");
        historyButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                showHistory();
            }
        });
        top.addView(historyButton);

        root.addView(top, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(Ui.line(activity));

        // ---- 输出区 ----
        scroll = new ScrollView(activity);
        scroll.setBackgroundColor(Ui.SURFACE);
        scroll.setFillViewport(false);
        outputView = new TextView(activity);
        outputView.setTypeface(Typeface.MONOSPACE);
        outputView.setTextSize(11.5f);
        outputView.setTextColor(Ui.INK);
        outputView.setLineSpacing(Ui.dpf(activity, 2), 1f);
        outputView.setTextIsSelectable(true);
        outputView.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 10),
                Ui.dp(activity, 12), Ui.dp(activity, 14));
        scroll.addView(outputView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));
        root.addView(scroll, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // ---- 状态行 ----
        statusView = Ui.text(activity, "在电脑上打开 设置 → 手机接入 → 手机权限 才能用终端", 11f, Ui.INK3, false);
        statusView.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 6), Ui.dp(activity, 14), Ui.dp(activity, 6));
        root.addView(statusView);

        // ---- 输入行 ----
        root.addView(Ui.line(activity));
        LinearLayout bar = Ui.row(activity);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(Ui.dp(activity, 10), Ui.dp(activity, 8), Ui.dp(activity, 10), Ui.dp(activity, 8));
        bar.setBackgroundColor(Ui.BG);

        input = new EditText(activity);
        input.setHint("输入命令，回车执行");
        input.setHintTextColor(Ui.INK3);
        input.setTextColor(Ui.INK);
        input.setTextSize(13f);
        input.setTypeface(Typeface.MONOSPACE);
        input.setSingleLine(true);
        input.setImeOptions(EditorInfo.IME_ACTION_SEND);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setBackground(Ui.stroke(Ui.SURFACE, Ui.dpf(activity, 12), Ui.LINE, Ui.dp(activity, 1)));
        input.setPadding(Ui.dp(activity, 11), Ui.dp(activity, 8), Ui.dp(activity, 11), Ui.dp(activity, 8));
        input.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView view, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_SEND
                        || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER
                        && event.getAction() == KeyEvent.ACTION_DOWN)) {
                    send();
                    return true;
                }
                return false;
            }
        });
        bar.addView(input, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        actionButton = Ui.text(activity, "运行", 13f, 0xFFFFFFFF, true);
        actionButton.setGravity(Gravity.CENTER);
        actionButton.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 9), Ui.dp(activity, 14), Ui.dp(activity, 9));
        actionButton.setBackground(Ui.pressable(Ui.solid(Ui.BRAND, Ui.dpf(activity, 12)), Ui.BRAND_PRESS));
        actionButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                if (running) stopCommand();
                else send();
            }
        });
        LinearLayout.LayoutParams actionParams = Ui.lp(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        actionParams.leftMargin = Ui.dp(activity, 8);
        bar.addView(actionButton, actionParams);

        root.addView(bar, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        renderRunning(false);
    }

    View view() {
        return root;
    }

    /** 页面可见时开始拉增量，隐藏就停，别在后台空转 */
    void onShow() {
        if (polling) return;
        polling = true;
        if (outputView.getText().length() == 0) loadFull();
        else handler.postDelayed(tick, 400);
    }

    void onHide() {
        polling = false;
        handler.removeCallbacks(tick);
    }

    /** 返回键：有输入先清输入，没有就交回宿主 */
    boolean back() {
        if (input.getText().length() > 0) {
            input.setText("");
            return true;
        }
        if (running) {
            Ui.toast(activity, "命令还在跑，先点停止");
            return true;
        }
        return false;
    }

    // ---- 网络 ----

    private void loadFull() {
        busy = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.TermState state = api.terminal(null);
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            busy = false;
                            outputView.setText(state.output);
                            since = state.seq;
                            apply(state);
                            scrollDown();
                            schedule();
                        }
                    });
                } catch (final Api.Failure failure) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            busy = false;
                            showError(failure.getMessage());
                            schedule();
                        }
                    });
                }
            }
        }, "pi-term-load").start();
    }

    private void poll() {
        if (!polling || busy) return;
        busy = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.TermState state = api.terminal(since);
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            busy = false;
                            if (!state.chunk.isEmpty()) {
                                appendOutput(state.chunk);
                                since = state.seq;
                                scrollDown();
                            } else if (state.seq > since) {
                                since = state.seq;
                            }
                            apply(state);
                            schedule();
                        }
                    });
                } catch (final Api.Failure failure) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            busy = false;
                            showError(failure.getMessage());
                            schedule();
                        }
                    });
                }
            }
        }, "pi-term-poll").start();
    }

    /** 跑着就快一点（700ms），闲着就慢一点（2.5s），省电也省请求 */
    private void schedule() {
        handler.removeCallbacks(tick);
        if (!polling) return;
        handler.postDelayed(tick, running ? 700 : 2500);
    }

    private void send() {
        final String line = input.getText().toString().trim();
        if (line.isEmpty()) return;
        // clear / cls 自己拦掉：命令行没有 TTY，丢给 bash 只会报错
        if ("clear".equals(line) || "cls".equals(line)) {
            input.setText("");
            clearScreen();
            return;
        }
        if (running) {
            Ui.toast(activity, "上一条命令还在跑，先点停止");
            return;
        }
        input.setText("");
        if (!history.contains(line)) {
            history.add(line);
            if (history.size() > 40) history.remove(0);
        }
        running = true;
        renderRunning(true);
        busy = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.TermState state = api.terminalRun(line);
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            // 游标不动，交给紧接着的 poll 去取「回显 + 立刻产生的输出」，
                            // 这样本地不重复回显，cd 同步回的那行也不会被漏掉
                            busy = false;
                            apply(state);
                            handler.removeCallbacks(tick);
                            handler.post(tick);
                        }
                    });
                } catch (final Api.Failure failure) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            busy = false;
                            running = false;
                            renderRunning(false);
                            showError(failure.getMessage());
                            schedule();
                        }
                    });
                }
            }
        }, "pi-term-run").start();
    }

    private void stopCommand() {
        actionButton.setEnabled(false);
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.TermState state = api.terminalStop();
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            actionButton.setEnabled(true);
                            apply(state);
                        }
                    });
                } catch (final Api.Failure failure) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            actionButton.setEnabled(true);
                            showError(failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-term-stop").start();
    }

    private void clearScreen() {
        outputView.setText("");
        if (!running) {
            statusView.setText("就绪");
            statusView.setTextColor(Ui.INK3);
        }
        busy = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    api.terminalClear();
                    // 清完立刻对齐游标，否则下一次 poll 会把已清掉的旧输出又拉一遍
                    final Data.TermState state = api.terminal(null);
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            busy = false;
                            since = state.seq;
                            schedule();
                        }
                    });
                } catch (final Api.Failure failure) {
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            busy = false;
                            showError(failure.getMessage());
                            schedule();
                        }
                    });
                }
            }
        }, "pi-term-clear").start();
        Ui.toast(activity, "已清空");
    }

    /** 手机上打字慢，把最近跑过的命令列出来，点一条直接填回输入框 */
    private void showHistory() {
        if (history.isEmpty()) {
            Ui.toast(activity, "还没跑过命令");
            return;
        }
        final String[] items = new String[history.size()];
        for (int i = history.size() - 1, j = 0; i >= 0; i -= 1, j += 1) items[j] = history.get(i);
        new android.app.AlertDialog.Builder(activity)
                .setTitle("最近命令")
                .setItems(items, new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialog, int which) {
                        input.setText(items[which]);
                        input.setSelection(input.getText().length());
                    }
                })
                .setNegativeButton("关闭", null)
                .show();
    }

    // ---- 渲染 ----
    private void apply(Data.TermState state) {
        cwdView.setText(state.cwd.isEmpty() ? "~" : state.cwd);
        boolean nowRunning = state.running;
        if (nowRunning != running) {
            running = nowRunning;
            renderRunning(running);
        }
        if (running) {
            statusView.setText("正在执行…");
            statusView.setTextColor(Ui.WARN);
        } else if (state.exitCode == Integer.MIN_VALUE) {
            statusView.setText("就绪");
            statusView.setTextColor(Ui.INK3);
        } else if (state.exitCode == 0) {
            statusView.setText("上一条命令执行完成");
            statusView.setTextColor(Ui.INK3);
        } else {
            statusView.setText("上一条命令退出码 " + state.exitCode);
            statusView.setTextColor(Ui.DANGER);
        }
    }

    private void renderRunning(boolean now) {
        if (now) {
            actionButton.setText("停止");
            actionButton.setBackground(Ui.pressable(Ui.solid(Ui.DANGER, Ui.dpf(activity, 12)), 0x1FD2453F));
        } else {
            actionButton.setText("运行");
            actionButton.setBackground(Ui.pressable(Ui.solid(Ui.BRAND, Ui.dpf(activity, 12)), Ui.BRAND_PRESS));
        }
    }

    private void showError(String message) {
        statusView.setText(message);
        statusView.setTextColor(Ui.DANGER);
        Ui.toast(activity, message);
    }

    private static final int MAX_OUTPUT_CHARS = 200_000;

    private void appendOutput(String text) {
        if (text == null || text.isEmpty()) return;
        CharSequence current = outputView.getText();
        StringBuilder next = new StringBuilder(current.length() + text.length());
        next.append(current).append(text);
        if (next.length() > MAX_OUTPUT_CHARS) {
            next.delete(0, next.length() - MAX_OUTPUT_CHARS);
        }
        outputView.setText(next);
    }

    private void scrollDown() {
        scroll.post(new Runnable() {
            @Override
            public void run() {
                scroll.fullScroll(View.FOCUS_DOWN);
            }
        });
    }

    private TextView headerAction(String label) {
        TextView view = Ui.text(activity, label, 12.5f, Ui.BRAND, true);
        view.setPadding(Ui.dp(activity, 11), Ui.dp(activity, 6), Ui.dp(activity, 11), Ui.dp(activity, 6));
        view.setBackground(Ui.pressable(Ui.solid(Ui.BRAND_SOFT, Ui.dpf(activity, 10)), Ui.BRAND_PRESS));
        Ui.m(activity, view, 0, 0, 5, 0);
        return view;
    }
}
