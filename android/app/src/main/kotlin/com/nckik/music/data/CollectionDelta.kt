package com.nckik.music.data

import com.nckik.music.audio.normalizeLyricOffsetSec
import com.nckik.music.core.PlaylistCodec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

internal typealias Records = Map<String, JsonElement>
internal fun JsonObject.syncText(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()
internal fun JsonElement?.absent() = this == null || this === JsonNull

internal data class PhoneCollection(
    val lists: UserLists,
    val offsets: Map<String, Double>,
    val bindings: JsonObject,
    val played: Set<String>,
    val disliked: Set<String>,
    val copies: Map<String, String> = emptyMap(),
)

internal data class CollectionView(
    val values: Records, val blocked: Set<String>,
    val listNames: Map<String, String>, val unmatched: List<String>,
)

@Serializable
internal data class SyncRow(
    val key: String, val kind: String, val pc: JsonElement, val phone: JsonElement,
    val pick: String, val copyKey: String = "", val suggested: String = pick,
) {
    val options: List<String> get() = if (kind == "conflict") {
        if (copyKey.isNotBlank()) listOf("skip", "pc", "phone", "copy") else listOf("skip", "pc", "phone")
    } else if (pick == "skip") listOf("skip", suggested)
    else listOf(suggested, "skip")
}

// 发送前只提取可移植的最小字段。接收端独立校验标识、选择及本机容量。
internal object CollectionDelta {
    private val online = Regex("""(?:ne:\d{1,32}|bil:BV[a-zA-Z0-9]{10}(?::\d{1,32})?|qq:[a-zA-Z0-9]{8,24}|kg:[a-fA-F0-9]{32})""")
    private val local = Regex("lan:[a-f0-9]{24}")
    private val offlineId = Regex("pcfile:[a-f0-9]{64}:[a-f0-9]{24}")
    private val playlist = Regex("[a-zA-Z0-9_-]{1,100}")
    private val privateText = Regex("""(?:[a-z]:[\\/]|\\|file:|content:|https?:|^/|[\x00-\x1f])""", RegexOption.IGNORE_CASE)
    val scopes = listOf("favorites", "playlists", "lyrics", "radio")
    fun scope(key: String) = when (key.firstOrNull()) {
        'f' -> "favorites"
        'p' -> "playlists"
        'o', 'b' -> "lyrics"
        'd', 'r' -> "radio"
        else -> ""
    }

    fun copies(tracks: List<LocalTrack>, pin: String): Map<String, String> {
        if (pin.isEmpty()) return emptyMap()
        return tracks.filter { offlineId.matches(it.id) && it.offlineOwner == pin }
            .groupBy { "lan:" + it.id.substringAfterLast(':') }
            .filter { (k, v) -> local.matches(k) && v.size == 1 }.mapValues { it.value.single().id }
    }

    private fun clean(text: String, length: Int) = if (privateText.containsMatchIn(text)) "" else text.trim().take(length)
    private fun track(item: JsonObject, id: String) = buildJsonObject {
        put("id", id)
        put("title", clean(item.syncText("title"), 120).ifEmpty { "未知曲目" })
        put("artist", clean(item.syncText("artist"), 80))
        put("album", clean(item.syncText("album"), 120))
        put("duration", item.syncText("duration").toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 } ?: 0.0)
        put("addedAt", item.syncText("addedAt").toLongOrNull()?.coerceAtLeast(0) ?: 0L)
    }

    private fun binding(value: JsonElement): JsonObject {
        val row = requireNotNull(PlaylistCodec.normalizeLyricBinding(value))
        return buildJsonObject {
            if (row["disabled"] == JsonPrimitive(true)) put("disabled", true)
            else {
                put("key", row.syncText("key"))
                put("saveTr", row["saveTr"] != JsonPrimitive(false))
                put("title", clean(row.syncText("title"), 120))
                put("artist", clean(row.syncText("artist"), 80))
                put("sourceLabel", clean(row.syncText("sourceLabel"), 40))
            }
        }
    }

    private fun JsonObject.rows(name: String) = (this[name] as? JsonArray).orEmpty().map { it.jsonObject }
    fun project(data: PhoneCollection, accepted: Set<String>, localLists: Boolean): CollectionView {
        val reverse = data.copies.filterKeys { it in accepted }.entries.associate { it.value to it.key }
        fun id(raw: String): String? = if (online.matches(raw)) raw else reverse[raw]
        val values = linkedMapOf<String, JsonElement>()
        val blocked = mutableSetOf<String>()
        val listNames = mutableMapOf<String, String>()
        val unmatched = mutableListOf<String>()
        for (t in data.lists.rows("favorites")) {
            val key = id(t.syncText("id"))
            if (key == null) unmatched += clean(t.syncText("title"), 120).ifBlank { "本机曲目" }
            else values["f|$key"] = track(t, key)
        }
        for (row in data.lists.rows("playlists")) {
            val key = row.syncText("id")
            if (!playlist.matches(key)) continue
            val name = clean(row.syncText("name"), 60)
            listNames["p|$key"] = name
            val items = row.rows("tracks")
            val tracks = items.mapNotNull { t ->
                id(t.syncText("id"))?.takeIf { localLists || online.matches(it) }?.let { track(t, it) }
            }
            if (tracks.size != items.size || name.isBlank()) blocked.add("p|$key")
            else values["p|$key"] = buildJsonObject { put("name", name); put("tracks", JsonArray(tracks)) }
        }
        for ((k, v) in data.offsets) id(k)?.let { if (v != 0.0) values["o|$it"] = JsonPrimitive(v) }
        for ((k, v) in data.bindings) id(k)?.let { values["b|$it"] = binding(v) }
        for (k in data.played) if (online.matches(k)) values["r|$k"] = JsonPrimitive(true)
        for (k in data.disliked) if (online.matches(k)) values["d|$k"] = JsonPrimitive(true)
        return CollectionView(values, blocked, listNames, unmatched)
    }

    private fun songs(value: JsonElement) = value.jsonObject.rows("tracks").map { it.syncText("id") }
    fun removes(old: JsonElement, new: JsonElement): Boolean {
        val count = songs(new).groupingBy { it }.eachCount().toMutableMap()
        return songs(old).any { id ->
            val n = count.getOrDefault(id, 0)
            count[id] = n - 1
            n <= 0
        }
    }
    fun same(key: String, a: JsonElement?, b: JsonElement?): Boolean {
        if (a.absent() || b.absent()) return a.absent() && b.absent()
        requireNotNull(a)
        requireNotNull(b)
        return when (key[0]) {
            'f' -> a.jsonObject.syncText("id") == b.jsonObject.syncText("id")
            'p' -> a.jsonObject["name"] == b.jsonObject["name"] && songs(a) == songs(b)
            'o' -> a.jsonPrimitive.double == b.jsonPrimitive.double
            'b' -> {
                val left = binding(a)
                val right = binding(b)
                listOf("disabled", "key", "saveTr").all { left[it] == right[it] }
            }
            else -> a == b
        }
    }

    fun diff(base: Records, now: Records, scope: Set<String>, blocked: Set<String>): Records =
        (base.keys + now.keys).filter { it !in blocked && scope(it) in scope && !same(it, base[it], now[it]) }
            .associateWith { now[it] ?: JsonNull }

    fun valid(key: String, value: JsonElement, copies: Set<String>, lists: Boolean) =
        checkRecord(key, value, copies, lists)

    // 读取同步记录时，设备可能已离线。写入曲库仍须通过当前设备的文件授权。
    fun validStored(key: String, value: JsonElement) = checkRecord(key, value, null, true)

    private fun checkRecord(key: String, value: JsonElement, copies: Set<String>?, lists: Boolean) {
        require(key.getOrNull(1) == '|' && scope(key).isNotEmpty())
        val id = key.drop(2)
        fun song(raw: String) = online.matches(raw) || (local.matches(raw) && (copies == null || raw in copies))
        require(when (key[0]) {
            'p' -> playlist.matches(id)
            'r', 'd' -> online.matches(id)
            else -> song(id)
        })
        if (value.absent()) return
        when (key[0]) {
            'f' -> require(value.jsonObject.syncText("id") == id)
            'p' -> {
                val name = value.jsonObject.syncText("name")
                require(name.isNotBlank() && name == clean(name, 60) && value.jsonObject["tracks"] is JsonArray)
                val tracks = songs(value)
                require(tracks.size <= 2000 && tracks.all { if (lists) song(it) else online.matches(it) })
            }
            'b' -> binding(value)
            'o' -> require(value.jsonPrimitive.double.let { it != 0.0 && normalizeLyricOffsetSec(it) == it })
            else -> require(online.matches(id) && value == JsonPrimitive(true))
        }
    }

    fun apply(data: PhoneCollection, patch: Records): PhoneCollection {
        fun nativeId(raw: String) = data.copies[raw] ?: raw.also { require(online.matches(it)) }
        val now = System.currentTimeMillis()
        fun native(row: JsonObject): JsonObject {
            val t = track(row, nativeId(row.syncText("id")))
            return if (t.syncText("addedAt") == "0") JsonObject(t + ("addedAt" to JsonPrimitive(now))) else t
        }
        val favorites = data.lists.rows("favorites").associateBy { it.syncText("id") }.toMutableMap()
        val playlists = data.lists.rows("playlists").associateBy { it.syncText("id") }.toMutableMap()
        val offsets = data.offsets.toMutableMap()
        val bindings = data.bindings.toMutableMap()
        val played = data.played.toMutableSet()
        val disliked = data.disliked.toMutableSet()
        for ((key, v) in patch) {
            valid(key, v, data.copies.keys, true)
            val id = if (key[0] == 'p') key.drop(2) else nativeId(key.drop(2))
            when (key[0]) {
                'p' -> if (v.absent()) playlists.remove(id) else {
                    val old = playlists[id]
                    val existing = old?.rows("tracks")?.associateBy { it.syncText("id") }.orEmpty()
                    playlists[id] = buildJsonObject {
                        put("id", id)
                        put("name", v.jsonObject.syncText("name"))
                        put("allowRepeats", true)
                        put("createdAt", old?.get("createdAt") ?: JsonPrimitive(now))
                        put("updatedAt", now)
                        put("tracks", JsonArray(v.jsonObject.rows("tracks").map { t ->
                            existing[nativeId(t.syncText("id"))] ?: native(t)
                        }))
                    }
                }
                'f' -> if (v.absent()) favorites.remove(id) else favorites[id] = native(v.jsonObject)
                'o' -> if (v.absent()) offsets.remove(id) else offsets[id] = v.jsonPrimitive.double
                'b' -> if (v.absent()) bindings.remove(id) else bindings[id] =
                    JsonObject(binding(v) + ("updatedAt" to JsonPrimitive(now)))
                'r' -> if (v.absent()) played.remove(id) else played.add(id)
                'd' -> if (v.absent()) disliked.remove(id) else disliked.add(id)
            }
        }
        if (playlists.size > 100 || offsets.size > 200 || bindings.size > 500)
            throw LanTransferException("歌单、配词或偏移已达上限，请清理后重试")
        val lists = PlaylistCodec.normalizeUserLists(JsonObject(data.lists + mapOf(
            "favorites" to JsonArray(favorites.values.toList()), "playlists" to JsonArray(playlists.values.toList())
        )))
        require(lists.rows("favorites").size == favorites.size && lists.rows("playlists").size == playlists.size)
        return PhoneCollection(lists, offsets, JsonObject(bindings),
            RadioRecords.clean(played), RadioRecords.clean(disliked), data.copies)
    }
}
