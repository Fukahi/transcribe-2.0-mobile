package io.github.fukahi.transcribe2mobilejp.ui

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PersistableBundle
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
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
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
import io.github.fukahi.transcribe2mobilejp.ui.theme.RecorderColors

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
    onBack: () -> Unit,
    onTogglePlay: () -> Unit,
    onSeekTo: (Long) -> Unit,
    onRename: (String) -> Unit,
    onRetranscribe: () -> Unit,
    onDelete: () -> Unit,
    onNotify: (String) -> Unit
) {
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
            .background(RecorderColors.Background)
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
                    contentDescription = "戻る",
                    tint = RecorderColors.TextPrimary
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
                    contentDescription = "名前変更",
                    tint = RecorderColors.TextSecondary
                )
            }
            IconButton(onClick = {
                copySensitiveText(context, "Transcript", item.transcript)
                onNotify("文字起こしをコピーしました")
            }) {
                Icon(
                    imageVector = Icons.Rounded.ContentCopy,
                    contentDescription = "コピー",
                    tint = RecorderColors.TextSecondary
                )
            }
            IconButton(onClick = {
                val share = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, item.transcript)
                }
                context.startActivity(Intent.createChooser(share, "文字起こし本文を共有"))
            }) {
                Icon(
                    imageVector = Icons.Rounded.Share,
                    contentDescription = "文字起こし本文を共有",
                    tint = RecorderColors.TextSecondary
                )
            }
            IconButton(onClick = { showDeleteDialog = true }) {
                Icon(
                    imageVector = Icons.Rounded.DeleteOutline,
                    contentDescription = "削除",
                    tint = RecorderColors.TextSecondary
                )
            }
        }

        // Main transcript card
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .padding(horizontal = 16.dp, vertical = 6.dp),
            shape = RoundedCornerShape(28.dp),
            color = RecorderColors.Surface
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
                    val speedText = if (item.inferenceMs > 0 && item.durationMs > 0) {
                        val rtf = item.inferenceMs.toFloat() / item.durationMs
                        "${item.modelQuant} · %.2fs (%.1fx)".format(item.inferenceMs / 1000f, 1f / rtf.coerceAtLeast(0.01f))
                    } else {
                        item.modelQuant
                    }
                    Text(
                        text = speedText,
                        style = MaterialTheme.typography.labelMedium,
                        color = RecorderColors.TextMuted
                    )

                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Surface(
                            shape = CircleShape,
                            color = RecorderColors.SurfaceElevated,
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable {
                                    val srt = TimeFormatters.toSrt(item)
                                    copySensitiveText(context, "SRT Subtitles", srt)
                                    onNotify("SRT字幕をコピーしました")
                                }
                        ) {
                            Text(
                                text = "SRTコピー",
                                style = MaterialTheme.typography.labelMedium,
                                color = RecorderColors.TextPrimary,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                            )
                        }
                        Surface(
                            shape = CircleShape,
                            color = RecorderColors.SurfaceElevated,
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
                                        color = RecorderColors.AccentBlue
                                    )
                                } else {
                                    Icon(
                                        imageVector = Icons.Rounded.Refresh,
                                        contentDescription = null,
                                        tint = RecorderColors.AccentBlue,
                                        modifier = Modifier.size(14.dp)
                                    )
                                }
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    text = "再変換",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = RecorderColors.AccentBlue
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
                                        color = if (highlighted) RecorderColors.AccentBlue else RecorderColors.TextPrimary,
                                        background = if (highlighted) {
                                            RecorderColors.AccentBlue.copy(alpha = 0.2f)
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
                            color = RecorderColors.TextPrimary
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
                            text = "音声が検出されませんでした",
                            style = MaterialTheme.typography.bodyLarge,
                            color = RecorderColors.TextMuted
                        )
                    }
                }
            }
        }

        // Bottom playback dock
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            shape = RoundedCornerShape(26.dp),
            color = RecorderColors.Surface
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp)
            ) {
                SpeechTimelineBar(
                    spans = item.vadSpans,
                    playProgress = playProgress,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(5.dp)
                )
                Slider(
                    value = playProgress,
                    onValueChange = { frac -> onSeekTo((frac * totalMs).toLong()) },
                    colors = SliderDefaults.colors(
                        thumbColor = RecorderColors.AccentBlue,
                        activeTrackColor = RecorderColors.AccentBlue,
                        inactiveTrackColor = RecorderColors.SurfaceElevated
                    ),
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = TimeFormatters.durationMmSs(currentMs),
                        style = MaterialTheme.typography.labelMedium
                    )
                    Surface(
                        modifier = Modifier
                            .size(54.dp)
                            .clip(CircleShape)
                            .clickable(onClick = onTogglePlay),
                        shape = CircleShape,
                        color = RecorderColors.AccentBlue
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                contentDescription = if (isPlaying) "一時停止" else "再生",
                                tint = RecorderColors.ToggleActiveIcon,
                                modifier = Modifier.size(28.dp)
                            )
                        }
                    }
                    Text(
                        text = TimeFormatters.durationMmSs(item.durationMs),
                        style = MaterialTheme.typography.labelMedium
                    )
                }
            }
        }
    }

    if (showRenameDialog) {
        AlertDialog(
            onDismissRequest = { showRenameDialog = false },
            containerColor = RecorderColors.Surface,
            title = { Text("タイトルを編集", color = RecorderColors.TextPrimary) },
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
                }) { Text("保存") }
            },
            dismissButton = {
                TextButton(onClick = { showRenameDialog = false }) { Text("キャンセル") }
            }
        )
    }

    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            containerColor = RecorderColors.Surface,
            title = { Text("この録音を削除しますか？", color = RecorderColors.TextPrimary) },
            text = { Text("音声ファイルと文字起こし結果が端末から完全に削除されます。", color = RecorderColors.TextSecondary) },
            confirmButton = {
                TextButton(onClick = {
                    showDeleteDialog = false
                    onDelete()
                }) { Text("削除", color = RecorderColors.RecordCoral) }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) { Text("キャンセル") }
            }
        )
    }
}
