package com.nckik.music.audio

import java.io.OutputStream
import java.io.RandomAccessFile

private fun ByteArray.sync(i: Int): Int {
    var size = 0
    repeat(4) {
        val b = this[i + it].toInt()
        require(b >= 0)
        size = size shl 7 or b
    }
    return size
}

private fun ByteArray.terminator(start: Int, encoding: Int): Int {
    val step = if (encoding in 1..2) 2 else 1
    var i = start
    while (i + step <= size) {
        if (num(i, step) == 0) return i + step
        i += step
    }
    error("ID3 描述符截断")
}

private fun TagEditor.id3(tag: ByteArray): ByteArray {
    val names = listOf("TIT2", "TPE1", "TALB", "TYER", "TRCK", "USLT")
    val frames = binary {
        fun frame(name: String, data: ByteArray, flags: Int = 0) {
            write(name.raw())
            write(data.size.bytes())
            write(flags.bytes(2))
            write(data)
        }
        if (tag.isNotEmpty()) {
            val version = tag.num(3, 1)
            require(tag.str(0, 3) == "ID3" && version in 3..4 && tag[5].toInt() == 0 &&
                tag.sync(6) + 10 == tag.size) { "不支持该 ID3 版本或扩展标志" }
            var p = 10
            while (p < tag.size && tag[p].toInt() != 0) {
                val name = tag.str(p, 4)
                val size = if (version == 4) tag.sync(p + 4) else tag.num(p + 4)
                val flags = tag.num(p + 8, 2)
                require(size in 1..(tag.size - p - 10) && flags and 255 == 0)
                p += 10
                val b = tag.copyOfRange(p, p + size)
                p += size
                val i = if (name == "TDRC") 3 else names.indexOf(name)
                val enc = b[0].toInt()
                if (i >= 0) {
                    val charset = listOf(Charsets.ISO_8859_1, Charsets.UTF_16, Charsets.UTF_16BE, Charsets.UTF_8)[enc]
                    val start = if (i == 5) b.terminator(4, enc) else 1
                    values[i] = String(b, start, size - start, charset).trimEnd('\u0000')
                    if (edits[i] != null) continue
                }
                if (name == "TXXX" && enc in 0..3) {
                    val charset = when (enc) {
                        0 -> Charsets.ISO_8859_1
                        1 -> if (size >= 3 && b.num(1, 2) == 0xfffe) Charsets.UTF_16LE else Charsets.UTF_16BE
                        2 -> Charsets.UTF_16BE
                        else -> Charsets.UTF_8
                    }
                    val text = String(b, 1, size - 1, charset).removePrefix("\uFEFF")
                    if (replaceGain(text.substringBefore('\u0000'), text.substringAfter('\u0000', "")
                            .removePrefix("\uFEFF").trimEnd('\u0000'))) continue
                }
                if (name == "APIC") {
                    val type = b.terminator(1, 0)
                    if (b[type].toInt() in listOf(0, 3)) {
                        mime = b.str(1, type - 2)
                        image = b.copyOfRange(b.terminator(type + 1, enc), size)
                        if (change.coverBytes != null) continue
                    }
                }
                val body = if (version == 4 && enc in 2..3 &&
                    (name.startsWith("T") || name in listOf("COMM", "USLT", "APIC", "WXXX"))) {
                    val start = when (name) {
                        "COMM", "USLT" -> 4
                        "APIC" -> b.terminator(1, 0) + 1
                        else -> 1
                    }
                    val end = if (name in listOf("APIC", "WXXX")) b.terminator(start, enc) else size
                    val text = String(b, start, end - start, if (enc == 3) Charsets.UTF_8 else Charsets.UTF_16BE)
                    // v2.3 的描述与正文是两个独立字符串，UTF-16 各自需要字节序标记。
                    val prefix = b.copyOfRange(1, start)
                    val suffix = b.copyOfRange(end, size)
                    if (text.all { it.code <= 255 }) byteArrayOf(0) + prefix + text.raw() + suffix
                    else {
                        val parts = if (name in listOf("TXXX", "COMM", "USLT")) text.split('\u0000', limit = 2) else listOf(text)
                        byteArrayOf(1) + prefix + binary {
                            parts.forEachIndexed { index, part ->
                                if (index > 0) write(ByteArray(2))
                                write(byteArrayOf(-2, -1))
                                write(part.toByteArray(Charsets.UTF_16BE))
                            }
                        } + suffix
                    }
                } else b
                frame(if (name == "TDRC") "TYER" else name, body, if (version == 4) flags shl 1 else flags)
            }
            require((p until tag.size).all { tag[it].toInt() == 0 })
        }
        edits.forEachIndexed { i, v ->
            if (!v.isNullOrEmpty()) {
                val prefix = if (i == 5) "\u0001eng\u0000\u0000" else "\u0001"
                frame(names[i], prefix.raw() + v.toByteArray(Charsets.UTF_16))
            }
        }
        gainEdits.forEachIndexed { i, v ->
            if (!v.isNullOrEmpty()) frame("TXXX", "\u0000${gainKeys[i]}\u0000$v".raw())
        }
        change.coverBytes?.takeIf { it.isNotEmpty() }?.let {
            frame("APIC", "\u0000${change.coverMime}\u0000\u0003\u0000".raw() + it)
        }
    }
    val size = ByteArray(4) { (frames.size ushr (21 - 7 * it) and 127).toByte() }
    return "ID3\u0003\u0000\u0000".raw() + size + frames
}

internal fun TagEditor.mp3(f: RandomAccessFile, out: OutputStream?) {
    val header = f.takeBytes(10)
    val tag = if (header.str(0, 3) == "ID3") header + f.takeBytes(header.sync(6)) else {
        f.seek(0)
        ByteArray(0)
    }
    val pos = f.filePointer
    // 根据版本和码率核对每个 MPEG Layer III 帧，允许尾部 ID3v1 和 APE 标签。
    val high = intArrayOf(0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)
    val low = intArrayOf(0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)
    var frames = 0
    while (f.filePointer < f.length()) {
        val start = f.filePointer
        val frame = f.readInt()
        if (frame ushr 8 == 0x544147 && f.length() - start == 128L) break
        if (frame == 0x41504554 && f.readInt() == 0x41474558 && f.length() - start >= 32) break
        val version = frame ushr 19 and 3
        val rate = frame ushr 10 and 3
        val index = frame ushr 12 and 15
        require(frame ushr 21 == 2047 && frame ushr 17 and 3 == 1 && version != 1 &&
            rate != 3 && index in 1..14) { "MPEG 音频帧损坏" }
        val frequency = when (rate) { 0 -> 44100; 1 -> 48000; else -> 32000 }
        val size = (if (version == 3) high[index] else low[index]) *
            (if (version == 0) 288000 else 144000) / frequency + (frame ushr 9 and 1)
        require(start + size <= f.length()) { "MPEG 音频帧截断" }
        frames++
        f.seek(start + size)
    }
    require(frames > 0)
    f.seek(pos)
    val next = id3(tag)
    out?.write(next)
    f.transfer(f.length() - pos, out)
}

private fun chunk(id: String, data: ByteArray) =
    id.raw() + data.size.bytes(le = true) + data + ByteArray(data.size % 2)

private fun TagEditor.info(b: ByteArray) = binary {
    write("INFO".raw())
    val names = listOf("INAM", "IART", "IPRD", "ICRD", "ITRK")
    var p = 4
    while (p < b.size) {
        val i = names.indexOf(b.str(p, 4))
        val size = b.num(p + 4, le = true)
        require(size in 0..(b.size - p - 8))
        if (i >= 0 && values[i] == null) values[i] = String(b, p + 8, size, Charsets.UTF_8).trimEnd('\u0000')
        val len = 8 + size + size % 2
        if (i < 0 || edits[i] == null) write(b, p, len)
        p += len
    }
    names.forEachIndexed { i, key ->
        edits[i]?.takeIf { it.isNotEmpty() }?.let { write(chunk(key, it.toByteArray() + 0.toByte())) }
    }
}

internal fun TagEditor.wave(f: RandomAccessFile, out: OutputStream?) {
    val header = f.takeBytes(12)
    require(header.str(8) == "WAVE" && header.num(4, le = true).toUInt().toLong() == f.length() - 8)
    var hasFmt = false
    var hasData = false
    var info: ByteArray? = null
    var id3: ByteArray? = null
    val keep = mutableListOf<Pair<Long, Long>>()
    while (f.filePointer < f.length()) {
        val start = f.filePointer
        val name = f.takeBytes(4).str()
        val size = Integer.reverseBytes(f.readInt()).toUInt().toLong()
        val full = 8 + size + size % 2
        require(start + full <= f.length() && keep.size < 100000)
        when {
            name.equals("id3 ", true) -> {
                require(id3 == null)
                id3 = id3(f.takeBytes(size.toInt()))
            }
            name == "LIST" && size >= 4 && f.takeBytes(4).str() == "INFO" -> {
                require(info == null)
                info = info("INFO".raw() + f.takeBytes(size.toInt() - 4))
            }
            else -> {
                if (name == "fmt " && size >= 16) hasFmt = true
                if (name == "data" && size > 0) hasData = true
                keep.add(start to full)
            }
        }
        f.seek(start + full)
    }
    require(hasFmt && hasData)
    if (out == null) return
    val tags = chunk("LIST", info ?: info("INFO".raw())) + chunk("id3 ", id3 ?: id3(ByteArray(0)))
    val length = 4 + keep.sumOf { it.second } + tags.size
    require(length <= 0xffffffffL)
    out.write("RIFF".raw() + length.toInt().bytes(le = true) + "WAVE".raw())
    for ((start, size) in keep) {
        f.seek(start)
        f.transfer(size, out)
    }
    out.write(tags)
}
