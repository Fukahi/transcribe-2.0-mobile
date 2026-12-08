package io.github.fukahi.transcribe2mobilejp.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.sqrt

class AudioCaptureController {
    private val isRecording = AtomicBoolean(false)
    private val isPaused = AtomicBoolean(false)
    private var audioRecord: AudioRecord? = null
    private var captureThread: Thread? = null

    private val lock = Any()
    private var pcmBuffer = ShortArray(WavUtil.SAMPLE_RATE * 60)
    private var pcmSize = 0

    @SuppressLint("MissingPermission")
    fun start(
        onAmplitude: (Float) -> Unit,
        onChunk: (FloatArray) -> Unit
    ): Boolean {
        if (isRecording.get()) return false
        val minBuf = AudioRecord.getMinBufferSize(
            WavUtil.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(WavUtil.SAMPLE_RATE / 2)

        val record = AudioRecord(
            MediaRecorder.AudioSource.MIC,
            WavUtil.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuf * 2
        )
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return false
        }

        synchronized(lock) {
            pcmBuffer = ShortArray(WavUtil.SAMPLE_RATE * 60)
            pcmSize = 0
        }

        audioRecord = record
        isPaused.set(false)
        isRecording.set(true)
        record.startRecording()

        captureThread = Thread({
            // Read ~40ms frames (640 samples) for crisp scrolling waveform
            val frame = ShortArray(640)
            val chunkAcc = FloatArray(6400) // ~400ms chunks for Silero VAD & pseudo-streaming
            var chunkPos = 0

            while (isRecording.get()) {
                val read = record.read(frame, 0, frame.size)
                if (read <= 0) continue
                if (isPaused.get()) {
                    onAmplitude(0f)
                    continue
                }

                // Append to full recording buffer
                synchronized(lock) {
                    if (pcmSize + read > pcmBuffer.size) {
                        pcmBuffer = pcmBuffer.copyOf(maxOf(pcmBuffer.size * 2, pcmSize + read))
                    }
                    System.arraycopy(frame, 0, pcmBuffer, pcmSize, read)
                    pcmSize += read
                }

                // RMS amplitude for dot waveform
                var sumSq = 0.0
                for (i in 0 until read) {
                    val f = frame[i] / 32768.0f
                    sumSq += f * f
                    if (chunkPos < chunkAcc.size) {
                        chunkAcc[chunkPos++] = f
                    }
                }
                val rms = sqrt(sumSq / read).toFloat()
                // Visual scaling tuned for speech levels
                val visualAmp = (rms * 5.5f).coerceIn(0f, 1f)
                onAmplitude(visualAmp)

                if (chunkPos >= chunkAcc.size) {
                    onChunk(chunkAcc.copyOf(chunkPos))
                    chunkPos = 0
                }
            }

            if (chunkPos > 0) {
                onChunk(chunkAcc.copyOf(chunkPos))
            }
        }, "AudioCaptureThread").apply { start() }

        return true
    }

    fun setPaused(paused: Boolean) {
        isPaused.set(paused)
    }

    fun getCapturedDurationMs(): Long = synchronized(lock) {
        (pcmSize * 1000L) / WavUtil.SAMPLE_RATE
    }

    fun stopAndSnapshot(): Pair<ShortArray, Int> {
        isRecording.set(false)
        try {
            captureThread?.join(1500)
        } catch (_: InterruptedException) {
        }
        captureThread = null
        runCatching { audioRecord?.stop() }
        runCatching { audioRecord?.release() }
        audioRecord = null

        return synchronized(lock) {
            pcmBuffer.copyOf(pcmSize) to pcmSize
        }
    }
}
