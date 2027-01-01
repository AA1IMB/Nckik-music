package com.nckik.music.data

import android.content.ContentUris
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.media.MediaExtractor
import android.media.MediaFormat
import com.nckik.music.audio.AudioTagWriter
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import com.nckik.music.core.Cue
import com.nckik.music.core.Lyrics
import com.nckik.music.core.LibraryIndex
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

object LocalLibraryScanner {
    private val losslessExtensions = setOf("flac", "wav", "wave", "aif", "aiff", "alac", "ape", "wv")
    private val losslessMimeTypes = setOf(
        "audio/flac", "audio/x-flac", "audio/wav", "audio/wave", "audio/x-wav", "audio/vnd.wave",
        "audio/aiff", "audio/x-aiff", "audio/alac", "audio/x-alac", "audio/ape", "audio/x-ape", "audio/wavpack",
    )
    private val audioExtensions = losslessExtensions + setOf("mp3", "m4a", "aac", "ogg", "oga", "opus", "amr", "wma", "m4b")
    private val cueFallbackExtensions = listOf("flac", "wav", "m4a", "mp3", "aac", "ogg", "opus", "aiff", "aif", "wma")
    private const val MAX_SIDECAR_BYTES = 1024 * 1024

    private data class DocumentFile(val uri: Uri, val name: String, val directory: String, val mime: String, val size: Long) {
        val extension: String get() = name.substringAfterLast('.', "").lowercase()
        val baseName: String get() = name.substringBeforeLast('.')
        val path: String get() = "$directory$name"
    }

    /** 扫描和资源读取包含阻塞 I/O，请在后台线程调用。 */
    fun scanMediaStore(context: Context): List<LocalTrack> {
        val audio = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        val columns = arrayOf(
            MediaStore.Audio.Media._ID, MediaStore.Audio.Media.TITLE, MediaStore.Audio.Media.ARTIST,
            MediaStore.Audio.Media.ALBUM, MediaStore.Audio.Media.DURATION, MediaStore.Audio.Media.MIME_TYPE,
            MediaStore.Audio.Media.DISPLAY_NAME, MediaStore.Audio.Media.SIZE, MediaStore.Audio.Media.ALBUM_ID,
        )
        val hasRelativePath = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        val projection = if (hasRelativePath) columns + MediaStore.Audio.Media.RELATIVE_PATH else columns + MediaStore.Audio.Media.DATA
        return buildList {
            readMedia {
                context.contentResolver.query(audio, projection, null, null, "${MediaStore.Audio.Media._ID} ASC")?.use { cursor ->
                    while (cursor.moveToNext()) {
                        val name = cursor.getString(6).orEmpty()
                        val mime = cursor.getString(5).orEmpty()
                        val duration = cursor.getLong(4).coerceAtLeast(0L) / 1000.0
                        if (duration < 10 && name.substringAfterLast('.', "").lowercase() !in losslessExtensions &&
                            mime.lowercase() !in losslessMimeTypes
                        ) continue
                        val uri = ContentUris.withAppendedId(audio, cursor.getLong(0))
                        val albumArt = cursor.getLong(8).takeIf { it > 0 }?.let {
                            ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), it).toString()
                        }
                        add(
                            LocalTrack(
                                id = uri.toString(), uri = uri.toString(),
                                title = cleanMetadata(cursor.getString(1)).ifBlank { name.substringBeforeLast('.') },
                                artist = cleanMetadata(cursor.getString(2)), album = cleanMetadata(cursor.getString(3)),
                                durationSec = duration, mimeType = mime, fileName = name,
                                relativePath = if (hasRelativePath) cursor.getString(9).orEmpty() else cursor.getString(9).orEmpty().substringBeforeLast('/', ""),
                                fileSize = cursor.getLong(7).coerceAtLeast(0L), albumArtUri = albumArt,
                                replayGain = readTags(context, uri)?.replayGain,
                            ).enriched(context, uri),
                        )
                    }
                }
            }
        }
    }

    fun scanSafFolders(context: Context, treeUris: List<String>): List<LocalTrack> {
        val bareTracks = linkedMapOf<String, LocalTrack>()
        val cueTracks = linkedMapOf<Pair<String, Int>, LocalTrack>()
        val splitSources = mutableSetOf<String>()
        for (rawUri in treeUris.distinct()) {
            val tree = Uri.parse(rawUri)
            val files = walkTree(context, tree)
            val lyrics = files.filter { it.extension == "lrc" }.associateBy { it.path.lowercase() }
            val sources = files.filter { it.mime.startsWith("audio/", ignoreCase = true) || it.extension in audioExtensions }
            val sourcePaths = sources.groupBy { it.path.lowercase() }
            val tracks = sources.mapNotNull { file ->
                val sidecar = lyrics["${file.directory}${file.baseName}.lrc".lowercase()]?.uri?.toString()
                readSafTrack(context, file, sidecar)?.let { file to it }
            }.toMap()
            for ((file, track) in tracks) bareTracks.putIfAbsent(documentKey(file.uri), track)
            for (cue in files.filter { it.extension == "cue" }) {
                val sheet = readText(context, cue.uri)?.let(Cue::parseCueSheet) ?: continue
                val references = sheet.files.associateWith { reference -> resolveCueSource(cue, reference, sourcePaths) }
                for (entry in sheet.tracks) {
                    val source = references[entry.file] ?: continue
                    val base = tracks[source] ?: continue
                    val split = cueTrack(cue, entry, base) ?: continue
                    splitSources.add(documentKey(source.uri))
                    cueTracks.putIfAbsent(documentKey(cue.uri) to checkNotNull(split.cueTrackIndex), split)
                }
            }
        }
        return bareTracks.filterKeys { it !in splitSources }.values.toList() + cueTracks.values
    }

    fun loadTrackLyrics(context: Context, track: LocalTrack): List<LyricLine> {
        val matched = matchedLyricFile(context, track)
        val saved = readMedia { matched.takeIf { it.isFile && it.length() <= MAX_SIDECAR_BYTES }?.readText() }
        val timedMatch = Lyrics.buildLyrics(Lyrics.Source(text = originalSidecar(saved)))
        if (timedMatch.isNotEmpty()) return timedMatch
        if (track.sidecarLrcUri == null || track.cueTrackIndex != null) {
            val uri = readMedia {
                val file = Uri.parse(track.uri)
                val folder = findTrackFolder(context, file, track.relativePath)
                val name = sidecarName(track)
                if (folder != null && name != null) findChildDocument(context, folder, name) else null
            }
            val content = originalSidecar(uri?.let { readText(context, it) })
            // 独立分轨的外挂文件以 0 为起点，播放器则使用整轨时间。
            val text = if (content != null && track.cueTrackIndex != null)
                LibraryIndex.buildExportLrc(content, offsetSec = track.startSec ?: 0.0) else content
            val lyrics = Lyrics.buildLyrics(Lyrics.Source(text = text))
            if (lyrics.isNotEmpty()) return lyrics
        }
        val sidecar = track.sidecarLrcUri?.let { readText(context, Uri.parse(it)) }
        val translation = track.sidecarTranslationUri?.let { readText(context, Uri.parse(it)) }
        val timedSidecar = Lyrics.buildLyrics(Lyrics.Source(text = originalSidecar(sidecar), tr = translation))
        if (timedSidecar.isNotEmpty()) return timedSidecar
        val embedded = readTags(context, Uri.parse(track.uri))?.lyrics ?: when (track.codec) {
            "mp3", "flac" -> null
            else -> embeddedTags(context, Uri.parse(track.uri))?.lyrics
        }
        val timedEmbedded = Lyrics.buildLyrics(Lyrics.Source(text = embedded))
        if (timedEmbedded.isNotEmpty()) return timedEmbedded
        // USLT 和部分 Vorbis 标签保存的是没有时间轴的全文。
        val plain = embedded?.trim()?.takeIf(String::isNotEmpty) ?: return emptyList()
        return listOf(LyricLine(t = 0.0, text = plain))
    }

    fun saveMatchedLyrics(context: Context, track: LocalTrack, lrc: String) {
        val bytes = exportedSidecar(lrc).toByteArray(Charsets.UTF_8)
        require(!track.isOnline && lrc.isNotEmpty() && bytes.size <= MAX_SIDECAR_BYTES)
        val target = matchedLyricFile(context, track)
        if (writeSafSidecar(context, track, bytes)) {
            target.delete()
            return
        }
        val directory = checkNotNull(target.parentFile)
        if (!directory.isDirectory && !directory.mkdirs() && !directory.isDirectory) {
            throw IOException("无法创建歌词目录")
        }
        val pending = File.createTempFile("matched-", ".tmp", directory)
        try {
            pending.writeBytes(bytes)
            Files.move(pending.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            pending.delete()
        }
    }

    // 兼容导出的歌词不能在恢复默认后覆盖原词。保留文件，用户修改过的内容仍作为普通歌词读取。
    internal fun exportedSidecar(lrc: String) = "[by:NckiksMusic ${lyricDigest(lrc)}]\n$lrc"

    internal fun originalSidecar(text: String?): String? {
        if (text == null || !text.startsWith("[by:NckiksMusic ")) return text
        return text.takeUnless { it == exportedSidecar(it.substringAfter('\n')) }
    }

    private fun matchedLyricFile(context: Context, track: LocalTrack): File {
        val hash = lyricDigest(track.id)
        return File(context.filesDir, "matched_lyrics/$hash.lrc")
    }

    internal fun sidecarName(track: LocalTrack): String? {
        val name = track.fileName.substringBeforeLast('.').takeIf { it.isNotBlank() } ?: return null
        val cue = track.cueTrackIndex
        return if (cue == null) "$name.lrc" else "$name.cue-track-$cue.lrc"
    }

    internal fun writeSafSidecar(context: Context, track: LocalTrack, lyrics: ByteArray): Boolean = readMedia {
        val file = Uri.parse(track.uri)
        val name = sidecarName(track) ?: return@readMedia false
        if (!DocumentsContract.isTreeUri(file)) return@readMedia false
        val root = DocumentsContract.getTreeDocumentId(file)
        val resolver = context.contentResolver
        if (resolver.persistedUriPermissions.none {
                it.isWritePermission && it.uri.authority == file.authority &&
                    DocumentsContract.isTreeUri(it.uri) && DocumentsContract.getTreeDocumentId(it.uri) == root
            }) return@readMedia false
        val parent = findTrackFolder(context, file, track.relativePath) ?: return@readMedia false
        if (findChildDocument(context, parent, name) != null) return@readMedia false
        val sidecar = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", name)
            ?: return@readMedia false
        var written = false
        try {
            resolver.openOutputStream(sidecar, "w")?.use { it.write(lyrics) } ?: return@readMedia false
            written = true
            true
        } finally {
            if (!written) readMedia { DocumentsContract.deleteDocument(resolver, sidecar) }
        }
    } == true

    private fun findTrackFolder(context: Context, file: Uri, relativePath: String): Uri? {
        if (!DocumentsContract.isTreeUri(file) || !DocumentsContract.isDocumentUri(context, file)) return null
        var folder = DocumentsContract.buildDocumentUriUsingTree(file, DocumentsContract.getTreeDocumentId(file))
        for (name in relativePath.split('/').filter(String::isNotEmpty)) {
            folder = findChildDocument(context, folder, name, directory = true) ?: return null
        }
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(folder, DocumentsContract.getDocumentId(folder))
        val fileId = DocumentsContract.getDocumentId(file)
        return context.contentResolver.query(children, arrayOf(Document.COLUMN_DOCUMENT_ID), null, null, null)?.use { cursor ->
            while (cursor.moveToNext()) if (cursor.getString(0) == fileId) return@use folder
            null
        }
    }

    private fun findChildDocument(context: Context, folder: Uri, name: String, directory: Boolean = false): Uri? {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(folder, DocumentsContract.getDocumentId(folder))
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
        return context.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
            while (cursor.moveToNext()) {
                val isDirectory = cursor.getString(2) == Document.MIME_TYPE_DIR
                if (isDirectory == directory && cursor.getString(1).equals(name, ignoreCase = !directory)) {
                    return@use DocumentsContract.buildDocumentUriUsingTree(folder, cursor.getString(0))
                }
            }
            null
        }
    }

    internal fun embeddedTags(context: Context, uri: Uri) = readMedia {
        context.contentResolver.openFileDescriptor(uri, "r")?.use {
            AudioTagWriter.read(File("/proc/self/fd/${it.fd}"))
        }
    }

    internal fun healthCover(context: Context, track: LocalTrack): java.io.File {
        val folder = java.io.File(context.filesDir, "health-art").apply { mkdirs() }
        return java.io.File(folder, java.util.UUID.nameUUIDFromBytes(track.id.toByteArray()).toString() + ".jpg")
    }

    fun loadCoverBitmap(context: Context, track: LocalTrack, maxSizePx: Int = 512): Bitmap? {
        val limit = maxSizePx.coerceIn(1, 2048)
        val embedded = readMetadata(context, Uri.parse(track.uri)) { it.embeddedPicture }
            ?: if (track.tagRevision != 0L || track.codec == "pcm") embeddedTags(context, Uri.parse(track.uri))?.coverBytes else null
        val cover = embedded?.let { bytes ->
            decodeCover(limit) { options -> BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) }
        }
        if (cover != null) return cover
        val matched = healthCover(context, track)
        if (matched.isFile) decodeCover(limit) { BitmapFactory.decodeFile(matched.path, it) }?.let { return it }
        val artUri = track.albumArtUri?.let(Uri::parse) ?: return null
        return decodeCover(limit) { options ->
            readMedia { context.contentResolver.openInputStream(artUri)?.use { BitmapFactory.decodeStream(it, null, options) } }
        }
    }

    internal fun decodeCover(limit: Int, decode: (BitmapFactory.Options) -> Bitmap?): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        decode(options)
        if (options.outWidth <= 0 || options.outHeight <= 0) return null
        val dimension = maxOf(options.outWidth, options.outHeight).toLong()
        var sample = 1
        while ((dimension + sample - 1) / sample > limit && sample < (1 shl 30)) sample *= 2
        options.inSampleSize = sample
        options.inJustDecodeBounds = false
        return decode(options)
    }

    private fun walkTree(context: Context, tree: Uri): List<DocumentFile> {
        val root = readMedia { DocumentsContract.getTreeDocumentId(tree) } ?: return emptyList()
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)
        val pending = ArrayDeque<Pair<String, String>>()
        val visited = mutableSetOf<String>()
        pending.add(root to "")
        return buildList {
            while (pending.isNotEmpty()) {
                val (parent, directory) = pending.removeLast()
                if (!visited.add(parent)) continue
                readMedia {
                    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
                    context.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
                        while (cursor.moveToNext()) {
                            val id = cursor.getString(0) ?: continue
                            val name = cursor.getString(1)?.takeIf(String::isNotBlank) ?: continue
                            val mime = cursor.getString(2).orEmpty()
                            if (mime == Document.MIME_TYPE_DIR) {
                                pending.add(id to "$directory$name/")
                            } else {
                                val uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)
                                add(DocumentFile(uri, name, directory, mime, cursor.getLong(3).coerceAtLeast(0L)))
                            }
                        }
                    }
                }
            }
        }
    }

    private fun resolveCueSource(cue: DocumentFile, reference: String, paths: Map<String, List<DocumentFile>>): DocumentFile? {
        fun find(path: String): DocumentFile? {
            val matches = paths[path.lowercase()].orEmpty()
            return matches.firstOrNull { it.path == path } ?: matches.singleOrNull()
        }
        val referencePath = reference.replace('\\', '/')
        if (!referencePath.startsWith('/') && ':' !in referencePath.substringBefore('/')) {
            val parts = mutableListOf<String>()
            var insideTree = true
            for (part in (cue.directory + referencePath).split('/')) {
                when (part) {
                    "", "." -> Unit
                    ".." -> if (parts.isEmpty()) {
                        insideTree = false
                        break
                    } else parts.removeAt(parts.lastIndex)
                    else -> parts.add(part)
                }
            }
            if (insideTree) find(parts.joinToString("/"))?.let { return it }
        }
        find(cue.directory + referencePath.substringAfterLast('/'))?.let { return it }
        return cueFallbackExtensions.firstNotNullOfOrNull { find("${cue.directory}${cue.baseName}.$it") }
    }

    private fun cueTrack(cue: DocumentFile, entry: Cue.Track, base: LocalTrack): LocalTrack? {
        val index = entry.trackNo.takeIf { it in 1..Int.MAX_VALUE.toLong() }?.toInt() ?: return null
        val end = entry.endSec ?: base.durationSec
        if (end <= entry.startSec || end > base.durationSec) return null
        val id = Cue.cueTrackPath("${cue.uri}/${Uri.encode(cue.name)}", index) ?: return null
        val embedded = base.replayGain
        val tags = entry.rg?.let { cueTags ->
            ReplayGainTag(
                trackGainDb = cueTags.trackGainDb ?: embedded?.trackGainDb ?: embedded?.tg,
                trackPeak = cueTags.trackPeak ?: embedded?.trackPeak ?: embedded?.tp,
                albumGainDb = cueTags.albumGainDb ?: embedded?.albumGainDb ?: embedded?.ag,
                albumPeak = cueTags.albumPeak ?: embedded?.albumPeak ?: embedded?.ap,
            )
        } ?: embedded
        return base.copy(
            id = id, title = entry.title.ifBlank { "第 $index 轨" },
            artist = entry.artist.ifBlank { base.artist }, album = entry.album.ifBlank { base.album },
            durationSec = end - entry.startSec, startSec = entry.startSec, endSec = end,
            cueSourceUri = cue.uri.toString(), cueTrackIndex = index, trackNumber = index.toString(), replayGain = tags,
        )
    }

    private fun readSafTrack(context: Context, file: DocumentFile, sidecar: String?): LocalTrack? =
        readMetadata(context, file.uri) { metadata ->
            val duration = metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            if (duration <= 0) return@readMetadata null
            LocalTrack(
                id = file.uri.toString(), uri = file.uri.toString(),
                title = cleanMetadata(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)).ifBlank { file.baseName },
                artist = cleanMetadata(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)),
                album = cleanMetadata(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)),
                durationSec = duration / 1000.0,
                mimeType = metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE) ?: file.mime,
                fileName = file.name, relativePath = file.directory, fileSize = file.size,
                sidecarLrcUri = sidecar, replayGain = readTags(context, file.uri)?.replayGain,
            )
        }?.let { track ->
            track.copy(folderPath = DocumentsContract.getTreeDocumentId(file.uri).substringAfterLast(':')
                .trimEnd('/') + "/" + file.directory).enriched(context, file.uri)
        }

    private fun LocalTrack.enriched(context: Context, uri: Uri): LocalTrack {
        val header = readMedia {
            context.contentResolver.openInputStream(uri)?.use { input ->
                val bytes = ByteArray(16384)
                var n = 0
                while (n < bytes.size) {
                    val read = input.read(bytes, n, bytes.size - n)
                    if (read <= 0) break
                    n += read
                }
                audioHeader(if (n == bytes.size) bytes else bytes.copyOf(n))
            }
        }
        val ext = fileName.substringAfterLast('.', "").lowercase()
        val fallback = copy(codec = header?.codec ?: ext, sampleRate = header?.rate ?: 0, bitDepth = header?.bits ?: 0)
        val result = readMetadata(context, uri) { m ->
            fun tag(key: Int) = cleanMetadata(m.extractMetadata(key))
            fallback.copy(
                year = tag(MediaMetadataRetriever.METADATA_KEY_YEAR),
                albumArtist = tag(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST),
                discNumber = tag(MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER)
                    .substringBefore('/').trim().toIntOrNull()?.coerceAtLeast(0) ?: 0,
                trackNumber = tag(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER),
                sampleRate = if (fallback.sampleRate == 0 && Build.VERSION.SDK_INT >= 31)
                    tag(MediaMetadataRetriever.METADATA_KEY_SAMPLERATE).toIntOrNull() ?: 0 else fallback.sampleRate,
                bitDepth = if (Build.VERSION.SDK_INT >= 31 && fallback.bitDepth == 0)
                    tag(MediaMetadataRetriever.METADATA_KEY_BITS_PER_SAMPLE).toIntOrNull() ?: 0 else fallback.bitDepth,
            )
        } ?: fallback
        if (ext == "wav" || ext == "wave") {
            val tags = embeddedTags(context, uri) ?: return result
            return result.copy(title = tags.title ?: result.title, artist = tags.artist ?: result.artist,
                album = tags.album ?: result.album, year = tags.year ?: result.year,
                trackNumber = tags.trackNumber ?: result.trackNumber)
        }
        if (header != null || ext !in listOf("m4a", "mp4", "mp3", "m4b")) return result
        return readMedia {
            val extractor = MediaExtractor()
            try {
                extractor.setDataSource(context, uri, null)
                val format = (0 until extractor.trackCount).map(extractor::getTrackFormat)
                    .first { it.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
                val mime = format.getString(MediaFormat.KEY_MIME).orEmpty()
                val config = format.getByteBuffer("csd-0")
                val alac = mime.contains("alac")
                result.copy(codec = if (alac) "alac" else if (ext == "mp3") "mp3" else "aac",
                    sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE),
                    bitDepth = if (alac && config != null && config.limit() >= 24)
                        config.get(config.limit() - 19).toInt() else result.bitDepth)
            } finally {
                extractor.release()
            }
        } ?: result
    }

    private fun documentKey(uri: Uri): String = "${uri.authority}/${DocumentsContract.getDocumentId(uri)}"

    private fun cleanMetadata(value: String?): String = value.orEmpty().trim().takeUnless { it == "<unknown>" }.orEmpty()

    private fun readTags(context: Context, uri: Uri): AudioTagReader.Tags? = readMedia {
        context.contentResolver.openInputStream(uri)?.buffered()?.use(AudioTagReader::read)
    }

    private fun readText(context: Context, uri: Uri): String? = readMedia {
        context.contentResolver.openInputStream(uri)?.use { input ->
            val bytes = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (bytes.size() < MAX_SIDECAR_BYTES) {
                val count = input.read(buffer, 0, minOf(buffer.size, MAX_SIDECAR_BYTES - bytes.size()))
                if (count < 0) return@use Cue.decodeCueBuffer(bytes.toByteArray())
                bytes.write(buffer, 0, count)
            }
            if (input.read() < 0) Cue.decodeCueBuffer(bytes.toByteArray()) else null
        }
    }

    private fun <T> readMetadata(context: Context, uri: Uri, read: (MediaMetadataRetriever) -> T): T? = readMedia {
        val metadata = MediaMetadataRetriever()
        try {
            metadata.setDataSource(context, uri)
            read(metadata)
        } finally {
            metadata.release()
        }
    }

    private inline fun <T> readMedia(read: () -> T): T? = try {
        read()
    } catch (_: IOException) {
        null
    } catch (_: RuntimeException) {
        // 授权撤销、文档移动及设备解码器拒绝读取时，继续扫描其他文件。
        null
    }
}
