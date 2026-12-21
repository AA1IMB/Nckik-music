package com.nckik.music.audio

import java.io.*
import java.util.Base64

// null 保持原值，空文本或空字节数组清除对应字段。
data class AudioTags(
    val title: String? = null, val artist: String? = null, val album: String? = null,
    val year: String? = null, val trackNumber: String? = null, val lyrics: String? = null,
    val coverBytes: ByteArray? = null, val coverMime: String? = null,
    val replaygainTrackGain: String? = null, val replaygainTrackPeak: String? = null,
    val replaygainAlbumGain: String? = null, val replaygainAlbumPeak: String? = null,
) {
    internal fun gains() = listOf(replaygainTrackGain, replaygainTrackPeak, replaygainAlbumGain, replaygainAlbumPeak)
    internal fun fields() = listOf(title, artist, album, year, trackNumber, lyrics)
}

internal val gainKeys = listOf("replaygain_track_gain", "replaygain_track_peak", "replaygain_album_gain", "replaygain_album_peak")

internal fun String.raw() = toByteArray(Charsets.ISO_8859_1)
internal fun ByteArray.str(i: Int = 0, n: Int = size - i) = String(this, i, n, Charsets.ISO_8859_1)
internal fun ByteArray.num(i: Int, n: Int = 4, le: Boolean = false): Int {
    var x = 0
    repeat(n) { x = x shl 8 or (this[i + if (le) n - 1 - it else it].toInt() and 255) }
    return x
}
internal fun Int.bytes(n: Int = 4, le: Boolean = false) =
    ByteArray(n) { (this ushr (8 * if (le) it else n - 1 - it)).toByte() }
internal fun binary(block: ByteArrayOutputStream.() -> Unit) = ByteArrayOutputStream().apply(block).toByteArray()
internal fun RandomAccessFile.takeBytes(n: Int): ByteArray {
    require(n in 0..16777216 && n <= length() - filePointer) { "标签过大或文件截断" }
    return ByteArray(n).also(::readFully)
}
internal fun RandomAccessFile.transfer(n: Long, out: OutputStream?) {
    require(n in 0..(length() - filePointer))
    if (out == null) return seek(filePointer + n)
    val buf = ByteArray(65536)
    var left = n
    while (left > 0) {
        val count = minOf(left, buf.size.toLong()).toInt()
        readFully(buf, 0, count)
        out.write(buf, 0, count)
        left -= count
    }
}

object AudioTagWriter {
    fun read(file: File): AudioTags = process(file, null, AudioTags())

    // 输出只能是新建的暂存文件，原文件由存储层在复读通过后提交。
    fun prepare(source: File, target: File, change: AudioTags, cue: Boolean = false): AudioTags {
        require(!cue) { "CUE 虚拟分轨不能改写整轨，请导出独立 .lrc" }
        require(source.canonicalFile != target.canonicalFile && target.length() == 0L)
        change.coverBytes?.takeIf { it.isNotEmpty() }?.let {
            require(it.size <= 2 * 1024 * 1024 && when (change.coverMime) {
                "image/png" -> it.size >= 24 && it.str(0, 8) == "\u0089PNG\r\n\u001a\n"
                "image/jpeg" -> it.size >= 4 && it.num(0, 2) == 0xffd8 && it.num(it.size - 2, 2) == 0xffd9
                else -> false
            }) { "封面需为 2 MB 内的 JPEG 或 PNG" }
        }
        require(change.fields().all { it == null || ('\u0000' !in it && it.toByteArray().size <= 1048576) })
        change.gains().forEachIndexed { i, v ->
            if (!v.isNullOrEmpty()) {
                val gain = gainKeys[i].endsWith("gain")
                val pattern = if (gain) Regex("""[+-]?(?:\d+\.?\d*|\.\d+) *dB""", RegexOption.IGNORE_CASE)
                    else Regex("""(?:\d+\.?\d*|\.\d+)""")
                require(v.length <= 64 && pattern.matches(v) && (gain || v.toDouble() > 0)) { "ReplayGain 格式无效" }
            }
        }
        val old = target.outputStream().buffered().use { process(source, it, change) }
        val check = read(target)
        change.fields().forEachIndexed { i, value ->
            require((value ?: old.fields()[i]).orEmpty() == check.fields()[i].orEmpty()) { "写后标签校验失败" }
        }
        change.gains().forEachIndexed { i, v ->
            require((v ?: old.gains()[i]).orEmpty() == check.gains()[i].orEmpty()) { "写后 ReplayGain 校验失败" }
        }
        val cover = change.coverBytes ?: old.coverBytes
        require(cover?.takeIf { it.isNotEmpty() }.contentEquals(check.coverBytes)) { "写后封面校验失败" }
        return check
    }

    private fun process(file: File, out: OutputStream?, change: AudioTags) =
        RandomAccessFile(file, "r").use { f ->
            val magic = f.takeBytes(8)
            f.seek(0)
            val editor = TagEditor(change)
            when {
                magic.str(0, 4) == "fLaC" -> editor.flac(f, out)
                magic.str(0, 4) == "OggS" -> editor.ogg(f, out)
                magic.str(0, 4) == "RIFF" -> editor.wave(f, out)
                magic.str(4) in listOf("ftyp", "moov", "free") -> editor.mp4(f, out)
                else -> editor.mp3(f, out)
            }
            editor.tags()
        }
}

internal class TagEditor(val change: AudioTags) {
    val edits = change.fields()
    val values = arrayOfNulls<String>(6)
    val gainEdits = change.gains()
    private val gains = arrayOfNulls<String>(gainKeys.size)
    fun replaceGain(key: String, value: String): Boolean {
        val index = gainKeys.indexOf(key.lowercase())
        if (index < 0) return false
        if (gains[index] == null) gains[index] = value
        return gainEdits[index] != null
    }

    var image: ByteArray? = null
    var mime: String? = null
    fun tags() = AudioTags(values[0], values[1], values[2], values[3], values[4], values[5], image, mime,
        gains[0], gains[1], gains[2], gains[3])

    private fun picture(bytes: ByteArray): Boolean {
        if (bytes.num(0) != 3) return false
        val m = bytes.num(4)
        val start = 32 + m + bytes.num(8 + m)
        require(bytes.num(start - 4) == bytes.size - start)
        mime = bytes.str(8, m)
        image = bytes.copyOfRange(start, bytes.size)
        return true
    }

    private fun newPicture(): ByteArray? {
        val cover = change.coverBytes?.takeIf { it.isNotEmpty() } ?: return null
        val type = checkNotNull(change.coverMime).raw()
        return 3.bytes() + type.size.bytes() + type + ByteArray(20) + cover.size.bytes() + cover
    }

    fun comments(data: ByteArray, ogg: Boolean): ByteArray = binary {
        var p = 0
        fun number(): Int = data.num(p, le = true).also { p += 4 }
        fun blob(): ByteArray {
            val len = number()
            require(len in 0..(data.size - p))
            return data.copyOfRange(p, p + len).also { p += len }
        }
        fun put(b: ByteArray) {
            write(b.size.bytes(le = true))
            write(b)
        }
        put(blob())
        val names = listOf("TITLE", "ARTIST", "ALBUM", "DATE", "TRACKNUMBER", "LYRICS")
        val entries = mutableListOf<ByteArray>()
        repeat(number().also { require(it in 0..100000) }) {
            val raw = blob()
            val line = raw.decodeToString()
            val key = line.substringBefore('=').uppercase()
            val value = line.substringAfter('=', "")
            val i = names.indexOf(key)
            if (i >= 0) {
                if (values[i] == null) values[i] = value
                if (edits[i] != null) return@repeat
            }
            if (replaceGain(key, value)) return@repeat
            if (ogg && key == "METADATA_BLOCK_PICTURE" && picture(Base64.getDecoder().decode(value)) &&
                change.coverBytes != null) return@repeat
            entries.add(raw)
        }
        edits.forEachIndexed { i, v -> if (!v.isNullOrEmpty()) entries.add("${names[i]}=$v".toByteArray()) }
        gainEdits.forEachIndexed { i, v ->
            if (!v.isNullOrEmpty()) entries.add(("${gainKeys[i].uppercase()}=$v").raw())
        }
        if (ogg) newPicture()?.let {
            entries.add(("METADATA_BLOCK_PICTURE=" + Base64.getEncoder().encodeToString(it)).raw())
        }
        write(entries.size.bytes(le = true))
        entries.forEach { put(it) }
        write(data, p, data.size - p)
    }

    fun flac(f: RandomAccessFile, out: OutputStream?) {
        f.seek(4)
        out?.write("fLaC".raw())
        var count = 0
        var found = false
        fun block(type: Int, b: ByteArray, last: Boolean = false) {
            require(b.size < 16777216)
            out?.write(type or if (last) 128 else 0)
            out?.write(b.size.bytes(3))
            out?.write(b)
        }
        do {
            val h = f.readUnsignedByte()
            val type = h and 127
            val b = f.takeBytes(f.takeBytes(3).num(0, 3))
            require(++count <= 4096 && type != 127 && if (count == 1) type == 0 && b.size == 34 else type != 0)
            when (type) {
                4 -> {
                    require(!found)
                    found = true
                    block(4, comments(b, false))
                }
                6 -> if (!picture(b) || change.coverBytes == null) block(type, b)
                1 -> Unit
                else -> block(type, b)
            }
        } while (h < 128)
        if (!found) block(4, comments(ByteArray(8), false))
        newPicture()?.let { block(6, it) }
        block(1, ByteArray(0), true)
        require(f.readUnsignedShort() and 0xfffe == 0xfff8)
        f.seek(f.filePointer - 2)
        f.transfer(f.length() - f.filePointer, out)
    }
}
