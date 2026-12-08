package io.github.fukahi.transcribe2mobilejp.ui

import android.app.Application
import android.content.ContentResolver
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.fukahi.transcribe2mobilejp.audio.AudioCaptureController
import io.github.fukahi.transcribe2mobilejp.audio.AudioDecodeException
import io.github.fukahi.transcribe2mobilejp.audio.AudioFileDecoder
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
import io.github.fukahi.transcribe2mobilejp.nativebridge.NativeTranscribeResponse
import io.github.fukahi.transcribe2mobilejp.nativebridge.TranscribeBridge
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.newSingleThreadContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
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

enum class ImportStage {
    DECODING,
    LOADING_MODEL,
    TRANSCRIBING
}

data class ImportProgress(
    val fileName: String,
    val stage: ImportStage,
    /** Overrides the stage label, e.g. "Transcribing (2/7)..." / "文字起こし中 (2/7)...". */
    val detail: String? = null,
    /** Determinate progress 0..1, or null for an indeterminate bar. */
    val fraction: Float? = null
)

/** Transcription window for long audio: 5 minutes @ 16 kHz (~19 MB of floats). */
private const val ASR_CHUNK_SAMPLES = WavUtil.SAMPLE_RATE * 300

private data class AsrOutcome(
    val ok: Boolean,
    val text: String,
    val words: List<WordStamp>,
    val spans: List<VadSpan>,
    val language: String,
    val inferenceMs: Long,
    val error: String?,
    val failedChunks: Int = 0
)

/** Accumulates per-chunk results so a cancelled long transcription keeps what already completed. */
private class ChunkedAsrAccumulator {
    var text: String = ""
    val words = ArrayList<WordStamp>()
    val spans = ArrayList<VadSpan>()
    var language: String = ""
    var inferenceMs: Long = 0L
    var chunksOk = 0
    var chunksFailed = 0
    var chunksDone = 0
    var totalChunks = 0
    var lastError: String? = null

    fun append(chunkText: String) {
        val t = chunkText.trim()
        if (t.isEmpty()) return
        text = joinTranscripts(text, t)
    }

    fun toOutcome() = AsrOutcome(
        ok = chunksOk > 0,
        text = text,
        words = words.toList(),
        spans = spans.toList(),
        language = language,
        inferenceMs = inferenceMs,
        error = if (chunksOk > 0) null else (lastError ?: "transcribe error"),
        failedChunks = chunksFailed
    )
}

/** Joins chunk transcripts: no separator between CJK text, a single space between ASCII words. */
internal fun joinTranscripts(a: String, b: String): String {
    if (a.isEmpty()) return b
    if (b.isEmpty()) return a
    val l = a.last()
    val r = b.first()
    fun asciiWord(c: Char) = c.code < 128 && c.isLetterOrDigit()
    return if (asciiWord(l) && asciiWord(r)) "$a $b" else a + b
}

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
    val retranscribeProgress: String? = null,
    val importing: ImportProgress? = null,
    val showSettings: Boolean = false,
    val statusMessage: String? = null
)

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class, kotlinx.coroutines.DelicateCoroutinesApi::class)
class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val store = RecordingsStore(appContext)

    // Serializes every history mutation (read latest list -> transform -> disk write -> publish) so concurrent
    // import completion / rename / delete / retranscribe can't clobber each other or resurrect a deleted item.
    private val recordingsMutex = Mutex()

    /**
     * Applies [transform] to the latest recordings list under [recordingsMutex], persists, then publishes it.
     * [transform] returns null for "no change" (e.g. the item was deleted meanwhile) -> this returns null.
     * Otherwise returns whether the list was persisted; with [keepIfUnsaved] the in-memory list is updated even if the write failed.
     */
    private suspend fun mutateRecordings(
        keepIfUnsaved: Boolean = true,
        transform: (List<RecordingItem>) -> List<RecordingItem>?
    ): Boolean? = recordingsMutex.withLock {
        val next = transform(_uiState.value.recordings) ?: return@withLock null
        val saved = withContext(Dispatchers.IO) { store.saveRecordings(next) }
        if (saved || keepIfUnsaved) _uiState.update { it.copy(recordings = next) }
        saved
    }
    private val modelManager = ModelManager(appContext)
    private val captureController = AudioCaptureController()
    val playerController = AudioPlayerController(viewModelScope)

    private val inferenceDispatcher = newSingleThreadContext("AsrInference")
    private val streamInferenceBusy = AtomicBoolean(false)
    // Session generation: drops stale async results from discarded recordings
    private val recordingGeneration = AtomicLong(0L)
    private var isStartingRecording = false

    private val _uiState = MutableStateFlow(MainUiState())
    /** Strings for the currently selected display language (user-facing messages). */
    private val str: AppStrings get() = stringsFor(_uiState.value.settings.uiLanguage)
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()
    val playbackState: StateFlow<PlaybackState> = playerController.state

    private var timerJob: Job? = null
    private var downloadJob: Job? = null
    private var importJob: Job? = null
    private var modelLoadJob: Job? = null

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

    fun isModelCached(quant: ModelQuant): Boolean =
        modelManager.isModelDownloaded(quant) && modelManager.isVadDownloaded()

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

    private fun loadNativeModels(quant: ModelQuant, threads: Int): Job {
        val job = viewModelScope.launch {
            _uiState.update { it.copy(modelLoading = true) }
            val result = withContext(inferenceDispatcher) {
                // Cryptographically verify cached models before passing to native ggml
                if (!modelManager.verifyVadIntegrity()) {
                    runCatching { modelManager.vadFile().delete() }
                    return@withContext false to str.vadVerifyFail
                }
                if (!modelManager.verifyModelIntegrity(quant)) {
                    modelManager.deleteModel(quant)
                    return@withContext false to str.modelShaFail
                }

                val vadOk = TranscribeBridge.nativeInitVad(modelManager.vadFile().absolutePath)
                if (!vadOk) {
                    return@withContext false to str.vadLoadFail
                }
                val asrOk = TranscribeBridge.nativeInitModel(
                    modelManager.modelFile(quant).absolutePath,
                    threads
                )
                if (!asrOk) {
                    return@withContext false to str.asrLoadFail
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
        modelLoadJob = job
        return job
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
        if (isStartingRecording) return
        if (_uiState.value.retranscribingId != null) {
            _uiState.update { it.copy(statusMessage = str.busyRetranscribing) }
            return
        }
        isStartingRecording = true
        try {
            startRecordingInternal()
        } finally {
            isStartingRecording = false
        }
    }

    private fun startRecordingInternal() {
        if (_uiState.value.screen is AppScreen.Recording || _uiState.value.activeRecording.isFinalizing) return
        if (_uiState.value.importing != null) {
            _uiState.update { it.copy(statusMessage = str.busyImporting) }
            return
        }
        if (!_uiState.value.modelReady) {
            val quant = _uiState.value.settings.selectedQuant
            if (!modelManager.isModelDownloaded(quant)) {
                downloadSelectedModel(quant)
                _uiState.update { it.copy(statusMessage = str.downloadModelFirst) }
            } else {
                loadNativeModels(quant, _uiState.value.settings.threads)
                _uiState.update { it.copy(statusMessage = str.modelLoadingWait) }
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
        val title = TimeFormatters.defaultTitle(now, _uiState.value.settings.uiLanguage)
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
                        _uiState.update { it.copy(statusMessage = str.maxRecordingReached) }
                        stopAndSaveRecording()
                    }
                }
            },
            onCaptureError = {
                viewModelScope.launch {
                    if (recordingGeneration.get() == gen) {
                        _uiState.update { it.copy(statusMessage = str.micInterrupted) }
                        stopAndSaveRecording()
                    }
                }
            }
        )

        if (!started) {
            recordingGeneration.incrementAndGet()
            _uiState.update { it.copy(statusMessage = str.micInitFailed) }
            return
        }

        val serviceStarted = RecordingForegroundService.start(appContext)
        _uiState.update {
            it.copy(
                screen = AppScreen.Recording,
                statusMessage = if (!serviceStarted) str.bgNotificationFailed else null,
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
        // Invalidate the session and abort in-flight streaming inference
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
        // Invalidate the session and cancel in-flight partial inference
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
                    statusMessage = str.recordingTooShort
                )
            }
            return
        }

        val fallbackCommitted = synchronized(streamLock) {
            committedSegments.joinToString("")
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
            val createdAt = active.startedAtMs.takeIf { it > 0 } ?: System.currentTimeMillis()

            // Write the WAV first; only a failure here may delete it. Later failures must keep it.
            val wavResult = withContext(Dispatchers.IO) {
                runCatching { WavUtil.writePcm16Wav(wavFile, pcmShorts, count) }
            }
            if (wavResult.isFailure) {
                runCatching { wavFile.delete() }
                _uiState.update {
                    it.copy(
                        activeRecording = ActiveRecordingState(),
                        screen = AppScreen.Home,
                        statusMessage = str.recordingSaveFailed(wavResult.exceptionOrNull()?.message ?: str.wavWriteError)
                    )
                }
                return@launch
            }

            // Register immediately (live text as provisional transcript) so a later failure never loses it.
            val provisional = RecordingItem(
                id = id,
                title = active.title.ifBlank { TimeFormatters.defaultTitle(createdAt, _uiState.value.settings.uiLanguage) },
                createdAtMs = createdAt,
                durationMs = durationMs,
                wavPath = wavFile.absolutePath,
                transcript = fallbackCommitted,
                language = settings.language,
                cleanStyle = settings.cleanStyle,
                modelQuant = settings.selectedQuant.id
            )
            // The in-memory list is the source of truth; the next successful save persists it.
            val provisionalPersisted = mutateRecordings { listOf(provisional) + it } == true

            // Final transcription; any failure keeps the WAV and provisional entry.
            val asr = withContext(inferenceDispatcher) {
                try {
                    if (count > ASR_CHUNK_SAMPLES) {
                        // Long recording: transcribe 5-minute windows read back from the saved WAV.
                        transcribeWavChunked(wavFile, settings, ChunkedAsrAccumulator()) { _, _ -> }
                    } else {
                        runAsrBlocking(FloatArray(count) { i -> pcmShorts[i] / 32768.0f }, settings)
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    AsrOutcome(false, "", emptyList(), emptyList(), "", 0L, e.message ?: "transcribe error")
                }
            }

            val finalItem = if (asr.ok || asr.spans.isNotEmpty()) {
                provisional.copy(
                    transcript = if (asr.ok && asr.text.isNotBlank()) asr.text else fallbackCommitted,
                    words = if (asr.ok) asr.words else emptyList(),
                    vadSpans = asr.spans,
                    language = if (asr.ok) asr.language.ifBlank { settings.language } else settings.language,
                    inferenceMs = if (asr.ok) asr.inferenceMs else 0L
                )
            } else provisional

            val persisted = mutateRecordings { list ->
                if (list.none { it.id == id }) null else list.map { if (it.id == id) finalItem else it }
            }
            val deleted = persisted == null // user deleted it while it was being transcribed

            val message = when {
                deleted -> null
                persisted == false && !provisionalPersisted ->
                    str.listSaveFailedKept
                !asr.ok && finalItem.transcript.isBlank() ->
                    str.transcribeFailedSaved
                !asr.ok ->
                    str.liveResultSaved
                else -> null
            }
            _uiState.update {
                it.copy(
                    activeRecording = ActiveRecordingState(),
                    screen = if (deleted) AppScreen.Home else AppScreen.Detail(id),
                    statusMessage = message ?: it.statusMessage
                )
            }
        }
    }

    /** VAD spans + full transcription. Never throws: failures are reported in the returned outcome. Run on [inferenceDispatcher]. */
    private fun runAsrBlocking(pcm: FloatArray, settings: AppSettings): AsrOutcome {
        val spans = runCatching {
            val rawSegs = TranscribeBridge.nativeVadSegments(pcm)
            val out = mutableListOf<VadSpan>()
            var i = 0
            while (i + 1 < rawSegs.size) {
                val s = (rawSegs[i].toFloat() / pcm.size).coerceIn(0f, 1f)
                val e = (rawSegs[i + 1].toFloat() / pcm.size).coerceIn(s, 1f)
                if (e - s > 0.004f) out.add(VadSpan(s, e))
                i += 2
            }
            out.toList()
        }.getOrDefault(emptyList())

        val t0 = System.nanoTime()
        val res = runCatching {
            TranscribeBridge.transcribe(
                pcm = pcm,
                lang = settings.language,
                cleanStyle = settings.cleanStyle,
                withWords = true
            )
        }.getOrElse { NativeTranscribeResponse(ok = false, error = it.message ?: "transcribe error") }
        val inferMs = (System.nanoTime() - t0) / 1_000_000L

        return AsrOutcome(
            ok = res.ok,
            text = if (res.ok) res.text.trim() else "",
            words = if (res.ok) res.words.map { WordStamp(it.t, it.s, it.e) } else emptyList(),
            spans = spans,
            language = res.language,
            inferenceMs = inferMs,
            error = res.error
        )
    }

    /**
     * Transcribes a saved WAV in 5-minute windows read straight from disk (peak ~19 MB of floats even
     * for a 2-hour file). Clips <= 5 minutes take a single pass. Chunk results are shifted onto the
     * full-file timeline and accumulated in [acc], so a cancellation keeps completed chunks.
     * Blocking; run on [inferenceDispatcher]. Reports (doneChunks, totalChunks) via [onProgress].
     */
    private suspend fun transcribeWavChunked(
        file: File,
        settings: AppSettings,
        acc: ChunkedAsrAccumulator,
        onProgress: (done: Int, total: Int) -> Unit
    ): AsrOutcome {
        val info = WavUtil.readWavInfo(file)
            ?: return AsrOutcome(false, "", emptyList(), emptyList(), "", 0L, "wav read failed")
        val total = info.totalSamples
        val chunkCount = (total + ASR_CHUNK_SAMPLES - 1) / ASR_CHUNK_SAMPLES
        acc.totalChunks = chunkCount
        val ctx = currentCoroutineContext()
        for (ci in 0 until chunkCount) {
            if (!ctx.isActive) break
            onProgress(ci, chunkCount)
            val start = ci * ASR_CHUNK_SAMPLES
            val pcm = WavUtil.readWavRangeFloat(file, info, start, ASR_CHUNK_SAMPLES)
            if (pcm.isEmpty()) {
                acc.chunksFailed++
                acc.lastError = "wav read failed"
                acc.chunksDone++
                continue
            }
            val out = runAsrBlocking(pcm, settings)
            if (!ctx.isActive) break // cancelled mid-chunk: its (aborted) result is discarded
            if (out.ok) {
                val offsetMs = start.toLong() * 1000L / WavUtil.SAMPLE_RATE
                acc.append(out.text)
                for (w in out.words) acc.words.add(WordStamp(w.text, w.startMs + offsetMs, w.endMs + offsetMs))
                if (acc.language.isBlank()) acc.language = out.language
                acc.chunksOk++
            } else {
                acc.chunksFailed++
                acc.lastError = out.error
            }
            // VAD spans are independent of ASR success; map chunk-local fractions onto the full file.
            for (sp in out.spans) {
                val s0 = (start + sp.startFraction * pcm.size) / total
                val e0 = (start + sp.endFraction * pcm.size) / total
                acc.spans.add(VadSpan(s0.coerceIn(0f, 1f), e0.coerceIn(s0.coerceIn(0f, 1f), 1f)))
            }
            acc.inferenceMs += out.inferenceMs
            acc.chunksDone++
            onProgress(ci + 1, chunkCount)
        }
        return acc.toOutcome()
    }

    private fun chunkLabel(done: Int, total: Int): String =
        if (total <= 1) str.stageTranscribing else str.stageTranscribingN(minOf(done + 1, total), total)

    // ------------------------------------------------------------------------------------
    // Offline audio file import (file picker / ACTION_SEND / ACTION_VIEW)
    // ------------------------------------------------------------------------------------

    fun importAudioUri(uri: Uri) {
        val st = _uiState.value
        val reject: (String) -> Unit = { msg -> _uiState.update { it.copy(statusMessage = msg) } }
        when {
            uri.scheme != ContentResolver.SCHEME_CONTENT ->
                return reject(str.importRejectNotContent)
            st.screen is AppScreen.Recording || st.activeRecording.isFinalizing ->
                return reject(str.importRejectRecording)
            st.importing != null || importJob?.isActive == true ->
                return reject(str.importRejectAnother)
            st.retranscribingId != null ->
                return reject(str.importRejectRetranscribing)
        }

        playerController.stop()
        _uiState.update {
            it.copy(
                importing = ImportProgress(
                    fileName = uri.lastPathSegment?.substringAfterLast('/')?.take(AudioFileDecoder.MAX_TITLE_CHARS)
                        ?: str.importDefaultName,
                    stage = ImportStage.DECODING
                )
            )
        }
        importJob = viewModelScope.launch { runImport(uri) }
    }

    fun cancelImport() {
        if (_uiState.value.importing == null) return
        importJob?.cancel()
        TranscribeBridge.nativeCancelTranscribe()
    }

    private fun setImportStage(stage: ImportStage, title: String? = null) {
        _uiState.update { s ->
            val cur = s.importing ?: return@update s
            s.copy(importing = cur.copy(fileName = title ?: cur.fileName, stage = stage, detail = null, fraction = null))
        }
    }

    private fun setImportProgress(stage: ImportStage, detail: String? = null, fraction: Float? = null) {
        _uiState.update { s ->
            val cur = s.importing ?: return@update s
            s.copy(importing = cur.copy(stage = stage, detail = detail, fraction = fraction))
        }
    }

    private suspend fun runImport(uri: Uri) {
        val id = UUID.randomUUID().toString()
        var wavFile: File? = null
        var itemRegistered = false
        var accRef: ChunkedAsrAccumulator? = null
        var settingsRef: AppSettings? = null
        var provisionalRef: RecordingItem? = null
        try {
            val now = System.currentTimeMillis()
            val title = withContext(Dispatchers.IO) { AudioFileDecoder.displayTitle(appContext, uri, now) }
            setImportStage(ImportStage.DECODING, title)

            // Decode with platform codecs and write the WAV before transcribing.
            val file = store.newWavFile(id)
            wavFile = file
            val decoded = withContext(Dispatchers.IO) {
                val ctx = currentCoroutineContext()
                val res = AudioFileDecoder.decodeToWavFile(
                    appContext, uri, file,
                    onProgress = { f -> setImportProgress(ImportStage.DECODING, fraction = f) },
                    ensureActive = { ctx.ensureActive() }
                )
                if (res.totalSamples < WavUtil.SAMPLE_RATE / 5) {
                    runCatching { file.delete() }
                    throw AudioDecodeException(str.audioTooShort)
                }
                res
            }
            val durationMs = decoded.durationMs
            val settings = _uiState.value.settings

            val provisional = RecordingItem(
                id = id,
                title = title,
                createdAtMs = now,
                durationMs = durationMs,
                wavPath = file.absolutePath,
                language = settings.language,
                cleanStyle = settings.cleanStyle,
                modelQuant = settings.selectedQuant.id
            )
            provisionalRef = provisional
            settingsRef = settings
            // Kept in memory even if the index write failed.
            val persisted = mutateRecordings { listOf(provisional) + it } == true
            itemRegistered = true
            if (!persisted) {
                _uiState.update { it.copy(statusMessage = str.listSaveFailed) }
            }

            // 2) Make sure the ASR model is loaded (auto-load from disk if cached).
            if (!_uiState.value.modelReady) {
                val quant = settings.selectedQuant
                if (modelManager.isModelDownloaded(quant) && modelManager.isVadDownloaded()) {
                    setImportStage(ImportStage.LOADING_MODEL)
                    val existing = modelLoadJob?.takeIf { it.isActive }
                    (existing ?: loadNativeModels(quant, settings.threads)).join()
                }
            }
            if (!_uiState.value.modelReady) {
                _uiState.update {
                    it.copy(
                        importing = null,
                        screen = AppScreen.Detail(id),
                        statusMessage = str.importedNeedModel
                    )
                }
                return
            }

            // 3) Transcribe from the saved WAV (streamed into floats) and update the entry.
            setImportStage(ImportStage.TRANSCRIBING)
            val acc = ChunkedAsrAccumulator()
            accRef = acc
            val asr = withContext(inferenceDispatcher) {
                transcribeWavChunked(file, settings, acc) { done, total ->
                    setImportProgress(
                        ImportStage.TRANSCRIBING,
                        detail = chunkLabel(done, total),
                        fraction = if (total > 1) done.toFloat() / total else null
                    )
                }
            }

            val updated = provisional.copy(
                transcript = if (asr.ok) asr.text else "",
                words = if (asr.ok) asr.words else emptyList(),
                vadSpans = asr.spans,
                language = if (asr.ok) asr.language.ifBlank { settings.language } else settings.language,
                inferenceMs = if (asr.ok) asr.inferenceMs else 0L
            )
            // Re-read the latest list under the lock: keeps a concurrent rename, never resurrects a deleted item.
            val saved = mutateRecordings { list ->
                val cur = list.firstOrNull { it.id == id }
                if (cur == null) null
                else list.map {
                    if (it.id == id) cur.copy(
                        transcript = updated.transcript,
                        words = updated.words,
                        vadSpans = updated.vadSpans,
                        language = updated.language,
                        inferenceMs = updated.inferenceMs
                    ) else it
                }
            }
            if (saved == null) {
                // deleted by the user while transcribing
                _uiState.update { it.copy(importing = null) }
                return
            }
            _uiState.update {
                it.copy(
                    importing = null,
                    screen = AppScreen.Detail(id),
                    statusMessage = when {
                        !asr.ok -> str.importTranscribeFailed
                        !saved -> str.importResultSaveFailed
                        asr.failedChunks > 0 -> str.importPartialFailed
                        else -> str.importDone(asr.inferenceMs)
                    }
                )
            }
        } catch (e: CancellationException) {
            if (!itemRegistered) runCatching { wavFile?.delete() }
            // Keep whatever chunks already completed so a cancelled long transcription isn't lost.
            val partial = accRef
            val base = provisionalRef
            var keptPartial = false
            if (itemRegistered && partial != null && base != null && partial.chunksOk > 0) {
                withContext(NonCancellable) {
                    val cfg = settingsRef
                    val kept = base.copy(
                        transcript = partial.text,
                        words = partial.words.toList(),
                        vadSpans = partial.spans.toList(),
                        language = partial.language.ifBlank { cfg?.language ?: base.language },
                        inferenceMs = partial.inferenceMs
                    )
                    keptPartial = mutateRecordings { list ->
                        val cur = list.firstOrNull { it.id == id }
                        if (cur == null) null
                        else list.map {
                            if (it.id == id) cur.copy(
                                transcript = kept.transcript,
                                words = kept.words,
                                vadSpans = kept.vadSpans,
                                language = kept.language,
                                inferenceMs = kept.inferenceMs
                            ) else it
                        }
                    } != null
                }
            }
            _uiState.update {
                it.copy(
                    importing = null,
                    statusMessage = when {
                        keptPartial -> str.importCancelledPartial(partial?.chunksOk ?: 0, partial?.totalChunks ?: 0)
                        itemRegistered -> str.importCancelledAudioSaved
                        else -> str.importCancelled
                    }
                )
            }
            throw e
        } catch (e: Throwable) {
            // Only delete the WAV if it was never registered in the library
            if (!itemRegistered) runCatching { wavFile?.delete() }
            val msg = when (e) {
                is AudioDecodeException -> e.message
                is OutOfMemoryError -> str.outOfMemoryImport
                else -> str.importFailed(e.message ?: e.javaClass.simpleName)
            }
            _uiState.update { it.copy(importing = null, statusMessage = msg) }
        }
    }

    fun renameRecording(id: String, newTitle: String) {
        val trimmed = newTitle.trim()
        if (trimmed.isEmpty()) return
        viewModelScope.launch {
            val saved = mutateRecordings(keepIfUnsaved = false) { list ->
                if (list.none { it.id == id }) null
                else list.map { if (it.id == id) it.copy(title = trimmed) else it }
            }
            if (saved == false) {
                _uiState.update { it.copy(statusMessage = str.titleSaveFailed) }
            }
        }
    }

    fun deleteRecording(id: String) {
        val target = _uiState.value.recordings.firstOrNull { it.id == id } ?: return
        if (playbackState.value.activeId == id) {
            playerController.stop()
        }
        viewModelScope.launch {
            val ok = recordingsMutex.withLock {
                val updated = _uiState.value.recordings.filterNot { it.id == id }
                val deleted = withContext(Dispatchers.IO) {
                    val fileDeleted = store.deleteRecordingFile(target)
                    val metaSaved = store.saveRecordings(updated)
                    fileDeleted && metaSaved
                }
                if (deleted) {
                    _uiState.update { state ->
                        val nextScreen = if (state.screen is AppScreen.Detail && state.screen.recordingId == id) {
                            AppScreen.Home
                        } else state.screen
                        state.copy(recordings = updated, screen = nextScreen)
                    }
                }
                deleted
            }
            if (!ok) {
                _uiState.update { it.copy(statusMessage = str.deleteFailed) }
            }
        }
    }

    fun retranscribeRecording(id: String) {
        if (_uiState.value.retranscribingId != null) return
        if (_uiState.value.importing != null) {
            _uiState.update { it.copy(statusMessage = str.retranscribeAfterImport) }
            return
        }
        if (!_uiState.value.modelReady) {
            val quant = _uiState.value.settings.selectedQuant
            if (modelManager.isModelDownloaded(quant) && !_uiState.value.modelLoading) {
                loadNativeModels(quant, _uiState.value.settings.threads)
                _uiState.update { it.copy(statusMessage = str.modelLoadingTryAgain) }
            } else {
                _uiState.update { it.copy(statusMessage = str.prepareModelFirst) }
            }
            return
        }
        val item = _uiState.value.recordings.firstOrNull { it.id == id } ?: return
        val settings = _uiState.value.settings

        _uiState.update { it.copy(retranscribingId = id, retranscribeProgress = null) }
        viewModelScope.launch {
            val acc = ChunkedAsrAccumulator()
            val asrResult = try {
                withContext(inferenceDispatcher) {
                    val safeFile = runCatching { store.resolveSafeWavFile(item.id) }.getOrNull()
                        ?: return@withContext null
                    try {
                        val asr = transcribeWavChunked(safeFile, settings, acc) { done, total ->
                            _uiState.update {
                                it.copy(retranscribeProgress = if (total > 1) str.retranscribeProgress(minOf(done + 1, total), total) else null)
                            }
                        }
                        if (!asr.ok) return@withContext null
                        asr
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Throwable) {
                        null
                    }
                }
            } catch (e: CancellationException) {
                _uiState.update { it.copy(retranscribingId = null, retranscribeProgress = null) }
                throw e
            }
            // A partial result (failed/missing chunks) must not replace an existing non-blank transcript.
            val partial = asrResult != null && (acc.chunksFailed > 0 || acc.chunksDone < acc.totalChunks)
            if (asrResult != null && !(partial && item.transcript.isNotBlank())) {
                // Merge into the LATEST item under the lock: keeps a concurrent rename, never resurrects a delete.
                val saved = mutateRecordings(keepIfUnsaved = false) { list ->
                    val cur = list.firstOrNull { it.id == id }
                    if (cur == null) null
                    else list.map {
                        if (it.id == id) cur.copy(
                            transcript = asrResult.text,
                            words = asrResult.words,
                            vadSpans = if (asrResult.spans.isNotEmpty()) asrResult.spans else cur.vadSpans,
                            language = asrResult.language.ifBlank { settings.language },
                            cleanStyle = settings.cleanStyle,
                            modelQuant = settings.selectedQuant.id,
                            inferenceMs = asrResult.inferenceMs
                        ) else it
                    }
                }
                _uiState.update {
                    it.copy(
                        retranscribingId = null,
                        retranscribeProgress = null,
                        statusMessage = when (saved) {
                            null -> it.statusMessage // deleted while retranscribing
                            true -> if (partial) str.retranscribePartialFailed(asrResult.inferenceMs)
                                    else str.retranscribeDone(asrResult.inferenceMs)
                            false -> str.retranscribeSaveFailed
                        }
                    )
                }
            } else {
                _uiState.update {
                    it.copy(
                        retranscribingId = null,
                        retranscribeProgress = null,
                        statusMessage = str.retranscribeFailed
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
