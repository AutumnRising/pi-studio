package dev.pistudio.remote.ui

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

fun basename(path: String): String {
    val trimmed = path.trimEnd('/', '\\')
    if (trimmed.isEmpty()) return path
    return trimmed.split('/', '\\').lastOrNull().orEmpty().ifEmpty { trimmed }
}

/** 相对时间：列表里只显示「刚刚 / 5 分钟前 / 3 小时前 / 昨天 / 5 月 3 日」 */
fun relTime(millis: Long): String {
    if (millis <= 0) return ""
    val now = System.currentTimeMillis()
    val delta = now - millis
    if (delta < 60_000) return "刚刚"
    if (delta < 3_600_000) return "${delta / 60_000} 分钟前"
    if (delta < 86_400_000) return "${delta / 3_600_000} 小时前"
    if (delta < 172_800_000) return "昨天"
    val date = Date(millis)
    return if (SimpleDateFormat("yyyy", Locale.US).format(date) == SimpleDateFormat("yyyy", Locale.US).format(Date(now))) {
        SimpleDateFormat("M 月 d 日", Locale.US).format(date)
    } else {
        SimpleDateFormat("yyyy 年 M 月 d 日", Locale.US).format(date)
    }
}

fun clock(millis: Long): String =
    if (millis <= 0) "" else SimpleDateFormat("HH:mm", Locale.US).format(Date(millis))

fun fmtTokens(value: Int): String = when {
    value >= 1_000_000 -> String.format(Locale.US, "%.1fM", value / 1_000_000.0)
    value >= 1_000 -> String.format(Locale.US, "%.1fk", value / 1_000.0)
    else -> value.toString()
}

fun fmtCost(value: Double): String = when {
    value >= 1 -> String.format(Locale.US, "¥%.2f", value)
    value >= 0.01 -> String.format(Locale.US, "¥%.3f", value)
    value > 0 -> "<¥0.01"
    else -> "¥0"
}

/** Windows/POSIX 路径都能显示的短路径：只保留最后两级 */
fun shortPath(path: String): String {
    val parts = path.split('/', '\\').filter { it.isNotEmpty() }
    if (parts.size <= 2) return path
    return "…/" + parts.takeLast(2).joinToString("/")
}
