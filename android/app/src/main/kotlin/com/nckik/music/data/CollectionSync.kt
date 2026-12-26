package com.nckik.music.data

import com.nckik.music.core.PlaylistCodec
import kotlinx.serialization.json.*

/** 只同步受支持的在线条目。发送和接收使用同一份字段白名单。 */
internal object CollectionSync {
    private val online = Regex("""(?:ne:\d+|bil:BV[a-zA-Z0-9]{10}(?::\d+)?|qq:[a-zA-Z0-9]{8,24}|kg:[a-fA-F0-9]{32})""")
    private val playlist = Regex("[a-zA-Z0-9_-]{1,100}")
    private fun valid(id: String) = id.length <= 120 && online.matches(id)
    private val fields = setOf("id", "title", "artist", "album", "duration", "addedAt")
    private fun tracks(raw: JsonElement?) = JsonArray((raw as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
        .filter { valid(it.getValue("id").jsonPrimitive.content) }.map { JsonObject(it.filterKeys(fields::contains)) })

    fun packet(lists: UserLists, played: Set<String>, offsets: Map<String, Double>): JsonObject {
        val clean = PlaylistCodec.normalizeUserLists(lists)
        return buildJsonObject {
            put("version", 1)
            put("favorites", tracks(clean["favorites"]))
            put("playlists", JsonArray(clean.getValue("playlists").jsonArray.mapNotNull {
                val row = it.jsonObject
                val items = tracks(row["tracks"])
                if (items.isEmpty() || !playlist.matches(row.getValue("id").jsonPrimitive.content)) null
                else JsonObject(row + ("tracks" to items))
            }))
            put("played", JsonArray(played.filter(::valid).takeLast(50000).map(::JsonPrimitive)))
            put("offsets", JsonObject(offsets.filter { (id, v) -> valid(id) && v.isFinite() && v != 0.0 && kotlin.math.abs(v) <= 30 }
                .entries.toList().takeLast(200).associate { it.key to JsonPrimitive(it.value) }))
        }
    }

    fun played(data: JsonObject) = data.getValue("played").jsonArray.map { it.jsonPrimitive.content }.filter(::valid).toSet()
    fun offsets(data: JsonObject) = data.getValue("offsets").jsonObject.mapValues { it.value.jsonPrimitive.double }
    fun sanitize(data: JsonObject): JsonObject {
        require(data["version"] == JsonPrimitive(1) && data["favorites"] is JsonArray && data["playlists"] is JsonArray)
        return packet(data, played(data), offsets(data))
    }
}
