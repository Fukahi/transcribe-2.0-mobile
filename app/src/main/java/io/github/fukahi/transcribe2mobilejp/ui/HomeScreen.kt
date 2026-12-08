package io.github.fukahi.transcribe2mobilejp.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fukahi.transcribe2mobilejp.audio.PlaybackState
import io.github.fukahi.transcribe2mobilejp.data.RecordingItem
import io.github.fukahi.transcribe2mobilejp.data.TimeFormatters
import io.github.fukahi.transcribe2mobilejp.data.VadSpan
import io.github.fukahi.transcribe2mobilejp.ui.theme.RecorderColors

@Composable
fun HomeScreen(
    state: MainUiState,
    playback: PlaybackState,
    onSearchChange: (String) -> Unit,
    onOpenSettings: () -> Unit,
    onDownloadModel: () -> Unit,
    onStartRecord: () -> Unit,
    onOpenRecording: (String) -> Unit,
    onTogglePlay: (RecordingItem) -> Unit
) {
    val filtered = remember(state.recordings, state.searchQuery) {
        val q = state.searchQuery.trim()
        if (q.isEmpty()) state.recordings
        else state.recordings.filter {
            it.title.contains(q, ignoreCase = true) ||
                it.transcript.contains(q, ignoreCase = true)
        }
    }

    val grouped = remember(filtered) {
        filtered.groupBy { TimeFormatters.monthHeader(it.createdAtMs) }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(RecorderColors.Background)
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
        ) {
            // Top Pixel-Recorder-style pill search bar
            SearchPillBar(
                query = state.searchQuery,
                onQueryChange = onSearchChange,
                onOpenSettings = onOpenSettings,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp)
            )

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(
                    start = 16.dp,
                    end = 16.dp,
                    top = 4.dp,
                    bottom = 136.dp
                ),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                // Model setup / download banner (only shown until ready)
                if (!state.modelReady) {
                    item(key = "model_banner") {
                        ModelStatusCard(
                            state = state,
                            onDownload = onDownloadModel
                        )
                    }
                }

                if (filtered.isEmpty() && state.modelReady) {
                    item(key = "empty") {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 96.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(
                                    text = if (state.searchQuery.isBlank()) "まだ録音がありません" else "一致する録音がありません",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = RecorderColors.TextSecondary
                                )
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = "下の赤いボタンから完全オフラインで録音・文字起こしできます",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = RecorderColors.TextMuted
                                )
                            }
                        }
                    }
                }

                grouped.forEach { (monthLabel, itemsInMonth) ->
                    item(key = "hdr_$monthLabel") {
                        Text(
                            text = monthLabel,
                            style = MaterialTheme.typography.titleMedium.copy(
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold
                            ),
                            color = RecorderColors.TextPrimary,
                            modifier = Modifier.padding(start = 6.dp, top = 8.dp, bottom = 2.dp)
                        )
                    }
                    items(itemsInMonth, key = { it.id }) { item ->
                        val isActive = playback.activeId == item.id
                        val progress = if (isActive && playback.durationMs > 0) {
                            (playback.positionMs.toFloat() / playback.durationMs).coerceIn(0f, 1f)
                        } else 0f
                        RecordingCard(
                            item = item,
                            isPlaying = isActive && playback.isPlaying,
                            playProgress = progress,
                            onClick = { onOpenRecording(item.id) },
                            onTogglePlay = { onTogglePlay(item) }
                        )
                    }
                }
            }
        }

        // Pixel-Recorder-style floating coral record button
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = 22.dp)
        ) {
            RecordFloatingButton(
                enabled = !state.downloadProgress.active && !state.modelLoading,
                onClick = onStartRecord
            )
        }
    }
}

@Composable
private fun SearchPillBar(
    query: String,
    onQueryChange: (String) -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier.height(54.dp),
        shape = CircleShape,
        color = RecorderColors.SearchBar
    ) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(start = 18.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Rounded.Search,
                contentDescription = "検索",
                tint = RecorderColors.TextSecondary,
                modifier = Modifier.size(22.dp)
            )
            Spacer(Modifier.width(12.dp))
            Box(modifier = Modifier.weight(1f)) {
                if (query.isEmpty()) {
                    Text(
                        text = "録音を検索",
                        color = RecorderColors.TextSecondary,
                        fontSize = 16.sp
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = TextStyle(
                        color = RecorderColors.TextPrimary,
                        fontSize = 16.sp
                    ),
                    cursorBrush = SolidColor(RecorderColors.AccentBlue),
                    modifier = Modifier.fillMaxWidth()
                )
            }
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = "クリア",
                        tint = RecorderColors.TextSecondary
                    )
                }
            }
            IconButton(onClick = onOpenSettings) {
                Icon(
                    imageVector = Icons.Rounded.Tune,
                    contentDescription = "設定",
                    tint = RecorderColors.TextSecondary
                )
            }
        }
    }
}

@Composable
private fun ModelStatusCard(
    state: MainUiState,
    onDownload: () -> Unit
) {
    val prog = state.downloadProgress
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        color = RecorderColors.Surface
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (prog.active) {
                Text(
                    text = "モデルをダウンロード中...",
                    style = MaterialTheme.typography.titleMedium
                )
                Text(
                    text = "${prog.label}  %.1f / %.1f MB".format(prog.downloadedMb, prog.totalMb),
                    style = MaterialTheme.typography.bodyMedium
                )
                LinearProgressIndicator(
                    progress = { prog.progress },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp)
                        .clip(CircleShape),
                    color = RecorderColors.AccentBlue,
                    trackColor = RecorderColors.SurfaceElevated
                )
            } else if (state.modelLoading) {
                Text(
                    text = "モデルをメモリに読み込み中...",
                    style = MaterialTheme.typography.titleMedium
                )
                LinearProgressIndicator(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp)
                        .clip(CircleShape),
                    color = RecorderColors.AccentBlue,
                    trackColor = RecorderColors.SurfaceElevated
                )
            } else {
                Text(
                    text = "オフライン音声モデルを準備",
                    style = MaterialTheme.typography.titleMedium
                )
                Text(
                    text = "Cohere Transcribe 2.0 Nano (${state.settings.selectedQuant.sizeLabel}) と Silero VAD を端末に保存すると、以降ずっとオフラインで文字起こしできます。",
                    style = MaterialTheme.typography.bodyMedium
                )
                if (prog.error != null) {
                    Text(
                        text = prog.error,
                        color = RecorderColors.RecordCoral,
                        style = MaterialTheme.typography.bodyMedium
                    )
                }
                Button(
                    onClick = onDownload,
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = RecorderColors.AccentBlue,
                        contentColor = RecorderColors.ToggleActiveIcon
                    )
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Download,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text("ダウンロード (${state.settings.selectedQuant.sizeLabel})", fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
private fun RecordingCard(
    item: RecordingItem,
    isPlaying: Boolean,
    playProgress: Float,
    onClick: () -> Unit,
    onTogglePlay: () -> Unit
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(26.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(26.dp),
        color = RecorderColors.Surface
    ) {
        Column(
            modifier = Modifier.padding(start = 20.dp, end = 14.dp, top = 18.dp, bottom = 18.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = item.title,
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                IconButton(
                    onClick = onTogglePlay,
                    modifier = Modifier.size(40.dp)
                ) {
                    Icon(
                        imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = if (isPlaying) "一時停止" else "再生",
                        tint = RecorderColors.AccentBlue,
                        modifier = Modifier.size(26.dp)
                    )
                }
            }

            Spacer(Modifier.height(4.dp))

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(end = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = TimeFormatters.dateSubtitle(item.createdAtMs),
                    style = MaterialTheme.typography.bodyMedium
                )
                Text(
                    text = TimeFormatters.durationMmSs(item.durationMs),
                    style = MaterialTheme.typography.bodyMedium
                )
            }

            if (item.transcript.isNotBlank()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    text = item.transcript,
                    style = MaterialTheme.typography.bodyMedium,
                    color = RecorderColors.TextMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(end = 8.dp)
                )
            }

            Spacer(Modifier.height(14.dp))

            // Pixel-Recorder-style horizontal speech activity timeline bar
            SpeechTimelineBar(
                spans = item.vadSpans,
                playProgress = playProgress,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(end = 8.dp)
                    .height(4.dp)
            )
        }
    }
}

@Composable
fun SpeechTimelineBar(
    spans: List<VadSpan>,
    playProgress: Float,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val h = size.height
        val r = CornerRadius(h / 2f, h / 2f)
        // Silent baseline
        drawRoundRect(
            color = RecorderColors.SpeechBarSilent,
            topLeft = Offset.Zero,
            size = Size(size.width, h),
            cornerRadius = r
        )
        // Speech segments from Silero VAD
        for (span in spans) {
            val sx = (span.startFraction * size.width).coerceIn(0f, size.width)
            val ex = (span.endFraction * size.width).coerceIn(sx + h, size.width)
            drawRoundRect(
                color = RecorderColors.SpeechBarActive,
                topLeft = Offset(sx, 0f),
                size = Size((ex - sx).coerceAtLeast(h), h),
                cornerRadius = r
            )
        }
        // Playback progress highlight
        if (playProgress > 0f) {
            val px = (playProgress * size.width).coerceIn(0f, size.width)
            drawRoundRect(
                color = RecorderColors.RecordCoral,
                topLeft = Offset.Zero,
                size = Size(px.coerceAtLeast(h), h),
                cornerRadius = r
            )
        }
    }
}

@Composable
private fun RecordFloatingButton(
    enabled: Boolean,
    onClick: () -> Unit
) {
    Surface(
        modifier = Modifier
            .size(76.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, onClick = onClick),
        shape = CircleShape,
        color = if (enabled) RecorderColors.RecordCoral else RecorderColors.SurfaceElevated,
        shadowElevation = 8.dp
    ) {
        Box(contentAlignment = Alignment.Center) {
            Box(
                modifier = Modifier
                    .size(22.dp)
                    .clip(CircleShape)
                    .background(
                        if (enabled) RecorderColors.RecordCoralInner else RecorderColors.TextMuted
                    )
            )
        }
    }
}
