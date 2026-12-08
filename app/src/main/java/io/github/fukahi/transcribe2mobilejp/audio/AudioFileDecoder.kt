package io.github.fukahi.transcribe2mobilejp.audio

import android.content.ContentResolver
import android.content.Context
import android.content.res.AssetFileDescriptor
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.provider.OpenableColumns
import io.github.fukahi.transcribe2mobilejp.data.TimeFormatters
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** User-presentable decode failure (message is Japanese and safe to show in a snackbar). */
class AudioDecodeException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** Result of [AudioFileDecoder.decodeToWavFile]. */
data class DecodedWavResult(val title: String, val totalSamples: Int, val durationMs: Long)

/**
 * 100% offline audio file decoder built only on the Android platform SDK
 * (ContentResolver + MediaExtractor + MediaCodec, plus a direct RIFF/WAVE fast-path).
 *
 * Output is always mono 16 kHz signed 16-bit PCM streamed straight to a WAV file on disk
 * (peak RAM is a few hundred KB regardless of duration), bounded to [MAX_SAMPLES].
 */
object AudioFileDecoder {
    const val TARGET_RATE = WavUtil.SAMPLE_RATE
    const val MAX_DURATION_SEC = 120 * 60
    const val MAX_SAMPLES = TARGET_RATE * MAX_DURATION_SEC // 115,200,000
    const val MAX_INPUT_BYTES = 2048L * 1024L * 1024L // 2 GiB hard cap on raw input size
    const val MAX_TITLE_CHARS = 80

    private const val CODEC_TIMEOUT_US = 10_000L
    private const val MAX_IDLE_LOOPS = 600 // ~6s+ without any codec progress => treat as stalled
    private const val SAMPLE_BLOCK = 1 shl 16 // 64K samples = 128 KB write block

    // Literal values of AudioFormat.ENCODING_* (some constants are API 31+, minSdk is 28)
    private const val ENC_PCM_16BIT = 2
    private const val ENC_PCM_8BIT = 3
    private const val ENC_PCM_FLOAT = 4
    private const val ENC_PCM_24BIT_PACKED = 21
    private const val ENC_PCM_32BIT = 22

    private enum class Enc(val bytes: Int) {
        PCM8(1), PCM16(2), PCM24(3), PCM32(4), FLOAT32(4), FLOAT64(8)
    }

    /**
     * Decodes [uri] to a canonical mono 16 kHz PCM16 WAV at [outFile], streaming in small chunks.
     * Blocking; call from a background dispatcher. [ensureActive] is polled frequently and may throw
     * to cancel the decode; [onProgress] receives 0..1 (throttled). The partial [outFile] is deleted
     * on any failure or cancellation.
     */
    fun decodeToWavFile(
        context: Context,
        uri: Uri,
        outFile: File,
        onProgress: (Float) -> Unit = {},
        ensureActive: () -> Unit = {}
    ): DecodedWavResult {
        val resolver = context.applicationContext.contentResolver
        var writer: WavUtil.StreamingWavWriter? = null
        try {
            val w = WavUtil.StreamingWavWriter(outFile)
            writer = w
            val sink = Mono16kSink(w)
            var lastReported = -1f
            val progress: (Float) -> Unit = { f ->
                val c = f.coerceIn(0f, 1f)
                if (c - lastReported >= 0.005f || c >= 1f) {
                    lastReported = c
                    onProgress(c)
                }
            }
            val handledAsWav = tryDecodeWav(resolver, uri, sink, ensureActive, progress)
            if (!handledAsWav) {
                decodeWithCodec(context.applicationContext, resolver, uri, sink, ensureActive, progress)
            }
            sink.flushBlock()
            if (w.totalSamples == 0) throw AudioDecodeException("音声データが見つかりませんでした")
            w.finish()
            progress(1f)
            val total = w.totalSamples
            return DecodedWavResult(
                title = displayTitle(context, uri, System.currentTimeMillis()),
                totalSamples = total,
                durationMs = total.toLong() * 1000L / TARGET_RATE
            )
        } catch (e: Throwable) {
            writer?.abort() ?: runCatching { outFile.delete() }
            throw when (e) {
                is AudioDecodeException -> e
                is java.util.concurrent.CancellationException -> e
                is SecurityException -> AudioDecodeException("ファイルへのアクセスが許可されませんでした", e)
                is java.io.FileNotFoundException -> AudioDecodeException("ファイルを開けませんでした", e)
                is OutOfMemoryError -> AudioDecodeException("メモリ不足のため音声を読み込めませんでした", e)
                is IOException -> AudioDecodeException("音声の保存に失敗しました（空き容量を確認してください）", e)
                is Exception -> AudioDecodeException("この音声形式はデコードできませんでした", e)
                else -> e
            }
        }
    }

    /** Clean display title from OpenableColumns.DISPLAY_NAME (no extension / control chars, <= 80 chars). */
    fun displayTitle(context: Context, uri: Uri, nowMs: Long): String {
        val raw = queryDisplayName(context, uri) ?: uri.lastPathSegment
        return sanitizeTitle(raw) ?: TimeFormatters.defaultTitle(nowMs)
    }

    fun sanitizeTitle(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        var name = raw.substringAfterLast('/').substringAfterLast('\\')
        val dot = name.lastIndexOf('.')
        if (dot > 0 && name.length - dot - 1 in 1..5 &&
            name.substring(dot + 1).all { it.isLetterOrDigit() }
        ) {
            name = name.substring(0, dot)
        }
        val sb = StringBuilder(name.length)
        var lastWasSpace = false
        for (ch in name) {
            val bad = Character.isISOControl(ch) ||
                ch == '​' || ch == '‌' || ch == '‍' || ch == '﻿' ||
                ch in '‪'..'‮' || ch in '⁦'..'⁩' ||
                ch == ' ' || ch == ' '
            if (bad) continue
            if (ch.isWhitespace()) {
                if (!lastWasSpace) sb.append(' ')
                lastWasSpace = true
            } else {
                sb.append(ch)
                lastWasSpace = false
            }
        }
        var title = sb.toString().trim()
        if (title.length > MAX_TITLE_CHARS) {
            var end = MAX_TITLE_CHARS
            // never split a surrogate pair
            if (Character.isHighSurrogate(title[end - 1])) end -= 1
            title = title.substring(0, end).trim()
        }
        return title.ifBlank { null }
    }

    private fun queryDisplayName(context: Context, uri: Uri): String? = try {
        context.contentResolver.query(
            uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null
        )?.use { c ->
            if (c.moveToFirst()) {
                val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0 && !c.isNull(idx)) c.getString(idx) else null
            } else null
        }
    } catch (_: Exception) {
        null
    }

    // ---------------------------------------------------------------------------------------
    // WAV fast-path (PCM 8/16/24/32, IEEE float 32/64, WAVE_FORMAT_EXTENSIBLE)
    // ---------------------------------------------------------------------------------------

    /** Returns true if the stream was a supported WAV and was fully decoded into [sink]. */
    private fun tryDecodeWav(
        resolver: ContentResolver,
        uri: Uri,
        sink: Mono16kSink,
        ensureActive: () -> Unit,
        onProgress: (Float) -> Unit
    ): Boolean {
        val raw = resolver.openInputStream(uri) ?: return false
        return BufferedInputStream(raw, 64 * 1024).use { input ->
            val riff = ByteArray(12)
            if (readFully(input, riff, 12) < 12) return false
            if (String(riff, 0, 4, Charsets.US_ASCII) != "RIFF" ||
                String(riff, 8, 4, Charsets.US_ASCII) != "WAVE"
            ) return false

            var enc: Enc? = null
            var channels = 0
            var rate = 0
            var blockAlign = 0
            var dataLen = -1L
            val hdr = ByteArray(8)
            var guard = 0
            var consumed = 12L // cumulative input bytes read so far (RIFF header + chunk headers + payloads)
            while (guard++ < 64) {
                ensureActive()
                if (readFully(input, hdr, 8) < 8) return false
                consumed += 8L
                val tag = String(hdr, 0, 4, Charsets.US_ASCII)
                val size = leInt(hdr, 4).toLong() and 0xFFFFFFFFL
                if (tag == "fmt ") {
                    if (size < 16L || size > 256L) return false
                    val fmt = ByteArray(size.toInt())
                    if (readFully(input, fmt, fmt.size) < fmt.size) return false
                    var format = leShort(fmt, 0)
                    channels = leShort(fmt, 2)
                    rate = leInt(fmt, 4)
                    blockAlign = leShort(fmt, 12)
                    val bits = leShort(fmt, 14)
                    if (format == 0xFFFE && size >= 26L) format = leShort(fmt, 24) // extensible sub-format
                    enc = when {
                        format == 1 && bits == 8 -> Enc.PCM8
                        format == 1 && bits == 16 -> Enc.PCM16
                        format == 1 && bits == 24 -> Enc.PCM24
                        format == 1 && bits == 32 -> Enc.PCM32
                        format == 3 && bits == 32 -> Enc.FLOAT32
                        format == 3 && bits == 64 -> Enc.FLOAT64
                        else -> return false // ADPCM, A-law, etc.: let MediaExtractor try
                    }
                    if (channels !in 1..32 || rate !in 4000..384000) return false
                    if (blockAlign != channels * enc.bytes) return false
                    if ((size and 1L) == 1L) skipFully(input, 1L, ensureActive)
                    consumed += size + (size and 1L)
                } else if (tag == "data") {
                    if (enc == null) return false
                    dataLen = size
                    break
                } else {
                    consumed += size + (size and 1L)
                    if (consumed > MAX_INPUT_BYTES) throw tooBig()
                    skipFully(input, size + (size and 1L), ensureActive)
                }
            }
            val e = enc ?: return false
            if (dataLen < 0L) return false

            // 0 / 0xFFFFFFFF sizes are used by streaming writers: read until EOF.
            val limit = if (dataLen == 0L || dataLen == 0xFFFFFFFFL) Long.MAX_VALUE else dataLen
            if (limit != Long.MAX_VALUE && consumed + limit > MAX_INPUT_BYTES) throw tooBig()
            if (limit != Long.MAX_VALUE) {
                val seconds = limit / blockAlign / rate.toDouble()
                if (seconds > MAX_DURATION_SEC) throw tooLong()
            }

            sink.configure(rate, channels, e)
            val chunk = ByteArray(blockAlign * 4096)
            val bb = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN)
            var remaining = limit
            while (remaining > 0L) {
                ensureActive()
                val want = minOf(chunk.size.toLong(), remaining).toInt()
                val got = readFully(input, chunk, want)
                consumed += got
                if (consumed > MAX_INPUT_BYTES) throw tooBig() // also bounds streaming WAVs with unknown data size
                val usable = got - got % blockAlign
                if (usable > 0) sink.pushPcm(bb, 0, usable)
                remaining -= got
                if (limit != Long.MAX_VALUE) onProgress((limit - remaining).toFloat() / limit.toFloat())
                if (got < want) break
            }
            true
        }
    }

    // ---------------------------------------------------------------------------------------
    // MediaExtractor + MediaCodec path (m4a/aac, mp3, ogg/opus, flac, amr, 3gp, webm, ...)
    // ---------------------------------------------------------------------------------------

    private fun decodeWithCodec(
        context: Context,
        resolver: ContentResolver,
        uri: Uri,
        sink: Mono16kSink,
        ensureActive: () -> Unit,
        onProgress: (Float) -> Unit
    ) {
        var extractor = MediaExtractor()
        var afd: AssetFileDescriptor? = null
        var tmp: File? = null
        var codec: MediaCodec? = null
        var codecStarted = false
        try {
            afd = try {
                resolver.openAssetFileDescriptor(uri, "r")
            } catch (e: java.io.FileNotFoundException) {
                null
            }
            if (afd != null && afd.length > MAX_INPUT_BYTES) {
                throw AudioDecodeException("ファイルが大きすぎます（上限 2 GB）")
            }

            var opened = false
            if (afd != null) {
                try {
                    if (afd.length < 0L) {
                        extractor.setDataSource(afd.fileDescriptor)
                    } else {
                        extractor.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                    }
                    opened = true
                } catch (_: Exception) {
                    // e.g. non-seekable pipe: fall back to a bounded private cache copy below
                    extractor.release()
                    extractor = MediaExtractor()
                }
            }
            if (!opened) {
                val copy = copyToCache(context, resolver, uri, ensureActive)
                tmp = copy
                extractor.setDataSource(copy.absolutePath)
            }

            var trackIdx = -1
            var format: MediaFormat? = null
            var mime = ""
            for (i in 0 until extractor.trackCount) {
                val f = extractor.getTrackFormat(i)
                val m = f.getString(MediaFormat.KEY_MIME) ?: continue
                if (m.startsWith("audio/")) {
                    trackIdx = i
                    format = f
                    mime = m
                    break
                }
            }
            if (trackIdx < 0 || format == null) {
                throw AudioDecodeException("音声トラックが見つかりませんでした")
            }
            var durUs = 0L
            if (format.containsKey(MediaFormat.KEY_DURATION)) {
                durUs = format.getLong(MediaFormat.KEY_DURATION)
                if (durUs > MAX_DURATION_SEC * 1_000_000L) throw tooLong()
            }
            extractor.selectTrack(trackIdx)

            val rate0 = intOrZero(format, MediaFormat.KEY_SAMPLE_RATE)
            val ch0 = intOrZero(format, MediaFormat.KEY_CHANNEL_COUNT)

            if (mime == "audio/raw") {
                decodeRawTrack(extractor, format, sink, ensureActive, onProgress, durUs)
                return
            }

            val c = MediaCodec.createDecoderByType(mime)
            codec = c
            c.configure(format, null, null, 0)
            c.start()
            codecStarted = true
            if (rate0 > 0 && ch0 > 0) sink.configure(rate0, ch0, Enc.PCM16)

            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var idle = 0
            while (!outputDone) {
                ensureActive()
                var progressed = false

                if (!inputDone) {
                    val inIdx = c.dequeueInputBuffer(CODEC_TIMEOUT_US)
                    if (inIdx >= 0) {
                        val inBuf = c.getInputBuffer(inIdx)
                        val size = if (inBuf != null) extractor.readSampleData(inBuf, 0) else -1
                        if (size < 0) {
                            c.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            val ts = extractor.sampleTime.coerceAtLeast(0L)
                            c.queueInputBuffer(inIdx, 0, size, ts, 0)
                            if (durUs > 0L) onProgress(ts.toFloat() / durUs.toFloat())
                            extractor.advance()
                        }
                        progressed = true
                    }
                }

                val outIdx = c.dequeueOutputBuffer(info, CODEC_TIMEOUT_US)
                when {
                    outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        // Sample rate / channel count / PCM encoding may change (e.g. HE-AAC SBR)
                        configureSinkFromOutputFormat(sink, c.outputFormat)
                        progressed = true
                    }
                    outIdx == MediaCodec.INFO_TRY_AGAIN_LATER -> Unit
                    outIdx >= 0 -> {
                        val outBuf = c.getOutputBuffer(outIdx)
                        if (outBuf != null && info.size > 0) {
                            outBuf.order(ByteOrder.nativeOrder())
                            sink.pushPcm(outBuf, info.offset, info.size)
                        }
                        c.releaseOutputBuffer(outIdx, false)
                        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true
                        progressed = true
                    }
                    else -> progressed = true // INFO_OUTPUT_BUFFERS_CHANGED (deprecated)
                }

                if (progressed) idle = 0 else if (++idle > MAX_IDLE_LOOPS) {
                    throw AudioDecodeException("デコードが応答しませんでした")
                }
            }
        } finally {
            val cc = codec
            if (cc != null) {
                if (codecStarted) runCatching { cc.stop() }
                runCatching { cc.release() }
            }
            runCatching { extractor.release() }
            runCatching { afd?.close() }
            runCatching { tmp?.delete() }
        }
    }

    /** "audio/raw" track (some WAV flavours exposed by MediaExtractor): no codec needed. */
    private fun decodeRawTrack(
        extractor: MediaExtractor,
        format: MediaFormat,
        sink: Mono16kSink,
        ensureActive: () -> Unit,
        onProgress: (Float) -> Unit,
        durUs: Long
    ) {
        val rate = intOrZero(format, MediaFormat.KEY_SAMPLE_RATE)
        val ch = intOrZero(format, MediaFormat.KEY_CHANNEL_COUNT)
        if (rate <= 0 || ch <= 0) throw AudioDecodeException("この音声形式はデコードできませんでした")
        val enc = encFromAndroid(
            if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                format.getInteger(MediaFormat.KEY_PCM_ENCODING)
            } else ENC_PCM_16BIT
        ) ?: throw AudioDecodeException("この音声形式はデコードできませんでした")
        sink.configure(rate, ch, enc)
        val buf = ByteBuffer.allocate(256 * 1024).order(ByteOrder.nativeOrder())
        val frameBytes = ch * enc.bytes
        while (true) {
            ensureActive()
            buf.clear()
            val size = extractor.readSampleData(buf, 0)
            if (size < 0) break
            val usable = size - size % frameBytes
            if (usable > 0) sink.pushPcm(buf, 0, usable)
            if (durUs > 0L) onProgress(extractor.sampleTime.coerceAtLeast(0L).toFloat() / durUs.toFloat())
            extractor.advance()
        }
    }

    private fun configureSinkFromOutputFormat(sink: Mono16kSink, f: MediaFormat) {
        val rate = intOrZero(f, MediaFormat.KEY_SAMPLE_RATE)
        val ch = intOrZero(f, MediaFormat.KEY_CHANNEL_COUNT)
        val encInt = if (f.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
            f.getInteger(MediaFormat.KEY_PCM_ENCODING)
        } else ENC_PCM_16BIT
        val enc = encFromAndroid(encInt)
            ?: throw AudioDecodeException("この音声形式はデコードできませんでした")
        if (rate <= 0 || ch <= 0) throw AudioDecodeException("この音声形式はデコードできませんでした")
        sink.configure(rate, ch, enc)
    }

    private fun encFromAndroid(code: Int): Enc? = when (code) {
        ENC_PCM_16BIT -> Enc.PCM16
        ENC_PCM_8BIT -> Enc.PCM8
        ENC_PCM_FLOAT -> Enc.FLOAT32
        ENC_PCM_24BIT_PACKED -> Enc.PCM24
        ENC_PCM_32BIT -> Enc.PCM32
        else -> null
    }

    private fun copyToCache(
        context: Context,
        resolver: ContentResolver,
        uri: Uri,
        ensureActive: () -> Unit
    ): File {
        val input = resolver.openInputStream(uri)
            ?: throw AudioDecodeException("ファイルを開けませんでした")
        val tmp = File.createTempFile("import_", ".bin", context.cacheDir)
        try {
            input.use { src ->
                FileOutputStream(tmp).use { dst ->
                    val buf = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        ensureActive()
                        val n = src.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_INPUT_BYTES) throw tooBig()
                        dst.write(buf, 0, n)
                    }
                }
            }
        } catch (e: Throwable) {
            runCatching { tmp.delete() }
            throw e
        }
        return tmp
    }

    private fun tooLong() =
        AudioDecodeException("音声が長すぎます（上限 ${MAX_DURATION_SEC / 60} 分）")

    private fun tooBig() = AudioDecodeException("ファイルが大きすぎます（上限 2 GB）")

    private fun intOrZero(f: MediaFormat, key: String): Int =
        if (f.containsKey(key)) f.getInteger(key) else 0

    private fun leShort(b: ByteArray, o: Int): Int = (b[o].toInt() and 0xFF) or ((b[o + 1].toInt() and 0xFF) shl 8)

    private fun leInt(b: ByteArray, o: Int): Int =
        (b[o].toInt() and 0xFF) or
            ((b[o + 1].toInt() and 0xFF) shl 8) or
            ((b[o + 2].toInt() and 0xFF) shl 16) or
            ((b[o + 3].toInt() and 0xFF) shl 24)

    /** Reads up to [len] bytes, returning fewer only at EOF. */
    private fun readFully(input: InputStream, buf: ByteArray, len: Int): Int {
        var off = 0
        while (off < len) {
            val n = input.read(buf, off, len - off)
            if (n < 0) break
            off += n
        }
        return off
    }

    private fun skipFully(input: InputStream, count: Long, ensureActive: () -> Unit = {}) {
        var left = count
        val scratch = ByteArray(8192)
        while (left > 0L) {
            ensureActive()
            val s = input.skip(left)
            if (s > 0L) {
                left -= s
            } else {
                val n = input.read(scratch, 0, minOf(scratch.size.toLong(), left).toInt())
                if (n < 0) throw IOException("Unexpected end of stream")
                left -= n
            }
        }
    }

    // ---------------------------------------------------------------------------------------
    // Streaming downmix + resample sink
    // ---------------------------------------------------------------------------------------

    /**
     * Accepts interleaved PCM in any supported encoding/rate/channel count, downmixes to mono and
     * resamples to 16 kHz (box-filter averaging when downsampling, linear interpolation when
     * upsampling). Output is streamed to [writer] in [SAMPLE_BLOCK]-sample blocks and bounded by [MAX_SAMPLES].
     */
    private class Mono16kSink(private val writer: WavUtil.StreamingWavWriter) {
        private val cur = ShortArray(SAMPLE_BLOCK)
        private var curLen = 0
        private var total = 0L

        private var configured = false
        private var rate = 0
        private var channels = 1
        private var enc = Enc.PCM16

        // resampler state (reset whenever the input format changes)
        private var inIndex = 0L // global index of next mono input sample
        private var outCount = 0L // number of output samples already emitted for this format
        private var acc = 0.0 // downsample: weighted sum of current output interval
        private var prev = 0f // upsample: previous input sample

        fun configure(newRate: Int, newChannels: Int, newEnc: Enc) {
            if (newRate !in 4000..384000 || newChannels !in 1..32) {
                throw AudioDecodeException("この音声形式はデコードできませんでした")
            }
            if (configured && newRate == rate && newChannels == channels && newEnc == enc) return
            configured = true
            rate = newRate
            channels = newChannels
            enc = newEnc
            inIndex = 0L
            outCount = 0L
            acc = 0.0
            prev = 0f
        }

        fun pushPcm(bb: ByteBuffer, offset: Int, length: Int) {
            if (!configured) throw AudioDecodeException("この音声形式はデコードできませんでした")
            val ch = channels
            val frameBytes = ch * enc.bytes
            val frames = length / frameBytes
            var p = offset
            val inv = 1.0f / ch
            for (f in 0 until frames) {
                var sum = 0f
                for (c in 0 until ch) {
                    sum += when (enc) {
                        Enc.PCM8 -> ((bb.get(p).toInt() and 0xFF) - 128) / 128.0f
                        Enc.PCM16 -> bb.getShort(p) / 32768.0f
                        Enc.PCM24 -> {
                            val v = if (bb.order() == ByteOrder.LITTLE_ENDIAN) {
                                (bb.get(p).toInt() and 0xFF) or
                                    ((bb.get(p + 1).toInt() and 0xFF) shl 8) or
                                    (bb.get(p + 2).toInt() shl 16)
                            } else {
                                (bb.get(p + 2).toInt() and 0xFF) or
                                    ((bb.get(p + 1).toInt() and 0xFF) shl 8) or
                                    (bb.get(p).toInt() shl 16)
                            }
                            v / 8388608.0f
                        }
                        Enc.PCM32 -> bb.getInt(p) / 2147483648.0f
                        Enc.FLOAT32 -> bb.getFloat(p).let { if (it.isNaN()) 0f else it }
                        Enc.FLOAT64 -> bb.getDouble(p).let { if (it.isNaN()) 0f else it.toFloat() }
                    }
                    p += enc.bytes
                }
                pushMono(sum * inv)
            }
        }

        private fun pushMono(x: Float) {
            if (rate == TARGET_RATE) {
                emit(x)
                inIndex++
                return
            }
            if (rate > TARGET_RATE) {
                // area averaging of the piecewise-constant source over each output interval
                val i = inIndex
                var segStart = i.toDouble()
                val segEnd = (i + 1).toDouble()
                while (true) {
                    val outEnd = ((outCount + 1) * rate).toDouble() / TARGET_RATE
                    if (segEnd <= outEnd) {
                        acc += x * (segEnd - segStart)
                        break
                    }
                    acc += x * (outEnd - segStart)
                    emit((acc * TARGET_RATE / rate).toFloat())
                    acc = 0.0
                    segStart = outEnd
                    outCount++
                }
                inIndex++
            } else {
                // linear interpolation between prev (index i-1) and x (index i)
                val i = inIndex
                if (i == 0L) prev = x
                while (true) {
                    val t = (outCount * rate).toDouble() / TARGET_RATE
                    if (t > i) break
                    val frac = (t - (i - 1)).toFloat().coerceIn(0f, 1f)
                    emit(prev + (x - prev) * frac)
                    outCount++
                }
                prev = x
                inIndex++
            }
        }

        private fun emit(v: Float) {
            if (total >= MAX_SAMPLES) throw tooLong()
            if (curLen == cur.size) flushBlock()
            val s = Math.round(v * 32767.0f).coerceIn(-32768, 32767)
            cur[curLen++] = s.toShort()
            total++
        }

        fun flushBlock() {
            if (curLen > 0) {
                writer.write(cur, 0, curLen)
                curLen = 0
            }
        }

        private fun tooLong() =
            AudioDecodeException("音声が長すぎます（上限 ${MAX_DURATION_SEC / 60} 分）")
    }
}
