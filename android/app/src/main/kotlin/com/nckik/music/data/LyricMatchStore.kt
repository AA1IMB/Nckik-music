package com.nckik.music.data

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

@Serializable
data class LyricMatch(
    val lyrics: ResolvedLyrics = ResolvedLyrics(),
    val candidateId: String? = null,
    val candidateTitle: String? = null,
    val candidateArtist: String? = null,
    val sourceLabel: String? = null,
    val cleared: Boolean = false,
    val updatedAtMs: Long = System.currentTimeMillis(),
)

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
            lyrics = lyrics, candidateId = candidate?.track?.id, candidateTitle = candidate?.track?.title,
            candidateArtist = candidate?.track?.artist, sourceLabel = candidate?.sourceLabel,
        ))
    }

    fun saveCleared(trackId: String) = write(trackId, LyricMatch(cleared = true))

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
    private fun write(trackId: String, entry: LyricMatch) {
        Files.createDirectories(directory.toPath())
        val target = file(trackId)
        val pending = File.createTempFile("match-", ".tmp", directory)
        try {
            pending.outputStream().use {
                it.write(json.encodeToString(LyricMatch.serializer(), entry).toByteArray())
                it.fd.sync()
            }
            Files.move(pending.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            touch(target)
            val files = entries()
            if (files.size > capacity) {
                files.filterNot { it == target }.sortedBy { it.lastModified() }
                    .take(files.size - capacity).forEach { Files.deleteIfExists(it.toPath()) }
            }
        } finally {
            pending.delete()
        }
    }
}
