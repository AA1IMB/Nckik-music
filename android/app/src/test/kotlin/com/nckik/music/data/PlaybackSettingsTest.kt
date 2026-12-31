package com.nckik.music.data

import com.nckik.music.audio.UsbExclusiveMode
import com.nckik.music.storage.CustomBackdropConfig
import com.nckik.music.storage.StreamCacheLimit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PlaybackSettingsTest {
    @Test fun singleUsbSwitchPreservesPreviousOnOffState() {
        for (id in listOf("auto", "bit_perfect", "user_space")) {
            val settings = AppSettingsState(usbExclusiveMode = id).normalizedSettings()
            assertEquals("auto", settings.usbExclusiveMode)
            assertEquals(UsbExclusiveMode.Auto, settings.usbExclusive)
            assertEquals(UsbExclusiveMode.Off, settings.copy(usbExclusiveMode = "off").usbExclusive)
        }
        assertEquals(UsbExclusiveMode.Off, AppSettingsState().usbExclusive)
    }

    @get:Rule val directory = TemporaryFolder()

    @Test
    fun normalizeUnknownValuesAndClampBackdrop() {
        val settings = AppSettingsState(
            usbExclusiveMode = "unknown", streamCacheLimitMb = 999,
            customBackdrop = CustomBackdropConfig(blurDp = 80f, dimAlpha = -1f),
        ).normalizedSettings()
        assertEquals(UsbExclusiveMode.Off.id, settings.usbExclusiveMode)
        assertEquals(StreamCacheLimit.Mb512.mb, settings.streamCacheLimitMb)
        assertEquals(24f, settings.customBackdrop.blurDp)
        assertEquals(.25f, settings.customBackdrop.dimAlpha)
    }

    @Test
    fun localBackdropNeverLeavesDevice() {
        val store = AppPreferencesStore(directory.root)
        val config = CustomBackdropConfig("custom_backdrop_123.jpg", "private.png", 123)
        val settings = AppSettingsState(usbExclusiveMode = "auto", streamCacheLimitMb = 0, customBackdrop = config)
        store.saveSettings(settings)
        assertEquals(settings, store.loadSettings())
        val backup = store.exportBackupJson(emptyList())
        val theme = store.exportThemeJson()
        for (text in listOf(backup, theme)) {
            assertFalse(text.contains("customBackdrop"))
            assertFalse(text.contains(config.fileName))
            assertFalse(text.contains(config.displayName))
        }
        store.importBackupJson(backup, emptyList())
        store.importThemeJson(theme)
        assertEquals(config, store.loadSettings().customBackdrop)
    }
}
