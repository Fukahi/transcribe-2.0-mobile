package io.github.fukahi.transcribe2mobilejp.ui

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fukahi.transcribe2mobilejp.audio.PlaybackState
import io.github.fukahi.transcribe2mobilejp.data.RecordingItem
import io.github.fukahi.transcribe2mobilejp.data.TimeFormatters
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentAmber
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmerald
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmeraldSoft
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgCanvas
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface2
import io.github.fukahi.transcribe2mobilejp.ui.theme.BorderHairline
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextMuted
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextPrimary
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextSecondary

private fun copySensitiveText(context: Context, label: String, text: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val clip = ClipData.newPlainText(label, text).apply {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            description.extras = PersistableBundle().apply {
                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
            }
        }
    }
    cm.setPrimaryClip(clip)
}

@Composable
fun DetailScreen(
    item: RecordingItem,
    playback: PlaybackState,
    isRetranscribing: Boolean,
    retranscribeLabel: String? = null,
    onBack: () -> Unit,
    onTogglePlay: () -> Unit,
    onSeekTo: (Long) -> Unit,
    onRename: (String) -> Unit,
    onRetranscribe: () -> Unit,
    onDelete: () -> Unit,
    onNotify: (String) -> Unit
) {
    val strings = LocalAppStrings.current
    val context = LocalContext.current
    var showRenameDialog by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }
    var titleInput by remember(item.title) { mutableStateOf(item.title) }

    val isActive = playback.activeId == item.id
    val isPlaying = isActive && playback.isPlaying
    val currentMs = if (isActive) playback.positionMs else 0L
    val totalMs = item.durationMs.coerceAtLeast(1L)
    val playProgress = (currentMs.toFloat() / totalMs).coerceIn(0f, 1f)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BgCanvas)
            .statusBarsPadding()
            .navigationBarsPadding()
    ) {
        // Top bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = strings.back,
                    tint = TextPrimary
                )
            }
            Text(
                text = item.title,
                style = MaterialTheme.typography.titleMedium.copy(fontSize = 18.sp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .clickable { showRenameDialog = true }
            )
            IconButton(onClick = { showRenameDialog = true }) {
                Icon(
                    imageVector = Icons.Rounded.Edit,
                    contentDescription = strings.rename,
                    tint = TextSecondary
                )
            }
            IconButton(onClick = {
                copySensitiveText(context, "Transcript", item.transcript)
                onNotify(strings.copiedTranscript)
            }) {
                Icon(
                    imageVector = Icons.Rounded.ContentCopy,
                    contentDescription = strings.copyLabel,
                    tint = TextSecondary
                )
            }
            IconButton(onClick = {
                val share = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, item.transcript)
                }
                context.startActivity(Intent.createChooser(share, strings.shareChooser))
            }) {
                Icon(
                    imageVector = Icons.Rounded.Share,
                    contentDescription = strings.shareChooser,
                    tint = TextSecondary
                )
            }
            IconButton(onClick = { showDeleteDialog = true }) {
                Icon(
                    imageVector = Icons.Rounded.DeleteOutline,
                    contentDescription = strings.delete,
                    tint = TextSecondary
                )
            }
        }

        // Main transcript card
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .padding(horizontal = 16.dp, vertical = 6.dp),
            shape = RoundedCornerShape(20.dp),
            color = BgSurface,
            border = BorderStroke(1.dp, BorderHairline)
        ) {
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
                        text = "${TimeFormatters.dateSubtitle(item.createdAtMs, strings.code)} · ${TimeFormatters.durationMmSs(item.durationMs)}",
                        style = MaterialTheme.typography.labelMedium,
                        color = TextMuted
                    )

                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Surface(
                            shape = CircleShape,
                            color = BgSurface2,
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable {
                                    val srt = TimeFormatters.toSrt(item)
                                    copySensitiveText(context, "SRT Subtitles", srt)
                                    onNotify(strings.copiedSrt)
                                }
                        ) {
                            Text(
                                text = strings.copySrt,
                                style = MaterialTheme.typography.labelMedium,
                                color = TextPrimary,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                            )
                        }
                        Surface(
                            shape = CircleShape,
                            color = BgSurface2,
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable(enabled = !isRetranscribing, onClick = onRetranscribe)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                if (isRetranscribing) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(12.dp),
                                        strokeWidth = 2.dp,
                                        color = AccentEmerald
                                    )
                                } else {
                                    Icon(
                                        imageVector = Icons.Rounded.Refresh,
                                        contentDescription = null,
                                        tint = AccentEmerald,
                                        modifier = Modifier.size(14.dp)
                                    )
                                }
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    text = if (isRetranscribing && retranscribeLabel != null) retranscribeLabel else strings.retranscribe,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = AccentEmerald
                                )
                            }
                        }
                    }
                }

                Spacer(Modifier.height(14.dp))

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                ) {
                    if (item.words.isNotEmpty()) {
                        val annotated = remember(item.words, isActive, currentMs) {
                            buildAnnotatedString {
                                item.words.forEachIndexed { idx, w ->
                                    val highlighted = isActive && currentMs in w.startMs..w.endMs
                                    val style = SpanStyle(
                                        color = if (highlighted) AccentEmerald else TextPrimary,
                                        background = if (highlighted) {
                                            AccentEmeraldSoft
                                        } else {
                                            androidx.compose.ui.graphics.Color.Transparent
                                        },
                                        fontWeight = if (highlighted) FontWeight.SemiBold else FontWeight.Normal
                                    )
                                    // Insert a space only between adjacent ASCII/Latin words
                                    if (idx > 0) {
                                        val prev = item.words[idx - 1].text
                                        val prevIsAscii = prev.lastOrNull()?.let { it.isLetterOrDigit() && it.code < 128 } == true
                                        val curIsAscii = w.text.firstOrNull()?.let { it.isLetterOrDigit() && it.code < 128 } == true
                                        if (prevIsAscii && curIsAscii) {
                                            append(" ")
                                        }
                                    }
                                    withLink(
                                        LinkAnnotation.Clickable(
                                            tag = "w_$idx",
                                            styles = TextLinkStyles(style = style),
                                            linkInteractionListener = { onSeekTo(w.startMs) }
                                        )
                                    ) {
                                        append(w.text)
                                    }
                                }
                            }
                        }
                        Text(
                            text = annotated,
                            fontSize = 18.sp,
                            lineHeight = 30.sp,
                            color = TextPrimary
                        )
                    } else if (item.transcript.isNotBlank()) {
                        Text(
                            text = item.transcript,
                            style = MaterialTheme.typography.bodyLarge.copy(
                                fontSize = 18.sp,
                                lineHeight = 30.sp
                            )
                        )
                    } else {
                        Text(
                            text = strings.noSpeech,
                            style = MaterialTheme.typography.bodyLarge,
                            color = TextMuted
                        )
                    }
                }
            }
        }

        // Bottom playback dock: multi-bar waveform scrubber + transport
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            shape = RoundedCornerShape(20.dp),
            color = BgSurface,
            border = BorderStroke(1.dp, BorderHairline)
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp)
            ) {
                WaveformSparkline(
                    seedKey = item.id,
                    spans = item.vadSpans,
                    playProgress = playProgress,
                    barCount = 48,
                    onScrub = { frac -> onSeekTo((frac * totalMs).toLong()) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp)
                )
                Spacer(Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = TimeFormatters.durationMmSs(currentMs),
                        style = MaterialTheme.typography.labelMedium.copy(
                            fontFeatureSettings = "tnum"
                        )
                    )
                    Surface(
                        modifier = Modifier
                            .size(56.dp)
                            .clip(CircleShape)
                            .clickable(onClick = onTogglePlay),
                        shape = CircleShape,
                        color = AccentEmerald
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                contentDescription = if (isPlaying) strings.pause else strings.play,
                                tint = BgCanvas,
                                modifier = Modifier.size(30.dp)
                            )
                        }
                    }
                    Text(
                        text = TimeFormatters.durationMmSs(item.durationMs),
                        style = MaterialTheme.typography.labelMedium.copy(
                            fontFeatureSettings = "tnum"
                        )
                    )
                }
            }
        }
    }

    if (showRenameDialog) {
        AlertDialog(
            onDismissRequest = { showRenameDialog = false },
            containerColor = BgSurface,
            title = { Text(strings.editTitle, color = TextPrimary) },
            text = {
                OutlinedTextField(
                    value = titleInput,
                    onValueChange = { titleInput = it },
                    singleLine = true
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    onRename(titleInput)
                    showRenameDialog = false
                }) { Text(strings.save) }
            },
            dismissButton = {
                TextButton(onClick = { showRenameDialog = false }) { Text(strings.cancel) }
            }
        )
    }

    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            containerColor = BgSurface,
            title = { Text(strings.deleteTitle, color = TextPrimary) },
            text = { Text(strings.deleteBody, color = TextSecondary) },
            confirmButton = {
                TextButton(onClick = {
                    showDeleteDialog = false
                    onDelete()
                }) { Text(strings.delete, color = AccentAmber) }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) { Text(strings.cancel) }
            }
        )
    }
}
