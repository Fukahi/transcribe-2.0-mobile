package io.github.fukahi.transcribe2mobilejp.data

import kotlinx.serialization.Serializable
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Serializable
enum class ModelQuant(
    val id: String,
    val displayName: String,
    val sizeLabel: String,
    val fileName: String,
    val downloadUrl: String,
    val expectedBytes: Long,
    val expectedSha256: String
) {
    Q4_K_M(
        id = "Q4_K_M",
        displayName = "Q4_K_M（高速・推奨）",
        sizeLabel = "319 MB",
        fileName = "cohere-transcribe-2.0-nano-Q4_K_M.gguf",
        downloadUrl = "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q4_K_M.gguf",
        expectedBytes = 334_728_224L,
        expectedSha256 = "96685bb54510d43e6cd7c729d02931a232466721cc4de3cec5d5d4f3438bcf81"
    ),
    Q8_0(
        id = "Q8_0",
        displayName = "Q8_0（高精度）",
        sizeLabel = "503 MB",
        fileName = "cohere-transcribe-2.0-nano-Q8_0.gguf",
        downloadUrl = "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q8_0.gguf",
        expectedBytes = 527_797_280L,
        expectedSha256 = "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89"
    );

    companion object {
        const val VAD_FILE_NAME = "silero-vad-v6.2-F32.gguf"
        const val VAD_DOWNLOAD_URL =
            "https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/silero-vad-v6.2-F32.gguf"
        const val VAD_EXPECTED_BYTES = 1_241_056L
        const val VAD_EXPECTED_SHA256 =
            "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6"
    }
}

@Serializable
data class WordStamp(
    val text: String,
    val startMs: Long,
    val endMs: Long
)

@Serializable
data class VadSpan(
    val startFraction: Float,
    val endFraction: Float
)

@Serializable
data class RecordingItem(
    val id: String,
    val title: String,
    val createdAtMs: Long,
    val durationMs: Long,
    val wavPath: String,
    val transcript: String = "",
    val words: List<WordStamp> = emptyList(),
    val vadSpans: List<VadSpan> = emptyList(),
    val language: String = "ja",
    val cleanStyle: Boolean = true,
    val modelQuant: String = ModelQuant.Q4_K_M.id,
    val inferenceMs: Long = 0L
)

@Serializable
data class AppSettings(
    val selectedQuant: ModelQuant = ModelQuant.Q4_K_M,
    val language: String = "ja",
    val cleanStyle: Boolean = true,
    val threads: Int = 4,
    val liveStreaming: Boolean = true,
    /** UI display language: "ja" (default) or "en". Missing in old settings.json -> "ja". */
    val uiLanguage: String = "ja"
)

object TimeFormatters {
    /** `12月8日 (21:49)` in ja, `Dec 8 (21:49)` in en. */
    fun defaultTitle(epochMs: Long, uiLanguage: String = "ja"): String {
        val sdf = if (uiLanguage == "en") SimpleDateFormat("MMM d (HH:mm)", Locale.US)
        else SimpleDateFormat("M月d日 (HH:mm)", Locale.JAPAN)
        return sdf.format(Date(epochMs))
    }

    /** `12月8日(火)` in ja, `Dec 8 (Tue)` in en. */
    fun dateSubtitle(epochMs: Long, uiLanguage: String = "ja"): String {
        val sdf = if (uiLanguage == "en") SimpleDateFormat("MMM d (E)", Locale.US)
        else SimpleDateFormat("M月d日(E)", Locale.JAPAN)
        return sdf.format(Date(epochMs))
    }

    fun monthHeader(epochMs: Long, uiLanguage: String = "ja"): String {
        val sdf = if (uiLanguage == "en") SimpleDateFormat("MMM", Locale.US)
        else SimpleDateFormat("M月", Locale.JAPAN)
        return sdf.format(Date(epochMs))
    }

    fun durationMmSs(durationMs: Long): String {
        val totalSec = (durationMs.coerceAtLeast(0L)) / 1000L
        val m = totalSec / 60L
        val s = totalSec % 60L
        return String.format(Locale.US, "%02d:%02d", m, s)
    }

    fun recordingTimer(durationMs: Long): String {
        val clamped = durationMs.coerceAtLeast(0L)
        val totalSec = clamped / 1000L
        val m = totalSec / 60L
        val s = totalSec % 60L
        val tenths = (clamped % 1000L) / 100L
        return String.format(Locale.US, "%02d:%02d.%d", m, s, tenths)
    }

    fun toSrt(item: RecordingItem): String {
        if (item.words.isEmpty()) {
            if (item.transcript.isBlank()) return ""
            return "1\n00:00:00,000 --> ${srtTime(item.durationMs.coerceAtLeast(1000L))}\n${item.transcript}\n"
        }
        val sb = StringBuilder()
        var idx = 1
        var groupStart = item.words.first().startMs
        var groupEnd = item.words.first().endMs
        val buf = StringBuilder()

        for (w in item.words) {
            val gap = w.startMs - groupEnd
            val span = w.endMs - groupStart
            if (buf.isNotEmpty() && (gap > 700L || span > 4500L || buf.length >= 26)) {
                sb.append(idx++).append('\n')
                    .append(srtTime(groupStart)).append(" --> ").append(srtTime(groupEnd)).append('\n')
                    .append(buf.toString().trim()).append("\n\n")
                buf.clear()
                groupStart = w.startMs
            }
            buf.append(w.text)
            groupEnd = maxOf(groupEnd, w.endMs)
        }
        if (buf.isNotEmpty()) {
            sb.append(idx).append('\n')
                .append(srtTime(groupStart)).append(" --> ").append(srtTime(groupEnd)).append('\n')
                .append(buf.toString().trim()).append('\n')
        }
        return sb.toString()
    }

    private fun srtTime(ms: Long): String {
        val c = ms.coerceAtLeast(0L)
        val h = c / 3_600_000L
        val m = (c % 3_600_000L) / 60_000L
        val s = (c % 60_000L) / 1_000L
        val rem = c % 1_000L
        return String.format(Locale.US, "%02d:%02d:%02d,%03d", h, m, s, rem)
    }
}
