package com.nckik.music.sources

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.StringReader
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.ProtocolException
import java.net.Proxy
import java.net.Socket
import java.net.URI
import java.util.Base64
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.serialization.Serializable
import org.w3c.dom.Element
import org.xml.sax.InputSource

@Serializable
data class WebDavIndexedTrack(
    val id: String, val path: String, val url: String, val title: String, val artist: String,
    val album: String, val mimeType: String, val fileSize: Long, val etag: String = "",
    val lrcUrl: String? = null, val trLrcUrl: String? = null, val coverUrl: String? = null,
)

data class WebDavEntry(
    val path: String, val url: String, val isDirectory: Boolean, val mimeType: String,
    val fileSize: Long, val etag: String,
)

/** 阻塞式请求，请在后台线程调用。 */
object WebDavProvider {
    private val audio = mapOf(
        "mp3" to "audio/mpeg", "flac" to "audio/flac", "wav" to "audio/wav", "m4a" to "audio/mp4",
        "aac" to "audio/aac", "ogg" to "audio/ogg", "opus" to "audio/opus", "oga" to "audio/ogg",
        "aiff" to "audio/aiff", "aif" to "audio/aiff", "ape" to "audio/ape", "wma" to "audio/x-ms-wma",
        "alac" to "audio/mp4", "dsf" to "audio/dsf", "dff" to "audio/dff", "wv" to "audio/wavpack",
    )

    fun authHeaders(config: WebDavServerConfig, secret: String): Map<String, String> {
        val value = when (config.authType.lowercase()) {
            "basic" -> {
                if (config.username.isEmpty() && secret.isEmpty()) return emptyMap()
                val credentials = "${config.username}:$secret".toByteArray()
                "Basic " + Base64.getEncoder().encodeToString(credentials)
            }
            "bearer" -> {
                require(secret.isNotEmpty() && secret.all { it in '!'..'~' }) { "访问令牌无效" }
                "Bearer $secret"
            }
            "anonymous", "none", "" -> return emptyMap()
            else -> throw IllegalArgumentException("不支持的认证类型")
        }
        return mapOf("Authorization" to value)
    }

    private fun root(config: WebDavServerConfig): URI {
        val base = URI(privateServer(config.serverUrl))
        val path = base.path.trimEnd('/') + "/" + config.rootPath.trim('/')
        require(safePath(path)) { "曲库路径无效" }
        return URI(base.scheme, base.authority, path.trimEnd('/') + "/", null, null)
    }

    private fun safePath(path: String) = path.startsWith('/') && !path.contains('\\') &&
        path.none { it.isISOControl() } && path.split('/').none { it == "." || it == ".." }

    private fun within(base: URI, uri: URI): Boolean =
        base.scheme.equals(uri.scheme, true) && base.host.equals(uri.host, true) &&
            base.toURL().let { if (it.port == -1) it.defaultPort else it.port } ==
            uri.toURL().let { if (it.port == -1) it.defaultPort else it.port } &&
            uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null &&
            safePath(uri.path) && (uri.path + "/").startsWith(base.path.trimEnd('/') + "/")

    private fun Element.elements(name: String): List<Element> {
        val nodes = getElementsByTagNameNS("*", name)
        return List(nodes.length) { nodes.item(it) as Element }
    }

    private fun Element.value(name: String) = elements(name).firstOrNull()?.textContent?.trim().orEmpty()

    fun parsePropfindXml(xml: String, baseUri: URI): List<WebDavEntry> {
        // 部分 Android 解析器不支持安全特性开关，先在字符输入上禁止所有 DTD 和实体声明。
        require("<!DOCTYPE" !in xml && "<!ENTITY" !in xml) { "不允许 XML 外部实体" }
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            isExpandEntityReferences = false
            runCatching { setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true) }
            runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
        }
        val builder = factory.newDocumentBuilder()
        builder.setEntityResolver { _, _ -> throw IllegalArgumentException("禁止加载外部资源") }
        val doc = builder.parse(InputSource(StringReader(xml))).documentElement
        require(doc.localName == "multistatus") { "目录响应无效" }
        return doc.elements("response").mapNotNull { response ->
            val href = response.value("href").ifBlank { return@mapNotNull null }
            val uri = runCatching { baseUri.resolve(href.replace(" ", "%20")) }.getOrNull() ?: return@mapNotNull null
            if (!within(baseUri, uri)) return@mapNotNull null
            val statuses = response.elements("propstat")
            val props = statuses.filter { it.value("status").let { s -> s.isEmpty() || " 200" in s } }
            if (statuses.isNotEmpty() && props.isEmpty()) return@mapNotNull null
            val fields = props.ifEmpty { listOf(response) }
            fun field(key: String) = fields.firstNotNullOfOrNull { it.value(key).ifBlank { null } }.orEmpty()
            val directory = uri.path.endsWith('/') || fields.any { it.elements("collection").isNotEmpty() }
            val path = uri.path.trimEnd('/').ifEmpty { "/" }
            val url = URI(baseUri.scheme, baseUri.authority, path, null, null).toASCIIString()
            WebDavEntry(path, url, directory, field("getcontenttype"),
                field("getcontentlength").toLongOrNull() ?: 0L, field("getetag"))
        }
    }

    fun testConnection(config: WebDavServerConfig, secret: String): SourceResult<Boolean> = privateSourceCall {
        val uri = root(config)
        val xml = propfind(uri, authHeaders(config, secret), 0)
        if (xml.isNotBlank()) parsePropfindXml(xml, uri)
        true
    }

    fun scanLibrary(
        config: WebDavServerConfig, secret: String, maxDepth: Int = 6, maxTracks: Int = 5000,
    ): SourceResult<List<WebDavIndexedTrack>> = privateSourceCall {
        val headers = authHeaders(config, secret)
        val visited = mutableSetOf<String>()
        val tracks = linkedMapOf<String, WebDavIndexedTrack>()
        fun visit(uri: URI, depth: Int) {
            if (depth > maxDepth || tracks.size >= maxTracks || !visited.add(uri.path.trimEnd('/'))) return
            val entries = parsePropfindXml(propfind(uri, headers, 1), uri).filter {
                it.path.substringBeforeLast('/') == uri.path.trimEnd('/') && it.path != "/"
            }
            val files = entries.filterNot { it.isDirectory }
            val urls = files.associate { it.path.substringAfterLast('/').lowercase() to it.url }
            val cover = listOf("cover", "folder").firstNotNullOfOrNull { name ->
                listOf("jpg", "jpeg", "png", "webp").firstNotNullOfOrNull { urls["$name.$it"] }
            }
            for (file in files) {
                val name = file.path.substringAfterLast('/')
                val mime = audio[name.substringAfterLast('.', "").lowercase()] ?: continue
                val stem = name.substringBeforeLast('.')
                val key = stem.lowercase()
                val id = "wd:" + file.path.digestHex("SHA-256").take(24)
                tracks[id] = WebDavIndexedTrack(
                    id, file.path, file.url, stem.substringAfter(" - ").trim(), stem.substringBefore(" - ", "").trim(),
                    uri.path.trimEnd('/').substringAfterLast('/'), file.mimeType.takeIf { it.startsWith("audio/") } ?: mime,
                    file.fileSize, file.etag, urls["$key.lrc"], urls["$key.zh.lrc"], cover,
                )
                if (tracks.size >= maxTracks) return
            }
            for (entry in entries) {
                if (entry.isDirectory) visit(URI(entry.url + "/"), depth + 1)
                if (tracks.size >= maxTracks) return
            }
        }
        visit(root(config), 0)
        tracks.values.toList()
    }

    private fun checkedUrl(config: WebDavServerConfig, url: String): String {
        if (!within(root(config), URI(url))) sourceFailure(SourceErrorCode.UNSUPPORTED, "资源不在当前曲库内")
        return url
    }

    fun resolveStream(
        config: WebDavServerConfig, secret: String, track: WebDavIndexedTrack,
    ): SourceResult<ResolvedStream> = privateSourceCall {
        ResolvedStream(checkedUrl(config, track.url), authHeaders(config, secret), track.mimeType, qualityLabel = "原始音质")
    }

    fun fetchLyrics(
        config: WebDavServerConfig, secret: String, track: WebDavIndexedTrack,
    ): SourceResult<ResolvedLyrics> = privateSourceCall {
        val headers = authHeaders(config, secret)
        fun read(url: String?) = url?.let { privateGet(checkedUrl(config, it), headers) }.orEmpty()
        val lrc = read(track.lrcUrl)
        val tr = read(track.trLrcUrl)
        if (lrc.isBlank() && tr.isBlank()) sourceFailure(SourceErrorCode.NOT_FOUND, "未找到歌词")
        ResolvedLyrics(lrc, tr, matchedSource = "webdav")
    }

    private fun propfind(uri: URI, headers: Map<String, String>, depth: Int): String {
        val connection = uri.toURL().openConnection(Proxy.NO_PROXY) as HttpURLConnection
        try {
            try {
                connection.requestMethod = "PROPFIND"
            } catch (_: ProtocolException) {
                return directPropfind(uri, headers, depth)
            }
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 12_000
            connection.readTimeout = 12_000
            connection.setRequestProperty("Depth", depth.toString())
            connection.setRequestProperty("Accept-Encoding", "identity")
            headers.forEach(connection::setRequestProperty)
            checkPrivateStatus(connection.responseCode)
            return connection.inputStream.use { it.readPrivateText() }
        } finally {
            connection.disconnect()
        }
    }

    // 标准 JVM 的 HttpURLConnection 限制请求方法。使用空请求体查询全部属性，不跟随重定向。
    private fun directPropfind(uri: URI, headers: Map<String, String>, depth: Int): String {
        val tls = uri.scheme.equals("https", true)
        val port = if (uri.port != -1) uri.port else if (tls) 443 else 80
        val host = uri.host.removeSurrounding("[", "]")
        Socket(Proxy.NO_PROXY).use { socket ->
            socket.soTimeout = 12_000
            socket.connect(InetSocketAddress(host, port), 12_000)
            val transport = if (!tls) socket else {
                val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
                (factory.createSocket(socket, host, port, true) as SSLSocket).apply {
                    sslParameters = sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                    startHandshake()
                }
            }
            transport.use {
                val request = buildString {
                    append("PROPFIND ${URI(uri.toASCIIString()).rawPath} HTTP/1.1\r\nHost: ${uri.rawAuthority}\r\n")
                    append("Depth: $depth\r\nConnection: close\r\nContent-Length: 0\r\n")
                    headers.forEach { (key, value) -> append("$key: $value\r\n") }
                    append("\r\n")
                }
                it.getOutputStream().write(request.toByteArray())
                return readResponse(it.getInputStream().buffered())
            }
        }
    }

    private fun readResponse(input: InputStream): String {
        var remaining = 64 * 1024
        fun line(): String = buildString {
            while (true) {
                val byte = input.read()
                require(byte >= 0 && --remaining >= 0) { "响应头无效" }
                if (byte == 10) break
                if (byte != 13) append(byte.toChar())
            }
        }
        checkPrivateStatus(line().substringAfter(' ').substringBefore(' ').toInt())
        val headers = generateSequence { line().ifEmpty { null } }.associate {
            it.substringBefore(':').lowercase() to it.substringAfter(':').trim()
        }
        val chunked = headers["transfer-encoding"].equals("chunked", true)
        if (!chunked && "content-length" !in headers) return input.readPrivateText()
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        do {
            var size = if (chunked) line().substringBefore(';').trim().toInt(16) else headers.getValue("content-length").toInt()
            require(size in 0..(PRIVATE_MAX_BYTES - output.size())) { "响应大小无效" }
            if (size == 0) break
            while (size > 0) {
                val count = input.read(buffer, 0, minOf(size, buffer.size))
                require(count > 0) { "响应不完整" }
                output.write(buffer, 0, count)
                size -= count
            }
            if (chunked) require(line().isEmpty()) { "响应分块无效" }
        } while (chunked)
        return output.toString("UTF-8").removePrefix("\uFEFF")
    }
}
