package com.nckik.music.data

// 关联只保存在本机。同步按音源 ID 进行，歌名、歌手及本地路径不会随电台记录发送。
internal object RadioRecords {
    private const val prefix = "alias|"
    private const val song = "song|"
    fun keys(id: String, identity: String): Set<String> =
        if (identity.startsWith(song) && identity != id) setOf(id, identity, "$prefix$id|$identity") else setOf(id)

    fun clean(records: Set<String>): Set<String> {
        val remaining = records.toMutableSet()
        val stale = mutableSetOf<String>()
        val active = mutableSetOf<String>()
        var hasTracks = false
        for (key in records) {
            if (!key.startsWith(prefix)) {
                if (!key.startsWith(song)) hasTracks = true
                continue
            }
            val cut = key.indexOf("|$song", prefix.length)
            if (cut < 0) continue
            val id = key.substring(prefix.length, cut)
            val identity = key.substring(cut + 1)
            if (id in records) active += identity else {
                remaining -= key
                stale += identity
            }
        }
        // 多音源中的同曲只在最后一个关联移除后解除去重。旧版未标明音源的记录保守保留。
        remaining.removeAll(stale - active)
        if (!hasTracks) remaining.removeAll { it.startsWith(song) }
        return remaining
    }

    fun reset(records: Set<String>, source: String): Set<String> = clean(records.filterTo(mutableSetOf()) {
        it.startsWith(prefix) || it.startsWith(song) || it.trackSourceId() != source
    })
}
