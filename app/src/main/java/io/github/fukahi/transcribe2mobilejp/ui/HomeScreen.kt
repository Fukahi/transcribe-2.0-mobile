package io.github.fukahi.transcribe2mobilejp.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.material.icons.rounded.FileUpload
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.runtime.getValue
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fukahi.transcribe2mobilejp.audio.PlaybackState
import io.github.fukahi.transcribe2mobilejp.data.RecordingItem
import io.github.fukahi.transcribe2mobilejp.data.TimeFormatters
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentAmber
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentAmberSoft
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmerald
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmeraldSoft
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgCanvas
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface2
import io.github.fukahi.transcribe2mobilejp.ui.theme.BorderHairline
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextMuted
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextPrimary
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextSecondary

@Composable
fun HomeScreen(
    state: MainUiState,
    playback: PlaybackState,
    onSearchChange: (String) -> Unit,
    onOpenSettings: () -> Unit,
    onImportAudio: () -> Unit,
    onCancelImport: () -> Unit,
    onDownloadModel: () -> Unit,
    onStartRecord: () -> Unit,
    onOpenRecording: (String) -> Unit,
    onTogglePlay: (RecordingItem) -> Unit
) {
    val strings = LocalAppStrings.current
    val filtered = remember(state.recordings, state.searchQuery) {
        val q = state.searchQuery.trim()
        if (q.isEmpty()) state.recordings
        else state.recordings.filter {
            it.title.contains(q, ignoreCase = true) ||
                it.transcript.contains(q, ignoreCase = true)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(BgCanvas)
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
        ) {
            StudioHeader(
                importEnabled = state.importing == null && !state.downloadProgress.active,
                onImportAudio = onImportAudio,
                onOpenSettings = onOpenSettings,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 18.dp, end = 14.dp, top = 12.dp, bottom = 12.dp)
            )

            StudioSearchBar(
                query = state.searchQuery,
                onQueryChange = onSearchChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
            )

            Spacer(Modifier.height(8.dp))

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(
                    start = 16.dp,
                    end = 16.dp,
                    top = 4.dp,
                    bottom = 140.dp
                ),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                state.importing?.let { imp ->
                    item(key = "import_banner") {
                        ImportProgressCard(progress = imp, onCancel = onCancelImport)
                    }
                }

                // Model setup / download banner (only shown when action or retry is needed)
                if (!state.modelReady && !state.modelLoading && !state.downloadProgress.active) {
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
                                .padding(top = 80.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                StudioEmblem(tileSize = 56.dp)
                                Spacer(Modifier.height(16.dp))
                                Text(
                                    text = if (state.searchQuery.isBlank()) strings.emptyNoRecordings else strings.emptyNoMatch,
                                    style = MaterialTheme.typography.titleMedium,
                                    color = TextSecondary
                                )
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = strings.emptyHint,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = TextMuted
                                )
                            }
                        }
                    }
                }

                items(filtered, key = { it.id }) { item ->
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

        // Bottom frosted dock with pill record CTA
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color.Transparent,
                            BgCanvas.copy(alpha = 0.88f),
                            BgCanvas
                        )
                    )
                )
                .navigationBarsPadding()
                .padding(top = 36.dp, bottom = 18.dp),
            contentAlignment = Alignment.Center
        ) {
            RecordPillButton(
                enabled = !state.downloadProgress.active && !state.modelLoading && state.importing == null,
                onClick = onStartRecord
            )
        }

        AnimatedVisibility(
            visible = state.modelLoading || state.downloadProgress.active,
            enter = fadeIn(animationSpec = tween(150)),
            exit = fadeOut(animationSpec = tween(300))
        ) {
            SplashLoadingOverlay(
                downloadProgress = if (state.downloadProgress.active) state.downloadProgress.progress else null
            )
        }
    }
}

@Composable
private fun SplashLoadingOverlay(downloadProgress: Float?) {
    val strings = LocalAppStrings.current
    val transition = rememberInfiniteTransition(label = "splash_loader")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1250, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "ring_angle"
    )
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = (Math.PI * 2.0).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1150, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "wave_phase"
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.radialGradient(
                    colors = listOf(
                        AccentEmerald.copy(alpha = 0.14f),
                        BgCanvas
                    ),
                    radius = 520f
                )
            )
            .clickable(enabled = true, onClick = {}),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Canvas(modifier = Modifier.size(96.dp)) {
                val strokePx = 2.6.dp.toPx()
                val ringInset = strokePx / 2f
                val ringSize = Size(size.width - strokePx, size.height - strokePx)

                rotate(degrees = angle) {
                    drawArc(
                        brush = Brush.sweepGradient(
                            0.0f to Color.Transparent,
                            0.55f to Color.Transparent,
                            0.82f to Color(0xFF0088FF),
                            0.98f to Color(0xFF8BE8FF),
                            1.0f to Color.Transparent
                        ),
                        startAngle = 0f,
                        sweepAngle = 360f,
                        useCenter = false,
                        topLeft = Offset(ringInset, ringInset),
                        size = ringSize,
                        style = Stroke(width = strokePx, cap = StrokeCap.Round)
                    )
                }

                val barCount = 5
                val barW = 4.5.dp.toPx()
                val gap = 5.dp.toPx()
                val totalW = barCount * barW + (barCount - 1) * gap
                val startX = (size.width - totalW) / 2f
                val centerY = size.height / 2f
                val minH = 8.dp.toPx()
                val maxH = 34.dp.toPx()

                for (i in 0 until barCount) {
                    val wave = (kotlin.math.sin(phase - i * 0.75f) + 1f) * 0.5f
                    val barH = minH + wave * (maxH - minH)
                    val x = startX + i * (barW + gap)
                    drawRoundRect(
                        brush = Brush.verticalGradient(
                            colors = listOf(Color(0xFF7CE4FF), Color(0xFF0088FF)),
                            startY = centerY - barH / 2f,
                            endY = centerY + barH / 2f
                        ),
                        topLeft = Offset(x, centerY - barH / 2f),
                        size = Size(barW, barH),
                        cornerRadius = CornerRadius(barW / 2f, barW / 2f),
                        alpha = 0.55f + 0.45f * wave
                    )
                }
            }

            val loadAnim = remember { Animatable(0.08f) }
            LaunchedEffect(downloadProgress == null) {
                if (downloadProgress == null) {
                    loadAnim.snapTo(0.08f)
                    loadAnim.animateTo(
                        targetValue = 0.92f,
                        animationSpec = tween(durationMillis = 2200, easing = FastOutSlowInEasing)
                    )
                }
            }
            val displayProgress = (downloadProgress ?: loadAnim.value).coerceIn(0f, 1f)

            Spacer(Modifier.height(24.dp))
            Text(
                text = if (downloadProgress != null) strings.splashDownloading else strings.splashLoading,
                style = MaterialTheme.typography.bodyMedium.copy(
                    fontSize = 13.sp,
                    letterSpacing = 0.4.sp
                ),
                color = TextSecondary.copy(alpha = 0.85f)
            )
            Spacer(Modifier.height(14.dp))
            LinearProgressIndicator(
                progress = { displayProgress },
                modifier = Modifier
                    .width(168.dp)
                    .height(3.dp)
                    .clip(CircleShape),
                color = AccentEmerald,
                trackColor = BorderHairline
            )
            Spacer(Modifier.height(10.dp))
            Text(
                text = "${(displayProgress * 100).toInt()}%",
                style = MaterialTheme.typography.labelMedium,
                color = TextMuted
            )
        }
    }
}

@Composable
private fun StudioHeader(
    importEnabled: Boolean,
    onImportAudio: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalAppStrings.current
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically
    ) {
        StudioEmblem(tileSize = 42.dp)
        Spacer(Modifier.width(12.dp))
        Text(
            text = strings.appTitle,
            style = MaterialTheme.typography.titleLarge.copy(fontSize = 20.sp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        Box(
            modifier = Modifier
                .size(42.dp)
                .clip(RoundedCornerShape(13.dp))
                .background(BgSurface)
                .border(BorderStroke(1.dp, BorderHairline), RoundedCornerShape(13.dp))
                .clickable(enabled = importEnabled, onClick = onImportAudio),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Rounded.FileUpload,
                contentDescription = strings.importAudio,
                tint = if (importEnabled) AccentEmerald else TextMuted,
                modifier = Modifier.size(22.dp)
            )
        }
        Spacer(Modifier.width(8.dp))
        Box(
            modifier = Modifier
                .size(42.dp)
                .clip(RoundedCornerShape(13.dp))
                .background(BgSurface)
                .border(BorderStroke(1.dp, BorderHairline), RoundedCornerShape(13.dp))
                .clickable(onClick = onOpenSettings),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Rounded.Settings,
                contentDescription = strings.settingsLabel,
                tint = TextSecondary,
                modifier = Modifier.size(22.dp)
            )
        }
    }
}

@Composable
private fun StudioSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalAppStrings.current
    Row(
        modifier = modifier
            .height(50.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(BgSurface)
            .border(BorderStroke(1.dp, BorderHairline), RoundedCornerShape(14.dp))
            .padding(start = 16.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = Icons.Rounded.Search,
            contentDescription = strings.searchIcon,
            tint = TextMuted,
            modifier = Modifier.size(20.dp)
        )
        Spacer(Modifier.width(12.dp))
        Box(modifier = Modifier.weight(1f)) {
            if (query.isEmpty()) {
                Text(
                    text = strings.searchPlaceholder,
                    color = TextMuted,
                    fontSize = 15.sp
                )
            }
            BasicTextField(
                value = query,
                onValueChange = onQueryChange,
                singleLine = true,
                textStyle = TextStyle(
                    color = TextPrimary,
                    fontSize = 15.sp
                ),
                cursorBrush = SolidColor(AccentEmerald),
                modifier = Modifier.fillMaxWidth()
            )
        }
        if (query.isNotEmpty()) {
            IconButton(onClick = { onQueryChange("") }) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = strings.searchClear,
                    tint = TextSecondary,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

@Composable
private fun ImportProgressCard(
    progress: ImportProgress,
    onCancel: () -> Unit
) {
    val strings = LocalAppStrings.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        color = BgSurface,
        border = BorderStroke(1.dp, BorderHairline)
    ) {
        Column(
            modifier = Modifier.padding(start = 18.dp, end = 8.dp, top = 12.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    imageVector = Icons.Rounded.FileUpload,
                    contentDescription = null,
                    tint = AccentEmerald,
                    modifier = Modifier.size(20.dp)
                )
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = progress.fileName,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = progress.detail ?: strings.stageLabel(progress.stage),
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextSecondary
                    )
                }
                IconButton(onClick = onCancel) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = strings.importCancel,
                        tint = TextSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
            val barModifier = Modifier
                .fillMaxWidth()
                .padding(end = 10.dp)
                .height(6.dp)
                .clip(CircleShape)
            val fraction = progress.fraction
            if (fraction != null) {
                LinearProgressIndicator(
                    progress = { fraction.coerceIn(0f, 1f) },
                    modifier = barModifier,
                    color = AccentEmerald,
                    trackColor = BgSurface2
                )
            } else {
                LinearProgressIndicator(
                    modifier = barModifier,
                    color = AccentEmerald,
                    trackColor = BgSurface2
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
    val strings = LocalAppStrings.current
    val prog = state.downloadProgress
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        color = BgSurface,
        border = BorderStroke(1.dp, BorderHairline)
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (prog.active) {
                Text(
                    text = strings.downloadingModel,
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
                    color = AccentEmerald,
                    trackColor = BgSurface2
                )
            } else if (state.modelLoading) {
                Text(
                    text = strings.loadingModelToMemory,
                    style = MaterialTheme.typography.titleMedium
                )
                LinearProgressIndicator(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp)
                        .clip(CircleShape),
                    color = AccentEmerald,
                    trackColor = BgSurface2
                )
            } else {
                Text(
                    text = strings.modelSetupTitle,
                    style = MaterialTheme.typography.titleMedium
                )
                Text(
                    text = strings.modelSetupDesc(state.settings.selectedQuant.sizeLabel),
                    style = MaterialTheme.typography.bodyMedium
                )
                if (prog.error != null) {
                    Text(
                        text = prog.error,
                        color = AccentAmber,
                        style = MaterialTheme.typography.bodyMedium
                    )
                }
                Button(
                    onClick = onDownload,
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = AccentEmerald,
                        contentColor = BgCanvas
                    )
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Download,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(strings.downloadButton(state.settings.selectedQuant.sizeLabel), fontWeight = FontWeight.SemiBold)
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
    val strings = LocalAppStrings.current
    val shape = RoundedCornerShape(18.dp)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .clip(shape)
            .background(BgSurface)
            .border(BorderStroke(1.dp, BorderHairline), shape)
            .clickable(onClick = onClick)
    ) {
        // 3dp vertical accent stripe
        Box(
            modifier = Modifier
                .width(3.dp)
                .fillMaxHeight()
                .background(if (isPlaying) AccentAmber else AccentEmerald)
        )

        Column(
            modifier = Modifier
                .weight(1f)
                .padding(start = 16.dp, end = 12.dp, top = 14.dp, bottom = 14.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = item.title,
                        style = MaterialTheme.typography.titleLarge.copy(fontSize = 17.sp),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = "${TimeFormatters.dateSubtitle(item.createdAtMs, strings.code)} · ${TimeFormatters.durationMmSs(item.durationMs)}",
                        style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp),
                        color = TextMuted
                    )
                }
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(CircleShape)
                        .background(if (isPlaying) AccentAmberSoft else AccentEmeraldSoft)
                        .clickable(onClick = onTogglePlay),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = if (isPlaying) strings.pause else strings.play,
                        tint = if (isPlaying) AccentAmber else AccentEmerald,
                        modifier = Modifier.size(24.dp)
                    )
                }
            }

            Spacer(Modifier.height(12.dp))

            WaveformSparkline(
                seedKey = item.id,
                spans = item.vadSpans,
                playProgress = playProgress,
                barCount = 32,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(34.dp)
            )

            if (item.transcript.isNotBlank()) {
                Spacer(Modifier.height(10.dp))
                Text(
                    text = item.transcript,
                    style = MaterialTheme.typography.bodyMedium.copy(lineHeight = 22.sp),
                    color = TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
private fun RecordPillButton(
    enabled: Boolean,
    onClick: () -> Unit
) {
    val strings = LocalAppStrings.current
    Row(
        modifier = Modifier
            .height(58.dp)
            .clip(CircleShape)
            .background(if (enabled) AccentEmerald else BgSurface2)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(start = 10.dp, end = 26.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(38.dp)
                .clip(CircleShape)
                .background(if (enabled) BgCanvas else BgSurface),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Rounded.Mic,
                contentDescription = null,
                tint = if (enabled) AccentAmber else TextMuted,
                modifier = Modifier.size(22.dp)
            )
        }
        Spacer(Modifier.width(12.dp))
        Text(
            text = strings.startRecording,
            color = if (enabled) BgCanvas else TextMuted,
            fontSize = 17.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 0.5.sp
        )
    }
}
