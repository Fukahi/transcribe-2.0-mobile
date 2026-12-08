package io.github.fukahi.transcribe2mobilejp.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fukahi.transcribe2mobilejp.data.TimeFormatters
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentAmber
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentAmberSoft
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmerald
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmeraldSoft
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgCanvas
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface
import io.github.fukahi.transcribe2mobilejp.ui.theme.BorderHairline
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextMuted
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextPrimary
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextSecondary

/**
 * Simultaneous split studio monitor: glowing mirrored waveform on top, live transcript below,
 * three-button deck at the bottom.
 */
@Composable
fun RecordingScreen(
    rec: ActiveRecordingState,
    liveStreamingEnabled: Boolean,
    onTogglePause: () -> Unit,
    onStop: () -> Unit,
    onDiscard: () -> Unit,
    modelQuant: String = "",
    threads: Int = 0
) {
    val strings = LocalAppStrings.current
    var showDiscardDialog by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BgCanvas)
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
        // Top bar: REC badge, large tabular timer beneath
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(36.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            RecBadge(isPaused = rec.isPaused)
        }

        Text(
            text = TimeFormatters.recordingTimer(rec.elapsedMs),
            color = if (rec.isPaused) TextSecondary else TextPrimary,
            fontSize = 56.sp,
            fontWeight = FontWeight.Light,
            letterSpacing = (-1).sp,
            style = MaterialTheme.typography.headlineLarge.copy(
                fontSize = 56.sp,
                fontFeatureSettings = "tnum"
            ),
            modifier = Modifier.padding(start = 2.dp, top = 2.dp, bottom = 10.dp)
        )

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
        ) {
            Column(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                // Upper ~38%: mirrored glowing waveform + VAD status
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(0.38f)
                        .clip(RoundedCornerShape(20.dp))
                        .background(BgSurface)
                        .border(BorderStroke(1.dp, BorderHairline), RoundedCornerShape(20.dp))
                ) {
                    MirroredGlowWaveform(
                        amplitudes = rec.amplitudes,
                        active = !rec.isPaused,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(vertical = 12.dp)
                    )
                    VadStatusBadge(
                        speaking = rec.vadSpeaking && !rec.isPaused,
                        modifier = Modifier
                            .align(Alignment.TopStart)
                            .padding(12.dp)
                    )
                }

                // Lower ~62%: simultaneous live transcript
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(0.62f)
                        .clip(RoundedCornerShape(20.dp))
                        .background(BgSurface)
                        .border(BorderStroke(1.dp, BorderHairline), RoundedCornerShape(20.dp))
                ) {
                    LiveTranscriptPane(
                        rec = rec,
                        liveStreamingEnabled = liveStreamingEnabled
                    )
                }
            }

            if (rec.isFinalizing) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .clip(RoundedCornerShape(20.dp))
                        .background(BgCanvas.copy(alpha = 0.82f)),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        CircularProgressIndicator(
                            color = AccentEmerald,
                            strokeWidth = 3.dp
                        )
                        Text(
                            text = strings.finalizing,
                            style = MaterialTheme.typography.titleMedium,
                            color = TextPrimary
                        )
                    }
                }
            }
        }

        Spacer(Modifier.height(18.dp))

        StudioDeck(
            isPaused = rec.isPaused,
            enabled = !rec.isFinalizing,
            onDiscard = {
                if (rec.elapsedMs >= 2000L) showDiscardDialog = true else onDiscard()
            },
            onTogglePause = onTogglePause,
            onStop = onStop,
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 8.dp)
        )
    }

    if (showDiscardDialog) {
        AlertDialog(
            onDismissRequest = { showDiscardDialog = false },
            containerColor = BgSurface,
            title = { Text(strings.discardTitle, color = TextPrimary) },
            confirmButton = {
                TextButton(onClick = {
                    showDiscardDialog = false
                    onDiscard()
                }) { Text(strings.discardConfirm, color = AccentAmber) }
            },
            dismissButton = {
                TextButton(onClick = { showDiscardDialog = false }) { Text(strings.cancel) }
            }
        )
    }
}

@Composable
private fun RecBadge(isPaused: Boolean) {
    val strings = LocalAppStrings.current
    val transition = rememberInfiniteTransition(label = "rec_pulse")
    val pulse by transition.animateFloat(
        initialValue = 0.3f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 760),
            repeatMode = RepeatMode.Reverse
        ),
        label = "rec_pulse_alpha"
    )
    val tint = if (isPaused) TextSecondary else AccentAmber
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .background(if (isPaused) BgSurface else AccentAmberSoft)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .alpha(if (isPaused) 1f else pulse)
                .clip(CircleShape)
                .background(tint)
        )
        Spacer(Modifier.width(8.dp))
        Text(
            text = if (isPaused) strings.recPaused else strings.recBadge,
            color = tint,
            fontSize = 12.sp,
            fontWeight = FontWeight.ExtraBold,
            letterSpacing = 1.6.sp
        )
    }
}

@Composable
private fun VadStatusBadge(speaking: Boolean, modifier: Modifier = Modifier) {
    val strings = LocalAppStrings.current
    MetaPill(
        text = if (speaking) strings.vadSpeaking else strings.vadListening,
        modifier = modifier,
        contentColor = if (speaking) AccentEmerald else TextMuted,
        containerColor = if (speaking) AccentEmeraldSoft else BgCanvas.copy(alpha = 0.6f),
        borderColor = if (speaking) Color.Transparent else BorderHairline,
        dotColor = if (speaking) AccentEmerald else TextMuted
    )
}

@Composable
private fun StudioDeck(
    isPaused: Boolean,
    enabled: Boolean,
    onDiscard: () -> Unit,
    onTogglePause: () -> Unit,
    onStop: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalAppStrings.current
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // Left: discard (subtle bordered squircle)
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
                modifier = Modifier
                    .size(56.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(BgSurface)
                    .border(BorderStroke(1.dp, BorderHairline), RoundedCornerShape(18.dp))
                    .clickable(enabled = enabled, onClick = onDiscard),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Rounded.DeleteOutline,
                    contentDescription = strings.discard,
                    tint = TextSecondary,
                    modifier = Modifier.size(24.dp)
                )
            }
            Spacer(Modifier.height(5.dp))
            Text(text = strings.discard, color = TextMuted, fontSize = 11.sp)
        }

        // Center: pause / resume (outlined ring)
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
                modifier = Modifier
                    .size(68.dp)
                    .clip(CircleShape)
                    .border(
                        BorderStroke(2.dp, if (isPaused) AccentEmerald else TextSecondary),
                        CircleShape
                    )
                    .clickable(enabled = enabled, onClick = onTogglePause),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = if (isPaused) Icons.Rounded.PlayArrow else Icons.Rounded.Pause,
                    contentDescription = if (isPaused) strings.resume else strings.pause,
                    tint = if (isPaused) AccentEmerald else TextPrimary,
                    modifier = Modifier.size(32.dp)
                )
            }
            Spacer(Modifier.height(5.dp))
            Text(
                text = if (isPaused) strings.resume else strings.pause,
                color = TextMuted,
                fontSize = 11.sp
            )
        }

        // Right: finish & save (bold amber CTA)
        Row(
            modifier = Modifier
                .weight(1f)
                .height(60.dp)
                .clip(RoundedCornerShape(20.dp))
                .background(if (enabled) AccentAmber else BorderHairline)
                .clickable(enabled = enabled, onClick = onStop),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Icon(
                imageVector = Icons.Rounded.Check,
                contentDescription = null,
                tint = BgCanvas,
                modifier = Modifier.size(24.dp)
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = strings.doneAndSave,
                color = BgCanvas,
                fontSize = 17.sp,
                fontWeight = FontWeight.ExtraBold
            )
        }
    }
}

/** Scrolling mirrored bars with an emerald gradient and a soft glow halo. */
@Composable
private fun MirroredGlowWaveform(
    amplitudes: List<Float>,
    active: Boolean,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val barWidth = 5.dp.toPx()
        val gap = 4.dp.toPx()
        val step = barWidth + gap
        val centerY = size.height / 2f
        val maxHalf = size.height * 0.46f
        val minHalf = barWidth / 2f + 1f

        // Hairline center axis
        drawLine(
            color = AccentEmerald.copy(alpha = 0.16f),
            start = Offset(0f, centerY),
            end = Offset(size.width, centerY),
            strokeWidth = 1.dp.toPx()
        )

        val maxSlots = ((size.width - 24.dp.toPx()) / step).toInt().coerceAtLeast(1)
        val visible = amplitudes.takeLast(maxSlots)
        val rightEdge = size.width - 12.dp.toPx()
        val baseAlpha = if (active) 1f else 0.4f

        for (idx in visible.indices) {
            val fromRight = visible.size - 1 - idx
            val x = rightEdge - (fromRight * step) - barWidth
            if (x < 0f) continue
            val amp = visible[idx].coerceIn(0f, 1f)
            val half = (minHalf + amp * (maxHalf - minHalf)).coerceAtLeast(minHalf)
            // Fade older bars toward the left edge
            val fade = (0.35f + 0.65f * (idx + 1f) / visible.size) * baseAlpha

            // Glow halo
            drawRoundRect(
                color = AccentEmerald.copy(alpha = 0.14f * fade),
                topLeft = Offset(x - 2.dp.toPx(), centerY - half - 3.dp.toPx()),
                size = Size(barWidth + 4.dp.toPx(), half * 2f + 6.dp.toPx()),
                cornerRadius = CornerRadius(barWidth, barWidth)
            )
            // Upper half: bright at the center, fades at the tip
            drawRoundRect(
                brush = Brush.verticalGradient(
                    colors = listOf(
                        AccentEmerald.copy(alpha = 0.35f * fade),
                        AccentEmerald.copy(alpha = fade)
                    ),
                    startY = centerY - half,
                    endY = centerY
                ),
                topLeft = Offset(x, centerY - half),
                size = Size(barWidth, half),
                cornerRadius = CornerRadius(barWidth / 2f, barWidth / 2f)
            )
            // Lower half: mirrored
            drawRoundRect(
                brush = Brush.verticalGradient(
                    colors = listOf(
                        AccentEmerald.copy(alpha = fade),
                        AccentEmerald.copy(alpha = 0.35f * fade)
                    ),
                    startY = centerY,
                    endY = centerY + half
                ),
                topLeft = Offset(x, centerY),
                size = Size(barWidth, half),
                cornerRadius = CornerRadius(barWidth / 2f, barWidth / 2f)
            )
        }
    }
}

@Composable
private fun LiveTranscriptPane(
    rec: ActiveRecordingState,
    liveStreamingEnabled: Boolean
) {
    val strings = LocalAppStrings.current
    val scroll = rememberScrollState()
    LaunchedEffect(rec.committedText, rec.partialText) {
        scroll.animateScrollTo(scroll.maxValue)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 18.dp, vertical = 14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(width = 12.dp, height = 3.dp)
                    .clip(CircleShape)
                    .background(AccentEmerald)
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = if (liveStreamingEnabled) strings.liveTitle else strings.batchTitle,
                style = MaterialTheme.typography.labelMedium,
                color = TextSecondary,
                letterSpacing = 1.sp
            )
        }

        Spacer(Modifier.height(12.dp))

        Box(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
        ) {
            if (rec.committedText.isBlank() && rec.partialText.isBlank()) {
                Text(
                    text = if (liveStreamingEnabled) {
                        strings.livePlaceholder
                    } else {
                        strings.batchPlaceholder
                    },
                    style = MaterialTheme.typography.bodyLarge,
                    color = TextMuted
                )
            } else {
                Text(
                    text = buildAnnotatedString {
                        append(rec.committedText)
                        if (rec.partialText.isNotBlank()) {
                            withStyle(SpanStyle(color = AccentEmerald)) {
                                append(rec.partialText)
                            }
                        }
                    },
                    style = MaterialTheme.typography.bodyLarge.copy(
                        fontSize = 18.sp,
                        lineHeight = 30.sp
                    )
                )
            }
        }
    }
}
