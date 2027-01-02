package com.nckik.music.data

import com.nckik.music.core.Peq
import com.nckik.music.core.PeqConfig
import com.nckik.music.audio.UsbExclusiveMode
import com.nckik.music.storage.StreamCacheLimit
import com.nckik.music.storage.CustomBackdropConfig
import com.nckik.music.audio.DesktopLyricConfig
import com.nckik.music.audio.UnplayableTrackAction
import com.nckik.music.audio.normalizeLyricOffsetSec
import com.nckik.music.audio.normalized
import com.nckik.music.core.CustomTheme
import com.nckik.music.core.Lyrics
import com.nckik.music.core.ReplayGain
import com.nckik.music.core.RhythmEffects
import com.nckik.music.core.Theme
import com.nckik.music.sources.NavidromeServerConfig
import com.nckik.music.sources.WebDavServerConfig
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
    val sampleRate: Int = 0,
    val bitDepth: Int = 0,
    val codec: String = "",
    val year: String = "",
    val trackNumber: String = "",
    val folderPath: String = relativePath,
    val tagRevision: Long = 0,
    val localGainOnly: Boolean = false,
    val radioItem: Boolean = false,
    val libraryAddedAt: Long = 0,
    val sidecarTranslationUri: String? = null,
    val albumArtist: String = "",
    val discNumber: Int = 0,
    val offlineOwner: String = "",
    // 多源搜索选定的来源随队列断点恢复。
    val sourceLocked: Boolean = false,
    @kotlinx.serialization.Transient val performers: List<com.nckik.music.sources.ArtistIdentity> = emptyList(),
    // 仅在当前播放服务内标识同曲的不同位置，不进入备份、曲库文件和接力数据。
    @kotlinx.serialization.Transient val queueEntryId: Long = 0L,
) {
    val isPcCopy: Boolean
        get() = id.startsWith("pcfile:")

    val isOnline: Boolean
        get() = sourceId != "local" || id.trackSourceId() != "local"
}

internal fun String.trackSourceId(): String = when (substringBefore(':', "")) {
    "lan" -> "lan"
    "nd" -> "navidrome"
    "wd" -> "webdav"
    "ne" -> "netease"
    "bil" -> "bilibili"
    "qq" -> "qq"
    "kg" -> "kugou"
    else -> "local"
}

internal val String.isPrivateTrack: Boolean
    get() = startsWith("lan:") || startsWith("nd:") || startsWith("wd:")

fun OnlineTrack.toPlayableTrack(): LocalTrack = LocalTrack(
    id = id, uri = "", title = title, artist = artist, album = album, durationSec = durationSec,
    sourceId = sourceId, coverUrl = coverUrl.takeUnless { id.isPrivateTrack }, bvid = bvid, cid = cid, pageCount = pageCount.coerceAtLeast(1),
    hash = hash.orEmpty(), performers = performers, isTrial = isTrial, playable = playable, albumId = albumId, fee = fee, vip = vip,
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
    if (!id.isPrivateTrack) coverUrl?.let { put("coverUrl", it) }
    albumId?.let { put("albumMid", it) }
}

internal fun JsonObject.toOnlinePlayableTrack(): LocalTrack? {
    fun field(key: String) = (get(key) as? JsonPrimitive)?.content.orEmpty()
    val id = field("id")
    val source = id.trackSourceId().takeUnless { it == "local" } ?: return null
    return LocalTrack(
        id = id, uri = "", title = field("title"), artist = field("artist"), album = field("album"),
        durationSec = field("duration").toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 } ?: 0.0,
        sourceId = source, coverUrl = field("coverUrl").takeUnless { id.isPrivateTrack || it.isBlank() }, albumId = field("albumMid").ifBlank { null },
    )
}

@Serializable
data class AppSettingsState(
    val themeMode: String = "dark",
    val autoLat: Double = 31.2304,
    val autoLon: Double = 121.4737,
    val customTheme: CustomTheme = DEFAULT_ANDROID_CUSTOM_THEME,
    val replayGain: String = "off",
    val peq: PeqConfig = PeqConfig(),
    val rgTargetLufs: Int = -18,
    val crossfadeSec: Int = 0,
    val radioEnabled: Boolean = false,
    // 旧版本只有电台自启选择，首次加载时沿用它决定总开关。
    val startupAutoplay: Boolean = radioEnabled,
    val radioSource: String = "follow",
    val radioMode: String = "recommend",
    val radioDiscovery: Int = 30,
    val searchSources: Set<String> = setOf("netease", "bilibili"),
    val fadeOnPause: Boolean = true,
    val crossfadeSameAlbumGapless: Boolean = true,
    val deviceProfilesEnabled: Boolean = true,
    val deviceSafeVolumeCap: Boolean = true,
    val deviceSafeVolumeMax: Double = 0.45,
    val deviceProfiles: JsonObject = JsonObject(emptyMap()),
    val rgPreamp: Double = 0.0,
    val gapless: Boolean = true,
    val lowMotion: Boolean = false,
    val flowingLight: Boolean = false,
    val flowStrength: Int = 34,
    val flowBlur: Int = 100,
    val flowSpeed: Int = 100,
    val lyricSpeed: Int = 100,
    val notificationLyrics: Boolean = false,
    val lyricFill: String = "",
    val wholeLineLrc: Boolean = true,
    val playMode: String = "seq",
    val safFolderUris: List<String> = emptyList(),
    val autoFallback: Boolean = true,
    val bilAutoLyric: Boolean = true,
    val streamQuality: String = "high",
    val lowLatencyAudio: Boolean = false,
    val usbExclusiveMode: String = UsbExclusiveMode.Off.id,
    // 手动关闭后，即使系统重新枚举耳机，也不允许设备记忆重新开启独占。
    val usbExclusiveBlocked: Boolean = false,
    val streamCacheLimitMb: Int = StreamCacheLimit.Mb512.mb,
    val customBackdrop: CustomBackdropConfig = CustomBackdropConfig(),
    val liveUpdatesEnabled: Boolean = true,
    val glassStyle: String = "frosted",
    val liquidLevel: Int = 65,
    val glassScope: String = "all",
    val glassAreas: Set<String> = setOf("dock", "player"),
    val glassQuality: String = "auto",
    val unplayableAction: String = "",
    val customFontName: String = "",
    val customFontFile: String = "",
    val customFontRevision: Long = 0L,
    val desktopLyrics: DesktopLyricConfig = DesktopLyricConfig(),
    val lyricScale: Int = 100,
    val lyricSpacing: Int = 100,
    val lyricShowRoma: Boolean = false,
    val lyricShowTranslation: Boolean = true,
    val lanServer: LanServerConfig = LanServerConfig(),
    val navidrome: NavidromeServerConfig = NavidromeServerConfig(),
    val webdav: WebDavServerConfig = WebDavServerConfig(),
    val lyricOffsets: Map<String, Double> = emptyMap(),
    val backupIncludeStats: Boolean = true,
) {
    internal fun withUsbExclusive(enabled: Boolean) = copy(
        usbExclusiveMode = if (enabled) UsbExclusiveMode.Auto.id else UsbExclusiveMode.Off.id,
        usbExclusiveBlocked = !enabled,
    )

    // 旧版的两种手动模式都视为已开启，具体路径交给播放器按设备与格式协商。
    val usbExclusive: UsbExclusiveMode get() = when {
        usbExclusiveBlocked -> UsbExclusiveMode.Off
        UsbExclusiveMode.fromId(usbExclusiveMode) == UsbExclusiveMode.Off -> UsbExclusiveMode.Off
        else -> UsbExclusiveMode.Auto
    }
    val streamCacheLimit: StreamCacheLimit get() = StreamCacheLimit.fromMb(streamCacheLimitMb)
    val trackAction: UnplayableTrackAction
        get() = UnplayableTrackAction.fromSetting(unplayableAction, autoFallback)

    internal fun withTrackAction(action: UnplayableTrackAction) =
        copy(unplayableAction = action.id, autoFallback = action == UnplayableTrackAction.Fallback)

    fun liquidIn(area: String) = when (glassScope) {
        "dock" -> area == "dock"
        "custom" -> area in glassAreas
        else -> true
    }

    internal fun normalizedSettings() = copy(
        glassScope = glassScope.takeIf { it in setOf("dock", "custom", "all") } ?: "all",
        glassQuality = glassQuality.takeIf { it in setOf("auto", "standard", "high") } ?: "auto",
        liquidLevel = liquidLevel.coerceIn(0, 100),
        peq = Peq.normalizePeqConfig(peq),
        rgTargetLufs = if (rgTargetLufs == -14) -14 else -18,
        crossfadeSec = crossfadeSec.coerceIn(0, 6),
        deviceSafeVolumeMax = deviceSafeVolumeMax.coerceIn(.15, 1.0),
        deviceProfiles = com.nckik.music.core.DeviceProfiles.normalizeDeviceProfiles(
            deviceProfiles, JsonObject(Peq.normalizePeqConfig(peq).devicePresets.mapValues { JsonPrimitive(it.value) }),
        ),
        usbExclusiveMode = usbExclusive.id,
        streamCacheLimitMb = streamCacheLimit.mb,
        customBackdrop = customBackdrop.normalized(),
        autoFallback = trackAction == UnplayableTrackAction.Fallback,
        flowStrength = flowStrength.coerceIn(15, 50),
        flowBlur = flowBlur.coerceIn(60, 140),
        flowSpeed = flowSpeed.coerceIn(0, 200),
        lyricSpeed = lyricSpeed.coerceIn(50, 150),
        lyricFill = if (lyricFill == "cover") lyricFill else com.nckik.music.audio.normalizeDesktopLyricHex(lyricFill),
        lyricScale = lyricScale.coerceIn(80, 140),
        lyricSpacing = lyricSpacing.coerceIn(70, 160),
        desktopLyrics = desktopLyrics.normalized(),
        lyricOffsets = mergeLyricOffsets(emptyMap(), lyricOffsets),
    )
}

// 按最近调整顺序写入 JSON。覆盖旧值时移到末尾，归零直接移除。
internal fun mergeLyricOffsets(
    current: Map<String, Double>,
    updates: Map<String, Double>,
): Map<String, Double> {
    val offsets = LinkedHashMap(current)
    for ((id, raw) in updates) {
        if (id.isBlank()) continue
        val offset = normalizeLyricOffsetSec(raw)
        offsets.remove(id)
        if (offset != 0.0) offsets[id] = offset
    }
    while (offsets.size > 200) offsets.remove(offsets.keys.first())
    return offsets
}
