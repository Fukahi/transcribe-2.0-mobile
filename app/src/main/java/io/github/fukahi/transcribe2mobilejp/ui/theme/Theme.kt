package io.github.fukahi.transcribe2mobilejp.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

// Pixel Recorder-inspired Material 3 Dark palette
object RecorderColors {
    val Background = Color(0xFF0E1113)
    val Surface = Color(0xFF171B1E)
    val SurfaceElevated = Color(0xFF22282D)
    val SearchBar = Color(0xFF1D2226)
    val Border = Color(0xFF2B3238)

    val TextPrimary = Color(0xFFE8ECEF)
    val TextSecondary = Color(0xFF9AA3AC)
    val TextMuted = Color(0xFF6E7781)

    val RecordCoral = Color(0xFFED5C52)
    val RecordCoralInner = Color(0xFF4F1713)

    val StopPillBg = Color(0xFFF2B8B5)
    val StopPillContent = Color(0xFF5C1B18)

    val SpeechBarActive = Color(0xFFC5D6F6)
    val SpeechBarSilent = Color(0xFF4A525A)
    val AccentBlue = Color(0xFFA8C7FA)
    val ToggleActive = Color(0xFFC6D5E8)
    val ToggleActiveIcon = Color(0xFF182433)
}

private val DarkColors = darkColorScheme(
    primary = RecorderColors.AccentBlue,
    onPrimary = Color(0xFF0D2340),
    secondary = RecorderColors.RecordCoral,
    onSecondary = Color.White,
    background = RecorderColors.Background,
    onBackground = RecorderColors.TextPrimary,
    surface = RecorderColors.Surface,
    onSurface = RecorderColors.TextPrimary,
    surfaceVariant = RecorderColors.SurfaceElevated,
    onSurfaceVariant = RecorderColors.TextSecondary,
    outline = RecorderColors.Border
)

private val RecorderTypography = Typography(
    headlineLarge = TextStyle(
        fontSize = 36.sp,
        fontWeight = FontWeight.Normal,
        letterSpacing = (-0.5).sp,
        color = RecorderColors.TextPrimary
    ),
    titleLarge = TextStyle(
        fontSize = 21.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = (-0.2).sp,
        color = RecorderColors.TextPrimary
    ),
    titleMedium = TextStyle(
        fontSize = 16.sp,
        fontWeight = FontWeight.Medium,
        color = RecorderColors.TextPrimary
    ),
    bodyLarge = TextStyle(
        fontSize = 16.sp,
        lineHeight = 26.sp,
        color = RecorderColors.TextPrimary
    ),
    bodyMedium = TextStyle(
        fontSize = 14.sp,
        lineHeight = 20.sp,
        color = RecorderColors.TextSecondary
    ),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        color = RecorderColors.TextSecondary
    )
)

@Composable
fun TranscribeTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkColors,
        typography = RecorderTypography,
        content = content
    )
}
