package io.github.fukahi.transcribe2mobilejp.audio

import android.media.MediaPlayer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class PlaybackState(
    val activeId: String? = null,
    val isPlaying: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L
)

class AudioPlayerController(private val scope: CoroutineScope) {
    private var player: MediaPlayer? = null
    private var pollJob: Job? = null

    private val _state = MutableStateFlow(PlaybackState())
    val state: StateFlow<PlaybackState> = _state.asStateFlow()

    fun togglePlay(id: String, wavPath: String) {
        val current = _state.value
        if (current.activeId == id && player != null) {
            if (current.isPlaying) {
                player?.pause()
                _state.value = current.copy(isPlaying = false)
            } else {
                player?.start()
                _state.value = current.copy(isPlaying = true)
                startPolling()
            }
            return
        }

        stop()
        runCatching {
            val mp = MediaPlayer().apply {
                setOnErrorListener { _, _, _ ->
                    stop()
                    true
                }
                setDataSource(wavPath)
                prepare()
                setOnCompletionListener {
                    _state.value = _state.value.copy(isPlaying = false, positionMs = 0L)
                    pollJob?.cancel()
                }
                start()
            }
            player = mp
            _state.value = PlaybackState(
                activeId = id,
                isPlaying = true,
                positionMs = 0L,
                durationMs = mp.duration.toLong()
            )
            startPolling()
        }
    }

    fun seekTo(id: String, wavPath: String, targetMs: Long) {
        val current = _state.value
        if (current.activeId != id || player == null) {
            togglePlay(id, wavPath)
        }
        val mp = player ?: return
        val clamped = targetMs.coerceIn(0L, mp.duration.toLong().coerceAtLeast(0L))
        mp.seekTo(clamped.toInt())
        if (!runCatching { mp.isPlaying }.getOrDefault(false)) {
            runCatching { mp.start() }
            startPolling()
        }
        _state.value = _state.value.copy(
            isPlaying = true,
            positionMs = clamped,
            durationMs = mp.duration.toLong()
        )
    }

    fun stop() {
        pollJob?.cancel()
        pollJob = null
        runCatching { player?.stop() }
        runCatching { player?.release() }
        player = null
        _state.value = PlaybackState()
    }

    private fun startPolling() {
        pollJob?.cancel()
        pollJob = scope.launch {
            while (isActive) {
                val mp = player ?: break
                val playing = runCatching { mp.isPlaying }.getOrDefault(false)
                if (!playing) break
                val pos = runCatching { mp.currentPosition.toLong() }.getOrDefault(0L)
                val dur = runCatching { mp.duration.toLong() }.getOrDefault(0L)
                _state.value = _state.value.copy(positionMs = pos, durationMs = dur)
                delay(60L)
            }
        }
    }
}
