package com.nckik.music.sources

import com.nckik.music.data.*
import com.nckik.music.storage.SecureCredentialStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

internal const val LAN_KEY = "lan_link"
internal const val ND_KEY = "navidrome"
internal const val WD_KEY = "webdav"

internal class PrivateLibrary(
    private val credentials: SecureCredentialStore,
    private val preferences: AppPreferencesStore,
) {
    private var scanRevision = 0L

    // 将凭据绑定到实际配置，防止切换服务器时旧请求把新密码发往旧地址。
    private fun binding(key: String, settings: AppSettingsState) = when (key) {
        LAN_KEY -> settings.lanServer.let {
            if (it.pin.isNotEmpty()) "tls:" + it.pin else Json.encodeToString(it.copy(autoCollection = false, autoStats = false))
        }
        ND_KEY -> Json.encodeToString(settings.navidrome)
        WD_KEY -> Json.encodeToString(settings.webdav)
        else -> error("未知曲库")
    }

    @Synchronized
    fun save(key: String, settings: AppSettingsState, secret: String) {
        if (secret.isEmpty()) credentials.clearCredential(key)
        else credentials.saveCredential(key, Json.encodeToString(listOf(binding(key, settings), secret))).getOrThrow()
        if (key == WD_KEY) {
            scanRevision++
            preferences.saveWebDavCache(emptyList())
        }
    }

    fun secret(key: String, settings: AppSettingsState): String {
        if (key == WD_KEY && settings.webdav.authType == "anonymous") return ""
        val values = credentials.loadCredential(key)?.let { Json.decodeFromString<List<String>>(it) }
        if (values == null || values.firstOrNull() != binding(key, settings) || values.size != 2)
            sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请重新连接曲库")
        return values[1]
    }

    fun target(settings: AppSettingsState) = with(settings.lanServer) {
        LanLinkTarget(host, port, secret(LAN_KEY, settings), pin)
    }

    fun index() = preferences.loadWebDavCache()

    fun scan(settings: AppSettingsState): List<WebDavIndexedTrack> {
        val revision = synchronized(this) { ++scanRevision }
        val tracks = WebDavProvider.scanLibrary(settings.webdav, secret(WD_KEY, settings)).requireData()
        synchronized(this) {
            check(revision == scanRevision && preferences.loadSettings().webdav == settings.webdav)
            preferences.saveWebDavCache(tracks)
        }
        return tracks
    }

    private fun indexed(id: String) = index().firstOrNull { it.id == id }
        ?: sourceFailure(SourceErrorCode.NOT_FOUND, "请重新扫描 WebDAV 曲库")

    suspend fun stream(track: LocalTrack) = withContext(Dispatchers.IO) {
        privateSourceCall {
            val settings = preferences.loadSettings()
            when (track.id.trackSourceId()) {
                "lan" -> {
                    val pc = target(settings)
                    ResolvedStream(LanLinkClient.streamUrl(pc, track.id), LanLinkClient.authHeaders(pc),
                        track.mimeType, qualityLabel = "电脑无损串流", lanPin = pc.pin)
                }
                ND_KEY -> NavidromeProvider.resolveStream(settings.navidrome, secret(ND_KEY, settings), track.id).requireData()
                WD_KEY -> WebDavProvider.resolveStream(settings.webdav, secret(WD_KEY, settings), indexed(track.id)).requireData()
                else -> error("未知曲库")
            }
        }
    }

    suspend fun selection(track: LocalTrack): SourceResult<StreamSelection> {
        val result = stream(track)
        return SourceResult(result.ok, result.data?.let { StreamSelection(it) }, result.code, result.message)
    }

    suspend fun lyrics(track: OnlineTrack) = withContext(Dispatchers.IO) {
        privateSourceCall {
            val settings = preferences.loadSettings()
            when (track.id.trackSourceId()) {
                "lan" -> {
                    val (original, translation) = LanLinkClient.fetchLyrics(target(settings), track.id)
                    ResolvedLyrics(original, translation, matchedSource = "lan")
                }
                ND_KEY -> NavidromeProvider.fetchLyrics(settings.navidrome, secret(ND_KEY, settings),
                    track.id, track.artist, track.title).requireData()
                WD_KEY -> WebDavProvider.fetchLyrics(settings.webdav, secret(WD_KEY, settings), indexed(track.id)).requireData()
                else -> error("未知曲库")
            }
        }
    }
}
