package io.github.fukahi.transcribe2mobilejp.audio

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

object WavUtil {
    const val SAMPLE_RATE = 16000
    // 60 minutes @ 16 kHz mono 16-bit PCM = 115,200,000 bytes
    const val MAX_SAMPLES = SAMPLE_RATE * 60 * 60
    const val MAX_WAV_BYTES = MAX_SAMPLES.toLong() * 2L + 4096L

    fun writePcm16Wav(file: File, samples: ShortArray, count: Int = samples.size) {
        require(count in 0..samples.size) { "Invalid sample count: $count" }
        require(count <= MAX_SAMPLES) { "Recording exceeds maximum supported duration" }

        val dataBytesLong = count.toLong() * 2L
        require(dataBytesLong <= Int.MAX_VALUE - 36L) { "WAV size overflow" }
        val dataBytes = dataBytesLong.toInt()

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
            out.flush()
        }
    }

    fun readWavAsFloatArray(file: File): FloatArray {
        if (!file.exists()) return FloatArray(0)
        val fileLen = file.length()
        if (fileLen < 44L || fileLen > MAX_WAV_BYTES) return FloatArray(0)

        val raw = FileInputStream(file).use { it.readBytes() }
        if (raw.size < 44) return FloatArray(0)
        if (String(raw, 0, 4, Charsets.US_ASCII) != "RIFF" ||
            String(raw, 8, 4, Charsets.US_ASCII) != "WAVE"
        ) {
            return FloatArray(0)
        }

        val bb = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
        var pos = 12L
        val totalLen = raw.size.toLong()
        var fmtValid = false
        var dataStart = -1L
        var dataLen = 0L

        while (pos + 8L <= totalLen) {
            val posInt = pos.toInt()
            val tag = String(raw, posInt, 4, Charsets.US_ASCII)
            val chunkSize = bb.getInt(posInt + 4).toLong() and 0xFFFFFFFFL
            val chunkDataStart = pos + 8L
            val chunkEnd = chunkDataStart + chunkSize
            if (chunkEnd > totalLen) return FloatArray(0)

            when (tag) {
                "fmt " -> {
                    if (chunkSize < 16L) return FloatArray(0)
                    val audioFormat = bb.getShort(chunkDataStart.toInt()).toInt() and 0xFFFF
                    val channels = bb.getShort(chunkDataStart.toInt() + 2).toInt() and 0xFFFF
                    val sampleRate = bb.getInt(chunkDataStart.toInt() + 4)
                    val bitsPerSample = bb.getShort(chunkDataStart.toInt() + 14).toInt() and 0xFFFF
                    if (audioFormat != 1 || channels != 1 || sampleRate != SAMPLE_RATE || bitsPerSample != 16) {
                        return FloatArray(0)
                    }
                    fmtValid = true
                }
                "data" -> {
                    dataStart = chunkDataStart
                    dataLen = chunkSize
                    break
                }
            }
            // RIFF chunks are word-aligned (padded by 1 byte if odd size)
            pos = chunkEnd + (chunkSize and 1L)
        }

        if (!fmtValid || dataStart < 0L || dataLen < 2L) return FloatArray(0)
        val nSamplesLong = dataLen / 2L
        if (nSamplesLong > MAX_SAMPLES.toLong()) return FloatArray(0)
        val nSamples = nSamplesLong.toInt()
        val startInt = dataStart.toInt()

        val out = FloatArray(nSamples)
        for (i in 0 until nSamples) {
            val s = bb.getShort(startInt + i * 2)
            out[i] = s / 32768.0f
        }
        return out
    }
}
