package com.nckik.music.data

import android.content.Context
import android.net.Uri
import com.nckik.music.core.FavoriteAlbums
import com.nckik.music.core.LibraryTrack
import com.nckik.music.storage.AccountsDisplayState
import java.io.File
import java.security.MessageDigest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private fun String.albumDigest() = MessageDigest.getInstance("SHA-256").digest(toByteArray())
    .joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }

internal fun activeFavoriteAlbumScopes(accounts: AccountsDisplayState, settings: AppSettingsState = AppSettingsState()) = buildMap {
    put("local", "local")
    for (id in listOf("netease", "qq", "kugou")) {
        val profile = accounts.profiles[id] ?: continue
        val uid = profile.uid.trim().replaceFirst(Regex("^(ne|netease|qqapp|qq|kugou):"), "")
        val source = if (id == "qq") "qqapp" else id
        if (profile.loggedIn && uid != "0" && uid.matches(Regex("[a-zA-Z0-9_.-]{1,128}"))) put(source, "$source:$uid")
    }
    fun digest(vararg fields: String?) = Json.encodeToString(fields.toList()).albumDigest()
    with(settings.navidrome) {
        if (enabled && serverUrl.isNotBlank()) put("navidrome", "navidrome:${digest(serverUrl, username, null)}")
    }
    with(settings.webdav) {
        if (enabled && serverUrl.isNotBlank()) put("webdav", "webdav:${digest(serverUrl, username, rootPath)}")
    }
}

internal fun FavoriteAlbums.Store.withAlbumScopes(active: Map<String, String>): FavoriteAlbums.Store =
    copy(lastScopes = lastScopes + (active - "local"))

internal fun FavoriteAlbums.Store.withoutAlbum(key: String, now: Long) =
    copy(items = items.filterNot { it["key"] == key }, updatedAt = now)

internal fun FavoriteAlbums.Store.restoreAlbum(record: LibraryTrack, now: Long) =
    copy(items = items + listOf(record), updatedAt = now)

internal fun LocalTrack.favoriteAlbumEntry(scope: String? = null): LibraryTrack {
    val source = toOnlineTrack().sourceId.let { if (it == "qq") "qqapp" else it }
    // MediaStore 和文档树以地址作编号，只保留可重复计算的本机摘要。
    val ref = if (source == "local" && "://" in id) "local:" + id.albumDigest() else id
    return mapOf("track" to this, "id" to ref, "source" to source, "accountScope" to scope,
        "album" to album, "albumArtist" to albumArtist, "artist" to artist, "albumId" to albumId,
        "year" to year, "coverUrl" to coverUrl, "title" to title, "durationSec" to durationSec,
        "isPcCopy" to isPcCopy, "discNumber" to discNumber, "trackNumber" to trackNumber.ifBlank { cueTrackIndex?.toString().orEmpty() },
        "playable" to (playable && (isOnline || uri.isNotBlank())), "isTrial" to isTrial)
}

internal fun LibraryTrack.albumText(key: String) = this[key]?.toString().orEmpty()
internal fun LibraryTrack.albumTitle() = listOf(albumText("album"), albumText("version")).filter(String::isNotBlank).joinToString(" · ")
internal fun LibraryTrack.albumRefs() = (get("trackRefs") as? List<*>)?.filterIsInstance<Map<*, *>>().orEmpty()

internal fun LibraryTrack.albumSeed(ref: Map<*, *> = emptyMap<Any, Any>()) = LocalTrack(
    ref["id"] as? String ?: "", "", ref["title"] as? String ?: "", ref["artist"] as? String ?: albumText("albumArtist"),
    albumText("album"), (ref["durationSec"] as? Number)?.toDouble() ?: 0.0,
    sourceId = albumText("source").let { if (it == "qqapp") "qq" else it },
    albumId = albumText("albumId").ifBlank { null }, albumArtist = albumText("albumArtist"), year = albumText("year"),
    coverUrl = albumText("coverUrl").ifBlank { null }, playable = false,
    discNumber = ref["discNumber"].toString().toIntOrNull() ?: 0, trackNumber = ref["trackNumber"] as? String ?: "")

// 只在后台核对命中的文件，避免逐张卡片打开整个曲库。
internal fun LocalTrack.checkedAlbumTrack(context: Context): LocalTrack {
    if (isOnline || !playable) return this
    val readable = runCatching {
        val address = Uri.parse(uri)
        when (address.scheme) {
            "file", null -> File(address.path ?: "").let { it.isFile && it.canRead() }
            "content" -> context.contentResolver.openFileDescriptor(address, "r")?.use { true } == true
            else -> false
        }
    }.getOrDefault(false)
    return if (readable) this else copy(playable = false)
}

internal fun resolveSavedLocalAlbum(context: Context, record: LibraryTrack, entries: List<LibraryTrack>): FavoriteAlbums.Resolution {
    val result = FavoriteAlbums.resolveLocalAlbum(record, entries)
    val checked = result.tracks.map { (it["track"] as LocalTrack).checkedAlbumTrack(context).favoriteAlbumEntry() }
    val playable = checked.count(FavoriteAlbums::playable)
    return result.copy(tracks = checked, playableCount = playable, unplayableCount = checked.size - playable)
}
