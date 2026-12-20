package com.nckik.music.ui.components

import android.content.Context
import android.graphics.Bitmap
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.LocalTrack
import com.nckik.music.storage.AccountAvatarLoader
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

@Composable
internal fun RemoteCoverThumbnail(
    url: String?,
    modifier: Modifier = Modifier,
    tracks: List<LocalTrack> = emptyList(),
    placeholder: @Composable () -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val tracksKey = remember(tracks) { tracks.firstOrNull()?.let { "${it.id}|${it.coverUrl}|${it.albumArtUri}|${it.tagRevision}" } }
    var cover by remember(url, tracksKey) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(url, tracksKey) {
        // 封面与头像共用 HTTPS 下载、缩略图参数、重定向和位图 LRU 缓存。
        cover = (url?.takeIf(String::isNotBlank)?.let { AccountAvatarLoader.load(it) }
            ?: firstTrackArtwork(context, tracks))?.asImageBitmap()
    }
    Box(modifier, contentAlignment = Alignment.Center) {
        val image = cover
        if (image == null) placeholder() else {
            Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop,
                filterQuality = FilterQuality.Medium)
        }
    }
}

private suspend fun firstTrackArtwork(context: Context, tracks: List<LocalTrack>): Bitmap? =
    withContext(Dispatchers.IO) {
        for (track in tracks) {
            currentCoroutineContext().ensureActive()
            val local = if (track.uri.isNotBlank() || !track.albumArtUri.isNullOrBlank()) {
                val key = LocalArtworkKey(track.uri + "|" + track.tagRevision, track.albumArtUri, track.fileSize)
                val result = localArtwork.get(key) ?: LocalArtwork(LocalLibraryScanner.loadCoverBitmap(context, track, 256))
                    .also { localArtwork.put(key, it) }
                result.bitmap
            } else null
            val bitmap = local ?: track.coverUrl?.takeIf(String::isNotBlank)?.let { AccountAvatarLoader.load(it) }
            if (bitmap != null) return@withContext bitmap
        }
        null
    }

private data class LocalArtworkKey(val uri: String, val albumArtUri: String?, val fileSize: Long)
private data class LocalArtwork(val bitmap: Bitmap?)
private val localArtwork = object : LruCache<LocalArtworkKey, LocalArtwork>(8 * 1024) {
    override fun sizeOf(key: LocalArtworkKey, value: LocalArtwork): Int =
        ((value.bitmap?.allocationByteCount ?: 0) / 1024).coerceAtLeast(1)
}
