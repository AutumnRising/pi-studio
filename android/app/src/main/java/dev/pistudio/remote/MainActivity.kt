package dev.pistudio.remote

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import dev.pistudio.remote.app.AppLocals
import dev.pistudio.remote.app.AppRoot

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        takeSharedUrl(intent)
        setContent { AppRoot() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeSharedUrl(intent)
    }

    /** 浏览器「分享」过来的文本里带地址，连接页拿来预填 */
    private fun takeSharedUrl(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        Regex("https?://[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]+").find(text)?.let {
            AppLocals.sharedUrl = it.value.trimEnd('/')
        }
    }

    override fun onStart() {
        super.onStart()
        AppLocals.store.start()
    }

    override fun onStop() {
        super.onStop()
        AppLocals.store.stop()
    }
}
