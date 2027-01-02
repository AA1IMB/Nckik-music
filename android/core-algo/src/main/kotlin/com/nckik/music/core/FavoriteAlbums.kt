package com.nckik.music.core

/** 与桌面端共用白名单。输入曲目保留原对象，持久化仅使用规范化后的映射。 */
object FavoriteAlbums {
    val labels = mapOf("local" to "本地", "netease" to "网易云", "qqapp" to "QQ 音乐",
        "kugou" to "酷狗", "navidrome" to "Navidrome", "webdav" to "WebDAV")
    private val unsafe = Regex("""//|https?:|data:|privaudio:|streamurl|playurl|bearer\s|cookie|(?:token|sig(?:nature)?|auth|key|password|session|secret)\s*[=:]|[^\s:]+:[^\s@]+@|%[0-9a-f]{2}""", RegexOption.IGNORE_CASE)
    private val image = Regex("""https?://(?:[a-z0-9-]+\.)+[a-z]{2,}/[\w./~-]+\.(?:png|jpe?g|webp|avif|gif)""", RegexOption.IGNORE_CASE)
    private val account = Regex("""[\w.-]{1,128}""")
    private val spaces = Regex("""\s+""")
    private val digits = Regex("""^\d+""")
    private fun clean(x: Any?): String {
        if (x !is String && !(x is Number && x.toDouble().isFinite())) return ""
        val s = x.toString().trim()
        return if (s.length > 1024 || unsafe.containsMatchIn(s) || s.any { it < ' ' }) "" else s
    }
    private fun norm(x: Any?) = clean(x).lowercase().replace(spaces, " ")
    private fun count(x: Any?) = x?.toString()?.toDoubleOrNull()?.takeIf {
        it > 0 && it <= 9007199254740991L && it % 1 == 0.0
    }?.toLong() ?: 0L
    private fun source(x: Any?) = if (x == "qq") "qqapp" else (x as? String)?.takeIf { it in labels }.orEmpty()
    private fun scope(src: String, x: Any?): String {
        if (src == "local") return "local"
        val s = clean(x).replaceFirst(Regex("^qq:"), "qqapp:")
        return s.takeIf { it.startsWith("$src:") && account.matches(it.substringAfter(':')) }.orEmpty()
    }
    private fun rows(x: Any?) = (x as? List<*>)?.filterIsInstance<Map<*, *>>().orEmpty()
    private fun id(t: Map<*, *>) = clean(t["id"]?.takeUnless { it == "" } ?: t["path"])
    private fun fields(t: Map<*, *>): LibraryTrack? {
        val src = source(t["source"] ?: "local")
        val accountScope = scope(src, t["accountScope"]?.takeUnless { it == "" }
            ?: "$src:" + clean(t["accountId"]).ifEmpty { "guest" })
        val album = clean(t["album"])
        if (src.isEmpty() || accountScope.isEmpty() || album.isEmpty()) return null
        val stable = listOf(t["albumId"], t["albumMid"]).map(::clean).firstOrNull { it != "" && it != "0" }.orEmpty()
        val artist = clean(t["albumArtist"]).ifEmpty { clean(t["artist"]) }
        val year = clean(t["year"])
        val version = clean(t["version"])
        val pc = t["isPcCopy"] == true
        // 同编号重发时，年份和电脑副本标记属于版本段。
        val edition = norm(version).replace("@","@@") + (if (year.isEmpty()) "" else "@year=" + year.replace("@","@@")) +
            (if (pc) "@pc" else "")
        val parts = if (stable.isNotEmpty()) listOf("stable", src, accountScope, stable, edition)
            else listOf("meta", src, accountScope, if (pc) "pc" else "local", norm(album), norm(artist), year, norm(version))
        val key = parts.joinToString("|") { it.replace("%", "%25").replace("|", "%7C") }
        return mapOf("key" to key, "source" to src, "accountScope" to accountScope, "albumId" to stable,
            "album" to album, "albumArtist" to artist, "year" to year, "version" to version, "isPcCopy" to pc)
    }
    fun albumKey(t: Map<*, *>) = fields(t)?.get("key") as? String ?: ""
    fun sanitizeRecord(t: Map<*, *>): LibraryTrack? {
        val base = fields(t) ?: return null
        val refs = rows(t["trackRefs"] ?: t["tracks"]).asSequence().filter { id(it).isNotEmpty() }.take(300).map {
            val duration = (it["durationSec"] ?: it["duration"])?.toString()?.toDoubleOrNull()
            mapOf("id" to id(it), "title" to clean(it["title"]), "artist" to clean(it["artist"]),
                "discNumber" to clean(it["discNumber"]), "trackNumber" to clean(it["trackNumber"] ?: it["trackNo"]),
                "durationSec" to (duration?.takeIf { d -> d.isFinite() && d > 0 } ?: 0.0))
        }.toList()
        val url = (t["coverUrl"] as? String).orEmpty()
        return base + mapOf("alias" to clean(t["alias"]), "coverUrl" to url.takeIf {
            it.length <= 2048 && image.matches(it) && !unsafe.containsMatchIn(it.substringAfter("://"))
        }.orEmpty(), "coverTrackId" to clean(t["coverTrackId"]), "trackCountHint" to
            (count(t["trackCountHint"]).takeIf { it > 0 } ?: refs.size.toLong()),
            "favoritedAt" to count(t["favoritedAt"]), "updatedAt" to count(t["updatedAt"]), "trackRefs" to refs)
    }
    data class Store(val updatedAt: Long = 0, val lastScopes: Map<String,String> = emptyMap(),
                     val items: List<LibraryTrack> = emptyList(), val version: Int = 1)
    fun normalizeStore(raw: Map<*, *>?): Store {
        val scopes = raw?.get("lastScopes") as? Map<*, *>
        val last = labels.keys.associateWith { scope(it, scopes?.get(it)) }
            .filter { (k,v) -> k != "local" && v.isNotEmpty() && v != "$k:guest" }
        val items = linkedMapOf<String, LibraryTrack>()
        for (t in rows(raw?.get("items"))) {
            val r = sanitizeRecord(t) ?: continue
            val key = r["key"] as String
            val old = items[key]
            items[key] = if (old == null) r else r.mapValues { (k,v) ->
                if (k == "favoritedAt" || v == "" || v == 0L || v is List<*> && v.isEmpty()) old[k] else v
            }
        }
        return Store(count(raw?.get("updatedAt")), last, items.values.toList())
    }
    fun upsert(s: Store, x: LibraryTrack, now: Long): Store {
        val next = x + mapOf("favoritedAt" to (count(x["favoritedAt"]).takeIf { it > 0 } ?: now), "updatedAt" to now)
        return normalizeStore(mapOf("updatedAt" to now, "items" to s.items + next, "lastScopes" to s.lastScopes))
    }
    fun rebindRecord(s: Store, key: String, target: LibraryTrack, now: Long): Store {
        val old = s.items.find { it["key"] == key } ?: return s
        val next = sanitizeRecord(mapOf("source" to old["source"]) + target +
            mapOf("accountScope" to old["accountScope"], "favoritedAt" to old["favoritedAt"])) ?: return s
        if (next["source"] != old["source"]) return s
        return upsert(s.copy(items = s.items.filterNot { it["key"] == key || it["key"] == next["key"] }), next, now)
    }
    fun visibleForScopes(s: Store, active: Map<String,String?>) = s.items.mapNotNull {
        val src = it["source"] as String
        val current = scope(src, active[src])
        if (it["accountScope"] != (current.ifEmpty { s.lastScopes[src] }) && it["accountScope"] != "$src:guest") null
        else it + mapOf("loggedOut" to current.isEmpty(), "status" to if (current.isEmpty()) "loggedOut" else "ready")
    }
    data class Query(val items: List<LibraryTrack>, val sources: List<String>)
    fun queryFavorites(s: Store, active: Map<String,String?>, sortBy: String = "favoritedAt", sourceFilter: String = "all"): Query {
        val all = visibleForScopes(s, active)
        val order = compareByDescending<LibraryTrack> { if (sortBy == "name") 0L else count(it["favoritedAt"]) }
            .thenBy { LibraryIndex.INDEX_LETTERS.indexOf(LibraryIndex.pinyinInitial(it["album"].toString())) }
            .thenComparator { a,b -> listOf("album","albumArtist","year","version").firstNotNullOfOrNull { k ->
                LibraryIndex.natural(a[k].toString(), b[k].toString()).takeIf { it != 0 }
            } ?: 0 }
        return Query(all.filter { sourceFilter == "all" || it["source"] == source(sourceFilter) }.sortedWith(order),
            all.map { it["source"].toString() }.distinct())
    }
    fun playable(t: LibraryTrack) = (t["id"] ?: t["path"]).let { it != null && it != "" } &&
        listOf("disabled","isTrial","trial","missing").none { t[it] == true } && t["playable"] != false && t["available"] != false
    private fun position(x: Any?, fallback: Long) = count(digits.find(clean(x))?.value).takeIf { it > 0 } ?: fallback
    data class Plan(val ordered: List<LibraryTrack>, val playable: List<LibraryTrack>) {
        val totalCount = ordered.size
        val playableCount = playable.size
        val skippedCount = totalCount - playableCount
    }
    fun buildAlbumPlaybackPlan(tracks: List<LibraryTrack>, canPlay: (LibraryTrack) -> Boolean = ::playable): Plan {
        val ordered = tracks.sortedWith(compareBy<LibraryTrack> { position(it["discNumber"], 1) }
            .thenBy { position(it["trackNumber"] ?: it["trackNo"], Long.MAX_VALUE) })
        return Plan(ordered, ordered.filter(canPlay))
    }
    fun findRebindCandidates(record: LibraryTrack, tracks: List<LibraryTrack>): List<LibraryTrack> {
        val r = fields(record) ?: return emptyList()
        return tracks.filter {
            val f = fields(it) ?: return@filter false
            val a = norm(r["album"])
            val b = norm(f["album"])
            f["source"] == r["source"] && f["accountScope"] == r["accountScope"] && f["key"] != r["key"] &&
                (a == b || r["albumArtist"] != "" && norm(r["albumArtist"]) == norm(f["albumArtist"]) && (a in b || b in a))
        }.groupBy(::albumKey).values.map { fields(it.first())!! + mapOf("tracks" to it, "trackCount" to it.size) }
    }
    data class Resolution(val state: String, val tracks: List<LibraryTrack>, val foundCount: Int,
                          val playableCount: Int, val unplayableCount: Int, val candidates: List<LibraryTrack>)
    fun resolveLocalAlbum(record: LibraryTrack, tracks: List<LibraryTrack>): Resolution {
        val r = sanitizeRecord(record)
        val ids = rows(r?.get("trackRefs")).map(::id).toSet()
        val plan = buildAlbumPlaybackPlan(tracks.filter {
            val referenced = id(it) in ids
            val f = fields(it) ?: if (referenced) fields(it + ("album" to r?.get("album"))) else null
            if (f == null || r == null || r["source"] != "local" || f["source"] != "local" || f["isPcCopy"] != r["isPcCopy"]) return@filter false
            if (r["albumId"] != "" && f["albumId"] != "" && r["albumId"] != f["albumId"]) return@filter false
            if (listOf("year","version").any { k -> r[k] != "" && f[k] != "" && norm(r[k]) != norm(f[k]) }) return@filter false
            f["key"] == r["key"] || referenced || (norm(r["album"]) == norm(f["album"]) &&
                norm(r["albumArtist"]) == norm(f["albumArtist"]) && r["year"] == f["year"] && norm(r["version"]) == norm(f["version"]))
        })
        val missing = plan.totalCount == 0
        return Resolution(if (missing) "missing_original" else "ready", plan.ordered, plan.totalCount,
            plan.playableCount, plan.skippedCount, if (missing) findRebindCandidates(record, tracks) else emptyList())
    }
}
