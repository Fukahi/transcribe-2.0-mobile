package io.github.fukahi.transcribe2mobilejp.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

// "Acoustic Studio" design system: Obsidian-Slate x Electric Emerald-Mint x Warm Amber-Flame
val BgCanvas = Color(0xFF0B0D12)
val BgSurface = Color(0xFF121620)
val BgSurface2 = Color(0xFF1A2030)
val BorderHairline = Color(0xFF232A3B)
val BorderHairlineSoft = Color(0x14FFFFFF)

val TextPrimary = Color(0xFFF2F5FA)
val TextSecondary = Color(0xFF94A0B8)
val TextMuted = Color(0xFF64708A)

val AccentEmerald = Color(0xFF2EE6A6)
val AccentEmeraldSoft = Color(0x242EE6A6)
val AccentAmber = Color(0xFFFF6B3D)
val AccentAmberSoft = Color(0x29FF6B3D)

private val DarkColors = darkColorScheme(
    primary = AccentEmerald,
    onPrimary = BgCanvas,
    secondary = AccentAmber,
    onSecondary = BgCanvas,
    background = BgCanvas,
    onBackground = TextPrimary,
    surface = BgSurface,
    onSurface = TextPrimary,
    surfaceVariant = BgSurface2,
    onSurfaceVariant = TextSecondary,
    outline = BorderHairline,
    outlineVariant = BorderHairline,
    surfaceContainerLow = BgSurface,
    surfaceContainer = BgSurface,
    surfaceContainerHigh = BgSurface2,
    surfaceContainerHighest = BgSurface2
)

private val StudioTypography = Typography(
    headlineLarge = TextStyle(
        fontSize = 36.sp,
        fontWeight = FontWeight.Light,
        letterSpacing = (-0.5).sp,
        color = TextPrimary
    ),
    titleLarge = TextStyle(
        fontSize = 20.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.2).sp,
        color = TextPrimary
    ),
    titleMedium = TextStyle(
        fontSize = 16.sp,
        fontWeight = FontWeight.Medium,
        color = TextPrimary
    ),
    bodyLarge = TextStyle(
        fontSize = 16.sp,
        lineHeight = 26.sp,
        color = TextPrimary
    ),
    bodyMedium = TextStyle(
        fontSize = 14.sp,
        lineHeight = 21.sp,
        color = TextSecondary
    ),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 0.3.sp,
        color = TextSecondary
    )
)

@Composable
fun TranscribeTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkColors,
        typography = StudioTypography,
        content = content
    )
}
