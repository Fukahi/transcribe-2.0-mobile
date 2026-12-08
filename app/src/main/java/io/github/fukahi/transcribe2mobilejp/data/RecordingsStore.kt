package io.github.fukahi.transcribe2mobilejp.data

import android.content.Context
import androidx.core.util.AtomicFile
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.util.UUID

class RecordingsStore(context: Context) {
    private val json = Json {
        prettyPrint = true
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    private val ioLock = Any()

    // Use noBackupFilesDir so private recordings and transcripts never leave the device via OS backup
    private val baseDir: File = context.noBackupFilesDir
    val recordingsDir: File = File(baseDir, "recordings").apply { mkdirs() }
    private val recordingsFile = AtomicFile(File(baseDir, "recordings.json"))
    private val settingsFile = AtomicFile(File(baseDir, "settings.json"))

    init {
        migrateLegacyFiles(context.filesDir)
    }

    private fun migrateLegacyFiles(legacyDir: File) = synchronized(ioLock) {
        val legacyRecDir = File(legacyDir, "recordings")
        if (legacyRecDir.exists() && legacyRecDir.isDirectory) {
            legacyRecDir.listFiles()?.forEach { src ->
                if (src.isFile && src.name.endsWith(".wav")) {
                    val dst = File(recordingsDir, src.name)
                    if (!dst.exists()) {
                        runCatching { src.renameTo(dst) }
                    }
                }
            }
        }
        val legacyJson = File(legacyDir, "recordings.json")
        if (legacyJson.exists() && !recordingsFile.baseFile.exists()) {
            runCatching {
                val bytes = legacyJson.readBytes()
                writeAtomically(recordingsFile, bytes)
                legacyJson.delete()
            }
        }
        val legacySettings = File(legacyDir, "settings.json")
        if (legacySettings.exists() && !settingsFile.baseFile.exists()) {
            runCatching {
                val bytes = legacySettings.readBytes()
                writeAtomically(settingsFile, bytes)
                legacySettings.delete()
            }
        }
    }

    fun resolveSafeWavFile(id: String): File {
        // Strictly validate UUID format and confine canonical path under recordingsDir
        val uuid = runCatching { UUID.fromString(id).toString() }.getOrNull()
            ?: throw IllegalArgumentException("Invalid recording ID")
        val canonicalDir = recordingsDir.canonicalFile
        val target = File(canonicalDir, "$uuid.wav").canonicalFile
        if (target.parentFile != canonicalDir) {
            throw SecurityException("Recording path escapes recordings directory")
        }
        return target
    }

    fun loadRecordings(): List<RecordingItem> = synchronized(ioLock) {
        if (!recordingsFile.baseFile.exists()) return emptyList()
        val raw = runCatching { String(recordingsFile.readFully(), Charsets.UTF_8) }.getOrNull()
            ?: return emptyList()
        return try {
            json.decodeFromString<List<RecordingItem>>(raw)
                .mapNotNull { item ->
                    val safeFile = runCatching { resolveSafeWavFile(item.id) }.getOrNull()
                        ?: return@mapNotNull null
                    item.copy(wavPath = safeFile.absolutePath)
                }
                .sortedByDescending { it.createdAtMs }
        } catch (_: Exception) {
            if (raw.isNotBlank()) backupCorruptRecordings()
            emptyList()
        }
    }

    // Preserve an unreadable history file so it is never silently overwritten.
    private fun backupCorruptRecordings() {
        val src = recordingsFile.baseFile
        val dst = File(src.parentFile, "recordings.json.corrupt-${System.currentTimeMillis()}")
        if (!runCatching { src.renameTo(dst) }.getOrDefault(false)) {
            runCatching { src.copyTo(dst, overwrite = true) }
        }
    }

    fun saveRecordings(items: List<RecordingItem>): Boolean = synchronized(ioLock) {
        return runCatching {
            val sanitized = items.map { item ->
                item.copy(wavPath = resolveSafeWavFile(item.id).absolutePath)
            }
            val bytes = json.encodeToString(sanitized).toByteArray(Charsets.UTF_8)
            writeAtomically(recordingsFile, bytes)
            true
        }.getOrDefault(false)
    }

    fun newWavFile(id: String): File = resolveSafeWavFile(id)

    fun deleteRecordingFile(item: RecordingItem): Boolean = synchronized(ioLock) {
        return runCatching {
            val target = resolveSafeWavFile(item.id)
            !target.exists() || target.delete()
        }.getOrDefault(false)
    }

    fun loadSettings(): AppSettings = synchronized(ioLock) {
        if (!settingsFile.baseFile.exists()) return AppSettings()
        return runCatching {
            val raw = String(settingsFile.readFully(), Charsets.UTF_8)
            json.decodeFromString<AppSettings>(raw)
        }.getOrDefault(AppSettings())
    }

    fun saveSettings(settings: AppSettings): Boolean = synchronized(ioLock) {
        return runCatching {
            val bytes = json.encodeToString(settings).toByteArray(Charsets.UTF_8)
            writeAtomically(settingsFile, bytes)
            true
        }.getOrDefault(false)
    }

    private fun writeAtomically(atomicFile: AtomicFile, bytes: ByteArray) {
        val fos = atomicFile.startWrite()
        try {
            fos.write(bytes)
            fos.flush()
            atomicFile.finishWrite(fos)
        } catch (e: IOException) {
            atomicFile.failWrite(fos)
            throw e
        }
    }
}
