package io.github.fukahi.transcribe2mobilejp.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.fukahi.transcribe2mobilejp.audio.AudioCaptureController
import io.github.fukahi.transcribe2mobilejp.audio.AudioPlayerController
import io.github.fukahi.transcribe2mobilejp.audio.PlaybackState
import io.github.fukahi.transcribe2mobilejp.audio.RecordingForegroundService
import io.github.fukahi.transcribe2mobilejp.audio.WavUtil
import io.github.fukahi.transcribe2mobilejp.data.AppSettings
import io.github.fukahi.transcribe2mobilejp.data.ModelQuant
import io.github.fukahi.transcribe2mobilejp.data.RecordingItem
import io.github.fukahi.transcribe2mobilejp.data.RecordingsStore
import io.github.fukahi.transcribe2mobilejp.data.TimeFormatters
import io.github.fukahi.transcribe2mobilejp.data.VadSpan
import io.github.fukahi.transcribe2mobilejp.data.WordStamp
import io.github.fukahi.transcribe2mobilejp.model.DownloadProgress
import io.github.fukahi.transcribe2mobilejp.model.ModelManager
import io.github.fukahi.transcribe2mobilejp.nativebridge.TranscribeBridge
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.newSingleThreadContext
import kotlinx.coroutines.withContext
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

sealed interface AppScreen {
    data object Home : AppScreen
    data object Recording : AppScreen
    data class Detail(val recordingId: String) : AppScreen
}

enum class RecordingViewMode {
    WAVEFORM,
    TRANSCRIPT
}

data class ActiveRecordingState(
    val title: String = "",
    val startedAtMs: Long = 0L,
    val elapsedMs: Long = 0L,
    val isPaused: Boolean = false,
    val isFinalizing: Boolean = false,
    val viewMode: RecordingViewMode = RecordingViewMode.WAVEFORM,
    val amplitudes: List<Float> = emptyList(),
    val vadSpeaking: Boolean = false,
    val committedText: String = "",
    val partialText: String = ""
)

data class MainUiState(
    val screen: AppScreen = AppScreen.Home,
    val searchQuery: String = "",
    val recordings: List<RecordingItem> = emptyList(),
    val settings: AppSettings = AppSettings(),
    val modelReady: Boolean = false,
    val modelLoading: Boolean = false,
    val downloadedQuants: Set<ModelQuant> = emptySet(),
    val downloadProgress: DownloadProgress = DownloadProgress(),
    val activeRecording: ActiveRecordingState = ActiveRecordingState(),
    val retranscribingId: String? = null,
    val showSettings: Boolean = false,
    val statusMessage: String? = null
)

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class, kotlinx.coroutines.DelicateCoroutinesApi::class)
class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val store = RecordingsStore(appContext)
    private val modelManager = ModelManager(appContext)
    private val captureController = AudioCaptureController()
    val playerController = AudioPlayerController(viewModelScope)

    private val inferenceDispatcher = newSingleThreadContext("AsrInference")
    private val streamInferenceBusy = AtomicBoolean(false)
    // Monotonic session generation to prevent stale/discarded async results from leaking into new recordings
    private val recordingGeneration = AtomicLong(0L)

    private val _uiState = MutableStateFlow(MainUiState())
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()
    val playbackState: StateFlow<PlaybackState> = playerController.state

    private var timerJob: Job? = null
    private var downloadJob: Job? = null

    private val streamLock = Any()
    private val prerollBuffer = ArrayList<Float>()
    private val activeUtterance = ArrayList<Float>()
    private var inSpeech = false
    private var speechSamples = 0
    private var silenceSamples = 0
    private var samplesSincePartial = 0
    private val committedSegments = mutableListOf<String>()

    init {
        val recordings = store.loadRecordings()
        val settings = store.loadSettings()
        val downloaded = ModelQuant.entries.filter { modelManager.isModelDownloaded(it) }.toSet()
        _uiState.update {
            it.copy(
                recordings = recordings,
                settings = settings,
                downloadedQuants = downloaded
            )
        }
        if (modelManager.isModelDownloaded(settings.selectedQuant) && modelManager.isVadDownloaded()) {
            loadNativeModels(settings.selectedQuant, settings.threads)
        }
    }

    fun refreshDownloadedSet() {
        val downloaded = ModelQuant.entries.filter { modelManager.isModelDownloaded(it) }.toSet()
        _uiState.update { it.copy(downloadedQuants = downloaded) }
    }

    fun downloadSelectedModel(quant: ModelQuant = _uiState.value.settings.selectedQuant) {
        if (downloadJob?.isActive == true) return
        downloadJob = viewModelScope.launch {
            val res = modelManager.ensureDownloaded(quant) { prog ->
                _uiState.update { it.copy(downloadProgress = prog) }
            }
            refreshDownloadedSet()
            res.onSuccess {
                val updated = _uiState.value.settings.copy(selectedQuant = quant)
                store.saveSettings(updated)
                _uiState.update { it.copy(settings = updated) }
                loadNativeModels(quant, updated.threads)
            }
        }
    }

    fun cancelDownload() {
        downloadJob?.cancel()
        downloadJob = null
        _uiState.update { it.copy(downloadProgress = DownloadProgress()) }
    }

    fun deleteModelQuant(quant: ModelQuant) {
        if (_uiState.value.settings.selectedQuant == quant && _uiState.value.modelReady) {
            viewModelScope.launch(inferenceDispatcher) {
                TranscribeBridge.nativeReleaseModel()
                _uiState.update { it.copy(modelReady = false) }
            }
        }
        modelManager.deleteModel(quant)
        refreshDownloadedSet()
    }

    private fun loadNativeModels(quant: ModelQuant, threads: Int) {
        viewModelScope.launch {
            _uiState.update { it.copy(modelLoading = true) }
            val result = withContext(inferenceDispatcher) {
                // Cryptographically verify cached models before passing to native ggml
                if (!modelManager.verifyVadIntegrity()) {
                    runCatching { modelManager.vadFile().delete() }
                    return@withContext false to "VAD モデルの整合性検証に失敗しました。再ダウンロードしてください"
                }
                if (!modelManager.verifyModelIntegrity(quant)) {
                    modelManager.deleteModel(quant)
                    return@withContext false to "モデルの SHA-256 検証に失敗しました。再ダウンロードしてください"
                }

                val vadOk = TranscribeBridge.nativeInitVad(modelManager.vadFile().absolutePath)
                if (!vadOk) {
                    return@withContext false to "VAD モデルの読み込みに失敗しました"
                }
                val asrOk = TranscribeBridge.nativeInitModel(
                    modelManager.modelFile(quant).absolutePath,
                    threads
                )
                if (!asrOk) {
                    return@withContext false to "音声モデルの読み込みに失敗しました"
                }
                true to null
            }
            refreshDownloadedSet()
            _uiState.update {
                it.copy(
                    modelLoading = false,
                    modelReady = result.first,
                    statusMessage = result.second
                )
            }
        }
    }

    fun updateSearchQuery(q: String) {
        _uiState.update { it.copy(searchQuery = q) }
    }

    fun setShowSettings(show: Boolean) {
        _uiState.update { it.copy(showSettings = show) }
    }

    fun clearStatusMessage() {
        _uiState.update { it.copy(statusMessage = null) }
    }

    fun updateSettings(transform: (AppSettings) -> AppSettings) {
        val old = _uiState.value.settings
        val next = transform(old)
        store.saveSettings(next)
        _uiState.update { it.copy(settings = next) }

        val needReload = old.selectedQuant != next.selectedQuant || old.threads != next.threads
        if (needReload) {
            if (modelManager.isModelDownloaded(next.selectedQuant) && modelManager.isVadDownloaded()) {
                loadNativeModels(next.selectedQuant, next.threads)
            } else {
                _uiState.update { it.copy(modelReady = false) }
                downloadSelectedModel(next.selectedQuant)
            }
        }
    }

    fun openDetail(id: String) {
        _uiState.update { it.copy(screen = AppScreen.Detail(id)) }
    }

    fun goHome() {
        _uiState.update { it.copy(screen = AppScreen.Home) }
    }

    fun setRecordingViewMode(mode: RecordingViewMode) {
        _uiState.update {
            it.copy(activeRecording = it.activeRecording.copy(viewMode = mode))
        }
    }

    fun startRecording() {
        if (!_uiState.value.modelReady) {
            val quant = _uiState.value.settings.selectedQuant
            if (!modelManager.isModelDownloaded(quant)) {
                downloadSelectedModel(quant)
                _uiState.update { it.copy(statusMessage = "まずモデルをダウンロードしてください") }
            } else {
                loadNativeModels(quant, _uiState.value.settings.threads)
                _uiState.update { it.copy(statusMessage = "モデルを検証・読み込み中です...") }
            }
            return
        }

        playerController.stop()
        val gen = recordingGeneration.incrementAndGet()
        resetStreamingBuffers()
        viewModelScope.launch(inferenceDispatcher) {
            if (recordingGeneration.get() == gen) {
                TranscribeBridge.nativeVadReset()
            }
        }

        val now = System.currentTimeMillis()
        val title = TimeFormatters.defaultTitle(now)
        val started = captureController.start(
            onAmplitude = { amp ->
                if (recordingGeneration.get() != gen) return@start
                _uiState.update { state ->
                    val prev = state.activeRecording.amplitudes
                    val next = if (prev.size >= 80) prev.drop(1) + amp else prev + amp
                    state.copy(activeRecording = state.activeRecording.copy(amplitudes = next))
                }
            },
            onChunk = { chunk ->
                if (recordingGeneration.get() == gen && _uiState.value.settings.liveStreaming) {
                    handleStreamingChunk(gen, chunk)
                }
            },
            onLimitReached = {
                viewModelScope.launch {
                    if (recordingGeneration.get() == gen) {
                        _uiState.update { it.copy(statusMessage = "最大録音時間（60分）に達したため保存します") }
                        stopAndSaveRecording()
                    }
                }
            }
        )

        if (!started) {
            recordingGeneration.incrementAndGet()
            _uiState.update { it.copy(statusMessage = "マイクの初期化に失敗しました") }
            return
        }

        val serviceStarted = RecordingForegroundService.start(appContext)
        _uiState.update {
            it.copy(
                screen = AppScreen.Recording,
                statusMessage = if (!serviceStarted) "バックグラウンド録音通知を開始できませんでした（画面オンで継続）" else null,
                activeRecording = ActiveRecordingState(
                    title = title,
                    startedAtMs = now,
                    elapsedMs = 0L,
                    isPaused = false,
                    viewMode = RecordingViewMode.WAVEFORM,
                    amplitudes = emptyList()
                )
            )
        }

        timerJob?.cancel()
        timerJob = viewModelScope.launch {
            while (isActive && recordingGeneration.get() == gen) {
                val dur = captureController.getCapturedDurationMs()
                _uiState.update {
                    it.copy(activeRecording = it.activeRecording.copy(elapsedMs = dur))
                }
                delay(80L)
            }
        }
    }

    fun togglePauseRecording() {
        val nextPaused = !_uiState.value.activeRecording.isPaused
        captureController.setPaused(nextPaused)
        _uiState.update {
            it.copy(activeRecording = it.activeRecording.copy(isPaused = nextPaused))
        }
    }

    fun discardRecording() {
        // Invalidate generation and abort any in-flight streaming inference immediately
        recordingGeneration.incrementAndGet()
        TranscribeBridge.nativeCancelTranscribe()
        timerJob?.cancel()
        timerJob = null
        captureController.stopAndSnapshot()
        RecordingForegroundService.stop(appContext)
        resetStreamingBuffers()
        _uiState.update {
            it.copy(
                screen = AppScreen.Home,
                activeRecording = ActiveRecordingState()
            )
        }
    }

    fun stopAndSaveRecording() {
        if (_uiState.value.activeRecording.isFinalizing) return
        val finishedGen = recordingGeneration.get()
        // Advance generation and cancel any in-flight partial inference so final pass starts immediately
        recordingGeneration.incrementAndGet()
        TranscribeBridge.nativeCancelTranscribe()
        timerJob?.cancel()
        timerJob = null

        val active = _uiState.value.activeRecording
        val (pcmShorts, count) = captureController.stopAndSnapshot()
        RecordingForegroundService.stop(appContext)

        if (count < WavUtil.SAMPLE_RATE / 5) {
            resetStreamingBuffers()
            _uiState.update {
                it.copy(
                    screen = AppScreen.Home,
                    activeRecording = ActiveRecordingState(),
                    statusMessage = "録音が短すぎるため破棄しました"
                )
            }
            return
        }

        val fallbackCommitted = synchronized(streamLock) {
            val txt = committedSegments.joinToString("")
            txt
        }
        resetStreamingBuffers()

        _uiState.update {
            it.copy(activeRecording = it.activeRecording.copy(isFinalizing = true))
        }

        viewModelScope.launch {
            val settings = _uiState.value.settings
            val id = UUID.randomUUID().toString()
            val wavFile = store.newWavFile(id)
            val durationMs = (count.toLong() * 1000L) / WavUtil.SAMPLE_RATE

            val savedResult = withContext(inferenceDispatcher) {
                runCatching {
                    WavUtil.writePcm16Wav(wavFile, pcmShorts, count)
                    val pcmFloat = FloatArray(count) { i -> pcmShorts[i] / 32768.0f }

                    val rawSegs = TranscribeBridge.nativeVadSegments(pcmFloat)
                    val spans = mutableListOf<VadSpan>()
                    var i = 0
                    while (i + 1 < rawSegs.size) {
                        val s = (rawSegs[i].toFloat() / count).coerceIn(0f, 1f)
                        val e = (rawSegs[i + 1].toFloat() / count).coerceIn(s, 1f)
                        if (e - s > 0.004f) {
                            spans.add(VadSpan(s, e))
                        }
                        i += 2
                    }

                    val t0 = System.nanoTime()
                    val res = TranscribeBridge.transcribe(
                        pcm = pcmFloat,
                        lang = settings.language,
                        cleanStyle = settings.cleanStyle,
                        withWords = true
                    )
                    val inferMs = (System.nanoTime() - t0) / 1_000_000L

                    val finalText = if (res.ok && res.text.isNotBlank()) res.text.trim() else fallbackCommitted
                    val words = if (res.ok) {
                        res.words.map { WordStamp(it.t, it.s, it.e) }
                    } else emptyList()

                    RecordingItem(
                        id = id,
                        title = active.title.ifBlank { TimeFormatters.defaultTitle(active.startedAtMs) },
                        createdAtMs = active.startedAtMs.takeIf { it > 0 } ?: System.currentTimeMillis(),
                        durationMs = durationMs,
                        wavPath = wavFile.absolutePath,
                        transcript = finalText,
                        words = words,
                        vadSpans = spans,
                        language = res.language.ifBlank { settings.language },
                        cleanStyle = settings.cleanStyle,
                        modelQuant = settings.selectedQuant.id,
                        inferenceMs = inferMs
                    )
                }
            }

            savedResult.onSuccess { savedItem ->
                val updatedList = listOf(savedItem) + _uiState.value.recordings
                val persisted = withContext(Dispatchers.IO) { store.saveRecordings(updatedList) }
                if (persisted) {
                    _uiState.update {
                        it.copy(
                            recordings = updatedList,
                            activeRecording = ActiveRecordingState(),
                            screen = AppScreen.Detail(savedItem.id)
                        )
                    }
                } else {
                    withContext(Dispatchers.IO) { store.deleteRecordingFile(savedItem) }
                    _uiState.update {
                        it.copy(
                            activeRecording = ActiveRecordingState(),
                            screen = AppScreen.Home,
                            statusMessage = "録音データの保存に失敗しました（空き容量を確認してください）"
                        )
                    }
                }
            }.onFailure { err ->
                runCatching { wavFile.delete() }
                _uiState.update {
                    it.copy(
                        activeRecording = ActiveRecordingState(),
                        screen = AppScreen.Home,
                        statusMessage = "録音の保存に失敗しました: ${err.message ?: finishedGen}"
                    )
                }
            }
        }
    }

    fun renameRecording(id: String, newTitle: String) {
        val trimmed = newTitle.trim()
        if (trimmed.isEmpty()) return
        val updated = _uiState.value.recordings.map {
            if (it.id == id) it.copy(title = trimmed) else it
        }
        viewModelScope.launch {
            val saved = withContext(Dispatchers.IO) { store.saveRecordings(updated) }
            if (saved) {
                _uiState.update { it.copy(recordings = updated) }
            } else {
                _uiState.update { it.copy(statusMessage = "タイトルの保存に失敗しました") }
            }
        }
    }

    fun deleteRecording(id: String) {
        val target = _uiState.value.recordings.firstOrNull { it.id == id } ?: return
        if (playbackState.value.activeId == id) {
            playerController.stop()
        }
        val updated = _uiState.value.recordings.filterNot { it.id == id }
        viewModelScope.launch {
            val ok = withContext(Dispatchers.IO) {
                val fileDeleted = store.deleteRecordingFile(target)
                val metaSaved = store.saveRecordings(updated)
                fileDeleted && metaSaved
            }
            if (ok) {
                _uiState.update { state ->
                    val nextScreen = if (state.screen is AppScreen.Detail && state.screen.recordingId == id) {
                        AppScreen.Home
                    } else state.screen
                    state.copy(recordings = updated, screen = nextScreen)
                }
            } else {
                _uiState.update { it.copy(statusMessage = "録音の完全削除に失敗しました") }
            }
        }
    }

    fun retranscribeRecording(id: String) {
        if (!_uiState.value.modelReady || _uiState.value.retranscribingId != null) return
        val item = _uiState.value.recordings.firstOrNull { it.id == id } ?: return
        val settings = _uiState.value.settings

        _uiState.update { it.copy(retranscribingId = id) }
        viewModelScope.launch {
            val updatedItem = withContext(inferenceDispatcher) {
                val safeFile = runCatching { store.resolveSafeWavFile(item.id) }.getOrNull()
                    ?: return@withContext null
                val pcm = WavUtil.readWavAsFloatArray(safeFile)
                if (pcm.isEmpty()) return@withContext null
                val t0 = System.nanoTime()
                val res = TranscribeBridge.transcribe(
                    pcm = pcm,
                    lang = settings.language,
                    cleanStyle = settings.cleanStyle,
                    withWords = true
                )
                val inferMs = (System.nanoTime() - t0) / 1_000_000L
                if (!res.ok) return@withContext null
                item.copy(
                    transcript = res.text.trim(),
                    words = res.words.map { WordStamp(it.t, it.s, it.e) },
                    language = res.language.ifBlank { settings.language },
                    cleanStyle = settings.cleanStyle,
                    modelQuant = settings.selectedQuant.id,
                    inferenceMs = inferMs
                )
            }
            if (updatedItem != null) {
                val updatedList = _uiState.value.recordings.map {
                    if (it.id == id) updatedItem else it
                }
                val saved = withContext(Dispatchers.IO) { store.saveRecordings(updatedList) }
                _uiState.update {
                    it.copy(
                        recordings = if (saved) updatedList else it.recordings,
                        retranscribingId = null,
                        statusMessage = if (saved) "再文字起こし完了 (${updatedItem.inferenceMs} ms)" else "再文字起こし結果の保存に失敗しました"
                    )
                }
            } else {
                _uiState.update {
                    it.copy(
                        retranscribingId = null,
                        statusMessage = "再文字起こしに失敗しました"
                    )
                }
            }
        }
    }

    private fun resetStreamingBuffers() {
        synchronized(streamLock) {
            prerollBuffer.clear()
            activeUtterance.clear()
            inSpeech = false
            speechSamples = 0
            silenceSamples = 0
            samplesSincePartial = 0
            committedSegments.clear()
        }
    }

    private fun handleStreamingChunk(gen: Long, chunk: FloatArray) {
        if (recordingGeneration.get() != gen) return

        val sr = WavUtil.SAMPLE_RATE
        val prerollMax = (0.35f * sr).toInt()
        val minSpeechCommit = (0.45f * sr).toInt()
        val silenceCommit = (0.75f * sr).toInt()
        val partialStep = (1.6f * sr).toInt()
        val maxUtterance = (16.0f * sr).toInt()

        val vadProb = TranscribeBridge.nativeVadFeed(chunk)
        val isSpeechChunk = if (vadProb >= 0f) {
            vadProb >= 0.45f
        } else {
            var sq = 0.0
            for (v in chunk) sq += v * v
            kotlin.math.sqrt(sq / chunk.size) >= 0.014
        }

        var commitBuf: FloatArray? = null
        var partialBuf: FloatArray? = null
        var speakingNow = false

        synchronized(streamLock) {
            if (recordingGeneration.get() != gen) return
            if (isSpeechChunk) {
                if (!inSpeech) {
                    inSpeech = true
                    if (prerollBuffer.isNotEmpty()) {
                        activeUtterance.addAll(prerollBuffer)
                        prerollBuffer.clear()
                    }
                }
                for (v in chunk) activeUtterance.add(v)
                speechSamples += chunk.size
                silenceSamples = 0
                samplesSincePartial += chunk.size

                if (activeUtterance.size >= maxUtterance) {
                    commitBuf = activeUtterance.toFloatArray()
                    activeUtterance.clear()
                    inSpeech = false
                    speechSamples = 0
                    silenceSamples = 0
                    samplesSincePartial = 0
                } else if (samplesSincePartial >= partialStep && activeUtterance.size >= (0.8f * sr).toInt()) {
                    partialBuf = activeUtterance.toFloatArray()
                    samplesSincePartial = 0
                }
            } else {
                if (inSpeech) {
                    for (v in chunk) activeUtterance.add(v)
                    silenceSamples += chunk.size
                    samplesSincePartial += chunk.size
                    if (silenceSamples >= silenceCommit) {
                        if (speechSamples >= minSpeechCommit) {
                            commitBuf = activeUtterance.toFloatArray()
                        }
                        activeUtterance.clear()
                        inSpeech = false
                        speechSamples = 0
                        silenceSamples = 0
                        samplesSincePartial = 0
                    } else if (samplesSincePartial >= partialStep) {
                        partialBuf = activeUtterance.toFloatArray()
                        samplesSincePartial = 0
                    }
                } else {
                    for (v in chunk) prerollBuffer.add(v)
                    if (prerollBuffer.size > prerollMax) {
                        prerollBuffer.subList(0, prerollBuffer.size - prerollMax).clear()
                    }
                }
            }
            speakingNow = isSpeechChunk || inSpeech
        }

        if (recordingGeneration.get() != gen) return
        _uiState.update {
            it.copy(activeRecording = it.activeRecording.copy(vadSpeaking = speakingNow))
        }

        val settings = _uiState.value.settings
        if (commitBuf != null) {
            val audio = commitBuf!!
            viewModelScope.launch(inferenceDispatcher) {
                if (recordingGeneration.get() != gen) return@launch
                streamInferenceBusy.set(true)
                try {
                    val res = TranscribeBridge.transcribe(
                        pcm = audio,
                        lang = settings.language,
                        cleanStyle = settings.cleanStyle,
                        withWords = false
                    )
                    if (recordingGeneration.get() == gen && res.ok && res.text.isNotBlank()) {
                        val joined = synchronized(streamLock) {
                            if (recordingGeneration.get() != gen) return@synchronized null
                            committedSegments.add(res.text.trim())
                            committedSegments.joinToString("")
                        }
                        if (joined != null && recordingGeneration.get() == gen) {
                            _uiState.update {
                                it.copy(
                                    activeRecording = it.activeRecording.copy(
                                        committedText = joined,
                                        partialText = ""
                                    )
                                )
                            }
                        }
                    }
                } finally {
                    streamInferenceBusy.set(false)
                }
            }
        } else if (partialBuf != null && streamInferenceBusy.compareAndSet(false, true)) {
            val audio = partialBuf!!
            viewModelScope.launch(inferenceDispatcher) {
                try {
                    if (recordingGeneration.get() != gen) return@launch
                    val res = TranscribeBridge.transcribe(
                        pcm = audio,
                        lang = settings.language,
                        cleanStyle = settings.cleanStyle,
                        withWords = false
                    )
                    if (recordingGeneration.get() == gen && res.ok) {
                        _uiState.update {
                            it.copy(
                                activeRecording = it.activeRecording.copy(
                                    partialText = res.text.trim()
                                )
                            )
                        }
                    }
                } finally {
                    streamInferenceBusy.set(false)
                }
            }
        }
    }

    override fun onCleared() {
        super.onCleared()
        recordingGeneration.incrementAndGet()
        timerJob?.cancel()
        downloadJob?.cancel()
        playerController.stop()
        captureController.stopAndSnapshot()
        RecordingForegroundService.stop(appContext)
        inferenceDispatcher.close()
    }
}
