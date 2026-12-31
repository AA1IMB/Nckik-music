package com.nckik.music.core

import java.math.BigDecimal
import java.math.BigInteger
import java.math.MathContext
import java.math.RoundingMode
import java.net.IDN
import java.security.MessageDigest
import java.text.Normalizer
import java.time.Instant
import java.time.format.DateTimeFormatterBuilder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

object PlaylistCodec {
    const val PLAYLIST_JSON_EXT = ".nckik-pl.json"
    const val BACKUP_SCHEMA = "nckik-backup"
    const val BACKUP_VERSION = 1
    const val USER_LISTS_VERSION = 2

    val BACKUP_SETTINGS_ALLOWLIST = listOf(
        "theme", "glassStyle", "customTheme", "volume", "shuffle", "repeat", "muted", "lat", "lon", "city", "globalKeys",
        "quality", "lyricTrans", "lyricOffsets", "closeAction", "taskbarProgress", "lowMotion",
        "dlyrLocked", "dlyrStyle", "keyMap", "usbExclusive", "gapless", "replayGain", "rgPreamp",
        "rgBypassBitPerfect", "peq", "rgTargetLufs", "crossfadeSec", "fadeOnPause", "crossfadeSameAlbumGapless",
        "deviceProfilesEnabled", "deviceSafeVolumeCap", "deviceSafeVolumeMax", "deviceProfiles",
        "autoSyncDirs", "autoSourceFallback", "unplayableAction", "bilAutoLyric", "bilLyricBindings", "lyricBindings",
    )

    private val bilTrackId = Regex("""bil:BV[0-9A-Za-z]{10}(?::\d+)?""")
    private val bilLyricId = Regex("""(?:ne:[1-9]\d*|qq:[0-9A-Za-z]{8,24})""")
    private val playlistOnlineId = Regex("""(?:ne:\d+|${bilTrackId.pattern}|qq:[0-9A-Za-z]{8,24}|kg:[0-9A-Fa-f]{32})""")
    private val onlineTrackId = Regex("""(?:ne|bil|qq|kg):[a-z0-9_-]+(?::[a-z0-9_-]+)*""", RegexOption.IGNORE_CASE)
    private val portableLocalId = Regex("local:[a-f0-9]{64}")
    private val pcCopyId = Regex("pcfile:[a-f0-9]{64}:[a-f0-9]{24}")
    private val pathLikeId = Regex("""[\\/]|^(?:[a-z]:|file:)""", RegexOption.IGNORE_CASE)
    private val driveOrUnc = Regex("""^(?:[a-zA-Z]:|\\\\)""")
    private val absoluteWindowsPath = Regex("""^(?:[a-zA-Z]:[\\/]|\\\\)""")
    private val windowsPrefix = Regex("""^(?:[a-zA-Z]:|\\\\[^\\]+\\[^\\]+)""")
    private val webUrlPrefix = Regex("""^(?:https?:)?//""", RegexOption.IGNORE_CASE)
    private val fileUrlPrefix = Regex("^file://", RegexOption.IGNORE_CASE)
    private val schemePrefix = Regex("""^[a-zA-Z][a-zA-Z\d+.-]*://""")
    private val dataImageRef = Regex("""data(?::|%3a)image(?:/|%2f)""", RegexOption.IGNORE_CASE)
    private val lineEndings = Regex("[\r\n]+")
    private val extInf = Regex("""#EXTINF[\s\p{Zs}\u2028\u2029\uFEFF]*:[\s\p{Zs}\u2028\u2029\uFEFF]*(-?\d+(?:\.\d+)?)[\s\p{Zs}\u2028\u2029\uFEFF]*,([^\u2028\u2029]*)""", RegexOption.IGNORE_CASE)
    private val sources = mapOf("ne" to "netease", "bil" to "bilibili", "qq" to "qqapp", "kg" to "kugou")
    private val isoDate = DateTimeFormatterBuilder().appendInstant(3).toFormatter()
    private val emptyObject = JsonObject(emptyMap())
    private val emptyArray = JsonArray(emptyList())

    class PlaylistPaths(
        val fileURLToPath: (String, String) -> String = ::playlistFileUrlToPath,
        val resolveRelative: (String, String) -> String = ::resolvePlaylistPath,
        val basename: (String) -> String = ::playlistBasename,
    )

    class BackupOptions(
        val defaultSettings: JsonObject = DEFAULT_BACKUP_SETTINGS,
        val normalizeDlyrStyle: (JsonObject) -> JsonObject = ::desktopDlyrStyle,
        val normalizeKeyMap: (JsonObject) -> JsonObject = ::desktopKeyMap,
        val hashFn: (String) -> String = ::sha256,
    )

    private fun JsonElement?.record(): JsonObject = this as? JsonObject ?: emptyObject
    private fun JsonElement?.array(): JsonArray = this as? JsonArray ?: emptyArray
    private fun JsonObject.text(key: String): String = this[key].wireString().orEmpty()
    private fun JsonObject.number(key: String): Double = this[key].wireNumber()?.takeIf { it >= 0 } ?: 0.0
    private fun JsonObject.rows(key: String): List<JsonObject> = this[key].array().map { it.record() }
    private fun objects(rows: Iterable<JsonObject>): JsonArray = JsonArray(rows.toList())

    private fun JsonObject.orderedEntries(): List<Map.Entry<String, JsonElement>> {
        // JavaScript 按数值顺序枚举数组索引形式的对象键，其余键沿用插入顺序。
        val indices = mutableListOf<Pair<Long, Map.Entry<String, JsonElement>>>()
        val other = mutableListOf<Map.Entry<String, JsonElement>>()
        for (entry in entries) {
            val index = entry.key.toLongOrNull()
            if (index != null && index in 0..4_294_967_294L && index.toString() == entry.key) {
                indices += index to entry
            } else {
                other += entry
            }
        }
        return indices.sortedBy { it.first }.map { it.second } + other
    }

    // 使用 JavaScript 的十进制表示，确保 SHA-256 输入和 EXTINF 数值与桌面端一致。
    private fun numberText(value: Double): String {
        if (value == 0.0) return "0"
        val exact = BigDecimal(value)
        val shortest = (1..17).asSequence()
            .map { exact.round(MathContext(it, RoundingMode.HALF_EVEN)) }
            .first { it.toDouble() == value }.stripTrailingZeros()
        if (kotlin.math.abs(value) in 1e-6..<1e21) return shortest.toPlainString()
        val digits = shortest.unscaledValue().abs().toString()
        val exponent = digits.length - 1 - shortest.scale()
        val fraction = digits.drop(1).takeIf(String::isNotEmpty)?.let { ".$it" }.orEmpty()
        val exponentSign = if (exponent >= 0) "+" else ""
        return (if (value < 0) "-" else "") + digits.first() + fraction + "e" + exponentSign + exponent
    }

    private val decimal = Regex("""[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?""")
    private fun numericString(value: String): Double? {
        val text = value.trimWire()
        val radix = when (text.take(2).lowercase()) {
            "0x" -> 16
            "0b" -> 2
            "0o" -> 8
            else -> return text.takeIf(decimal::matches)?.toDoubleOrNull()
        }
        val digits = text.drop(2)
        return digits.takeIf { it.isNotEmpty() && it.all { char -> char.code < 128 && char.digitToIntOrNull(radix) != null } }
            ?.let { BigInteger(it, radix).toDouble() }
    }

    private fun durationSeconds(value: JsonElement?): Double {
        val number = when (value) {
            is JsonArray -> numericString(value.joinToString(",") { jsArrayValue(it) })
            else -> value.wireNumber() ?: value.wireString()?.let(::numericString)
                ?: if (value.wireBoolean() == true) 1.0 else null
        }
        return number?.takeIf { it.isFinite() && it > 0 } ?: 0.0
    }

    private fun jsText(value: JsonElement?): String = when (value) {
        null -> "undefined"
        JsonNull -> "null"
        is JsonArray -> value.joinToString(",") { jsArrayValue(it) }
        is JsonObject -> "[object Object]"
        is JsonPrimitive -> value.wireNumber()?.let(::numberText) ?: value.content
    }

    private fun jsArrayValue(value: JsonElement?): String = if (value == null || value == JsonNull) "" else jsText(value)

    fun normalizePlaylistFileItems(list: Iterable<JsonElement>): List<JsonObject> {
        val seen = mutableSetOf<String>()
        return list.mapNotNull { value ->
            val row = value.record()
            val id = row.text("id")
            if (id.isEmpty() || id.any { it in "\u0000\r\n" } || !seen.add(id)) return@mapNotNull null
            buildJsonObject {
                put("id", id)
                put("title", row.text("title").ifEmpty { "未知曲目" })
                put("artist", row.text("artist"))
                put("album", row.text("album"))
                put("albumMid", row.text("albumMid"))
                put("duration", durationSeconds(row["duration"]))
                val cover = row.text("coverUrl")
                if (webUrlPrefix.containsMatchIn(cover)) put("coverUrl", cover)
            }
        }
    }

    fun encodePlaylist(items: List<JsonObject>, format: String, exportedAt: String? = null): String {
        if (format == "json") {
            val file = buildJsonObject {
                put("version", 1)
                put("exportedAt", exportedAt ?: isoDate.format(Instant.now()))
                put("items", objects(items))
            }
            return codecJson.encodeToString(JsonObject.serializer(), file) + "\n"
        }
        return buildString {
            appendLine("#EXTM3U")
            for (row in items) {
                val artist = requireNotNull(row["artist"].wireString()) { "歌单曲目 artist 必须为字符串" }
                val title = requireNotNull(row["title"].wireString()) { "歌单曲目 title 必须为字符串" }
                append("#EXTINF:").append(jsText(row["duration"])).append(',')
                append(artist.replace(lineEndings, " ")).append(" - ").appendLine(title.replace(lineEndings, " "))
                appendLine(jsArrayValue(row["id"]))
            }
        }
    }

    private data class TrackInfo(val title: String, val artist: String, val duration: Double)

    private fun readExtInf(line: String): TrackInfo? {
        val match = extInf.matchEntire(line) ?: return null
        val label = match.groupValues[2]
        return TrackInfo(
            label.substringAfter(" - ").trimWire(),
            label.substringBefore(" - ", "").trimWire(),
            durationSeconds(JsonPrimitive(match.groupValues[1])),
        )
    }

    fun decodePlaylist(
        text: String,
        format: String,
        filePath: String = "",
        paths: PlaylistPaths = PlaylistPaths(),
    ): List<JsonObject> {
        val body = text.removePrefix("\ufeff")
        if (format == "json") {
            val file = parseWireJson(text).record()
            require(file["version"].wireNumber() == 1.0 && file["items"] is JsonArray) { "无效的 Nckik 歌单" }
            return normalizePlaylistFileItems(file["items"].array())
        }
        val rows = mutableListOf<JsonObject>()
        var info: TrackInfo? = null
        for (raw in body.lineSequence()) {
            val line = raw.trimWire()
            if (line.isEmpty()) continue
            if (line.startsWith('#')) {
                readExtInf(line)?.let { info = it }
                continue
            }
            val meta = info
            info = null
            if ('\u0000' in line) continue
            val id = try {
                when {
                    playlistOnlineId.matches(line) -> line
                    fileUrlPrefix.containsMatchIn(line) -> {
                        val file = fileUrl(line)
                        val path = paths.fileURLToPath(line, filePath)
                        val cuePath = path + file.fragment
                        if (file.fragment.isNotEmpty() && Cue.isCueTrackPath(cuePath)) cuePath else path
                    }
                    schemePrefix.containsMatchIn(line) && !driveOrUnc.containsMatchIn(line) -> continue
                    absoluteWindowsPath.containsMatchIn(line) -> line
                    else -> paths.resolveRelative(filePath, line)
                }
            } catch (_: Exception) {
                continue
            }
            rows += buildJsonObject {
                put("id", id)
                val title = meta?.title.orEmpty().ifEmpty {
                    if (playlistOnlineId.matches(id)) id else paths.basename(id)
                }
                put("title", title)
                if (meta != null) {
                    put("artist", meta.artist)
                    put("duration", meta.duration)
                }
            }
        }
        return normalizePlaylistFileItems(rows)
    }

    private fun windowsPath(value: String): Boolean =
        driveOrUnc.containsMatchIn(value) || (!value.startsWith('/') && '\\' in value)

    private fun resolvePlaylistPath(filePath: String, id: String): String {
        val windows = windowsPath(filePath)
        val separator = if (windows) '\\' else '/'
        val base = if (windows) filePath.replace('/', '\\') else filePath
        val entry = if (windows) id.replace('/', '\\') else id
        val prefix = if (windows) windowsPrefix.find(base)?.value.orEmpty() else ""
        val directoryEnd = (base.lastIndexOf(separator) + 1).coerceAtLeast(prefix.length)
        val joined = if (entry.startsWith(separator)) entry else base.substring(prefix.length, directoryEnd) + entry
        val rooted = joined.startsWith(separator) || prefix.startsWith("\\\\")
        val parts = mutableListOf<String>()
        for (part in joined.split(separator)) {
            when (part) {
                "", "." -> Unit
                ".." -> if (parts.isNotEmpty() && parts.last() != "..") parts.removeAt(parts.lastIndex)
                    else if (!rooted) parts.add(part) else Unit
                else -> parts.add(part)
            }
        }
        val path = parts.joinToString(separator.toString()).ifEmpty { if (prefix.isEmpty() && !rooted) "." else "" }
        return prefix + (if (rooted) separator.toString() else "") + path
    }

    private fun playlistBasename(id: String): String {
        val name = id.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
        val dot = name.lastIndexOf('.')
        return if (dot > 0 && name != "..") name.substring(0, dot) else name
    }

    private data class FileUrl(val host: String, val path: String, val fragment: String)

    private fun fileUrl(value: String): FileUrl {
        val url = value.filterNot { it in "\t\r\n" }.substringAfter(':')
        val location = url.substringBefore('#').substringBefore('?').replace('\\', '/')
        val authorityAndPath = location.removePrefix("//")
        var host = authorityAndPath.substringBefore('/')
        var path = "/" + authorityAndPath.substringAfter('/', "")
        if (host.matches(Regex("[a-zA-Z][:|]"))) {
            path = "/$host$path"
            host = ""
        }
        if (host.isNotEmpty()) host = urlHost(host).takeUnless { it == "localhost" }.orEmpty()
        path = path.replaceFirst(Regex("^/([a-zA-Z])\\|(?=/|$)"), "/$1:")
        return FileUrl(host, normalizeUrlPath(path, protectDrive = true), url.substringAfter('#', "").let {
            if (it.isEmpty()) "" else "#" + encodeUrlPart(it, " \"<>\u0060")
        })
    }

    private fun playlistFileUrlToPath(value: String, filePath: String): String {
        val url = fileUrl(value)
        val windows = windowsPath(filePath)
        require(!url.path.contains("%2f", ignoreCase = true) && (!windows || !url.path.contains("%5c", ignoreCase = true))) {
            "无效的文件地址"
        }
        val path = decodeUrlPart(url.path)
        if (windows) {
            val id = path.replace('/', '\\')
            if (url.host.isNotEmpty()) return "\\\\" + url.host + id
            if (Regex("""^\\[a-zA-Z]:\\""").containsMatchIn(id)) return id.drop(1)
        } else if (url.host.isEmpty()) {
            return path
        }
        throw IllegalArgumentException("无效的本地文件地址")
    }

    private fun normalizeUrlPath(path: String, protectDrive: Boolean = false): String {
        val parts = path.removePrefix("/").split('/')
        val result = mutableListOf<String>()
        for ((index, part) in parts.withIndex()) {
            when (part.replace("%2e", ".", ignoreCase = true)) {
                "." -> if (index == parts.lastIndex) result.add("") else Unit
                ".." -> {
                    val driveRoot = protectDrive && result.size == 1 && result[0].matches(Regex("[a-zA-Z]:"))
                    if (result.isNotEmpty() && !driveRoot) result.removeAt(result.lastIndex)
                    if (index == parts.lastIndex) result.add("")
                }
                else -> result.add(part)
            }
        }
        return "/" + result.joinToString("/")
    }

    private fun decodeUrlPart(value: String): String {
        val bytes = java.io.ByteArrayOutputStream()
        var index = 0
        while (index < value.length) {
            if (value[index] == '%') {
                require(index + 2 < value.length)
                val high = value[index + 1].digitToIntOrNull(16)
                val low = value[index + 2].digitToIntOrNull(16)
                require(high != null && low != null && value[index + 1].code < 128 && value[index + 2].code < 128)
                bytes.write(high * 16 + low)
                index += 3
            } else {
                val codePoint = value.codePointAt(index)
                bytes.write(String(Character.toChars(codePoint)).toByteArray(Charsets.UTF_8))
                index += Character.charCount(codePoint)
            }
        }
        return Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString()
    }

    private fun encodeUrlPart(value: String, extra: String): String = buildString {
        value.toByteArray(Charsets.UTF_8).forEach { byte ->
            val code = byte.toInt() and 255
            if (code in 33..126 && code.toChar() !in extra) append(code.toChar())
            else append('%').append(code.toString(16).uppercase().padStart(2, '0'))
        }
    }

    private fun urlHost(raw: String): String {
        if (raw.startsWith('[') && raw.endsWith(']')) {
            return java.net.URI("http://$raw").host.lowercase()
        }
        val host = decodeUrlPart(raw)
        require(host.isNotEmpty() && host.none { it <= ' ' || it in "#%/:<>?@[\\]^|\u007f" })
        return IDN.toASCII(host).lowercase()
    }

    private fun cleanCoverUrl(value: String): String? {
        if (!webUrlPrefix.containsMatchIn(value) || dataImageRef.containsMatchIn(value)) return null
        return runCatching {
            val url = value.trimEnd { it <= ' ' }.filterNot { it in "\t\r\n" }
            val scheme = if (url.startsWith("//")) "https" else url.substringBefore(':').lowercase()
            val body = if (url.startsWith("//")) url else url.substringAfter(':')
            val location = body.substringBefore('#').substringBefore('?').replace('\\', '/').trimStart('/')
            val authority = location.substringBefore('/')
            if ('@' in authority) require(authority.substringBeforeLast('@') in setOf("", ":"))
            val hostAndPort = authority.substringAfterLast('@')
            val hostEnd = if (hostAndPort.startsWith('[')) hostAndPort.indexOf(']') + 1
                else hostAndPort.indexOf(':').takeIf { it >= 0 } ?: hostAndPort.length
            val host = urlHost(hostAndPort.take(hostEnd))
            val portSuffix = hostAndPort.drop(hostEnd)
            require(portSuffix.isEmpty() || portSuffix.startsWith(':'))
            val port = portSuffix.drop(1).takeIf(String::isNotEmpty)?.let {
                require(it.all { char -> char in '0'..'9' })
                it.toInt().also { number -> require(number in 0..65535) }
            }
            val path = normalizeUrlPath("/" + location.substringAfter('/', ""))
            val beforeFragment = body.substringBefore('#')
            buildString {
                append(scheme).append("://").append(host)
                if (port != null && port != if (scheme == "http") 80 else 443) append(':').append(port)
                append(encodeUrlPart(path, " \"<>?\u0060{}"))
                if ('?' in beforeFragment) append('?').append(encodeUrlPart(beforeFragment.substringAfter('?'), " \"<>'"))
                if ('#' in body) append('#').append(encodeUrlPart(body.substringAfter('#'), " \"<>\u0060"))
            }.takeIf { it.length <= 2048 }
        }.getOrNull()
    }

    private fun cleanText(value: String, limit: Int): String =
        if (value.trimStart(Char::isWireSpace).startsWith("data:", ignoreCase = true) || dataImageRef.containsMatchIn(value)) {
            ""
        } else {
            value.take(limit)
        }

    private fun validListId(id: String?): Boolean = id != null && id.trimWire().isNotEmpty() &&
        id.none { it <= '\u001f' } && !id.trimStart(Char::isWireSpace).startsWith("data:", ignoreCase = true)

    private fun cleanTrackRef(row: JsonObject, id: String): JsonObject = buildJsonObject {
        put("id", id)
        put("title", cleanText(row.text("title"), 120).ifEmpty { "未知曲目" })
        put("artist", cleanText(row.text("artist"), 80))
        put("duration", row.number("duration"))
        val source = sources[id.substringBefore(':', "")] ?: row.text("source").takeIf { it in sources.values } ?: "local"
        put("source", source)
        cleanText(row.text("album"), 120).takeIf(String::isNotEmpty)?.let { put("album", it) }
        cleanText(row.text("albumMid"), 40).takeIf(String::isNotEmpty)?.let { put("albumMid", it) }
        cleanCoverUrl(row.text("coverUrl"))?.let { put("coverUrl", it) }
    }

    private fun cleanList(list: JsonElement?, timestamp: String, limit: Int = Int.MAX_VALUE, allowRepeats: Boolean = false): JsonArray {
        val seen = mutableSetOf<String>()
        return objects(list.array().asSequence().mapNotNull { value ->
            val row = value.record()
            val id = row.text("id")
            if (!validListId(id) || (!allowRepeats && !seen.add(id))) return@mapNotNull null
            val track = cleanTrackRef(row, id)
            val time = row[timestamp]?.takeIf { (it.wireNumber() ?: -1.0) >= 0.0 }
            if (time == null) track else JsonObject(track + (timestamp to time))
        }.take(limit).asIterable())
    }

    private fun cleanPlaylists(list: JsonElement?): JsonArray {
        val seen = mutableSetOf<String>()
        return objects(list.array().asSequence().mapNotNull { value ->
            val row = value.record()
            val id = row.text("id")
            val name = cleanText(row.text("name").trimWire(), 60).trimEnd(Char::isWireSpace)
            if (!validListId(id) || name.isEmpty() || !seen.add(id.trimWire())) return@mapNotNull null
            buildJsonObject {
                put("id", id.trimWire())
                put("name", name)
                put("createdAt", row.number("createdAt"))
                put("updatedAt", row.number("updatedAt"))
                val repeats = row["allowRepeats"] == JsonPrimitive(true)
                if (repeats) put("allowRepeats", true)
                put("tracks", cleanList(row["tracks"], "addedAt", 2000, repeats))
            }
        }.take(100).asIterable())
    }

    private fun cleanSourceFallbacks(value: JsonElement?): JsonObject {
        val mappings = linkedMapOf<String, JsonElement>()
        for ((id, item) in value.record().orderedEntries()) {
            val row = item.record()
            val targetId = row.text("targetId")
            if (!validListId(id) || !validListId(targetId)) continue
            val track = cleanTrackRef(row, targetId.trimWire())
            mappings[id.trimWire()] = buildJsonObject {
                put("targetId", targetId.trimWire())
                for ((key, field) in track) if (key != "id") put(key, field)
                put("updatedAt", row.number("updatedAt"))
            }
            if (mappings.size >= 500) break
        }
        return JsonObject(mappings)
    }

    fun normalizeUserLists(raw: JsonElement?): JsonObject {
        val data = raw.record()
        return buildJsonObject {
            put("version", USER_LISTS_VERSION)
            put("updatedAt", data.number("updatedAt"))
            put("favorites", cleanList(data["favorites"], "addedAt"))
            put("history", cleanList(data["history"], "playedAt", 200))
            put("playlists", cleanPlaylists(data["playlists"]))
            put("sourceFallbacks", cleanSourceFallbacks(data["sourceFallbacks"]))
        }
    }

    fun normalizeBilLyricBinding(raw: JsonElement?): JsonObject? {
        val row = raw as? JsonObject ?: return null
        val updatedAt = row.number("updatedAt")
        if (row["disabled"].wireBoolean() == true) return buildJsonObject {
            put("disabled", true)
            put("updatedAt", updatedAt)
        }
        val key = row.text("key")
        if (!bilLyricId.matches(key)) return null
        return buildJsonObject {
            put("key", key)
            put("saveTr", row["saveTr"].wireBoolean() != false)
            put("title", cleanText(row.text("title"), 120))
            put("artist", cleanText(row.text("artist"), 80))
            put("sourceLabel", cleanText(row.text("sourceLabel"), 40))
            put("updatedAt", updatedAt)
        }
    }

    fun normalizeBilLyricBindings(raw: JsonElement?): JsonObject = JsonObject(
        raw.record().entries.mapNotNull { (key, value) ->
            if (!bilTrackId.matches(key)) null else normalizeBilLyricBinding(value)?.let { key to it }
        }.sortedByDescending { it.second.number("updatedAt") }.take(500).toMap(),
    )

    fun bilLyricBindingFor(bindings: JsonObject, key: String): JsonObject? {
        if (!bilTrackId.matches(key)) return null
        val base = key.substringBeforeLast(':').takeIf { it != "bil" } ?: key
        return (bindings[key] ?: bindings["$base:0"] ?: bindings[base]) as? JsonObject
    }

    /** 全来源统一配词绑定规范化，兼容线上曲目 ID、可移植本地指纹及设备本地路径。 */
    fun normalizeLyricBinding(raw: JsonElement?): JsonObject? = normalizeBilLyricBinding(raw)

    fun normalizeLyricBindings(raw: JsonElement?, allowLocalPath: Boolean = false): JsonObject = JsonObject(
        raw.record().entries.mapNotNull { (key, value) ->
            val validKey = onlineTrackId.matches(key) || portableLocalId.matches(key) ||
                (allowLocalPath && validListId(key) && (pcCopyId.matches(key) || pathLikeId.containsMatchIn(key)))
            if (!validKey) null else normalizeLyricBinding(value)?.let { key to it }
        }.sortedByDescending { it.second.number("updatedAt") }.take(500).toMap(),
    )

    fun lyricBindingFor(bindings: JsonObject, key: String): JsonObject? {
        if (key.isEmpty()) return null
        (bindings[key] as? JsonObject)?.let { return it }
        return if (bilTrackId.matches(key)) bilLyricBindingFor(bindings, key) else null
    }

    fun portableLyricBindings(
        raw: JsonElement?,
        library: Iterable<JsonObject> = emptyList(),
        hashFn: (String) -> String = ::sha256,
    ): JsonObject {
        val localIds = libraryPaths(library).associate { (path, track) -> path to localBackupId(track, hashFn) }
        val mapped = linkedMapOf<String, JsonObject>()
        for ((key, value) in raw.record()) {
            val targetKey = if (pathLikeId.containsMatchIn(key)) localIds[key] ?: continue else key
            val binding = normalizeLyricBinding(value) ?: continue
            val prev = mapped[targetKey]
            if (prev == null || binding.number("updatedAt") >= prev.number("updatedAt")) mapped[targetKey] = binding
        }
        return normalizeLyricBindings(JsonObject(mapped))
    }

    fun bindBackupLyricBindings(
        bindings: JsonElement?,
        library: Iterable<JsonObject>?,
        hashFn: (String) -> String = ::sha256,
    ): JsonObject {
        val cleaned = normalizeLyricBindings(bindings, allowLocalPath = true)
        if (library == null) return cleaned
        val known = uniqueLocalPaths(library, hashFn)
        val rebound = linkedMapOf<String, JsonObject>()
        for ((key, value) in cleaned) {
            val row = value.record()
            val targetKey = if (portableLocalId.matches(key)) known[key].orEmpty().ifEmpty { key } else key
            val prev = rebound[targetKey]
            if (prev == null || row.number("updatedAt") >= prev.number("updatedAt")) rebound[targetKey] = row
        }
        return normalizeLyricBindings(JsonObject(rebound), allowLocalPath = true)
    }

    private val settingEnums = mapOf(
        "theme" to setOf("auto", "dark", "light"), "glassStyle" to setOf("frosted", "liquid"),
        "repeat" to setOf("off", "one", "all"),
        "quality" to setOf("standard", "higher", "exhigh", "lossless", "hires"), "closeAction" to setOf("exit", "tray"),
        "unplayableAction" to setOf("fallback", "skip"),
        "replayGain" to setOf("off", "track", "album"),
    )
    private val settingRanges = mapOf("volume" to 0.0..1.0, "lat" to -89.9..89.9, "lon" to -180.0..180.0, "rgPreamp" to -6.0..6.0,
        "rgTargetLufs" to -24.0..-10.0, "deviceSafeVolumeMax" to 0.0..1.0)
    private val cityName = Regex("""[\p{L}\p{M}\p{N} .,'’·()\-]*""")
    private val shortcutModifiers = Regex(
        "(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)", RegexOption.IGNORE_CASE,
    )
    private val shortcutKey = Regex(
        """(?:[!-~]|F(?:[1-9]|1\d|2[0-4])|Left|Right|Up|Down|Space|Plus|Backspace|Delete|Insert|Enter|Return|Tab|Escape|Esc|Home|End|PageUp|PageDown|Capslock|Numlock|Scrolllock|PrintScreen|Pause|VolumeUp|VolumeDown|VolumeMute|MediaPlayPause|MediaStop|MediaNextTrack|MediaPreviousTrack|num(?:\d|dec|add|sub|mult|div))""",
        RegexOption.IGNORE_CASE,
    )
    private val desktopShortcuts = mapOf(
        "toggle" to "Control+Alt+P", "prev" to "Control+Alt+Left", "next" to "Control+Alt+Right",
        "volUp" to "Control+Alt+Up", "volDown" to "Control+Alt+Down", "dlyrLock" to "Control+Alt+L",
    )

    private fun isBackupAccelerator(value: JsonElement): Boolean {
        val text = value.wireString()?.takeIf { it.length <= 80 }?.trimWire() ?: return false
        if (text.isEmpty()) return true
        val parts = text.split('+')
        return shortcutKey.matches(parts.last()) && parts.dropLast(1).all(shortcutModifiers::matches)
    }

    private fun desktopKeyMap(value: JsonObject): JsonObject =
        JsonObject(desktopShortcuts.mapValues { (key, fallback) -> JsonPrimitive(value[key].wireString()?.trimWire() ?: fallback) })

    private fun desktopDlyrStyle(value: JsonObject): JsonObject = buildJsonObject {
        put("fontSize", (value["fontSize"].wireNumber()?.coerceIn(16.0, 42.0) ?: 24.0).let { Math.round(it) })
        put("opacity", value["opacity"].wireNumber()?.coerceIn(0.45, 1.0) ?: 0.96)
        put("dualLine", value["dualLine"].wireBoolean() == true)
        put("colorMode", value.text("colorMode").takeIf { it in setOf("accent", "white", "custom") } ?: "accent")
        put("customColor", value.text("customColor").takeIf { it.matches(Regex("#[0-9a-fA-F]{6}")) }?.lowercase() ?: "#8ab4ff")
    }

    val DEFAULT_BACKUP_SETTINGS: JsonObject = buildJsonObject {
        put("theme", "auto")
        put("glassStyle", "frosted")
        put("customTheme", codecJson.encodeToJsonElement(CustomTheme.serializer(), Theme.DEFAULT_CUSTOM_THEME))
        put("volume", 0.78)
        put("shuffle", false)
        put("repeat", "off")
        put("muted", false)
        put("lat", 31.2304)
        put("lon", 121.4737)
        put("city", "上海")
        put("globalKeys", true)
        put("quality", "exhigh")
        put("lyricTrans", true)
        put("lyricOffsets", emptyObject)
        put("closeAction", "exit")
        put("taskbarProgress", true)
        put("lowMotion", false)
        put("dlyrLocked", false)
        put("dlyrStyle", desktopDlyrStyle(emptyObject))
        put("keyMap", desktopKeyMap(emptyObject))
        put("usbExclusive", false)
        put("gapless", false)
        put("replayGain", "off")
        put("rgPreamp", 0)
        put("rgBypassBitPerfect", true)
        put("rgTargetLufs", -18)
        put("crossfadeSec", 0)
        put("fadeOnPause", true)
        put("crossfadeSameAlbumGapless", true)
        put("deviceProfilesEnabled", false)
        put("deviceSafeVolumeCap", true)
        put("deviceSafeVolumeMax", 0.45)
        put("deviceProfiles", emptyObject)
        put("peq", codecJson.encodeToJsonElement(PeqConfig.serializer(), PeqConfig()))
        put("autoSyncDirs", true)
        put("autoSourceFallback", false)
        put("unplayableAction", "skip")
        put("bilAutoLyric", true)
        put("bilLyricBindings", emptyObject)
        put("lyricBindings", emptyObject)
    }

    fun backupSettings(raw: JsonObject, options: BackupOptions = BackupOptions()): JsonObject = buildJsonObject {
        val peq = (raw["peq"] as? JsonObject)?.let(Peq::normalizePeqConfig)
        val legacy = peq?.devicePresets?.takeIf { it.isNotEmpty() }?.let { devices ->
            JsonObject(devices.mapValues { JsonPrimitive(it.value) })
        }
        for (key in BACKUP_SETTINGS_ALLOWLIST) {
            val value = raw[key] ?: if (key == "deviceProfiles" && legacy != null) emptyObject else continue
            val choices = settingEnums[key]
            val range = settingRanges[key]
            val cleaned = when {
                choices != null -> value.takeIf { it.wireString() in choices }
                range != null -> value.wireNumber()?.coerceIn(range)?.let(::JsonPrimitive)
                key == "crossfadeSec" -> value.wireNumber()?.let { JsonPrimitive(PlaybackFade.normalizeFadeSettings(raw).crossfadeSec) }
                key == "deviceProfiles" -> (value as? JsonObject)?.let {
                    DeviceProfiles.normalizeDeviceProfiles(it, legacy)
                }
                key == "city" -> value.wireString()?.takeIf(cityName::matches)?.take(80)?.let(::JsonPrimitive)
                key == "lyricOffsets" && value is JsonObject -> buildJsonObject {
                    for ((id, offset) in value) {
                        if (onlineTrackId.matches(id) || portableLocalId.matches(id)) {
                            offset.wireNumber()?.let { put(id, it.coerceIn(-15.0, 15.0)) }
                        }
                    }
                }
                key == "bilLyricBindings" && value is JsonObject -> normalizeBilLyricBindings(value)
                key == "lyricBindings" && value is JsonObject -> normalizeLyricBindings(value)
                key == "peq" && peq != null -> codecJson.encodeToJsonElement(PeqConfig.serializer(), peq)
                key == "customTheme" && value is JsonObject -> Theme.portableTheme(value)
                key == "dlyrStyle" && value is JsonObject -> options.normalizeDlyrStyle(value)
                key == "keyMap" && value is JsonObject -> options.normalizeKeyMap(JsonObject(value.filterValues(::isBackupAccelerator)))
                key in listOf("bilAutoLyric", "fadeOnPause", "crossfadeSameAlbumGapless", "deviceProfilesEnabled", "deviceSafeVolumeCap")
                    || options.defaultSettings[key].wireBoolean() != null ->
                    value.takeIf { it.wireBoolean() != null }
                else -> null
            }
            if (cleaned != null) put(key, cleaned)
        }
    }

    private fun sha256(value: String): String = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }

    private fun wellFormedJsonString(value: String): String = buildString {
        for ((index, char) in value.withIndex()) {
            val unpaired = when {
                char.isHighSurrogate() -> value.getOrNull(index + 1)?.isLowSurrogate() != true
                char.isLowSurrogate() -> value.getOrNull(index - 1)?.isHighSurrogate() != true
                else -> false
            }
            if (unpaired) append("\\u").append(char.code.toString(16)) else append(char)
        }
    }

    fun localBackupId(track: JsonObject, hashFn: (String) -> String = ::sha256): String {
        val fields = listOf("title", "artist", "album").map { key ->
            val text = cleanText(track.text(key), if (key == "artist") 80 else 120)
                .let { if (key == "title") it.ifEmpty { "未知曲目" } else it }
            val normalized = Normalizer.normalize(text.trimWire(), Normalizer.Form.NFC).lowercase()
            wellFormedJsonString(JsonPrimitive(normalized).toString())
        }.toMutableList()
        val duration = track.number("duration")
        val floor = kotlin.math.floor(duration)
        fields += numberText(if (duration - floor >= 0.5) floor + 1 else floor)
        Cue.parseCueTrackPath(track.text("path").ifEmpty { track.text("id") })?.let { fields += it.trackNo.toString() }
        return "local:" + hashFn(fields.joinToString(",", "[", "]"))
    }

    private fun libraryPaths(library: Iterable<JsonObject>): Sequence<Pair<String, JsonObject>> =
        library.asSequence().map { it.text("path") to it }.filter { (path, _) -> pathLikeId.containsMatchIn(path) }

    private fun mapTracks(lists: JsonObject, transform: (JsonObject) -> JsonObject): Map<String, JsonElement> = mapOf(
        "favorites" to objects(lists.rows("favorites").map(transform)),
        "history" to objects(lists.rows("history").map(transform)),
        "playlists" to objects(lists.rows("playlists").map { row ->
            JsonObject(row + ("tracks" to objects(row.rows("tracks").map(transform))))
        }),
    )

    private fun portableUserLists(
        raw: JsonElement?,
        library: Iterable<JsonObject>,
        hashFn: (String) -> String,
    ): JsonObject {
        val lists = normalizeUserLists(raw)
        val localIds = libraryPaths(library).associate { (path, track) -> path to localBackupId(track, hashFn) }.toMutableMap()
        fun portableTrack(track: JsonObject): JsonObject {
            val originalId = track.text("id")
            val fields = track.toMutableMap()
            if (pathLikeId.containsMatchIn(originalId)) {
                fields["id"] = JsonPrimitive(localIds.getOrPut(originalId) { localBackupId(track, hashFn) })
                fields["source"] = JsonPrimitive("local")
            }
            val coverUrl = track.text("coverUrl")
            if (coverUrl.isNotEmpty()) fields["coverUrl"] = JsonPrimitive(coverUrl.substringBefore('?').substringBefore('#'))
            if (pathLikeId.containsMatchIn(track.text("albumMid"))) fields.remove("albumMid")
            return JsonObject(fields)
        }
        val tracks = mapTracks(lists, ::portableTrack).toMutableMap()
        tracks["playlists"] = objects(tracks["playlists"].array().map { value ->
            val row = value.record()
            val id = row.text("id")
            if (pathLikeId.containsMatchIn(id)) JsonObject(row + ("id" to JsonPrimitive("pl_" + hashFn(id)))) else row
        })
        val mappings = buildJsonObject {
            for ((id, value) in lists["sourceFallbacks"].record()) {
                val original = if (pathLikeId.containsMatchIn(id)) localIds[id] ?: continue else id
                val row = value.record()
                val track = portableTrack(JsonObject(row + ("id" to JsonPrimitive(row.text("targetId")))))
                put(original, JsonObject((track - "id") + ("targetId" to JsonPrimitive(track.text("id")))))
            }
        }
        return normalizeUserLists(JsonObject(lists + tracks + ("sourceFallbacks" to mappings)))
    }

    private fun uniqueLocalPaths(library: Iterable<JsonObject>, hashFn: (String) -> String): Map<String, String> {
        val known = mutableMapOf<String, String>()
        for ((path, track) in libraryPaths(library)) {
            val id = localBackupId(track, hashFn)
            val previous = known.putIfAbsent(id, path)
            // 元数据指纹有歧义时，保留可移植 ID，避免绑定到错误的文件。
            if (previous != null && previous != path) known[id] = ""
        }
        return known
    }

    fun portableLyricOffsets(
        offsets: Map<String, Double>,
        library: Iterable<JsonObject>,
        hashFn: (String) -> String = ::sha256,
    ): Map<String, Double> {
        if (offsets.keys.none(pathLikeId::containsMatchIn)) return offsets
        val ids = libraryPaths(library).filter { it.first in offsets }
            .associate { (path, track) -> path to localBackupId(track, hashFn) }
        return offsets.mapNotNull { (key, value) ->
            val id = if (pathLikeId.containsMatchIn(key)) ids[key] ?: return@mapNotNull null else key
            id to value
        }.toMap()
    }

    fun bindBackupLyricOffsets(
        offsets: Map<String, Double>,
        library: Iterable<JsonObject>,
        hashFn: (String) -> String = ::sha256,
    ): Map<String, Double> {
        if (offsets.keys.none(portableLocalId::matches)) return offsets
        val known = uniqueLocalPaths(library, hashFn)
        return offsets.mapKeys { (id, _) -> known[id].orEmpty().ifEmpty { id } }
    }

    fun bindBackupLocalTracks(
        lists: JsonObject,
        library: Iterable<JsonObject>?,
        hashFn: (String) -> String = ::sha256,
    ): JsonObject {
        if (library == null) return lists
        val known = uniqueLocalPaths(library, hashFn)
        fun resolve(id: String): String = if (portableLocalId.matches(id)) known[id].orEmpty().ifEmpty { id } else id
        val tracks = mapTracks(lists) { row -> JsonObject(row + ("id" to JsonPrimitive(resolve(row.text("id"))))) }
        val fallbacks = buildJsonObject {
            for ((id, value) in lists["sourceFallbacks"].record()) {
                val row = value.record()
                put(resolve(id), JsonObject(row + ("targetId" to JsonPrimitive(resolve(row.text("targetId"))))))
            }
        }
        return normalizeUserLists(JsonObject(lists + tracks + ("sourceFallbacks" to fallbacks)))
    }

    fun createBackup(
        appVersion: String,
        exportedAt: Number,
        settings: JsonObject = emptyObject,
        userLists: JsonElement? = null,
        library: Iterable<JsonObject> = emptyList(),
        options: BackupOptions = BackupOptions(),
        listeningStats: ListeningStats.StatsStore? = null,
    ): JsonObject {
        val playMode = settings.text("playMode")
        val withMode = if (playMode in setOf("seq", "one", "shuffle")) JsonObject(settings + mapOf(
            "shuffle" to JsonPrimitive(playMode == "shuffle"),
            "repeat" to JsonPrimitive(if (playMode == "one") "one" else "off"),
        )) else settings
        val current = if (withMode["lyricBindings"] is JsonObject) {
            JsonObject(withMode + ("lyricBindings" to portableLyricBindings(withMode["lyricBindings"], library, options.hashFn)))
        } else withMode
        val safeStats = listeningStats?.let { ListeningStats.prepareBackupStats(it) }
        return buildJsonObject {
            put("schema", BACKUP_SCHEMA)
            put("version", BACKUP_VERSION)
            put("appVersion", appVersion)
            put("exportedAt", exportedAt)
            put("settings", backupSettings(current, options))
            put("userLists", portableUserLists(userLists, library, options.hashFn))
            if (safeStats != null) put("listeningStats", ListeningStats.storeToJson(safeStats))
        }
    }

    private fun validTime(row: JsonObject, field: String): Boolean =
        field !in row || (row[field].wireNumber()?.let { it >= 0.0 } == true)

    private fun validTrackList(value: JsonElement?, timestamp: String): Boolean =
        value is JsonArray && value.all {
            it is JsonObject && validListId(it["id"].wireString()) && validTime(it, timestamp)
        }

    private fun validBackupLists(lists: JsonObject): Boolean {
        val playlists = lists["playlists"]
        val fallbacks = lists["sourceFallbacks"]
        return lists["version"].wireNumber() == USER_LISTS_VERSION.toDouble() && validTime(lists, "updatedAt") &&
            validTrackList(lists["favorites"], "addedAt") && validTrackList(lists["history"], "playedAt") &&
            playlists is JsonArray && playlists.all { row ->
                row is JsonObject && validListId(row["id"].wireString()) && row.text("name").trimWire().isNotEmpty() &&
                    validTime(row, "createdAt") && validTime(row, "updatedAt") && validTrackList(row["tracks"], "addedAt")
            } && fallbacks is JsonObject && fallbacks.all { (id, row) ->
                validListId(id) && row is JsonObject && validListId(row["targetId"].wireString()) && validTime(row, "updatedAt")
            }
    }

    fun decodeBackup(text: String, options: BackupOptions = BackupOptions()): JsonObject {
        val data = parseWireJson(text).record()
        require(data.text("schema") == BACKUP_SCHEMA && data["version"].wireNumber() == BACKUP_VERSION.toDouble()) {
            "备份格式或版本不受支持"
        }
        val settings = data["settings"]
        val lists = data["userLists"]
        val appVersion = data.text("appVersion")
        val exportedAt = data["exportedAt"]
        val rawStats = data["listeningStats"]
        val hasStats = rawStats != null && rawStats != JsonNull
        val validStats = !hasStats || (rawStats is JsonObject &&
            rawStats["version"].wireNumber() == ListeningStats.STATS_VERSION.toDouble() &&
            rawStats["events"] is JsonArray)
        require(appVersion.trimWire().isNotEmpty() && exportedAt?.wireNumber()?.let { it in 0.0..8.64e15 } == true &&
            settings is JsonObject && lists is JsonObject && validBackupLists(lists) && validStats
        ) { "备份数据结构不完整或无效" }
        val safeSettings = backupSettings(settings, options)
        require(BACKUP_SETTINGS_ALLOWLIST.none { it in settings && it !in safeSettings }) { "备份中的设置值无效" }
        val safeStats = if (hasStats) {
            ListeningStats.prepareBackupStats(ListeningStats.normalizeStatsStore(rawStats, ListeningStats.BACKUP_MAX_EVENTS))
        } else null
        return buildJsonObject {
            put("appVersion", appVersion)
            put("exportedAt", exportedAt)
            put("settings", safeSettings)
            put("userLists", portableUserLists(lists, emptyList(), options.hashFn))
            if (safeStats != null) put("listeningStats", ListeningStats.storeToJson(safeStats))
        }
    }

    fun backupSummary(data: JsonObject): JsonObject {
        val lists = data["userLists"].record()
        val statsEvents = (data["listeningStats"] as? JsonObject)?.get("events")?.array()?.size ?: 0
        return buildJsonObject {
            data["appVersion"]?.let { put("appVersion", it) }
            data["exportedAt"]?.let { put("exportedAt", it) }
            put("favorites", lists["favorites"].array().size)
            put("history", lists["history"].array().size)
            put("playlists", lists["playlists"].array().size)
            put("playlistTracks", lists.rows("playlists").sumOf { it["tracks"].array().size })
            put("fallbacks", lists["sourceFallbacks"].record().size)
            put("settingsKeys", data["settings"].record().size)
            if (statsEvents > 0) put("statsEvents", statsEvents)
        }
    }

    private fun mergeTracks(
        local: List<JsonObject>, imported: List<JsonObject>, timestamp: String, limit: Int = Int.MAX_VALUE,
    ): JsonArray {
        val byId = local.associateBy { it.text("id") }.toMutableMap()
        for (row in imported) {
            val id = row.text("id")
            val old = byId[id]
            if (old == null || row.number(timestamp) > old.number(timestamp)) byId[id] = row
        }
        return objects(byId.values.sortedByDescending { it.number(timestamp) }.take(limit))
    }

    fun mergeUserLists(current: JsonObject, incoming: JsonObject, now: () -> Number = System::currentTimeMillis): JsonObject {
        val playlists = current.rows("playlists").toMutableList()
        val ids = mutableMapOf<String, Int>()
        val names = mutableMapOf<String, Int>()
        playlists.forEachIndexed { index, row ->
            ids[row.text("id")] = index
            names.putIfAbsent(row.text("name"), index)
        }
        for (row in incoming.rows("playlists")) {
            val id = row.text("id")
            val index = ids[id] ?: names[row.text("name")]
            if (index == null) {
                if (playlists.size < 100) {
                    ids[id] = playlists.size
                    playlists.add(row)
                }
                continue
            }
            val old = playlists[index]
            val oldTracks = old.rows("tracks")
            val known = oldTracks.mapTo(mutableSetOf()) { it.text("id") }
            val tracks = (oldTracks + row.rows("tracks").filter { it.text("id") !in known }).take(2000)
            val oldTime = old.number("updatedAt")
            val newTime = row.number("updatedAt")
            val name = if (old.text("id") == id && newTime > oldTime) row.text("name") else old.text("name")
            playlists[index] = JsonObject(old + mapOf(
                "name" to JsonPrimitive(name),
                "tracks" to objects(tracks),
                "updatedAt" to JsonPrimitive(maxOf(oldTime, newTime, if (tracks.size > oldTracks.size) now().toDouble() else 0.0)),
            ))
        }
        val fallbacks = current["sourceFallbacks"].record().toMutableMap()
        for ((id, row) in incoming["sourceFallbacks"].record()) {
            val old = fallbacks[id]
            if (old == null || row.record().number("updatedAt") > old.record().number("updatedAt")) fallbacks[id] = row
        }
        return normalizeUserLists(buildJsonObject {
            put("updatedAt", maxOf(now().toDouble(), current.number("updatedAt"), incoming.number("updatedAt")))
            put("favorites", mergeTracks(current.rows("favorites"), incoming.rows("favorites"), "addedAt"))
            put("history", mergeTracks(current.rows("history"), incoming.rows("history"), "playedAt", 200))
            put("playlists", objects(playlists))
            put("sourceFallbacks", JsonObject(fallbacks))
        })
    }

    fun mergeBackupSettings(
        current: JsonObject,
        incoming: JsonObject,
        mode: String,
        defaultSettings: JsonObject = DEFAULT_BACKUP_SETTINGS,
    ): JsonObject {
        val settings = current.toMutableMap()
        if (mode == "overwrite") {
            for (key in BACKUP_SETTINGS_ALLOWLIST) {
                val default = defaultSettings[key]
                if (default == null) settings.remove(key) else settings[key] = default
            }
        }
        // 旧备份只带布尔开关，不能让本机或覆盖模式的默认枚举遮蔽它。
        if ("autoSourceFallback" in incoming && "unplayableAction" !in incoming) {
            settings.remove("unplayableAction")
        }
        settings.putAll(incoming)
        if (mode == "merge" && "deviceProfiles" in incoming) {
            settings["deviceProfiles"] = DeviceProfiles.mergeDeviceProfiles(
                current["deviceProfiles"].record(), incoming["deviceProfiles"].record())
        }
        if (mode == "merge" && "customTheme" in incoming) {
            val theme = Theme.normalizeCustomTheme(current["customTheme"])
            val merged = incoming["customTheme"].record().toMutableMap()
            if (theme.bgImage.isNotEmpty()) merged["bgImage"] = JsonPrimitive(theme.bgImage)
            if (theme.fontFile.isNotEmpty()) merged["fontFile"] = JsonPrimitive(theme.fontFile)
            settings["customTheme"] = JsonObject(merged)
        }
        if (mode == "merge" && "lyricOffsets" in incoming) {
            settings["lyricOffsets"] = JsonObject(current["lyricOffsets"].record() + incoming["lyricOffsets"].record())
        }
        if (mode == "merge" && "bilLyricBindings" in incoming) {
            val bindings = normalizeBilLyricBindings(current["bilLyricBindings"]).toMutableMap()
            for ((key, row) in normalizeBilLyricBindings(incoming["bilLyricBindings"])) {
                val old = bindings[key]
                if (old == null || row.record().number("updatedAt") >= old.record().number("updatedAt")) bindings[key] = row
            }
            settings["bilLyricBindings"] = normalizeBilLyricBindings(JsonObject(bindings))
        }
        if (mode == "merge" && ("lyricBindings" in incoming || "lyricBindings" in current)) {
            val bindings = normalizeLyricBindings(current["lyricBindings"], allowLocalPath = true).toMutableMap()
            val incomingBil = if ("bilLyricBindings" in incoming) normalizeBilLyricBindings(incoming["bilLyricBindings"]) else emptyObject
            val incomingAll = if ("lyricBindings" in incoming) normalizeLyricBindings(incoming["lyricBindings"], allowLocalPath = true) else emptyObject
            for ((key, row) in incomingBil.entries + incomingAll.entries) {
                val old = bindings[key]
                if (old == null || row.record().number("updatedAt") >= old.record().number("updatedAt")) bindings[key] = row
            }
            settings["lyricBindings"] = normalizeLyricBindings(JsonObject(bindings), allowLocalPath = true)
        }
        if (mode == "overwrite" || "shuffle" in incoming || "repeat" in incoming) {
            val oldMode = current.text("playMode")
            val legacy = mode == "merge" && oldMode.isNotEmpty()
            val shuffle = incoming["shuffle"]?.takeUnless { it == JsonNull }
                ?: if (legacy) JsonPrimitive(oldMode == "shuffle") else settings["shuffle"]
            val repeat = incoming["repeat"]?.takeUnless { it == JsonNull }
                ?: if (legacy) JsonPrimitive(if (oldMode == "one") "one" else "off") else settings["repeat"]
            settings["playMode"] = JsonPrimitive(when {
                shuffle.wireBoolean() == true -> "shuffle"
                repeat.wireString() == "one" -> "one"
                else -> "seq"
            })
            if (shuffle == null) settings.remove("shuffle") else settings["shuffle"] = shuffle
            if (repeat == null) settings.remove("repeat") else settings["repeat"] = repeat
        }
        return JsonObject(settings)
    }
}
