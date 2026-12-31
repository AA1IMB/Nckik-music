package com.nckik.music.audio

import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.AppSettingsState
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class UsbOutputReleaseTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun releaseEvenWhenPlaybackIsIdleOrEnded() {
        fun commands(prepared: Boolean, off: Boolean) = buildList {
            switchUsbOutput(prepared, off, { add("stop") }, { add("release") }, { add("prepare") })
        }
        assertEquals(listOf("release"), commands(false, true))
        assertEquals(listOf("stop", "release", "prepare"), commands(true, true))
        assertEquals(listOf("stop", "prepare"), commands(true, false))
        assertTrue(commands(false, false).isEmpty())
    }

    @Test fun releaseInterfacesBeforeCheckingSystemDriver() {
        val events = mutableListOf<String>()
        returnUsbToSystem(
            { events.add("stop") }, { events.add("idle") }, { events.add("restore") },
            { events.add("stream") }, { events.add("control") },
            { events.add("driver") }, { events.add("close") },
        )
        assertEquals(listOf("stop", "idle", "restore", "stream", "control", "driver", "close"), events)
    }

    @Test fun failuresCannotSkipClosingConnectionOrCauseUnboundedRetries() {
        var stream = 0
        var control = 0
        var closed = 0
        returnUsbToSystem(
            { error("传输已断开") }, { error("无法切回空闲") }, { error("无音量控制") },
            { ++stream > 1 }, { ++control; error("接口已移除") },
            { error("系统不允许查询") }, { closed++ },
        )
        assertEquals(2, stream)
        assertEquals(2, control)
        assertEquals(1, closed)
    }

    @Test fun restoreExactInitialChannelValuesAndMuteOnce() {
        val snapshot = UsbControlSnapshot()
        val source = byteArrayOf(3, -7)
        snapshot.remember(4, 0x201, source)
        source.fill(0)
        snapshot.remember(4, 0x201, source)
        snapshot.remember(4, 0x202, byteArrayOf(9, -8))
        snapshot.remember(4, 0x100, byteArrayOf(0))
        val writes = mutableListOf<Triple<Int, Int, List<Byte>>>()
        repeat(2) {
            snapshot.restore { index, selector, data ->
                writes.add(Triple(index, selector, data.toList()))
                if (selector == 0x201) error("左声道写入失败")
            }
        }
        assertEquals(3, writes.size)
        assertEquals(Triple(4, 0x201, listOf<Byte>(3, -7)), writes[0])
        assertEquals(Triple(4, 0x202, listOf<Byte>(9, -8)), writes[1])
        assertEquals(Triple(4, 0x100, listOf<Byte>(0)), writes[2])
    }

    @Test fun manualOffSurvivesReenumerationOldDeviceSettingsAndRestart() {
        val store = AppPreferencesStore(folder.root)
        val dac = DeviceScene("dac", "usb")
        val remembered = dac.remember(AppSettingsState().withUsbExclusive(true), .28)
        store.saveSettings(remembered.withUsbExclusive(false))
        store.saveDeviceSettings(remembered) { true }
        val reloaded = store.loadSettings()
        val (restored, volume) = dac.restore(reloaded, .15)
        assertEquals(.28, volume, .00001)
        assertEquals(UsbExclusiveMode.Off, restored.usbExclusive)
        assertEquals("off", restored.usbExclusiveMode)
        assertEquals(UsbExclusiveMode.Auto, restored.withUsbExclusive(true).usbExclusive)
    }
}
