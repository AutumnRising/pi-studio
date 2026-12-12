package dev.pistudio.remote

import android.app.Application
import android.os.Handler
import android.os.Looper
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.memory.MemoryCache
import dev.pistudio.remote.app.AppLocals
import dev.pistudio.remote.app.AppLog
import dev.pistudio.remote.app.ControlService
import dev.pistudio.remote.net.Api
import dev.pistudio.remote.net.Prefs

/**
 * App 进程入口：把配对信息、HTTP 客户端与图片加载器装起来。
 * 图片必须走同一个 OkHttpClient —— 它才会带上设备 cookie 与证书指纹。
 */
class PiApp : Application(), ImageLoaderFactory {

    override fun onCreate() {
        super.onCreate()
        val prefs = Prefs(this)
        AppLocals.init(prefs, Api(prefs), BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME)
        // 把“他要这台在被远程操控”带回来。以前这个意图只活在前台服务里：
        // 进程被系统一杀，服务没了、`controlOn` 也回到 false，于是手机再也不可被驱动
        // （2026-12-13 00:30 就是这样，而唯一出口是让用户去点那颗按钮）。
        // 旧决定“不替他留一个看不见的开关”针对的是“没人要求却在跑”；这里是他亲手开的、也没关过，
        // 而且通知栏一直有一条——不隐形。能清掉它的只有他自己的动作（见 `ControlService.stopNow`）。
        if (prefs.controlWanted && prefs.paired) runCatching { ControlService.start(this) }
        startLoopWatchdog()
    }

    /**
     * 进程级看门狗。**故意不是协程、不挂任何作用域**：3.0.61 那个看门狗挂在浮窗服务的 ticker 上，
     * 服务随进程一起被杀时它跟着没了（00:30 现场：循环不在了，但没有任何人看见）。
     * “观察方要在被观察者之外”还不够——**观察者必须比被观察者活得更久**。
     * 只在服务没开的时候动手（开着就由服务自己看，不两处同一件事）。
     */
    private fun startLoopWatchdog() {
        val main = Handler(Looper.getMainLooper())
        main.postDelayed(object : Runnable {
            override fun run() {
                runCatching {
                    val s = AppLocals.store
                    if (s.connected && !s.loopsAlive && s.shouldReachDesktop && !s.controlOn) s.ensureLoops("进程")
                }
                main.postDelayed(this, 20_000L)
            }
        }, 20_000L)
    }

    override fun newImageLoader(): ImageLoader = ImageLoader.Builder(this)
        .okHttpClient { AppLocals.api.imageClient() }
        .memoryCache {
            MemoryCache.Builder(this).maxSizePercent(0.18).build()
        }
        .crossfade(false)
        .build()
}
