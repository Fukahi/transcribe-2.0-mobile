package io.github.fukahi.transcribe2mobilejp.model

import android.content.Context
import io.github.fukahi.transcribe2mobilejp.data.ModelQuant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

data class DownloadProgress(
    val active: Boolean = false,
    val label: String = "",
    val progress: Float = 0f,
    val downloadedMb: Float = 0f,
    val totalMb: Float = 0f,
    val error: String? = null
)

class ModelManager(context: Context) {
    private val modelsDir = File(context.filesDir, "models").apply { mkdirs() }

    fun modelFile(quant: ModelQuant): File = File(modelsDir, quant.fileName)
    fun vadFile(): File = File(modelsDir, ModelQuant.VAD_FILE_NAME)

    fun isModelDownloaded(quant: ModelQuant): Boolean {
        val f = modelFile(quant)
        return f.exists() && f.length() > 50_000_000L
    }

    fun isVadDownloaded(): Boolean {
        val f = vadFile()
        return f.exists() && f.length() > 500_000L
    }

    fun deleteModel(quant: ModelQuant) {
        runCatching { modelFile(quant).delete() }
        runCatching { File(modelsDir, "${quant.fileName}.part").delete() }
    }

    suspend fun ensureDownloaded(
        quant: ModelQuant,
        onProgress: (DownloadProgress) -> Unit
    ): Result<Pair<File, File>> = withContext(Dispatchers.IO) {
        runCatching {
            val vad = vadFile()
            if (!isVadDownloaded()) {
                downloadFile(
                    url = ModelQuant.VAD_DOWNLOAD_URL,
                    dest = vad,
                    label = "Silero VAD (1.2 MB)",
                    onProgress = onProgress
                )
            }
            val model = modelFile(quant)
            if (!isModelDownloaded(quant)) {
                downloadFile(
                    url = quant.downloadUrl,
                    dest = model,
                    label = "Transcribe 2.0 Nano ${quant.id} (${quant.sizeLabel})",
                    onProgress = onProgress
                )
            }
            onProgress(DownloadProgress(active = false, progress = 1f))
            model to vad
        }.onFailure { err ->
            onProgress(DownloadProgress(active = false, error = err.message ?: "ダウンロードに失敗しました"))
        }
    }

    private suspend fun downloadFile(
        url: String,
        dest: File,
        label: String,
        onProgress: (DownloadProgress) -> Unit
    ) = withContext(Dispatchers.IO) {
        val partFile = File(dest.parentFile, "${dest.name}.part")
        var currentUrl = url
        var redirects = 0
        var conn: HttpURLConnection? = null

        try {
            while (redirects < 10) {
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 30_000
                    setRequestProperty("User-Agent", "Transcribe2MobileJP/0.1.0")
                }
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location")
                        ?: error("Redirect without Location header")
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    conn.disconnect()
                    redirects++
                } else if (code == HttpURLConnection.HTTP_OK) {
                    break
                } else {
                    error("HTTP $code while downloading $label")
                }
            }

            val activeConn = conn ?: error("Connection failed")
            val totalBytes = activeConn.contentLengthLong.coerceAtLeast(1L)
            var downloaded = 0L
            var lastEmitMs = 0L

            onProgress(
                DownloadProgress(
                    active = true,
                    label = label,
                    progress = 0f,
                    downloadedMb = 0f,
                    totalMb = totalBytes / (1024f * 1024f)
                )
            )

            activeConn.inputStream.use { input ->
                FileOutputStream(partFile).use { output ->
                    val buf = ByteArray(64 * 1024)
                    while (isActive) {
                        val read = input.read(buf)
                        if (read == -1) break
                        output.write(buf, 0, read)
                        downloaded += read
                        val now = System.currentTimeMillis()
                        if (now - lastEmitMs >= 150L || downloaded >= totalBytes) {
                            lastEmitMs = now
                            onProgress(
                                DownloadProgress(
                                    active = true,
                                    label = label,
                                    progress = (downloaded.toFloat() / totalBytes).coerceIn(0f, 1f),
                                    downloadedMb = downloaded / (1024f * 1024f),
                                    totalMb = totalBytes / (1024f * 1024f)
                                )
                            )
                        }
                    }
                }
            }

            if (!isActive) {
                partFile.delete()
                error("ダウンロードがキャンセルされました")
            }
            if (dest.exists()) dest.delete()
            if (!partFile.renameTo(dest)) {
                error("モデルファイルの保存に失敗しました")
            }
        } finally {
            conn?.disconnect()
        }
    }
}
