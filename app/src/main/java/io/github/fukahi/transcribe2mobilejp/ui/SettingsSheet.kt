package io.github.fukahi.transcribe2mobilejp.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.fukahi.transcribe2mobilejp.data.AppSettings
import io.github.fukahi.transcribe2mobilejp.data.ModelQuant
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmerald
import io.github.fukahi.transcribe2mobilejp.ui.theme.AccentEmeraldSoft
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgCanvas
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgSurface2
import io.github.fukahi.transcribe2mobilejp.ui.theme.BorderHairline
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextMuted
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextPrimary
import io.github.fukahi.transcribe2mobilejp.ui.theme.TextSecondary

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsSheet(
    state: MainUiState,
    onDismiss: () -> Unit,
    onUpdateSettings: ((AppSettings) -> AppSettings) -> Unit,
    onDownloadQuant: (ModelQuant) -> Unit,
    onDeleteQuant: (ModelQuant) -> Unit
) {
    val settings = state.settings
    val strings = LocalAppStrings.current
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = BgSurface,
        contentColor = TextPrimary
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Text(
                text = strings.settingsTitle,
                style = MaterialTheme.typography.titleLarge
            )

            // Model quantization selection
            Text(
                text = strings.settingsModel,
                style = MaterialTheme.typography.labelMedium
            )
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ModelQuant.entries.forEach { quant ->
                    val selected = settings.selectedQuant == quant
                    val downloaded = quant in state.downloadedQuants
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = if (selected) AccentEmeraldSoft else BgCanvas,
                        border = BorderStroke(1.dp, if (selected) AccentEmerald else BorderHairline),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                onUpdateSettings { it.copy(selectedQuant = quant) }
                            }
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = strings.quantName(quant),
                                    style = MaterialTheme.typography.titleMedium
                                )
                                Text(
                                    text = "${quant.sizeLabel} · ${if (downloaded) strings.downloaded else strings.notDownloaded}",
                                    style = MaterialTheme.typography.bodyMedium
                                )
                            }
                            if (downloaded) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (selected) {
                                        Icon(
                                            imageVector = Icons.Rounded.CheckCircle,
                                            contentDescription = strings.selected,
                                            tint = AccentEmerald,
                                            modifier = Modifier.size(22.dp)
                                        )
                                    }
                                    IconButton(onClick = { onDeleteQuant(quant) }) {
                                        Icon(
                                            imageVector = Icons.Rounded.DeleteOutline,
                                            contentDescription = strings.deleteModel,
                                            tint = TextMuted
                                        )
                                    }
                                }
                            } else {
                                IconButton(onClick = { onDownloadQuant(quant) }) {
                                    Icon(
                                        imageVector = Icons.Rounded.Download,
                                        contentDescription = strings.download,
                                        tint = AccentEmerald
                                    )
                                }
                            }
                        }
                    }
                }
            }

            HorizontalDivider(color = BorderHairline)

            // Language
            val chipColors = FilterChipDefaults.filterChipColors(
                selectedContainerColor = AccentEmeraldSoft,
                selectedLabelColor = AccentEmerald,
                containerColor = BgCanvas,
                labelColor = TextSecondary
            )
            val switchColors = SwitchDefaults.colors(
                checkedThumbColor = BgCanvas,
                checkedTrackColor = AccentEmerald,
                checkedBorderColor = AccentEmerald,
                uncheckedThumbColor = TextSecondary,
                uncheckedTrackColor = BgSurface2,
                uncheckedBorderColor = BorderHairline
            )
            Text(text = strings.recognitionLanguage, style = MaterialTheme.typography.labelMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("ja" to "日本語", "auto" to strings.langAuto, "en" to "English").forEach { (code, label) ->
                    FilterChip(
                        selected = settings.language == code,
                        onClick = { onUpdateSettings { it.copy(language = code) } },
                        label = { Text(label) },
                        colors = chipColors
                    )
                }
            }

            // UI display language (placed right below the recognition language)
            Text(text = strings.displayLanguage, style = MaterialTheme.typography.labelMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("ja" to "日本語", "en" to "English").forEach { (code, label) ->
                    FilterChip(
                        selected = settings.uiLanguage == code,
                        onClick = { onUpdateSettings { it.copy(uiLanguage = code) } },
                        label = { Text(label) },
                        colors = chipColors
                    )
                }
            }

            // Style toggle
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(strings.cleanTitle, style = MaterialTheme.typography.titleMedium)
                    Text(
                        strings.cleanSub,
                        style = MaterialTheme.typography.bodyMedium
                    )
                }
                Switch(
                    checked = settings.cleanStyle,
                    onCheckedChange = { v -> onUpdateSettings { it.copy(cleanStyle = v) } },
                    colors = switchColors
                )
            }

            // Live pseudo-streaming toggle
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(strings.liveToggleTitle, style = MaterialTheme.typography.titleMedium)
                    Text(
                        strings.liveToggleSub,
                        style = MaterialTheme.typography.bodyMedium
                    )
                }
                Switch(
                    checked = settings.liveStreaming,
                    onCheckedChange = { v -> onUpdateSettings { it.copy(liveStreaming = v) } },
                    colors = switchColors
                )
            }

            // CPU Threads
            Text(text = strings.threadsTitle, style = MaterialTheme.typography.labelMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(2, 4, 6).forEach { nt ->
                    FilterChip(
                        selected = settings.threads == nt,
                        onClick = { onUpdateSettings { it.copy(threads = nt) } },
                        label = { Text(strings.threadsChip(nt)) },
                        colors = chipColors
                    )
                }
            }

            Spacer(Modifier.height(4.dp))
            Text(
                text = strings.settingsFooter,
                style = MaterialTheme.typography.labelMedium,
                color = TextMuted
            )
            Spacer(Modifier.height(10.dp))
        }
    }
}
