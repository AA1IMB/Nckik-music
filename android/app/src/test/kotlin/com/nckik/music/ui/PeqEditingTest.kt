package com.nckik.music.ui

import com.nckik.music.audio.dspSummary
import com.nckik.music.core.Peq
import com.nckik.music.core.PeqConfig
import com.nckik.music.core.PeqPreset
import org.junit.Assert.*
import org.junit.Test

class PeqEditingTest {
    @Test
    fun editingBoundBuiltinKeepsGlobalPresetAndOriginal() {
        val original = Peq.BUILTIN_PRESETS.getValue("vocal_clear")
        val config = PeqConfig(enabled = true).bindPreset(" USB · DAC ", original.id)
        val edited = config.editPreset(original.copy(preamp = -4.5), "usb · dac")
        val effective = Peq.resolveEffectivePeq(edited, "USB · DAC")
        assertEquals("flat", edited.activePresetId)
        assertEquals(edited.presets.single(), effective.preset)
        assertTrue(effective.fromDeviceMemory)
        assertEquals(-2.0, original.preamp, 0.0)
        assertEquals("PEQ · 人声明亮（自定义） (-4.5 dB)", effective.dspSummary())
        assertEquals("位完美直通已旁路 PEQ", Peq.resolveEffectivePeq(edited, "USB · DAC", true).dspSummary())
        assertEquals("flat", Peq.resolveEffectivePeq(edited.bindPreset("USB  · DAC", null), "usb · dac").resolvedPresetId)
    }

    @Test
    fun duplicateImportsAreSelectedWithoutOverwritingEarlierPresets() {
        val first = PeqPreset("test", "监听")
        val config = PeqConfig().addPreset(first, "").addPreset(first.copy(preamp = 2.0), "")
        assertEquals(first, config.presets.first())
        assertNotEquals(first.id, config.activePresetId)
        assertEquals(2.0, Peq.resolveEffectivePeq(config, "").preset.preamp, 0.0)
    }
}
