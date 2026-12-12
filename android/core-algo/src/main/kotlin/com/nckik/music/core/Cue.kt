package com.nckik.music.core

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import kotlinx.serialization.Serializable

object Cue {
    @Serializable
    data class TrackPath(val cuePath: String, val trackNo: Long)

    @Serializable
    data class ReplayGainTags(
        val trackGainDb: Double? = null,
        val trackPeak: Double? = null,
        val albumGainDb: Double? = null,
        val albumPeak: Double? = null,
    )

    @Serializable
    data class Track(
        val file: String,
        val trackNo: Long,
        val title: String,
        val artist: String,
        val album: String,
        val date: String,
        val genre: String,
        val startSec: Double,
        val pregapSec: Double?,
        val endSec: Double?,
        val duration: Double,
        val rg: ReplayGainTags?,
    )

    @Serializable
    data class Sheet(
        val album: String,
        val artist: String,
        val date: String,
        val genre: String,
        val files: List<String>,
        val tracks: List<Track>,
    )

    @Serializable
    data class Options(val fileDurationSec: Double? = null, val fileDurations: Map<String, Double> = emptyMap())

    private data class ParsedTrack(
        val trackNo: Long,
        var title: String = "",
        var artist: String = "",
        var index00: Double? = null,
        var index01: Double? = null,
        var trackGainDb: Double? = null,
        var trackPeak: Double? = null,
    ) {
        val startSec: Double get() = index01 ?: index00 ?: 0.0
    }

    private data class FileGroup(val file: String, val tracks: MutableList<ParsedTrack> = mutableListOf())

    private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
    private const val SPACE = """[\s\p{Z}\uFEFF]"""
    private val edgeSpace = Regex("^$SPACE+|$SPACE+$")
    private val newLine = Regex("""\r\n|[\r\n]""")
    private val cueTime = Regex("""(\d{2,}):([0-5]\d):([0-7]\d)""")
    private val virtualPath = Regex("""([^\r\n\u2028\u2029]*\.cue)#t(\d{2,})""", RegexOption.IGNORE_CASE)
    private val command = Regex("""([^\s\p{Z}\uFEFF]+)$SPACE+([^\r\n\u2028\u2029]+)""")
    private val fileCommand = Regex("""("[^"]+"|[^"\x00]+?)$SPACE+[^\s\p{Z}\uFEFF]+""")
    private val trackCommand = Regex("""(\d+)$SPACE+AUDIO""", RegexOption.IGNORE_CASE)
    private val indexCommand = Regex("""(00|01)$SPACE+([^\s\p{Z}\uFEFF]+)""")
    private val rgNumber = Regex(
        """([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$SPACE*(dB)?""",
        RegexOption.IGNORE_CASE,
    )

    fun parseCueTime(text: String?): Double? {
        val match = cueTime.matchEntire(text?.replace(edgeSpace, "") ?: return null) ?: return null
        val (minutes, seconds, frames) = match.destructured
        val wholeSeconds = minutes.toDouble() * 60 + seconds.toDouble()
        val frame = frames.toInt()
        if (frame >= 75 || wholeSeconds * 75 + frame > MAX_SAFE_INTEGER.toDouble()) return null
        return wholeSeconds + frame / 75.0
    }

    fun cueTrackPath(cueFilePath: String?, trackNo: Number): String? {
        if (cueFilePath == null || hasInvalidPathChar(cueFilePath) || !cueFilePath.endsWith(".cue", ignoreCase = true)) {
            return null
        }
        val number = validTrackNo(trackNo.toDouble()) ?: return null
        return cueFilePath + "#t" + paddedTrackNo(number)
    }

    fun parseCueTrackPath(path: String?): TrackPath? {
        if (path == null || hasInvalidPathChar(path)) return null
        val match = virtualPath.matchEntire(path) ?: return null
        val (file, digits) = match.destructured
        val number = validTrackNo(digits.toDouble()) ?: return null
        return if (digits == paddedTrackNo(number)) TrackPath(file, number) else null
    }

    fun isCueTrackPath(path: String?): Boolean = parseCueTrackPath(path) != null

    /** 优先识别 BOM，再尝试严格 UTF-8，最后使用 GB18030。 */
    fun decodeCueBuffer(bytes: ByteArray): String {
        val first = bytes.getOrNull(0)?.toInt()?.and(0xff)
        val second = bytes.getOrNull(1)?.toInt()?.and(0xff)
        val third = bytes.getOrNull(2)?.toInt()?.and(0xff)
        return when {
            first == 0xef && second == 0xbb && third == 0xbf -> String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
            first == 0xff && second == 0xfe -> String(bytes, 2, bytes.size - 2, Charsets.UTF_16LE)
            first == 0xfe && second == 0xff -> String(bytes, 2, bytes.size - 2, Charsets.UTF_16BE)
            else -> try {
                Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
            } catch (_: CharacterCodingException) {
                String(bytes, Charset.forName("GB18030"))
            }
        }
    }

    fun parseCueSheet(text: String?, options: Options? = null): Sheet {
        var album = ""
        var artist = ""
        var date = ""
        var genre = ""
        var albumGainDb: Double? = null
        var albumPeak: Double? = null
        val groups = mutableListOf<FileGroup>()
        val usedTrackNos = hashSetOf<Long>()
        var group: FileGroup? = null
        var track: ParsedTrack? = null
        var seenTrack = false

        for (line in text.orEmpty().split(newLine)) {
            val match = command.matchEntire(line.replace(edgeSpace, "")) ?: continue
            val (key, value) = match.destructured
            when (key.uppercase()) {
                "FILE" -> {
                    val file = fileCommand.matchEntire(value)?.groupValues?.get(1)
                    group = if (file != null && '\u0000' !in value) {
                        FileGroup(unquote(file.replace(edgeSpace, ""))).also { groups.add(it) }
                    } else null
                    track = null
                }
                "TRACK" -> {
                    val number = trackCommand.matchEntire(value)?.groupValues?.get(1)?.toDouble()?.let(::validTrackNo)
                    track = if (group != null && number != null && usedTrackNos.add(number)) {
                        ParsedTrack(number).also { group.tracks.add(it) }
                    } else null
                    seenTrack = true
                }
                "TITLE" -> if (track != null) track.title = unquote(value) else if (!seenTrack) album = unquote(value)
                "PERFORMER" -> if (track != null) track.artist = unquote(value) else if (!seenTrack) artist = unquote(value)
                "INDEX" -> if (track != null) {
                    val index = indexCommand.matchEntire(value) ?: continue
                    val (type, time) = index.destructured
                    val seconds = parseCueTime(time) ?: continue
                    if (type == "00") track.index00 = seconds else track.index01 = seconds
                }
                "REM" -> {
                    val rem = command.matchEntire(value) ?: continue
                    val (tag, raw) = rem.destructured
                    val field = tag.uppercase()
                    val content = unquote(raw)
                    when (field) {
                        "DATE" -> if (!seenTrack) date = content
                        "GENRE" -> if (!seenTrack) genre = content
                        "REPLAYGAIN_ALBUM_GAIN" -> if (!seenTrack) readGain(content, peak = false)?.let { albumGainDb = it }
                        "REPLAYGAIN_ALBUM_PEAK" -> if (!seenTrack) readGain(content, peak = true)?.let { albumPeak = it }
                        "REPLAYGAIN_TRACK_GAIN" -> if (track != null) readGain(content, peak = false)?.let { track.trackGainDb = it }
                        "REPLAYGAIN_TRACK_PEAK" -> if (track != null) readGain(content, peak = true)?.let { track.trackPeak = it }
                    }
                }
            }
        }

        val tracks = groups.flatMap { (file, entries) ->
            val fileEnd = options?.fileDurations?.get(file)?.takeIf(::validDuration)
                ?: options?.fileDurationSec?.takeIf(::validDuration)
            entries.mapIndexed { index, entry ->
                val start = entry.startSec
                val end = entries.getOrNull(index + 1)?.startSec ?: fileEnd
                val rg = if (entry.trackGainDb != null || entry.trackPeak != null || albumGainDb != null || albumPeak != null) {
                    ReplayGainTags(entry.trackGainDb, entry.trackPeak, albumGainDb, albumPeak)
                } else null
                Track(
                    file, entry.trackNo, entry.title, entry.artist.ifEmpty { artist }, album, date, genre, start,
                    entry.index00?.takeIf { it < start }, end, end?.let { maxOf(0.0, it - start) } ?: 0.0, rg,
                )
            }
        }
        return Sheet(album, artist, date, genre, groups.map { it.file }, tracks)
    }

    private fun readGain(text: String, peak: Boolean): Double? {
        val match = rgNumber.matchEntire(text.replace(edgeSpace, "")) ?: return null
        val number = match.groupValues[1].toDouble()
        return number.takeIf { it.isFinite() && (!peak || (it > 0 && match.groupValues[2].isEmpty())) }
    }

    private fun unquote(value: String): String =
        if (value.startsWith('"') && value.endsWith('"')) value.drop(1).dropLast(1) else value

    private fun validTrackNo(value: Double): Long? =
        if (value > 0 && value <= MAX_SAFE_INTEGER.toDouble() && value == value.toLong().toDouble()) value.toLong()
        else null

    private fun paddedTrackNo(trackNo: Long): String = trackNo.toString().padStart(2, '0')

    private fun hasInvalidPathChar(path: String): Boolean = path.any { it == '\u0000' || it == '\r' || it == '\n' }

    private fun validDuration(seconds: Double): Boolean = seconds.isFinite() && seconds > 0
}
