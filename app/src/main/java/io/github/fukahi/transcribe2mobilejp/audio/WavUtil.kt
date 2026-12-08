package io.github.fukahi.transcribe2mobilejp.audio

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

object WavUtil {
    const val SAMPLE_RATE = 16000

    fun writePcm16Wav(file: File, samples: ShortArray, count: Int = samples.size) {
        val dataBytes = count * 2
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray(Charsets.US_ASCII))
        header.putInt(36 + dataBytes)
        header.put("WAVE".toByteArray(Charsets.US_ASCII))
        header.put("fmt ".toByteArray(Charsets.US_ASCII))
        header.putInt(16) // PCM chunk size
        header.putShort(1) // PCM format
        header.putShort(1) // Mono
        header.putInt(SAMPLE_RATE)
        header.putInt(SAMPLE_RATE * 2) // Byte rate
        header.putShort(2) // Block align
        header.putShort(16) // Bits per sample
        header.put("data".toByteArray(Charsets.US_ASCII))
        header.putInt(dataBytes)

        BufferedOutputStream(FileOutputStream(file)).use { out ->
            out.write(header.array())
            val buf = ByteBuffer.allocate(8192).order(ByteOrder.LITTLE_ENDIAN)
            var idx = 0
            while (idx < count) {
                buf.clear()
                val n = minOf(4096, count - idx)
                for (i in 0 until n) {
                    buf.putShort(samples[idx + i])
                }
                out.write(buf.array(), 0, n * 2)
                idx += n
            }
        }
    }

    fun readWavAsFloatArray(file: File): FloatArray {
        if (!file.exists() || file.length() <= 44L) return FloatArray(0)
        val raw = FileInputStream(file).use { it.readBytes() }
        if (raw.size <= 44) return FloatArray(0)
        // Find "data" chunk offset safely
        var dataOffset = 44
        var pos = 12
        val bb = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
        while (pos + 8 <= raw.size) {
            val tag = String(raw, pos, 4, Charsets.US_ASCII)
            val chunkSize = bb.getInt(pos + 4)
            if (tag == "data") {
                dataOffset = pos + 8
                break
            }
            pos += 8 + chunkSize.coerceAtLeast(0)
        }
        val nSamples = (raw.size - dataOffset) / 2
        if (nSamples <= 0) return FloatArray(0)
        val out = FloatArray(nSamples)
        for (i in 0 until nSamples) {
            val s = bb.getShort(dataOffset + i * 2)
            out[i] = s / 32768.0f
        }
        return out
    }
}
