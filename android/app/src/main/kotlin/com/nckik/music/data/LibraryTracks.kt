package com.nckik.music.data

import com.nckik.music.audio.PlaybackUiState
import com.nckik.music.sources.WebDavIndexedTrack

fun LanTrackItem.playable(): LocalTrack {
    require(id.startsWith("lan:"))
    return LocalTrack(id, "", title, artist, album, duration, mimeType,
        startSec = startSec, endSec = endSec, sourceId = "lan", albumId = offlineAlbum,
        albumArtist = albumArtist, year = year, discNumber = discNumber.coerceAtLeast(0),
        sampleRate = sampleRate.coerceIn(0, 1536000), bitDepth = bitDepth.coerceIn(0, 64),
        trackNumber = trackNumber.takeIf { it > 0 }?.toString().orEmpty())
}

fun WebDavIndexedTrack.playable() = LocalTrack(id, "", title, artist, album, 0.0, mimeType,
    fileSize = fileSize, sourceId = "webdav")

private val pcTrack = Regex("lan:[a-f0-9]{24}|(?:ne|bil|qq|kg):[a-zA-Z0-9_:-]+")

internal fun PlaybackUiState.handoff(): LanHandoffPayload {
    require(currentIndex in queue.indices) { "手机当前没有播放队列" }
    require(queue.size <= 500) { "电脑最多接收 500 首曲目" }
    require(queue.all { pcTrack.matches(it.id) }) { "电脑仅支持电脑曲库和公共在线音源，请先移除其他曲目" }
    return LanHandoffPayload(exportedAt = System.currentTimeMillis(), playing = isPlaying,
        positionSec = positionSec, currentIndex = currentIndex, items = queue.map {
            LanHandoffItem(it.id, it.title, it.artist, it.album, it.durationSec,
                it.id.trackSourceId(), it.startSec, it.endSec)
        })
}

internal fun LanHandoffPayload.playableQueue(): List<LocalTrack> {
    require(currentIndex in items.indices && items.size <= 500 && positionSec.isFinite() && positionSec >= 0)
    return items.map {
        require(pcTrack.matches(it.id))
        LocalTrack(it.id, "", it.title.ifBlank { it.id }, it.artist, it.album, it.duration,
            startSec = it.startSec, endSec = it.endSec, sourceId = it.id.trackSourceId())
    }
}

internal fun LocalTrack.indexEntry(): com.nckik.music.core.LibraryTrack = mapOf(
    "id" to id, "track" to this, "title" to title, "artist" to artist, "album" to album,
    "sampleRate" to sampleRate, "bitDepth" to bitDepth, "codec" to codec,
    "offlineAlbum" to albumId.takeIf { isPcCopy }, "albumArtist" to albumArtist,
    "discNumber" to if (isPcCopy) discNumber.coerceAtLeast(1) else discNumber,
    "trackNumber" to trackNumber.substringBefore('/').toIntOrNull(), "year" to year,
    "duration" to durationSec, "folderPath" to folderPath.ifBlank { "根目录" }, "filePath" to "$folderPath/$fileName",
    "hasCover" to (albumArtUri != null || coverUrl != null),
)
