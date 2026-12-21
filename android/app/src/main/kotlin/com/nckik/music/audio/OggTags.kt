package com.nckik.music.audio

import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.io.RandomAccessFile

private val crcTable = IntArray(256) { index ->
    var v = index shl 24
    repeat(8) { v = (v shl 1) xor if (v < 0) 0x04c11db7 else 0 }
    v
}

private fun ByteArray.crc(): Int {
    var crc = 0
    forEachIndexed { i, b ->
        val octet = if (i in 22..25) 0 else b.toInt() and 255
        crc = (crc shl 8) xor crcTable[(crc ushr 24) xor octet]
    }
    return crc
}

internal fun TagEditor.ogg(f: RandomAccessFile, out: OutputStream?) {
    var serial = 0
    var input = 0
    var output = 0
    var opus = false
    var pending = true
    var continued = false
    var ended = false
    var audio = false
    val packet = ByteArrayOutputStream()
    while (f.filePointer < f.length()) {
        val header = f.takeBytes(27)
        val flags = header.num(5, 1)
        require(!ended && header.str(0, 4) == "OggS" && header[4].toInt() == 0)
        if (input == 0) serial = header.num(14)
        require(header.num(14) == serial && header.num(18, le = true) == input++) { "不支持交错或损坏的 Ogg 流" }
        val lace = f.takeBytes(header.num(26, 1))
        val body = f.takeBytes(lace.sumOf { it.toInt() and 255 })
        require((header + lace + body).crc() == header.num(22, le = true)) { "Ogg 校验失败" }
        require((flags and 1 != 0) == continued && lace.isNotEmpty())
        continued = lace.last().toInt() == -1
        ended = flags and 4 != 0
        fun page(bits: Int, table: ByteArray, bytes: ByteArray, granule: ByteArray = header.copyOfRange(6, 14)) {
            if (out == null) return
            val data = header + table + bytes
            data[5] = bits.toByte()
            granule.copyInto(data, 6)
            (output++).bytes(le = true).copyInto(data, 18)
            data[26] = table.size.toByte()
            data.crc().bytes(le = true).copyInto(data, 22)
            out.write(data)
        }
        if (input == 1) {
            require(flags == 2 && !continued && lace.dropLast(1).all { it.toInt() == -1 })
            opus = body.str(0, 8) == "OpusHead"
            require(if (opus) body.size >= 19 else body.size >= 30 && body.str(0, 7) == "\u0001vorbis")
            page(flags, lace, body)
        } else if (pending) {
            val last = lace.indexOfFirst { it.toInt() != -1 }
            val n = if (last < 0) body.size else last * 255 + (lace[last].toInt() and 255)
            require(packet.size() + n <= 8388608)
            packet.write(body, 0, n)
            if (last < 0) continue
            val raw = packet.toByteArray()
            val prefix = if (opus) "OpusTags" else "\u0003vorbis"
            require(raw.str(0, prefix.length) == prefix && (opus || raw.last().toInt() == 1))
            val updated = prefix.raw() + comments(raw.copyOfRange(prefix.length, raw.size), true)
            // 255 的整数倍仍需一个零长度段结束包。未结束的页使用未知采样位置。
            val segments = updated.size / 255 + 1
            var i = 0
            while (i < segments) {
                val count = minOf(255, segments - i)
                val limit = minOf(updated.size, (i + count) * 255)
                val table = ByteArray(count) { minOf(255, updated.size - (i + it) * 255).toByte() }
                page(if (i == 0) 0 else 1, table, updated.copyOfRange(i * 255, limit),
                    ByteArray(8) { if (i + count == segments) 0 else -1 })
                i += count
            }
            if (last < lace.lastIndex) {
                page(flags and 1.inv(), lace.copyOfRange(last + 1, lace.size), body.copyOfRange(n, body.size))
                audio = ended && body.size > n
            }
            pending = false
        } else {
            audio = audio || body.isNotEmpty()
            page(flags, lace, body)
        }
    }
    require(!pending && ended && !continued && audio)
}

// 流式扫描仅拼接第二个包，沿用写入器的页校验，避免读入音频载荷。
internal fun readOggComment(input: java.io.DataInputStream, limit: Int): ByteArray? {
    val packet = ByteArrayOutputStream()
    var serial = 0
    var prefix = ""
    repeat(256) { index ->
        val header = "OggS".raw() + ByteArray(23).also(input::readFully)
        if (header[4].toInt() != 0 || header.num(18, le = true) != index) return null
        if (index == 0) serial = header.num(14)
        if (header.num(14) != serial) return null
        val lace = ByteArray(header.num(26, 1)).also(input::readFully)
        val body = ByteArray(lace.sumOf { it.toInt() and 255 }).also(input::readFully)
        if ((header + lace + body).crc() != header.num(22, le = true)) return null
        if (index == 0) {
            if (body.size < 8) return null
            prefix = when {
                body.str(0, 8) == "OpusHead" -> "OpusTags"
                body.str(0, 7) == "\u0001vorbis" -> "\u0003vorbis"
                else -> return null
            }
        } else {
            val last = lace.indexOfFirst { it.toInt() != -1 }
            val n = if (last < 0) body.size else last * 255 + (lace[last].toInt() and 255)
            if (packet.size() + n > limit) return null
            packet.write(body, 0, n)
            if (last >= 0) {
                val raw = packet.toByteArray()
                if (raw.size < prefix.length || raw.str(0, prefix.length) != prefix) return null
                return raw.copyOfRange(prefix.length, raw.size)
            }
        }
        if (input.readInt() != 0x4f676753) return null
    }
    return null
}
