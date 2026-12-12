package dev.pistudio.remote.app

import android.app.ActivityManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.pistudio.remote.net.Api
import dev.pistudio.remote.net.ApiError
import dev.pistudio.remote.net.Capabilities
import dev.pistudio.remote.net.SessionCache
import dev.pistudio.remote.net.CertPinNeeded
import dev.pistudio.remote.net.CertUnknown
import dev.pistudio.remote.net.DirListing
import dev.pistudio.remote.net.FileContent
import dev.pistudio.remote.net.FileList
import dev.pistudio.remote.net.Library
import dev.pistudio.remote.net.LiveState
import dev.pistudio.remote.net.ModelEntry
import dev.pistudio.remote.net.Msg
import dev.pistudio.remote.net.PaneInfo
import dev.pistudio.remote.net.Prefs
import dev.pistudio.remote.net.RemoteSettings
import dev.pistudio.remote.net.UpdateInfo
import dev.pistudio.remote.net.Usage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** 一个对话在本机的状态。服务端是权威，这里只做乐观更新与事件回填。 */
class ChatState(val paneId: String) {
    var messages by mutableStateOf<List<Msg>>(emptyList())
    private val _live = mutableStateOf(LiveState.empty)
    /** 最近一次算出的非零解码/预填充速率，上下文行常驻显示用（为什么需要见 live 的 setter）。 */
    var lastSpeeds by mutableStateOf(dev.pistudio.remote.net.Speeds(0.0, 0.0))
    /**
     * 自定义 setter：顺带把非零速率记进 lastSpeeds。
     * 解码/预填充的 token 数只在 message_end 那一刻才有，下一步 message_start 桌面端会把
     * 速率记录重置成 0；上下文行要常驻显示上一步算出的值，不能被 0 冲掉。
     * 四处写 live 的地方（SSE live / 轮询 / 进会话 / 断线回补）都走这个 setter，不必逐处记。
     */
    var live: LiveState
        get() = _live.value
        set(value) {
            _live.value = value
            liveAt = System.currentTimeMillis()
            if (value.speeds.decode > 0 || value.speeds.prefill > 0) lastSpeeds = value.speeds
        }
    /**
     * 最近一次**拿到** live 的时刻（不是界面状态，所以不进 mutableStateOf；只在主线程读写）。
     * 要它是因为「live 里写的是什么」和「这份 live 还新不新」是两个问题：
     * 事件流降级成轮询后，轮询按 `pane.updatedAt` 判「有没有新东西」就早退，
     * 而「正在想 / 正在跑工具」恰恰是不改 `updatedAt` 的那部分 → 浮窗会永远贴在最后一次收到的值上
     * （2026-12-12 18:15 他报「那一行怎么不动了」）。同「状态行不许停在已连接」那一类。
     */
    var liveAt = 0L
    var loading by mutableStateOf(false)
    var sending by mutableStateOf(false)
    var aborting by mutableStateOf(false)
    var ui by mutableStateOf<UiRequest?>(null)
    var model by mutableStateOf("")
    var thinking by mutableStateOf("")
    var levels by mutableStateOf<List<String>>(emptyList())
    var models by mutableStateOf<List<ModelEntry>>(emptyList())
    var loadedOnce by mutableStateOf(false)
    /** 已发出、但服务端列表里还没出现的气泡 */
    var pending by mutableStateOf<List<Msg>>(emptyList())
    /**
     * 我们已经看到的服务端更新时间戳。
     * 事件不会重放，所以正确性不能只靠事件：定期拿 /api/state 里的 pane.updatedAt
     * 跟这个值对一下，比我们新就补拉一次消息（实测：后台期间生成的消息就是这么丢的）。
     */
    var seenUpdatedAt = 0L

    /** 这次列表里有多少条是从本机缓存补进来的（电脑上已压缩掉） */
    var cachedCount by mutableStateOf(0)

    /** 上下文占用（与电脑右侧边栏同源）；旧版桌面端没这接口时保持 null，界面不显示 */
    var contextInfo by mutableStateOf<dev.pistudio.remote.net.ContextInfo?>(null)
}

data class UiRequest(
    val id: String,
    val method: String,
    val title: String,
    val message: String,
    val options: List<String>,
    val placeholder: String,
    val prefill: String
)

data class Toast(val text: String, val id: Long)

data class RenameTarget(val file: String, val name: String, val paneId: String?)

data class DeleteTarget(val file: String, val name: String, val paneId: String?)

/**
 * 全 App 唯一状态源。
 * 事件流优先（SSE），超过 6 秒没动静就自动降级成轮询 —— 有些隧道会把 SSE 整段缓冲，
 * 手机不能因为等流而看起来「卡住」。
 */
class Store(val prefs: Prefs, val api: Api) {

    /** 本机消息缓存：电脑上压缩掉的历史还能在手机上往上翻 */
    val cache = SessionCache(prefs.appContext)

    companion object {
        // 服务端每 15 秒一条 `: ping` 心跳，静默阈值必须大于它，否则永远判成「要降级轮询」
        const val IDLE_TO_POLL_MS = 40_000L
        /** 安静到这一步就**重建连接**，不只是降级轮询。“只降级”就是“能同步、不能驱动”不自愈的根（2026-12-12）。 */
        const val STREAM_REBUILD_MS = 90_000L
        const val TICK_MS = 5_000L
        /**
         * 距最后一次**成功同步**超过这么久就是掉线。
         * 判据不能是「某次请求抛错」：两个循环一旦停摆（例如有一次 onStart 没补上），
         * 根本不会有请求、也不会有异常，界面就会一直停在最后一次成功的样子上——
         * 2026-12-11 用户报「一直是轮询模式」查到底就是这里（前台 60 秒：服务端 0 连接、App 0 日志、没崩）。
         */
        const val STALLED_MS = 60_000L
        /**
         * 「正在做事」而 live 超过这么久没刷新 → 我贴的是旧值，不是我此刻在做什么。
         * 取 15 秒：轮询本身是 5 秒一轮，三轮都没拿到就一定是链路的问题，不是抖一下。
         * 只判 streaming：空闲时本来就不会有新事件，那时候贴「空闲」不算说谎。
         */
        const val LIVE_STALE_MS = 15_000L
        /**
         * “有一次请求失败”到“红条说连不上电脑”之间的宽限。2026-12-12 16:25 他实测：
         * 隧道抖一下 1-2 秒就自己恢复（SSE 重连是固定 2 秒），旧写法一次失败就红、还写着「点按重试」，
         * 把人往错的地方引（一次正常的降级被说成一个要他动手的故障）。
         * 只往「少报假的错」方向改，不动 3.0.27 那条铁：宽限期内显示的是「同步中…」（待定），**绝不是「已同步」**；
         * 真的停摆（根本没有任何请求、也没有异常）仍由 `showStalled()` 判红，不看这个宽限。
         */
        const val OFFLINE_GRACE_MS = 3_000L
        /** 看门狗间隔：要比 STALLED_MS 短，掉线后用户还没动手就该先被拉回来 */
        const val WATCHDOG_MS = 15_000L
        /** 真没网时轮询每 5 秒都失败一条，日志不能跟着每分钟刷 12 条 */
        const val ERR_LOG_GAP_MS = 60_000L
    }

    // —— 连接与全局 ——
    var connected by mutableStateOf(false)
    var connecting by mutableStateOf(false)
    var connectError by mutableStateOf("")
    var offline by mutableStateOf(false)
        private set
    /** 界面真正读这个（而不是现算时间）。16:34 第一版就是现算的，两次真断都没变红——两个错同一个根： */
    private var downFlag by mutableStateOf(false)

    /**
     * 宽限到期时跑一次。**定时器从第一次失败起算**，而不是“拿当前时间减最后一次失败时间”——
     * 后者会被后面的失败把时刻一直往后推（真断时每 5 秒就失败一次），永远“没超过宽限”。
     * 而“时间”本身也不是可观察状态，光把它读出来界面不会重算：必须写一个状态位叫回它。
     */
    private val downWatcher = Runnable {
        if (!offline) return@Runnable
        downFlag = true
        AppLog.w("状态行 → 连不上电脑（失败持续超过 ${OFFLINE_GRACE_MS}ms）")
    }

    /** 请求失败：只记事实。只有**持续**过宽限才算“断了”（见 `downWatcher`） */
    private fun markOffline() {
        val first = !offline
        offline = true
        if (first) mainHandler.postDelayed(downWatcher, OFFLINE_GRACE_MS)
    }

    private fun clearOffline() {
        offline = false
        downFlag = false
        mainHandler.removeCallbacks(downWatcher)
    }

    /**
     * “真的连不上”= 失败状态**持续**过了宽限。一次 1-2 秒的抖动不算（16:25 他报的就是这个）；
     * 界面要显示“断了”就读这个，别直接读 `offline`（那个的语义只是“上一次请求失败了”）。
     */
    fun isDown(): Boolean = downFlag
    var streamingBySse by mutableStateOf(false)
    /** 「同步中 / 已同步 / 连接中断」：断流期间落下的消息不会重放，
     *  没有状态标识的话用户只能靠「消息时间对不对」自己猜有没有新东西 */
    var syncing by mutableStateOf(false)
        private set
    var lastSyncAt by mutableStateOf(0L)
        private set
    var panes by mutableStateOf<List<PaneInfo>>(emptyList())
    var permissions by mutableStateOf(dev.pistudio.remote.net.Permissions.none)
    var library by mutableStateOf(Library(emptyList(), emptyList()))
    var libraryLoading by mutableStateOf(false)
    var certPrompt by mutableStateOf<CertPinNeeded?>(null)
    var certUnknown by mutableStateOf<CertUnknown?>(null)
    /** 让连接页把地址输入框同步成改写后的值（改成 http 后要看得见） */
    var urlRewrite by mutableStateOf("")
    var unpaired by mutableStateOf(false)
    val toasts = mutableStateListOf<Toast>()

    // —— 路由 ——
    var tab by mutableStateOf("chats")
    var chatPaneId by mutableStateOf<String?>(null)
    /**
     * 正在「选择文字」的那一条（按列表项 key 认）。**一次只允许一条**：
     * 多条同时可选会互相抢手势，用户也看不出复制的是哪段。空 = 没有。
     * 默认不是选择模式：`SelectionContainer` 会接管文字上的手势，而我们有长按菜单、链接、图片三样都要用。
     */
    var selectingKey by mutableStateOf("")
    var filesPath by mutableStateOf("")
    var mePage by mutableStateOf("")
    /** 绑定磁盘文件夹（跨页路由，放在根上） */
    var dirPicker by mutableStateOf(false)
    /** 新建对话：选项目还是绑目录 */
    var newChatPicker by mutableStateOf(false)
    /** 重命名 / 删除确认（跨页共用一套弹窗） */
    var renameTarget by mutableStateOf<RenameTarget?>(null)
    var deleteTarget by mutableStateOf<DeleteTarget?>(null)

    // —— 聊天 ——
    val chats = mutableStateMapOf<String, ChatState>()

    // —— 文件面 ——
    var fileList by mutableStateOf<FileList?>(null)
    var fileLoading by mutableStateOf(false)
    var fileContent by mutableStateOf<FileContent?>(null)

    // —— 我的 ——
    var settings by mutableStateOf<RemoteSettings?>(null)
    var capabilities by mutableStateOf<Capabilities?>(null)
    var usage by mutableStateOf<Usage?>(null)
    var update by mutableStateOf<UpdateInfo?>(null)
    var updateChecking by mutableStateOf(false)

    /**
     * 用户手动展开的「思考 / 工具」行（key = paneId 或 paneId+消息 id）。
     *
     * 为什么存这里而不是 `remember(thinking.length)`：流式期间长度每帧都在变，
     * key 一变就把展开状态冲掉——用户正读着呢，窗口自己关了。
     */
    val stepOpen = androidx.compose.runtime.mutableStateMapOf<String, Boolean>()

    /**
     * 每个「轮」展开区实测到的高度（px），按轮的 key 存。
     *
     * 为什么存在这里：点开折叠块时要当场把外层列表反向补偿同样的量（否则头部被顶走），
     * 而点击那一刻还没布局、拿不到新高度——用上次量到的值就能同帧补准。
     * 只有第一次点开（没缓存）退化成「下一帧补差」。
     */
    val turnH = HashMap<String, Int>()
    var dirListing by mutableStateOf<DirListing?>(null)

    private val scope = CoroutineScope(Dispatchers.Main.immediate + kotlinx.coroutines.SupervisorJob())
    private var eventJob: Job? = null
    private var tickerJob: Job? = null
    private var lastEventAt = 0L
    private var lastStreamRebuildAt = 0L
    private val mainHandler = Handler(Looper.getMainLooper())
    private var watchdogOn = false
    private var lastErrLogAt = 0L
    /** 只是**诊断**用：回调说自己在前台/后台。判据不信它（这次塌掉的正是它），但两者对不上时要知道 */
    private var toldForeground = false

    fun chat(paneId: String): ChatState = chats.getOrPut(paneId) { ChatState(paneId) }

    fun toast(text: String) {
        if (text.isBlank()) return
        toasts.add(Toast(text, System.nanoTime()))
        scope.launch {
            delay(2600)
            toasts.removeAll { it.text == text && System.nanoTime() - it.id > 2_400_000_000L }
        }
    }

    // —— 诊断上报（「手机代理」第 1 层）——
    // 为什么不让“我连调试桥去抓”完事：他报“点文件闪退”的时候人常常不在手机前面，
    // 而无线调试随时会掉。系统本来就把退出原因与堆栈记在手机上（ApplicationExitInfo），
    // 只差没人取；取一次 POST 回电脑，之后不需要调试桥也能看到。
    // **root 只当可选增强**：Diagnostics 探得到就多带一份真·logcat，探不到照样能报。

    /** root 探测结果（null = 还没探或还在探）。界面只读它，不自己跑去 `su`。 */
    var rootProbe by mutableStateOf<org.json.JSONObject?>(null)
    var diagBusy by mutableStateOf(false)

    /** 上次成功上报的时刻（0 = 从没报过） */
    var diagLastSentAt: Long
        get() = prefs.lastReportAt
        set(v) {
            prefs.lastReportAt = v
        }

    private var autoReported = false

    /**
     * 探一次 root（进程调用，所以只在 IO 上跑）。
     * `force` 是先清后探：先清再探不是写法好看——先调用后清会把这次调用直接吃掉（守卫看到旧结果不为空就返回了）。
     */
    fun probeRoot(force: Boolean = false) {
        if (rootProbe != null && !force) return
        rootProbe = null
        scope.launch {
            rootProbe = withContext(Dispatchers.IO) { Diagnostics.probeRoot() }
        }
    }

    /** 把一份诊断发给电脑。`manual` = 用户按的按钮（要多说一句落到哪儿了）。 */
    fun reportDiagnostics(manual: Boolean = false) {
        if (diagBusy) return
        scope.launch {
            diagBusy = true
            try {
                val payload = withContext(Dispatchers.IO) { Diagnostics.build(prefs.appContext) }
                val r = withContext(Dispatchers.IO) { api.post("/api/device-report", payload) }
                val file = r.optString("file")
                diagLastSentAt = System.currentTimeMillis()
                // 记的是“这条我已经报过了”，不是“报成功了就没异常了”：下次再崩会是一条新的
                Diagnostics.latestNotable(prefs.appContext)?.let { prefs.lastExitReportedAt = it.first }
                if (manual) {
                    toast(if (file.isNotEmpty()) "已存到电脑：device-diagnostics / $file" else "已发给电脑")
                }
            } catch (e: Exception) {
                AppLog.w("诊断上报失败", e)
                if (manual) {
                    // 旧桌面端没有这个接口。它回的是 `{error:"Not found"}`，ApiError 会把这句原文当成 message 带回来
                    // （友好化只在对方不给 error 字段时才走），直接给用户看就是一句看不懂的英文。
                    toast(
                        if (e is ApiError && e.code == 404) {
                            "没发出去：电脑端还没有这个接口，请把电脑端更新到 0.1.30 以上"
                        } else {
                            e.message ?: e.javaClass.simpleName
                        }
                    )
                }
            } finally {
                diagBusy = false
            }
        }
    }

    /** 回前台/启动时：有没报过的异常退出就自动报一次（**每个进程只自动一次**，不是每次回前台都发） */
    private fun maybeReportExits() {
        if (autoReported) return
        autoReported = true
        scope.launch {
            // 每一步都留痕：“为什么没自动报”得能回答，不能让我只能猜（15:12 那次就只能猜）
            val latest = withContext(Dispatchers.IO) { Diagnostics.latestNotable(prefs.appContext) }
            if (latest == null) {
                AppLog.w("自动上报没做：这台近期没有值得看的退出记录")
                return@launch
            }
            if (latest.first <= prefs.lastExitReportedAt) {
                AppLog.w("自动上报没做：最近异常退出（${latest.second}）已经报过了")
                return@launch
            }
            AppLog.w("自动上报：发现未上报的异常退出（${latest.second}）")
            reportDiagnostics(manual = false)
        }
    }

    // —— 生命周期 ——

    fun start() {
        if (!prefs.paired) {
            connected = false
            return
        }
        if (prefs.baseUrl.isBlank()) {
            // 设备记录还在（token 有效）却没有了地址：哪儿也去不去。
            // 与其让他停在主界面上看「0 个对话 + 一串英文报错」，不如直接回连接页并说清楚要做什么。
            connected = false
            connectError = "上次保存的电脑地址不在了，请重新填一次：电脑上「设置 → 手机接入」最上面那串，原样复制过来就行"
            return
        }
        connected = true
        toldForeground = true
        startWatchdog()
        // 连上了再顺手看一眼：上次要是异常退出过，就把它补给电脑（只自动一次）
        maybeReportExits()
        // 先把自己那条流关掉，再清池：`evictConnections()` 会把承载事件流的连接一起丢掉，
        // 于是旧秩序「evict 先跑」就会把还在跳的流杀成 `stream was reset: CANCEL`，
        // 事件循环把它当成「事件流断开」→ 界面刷一下「轮询模式」（2026-12-12 他报的「一会轮询一会已连接」就是这个）。
        closeStreamForRestart()
        // 回到前台：网络可能已经换了（WiFi ↔ 4G），池里那些半开连接只会让每个请求都先等满超时
        api.evictConnections()
        refreshState()
        refreshLibrary()
        // 关键：事件不会重放，回前台必须把当前会话整份补拉一次，
        // 否则后台期间生成的消息永远看不到（要等用户自己发一条才被顶出来）
        resyncAfterGap()
        startEventLoop()
    }

    /** 我们自己要重建这条流。标一下，事件循环就知道「这不是隧道断了」 */
    private var closingStream = false

    private fun closeStreamForRestart() {
        closingStream = true
        eventJob?.cancel()
        eventJob = null
        tickerJob?.cancel()
        tickerJob = null
        api.cancelStream()
    }

    fun stop() {
        toldForeground = false
        // 浮窗开着 = 他明确要求“这台在被远程操控”（前台服务在，进程不会被冻结）。
        // 这里照常停循环的话，他在用别的 App 时我一条指令都发不动（他 17:00 让我“给千问点赞”撞到的就是这条）。
        // 关掉浮窗（服务 onDestroy 写 controlOn=false）就回到省电默认。
        if (controlOn) return
        eventJob?.cancel()
        tickerJob?.cancel()
        eventJob = null
        tickerJob = null
    }

    /**
     * 两个循环还在不在。**这就是“这台现在收不收得到推送”的唯一真凭据**。
     * 不另记一个「心跳时刻」：job 的 `isActive` 就是心跳本身，再存一个时间戳只会多一个会过期的状态。
     * 为什么需要它：`connected` 是个布尔，`stop()` 把两个 job 取消了却不会改它（也不会改 `lastSyncAt`），
     * 于是状态行会一路落到「已同步」（2026-12-12 21:5x 实测：到 56454 的 socket 是 0 条，界面却写「已同步」，
     * 而他点一下那颗按钮才有连接）——同“状态行不许停在「已连接」”那一类，只是换了形状。
     */
    val loopsAlive: Boolean get() = eventJob?.isActive == true || tickerJob?.isActive == true

    /**
     * 看门狗用：循环不在了就重新拉起。**必须在主线程调**（那两个 job 挂在主作用域上）。
     * 不拉 `retrySync()`：它要丢连接池、补拉会话（网络）；这里只是把循环接上，不碰网络。
     */
    fun ensureLoops(from: String = "看门狗") {
        if (loopsAlive) return
        // 日志里要说是哪个看门狗发现的：一个在服务里、一个在进程里，它们能在的场景不一样
        AppLog.w("看门狗（$from）：两个循环都不在了 → 重新拉起（不是重建连接，网络没在这里）")
        startEventLoop()
    }

    /**
     * 远程浮窗在不在。由 `ControlService` 自己写（onCreate 置 true / onDestroy 置 false），
     * 它是“这台正在被远程操控”的唯一凭据——`stop()` 读它，界面也只读它（不要再去数服务）。
     * 不存到 Prefs：重启后不自动带回来，不要替他留一个看不见的开关。
     */
    var controlOn by mutableStateOf(false)

    /**
     * “现在这台**本该**能被驱动”。抽成一个真函数给两处用（状态行的红档、进程级看门狗），
     * 否则两边各写一套“前台/浮窗”的分支，就会出现一边报警一边不报警。
     * 后台又不开着浮窗 = 设计内的省电（他看不见界面），不算“本该”。
     */
    val shouldReachDesktop: Boolean get() = toldForeground || controlOn

    /**
     * 浮窗要贴的两行：标题（哪个会话）+ 「我现在要做什么」。
     * **浮窗不自己算状态**：连接那一档也只读 `isDown()`（状态行只有一个真函数那条在这里同样适用）。
     * 文案跟会话页用同一套（“执行命令 · X” 就是 ChatScreen 里那句），不要开第二套词。
     */
    fun controlLines(): Pair<String, String> {
        val id = chatPaneId ?: return "远程浮窗" to "先在手机上打开一个对话"
        val title = panes.find { it.id == id }?.title?.ifEmpty { "未命名会话" } ?: "这个会话已经不在电脑上了"
        if (isDown()) return title to "连不上电脑 · 会自动重连"
        val lv = chat(id).live
        val running = lv.tools.lastOrNull { it.status == "running" }
        val doing = when {
            // 先判新鲜度，再判内容：一个旧值配上「我在做什么」的说法比一句空话更坏（它会让我以为自己还在动）
            lv.streaming && System.currentTimeMillis() - chat(id).liveAt > LIVE_STALE_MS ->
                "拿不到我这边的实时状态 · 在重试"
                // 工具在跑的时候先说工具：那才是“我现在在做什么”（生成中的正文常常只是工具前的铺垫）
            running != null -> "执行命令 · ${running.name}"
            lv.streaming -> if (lv.text.isNotBlank()) "正在生成回复…" else "正在想…"
            else -> "空闲 · 你说一句我就开始"
        }
        return title to doing
    }

    /** 浮窗上的「停止」= 打断这一步（不是清空输入，也不是关掉浮窗） */
    fun controlStopTask() {
        val id = chatPaneId ?: return toast("没打开对话")
        scope.launch { runCatching { api.abort(id) }.onFailure { surface(it) } }
    }

    /** 浮窗里的输入 = 纠偏：`queue=true` → `streamingBehavior:'steer'`，排在这一步之后，不打断他正在跑的活 */
    fun controlSendNote(text: String) {
        val id = chatPaneId ?: return toast("没打开对话")
        send(id, text, emptyList(), queue = true, interrupt = false)
    }

    /**
     * 掉线（含「两个循环停摆」）：曾经成功同步过、但已经 [STALLED_MS] 没有任何一次成功同步。
     * 两处状态行（顶栏 `syncLabel()` 与「我的」页）都问这一个，别再各写一套判据。
     * 从没成功过时不算掉线（那种情况顶栏已有「同步中…」的说法，别两处各说一半）。
     *
     * **必须由看门狗写回，不能留给界面现算**：Compose 只在状态变化时重组，而「已经很久没同步成功」
     * 恰恰没有任何状态在变——光读 `currentTimeMillis()`，那一行会永远停在第一次算出来的结果上。
     * （2026-12-11 先写成 `fun stalled(): Boolean` 的一版，实测根本不会自己改口，才改成现在这样。）
     */
    var stalledUi by mutableStateOf(false)
        private set

    private fun computeStalled() {
        val stale = connected && lastSyncAt > 0L && System.currentTimeMillis() - lastSyncAt > STALLED_MS
        if (stalledUi != stale) stalledUi = stale
    }

    /**
     * 状态行读这个（别只读 `stalledUi`）。两半各管一头：
     * `stalledUi` 让「没有任何状态变化」的停摆也能自己变红（只能由自检写回来）；
     * 后半段读 `lastSyncAt` = 订阅它，于是**任何一次成功同步都会立刻把红色去掉**，不用等下一轮自检。
     */
    fun showStalled(): Boolean = stalledUi && System.currentTimeMillis() - lastSyncAt > STALLED_MS

    /**
     * 看门狗。**不能拿 onStart/onStop 当「该不该在跑」的唯一事实来源**：这次线上查到的故障就是
     * `stop()` 取消了两个 job、而配套的 `start()` 一直没来——唯一的重启入口在那个回调里，
     * 于是 App 永久不轮询、不重连、不报错（所有失败路径都要求「请求真的发出去了」）。
     * 「我现在可见吗」改问自己的任务列表（`getAppTasks`）：真的在后台时它说不不可见，
     * 所以不会把「后台省电停掉」这条设计好的路径误判成「该拉起」——那条要保持原样。
     */
    private fun startWatchdog() {
        if (watchdogOn) return
        watchdogOn = true
        mainHandler.postDelayed(object : Runnable {
            override fun run() {
                try {
                    computeStalled()
                    if (prefs.paired && eventJob?.isActive != true) {
                        if (taskVisible()) {
                            AppLog.w("看门狗：任务可见却没有事件流，重新拉起连接")
                            api.evictConnections()
                            startEventLoop()
                        } else if (toldForeground) {
                            // 两边对不上（回调说在前台，任务说不可见）：不猜，只留痕——
                            // 这次的教训就是「没有痕」比「多一条日志」贵得多
                            logOncePerMinute("看门狗：回调说在前台但任务不可见，这一轮不动")
                        }
                    }
                } catch (e: Exception) {
                    AppLog.w("看门狗这一轮没看成", e)
                }
                mainHandler.postDelayed(this, WATCHDOG_MS)
            }
        }, WATCHDOG_MS)
    }

    /** 查不到就答「不可见」：宁可这一轮什么都不做，也不要因为一次查询失败就在后台把连接拉起来 */
    private fun taskVisible(): Boolean = try {
        val am = prefs.appContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        am.appTasks.any { it.taskInfo.isRunning && it.taskInfo.isVisible }
    } catch (_: Exception) {
        false
    }

    /** 失败必须留痕（以前这条路径一点痕都没有，线上才查不出原因）；但没网时不能每 5 秒刷一条 */
    private fun logOncePerMinute(what: String, e: Throwable? = null) {
        val now = System.currentTimeMillis()
        if (now - lastErrLogAt < ERR_LOG_GAP_MS) return
        lastErrLogAt = now
        if (e != null) AppLog.w(what, e) else AppLog.w(what)
    }

    private var lastPairCode = ""

    fun reconnect(url: String, code: String, onDone: (Boolean) -> Unit) {
        connecting = true
        connectError = ""
        if (code.isNotBlank()) lastPairCode = code.trim()
        scope.launch {
            val saved = prefs.baseUrl
            prefs.baseUrl = url
            var pairedOk = false
            try {
                withContext(Dispatchers.IO) { api.pair(code) }
                pairedOk = true
                prefs.paired = true
                unpaired = false
                lastPairCode = ""
                connected = true
                prefs.lastPaneId = ""
                start()
                onDone(true)
            } catch (e: Exception) {
                // 只在**配对本身没成**时才把地址恢复原样。以前是无条件回滚：一旦「退出配对」把地址清空过，
                // 之后任何异常都会把已配对设备的地址又写回空串——用户看到的就是「进得去界面、什么都读不到、
                // 还冒英文报错」（2026-12-11 真机现场，服务端那边 20:07 还能认证成功，说明网络和 token 都是好的）。
                if (!pairedOk && e !is CertPinNeeded && e !is CertUnknown) prefs.baseUrl = saved
                connectError = when (e) {
                    is ApiError -> e.message ?: "配对失败"
                    else -> e.message ?: "连不上这个地址"
                }
                onDone(false)
                if (e is CertPinNeeded || e is CertUnknown) surface(e)
            } finally {
                connecting = false
            }
        }
    }

    fun leave() {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.leave() }
            } catch (_: Exception) {
            }
            stop()
            prefs.forget()
            prefs.paired = false
            // 退出配对**不动**会话缓存：这套 App 还在调试期，反复配对是常事，
            // 一退就清等于自搋自己没用。要清有「我的 → 会话缓存 → 清空」，或关掉开关。
            connected = false
            panes = emptyList()
            chats.clear()
            chatPaneId = null
        }
    }

    // —— 事件流与轮询 ——

    private fun startEventLoop() {
        eventJob?.cancel()
        tickerJob?.cancel()
        // 连上第一条事件之前别按「静默超时」算，否则刚进来会闪一下「轮询模式」
        lastEventAt = System.currentTimeMillis()
        eventJob = scope.launch {
            while (isActive) {
                val ok = try {
                    withContext(Dispatchers.IO) {
                        api.events { event, data -> onEvent(event, data) }
                    }
                } catch (e: Exception) {
                    if (e is ApiError && e.code == 401) {
                        handleUnpaired()
                        break
                    }
                    // 只给「真故障」留痕。两种不算：作业已经取消（我们不要了）、以及我们自己 `cancelStream()` 杀的。
                    // 以前这两种也写成「事件流断开，降级轮询」，今天两次排查都被它带偏。
                    if (isActive && !closingStream) {
                        AppLog.w("事件流断开，降级轮询", e)
                    }
                    false
                }
                closingStream = false
                streamingBySse = false
                if (!isActive) break
                // 这条流结束了（报错 / 服务端关闭 / 读超时）：先把落下的补回来，再重连
                resyncAfterGap()
                if (!ok) {
                    delay(2000)
                }
            }
        }
        tickerJob = scope.launch {
            while (isActive) {
                delay(TICK_MS)
                val quiet = System.currentTimeMillis() - lastEventAt
                if (quiet > IDLE_TO_POLL_MS) {
                    // 一上来 lastEventAt 还是 0，别把「刚启动」当成「流断了」
                    // 「实时/轮询」不再作为界面状态（那是实现细节，而且每次回前台都会抖一下），
                    // 但真要查「这条隧道能不能撑住 SSE」，得有个地方说一声：只写日志，并且只在真的转过去那一次写。
                    if (streamingBySse) logOncePerMinute("事件流静默 ${quiet / 1000}s，本轮改用整份拉")
                    streamingBySse = false
                    // 流看起来死了：整份重拉一次
                    pollOnce(full = true)
                    // **只降级不重建 = “能同步、不能驱动”不自愈**：今天两次卡在这里（手机明明在同步、屏幕上绿点也亮，
                    // 但 `/api/local/devices` 是空的，任何指令都递不外去），最后还是靠用户点/我换 adb 才恢复。
                    // 这里的 quiet 是**真信号不是“空闲”**：`: ping` 也走 onEvent（`when` 之前就更新了 lastEventAt），
                    // 所以流活着就一定每 15 秒刷新它；安静到 90s 以上 = 连心跳都没了，重建不会拆掉健康的流。
                    // 自己也要限速：一次网络抖动别让循环拆十几次连接。
                    if (connected && quiet > STREAM_REBUILD_MS &&
                        System.currentTimeMillis() - lastStreamRebuildAt > STREAM_REBUILD_MS
                    ) {
                        lastStreamRebuildAt = System.currentTimeMillis()
                        AppLog.w("事件流静默 ${quiet / 1000}s（连心跳都没有）：主动重建连接")
                        closeStreamForRestart()
                        startEventLoop()
                    }
                } else {
                    streamingBySse = true
                    // SSE 活着也要对账：事件丢了是静默的，不会报错
                    pollOnce(full = false)
                }
            }
        }
    }

    /** @return false 表示要断开重连 */
    private fun onEvent(event: String, data: JSONObject): Boolean {
        lastEventAt = System.currentTimeMillis()
        streamingBySse = true
        lastSyncAt = System.currentTimeMillis()
        clearOffline()
        when (event) {
            "hello" -> {
                permissions = dev.pistudio.remote.net.Permissions.from(data.optJSONObject("permissions"))
                mergePanes(data.optJSONArray("panes"))
            }

            "pane" -> data.optJSONObject("pane")?.let { pane ->
                val info = PaneInfo.from(pane)
                val next = panes.filterNot { it.id == info.id } + info
                panes = next.sortedByDescending { it.updatedAt }
            }

            "pane-removed" -> {
                val id = data.optString("paneId")
                panes = panes.filterNot { it.id == id }
                if (chatPaneId == id) chatPaneId = null
            }

            "live" -> {
                val id = data.optString("paneId")
                // 用 LiveState.from 统一解析：以前这里手工构造，漏了 speeds 字段，
                // 导致桌面端明明在广播速率、手机上永远不显示（工具状态也被硬编码成 running）。
                val live = LiveState.from(data)
                chat(id).live = live
            }

            "messages" -> {
                val id = data.optString("paneId")
                val list = data.optJSONArray("messages")
                if (list != null) {
                    val msgs = (0 until list.length()).mapNotNull { i ->
                        list.optJSONObject(i)?.let { Msg.from(it) }
                    }
                    // 缓存要读写文件，丢到 IO 线程去做
                    scope.launch {
                        val (merged, cached) = withContext(Dispatchers.IO) { mergeCache(id, msgs) }
                        applyMessages(chat(id), merged, cached)
                    }
                }
            }

            // 电脑下的一条设备指令（第 2 层）。**必带回执**，哪怕做不到也要回——
            // 没回执电脑只能等满超时，那是最难查的一种失败（它看不出“手机根本没收到”还是“做完了但发丢了”）。
            "device-cmd" -> {
                val id = data.optString("id")
                val action = data.optString("action")
                val args = data.optJSONObject("args") ?: org.json.JSONObject()
                if (id.isNotEmpty() && action.isNotEmpty()) {
                    scope.launch {
                        // 整段都必须在 IO 上：上一版只把执行包了 IO，`api.deviceResult` 留在主线程，
                        // 真机直接 `NetworkOnMainThreadException`（15:47：手机执行成功了、回执一个也没送达）。
                        // 这条能被看见只因为当时多写了一行日志，否则只能猜“手机没回话”。
                        withContext(Dispatchers.IO) {
                            val result = DeviceCmd.run(prefs.appContext, action, args)
                            // 回执发不出去 = 电脑只能等满超时，而**动作的结果就永远丢了**。
                            // 16:12 真发生过一次：手机把 `ui` 做完了（2.3 秒），一个 frp 域名解析失败就把结果吞了。
                            // 动作已经做了，不能因为“刚好网络抖一下”丢弃它，所以重试三次再放弃。
                            var sent = false
                            var lastError: Throwable? = null
                            for (attempt in 0 until 3) {
                                try {
                                    api.deviceResult(id, result)
                                    sent = true
                                    break
                                } catch (t: Throwable) {
                                    lastError = t
                                    if (attempt < 2) delay(1000L * (attempt + 1))
                                }
                            }
                            if (!sent) AppLog.w("设备指令的回执三次都没发出去（$action）", lastError)
                        }
                    }
                }
            }

            "ui" -> {
                val id = data.optString("paneId")
                val request = data.optJSONObject("request")
                if (request != null) {
                    chat(id).ui = UiRequest(
                        id = request.optString("id"),
                        method = request.optString("method"),
                        title = request.optString("title"),
                        message = request.optString("message"),
                        options = request.optJSONArray("options")?.let { arr ->
                            (0 until arr.length()).map { arr.optString(it) }
                        } ?: emptyList(),
                        placeholder = request.optString("placeholder"),
                        prefill = request.optString("prefill")
                    )
                }
            }

            // 3.0.35：另一端答完了要把这张卡片收掉。以前只有“本地自己答了”才清，
            // 所以电脑上点了手机还挂（手机点了电脑也挂）——同一个 bug 的两个方向。
            "ui-resolved" -> {
                val id = data.optString("paneId")
                val reqId = data.optString("id")
                val cur = chat(id).ui
                if (cur != null && cur.id == reqId) chat(id).ui = null
            }

            "notice" -> toast(data.optString("message"))
        }
        return true
    }

    private fun mergePanes(array: org.json.JSONArray?) {
        if (array == null) return
        val list = (0 until array.length()).mapNotNull { i ->
            array.optJSONObject(i)?.let { PaneInfo.from(it) }
        }
        if (list.isNotEmpty()) panes = list.sortedByDescending { it.updatedAt }
    }

    /** 轮询兜底：状态 + 当前对话的 live/消息 */
    private fun pollOnce(full: Boolean) {
        scope.launch {
            // /api/state 很便宜（几个 pane），拿它当「有没有新东西」的错错器
            val fresh = try {
                withContext(Dispatchers.IO) { api.state() }
            } catch (e: Exception) {
                markOffline()
                return@launch
            }
            panes = fresh.panes.sortedByDescending { it.updatedAt }
            permissions = fresh.permissions
            prefs.deviceLabel = fresh.device.name
            clearOffline()
            connected = true
            lastSyncAt = System.currentTimeMillis()
            val paneId = chatPaneId ?: return@launch
            val pane = panes.firstOrNull { it.id == paneId } ?: return@launch
            val state = chat(paneId)
            // SSE 正常、也没新东西 → 不必拉整份消息（大会话几百条，不能每 5 秒拉一次）
            if (!full && pane.updatedAt <= state.seenUpdatedAt) {
                // 但「没有新消息」≠「不需要 live」：正在想/正在跑工具不改 updatedAt，
                // 而不在流上的时候 live 只能靠拉（它很便宜，就一个 pane 的几个字段）。
                // 不补这一句，浮窗的状态行会停在最后一次 SSE 推过来的那一刻（2026-12-12 18:15 他看到的）。
                if (!streamingBySse) {
                    // 不弹提示 ≠ 不留日志：没有这一行，下次就只能靠“他看到浮窗动不动”来判这条路有没有跑（16:25 就是这个教训）。
                    logOncePerMinute("不在流上 → live 这一轮靠整份拉（浮窗状态行还在动就是它）")
                    runCatching { state.live = withContext(Dispatchers.IO) { api.live(paneId) } }
                }
                return@launch
            }
            try {
                val (msgs, cached) = withContext(Dispatchers.IO) { fetchMessages(paneId) }
                state.live = withContext(Dispatchers.IO) { api.live(paneId) }
                applyMessages(state, msgs, cached)
                // 取两者较大的：状态拉完与新消息之间可能又插了一条，
                // 拿小的会导致下一轮又判成「落后」，无限重拉
                state.seenUpdatedAt = maxOf(pane.updatedAt, msgs.lastOrNull()?.timestamp ?: 0L)
                state.loadedOnce = true
            } catch (e: Exception) {
                // 轮询失败不弹提示：断网时每 5 秒都会进来这里。**但不弹提示 ≠ 不留日志**
                logOncePerMinute("轮询失败（不弹提示，每分钟最多记一条）", e)
                markOffline()
            }
        }
    }

    // —— 状态与库 ——

    fun refreshState(silent: Boolean = false) {
        scope.launch {
            syncing = true
            try {
                val state = withContext(Dispatchers.IO) { api.state() }
                panes = state.panes.sortedByDescending { it.updatedAt }
                permissions = state.permissions
                prefs.deviceLabel = state.device.name
                clearOffline()
                connected = true
                lastSyncAt = System.currentTimeMillis()
            } catch (e: Exception) {
                markOffline()
                if (!silent) surface(e)
            } finally {
                syncing = false
            }
        }
    }

    /**
     * 补拉：事件流不会重放断线期间的事件，所以每次「重连 / 回前台」都得整份拉一次，
     * 否则就是用户报的那个现象：会话停在离开前的那一条，发条新消息才「刷」地一下全出来。
     */
    fun resyncAfterGap() {
        refreshState(silent = true)
        val paneId = chatPaneId ?: return
        scope.launch {
            val state = chat(paneId)
            try {
                val (msgs, cached) = withContext(Dispatchers.IO) { fetchMessages(paneId) }
                state.live = withContext(Dispatchers.IO) { api.live(paneId) }
                applyMessages(state, msgs, cached)
                state.loadedOnce = true
                val pane = panes.firstOrNull { it.id == paneId }
                state.seenUpdatedAt = maxOf(pane?.updatedAt ?: 0L, msgs.lastOrNull()?.timestamp ?: 0L)
                clearOffline()
                lastSyncAt = System.currentTimeMillis()
            } catch (e: Exception) {
                // 不弹提示：回前台时可能真的还没网，轮询会继续试。同样要留痕
                logOncePerMinute("回前台补拉失败（轮询会继续试）", e)
                markOffline()
            }
        }
    }

    /**
     * 顶栏那枚状态文字。判据只用「最近一次成功对账的时间」：
     * 对账每 5 秒一次（pollOnce），所以「已同步」是真能说「服务端最新的我拿到了」；
     * 别拿 streamingBySse 当判据——SSE 安静超过 40 秒就会标成轮询，那样会永远显示「同步中」。
     */
    fun syncLabel(): String = when (syncSeverity()) {
        2 -> "连不上电脑 · 点按重试"
        1 -> "同步中…"
        else -> "已同步"
    }

    /**
     * 状态行的颜色档位：0 正常 / 1 待定 / 2 断。**和 `syncLabel()` 共用一份判据**，
     * 否则「我的」页自己再算一套就会出现顶栏说「已同步」、下面说「轮询模式」那种两张嘴（本次就是这个）。
     */
    fun syncSeverity(): Int = when {
        // **循环没了 = 现在什么都收不到**，可 `connected` 还是 true、`lastSyncAt` 也是新的 → 下面全部不命中，
        // 会一路落到 `else -> 0` 显示「已同步」。只在**本该能被驱动**的时候算红：浮窗开着（他要求这台在被远程操控）
        // 或 App 在前台。后台关掉界面、浮窗也没开那种是设计内的省电（他也看不见），不报。
        !loopsAlive && shouldReachDesktop -> 2
        // 这里读 `isDown()` 而不是 `offline`：一次 1-2 秒的抖动不该红成“要你点一下”（16:25）
        isDown() || showStalled() -> 2
        // `syncing` 保留：正在主动同步时说「同步中…」比说「已同步」准确（原顶栏就是这三条）
        // `offline` 落在这一档：宽限期内的说法是“还不确定”，既不是“已同步”也不是“断了”
        syncing || offline || lastSyncAt == 0L || System.currentTimeMillis() - lastSyncAt > 20_000 -> 1
        else -> 0
    }

    /** 用户点「连接中断」那一行：丢掉旧连接、立刻重连 + 补拉 */
    fun retrySync() {
        api.evictConnections()
        resyncAfterGap()
        startEventLoop()
    }

    fun refreshLibrary() {
        if (libraryLoading) return
        libraryLoading = true
        scope.launch {
            try {
                library = withContext(Dispatchers.IO) { api.library() }
                clearOffline()
            } catch (e: Exception) {
                surface(e)
            } finally {
                libraryLoading = false
            }
        }
    }

    // —— 打开/新建/关闭对话 ——

    fun openSession(file: String, cwd: String, title: String) {
        scope.launch {
            try {
                val paneId = withContext(Dispatchers.IO) { api.openSession(file, cwd, title) }
                if (paneId.isNotEmpty()) enterChat(paneId)
                refreshState(silent = true)
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun newSession(projectId: String) {
        scope.launch {
            try {
                val paneId = withContext(Dispatchers.IO) { api.newSession(projectId) }
                if (paneId.isNotEmpty()) enterChat(paneId)
                refreshState(silent = true)
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun enterChat(paneId: String) {
        chatPaneId = paneId
        prefs.lastPaneId = paneId
        val state = chat(paneId)
        refreshContext(paneId)
        if (state.loadedOnce) return
        state.loading = true
        scope.launch {
            try {
                val (list, cached) = withContext(Dispatchers.IO) { fetchMessages(paneId) }
                applyMessages(state, list, cached)
                state.live = withContext(Dispatchers.IO) { api.live(paneId) }
                state.loadedOnce = true
                state.seenUpdatedAt = maxOf(
                    panes.firstOrNull { it.id == paneId }?.updatedAt ?: 0L,
                    state.messages.lastOrNull()?.timestamp ?: 0L
                )
            } catch (e: Exception) {
                surface(e)
            } finally {
                state.loading = false
            }
            loadModels(paneId)
        }
    }

    /**
     * 菜单里的「重新读取消息」：**强制**再读一次，不做"已经读过就算了"。
     *
     * 2026-12-09：这条以前直接调 [enterChat]，而 enterChat 里有一句 `if (state.loadedOnce) return`——
     * 会话只要打开过就直接返回，只刷了顶部那行上下文占用。从聊天页里点这条时会话必然已经打开，
     * 所以整件事等于没发生（用户报「怎么感觉没实装」，是对的）。
     * 为什么另写一个方法而不是把 enterChat 的早返回去掉：那句早返回是"切回来看过的会话不要重复拉一遍"，
     * 是有意的（每次切换都拉几百条反而卡），要强制重读是另一个动作。
     * 读完一定要有回执：按钮点了没反应是最容易被当成"没做"的一类（12-07「检查更新点了没反应」同一课）。
     */
    fun reloadChat(paneId: String) {
        val state = chat(paneId)
        chatPaneId = paneId
        state.loading = true
        refreshContext(paneId)
        scope.launch {
            try {
                val (list, cached) = withContext(Dispatchers.IO) { fetchMessages(paneId) }
                applyMessages(state, list, cached)
                state.live = withContext(Dispatchers.IO) { api.live(paneId) }
                state.seenUpdatedAt = maxOf(
                    panes.firstOrNull { it.id == paneId }?.updatedAt ?: 0L,
                    state.messages.lastOrNull()?.timestamp ?: 0L
                )
                val extra = if (cached > 0) "，本机补回 $cached 条更早的" else ""
                toast("已重新读取 · ${state.messages.size} 条$extra")
            } catch (e: Exception) {
                surface(e)
            } finally {
                state.loading = false
            }
        }
    }

    /**
     * 手机上要的「刷新会话」：让**电脑**把这个对话重新加载一遍（停掉它的 pi 进程再按原会话文件拉起来，
     * 顺带重读技能与模型配置），手机这边跟着重读一次。
     *
     * 2026-12-09：用户先报「重新读取消息没实装」，我做成"只重拉列表"之后他说清楚要的是桌面端那个
     * 「重新加载对话」。两件事别混：那条只让手机重新拉，这条让电脑重新读一遍磁盘上的会话文件。
     * 需要电脑端 0.1.24+（`/api/pane/reload`）；旧电脑端回 404 就说清要更新电脑端——
     * **不要偷偷退回"只重拉列表"**：用户点的是「重新加载」，做了另一件事又不说是最坏的。
     * 正在生成时不发：重载会把这一步的活掐掉，那是不可逆的打断，得让他自己先按停止。
     * 电脑重启一个大会话可能超过手机 30 秒的读超时：**超时不算失败**，等几秒再拉一次，
     * 真失败会由那一次拉取自己把错误显示出来。
     */
    fun reloadSession(paneId: String) {
        if (panes.firstOrNull { it.id == paneId }?.streaming == true) {
            toast("这一步还在生成中，先停止再重新加载")
            return
        }
        toast("正在电脑上重新加载…")
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.reloadPane(paneId) }
                delay(1500)
                reloadChat(paneId)
            } catch (e: Exception) {
                when {
                    e is ApiError && e.code == 404 ->
                        toast("电脑端没有这个动作，先在电脑上更新 Pi Studio（0.1.24 起）")
                    e is java.net.SocketTimeoutException -> {
                        toast("电脑还在重新加载，等它起来我再拉一次")
                        delay(6000)
                        reloadChat(paneId)
                    }
                    else -> surface(e)
                }
            }
        }
    }

    fun closeChat() {
        chatPaneId = null
    }

    /**
     * 拉一次上下文占用。只在进会话与生成中调用（生成中每 5 秒），空闲时不轮询 ——
     * 旧版桌面端没这个接口，失败就保持 null，界面不显示那一行。
     */
    fun refreshContext(paneId: String) {
        val state = chat(paneId)
        scope.launch {
            val info = withContext(Dispatchers.IO) { api.contextStats(paneId) }
            if (chatPaneId == paneId && info != null) state.contextInfo = info
        }
    }

    fun closePane(paneId: String) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.closePane(paneId) }
                panes = panes.filterNot { it.id == paneId }
                if (chatPaneId == paneId) chatPaneId = null
                toast("电脑上已关闭这个对话")
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    // —— 发送 ——

    fun send(paneId: String, text: String, images: List<Pair<String, String>>, queue: Boolean, interrupt: Boolean) {
        val state = chat(paneId)
        if (state.sending) return
        if (text.isBlank() && images.isEmpty()) return
        state.sending = true
        val imageUris = images.map { "data:${it.second};base64,${it.first}" }
        val stamp = System.currentTimeMillis()
        val optimistic = Msg(
            id = "local-" + System.nanoTime(),
            role = "user",
            text = text,
            thinking = "",
            tools = emptyList(),
            images = imageUris,
            timestamp = stamp,
            input = 0,
            output = 0,
            cost = 0.0,
            noteKind = "",
            // 必须算指纹！这里以前没写 → key 用默认值空串 → 列表 key 变成 `"m:"`，
            // 生成中连发两条（排队那条路）就有两个 `"m:"` → LazyColumn 直接崩，16:45 他看到的闪退就是它。
            // 用与别处同一个 `Msg.keyOf`，不开特例：一条消息的身份只有一套算法。
            key = Msg.keyOf("user", stamp, text, "", emptyList(), imageUris)
        )
        val before = state.messages
        state.pending = state.pending + optimistic
        state.messages = before + optimistic
        scope.launch {
            try {
                val mode = withContext(Dispatchers.IO) {
                    api.prompt(paneId, text, images, queue, interrupt)
                }
                prefs.setDraft(paneId, "")
                when (mode) {
                    "steer" -> toast("已排进当前这一步")
                    "followUp" -> toast("这一步结束就发")
                }
                // 立刻回读一次，服务端事件可能比回执慢
                val (list, cached) = withContext(Dispatchers.IO) { fetchMessages(paneId) }
                applyMessages(state, list, cached)
            } catch (e: Exception) {
                // 没发出去：把原文退回输入框，撤掉乐观气泡
                state.messages = before
                state.pending = state.pending.filter { it.id != optimistic.id }
                surface(e)
            } finally {
                state.sending = false
            }
        }
    }

    /**
     * 服务端回读可能比手机慢一拍：刚发出去的那条还在路上，列表里暂时没有它。
     * 直接覆盖会把乐观气泡吞掉（就是「发送后消息不显示」那个坑），
     * 所以合并：服务端列表 + 还没被服务端确认的本地气泡。
     */
    private fun applyMessages(state: ChatState, server: List<Msg>, cached: Int = 0) {
        val kept = state.pending.filter { local ->
            !server.any { it.role == "user" && it.text.trim() == local.text.trim() }
        }
        state.pending = kept
        state.messages = if (kept.isEmpty()) server else server + kept
        state.cachedCount = cached
        state.loadedOnce = true
    }

    // —— 本机缓存 ——

    /**
     * 本机记录的分组键：**就是会话文件路径本身**。
     * 2026-12-08 改：以前是「电脑地址 + 路径」，理由是不让两台电脑的同名路径混在一起——
     * 方向对，选错了身份：地址是**会变的**（重连、换隧道、换端口都会变），一变整份本机记录
     * 就查不到了，用户「明明收到过却翻不到」。现在把身份放进文件内部（文件头记路径，
     * 认领时再按消息指纹核对），键里不再出现地址。见 [SessionCache] 的注释。
     */
    private fun cacheKeyOf(paneId: String): String =
        panes.firstOrNull { it.id == paneId }?.sessionFile ?: ""

    /** 服务端列表 + 本机缓存合并（读写文件，调用方要在 IO 线程里） */
    private fun mergeCache(paneId: String, fresh: List<Msg>): Pair<List<Msg>, Int> =
        cache.merge(cacheKeyOf(paneId), fresh, prefs.cacheOn)

    private suspend fun fetchMessages(paneId: String): Pair<List<Msg>, Int> =
        mergeCache(paneId, api.messages(paneId))

    /**
     * 缓存开关在 Store 里留一份**可观察**镜像。
     * 开关不能直接读 prefs.cacheOn：SharedPreferences 不是 Compose state，
     * 点一下界面不重组，Toggle 里的 checked 停在旧值，下一次点就把 !true 写回去，
     * 开关从此卡死（实测：pref 一直是 false，开关永远显示开着）。
     */
    var cacheOn by mutableStateOf(prefs.cacheOn)
        private set

    /** 缓存统计（会话数 / 条数 / 字节），给「我的 → 会话缓存」显示 */
    var cacheStats by mutableStateOf(Triple(0, 0, 0L))
        private set

    /** 读缓存目录要碰文件，调用方别站在主线程上 */
    suspend fun refreshCacheStats() {
        cacheStats = withContext(Dispatchers.IO) { cache.stats() }
    }

    /** 开关入口（属性 setter 已经占了 setCacheOn 这个名字，别再撞） */
    fun enableCache(on: Boolean) {
        prefs.cacheOn = on
        cacheOn = on
        if (on) {
            toast("本机缓存已开启")
        } else {
            cache.clear()
            dropCached()
            toast("已关闭并清空本机缓存")
        }
        scope.launch { refreshCacheStats() }
    }

    fun clearCache() {
        cache.clear()
        dropCached()
        toast("本机缓存已清空")
        scope.launch { refreshCacheStats() }
    }

    /** 缓存一清，屏幕上那些只来自缓存的消息也要立刻抹掉，不然提示没了、消息还挂着 */
    private fun dropCached() {
        chats.values.forEach { state ->
            state.cachedCount = 0
            if (state.messages.any { it.fromCache }) {
                state.messages = state.messages.filterNot { it.fromCache }
            }
        }
    }

    fun stop(paneId: String) {
        val state = chat(paneId)
        if (state.aborting) return
        state.aborting = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.abort(paneId) }
            } catch (e: Exception) {
                surface(e)
            } finally {
                state.aborting = false
            }
        }
    }

    fun respondUi(paneId: String, payload: JSONObject) {
        val state = chat(paneId)
        val request = state.ui ?: return
        state.ui = null
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.respondUi(paneId, request.id, payload) }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun cancelUi(paneId: String) = respondUi(paneId, JSONObject().put("cancelled", true))

    // —— 会话治理 ——

    fun renameSession(file: String, name: String, paneId: String?) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.renameSession(file, name, paneId) }
                panes = panes.map { if (it.id == paneId) it.copy(title = name) else it }
                library = library.copy(
                    sessions = library.sessions.map { if (it.file == file) it.copy(title = name) else it }
                )
                toast("已改名")
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun deleteSession(file: String, paneId: String?) {
        scope.launch {
            try {
                // 正开着的会话要先在电脑上关掉，否则 pi 还在往这个文件写
                if (paneId != null) {
                    try {
                        withContext(Dispatchers.IO) { api.closePane(paneId) }
                    } catch (_: Exception) {
                    }
                }
                withContext(Dispatchers.IO) { api.deleteSession(file) }
                library = library.copy(sessions = library.sessions.filterNot { it.file == file })
                panes = panes.filterNot { it.id == paneId }
                if (chatPaneId == paneId) chatPaneId = null
                toast("会话已移进回收站")
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun forkSession(paneId: String, file: String, role: String, timestamp: Long, text: String?) {
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    api.forkSession(file, role, timestamp, text)
                }
                val newFile = result.optString("file")
                val title = result.optString("title")
                val cwd = panes.firstOrNull { it.id == paneId }?.projectPath.orEmpty()
                toast("已分叉出新会话")
                if (newFile.isNotEmpty()) {
                    val newPane = withContext(Dispatchers.IO) { api.openSession(newFile, cwd, title) }
                    if (newPane.isNotEmpty()) enterChat(newPane)
                }
                refreshLibrary()
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun loadModels(paneId: String) {
        scope.launch {
            try {
                val list = withContext(Dispatchers.IO) { api.models() }
                val mine = list.firstOrNull { it.paneId == paneId } ?: return@launch
                val state = chat(paneId)
                state.model = mine.model
                state.thinking = mine.thinking
                state.levels = mine.levels
                state.models = mine.models
            } catch (_: Exception) {
                // 模型列表读不到不影响聊天本身
            }
        }
    }

    fun setModel(paneId: String, key: String) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.setModel(paneId, key) }
                chat(paneId).model = key
                toast("已切换模型")
                loadModels(paneId)
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun setThinking(paneId: String, level: String) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.setThinking(paneId, level) }
                chat(paneId).thinking = level
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    // —— 我的 ——

    fun loadSettings() {
        scope.launch {
            try {
                settings = withContext(Dispatchers.IO) { api.settings() }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun updateSettings(patch: JSONObject, then: (() -> Unit)? = null) {
        scope.launch {
            try {
                settings = withContext(Dispatchers.IO) { api.updateSettings(patch) }
                // 权限只能收紧：服务端会原样返回真实生效值，据此刷新闸门
                permissions = settings!!.permissions
                then?.let { it() }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun loadCapabilities(projectPath: String) {
        scope.launch {
            try {
                capabilities = withContext(Dispatchers.IO) { api.capabilities(projectPath) }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun setCapability(kind: String, id: String, scopeValue: String, enabled: Boolean, projectPath: String) {
        scope.launch {
            try {
                capabilities = withContext(Dispatchers.IO) {
                    api.setCapability(kind, id, scopeValue, enabled, projectPath)
                }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun loadUsage(days: Int = 7) {
        scope.launch {
            try {
                usage = withContext(Dispatchers.IO) { api.usage(days) }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    /**
     * 检查更新。
     *
     * `announce = true` 才是用户主动点的：不管结果如何都给一句话，发现新版直接回调
     * `onNewVersion`（Store 拿不到 Context，开下载由界面做）。进「我的」页那次静默刷新
     * 不能弹 toast，否则一打开页面就连环弹。
     *
     * 以前点完只是把 `update` 换掉：没新版时界面一个字的反馈都没有，用户以为按钮坏了。
     */
    fun checkUpdate(
        versionCode: Int,
        versionName: String = "",
        announce: Boolean = false,
        onNewVersion: ((UpdateInfo) -> Unit)? = null
    ) {
        if (updateChecking) return
        updateChecking = true
        scope.launch {
            try {
                val info = withContext(Dispatchers.IO) { api.update(versionCode) }
                update = info
                if (!announce) return@launch
                when {
                    info.hasUpdate -> {
                        toast("发现新版 ${info.apkName.ifEmpty { "新版" }}，开始下载")
                        onNewVersion?.invoke(info)
                    }

                    info.apkCode <= 0 -> toast("电脑上还没有手机安装包")
                    info.apkCode < versionCode ->
                        toast("电脑上那份是 ${info.apkName}，比本机还旧；先在电脑上更新安装包")

                    else -> toast("当前已是最新版（App ${versionName.ifEmpty { versionCode.toString() }}）")
                }
            } catch (e: Exception) {
                surface(e)
            } finally {
                updateChecking = false
            }
        }
    }

    // —— 文件面 ——

    fun loadFiles(path: String) {
        fileLoading = true
        scope.launch {
            try {
                fileList = withContext(Dispatchers.IO) { api.files(path) }
                filesPath = fileList?.path ?: path
            } catch (e: Exception) {
                surface(e)
            } finally {
                fileLoading = false
            }
        }
    }

    /**
     * 文件页的「往上一层」。返回 true 表示这次返回被用掉了，别再往上传（否则就直接退出应用）。
     * 顺序：正在看文件 → 回列表；否则去上一级目录；已经在项目根 → 取消选择，回到「选择项目」。
     * 上一级用的是服务端给的 parent——它在项目根返回空（服务端用 samePath 判过界），
     * 所以这里既不自己拼路径，也不会越出项目；服务端语义变了只有一处要跟着改。
     */
    fun filesUp(): Boolean {
        if (fileContent != null) {
            closeFile()
            return true
        }
        val list = fileList
        if (filesPath.isEmpty() || list == null) return false
        val up = list.parent
        return if (up.isNotEmpty()) {
            loadFiles(up)
            true
        } else {
            fileList = null
            filesPath = ""
            true
        }
    }

    fun openFile(path: String) {
        scope.launch {
            fileLoading = true
            try {
                fileContent = withContext(Dispatchers.IO) { api.readFile(path) }
            } catch (e: Exception) {
                surface(e)
            } finally {
                fileLoading = false
            }
        }
    }

    fun closeFile() {
        fileContent = null
    }

    fun saveFile(path: String, content: String) {
        scope.launch {
            try {
                fileContent = withContext(Dispatchers.IO) { api.writeFile(path, content) }
                toast("已保存")
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun makeDirectory(path: String) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.makeDirectory(path) }
                loadFiles(fileList?.path ?: "")
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun renameFile(path: String, name: String) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.renameEntry(path, name) }
                loadFiles(fileList?.path ?: "")
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun deleteFile(path: String) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { api.deleteEntry(path) }
                loadFiles(fileList?.path ?: "")
                toast("已移进回收站")
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    suspend fun downloadFile(path: String): ByteArray = withContext(Dispatchers.IO) { api.download(path) }

    suspend fun uploadFile(dir: String, name: String, data: ByteArray) = withContext(Dispatchers.IO) {
        api.upload(dir, name, data)
    }

    // —— 目录与项目 ——

    fun loadDirs(path: String) {
        scope.launch {
            dirListing = null
            try {
                dirListing = withContext(Dispatchers.IO) { api.dirs(path) }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    fun makeDir(path: String, name: String) {
        scope.launch {
            try {
                dirListing = withContext(Dispatchers.IO) { api.makeDir(path, name) }
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    /** 绑定磁盘文件夹：主进程会请桌面渲染进程登记，桌面侧边栏同时多出一项 */
    fun createProject(path: String, onDone: (String) -> Unit) {
        scope.launch {
            try {
                val project = withContext(Dispatchers.IO) { api.createProject(path) }
                refreshLibrary()
                if (project.id.isNotEmpty()) onDone(project.id)
            } catch (e: Exception) {
                surface(e)
            }
        }
    }

    // —— 错误处理 ——

    private fun handleUnpaired() {
        prefs.paired = false
        connected = false
        unpaired = true
        stop()
    }

    private fun surface(e: Throwable) {
        when (e) {
            is CertPinNeeded -> certPrompt = e
            is CertUnknown -> certUnknown = e
            is ApiError -> {
                if (e.code == 401) {
                    handleUnpaired()
                } else {
                    logOncePerMinute("界面报错（有没有地址=${prefs.baseUrl.isNotBlank()}）", e)
                    toast(e.message ?: "操作失败")
                }
            }

            else -> {
                logOncePerMinute("界面报错（有没有地址=${prefs.baseUrl.isNotBlank()}）", e)
                toast(e.message ?: "出错了")
            }
        }
    }

    /**
     * 证书确认后重试。
     * 和 retryWithHttp 同一类坑：只处理了已配对的情况，第一次配对时点「继续并记住」不会有任何反应。
     */
    fun afterCertPinned() {
        certPrompt = null
        if (prefs.paired) {
            connected = true
            start()
        } else if (lastPairCode.isNotBlank()) {
            reconnect(prefs.baseUrl, lastPairCode) { }
        }
    }

    /**
     * 「改用 http 重试」。
     *
     * 之前只处理了「已配对、重连时撞上 TLS」这一种：`if (prefs.paired) start()`。
     * 但这个弹窗**绝大多数时候出现在第一次配对**（用户手填了 https，免费 frp 其实是 TCP 明文），
     * 那时 paired 还是 false，点完只把弹窗关掉，什么都没发生——表现就是「进不去」。
     * 现在：改写地址（保留端口与路径）→ 同步回输入框 → 用刚才那串配对码直接再试一次。
     */
    fun retryWithHttp() {
        val url = prefs.baseUrl
        certUnknown = null
        if (!url.startsWith("https://")) return
        val next = "http://" + url.removePrefix("https://")
        prefs.baseUrl = next
        urlRewrite = next
        if (prefs.paired) {
            start()
        } else if (lastPairCode.isNotBlank()) {
            reconnect(next, lastPairCode) { }
        } else {
            toast("地址已改成 http，把配对码再填一次")
        }
    }
}
