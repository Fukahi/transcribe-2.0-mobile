package io.github.fukahi.transcribe2mobilejp.data

import android.content.Context
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File

class RecordingsStore(context: Context) {
    private val json = Json {
        prettyPrint = true
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    val recordingsDir: File = File(context.filesDir, "recordings").apply { mkdirs() }
    private val recordingsFile = File(context.filesDir, "recordings.json")
    private val settingsFile = File(context.filesDir, "settings.json")

    fun loadRecordings(): List<RecordingItem> {
        if (!recordingsFile.exists()) return emptyList()
        return runCatching {
            json.decodeFromString<List<RecordingItem>>(recordingsFile.readText())
                .sortedByDescending { it.createdAtMs }
        }.getOrDefault(emptyList())
    }

    fun saveRecordings(items: List<RecordingItem>) {
        val tmp = File(recordingsFile.parentFile, "recordings.json.tmp")
        tmp.writeText(json.encodeToString(items))
        tmp.renameTo(recordingsFile)
    }

    fun newWavFile(id: String): File = File(recordingsDir, "$id.wav")

    fun deleteRecordingFile(item: RecordingItem) {
        runCatching { File(item.wavPath).delete() }
    }

    fun loadSettings(): AppSettings {
        if (!settingsFile.exists()) return AppSettings()
        return runCatching {
            json.decodeFromString<AppSettings>(settingsFile.readText())
        }.getOrDefault(AppSettings())
    }

    fun saveSettings(settings: AppSettings) {
        val tmp = File(settingsFile.parentFile, "settings.json.tmp")
        tmp.writeText(json.encodeToString(settings))
        tmp.renameTo(settingsFile)
    }
}
