package com.nckik.music.storage

import java.net.URI
import kotlinx.serialization.Serializable

enum class MusicSourceId(val id: String, val label: String, val shortBadge: String) {
    LOCAL("local", "本地曲库", "本"),
    NETEASE("netease", "网易云音乐", "云"),
    BILIBILI("bilibili", "哔哩哔哩", "B"),
    QQ("qq", "QQ 音乐", "Q"),
    KUGOU("kugou", "酷狗音乐", "酷"),
}

@Serializable
data class AccountProfile(
    val sourceId: String,
    val loggedIn: Boolean = false,
    val uid: String = "",
    val nickname: String = "",
    val avatarUrl: String = "",
    val vipLabel: String = "",
    val updatedAtMs: Long = 0L,
)

/** 仅保存展示信息和非机密配置，凭据由 SecureCredentialStore 单独管理。 */
@Serializable
data class AccountsDisplayState(
    val activeSource: String = "local",
    val profiles: Map<String, AccountProfile> = emptyMap(),
    val customGatewayUrl: String = "",
    val customGatewayEnabled: Boolean = false,
) {
    fun selectedSource(): MusicSourceId = MusicSourceId.entries.firstOrNull { it.id == activeSource } ?: MusicSourceId.LOCAL
}

internal fun isValidGatewayUrl(value: String): Boolean {
    val uri = runCatching { URI(value) }.getOrNull() ?: return false
    return uri.scheme?.lowercase() in setOf("http", "https") && uri.host != null &&
        uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null &&
        (uri.port == -1 || uri.port in 1..65535)
}
