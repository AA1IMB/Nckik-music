package com.nckik.music.data

import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.URI
import java.lang.reflect.Proxy
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class LanLinkClientTest {
    private val client = LanLinkClient

    @Test
    fun validatesPairingAndDirectTargets() {
        for (host in listOf("10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1")) {
            assertEquals(LanLinkTarget(host, 65535, "a+b"),
                client.parseAndValidatePairUrl("http://$host:65535/pair?token=a%2Bb"))
        }
        assertEquals(1, client.parseAndValidatePairUrl("http://127.0.0.1:1/api/info?token=t").port)
        for (url in listOf(
            "http://8.8.8.8:80/pair?token=t", "https://10.0.0.1:80/pair?token=t", "http://10.0.0.1:80/pair",
            "http://172.32.0.1:80/pair?token=t", "http://user@10.0.0.1:80/pair?token=t",
            "http://10.0.0.1:80/pair?token=t#x", "http://10.0.0.1:80/pair?token=a&token=b",
            "http://10.0.0.1:0/pair?token=t", "http://10.0.0.1:80/pair?token=t%0A",
        )) assertThrows(IllegalArgumentException::class.java) { client.parseAndValidatePairUrl(url) }
        assertThrows(IllegalArgumentException::class.java) {
            client.streamUrl(LanLinkTarget("8.8.8.8", 80, "a"), "x")
        }
    }

    @Test fun desktopInterop() {
        // 单独构建安卓端时无需安装桌面依赖。
        val tools = java.io.File("../../player/tools")
        org.junit.Assume.assumeTrue(tools.resolve("../node_modules/node-forge").isDirectory)
        val process = ProcessBuilder("node", "lan-test-server.cjs").directory(tools).start()
        try {
            val link = client.parseAndValidatePairUrl(process.inputStream.bufferedReader().readLine())
            val wrong = link.copy(pin = "0".repeat(64))
            assertThrows(LanTransferException::class.java) { client.enroll(wrong, "未核对") }
            val pc = client.enroll(link, "测试设备")
            assertTrue(client.reachable(pc))
            assertEquals(1, client.fetchInfo(pc).trackCount)
            val page = client.fetchLibrary(pc)
            assertTrue(page.offlinePlaylists)
            val song = page.items.single().playable()
            val list = client.playlists(pc).single()
            assertEquals("离线测试", list.name)
            assertEquals(song.id, client.playlist(pc, list).single().id)
            assertEquals("[00:00]测试译文", client.fetchLyrics(pc, song.id).second)
            assertThrows(LanTransferException::class.java) { client.playlist(pc, list.copy(id = "../info")) }
            assertThrows(LanTransferException::class.java) { client.playlist(pc, list.copy(count = 9)) }
            assertEquals(song.id, client.album(pc, song).single().id)
            val manifest = client.manifest(pc, song.id)
            client.download(pc, song.id, manifest, 12) { assertArrayEquals(ByteArray(8180) { 42 }, it.readBytes()) }
        } finally {
            process.outputStream.close()
            if (!process.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }

    @Test fun securePairingAndDiscoveryRequireOriginalIdentity() {
        val pin = "f".repeat(64)
        val url = "https://192.168.1.2:443/pair?token=${"a".repeat(32)}#$pin"
        val pc = client.parseAndValidatePairUrl(url)
        assertEquals(pin, pc.pin)
        assertFalse(pc.toString().contains("aaa"))
        assertThrows(IllegalArgumentException::class.java) { client.parseAndValidatePairUrl(url.dropLast(1)) }
        assertThrows(IllegalArgumentException::class.java) { client.parseAndValidatePairUrl(url.replace("https:", "http:")) }
        assertNull(LanSecure.candidate(pc, "192.168.1.3", "NCKIK/1 8899 ${"a".repeat(64)}"))
        assertNull(LanSecure.candidate(pc, "8.8.8.8", "NCKIK/1 8899 $pin"))
        assertEquals(pc.copy(host = "192.168.1.3", port = 8899),
            LanSecure.candidate(pc, "192.168.1.3", "NCKIK/1 8899 $pin"))
    }

    @Test
    fun streamingRemoteAndHandoff() {
        val server = JvmHttpServer()
        val id = "lan:0123456789abcdef01234567"
        val requests = CopyOnWriteArrayList<String>()
        val state = """{"ok":true,"state":{"playing":true,"track":{"id":"$id"},"positionSec":1.25}}"""
        server.createContext("/") { exchange ->
            val uri = exchange.requestURI
            val body = exchange.requestBody.bufferedReader().use { it.readText() }
            requests.add("${exchange.requestMethod} $uri $body")
            val authorized = exchange.header("Authorization") == "Bearer secret"
            val response = when (uri.path) {
                "/api/info" -> """{"ok":true,"appVersion":"2.2","deviceName":"电脑","capabilities":["stream"],"trackCount":1}"""
                "/api/library" -> """{"total":1,"offset":0,"limit":10,"items":[{"id":"$id","title":"歌","startSec":1.2}]}"""
                "/api/lyrics/$id" -> """{"lrc":"原文","tr":"翻译"}"""
                "/api/remote/state", "/api/remote/command" -> state
                "/api/handoff/export" -> """{"handoff":{"schema":"nckik-handoff","version":1,"items":[{"id":"$id"}]}}"""
                "/api/handoff/receive" -> """{"ok":true,"appliedCount":1}"""
                else -> "{}"
            }.toByteArray()
            exchange.sendResponseHeaders(if (authorized) 200 else 403, response.size.toLong())
            exchange.responseBody.use { it.write(response) }
        }
        server.start()
        try {
            val target = LanLinkTarget("127.0.0.1", server.port, "secret")
            assertEquals("电脑", client.fetchInfo(target).deviceName)
            assertEquals(1.2, client.fetchLibrary(target, "歌 &", 0, 10).items.single().startSec!!, 0.0)
            assertTrue(requests.last().contains("q=%E6%AD%8C%20%26&offset=0&limit=10"))
            assertTrue(client.streamUrl(target, id).endsWith("/api/stream/lan%3A" + id.substringAfter(':')))
            assertTrue(client.coverUrl(target, id).contains("/api/cover/"))
            assertEquals("原文" to "翻译", client.fetchLyrics(target, id))
            assertEquals(id, client.fetchRemoteState(target).track?.id)
            assertTrue(client.sendRemoteCommand(target, "seek", mapOf("positionSec" to 1.25)).playing)
            assertTrue(requests.last().startsWith("POST /api/remote/command "))
            assertEquals(Json.parseToJsonElement("""{"command":"seek","positionSec":1.25}"""),
                Json.parseToJsonElement(requests.last().substringAfter("command ")))
            val payload = client.exportHandoffFromPc(target)
            assertEquals(id, payload.items.single().id)
            assertEquals(1, client.sendHandoffToPc(target, payload))
            assertTrue(requests.last().startsWith("POST /api/handoff/receive "))
            assertTrue("schema" in Json.parseToJsonElement(requests.last().substringAfter("receive ")).jsonObject)
            assertTrue(requests.none { "secret" in it })
            assertThrows(LanTransferException::class.java) { client.fetchInfo(target.copy(token = "wrong")) }
        } finally {
            server.stop()
        }
    }
}

/** Android 编译类路径没有 jdk.httpserver，测试运行时通过公开接口启动 JDK 自带的服务器。 */
internal class JvmHttpServer {
    private val type = Class.forName("com.sun.net.httpserver.HttpServer")
    private val handlerType = Class.forName("com.sun.net.httpserver.HttpHandler")
    private val server = type.getMethod("create", InetSocketAddress::class.java, Integer.TYPE)
        .invoke(null, InetSocketAddress("127.0.0.1", 0), 0)
    val port = (type.getMethod("getAddress").invoke(server) as InetSocketAddress).port

    @Volatile private var handlerFailure: Throwable? = null

    fun createContext(path: String, handle: (Exchange) -> Unit) {
        val handler = Proxy.newProxyInstance(handlerType.classLoader, arrayOf(handlerType)) { _, method, args ->
            if (method.name == "handle") {
                try {
                    handle(Exchange(args!![0]))
                } catch (error: Throwable) {
                    handlerFailure = error
                    throw error
                }
            }
            null
        }
        type.getMethod("createContext", String::class.java, handlerType).invoke(server, path, handler)
    }

    fun start() { type.getMethod("start").invoke(server) }
    fun stop() {
        type.getMethod("stop", Integer.TYPE).invoke(server, 0)
        handlerFailure?.let { throw it }
    }

    class Exchange(private val exchange: Any) {
        private val type = Class.forName("com.sun.net.httpserver.HttpExchange")
        val requestURI get() = type.getMethod("getRequestURI").invoke(exchange) as URI
        val requestMethod get() = type.getMethod("getRequestMethod").invoke(exchange) as String
        val requestBody get() = type.getMethod("getRequestBody").invoke(exchange) as InputStream
        val responseBody get() = type.getMethod("getResponseBody").invoke(exchange) as OutputStream

        fun header(name: String): String? {
            val headers = type.getMethod("getRequestHeaders").invoke(exchange)
            return Class.forName("com.sun.net.httpserver.Headers").getMethod("getFirst", String::class.java).invoke(headers, name) as? String
        }

        fun responseHeader(name: String, value: String) {
            val headers = type.getMethod("getResponseHeaders").invoke(exchange)
            Class.forName("com.sun.net.httpserver.Headers").getMethod("set", String::class.java, String::class.java)
                .invoke(headers, name, value)
        }

        fun close() { type.getMethod("close").invoke(exchange) }

        fun sendResponseHeaders(status: Int, size: Long) {
            type.getMethod("sendResponseHeaders", Integer.TYPE, java.lang.Long.TYPE).invoke(exchange, status, size)
        }
    }
}
