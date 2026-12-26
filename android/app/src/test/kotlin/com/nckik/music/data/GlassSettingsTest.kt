package com.nckik.music.data

import com.nckik.music.core.PlaylistCodec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class GlassSettingsTest {
    @get:Rule val directory = TemporaryFolder()

    @Test
    fun oldSettingsDefaultToFrostedAndNewSettingsRoundTrip() {
        val old = Json.decodeFromString(AppSettingsState.serializer(), """{"themeMode":"light"}""")
        assertEquals("frosted", old.glassStyle)
        assertEquals("light", old.themeMode)
        val liquid = old.copy(glassStyle = "liquid")
        val encoded = Json.encodeToString(AppSettingsState.serializer(), liquid)
        assertEquals(liquid, Json.decodeFromString(AppSettingsState.serializer(), encoded))
    }

    @Test
    fun androidBackupRestoresMaterialAndDesktopBackupPreservesIt() {
        val store = AppPreferencesStore(directory.root)
        val desktop = PlaylistCodec.createBackup("1.0", 10).toString()
        for (style in listOf("liquid", "frosted")) {
            store.saveSettings(AppSettingsState(glassStyle = style))
            val backup = store.exportBackupJson(emptyList())
            val settings = Json.parseToJsonElement(backup).jsonObject.getValue("settings").jsonObject
            assertEquals(JsonPrimitive(style), settings["glassStyle"])
            store.saveSettings(AppSettingsState(glassStyle = if (style == "liquid") "frosted" else "liquid"))
            store.importBackupJson("\uFEFF$backup", emptyList())
            assertEquals(style, store.loadSettings().glassStyle)
            store.importBackupJson(desktop, emptyList())
            assertEquals(style, store.loadSettings().glassStyle)
        }
    }

    @Test
    fun hiresQualityAndLyricBindingsRoundTripAcrossBackup() {
        val store = AppPreferencesStore(directory.root)
        val localTrack = LocalTrack(
            id = "content://media/external/audio/media/42",
            uri = "content://media/external/audio/media/42",
            title = "晴天",
            artist = "周杰伦",
            album = "叶惠美",
            durationSec = 269.0,
        )
        store.saveSettings(AppSettingsState(streamQuality = "hires", glassStyle = "liquid"))
        val rawBindings = buildJsonObject {
            put(localTrack.id, buildJsonObject {
                put("key", "ne:186016")
                put("saveTr", true)
                put("title", "晴天")
                put("artist", "周杰伦")
                put("sourceLabel", "网易云")
                put("updatedAt", 1700000000000L)
            })
            put("bil:BV1xx411c7mD:1001", buildJsonObject {
                put("disabled", true)
                put("updatedAt", 1700000000100L)
            })
        }
        val backup = store.exportBackupJson(listOf(localTrack), lyricBindings = rawBindings)
        val parsed = Json.parseToJsonElement(backup).jsonObject
        val settings = parsed.getValue("settings").jsonObject
        assertEquals(JsonPrimitive("hires"), settings["quality"])
        // 本地曲目导出后应转换为跨端可移植键，不泄露本机 content:// URI。
        val exportedBindings = settings.getValue("lyricBindings").jsonObject
        assertNull(exportedBindings[localTrack.id])
        assertEquals(2, exportedBindings.size)

        store.saveSettings(AppSettingsState(streamQuality = "standard", glassStyle = "frosted"))
        var importedBindings: JsonObject? = null
        store.importBackupJson(backup, listOf(localTrack)) { importedBindings = it }
        assertEquals("hires", store.loadSettings().streamQuality)
        assertEquals("liquid", store.loadSettings().glassStyle)
        val rebound = checkNotNull(importedBindings)
        assertEquals(JsonPrimitive("ne:186016"), rebound[localTrack.id]?.jsonObject?.get("key"))
        assertEquals(JsonPrimitive(true), rebound["bil:BV1xx411c7mD:1001"]?.jsonObject?.get("disabled"))
    }

    @Test
    fun themeExportAndImportPreserveGlassStyle() {
        val store = AppPreferencesStore(directory.root)
        store.saveSettings(AppSettingsState(glassStyle = "liquid"))
        val liquidJson = store.exportThemeJson()
        assertEquals(JsonPrimitive("liquid"), Json.parseToJsonElement(liquidJson).jsonObject["glassStyle"])

        store.saveSettings(AppSettingsState(glassStyle = "frosted"))
        store.importThemeJson(liquidJson)
        assertEquals("liquid", store.loadSettings().glassStyle)

        // 不带 glassStyle 的旧主题文件导入时保留当前玻璃材质。
        val legacyThemeJson = store.apply { saveSettings(AppSettingsState(glassStyle = "frosted")) }.exportThemeJson()
        assertNull(Json.parseToJsonElement(legacyThemeJson).jsonObject["glassStyle"])
        store.saveSettings(AppSettingsState(glassStyle = "liquid"))
        store.importThemeJson(legacyThemeJson)
        assertEquals("liquid", store.loadSettings().glassStyle)
    }

    @Test
    fun renameCustomPlaylistUpdatesTitleOnly() {
        val store = AppPreferencesStore(directory.root)
        val created = store.createCustomPlaylist("原歌单")
        val id = ((created["playlists"] as JsonArray).first().jsonObject["id"] as JsonPrimitive).content
        val renamed = store.renameCustomPlaylist(id, "  精选夜听  ")
        val name = ((renamed["playlists"] as JsonArray).first().jsonObject["name"] as JsonPrimitive).content
        assertEquals("精选夜听", name)
    }

    @Test
    fun backupImportPrefersNewerTimestampAcrossBilAndUnifiedBindings() {
        val store = AppPreferencesStore(directory.root)
        val bilKey = "bil:BV1xx411c7mD:1001"
        val backup = PlaylistCodec.createBackup(
            appVersion = "1.7.5",
            exportedAt = 5000L,
            settings = buildJsonObject {
                put("bilLyricBindings", buildJsonObject {
                    put(bilKey, buildJsonObject {
                        put("disabled", true)
                        put("updatedAt", 900L)
                    })
                })
                put("lyricBindings", buildJsonObject {
                    put(bilKey, buildJsonObject {
                        put("key", "ne:12345")
                        put("saveTr", true)
                        put("updatedAt", 500L)
                    })
                })
            },
        ).toString()
        var imported: JsonObject? = null
        store.importBackupJson(backup, emptyList()) { imported = it }
        // bilLyricBindings 中的清除记录（900）较新，不应被较旧的 lyricBindings（500）覆盖。
        assertEquals(JsonPrimitive(true), imported?.get(bilKey)?.jsonObject?.get("disabled"))
    }

    @Test
    fun regionPresetsPreserveCustomChoices() {
        val store = AppPreferencesStore(directory.root)
        assertEquals("dock", store.loadSettings().glassScope)
        val old = Json.decodeFromString(AppSettingsState.serializer(), """{"glassStyle":"liquid"}""")
        assertEquals(true, old.liquidIn("settings"))
        val custom = old.copy(glassScope = "custom", glassAreas = setOf("queue", "popup"), glassQuality = "high")
        store.saveSettings(custom.copy(glassScope = "dock"))
        val saved = store.loadSettings()
        assertEquals(true, saved.liquidIn("dock"))
        assertEquals(false, saved.liquidIn("queue"))
        assertEquals(custom, saved.copy(glassScope = "custom"))
        assertEquals(false, custom.liquidIn("settings"))
        assertEquals(true, custom.liquidIn("popup"))
    }
}
