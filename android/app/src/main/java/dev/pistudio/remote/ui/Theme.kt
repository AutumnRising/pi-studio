package dev.pistudio.remote.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 设计常量。只做浅色（用户明确要求不跟系统深色），
 * 白底 + 细线卡片 + 一处强调色，和桌面端 tokens.css 的紫色对齐。
 */
object Pi {
    val Bg = Color.White
    val BgSoft = Color(0xFFF6F7F9)
    val Surface = Color.White
    val Fill = Color(0xFFF3F4F7)
    val FillPressed = Color(0xFFE9EBF0)
    val Line = Color(0xFFEDEEF2)
    val LineStrong = Color(0xFFE0E2E8)
    val Text = Color(0xFF111318)
    val Text2 = Color(0xFF616773)
    val Text3 = Color(0xFF9AA0AB)
    val Accent = Color(0xFF6E56CF)
    val AccentSoft = Color(0xFFF0EDFB)
    val Danger = Color(0xFFD2453F)
    val DangerSoft = Color(0xFFFCEEEC)
    val Ok = Color(0xFF2E9E6B)
    val OkSoft = Color(0xFFEAF6F0)
    val Warn = Color(0xFFC9821F)
    val WarnSoft = Color(0xFFFBF2E3)

    val PagePad = 18.dp
    val Gap = 12.dp
    val RadiusCard = 16.dp
    val RadiusField = 12.dp
    val RadiusChip = 10.dp
    val CardShape = RoundedCornerShape(RadiusCard)
    val FieldShape = RoundedCornerShape(RadiusField)

    val Title = TextStyle(fontSize = 26.sp, fontWeight = FontWeight.Bold, color = Text, letterSpacing = (-0.3).sp)
    val H2 = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Text)
    val Body = TextStyle(fontSize = 15.sp, color = Text, lineHeight = 22.sp)
    val Small = TextStyle(fontSize = 13.sp, color = Text2, lineHeight = 18.sp)
    val Caption = TextStyle(fontSize = 12.sp, color = Text3)
    val Mono = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 19.sp)
}

@Composable
fun PiTheme(content: @Composable () -> Unit) {
    // 深色模式不做：始终给浅色配色，Material 控件（开关、进度条）才会跟着强调色走
    @Suppress("UNUSED_EXPRESSION")
    isSystemInDarkTheme()
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = Pi.Accent,
            onPrimary = Color.White,
            primaryContainer = Pi.AccentSoft,
            onPrimaryContainer = Pi.Accent,
            secondary = Pi.Accent,
            background = Pi.Bg,
            onBackground = Pi.Text,
            surface = Pi.Bg,
            onSurface = Pi.Text,
            surfaceVariant = Pi.Fill,
            onSurfaceVariant = Pi.Text2,
            outline = Pi.LineStrong,
            outlineVariant = Pi.Line,
            error = Pi.Danger,
            onError = Color.White,
            errorContainer = Pi.DangerSoft
        ),
        typography = Typography(
            bodyLarge = Pi.Body,
            bodyMedium = Pi.Small,
            titleMedium = Pi.H2
        ),
        shapes = androidx.compose.material3.Shapes(
            small = RoundedCornerShape(8.dp),
            medium = Pi.FieldShape,
            large = Pi.CardShape
        ),
        content = content
    )
}

/** 输入框里给一点底部留白，避免键盘弹起时贴边 */
val ComposerPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 18.dp, vertical = 8.dp)
