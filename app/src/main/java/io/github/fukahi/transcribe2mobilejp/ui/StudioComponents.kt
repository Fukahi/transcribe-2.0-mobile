package io.github.fukahi.transcribe2mobilejp.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fukahi.transcribe2mobilejp.data.VadSpan
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmerald
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface
import io.github.fukahi.transcribe2mobilejp.ui.theme.BorderHairline
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextMuted
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextPrimary
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextSecondary
import kotlin.math.max

/** "Q4_K_M" -> "Q4_K", "Q8_0" -> "Q8_0" */
fun quantShort(id: String): String = id.removeSuffix("_M")

/** Deterministic pseudo-random value in [0, 1] derived from (seed, index). */
private fun noise01(seed: Int, i: Int): Float {
    var x = seed + i * 374761393
    x = (x xor (x ushr 13)) * 1274126177
    x = x xor (x ushr 16)
    return (x and 0xFFFF) / 65535f
}

/** Brand emblem: three rounded emerald bars of different heights on an obsidian tile. */
@Composable
fun StudioEmblem(modifier: Modifier = Modifier, tileSize: androidx.compose.ui.unit.Dp = 38.dp) {
    Box(
        modifier = modifier
            .size(tileSize)
            .clip(RoundedCornerShape(11.dp))
            .background(BgSurface)
            .border(BorderStroke(1.dp, BorderHairline), RoundedCornerShape(11.dp)),
        contentAlignment = Alignment.Center
    ) {
        Canvas(modifier = Modifier.size(tileSize * 0.52f)) {
            val bw = size.width * 0.24f
            val gap = (size.width - bw * 3f) / 2f
            val heights = floatArrayOf(0.5f, 1f, 0.72f)
            val alphas = floatArrayOf(0.6f, 1f, 0.82f)
            for (i in 0..2) {
                val h = size.height * heights[i]
                drawRoundRect(
                    color = AccentEmerald.copy(alpha = alphas[i]),
                    topLeft = Offset(i * (bw + gap), (size.height - h) / 2f),
                    size = Size(bw, h),
                    cornerRadius = CornerRadius(bw / 2f, bw / 2f)
                )
            }
        }
    }
}

/**
 * Multi-bar vertical waveform sparkline. Bar heights are derived deterministically from the
 * Silero VAD spans plus a seed (the recording id), so each card gets its own stable signature.
 * Speech bars glow emerald; a bright sweep follows playback progress. Optionally scrubbable.
 */
@Composable
fun WaveformSparkline(
    seedKey: String,
    spans: List<VadSpan>,
    playProgress: Float,
    modifier: Modifier = Modifier,
    barCount: Int = 32,
    onScrub: ((Float) -> Unit)? = null
) {
    val seed = remember(seedKey) { seedKey.hashCode() }
    val speech = remember(spans, barCount) {
        BooleanArray(barCount) { i ->
            val f = (i + 0.5f) / barCount
            spans.isEmpty() || spans.any { f >= it.startFraction && f <= it.endFraction }
        }
    }
    val heights = remember(seed, speech, barCount, spans.isEmpty()) {
        FloatArray(barCount) { i ->
            val n = noise01(seed, i)
            val n2 = noise01(seed, i + 977)
            when {
                spans.isEmpty() -> 0.22f + 0.5f * n
                speech[i] -> 0.38f + 0.62f * (0.6f * n + 0.4f * n2)
                else -> 0.08f + 0.1f * n
            }
        }
    }

    val scrub by rememberUpdatedState(onScrub)
    val gestureModifier = if (onScrub != null) {
        Modifier
            .pointerInput(Unit) {
                detectTapGestures { off ->
                    scrub?.invoke((off.x / size.width).coerceIn(0f, 1f))
                }
            }
            .pointerInput(Unit) {
                detectHorizontalDragGestures(
                    onDragStart = { off ->
                        scrub?.invoke((off.x / size.width).coerceIn(0f, 1f))
                    },
                    onHorizontalDrag = { change, _ ->
                        change.consume()
                        scrub?.invoke((change.position.x / size.width).coerceIn(0f, 1f))
                    }
                )
            }
    } else {
        Modifier
    }

    Canvas(modifier = modifier.then(gestureModifier)) {
        val gap = 3.dp.toPx()
        val bw = ((size.width - gap * (barCount - 1)) / barCount).coerceAtLeast(1f)
        val cy = size.height / 2f
        val head = playProgress.coerceIn(0f, 1f)
        val headIdx = if (head > 0f) (head * barCount).toInt().coerceIn(0, barCount - 1) else -1
        for (i in 0 until barCount) {
            val h = max(bw, heights[i] * size.height)
            val f = (i + 0.5f) / barCount
            val played = head > 0f && f <= head
            val color = when {
                i == headIdx -> TextPrimary
                speech[i] && played -> AccentEmerald
                speech[i] && head > 0f -> AccentEmerald.copy(alpha = 0.34f)
                speech[i] -> AccentEmerald.copy(alpha = 0.62f)
                played -> AccentEmerald.copy(alpha = 0.35f)
                else -> TextMuted.copy(alpha = 0.38f)
            }
            drawRoundRect(
                color = color,
                topLeft = Offset(i * (bw + gap), cy - h / 2f),
                size = Size(bw, h),
                cornerRadius = CornerRadius(bw / 2f, bw / 2f)
            )
        }
    }
}

/** Crisp bordered metadata pill. */
@Composable
fun MetaPill(
    text: String,
    modifier: Modifier = Modifier,
    contentColor: Color = TextSecondary,
    containerColor: Color = Color.Transparent,
    borderColor: Color = BorderHairline,
    dotColor: Color? = null
) {
    Row(
        modifier = modifier
            .clip(CircleShape)
            .background(containerColor)
            .border(BorderStroke(1.dp, borderColor), CircleShape)
            .padding(horizontal = 9.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (dotColor != null) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .clip(CircleShape)
                    .background(dotColor)
            )
            Spacer(Modifier.width(6.dp))
        }
        Text(
            text = text,
            color = contentColor,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.3.sp,
            maxLines = 1
        )
    }
}

/** Playback speed multiplier text (e.g. "4.5x"), or null when unavailable. */
fun speedMultiplierLabel(durationMs: Long, inferenceMs: Long): String? {
    if (inferenceMs <= 0L || durationMs <= 0L) return null
    return String.format(java.util.Locale.US, "%.1fx", durationMs.toFloat() / inferenceMs.toFloat())
}

