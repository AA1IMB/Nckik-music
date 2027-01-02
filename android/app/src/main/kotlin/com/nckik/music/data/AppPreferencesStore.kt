package com.nckik.music.data

import com.nckik.music.core.FavoriteAlbums
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.longOrNull
import com.nckik.music.core.Peq
import com.nckik.music.core.PeqConfig
import android.content.Context
import com.nckik.music.BuildConfig
import com.nckik.music.audio.DesktopLyricConfig
import com.nckik.music.audio.UnplayableTrackAction
import com.nckik.music.core.CustomTheme
import com.nckik.music.core.ListeningStats
import com.nckik.music.core.PlaylistCodec
import com.nckik.music.core.Queue
import com.nckik.music.core.Theme
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.sources.WebDavIndexedTrack
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put

typealias UserLists = JsonObject

// 共享核心 PlaylistCodec 已原生支持 glassStyle / hires / lyricBindings，无需额外旁路补丁。
internal fun decodeAndroidBackup(text: String): JsonObject = PlaylistCodec.decodeBackup(text)

internal val userListsRevision = kotlinx.coroutines.flow.MutableStateFlow(0L)

/** 读写包含阻塞 I/O，请在后台线程调用。 */
class AppPreferencesStore internal constructor(private val directory: File) {
    constructor(context: Context) : this(context.filesDir)

    private fun JsonElement.albumValue(): Any? = when (this) {
        JsonNull -> null
        is JsonObject -> mapValues { it.value.albumValue() }
        is JsonArray -> map { it.albumValue() }
        is JsonPrimitive -> if (isString) content else booleanOrNull ?: longOrNull ?: doubleOrNull
    }

    private fun albumJson(value: Any?): JsonElement = when (value) {
        is Map<*, *> -> buildJsonObject { value.forEach { (key, item) -> put(key as String, albumJson(item)) } }
        is List<*> -> JsonArray(value.map(::albumJson))
        is Boolean -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is String -> JsonPrimitive(value)
        else -> JsonNull
    }

    fun loadFavoriteAlbums(): FavoriteAlbums.Store = synchronized(lock) {
        FavoriteAlbums.normalizeStore(read(FAVORITE_ALBUMS, JsonObject.serializer())?.albumValue() as? Map<*, *>)
    }

    fun saveFavoriteAlbums(store: FavoriteAlbums.Store) = synchronized(lock) {
        val clean = FavoriteAlbums.normalizeStore(mapOf("updatedAt" to store.updatedAt,
            "lastScopes" to store.lastScopes, "items" to store.items))
        write(FAVORITE_ALBUMS, JsonObject.serializer(), buildJsonObject {
            put("version", clean.version)
            put("updatedAt", clean.updatedAt)
            put("lastScopes", albumJson(clean.lastScopes))
            put("items", albumJson(clean.items))
        })
    }

    fun loadSettings(): AppSettingsState = synchronized(lock) {
        read(SETTINGS, AppSettingsState.serializer())?.normalizedSettings() ?: AppSettingsState(glassScope = "dock")
    }

    fun saveSettings(settings: AppSettingsState) = synchronized(lock) {
        write(SETTINGS, AppSettingsState.serializer(), settings.normalizedSettings())
    }

    internal fun saveDeviceSettings(settings: AppSettingsState, current: () -> Boolean) = synchronized(lock) {
        if (current()) saveSettings(loadSettings().copy(
            deviceProfiles = settings.deviceProfiles, peq = settings.peq,
            replayGain = settings.replayGain, usbExclusiveMode = settings.usbExclusiveMode,
        ))
    }

    // 悬浮窗可能在界面销毁后继续运行，只修改最新设置中的桌面歌词部分。
    internal fun saveDesktopLyrics(config: DesktopLyricConfig, isCurrent: () -> Boolean) = synchronized(lock) {
        val current = loadSettings()
        if (isCurrent() && current.desktopLyrics != config) saveSettings(current.copy(desktopLyrics = config))
    }

    fun loadAccountsDisplayState(): AccountsDisplayState = synchronized(lock) {
        read(ACCOUNTS_META, AccountsDisplayState.serializer()) ?: AccountsDisplayState()
    }

    fun saveAccountsDisplayState(accounts: AccountsDisplayState) = synchronized(lock) {
        write(ACCOUNTS_META, AccountsDisplayState.serializer(), accounts)
    }

    fun updateAccountsDisplayState(transform: (AccountsDisplayState) -> AccountsDisplayState): AccountsDisplayState =
        synchronized(lock) {
            val current = loadAccountsDisplayState()
            val updated = transform(current)
            if (updated != current) saveAccountsDisplayState(updated)
            updated
        }

    fun loadUserLists(): UserLists = synchronized(lock) {
        PlaylistCodec.normalizeUserLists(read(USER_LISTS, JsonObject.serializer()))
    }

    fun saveUserLists(lists: UserLists) = synchronized(lock) {
        write(USER_LISTS, JsonObject.serializer(), PlaylistCodec.normalizeUserLists(lists))
        userListsRevision.value++
    }

    // 首次使用时文件可以不存在。已有文件读取失败则停止同步，避免把空的回退值当作删除。
    internal fun loadListsForSync(): UserLists = synchronized(lock) {
        if (Files.notExists(File(directory, USER_LISTS).toPath())) return@synchronized PlaylistCodec.normalizeUserLists(null)
        fun damaged(): Nothing = throw LanTransferException("无法读取手机曲库，已暂停同步。请检查存储或恢复备份。")
        val raw = read(USER_LISTS, JsonObject.serializer()) ?: damaged()
        val normalized = PlaylistCodec.normalizeUserLists(raw)
        fun rows(data: JsonObject, field: String) = data[field] as? JsonArray ?: damaged()
        // 旧版本没有新字段时保留兼容，但不能让清洗过程无声地丢弃红心、歌单或歌曲。
        if (rows(raw, "favorites").size != rows(normalized, "favorites").size) damaged()
        val lists = rows(raw, "playlists")
        val clean = rows(normalized, "playlists")
        if (lists.size != clean.size) damaged()
        for (i in lists.indices) {
            if (rows(lists[i] as? JsonObject ?: damaged(), "tracks").size !=
                rows(clean[i] as JsonObject, "tracks").size) damaged()
        }
        normalized
    }

    internal fun loadSettingsForSync(): AppSettingsState = synchronized(lock) {
        if (Files.notExists(File(directory, SETTINGS).toPath())) return@synchronized AppSettingsState(glassScope = "dock")
        read(SETTINGS, AppSettingsState.serializer())?.normalizedSettings()
            ?: throw LanTransferException("无法读取手机设置，已暂停同步。请检查存储或恢复备份。")
    }

    // 只改同步字段。播放中新增的历史、音频输出设置和第三方账号保持原样。
    internal fun applyCollection(before: PhoneCollection, after: PhoneCollection, lyrics: LyricMatchStore,
                                 saveRadio: () -> Unit): UserLists = synchronized(lock) {
        val current = loadListsForSync()
        val settings = loadSettingsForSync()
        val fields = listOf("favorites", "playlists")
        if (fields.any { current[it] != before.lists[it] } || settings.lyricOffsets != before.offsets) {
            throw LanTransferException("曲库已变更，请重新预览")
        }
        val changes = after.lists.filterKeys { it in fields }
        val newLists = if (fields.any { current[it] != after.lists[it] })
            JsonObject(current + changes + ("updatedAt" to JsonPrimitive(System.currentTimeMillis()))) else current
        val settingsChanged = before.offsets != after.offsets
        lyrics.syncBindings(before.bindings, after.bindings) {
            var saved = false
            var listsSaved = false
            try {
                if (settingsChanged) {
                    saveSettings(settings.copy(lyricOffsets = after.offsets))
                    saved = true
                }
                if (current != newLists) {
                    saveUserLists(newLists)
                    listsSaved = true
                }
                saveRadio()
            } catch (e: Exception) {
                if (listsSaved) saveUserLists(current)
                if (saved) saveSettings(settings)
                throw e
            }
        }
        newLists
    }

    internal fun mergeCollection(data: JsonObject): UserLists = synchronized(lock) {
        val current = loadListsForSync()
        val merged = PlaylistCodec.mergeUserLists(current, PlaylistCodec.normalizeUserLists(data))
        if (current["favorites"] == merged["favorites"] && current["playlists"] == merged["playlists"]) current
        else merged.also(::saveUserLists)
    }

    fun recordHistory(track: LocalTrack): UserLists = updateUserLists("history") { history, now ->
        listOf(JsonObject(track.toTrackReference() + ("playedAt" to now))) +
            history.filterNot { it["id"] == JsonPrimitive(track.id) }
    }

    internal fun toggleFavorite(track: JsonObject, removeOnly: Boolean): UserLists =
        updateUserLists("favorites") { favorites, now ->
            val id = track["id"]
            if (favorites.any { it["id"] == id }) favorites.filterNot { it["id"] == id }
            else if (removeOnly) favorites
            else listOf(JsonObject(track + ("addedAt" to now))) + favorites
        }

    fun createCustomPlaylist(name: String, firstTrack: LocalTrack? = null): UserLists =
        createFromTracks(name, listOfNotNull(firstTrack))

    fun createFromTracks(
        name: String,
        items: List<LocalTrack>,
        listId: String = UUID.randomUUID().toString(),
    ): UserLists = updateUserLists("playlists") { playlists, now ->
        // 写入歌单后若进程退出，恢复同一任务不能再建一份，也不能覆盖用户修改。
        if (playlists.any { it["id"] == JsonPrimitive(listId) }) return@updateUserLists playlists
        val title = name.trim().take(60)
        require(title.isNotEmpty() && playlists.size < 100)
        val playlist = buildJsonObject {
            put("id", listId)
            put("name", title)
            put("createdAt", now)
            put("updatedAt", now)
            if (items.distinctBy { it.id }.size < items.size) put("allowRepeats", true)
            val tracks = items.map { JsonObject(it.toTrackReference() + ("addedAt" to now)) }
            require(tracks.size <= 2000)
            put("tracks", JsonArray(tracks))
        }
        val normalized = PlaylistCodec.normalizeUserLists(JsonObject(mapOf("playlists" to JsonArray(listOf(playlist)))))
        require(normalized.listRows("playlists").isNotEmpty())
        playlists + playlist
    }

    fun addTrackToCustomPlaylist(listId: String, track: LocalTrack): UserLists =
        updatePlaylist(listId) { tracks, now ->
            if (tracks.any { it["id"] == JsonPrimitive(track.id) }) tracks
            else {
                require(tracks.size < 2000)
                tracks + JsonObject(track.toTrackReference() + ("addedAt" to now))
            }
        }

    fun removeTrackFromCustomPlaylist(listId: String, position: Int, expected: List<JsonObject>): UserLists =
        updatePlaylist(listId) { tracks, _ ->
            // 同一首歌可能有多个位置。按筛选前的行号移除，并防止同步后的旧菜单误删。
            require(tracks == expected && position in tracks.indices)
            tracks.filterIndexed { index, _ -> index != position }
        }

    fun renameCustomPlaylist(listId: String, name: String): UserLists = updateUserLists("playlists") { playlists, now ->
        val title = name.trim().take(60)
        require(title.isNotEmpty())
        playlists.map { playlist ->
            if (playlist["id"] != JsonPrimitive(listId)) playlist
            else JsonObject(playlist + mapOf("name" to JsonPrimitive(title), "updatedAt" to now))
        }
    }

    fun deleteCustomPlaylist(listId: String): UserLists = updateUserLists("playlists") { playlists, _ ->
        playlists.filterNot { it["id"] == JsonPrimitive(listId) }
    }

    private fun updatePlaylist(
        id: String,
        transform: (List<JsonObject>, JsonPrimitive) -> List<JsonObject>,
    ): UserLists = updateUserLists("playlists") { playlists, now ->
        playlists.map { playlist ->
            if (playlist["id"] != JsonPrimitive(id)) return@map playlist
            val tracks = playlist.listRows("tracks")
            val next = transform(tracks, now)
            if (next == tracks) playlist
            else JsonObject(playlist + mapOf("tracks" to JsonArray(next), "updatedAt" to now))
        }
    }

    private fun updateUserLists(
        key: String,
        transform: (List<JsonObject>, JsonPrimitive) -> List<JsonObject>,
    ): UserLists = synchronized(lock) {
        val lists = loadUserLists()
        val before = lists.listRows(key)
        val now = JsonPrimitive(System.currentTimeMillis())
        val after = transform(before, now)
        if (after == before) return@synchronized lists
        val updated = PlaylistCodec.normalizeUserLists(
            JsonObject(lists + mapOf(key to JsonArray(after), "updatedAt" to now)),
        )
        write(USER_LISTS, JsonObject.serializer(), updated)
        userListsRevision.value++
        updated
    }

    private fun JsonObject.listRows(key: String): List<JsonObject> =
        (get(key) as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()

    fun loadWebDavCache(): List<WebDavIndexedTrack> = synchronized(lock) {
        read("webdav_cache.json", ListSerializer(WebDavIndexedTrack.serializer())) ?: emptyList()
    }

    fun saveWebDavCache(tracks: List<WebDavIndexedTrack>) = synchronized(lock) {
        write("webdav_cache.json", ListSerializer(WebDavIndexedTrack.serializer()), tracks)
    }

    fun loadLibraryCache(): List<LocalTrack> = synchronized(lock) {
        read(LIBRARY, trackListSerializer) ?: emptyList()
    }

    // 与历史记录、红心写入共用同一把锁，避免用旧快照覆盖并发修改。
    internal fun saveOfflineChange(before: List<LocalTrack>, updated: List<LocalTrack>,
        old: LocalTrack?, saved: LocalTrack): Pair<UserLists, UserLists> = synchronized(lock) {
        val prior = loadListsForSync()
        val lists = if (old == null) prior else replaceOfflineReferences(prior, old, saved)
        saveLibraryCache(updated)
        try {
            if (lists != prior) saveUserLists(lists)
        } catch (e: Exception) {
            saveLibraryCache(before)
            throw e
        }
        prior to lists
    }

    fun saveLibraryCache(tracks: List<LocalTrack>) = synchronized(lock) {
        write(LIBRARY, trackListSerializer, tracks)
    }

    // 仅在应用的 noBackupFilesDir 使用这两个文件，不进入用户备份或设备同步。
    internal fun loadResume(): ResumeQueue? = synchronized(lock) {
        val queue = read("resume_queue.json", ResumeQueue.serializer()) ?: return@synchronized null
        val latest = read("resume_position.json", ResumePosition.serializer())
        queue.withPosition(latest)
    }

    internal fun saveResume(snapshot: ResumeQueue, queueChanged: Boolean) = synchronized(lock) {
        if (queueChanged) write("resume_queue.json", ResumeQueue.serializer(), snapshot.forStorage())
        else write("resume_position.json", ResumePosition.serializer(), snapshot.position)
    }

    internal fun clearResume() = synchronized(lock) {
        File(directory, "resume_queue.json").delete()
        File(directory, "resume_position.json").delete()
    }

    // 与旧文件共用扁平结构。清空标记不进入网络或备份的 StatsStore。
    @kotlinx.serialization.Serializable
    private data class LocalStats(
        val version: Int = ListeningStats.STATS_VERSION,
        val updatedAt: Long = 0,
        val events: List<ListeningStats.PlayEvent> = emptyList(),
        val clearedAt: Long = 0,
    ) {
        fun portable() = ListeningStats.normalizeStatsStore(ListeningStats.StatsStore(version, updatedAt, events))
    }

    internal data class StatsReview(val token: String, val count: Int, val from: Long, val to: Long, val expires: Long)
    internal val statsReview = kotlinx.coroutines.flow.MutableStateFlow<StatsReview?>(null)
    private var pendingHistory = emptyList<ListeningStats.PlayEvent>()
    private fun localStats() = read(LISTENING_STATS, LocalStats.serializer()) ?: LocalStats()
    private fun persistStats(store: ListeningStats.StatsStore, clearedAt: Long) =
        write(LISTENING_STATS, LocalStats.serializer(), LocalStats(store.version, store.updatedAt, store.events, clearedAt))

    fun loadListeningStats(): ListeningStats.StatsStore = synchronized(lock) { localStats().portable() }

    fun saveListeningStats(store: ListeningStats.StatsStore) = synchronized(lock) {
        persistStats(ListeningStats.normalizeStatsStore(store), localStats().clearedAt)
        discardReview()
    }

    fun recordPlayEvent(event: ListeningStats.PlayEvent): ListeningStats.StatsStore = synchronized(lock) {
        val incoming = ListeningStats.StatsStore(
            version = ListeningStats.STATS_VERSION,
            updatedAt = event.playedAt,
            events = listOf(event),
        )
        val local = localStats()
        val current = local.portable()
        if (event.playedAt <= local.clearedAt) return@synchronized current
        ListeningStats.mergeStats(current, incoming).also { persistStats(it, local.clearedAt) }
    }

    fun mergeListeningStats(incoming: ListeningStats.StatsStore): ListeningStats.StatsStore = synchronized(lock) {
        val local = localStats()
        val current = local.portable()
        val now = System.currentTimeMillis()
        val remote = ListeningStats.normalizeStatsStore(incoming)
        val (accepted, blocked) = remote.events.partition {
            local.clearedAt == 0L || (it.playedAt > local.clearedAt && it.playedAt <= now + 300_000L)
        }
        val merged = ListeningStats.mergeStats(current, remote.copy(events = accepted))
        persistStats(merged, local.clearedAt)
        val known = current.events.mapTo(hashSetOf()) { it.id }
        pendingHistory = blocked.filterNot { it.id in known }
        statsReview.value = pendingHistory.firstOrNull()?.let {
            StatsReview(UUID.randomUUID().toString(), pendingHistory.size, pendingHistory.last().playedAt, it.playedAt, now + 300_000L)
        }
        merged
    }

    private fun discardReview() {
        pendingHistory = emptyList()
        statsReview.value = null
    }

    internal fun reviewHistory(token: String, accept: Boolean): ListeningStats.StatsStore? = synchronized(lock) {
        val review = statsReview.value ?: return@synchronized null
        if (token != review.token) return@synchronized null
        if (review.expires <= System.currentTimeMillis()) {
            discardReview()
            return@synchronized null
        }
        val local = localStats()
        val result = if (accept) {
            ListeningStats.mergeStats(local.portable(), ListeningStats.StatsStore(events = pendingHistory))
                .also { persistStats(it, local.clearedAt) }
        } else local.portable()
        discardReview()
        result
    }

    fun clearListeningStats(): ListeningStats.StatsStore = synchronized(lock) {
        val empty = ListeningStats.StatsStore(
            version = ListeningStats.STATS_VERSION,
            updatedAt = System.currentTimeMillis(),
            events = emptyList(),
        )
        persistStats(empty, empty.updatedAt)
        discardReview()
        empty
    }

    internal fun portableStatsKey(track: LocalTrack): String {
        val id = track.id.trim()
        val source = track.toOnlineTrack().sourceId
        return when {
            id.startsWith("ne:") || id.startsWith("bil:") || id.startsWith("qq:") || id.startsWith("kg:") -> id
            id.startsWith("nd:") && id.length <= 120 -> id
            id.startsWith("wd:") -> if (id.length <= 48 && '/' !in id && '\\' !in id) id
                else "wd:" + sha256Hex(id).take(32)
            id.startsWith("lan:") -> {
                val basis = listOf(track.title, track.artist, track.album, Math.round(track.durationSec).toString()).joinToString("|")
                "lan:" + sha256Hex(basis).take(32)
            }
            source == "local" || !track.isOnline -> PlaylistCodec.localBackupId(buildJsonObject {
                put("path", track.id)
                put("title", track.title)
                put("artist", track.artist)
                put("album", track.album)
                put("duration", track.durationSec)
            })
            else -> id
        }
    }

    private fun sha256Hex(text: String): String = java.security.MessageDigest.getInstance("SHA-256")
        .digest(text.toByteArray(Charsets.UTF_8))
        .joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }

    fun exportBackupJson(
        tracks: List<LocalTrack>,
        lyricBindings: JsonObject? = null,
        includeStats: Boolean? = null,
    ): String = synchronized(lock) {
        val library = backupLibrary(tracks)
        val current = loadSettings()
        val baseSettings = toBackupSettings(current, PlaylistCodec.portableLyricOffsets(current.lyricOffsets, library))
        val settings = if (lyricBindings != null && lyricBindings.isNotEmpty()) {
            JsonObject(baseSettings + ("lyricBindings" to lyricBindings))
        } else baseSettings
        val withStats = includeStats ?: current.backupIncludeStats
        val stats = if (withStats) loadListeningStats() else null
        PlaylistCodec.createBackup(
            appVersion = BuildConfig.VERSION_NAME,
            exportedAt = System.currentTimeMillis(),
            settings = settings,
            userLists = loadUserLists(),
            library = library,
            listeningStats = stats,
        ).toString()
    }

    fun importBackupJson(
        rawJson: String,
        tracks: List<LocalTrack>,
        onLyricBindings: ((JsonObject) -> Unit)? = null,
    ): JsonObject = synchronized(lock) {
        val backup = decodeAndroidBackup(rawJson)
        val library = backupLibrary(tracks)
        val incomingLists = PlaylistCodec.bindBackupLocalTracks(backup.getValue("userLists") as JsonObject, library)
        val current = loadSettings()
        val incomingSettings = backup.getValue("settings") as JsonObject
        val merged = PlaylistCodec.mergeBackupSettings(toBackupSettings(current), incomingSettings, "merge")
        val offsets = (incomingSettings["lyricOffsets"] as? JsonObject)?.mapValues { (_, value) ->
            (value as JsonPrimitive).doubleOrNull ?: 0.0
        }.orEmpty()
        val nextSettings = fromBackupSettings(merged, current).normalizedSettings().copy(
            lyricOffsets = mergeLyricOffsets(current.lyricOffsets, PlaylistCodec.bindBackupLyricOffsets(offsets, library)),
        )
        val nextLists = PlaylistCodec.mergeUserLists(loadUserLists(), incomingLists)
        saveUserLists(nextLists)
        saveSettings(nextSettings)
        val incomingStats = backup["listeningStats"]
        if (incomingStats is JsonObject) {
            val mergedStats = ListeningStats.mergeStats(
                loadListeningStats(),
                ListeningStats.normalizeStatsStore(incomingStats, ListeningStats.BACKUP_MAX_EVENTS),
            )
            saveListeningStats(mergedStats)
        }
        val combinedBindings = linkedMapOf<String, JsonObject>()
        // 统一按 updatedAt 择新合并旧版 bilLyricBindings 与全来源 lyricBindings，避免较旧记录覆盖较新的清除/绑定。
        fun mergeSourceMap(source: JsonObject?) {
            val normalized = PlaylistCodec.normalizeLyricBindings(source, allowLocalPath = false)
            for ((k, raw) in normalized) {
                val row = raw as? JsonObject ?: continue
                val incomingAt = (row["updatedAt"] as? JsonPrimitive)?.doubleOrNull ?: 0.0
                val prevAt = (combinedBindings[k]?.get("updatedAt") as? JsonPrimitive)?.doubleOrNull ?: -1.0
                if (combinedBindings[k] == null || incomingAt >= prevAt) {
                    combinedBindings[k] = row
                }
            }
        }
        mergeSourceMap(merged["bilLyricBindings"] as? JsonObject)
        mergeSourceMap(merged["lyricBindings"] as? JsonObject)
        if (combinedBindings.isNotEmpty()) {
            val rebound = PlaylistCodec.bindBackupLyricBindings(JsonObject(combinedBindings), library)
            onLyricBindings?.invoke(rebound)
        }
        PlaylistCodec.backupSummary(backup)
    }

    fun exportThemeJson(): String = synchronized(lock) {
        val current = loadSettings()
        Theme.encodeThemeFile(current.customTheme, BuildConfig.VERSION_NAME, current.glassStyle)
    }

    fun importThemeJson(rawJson: String): CustomTheme = synchronized(lock) {
        val decoded = Theme.decodeThemePackage(rawJson)
        val current = loadSettings()
        saveSettings(current.copy(
            customTheme = decoded.theme,
            glassStyle = decoded.glassStyle ?: current.glassStyle,
        ))
        decoded.theme
    }

    // 备份和主题均按白名单导出，customBackdrop 只保存在本机设置中。
    // 备份只写入可移植字段，禁止序列化整份设置、私有服务器配置或索引。
    private fun toBackupSettings(settings: AppSettingsState, offsets: Map<String, Double> = emptyMap()): JsonObject = buildJsonObject {
        put("theme", settings.themeMode)
        put("glassStyle", settings.glassStyle)
        put("lat", settings.autoLat)
        put("lon", settings.autoLon)
        put("customTheme", json.encodeToJsonElement(CustomTheme.serializer(), settings.customTheme))
        put("replayGain", settings.replayGain)
        put("peq", json.encodeToJsonElement(PeqConfig.serializer(), settings.peq))
        put("rgTargetLufs", settings.rgTargetLufs)
        put("crossfadeSec", settings.crossfadeSec)
        put("fadeOnPause", settings.fadeOnPause)
        put("crossfadeSameAlbumGapless", settings.crossfadeSameAlbumGapless)
        put("deviceProfilesEnabled", settings.deviceProfilesEnabled)
        put("deviceSafeVolumeCap", settings.deviceSafeVolumeCap)
        put("deviceSafeVolumeMax", settings.deviceSafeVolumeMax)
        put("deviceProfiles", settings.deviceProfiles)
        put("rgPreamp", settings.rgPreamp)
        put("gapless", settings.gapless)
        put("lowMotion", settings.lowMotion)
        put("unplayableAction", settings.trackAction.id)
        put("autoSourceFallback", settings.trackAction == UnplayableTrackAction.Fallback)
        put("lyricTrans", settings.lyricShowTranslation)
        if (offsets.isNotEmpty()) put("lyricOffsets", buildJsonObject {
            for ((id, offset) in offsets) put(id, offset)
        })
        put("bilAutoLyric", settings.bilAutoLyric)
        put("quality", if (settings.streamQuality == "high") "exhigh" else settings.streamQuality)
        put("shuffle", settings.playMode == "shuffle")
        put("repeat", when (settings.playMode) {
            "loop" -> "all"
            "one" -> "one"
            else -> "off"
        })
    }

    private fun fromBackupSettings(raw: JsonObject, current: AppSettingsState): AppSettingsState {
        fun value(key: String) = raw[key] as? JsonPrimitive
        val shuffle = value("shuffle")?.booleanOrNull
        val repeat = value("repeat")?.content
        val mode = if (shuffle != true && repeat == "all") "loop" else {
            Queue.migratePlayMode(Queue.SavedPlayMode(shuffle = shuffle, repeat = repeat))
        }
        return current.copy(
            themeMode = value("theme")?.content ?: current.themeMode,
            glassStyle = value("glassStyle")?.content ?: current.glassStyle,
            autoLat = value("lat")?.doubleOrNull ?: current.autoLat,
            autoLon = value("lon")?.doubleOrNull ?: current.autoLon,
            customTheme = (raw["customTheme"] as? JsonObject)?.let { Theme.normalizeCustomTheme(it) }
                ?: current.customTheme,
            replayGain = value("replayGain")?.content ?: current.replayGain,
            peq = (raw["peq"] as? JsonObject)?.let { Peq.normalizePeqConfig(it) } ?: current.peq,
            rgTargetLufs = value("rgTargetLufs")?.doubleOrNull?.toInt() ?: current.rgTargetLufs,
            crossfadeSec = value("crossfadeSec")?.doubleOrNull?.toInt() ?: current.crossfadeSec,
            fadeOnPause = value("fadeOnPause")?.booleanOrNull ?: current.fadeOnPause,
            crossfadeSameAlbumGapless = value("crossfadeSameAlbumGapless")?.booleanOrNull ?: current.crossfadeSameAlbumGapless,
            deviceProfilesEnabled = value("deviceProfilesEnabled")?.booleanOrNull ?: current.deviceProfilesEnabled,
            deviceSafeVolumeCap = value("deviceSafeVolumeCap")?.booleanOrNull ?: current.deviceSafeVolumeCap,
            deviceSafeVolumeMax = value("deviceSafeVolumeMax")?.doubleOrNull ?: current.deviceSafeVolumeMax,
            deviceProfiles = (raw["deviceProfiles"] as? JsonObject) ?: current.deviceProfiles,
            rgPreamp = value("rgPreamp")?.doubleOrNull ?: current.rgPreamp,
            gapless = value("gapless")?.booleanOrNull ?: current.gapless,
            lowMotion = value("lowMotion")?.booleanOrNull ?: current.lowMotion,
            lyricShowTranslation = value("lyricTrans")?.booleanOrNull ?: current.lyricShowTranslation,
            bilAutoLyric = value("bilAutoLyric")?.booleanOrNull ?: current.bilAutoLyric,
            streamQuality = when (value("quality")?.content) {
                "standard" -> "standard"
                "higher", "exhigh" -> "high"
                "lossless" -> "lossless"
                "hires" -> "hires"
                else -> current.streamQuality
            },
            playMode = mode,
        ).withTrackAction(UnplayableTrackAction.fromSetting(
            value("unplayableAction")?.content,
            value("autoSourceFallback")?.booleanOrNull ?: current.autoFallback,
        ))
    }

    internal fun bindLocalTracks(lists: UserLists, tracks: List<LocalTrack>): UserLists =
        PlaylistCodec.bindBackupLocalTracks(lists, backupLibrary(tracks))

    internal fun rebindStoredLocalTracks(tracks: List<LocalTrack>): UserLists = synchronized(lock) {
        val lists = loadUserLists()
        bindLocalTracks(lists, tracks).also { if (it != lists) saveUserLists(it) }
    }

    internal fun backupLibrary(tracks: List<LocalTrack>): List<JsonObject> = tracks.map { track ->
        buildJsonObject {
            put("path", track.id)
            put("title", track.title)
            put("artist", track.artist)
            put("album", track.album)
            put("duration", track.durationSec)
        }
    }

    private fun <T> read(name: String, serializer: KSerializer<T>): T? = try {
        json.decodeFromString(serializer, File(directory, name).readText(Charsets.UTF_8))
    } catch (_: IOException) {
        null
    } catch (_: SerializationException) {
        null
    }

    private fun <T> write(name: String, serializer: KSerializer<T>, value: T) {
        val bytes = json.encodeToString(serializer, value).toByteArray(Charsets.UTF_8)
        val target = File(directory, name)
        val pending = File.createTempFile(name, ".tmp", directory)
        try {
            pending.outputStream().use { stream ->
                stream.write(bytes)
                stream.fd.sync()
            }
            Files.move(pending.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            pending.delete()
        }
    }

    private companion object {
        const val SETTINGS = "settings.json"
        const val ACCOUNTS_META = "accounts_meta.json"
        const val FAVORITE_ALBUMS = "favorite_albums.json"
        const val USER_LISTS = "user_lists.json"
        const val LIBRARY = "library_cache.json"
        const val LISTENING_STATS = "listening_stats.json"
        val json = Json {
            ignoreUnknownKeys = true
            encodeDefaults = true
        }
        val trackListSerializer = ListSerializer(LocalTrack.serializer())
        val lock = Any()
    }
}
