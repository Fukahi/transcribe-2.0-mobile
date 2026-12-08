package io.github.fukahi.transcribe2mobilejp.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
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
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.Subject
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fukahi.transcribe2mobilejp.data.TimeFormatters
import io.github.fukahi.transcribe2mobilejp.ui.theme.RecorderColors

@Composable
fun RecordingScreen(
    rec: ActiveRecordingState,
    liveStreamingEnabled: Boolean,
    onToggleViewMode: (RecordingViewMode) -> Unit,
    onTogglePause: () -> Unit,
    onStop: () -> Unit,
    onDiscard: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(RecorderColors.Background)
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // Minimal Pixel Recorder top bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = rec.title,
                style = MaterialTheme.typography.titleMedium.copy(
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Normal
                ),
                color = RecorderColors.TextPrimary,
                modifier = Modifier.padding(start = 6.dp)
            )
            IconButton(
                onClick = onDiscard,
                enabled = !rec.isFinalizing
            ) {
                Icon(
                    imageVector = Icons.Rounded.DeleteOutline,
                    contentDescription = "破棄",
                    tint = RecorderColors.TextPrimary
                )
            }
        }

        Spacer(Modifier.height(8.dp))

        // Main rounded dark canvas (Waveform or Live Transcript)
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            shape = RoundedCornerShape(28.dp),
            color = RecorderColors.Surface
        ) {
            Box(modifier = Modifier.fillMaxSize()) {
                when (rec.viewMode) {
                    RecordingViewMode.WAVEFORM -> {
                        ScrollingDotWaveform(
                            amplitudes = rec.amplitudes,
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(vertical = 24.dp)
                        )
                    }
                    RecordingViewMode.TRANSCRIPT -> {
                        LiveTranscriptCanvas(
                            rec = rec,
                            liveStreamingEnabled = liveStreamingEnabled
                        )
                    }
                }

                if (rec.isFinalizing) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(RecorderColors.Background.copy(alpha = 0.78f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(14.dp)
                        ) {
                            CircularProgressIndicator(
                                color = RecorderColors.AccentBlue,
                                strokeWidth = 3.dp
                            )
                            Text(
                                text = "高精度で文字起こし中...",
                                style = MaterialTheme.typography.titleMedium,
                                color = RecorderColors.TextPrimary
                            )
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(20.dp))

        // Pill 2-way toggle: [ Waveform | Transcript ]
        Surface(
            shape = CircleShape,
            color = RecorderColors.Surface
        ) {
            Row(
                modifier = Modifier.padding(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TogglePillItem(
                    selected = rec.viewMode == RecordingViewMode.WAVEFORM,
                    icon = Icons.Rounded.GraphicEq,
                    contentDesc = "波形",
                    onClick = { onToggleViewMode(RecordingViewMode.WAVEFORM) }
                )
                TogglePillItem(
                    selected = rec.viewMode == RecordingViewMode.TRANSCRIPT,
                    icon = Icons.Rounded.Subject,
                    contentDesc = "文字起こし",
                    onClick = { onToggleViewMode(RecordingViewMode.TRANSCRIPT) }
                )
            }
        }

        Spacer(Modifier.height(22.dp))

        // Red indicator dot + large tabular timer (00:00.8)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Box(
                modifier = Modifier
                    .size(16.dp)
                    .clip(CircleShape)
                    .background(
                        if (rec.isPaused) RecorderColors.TextMuted else RecorderColors.RecordCoral
                    )
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = TimeFormatters.recordingTimer(rec.elapsedMs),
                fontSize = 44.sp,
                fontWeight = FontWeight.Normal,
                letterSpacing = (-0.5).sp,
                color = RecorderColors.TextPrimary,
                style = MaterialTheme.typography.headlineLarge.copy(
                    fontFeatureSettings = "tnum"
                )
            )
        }

        Spacer(Modifier.height(26.dp))

        // Side-by-side large pill controls: [ || 一時停止 ] [ ■ 停止 ]
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Surface(
                modifier = Modifier
                    .weight(1f)
                    .height(68.dp)
                    .clip(CircleShape)
                    .clickable(enabled = !rec.isFinalizing, onClick = onTogglePause),
                shape = CircleShape,
                color = RecorderColors.SurfaceElevated
            ) {
                Row(
                    modifier = Modifier.fillMaxSize(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center
                ) {
                    Icon(
                        imageVector = if (rec.isPaused) Icons.Rounded.PlayArrow else Icons.Rounded.Pause,
                        contentDescription = null,
                        tint = RecorderColors.TextPrimary,
                        modifier = Modifier.size(22.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = if (rec.isPaused) "再開" else "一時停止",
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Medium,
                        color = RecorderColors.TextPrimary
                    )
                }
            }

            Surface(
                modifier = Modifier
                    .weight(1f)
                    .height(68.dp)
                    .clip(CircleShape)
                    .clickable(enabled = !rec.isFinalizing, onClick = onStop),
                shape = CircleShape,
                color = RecorderColors.StopPillBg
            ) {
                Row(
                    modifier = Modifier.fillMaxSize(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Stop,
                        contentDescription = null,
                        tint = RecorderColors.StopPillContent,
                        modifier = Modifier.size(22.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "停止",
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Medium,
                        color = RecorderColors.StopPillContent
                    )
                }
            }
        }
    }
}

@Composable
private fun TogglePillItem(
    selected: Boolean,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    contentDesc: String,
    onClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .size(width = 56.dp, height = 44.dp)
            .clip(CircleShape)
            .background(if (selected) RecorderColors.ToggleActive else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDesc,
            tint = if (selected) RecorderColors.ToggleActiveIcon else RecorderColors.TextSecondary,
            modifier = Modifier.size(22.dp)
        )
    }
}

@Composable
private fun ScrollingDotWaveform(
    amplitudes: List<Float>,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val barWidth = 5.dp.toPx()
        val gap = 7.dp.toPx()
        val step = barWidth + gap
        val centerY = size.height * 0.56f
        val maxBarH = size.height * 0.44f
        val minDotH = barWidth // circular dot when silent

        val maxSlots = ((size.width - 24.dp.toPx()) / step).toInt().coerceAtLeast(1)
        val visible = amplitudes.takeLast(maxSlots)
        val rightEdge = size.width - 12.dp.toPx()

        for (idx in visible.indices) {
            val fromRight = visible.size - 1 - idx
            val x = rightEdge - (fromRight * step) - barWidth
            if (x < 0f) continue
            val amp = visible[idx].coerceIn(0f, 1f)
            val barH = (minDotH + amp * (maxBarH - minDotH)).coerceAtLeast(minDotH)
            val top = centerY - barH / 2f
            drawRoundRect(
                color = RecorderColors.SpeechBarActive.copy(alpha = 0.85f),
                topLeft = Offset(x, top),
                size = Size(barWidth, barH),
                cornerRadius = CornerRadius(barWidth / 2f, barWidth / 2f)
            )
        }
    }
}

@Composable
private fun LiveTranscriptCanvas(
    rec: ActiveRecordingState,
    liveStreamingEnabled: Boolean
) {
    val scroll = rememberScrollState()
    LaunchedEffect(rec.committedText, rec.partialText) {
        scroll.animateScrollTo(scroll.maxValue)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(20.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = if (!liveStreamingEnabled) "録音停止後に一括文字起こし"
                else if (rec.vadSpeaking) "発話を検出中"
                else "音声待機中",
                style = MaterialTheme.typography.labelMedium,
                color = if (rec.vadSpeaking) RecorderColors.AccentBlue else RecorderColors.TextMuted
            )
        }

        Spacer(Modifier.height(14.dp))

        Box(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
        ) {
            if (rec.committedText.isBlank() && rec.partialText.isBlank()) {
                Text(
                    text = if (liveStreamingEnabled) {
                        "話しかけるとリアルタイムで文字起こしが表示されます..."
                    } else {
                        "停止ボタンを押すと高精度に一括文字起こしします。"
                    },
                    style = MaterialTheme.typography.bodyLarge,
                    color = RecorderColors.TextMuted
                )
            } else {
                Text(
                    text = buildAnnotatedString {
                        append(rec.committedText)
                        if (rec.partialText.isNotBlank()) {
                            withStyle(SpanStyle(color = RecorderColors.AccentBlue)) {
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
