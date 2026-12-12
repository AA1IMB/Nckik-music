package com.nckik.music.data

import com.nckik.music.core.CustomTheme
import com.nckik.music.core.Lyrics
import com.nckik.music.core.ReplayGain
import com.nckik.music.core.RhythmEffects
import com.nckik.music.core.Theme
import com.nckik.music.sources.OnlineTrack
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

typealias ReplayGainTag = ReplayGain.Tags
typealias LyricLine = Lyrics.Line

internal val DEFAULT_ANDROID_CUSTOM_THEME = Theme.DEFAULT_CUSTOM_THEME.copy(
    rhythm = Theme.DEFAULT_CUSTOM_THEME.rhythm.copy(
        enabled = false,
        effects = RhythmEffects(ambient = false, bars = false, ring = false),
    ),
)

@Serializable
data class LocalTrack(
    val id: String,
    val uri: String,
    val title: String,
    val artist: String,
    val album: String,
    val durationSec: Double,
    val mimeType: String = "",
    val fileName: String = "",
    val relativePath: String = "",
    val fileSize: Long = 0L,
    val albumArtUri: String? = null,
    val sidecarLrcUri: String? = null,
    val replayGain: ReplayGainTag? = null,
    val startSec: Double? = null,
    val endSec: Double? = null,
    val cueSourceUri: String? = null,
    val cueTrackIndex: Int? = null,
    val sourceId: String = "local",
    val coverUrl: String? = null,
    val bvid: String? = null,
    val cid: Long? = null,
    val pageCount: Int = 1,
    val hash: String = "",
    val isTrial: Boolean = false,
    val playable: Boolean = true,
    val albumId: String? = null,
    val fee: Int? = null,
    val vip: Boolean = false,
) {
    val isOnline: Boolean
        get() = sourceId != "local" || id.startsWith("ne:") || id.startsWith("bil:") ||
            id.startsWith("qq:") || id.startsWith("kg:")
}

internal fun String.trackSourceId(): String = when (substringBefore(':', "")) {
    "ne" -> "netease"
    "bil" -> "bilibili"
    "qq" -> "qq"
    "kg" -> "kugou"
    else -> "local"
}

fun OnlineTrack.toPlayableTrack(): LocalTrack = LocalTrack(
    id = id, uri = "", title = title, artist = artist, album = album, durationSec = durationSec,
    sourceId = sourceId, coverUrl = coverUrl, bvid = bvid, cid = cid, pageCount = pageCount.coerceAtLeast(1),
    hash = hash.orEmpty(), isTrial = isTrial, playable = playable, albumId = albumId, fee = fee, vip = vip,
)

fun LocalTrack.toOnlineTrack(): OnlineTrack {
    val source = id.trackSourceId().takeUnless { it == "local" } ?: sourceId
    val platformId = id.substringAfter(':')
    return OnlineTrack(
        id = id, sourceId = source, title = title, artist = artist, album = album, durationSec = durationSec,
        coverUrl = coverUrl, playable = playable, isTrial = isTrial,
        bvid = bvid ?: platformId.substringBefore(':').takeIf { source == "bilibili" },
        cid = cid ?: platformId.substringAfter(':', "").toLongOrNull()?.takeIf { source == "bilibili" },
        pageCount = pageCount, albumId = albumId, fee = fee, vip = vip,
        hash = hash.ifBlank { platformId.takeIf { source == "kugou" }.orEmpty() }.ifBlank { null },
    )
}

internal fun LocalTrack.toTrackReference(): JsonObject = buildJsonObject {
    put("id", id)
    put("title", title)
    put("artist", artist)
    put("album", album)
    put("duration", durationSec)
    val source = toOnlineTrack().sourceId
    put("source", if (source == "qq") "qqapp" else source)
    coverUrl?.let { put("coverUrl", it) }
    albumId?.let { put("albumMid", it) }
}

internal fun JsonObject.toOnlinePlayableTrack(): LocalTrack? {
    fun field(key: String) = (get(key) as? JsonPrimitive)?.content.orEmpty()
    val id = field("id")
    val source = id.trackSourceId().takeUnless { it == "local" } ?: return null
    return LocalTrack(
        id = id, uri = "", title = field("title"), artist = field("artist"), album = field("album"),
        durationSec = field("duration").toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 } ?: 0.0,
        sourceId = source, coverUrl = field("coverUrl").ifBlank { null }, albumId = field("albumMid").ifBlank { null },
    )
}

@Serializable
data class AppSettingsState(
    val themeMode: String = "dark",
    val autoLat: Double = 31.2304,
    val autoLon: Double = 121.4737,
    val customTheme: CustomTheme = DEFAULT_ANDROID_CUSTOM_THEME,
    val replayGain: String = "off",
    val rgPreamp: Double = 0.0,
    val gapless: Boolean = true,
    val lowMotion: Boolean = false,
    val playMode: String = "seq",
    val safFolderUris: List<String> = emptyList(),
    val autoFallback: Boolean = true,
    val bilAutoLyric: Boolean = true,
    val streamQuality: String = "high",
    val lowLatencyAudio: Boolean = false,
    val liveUpdatesEnabled: Boolean = true,
    val glassStyle: String = "frosted",
)
