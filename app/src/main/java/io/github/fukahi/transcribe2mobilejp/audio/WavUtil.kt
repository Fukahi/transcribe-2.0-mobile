package io.github.fukahi.transcribe2mobilejp.audio

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

object WavUtil {
    const val SAMPLE_RATE = 16000
    // 120 minutes @ 16 kHz mono 16-bit PCM = 115,200,000 samples (~220 MiB WAV)
    const val MAX_SAMPLES = SAMPLE_RATE * 120 * 60
    const val MAX_WAV_BYTES = MAX_SAMPLES.toLong() * 2L + 4096L
    const val HEADER_BYTES = 44

    /** Parsed location of the PCM payload inside a canonical mono 16 kHz PCM16 WAV file. */
    data class WavInfo(val dataOffset: Long, val totalSamples: Int, val durationMs: Long)

    /**
     * Writes PCM16 mono 16 kHz samples to [file] incrementally (never holds the whole signal in RAM).
     * A 44-byte placeholder header is written first and patched in [finish].
     */
    class StreamingWavWriter(private val file: File) {
        private val out = BufferedOutputStream(FileOutputStream(file), 64 * 1024)
        private val scratch = ByteArray(16 * 1024)
        private var samples = 0L
        private var closed = false

        init {
            try {
                out.write(ByteArray(HEADER_BYTES))
            } catch (e: Throwable) {
                runCatching { out.close() }
                throw e
            }
        }

        val totalSamples: Int get() = samples.toInt()

        /** Appends [count] samples of [data] starting at [offset]. */
        fun write(data: ShortArray, offset: Int = 0, count: Int = data.size - offset) {
            check(!closed) { "writer closed" }
            require(offset >= 0 && count >= 0 && offset + count <= data.size) { "bad range" }
            require(samples + count <= MAX_SAMPLES) { "Recording exceeds maximum supported duration" }
            var idx = offset
            val end = offset + count
            while (idx < end) {
                val n = minOf(scratch.size / 2, end - idx)
                var p = 0
                for (i in 0 until n) {
                    val v = data[idx + i].toInt()
                    scratch[p++] = v.toByte()
                    scratch[p++] = (v shr 8).toByte()
                }
                out.write(scratch, 0, p)
                idx += n
            }
            samples += count
        }

        /** Appends little-endian PCM16 bytes (an odd trailing byte is ignored). */
        fun writeLittleEndianBytes(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size - offset) {
            check(!closed) { "writer closed" }
            val n = length / 2
            require(samples + n <= MAX_SAMPLES) { "Recording exceeds maximum supported duration" }
            out.write(bytes, offset, n * 2)
            samples += n
        }

        /** Flushes, closes and patches the RIFF/data chunk lengths in place. */
        fun finish() {
            if (closed) return
            closed = true
            try {
                out.flush()
            } finally {
                out.close()
            }
            val dataBytes = samples * 2L
            val header = ByteBuffer.allocate(HEADER_BYTES).order(ByteOrder.LITTLE_ENDIAN)
            fillHeader(header, dataBytes.toInt())
            RandomAccessFile(file, "rw").use { raf ->
                raf.seek(0)
                raf.write(header.array())
            }
        }

        /** Closes the stream and deletes the partial file. */
        fun abort() {
            if (!closed) {
                closed = true
                runCatching { out.close() }
            }
            runCatching { file.delete() }
        }
    }

    private fun fillHeader(header: ByteBuffer, dataBytes: Int) {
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
    }

    /**
     * Parses RIFF chunks of a mono 16 kHz PCM16 WAV without loading it into memory.
     * Returns null for missing/invalid/unsupported files.
     */
    fun readWavInfo(file: File): WavInfo? {
        if (!file.isFile) return null
        val fileLen = file.length()
        if (fileLen < HEADER_BYTES.toLong() || fileLen > MAX_WAV_BYTES) return null
        return try {
            RandomAccessFile(file, "r").use { raf ->
                val riff = ByteArray(12)
                raf.readFully(riff)
                if (String(riff, 0, 4, Charsets.US_ASCII) != "RIFF" ||
                    String(riff, 8, 4, Charsets.US_ASCII) != "WAVE"
                ) return null
                var pos = 12L
                var fmtValid = false
                val hdr = ByteArray(8)
                var guard = 0
                while (pos + 8L <= fileLen && guard++ < 64) {
                    raf.seek(pos)
                    raf.readFully(hdr)
                    val tag = String(hdr, 0, 4, Charsets.US_ASCII)
                    val size = leInt(hdr, 4).toLong() and 0xFFFFFFFFL
                    val body = pos + 8L
                    when (tag) {
                        "fmt " -> {
                            if (size < 16L) return null
                            val fmt = ByteArray(16)
                            raf.readFully(fmt)
                            val format = leShort(fmt, 0)
                            val channels = leShort(fmt, 2)
                            val rate = leInt(fmt, 4)
                            val bits = leShort(fmt, 14)
                            if (format != 1 || channels != 1 || rate != SAMPLE_RATE || bits != 16) return null
                            fmtValid = true
                        }
                        "data" -> {
                            if (!fmtValid) return null
                            val avail = fileLen - body
                            val len = minOf(size, avail) // tolerate truncated / streaming headers
                            val n = len / 2L
                            if (n < 1L || n > MAX_SAMPLES.toLong()) return null
                            return WavInfo(body, n.toInt(), n * 1000L / SAMPLE_RATE)
                        }
                    }
                    pos = body + size + (size and 1L)
                }
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Reads only [sampleCount] samples starting at [startSample] as floats in [-1, 1).
     * Uses a small 64 KB read buffer; the result is clamped to the available samples.
     */
    fun readWavRangeFloat(file: File, startSample: Int, sampleCount: Int): FloatArray {
        val info = readWavInfo(file) ?: return FloatArray(0)
        return readWavRangeFloat(file, info, startSample, sampleCount)
    }

    fun readWavRangeFloat(file: File, info: WavInfo, startSample: Int, sampleCount: Int): FloatArray {
        if (startSample < 0 || sampleCount <= 0 || startSample >= info.totalSamples) return FloatArray(0)
        val n = minOf(sampleCount.toLong(), (info.totalSamples - startSample).toLong()).toInt()
        val out = FloatArray(n)
        RandomAccessFile(file, "r").use { raf ->
            raf.seek(info.dataOffset + startSample.toLong() * 2L)
            val buf = ByteArray(64 * 1024)
            var idx = 0
            while (idx < n) {
                val want = minOf(buf.size, (n - idx) * 2)
                var got = 0
                while (got < want) {
                    val r = raf.read(buf, got, want - got)
                    if (r < 0) break
                    got += r
                }
                var p = 0
                while (p + 1 < got && idx < n) {
                    val s = ((buf[p + 1].toInt() shl 8) or (buf[p].toInt() and 0xFF)).toShort()
                    out[idx++] = s / 32768.0f
                    p += 2
                }
                if (got < want) break
            }
            if (idx < n) return out.copyOf(idx)
        }
        return out
    }

    private fun leShort(b: ByteArray, o: Int): Int = (b[o].toInt() and 0xFF) or ((b[o + 1].toInt() and 0xFF) shl 8)

    private fun leInt(b: ByteArray, o: Int): Int =
        (b[o].toInt() and 0xFF) or
            ((b[o + 1].toInt() and 0xFF) shl 8) or
            ((b[o + 2].toInt() and 0xFF) shl 16) or
            ((b[o + 3].toInt() and 0xFF) shl 24)

    fun writePcm16Wav(file: File, samples: ShortArray, count: Int = samples.size) {
        require(count in 0..samples.size) { "Invalid sample count: $count" }
        require(count <= MAX_SAMPLES) { "Recording exceeds maximum supported duration" }

        val dataBytesLong = count.toLong() * 2L
        require(dataBytesLong <= Int.MAX_VALUE - 36L) { "WAV size overflow" }
        val dataBytes = dataBytesLong.toInt()

        val header = ByteBuffer.allocate(HEADER_BYTES).order(ByteOrder.LITTLE_ENDIAN)
        fillHeader(header, dataBytes)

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

    /** Reads the whole WAV as floats. Only for short files; long audio should use [readWavRangeFloat] windows. */
    fun readWavAsFloatArray(file: File): FloatArray {
        val info = readWavInfo(file) ?: return FloatArray(0)
        return readWavRangeFloat(file, info, 0, info.totalSamples)
    }
}
