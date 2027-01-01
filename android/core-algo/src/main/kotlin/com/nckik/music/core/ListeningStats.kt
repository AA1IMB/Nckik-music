package com.nckik.music.core

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

object ListeningStats {
    const val STATS_VERSION = 1
    const val VALID_PLAY_MIN_SEC = 30
    const val VALID_PLAY_MIN_RATIO = 0.5
    const val SHORT_TRACK_MIN_SEC = 5
    const val MAX_EVENTS = 50_000
    const val BACKUP_MAX_EVENTS = 8_000
    const val DUPLICATE_WINDOW_MS = 5_000L
    private const val DAY_MS = 86_400_000L

    val SOURCES: List<String> = listOf("local", "netease", "bilibili", "qqapp", "kugou", "navidrome", "webdav", "lan")
    val RANGES: List<String> = listOf("7d", "month", "year", "all")

    private val DEVICES = setOf("windows", "android", "other")
    private val EVENT_ID_RE = Regex("^[A-Za-z0-9_:-]{1,64}$")
    private val PATH_LIKE_RE = Regex("""[\\/]|^(?:[a-z]:|file:|content:)""", RegexOption.IGNORE_CASE)
    private val DATA_REF_RE = Regex("""^\s*data:|data(?::|%3a)image(?:/|%2f)""", RegexOption.IGNORE_CASE)
    private val HTTP_URL_RE = Regex("^https?://", RegexOption.IGNORE_CASE)
    private val CTRL_RE = Regex("[\\x00-\\x1f\\x7f]")
    private val CTRL_RUN_RE = Regex("[\\x00-\\x1f\\x7f]+")
    private val UNKNOWN_ARTIST = setOf("", "未知艺人", "未知歌手", "unknown", "unknown artist")
    private val UNKNOWN_ALBUM = setOf("", "未知专辑", "unknown album")

    private val PREFIX_SOURCES = mapOf(
        "ne" to "netease",
        "bil" to "bilibili",
        "qq" to "qqapp",
        "kg" to "kugou",
        "nd" to "navidrome",
        "wd" to "webdav",
        "lan" to "lan",
        "local" to "local",
    )

    private val SOURCE_ALIASES = mapOf(
        "local" to "local",
        "ne" to "netease", "netease" to "netease",
        "bil" to "bilibili", "bilibili" to "bilibili",
        "qq" to "qqapp", "qqapp" to "qqapp", "qqmusic" to "qqapp",
        "kg" to "kugou", "kugou" to "kugou",
        "nd" to "navidrome", "navidrome" to "navidrome",
        "wd" to "webdav", "webdav" to "webdav",
        "lan" to "lan",
    )

    @Serializable
    data class PlayEvent(
        val id: String,
        val trackKey: String,
        val title: String,
        val artist: String = "",
        val album: String = "",
        val source: String = "local",
        val playedAt: Long,
        val listenedSec: Int,
        val durationSec: Int = 0,
        val hiRes: Boolean = false,
        val lossless: Boolean = false,
        val codec: String = "",
        val device: String = "other",
    )

    @Serializable
    data class StatsStore(
        val version: Int = STATS_VERSION,
        val updatedAt: Long = 0L,
        val events: List<PlayEvent> = emptyList(),
    )

    data class DateParts(
        val year: Int,
        val month: Int,
        val day: Int,
        val dayIndex: Long,
        val hour: Int,
        val weekday: Int,
        val dateKey: String,
    )

    data class HourBucket(val hour: Int, val plays: Int, val sec: Long)
    data class WeekdayBucket(val weekday: Int, val plays: Int, val sec: Long)
    data class MonthBucket(val month: Int, val plays: Int, val sec: Long)
    data class HeatmapCell(val date: String, val plays: Int, val sec: Long, val level: Int)
    data class SourceStat(val source: String, val plays: Int, val sec: Long, val ratio: Double)
    data class TrackStat(
        val trackKey: String,
        val title: String,
        val artist: String,
        val album: String,
        val source: String,
        val plays: Int,
        val sec: Long,
        val hiRes: Boolean,
        val lossless: Boolean,
        val lastPlayedAt: Long,
    )
    data class ArtistStat(val artist: String, val plays: Int, val sec: Long, val trackCount: Int)
    data class AlbumStat(val album: String, val artist: String, val plays: Int, val sec: Long, val trackCount: Int)
    data class Badge(val id: String, val title: String, val subtitle: String)

    data class StatsReport(
        val range: String,
        val year: Int,
        val totalPlays: Int,
        val totalSec: Long,
        val uniqueTracks: Int,
        val uniqueArtists: Int,
        val uniqueAlbums: Int,
        val activeDays: Int,
        val currentStreak: Int,
        val longestStreak: Int,
        val hiResPlays: Int,
        val hiResSec: Long,
        val hiResRatio: Double,
        val losslessPlays: Int,
        val losslessSec: Long,
        val losslessRatio: Double,
        val peakHour: Int,
        val firstPlayedAt: Long,
        val lastPlayedAt: Long,
        val hourly: List<HourBucket>,
        val weekdays: List<WeekdayBucket>,
        val monthly: List<MonthBucket>,
        val heatmap: List<HeatmapCell>,
        val sources: List<SourceStat>,
        val topTracks: List<TrackStat>,
        val topArtists: List<ArtistStat>,
        val topAlbums: List<AlbumStat>,
        val badges: List<Badge>,
        val persona: String,
    )

    data class FilterOptions(
        val range: String = "all",
        val nowMs: Long = 0L,
        val tzOffsetMin: Int = 0,
        val hiddenTracks: Set<String> = emptySet(),
        val hiddenSources: Set<String> = emptySet(),
        val year: Int? = null,
        val topLimit: Int = 10,
    )

    private fun jsRoundPositive(value: Double): Long = floor(value + 0.5).toLong()

    private fun round4(value: Double): Double {
        if (!value.isFinite() || value <= 0.0) return 0.0
        return floor(value * 10000.0 + 0.5) / 10000.0
    }

    private fun cleanText(value: String?, limit: Int): String {
        if (value == null || DATA_REF_RE.containsMatchIn(value)) return ""
        return value.replace(CTRL_RUN_RE, " ").trim().take(limit)
    }

    private fun cleanTimestamp(value: Double?): Long {
        if (value == null || !value.isFinite() || value < 0.0 || value > 8.64e15) return -1L
        return value.toLong()
    }

    /** UTF-8 FNV-1a 32-bit 哈希，与 JS 端 stats.js 逐字节一致。 */
    fun fnv1a32(input: String): String {
        var hash = 0x811c9dc5u
        var i = 0
        while (i < input.length) {
            var cp = input[i].code
            if (cp in 0xd800..0xdbff && i + 1 < input.length) {
                val next = input[i + 1].code
                if (next in 0xdc00..0xdfff) {
                    cp = ((cp - 0xd800) shl 10) + (next - 0xdc00) + 0x10000
                    i++
                }
            }
            if (cp < 0x80) {
                hash = (hash xor cp.toUInt()) * 0x01000193u
            } else if (cp < 0x800) {
                hash = (hash xor (0xc0 or (cp shr 6)).toUInt()) * 0x01000193u
                hash = (hash xor (0x80 or (cp and 0x3f)).toUInt()) * 0x01000193u
            } else if (cp < 0x10000) {
                hash = (hash xor (0xe0 or (cp shr 12)).toUInt()) * 0x01000193u
                hash = (hash xor (0x80 or ((cp shr 6) and 0x3f)).toUInt()) * 0x01000193u
                hash = (hash xor (0x80 or (cp and 0x3f)).toUInt()) * 0x01000193u
            } else {
                hash = (hash xor (0xf0 or (cp shr 18)).toUInt()) * 0x01000193u
                hash = (hash xor (0x80 or ((cp shr 12) and 0x3f)).toUInt()) * 0x01000193u
                hash = (hash xor (0x80 or ((cp shr 6) and 0x3f)).toUInt()) * 0x01000193u
                hash = (hash xor (0x80 or (cp and 0x3f)).toUInt()) * 0x01000193u
            }
            i++
        }
        return hash.toString(16).padStart(8, '0')
    }

    fun normalizeSource(source: String?, trackKey: String = ""): String {
        val key = trackKey.trim()
        val colon = key.indexOf(':')
        if (colon > 0) {
            PREFIX_SOURCES[key.substring(0, colon).lowercase()]?.let { return it }
        }
        val alias = source?.trim()?.lowercase()?.let { SOURCE_ALIASES[it] }
        return alias ?: "local"
    }

    fun isValidPlay(listenedSec: Double, durationSec: Double = 0.0): Boolean {
        if (!listenedSec.isFinite() || listenedSec < SHORT_TRACK_MIN_SEC) return false
        if (durationSec.isFinite() && durationSec > 0.0) {
            return listenedSec >= VALID_PLAY_MIN_SEC || (listenedSec / durationSec) >= VALID_PLAY_MIN_RATIO
        }
        return listenedSec >= VALID_PLAY_MIN_SEC
    }

    private fun sanitizeTrackKey(
        rawKey: String?,
        title: String,
        artist: String,
        album: String,
        durationSec: Int,
        source: String,
    ): String {
        val key = rawKey?.trim().orEmpty()
        if (key.isEmpty() || CTRL_RE.containsMatchIn(key) || DATA_REF_RE.containsMatchIn(key)) return ""
        if (PATH_LIKE_RE.containsMatchIn(key) || HTTP_URL_RE.containsMatchIn(key)) {
            val prefix = when (source) {
                "webdav" -> "wd"
                "navidrome" -> "nd"
                "lan" -> "lan"
                else -> "local"
            }
            val basis = listOf(title.lowercase(), artist.lowercase(), album.lowercase(), durationSec.toString()).joinToString("|")
            return "$prefix:anon_${fnv1a32(basis)}"
        }
        if (key.length > 160) {
            val colon = key.indexOf(':')
            val prefix = if (colon in 1..8) key.substring(0, colon).lowercase() else source
            return "$prefix:h_${fnv1a32(key)}"
        }
        return key
    }

    private fun deterministicEventId(device: String, playedAt: Long, trackKey: String): String =
        "$device:$playedAt:${fnv1a32(trackKey)}"

    fun normalizeEvent(raw: PlayEvent): PlayEvent? {
        if (raw.playedAt < 0L || raw.playedAt > 8_640_000_000_000_000L) return null
        val durationSec = if (raw.durationSec > 0) min(86_400, raw.durationSec) else 0
        if (raw.listenedSec <= 0) return null
        val cap = max(if (durationSec > 0) durationSec * 3 else 86_400, 86_400)
        val listenedSec = min(raw.listenedSec, cap)
        if (!isValidPlay(listenedSec.toDouble(), durationSec.toDouble())) return null

        val title = cleanText(raw.title, 120).ifEmpty { "未知曲目" }
        val artist = cleanText(raw.artist, 80)
        val album = cleanText(raw.album, 120)
        val source = normalizeSource(raw.source, raw.trackKey)
        val trackKey = sanitizeTrackKey(raw.trackKey, title, artist, album, durationSec, source)
        if (trackKey.isEmpty()) return null

        val device = raw.device.trim().lowercase().takeIf { it in DEVICES } ?: "other"
        val hiRes = raw.hiRes
        val lossless = raw.lossless || hiRes
        val codec = cleanText(raw.codec, 16).uppercase()
        val rawId = raw.id.trim()
        val id = if (EVENT_ID_RE.matches(rawId)) rawId else deterministicEventId(device, raw.playedAt, trackKey)

        return PlayEvent(
            id = id,
            trackKey = trackKey,
            title = title,
            artist = artist,
            album = album,
            source = source,
            playedAt = raw.playedAt,
            listenedSec = listenedSec,
            durationSec = durationSec,
            hiRes = hiRes,
            lossless = lossless,
            codec = codec,
            device = device,
        )
    }

    fun normalizeEvent(raw: JsonElement?): PlayEvent? {
        val obj = raw as? JsonObject ?: return null
        val playedAt = cleanTimestamp(obj["playedAt"].wireNumber())
        if (playedAt < 0L) return null
        val rawDur = obj["durationSec"].wireNumber()
        val durationSec = if (rawDur != null && rawDur > 0.0) min(86_400L, jsRoundPositive(rawDur)).toInt() else 0
        val rawListened = obj["listenedSec"].wireNumber() ?: return null
        if (rawListened <= 0.0) return null
        val cap = max(if (durationSec > 0) durationSec * 3.0 else 86_400.0, 86_400.0)
        val listenedSec = jsRoundPositive(min(rawListened, cap)).toInt()
        if (!isValidPlay(listenedSec.toDouble(), durationSec.toDouble())) return null

        val title = cleanText(obj["title"].wireString(), 120).ifEmpty { "未知曲目" }
        val artist = cleanText(obj["artist"].wireString(), 80)
        val album = cleanText(obj["album"].wireString(), 120)
        val rawKey = obj["trackKey"].wireString() ?: obj["trackId"].wireString() ?: ""
        val source = normalizeSource(obj["source"].wireString(), rawKey)
        val trackKey = sanitizeTrackKey(rawKey, title, artist, album, durationSec, source)
        if (trackKey.isEmpty()) return null

        val rawDevice = obj["device"].wireString()?.trim()?.lowercase() ?: "other"
        val device = if (rawDevice in DEVICES) rawDevice else "other"
        val hiRes = obj["hiRes"].wireBoolean() == true
        val lossless = obj["lossless"].wireBoolean() == true || hiRes
        val codec = cleanText(obj["codec"].wireString(), 16).uppercase()
        val rawId = obj["id"].wireString()?.trim().orEmpty()
        val id = if (EVENT_ID_RE.matches(rawId)) rawId else deterministicEventId(device, playedAt, trackKey)

        return PlayEvent(
            id = id,
            trackKey = trackKey,
            title = title,
            artist = artist,
            album = album,
            source = source,
            playedAt = playedAt,
            listenedSec = listenedSec,
            durationSec = durationSec,
            hiRes = hiRes,
            lossless = lossless,
            codec = codec,
            device = device,
        )
    }

    private fun mergeDuplicatePair(a: PlayEvent, b: PlayEvent): PlayEvent {
        val earlier = if (a.playedAt <= b.playedAt) a else b
        val later = if (earlier === a) b else a
        val primary = when {
            a.listenedSec > b.listenedSec -> a
            b.listenedSec > a.listenedSec -> b
            else -> earlier
        }
        return PlayEvent(
            id = if (earlier.id <= later.id) earlier.id else later.id,
            trackKey = primary.trackKey,
            title = if (primary.title != "未知曲目") primary.title else if (later.title != "未知曲目") later.title else earlier.title,
            artist = primary.artist.ifEmpty { later.artist.ifEmpty { earlier.artist } },
            album = primary.album.ifEmpty { later.album.ifEmpty { earlier.album } },
            source = primary.source,
            playedAt = earlier.playedAt,
            listenedSec = max(a.listenedSec, b.listenedSec),
            durationSec = max(a.durationSec, b.durationSec),
            hiRes = a.hiRes || b.hiRes,
            lossless = a.lossless || b.lossless,
            codec = primary.codec.ifEmpty { later.codec.ifEmpty { earlier.codec } },
            device = primary.device,
        )
    }

    private val installationPrefix = Regex("^(?:and|win)_[0-9a-f]{16}_")

    fun dedupeEvents(list: Iterable<PlayEvent>, maxEvents: Int = MAX_EVENTS): List<PlayEvent> {
        val byId = LinkedHashMap<String, PlayEvent>()
        for (raw in list) {
            val ev = normalizeEvent(raw) ?: continue
            val prev = byId[ev.id]
            byId[ev.id] = if (prev != null) mergeDuplicatePair(prev, ev) else ev
        }
        if (byId.isEmpty()) return emptyList()
        // 相同系统平台可能有多台设备，五秒内的同曲播放只在同一安装内合并。
        val origins = byId.keys.associateWith { installationPrefix.find(it)?.value.orEmpty() }
        val sorted = byId.values.sortedWith(
            compareBy<PlayEvent>({ it.device }, { origins[it.id] }, { it.trackKey }, { it.playedAt }, { it.id }),
        )
        val merged = ArrayList<PlayEvent>(sorted.size)
        for (ev in sorted) {
            val last = merged.lastOrNull()
            if (last != null && last.device == ev.device && origins[last.id] == origins[ev.id] && last.trackKey == ev.trackKey &&
                (ev.playedAt - last.playedAt) <= DUPLICATE_WINDOW_MS
            ) {
                merged[merged.lastIndex] = mergeDuplicatePair(last, ev)
            } else {
                merged += ev
            }
        }
        merged.sortWith(compareByDescending<PlayEvent> { it.playedAt }.thenBy { it.id })
        val limit = if (maxEvents > 0) maxEvents else MAX_EVENTS
        return if (merged.size > limit) merged.subList(0, limit).toList() else merged
    }

    fun normalizeStatsStore(raw: StatsStore?, maxEvents: Int = MAX_EVENTS): StatsStore {
        val events = dedupeEvents(raw?.events.orEmpty(), maxEvents)
        val savedAt = raw?.updatedAt?.takeIf { it in 0L..8_640_000_000_000_000L } ?: 0L
        val latest = events.firstOrNull()?.playedAt ?: 0L
        return StatsStore(STATS_VERSION, max(savedAt, latest), events)
    }

    fun normalizeStatsStore(raw: JsonElement?, maxEvents: Int = MAX_EVENTS): StatsStore {
        val obj = raw as? JsonObject ?: return StatsStore()
        val parsed = (obj["events"] as? JsonArray).orEmpty().mapNotNull(::normalizeEvent)
        val events = dedupeEvents(parsed, maxEvents)
        val savedAt = cleanTimestamp(obj["updatedAt"].wireNumber()).coerceAtLeast(0L)
        val latest = events.firstOrNull()?.playedAt ?: 0L
        return StatsStore(STATS_VERSION, max(savedAt, latest), events)
    }

    fun mergeStats(current: StatsStore?, incoming: StatsStore?, maxEvents: Int = MAX_EVENTS): StatsStore {
        val left = normalizeStatsStore(current, maxEvents)
        val right = normalizeStatsStore(incoming, maxEvents)
        val events = dedupeEvents(left.events + right.events, maxEvents)
        val latest = events.firstOrNull()?.playedAt ?: 0L
        return StatsStore(STATS_VERSION, max(max(left.updatedAt, right.updatedAt), latest), events)
    }

    fun prepareBackupStats(store: StatsStore?, maxEvents: Int = BACKUP_MAX_EVENTS): StatsStore? {
        val normalized = normalizeStatsStore(store, maxEvents)
        return normalized.takeIf { it.events.isNotEmpty() }
    }

    fun storeToJson(store: StatsStore): JsonObject = buildJsonObject {
        put("version", store.version)
        put("updatedAt", store.updatedAt)
        put("events", buildJsonArray {
            for (ev in store.events) add(eventToJson(ev))
        })
    }

    fun eventToJson(ev: PlayEvent): JsonObject = buildJsonObject {
        put("id", ev.id)
        put("trackKey", ev.trackKey)
        put("title", ev.title)
        put("artist", ev.artist)
        put("album", ev.album)
        put("source", ev.source)
        put("playedAt", ev.playedAt)
        put("listenedSec", ev.listenedSec)
        put("durationSec", ev.durationSec)
        put("hiRes", ev.hiRes)
        put("lossless", ev.lossless)
        put("codec", ev.codec)
        put("device", ev.device)
    }

    /* ---------------- 公历纯整数换算（Howard Hinnant 算法，零时区漂移） ---------------- */
    fun daysFromCivil(year: Int, month: Int, day: Int): Long {
        val y = (if (month <= 2) year - 1 else year).toLong()
        val era = Math.floorDiv(y, 400L)
        val yoe = y - era * 400L
        val m = (if (month > 2) month - 3 else month + 9).toLong()
        val doy = (153L * m + 2L) / 5L + day - 1L
        val doe = yoe * 365L + yoe / 4L - yoe / 100L + doy
        return era * 146_097L + doe - 719_468L
    }

    fun civilFromDays(dayIndex: Long): Triple<Int, Int, Int> {
        val z = dayIndex + 719_468L
        val era = Math.floorDiv(z, 146_097L)
        val doe = z - era * 146_097L
        val yoe = (doe - doe / 1460L + doe / 36_524L - doe / 146_096L) / 365L
        var year = yoe + era * 400L
        val doy = doe - (365L * yoe + yoe / 4L - yoe / 100L)
        val mp = (5L * doy + 2L) / 153L
        val day = (doy - (153L * mp + 2L) / 5L + 1L).toInt()
        val month = (if (mp < 10L) mp + 3L else mp - 9L).toInt()
        if (month <= 2) year += 1L
        return Triple(year.toInt(), month, day)
    }

    private fun formatDateKey(year: Int, month: Int, day: Int): String =
        "${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}"

    fun localDateParts(ms: Long, tzOffsetMin: Int = 0): DateParts {
        val shifted = ms + tzOffsetMin.toLong() * 60_000L
        val dayIndex = Math.floorDiv(shifted, DAY_MS)
        val rem = shifted - dayIndex * DAY_MS
        val hour = (rem / 3_600_000L).toInt()
        val weekday = (Math.floorMod(dayIndex + 3L, 7L)).toInt()
        val (year, month, day) = civilFromDays(dayIndex)
        return DateParts(year, month, day, dayIndex, hour, weekday, formatDateKey(year, month, day))
    }

    fun filterEvents(events: List<PlayEvent>, options: FilterOptions = FilterOptions()): List<PlayEvent> {
        val cleanRange = if (options.range in RANGES) options.range else "all"
        val hideTracks = options.hiddenTracks
        val hideSources = options.hiddenSources.mapTo(HashSet()) { normalizeSource(it) }
        val effectiveNow = if (options.nowMs > 0L) options.nowMs else events.maxOfOrNull { it.playedAt } ?: 0L
        val nowParts = localDateParts(effectiveNow, options.tzOffsetMin)
        val targetYear = options.year?.takeIf { it > 0 } ?: nowParts.year

        return events.filter { ev ->
            if (ev.trackKey in hideTracks || ev.source in hideSources) return@filter false
            if (cleanRange == "all") return@filter true
            val parts = localDateParts(ev.playedAt, options.tzOffsetMin)
            when (cleanRange) {
                "7d" -> parts.dayIndex in (nowParts.dayIndex - 6L)..nowParts.dayIndex
                "month" -> parts.year == nowParts.year && parts.month == nowParts.month
                "year" -> parts.year == targetYear
                else -> true
            }
        }
    }

    private fun computeStreaks(daySet: Set<Long>, todayIndex: Long): Pair<Int, Int> {
        if (daySet.isEmpty()) return 0 to 0
        val days = daySet.sorted()
        var longest = 1
        var run = 1
        for (i in 1 until days.size) {
            if (days[i] == days[i - 1] + 1L) {
                run++
                if (run > longest) longest = run
            } else {
                run = 1
            }
        }
        var anchor: Long? = when {
            todayIndex in daySet -> todayIndex
            (todayIndex - 1L) in daySet -> todayIndex - 1L
            else -> null
        }
        var current = 0
        while (anchor != null && anchor in daySet) {
            current++
            anchor -= 1L
        }
        return current to longest
    }

    private fun deriveBadgesAndPersona(
        totalPlays: Int,
        totalSec: Long,
        hiResPlays: Int,
        hiResRatio: Double,
        losslessPlays: Int,
        losslessRatio: Double,
        hourly: List<HourBucket>,
        sources: List<SourceStat>,
        topTracks: List<TrackStat>,
        longestStreak: Int,
    ): Pair<List<Badge>, String> {
        if (totalPlays == 0 || totalSec == 0L) return emptyList<Badge>() to "暂无听歌记录"
        val nightSec = listOf(22, 23, 0, 1, 2, 3).sumOf { hourly[it].sec }
        val morningSec = listOf(6, 7, 8, 9).sumOf { hourly[it].sec }
        val nightRatio = nightSec.toDouble() / totalSec
        val morningRatio = morningSec.toDouble() / totalSec
        val top1 = topTracks.firstOrNull()
        val top1Ratio = if (top1 != null) top1.plays.toDouble() / totalPlays else 0.0

        val badges = ArrayList<Badge>()
        if (hiResRatio >= 0.3 && hiResPlays >= 3) {
            badges += Badge("hi-res", "Hi-Res 发烧友", "母带级占比 ${jsRoundPositive(hiResRatio * 100.0)}%")
        } else if (losslessRatio >= 0.65 && losslessPlays >= 5) {
            badges += Badge("lossless", "无损原教旨", "无损占比 ${jsRoundPositive(losslessRatio * 100.0)}%")
        }
        if (nightRatio >= 0.35 && totalSec >= 600L) {
            badges += Badge("night-owl", "深夜漫游者", "深夜听歌占比 ${jsRoundPositive(nightRatio * 100.0)}%")
        } else if (morningRatio >= 0.3 && totalSec >= 600L) {
            badges += Badge("early-bird", "晨光听众", "清晨听歌占比 ${jsRoundPositive(morningRatio * 100.0)}%")
        }
        if (top1 != null && (top1.plays >= 10 || (totalPlays >= 5 && top1Ratio >= 0.25))) {
            badges += Badge("repeater", "单曲循环爱好者", "「${top1.title}」播了 ${top1.plays} 次")
        }
        if (sources.size >= 3) {
            badges += Badge("multi-source", "跨源探索者", "横跨 ${sources.size} 个音源")
        }
        if (longestStreak >= 7) {
            badges += Badge("streak", "音乐全勤", "连续听歌 $longestStreak 天")
        }
        if (totalSec >= 180_000L) {
            badges += Badge("marathon", "沉浸长听", "累计超过 ${totalSec / 3600L} 小时")
        }

        val persona = when {
            hiResRatio >= 0.3 && nightRatio >= 0.35 -> "深夜 Hi-Res 鉴赏家"
            hiResRatio >= 0.3 -> "Hi-Res 细节捕手"
            nightRatio >= 0.35 -> "深夜情绪漫游者"
            morningRatio >= 0.3 -> "晨光旋律唤醒师"
            sources.size >= 3 -> "跨界音源探索家"
            losslessRatio >= 0.65 -> "无损声场守望者"
            top1 != null && totalPlays >= 5 && top1Ratio >= 0.25 -> "偏爱循环的专情听众"
            else -> "纯粹音乐同行者"
        }
        return badges.take(4) to persona
    }

    private class MutableTrack(
        val trackKey: String,
        var title: String,
        var artist: String,
        var album: String,
        val source: String,
        var plays: Int = 0,
        var sec: Long = 0L,
        var hiRes: Boolean = false,
        var lossless: Boolean = false,
        var lastPlayedAt: Long = 0L,
    )

    private class MutableArtist(
        val artist: String,
        var plays: Int = 0,
        var sec: Long = 0L,
        val tracks: HashSet<String> = HashSet(),
    )

    private class MutableAlbum(
        val album: String,
        val artistSec: LinkedHashMap<String, Pair<String, Long>> = LinkedHashMap(),
        var plays: Int = 0,
        var sec: Long = 0L,
        val tracks: HashSet<String> = HashSet(),
    )

    data class Insights(val devices: Map<String, Long>, val peakDate: String?, val peakSec: Long)
    data class DailyReview(val days: Map<String, List<PlayEvent>>, val recent: Long, val previous: Long)

    fun dailyReview(events: List<PlayEvent>, options: FilterOptions): DailyReview {
        val today = localDateParts(options.nowMs, options.tzOffsetMin).dayIndex
        var recent = 0L
        var previous = 0L
        val visible = filterEvents(dedupeEvents(events), options.copy(range = "all"))
        val days = filterEvents(visible, options).groupBy { localDateParts(it.playedAt, options.tzOffsetMin).dateKey }
        visible.forEach {
            val parts = localDateParts(it.playedAt, options.tzOffsetMin)
            when (today - parts.dayIndex) {
                in 0L..6L -> recent += it.listenedSec
                in 7L..13L -> previous += it.listenedSec
            }
        }
        return DailyReview(days, recent, previous)
    }

    data class Dashboard(val report: StatsReport, val insights: Insights)

    fun aggregateStats(rawEvents: Iterable<PlayEvent>, options: FilterOptions = FilterOptions()): StatsReport =
        dashboard(rawEvents, options).report

    fun dashboard(rawEvents: Iterable<PlayEvent>, options: FilterOptions = FilterOptions()): Dashboard {
        val cleanRange = if (options.range in RANGES) options.range else "all"
        val limit = if (options.topLimit > 0) min(50, options.topLimit) else 10
        val allNormalized = dedupeEvents(rawEvents, MAX_EVENTS)
        val effectiveNow = if (options.nowMs > 0L) options.nowMs else allNormalized.firstOrNull()?.playedAt ?: 0L
        val nowParts = localDateParts(effectiveNow, options.tzOffsetMin)
        val targetYear = options.year?.takeIf { it > 0 } ?: nowParts.year

        val events = filterEvents(
            allNormalized,
            options.copy(range = cleanRange, nowMs = effectiveNow, year = targetYear),
        )

        val hourPlays = IntArray(24)
        val hourSec = LongArray(24)
        val weekPlays = IntArray(7)
        val weekSec = LongArray(7)
        val monthPlays = IntArray(12)
        val monthSec = LongArray(12)

        var totalPlays = 0
        var totalSec = 0L
        var hiResPlays = 0
        var hiResSec = 0L
        var losslessPlays = 0
        var losslessSec = 0L
        var firstPlayedAt = 0L
        var lastPlayedAt = 0L

        val dayPlays = HashMap<Long, Int>()
        val daySec = HashMap<Long, Long>()
        val devices = mutableMapOf<String, Long>()
        val sourcePlays = HashMap<String, Int>()
        val sourceSec = HashMap<String, Long>()
        val trackMap = LinkedHashMap<String, MutableTrack>()
        val artistMap = LinkedHashMap<String, MutableArtist>()
        val albumMap = LinkedHashMap<String, MutableAlbum>()

        for (ev in events) {
            totalPlays++
            totalSec += ev.listenedSec
            if (ev.hiRes) {
                hiResPlays++
                hiResSec += ev.listenedSec
            }
            if (ev.lossless) {
                losslessPlays++
                losslessSec += ev.listenedSec
            }
            if (firstPlayedAt == 0L || ev.playedAt < firstPlayedAt) firstPlayedAt = ev.playedAt
            if (ev.playedAt > lastPlayedAt) lastPlayedAt = ev.playedAt

            val parts = localDateParts(ev.playedAt, options.tzOffsetMin)
            hourPlays[parts.hour]++
            hourSec[parts.hour] += ev.listenedSec
            weekPlays[parts.weekday]++
            weekSec[parts.weekday] += ev.listenedSec
            monthPlays[parts.month - 1]++
            monthSec[parts.month - 1] += ev.listenedSec

            dayPlays[parts.dayIndex] = (dayPlays[parts.dayIndex] ?: 0) + 1
            devices[ev.device] = (devices[ev.device] ?: 0L) + ev.listenedSec
            daySec[parts.dayIndex] = (daySec[parts.dayIndex] ?: 0L) + ev.listenedSec
            sourcePlays[ev.source] = (sourcePlays[ev.source] ?: 0) + 1
            sourceSec[ev.source] = (sourceSec[ev.source] ?: 0L) + ev.listenedSec

            val tr = trackMap.getOrPut(ev.trackKey) {
                MutableTrack(ev.trackKey, ev.title, ev.artist, ev.album, ev.source)
            }
            tr.plays++
            tr.sec += ev.listenedSec
            tr.hiRes = tr.hiRes || ev.hiRes
            tr.lossless = tr.lossless || ev.lossless
            if (ev.playedAt >= tr.lastPlayedAt) {
                tr.lastPlayedAt = ev.playedAt
                if (ev.title.isNotEmpty() && ev.title != "未知曲目") tr.title = ev.title
                if (ev.artist.isNotEmpty()) tr.artist = ev.artist
                if (ev.album.isNotEmpty()) tr.album = ev.album
            }

            val artistNorm = ev.artist.trim().lowercase()
            if (artistNorm !in UNKNOWN_ARTIST) {
                val ar = artistMap.getOrPut(artistNorm) { MutableArtist(ev.artist.trim()) }
                ar.plays++
                ar.sec += ev.listenedSec
                ar.tracks += ev.trackKey
            }

            val albumNorm = ev.album.trim().lowercase()
            if (albumNorm !in UNKNOWN_ALBUM) {
                val al = albumMap.getOrPut(albumNorm) { MutableAlbum(ev.album.trim()) }
                al.plays++
                al.sec += ev.listenedSec
                al.tracks += ev.trackKey
                if (artistNorm !in UNKNOWN_ARTIST) {
                    val prev = al.artistSec[artistNorm]
                    al.artistSec[artistNorm] = (prev?.first ?: ev.artist.trim()) to ((prev?.second ?: 0L) + ev.listenedSec)
                }
            }
        }

        val hourly = List(24) { h -> HourBucket(h, hourPlays[h], hourSec[h]) }
        val weekdays = List(7) { w -> WeekdayBucket(w, weekPlays[w], weekSec[w]) }
        val monthly = List(12) { m -> MonthBucket(m + 1, monthPlays[m], monthSec[m]) }

        val (currentStreak, longestStreak) = computeStreaks(daySec.keys, nowParts.dayIndex)

        var peakHour = -1
        var peakSec = 0L
        var peakPlays = 0
        for (row in hourly) {
            if (row.sec > peakSec || (row.sec == peakSec && row.sec > 0L && row.plays > peakPlays)) {
                peakHour = row.hour
                peakSec = row.sec
                peakPlays = row.plays
            }
        }

        val heatEndDay = if (cleanRange == "year" && targetYear < nowParts.year) {
            daysFromCivil(targetYear, 12, 31)
        } else {
            nowParts.dayIndex
        }
        val heatRaw = ArrayList<Triple<String, Int, Long>>(84)
        var maxHeatSec = 0L
        for (i in 83 downTo 0) {
            val idx = heatEndDay - i
            val (y, m, d) = civilFromDays(idx)
            val sec = daySec[idx] ?: 0L
            val plays = dayPlays[idx] ?: 0
            if (sec > maxHeatSec) maxHeatSec = sec
            heatRaw += Triple(formatDateKey(y, m, d), plays, sec)
        }
        val heatmap = heatRaw.map { (date, plays, sec) ->
            val level = if (sec <= 0L || maxHeatSec <= 0L) 0 else min(4, ceil((sec.toDouble() / maxHeatSec) * 4.0).toInt())
            HeatmapCell(date, plays, sec, level)
        }

        val sources = sourceSec.keys.map { src ->
            val plays = sourcePlays[src] ?: 0
            val sec = sourceSec[src] ?: 0L
            SourceStat(src, plays, sec, if (totalSec > 0L) round4(sec.toDouble() / totalSec) else 0.0)
        }.sortedWith(
            compareByDescending<SourceStat> { it.sec }
                .thenByDescending { it.plays }
                .thenBy { SOURCES.indexOf(it.source) },
        )

        val topTracks = trackMap.values
            .sortedWith(
                compareByDescending<MutableTrack> { it.plays }
                    .thenByDescending { it.sec }
                    .thenByDescending { it.lastPlayedAt }
                    .thenBy { it.trackKey },
            )
            .take(limit)
            .map {
                TrackStat(it.trackKey, it.title, it.artist, it.album, it.source, it.plays, it.sec, it.hiRes, it.lossless, it.lastPlayedAt)
            }

        val topArtists = artistMap.values
            .sortedWith(
                compareByDescending<MutableArtist> { it.sec }
                    .thenByDescending { it.plays }
                    .thenBy { it.artist },
            )
            .take(limit)
            .map { ArtistStat(it.artist, it.plays, it.sec, it.tracks.size) }

        val topAlbums = albumMap.values
            .sortedWith(
                compareByDescending<MutableAlbum> { it.sec }
                    .thenByDescending { it.plays }
                    .thenBy { it.album },
            )
            .take(limit)
            .map { row ->
                val best = row.artistSec.values.sortedWith(
                    compareByDescending<Pair<String, Long>> { it.second }.thenBy { it.first },
                ).firstOrNull()?.first.orEmpty()
                AlbumStat(row.album, best, row.plays, row.sec, row.tracks.size)
            }

        val hiResRatio = if (totalPlays > 0) round4(hiResPlays.toDouble() / totalPlays) else 0.0
        val losslessRatio = if (totalPlays > 0) round4(losslessPlays.toDouble() / totalPlays) else 0.0
        val (badges, persona) = deriveBadgesAndPersona(
            totalPlays, totalSec, hiResPlays, hiResRatio, losslessPlays, losslessRatio,
            hourly, sources, topTracks, longestStreak,
        )

        val report = StatsReport(
            range = cleanRange,
            year = targetYear,
            totalPlays = totalPlays,
            totalSec = totalSec,
            uniqueTracks = trackMap.size,
            uniqueArtists = artistMap.size,
            uniqueAlbums = albumMap.size,
            activeDays = daySec.size,
            currentStreak = currentStreak,
            longestStreak = longestStreak,
            hiResPlays = hiResPlays,
            hiResSec = hiResSec,
            hiResRatio = hiResRatio,
            losslessPlays = losslessPlays,
            losslessSec = losslessSec,
            losslessRatio = losslessRatio,
            peakHour = peakHour,
            firstPlayedAt = firstPlayedAt,
            lastPlayedAt = lastPlayedAt,
            hourly = hourly,
            weekdays = weekdays,
            monthly = monthly,
            heatmap = heatmap,
            sources = sources,
            topTracks = topTracks,
            topArtists = topArtists,
            topAlbums = topAlbums,
            badges = badges,
            persona = persona,
        )
        val peak = daySec.maxWithOrNull(compareBy<Map.Entry<Long, Long>> { it.value }.thenBy { it.key })
        val date = peak?.let {
            val (year, month, day) = civilFromDays(it.key)
            formatDateKey(year, month, day)
        }
        return Dashboard(report, Insights(devices, date, peak?.value ?: 0L))
    }

    fun formatDurationText(sec: Long): String {
        val s = max(0L, sec)
        if (s == 0L) return "0 分钟"
        if (s < 60L) return "< 1 分钟"
        val totalMinutes = s / 60L
        val hours = totalMinutes / 60L
        val mins = totalMinutes % 60L
        if (hours <= 0L) return "$mins 分钟"
        return if (mins > 0L) "$hours 小时 $mins 分钟" else "$hours 小时"
    }
}
