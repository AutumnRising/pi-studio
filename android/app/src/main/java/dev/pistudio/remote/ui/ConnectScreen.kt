package dev.pistudio.remote.ui

import android.graphics.BitmapFactory
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.google.zxing.BinaryBitmap
import com.google.zxing.MultiFormatReader
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.RGBLuminanceSource
import dev.pistudio.remote.app.AppLocals

/**
 * 连接页：地址 + 8 位配对码，也能从相册识别二维码（二维码里带 #p= 配对码）。
 * 这里不存任何账号密码，配对成功后只留服务端下发的设备 cookie。
 */
@Composable
fun ConnectScreen() {
    val store = AppLocals.store
    val prefs = AppLocals.prefs
    val context = LocalContext.current
    var url by remember {
        mutableStateOf(AppLocals.sharedUrl ?: prefs.baseUrl.ifEmpty { "" })
    }
    var code by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }

    // 「改用 http 重试」会改写地址，这里要跟得上，否则输入框还写着 https
    LaunchedEffect(store.urlRewrite) {
        if (store.urlRewrite.isNotEmpty()) {
            url = store.urlRewrite
            store.urlRewrite = ""
        }
    }

    val picker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val payload = scanQr(context, uri)
        if (payload == null) {
            error = "这张图片里没找到二维码"
            return@rememberLauncherForActivityResult
        }
        applyQrPayload(payload)?.let { (pairUrl, pairCode) ->
            if (pairUrl.isNotEmpty()) url = pairUrl
            if (pairCode.isNotEmpty()) code = pairCode
        } ?: run { error = "二维码格式不对，应该是电脑端「手机接入」生成的那个" }
    }

    Column(
        Modifier
            .fillMaxSize()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = Pi.PagePad)
    ) {
        Spacer(Modifier.height(74.dp))
        Text("连接你的电脑", style = Pi.Title)
        Spacer(Modifier.height(10.dp))
        Text(
            "在电脑上打开 Pi Studio 的「设置 → 手机接入」，扫描二维码或把地址与 8 位配对码填进来。" +
                "配对一次之后这台手机会被记住。",
            style = Pi.Small
        )
        Spacer(Modifier.height(34.dp))
        Field(
            value = url,
            onValueChange = { url = it.trim() },
            placeholder = "http://abcd.frp-end.com:1234",
            keyboardType = KeyboardType.Uri,
            imeAction = ImeAction.Next
        )
        Spacer(Modifier.height(10.dp))
        Field(
            value = code,
            onValueChange = { digits ->
                code = digits.filter { it.isDigit() }.take(8)
            },
            placeholder = "电脑上显示的 8 位配对码",
            keyboardType = KeyboardType.Number,
            imeAction = ImeAction.Done,
            onDone = { submit(store, url, code) { error = it } }
        )
        val shown = error.ifEmpty { store.connectError }
        if (shown.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Text(shown, style = Pi.Small, color = Pi.Danger)
        }
        Spacer(Modifier.height(22.dp))
        PrimaryButton(
            text = "连接并配对",
            loading = store.connecting,
            enabled = url.isNotBlank() && code.length >= 6,
            onClick = { submit(store, url, code) { error = it } }
        )
        Spacer(Modifier.height(12.dp))
        Row2 {
            GhostButton(
                "从相册识别二维码",
                {
                    picker.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                    )
                },
                icon = Icons.Filled.QrCodeScanner
            )
        }
        Spacer(Modifier.height(30.dp))
        Text(
            "推荐樱花 frp：地址固定，电脑重启、隧道重连都不变，手机记住一次就能一直用。" +
                "免费隧道多为明文 http，地址照电脑上显示的原样填就行。",
            style = Pi.Caption,
            color = Pi.Text3
        )
        Spacer(Modifier.height(24.dp))
    }
}

private fun submit(store: dev.pistudio.remote.app.Store, rawUrl: String, code: String, fail: (String) -> Unit) {
    val normalized = normalizeUrl(rawUrl)
    if (normalized.isEmpty()) {
        fail("地址看起来不对，填 http:// 或 https:// 开头的完整地址")
        return
    }
    if (code.length < 6) {
        fail("请输入电脑上显示的配对码")
        return
    }
    store.reconnect(normalized, code) { ok ->
        if (!ok) {
            // 具体错误 store 已经通过弹窗/toast 反馈，这里只提示没连上
        }
    }
}

/** 地址补全：局域网 IP / 不含点的主机名默认 http，公网域名默认 https */
fun normalizeUrl(raw: String): String {
    var value = raw.trim().trimEnd('/')
    if (value.isEmpty()) return ""
    if (!value.startsWith("http://") && !value.startsWith("https://")) value = "http://$value"
    val host = value.substringAfter("://").substringBefore("/")
    if (host.isEmpty() || !host.contains('.') && !host.contains(":")) return ""
    return value
}

/** 二维码内容形如 http://host:port/#p=12345678 */
fun applyQrPayload(payload: String): Pair<String, String>? {
    val text = payload.trim()
    if (!text.startsWith("http")) return null
    val code = Regex("#p=(\\d{6,8})").find(text)?.groupValues?.get(1) ?: ""
    val base = text.substringBefore("#").trimEnd('/')
    if (base.isEmpty()) return null
    return base to code
}

private fun scanQr(context: android.content.Context, uri: android.net.Uri): String? {
    return try {
        val input = context.contentResolver.openInputStream(uri) ?: return null
        val bitmap = input.use { BitmapFactory.decodeStream(it) } ?: return null
        val width = bitmap.width
        val height = bitmap.height
        val pixels = IntArray(width * height)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
        // 透明像素按白底压平，zxing 才看得清
        for (i in pixels.indices) {
            val a = pixels[i] ushr 24 and 0xFF
            if (a < 128) pixels[i] = 0xFFFFFFFF.toInt()
        }
        val source = RGBLuminanceSource(width, height, pixels)
        MultiFormatReader().decode(BinaryBitmap(HybridBinarizer(source))).text
    } catch (_: Exception) {
        null
    }
}

@Composable
private fun Row2(content: @Composable () -> Unit) {
    androidx.compose.foundation.layout.Row(
        horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)
    ) {
        content()
    }
}
