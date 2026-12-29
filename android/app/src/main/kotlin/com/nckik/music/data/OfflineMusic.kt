package com.nckik.music.data

import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.security.MessageDigest
import kotlinx.serialization.Serializable

@Serializable
internal data class OfflineManifest(val size: Long, val etag: String, val sha256: String, val ext: String)

internal object OfflineMusic {
    private val digest = Regex("[a-f0-9]{64}")
    private val formats = setOf("flac", "wav", "mp3", "m4a", "mp4", "alac", "ogg", "oga", "opus", "aac")

    data class Usage(val bytes: Long, val reclaimable: Long)

    private fun assets(track: LocalTrack) =
        listOfNotNull(track.fileName, track.albumArtUri?.substringAfterLast('/'), track.sidecarLrcUri?.substringAfterLast('/'),
            track.sidecarTranslationUri?.substringAfterLast('/'))

    // 仅处理专用目录中的内容寻址文件。拒绝路径跳转、未知文件和符号链接。
    fun manage(dir: File, keep: List<LocalTrack>, removed: List<LocalTrack> = emptyList(),
        clearUnused: Boolean = false): Usage {
        // 安卓私有目录可能存在不同的路径别名。只检查目录和条目自身，不比较整条路径的字符串。
        if (!Files.isDirectory(dir.toPath(), NOFOLLOW_LINKS)) return Usage(0, 0)
        val referenced = keep.flatMap(::assets).toHashSet()
        val selected = removed.flatMap(::assets).toHashSet()
        var total = 0L
        var unused = 0L
        val known = formats + setOf("part", "cover", "lrc", "cover.tmp", "lrc.tmp")
        for (file in dir.listFiles().orEmpty()) {
            val name = file.name
            if (!digest.matches(name.substringBefore('.')) || name.substringAfter('.') !in known ||
                !Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) continue
            if (name !in referenced) {
                if ((clearUnused || name in selected) && file.delete()) continue
                unused += file.length()
            }
            total += file.length()
        }
        return Usage(total, unused)
    }

    // 封面和歌词是可选附件，写入失败不影响已校验的音频。
    fun attachment(dir: File, suffix: String, fetch: () -> ByteArray?): File? {
        require(suffix in setOf("cover", "lrc"))
        val data = try { fetch() } catch (_: java.io.IOException) { null } ?: return null
        val limit = if (suffix == "lrc") 1024 * 1024 else 8 * 1024 * 1024
        if (data.size !in 1..limit) return null
        val key = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        val file = File(dir, "$key.$suffix")
        if (file.isFile && file.length() > 0) return file
        val temp = File(dir, "$key.$suffix.tmp")
        return try {
            if (data.size > dir.usableSpace - 8L * 1024 * 1024) return null
            temp.writeBytes(data)
            if (temp.renameTo(file)) file else null
        } catch (_: java.io.IOException) {
            null
        } finally {
            temp.delete()
        }
    }

    private fun verified(file: File, info: OfflineManifest, checkActive: () -> Unit): Boolean {
        if (!file.isFile || file.length() != info.size) return false
        val hash = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                checkActive()
                val count = input.read(buffer)
                if (count < 0) break
                hash.update(buffer, 0, count)
            }
        }
        return hash.digest().joinToString("") { "%02x".format(it) } == info.sha256
    }

    fun save(dir: File, info: OfflineManifest, checkActive: () -> Unit, progress: (Int) -> Unit,
        download: (Long, (InputStream) -> Unit) -> Unit): File {
        if (!digest.matches(info.sha256) || !Regex("\"[a-f0-9]{64}\"").matches(info.etag) ||
            info.ext !in formats || info.size <= 0) throw LanTransferException("文件信息无效")
        if (!dir.isDirectory && !dir.mkdirs()) throw LanTransferException("无法创建离线目录")
        val target = File(dir, "${info.sha256}.${info.ext}")
        val part = File(dir, "${info.sha256}.part")
        if (verified(target, info, checkActive)) return target
        if (part.length() > info.size && !part.delete()) throw LanTransferException("无法清理旧分段")
        val start = part.length()
        if (info.size - start > dir.usableSpace - 8L * 1024 * 1024) throw LanTransferException("手机空间不足，请清理后重试", stopBatch = true)
        if (start < info.size) download(start) { input ->
            FileOutputStream(part, true).use { output ->
                val buffer = ByteArray(65536)
                var written = start
                while (written < info.size) {
                    checkActive()
                    val count = input.read(buffer, 0, minOf(buffer.size.toLong(), info.size - written).toInt())
                    if (count < 0) throw LanTransferException("传输中断，再次保存可继续", stopBatch = true)
                    output.write(buffer, 0, count)
                    written += count
                    progress((written.toDouble() / info.size * 100).toInt())
                }
                output.fd.sync()
            }
        }
        if (!verified(part, info, checkActive)) {
            part.delete()
            throw LanTransferException("文件校验失败，请重新保存")
        }
        checkActive()
        if (!part.renameTo(target)) throw LanTransferException("保存失败，请检查手机空间")
        return target
    }
}
