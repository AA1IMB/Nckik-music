package com.nckik.music.audio

import org.junit.Assert.*
import org.junit.Test
import com.nckik.music.core.PeqConfig
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.AppSettingsState
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class DeviceProfilesPlaybackTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun switchAndRestore() {
        val dac = DeviceScene("dac", "usb")
        val s = AppSettingsState(replayGain = "album", usbExclusiveMode = "auto")
        val remembered = dac.remember(s, .78, "vocal_clear")
        val (restored, volume) = dac.restore(remembered.copy(replayGain = "off", usbExclusiveMode = "off"), .2)
        assertEquals(.78, volume, 0.0)
        assertEquals("album", restored.replayGain)
        assertEquals("auto", restored.usbExclusiveMode)
        assertEquals("vocal_clear", restored.peq.activePresetId)
        for (kind in listOf("bluetooth", "wired", "usb")) {
            val fresh = DeviceScene("new", kind)
            assertEquals(.45, fresh.restore(remembered, .92).second, 0.0)
            assertEquals(.12, fresh.restore(remembered, .12).second, 0.0)
        }
        assertEquals(.9, DeviceScene("外放", "speaker").restore(s, .9).second, 0.0)
    }

    @Test fun migrateAndRoundTrip() {
        val store = AppPreferencesStore(folder.root)
        val settings = AppSettingsState(peq = PeqConfig(devicePresets = mapOf(" DAC " to "vocal_clear")),
            rgTargetLufs = -14, crossfadeSec = 5, fadeOnPause = false, crossfadeSameAlbumGapless = false,
            deviceProfilesEnabled = false, deviceSafeVolumeCap = false, deviceSafeVolumeMax = .33)
        store.saveSettings(settings)
        val before = store.loadSettings()
        assertTrue("dac" in before.deviceProfiles)
        val backup = store.exportBackupJson(emptyList())
        store.saveSettings(AppSettingsState())
        store.importBackupJson(backup, emptyList())
        val after = store.loadSettings()
        assertEquals(before.deviceProfiles, after.deviceProfiles)
        assertEquals(-14, after.rgTargetLufs)
        assertEquals(5, after.crossfadeSec)
        assertFalse(after.fadeOnPause || after.crossfadeSameAlbumGapless || after.deviceProfilesEnabled || after.deviceSafeVolumeCap)
        assertEquals(.33, after.deviceSafeVolumeMax, .00001)
    }
}
