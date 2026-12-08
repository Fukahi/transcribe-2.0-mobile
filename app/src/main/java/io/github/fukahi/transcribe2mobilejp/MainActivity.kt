package io.github.fukahi.transcribe2mobilejp

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import androidx.activity.viewModels
import androidx.core.content.IntentCompat
import androidx.core.content.ContextCompat
import io.github.fukahi.transcribe2mobilejp.ui.AppScreen
import io.github.fukahi.transcribe2mobilejp.ui.DetailScreen
import io.github.fukahi.transcribe2mobilejp.ui.HomeScreen
import io.github.fukahi.transcribe2mobilejp.ui.LocalAppStrings
import io.github.fukahi.transcribe2mobilejp.ui.MainViewModel
import io.github.fukahi.transcribe2mobilejp.ui.RecordingScreen
import io.github.fukahi.transcribe2mobilejp.ui.SettingsSheet
import io.github.fukahi.transcribe2mobilejp.ui.stringsFor
import io.github.fukahi.transcribe2mobilejp.ui.theme.BgCanvas
import io.github.fukahi.transcribe2mobilejp.ui.theme.TranscribeTheme
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val viewModel: MainViewModel by viewModels()

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    /** ACTION_SEND (EXTRA_STREAM) and ACTION_VIEW (data) audio hand-off from other apps. */
    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        // Do not re-import when the task is restored from Recents with its original launch intent
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
        val uri: Uri? = when (intent.action) {
            Intent.ACTION_SEND ->
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                    ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
            Intent.ACTION_VIEW -> intent.data
            else -> null
        }
        if (uri != null) {
            viewModel.importAudioUri(uri)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.Transparent.toArgb()),
            navigationBarStyle = SystemBarStyle.dark(BgCanvas.toArgb())
        )

        if (savedInstanceState == null) {
            handleIncomingIntent(intent)
        }

        setContent {
            TranscribeTheme {
                val vm = viewModel
                val state by vm.uiState.collectAsState()
                val playback by vm.playbackState.collectAsState()
                val strings = stringsFor(state.settings.uiLanguage)
                val snackbarHostState = remember { SnackbarHostState() }
                val scope = rememberCoroutineScope()

                val micPermissionLauncher = rememberLauncherForActivityResult(
                    contract = ActivityResultContracts.RequestMultiplePermissions()
                ) { grants ->
                    if (grants[Manifest.permission.RECORD_AUDIO] == true) {
                        vm.startRecording()
                    } else {
                        scope.launch {
                            snackbarHostState.showSnackbar(strings.micPermissionRequired)
                        }
                    }
                }

                val importLauncher = rememberLauncherForActivityResult(
                    contract = ActivityResultContracts.OpenDocument()
                ) { uri: Uri? ->
                    if (uri != null) vm.importAudioUri(uri)
                }

                fun requestImport() {
                    val quant = state.settings.selectedQuant
                    if (!state.modelReady && !state.modelLoading && !state.downloadProgress.active &&
                        !vm.isModelCached(quant)
                    ) {
                        scope.launch {
                            snackbarHostState.showSnackbar(strings.downloadModelFromSettings)
                        }
                        return
                    }
                    importLauncher.launch(
                        arrayOf("audio/*", "application/ogg", "video/3gpp", "video/webm")
                    )
                }

                fun requestMicAndRecord() {
                    val hasMic = ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.RECORD_AUDIO
                    ) == PackageManager.PERMISSION_GRANTED
                    if (hasMic) {
                        vm.startRecording()
                    } else {
                        val perms = buildList {
                            add(Manifest.permission.RECORD_AUDIO)
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                add(Manifest.permission.POST_NOTIFICATIONS)
                            }
                        }.toTypedArray()
                        micPermissionLauncher.launch(perms)
                    }
                }

                LaunchedEffect(state.statusMessage) {
                    state.statusMessage?.let { msg ->
                        snackbarHostState.showSnackbar(msg)
                        vm.clearStatusMessage()
                    }
                }

                BackHandler(enabled = state.screen !is AppScreen.Home) {
                    when (state.screen) {
                        is AppScreen.Detail -> vm.goHome()
                        is AppScreen.Recording -> {
                            // Do not accidentally cancel active recording on back press
                        }
                        AppScreen.Home -> Unit
                    }
                }

                CompositionLocalProvider(LocalAppStrings provides strings) {
                    Box(modifier = Modifier.fillMaxSize()) {
                        when (val screen = state.screen) {
                            AppScreen.Home -> {
                                HomeScreen(
                                    state = state,
                                    playback = playback,
                                    onSearchChange = vm::updateSearchQuery,
                                    onOpenSettings = { vm.setShowSettings(true) },
                                    onImportAudio = ::requestImport,
                                    onCancelImport = vm::cancelImport,
                                    onDownloadModel = { vm.downloadSelectedModel() },
                                    onStartRecord = ::requestMicAndRecord,
                                    onOpenRecording = vm::openDetail,
                                    onTogglePlay = { item ->
                                        vm.playerController.togglePlay(item.id, item.wavPath)
                                    }
                                )
                            }
                            AppScreen.Recording -> {
                                RecordingScreen(
                                    rec = state.activeRecording,
                                    liveStreamingEnabled = state.settings.liveStreaming,
                                    onTogglePause = vm::togglePauseRecording,
                                    onStop = vm::stopAndSaveRecording,
                                    onDiscard = vm::discardRecording,
                                    modelQuant = state.settings.selectedQuant.id,
                                    threads = state.settings.threads
                                )
                            }
                            is AppScreen.Detail -> {
                                val item = state.recordings.firstOrNull { it.id == screen.recordingId }
                                if (item != null) {
                                    DetailScreen(
                                        item = item,
                                        playback = playback,
                                        isRetranscribing = state.retranscribingId == item.id,
                                        retranscribeLabel = state.retranscribeProgress,
                                        onBack = vm::goHome,
                                        onTogglePlay = {
                                            vm.playerController.togglePlay(item.id, item.wavPath)
                                        },
                                        onSeekTo = { ms ->
                                            vm.playerController.seekTo(item.id, item.wavPath, ms)
                                        },
                                        onRename = { newTitle -> vm.renameRecording(item.id, newTitle) },
                                        onRetranscribe = { vm.retranscribeRecording(item.id) },
                                        onDelete = { vm.deleteRecording(item.id) },
                                        onNotify = { msg ->
                                            scope.launch { snackbarHostState.showSnackbar(msg) }
                                        }
                                    )
                                } else {
                                    vm.goHome()
                                }
                            }
                        }

                        if (state.showSettings) {
                            SettingsSheet(
                                state = state,
                                onDismiss = { vm.setShowSettings(false) },
                                onUpdateSettings = vm::updateSettings,
                                onDownloadQuant = vm::downloadSelectedModel,
                                onDeleteQuant = vm::deleteModelQuant
                            )
                        }

                        SnackbarHost(
                            hostState = snackbarHostState,
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .navigationBarsPadding()
                                .padding(bottom = 104.dp)
                        )
                    }
                }
            }
        }
    }
}
