package com.nckik.music.core

import java.nio.charset.Charset
import java.time.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LeafGoldenFixturesTest {
    @Test
    fun solar() = verifyFixture("solar") { operation, args ->
        when (operation) {
            "sunTimes" -> goldenJson(Solar.sunTimes(args.number(0), args.number(1), args.instant(2), args.number(3)))
            "resolveAutoThemeMode" -> JsonPrimitive(Solar.resolveAutoThemeMode(args.number(0), args.number(1), args.instant(2), args.number(3)))
            "formatSunHour" -> JsonPrimitive(Solar.formatSunHour(args[0].jsonPrimitive.doubleOrNull))
            else -> unknown(operation)
        }
    }

    @Test
    fun palette() = verifyFixture("palette", afterCase = { path, operation, args, actual ->
        if (operation == "inkFor") {
            val dark = args[1].jsonPrimitive.boolean
            val ink = actual.jsonPrimitive.content
            assertTrue("$path 前景对比度", Palette.contrast(ink, Palette.FG.forMode(dark)) >= Palette.INK_MIN_FG)
            assertTrue("$path 背景对比度", Palette.contrast(ink, Palette.BG.forMode(dark)) >= Palette.INK_MIN_BG)
        }
    }) { operation, args ->
        when (operation) {
            "clamp" -> JsonPrimitive(Palette.clamp(args.number(0), args.number(1), args.number(2)))
            "hex2rgb" -> Palette.hex2rgb(args.string(0)!!).let { goldenJson(listOf(it.r, it.g, it.b)) }
            "rgb2hex" -> JsonPrimitive(Palette.rgb2hex(args.number(0), args.number(1), args.number(2)))
            "mixHex" -> JsonPrimitive(Palette.mixHex(args.string(0)!!, args.string(1)!!, args.number(2)))
            "rgb2hsl" -> Palette.rgb2hsl(args.number(0), args.number(1), args.number(2)).let { goldenJson(listOf(it.h, it.s, it.l)) }
            "hsl2rgb" -> Palette.hsl2rgb(args.number(0), args.number(1), args.number(2)).let { goldenJson(listOf(it.r, it.g, it.b)) }
            "relLum" -> JsonPrimitive(Palette.relLum(args.string(0)!!))
            "contrast" -> JsonPrimitive(Palette.contrast(args.string(0)!!, args.string(1)!!))
            "extractAccentFromRgba" -> {
                val rgba = args.read<IntArray?>(0)
                goldenJson(Palette.extractAccentFromRgba(rgba))
            }
            "inkFor" -> {
                val dark = args[1].jsonPrimitive.boolean
                JsonPrimitive(Palette.inkFor(
                    args.string(0)!!, dark, args.string(2) ?: Palette.BG.forMode(dark), args.string(3) ?: Palette.FG.forMode(dark),
                ))
            }
            else -> unknown(operation)
        }
    }

    @Test
    fun replayGain() = verifyFixture("replaygain") { operation, args ->
        when (operation) {
            "parseReplayGain" -> {
                val meta = args[0].jsonObject
                val common = meta["common"]?.jsonObject?.mapValues { unwrapTag(it.value) }.orEmpty()
                val native = meta["native"]?.jsonObject?.mapValues { (_, tags) ->
                    tags.jsonArray.map { tag ->
                        val item = tag.jsonObject
                        ReplayGain.NativeTag(item.getValue("id").jsonPrimitive.content, unwrapTag(item.getValue("value")))
                    }
                }.orEmpty()
                val tags = ReplayGain.parseReplayGain(ReplayGain.Metadata(common, native))
                if (tags == null) JsonNull else JsonObject(mapOf(
                    "tg" to JsonPrimitive(tags.tg), "tp" to JsonPrimitive(tags.tp),
                    "ag" to JsonPrimitive(tags.ag), "ap" to JsonPrimitive(tags.ap),
                ))
            }
            "computeRgGain" -> goldenJson(ReplayGain.computeRgGain(args.read(0), args.read(1), args.read(2)))
            else -> unknown(operation)
        }
    }

    @Test
    fun queue() = verifyFixture("queue") { operation, args ->
        when (operation) {
            "isTrialPlayback" -> JsonPrimitive(Queue.isTrialPlayback(args.read(0), args.read(1)))
            "trialInfo" -> goldenJson(Queue.trialInfo(args.read(0)))
            "computeStepIndex" -> JsonPrimitive(Queue.computeStepIndex(
                args.integer(0), args.integer(1), args.integer(2), args.string(3)!!,
                args.readOrNull<Queue.StepOptions>(4) ?: Queue.StepOptions(),
            ))
            "computeNextIndex", "computePrevIndex" -> {
                val length = args.integer(0)
                val from = args.integer(1)
                val mode = args.string(2)!!
                val options = args.readOrNull<Queue.StepOptions>(3) ?: Queue.StepOptions()
                JsonPrimitive(if (operation == "computeNextIndex") Queue.computeNextIndex(length, from, mode, options)
                    else Queue.computePrevIndex(length, from, mode, options))
            }
            "findShuffleHistoryPosition" -> JsonPrimitive(Queue.findShuffleHistoryPosition(args.read(0), args.integer(1)))
            "migratePlayMode" -> JsonPrimitive(Queue.migratePlayMode(args.read(0)))
            else -> unknown(operation)
        }
    }

    @Test
    fun cue() = verifyFixture("cue") { operation, args ->
        when (operation) {
            "parseCueTime" -> goldenJson(Cue.parseCueTime(args.string(0)))
            "cueTrackPath" -> goldenJson(Cue.cueTrackPath(args.string(0), args.number(1)))
            "isCueTrackPath" -> JsonPrimitive(Cue.isCueTrackPath(args.string(0)))
            "parseCueTrackPath" -> goldenJson(Cue.parseCueTrackPath(args.string(0)))
            "parseCueSheet" -> goldenJson(Cue.parseCueSheet(args.string(0), args.readOrNull(1)))
            else -> unknown(operation)
        }
    }

    @Test
    fun lyrics() = verifyFixture("lyrics") { operation, args ->
        when (operation) {
            "decodeHtmlEntities" -> JsonPrimitive(Lyrics.decodeHtmlEntities(args.string(0)))
            "cleanBilibiliLyricQuery" -> goldenJson(Lyrics.cleanBilibiliLyricQuery(args.string(0), args.string(1)))
            "scoreBilibiliLyricCandidate" -> goldenJson(Lyrics.scoreBilibiliLyricCandidate(args.read(0), args.read(1), args.number(2)))
            "isBilibiliDurationAutoEligible" -> JsonPrimitive(Lyrics.isBilibiliDurationAutoEligible(args.number(0)))
            "parseLRC" -> lyricsJson(Lyrics.parseLRC(args.string(0)), includeWords = true)
            "parseYRC" -> goldenJson(Lyrics.parseYRC(args.string(0)))
            "buildLyrics" -> {
                val source = args.read<Lyrics.Source?>(0)
                lyricsJson(Lyrics.buildLyrics(source), includeWords = Lyrics.parseYRC(source?.yrc).isEmpty())
            }
            "mergeTranslation" -> goldenJson(Lyrics.mergeTranslation(args.read(0), args.read(1)))
            "findActiveLyricIndex" -> JsonPrimitive(Lyrics.findActiveLyricIndex(
                args.read(0), args.number(1), args.readOrNull<Int>(2) ?: -1,
            ))
            "findActiveLyricChar" -> goldenJson(Lyrics.findActiveLyricChar(args.read(0), args.number(1)))
            "computeLineProgress" -> JsonPrimitive(Lyrics.computeLineProgress(args.read(0), args.number(1)))
            "findLyricGap" -> goldenJson(Lyrics.findLyricGap(args.read(0), args.integer(1), args.number(2)))
            "computeGapProgress" -> goldenJson(Lyrics.computeGapProgress(args.number(0), args.number(1), args.number(2)))
            "upstreamLyricLrc" -> JsonPrimitive(Lyrics.upstreamLyricLrc(args.read(0)))
            "yrcToLrc" -> JsonPrimitive(Lyrics.yrcToLrc(args.string(0)))
            else -> unknown(operation)
        }
    }

    @Test
    fun lyricCodePointsAndTranslationTransfer() {
        val source = Lyrics.Source(
            text = "[00:01]你😀A\n[00:10]下",
            tr = "[00:01]First",
            yrc = "[1900,1000](1900,1000,0)你😀A\n[10000,300](10000,300,0)下",
        )
        val lrc = Lyrics.buildLyrics(source.copy(yrc = null))
        val yrc = Lyrics.buildLyrics(source)
        for (lines in listOf(lrc, yrc)) {
            assertEquals(listOf("你", "😀", "A"), lines.first().chars!!.map { it.c })
            assertEquals("First", lines.first().tr)
            assertEquals(3, Lyrics.findLyricGap(lines, 0, 5.0)?.charCount)
            assertNull(Lyrics.findLyricGap(lines, 1, 25.0))
        }
        assertEquals("[00:01.90]你😀A\n[00:10.00]下", Lyrics.yrcToLrc(source.yrc))
    }

    @Test
    fun shuffleAndFallbackOrdering() {
        val pool = Queue.buildShufflePool(listOf("a", "b", "c", "b", "d"), setOf("a"), "c")
        assertEquals(listOf("b", "d"), pool.toList())
        assertEquals("d", Queue.pickShuffleId(pool, mapOf("b" to 2), { true }, { 0.0 }))
        assertEquals("b", Queue.pickShuffleId(pool, emptyMap(), { false }, { 0.0 }))
        val orig = Queue.Track("ne:1", "Ａ Song", "歌手甲 / 歌手乙", 180.0)
        val track = Queue.Track("ne:2", "A Song【完整版】", " 歌手乙 ", 183.0, "netease")
        val ranked = Queue.rankFallbackCandidates(
            listOf(
                Queue.Candidate(orig), Queue.Candidate(track, fee = 4),
                Queue.Candidate(track.copy(id = "ne:3", title = "A Song Live")),
                Queue.Candidate(track.copy(id = "ne:4", album = "现场")),
                Queue.Candidate(track.copy(id = "ne:4", title = "别的曲目")),
            ),
            orig,
        )
        assertEquals(listOf("ne:4", "ne:2", "ne:3"), ranked.map { it.targetId })
        assertEquals(listOf(80, 62, 34), ranked.map { it.score })
        assertEquals("现场", ranked.first().track.album)
        assertTrue(ranked[1].vip)
    }

    @Test
    fun replayGainIndependentFallbackAndOutputBounds() {
        val track = ReplayGain.Track(ReplayGain.Tags(tg = 10.0, tp = 2.0, ap = 0.0))
        val exclusive = ReplayGain.Playback(isExclusive = true, vol = 1.0, muted = true)
        val settings = ReplayGain.Settings("album", "99", rgBypassBitPerfect = true)
        assertEquals(0.5, ReplayGain.computeRgGain(track, settings, exclusive).gain, 0.0)
        assertTrue(ReplayGain.computeRgGain(track, settings, exclusive.copy(muted = false)).bypassed)
        val quiet = ReplayGain.Track(ReplayGain.Tags(trackGainDb = -200.0))
        assertEquals(0.05, ReplayGain.computeRgGain(quiet, settings, exclusive).gain, 0.0)
        assertEquals(0.1, ReplayGain.computeRgGain(quiet, settings, exclusive.copy(isExclusive = false)).gain, 0.0)
    }

    @Test
    fun cueDecodingWithAndWithoutBom() {
        val text = "TITLE \"中文专辑\"\r\nFILE \"现场.wav\" WAVE\r\nTRACK 01 AUDIO\r\nTITLE \"旧版𠮷曲\""
        for (bytes in listOf(
            text.encodeToByteArray(),
            byteArrayOf(0xef.toByte(), 0xbb.toByte(), 0xbf.toByte()) + text.encodeToByteArray(),
            byteArrayOf(0xff.toByte(), 0xfe.toByte()) + text.toByteArray(Charsets.UTF_16LE),
            byteArrayOf(0xfe.toByte(), 0xff.toByte()) + text.toByteArray(Charsets.UTF_16BE),
            text.toByteArray(Charset.forName("GB18030")),
        )) {
            val decoded = Cue.decodeCueBuffer(bytes)
            assertEquals(text, decoded)
            assertEquals("旧版𠮷曲", Cue.parseCueSheet(decoded).tracks.single().title)
        }
    }

    private fun lyricsJson(lines: List<Lyrics.Line>, includeWords: Boolean): JsonArray = JsonArray(lines.map { line ->
        val json = goldenJson(line).jsonObject
        if (includeWords && "words" !in json) JsonObject(json + ("words" to JsonNull)) else json
    })

    private fun unwrapTag(value: JsonElement): Any? = when (value) {
        JsonNull -> null
        is JsonObject -> value.mapValues { unwrapTag(it.value) }
        is JsonArray -> value.map { unwrapTag(it) }
        is JsonPrimitive -> if (value.isString) value.content else value.doubleOrNull ?: value.booleanOrNull
    }

    private fun JsonArray.string(i: Int): String? =
        (getOrNull(i) as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonArray.number(i: Int): Double = this[i].jsonPrimitive.double

    private fun JsonArray.integer(i: Int): Int = this[i].jsonPrimitive.int

    private fun JsonArray.instant(i: Int): Instant = Instant.parse(string(i))

    private inline fun <reified T> JsonArray.read(i: Int): T = fixtureJson.decodeFromJsonElement(this[i])

    private inline fun <reified T> JsonArray.readOrNull(i: Int): T? =
        getOrNull(i)?.takeUnless { it === JsonNull }?.let { fixtureJson.decodeFromJsonElement<T>(it) }

    private fun unknown(operation: String): Nothing = throw AssertionError("未知的黄金向量操作 $operation")
}
