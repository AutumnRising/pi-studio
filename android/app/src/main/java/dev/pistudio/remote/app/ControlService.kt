package dev.pistudio.remote.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.InputEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import dev.pistudio.remote.MainActivity

/**
 * 远程浮窗：半透明状态窗挂在所有 App 之上，显示「我现在要做什么」，旁边一个纠偏输入框 + 一个停止按钮。
 *
 * 为什么要有这个服务（2026-12-12 17:17 他拍定的形状）：他要在我操作他手机的时候**能判断、能纠偏、能打断**，
 * 而这些必须在**我正在用的那个 App 之上**——我们自己的界面做不到（我在驱动别的 App，界面在后台）。
 * 顺带它解掉了第 2 层的真脉：前台服务让进程不被冻结，`Store.stop()` 在浮窗开着时不停两个循环，
 * 所以我在他用别的 App 时也能继续驱动。“后台保活有意不做”不作废：**只在浮窗开着的时候存在**，关掉就 stopSelf。
 *
 * 三条语义（都不发明新的）：输入 = 纠偏（`queue=true` → steer，不打断）；停止 = 打断（`api.abort`）；
 * 文本一律由 `Store.controlLines()` 给——**浮窗不自己算状态**（状态行只有一个真函数那条同样适用于这里）。
 *
 * 为什么用普通 View 不用 Compose：overlay 里跑 Compose 要自己管 ViewModelStoreOwner，为一个三行的窗不值。
 */
class ControlService : Service() {

    private val wm by lazy { getSystemService(WINDOW_SERVICE) as WindowManager }
    private val ui = Handler(Looper.getMainLooper())
    private var root: View? = null
    private var params: WindowManager.LayoutParams? = null
    private var titleView: TextView? = null
    private var statusView: TextView? = null
    private var input: EditText? = null

    /** 上一次贴出去的两行 + 上次刷新通知的时刻：没变就不重设（重设会重排、看着闪） */
    private var lastLines = "" to ""
    private var lastNotified = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        goForeground("远程浮窗", "正在准备…")
        buildOverlay()
        AppLocals.store.controlOn = true
        ui.post(ticker)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // START_STICKY 不行：被系统回收后自动重启会带着一个“没人要求它在”的浮窗回来
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ui.removeCallbacks(ticker)
        root?.let { runCatching { wm.removeView(it) } }
        root = null
        // 服务没了就等于他没再要求“这台在被远程操控”：交还给默认（省电优先，后台不保活）
        AppLocals.store.controlOn = false
        super.onDestroy()
    }

    private var watchdogTicks = 0

    private val ticker = object : Runnable {
        override fun run() {
            render()
            // 看门狗：这条循环是**服务自己的**，不依赖那两个 job 活着，所以它能看见“两个 job 都没了”这件事。
            // 反过来不行：让那两个 job 自己监督自己，就是「用故障的一方去看故障」
            // （3.0.60 的 90s 静默重建挂在 ticker 里，ticker 自己死了它就什么也看不见）。
            // 只在服务活着（= 他明确要求这台在被远程操控）的时候跑，不去抢省电默认的错。
            if (++watchdogTicks >= 15) {
                watchdogTicks = 0
                runCatching { AppLocals.store.ensureLoops("浮窗服务") }   // 主线程（这个 Runnable 就在主 Handler 上）
            }
            ui.postDelayed(this, 1000L)
        }
    }

    private fun dp(v: Float): Int = (v * resources.displayMetrics.density).toInt()

    private fun card(): GradientDrawable = GradientDrawable().apply {
        // 半透明深底：浮在别人 App 上面，浅底会在浅色页面上“糊”掉；这是浮窗，不参与 App 的配色分层
        // 但**不能只给 85%（原来的 `#D9`）**：落在白底文字页上时，背景正文会透过卡片，
        // 浮窗自己那两行白字跟它糊成一堆（2026-12-12 21:13 实拍，`_shots/ol-real.png`）。
        // 不靠“默认位置挑个不压字的地方”解决：位置由用户拖，拖到哪都不该出现读不清；也不改成全不透：
        // 深色浮窗是为了跟页面内容区分（“挂在最上层”），白底会看起来是一体的。
        setColor(Color.parseColor("#F21B1C1F"))
        cornerRadius = dp(14f).toFloat()
    }

    private fun chip(bg: String): GradientDrawable = GradientDrawable().apply {
        setColor(Color.parseColor(bg))
        cornerRadius = dp(9f).toFloat()
    }

    private fun text(label: String, size: Float, color: String): TextView = TextView(this).apply {
        text = label
        textSize = size
        setTextColor(Color.parseColor(color))
        includeFontPadding = false
    }

    private fun buildOverlay() {
        val p = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            // 默认不抢焦点：一弹出来就把他的输入法顶掉是错的（他要打字时才要焦点）。
            // FLAG_NOT_TOUCH_MODAL 是真机报出来的（他 17:52：“他好像截拦了其他浮窗，我动不了系统的小窗功能”）：
            // 没有这个 flag 就是**“摸到我外面也算我的”**——实测 `dumpsys window` 里我这个窗口只有
            // `fl=NOT_FOCUSABLE LAYOUT_IN_SCREEN`（没 NOT_TOUCH_MODAL），而屏幕上的系统小窗、别的浮窗全部被我吞了。
            // 卡片里而我的触摸照常进来（拖动/输入/按钮不受影响），卡片外的交给后面。
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                // 配合上一行：外面的触摸交给后面的窗口，同时我还能收到一个 ACTION_OUTSIDE。
                // 他 17:55：“点窗口外的地方就应该消除指针”——以前只有按发送/停止才收键盘，没有“点外面就收”这条路。
                WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(12f)
            y = dp(96f)
        }
        params = p

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = card()
            setPadding(dp(12f), dp(10f), dp(12f), dp(10f))
        }

        // 顶行：会话名（拖动区）+ 关闭
        val head = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        // setTextSize 的参数单位就是 sp，不要再乘 density（上一行写错在这儿）
        val title = text("远程浮窗", 12f, "#FFEDEDEF")
        title.maxLines = 1
        titleView = title
        val close = text("✕", 15f, "#FFB9BCC1").apply {
            setPadding(dp(10f), dp(2f), dp(2f), dp(2f))
            setOnClickListener { stopNow(this@ControlService) }
        }
        head.addView(title, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        head.addView(close)
        // 拖动只在顶行：整个窗都可拖会让他根本按不到输入框
        head.setOnTouchListener { _, e -> drag(e) }
        box.addView(head)

        val status = text("…", 13f, "#FFFFFFFF").apply {
            maxLines = 5
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(0, dp(6f), 0, 0)
        }
        statusView = status
        box.addView(status)

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(8f), 0, 0)
            gravity = Gravity.CENTER_VERTICAL
        }
        val edit = EditText(this).apply {
            hint = "说一句纠偏…"
            textSize = 13f
            setTextColor(Color.parseColor("#FFFFFFFF"))
            setHintTextColor(Color.parseColor("#FF8A8F98"))
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT
            imeOptions = EditorInfo.IME_ACTION_SEND
            background = chip("#33FFFFFF")
            setPadding(dp(10f), dp(7f), dp(10f), dp(7f))
            // 他要打字了才要焦点：把 NOT_FOCUSABLE 摘掉再弹输入法
            setOnClickListener { takeFocusForInput() }
            setOnEditorActionListener { _, _, _ -> send(); true }
        }
        input = edit
        row.addView(
            edit,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )
        val send = text("纠偏", 13f, "#FFFFFFFF").apply {
            background = chip("#FF4C5BFF")
            setPadding(dp(12f), dp(8f), dp(12f), dp(8f))
            setOnClickListener { send() }
        }
        val stop = text("停止", 13f, "#FFFFFFFF").apply {
            background = chip("#FFB3413C")
            setPadding(dp(12f), dp(8f), dp(12f), dp(8f))
            setOnClickListener {
                AppLocals.store.controlStopTask()
                releaseFocusForInput()
            }
        }
        val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        lp.marginStart = dp(8f)
        row.addView(send, lp)
        val lp2 = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        lp2.marginStart = dp(6f)
        row.addView(stop, lp2)
        box.addView(row)

        root = box
        // 点卡片外面 = 收起键盘、把焦点还给他（上一行那个 flag 才会把这一下递进来）。
        // 返回 false：这只是“顺便看一眼”，不要把事件吃了。
        box.setOnTouchListener { _, e ->
            if (e.action == MotionEvent.ACTION_OUTSIDE) releaseFocusForInput()
            false
        }
        runCatching { wm.addView(box, p) }.onFailure { AppLog.w("浮窗没挂上（大概是没有悬浮窗权限）", it) }
    }

    /** 拖：只在顶行生效，位移直接改 params.x/y */
    private var lastX = 0f
    private var lastY = 0f

    private fun drag(e: InputEvent): Boolean {
        val p = params ?: return false
        when (e) {
            is MotionEvent -> {
                when (e.action) {
                    MotionEvent.ACTION_DOWN -> { lastX = e.rawX; lastY = e.rawY }
                    MotionEvent.ACTION_MOVE -> {
                        p.x += (e.rawX - lastX).toInt()
                        p.y += (e.rawY - lastY).toInt()
                        lastX = e.rawX; lastY = e.rawY
                        clampInsideScreen(p)
                        runCatching { wm.updateViewLayout(root, p) }
                    }
                }
                return true
            }
        }
        return false
    }

        /**
     * 不能让它被拖出屏幕：`params.x/y` 是可以为负的，2026-12-12 18:10 我自己一条 `input swipe`
     * 就把浮窗拖到了屏外——服务还在跑、指令还收得到，但屏幕上找不到它，和消失没区别。
     *
     * 下限不是 0：本机状态栏高 140px，而顶行只有 ~90px，**y=0 会把顶行整条藏到状态栏后面**——
     * 那就抓不住了（从状态栏往下拖只会拉下通知栏），和“拖到屏外”是同一个故障。
     * 所以 x/y 都留一条 `edge`（48dp ≈ 147px，刚好在状态栏下面）：拖到边缘也还剩一块摸得到的边。
     */
    private fun clampInsideScreen(p: WindowManager.LayoutParams) {
        val v = root ?: return
        val w = v.width
        if (w <= 0) return // 还没布局完，拿不到宽就什么都别改
        val m = resources.displayMetrics
        val edge = (48 * m.density).toInt()
        p.x = p.x.coerceIn(edge - w, m.widthPixels - edge)
        p.y = p.y.coerceIn(edge, m.heightPixels - edge)
    }

    private fun takeFocusForInput() {
        val p = params ?: return
        if (p.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE == 0) return
        p.flags = p.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
        runCatching { wm.updateViewLayout(root, p) }
        input?.requestFocus()
        val imm = getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
    }

    private fun releaseFocusForInput() {
        val p = params ?: return
        if (p.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE != 0) return
        val imm = getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.hideSoftInputFromWindow(input?.windowToken, 0)
        p.flags = p.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        runCatching { wm.updateViewLayout(root, p) }
    }

    private fun send() {
        val t = input?.text?.toString()?.trim().orEmpty()
        if (t.isEmpty()) return
        AppLocals.store.controlSendNote(t)
        // 清空但不立刻收键盘：纠偏往往是一句接一句
        input?.setText("")
    }

    private fun render() {
        val (title, status) = AppLocals.store.controlLines()
        if (title != lastLines.first) {
            titleView?.text = title
            lastLines = title to lastLines.second
        }
        if (status != lastLines.second) {
            statusView?.text = status
            lastLines = lastLines.first to status
            val now = System.currentTimeMillis()
            // 通知只在变化超过 5 秒后跟着改：状态每几百毫秒都在动，通知不该跟着刷
            if (now - lastNotified > 5000L) {
                lastNotified = now
                goForeground("远程浮窗", status.replace("\n", " · "))
            }
        }
    }

    private fun goForeground(title: String, body: String) {
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "远程浮窗", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val pi = android.app.PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            android.app.PendingIntent.FLAG_IMMUTABLE
        )
        val n = Notification.Builder(this, CHANNEL)
            .setContentTitle(title)
            .setContentText(body)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, n)
        }
    }

    companion object {
        private const val CHANNEL = "control"
        private const val NOTIF_ID = 42

        fun start(context: Context) {
            // 记下“是他要求开着的”：进程被系统杀掉后 `PiApp` 会照这个把它带回来（00:30 现场）
            runCatching { AppLocals.prefs.controlWanted = true }
            val i = Intent(context, ControlService::class.java)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
        }

        /** 他亲自动手关（开关关掉 / 浮窗上的 ✕）：这才是能清除意图的地方，系统杀进程不算 */
        fun stopNow(context: Context) {
            runCatching { AppLocals.prefs.controlWanted = false }
            context.stopService(Intent(context, ControlService::class.java))
        }
    }
}
