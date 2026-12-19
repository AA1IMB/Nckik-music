package com.nckik.music.storage

import android.content.Context
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

enum class StreamCacheLimit(val mb: Int, val label: String) {
    Off(0, "关闭"),
    Mb512(512, "512 MB"),
    Gb1(1024, "1 GB"),
    Gb2(2048, "2 GB");

    val maxBytes: Long get() = mb.toLong() * 1024L * 1024L

    companion object {
        fun fromMb(mb: Int): StreamCacheLimit =
            if (mb <= 0) Off else entries.firstOrNull { it.mb == mb } ?: Mb512
    }
}

fun onlineStreamCacheKey(trackId: String, quality: String): String {
    // 对分隔符转义，避免曲目标识和音质名称的边界发生歧义。
    fun escape(value: String) = value.replace("%", "%25").replace("|", "%7C")
    val input = escape(trackId) + "|" + escape(quality)
    val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray())
    val hex = "0123456789abcdef"
    return buildString {
        append("nckik_stream_v1:")
        for (byte in digest) {
            append(hex[(byte.toInt() and 0xff) ushr 4])
            append(hex[byte.toInt() and 0xf])
        }
    }
}

fun formatStorageBytes(bytes: Long): String {
    if (bytes < 1024L) return "${bytes.coerceAtLeast(0L)} B"
    val units = arrayOf("KB", "MB", "GB")
    var value = bytes / 1024.0
    var unit = 0
    while (value >= 1024 && unit < units.lastIndex) {
        value /= 1024
        unit++
    }
    return String.format(Locale.ROOT, "%.1f", value).removeSuffix(".0") + " " + units[unit]
}

internal fun isKeyedHttpRequest(key: String?, scheme: String?): Boolean =
    key != null && (scheme.equals("http", ignoreCase = true) || scheme.equals("https", ignoreCase = true))

/** 容量切换、统计和清理涉及磁盘操作，请在 IO 线程调用。 */
@androidx.annotation.OptIn(UnstableApi::class)
class OnlineAudioCacheStore(context: Context) {
    // 缓存由整个进程共享，只持有应用上下文。
    private val context = context.applicationContext
    private companion object {
        // 服务重建时，新旧实例也必须串行检查和操作同一目录。
        val directoryLock = Any()
    }

    private val cacheDir by lazy { File(context.cacheDir, "online_audio_cache") }
    private var limit = StreamCacheLimit.Mb512
    private var database: StandaloneDatabaseProvider? = null
    private var cache: SimpleCache? = null
    private val active = ConcurrentHashMap.newKeySet<StreamDataSource>()

    fun updateLimit(limit: StreamCacheLimit) {
        synchronized(directoryLock) {
            if (this.limit != limit) {
                closeCache()
                this.limit = limit
            }
            ensureCache()
        }
    }

    private fun ensureCache(): SimpleCache? {
        if (limit == StreamCacheLimit.Off) return null
        cache?.let { return it }
        return try {
            if (SimpleCache.isCacheFolderLocked(cacheDir) || Files.isSymbolicLink(cacheDir.toPath())) return null
            val provider = database ?: StandaloneDatabaseProvider(context).also { database = it }
            val instance = SimpleCache(cacheDir, LeastRecentlyUsedCacheEvictor(limit.maxBytes), provider)
            cache = instance
            instance.checkInitialization()
            instance
        } catch (_: Exception) {
            closeCache()
            null
        }
    }

    private fun closeCache() {
        active.forEach { it.detachCache() }
        runCatching { cache?.release() }
        cache = null
    }

    fun currentCacheBytes(): Long = synchronized(directoryLock) {
        cache?.cacheSpace ?: diskBytes(cacheDir)
    }

    private fun diskBytes(file: File): Long = when {
        Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS) -> file.length()
        Files.isDirectory(file.toPath(), LinkOption.NOFOLLOW_LINKS) -> file.listFiles()?.sumOf(::diskBytes) ?: 0L
        else -> 0L
    }

    fun clearCache(): Long = synchronized(directoryLock) {
        closeCache()
        if (SimpleCache.isCacheFolderLocked(cacheDir) || Files.isSymbolicLink(cacheDir.toPath())) return 0L
        val before = diskBytes(cacheDir)
        try {
            // 交给 Media3 同时删除缓存文件和对应的数据库索引。
            SimpleCache.delete(cacheDir, database)
            cacheDir.mkdirs()
            (before - diskBytes(cacheDir)).coerceAtLeast(0L)
        } finally {
            ensureCache()
        }
    }

    fun release() = synchronized(directoryLock) {
        limit = StreamCacheLimit.Off
        closeCache()
        runCatching { database?.close() }
        database = null
    }

    fun wrapHttpDataSourceFactory(upstream: DataSource.Factory): DataSource.Factory =
        DataSource.Factory { StreamDataSource(upstream) }

    private inner class StreamDataSource(private val upstream: DataSource.Factory) : DataSource {
        private val listeners = mutableSetOf<TransferListener>()
        private var source: DataSource? = null
        private var request: DataSpec? = null
        private var delivered = 0L
        private var length = C.LENGTH_UNSET.toLong()

        @Synchronized
        override fun addTransferListener(transferListener: TransferListener) {
            if (listeners.add(transferListener)) source?.addTransferListener(transferListener)
        }

        override fun open(dataSpec: DataSpec): Long {
            request = dataSpec
            delivered = 0L
            if (isKeyedHttpRequest(dataSpec.key, dataSpec.uri.scheme)) {
                synchronized(directoryLock) {
                    ensureCache()?.let { cache ->
                        source = CacheDataSource(
                            cache, upstream.createDataSource(), CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR,
                        )
                        active.add(this)
                    }
                }
            }
            // 网络操作不占用目录锁，切换容量只需等待各数据源当前的一次读写。
            return synchronized(this) {
                length = source?.let { cached ->
                    withCacheFallback {
                        listeners.forEach(cached::addTransferListener)
                        cached.open(dataSpec)
                    }
                } ?: openUpstream()
                length
            }
        }

        private fun openUpstream(): Long {
            val direct = upstream.createDataSource()
            source = direct
            listeners.forEach(direct::addTransferListener)
            return direct.open(checkNotNull(request).subrange(delivered))
        }

        // 忽略缓存错误标记仅影响后续请求，当前请求还要从已交付的位置继续。
        private inline fun <T : Any> withCacheFallback(block: () -> T): T? = try {
            block()
        } catch (error: Exception) {
            if (error !is Cache.CacheException && error !is FileDataSource.FileDataSourceException &&
                error !is android.database.SQLException && error !is SecurityException
            ) throw error
            detachCache()
            null
        }

        @Synchronized
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (delivered == this.length) return C.RESULT_END_OF_INPUT
            val cached = source as? CacheDataSource
            val count = cached?.let { withCacheFallback { it.read(buffer, offset, length) } } ?: run {
                if (source == null) openUpstream()
                checkNotNull(source).read(buffer, offset, length)
            }
            if (count > 0) delivered += count
            return count
        }

        @Synchronized
        override fun getUri(): Uri? = source?.uri ?: request?.uri

        @Synchronized
        override fun getResponseHeaders(): Map<String, List<String>> = source?.responseHeaders.orEmpty()

        @Synchronized
        fun detachCache() {
            if (this !in active) return
            // 关闭时仍可能提交最后一段缓存，完成后才能从活动集合中移除。
            runCatching { source?.close() }
            source = null
            active.remove(this)
        }

        @Synchronized
        override fun close() {
            request = null
            if (this in active) {
                detachCache()
            } else {
                val direct = source
                source = null
                direct?.close()
            }
        }
    }
}
