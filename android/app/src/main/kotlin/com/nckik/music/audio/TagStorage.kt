package com.nckik.music.audio

import android.app.RecoverableSecurityException
import android.content.Context
import android.content.IntentSender
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.LocalTrack
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

internal class WriteConsent(val sender: IntentSender) : Exception("需要系统写入授权")

internal object TagStorage {
    fun cover(context: Context, uri: Uri): ByteArray {
        val bitmap = requireNotNull(LocalLibraryScanner.decodeCover(1280) { options ->
            context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        }) { "无法读取封面" }
        return try {
            binary { check(bitmap.compress(Bitmap.CompressFormat.JPEG, 86, this)) }
                .also { require(it.size <= 2097152) { "封面压缩后仍超过 2 MB" } }
        } finally {
            bitmap.recycle()
        }
    }

    private fun File.digest(): ByteArray = inputStream().use { it.digestBytes() }

    private fun java.io.InputStream.digestBytes(): ByteArray {
        val md = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(65536)
        while (true) {
            val n = read(buffer)
            if (n < 0) break
            md.update(buffer, 0, n)
        }
        return md.digest()
    }

    fun write(context: Context, track: LocalTrack, patch: AudioTags): LocalTrack {
        require(!track.isOnline && track.uri.isNotBlank())
        require(!track.isPcCopy) { "离线副本只读，请在电脑上编辑标签" }
        require(track.cueTrackIndex == null && track.cueSourceUri == null) { "CUE 虚拟分轨只允许导出 .lrc" }
        val uri = Uri.parse(track.uri)
        val file = if (uri.scheme == "file" || uri.scheme == null) File(requireNotNull(uri.path)) else null
        val resolver = context.contentResolver
        val source = file ?: File.createTempFile("original-", ".bak", context.cacheDir)
        var retain = false
        try {
            if (file == null) {
                require(uri.scheme == "content")
                requireNotNull(resolver.openInputStream(uri)).use { input ->
                    source.outputStream().use { input.copyTo(it, 65536) }
                }
            }
            val temp = File.createTempFile("tags-", ".tmp", file?.parentFile ?: context.cacheDir)
            try {
                val original = source.digest()
                val tags = AudioTagWriter.prepare(source, temp, patch)
                val size = temp.length()
                if (file != null) {
                    check(original.contentEquals(file.digest())) { "文件已被其他应用修改" }
                    FileOutputStream(temp, true).use { it.fd.sync() }
                    Files.move(temp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
                } else {
                    fun verify(expected: ByteArray) {
                        val actual = resolver.openInputStream(uri)?.use { it.digestBytes() }
                        check(expected.contentEquals(actual)) { "文件内容核验失败" }
                    }
                    verify(original)
                    var started = false
                    fun commit(src: File, digest: ByteArray) {
                        val descriptor = resolver.openFileDescriptor(uri, "rw") ?: throw IOException("无法打开目标")
                        android.os.ParcelFileDescriptor.AutoCloseOutputStream(descriptor).use { stream ->
                            stream.channel.position(0)
                            started = true
                            src.inputStream().use { it.copyTo(stream, 65536) }
                            stream.channel.truncate(src.length())
                            stream.channel.force(true)
                        }
                        verify(digest)
                    }
                    try {
                        commit(temp, temp.digest())
                    } catch (failure: Exception) {
                        if (started) {
                            try {
                                commit(source, original)
                            } catch (rollback: Exception) {
                                retain = true
                                throw IOException("恢复失败，原件保留在 ${source.absolutePath}", rollback)
                            }
                        }
                        if (!started && Build.VERSION.SDK_INT >= 30 && uri.authority == MediaStore.AUTHORITY &&
                            (failure is SecurityException || failure is java.io.FileNotFoundException)) {
                            throw WriteConsent(MediaStore.createWriteRequest(resolver, listOf(uri)).intentSender)
                        }
                        if (!started && Build.VERSION.SDK_INT >= 29 && failure is RecoverableSecurityException) {
                            throw WriteConsent(failure.userAction.actionIntent.intentSender)
                        }
                        throw failure
                    }
                }
                return track.copy(title = patch.title ?: track.title, artist = patch.artist ?: track.artist,
                    album = patch.album ?: track.album, year = patch.year ?: tags.year ?: track.year,
                    trackNumber = patch.trackNumber ?: tags.trackNumber ?: track.trackNumber, fileSize = size,
                    albumArtUri = if (patch.coverBytes != null) null else track.albumArtUri,
                    tagRevision = System.currentTimeMillis())
            } finally {
                temp.delete()
            }
        } finally {
            if (file == null && !retain) source.delete()
        }
    }

    fun exportBeside(context: Context, track: LocalTrack, text: String): Boolean {
        val uri = Uri.parse(track.uri)
        val name = LocalLibraryScanner.sidecarName(track) ?: return false
        if (uri.scheme == "content") return LocalLibraryScanner.writeSafSidecar(context, track, text.toByteArray())
        val directory = uri.path?.let { File(it).parentFile } ?: return false
        if (!directory.canWrite()) return false
        val target = File(directory, name)
        if (target.exists() || target.parentFile != directory) return false
        return runCatching {
            val pending = File.createTempFile("lyrics-", ".tmp", directory)
            try {
                pending.writeText(text)
                Files.move(pending.toPath(), target.toPath())
            } finally {
                pending.delete()
            }
        }.isSuccess
    }
}
