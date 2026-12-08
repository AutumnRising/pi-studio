package dev.pistudio.remote.net

import android.content.ContentValues
import android.os.Build
import android.provider.MediaStore
import dev.pistudio.remote.app.AppLocals
import java.io.File

/**
 * 把聊天里看到的图片存进手机。
 *
 * 图片有三个来源（消息附件、正文 markdown、`data:` 内联），界面上已经全部归到同一个大图入口，
 * 所以这里只认一个 URL：`/api/...` 直接走 Api（要带鉴权），绝对 http(s) 取回 path+query 再走 Api
 * （鉴权在 Api 里，不在这里拼一遍 header），`data:` 就地解 base64。
 *
 * 落地位置分两种，是有意为之：
 * - API 29+：MediaStore 写 `Pictures/Pi Studio`。不申请存储权限，相册里立刻能看到，
 *   这才是「保存」该有的样子。
 * - 更早的系统：**不申请运行时权限**（这个 App 一直不需要存储权限，不该为了少数老机器
 *   突然弹一个授权框），改存应用自己的外部目录并扫进媒体库，同时把路径写进提示里说清楚。
 */
object PhoneSave {

    /** @return 给用户看的一句话，说明存到了哪里 */
    suspend fun save(url: String): String {
        val bytes: ByteArray
        var ext = "png"
        if (url.startsWith("data:")) {
            val mimeHead = url.substringBefore(',', "").substringAfter(':', "").substringBefore(';')
            if (mimeHead.contains('/')) ext = shortExt(mimeHead.substringAfter('/'))
            bytes = android.util.Base64.decode(url.substringAfter(','), android.util.Base64.DEFAULT)
        } else {
            val path = if (url.startsWith("/")) {
                url
            } else {
                val uri = android.net.Uri.parse(url)
                (uri.encodedPath ?: "") + if (uri.encodedQuery != null) "?" + uri.encodedQuery else ""
            }
            if (path.isEmpty()) throw Exception("这个图片地址读不了")
            // 扩展名照原样留：服务端给的 /api/image/<sha>.jpg 已经是内容寻址的真实类型
            val tail = path.substringAfterLast('/').substringBefore('?')
            if (tail.contains('.')) ext = shortExt(tail.substringAfterLast('.'))
            bytes = AppLocals.api.bytes(path)
        }
        if (bytes.isEmpty()) throw Exception("这张图片没读到内容")

        val ctx = AppLocals.prefs.appContext
        val stamp = java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US)
            .format(java.util.Date())
        val name = "pi-$stamp.$ext"
        val mime = when (ext) {
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "bmp" -> "image/bmp"
            else -> "image/png"
        }

        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, name)
                put(MediaStore.Images.Media.MIME_TYPE, mime)
                put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Pi Studio")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
            val resolver = ctx.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw Exception("这台手机不让写相册，可以从文件页导出")
            val out = resolver.openOutputStream(uri) ?: throw Exception("打不开相册的写入流")
            out.use { it.write(bytes) }
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            return "已存到相册 · Pictures/Pi Studio/$name"
        }

        val dir = ctx.getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES)
            ?: throw Exception("这台手机没有可用的外部目录")
        val file = File(dir, name)
        file.writeBytes(bytes)
        android.media.MediaScannerConnection.scanFile(
            ctx, arrayOf(file.absolutePath), arrayOf(mime), null
        )
        return "这台系统版本较老，已存到应用目录：${file.absolutePath}"
    }

    /** 扩展名只取干净几个字符：它来自 URL，别让奇怪的东西进文件名 */
    private fun shortExt(raw: String): String {
        val clean = raw.lowercase().filter { it.isLetterOrDigit() }
        return if (clean.isEmpty() || clean.length > 5) "png" else clean
    }
}
