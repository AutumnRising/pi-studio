package dev.pistudio.remote;

import android.app.Activity;
import android.content.Context;
import android.graphics.Typeface;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 主页：打开中的对话、历史会话、我的。 */
public class HomeScreen {
    public interface Listener {
        void onOpenPane(String paneId);

        void onOpenSession(Data.Session session);

        void onNewChat();

        void onRefresh();

        void onRepair();

        void onDisconnect();

        void onCert();

        /** 「我的 → 关于 → 检查更新」：去电脑端问有没有新的安装包 */
        void onCheckUpdate();

        /** 长按历史会话：改名 / 删除 */
        void onSessionMenu(Data.Session session);

        /** 长按「打开的对话」：改名 / 关闭窗口 / 删除会话 */
        void onPaneMenu(Data.Pane pane);

        /** 「我的 → 用量」 */
        void onUsage();

        /** 「我的 → 技能与插件」 */
        void onCapabilities();

        /** 「我的 → 设置」 */
        void onSettings();

        /** 「我的 → 文件」：翻项目目录、看改文件 */
        void onFiles();

        /** 「我的 → 终端」：在电脑上敲命令 */
        void onTerminal();
    }

    private static final int TAB_PANES = 0;
    private static final int TAB_HISTORY = 1;
    private static final int TAB_ME = 2;

    private final Activity activity;
    private final Listener listener;
    private boolean certPinned;
    private final LinearLayout root;
    private final FrameLayout content;
    private final TextView subtitle;
    private final View statusDot;
    private final ImageView refreshButton;
    private final LinearLayout tabBar;
    private final List<Tab> tabs = new ArrayList<>();

    private final ScrollView panesPage;
    private final LinearLayout panesList;
    private final LinearLayout historyPage;
    private final LinearLayout historyList;
    private final EditText searchInput;

    private List<Data.Pane> panes = new ArrayList<>();
    private List<Data.Session> sessions = new ArrayList<>();
    private List<Data.Project> projects = new ArrayList<>();
    private String query = "";
    private String paneSignature = "";
    private String historySignature = "";
    private int tab = TAB_PANES;
    private boolean connected;
    private String deviceName = "";
    private String host = "";
    /** 电脑端授予这台手机的权限：没开的入口在「我的」页里置灰，点了只提示，不进去 */
    private boolean permManage = true;
    private boolean permFiles;
    private boolean permTerminal;

    public HomeScreen(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;

        root = Ui.column(activity);
        root.setBackgroundColor(Ui.BG);

        // ---- 顶栏 ----
        LinearLayout header = Ui.row(activity);
        header.setPadding(Ui.dp(activity, 20), Ui.dp(activity, 12), Ui.dp(activity, 10), Ui.dp(activity, 6));

        LinearLayout titles = Ui.column(activity);
        LinearLayout titleRow = Ui.row(activity);
        TextView title = Ui.text(activity, "Pi Studio", 23f, Ui.INK, true);
        title.setLetterSpacing(-0.01f);
        titleRow.addView(title);
        statusDot = new View(activity);
        statusDot.setBackground(Ui.circle(Ui.INK3));
        LinearLayout.LayoutParams dotParams = Ui.lp(Ui.dp(activity, 7), Ui.dp(activity, 7));
        dotParams.leftMargin = Ui.dp(activity, 8);
        titleRow.addView(statusDot, dotParams);
        titles.addView(titleRow);

        subtitle = Ui.text(activity, "正在连接…", 12f, Ui.INK3, false);
        Ui.m(activity, subtitle, 1, 4, 0, 0);
        titles.addView(subtitle);
        header.addView(titles, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        refreshButton = Ui.iconButton(activity, R.drawable.ic_refresh, Ui.INK2,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onRefresh();
                        Ui.toast(activity, "正在刷新…");
                    }
                });
        header.addView(refreshButton);
        root.addView(header, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // ---- 内容 ----
        content = new FrameLayout(activity);
        root.addView(content, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        panesPage = new ScrollView(activity);
        panesPage.setFillViewport(true);
        panesList = Ui.column(activity);
        panesList.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 4), Ui.dp(activity, 16), Ui.dp(activity, 24));
        panesPage.addView(panesList, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

        historyPage = Ui.column(activity);
        historyPage.setBackgroundColor(Ui.BG);

        LinearLayout searchWrap = Ui.row(activity);
        searchWrap.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 13)));
        searchWrap.setPadding(Ui.dp(activity, 12), 0, Ui.dp(activity, 12), 0);
        searchWrap.setLayoutParams(new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(activity, 44)));
        ImageView searchIcon = Ui.icon(activity, R.drawable.ic_search, 18, Ui.INK3);
        searchWrap.addView(searchIcon);
        searchInput = new EditText(activity);
        searchInput.setHint("搜索会话或项目");
        searchInput.setHintTextColor(Ui.INK3);
        searchInput.setTextColor(Ui.INK);
        searchInput.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 14f);
        searchInput.setSingleLine(true);
        searchInput.setBackground(null);
        searchInput.setPadding(Ui.dp(activity, 8), 0, 0, 0);
        searchInput.setInputType(InputType.TYPE_CLASS_TEXT);
        searchInput.setGravity(Gravity.CENTER_VERTICAL);
        searchInput.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH);
        searchWrap.addView(searchInput, Ui.lp(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
        searchInput.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable s) {
                query = s.toString().trim().toLowerCase();
                renderHistory(true);
            }
        });
        LinearLayout searchHolder = Ui.column(activity);
        searchHolder.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 4), Ui.dp(activity, 16), Ui.dp(activity, 10));
        searchHolder.addView(searchWrap);
        historyPage.addView(searchHolder);

        ScrollView historyScroll = new ScrollView(activity);
        historyList = Ui.column(activity);
        historyList.setPadding(Ui.dp(activity, 16), 0, Ui.dp(activity, 16), Ui.dp(activity, 24));
        historyScroll.addView(historyList, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));
        historyPage.addView(historyScroll, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // ---- 底部导航 ----
        tabBar = Ui.row(activity);
        tabBar.setBackgroundColor(Ui.SURFACE);
        tabBar.setPadding(Ui.dp(activity, 8), 0, Ui.dp(activity, 8), Ui.dp(activity, 2));
        addTab("对话", R.drawable.ic_chat, TAB_PANES);
        addTab("历史", R.drawable.ic_clock, TAB_HISTORY);
        addTab("我的", R.drawable.ic_user, TAB_ME);

        LinearLayout shell = Ui.column(activity);
        shell.addView(tabBar, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(activity, 58)));

        root.addView(Ui.line(activity));
        root.addView(shell, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        selectTab(TAB_PANES);
    }

    public View view() {
        return root;
    }

    private void addTab(String label, int iconRes, final int index) {
        LinearLayout item = Ui.column(activity);
        item.setGravity(Gravity.CENTER);
        item.setPadding(0, Ui.dp(activity, 8), 0, Ui.dp(activity, 4));
        ImageView icon = Ui.icon(activity, iconRes, 23, Ui.INK3);
        item.addView(icon);
        TextView text = Ui.text(activity, label, 10.5f, Ui.INK3, false);
        Ui.m(activity, text, 0, 4, 0, 0);
        item.addView(text);
        item.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                selectTab(index);
            }
        });
        tabs.add(new Tab(item, icon, text));
        tabBar.addView(item, Ui.lp(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
    }

    public void selectTab(int index) {
        tab = index;
        for (int i = 0; i < tabs.size(); i += 1) {
            Tab item = tabs.get(i);
            boolean active = i == index;
            item.icon.setColorFilter(active ? Ui.BRAND : Ui.INK3);
            item.label.setTextColor(active ? Ui.BRAND : Ui.INK3);
            item.label.setTypeface(Typeface.DEFAULT, active ? Typeface.BOLD : Typeface.NORMAL);
        }
        content.removeAllViews();
        if (index == TAB_HISTORY) {
            content.addView(historyPage, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            renderHistory(true);
        } else if (index == TAB_ME) {
            content.addView(buildMePage(), new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        } else {
            content.addView(panesPage, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            renderPanes(true);
        }
    }

    public int currentTab() {
        return tab;
    }

    // ---- 数据入口 ----

    public void setDevice(String name, String hostLabel) {
        deviceName = name == null ? "" : name;
        host = hostLabel == null ? "" : hostLabel;
        updateHeader();
    }

    public void setCertPinned(boolean value) {
        certPinned = value;
    }

    /** 权限随每轮 /api/state 下发；变了才重画「我的」页，避免闪烁 */
    public void setPermissions(boolean manage, boolean files, boolean terminal) {
        if (permManage == manage && permFiles == files && permTerminal == terminal) return;
        permManage = manage;
        permFiles = files;
        permTerminal = terminal;
        if (tab == TAB_ME) selectTab(TAB_ME);
    }

    public void setConnected(boolean value) {
        connected = value;
        updateHeader();
    }

    public void setPanes(List<Data.Pane> value) {
        panes = value == null ? new ArrayList<Data.Pane>() : value;
        String signature = signatureOfPanes();
        if (!signature.equals(paneSignature)) {
            paneSignature = signature;
            renderPanes(false);
        }
        if (tab == TAB_ME) renderMeNumbers();
    }

    public void setLibrary(List<Data.Project> projectList, List<Data.Session> sessionList) {
        projects = projectList == null ? new ArrayList<Data.Project>() : projectList;
        sessions = sessionList == null ? new ArrayList<Data.Session>() : sessionList;
        StringBuilder signature = new StringBuilder("p").append(projects.size()).append("s").append(sessions.size());
        for (Data.Session session : sessions) {
            signature.append(session.id).append(':').append(session.updatedAt).append(':')
                    .append(session.title).append(';');
        }
        if (!signature.toString().equals(historySignature)) {
            historySignature = signature.toString();
            if (tab == TAB_HISTORY) renderHistory(false);
        }
        if (tab == TAB_ME) renderMeNumbers();
    }

    private void updateHeader() {
        String text;
        if (!deviceName.isEmpty()) {
            text = deviceName + (connected ? " · 已连接" : " · 连接中断");
        } else {
            text = connected ? "已连接" : "未连接";
        }
        if (!host.isEmpty()) text += "  " + host;
        subtitle.setText(text);
        statusDot.setBackground(Ui.circle(connected ? Ui.OK : Ui.DANGER));
    }

    private String signatureOfPanes() {
        StringBuilder out = new StringBuilder();
        for (Data.Pane pane : panes) {
            out.append(pane.id).append('|').append(pane.title).append('|')
                    .append(pane.status).append('|').append(pane.streaming).append('|')
                    .append(pane.projectName).append('|').append(pane.model).append(';');
        }
        return out.toString();
    }

    // ---- 打开中的对话 ----

    private void renderPanes(boolean force) {
        if (tab != TAB_PANES && !force) {
            // 其它页签下只记录签名，等切回来再画
            return;
        }
        panesList.removeAllViews();

        LinearLayout heading = Ui.row(activity);
        TextView title = Ui.text(activity, "打开的对话", 13f, Ui.INK2, true);
        heading.addView(title, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView count = Ui.text(activity, panes.isEmpty() ? "" : "· " + panes.size(),
                12f, Ui.INK3, false);
        heading.addView(count);
        Ui.m(activity, count, 6, 0, 0, 0);
        Ui.m(activity, heading, 4, 10, 4, 10);
        panesList.addView(heading);

        if (panes.isEmpty()) {
            LinearLayout empty = Ui.column(activity);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(Ui.dp(activity, 24), Ui.dp(activity, 34), Ui.dp(activity, 24), Ui.dp(activity, 34));
            empty.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 18)));
            ImageView icon = Ui.icon(activity, R.drawable.ic_chat, 30, Ui.SURFACE3);
            icon.setColorFilter(Ui.LINE);
            empty.addView(icon);
            TextView line1 = Ui.text(activity, "还没有打开的对话", 15f, Ui.INK, true);
            Ui.m(activity, line1, 0, 14, 0, 0);
            empty.addView(line1);
            TextView line2 = Ui.text(activity, "新建一个，或到「历史」里打开之前的会话。", 12.5f, Ui.INK3, false);
            line2.setGravity(Gravity.CENTER);
            Ui.m(activity, line2, 0, 6, 0, 0);
            empty.addView(line2);
            panesList.addView(empty, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } else {
            TextView hint = Ui.text(activity, "长按对话可以改名、关闭窗口或删除会话", 11.5f, Ui.INK3, false);
            Ui.m(activity, hint, 4, 0, 4, 8);
            panesList.addView(hint);
            for (final Data.Pane pane : panes) {
                panesList.addView(paneCard(pane));
            }
        }

        TextView newButton = Ui.text(activity, "＋  新建对话", 15f, 0xFFFFFFFF, true);
        newButton.setGravity(Gravity.CENTER);
        newButton.setBackground(Ui.pressable(Ui.solid(Ui.BRAND, Ui.dpf(activity, 15)), 0x33FFFFFF));
        newButton.setClickable(true);
        newButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                listener.onNewChat();
            }
        });
        Ui.m(activity, newButton, 0, 14, 0, 0);
        panesList.addView(newButton, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(activity, 50)));

        TextView hint = Ui.text(activity, "对话在手机上打开后，电脑端会同步出现同一个会话。",
                11.5f, Ui.INK3, false);
        hint.setGravity(Gravity.CENTER);
        Ui.m(activity, hint, 0, 12, 0, 0);
        panesList.addView(hint);
    }

    private View paneCard(final Data.Pane pane) {
        LinearLayout card = Ui.row(activity);
        card.setBackground(Ui.pressable(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 17)), 0x0F000000));
        card.setPadding(Ui.dp(activity, 15), Ui.dp(activity, 14), Ui.dp(activity, 12), Ui.dp(activity, 14));
        card.setClickable(true);
        card.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                listener.onOpenPane(pane.id);
            }
        });
        card.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View view) {
                listener.onPaneMenu(pane);
                return true;
            }
        });

        View dot = new View(activity);
        int color = "error".equals(pane.status) ? Ui.DANGER : pane.streaming ? Ui.WARN : Ui.OK;
        dot.setBackground(Ui.circle(color));
        LinearLayout.LayoutParams dotParams = Ui.lp(Ui.dp(activity, 8), Ui.dp(activity, 8));
        dotParams.rightMargin = Ui.dp(activity, 12);
        card.addView(dot, dotParams);

        LinearLayout texts = Ui.column(activity);
        TextView title = Ui.text(activity, pane.title, 15f, Ui.INK, false);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setMaxLines(2);
        texts.addView(title);

        List<String> meta = new ArrayList<>();
        if (!pane.projectName.isEmpty()) meta.add(pane.projectName);
        if (pane.model != null && !pane.model.isEmpty()) meta.add(pane.model);
        if (pane.streaming) meta.add("正在生成");
        if ("error".equals(pane.status)) meta.add("出错了");
        String line = join(meta, " · ");
        if (!line.isEmpty()) {
            TextView sub = Ui.text(activity, line, 12f, pane.streaming ? Ui.WARN : Ui.INK3, false);
            Ui.m(activity, sub, 0, 5, 0, 0);
            texts.addView(sub);
        }
        card.addView(texts, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        ImageView arrow = Ui.icon(activity, R.drawable.ic_arrow_right, 16, Ui.SURFACE3);
        arrow.setColorFilter(Ui.LINE);
        card.addView(arrow);

        Ui.m(activity, card, 0, 0, 0, 10);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.bottomMargin = Ui.dp(activity, 10);
        card.setLayoutParams(params);
        return card;
    }

    // ---- 历史 ----

    private void renderHistory(boolean force) {
        if (historyList == null) return;
        historyList.removeAllViews();

        if (sessions.isEmpty()) {
            historyList.addView(emptyBlock("还没有历史会话",
                    "在电脑上随便聊一次，或者点「对话」里的新建，这里就会出现记录。"),
                    Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            return;
        }

        Map<String, List<Data.Session>> grouped = new LinkedHashMap<>();
        List<Data.Session> filtered = new ArrayList<>();
        for (Data.Session session : sessions) {
            if (!query.isEmpty()) {
                String haystack = (session.title + " " + session.preview + " " + session.cwd).toLowerCase();
                if (!haystack.contains(query)) continue;
            }
            filtered.add(session);
        }
        if (filtered.isEmpty()) {
            historyList.addView(emptyBlock("没有匹配的会话", "换个关键词试试。"),
                    Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            return;
        }
        int limit = 0;
        for (Data.Session session : filtered) {
            if (limit >= 80) break;
            String key = session.cwd == null || session.cwd.isEmpty() ? "" : session.cwd;
            List<Data.Session> bucket = grouped.get(key);
            if (bucket == null) {
                bucket = new ArrayList<>();
                grouped.put(key, bucket);
            }
            bucket.add(session);
            limit += 1;
        }

        for (Map.Entry<String, List<Data.Session>> entry : grouped.entrySet()) {
            String cwd = entry.getKey();
            List<Data.Session> bucket = entry.getValue();

            LinearLayout head = Ui.row(activity);
            TextView name = Ui.text(activity, projectNameOf(cwd), 12f, Ui.INK2, true);
            head.addView(name, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            TextView count = Ui.text(activity, "· " + bucket.size(), 11.5f, Ui.INK3, false);
            head.addView(count);
            Ui.m(activity, count, 6, 0, 0, 0);
            Ui.m(activity, head, 4, 16, 4, 8);
            historyList.addView(head);

            LinearLayout card = Ui.column(activity);
            card.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 16)));
            card.setClipToOutline(true);
            for (int i = 0; i < bucket.size(); i += 1) {
                final Data.Session session = bucket.get(i);
                card.addView(sessionRow(session));
                if (i < bucket.size() - 1) {
                    View divider = Ui.line(activity);
                    Ui.m(activity, divider, 15, 0, 15, 0);
                    card.addView(divider);
                }
            }
            Ui.m(activity, card, 0, 0, 0, 6);
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            params.bottomMargin = Ui.dp(activity, 6);
            card.setLayoutParams(params);
            historyList.addView(card);
        }

        if (filtered.size() > limit) {
            TextView more = Ui.text(activity, "只显示最近 " + limit + " 条，用搜索找更早的会话",
                    11.5f, Ui.INK3, false);
            more.setGravity(Gravity.CENTER);
            Ui.m(activity, more, 0, 14, 0, 0);
            historyList.addView(more);
        }
    }

    private View sessionRow(final Data.Session session) {
        LinearLayout row = Ui.row(activity);
        row.setPadding(Ui.dp(activity, 15), Ui.dp(activity, 13), Ui.dp(activity, 15), Ui.dp(activity, 13));
        row.setClickable(true);
        row.setBackground(Ui.pressable(Ui.solid(0x00000000, 0), 0x0A000000));
        row.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                listener.onOpenSession(session);
            }
        });
        row.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View view) {
                listener.onSessionMenu(session);
                return true;
            }
        });

        LinearLayout texts = Ui.column(activity);
        TextView title = Ui.text(activity, session.title, 14.5f, Ui.INK, false);
        title.setMaxLines(1);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        texts.addView(title);

        String preview = session.preview == null ? "" : session.preview;
        if (!preview.isEmpty()) {
            TextView line = Ui.text(activity, preview, 12f, Ui.INK3, false);
            line.setMaxLines(1);
            line.setEllipsize(android.text.TextUtils.TruncateAt.END);
            Ui.m(activity, line, 0, 4, 0, 0);
            texts.addView(line);
        }
        row.addView(texts, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView time = Ui.text(activity, Data.relTime(session.updatedAt), 11f, Ui.INK3, false);
        time.setGravity(Gravity.END);
        LinearLayout.LayoutParams timeParams = Ui.lp(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        timeParams.leftMargin = Ui.dp(activity, 10);
        row.addView(time, timeParams);
        return row;
    }

    private String projectNameOf(String cwd) {
        for (Data.Project project : projects) {
            if (project.path != null && project.path.equals(cwd)) {
                return project.name.isEmpty() ? Data.baseName(cwd) : project.name;
            }
        }
        String name = Data.baseName(cwd);
        return name.isEmpty() ? "会话" : name;
    }

    // ---- 我的 ----

    private TextView mePaneCount;
    private TextView meSessionCount;

    private View buildMePage() {
        ScrollView scroll = new ScrollView(activity);
        LinearLayout body = Ui.column(activity);
        body.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 6), Ui.dp(activity, 16), Ui.dp(activity, 24));

        LinearLayout device = Ui.column(activity);
        device.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 17)));
        device.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 16), Ui.dp(activity, 16), Ui.dp(activity, 16));

        LinearLayout deviceHead = Ui.row(activity);
        deviceHead.addView(Ui.badge(activity, "π", 18f, Ui.BRAND, Ui.BRAND_SOFT, 14f, 44));

        LinearLayout deviceTexts = Ui.column(activity);
        TextView name = Ui.text(activity, deviceName.isEmpty() ? "这台手机" : deviceName, 15f, Ui.INK, true);
        deviceTexts.addView(name);
        TextView address = Ui.text(activity, host.isEmpty() ? "未连接" : host, 12f, Ui.INK3, false);
        address.setMaxLines(1);
        address.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        Ui.m(activity, address, 0, 4, 0, 0);
        deviceTexts.addView(address);
        LinearLayout.LayoutParams textParams = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        textParams.leftMargin = Ui.dp(activity, 12);
        deviceHead.addView(deviceTexts, textParams);

        TextView state = Ui.text(activity, connected ? "已连接" : "离线", 11.5f,
                connected ? Ui.OK : Ui.DANGER, true);
        state.setBackground(Ui.solid(connected ? Ui.OK_SOFT : Ui.DANGER_SOFT, Ui.dpf(activity, 9)));
        state.setPadding(Ui.dp(activity, 8), Ui.dp(activity, 4), Ui.dp(activity, 8), Ui.dp(activity, 4));
        deviceHead.addView(state);
        device.addView(deviceHead);

        LinearLayout numbers = Ui.row(activity);
        numbers.setPadding(0, Ui.dp(activity, 16), 0, 0);
        mePaneCount = numberCell(numbers, "打开中", "0");
        meSessionCount = numberCell(numbers, "历史会话", "0");
        device.addView(numbers);
        body.addView(device);
        renderMeNumbers();

        body.addView(sectionTitle("连接"));
        LinearLayout actions = Ui.column(activity);
        actions.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 17)));
        actions.addView(actionRow("重新配对这台手机", "换新地址或换设备时用", R.drawable.ic_link,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onRepair();
                    }
                }));
        actions.addView(Ui.line(activity));
        actions.addView(actionRow("断开并清除配对", "清除后需要重新输入配对码", R.drawable.ic_close,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onDisconnect();
                    }
                }));
        actions.addView(Ui.line(activity));
        actions.addView(actionRow("服务器证书", certPinned ? "已固定信任这一张" : "系统校验",
                R.drawable.ic_check, new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onCert();
                    }
                }));
        body.addView(actions);

        body.addView(sectionTitle("管理"));
        LinearLayout manage = Ui.column(activity);
        manage.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 17)));
        manage.addView(infoRow("手机权限", permissionSummary()));
        manage.addView(Ui.line(activity));
        manage.addView(permManage
                ? actionRow("技能 / 插件 / MCP", "查看并逐项开关电脑上的能力", R.drawable.ic_check,
                        new View.OnClickListener() {
                            @Override
                            public void onClick(View view) {
                                listener.onCapabilities();
                            }
                        })
                : lockedRow("技能 / 插件 / MCP", "需要电脑端打开「管理」权限", R.drawable.ic_check));
        manage.addView(Ui.line(activity));
        manage.addView(permFiles
                ? actionRow("文件", "翻项目目录、看改文件、上传下载", R.drawable.ic_folder,
                        new View.OnClickListener() {
                            @Override
                            public void onClick(View view) {
                                listener.onFiles();
                            }
                        })
                : lockedRow("文件", "需要电脑端打开「文件」权限", R.drawable.ic_folder));
        manage.addView(Ui.line(activity));
        manage.addView(permTerminal
                ? actionRow("终端", "在电脑上敲命令、看实时输出", R.drawable.ic_terminal,
                        new View.OnClickListener() {
                            @Override
                            public void onClick(View view) {
                                listener.onTerminal();
                            }
                        })
                : lockedRow("终端", "需要电脑端打开「终端」权限", R.drawable.ic_terminal));
        manage.addView(Ui.line(activity));
        manage.addView(actionRow("用量", "最近 7 天的 token 与花费", R.drawable.ic_refresh,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onUsage();
                    }
                }));
        manage.addView(Ui.line(activity));
        manage.addView(permManage
                ? actionRow("设置", "主题、发送键、思考与工具显示", R.drawable.ic_more,
                        new View.OnClickListener() {
                            @Override
                            public void onClick(View view) {
                                listener.onSettings();
                            }
                        })
                : lockedRow("设置", "需要电脑端打开「管理」权限", R.drawable.ic_more));
        body.addView(manage);

        body.addView(sectionTitle("关于"));
        LinearLayout about = Ui.column(activity);
        about.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 17)));
        about.addView(infoRow("版本", Api.APP_VERSION));
        about.addView(Ui.line(activity));
        about.addView(actionRow("检查更新", "看看电脑上有没有新的手机安装包", R.drawable.ic_refresh,
                new View.OnClickListener() {
                    @Override
                    public void onClick(View view) {
                        listener.onCheckUpdate();
                    }
                }));
        about.addView(Ui.line(activity));
        about.addView(infoRow("运行方式", "pi 在电脑上运行"));
        about.addView(Ui.line(activity));
        about.addView(infoRow("数据", "只在你与电脑之间传输"));
        body.addView(about);

        TextView footer = Ui.text(activity, "Pi Studio · 手机端", 11f, Ui.INK3, false);
        footer.setGravity(Gravity.CENTER);
        Ui.m(activity, footer, 0, 22, 0, 0);
        body.addView(footer);

        scroll.addView(body, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));
        return scroll;
    }

    private void renderMeNumbers() {
        if (mePaneCount == null) return;
        mePaneCount.setText(String.valueOf(panes.size()));
        meSessionCount.setText(String.valueOf(sessions.size()));
    }

    private TextView numberCell(LinearLayout parent, String label, String value) {
        LinearLayout cell = Ui.column(activity);
        cell.setGravity(Gravity.CENTER);
        TextView number = Ui.text(activity, value, 19f, Ui.INK, true);
        cell.addView(number);
        TextView caption = Ui.text(activity, label, 11f, Ui.INK3, false);
        Ui.m(activity, caption, 0, 4, 0, 0);
        cell.addView(caption);
        parent.addView(cell, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        return number;
    }

    private TextView sectionTitle(String text) {
        TextView view = Ui.text(activity, text, 12f, Ui.INK2, true);
        Ui.m(activity, view, 6, 22, 0, 8);
        return view;
    }

    /** 「管理 · 文件 · 终端」这样的权限摘要；一项没开也要说清楚，免得用户以为是版本问题 */
    private String permissionSummary() {
        List<String> parts = new ArrayList<>();
        if (permManage) parts.add("管理");
        if (permFiles) parts.add("文件");
        if (permTerminal) parts.add("终端");
        if (parts.isEmpty()) return "仅对话";
        return join(parts, " · ");
    }

    private View lockedRow(String title, String subtitle, int iconRes) {
        LinearLayout row = Ui.row(activity);
        row.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 14), Ui.dp(activity, 16), Ui.dp(activity, 14));
        row.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                Ui.toast(activity, "在电脑上打开：设置 → 手机接入 → 手机权限");
            }
        });
        row.setClickable(true);
        row.setBackground(Ui.pressable(Ui.solid(0x00000000, 0), 0x0A000000));
        ImageView icon = Ui.icon(activity, iconRes, 19, Ui.INK3);
        row.addView(icon);

        LinearLayout texts = Ui.column(activity);
        TextView name = Ui.text(activity, title, 14f, Ui.INK3, false);
        texts.addView(name);
        TextView sub = Ui.text(activity, subtitle, 11.5f, Ui.INK3, false);
        Ui.m(activity, sub, 0, 3, 0, 0);
        texts.addView(sub);
        LinearLayout.LayoutParams params = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        params.leftMargin = Ui.dp(activity, 12);
        row.addView(texts, params);

        TextView badge = Ui.text(activity, "未授权", 10.5f, Ui.INK3, true);
        badge.setBackground(Ui.solid(Ui.SURFACE2, Ui.dpf(activity, 8)));
        badge.setPadding(Ui.dp(activity, 7), Ui.dp(activity, 3), Ui.dp(activity, 7), Ui.dp(activity, 3));
        row.addView(badge);
        return row;
    }

    private View actionRow(String title, String subtitle, int iconRes, View.OnClickListener click) {
        LinearLayout row = Ui.row(activity);
        row.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 14), Ui.dp(activity, 16), Ui.dp(activity, 14));
        row.setBackground(Ui.pressable(Ui.solid(0x00000000, 0), 0x0A000000));
        row.setOnClickListener(click);
        row.setClickable(true);
        ImageView icon = Ui.icon(activity, iconRes, 19, Ui.INK2);
        row.addView(icon);

        LinearLayout texts = Ui.column(activity);
        TextView name = Ui.text(activity, title, 14f, Ui.INK, false);
        texts.addView(name);
        TextView sub = Ui.text(activity, subtitle, 11.5f, Ui.INK3, false);
        Ui.m(activity, sub, 0, 3, 0, 0);
        texts.addView(sub);
        LinearLayout.LayoutParams params = Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        params.leftMargin = Ui.dp(activity, 12);
        row.addView(texts, params);

        ImageView arrow = Ui.icon(activity, R.drawable.ic_arrow_right, 15, Ui.LINE);
        row.addView(arrow);
        return row;
    }

    private View infoRow(String label, String value) {
        LinearLayout row = Ui.row(activity);
        row.setPadding(Ui.dp(activity, 16), Ui.dp(activity, 14), Ui.dp(activity, 16), Ui.dp(activity, 14));
        TextView name = Ui.text(activity, label, 14f, Ui.INK, false);
        row.addView(name, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView text = Ui.text(activity, value, 12.5f, Ui.INK3, false);
        row.addView(text);
        return row;
    }

    private View emptyBlock(String title, String message) {
        LinearLayout block = Ui.column(activity);
        block.setGravity(Gravity.CENTER);
        block.setPadding(Ui.dp(activity, 24), Ui.dp(activity, 40), Ui.dp(activity, 24), Ui.dp(activity, 40));
        block.setBackground(Ui.solid(Ui.SURFACE, Ui.dpf(activity, 17)));
        TextView line1 = Ui.text(activity, title, 15f, Ui.INK, true);
        block.addView(line1);
        TextView line2 = Ui.text(activity, message, 12.5f, Ui.INK3, false);
        line2.setGravity(Gravity.CENTER);
        Ui.m(activity, line2, 0, 8, 0, 0);
        block.addView(line2);
        return block;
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

    private static class Tab {
        final View item;
        final ImageView icon;
        final TextView label;

        Tab(View item, ImageView icon, TextView label) {
            this.item = item;
            this.icon = icon;
            this.label = label;
        }
    }
}
