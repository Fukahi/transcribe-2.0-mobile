package io.github.fukahi.transcribe2mobilejp.model

import android.content.Context
import io.github.fukahi.transcribe2mobilejp.data.ModelQuant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

data class DownloadProgress(
    val active: Boolean = false,
    val label: String = "",
    val progress: Float = 0f,
    val downloadedMb: Float = 0f,
    val totalMb: Float = 0f,
    val error: String? = null
)

class ModelManager(context: Context) {
    // Store models in noBackupFilesDir so large weights are never synced by OS backup
    private val modelsDir = File(context.noBackupFilesDir, "models").apply { mkdirs() }

    companion object {
        private const val MAX_REDIRECTS = 8
        private val ALLOWED_HOST_SUFFIXES = listOf(
            "huggingface.co",
            ".huggingface.co",
            ".hf.co",
            ".xethub.hf.co",
            ".amazonaws.com",
            ".cloudfront.net"
        )
    }

    fun modelFile(quant: ModelQuant): File = File(modelsDir, quant.fileName)
    fun vadFile(): File = File(modelsDir, ModelQuant.VAD_FILE_NAME)

    fun isModelDownloaded(quant: ModelQuant): Boolean {
        val f = modelFile(quant)
        return f.exists() && f.length() == quant.expectedBytes
    }

    fun isVadDownloaded(): Boolean {
        val f = vadFile()
        return f.exists() && f.length() == ModelQuant.VAD_EXPECTED_BYTES
    }

    suspend fun verifyModelIntegrity(quant: ModelQuant): Boolean = withContext(Dispatchers.IO) {
        verifyFileSha256(modelFile(quant), quant.expectedBytes, quant.expectedSha256)
    }

    suspend fun verifyVadIntegrity(): Boolean = withContext(Dispatchers.IO) {
        verifyFileSha256(
            vadFile(),
            ModelQuant.VAD_EXPECTED_BYTES,
            ModelQuant.VAD_EXPECTED_SHA256
        )
    }

    fun deleteModel(quant: ModelQuant) {
        runCatching { modelFile(quant).delete() }
    }

    suspend fun ensureDownloaded(
        quant: ModelQuant,
        onProgress: (DownloadProgress) -> Unit
    ): Result<Pair<File, File>> = withContext(Dispatchers.IO) {
        runCatching {
            val vad = vadFile()
            if (!verifyVadIntegrity()) {
                runCatching { vad.delete() }
                downloadAndVerify(
                    url = ModelQuant.VAD_DOWNLOAD_URL,
                    dest = vad,
                    expectedBytes = ModelQuant.VAD_EXPECTED_BYTES,
                    expectedSha256 = ModelQuant.VAD_EXPECTED_SHA256,
                    label = "Silero VAD (1.2 MB)",
                    onProgress = onProgress
                )
            }
            val model = modelFile(quant)
            if (!verifyModelIntegrity(quant)) {
                runCatching { model.delete() }
                downloadAndVerify(
                    url = quant.downloadUrl,
                    dest = model,
                    expectedBytes = quant.expectedBytes,
                    expectedSha256 = quant.expectedSha256,
                    label = "Transcribe 2.0 Nano ${quant.id} (${quant.sizeLabel})",
                    onProgress = onProgress
                )
            }
            onProgress(DownloadProgress(active = false, progress = 1f))
            model to vad
        }.onFailure { err ->
            onProgress(
                DownloadProgress(
                    active = false,
                    error = err.message ?: "ダウンロードに失敗しました"
                )
            )
        }
    }

    private fun isAllowedHttpsUrl(urlStr: String): Boolean {
        val u = runCatching { URL(urlStr) }.getOrNull() ?: return false
        if (!u.protocol.equals("https", ignoreCase = true)) return false
        val host = u.host.lowercase(Locale.US)
        if (host.isEmpty()) return false
        return ALLOWED_HOST_SUFFIXES.any { suffix ->
            if (suffix.startsWith(".")) host.endsWith(suffix) else host == suffix
        }
    }

    private fun verifyFileSha256(file: File, expectedBytes: Long, expectedSha256: String): Boolean {
        if (!file.exists() || file.length() != expectedBytes) return false
        return runCatching {
            val digest = MessageDigest.getInstance("SHA-256")
            FileInputStream(file).use { fis ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val r = fis.read(buf)
                    if (r == -1) break
                    digest.update(buf, 0, r)
                }
            }
            digest.digest().toHexString().equals(expectedSha256, ignoreCase = true)
        }.getOrDefault(false)
    }

    private suspend fun downloadAndVerify(
        url: String,
        dest: File,
        expectedBytes: Long,
        expectedSha256: String,
        label: String,
        onProgress: (DownloadProgress) -> Unit
    ) = withContext(Dispatchers.IO) {
        val tmpFile = File(dest.parentFile, "${dest.name}.${UUID.randomUUID()}.part")
        var currentUrl = url
        var redirects = 0
        var conn: HttpURLConnection? = null
        var succeeded = false

        try {
            var finalCode = -1
            while (redirects <= MAX_REDIRECTS) {
                if (!isAllowedHttpsUrl(currentUrl)) {
                    error("許可されていないダウンロード先 URL です")
                }
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 30_000
                    setRequestProperty("User-Agent", "Transcribe2MobileJP/0.1.0")
                }
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location")
                        ?: error("リダイレクト先が不正です")
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    conn.disconnect()
                    conn = null
                    redirects++
                } else {
                    finalCode = code
                    break
                }
            }

            if (finalCode != HttpURLConnection.HTTP_OK || conn == null) {
                error("モデルの取得に失敗しました (HTTP $finalCode)")
            }

            val contentLen = conn.contentLengthLong
            if (contentLen > 0L && contentLen != expectedBytes) {
                error("モデルサイズが期待値と一致しません ($contentLen != $expectedBytes)")
            }

            val digest = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            var lastEmitMs = 0L

            onProgress(
                DownloadProgress(
                    active = true,
                    label = label,
                    progress = 0f,
                    downloadedMb = 0f,
                    totalMb = expectedBytes / (1024f * 1024f)
                )
            )

            conn.inputStream.use { input ->
                FileOutputStream(tmpFile).use { output ->
                    val buf = ByteArray(64 * 1024)
                    while (isActive) {
                        val read = input.read(buf)
                        if (read == -1) break
                        downloaded += read
                        if (downloaded > expectedBytes) {
                            error("モデルサイズが上限を超過しました")
                        }
                        digest.update(buf, 0, read)
                        output.write(buf, 0, read)
                        val now = System.currentTimeMillis()
                        if (now - lastEmitMs >= 150L || downloaded == expectedBytes) {
                            lastEmitMs = now
                            onProgress(
                                DownloadProgress(
                                    active = true,
                                    label = label,
                                    progress = (downloaded.toFloat() / expectedBytes).coerceIn(0f, 1f),
                                    downloadedMb = downloaded / (1024f * 1024f),
                                    totalMb = expectedBytes / (1024f * 1024f)
                                )
                            )
                        }
                    }
                    output.fd.sync()
                }
            }

            if (!isActive) {
                error("ダウンロードがキャンセルされました")
            }
            if (downloaded != expectedBytes) {
                error("ダウンロードが不完全です ($downloaded / $expectedBytes bytes)")
            }
            val actualSha256 = digest.digest().toHexString()
            if (!actualSha256.equals(expectedSha256, ignoreCase = true)) {
                error("モデルの SHA-256 検証に失敗しました")
            }

            // Atomically replace target after full cryptographic verification
            if (!tmpFile.renameTo(dest)) {
                // Fallback if target exists on filesystems where rename doesn't overwrite
                if (dest.exists() && !dest.delete()) {
                    error("旧モデルファイルの置換に失敗しました")
                }
                if (!tmpFile.renameTo(dest)) {
                    error("モデルファイルの確定保存に失敗しました")
                }
            }
            succeeded = true
        } finally {
            conn?.disconnect()
            if (!succeeded) {
                runCatching { tmpFile.delete() }
            }
        }
    }

    private fun ByteArray.toHexString(): String {
        val sb = StringBuilder(size * 2)
        for (b in this) {
            sb.append(String.format(Locale.US, "%02x", b))
        }
        return sb.toString()
    }
}
