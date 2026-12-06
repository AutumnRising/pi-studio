package dev.pistudio.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 原生手机端的宿主：连接页 / 主页 / 对话页三屏切换，
 * 加上与电脑端的实时事件流（SSE）与轮询兜底。
 */
public class MainActivity extends Activity {
    private static final int REQ_QR = 1001;
    private static final int REQ_IMAGES = 1002;
    /** 文件面上传：系统文件选择器 */
    static final int REQUEST_UPLOAD = 1003;
    private static final Pattern CODE_IN_URL = Pattern.compile("[#?&]p=(\\d{6,8})");
    private static final Pattern ANY_URL = Pattern.compile("(https?://\\S+)", Pattern.CASE_INSENSITIVE);

    private FrameLayout root;
    private Api api;
    private ConnectScreen connect;
    private HomeScreen home;
    private ChatScreen chat;
    private Files files;
    private Terminal terminal;
    private DirPicker dirs;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<Data.Pane> panes = new ArrayList<>();
    private List<Data.Project> libraryProjects = new ArrayList<>();

    private boolean connected;
    private boolean syncing;
    /** 电脑授予的管理权限；关掉时「新建对话 / 绑定文件夹」等入口只提示不执行 */
    private boolean manageAllowed = true;
    private boolean libraryLoading;
    private volatile boolean polling;
    private boolean eventsRunning;
    private volatile boolean streamOk;
    private boolean connectFromHome;
    private int tick;
    private Runnable ticker;
    private Thread eventThread;
    private AlertDialog certDialog;
    /** 用户在自动重连时取消了证书确认：别再每隔几秒弹一次 */
    private boolean certBlocked;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        root = findViewById(R.id.root);

        api = new Api(this);
        ImageLoader.attach(api);

        connect = new ConnectScreen(this, new ConnectScreen.Listener() {
            @Override
            public void onConnect(String baseUrl, String code) {
                pairDevice(baseUrl, code);
            }

            @Override
            public void onScan() {
                pickQr();
            }
        });

        home = new HomeScreen(this, new HomeScreen.Listener() {
            @Override
            public void onOpenPane(String paneId) {
                openChat(paneId);
            }

            @Override
            public void onOpenSession(Data.Session session) {
                openSession(session);
            }

            @Override
            public void onNewChat() {
                newChat();
            }

            @Override
            public void onRefresh() {
                refreshAll();
            }

            @Override
            public void onRepair() {
                showConnect("输入电脑端「手机接入」里的地址与配对码。");
            }

            @Override
            public void onDisconnect() {
                confirmDisconnect();
            }

            @Override
            public void onCert() {
                showCertState();
            }

            @Override
            public void onCheckUpdate() {
                checkUpdate();
            }

            @Override
            public void onSessionMenu(Data.Session session) {
                sessionMenu(session);
            }

            @Override
            public void onPaneMenu(Data.Pane pane) {
                paneMenu(pane);
            }

            @Override
            public void onUsage() {
                Admin.usage(MainActivity.this, api);
            }

            @Override
            public void onCapabilities() {
                Admin.capabilities(MainActivity.this, api, activeProjectPath(), new Admin.Refresh() {
                    @Override
                    public void onRefresh() {
                        refreshAll();
                    }
                });
            }

            @Override
            public void onSettings() {
                Admin.settings(MainActivity.this, api, new Admin.Refresh() {
                    @Override
                    public void onRefresh() {
                        refreshAll();
                    }
                });
            }

            @Override
            public void onFiles() {
                showFiles();
            }

            @Override
            public void onTerminal() {
                showTerminal();
            }
        });

        chat = new ChatScreen(this, new ChatScreen.Listener() {
            @Override
            public void onBack() {
                closeChat();
            }

            @Override
            public void onAbort() {
                abort();
            }

            @Override
            public void onSend(String text, List<Uri> images) {
                sendMessage(text, images);
            }

            @Override
            public void onPickImages() {
                pickImages();
            }

            @Override
            public void onReload() {
                reloadChat();
            }

            @Override
            public void onOpenImage(String url) {
                showImage(url);
            }

            @Override
            public void onOpenLink(String url) {
                openLink(url);
            }

            @Override
            public void onUiResponse(Data.UiReq request, Boolean confirmed, Boolean cancelled, String value) {
                respondUi(request, confirmed, cancelled, value);
            }

            @Override
            public void onModels() {
                final String paneId = chat.paneId();
                if (paneId == null) return;
                Admin.models(MainActivity.this, api, paneId, new Admin.Refresh() {
                    @Override
                    public void onRefresh() {
                        refreshAll();
                    }
                });
            }

            @Override
            public void onFork(Data.Msg message) {
                forkFrom(message);
            }
        });

        root.addView(home.view(), new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(chat.view(), new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(connect.view(), new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        files = new Files(this, api, new Files.Listener() {
            @Override
            public void onBack() {
                showHome();
            }

            @Override
            public void onPickUpload(String dir) {
                files.pickUpload();
            }
        });
        root.addView(files.view(), new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        terminal = new Terminal(this, api, new Terminal.Listener() {
            @Override
            public void onBack() {
                showHome();
            }
        });
        root.addView(terminal.view(), new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        dirs = new DirPicker(this, api, new DirPicker.Listener() {
            @Override
            public void onCancel() {
                showHome();
            }

            @Override
            public void onPicked(String path) {
                bindProject(path);
            }
        });
        root.addView(dirs.view(), new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        chat.view().setVisibility(View.GONE);
        connect.view().setVisibility(View.GONE);
        files.view().setVisibility(View.GONE);
        terminal.view().setVisibility(View.GONE);
        dirs.view().setVisibility(View.GONE);

        home.setDevice(api.deviceName(), api.hostLabel());
        home.setConnected(false);

        if (!api.base().isEmpty()) connect.setUrl(api.base());

        if (api.hasSession()) {
            showHome();
            startEvents();
            syncState(true);
            loadLibrary();
        } else {
            showConnect(api.base().isEmpty() ? null
                    : "这台设备需要重新配对：在电脑的「设置 → 手机接入」读取配对码。");
        }

        handleShareIntent(getIntent());
        startTicker();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        startTicker();
        if (chat.view().getVisibility() == View.VISIBLE && chat.paneId() != null) {
            pollCurrent(true);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        stopTicker();
    }

    @Override
    protected void onDestroy() {
        eventsRunning = false;
        terminal.onHide();
        stopTicker();
        handler.removeCallbacksAndMessages(null);
        connect.dispose();
        chat.dismissDialogs();
        if (eventThread != null) eventThread.interrupt();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (dirs.view().getVisibility() == View.VISIBLE) {
            if (dirs.back()) return;
            showHome();
            return;
        }
        if (terminal.view().getVisibility() == View.VISIBLE) {
            if (terminal.back()) return;
            showHome();
            return;
        }
        if (files.view().getVisibility() == View.VISIBLE) {
            if (files.back()) return;
            showHome();
            return;
        }
        if (chat.view().getVisibility() == View.VISIBLE) {
            closeChat();
            return;
        }
        if (connect.view().getVisibility() == View.VISIBLE) {
            if (connectFromHome) {
                showHome();
                return;
            }
            finish();
            return;
        }
        if (home.currentTab() != 0) {
            home.selectTab(0);
            return;
        }
        super.onBackPressed();
    }

    // ---- 页面切换 ----

    private void showFiles() {
        terminal.onHide();
        terminal.view().setVisibility(View.GONE);
        chat.view().setVisibility(View.GONE);
        connect.view().setVisibility(View.GONE);
        home.view().setVisibility(View.GONE);
        dirs.view().setVisibility(View.GONE);
        files.view().setVisibility(View.VISIBLE);
        if (files.currentDir().isEmpty()) files.load("");
    }

    private void showTerminal() {
        chat.view().setVisibility(View.GONE);
        connect.view().setVisibility(View.GONE);
        files.view().setVisibility(View.GONE);
        home.view().setVisibility(View.GONE);
        dirs.view().setVisibility(View.GONE);
        terminal.view().setVisibility(View.VISIBLE);
        terminal.onShow();
    }

    private void showHome() {
        home.setCertPinned(api.hasPin());
        terminal.onHide();
        chat.view().setVisibility(View.GONE);
        connect.view().setVisibility(View.GONE);
        files.view().setVisibility(View.GONE);
        terminal.view().setVisibility(View.GONE);
        dirs.view().setVisibility(View.GONE);
        home.view().setVisibility(View.VISIBLE);
        connectFromHome = false;
    }

    private void showConnect(String message) {
        connectFromHome = api.hasSession();
        terminal.onHide();
        terminal.view().setVisibility(View.GONE);
        chat.dismissDialogs();
        chat.view().setVisibility(View.GONE);
        home.view().setVisibility(View.GONE);
        dirs.view().setVisibility(View.GONE);
        connect.view().setVisibility(View.VISIBLE);
        connect.setBusy(false);
        connect.setError(message);
        connect.setUrl(api.base());
    }

    private void openChat(String paneId) {
        Data.Pane pane = findPane(paneId);
        if (pane == null) {
            // 会话刚在电脑上拉起时，pane 事件可能还没到，先用占位对象进入
            pane = new Data.Pane();
            pane.id = paneId;
            pane.title = "新对话";
        }
        chat.open(pane);
        terminal.onHide();
        terminal.view().setVisibility(View.GONE);
        home.view().setVisibility(View.GONE);
        connect.view().setVisibility(View.GONE);
        dirs.view().setVisibility(View.GONE);
        chat.view().setVisibility(View.VISIBLE);
        pollCurrent(true);
    }

    private void closeChat() {
        chat.dismissDialogs();
        chat.open(null);
        showHome();
        syncState(false);
    }

    private Data.Pane findPane(String paneId) {
        for (Data.Pane pane : panes) {
            if (pane.id.equals(paneId)) return pane;
        }
        return null;
    }

    // ---- 配对 ----

    private void pairDevice(String rawUrl, String code) {
        certBlocked = false;
        String base = Api.normalize(rawUrl);
        if (base == null) {
            connect.setError("地址格式不对，例如 http://abcd.frp-end.com:1234");
            return;
        }
        connect.setBusy(true);
        connect.setError(null);
        api.setBase(base);
        final String pairCode = code;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    api.pair(pairCode);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            connect.setBusy(false);
                            connect.reset();
                            ImageLoader.clear();
                            home.setDevice(api.deviceName(), api.hostLabel());
                            home.setConnected(true);
                            home.setCertPinned(api.hasPin());
                            showHome();
                            syncState(true);
                            loadLibrary();
                            startEvents();
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            connect.setBusy(false);
                            if (failure instanceof Api.CertFailure) {
                                promptCertificate((Api.CertFailure) failure, new Runnable() {
                                    @Override
                                    public void run() {
                                        pairDevice(rawUrl, pairCode);
                                    }
                                }, new Runnable() {
                                    @Override
                                    public void run() {
                                        connect.setError("已取消。地址用证书里的那个域名就不需要这一步。");
                                    }
                                });
                                return;
                            }
                            if (failure instanceof Api.CertUnknown) {
                                promptCertUnknown((Api.CertUnknown) failure, rawUrl, pairCode);
                                return;
                            }
                            connect.setError(failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-pair").start();
    }

    /**
     * 「我的 → 关于 → 检查更新」：问电脑端 resources 里那份 apk 是哪个版本。
     * 服务端不解析 apk（没有 aapt），版本来自构建时写下的 pi-studio-remote.apk.json。
     */
    private void checkUpdate() {
        if (!api.hasSession()) {
            Ui.toast(this, "先连上电脑再看更新");
            return;
        }
        Ui.toast(this, "正在检查更新…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final JSONObject info = api.update(Api.APP_VERSION_CODE);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            showUpdateResult(info);
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-update").start();
    }

    private void showUpdateResult(JSONObject info) {
        if (isFinishing()) return;
        String desktop = info.optString("desktop", "");
        JSONObject app = info.optJSONObject("app");
        if (app == null) {
            new AlertDialog.Builder(this)
                    .setTitle("手机端 " + Api.APP_VERSION)
                    .setMessage("电脑上还没有打包手机安装包。\n\n电脑端 Pi Studio " + desktop)
                    .setPositiveButton("知道了", null)
                    .show();
            return;
        }
        if (!info.optBoolean("hasUpdate", false)) {
            new AlertDialog.Builder(this)
                    .setTitle("已是最新版本")
                    .setMessage("手机端 " + Api.APP_VERSION + "，电脑端 Pi Studio " + desktop + "。")
                    .setPositiveButton("好", null)
                    .show();
            return;
        }
        final String versionName = app.optString("versionName", "");
        final String url = downloadUrl();
        new AlertDialog.Builder(this)
                .setTitle("手机端有新版本 " + versionName)
                .setMessage("本机是 " + Api.APP_VERSION + "，电脑上的安装包是 " + versionName + "。\n\n"
                        + "下载后用系统安装器覆盖安装即可，配对信息不会丢。")
                .setNegativeButton("稍后", null)
                .setPositiveButton("下载安装包", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                        } catch (Exception error) {
                            Ui.toast(MainActivity.this, "没有能打开链接的应用，请手动访问 " + url);
                        }
                    }
                })
                .show();
    }

    /** /app.apk 不需要配对凭据，直接给系统下载器就是最新包 */
    private String downloadUrl() {
        String base = api.base();
        while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        return base + "/app.apk";
    }

    /** 我的页里那行「服务器证书」：能看到状态，也能反悔。 */
    private void showCertState() {
        if (!api.hasPin()) {
            Ui.toast(this, "证书由系统正常校验，没有固定任何证书");
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("服务器证书")
                .setMessage("这台手机只信任当前那一张证书，换证书会再问你一次。\n\n"
                        + "把地址改回正常的域名之后，可以忘掉它，恢复系统默认校验。")
                .setNegativeButton("取消", null)
                .setPositiveButton("忘掉证书", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        api.clearPin();
                        home.setCertPinned(false);
                        Ui.toast(MainActivity.this, "已恢复系统校验");
                    }
                })
                .show();
    }

    /**
     * 证书校验没通过：把证书实物摆出来，用户确认后只固定信任这一张。
     * 不是无脑关掉校验——下次换证书还会再问一次。
     */
    private void promptCertificate(final Api.CertFailure failure, final Runnable retry,
                                   final Runnable cancel) {
        final Api.CertInfo info = failure.info;
        StringBuilder message = new StringBuilder();
        message.append("地址：").append(info.target).append('\n');
        message.append("证书签发给：").append(info.issuedTo()).append('\n');
        message.append("有效期至：").append(info.notAfter).append('\n');
        message.append("指纹：").append(info.fingerprint()).append("\n\n");
        if (failure.changed) {
            message.append("和上次记住的证书不一样。域名续期会换证书；如果不是你自己换的，先别继续。");
        } else {
            message.append("常见原因是自定义域名指向了 frp 节点：节点只会出具自己域名的证书，"
                    + "换哪个浏览器都会报不安全。");
            if (!info.alternative.isEmpty()) {
                String first = info.alternative.split("\\s*,\\s*")[0].replace("*", "xxx");
                message.append("\n\n如果这个隧道也绑定了节点域名，把地址改成 ")
                        .append(first).append(" 就完全不用这一步。");
            }
            message.append("\n\n继续的话，App 只认这一张证书，以后换证书会再问一次。");
        }
        if (certDialog != null && certDialog.isShowing()) return;
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(failure.changed ? "服务器换了证书" : "服务器证书不匹配")
                .setMessage(message.toString())
                .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        certBlocked = true;
                        if (cancel != null) cancel.run();
                    }
                })
                .setPositiveButton(failure.changed ? "仍然信任新证书" : "继续并记住证书",
                        new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                api.savePin(info.target, info.sha256);
                                certBlocked = false;
                                Ui.toast(MainActivity.this, "已固定信任这张证书");
                                dismissCertDialog();
                                if (retry != null) retry.run();
                            }
                        })
                .create();
        certDialog = dialog;
        dialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface which) {
                if (certDialog == which) certDialog = null;
            }
        });
        dialog.show();
    }

    /**
     * 严格校验失败，而且连证书都读不出来：把底层原因直接摆出来，别让人对着
     * 「请核对地址」猜。同时给一条 http 退路——frp 的 TCP 隧道本来就只转发明文。
     */
    private void promptCertUnknown(final Api.CertUnknown failure, final String rawUrl,
                                   final String code) {
        if (certDialog != null && certDialog.isShowing()) return;
        StringBuilder message = new StringBuilder();
        message.append("地址：").append(api.hostLabel()).append("\n\n");
        message.append("读不到证书：").append(failure.reason).append("\n\n");
        message.append("常见原因：\n");
        message.append("· 这个端口只转发明文，没有 HTTPS（frp 的 TCP 隧道）\n");
        message.append("· 地址或端口写错，或者隧道那头没在运行");
        final String httpUrl = toHttp(rawUrl);
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("连不上这台服务器的 HTTPS")
                .setMessage(message.toString())
                .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        certBlocked = true;
                        connect.setError("已取消。可以把地址换成 http:// 再来一次。");
                    }
                });
        if (httpUrl != null) {
            builder.setPositiveButton("改用 http 重试", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    certBlocked = false;
                    pairDevice(httpUrl, code);
                }
            });
        } else {
            // 已经配对过、只是连不上：给一条回连接页重新填地址的路
            builder.setPositiveButton("重新连接", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    certBlocked = true;
                    forceRepair("上一台服务器连不上，重新填一次地址。");
                }
            });
        }
        AlertDialog dialog = builder.create();
        certDialog = dialog;
        dialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface which) {
                if (certDialog == which) certDialog = null;
            }
        });
        dialog.show();
    }

    /** https 地址换成 http，用于「这个端口没跑 TLS」的退路；本来就是 http 则返回 null。 */
    private static String toHttp(String raw) {
        String base = Api.normalize(raw);
        if (base == null || !base.startsWith("https://")) return null;
        return "http://" + base.substring("https://".length());
    }

    private void dismissCertDialog() {
        if (certDialog == null) return;
        try {
            certDialog.dismiss();
        } catch (Exception ignored) {
            // 已经关掉了
        }
        certDialog = null;
    }

    private void forceRepair(String message) {
        if (connect.view().getVisibility() == View.VISIBLE) return;
        api.clearSession();
        eventsRunning = false;
        connect.reset();
        connect.setUrl(api.base());
        showConnect(message);
    }

    private void confirmDisconnect() {
        new AlertDialog.Builder(this)
                .setTitle("断开这台手机？")
                .setMessage("本机会忘掉配对凭据，下次需要重新输入电脑上的配对码。")
                .setNegativeButton("取消", null)
                .setPositiveButton("断开", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        api.leave();
                        api.clearSession();
                        eventsRunning = false;
                        connected = false;
                        panes.clear();
                        home.setPanes(panes);
                        home.setConnected(false);
                        connect.reset();
                        showConnect("已断开。需要时用电脑上的新配对码重新连接。");
                    }
                })
                .show();
    }

    // ---- 同步 ----

    /** 长按消息分叉：拿当前对话的会话文件，让电脑端复制出新的一条 */
    private void forkFrom(Data.Msg message) {
        final String paneId = chat.paneId();
        if (paneId == null) return;
        Data.Pane pane = findPane(paneId);
        final String file = pane == null ? null : pane.sessionFile;
        if (file == null || file.isEmpty()) {
            Ui.toast(this, "这个对话还没有落盘的会话文件，先聊一轮再分叉");
            return;
        }
        final String cwd = pane == null ? "" : pane.projectPath;
        final String role = "assistant".equals(message.role) ? "assistant" : "user";
        Ui.toast(this, "正在分叉…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final JSONObject result = api.forkSession(file, role, message.timestamp, message.text);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            loadLibrary();
                            final String title = result.optString("title", "新会话");
                            final String target = result.optString("file", "");
                            // 分叉完通常就要接着往下聊，直接给个入口，省得再去历史里翻
                            new AlertDialog.Builder(MainActivity.this)
                                    .setTitle("已分叉出新会话")
                                    .setMessage(title)
                                    .setPositiveButton("打开", new android.content.DialogInterface.OnClickListener() {
                                        @Override
                                        public void onClick(android.content.DialogInterface dialogInterface, int which) {
                                            if (target.isEmpty()) return;
                                            openForked(target, cwd, title);
                                        }
                                    })
                                    .setNegativeButton("留在这里", null)
                                    .show();
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-fork").start();
    }

    private void openForked(final String file, final String cwd, final String title) {
        Ui.toast(this, "正在打开…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final String newPane = api.open(file, cwd, title);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            syncState(false);
                            openChat(newPane);
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-fork-open").start();
    }

    /** 长按历史会话：如果这个会话正在电脑上跑，带上 paneId 让 pi 去改名 */
    private void sessionMenu(Data.Session session) {
        String paneId = null;
        for (Data.Pane pane : panes) {
            if (session.file != null && session.file.equals(pane.sessionFile)) {
                paneId = pane.id;
                break;
            }
        }
        final String target = paneId;
        Admin.sessionMenu(this, api, session, target, new Admin.Refresh() {
            @Override
            public void onRefresh() {
                refreshAll();
            }
        });
    }

    /** 长按打开的对话：改名 / 关闭窗口 / 删除会话。关掉后如果停在这一页，退回列表 */
    private void paneMenu(Data.Pane pane) {
        Admin.paneMenu(this, api, pane, new Admin.Refresh() {
            @Override
            public void onRefresh() {
                if (chat.paneId() != null && findPane(chat.paneId()) == null) closeChat();
                refreshAll();
            }
        });
    }

    /** 能力开关默认落在当前对话的项目上，没有对话时用第一个打开的项目 */
    private String activeProjectPath() {
        if (chat.paneId() != null) {
            Data.Pane pane = findPane(chat.paneId());
            if (pane != null && pane.projectPath != null && !pane.projectPath.isEmpty()) return pane.projectPath;
        }
        for (Data.Pane pane : panes) {
            if (pane.projectPath != null && !pane.projectPath.isEmpty()) return pane.projectPath;
        }
        return "";
    }

    private void refreshAll() {
        certBlocked = false;
        syncState(false);
        loadLibrary();
        if (chat.paneId() != null) pollCurrent(true);
    }

    private void syncState(final boolean initial) {
        if (syncing || !api.hasSession()) return;
        syncing = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject state = api.state();
                    final List<Data.Pane> list = Data.panes(state.optJSONArray("panes"));
                    JSONObject device = state.optJSONObject("device");
                    final String name = device == null ? api.deviceName()
                            : device.optString("name", api.deviceName());
                    JSONObject perms = state.optJSONObject("permissions");
                    final boolean canManage = perms == null || perms.optBoolean("manage", true);
                    manageAllowed = canManage;
                    final boolean canFiles = perms != null && perms.optBoolean("files", false);
                    final boolean canTerminal = perms != null && perms.optBoolean("terminal", false);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            syncing = false;
                            boolean wasOffline = !connected;
                            connected = true;
                            certBlocked = false;
                            dismissCertDialog();
                            if (wasOffline) loadLibrary();
                            panes.clear();
                            panes.addAll(list);
                            home.setConnected(true);
                            home.setDevice(name, api.hostLabel());
                            home.setPermissions(canManage, canFiles, canTerminal);
                            home.setPanes(panes);
                            if (chat.paneId() != null) {
                                Data.Pane current = findPane(chat.paneId());
                                if (current != null) chat.setPane(current);
                                else closeChat();
                            }
                            if (initial) showHome();
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            syncing = false;
                            connected = false;
                            home.setConnected(false);
                            if (failure.unauthorized()) {
                                forceRepair("配对已失效，请重新连接这台电脑。");
                            } else if (failure instanceof Api.CertFailure && !certBlocked) {
                                // 证书续期或换了证书：平时也会拦下来，让用户确认
                                promptCertificate((Api.CertFailure) failure, new Runnable() {
                                    @Override
                                    public void run() {
                                        syncState(false);
                                    }
                                }, new Runnable() {
                                    @Override
                                    public void run() {
                                        Ui.toast(MainActivity.this, "保持断开：服务器证书没有被信任");
                                    }
                                });
                            } else if (failure instanceof Api.CertUnknown) {
                                promptCertUnknown((Api.CertUnknown) failure, null, null);
                            } else if (initial) {
                                Ui.toast(MainActivity.this, failure.getMessage());
                            }
                        }
                    });
                }
            }
        }, "pi-state").start();
    }

    private void loadLibrary() {
        if (libraryLoading || !api.hasSession()) return;
        libraryLoading = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject library = api.library();
                    final List<Data.Project> projects = Data.projects(library.optJSONArray("projects"));
                    final List<Data.Session> sessions = Data.sessions(library.optJSONArray("sessions"));
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            libraryLoading = false;
                            libraryProjects = projects;
                            home.setLibrary(projects, sessions);
                        }
                    });
                } catch (Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            libraryLoading = false;
                        }
                    });
                }
            }
        }, "pi-library").start();
    }

    private void startTicker() {
        stopTicker();
        ticker = new Runnable() {
            @Override
            public void run() {
                tick += 1;
                if (api.hasSession() && connected) {
                    if (!streamOk || tick % 3 == 0) syncState(false);
                    pollCurrent(tick % 2 == 0);
                } else if (api.hasSession() && !connected && tick % 4 == 0) {
                    syncState(false);
                }
                handler.postDelayed(this, 2500);
            }
        };
        handler.postDelayed(ticker, 2500);
    }

    private void stopTicker() {
        if (ticker != null) handler.removeCallbacks(ticker);
        ticker = null;
    }

    private void pollCurrent(final boolean withMessages) {
        final String paneId = chat.paneId();
        if (paneId == null || polling || chat.view().getVisibility() != View.VISIBLE) return;
        polling = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.Live live = Data.live(api.live(paneId));
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (paneId.equals(chat.paneId())) chat.setLive(live);
                        }
                    });
                    if (withMessages || live.streaming) {
                        JSONObject result = api.messages(paneId);
                        final List<Data.Msg> list = Data.messages(result.optJSONArray("messages"));
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                if (paneId.equals(chat.paneId())) chat.setMessages(list);
                            }
                        });
                    }
                } catch (Api.Failure ignored) {
                    // 下一轮再补
                } finally {
                    polling = false;
                }
            }
        }, "pi-poll").start();
    }

    // ---- 事件流 ----

    private void startEvents() {
        if (eventsRunning || !api.hasSession()) return;
        eventsRunning = true;
        eventThread = new Thread(new Runnable() {
            @Override
            public void run() {
                while (eventsRunning && !isFinishing()) {
                    HttpURLConnection conn = null;
                    try {
                        conn = api.openEvents();
                        int status = conn.getResponseCode();
                        if (status == 401) {
                            eventsRunning = false;
                            runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    forceRepair("配对已失效，请重新连接这台电脑。");
                                }
                            });
                            return;
                        }
                        if (status != 200) throw new Exception("status " + status);
                        streamOk = true;
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                connected = true;
                                home.setConnected(true);
                            }
                        });
                        java.io.BufferedReader reader = new java.io.BufferedReader(
                                new java.io.InputStreamReader(conn.getInputStream(), "UTF-8"));
                        String event = "";
                        StringBuilder data = new StringBuilder();
                        String line;
                        while (eventsRunning && (line = reader.readLine()) != null) {
                            if (line.startsWith("event:")) {
                                event = line.substring(6).trim();
                            } else if (line.startsWith("data:")) {
                                data.append(line.substring(5).trim());
                            } else if (line.isEmpty()) {
                                if (data.length() > 0) dispatch(event, data.toString());
                                event = "";
                                data.setLength(0);
                            }
                        }
                    } catch (Exception error) {
                        // 断线，下面统一重连
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                    streamOk = false;
                    if (!eventsRunning) return;
                    try {
                        Thread.sleep(2200);
                    } catch (InterruptedException interrupt) {
                        return;
                    }
                }
            }
        }, "pi-events");
        eventThread.start();
    }

    private void dispatch(String event, String payload) {
        final JSONObject json;
        try {
            json = new JSONObject(payload);
        } catch (Exception error) {
            return;
        }
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                handleEvent(event, json);
            }
        });
    }

    private void handleEvent(String event, JSONObject json) {
        if (isFinishing()) return;
        if ("hello".equals(event)) {
            streamOk = true;
            connected = true;
            List<Data.Pane> list = Data.panes(json.optJSONArray("panes"));
            panes.clear();
            panes.addAll(list);
            home.setConnected(true);
            home.setPanes(panes);
            JSONObject device = json.optJSONObject("device");
            if (device != null) {
                home.setDevice(device.optString("name", api.deviceName()), api.hostLabel());
            }
            if (chat.paneId() != null) {
                Data.Pane pane = findPane(chat.paneId());
                if (pane != null) chat.setPane(pane);
                else closeChat();
            }
            return;
        }

        if ("pane".equals(event)) {
            JSONObject object = json.optJSONObject("pane");
            if (object == null) return;
            Data.Pane pane = Data.pane(object);
            boolean found = false;
            for (int i = 0; i < panes.size(); i += 1) {
                if (panes.get(i).id.equals(pane.id)) {
                    panes.set(i, pane);
                    found = true;
                    break;
                }
            }
            if (!found) panes.add(0, pane);
            home.setPanes(panes);
            if (pane.id.equals(chat.paneId())) chat.setPane(pane);
            return;
        }

        if ("pane-removed".equals(event)) {
            String paneId = json.optString("paneId", "");
            for (int i = panes.size() - 1; i >= 0; i -= 1) {
                if (panes.get(i).id.equals(paneId)) panes.remove(i);
            }
            home.setPanes(panes);
            if (paneId.equals(chat.paneId())) {
                Ui.toast(this, "这个对话已在电脑上关闭");
                closeChat();
            }
            return;
        }

        if ("messages".equals(event)) {
            String paneId = json.optString("paneId", "");
            if (paneId.equals(chat.paneId())) {
                chat.setMessages(Data.messages(json.optJSONArray("messages")));
            }
            return;
        }

        if ("live".equals(event)) {
            String paneId = json.optString("paneId", "");
            if (paneId.equals(chat.paneId())) {
                chat.setLive(Data.live(json));
            }
            return;
        }

        if ("ui".equals(event)) {
            Data.UiReq request = Data.uiRequest(json);
            if (request.paneId.equals(chat.paneId())) {
                chat.showUi(request);
            } else {
                Ui.toast(this, "另一个对话在等待确认：" + request.title);
            }
            return;
        }

        if ("notice".equals(event)) {
            String message = json.optString("message", "");
            if (!message.isEmpty()) Ui.toast(this, message);
        }
    }

    // ---- 会话操作 ----

    private void openSession(final Data.Session session) {
        if (!api.hasSession()) {
            showConnect("先连接电脑。");
            return;
        }
        Ui.toast(this, "正在打开…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final String paneId = api.open(session.file, session.cwd, session.title);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            syncState(false);
                            new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                                @Override
                                public void run() {
                                    openChat(paneId);
                                }
                            }, 300);
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-open").start();
    }

    private void newChat() {
        if (!manageAllowed) {
            Ui.toast(this, "没有管理权限：请在电脑上打开 设置 → 手机接入 → 手机权限");
            return;
        }
        if (libraryProjects.isEmpty()) {
            loadLibrary();
            new AlertDialog.Builder(this)
                    .setTitle("还没有项目")
                    .setMessage("电脑上还没有添加过项目。你可以直接把磁盘上的一个文件夹绑定成项目，以后就在这里面对它开对话。")
                    .setPositiveButton("绑定磁盘文件夹", new android.content.DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(android.content.DialogInterface dialogInterface, int which) {
                            showDirPicker();
                        }
                    })
                    .setNegativeButton("知道了", null)
                    .show();
            return;
        }
        String[] names = new String[libraryProjects.size()];
        for (int i = 0; i < libraryProjects.size(); i += 1) {
            Data.Project project = libraryProjects.get(i);
            names[i] = project.name;
        }
        new AlertDialog.Builder(this)
                .setTitle("在哪个项目里新建")
                .setItems(names, new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        createSession(libraryProjects.get(which));
                    }
                })
                .setPositiveButton("绑定磁盘文件夹", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialogInterface, int which) {
                        showDirPicker();
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    /** 打开目录选择页，选定后由 bindProject 登记成电脑上的项目 */
    private void showDirPicker() {
        terminal.onHide();
        terminal.view().setVisibility(View.GONE);
        chat.view().setVisibility(View.GONE);
        connect.view().setVisibility(View.GONE);
        files.view().setVisibility(View.GONE);
        home.view().setVisibility(View.GONE);
        dirs.view().setVisibility(View.VISIBLE);
        dirs.load("");
    }

    /** 把一个磁盘文件夹登记成项目，绑完直接在里面开一个新对话 */
    private void bindProject(final String path) {
        Ui.toast(this, "正在绑定…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final Data.Project project = api.createProject(path, null);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, "已绑定项目「" + project.name + "」");
                            loadLibrary();
                            showHome();
                            createSession(project);
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-bind-project").start();
    }

    private void createSession(final Data.Project project) {
        Ui.toast(this, "正在新建…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final String paneId = api.newSession(project.id);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            syncState(false);
                            new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                                @Override
                                public void run() {
                                    openChat(paneId);
                                }
                            }, 300);
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-new").start();
    }

    private void reloadChat() {
        final String paneId = chat.paneId();
        if (paneId == null) return;
        Ui.toast(this, "正在重新加载…");
        pollCurrent(true);
    }

    // ---- 发送 / 中止 ----

    private void sendMessage(final String text, final List<Uri> images) {
        final String paneId = chat.paneId();
        if (paneId == null) return;
        chat.setSending(true);
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONArray array = new JSONArray();
                    for (Uri uri : images) {
                        String[] encoded = ImageLoader.encode(getApplicationContext(), uri);
                        JSONObject image = new JSONObject();
                        image.put("type", "image");
                        image.put("data", encoded[1]);
                        image.put("mimeType", encoded[0]);
                        array.put(image);
                    }
                    api.prompt(paneId, text, array);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            chat.onSendDone();
                            pollCurrent(true);
                        }
                    });
                } catch (final Exception error) {
                    final String message = error instanceof Api.Failure ? error.getMessage()
                            : ("发送失败：" + (error.getMessage() == null ? "未知错误" : error.getMessage()));
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            chat.onSendFailed(text, images);
                            Ui.toast(MainActivity.this, message);
                        }
                    });
                }
            }
        }, "pi-prompt").start();
    }

    private void abort() {
        final String paneId = chat.paneId();
        if (paneId == null) return;
        chat.setStopping(true);
        // 兜底：pi 若迟迟不收敛（例如工具里有长命令），5 秒后把按钮恢复，
        // 允许再点一次；正常收尾会由 live.streaming=false 提前清掉这个状态。
        chat.view().postDelayed(new Runnable() {
            @Override
            public void run() {
                chat.setStopping(false);
            }
        }, 5000);
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    api.abort(paneId);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            pollCurrent(true);
                        }
                    });
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            chat.setStopping(false);
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-abort").start();
    }

    private void respondUi(final Data.UiReq request, final Boolean confirmed,
                           final Boolean cancelled, final String value) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    api.respond(request.paneId, request.id, confirmed, cancelled, value);
                } catch (final Api.Failure failure) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Ui.toast(MainActivity.this, failure.getMessage());
                        }
                    });
                }
            }
        }, "pi-ui").start();
    }

    // ---- 图片 ----

    private void pickImages() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("image/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(Intent.createChooser(intent, "选择图片"), REQ_IMAGES);
        } catch (Exception error) {
            Ui.toast(this, "这台手机没有可用的图片选择器");
        }
    }

    private void showImage(String path) {
        final Dialog dialog = new Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen);
        ImageView view = new ImageView(this);
        view.setScaleType(ImageView.ScaleType.FIT_CENTER);
        view.setBackgroundColor(0xFF000000);
        view.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });
        FrameLayout wrap = new FrameLayout(this);
        wrap.setBackgroundColor(0xFF000000);
        wrap.addView(view, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        dialog.setContentView(wrap);
        dialog.show();
        ImageLoader.load(path, view, getResources().getDisplayMetrics().widthPixels);
    }

    private void openLink(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception error) {
            Ui.toast(this, "没有能打开这个链接的应用");
        }
    }

    // ---- 二维码 ----

    private void pickQr() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("image/*");
        try {
            startActivityForResult(Intent.createChooser(intent, "选择包含二维码的图片"), REQ_QR);
        } catch (Exception error) {
            Ui.toast(this, "这台手机没有可用的图片选择器");
        }
    }

    private void handleQr(Uri uri) {
        String text = decodeQr(uri);
        if (text == null) {
            Ui.toast(this, "这张图里没有识别到二维码");
            return;
        }
        String[] split = splitPairing(text);
        String base = Api.normalize(split[0]);
        if (base == null) base = Api.normalize(text);
        if (base == null) {
            Ui.toast(this, "二维码内容不是服务器地址");
            return;
        }
        connect.setUrl(base);
        if (!split[1].isEmpty()) {
            connect.setCode(split[1]);
            pairDevice(base, split[1]);
        } else {
            connect.setError("已识别地址，再填一下配对码");
            connect.focusCode();
        }
    }

    private String decodeQr(Uri uri) {
        InputStream stream = null;
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            stream = getContentResolver().openInputStream(uri);
            BitmapFactory.decodeStream(stream, null, bounds);
            closeQuietly(stream);

            int sample = 1;
            int longest = Math.max(bounds.outWidth, bounds.outHeight);
            while (longest / sample > 1600) sample *= 2;

            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = sample;
            stream = getContentResolver().openInputStream(uri);
            Bitmap bitmap = BitmapFactory.decodeStream(stream, null, options);
            closeQuietly(stream);
            if (bitmap == null) return null;

            int width = bitmap.getWidth();
            int height = bitmap.getHeight();
            int[] pixels = new int[width * height];
            bitmap.getPixels(pixels, 0, width, 0, 0, width, height);
            bitmap.recycle();

            Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
            hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
            hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
            hints.put(DecodeHintType.POSSIBLE_FORMATS, Arrays.asList(BarcodeFormat.QR_CODE));
            RGBLuminanceSource source = new RGBLuminanceSource(width, height, pixels);
            BinaryBitmap image = new BinaryBitmap(new HybridBinarizer(source));
            return new MultiFormatReader().decode(image, hints).getText();
        } catch (Exception error) {
            return null;
        } catch (OutOfMemoryError error) {
            return null;
        } finally {
            closeQuietly(stream);
        }
    }

    private static void closeQuietly(InputStream stream) {
        if (stream == null) return;
        try {
            stream.close();
        } catch (Exception ignored) {
            // 关不掉也无所谓
        }
    }

    // ---- 分享进来的地址 ----

    private void handleShareIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        intent.setAction(null);
        if (text == null) return;
        Matcher matcher = ANY_URL.matcher(text);
        String url = "";
        String code = "";
        if (matcher.find()) {
            String[] split = splitPairing(matcher.group(1));
            url = split[0];
            code = split[1];
        }
        if (url.isEmpty()) {
            String[] split = splitPairing(text.trim());
            url = split[0];
            code = split[1];
        }
        String base = Api.normalize(url);
        if (base == null) {
            Ui.toast(this, "没有从分享内容里找到地址");
            return;
        }
        connect.setUrl(base);
        if (!code.isEmpty()) connect.setCode(code);
        showConnect(null);
        if (!code.isEmpty()) pairDevice(base, code);
    }

    private static String[] splitPairing(String raw) {
        String text = raw == null ? "" : raw.trim();
        String code = "";
        Matcher matcher = CODE_IN_URL.matcher(text);
        if (matcher.find()) {
            code = matcher.group(1);
            text = text.substring(0, matcher.start());
        }
        if (code.isEmpty()) {
            String[] parts = text.split("\\s+");
            if (parts.length >= 2) {
                String last = parts[parts.length - 1].replaceAll("[^0-9]", "");
                if (last.length() >= 6 && last.length() <= 8 && parts[parts.length - 1].matches("[^0-9]*\\d{6,8}[^0-9]*")) {
                    code = last;
                    text = text.substring(0, text.lastIndexOf(parts[parts.length - 1])).trim();
                }
            }
        }
        return new String[] { text.trim(), code };
    }

    // ---- 回调 ----

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK) return;

        if (requestCode == REQ_QR && data != null && data.getData() != null) {
            handleQr(data.getData());
            return;
        }

        if (requestCode == REQ_IMAGES && data != null) {
            List<Uri> uris = new ArrayList<>();
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i += 1) {
                    uris.add(data.getClipData().getItemAt(i).getUri());
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
            if (!uris.isEmpty()) chat.addAttachments(uris);
            return;
        }

        if (requestCode == REQUEST_UPLOAD && data != null && data.getData() != null) {
            files.uploadUri(data.getData());
        }
    }
}
