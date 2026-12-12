package com.nckik.music.data

import com.nckik.music.core.PlaylistCodec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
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
}
