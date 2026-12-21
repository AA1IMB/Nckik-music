package com.nckik.music.audio

import com.nckik.music.core.LibraryIndex
import java.io.File
import java.util.Base64
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AudioTagWriterTest {
    @get:Rule val dir = TemporaryFolder()
    private val cover = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
    private val edit = AudioTags("晴天", "周杰伦", "叶惠美", "2003", "3", "[00:02.00]故事", cover, "image/png")

    private fun sample(ext: String) = File("src/test/resources/tags/sample.$ext")

    private fun audio(b: ByteArray, ext: String): ByteArray {
        val raw = b.str()
        return when (ext) {
            "mp3" -> b.copyOfRange(10 + (6..9).fold(0) { a, i -> a * 128 + b[i] }, b.size)
            "m4a" -> {
                val data = raw.indexOf("mdat") + 4
                assertEquals(data, b.num(raw.indexOf("stco") + 12))
                b.copyOfRange(data, data + b.num(data - 8) - 8)
            }
            "wav" -> {
                val data = raw.indexOf("data") + 8
                b.copyOfRange(data, data + b.num(data - 4, le = true))
            }
            "flac" -> {
                var p = 4
                do {
                    val last = b[p] < 0
                    p += 4 + b.num(p + 1, 3)
                } while (!last)
                b.copyOfRange(p, b.size)
            }
            else -> {
                // 跳过识别包和评论包，比对其后全部包，允许重分页。
                binary {
                    var page = 0
                    var packet = 0
                    while (page < b.size) {
                        val count = b.num(page + 26, 1)
                        var pos = page + 27 + count
                        repeat(count) {
                            val n = b.num(page + 27 + it, 1)
                            if (packet >= 2) write(b, pos, n)
                            pos += n
                            if (n < 255) packet++
                        }
                        page = pos
                    }
                }
            }
        }
    }

    private fun roundTrip(ext: String) {
        val source = sample(ext)
        val output = dir.newFile()
        val original = source.readBytes()
        assertEquals("old", AudioTagWriter.read(source).title)
        val result = AudioTagWriter.prepare(source, output, edit)
        assertEquals(edit.fields(), result.fields())
        assertArrayEquals(cover, result.coverBytes)
        assertEquals(edit.coverMime, result.coverMime)
        val second = dir.newFile()
        val partial = AudioTagWriter.prepare(output, second, AudioTags(year = "2026", coverBytes = byteArrayOf()))
        assertNull(partial.coverBytes)
        assertEquals(edit.copy(year = "2026").fields(), partial.fields())
        for (file in listOf(output, second)) {
            val bytes = file.readBytes()
            assertTrue(bytes.str().replace("\u0000", "").contains("KEEP_ME"))
            if ("REPLAYGAIN_TRACK_GAIN" in original.str()) assertTrue("REPLAYGAIN_TRACK_GAIN" in bytes.str().replace("\u0000", ""))
            assertArrayEquals(audio(original, ext), audio(bytes, ext))
        }
        val gain = AudioTags(replaygainTrackGain = "-6.42 dB", replaygainTrackPeak = "0.984123",
            replaygainAlbumGain = "+1.23 dB", replaygainAlbumPeak = "1.102345")
        val clear = AudioTags(replaygainTrackGain = "", replaygainTrackPeak = "",
            replaygainAlbumGain = "", replaygainAlbumPeak = "")
        var file = output
        for (patch in listOf(gain, AudioTags(title = "新标题"), clear)) {
            val next = dir.newFile()
            AudioTagWriter.prepare(file, next, patch)
            val tags = AudioTagWriter.read(next)
            assertEquals(if (patch == clear) AudioTags().gains() else gain.gains(), tags.gains())
            assertEquals(if (patch == gain) edit.fields() else edit.copy(title = "新标题").fields(), tags.fields())
            val scanned = next.inputStream().use { com.nckik.music.data.AudioTagReader.read(it) }
            if (patch == clear) assertNull(scanned.replayGain) else {
                val rg = requireNotNull(scanned.replayGain)
                assertEquals(-6.42, rg.tg)
                assertEquals(0.984123, rg.tp)
                assertEquals(1.23, rg.ag)
                assertEquals(1.102345, rg.ap)
            }
            assertArrayEquals(cover, tags.coverBytes)
            assertTrue(next.readBytes().str().replace("\u0000", "").contains("KEEP_ME"))
            assertArrayEquals(audio(original, ext), audio(next.readBytes(), ext))
            file = next
        }
        assertTrue(runCatching { AudioTagWriter.prepare(file, dir.newFile(), AudioTags(replaygainTrackPeak = "-1")) }.isFailure)
        val bad = dir.newFile().apply { writeBytes(original.copyOf(16)) }
        assertTrue(runCatching { AudioTagWriter.prepare(bad, dir.newFile(), edit) }.isFailure)
    }
    @Test fun flac() = roundTrip("flac")
    @Test fun mp3() = roundTrip("mp3")
    @Test fun m4a() = roundTrip("m4a")
    @Test fun vorbis() = roundTrip("ogg")
    @Test fun opus() = roundTrip("opus")
    @Test fun wave() = roundTrip("wav")

    @Test fun mp3CompatibleReader() {
        val target = dir.newFile()
        AudioTagWriter.prepare(sample("mp3"), target, edit)
        val bytes = target.readBytes()
        assertEquals(3, bytes[3].toInt())
        assertTrue("REPLAYGAIN_TRACK_GAIN\u0000-3dB" in bytes.str())
        val tags = target.inputStream().use { com.nckik.music.data.AudioTagReader.read(it) }
        assertEquals(edit.lyrics, tags.lyrics)
        assertEquals(-3.0, tags.replayGain?.tg)
    }

    @Test fun longCommentWithContinuedPages() {
        for (ext in listOf("ogg", "opus")) {
            val target = dir.newFile()
            val lyrics = "歌词".repeat(31000)
            val tags = AudioTagWriter.prepare(sample(ext), target, edit.copy(lyrics = lyrics))
            assertEquals(lyrics, tags.lyrics)
            assertArrayEquals(audio(sample(ext).readBytes(), ext), audio(target.readBytes(), ext))
            val broken = target.readBytes()
            broken[1000] = (broken[1000].toInt() xor 1).toByte()
            target.writeBytes(broken)
            assertTrue(runCatching { AudioTagWriter.read(target) }.isFailure)
        }
    }

    @Test fun rejectsTruncatedPayloadAndOversizedCover() {
        val broken = dir.newFile()
        val bytes = sample("mp3").readBytes()
        broken.writeBytes(bytes.copyOf(bytes.size - 1))
        assertTrue(runCatching { AudioTagWriter.read(broken) }.isFailure)
        val large = edit.copy(coverBytes = cover + ByteArray(2097152))
        assertTrue(runCatching { AudioTagWriter.prepare(sample("wav"), dir.newFile(), large) }.isFailure)
    }

    @Test fun largeMp4OffsetsAndMoovAfterAudio() {
        val original = sample("m4a").readBytes()
        val raw = original.str()
        val table = raw.indexOf("stco")
        val oldOffset = original.num(table + 12)
        assertEquals(1, original.num(table + 8))
        val wide = original.copyOfRange(0, table + 12) + ByteArray(4) + original.copyOfRange(table + 12, original.size)
        "co64".raw().copyInto(wide, table)
        for (key in listOf("moov", "trak", "mdia", "minf", "stbl", "stco")) {
            val pos = raw.indexOf(key) - 4
            (original.num(pos) + 4).bytes().copyInto(wide, pos)
        }
        (oldOffset + 4).bytes().copyInto(wide, table + 16)
        val source = dir.newFile().apply { writeBytes(wide) }
        val output = dir.newFile()
        AudioTagWriter.prepare(source, output, edit)
        val data = output.readBytes()
        assertEquals(data.str().indexOf("mdat") + 4, data.num(data.str().indexOf("co64") + 16))

        val start = raw.indexOf("moov") - 4
        val length = original.num(start)
        (oldOffset - length).bytes().copyInto(original, table + 12)
        val tail = original.copyOfRange(0, start) + original.copyOfRange(start + length, original.size) +
            original.copyOfRange(start, start + length)
        source.writeBytes(tail)
        val second = dir.newFile()
        AudioTagWriter.prepare(source, second, edit)
        assertArrayEquals(audio(tail, "m4a"), audio(second.readBytes(), "m4a"))
    }

    @Test fun cueAndLyrics() {
        val target = dir.newFile()
        assertTrue(runCatching { AudioTagWriter.prepare(sample("wav"), target, edit, true) }.isFailure)
        assertEquals(0, target.length())
        val text = LibraryIndex.buildExportLrc("[00:02.00]原文", "[00:02.00]译文", -.5)
        assertTrue(text.contains("[00:01.50]") && text.contains("译文"))
    }
}
