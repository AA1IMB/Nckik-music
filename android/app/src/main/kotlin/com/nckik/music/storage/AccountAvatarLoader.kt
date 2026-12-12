package com.nckik.music.storage

import android.graphics.Bitmap
import android.util.LruCache
import com.nckik.music.sources.coverUrl
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

object AccountAvatarLoader {
    private val cache = object : LruCache<String, Bitmap>(12 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }

    internal fun cached(url: String): Bitmap? = cache.get(url)

    suspend fun load(avatarUrl: String): Bitmap? = withContext(Dispatchers.IO) {
        val url = avatarUrl.coverUrl() ?: return@withContext null
        cached(url) ?: RemoteArtworkLoader.load(url, 360)?.also { cache.put(url, it) }
    }
}
