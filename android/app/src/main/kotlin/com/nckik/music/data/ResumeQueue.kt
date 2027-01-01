package com.nckik.music.data

import kotlinx.serialization.Serializable
import com.nckik.music.sources.coverUrl

@Serializable
internal data class ResumePosition(
    val revision: String, val index: Int, val id: String, val positionMs: Long, val playMode: String,
)

@Serializable
internal data class ResumeQueue(val tracks: List<LocalTrack>, val position: ResumePosition) {
    // 同曲可能出现多次，队列版本、行号和曲目标识必须全部对应。
    fun withPosition(latest: ResumePosition?): ResumeQueue? {
        fun valid(p: ResumePosition): Boolean {
            val track = tracks.getOrNull(p.index) ?: return false
            if (p.revision.isBlank() || p.revision != position.revision || p.id.isBlank() ||
                track.id != p.id || p.positionMs < 0 || p.playMode !in listOf("seq", "loop", "one", "shuffle")) return false
            // 不可信的超长断点不能触发自动跳到下一首。在线时长仅作参考。
            return track.isOnline || track.durationSec <= 0 || p.positionMs <= track.durationSec * 1000 + 1000
        }
        val point = latest?.takeIf(::valid) ?: position.takeIf(::valid) ?: return null
        return copy(position = point)
    }

    fun forStorage() = copy(tracks = tracks.map {
        // 在线地址可能含临时签名，恢复时由音源重新解析。
        // 仅保留公共音源的封面地址，排除账号信息、临时查询参数和私有服务地址。
        val artwork = when (it.id.substringBefore(':')) {
            "ne", "qq", "kg", "bil" -> it.coverUrl?.coverUrl()?.substringBefore('?')?.substringBefore('#')
            else -> null
        }
        if (it.isOnline) it.copy(uri = "", coverUrl = artwork, albumArtUri = null, sidecarLrcUri = null,
            sidecarTranslationUri = null, cueSourceUri = null, queueEntryId = 0)
        else it.copy(queueEntryId = 0)
    })
}
