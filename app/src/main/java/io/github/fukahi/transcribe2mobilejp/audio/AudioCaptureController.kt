package io.github.fukahi.transcribe2mobilejp.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.sqrt

class AudioCaptureController {
    companion object {
        /** Live recording is buffered in RAM, so it stays capped at 60 minutes (imports go up to 120 min via disk). */
        const val MAX_RECORDING_SAMPLES = WavUtil.SAMPLE_RATE * 60 * 60
    }

    private val isRecording = AtomicBoolean(false)
    private val isPaused = AtomicBoolean(false)
    private var audioRecord: AudioRecord? = null
    private var captureThread: Thread? = null

    private val lock = Any()
    private var pcmBuffer = ShortArray(WavUtil.SAMPLE_RATE * 30)
    private var pcmSize = 0

    @SuppressLint("MissingPermission")
    fun start(
        onAmplitude: (Float) -> Unit,
        onChunk: (FloatArray) -> Unit,
        onLimitReached: () -> Unit = {},
        onCaptureError: ((String) -> Unit)? = null
    ): Boolean {
        if (isRecording.get()) return false
        val minBuf = AudioRecord.getMinBufferSize(
            WavUtil.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(WavUtil.SAMPLE_RATE / 2)

        val record = try {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                WavUtil.SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 2
            )
        } catch (_: Throwable) {
            return false
        }
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { record.release() }
            return false
        }

        synchronized(lock) {
            pcmBuffer = ShortArray(WavUtil.SAMPLE_RATE * 30)
            pcmSize = 0
        }

        val started = try {
            record.startRecording()
            record.recordingState == AudioRecord.RECORDSTATE_RECORDING
        } catch (_: Throwable) {
            false
        }
        if (!started) {
            runCatching { record.stop() }
            runCatching { record.release() }
            return false
        }

        audioRecord = record
        isPaused.set(false)
        isRecording.set(true)

        captureThread = Thread({
            // Read ~40ms frames (640 samples) for crisp scrolling waveform
            val frame = ShortArray(640)
            val chunkAcc = FloatArray(6400) // ~400ms chunks for Silero VAD & pseudo-streaming
            var chunkPos = 0

            while (isRecording.get()) {
                val read = record.read(frame, 0, frame.size)
                if (read < 0) {
                    if (isRecording.getAndSet(false)) {
                        onCaptureError?.invoke("AudioRecord.read error $read")
                    }
                    break
                }
                if (read == 0) {
                    try {
                        Thread.sleep(10)
                    } catch (_: InterruptedException) {
                        break
                    }
                    continue
                }
                if (isPaused.get()) {
                    onAmplitude(0f)
                    continue
                }

                // Append to recording buffer with hard cap (60 min) to prevent OOM
                var hitLimit = false
                val accepted: Int
                synchronized(lock) {
                    val remaining = MAX_RECORDING_SAMPLES - pcmSize
                    accepted = minOf(read, remaining)
                    if (accepted > 0) {
                        if (pcmSize + accepted > pcmBuffer.size) {
                            val grown = minOf(
                                MAX_RECORDING_SAMPLES,
                                maxOf(pcmBuffer.size + WavUtil.SAMPLE_RATE * 60, pcmSize + accepted)
                            )
                            pcmBuffer = pcmBuffer.copyOf(grown)
                        }
                        System.arraycopy(frame, 0, pcmBuffer, pcmSize, accepted)
                        pcmSize += accepted
                    }
                    if (pcmSize >= MAX_RECORDING_SAMPLES) {
                        hitLimit = true
                    }
                }

                if (accepted > 0) {
                    var sumSq = 0.0
                    for (i in 0 until accepted) {
                        val f = frame[i] / 32768.0f
                        sumSq += f * f
                        if (chunkPos < chunkAcc.size) {
                            chunkAcc[chunkPos++] = f
                        }
                    }
                    val rms = sqrt(sumSq / accepted).toFloat()
                    val visualAmp = (rms * 5.5f).coerceIn(0f, 1f)
                    onAmplitude(visualAmp)

                    if (chunkPos >= chunkAcc.size) {
                        onChunk(chunkAcc.copyOf(chunkPos))
                        chunkPos = 0
                    }
                }

                if (hitLimit) {
                    isRecording.set(false)
                    onLimitReached()
                    break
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
        (pcmSize.toLong() * 1000L) / WavUtil.SAMPLE_RATE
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
            val out = pcmBuffer
            val count = pcmSize
            pcmBuffer = ShortArray(0)
            pcmSize = 0
            out to count
        }
    }
}
