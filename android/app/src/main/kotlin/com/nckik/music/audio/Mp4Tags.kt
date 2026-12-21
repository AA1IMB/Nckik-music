package com.nckik.music.audio

import java.io.OutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer

private fun atom(name: String, data: ByteArray) = (8 + data.size).bytes() + name.raw() + data

private fun ByteArray.children(start: Int = 0, visit: (String, ByteArray) -> Unit) {
    var pos = start
    while (pos < size) {
        val len = num(pos)
        require(len in 8..(size - pos))
        visit(str(pos + 4, 4), copyOfRange(pos + 8, pos + len))
        pos += len
    }
}

// 扫描曲库只进入元数据路径，跳过视频、音轨和偏移表。
internal fun readMoovTags(moov: ByteArray): AudioTags {
    val editor = TagEditor(AudioTags())
    moov.children { name, udta ->
        if (name == "udta") udta.children { type, meta ->
            if (type == "meta") meta.children(4) { key, data ->
                if (key == "ilst") editor.ilst(data)
            }
        }
    }
    return editor.tags()
}

private fun TagEditor.ilst(body: ByteArray) = binary {
    val keys = listOf("©nam", "©ART", "©alb", "©day", "trkn", "©lyr", "covr")
    val changes = edits + change.coverBytes
    var total = 0
    body.children { name, item ->
        if (name == "----") {
            var domain = ""
            var key = ""
            var value = ""
            item.children { part, data ->
                when (part) {
                    "mean" -> domain = data.str(4)
                    "name" -> key = data.str(4)
                    "data" -> if (data.size >= 8) value = data.decodeToString(8)
                }
            }
            if (domain == "com.apple.iTunes" && replaceGain(key, value)) return@children
        }
        val index = keys.indexOf(name)
        if (index >= 0) item.children { key, data ->
            if (key == "data") when (index) {
                4 -> {
                    values[4] = data.num(10, 2).toString()
                    if (data.size >= 14) total = data.num(12, 2)
                }
                6 -> {
                    mime = if (data.num(0) == 14) "image/png" else "image/jpeg"
                    image = data.copyOfRange(8, data.size)
                }
                else -> values[index] = String(data, 8, data.size - 8,
                    if (data.num(0) == 2) Charsets.UTF_16BE else Charsets.UTF_8)
            }
        }
        if (index < 0 || changes[index] == null) write(atom(name, item))
    }
    fun put(i: Int, type: Int, bytes: ByteArray) {
        write(atom(keys[i], atom("data", type.bytes() + ByteArray(4) + bytes)))
    }
    edits.forEachIndexed { i, v ->
        if (!v.isNullOrEmpty()) {
            if (i == 4) {
                val n = v.toInt()
                require(n in 1..65535)
                put(i, 0, ByteArray(2) + n.bytes(2) + total.bytes(2) + ByteArray(2))
            } else put(i, 1, v.toByteArray())
        }
    }
    gainEdits.forEachIndexed { i, v ->
        if (!v.isNullOrEmpty()) write(atom("----",
            atom("mean", ByteArray(4) + "com.apple.iTunes".raw()) +
            atom("name", ByteArray(4) + gainKeys[i].raw()) +
            atom("data", 1.bytes() + ByteArray(4) + v.toByteArray())))
    }
    change.coverBytes?.takeIf { it.isNotEmpty() }?.let { put(6, if (change.coverMime == "image/png") 14 else 13, it) }
}

private val path = listOf("udta", "meta", "ilst")
private fun TagEditor.metadata(body: ByteArray, depth: Int = 0): ByteArray = binary {
    val target = path[depth]
    var seen = false
    fun replace(b: ByteArray) {
        require(!seen)
        seen = true
        write(atom(target, if (depth == 2) ilst(b) else metadata(b, depth + 1)))
    }
    if (depth == 2) {
        write(ByteArray(4))
        if (body.isEmpty()) write(atom("hdlr", ByteArray(8) + "mdirappl".raw() + ByteArray(9)))
    }
    body.children(if (depth == 2) 4 else 0) { name, b ->
        if (name == target) replace(b) else write(atom(name, b))
    }
    if (!seen) replace(ByteArray(0))
}

// 只调整旧 moov 之后的媒体块。拒绝偏移溢出和分片文件。
private fun offsets(body: ByteArray, end: Long, delta: Long, ranges: List<LongRange>, depth: Int = 0): ByteArray = binary {
    body.children { name, b ->
        val next = when (name) {
            "trak", "mdia", "minf", "stbl" -> {
                require(depth < 5)
                offsets(b, end, delta, ranges, depth + 1)
            }
            "stco", "co64" -> {
                val width = if (name == "stco") 4 else 8
                val buf = ByteBuffer.wrap(b)
                val count = buf.getInt(4)
                require(count >= 0 && b.size - 8L == count.toLong() * width)
                repeat(count) {
                    val p = 8 + it * width
                    val old = if (width == 4) buf.getInt(p).toUInt().toLong() else buf.getLong(p)
                    require(ranges.any { old in it })
                    val updated = if (old >= end) old + delta else old
                    if (width == 4) {
                        require(updated in 0..0xffffffffL)
                        buf.putInt(p, updated.toInt())
                    } else buf.putLong(p, updated)
                }
                b
            }
            "mvex" -> error("暂不支持分片 MP4")
            else -> b
        }
        write(atom(name, next))
    }
}

internal fun TagEditor.mp4(f: RandomAccessFile, out: OutputStream?) {
    var start = -1L
    var end = -1L
    val ranges = mutableListOf<LongRange>()
    var moov = ByteArray(0)
    while (f.filePointer < f.length()) {
        val pos = f.filePointer
        val size = f.readInt().toUInt().toLong()
        val name = f.takeBytes(4).str()
        val length = when (size) {
            0L -> f.length() - pos
            1L -> f.readLong()
            else -> size
        }
        require(length in (f.filePointer - pos)..(f.length() - pos))
        when (name) {
            "moov" -> {
                require(start == -1L && length <= 16777216)
                start = pos
                end = pos + length
                moov = metadata(f.takeBytes((end - f.filePointer).toInt()))
            }
            "mdat" -> if (pos + length > f.filePointer) ranges.add(f.filePointer until pos + length)
            "moof", "sidx" -> error("暂不支持分片 MP4")
        }
        f.seek(pos + length)
    }
    require(start >= 0 && ranges.isNotEmpty())
    val fixed = offsets(moov, end, moov.size + 8L - (end - start), ranges)
    if (out != null) {
        f.seek(0)
        f.transfer(start, out)
        out.write(atom("moov", fixed))
        f.seek(end)
        f.transfer(f.length() - end, out)
    }
}
