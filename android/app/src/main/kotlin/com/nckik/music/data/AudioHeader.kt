package com.nckik.music.data

import com.nckik.music.audio.num
import com.nckik.music.audio.str

internal data class AudioHeader(val codec: String, val rate: Int, val bits: Int = 0)

// 仅读取有界前缀。封面过大或 moov 在尾部时由系统解封装器补齐。
internal fun audioHeader(b: ByteArray): AudioHeader? {
    if (b.size < 12) return null
    when (b.str(0, 4)) {
        "fLaC" -> if (b.size >= 42 && b.num(4, 1) and 127 == 0) {
            return AudioHeader("flac", b.num(18, 3) ushr 4, (b.num(20, 2) ushr 4 and 31) + 1)
        }
        "RIFF" -> {
            var p = 12
            while (p + 24 <= b.size) {
                val n = b.num(p + 4, le = true)
                if (n !in 1..(b.size - p - 8)) break
                if (b.str(p, 4) == "fmt " && n >= 16) {
                    val format = b.num(p + 8, 2, true)
                    val valid = if (format == 65534 && n >= 40) b.num(p + 26, 2, true) else 0
                    return AudioHeader(if (format in listOf(1, 3, 65534)) "pcm" else "wave-$format",
                        b.num(p + 12, le = true), valid.takeIf { it > 0 } ?: b.num(p + 22, 2, true))
                }
                p += 8 + n + n % 2
            }
        }
        "OggS" -> if (b.size >= 28) {
            val p = 27 + b.num(26, 1)
            if (p + 16 <= b.size) {
                if (b.str(p, 8) == "OpusHead") return AudioHeader("opus", 48000)
                if (b.str(p, 7) == "\u0001vorbis") return AudioHeader("vorbis", b.num(p + 12, le = true))
            }
        }
    }
    if (b.str(4, 4) == "ftyp") {
        val p = b.str().indexOf("stsd") + 16
        if (p >= 16 && p + 32 <= b.size) {
            val codec = b.str(p, 4)
            if (codec == "mp4a") return AudioHeader("aac", b.num(p + 28, 2))
            if (codec == "alac") {
                val config = b.str().indexOf("alac", p + 4)
                if (config > 0 && config + 32 <= b.size) return AudioHeader("alac", b.num(config + 28), b.num(config + 13, 1))
            }
        }
        return null
    }
    val p = if (b.str(0, 3) == "ID3") 10 + (6..9).fold(0) { a, i -> a * 128 + (b[i].toInt() and 127) } else 0
    if (p + 4 <= b.size && b.num(p, 2) and 0xffe6 == 0xffe2) {
        val v = b.num(p + 1, 1) ushr 3 and 3
        val r = b.num(p + 2, 1) ushr 2 and 3
        if (v != 1 && r != 3) return AudioHeader("mp3", listOf(44100, 48000, 32000)[r] / if (v == 3) 1 else if (v == 2) 2 else 4)
    }
    return null
}
