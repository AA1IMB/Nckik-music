package com.nckik.music.data

import com.nckik.music.core.PlaylistCodec
import com.nckik.music.sources.LyricSearchCandidate
import com.nckik.music.sources.ResolvedLyrics
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put

@Serializable
data class LyricMatch(
    val lyrics: ResolvedLyrics = ResolvedLyrics(),
    val trackId: String? = null,
    val candidateId: String? = null,
    val candidateTitle: String? = null,
    val candidateArtist: String? = null,
    val sourceLabel: String? = null,
    val saveTr: Boolean = true,
    val cleared: Boolean = false,
    val updatedAtMs: Long = System.currentTimeMillis(),
)

enum class BindingSaveResult { SAVED, STALE, IO_FAILED }

internal fun lyricDigest(value: String): String =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

/** 每首歌单独原子写入。文件时间记录最近访问，记录内的时间只在用户修改配词时更新。仅在后台线程使用。 */
class LyricMatchStore(filesDir: File, private val capacity: Int = 500) {
    private val directory = File(filesDir, "lyric_matches")
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }
    private var lastAccess = 0L

    init {
        require(capacity > 0)
    }

    private fun file(trackId: String) = File(directory, "${lyricDigest(trackId)}.json")

    @Synchronized
    fun load(trackId: String): LyricMatch? {
        val target = file(trackId)
        if (!target.isFile) return null
        val entry = try {
            json.decodeFromString(LyricMatch.serializer(), target.readText())
        } catch (_: IOException) {
            return null
        } catch (_: SerializationException) {
            return null
        }
        touch(target)
        return entry
    }

    @Synchronized
    fun hasEntry(trackId: String): Boolean = file(trackId).isFile

    fun saveMatch(trackId: String, lyrics: ResolvedLyrics, candidate: LyricSearchCandidate? = null) {
        require(lyrics.lrc.isNotBlank() || lyrics.yrc.isNotBlank())
        write(trackId, LyricMatch(
            lyrics = lyrics, trackId = trackId, candidateId = candidate?.track?.id,
            candidateTitle = candidate?.track?.title, candidateArtist = candidate?.track?.artist,
            sourceLabel = candidate?.sourceLabel,
        ))
    }

    @Synchronized
    fun saveResolvedForBinding(trackId: String, binding: LyricMatch, lyrics: ResolvedLyrics): BindingSaveResult {
        if (lyrics.lrc.isBlank() && lyrics.yrc.isBlank()) return BindingSaveResult.STALE
        val current = loadWithoutTouch(trackId) ?: return BindingSaveResult.STALE
        // 仅当磁盘记录仍与发起懒加载时的绑定完全一致（含 saveTr）时才回写，防止过期请求覆盖用户新配词或清除操作。
        if (current.cleared ||
            current.candidateId != binding.candidateId ||
            current.updatedAtMs != binding.updatedAtMs ||
            current.saveTr != binding.saveTr
        ) {
            return BindingSaveResult.STALE
        }
        return try {
            write(trackId, current.copy(trackId = trackId, lyrics = lyrics, cleared = false))
            BindingSaveResult.SAVED
        } catch (_: IOException) {
            // 磁盘空间不足等 I/O 失败仅跳过持久化缓存，不影响本次正常播放展示歌词。
            BindingSaveResult.IO_FAILED
        }
    }

    fun saveCleared(trackId: String) = write(trackId, LyricMatch(trackId = trackId, cleared = true))

    @Synchronized
    fun exportBindings(knownTrackIds: Collection<String> = emptyList(), strict: Boolean = false): JsonObject {
        val digestToId = if (knownTrackIds.isEmpty()) emptyMap() else knownTrackIds.associateBy(::lyricDigest)
        return PlaylistCodec.normalizeLyricBindings(buildJsonObject {
            fun unreadable(): Nothing = throw LanTransferException("无法读取手机配词，已暂停同步。请检查存储或恢复备份。")
            val files = directory.listFiles { file -> file.extension == "json" }
            if (strict && files == null && !Files.notExists(directory.toPath())) unreadable()
            for (target in files.orEmpty()) {
                val entry = try {
                    json.decodeFromString(LyricMatch.serializer(), target.readText())
                } catch (_: IOException) {
                    if (strict) unreadable()
                    continue
                } catch (_: SerializationException) {
                    if (strict) unreadable()
                    continue
                }
                // 兼容早期未落盘 trackId 的配词记录：按文件名摘要反查已知曲目 ID 并回填迁移。
                val key = entry.trackId?.takeIf(String::isNotBlank)
                    ?: digestToId[target.nameWithoutExtension]?.also { resolvedId ->
                        write(resolvedId, entry.copy(trackId = resolvedId))
                    }
                    ?: continue
                val row = if (entry.cleared) {
                    buildJsonObject {
                        put("disabled", true)
                        put("updatedAt", entry.updatedAtMs)
                    }
                } else {
                    val candId = entry.candidateId?.takeIf(String::isNotBlank) ?: continue
                    buildJsonObject {
                        put("key", candId)
                        put("saveTr", entry.saveTr)
                        put("title", entry.candidateTitle.orEmpty())
                        put("artist", entry.candidateArtist.orEmpty())
                        put("sourceLabel", entry.sourceLabel.orEmpty())
                        put("updatedAt", entry.updatedAtMs)
                    }
                }
                PlaylistCodec.normalizeLyricBinding(row)?.let { put(key, it) }
            }
        }, allowLocalPath = true)
    }

    @Synchronized
    fun importBindings(bindings: JsonObject, updatedOut: MutableSet<String>? = null): Set<String> =
        importBindingsInternal(bindings, evict = true, updatedOut = updatedOut)

    // 已确认的同步按用户选择覆盖，不依赖两台设备的时钟；本地手动导入且无法移植的歌词不被替换。
    @Synchronized
    internal fun syncBindings(before: JsonObject, after: JsonObject, save: () -> Unit) {
        val ids = (before.keys + after.keys).filter { before[it] != after[it] }
        if (ids.isEmpty()) { save(); return }
        if (exportBindings(strict = true) != before) throw LanTransferException("配词已变更，请重新预览")
        val originals = ids.associateWith { id ->
            val item = loadWithoutTouch(id)
            if (id !in before && file(id).exists()) throw LanTransferException("本机有独立歌词，请暂时跳过这首歌的配词")
            item
        }
        val size = entries().size + ids.count { it !in before } - ids.count { it !in after }
        if (size > capacity) throw LanTransferException("配词已达上限，请减少同步范围后重试")
        try {
            for (id in ids) {
                if (id !in after) remove(id)
                else {
                    val row = after.getValue(id).let { it as JsonObject }
                    val time = maxOf(System.currentTimeMillis(), originals[id]?.updatedAtMs ?: 0L)
                    val incoming = JsonObject(row + ("updatedAt" to JsonPrimitive(time)))
                    check(id in importBindingsInternal(JsonObject(mapOf(id to incoming)), false, null))
                }
            }
            save()
        } catch (e: Exception) {
            originals.forEach { (id, old) -> if (old == null) remove(id) else write(id, old, evict = false) }
            throw e
        }
    }

    private fun importBindingsInternal(
        bindings: JsonObject,
        evict: Boolean,
        updatedOut: MutableSet<String>?,
    ): Set<String> {
        val cleaned = PlaylistCodec.normalizeLyricBindings(bindings, allowLocalPath = true)
        val updated = linkedSetOf<String>()
        for ((trackId, raw) in cleaned) {
            val row = raw as? JsonObject ?: continue
            val incomingTime = (row["updatedAt"] as? JsonPrimitive)?.doubleOrNull?.toLong()?.coerceAtLeast(0L) ?: 0L
            val existing = loadWithoutTouch(trackId)
            if (existing != null && incomingTime < existing.updatedAtMs) continue
            val disabled = (row["disabled"] as? JsonPrimitive)?.booleanOrNull == true
            if (disabled) {
                write(trackId, LyricMatch(trackId = trackId, cleared = true, updatedAtMs = incomingTime), evict = evict) {
                    updated += trackId
                    updatedOut?.add(trackId)
                }
            } else {
                val candId = (row["key"] as? JsonPrimitive)?.content ?: continue
                val saveTr = (row["saveTr"] as? JsonPrimitive)?.booleanOrNull != false
                val keepLyrics = if (existing != null && !existing.cleared && existing.candidateId == candId && existing.saveTr == saveTr) {
                    existing.lyrics
                } else ResolvedLyrics()
                write(trackId, LyricMatch(
                    lyrics = keepLyrics,
                    trackId = trackId,
                    candidateId = candId,
                    candidateTitle = (row["title"] as? JsonPrimitive)?.content?.takeIf(String::isNotBlank),
                    candidateArtist = (row["artist"] as? JsonPrimitive)?.content?.takeIf(String::isNotBlank),
                    sourceLabel = (row["sourceLabel"] as? JsonPrimitive)?.content?.takeIf(String::isNotBlank),
                    saveTr = saveTr,
                    cleared = false,
                    updatedAtMs = incomingTime,
                ), evict = evict) {
                    updated += trackId
                    updatedOut?.add(trackId)
                }
            }
        }
        return updated
    }

    /** 曲库扫描完成后，将此前导入但尚未落地的 local:<sha256> 指纹记录重新绑定至本机曲目 ID。 */
    @Synchronized
    fun rebindLocalBindings(library: Iterable<JsonObject>, updatedOut: MutableSet<String>? = null): Set<String> {
        val portableRows = linkedMapOf<String, JsonObject>()
        for (target in entries()) {
            val entry = try {
                json.decodeFromString(LyricMatch.serializer(), target.readText())
            } catch (_: IOException) {
                continue
            } catch (_: SerializationException) {
                continue
            }
            val key = entry.trackId ?: continue
            if (!PORTABLE_LOCAL_ID.matches(key)) continue
            val row = if (entry.cleared) {
                buildJsonObject {
                    put("disabled", true)
                    put("updatedAt", entry.updatedAtMs)
                }
            } else {
                val candId = entry.candidateId?.takeIf(String::isNotBlank) ?: continue
                buildJsonObject {
                    put("key", candId)
                    put("saveTr", entry.saveTr)
                    put("title", entry.candidateTitle.orEmpty())
                    put("artist", entry.candidateArtist.orEmpty())
                    put("sourceLabel", entry.sourceLabel.orEmpty())
                    put("updatedAt", entry.updatedAtMs)
                }
            }
            PlaylistCodec.normalizeLyricBinding(row)?.let { portableRows[key] = it }
        }
        if (portableRows.isEmpty()) return emptySet()
        val rebound = PlaylistCodec.bindBackupLyricBindings(JsonObject(portableRows), library)
        val resolvedBindings = buildJsonObject {
            for ((key, value) in rebound) {
                if (!PORTABLE_LOCAL_ID.matches(key)) put(key, value)
            }
        }
        if (resolvedBindings.isEmpty()) return emptySet()
        // 视为同记录键迁移：先不触发容量淘汰，待已解析的旧指纹文件清理完毕后再统一检查容量，避免满载时误删无关曲目。
        val updated = importBindingsInternal(resolvedBindings, evict = false, updatedOut = updatedOut)
        val protectedFiles = updated.mapTo(hashSetOf()) { file(it) }
        for (portableKey in portableRows.keys) {
            if (portableKey !in rebound) remove(portableKey)
        }
        evictExcessLocked(protectedFiles)
        return updated
    }

    private fun loadWithoutTouch(trackId: String): LyricMatch? {
        val target = file(trackId)
        if (!target.isFile) return null
        return try {
            json.decodeFromString(LyricMatch.serializer(), target.readText())
        } catch (_: IOException) {
            null
        } catch (_: SerializationException) {
            null
        }
    }

    @Synchronized
    fun remove(trackId: String) {
        Files.deleteIfExists(file(trackId).toPath())
    }

    private fun entries() = directory.listFiles { file -> file.extension == "json" }.orEmpty()

    private fun touch(target: File) {
        // 同一毫秒内连续访问也要保持顺序，包括应用刚重启时。
        if (lastAccess == 0L) lastAccess = entries().maxOfOrNull { it.lastModified() } ?: 0L
        lastAccess = maxOf(lastAccess + 1, System.currentTimeMillis())
        target.setLastModified(lastAccess)
    }

    @Synchronized
    private fun write(trackId: String, entry: LyricMatch, evict: Boolean = true, onCommitted: (() -> Unit)? = null) {
        Files.createDirectories(directory.toPath())
        val target = file(trackId)
        val pending = File.createTempFile("match-", ".tmp", directory)
        try {
            pending.outputStream().use {
                it.write(json.encodeToString(LyricMatch.serializer(), entry).toByteArray())
                it.fd.sync()
            }
            Files.move(pending.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            // 原子替换完成后立即回调记录已提交曲目 ID，避免后续缓存淘汰 I/O 异常导致调用方漏失效内存覆盖。
            onCommitted?.invoke()
            touch(target)
            if (evict) evictExcessLocked(setOf(target))
        } finally {
            pending.delete()
        }
    }

    private fun evictExcessLocked(keep: Set<File>) {
        val files = entries()
        if (files.size > capacity) {
            files.filterNot { it in keep }.sortedBy { it.lastModified() }
                .take(files.size - capacity).forEach { runCatching { Files.deleteIfExists(it.toPath()) } }
        }
    }

    private companion object {
        val PORTABLE_LOCAL_ID = Regex("^local:[a-f0-9]{64}$")
    }
}
