package com.nckik.music.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ListeningStatsGoldenTest {
    private fun json(value: Any?): JsonElement = when (value) {
        null -> JsonNull
        is String -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is Boolean -> JsonPrimitive(value)
        is List<*> -> JsonArray(value.map(::json))
        is Map<*, *> -> JsonObject(value.entries.associate { it.key as String to json(it.value) })
        is ListeningStats.PlayEvent -> ListeningStats.eventToJson(value)
        is ListeningStats.StatsStore -> ListeningStats.storeToJson(value)
        is ListeningStats.DateParts -> json(mapOf(
            "year" to value.year, "month" to value.month, "day" to value.day,
            "dayIndex" to value.dayIndex, "hour" to value.hour, "weekday" to value.weekday,
            "dateKey" to value.dateKey,
        ))
        is ListeningStats.HourBucket -> json(mapOf("hour" to value.hour, "plays" to value.plays, "sec" to value.sec))
        is ListeningStats.WeekdayBucket -> json(mapOf("weekday" to value.weekday, "plays" to value.plays, "sec" to value.sec))
        is ListeningStats.MonthBucket -> json(mapOf("month" to value.month, "plays" to value.plays, "sec" to value.sec))
        is ListeningStats.HeatmapCell -> json(mapOf("date" to value.date, "plays" to value.plays, "sec" to value.sec, "level" to value.level))
        is ListeningStats.SourceStat -> json(mapOf("source" to value.source, "plays" to value.plays, "sec" to value.sec, "ratio" to value.ratio))
        is ListeningStats.TrackStat -> json(mapOf(
            "trackKey" to value.trackKey, "title" to value.title, "artist" to value.artist,
            "album" to value.album, "source" to value.source, "plays" to value.plays,
            "sec" to value.sec, "hiRes" to value.hiRes, "lossless" to value.lossless, "lastPlayedAt" to value.lastPlayedAt,
        ))
        is ListeningStats.ArtistStat -> json(mapOf(
            "artist" to value.artist, "plays" to value.plays, "sec" to value.sec, "trackCount" to value.trackCount,
        ))
        is ListeningStats.AlbumStat -> json(mapOf(
            "album" to value.album, "artist" to value.artist, "plays" to value.plays,
            "sec" to value.sec, "trackCount" to value.trackCount,
        ))
        is ListeningStats.Badge -> json(mapOf("id" to value.id, "title" to value.title, "subtitle" to value.subtitle))
        is ListeningStats.StatsReport -> json(mapOf(
            "range" to value.range, "year" to value.year,
            "totalPlays" to value.totalPlays, "totalSec" to value.totalSec,
            "uniqueTracks" to value.uniqueTracks, "uniqueArtists" to value.uniqueArtists, "uniqueAlbums" to value.uniqueAlbums,
            "activeDays" to value.activeDays, "currentStreak" to value.currentStreak, "longestStreak" to value.longestStreak,
            "hiResPlays" to value.hiResPlays, "hiResSec" to value.hiResSec, "hiResRatio" to value.hiResRatio,
            "losslessPlays" to value.losslessPlays, "losslessSec" to value.losslessSec, "losslessRatio" to value.losslessRatio,
            "peakHour" to value.peakHour, "firstPlayedAt" to value.firstPlayedAt, "lastPlayedAt" to value.lastPlayedAt,
            "hourly" to value.hourly, "weekdays" to value.weekdays, "monthly" to value.monthly,
            "heatmap" to value.heatmap, "sources" to value.sources,
            "topTracks" to value.topTracks, "topArtists" to value.topArtists, "topAlbums" to value.topAlbums,
            "badges" to value.badges, "persona" to value.persona,
        ))
        else -> error("未知统计结果 $value")
    }

    private fun parseOptions(obj: JsonObject?): ListeningStats.FilterOptions {
        if (obj == null) return ListeningStats.FilterOptions()
        return ListeningStats.FilterOptions(
            range = obj["range"]?.jsonPrimitive?.content ?: "all",
            nowMs = obj["nowMs"]?.jsonPrimitive?.long ?: 0L,
            tzOffsetMin = obj["tzOffsetMin"]?.jsonPrimitive?.int ?: 0,
            hiddenTracks = obj["hiddenTracks"]?.jsonArray?.map { it.jsonPrimitive.content }?.toSet() ?: emptySet(),
            hiddenSources = obj["hiddenSources"]?.jsonArray?.map { it.jsonPrimitive.content }?.toSet() ?: emptySet(),
            year = obj["year"]?.let { if (it is JsonNull) null else it.jsonPrimitive.int },
            topLimit = obj["topLimit"]?.jsonPrimitive?.int ?: 10,
        )
    }

    @Test
    fun constantsAndBackupRoundTrip() {
        assertEquals(listOf("7d", "month", "year", "all"), ListeningStats.RANGES)
        assertEquals(1, ListeningStats.STATS_VERSION)

        val ev = ListeningStats.PlayEvent(
            id = "a1", trackKey = "ne:186016", title = "晴天", artist = "周杰伦", album = "叶惠美",
            source = "netease", playedAt = 1_734_700_000_000L, listenedSec = 269, durationSec = 269,
            hiRes = false, lossless = true, codec = "FLAC", device = "android",
        )
        val store = ListeningStats.StatsStore(version = 1, updatedAt = ev.playedAt, events = listOf(ev))
        val backup = PlaylistCodec.createBackup("2.4.0", 2_000L, listeningStats = store)
        val decoded = PlaylistCodec.decodeBackup(backup.toString())
        val summary = PlaylistCodec.backupSummary(decoded)
        assertEquals(1, summary["statsEvents"]?.jsonPrimitive?.int)
        val merged = ListeningStats.mergeStats(store, ListeningStats.normalizeStatsStore(decoded["listeningStats"]))
        assertEquals(1, merged.events.size)

        // 不带统计的备份不能出现 statsEvents 字段，保证向后兼容。
        val legacyBackup = PlaylistCodec.createBackup("2.3.0", 2_000L)
        assertFalse("statsEvents" in PlaylistCodec.backupSummary(PlaylistCodec.decodeBackup(legacyBackup.toString())))
        assertTrue("listeningStats" !in legacyBackup)
    }

    @Test
    fun statsFixtures() = verifyFixture("stats") { operation, args ->
        with(ListeningStats) {
            json(when (operation) {
                "isValidPlay" -> isValidPlay(args[0].jsonPrimitive.double, args.getOrNull(1)?.jsonPrimitive?.double ?: 0.0)
                "normalizeSource" -> normalizeSource(args[0].jsonPrimitive.content, args.getOrNull(1)?.jsonPrimitive?.content ?: "")
                "fnv1a32" -> fnv1a32(args[0].jsonPrimitive.content)
                "normalizeEvent" -> normalizeEvent(args[0])
                "localDateParts" -> localDateParts(args[0].jsonPrimitive.long, args.getOrNull(1)?.jsonPrimitive?.int ?: 0)
                "mergeStats" -> mergeStats(normalizeStatsStore(args[0]), normalizeStatsStore(args[1]))
                "aggregateStats" -> aggregateStats(
                    args[0].jsonArray.mapNotNull(::normalizeEvent),
                    parseOptions(args.getOrNull(1)?.jsonObject),
                )
                "formatDurationText" -> formatDurationText(args[0].jsonPrimitive.long)
                else -> error("未知统计操作 $operation")
            })
        }
    }
}
