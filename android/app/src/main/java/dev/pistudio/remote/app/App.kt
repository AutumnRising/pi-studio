package dev.pistudio.remote.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import dev.pistudio.remote.net.Api
import dev.pistudio.remote.net.Prefs
import dev.pistudio.remote.ui.ChatScreen
import dev.pistudio.remote.ui.ChatsScreen
import dev.pistudio.remote.ui.ConnectScreen
import dev.pistudio.remote.ui.DirPickerScreen
import dev.pistudio.remote.ui.FilesScreen
import dev.pistudio.remote.ui.MeScreen
import dev.pistudio.remote.ui.Pi
import dev.pistudio.remote.ui.PiBottomBar
import dev.pistudio.remote.ui.PiDialog
import dev.pistudio.remote.ui.PiTheme
import dev.pistudio.remote.ui.ToastHost

/** 全局句柄：单 Activity + 单 Store，不值得为它引入 DI 框架 */
object AppLocals {
    lateinit var prefs: Prefs
        private set
    lateinit var api: Api
        private set
    lateinit var store: Store
        private set
    var versionCode = 1
        private set
    var versionName = ""
        private set

    /** 从浏览器「分享」进来的地址，连接页拿来预填 */
    var sharedUrl: String? = null

    fun init(prefs: Prefs, api: Api, versionCode: Int, versionName: String) {
        this.prefs = prefs
        this.api = api
        this.store = Store(prefs, api)
        this.versionCode = versionCode
        this.versionName = versionName
    }
}

@Composable
fun AppRoot() {
    val store = AppLocals.store
    PiTheme {
        Box(
            Modifier
                .fillMaxSize()
                .background(Pi.Bg)
        ) {
            val chatPaneId = store.chatPaneId
            val dirPicker = store.dirPicker
            // 二级页（用量/技能/设置/编辑器）不该再看到底部 tab，返回键也应当一层层退
            val detail = store.mePage.isNotEmpty() || store.fileContent != null
            BackHandler(
                enabled = dirPicker || chatPaneId != null || detail
            ) {
                when {
                    dirPicker -> store.dirPicker = false
                    chatPaneId != null -> store.closeChat()
                    store.fileContent != null -> store.closeFile()
                    else -> store.mePage = ""
                }
            }
            when {
                !store.connected -> ConnectScreen()
                dirPicker -> DirPickerScreen()
                chatPaneId != null -> ChatScreen(chatPaneId)
                else -> androidx.compose.foundation.layout.Column(Modifier.fillMaxSize()) {
                    androidx.compose.foundation.layout.Box(Modifier.weight(1f)) {
                        when (store.tab) {
                            "files" -> FilesScreen()
                            "me" -> MeScreen()
                            else -> ChatsScreen()
                        }
                    }
                    if (!detail) PiBottomBar(store.tab) { store.tab = it }
                }
            }

            ToastHost(store.toasts)
            CertDialogs(store)
            if (store.newChatPicker) {
                dev.pistudio.remote.ui.NewChatSheet(
                    projects = store.library.projects,
                    onProject = { id ->
                        store.newChatPicker = false
                        store.newSession(id)
                    },
                    onBindFolder = {
                        store.newChatPicker = false
                        store.dirPicker = true
                    },
                    onDismiss = { store.newChatPicker = false }
                )
            }
            store.renameTarget?.let { target ->
                dev.pistudio.remote.ui.InputDialog(
                    title = "重命名会话",
                    label = "名字写进会话记录，电脑端侧栏与标签页会同步",
                    initial = target.name,
                    onConfirm = { name ->
                        store.renameTarget = null
                        if (name.isNotEmpty()) store.renameSession(target.file, name, target.paneId)
                    },
                    onDismiss = { store.renameTarget = null }
                )
            }
            store.deleteTarget?.let { target ->
                PiDialog(
                    title = "删除这个会话？",
                    message = if (target.paneId != null) {
                        "「${target.name}」正在电脑上打开：先关窗口，再把记录移进系统回收站。"
                    } else {
                        "「${target.name}」的记录会移进系统回收站，项目文件夹不受影响。"
                    },
                    confirm = "删除",
                    danger = true,
                    onConfirm = {
                        store.deleteTarget = null
                        store.deleteSession(target.file, target.paneId)
                    },
                    onDismiss = { store.deleteTarget = null }
                )
            }
        }
    }
}

@Composable
private fun CertDialogs(store: Store) {
    val prompt = store.certPrompt
    if (prompt != null) {
        PiDialog(
            title = "服务器证书没有被信任",
            message = (if (prompt.mismatch)
                "证书上的名字和你填的地址对不上。免费隧道节点很常见：一张证书给多个用户共用。" +
                    "浏览器会让你「继续访问」，手机要先确认一次。\n\n" else "") +
                "签发给：${prompt.subject}\n" +
                (if (prompt.sans.isNotEmpty()) "域名：${prompt.sans}\n" else "") +
                "有效期：${prompt.validUntil}\n" +
                "指纹：${prompt.fingerprint.take(16)}…\n\n" +
                "确认这是你自己的电脑后继续，这台手机会记住这张证书；地址或证书变了会重新询问。",
            confirm = "继续并记住",
            dismiss = "取消",
            onConfirm = {
                AppLocals.prefs.setPin(prompt.hostPort, prompt.fingerprint)
                store.afterCertPinned()
            },
            onDismiss = { store.certPrompt = null }
        )
    }
    val unknown = store.certUnknown
    if (unknown != null) {
        PiDialog(
            title = "握手没拿到证书",
            message = "${unknown.hostPort}：${unknown.reason}\n\n" +
                "免费 frp 隧道多为 TCP 明文，只有 http。改用 http 直连即可（配对码不变）。",
            confirm = "改用 http 重试",
            dismiss = "稍后",
            onConfirm = { store.retryWithHttp() },
            onDismiss = { store.certUnknown = null }
        )
    }
    if (store.unpaired) {
        // 电脑端把设备移除了：回到连接页，给一句明确说明
        PiDialog(
            title = "配对已失效",
            message = "电脑上移除了这台设备，或清掉了配对记录。回到电脑端「设置 → 手机接入」重新配对。",
            confirm = "知道了",
            dismiss = "",
            onConfirm = { store.unpaired = false },
            onDismiss = { store.unpaired = false }
        )
    }
}

@Composable
fun EmptyHint(text: String) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        androidx.compose.material3.Text(text, style = Pi.Small, color = Pi.Text3)
    }
}
