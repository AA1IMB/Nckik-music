package com.nckik.music.data

import com.nckik.music.core.OfflineAlbumDiff
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

internal val lanKey = Regex("lan:[a-f0-9]{24}")
private val hashPattern = Regex("[a-f0-9]{64}")
private val copyPattern = Regex("pcfile:[a-f0-9]{64}:[a-f0-9]{24}")

@Serializable
internal data class LanOfflineAlbumMeta(
    val albumKey: String, val album: String = "", val albumArtist: String = "", val year: String = "",
    val total: Int = 0, val revision: String = ""
)

@Serializable
internal data class LanOfflineAlbumTrack(
    val id: String, val title: String, val size: Long, val etag: String, val sha256: String, val ext: String,
    val artist: String = "", val album: String = "", val duration: Double = 0.0, val mimeType: String = "",
    val hasCover: Boolean = false, val hasLyrics: Boolean = false, val canSave: Boolean = false,
    val offlineAlbum: String = "", val albumArtist: String = "", val year: String = "",
    val discNumber: Int = 0, val trackNumber: Int = 0, val sampleRate: Int = 0, val bitDepth: Int = 0,
    val startSec: Double? = null, val endSec: Double? = null
) {
    fun pcItem() = OfflineAlbumDiff.PcItem(id, size, sha256, ext, etag, title, artist, album, discNumber, trackNumber)
    fun playable() = LanTrackItem(id, title, artist, album, duration, mimeType, hasCover = hasCover,
        hasLyrics = hasLyrics, canSave = canSave, offlineAlbum = offlineAlbum, albumArtist = albumArtist,
        year = year, discNumber = discNumber, trackNumber = trackNumber, sampleRate = sampleRate, bitDepth = bitDepth).playable()

    fun verify(info: OfflineManifest) {
        if (info != OfflineManifest(size, etag, sha256, ext))
            throw LanTransferException("电脑文件已变化，请重新核对", stopBatch = true)
    }
}

@Serializable
internal data class LanOfflineAlbumResponse(val album: LanOfflineAlbumMeta, val items: List<LanOfflineAlbumTrack>) {
    fun validated(key: String) = apply {
        require(album.albumKey == key && items.isNotEmpty() && items.size == album.total)
        require(items.distinctBy { it.id }.size == items.size)
        require(items.all {
            it.canSave && it.offlineAlbum == key && lanKey.matches(it.id) && it.size > 0 &&
                hashPattern.matches(it.sha256) && it.etag.length == 66 && it.etag.first() == '"' &&
                it.etag.last() == '"' && hashPattern.matches(it.etag.substring(1, 65)) &&
                (it.startSec ?: 0.0) == 0.0 && it.endSec == null
        })
    }
}

internal class AlbumUnavailable(val code: String, message: String) : Exception(message)

internal fun albumError(status: Int, offline: String? = null) = when (status) {
    403 -> AlbumUnavailable("FORBIDDEN", if (offline == "disabled") "请在电脑端打开『允许保存到手机』，暂时无法核对"
        else "电脑端拒绝访问，暂时无法核对")
    404 -> AlbumUnavailable("ALBUM_NOT_FOUND", "未在电脑授权曲库中找到对应专辑，暂时无法核对")
    503 -> AlbumUnavailable("DIR_UNAVAILABLE", "电脑目录或文件暂不可用，暂时无法核对")
    409 -> AlbumUnavailable("FILE_CHANGED", "电脑文件正在修改，暂时无法核对，请稍后重试")
    429 -> AlbumUnavailable("BUSY", "电脑正在核对其他专辑，请稍后重试")
    else -> AlbumUnavailable("PC_OFFLINE", "无法连接电脑，暂时无法核对")
}

internal data class OfflineAlbumCheckResult(
    val albumTitle: String, val albumKey: String, val owner: String, val diff: OfflineAlbumDiff.Diff,
    val pcTracksById: Map<String, LanOfflineAlbumTrack>, val phoneTracksById: Map<String, LocalTrack>
) {
    val defaultSelectedIds = diff.defaultSelectedIds.toSet()
}

internal fun checkOfflineAlbumDiff(
    dir: File, tracks: List<LocalTrack>, pc: LanLinkTarget?,
    info: (LanLinkTarget) -> LanLinkInfo = LanLinkClient::fetchInfo,
    fetch: (LanLinkTarget, String) -> LanOfflineAlbumResponse = LanLinkClient::offlineAlbum
): OfflineAlbumCheckResult {
    val key = tracks.firstOrNull()?.albumId.orEmpty()
    val owners = tracks.map {
        it.offlineOwner.takeIf { owner -> owner.isNotBlank() && it.albumId == key && it.isPcCopy &&
            !it.isOnline && copyPattern.matches(it.id) && it.startSec == null && it.endSec == null }
    }
    val owner = pc?.pin
    fun validate(online: Boolean, supported: Boolean) {
        val check = OfflineAlbumDiff.checkDiffPreconditions(key, owners, owner, supported, online)
        if (!check.ok) throw AlbumUnavailable(check.code!!, check.message!! +
            if (check.code == "LEGACY_PC") "，可前往「电脑曲库」保存" else "")
    }
    validate(pc != null, true)
    val server = try {
        info(requireNotNull(pc))
    } catch (e: LanTransferException) {
        if (e.message?.contains("拒绝访问") == true) throw albumError(403)
        null
    } catch (_: java.io.IOException) {
        null
    }
    validate(server != null, "offline-album-diff" in server?.capabilities.orEmpty())
    val response = try {
        fetch(requireNotNull(pc), key).validated(key)
    } catch (_: java.io.IOException) {
        throw albumError(0)
    } catch (_: IllegalArgumentException) {
        throw AlbumUnavailable("INVALID", "电脑清单无效，暂时无法核对")
    }
    val copies = tracks.map { t ->
        val exists = File(dir, t.fileName).let { it.isFile && it.length() == t.fileSize && t.fileSize > 0 }
        OfflineAlbumDiff.PhoneCopy(t.id, t.fileSize, t.fileName.substringAfterLast('.'), exists,
            title = t.title, artist = t.artist, album = t.album, discNumber = t.discNumber,
            trackNumber = t.trackNumber.toIntOrNull() ?: 0)
    }
    val diff = OfflineAlbumDiff.classifyOfflineAlbumDiff(response.items.map { it.pcItem() }, copies)
    return OfflineAlbumCheckResult(response.album.album, key, pc.pin, diff,
        response.items.associateBy { it.id }, tracks.associateBy { it.id })
}

internal data class PendingOfflineReplacement(val old: LocalTrack, val newTrack: LocalTrack) {
    val oldTrackId get() = old.id
    fun ready(library: List<LocalTrack>, activeId: String?) = activeId != oldTrackId && old in library
}

internal fun replaceOfflineReferences(lists: JsonObject, old: LocalTrack, saved: LocalTrack): JsonObject {
    fun JsonObject.mapRows(key: String, transform: (JsonObject) -> JsonObject): JsonObject {
        val rows = this[key] as? JsonArray ?: return this
        return JsonObject(this + (key to JsonArray(rows.map { if (it is JsonObject) transform(it) else it })))
    }
    fun update(row: JsonObject) = if (row["id"] == JsonPrimitive(old.id))
        JsonObject(row + saved.toTrackReference()) else row
    return lists.mapRows("favorites", ::update).mapRows("history", ::update).mapRows("playlists") { it.mapRows("tracks", ::update) }
}

internal suspend fun syncOfflineAlbum(
    check: OfflineAlbumCheckResult, ids: Set<String>, confirmed: Boolean,
    transfer: suspend (LanOfflineAlbumTrack, LocalTrack?, Int, Int) -> Boolean
): String {
    val selection = OfflineAlbumDiff.summarizeSelection(check.diff, ids)
    if (selection.selectedIds.isEmpty()) return "无需传输"
    require(!selection.needsOverwriteConfirm || confirmed) { "请先确认更新已有文件" }
    val entries = (check.diff.changed + check.diff.missing).associateBy { it.pcTrackId }
    var filled = 0
    var updated = 0
    val deferred = mutableListOf<String>()
    var failed = 0
    var error = ""
    for ((index, id) in selection.selectedIds.withIndex()) {
        val item = check.pcTracksById.getValue(id)
        val old = entries[id]?.phone?.let { check.phoneTracksById.getValue(it.id) }
        try {
            if (transfer(item, old, index + 1, selection.selectedIds.size)) deferred += item.title
            else if (id in selection.changedIds) updated++ else filled++
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failed++
            error = if (e is LanTransferException) e.message.orEmpty() else "保存失败，请检查连接和手机空间"
            if (e !is LanTransferException || e.stopBatch) break
        }
    }
    val skipped = selection.selectedIds.size - filled - updated - deferred.size - failed
    return buildString {
        append("补齐 $filled 首 · 更新 $updated 首\n延后替换 ${deferred.size} 首 · 失败 $failed 首")
        if (skipped > 0) append(" · 未传输 $skipped 首")
        if (failed > 0) append("\n$error，已保留原有副本")
        deferred.forEach { append("\n《$it》已校验完成，将在切歌或停止后切换为新版") }
    }
}
