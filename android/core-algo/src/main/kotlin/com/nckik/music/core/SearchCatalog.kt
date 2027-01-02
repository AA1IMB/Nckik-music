package com.nckik.music.core

import kotlinx.serialization.Serializable

object SearchCatalog {
    @Serializable
    data class Person(val name: String, val id: String = "", val mid: String = "", val alias: String = "")

    @Serializable
    data class Track(
        val source: String = "", val album: String = "", val artist: String = "", val albumArtist: String = "",
        val albumId: String = "", val albumMid: String = "", val artistId: String = "", val singerMid: String = "",
        val title: String = "", val year: String = "", val version: String = "", val discNumber: String = "",
        val trackNumber: String = "", val performers: List<Person> = emptyList(),
    )

    @Serializable
    data class Entry(
        val source: String, val stableId: String, val name: String, val artist: String, val year: String,
        val version: String, val alias: String, val derived: Boolean, val derivedFromTracks: Boolean,
        val indices: MutableList<Int>,
    )

    private val versions = Regex(
        """\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】|(?<![a-z0-9_])(?:live|remaster(?:ed)?|deluxe|acoustic|instrumental|demo|remix)(?![a-z0-9_])|现场|重制|伴奏|原版""",
        RegexOption.IGNORE_CASE,
    )
    private fun String.canonical() = if (this == "qq") "qqapp" else this
    private fun String.stable() = trim().takeUnless { it == "0" }.orEmpty()
    private fun String.position(fallback: Int) = trim().takeWhile { it in '0'..'9' }.toIntOrNull()?.takeIf { it > 0 } ?: fallback

    private fun people(track: Track, source: String): List<Person> {
        if (track.performers.isNotEmpty()) return track.performers
        val split = if (source == "qqapp") "/" else " / "
        val names = if (source == "bilibili") listOf(track.artist) else
            track.artist.split(Regex("$split|、|;|；| feat\\. ", RegexOption.IGNORE_CASE))
        return names.map { Person(it, if (names.size == 1) track.singerMid.ifEmpty { track.artistId } else "") }
    }

    // 保留输入下标，详情页可以直接使用同源曲目。
    fun catalog(sourceId: String, kind: String, tracks: List<Track>, derived: Boolean = true): List<Entry> {
        val source = sourceId.canonical()
        val albums = kind == "albums"
        if (albums && source == "bilibili") return emptyList()
        val groups = linkedMapOf<List<String>, Entry>()
        tracks.forEachIndexed { i, t ->
            if (t.source.isNotEmpty() && t.source.canonical() != source) return@forEachIndexed
            val entries = if (albums) listOf(Person(t.album, t.albumId, t.albumMid)) else people(t, source)
            for (entry in entries) {
                val name = entry.name.trim()
                if (name.lowercase() in listOf("", "未知专辑", "未知歌手", "未知艺人", "unknown")) continue
                val id = entry.mid.stable().ifEmpty { entry.id.stable() }
                val artist = if (albums) t.albumArtist.trim().ifEmpty { t.artist.trim() } else ""
                val year = if (albums) t.year.trim() else ""
                val version = if (albums) (listOf(t.version.trim()) + versions.findAll(t.title).map { it.value })
                    .filter { it.isNotEmpty() }.joinToString(" ") else ""
                val alias = entry.alias.trim()
                val key = if (id.isNotEmpty()) listOf(source, id) else listOf(source, name.lowercase(), artist.lowercase(),
                    year, version.lowercase(), alias.lowercase(), if (albums && artist.isEmpty()) i.toString() else "")
                val group = groups.getOrPut(key) {
                    Entry(source, id, name, artist, year, version, alias, derived, derived, mutableListOf())
                }
                if (group.indices.lastOrNull() != i) group.indices.add(i)
            }
        }
        if (albums) groups.values.forEach { entry ->
            entry.indices.sortWith(compareBy({ tracks[it].discNumber.position(1) }, { tracks[it].trackNumber.position(Int.MAX_VALUE) }))
        }
        return groups.values.toList()
    }
}

class SearchSession<T> {
    class Page<T>(val offset: Int, val page: Int, val rows: List<T>) {
        var busy = true
        var error = ""
        var more = false
    }
    data class Position(val kind: String, val scroll: Int, val focus: String)
    private val pages = mutableMapOf<Pair<String, String>, Page<T>>()
    private val stack = ArrayDeque<Position>()
    private var sources = emptySet<String>()
    var kind = "songs"

    fun reset(term: String = "", chosen: List<String> = emptyList()) {
        pages.clear()
        stack.clear()
        kind = "songs"
        sources = if (term.isBlank()) emptySet() else chosen.toSet()
    }
    fun page(source: String, category: String = kind) = pages[source to category]
    fun begin(source: String, category: String = kind, action: String = "load"): Page<T>? {
        val old = page(source, category)
        if (source !in sources || old?.busy == true || (old != null && action == "load") ||
            (action == "more" && old?.more != true) || (action == "retry" && old?.error.isNullOrEmpty())) return null
        return Page(old?.offset ?: 0, old?.page ?: 1, old?.rows.orEmpty()).also { pages[source to category] = it }
    }
    fun finish(source: String, category: String, request: Page<T>, rows: List<T> = emptyList(),
               more: Boolean = false, error: String = "", consumed: Int = rows.size): Boolean {
        if (!request.busy || page(source, category) !== request) return false
        val result = if (error.isEmpty()) Page(request.offset + consumed, request.page + 1, request.rows + rows) else request
        result.busy = false
        result.more = more
        result.error = error
        pages[source to category] = result
        return true
    }
    fun push(scroll: Int, focus: String) = stack.addLast(Position(kind, scroll, focus))
    fun back() = stack.removeLastOrNull()
}
