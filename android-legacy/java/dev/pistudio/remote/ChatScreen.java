package dev.pistudio.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.AbsListView;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.PopupWindow;
import android.widget.TextView;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/** 单个对话：消息流、流式输出、发图、审批。 */
public class ChatScreen {
    public interface Listener {
        void onBack();

        void onAbort();

        void onSend(String text, List<Uri> images);

        void onPickImages();

        void onReload();

        void onOpenImage(String url);

        void onOpenLink(String url);

        void onUiResponse(Data.UiReq request, Boolean confirmed, Boolean cancelled, String value);

        /** 右上角「⋯ → 模型与思考等级」：切当前对话用的模型与档位 */
        void onModels();

        /** 长按某条消息「从这里分叉」：以它为界复制出新会话，原会话不动 */
        void onFork(Data.Msg message);
    }

    private static final int TYPE_USER = 0;
    private static final int TYPE_ASSISTANT = 1;
    private static final int TYPE_NOTE = 2;
    private static final int TYPE_LIVE = 3;
    private static final int MAX_ATTACH = 4;

    private final Activity activity;
    private final Listener listener;
    private final LinearLayout root;
    private final TextView titleView;
    private final TextView subtitleView;
    private final ListView list;
    private final LinearLayout emptyView;
    private final EditText input;
    private final ImageView sendButton;
    private final TextView stopButton;
    private final ImageView attachButton;
    private final ImageView moreButton;
    private final LinearLayout attachStrip;
    private final MessageAdapter adapter;

    private final List<Data.Msg> messages = new ArrayList<>();
    private final List<Uri> attachments = new ArrayList<>();
    private final ArrayDeque<Data.UiReq> uiQueue = new ArrayDeque<>();

    private String paneId;
    private Data.Pane pane;
    private Data.Live live;
    private boolean streaming;
    private boolean sending;
    /** 已点停止、等 pi 收敛；这期间按钮显示「停止中…」并禁用 */
    private boolean stopping;
    private boolean stick = true;
    /** 当前滚动状态：只在用户拖动/惯性时判「是否贴底」，内容自己长高不算 */
    private int scrollState = AbsListView.OnScrollListener.SCROLL_STATE_IDLE;
    private String liveSignature = "";
    /** 本地先顶上的那条用户消息：服务端列表里真出现了才撤，否则会「发完就消失」 */
    private String localText;
    private List<Uri> localImages;
    private boolean localPending;
    private int localBaseCount;
    private long localSentAt;
    private TextView jumpButton;
    private String messagesSignature = "";
    private Dialog uiDialog;

    public ChatScreen(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;

        root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.BG);

        // ---- 顶栏 ----
        LinearLayout top = Ui.row(activity);
        top.setPadding(Ui.dp(activity, 6), Ui.dp(activity, 6), Ui.dp(activity, 6), Ui.dp(activity, 6));
        top.setBackgroundColor(Ui.BG);

        ImageView back = Ui.iconButton(activity, R.drawable.ic_back, Ui.INK,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onBack();
                    }
                });
        top.addView(back);

        LinearLayout titles = Ui.column(activity);
        titleView = Ui.text(activity, "对话", 15.5f, Ui.INK, true);
        titleView.setMaxLines(1);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(titleView);
        subtitleView = Ui.text(activity, "", 11.5f, Ui.INK3, false);
        subtitleView.setMaxLines(1);
        subtitleView.setEllipsize(TextUtils.TruncateAt.END);
        Ui.m(activity, subtitleView, 0, 3, 0, 0);
        titles.addView(subtitleView);
        LinearLayout.LayoutParams titleParams = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titleParams.leftMargin = Ui.dp(activity, 2);
        top.addView(titles, titleParams);

        moreButton = Ui.iconButton(activity, R.drawable.ic_more, Ui.INK2,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        showMoreMenu();
                    }
                });
        top.addView(moreButton);
        root.addView(top, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(Ui.line(activity));

        // ---- 消息 ----
        FrameLayout content = new FrameLayout(activity);
        list = new ListView(activity);
        list.setDivider(null);
        list.setDividerHeight(0);
        list.setSelector(new ColorDrawable(0x00000000));
        list.setClipToPadding(false);
        list.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 10), Ui.dp(activity, 14), Ui.dp(activity, 8));
        list.setVerticalScrollBarEnabled(false);
        list.setCacheColorHint(0x00000000);
        list.setBackgroundColor(Ui.BG);
        content.addView(list, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        emptyView = Ui.column(activity);
        emptyView.setGravity(Gravity.CENTER);
        emptyView.setPadding(Ui.dp(activity, 40), 0, Ui.dp(activity, 40), Ui.dp(activity, 60));
        emptyView.setVisibility(View.GONE);
        TextView emptyTitle = Ui.text(activity, "继续这段对话", 15f, Ui.INK, true);
        emptyTitle.setGravity(Gravity.CENTER);
        emptyView.addView(emptyTitle);
        TextView emptySub = Ui.text(activity, "在下面输入内容，电脑上的 agent 会接着跑。", 12.5f, Ui.INK3, false);
        emptySub.setGravity(Gravity.CENTER);
        Ui.m(activity, emptySub, 0, 8, 0, 0);
        emptyView.addView(emptySub);
        content.addView(emptyView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        // 往上翻看历史时，输出还在往下走：给一个「回到底部」的入口，别去抢滚动位置
        jumpButton = Ui.text(activity, "↓  最新", 12f, Ui.INK2, true);
        jumpButton.setGravity(Gravity.CENTER);
        jumpButton.setBackground(Ui.pressable(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 16)), 0x0F000000));
        jumpButton.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 7), Ui.dp(activity, 12), Ui.dp(activity, 7));
        jumpButton.setVisibility(View.GONE);
        jumpButton.setClickable(true);
        jumpButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                stick = true;
                jumpButton.setVisibility(View.GONE);
                scrollToBottom();
            }
        });
        FrameLayout.LayoutParams jumpParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        jumpParams.gravity = Gravity.BOTTOM | Gravity.END;
        jumpParams.bottomMargin = Ui.dp(activity, 12);
        jumpParams.rightMargin = Ui.dp(activity, 16);
        content.addView(jumpButton, jumpParams);

        root.addView(content, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // ---- 附件条 ----
        attachStrip = Ui.row(activity);
        attachStrip.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 6), Ui.dp(activity, 14), Ui.dp(activity, 2));
        attachStrip.setVisibility(View.GONE);
        root.addView(attachStrip, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // ---- 输入栏 ----
        LinearLayout inputBar = Ui.row(activity);
        inputBar.setPadding(Ui.dp(activity, 10), Ui.dp(activity, 8), Ui.dp(activity, 10), Ui.dp(activity, 10));
        inputBar.setBackgroundColor(Ui.BG);

        attachButton = Ui.iconButton(activity, R.drawable.ic_image, Ui.INK2,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onPickImages();
                    }
                });
        inputBar.addView(attachButton);

        input = new EditText(activity);
        input.setHint("发消息…");
        input.setHintTextColor(Ui.INK3);
        input.setTextColor(Ui.INK);
        input.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 15f);
        input.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 21)));
        input.setPadding(Ui.dp(activity, 15), Ui.dp(activity, 10), Ui.dp(activity, 15), Ui.dp(activity, 10));
        input.setMaxLines(6);
        input.setMinLines(1);
        input.setGravity(Gravity.TOP | Gravity.START);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        LinearLayout.LayoutParams inputParams = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        inputParams.leftMargin = Ui.dp(activity, 6);
        inputParams.rightMargin = Ui.dp(activity, 6);
        inputBar.addView(input, inputParams);

        sendButton = new ImageView(activity);
        sendButton.setScaleType(ImageView.ScaleType.CENTER);
        sendButton.setLayoutParams(new LinearLayout.LayoutParams(Ui.dp(activity, 42), Ui.dp(activity, 42)));
        sendButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                send();
            }
        });
        inputBar.addView(sendButton);

        // 生成中把发送按钮换成「停止」胶囊。方块图标容易被当成装饰，
        // 而模型跑偏、想补充说明时，恰恰需要一眼能找到它。
        stopButton = Ui.text(activity, "停止", 13f, 0xFFFFFFFF, true);
        stopButton.setGravity(Gravity.CENTER);
        stopButton.setLineSpacing(0f, 1f);
        stopButton.setPadding(Ui.dp(activity, 16), 0, Ui.dp(activity, 16), 0);
        stopButton.setBackground(Ui.pressable(Ui.solid(Ui.BRAND, Ui.dpf(activity, 21)), 0x33FFFFFF));
        stopButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                if (stopping) return;
                listener.onAbort();
            }
        });
        stopButton.setVisibility(View.GONE);
        inputBar.addView(stopButton, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, Ui.dp(activity, 42)));

        root.addView(inputBar, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        adapter = new MessageAdapter();
        list.setAdapter(adapter);
        list.setOnScrollListener(new AbsListView.OnScrollListener() {
            @Override
            public void onScrollStateChanged(AbsListView view, int state) {
                scrollState = state;
                // 松手/惯性结束时再定一次位，别让「回到底部」按钮停在屏幕上
                if (state == SCROLL_STATE_IDLE) {
                    stick = nearBottom(view);
                    updateJumpButton();
                }
            }

            @Override
            public void onScroll(AbsListView view, int firstVisibleItem, int visibleItemCount, int totalItemCount) {
                if (totalItemCount == 0) return;
                // 只有用户自己动手（拖动、惯性滑动）才判位置：
                // 流式输出时最后一条在长高、比屏幕还高，若按几何位置随时判，会把「贴底」误判成「翻走了」
                if (scrollState != SCROLL_STATE_IDLE) {
                    stick = nearBottom(view);
                    updateJumpButton();
                }
            }
        });

        updateSendButton();
    }

    public View view() {
        return root;
    }

    public String paneId() {
        return paneId;
    }

    public boolean streaming() {
        return streaming;
    }

    public void open(Data.Pane value) {
        pane = value;
        paneId = value == null ? null : value.id;
        messages.clear();
        messagesSignature = "";
        liveSignature = "";
        live = null;
        streaming = false;
        stopping = false;
        localText = null;
        localImages = null;
        localPending = false;
        clearAttachments();
        input.setText("");
        titleView.setText(value == null ? "对话" : value.title);
        updateSubtitle();
        adapter.notifyDataSetChanged();
        emptyView.setVisibility(View.VISIBLE);
        stick = true;
        updateSendButton();
    }

    public void setPane(Data.Pane value) {
        if (value == null || paneId == null || !paneId.equals(value.id)) return;
        pane = value;
        titleView.setText(value.title);
        updateSubtitle();
    }

    /** 只有「没有历史消息、也没有正在输出的内容」时才显示空态；
     *  服务端对新会话会返回一个内容为空的 live 对象，不能把它当成有内容。 */
    private void updateEmptyState() {
        boolean blank = messages.isEmpty() && localText == null
                && (live == null || (!live.hasContent() && !live.streaming));
        emptyView.setVisibility(blank ? View.VISIBLE : View.GONE);
    }

    public void setMessages(List<Data.Msg> value) {
        StringBuilder signature = new StringBuilder();
        if (value != null) {
            for (Data.Msg message : value) {
                signature.append(message.id).append(message.role.length()).append(':')
                        .append(message.text.length()).append(message.timestamp).append(';');
            }
        }
        boolean signatureChanged = !signature.toString().equals(messagesSignature);
        messagesSignature = signature.toString();
        // pi 要等整轮结束才把这条用户消息交出来，所以本地占位必须自己撑着，
        // 不能一收到消息列表就清掉（那正是「发完看不到、等结果才出现」的原因）
        boolean resolved = pendingResolved(value);
        if (!signatureChanged && !resolved) return;

        boolean atBottom = stick;
        messages.clear();
        if (value != null) messages.addAll(value);
        if (resolved) {
            localText = null;
            localImages = null;
            localPending = false;
        }
        adapter.notifyDataSetChanged();
        updateEmptyState();
        if (atBottom) scrollToBottom();
        syncStick();
    }

    /** 服务端列表里是否已经有刚发的那条；没有就继续拿本地占位顶着 */
    private boolean pendingResolved(List<Data.Msg> value) {
        if (!localPending) return true;
        if (value == null) return false;
        if (value.size() > localBaseCount) return true;
        for (Data.Msg message : value) {
            if (!"user".equals(message.role)) continue;
            // 只认发送之后的消息，别被历史上同文的旧消息骗到
            if (message.timestamp > 0 && message.timestamp < localSentAt - 3000) continue;
            if (localText != null && !localText.isEmpty() && localText.equals(message.text.trim())) return true;
            if (localImages != null && !localImages.isEmpty() && !message.images.isEmpty()) return true;
        }
        // 兜底：一轮已经结束、列表还是没长，说明这条不会被回显，别永远挂个幽灵气泡
        return !streaming && System.currentTimeMillis() - localSentAt > 60_000;
    }

    public void setLive(Data.Live value) {
        String signature = value == null ? "none"
                : (value.text.length() + ":" + value.text.hashCode() + ":"
                + value.thinking.length() + ":" + value.tools.size() + ":" + value.streaming);
        if (signature.equals(liveSignature)) return;
        liveSignature = signature;
        boolean atBottom = stick;
        live = value;
        streaming = value != null && value.streaming;
        if (!streaming) stopping = false;
        adapter.notifyDataSetChanged();
        updateEmptyState();
        updateSubtitle();
        updateSendButton();
        if (atBottom) scrollToBottom();
        syncStick();
    }

    public void setStreaming(boolean value) {
        streaming = value;
        updateSubtitle();
        updateSendButton();
    }

    private void updateSubtitle() {
        List<String> parts = new ArrayList<>();
        if (pane != null && pane.projectName != null && !pane.projectName.isEmpty()) parts.add(pane.projectName);
        if (pane != null && pane.model != null && !pane.model.isEmpty()) parts.add(pane.model);
        if (stopping) parts.add("正在停止");
        else if (streaming) parts.add("正在生成");
        subtitleView.setText(join(parts, " · "));
        subtitleView.setTextColor(streaming || stopping ? Ui.BRAND : Ui.INK3);
    }

    private void updateSendButton() {
        boolean busy = streaming || sending || stopping;
        boolean canStop = paneId != null && !stopping && !sending;
        boolean canSend = paneId != null && !sending;

        sendButton.setVisibility(busy ? View.GONE : View.VISIBLE);
        stopButton.setVisibility(busy ? View.VISIBLE : View.GONE);

        if (busy) {
            stopButton.setText(sending && !streaming ? "发送中" : (stopping ? "停止中…" : "停止"));
            stopButton.setEnabled(canStop);
            stopButton.setAlpha(canStop ? 1f : 0.6f);
        } else {
            sendButton.setImageResource(R.drawable.ic_send);
            sendButton.setColorFilter(0xFFFFFFFF);
            sendButton.setBackground(Ui.pressable(Ui.circle(Ui.BRAND), 0x33FFFFFF));
            sendButton.setEnabled(canSend);
            sendButton.setAlpha(canSend ? 1f : 0.45f);
        }
        attachButton.setEnabled(canSend);
        attachButton.setAlpha(canSend ? 1f : 0.4f);
    }

    /** 点了停止、等 pi 收敛：按钮变「停止中…」，避免连点，也让人知道点击生效了 */
    public void setStopping(boolean value) {
        if (stopping == value) return;
        stopping = value;
        updateSubtitle();
        updateSendButton();
    }

    public void setSending(boolean value) {
        sending = value;
        updateSendButton();
    }

    // ---- 发送 ----

    private void send() {
        if (paneId == null || sending) return;
        String text = input.getText().toString().trim();
        List<Uri> images = new ArrayList<>(attachments);
        if (text.isEmpty() && images.isEmpty()) return;

        localText = text;
        localImages = images;
        localPending = true;
        localBaseCount = messages.size();
        localSentAt = System.currentTimeMillis();
        stick = true;
        adapter.notifyDataSetChanged();
        updateEmptyState();
        scrollToBottom();
        updateJumpButton();

        input.setText("");
        attachments.clear();
        renderAttachments();
        listener.onSend(text, images);
    }

    public void onSendFailed(String text, List<Uri> images) {
        localText = null;
        localImages = null;
        localPending = false;
        adapter.notifyDataSetChanged();
        if (input.getText().toString().trim().isEmpty() && text != null && !text.isEmpty()) {
            input.setText(text);
            input.setSelection(input.getText().length());
        }
        if (images != null) {
            for (Uri uri : images) {
                if (attachments.size() < MAX_ATTACH) attachments.add(uri);
            }
        }
        renderAttachments();
        setSending(false);
    }

    public void onSendDone() {
        setSending(false);
    }

    private void hideKeyboard() {
        InputMethodManager manager = (InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
        if (manager != null) manager.hideSoftInputFromWindow(input.getWindowToken(), 0);
        input.clearFocus();
    }

    // ---- 附件 ----

    public void addAttachments(List<Uri> uris) {
        for (Uri uri : uris) {
            if (attachments.size() >= MAX_ATTACH) break;
            attachments.add(uri);
        }
        renderAttachments();
    }

    public void clearAttachments() {
        attachments.clear();
        renderAttachments();
    }

    private void renderAttachments() {
        attachStrip.removeAllViews();
        if (attachments.isEmpty()) {
            attachStrip.setVisibility(View.GONE);
            return;
        }
        attachStrip.setVisibility(View.VISIBLE);
        for (int i = 0; i < attachments.size(); i += 1) {
            final Uri uri = attachments.get(i);
            FrameLayout cell = new FrameLayout(activity);
            ImageView preview = new ImageView(activity);
            preview.setScaleType(ImageView.ScaleType.CENTER_CROP);
            preview.setBackgroundColor(Ui.SURFACE2);
            preview.setClipToOutline(true);
            preview.setBackground(Ui.solid(Ui.SURFACE2, Ui.dpf(activity, 11)));
            ImageLoader.loadUri(activity, uri, preview, Ui.dp(activity, 220));
            cell.addView(preview, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

            TextView remove = Ui.text(activity, "×", 13f, 0xFFFFFFFF, true);
            remove.setGravity(Gravity.CENTER);
            remove.setBackground(Ui.circle(0x99000000));
            FrameLayout.LayoutParams removeParams = new FrameLayout.LayoutParams(
                    Ui.dp(activity, 18), Ui.dp(activity, 18));
            removeParams.gravity = Gravity.END | Gravity.TOP;
            removeParams.topMargin = Ui.dp(activity, 4);
            removeParams.rightMargin = Ui.dp(activity, 4);
            remove.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    attachments.remove(uri);
                    renderAttachments();
                }
            });
            cell.addView(remove, removeParams);

            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                    Ui.dp(activity, 62), Ui.dp(activity, 62));
            params.rightMargin = Ui.dp(activity, 8);
            attachStrip.addView(cell, params);
        }
    }

    // ---- 滚动 ----

    /** 最后一条的下沿是否露出来了。按几何位置判断，而不是「最后一个可见 item 的索引」——
     *  流式输出时最后一条常常比屏幕还高，用索引会把「翻到这条消息中间」误判成「在底部」。 */
    private boolean nearBottom(AbsListView view) {
        if (view.getChildCount() == 0) return true;
        View last = view.getChildAt(view.getChildCount() - 1);
        if (last == null) return true;
        int limit = view.getHeight() - view.getPaddingBottom() + Ui.dp(activity, 24);
        return last.getBottom() <= limit;
    }

    private void updateJumpButton() {
        if (jumpButton == null) return;
        jumpButton.setVisibility(!stick && adapter.getCount() > 0 ? View.VISIBLE : View.GONE);
    }

    /** 内容变过之后补判一次：最后一条缩回去、或者换了条更短的，本来就已经贴底了 */
    private void syncStick() {
        list.post(new Runnable() {
            @Override
            public void run() {
                if (nearBottom(list)) stick = true;
                updateJumpButton();
            }
        });
    }

    private void scrollToBottom() {
        list.post(new Runnable() {
            @Override
            public void run() {
                // 用户正在往上翻：只更新内容，别把他拽回底部
                if (!stick) return;
                if (adapter.getCount() == 0) return;
                final int lastIndex = adapter.getCount() - 1;
                if (list.getLastVisiblePosition() < lastIndex) {
                    // 最后一条还没布局出来：先定位，等它量完高度再滚到它的末尾
                    list.setSelection(lastIndex);
                    list.post(new Runnable() {
                        @Override
                        public void run() {
                            settleAtBottom(lastIndex);
                        }
                    });
                    return;
                }
                settleAtBottom(lastIndex);
            }
        });
    }

    /** 把最后一条的下沿对齐到列表底部。setSelection 对超过一屏的 item 是顶对齐的，
     *  所以定位之后还得按几何高度往下滚；一次 scrollListBy 只走到已布局的边界，
     *  超长的消息要连着滚几趟才到底。 */
    private void settleAtBottom(final int lastIndex) {
        settleAtBottom(lastIndex, 0);
    }

    private void settleAtBottom(final int lastIndex, final int pass) {
        View last = list.getChildAt(list.getChildCount() - 1);
        if (last == null) {
            list.setSelection(lastIndex);
            return;
        }
        int delta = last.getBottom() - (list.getHeight() - list.getPaddingBottom());
        if (delta == 0) {
            stick = true;
            updateJumpButton();
            return;
        }
        if (delta > 0) list.scrollListBy(delta);
        if (pass < 12) {
            list.post(new Runnable() {
                @Override
                public void run() {
                    settleAtBottom(lastIndex, pass + 1);
                }
            });
            return;
        }
        stick = true;
        updateJumpButton();
    }

    // ---- 更多菜单 ----

    private void showMoreMenu() {
        LinearLayout card = Ui.column(activity);
        card.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 14)));
        card.setPadding(Ui.dp(activity, 4), Ui.dp(activity, 4), Ui.dp(activity, 4), Ui.dp(activity, 4));
        // 点完菜单项要主动收起弹层，否则它会一直盖在后面打开的对话框下面
        final PopupWindow[] holder = new PopupWindow[1];
        // 生成中禁止重新加载，只留中止；空闲时反过来，避免出现点了没反应的菜单项
        if (streaming || sending) {
            card.addView(menuItem("中止生成", new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    if (holder[0] != null) holder[0].dismiss();
                    listener.onAbort();
                }
            }));
        } else {
            card.addView(menuItem("重新加载对话", new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    if (holder[0] != null) holder[0].dismiss();
                    listener.onReload();
                }
            }));
        }

        card.addView(menuItem("模型与思考等级", new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                if (holder[0] != null) holder[0].dismiss();
                listener.onModels();
            }
        }));

        final PopupWindow popup = new PopupWindow(card, Ui.dp(activity, 172),
                ViewGroup.LayoutParams.WRAP_CONTENT, true);
        holder[0] = popup;
        popup.setBackgroundDrawable(new ColorDrawable(0x00000000));
        popup.setOutsideTouchable(true);
        popup.setElevation(Ui.dpf(activity, 8));
        popup.showAsDropDown(moreButton, -Ui.dp(activity, 128), Ui.dp(activity, 4));
    }

    private TextView menuItem(String text, View.OnClickListener click) {
        TextView item = Ui.text(activity, text, 14f, Ui.INK, false);
        item.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 11), Ui.dp(activity, 12), Ui.dp(activity, 11));
        item.setBackground(Ui.pressable(Ui.solid(0x00000000, Ui.dpf(activity, 10)), 0x0F000000));
        item.setOnClickListener(click);
        return item;
    }

    // ---- 审批 ----

    public void showUi(Data.UiReq request) {
        uiQueue.add(request);
        showNextUi();
    }

    private void showNextUi() {
        if (uiDialog != null || uiQueue.isEmpty() || activity.isFinishing()) return;
        final Data.UiReq request = uiQueue.poll();

        final Dialog dialog = new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

        FrameLayout wrap = new FrameLayout(activity);
        wrap.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 14), Ui.dp(activity, 14), Ui.dp(activity, 22));

        LinearLayout card = Ui.column(activity);
        card.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 22)));
        card.setPadding(Ui.dp(activity, 20), Ui.dp(activity, 20), Ui.dp(activity, 20), Ui.dp(activity, 16));

        TextView title = Ui.text(activity, request.title, 17f, Ui.INK, true);
        card.addView(title);

        if (!request.message.isEmpty()) {
            TextView message = Ui.text(activity, request.message, 13.5f, Ui.INK2, false);
            message.setLineSpacing(Ui.dpf(activity, 5f), 1f);
            Ui.m(activity, message, 0, 10, 0, 0);
            card.addView(message);
        }

        if ("confirm".equals(request.method)) {
            LinearLayout buttons = Ui.row(activity);
            TextView deny = dialogButton("拒绝", false);
            LinearLayout.LayoutParams denyParams = Ui.lp(0, Ui.dp(activity, 46), 1f);
            denyParams.rightMargin = Ui.dp(activity, 8);
            buttons.addView(deny, denyParams);
            TextView allow = dialogButton("允许", true);
            buttons.addView(allow, Ui.lp(0, Ui.dp(activity, 46), 1f));
            Ui.m(activity, buttons, 0, 18, 0, 0);
            card.addView(buttons);
            deny.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    listener.onUiResponse(request, false, true, null);
                    dialog.dismiss();
                }
            });
            allow.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    listener.onUiResponse(request, true, false, null);
                    dialog.dismiss();
                }
            });
        } else if ("select".equals(request.method)) {
            LinearLayout options = Ui.column(activity);
            for (final String option : request.options) {
                TextView button = dialogButton(option, false);
                button.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                button.setPadding(Ui.dp(activity, 14), 0, Ui.dp(activity, 14), 0);
                button.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 14f);
                Ui.m(activity, button, 0, 8, 0, 0);
                button.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onUiResponse(request, null, false, option);
                        dialog.dismiss();
                    }
                });
                options.addView(button, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(activity, 46)));
            }
            card.addView(options);
            TextView cancel = Ui.text(activity, "取消", 13f, Ui.INK3, false);
            cancel.setGravity(Gravity.CENTER);
            cancel.setPadding(0, Ui.dp(activity, 12), 0, Ui.dp(activity, 4));
            cancel.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    listener.onUiResponse(request, null, true, null);
                    dialog.dismiss();
                }
            });
            card.addView(cancel);
        } else {
            final EditText editor = new EditText(activity);
            editor.setHint(request.placeholder.isEmpty() ? "输入内容" : request.placeholder);
            editor.setText(request.prefill);
            editor.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 14f);
            editor.setTextColor(Ui.INK);
            editor.setHintTextColor(Ui.INK3);
            editor.setBackground(Ui.solid(Ui.SURFACE2, Ui.dpf(activity, 12)));
            editor.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 10), Ui.dp(activity, 12), Ui.dp(activity, 10));
            editor.setMinLines(3);
            editor.setMaxLines(8);
            editor.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            Ui.m(activity, editor, 0, 14, 0, 0);
            card.addView(editor, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            LinearLayout buttons = Ui.row(activity);
            TextView cancel = dialogButton("取消", false);
            LinearLayout.LayoutParams cancelParams = Ui.lp(0, Ui.dp(activity, 46), 1f);
            cancelParams.rightMargin = Ui.dp(activity, 8);
            buttons.addView(cancel, cancelParams);
            TextView submit = dialogButton("提交", true);
            buttons.addView(submit, Ui.lp(0, Ui.dp(activity, 46), 1f));
            Ui.m(activity, buttons, 0, 16, 0, 0);
            card.addView(buttons);
            cancel.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    listener.onUiResponse(request, null, true, null);
                    dialog.dismiss();
                }
            });
            submit.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    listener.onUiResponse(request, null, false, editor.getText().toString());
                    dialog.dismiss();
                }
            });
        }

        wrap.addView(card, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));
        dialog.setContentView(wrap);
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(0x00000000));
            window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            WindowManager.LayoutParams attrs = window.getAttributes();
            attrs.dimAmount = 0.45f;
            window.setAttributes(attrs);
            window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT);
            window.setGravity(Gravity.BOTTOM);
        }
        dialog.setOnDismissListener(new android.content.DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(android.content.DialogInterface dialogInterface) {
                uiDialog = null;
                showNextUi();
            }
        });
        uiDialog = dialog;
        try {
            dialog.show();
        } catch (Exception error) {
            uiDialog = null;
            return;
        }
        if (window != null) {
            window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT);
        }
    }

    private TextView dialogButton(String text, boolean primary) {
        TextView view = Ui.text(activity, text, 15f, primary ? 0xFFFFFFFF : Ui.INK2, primary);
        view.setGravity(Gravity.CENTER);
        if (primary) {
            view.setBackground(Ui.pressable(Ui.solid(Ui.BRAND, Ui.dpf(activity, 13)), 0x33FFFFFF));
        } else {
            view.setBackground(Ui.pressable(Ui.solid(Ui.SURFACE2, Ui.dpf(activity, 13)), 0x18000000));
        }
        view.setClickable(true);
        return view;
    }

    public void dismissDialogs() {
        uiQueue.clear();
        if (uiDialog != null) {
            uiDialog.dismiss();
            uiDialog = null;
        }
    }

    // ---- 列表 ----

    private static class UserHolder {
        LinearLayout bubble;
        TextView body;
        TextView meta;
        LinearLayout images;
        String imageSignature = "";
    }

    private static class AssistantHolder {
        LinearLayout card;
        LinearLayout thinkBox;
        TextView thinkHead;
        TextView thinkBody;
        LinearLayout body;
        String bodySignature = "";
        TextView waiting;
        LinearLayout tools;
        LinearLayout images;
        TextView footer;
        String imageSignature = "";
    }

    private class MessageAdapter extends BaseAdapter {
        @Override
        public int getCount() {
            int count = messages.size();
            if (localText != null || (localImages != null && !localImages.isEmpty())) count += 1;
            if (live != null && (live.hasContent() || streaming)) count += 1;
            return count;
        }

        @Override
        public Object getItem(int position) {
            return position;
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public int getViewTypeCount() {
            return 4;
        }

        @Override
        public int getItemViewType(int position) {
            if (position < messages.size()) {
                String role = messages.get(position).role;
                if ("user".equals(role)) return TYPE_USER;
                if ("note".equals(role)) return TYPE_NOTE;
                return TYPE_ASSISTANT;
            }
            int index = position - messages.size();
            boolean hasLocal = localText != null || (localImages != null && !localImages.isEmpty());
            if (hasLocal && index == 0) return TYPE_USER;
            return TYPE_LIVE;
        }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            int type = getItemViewType(position);

            if (type == TYPE_USER) {
                boolean local = position >= messages.size();
                Data.Msg message;
                List<Uri> uris = null;
                if (local) {
                    message = new Data.Msg();
                    message.role = "user";
                    message.text = localText == null ? "" : localText;
                    message.timestamp = System.currentTimeMillis();
                    uris = localImages;
                } else {
                    message = messages.get(position);
                }
                if (convertView == null) convertView = createUserView();
                bindUserView((UserHolder) convertView.getTag(), message, uris);
                return convertView;
            }

            if (type == TYPE_NOTE) {
                return noteView(messages.get(position));
            }

            if (convertView == null) convertView = createAssistantView();
            AssistantHolder holder = (AssistantHolder) convertView.getTag();
            if (type == TYPE_ASSISTANT) {
                bindAssistant(holder, messages.get(position), null, false);
            } else {
                bindAssistant(holder, null, live, true);
            }
            return convertView;
        }
    }

    private View createUserView() {
        LinearLayout wrap = Ui.column(activity);
        wrap.setGravity(Gravity.END);
        wrap.setPadding(Ui.dp(activity, 54), Ui.dp(activity, 6), 0, Ui.dp(activity, 6));

        UserHolder holder = new UserHolder();
        holder.bubble = Ui.column(activity);
        holder.bubble.setBackground(Ui.solid(Ui.BRAND_SOFT, Ui.dpf(activity, 18)));
        holder.bubble.setPadding(Ui.dp(activity, 13), Ui.dp(activity, 10), Ui.dp(activity, 13), Ui.dp(activity, 10));

        holder.body = Ui.text(activity, "", 15f, Ui.INK, false);
        // 垂直 LinearLayout 的默认子布局宽度是 MATCH_PARENT，这里必须显式收窄，
        // 否则每条用户消息都会被拉成整行，看不出气泡感。
        holder.body.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        holder.body.setMaxWidth(Ui.dp(activity, 268));
        holder.bubble.addView(holder.body);

        holder.images = Ui.row(activity);
        holder.images.setVisibility(View.GONE);
        Ui.m(activity, holder.images, 0, 6, 0, 0);
        holder.bubble.addView(holder.images);

        wrap.addView(holder.bubble, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        holder.meta = Ui.text(activity, "", 10.5f, Ui.INK3, false);
        Ui.m(activity, holder.meta, 0, 4, 3, 0);
        wrap.addView(holder.meta);
        wrap.setTag(holder);
        return wrap;
    }

    private void bindUserView(UserHolder holder, Data.Msg message, List<Uri> localUris) {
        if (message.text == null || message.text.isEmpty()) {
            holder.body.setVisibility(View.GONE);
        } else {
            holder.body.setVisibility(View.VISIBLE);
            holder.body.setText(renderMessage(message));
            holder.body.setOnLongClickListener(copyListener(message, message.text));
            holder.bubble.setOnLongClickListener(copyListener(message, message.text));
        }
        if (localUris != null) {
            bindLocalImages(holder, localUris);
        } else {
            String signature = signatureOf(message.images);
            bindImages(holder.images, holder.imageSignature, message.images, signature);
            holder.imageSignature = signature;
        }
        holder.meta.setText(Data.clock(message.timestamp));
    }

    private void bindLocalImages(UserHolder holder, List<Uri> uris) {
        StringBuilder signature = new StringBuilder("local");
        for (Uri uri : uris) signature.append(uri);
        String sig = signature.toString();
        if (sig.equals(holder.imageSignature)) return;
        holder.imageSignature = sig;
        holder.images.removeAllViews();
        if (uris.isEmpty()) {
            holder.images.setVisibility(View.GONE);
            return;
        }
        holder.images.setVisibility(View.VISIBLE);
        for (final Uri uri : uris) {
            ImageView image = new ImageView(activity);
            image.setScaleType(ImageView.ScaleType.CENTER_CROP);
            image.setBackground(Ui.solid(Ui.SURFACE2, Ui.dpf(activity, 12)));
            image.setClipToOutline(true);
            ImageLoader.loadUri(activity, uri, image, Ui.dp(activity, 460));
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                    Ui.dp(activity, 150), Ui.dp(activity, 112));
            params.rightMargin = Ui.dp(activity, 6);
            holder.images.addView(image, params);
        }
    }

    private void bindImages(LinearLayout row, String previous, List<String> urls, String signature) {
        if (signature.equals(previous)) return;
        row.removeAllViews();
        if (urls == null || urls.isEmpty()) {
            row.setVisibility(View.GONE);
            return;
        }
        row.setVisibility(View.VISIBLE);
        int size = urls.size() == 1 ? 190 : 108;
        for (final String url : urls) {
            ImageView image = new ImageView(activity);
            image.setScaleType(ImageView.ScaleType.CENTER_CROP);
            image.setBackground(Ui.solid(Ui.SURFACE2, Ui.dpf(activity, 12)));
            image.setClipToOutline(true);
            ImageLoader.load(url, image, Ui.dp(activity, 420));
            image.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View view) {
                    listener.onOpenImage(url);
                }
            });
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                    Ui.dp(activity, size), Ui.dp(activity, size == 190 ? 140 : 108));
            params.rightMargin = Ui.dp(activity, 6);
            row.addView(image, params);
        }
    }

    private static String signatureOf(List<String> urls) {
        if (urls == null || urls.isEmpty()) return "";
        StringBuilder out = new StringBuilder();
        for (String url : urls) out.append(url).append('|');
        return out.toString();
    }

    private View noteView(Data.Msg message) {
        LinearLayout wrap = Ui.column(activity);
        wrap.setGravity(Gravity.CENTER);
        wrap.setPadding(Ui.dp(activity, 30), Ui.dp(activity, 6), Ui.dp(activity, 30), Ui.dp(activity, 6));
        TextView note = Ui.text(activity, message.text, 12f, Ui.INK3, false);
        note.setGravity(Gravity.CENTER);
        note.setBackground(Ui.solid(Ui.SURFACE2, Ui.dpf(activity, 10)));
        note.setPadding(Ui.dp(activity, 10), Ui.dp(activity, 5), Ui.dp(activity, 10), Ui.dp(activity, 5));
        wrap.addView(note);
        return wrap;
    }

    private View createAssistantView() {
        AssistantHolder holder = new AssistantHolder();
        LinearLayout wrap = Ui.column(activity);
        wrap.setPadding(0, Ui.dp(activity, 6), Ui.dp(activity, 26), Ui.dp(activity, 6));

        holder.card = Ui.column(activity);
        holder.card.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 17)));
        holder.card.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 12), Ui.dp(activity, 14), Ui.dp(activity, 11));

        holder.thinkBox = Ui.column(activity);
        holder.thinkHead = Ui.text(activity, "思考过程", 11.5f, Ui.INK3, false);
        holder.thinkBody = Ui.text(activity, "", 12.5f, Ui.INK3, false);
        holder.thinkBody.setTypeface(Typeface.MONOSPACE);
        holder.thinkBody.setLineSpacing(Ui.dpf(activity, 3f), 1f);
        holder.thinkBody.setVisibility(View.GONE);
        Ui.m(activity, holder.thinkBody, 0, 4, 0, 6);
        holder.thinkHead.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                // 用父容器找到正文，避免匿名类持有过期引用
                View parent = (View) view.getParent();
                if (!(parent instanceof LinearLayout)) return;
                LinearLayout box = (LinearLayout) parent;
                if (box.getChildCount() < 2) return;
                TextView body = (TextView) box.getChildAt(1);
                boolean show = body.getVisibility() != View.VISIBLE;
                body.setVisibility(show ? View.VISIBLE : View.GONE);
                ((TextView) view).setText(show ? "收起思考" : "思考过程");
            }
        });
        holder.thinkBox.addView(holder.thinkHead);
        holder.thinkBox.addView(holder.thinkBody);
        holder.card.addView(holder.thinkBox);

        // 正文用容器而不是单个 TextView：表格要单独变成一个可横向滚动的视图
        holder.body = Ui.column(activity);
        Ui.m(activity, holder.body, 0, 2, 0, 0);
        holder.card.addView(holder.body);

        holder.waiting = Ui.text(activity, "", 12.5f, Ui.INK3, false);
        holder.waiting.setVisibility(View.GONE);
        holder.card.addView(holder.waiting);

        holder.tools = Ui.row(activity);
        holder.tools.setVisibility(View.GONE);
        Ui.m(activity, holder.tools, 0, 8, 0, 0);
        holder.card.addView(holder.tools);

        holder.images = Ui.row(activity);
        holder.images.setVisibility(View.GONE);
        Ui.m(activity, holder.images, 0, 8, 0, 0);
        holder.card.addView(holder.images);

        holder.footer = Ui.text(activity, "", 10.5f, Ui.INK3, false);
        holder.footer.setVisibility(View.GONE);
        Ui.m(activity, holder.footer, 0, 8, 0, 0);
        holder.card.addView(holder.footer);

        wrap.addView(holder.card, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        wrap.setTag(holder);
        return wrap;
    }

    private void bindAssistant(AssistantHolder holder, Data.Msg message, Data.Live liveData, boolean isLive) {
        String text = isLive ? (liveData == null ? "" : liveData.text) : message.text;
        String thinking = isLive ? (liveData == null ? null : liveData.thinking) : message.thinking;
        List<Data.Tool> tools = isLive
                ? (liveData == null ? new ArrayList<Data.Tool>() : liveData.tools)
                : message.tools;

        if (thinking == null || thinking.isEmpty()) {
            holder.thinkBox.setVisibility(View.GONE);
        } else {
            holder.thinkBox.setVisibility(View.VISIBLE);
            if (!thinking.contentEquals(holder.thinkBody.getText())) holder.thinkBody.setText(thinking);

        }

        boolean hasText = text != null && !text.isEmpty();
        if (hasText) {
            holder.body.setVisibility(View.VISIBLE);
            holder.waiting.setVisibility(View.GONE);
            bindAssistantBody(holder, message, isLive, text);
        } else {
            holder.body.setVisibility(View.GONE);
            holder.bodySignature = "";
            if (isLive) {
                holder.waiting.setVisibility(View.VISIBLE);
                holder.waiting.setText(liveData != null && liveData.thinking != null && !liveData.thinking.isEmpty()
                        ? "正在思考…" : "正在等待模型输出…");
            } else {
                holder.waiting.setVisibility(View.GONE);
            }
        }

        if (tools == null || tools.isEmpty()) {
            holder.tools.setVisibility(View.GONE);
            holder.tools.removeAllViews();
        } else {
            holder.tools.setVisibility(View.VISIBLE);
            holder.tools.removeAllViews();
            for (Data.Tool tool : tools) {
                TextView chip = Ui.text(activity, tool.name, 11f,
                        "error".equals(tool.status) ? Ui.DANGER : Ui.INK2, false);
                chip.setPadding(Ui.dp(activity, 8), Ui.dp(activity, 3), Ui.dp(activity, 8), Ui.dp(activity, 3));
                chip.setBackground(Ui.solid("error".equals(tool.status) ? Ui.DANGER_SOFT : Ui.SURFACE2,
                        Ui.dpf(activity, 7)));
                LinearLayout.LayoutParams params = Ui.lp(ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT);
                params.rightMargin = Ui.dp(activity, 5);
                holder.tools.addView(chip, params);
            }
        }

        if (!isLive) {
            String imageSignature = signatureOf(message.images);
            bindImages(holder.images, holder.imageSignature, message.images, imageSignature);
            holder.imageSignature = imageSignature;
        } else {
            holder.images.setVisibility(View.GONE);
        }

        if (!isLive) {
            List<String> meta = new ArrayList<>();
            if (message.hasUsage) {
                meta.add("↑ " + Data.tokens(message.input) + "  ↓ " + Data.tokens(message.output));
                String money = Data.money(message.cost);
                if (!money.isEmpty()) meta.add(money);
            }
            if (message.timestamp > 0) meta.add(Data.clock(message.timestamp));
            if (meta.isEmpty()) {
                holder.footer.setVisibility(View.GONE);
            } else {
                holder.footer.setVisibility(View.VISIBLE);
                holder.footer.setText(join(meta, "  ·  "));
            }
        } else {
            holder.footer.setVisibility(View.GONE);
        }
    }

    private CharSequence renderMessage(Data.Msg message) {
        if (message.rendered == null || !message.text.equals(message.renderedFrom)) {
            message.rendered = Markdown.render(activity, message.text, 15f, Ui.INK, true,
                    new Markdown.LinkHandler() {
                        @Override
                        public void open(String url) {
                            listener.onOpenLink(url);
                        }
                    });
            message.renderedFrom = message.text;
        }
        return message.rendered;
    }

    /**
     * 助手正文：切成文本块与表格块。
     *
     * 内容没变就整块跳过重建——ListView 滚动会反复 bind 同一个 holder，
     * 每次都 removeAllViews 再建一遍会明显掉帧。
     */
    private void bindAssistantBody(AssistantHolder holder, Data.Msg message, boolean isLive, String text) {
        String signature = text.length() + ":" + text.hashCode() + (isLive ? ":live" : ":done");
        if (!signature.equals(holder.bodySignature)) {
            holder.bodySignature = signature;
            int maxWidth = activity.getResources().getDisplayMetrics().widthPixels - Ui.dp(activity, 54);
            // 生成中补一个光标，替代原来只有单 TextView 才能做的收尾标记
            String source = isLive ? text + " ▍" : text;
            Markdown.renderBody(activity, holder.body, source, 15f, Ui.INK,
                    new Markdown.LinkHandler() {
                        @Override
                        public void open(String url) {
                            listener.onOpenLink(url);
                        }
                    }, Math.max(maxWidth, Ui.dp(activity, 180)));
        }
        View.OnLongClickListener press = copyListener(isLive ? null : message, text);
        holder.body.setOnLongClickListener(press);
        for (int i = 0; i < holder.body.getChildCount(); i += 1) {
            holder.body.getChildAt(i).setOnLongClickListener(press);
        }
        // 正文只有几个字时命中面积太小，整张卡片一起接管长按
        holder.card.setOnLongClickListener(press);
    }

    private View.OnLongClickListener copyListener(final Data.Msg message, final String text) {
        return new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View view) {
                if (text == null || text.isEmpty()) return false;
                boolean canFork = message != null && !"note".equals(message.role);
                if (!canFork) {
                    copy(text);
                    return true;
                }
                new AlertDialog.Builder(activity)
                        .setTitle("这条消息")
                        .setItems(new String[]{"复制", "从这里分叉出新会话"}, (dialog, which) -> {
                            if (which == 0) copy(text);
                            else listener.onFork(message);
                        })
                        .setNegativeButton("取消", null)
                        .show();
                return true;
            }
        };
    }

    private void copy(String text) {
        ClipboardManager manager = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
        if (manager != null) {
            manager.setPrimaryClip(ClipData.newPlainText("Pi Studio", text));
            Ui.toast(activity, "已复制这条消息");
        }
    }

    private static String join(List<String> parts, String separator) {
        StringBuilder out = new StringBuilder();
        for (String part : parts) {
            if (part == null || part.isEmpty()) continue;
            if (out.length() > 0) out.append(separator);
            out.append(part);
        }
        return out.toString();
    }
}
