package com.nckik.music.sources

import android.util.Base64
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** QQ 音乐扫码专用的 MQTT 5 订阅，通过 TLS 上的 WebSocket 连接平台。 */
internal class QqMusicQrPush(private val qrId: String) {
    private val scope = CoroutineScope(Dispatchers.IO)
    private val tcp = Socket()
    private val ready = CompletableDeferred<Boolean>()
    private val updates = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.CONFLATED)
    @Volatile private var stream: OutputStream? = null
    @Volatile private var lastReply = 0L
    private val random = SecureRandom()
    private val topic = "management.qrcode_login/$qrId"
    private var pending = byteArrayOf()
    @Volatile var scanned: JsonObject? = null
        private set
    @Volatile var confirmation: JsonObject? = null
        private set
    @Volatile var disconnected = false
        private set

    suspend fun awaitReady(): Boolean {
        scope.launch {
            try {
                tcp.connect(InetSocketAddress(HOST, 443), 10_000)
                tcp.soTimeout = 60_000
                val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
                (factory.createSocket(tcp, HOST, 443, true) as SSLSocket).use { tls ->
                    tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                    tls.startHandshake()
                    val input = DataInputStream(BufferedInputStream(tls.inputStream))
                    val output = tls.outputStream
                    upgrade(input, output)
                    stream = output
                    send(output, 2, connectPacket())
                    val heartbeat = launch {
                        try {
                            while (isActive) {
                                delay(30_000)
                                send(output, 2, mqttPacket(0xc0, byteArrayOf()))
                            }
                        } catch (_: IOException) {
                            runCatching { tcp.close() }
                        }
                    }
                    try {
                        while (isActive) readFrame(input, output)
                    } finally {
                        heartbeat.cancel()
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                // 对话框会提示刷新二维码，连接错误不包含登录令牌。
            } finally {
                disconnected = true
                stream = null
                updates.trySend(Unit)
                ready.complete(false)
                runCatching { tcp.close() }
            }
        }
        return ready.await()
    }

    suspend fun awaitUpdate() {
        kotlinx.coroutines.withTimeoutOrNull(1_800) { updates.receive() }
    }

    // 切回应用后立即检查推送链路。后台冻结的连接可能尚未收到断开事件。
    fun checkConnection() {
        updates.trySend(Unit)
        val output = stream ?: return
        if (confirmation != null) return
        val before = lastReply
        scope.launch {
            try {
                send(output, 2, mqttPacket(0xc0, byteArrayOf()))
            } catch (_: IOException) {
                runCatching { tcp.close() }
            }
        }
        scope.launch {
            delay(6_000)
            if (lastReply == before && confirmation == null) runCatching { tcp.close() }
        }
    }

    fun close() {
        scope.cancel()
        runCatching { tcp.close() }
    }

    private fun upgrade(input: DataInputStream, output: OutputStream) {
        val key = Base64.encodeToString(ByteArray(16).also(random::nextBytes), Base64.NO_WRAP)
        val request = "GET /ws/handshake HTTP/1.1\r\nHost: $HOST\r\nUpgrade: websocket\r\n" +
            "Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: $key\r\n" +
            "Sec-WebSocket-Protocol: mqtt\r\n\r\n"
        output.write(request.toByteArray(Charsets.US_ASCII))
        output.flush()
        val header = ByteArrayOutputStream()
        var tail = 0
        while (header.size() < 16_384) {
            val next = input.readUnsignedByte()
            header.write(next)
            tail = (tail shl 8) or next
            if (tail == 0x0d0a0d0a) break
        }
        val lines = header.toString("US-ASCII").split("\r\n")
        val headers = lines.drop(1).associate { it.substringBefore(':').lowercase() to it.substringAfter(':', "").trim() }
        val digest = MessageDigest.getInstance("SHA-1")
            .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.US_ASCII))
        val accept = Base64.encodeToString(digest, Base64.NO_WRAP)
        if (lines.first().split(' ').getOrNull(1) != "101" || headers["sec-websocket-accept"] != accept ||
            !headers["upgrade"].equals("websocket", true) ||
            headers["connection"]?.split(',')?.none { it.trim().equals("upgrade", true) } != false ||
            headers["sec-websocket-protocol"] != "mqtt"
        ) throw IOException("QQ 音乐 WebSocket 握手失败")
    }

    private fun readFrame(input: DataInputStream, output: OutputStream) {
        val first = input.readUnsignedByte()
        val second = input.readUnsignedByte()
        val opcode = first and 0x0f
        val size = when (val shortSize = second and 0x7f) {
            126 -> input.readUnsignedShort().toLong()
            127 -> input.readLong()
            else -> shortSize.toLong()
        }
        if (first and 0x70 != 0 || second and 0x80 != 0 || size !in 0L..MAX_PACKET.toLong() ||
            opcode >= 8 && (size > 125 || first and 0x80 == 0)
        ) throw IOException("QQ 音乐 WebSocket 数据无效")
        val payload = ByteArray(size.toInt()).also(input::readFully)
        when (opcode) {
            0, 2 -> feedMqtt(payload, output)
            8 -> throw IOException("QQ 音乐扫码通道已关闭")
            9 -> send(output, 10, payload)
            10 -> Unit
            else -> throw IOException("QQ 音乐 WebSocket 帧类型无效")
        }
    }

    @Synchronized
    private fun send(output: OutputStream, opcode: Int, payload: ByteArray) {
        val mask = ByteArray(4).also(random::nextBytes)
        val frame = ByteArrayOutputStream()
        frame.write(0x80 or opcode)
        if (payload.size < 126) frame.write(0x80 or payload.size) else {
            frame.write(0xfe)
            frame.write(payload.size shr 8)
            frame.write(payload.size and 0xff)
        }
        frame.write(mask)
        payload.forEachIndexed { index, value -> frame.write(value.toInt() xor mask[index % 4].toInt()) }
        output.write(frame.toByteArray())
        output.flush()
    }

    private fun feedMqtt(chunk: ByteArray, output: OutputStream) {
        pending += chunk
        while (pending.size >= 2) {
            var size = 0
            var lengthBytes = 0
            for (index in 1..4) {
                val next = pending.getOrNull(index)?.toInt()?.and(0xff) ?: return
                size += (next and 0x7f) shl ((index - 1) * 7)
                if (next and 0x80 == 0) {
                    lengthBytes = index
                    break
                }
            }
            if (lengthBytes == 0 || size > MAX_PACKET) throw IOException("QQ 音乐 MQTT 包长度无效")
            val start = 1 + lengthBytes
            val end = start + size
            if (pending.size < end) return
            handleMqtt(pending[0].toInt() and 0xff, pending.copyOfRange(start, end), output)
            pending = pending.copyOfRange(end, pending.size)
        }
    }

    private fun handleMqtt(type: Int, body: ByteArray, output: OutputStream) {
        lastReply++
        when (type and 0xf0) {
            0x20 -> {
                if (body.getOrNull(1)?.toInt() != 0) throw IOException("QQ 音乐 MQTT 握手失败")
                send(output, 2, subscribePacket())
            }
            0x90 -> {
                val input = DataInputStream(body.inputStream())
                if (input.readUnsignedShort() != 1) throw IOException("QQ 音乐 MQTT 订阅响应无效")
                skipProperties(input)
                if (input.readUnsignedByte() >= 0x80) throw IOException("QQ 音乐 MQTT 订阅失败")
                ready.complete(true)
            }
            0x30 -> {
                val input = DataInputStream(body.inputStream())
                val name = ByteArray(input.readUnsignedShort()).also(input::readFully).toString(Charsets.UTF_8)
                val qos = (type shr 1) and 3
                val messageId = if (qos > 0) input.readUnsignedShort() else 0
                skipProperties(input)
                if (qos == 1) send(output, 2, mqttPacket(0x40, byteArrayOf((messageId shr 8).toByte(), messageId.toByte())))
                if (name != topic) return
                val json = runCatching { input.readBytes().toString(Charsets.UTF_8).parseObject() }.getOrNull() ?: return
                val cookies = json["cookies"] as? JsonObject
                if (cookies != null && confirmation == null) confirmation = cookies
                else if (json["userNick"] is JsonPrimitive || "appName" in json) scanned = json
                updates.trySend(Unit)
            }
            0xe0 -> throw IOException("QQ 音乐 MQTT 连接已关闭")
        }
    }

    private fun skipProperties(input: DataInputStream) {
        var size = 0
        repeat(4) { index ->
            val next = input.readUnsignedByte()
            size += (next and 0x7f) shl (index * 7)
            if (next and 0x80 == 0) {
                if (input.skipBytes(size) != size) throw IOException("QQ 音乐 MQTT 属性长度无效")
                return
            }
        }
        throw IOException("QQ 音乐 MQTT 属性长度无效")
    }

    private fun connectPacket(): ByteArray {
        val properties = properties("pass", linkedMapOf(
            "tmeAppID" to "qqmusic", "business" to "management", "hashTag" to qrId,
            "clientTag" to "management.user", "userID" to qrId,
        ))
        val clientId = "${System.currentTimeMillis()}${random.nextInt(9_000) + 1_000}"
        return mqttPacket(0x10, mqttString("MQTT") + byteArrayOf(5, 2, 0, 45) + properties + mqttString(clientId))
    }

    private fun subscribePacket(): ByteArray {
        val properties = properties(null, mapOf("authorization" to "tmelogin", "pubsub" to "unicast"))
        return mqttPacket(0x82, byteArrayOf(0, 1) + properties + mqttString(topic) + byteArrayOf(0))
    }

    private fun properties(auth: String?, fields: Map<String, String>): ByteArray {
        val out = ByteArrayOutputStream()
        if (auth != null) {
            out.write(0x15)
            out.write(mqttString(auth))
        }
        fields.forEach { (name, value) ->
            out.write(0x26)
            out.write(mqttString(name))
            out.write(mqttString(value))
        }
        return variableLength(out.size()) + out.toByteArray()
    }

    private fun mqttString(value: String): ByteArray {
        val bytes = value.toByteArray(Charsets.UTF_8)
        return byteArrayOf((bytes.size shr 8).toByte(), bytes.size.toByte()) + bytes
    }

    private fun mqttPacket(type: Int, body: ByteArray) = byteArrayOf(type.toByte()) + variableLength(body.size) + body

    private fun variableLength(size: Int): ByteArray {
        val out = ByteArrayOutputStream(4)
        var remaining = size
        do {
            val digit = remaining and 0x7f
            remaining = remaining ushr 7
            out.write(if (remaining > 0) digit or 0x80 else digit)
        } while (remaining > 0)
        return out.toByteArray()
    }

    private companion object {
        const val HOST = "mu.y.qq.com"
        const val MAX_PACKET = 64 * 1024
    }
}
