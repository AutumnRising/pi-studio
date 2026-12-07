package dev.pistudio.remote

import android.app.Application
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.memory.MemoryCache
import dev.pistudio.remote.app.AppLocals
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
    }

    override fun newImageLoader(): ImageLoader = ImageLoader.Builder(this)
        .okHttpClient { AppLocals.api.imageClient() }
        .memoryCache {
            MemoryCache.Builder(this).maxSizePercent(0.18).build()
        }
        .crossfade(false)
        .build()
}
