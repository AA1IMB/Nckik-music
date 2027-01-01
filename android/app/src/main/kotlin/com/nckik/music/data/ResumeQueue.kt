package com.nckik.music.data

import kotlinx.serialization.Serializable

@Serializable
internal data class ResumePosition(
    val revision: String, val index: Int, val id: String, val positionMs: Long, val playMode: String,
)

@Serializable
internal data class ResumeQueue(val tracks: List<LocalTrack>, val position: ResumePosition) {
    // 同曲可能出现多次，队列版本、行号和曲目标识必须全部对应。
    fun withPosition(latest: ResumePosition?): ResumeQueue? {
        fun valid(p: ResumePosition) = p.revision == position.revision && p.positionMs >= 0 &&
            p.id.isNotBlank() && tracks.getOrNull(p.index)?.id == p.id
        val point = latest?.takeIf(::valid) ?: position.takeIf(::valid) ?: return null
        return copy(position = point)
    }

    fun forStorage() = copy(tracks = tracks.map {
        // 在线地址可能含临时签名，恢复时由音源重新解析。
        if (it.isOnline) it.copy(uri = "", coverUrl = null, albumArtUri = null, sidecarLrcUri = null,
            sidecarTranslationUri = null, cueSourceUri = null, queueEntryId = 0)
        else it.copy(queueEntryId = 0)
    })
}
