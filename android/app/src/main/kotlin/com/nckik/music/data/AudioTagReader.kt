package com.nckik.music.data

import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.nckik.music.audio.gainKeys
import com.nckik.music.audio.readMoovTags
import com.nckik.music.audio.readOggComment
import com.nckik.music.core.ReplayGain
import java.io.DataInputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest

object AudioTagReader {
    data class Tags(val replayGain: ReplayGainTag? = null, val lyrics: String? = null)

    private const val MAX_TAG_BYTES = 4 * 1024 * 1024
    private const val MAX_TEXT_BYTES = 1024 * 1024
    private const val ID3_TXXX = 0x54585858
    private const val ID3_USLT = 0x55534c54

    /** 输入流由调用方关闭。 */
    fun read(input: InputStream): Tags {
        val stream = DataInputStream(input)
        val fields = mutableMapOf<String, String>()
        try {
            var marker = stream.readInt()
            if (marker ushr 8 == 0x494433) {
                if (!readId3(stream, marker and 0xff, fields)) return Tags()
                marker = stream.readInt()
            }
            when (marker) {
                0x664c6143 -> readFlac(stream, fields)
                0x4f676753 -> readOggComment(stream, MAX_TAG_BYTES)?.let { readVorbisComments(it, fields) }
                0x52494646 -> readWave(stream, fields)
                in 8..MAX_TAG_BYTES -> readMp4(stream, marker, fields)
            }
        } catch (_: IOException) {
            // 文件截断时仍可使用已经完整读取的标签。
        }
        return Tags(
            replayGain = ReplayGain.parseReplayGain(ReplayGain.Metadata(common = fields)),
            lyrics = fields["lyrics"] ?: fields["unsyncedlyrics"],
        )
    }

    /** 读取完成后关闭传入的描述符。 */
    fun read(descriptor: ParcelFileDescriptor): Tags =
        ParcelFileDescriptor.AutoCloseInputStream(descriptor).buffered().use(::read)

    private fun readWave(input: DataInputStream, fields: MutableMap<String, String>) {
        var remaining = Integer.reverseBytes(input.readInt()).toUInt().toLong() - 4
        if (input.readInt() != 0x57415645) return
        repeat(4096) {
            if (remaining < 8) return
            val id = input.readInt()
            val size = Integer.reverseBytes(input.readInt())
            if (size < 0 || size > remaining - 8) return
            if (id == 0x69643320 || id == 0x49443320) {
                if (size !in 10..MAX_TAG_BYTES) return
                val bytes = ByteArray(size).also(input::readFully)
                val tag = DataInputStream(bytes.inputStream())
                val marker = tag.readInt()
                if (marker ushr 8 == 0x494433) readId3(tag, marker and 255, fields)
                return
            }
            skipFully(input, size)
            if (size % 2 == 1) input.readUnsignedByte()
            remaining -= 8L + size + size % 2
        }
    }

    private fun readMp4(input: DataInputStream, firstSize: Int, fields: MutableMap<String, String>) {
        var size = firstSize
        repeat(1024) { index ->
            val type = input.readInt()
            if (index == 0 && type != 0x66747970 && type != 0x6d6f6f76 && type != 0x66726565) return
            if (size < 8) return
            if (type == 0x6d6f6f76) {
                if (size > MAX_TAG_BYTES) return
                val bytes = ByteArray(size - 8).also(input::readFully)
                val tags = try { readMoovTags(bytes) } catch (_: IllegalArgumentException) {
                    return
                } catch (_: IndexOutOfBoundsException) {
                    return
                }
                tags.gains().forEachIndexed { i, value -> if (value != null) addField(fields, gainKeys[i], value) }
                tags.lyrics?.let { addField(fields, "lyrics", it) }
                return
            }
            skipFully(input, size - 8)
            size = input.readInt()
        }
    }

    private fun readFlac(input: DataInputStream, fields: MutableMap<String, String>) {
        var remaining = 64 * 1024 * 1024
        repeat(128) {
            val flags = input.readUnsignedByte()
            val size = (input.readUnsignedByte() shl 16) or input.readUnsignedShort()
            remaining -= size + 4
            if (remaining < 0) return
            if (flags and 0x7f == 4 && size <= MAX_TAG_BYTES) {
                val bytes = ByteArray(size).also(input::readFully)
                readVorbisComments(bytes, fields)
                return
            }
            skipFully(input, size)
            if (flags and 0x80 != 0) return
        }
    }

    private fun readVorbisComments(bytes: ByteArray, fields: MutableMap<String, String>) {
        if (bytes.size < 8) return
        fun lengthAt(offset: Int): Int = intAt(bytes, offset, littleEndian = true)
        val vendorSize = lengthAt(0)
        if (vendorSize !in 0..bytes.size - 8) return
        var offset = 4 + vendorSize
        val count = lengthAt(offset)
        offset += 4
        if (count !in 0..(bytes.size - offset) / 4) return
        repeat(count) {
            if (bytes.size - offset < 4) return
            val size = lengthAt(offset)
            offset += 4
            if (size !in 0..bytes.size - offset) return
            val end = offset + size
            if (size <= MAX_TEXT_BYTES) {
                var separator = offset
                while (separator < minOf(end, offset + 32) && bytes[separator] != '='.code.toByte()) separator++
                if (separator < minOf(end, offset + 32)) {
                    val key = String(bytes, offset, separator - offset, Charsets.US_ASCII).lowercase()
                    if (key in gainKeys || key == "lyrics" || key == "unsyncedlyrics") {
                        addField(fields, key, String(bytes, separator + 1, end - separator - 1, Charsets.UTF_8))
                    }
                }
            }
            offset = end
        }
    }

    private fun readId3(input: DataInputStream, version: Int, fields: MutableMap<String, String>): Boolean {
        input.readUnsignedByte()
        val flags = input.readUnsignedByte()
        val sizeBytes = ByteArray(4).also(input::readFully)
        val size = syncSafe(sizeBytes, 0)
        if (version !in 3..4 || size !in 0..MAX_TAG_BYTES) return false
        val bytes = ByteArray(size).also(input::readFully)
        if (version == 4 && flags and 0x10 != 0) skipFully(input, 10)
        val tagUnsynchronized = flags and 0x80 != 0
        val limit = if (version == 3 && tagUnsynchronized) removeUnsynchronization(bytes, 0, size) else size
        var offset = 0
        if (flags and 0x40 != 0) {
            if (limit < 4) return true
            val extendedSize = if (version == 4) syncSafe(bytes, 0) else intAt(bytes, 0)
            if (extendedSize !in 6..(limit - if (version == 3) 4 else 0)) return true
            offset = extendedSize + if (version == 3) 4 else 0
        }
        while (limit - offset >= 10 && bytes[offset] != 0.toByte()) {
            val sizeOffset = offset + 4
            val frameSize = if (version == 4) syncSafe(bytes, sizeOffset) else intAt(bytes, sizeOffset)
            if (frameSize !in 1..(limit - offset - 10)) break
            val format = bytes[offset + 9].toInt() and 0xff
            val id = intAt(bytes, offset)
            var start = offset + 10
            val end = start + frameSize
            offset = end
            if (frameSize > MAX_TEXT_BYTES || (id != ID3_TXXX && id != ID3_USLT)) continue
            if (version == 3) {
                if (format and 0xc0 != 0) continue
                if (format and 0x20 != 0) start++
            } else {
                if (format and 0x0c != 0) continue
                if (format and 0x40 != 0) start++
                if (format and 0x01 != 0) start += 4
            }
            if (start >= end) continue
            val frameEnd = if (version == 4 && (tagUnsynchronized || format and 0x02 != 0)) {
                removeUnsynchronization(bytes, start, end)
            } else end
            readId3Text(bytes, start, frameEnd, id == ID3_USLT, fields)
        }
        return true
    }

    private fun readId3Text(bytes: ByteArray, start: Int, end: Int, isLyrics: Boolean, fields: MutableMap<String, String>) {
        val encoding = bytes[start].toInt()
        val description = start + if (isLyrics) 4 else 1
        if (description >= end) return
        val width = if (encoding == 1 || encoding == 2) 2 else 1
        val charset = when (encoding) {
            0 -> Charsets.ISO_8859_1
            1 -> if (hasLittleEndianBom(bytes, description, end)) Charsets.UTF_16LE else Charsets.UTF_16BE
            2 -> Charsets.UTF_16BE
            3 -> Charsets.UTF_8
            else -> return
        }
        var separator = description
        while (separator + width <= end) {
            if (bytes[separator] == 0.toByte() && (width == 1 || bytes[separator + 1] == 0.toByte())) break
            separator += width
        }
        val value = separator + width
        if (value >= end) return
        val key = if (isLyrics) "unsyncedlyrics" else {
            if (separator - description > 128) return
            String(bytes, description, separator - description, charset).removePrefix("\uFEFF").trim().lowercase()
        }
        if (key != "unsyncedlyrics" && key !in gainKeys) return
        val valueCharset = when {
            encoding != 1 -> charset
            hasLittleEndianBom(bytes, value, end) -> Charsets.UTF_16LE
            value + 1 < end && bytes[value] == 0xfe.toByte() && bytes[value + 1] == 0xff.toByte() -> Charsets.UTF_16BE
            else -> charset
        }
        addField(fields, key, String(bytes, value, end - value, valueCharset).removePrefix("\uFEFF").trimEnd('\u0000'))
    }

    private fun addField(fields: MutableMap<String, String>, key: String, value: String) {
        if (value.isNotBlank()) fields.putIfAbsent(key, value)
    }

    private fun hasLittleEndianBom(bytes: ByteArray, start: Int, end: Int): Boolean =
        start + 1 < end && bytes[start] == 0xff.toByte() && bytes[start + 1] == 0xfe.toByte()

    private fun removeUnsynchronization(bytes: ByteArray, start: Int, end: Int): Int {
        var read = start
        var write = start
        while (read < end) {
            val value = bytes[read++]
            bytes[write++] = value
            if (value == 0xff.toByte() && read < end && bytes[read] == 0.toByte()) read++
        }
        return write
    }

    private fun intAt(bytes: ByteArray, offset: Int, littleEndian: Boolean = false): Int {
        var value = 0
        for (i in 0..3) {
            val index = if (littleEndian) offset + 3 - i else offset + i
            value = (value shl 8) or (bytes[index].toInt() and 0xff)
        }
        return value
    }

    private fun syncSafe(bytes: ByteArray, offset: Int): Int {
        var value = 0
        for (i in offset until offset + 4) {
            val digit = bytes[i].toInt()
            if (digit < 0) return -1
            value = (value shl 7) or digit
        }
        return value
    }

    private fun skipFully(input: InputStream, size: Int) {
        var remaining = size.toLong()
        while (remaining > 0) {
            val skipped = input.skip(remaining)
            if (skipped > 0) remaining -= skipped else {
                if (input.read() < 0) throw EOFException()
                remaining--
            }
        }
    }
}

fun computeFileSha256(context: Context, uri: Uri): String? = try {
    context.contentResolver.openInputStream(uri)?.use { input ->
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            digest.update(buffer, 0, count)
        }
        digest.digest().joinToString(separator = "", prefix = "local:") {
            (it.toInt() and 0xff).toString(16).padStart(2, '0')
        }
    }
} catch (_: IOException) {
    null
} catch (_: SecurityException) {
    null
} catch (_: IllegalArgumentException) {
    null
}
