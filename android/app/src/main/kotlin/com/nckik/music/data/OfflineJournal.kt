package com.nckik.music.data

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

// 只保留续传所需的曲目信息。加密连接按证书识别电脑，临时连接仅能续传原会话。
internal fun LanLinkTarget.offlineIdentity(): String {
    if (pin.isNotEmpty()) return pin
    val bytes = "nckik-offline:$host:$port:$token".toByteArray()
    return "temp-" + MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

@Serializable
internal data class OfflinePlan(
    val owner: String,
    val items: List<LanTrackItem>,
    val playlist: String? = null,
    val id: String = UUID.randomUUID().toString(),
) {
    init {
        require(Regex("(?:temp-)?[a-f0-9]{64}").matches(owner))
        require(UUID.fromString(id).toString() == id)
        require(playlist == null || (playlist.isNotBlank() && playlist.length <= 60))
        require(items.size in 1..2000 && items.all { it.canSave && trackId.matches(it.id) &&
            it.duration.isFinite() && it.duration >= 0 && (it.startSec ?: 0.0) == 0.0 && it.endSec == null })
    }

    companion object {
        private val trackId = Regex("lan:[a-f0-9]{24}")

        fun create(target: LanLinkTarget, tracks: List<LocalTrack>, playlist: String?): OfflinePlan {
            if (tracks.size > 2000) throw LanTransferException("一次最多保存 2000 首歌曲")
            return OfflinePlan(target.offlineIdentity(), tracks.map {
                LanTrackItem(it.id, it.title, it.artist, it.album, it.durationSec, it.mimeType,
                    it.startSec, it.endSec, canSave = true, offlineAlbum = it.albumId,
                    albumArtist = it.albumArtist, year = it.year, discNumber = it.discNumber,
                    sampleRate = it.sampleRate, bitDepth = it.bitDepth,
                    trackNumber = it.trackNumber.toIntOrNull() ?: 0)
            }, playlist)
        }
    }
}

// 任务文件只写一次，随后按曲目追加进度。末条写入中断时可安全重试，已校验文件会复用。
internal class OfflineJournal(private val dir: File) {
    private val plan = File(dir, "pc-save.json")
    private val progress = File(dir, "pc-save.progress")
    private val savedId = Regex("pcfile:[a-f0-9]{64}:[a-f0-9]{24}")

    fun start(value: OfflinePlan) {
        val bytes = Json.encodeToString(value).toByteArray()
        if (bytes.size > MAX_PLAN) throw LanTransferException("任务过大，请分批保存")
        val temp = File(dir, "pc-save.tmp")
        try {
            FileOutputStream(temp).use { it.write(bytes); it.fd.sync() }
            Files.move(temp.toPath(), plan.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            progress.delete()
        } finally {
            temp.delete()
        }
    }

    fun restore(): OfflinePlan? {
        if (!plan.exists()) return null
        if (plan.length() !in 1..MAX_PLAN) throw IOException()
        return Json.decodeFromString<OfflinePlan>(plan.readText())
    }

    fun mark(value: OfflinePlan, index: Int, localId: String) {
        require(savedId.matches(localId) && localId.endsWith(":" + value.items[index].id.substringAfter(':')))
        FileOutputStream(progress, true).use {
            it.write("\n${value.id} $index $localId\n".toByteArray())
            it.fd.sync()
        }
    }

    fun completed(value: OfflinePlan, library: List<LocalTrack>, audio: File): MutableMap<Int, LocalTrack> {
        val result = mutableMapOf<Int, LocalTrack>()
        if (!progress.isFile) return result
        val local = library.associateBy { it.id }
        progress.forEachLine { line ->
            val row = line.split(' ', limit = 3)
            if (row.size != 3 || row[0] != value.id || !savedId.matches(row[2])) return@forEachLine
            val index = row[1].toIntOrNull() ?: return@forEachLine
            val source = value.items.getOrNull(index) ?: return@forEachLine
            val track = local[row[2]] ?: return@forEachLine
            if (track.id.substringAfterLast(':') != source.id.substringAfter(':')) return@forEachLine
            val file = File(audio, track.fileName)
            if (file.isFile && file.length() == track.fileSize && track.fileSize > 0) result[index] = track
        }
        return result
    }

    fun clear() {
        if (plan.exists() && !plan.delete()) throw IOException()
        progress.delete()
    }

    private companion object { const val MAX_PLAN = 8L * 1024 * 1024 }
}
