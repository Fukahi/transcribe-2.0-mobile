package io.github.fukahi.transcribe2mobilejp.nativebridge

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class NativeWord(
    val t: String,
    val s: Long,
    val e: Long
)

@Serializable
data class NativeTranscribeResponse(
    val ok: Boolean,
    val text: String = "",
    val language: String = "",
    val melMs: Float = 0f,
    val encodeMs: Float = 0f,
    val decodeMs: Float = 0f,
    val words: List<NativeWord> = emptyList(),
    val error: String? = null
)

object TranscribeBridge {
    private val json = Json { ignoreUnknownKeys = true }

    init {
        System.loadLibrary("transcribe_jni")
    }

    external fun nativeVersion(): String
    external fun nativeInitModel(modelPath: String, threads: Int): Boolean
    external fun nativeReleaseModel()
    external fun nativeCancelTranscribe()
    external fun nativeTranscribe(
        pcm: FloatArray,
        lang: String,
        cleanStyle: Boolean,
        withWords: Boolean
    ): String

    external fun nativeInitVad(vadPath: String): Boolean
    external fun nativeReleaseVad()
    external fun nativeVadReset()
    external fun nativeVadFeed(pcm: FloatArray): Float
    external fun nativeVadSegments(pcm: FloatArray): IntArray

    fun transcribe(
        pcm: FloatArray,
        lang: String = "ja",
        cleanStyle: Boolean = true,
        withWords: Boolean = true
    ): NativeTranscribeResponse {
        val raw = nativeTranscribe(pcm, lang, cleanStyle, withWords)
        return runCatching {
            json.decodeFromString<NativeTranscribeResponse>(raw)
        }.getOrElse {
            NativeTranscribeResponse(ok = false, error = "JSON parse error: ${it.message}")
        }
    }
}
