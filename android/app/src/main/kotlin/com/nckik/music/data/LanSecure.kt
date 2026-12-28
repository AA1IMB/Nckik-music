package com.nckik.music.data

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.Proxy
import java.net.URL
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

internal object LanSecure {
    private val fingerprint = Regex("[0-9a-f]{64}")

    private fun matches(cert: X509Certificate, pin: String): Boolean =
        MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02x".format(it) } == pin

    // 只为这一条连接安装扫码确认的证书，不更改应用默认信任库。
    fun open(url: String, pin: String): HttpURLConnection {
        val connection = URL(url).openConnection(Proxy.NO_PROXY) as HttpURLConnection
        if (pin.isEmpty()) return connection
        require(connection is HttpsURLConnection && fingerprint.matches(pin))
        val trust = object : X509TrustManager {
            override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
                throw CertificateException()
            }
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                val cert = chain.firstOrNull() ?: throw CertificateException()
                cert.checkValidity()
                if (!matches(cert, pin)) throw CertificateException("电脑身份不匹配")
            }
        }
        connection.sslSocketFactory = SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(trust), null)
        }.socketFactory
        connection.hostnameVerifier = javax.net.ssl.HostnameVerifier { _, session ->
            (session.peerCertificates.firstOrNull() as? X509Certificate)?.let { matches(it, pin) } == true
        }
        return connection
    }

    internal fun candidate(pc: LanLinkTarget, address: String, reply: String): LanLinkTarget? {
        val fields = reply.split(' ')
        if (fields.size != 3 || fields[0] != "NCKIK/1" || fields[2] != pc.pin || !fingerprint.matches(pc.pin)) return null
        val port = fields[1].toIntOrNull() ?: return null
        return runCatching {
            val target = pc.copy(host = address, port = port)
            LanLinkClient.authHeaders(target)
            target
        }.getOrNull()
    }

    // 广播只询问服务地址，不携带电脑指纹、手机信息或凭据。
    fun locate(pc: LanLinkTarget): LanLinkTarget? {
        if (!fingerprint.matches(pc.pin)) return null
        if (LanLinkClient.reachable(pc)) return pc
        val probe = "NCKIK/DISCOVER/1".toByteArray()
        val targets = NetworkInterface.getNetworkInterfaces().toList().flatMap { it.interfaceAddresses }
            .mapNotNull { it.broadcast }.distinct().ifEmpty { listOf(InetAddress.getByName("255.255.255.255")) }
        DatagramSocket().use { socket ->
            socket.broadcast = true
            socket.soTimeout = 900
            for (address in targets) runCatching { socket.send(DatagramPacket(probe, probe.size, address, 39392)) }
            repeat(16) {
                val packet = DatagramPacket(ByteArray(128), 128)
                try { socket.receive(packet) } catch (_: java.net.SocketTimeoutException) { return null }
                val found = candidate(pc, packet.address.hostAddress.orEmpty(), String(packet.data, 0, packet.length))
                if (found != null && LanLinkClient.reachable(found)) return found
            }
        }
        return null
    }
}
