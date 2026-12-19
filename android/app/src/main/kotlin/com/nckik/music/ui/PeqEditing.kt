package com.nckik.music.ui

import com.nckik.music.core.Peq
import com.nckik.music.core.PeqConfig
import com.nckik.music.core.PeqPreset
import java.util.UUID

internal fun PeqConfig.bindPreset(device: String, id: String?): PeqConfig {
    // 使用核心库的设备名规范，确保绑定和解绑使用同一个键。
    val key = Peq.normalizePeqConfig(PeqConfig(devicePresets = mapOf(device to "flat")))
        .devicePresets.keys.firstOrNull() ?: return this
    return copy(devicePresets = if (id == null) devicePresets - key else devicePresets + (key to id))
}

internal fun PeqConfig.selectPreset(id: String, device: String): PeqConfig =
    if (Peq.resolveEffectivePeq(this, device).fromDeviceMemory) bindPreset(device, id)
    else copy(activePresetId = id)

internal fun PeqConfig.addPreset(preset: PeqPreset, device: String): PeqConfig {
    if (presets.size >= 24) return this
    val id = preset.id.takeUnless { it.isBlank() || it in Peq.BUILTIN_PRESETS || presets.any { p -> p.id == it } }
        ?: UUID.randomUUID().toString()
    val base = Peq.normalizePeqPreset(preset.copy(id = id))
    val names = presets.map { it.name }.toSet()
    val name = generateSequence(2) { it + 1 }.map { "${base.name.take(54)} ($it)" }
        .let { alternatives -> if (base.name in names) alternatives.first { it !in names } else base.name }
    val added = base.copy(name = name)
    return copy(presets = presets + added).selectPreset(id, device)
}

internal fun PeqConfig.editPreset(preset: PeqPreset, device: String): PeqConfig =
    if (preset.id in Peq.BUILTIN_PRESETS) {
        addPreset(preset.copy(name = "${preset.name}（自定义）"), device)
    } else {
        copy(presets = presets.map { if (it.id == preset.id) preset else it })
    }
