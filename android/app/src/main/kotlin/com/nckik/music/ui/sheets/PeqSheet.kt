package com.nckik.music.ui.sheets

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nckik.music.audio.AudioPathSnapshot
import com.nckik.music.audio.PlaybackService
import com.nckik.music.core.Peq
import com.nckik.music.core.PeqBand
import com.nckik.music.core.PeqConfig
import com.nckik.music.core.PeqPreset
import com.nckik.music.ui.*
import com.nckik.music.ui.components.*
import com.nckik.music.ui.theme.LocalNckikTheme
import java.util.Locale
import kotlin.math.*

@Composable
internal fun PeqSheet(
    config: PeqConfig,
    path: AudioPathSnapshot,
    onUpdate: (PeqConfig) -> Unit,
    onImport: () -> Unit,
    onExport: () -> Unit,
    onDismiss: () -> Unit,
) {
    var draft by remember(config) { mutableStateOf(config) }
    var compare by remember { mutableStateOf(false) }
    var dragging by remember { mutableStateOf(false) }
    val device = path.outputDeviceLabel
    val resolved = remember(draft, device, path.exclusiveActive, path.bitPerfect) {
        Peq.resolveEffectivePeq(draft, device, path.exclusiveActive, path.bitPerfect)
    }
    val preset = resolved.preset
    val builtin = preset.id in Peq.BUILTIN_PRESETS
    val full = draft.presets.size >= 24
    val tokens = LocalNckikTheme.current
    fun commit() {
        dragging = false
        onUpdate(draft)
    }
    fun change(next: PeqConfig) {
        draft = next
        commit()
    }
    fun edit(next: PeqPreset, preview: Boolean = false) {
        draft = draft.editPreset(next, device)
        if (preview) {
            dragging = true
            PlaybackService.updatePeqConfig(draft)
        } else commit()
    }
    val finishDrag by rememberUpdatedState { if (dragging) commit() }
    DisposableEffect(Unit) {
        onDispose {
            finishDrag()
            PlaybackService.setPeqTempBypass(false)
        }
    }

    UtilitySheet("PEQ / AutoEQ 调音", onDismiss) {
        GlassCard {
            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SwitchRow("启用 PEQ 参数均衡", draft.enabled) { change(draft.copy(enabled = it)) }
                SwitchRow("位完美 / USB 独占自动旁路", draft.bypassBitPerfect) {
                    change(draft.copy(bypassBitPerfect = it))
                }
                if (resolved.bypassed) {
                    GlassBadge("位完美直通已旁路 PEQ", tinted = true)
                }
                GlassOption("对比原声（临时旁路）", compare, Modifier.fillMaxWidth()) {
                    compare = !compare
                    PlaybackService.setPeqTempBypass(compare)
                }
            }
        }
        val editable = !builtin || !full
        if (!editable) Text("已达 24 个预设上限，请先删除一个自定义预设再编辑内置预设。")
        PeqResponseCurveCard(preset, editable) { edit(preset.copy(preamp = it)) }
        GlassSection("预设", preset.name) {
            if (resolved.fromDeviceMemory) GlassBadge("已按设备自动切换", tinted = true)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                (Peq.BUILTIN_PRESETS.values + draft.presets).forEach { item ->
                    val label = if (item.id in Peq.BUILTIN_PRESETS) item.name.substringBefore('（') else item.name
                    GlassOption(label, item.id == preset.id) { change(draft.selectPreset(item.id, device)) }
                }
            }
            GlassButton(onClick = onImport, enabled = !full, modifier = Modifier.fillMaxWidth()) {
                Text("导入 AutoEQ (.txt)")
            }
            GlassOutlinedButton(onClick = onExport) { Text("导出当前预设 (.txt)") }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                GlassTextButton(onClick = {
                    change(draft.addPreset(PeqPreset("", "自定义 ${draft.presets.size + 1}"), device))
                }, enabled = !full) { Text("新建自定义预设") }
                if (!builtin) GlassTextButton(onClick = {
                    change(Peq.normalizePeqConfig(draft.copy(presets = draft.presets - preset)))
                }) { Text("删除预设", color = MaterialTheme.colorScheme.error) }
            }
        }
        GlassSection("按输出设备记忆", "当前设备：${device.ifBlank { "未识别" }}") {
            val bound = resolved.fromDeviceMemory
            val canBind = bound || draft.devicePresets.size < 64
            GlassOutlinedButton(onClick = {
                change(draft.bindPreset(device, if (bound) null else preset.id))
            }, enabled = device.isNotBlank() && canBind) {
                Text(if (bound) "取消此设备绑定" else "记住此设备使用当前预设")
            }
            if (!canBind) Text("已记忆 64 台设备", color = tokens.ctl)
        }
        if (editable) {
            GlassSection("前级与频段微调", if (builtin) "调整后将自动保存为自定义副本" else preset.name) {
                PeqSlider("前级", preset.preamp, -24f..12f, "%+.1f dB", ::commit) {
                    edit(preset.copy(preamp = it), true)
                }
                preset.bands.forEachIndexed { index, band ->
                    GlassDivider()
                    fun replace(value: PeqBand, preview: Boolean = false) {
                        edit(preset.copy(bands = preset.bands.toMutableList().apply { set(index, value) }), preview)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("频段 ${index + 1}", Modifier.weight(1f))
                        GlassSwitch(band.enabled, { replace(band.copy(enabled = it)) },
                            Modifier.semantics { contentDescription = "启用频段 ${index + 1}" })
                        GlassOption(band.type, true) {
                            val type = when (band.type) { "PK" -> "LSQ"; "LSQ" -> "HSQ"; else -> "PK" }
                            replace(band.copy(type = type))
                        }
                        GlassTextButton(onClick = {
                            edit(preset.copy(bands = preset.bands.toMutableList().apply { removeAt(index) }))
                        }) { Text("删除") }
                    }
                    PeqSlider("频率", band.freq, 20f..20000f, "%.0f Hz", ::commit, logarithmic = true) {
                        replace(band.copy(freq = it), true)
                    }
                    PeqSlider("增益", band.gain, -24f..24f, "%+.1f dB", ::commit) {
                        replace(band.copy(gain = it), true)
                    }
                    PeqSlider("Q", band.q, .1f..20f, "%.2f", ::commit, logarithmic = true) {
                        replace(band.copy(q = it), true)
                    }
                }
                GlassOutlinedButton(onClick = {
                    edit(preset.copy(bands = preset.bands + PeqBand("PK", 1000.0, 0.0)))
                }, enabled = preset.bands.size < 20) {
                    Text("+ 添加频段  ·  ${preset.bands.size}/20")
                }
            }
        }
    }
}

@Composable
private fun PeqSlider(
    label: String, value: Double, range: ClosedFloatingPointRange<Float>, format: String,
    finish: () -> Unit, logarithmic: Boolean = false, change: (Double) -> Unit,
) {
    val readout = String.format(Locale.ROOT, format, value)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium)
        GlassSlider(
            if (logarithmic) log10(value).toFloat() else value.toFloat(),
            { position ->
                val scale = if (!logarithmic) 10.0 else if (range.start < 1) 100.0 else 1.0
                val raw = if (logarithmic) 10.0.pow(position.toDouble()) else position.toDouble()
                change(round(raw * scale) / scale)
            }, finish, if (logarithmic) log10(range.start)..log10(range.endInclusive) else range,
            Modifier.weight(1f).semantics { contentDescription = "$label $readout" },
        )
        Text(readout, Modifier.width(72.dp), color = LocalNckikTheme.current.acInk,
            style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"))
    }
}

@Composable
private fun PeqResponseCurveCard(preset: PeqPreset, editable: Boolean, onProtect: (Double) -> Unit) {
    val tokens = LocalNckikTheme.current
    val response = remember(preset) { Peq.sampleFrequencyResponse(preset, 48000.0) }
    val headroom = remember(preset) { Peq.computeHeadroomAnalysis(preset, 48000.0) }
    val markers = remember(preset) { preset.bands.filter { it.enabled }.map { it.freq } }
    val levels = remember(preset) { Peq.sampleFrequencyResponse(preset, 48000.0, markers) }
    val measurer = rememberTextMeasurer()
    GlassSection("频率响应", "${preset.name} · 48 kHz") {
        Canvas(Modifier.fillMaxWidth().height(148.dp)) {
            val ink = tokens.acInk
            val grid = tokens.fg.copy(alpha = .12f)
            val style = TextStyle(color = tokens.ctl, fontSize = 10.sp)
            val left = 36.dp.toPx()
            val right = size.width - 8.dp.toPx()
            val top = 10.dp.toPx()
            val bottom = size.height - 22.dp.toPx()
            val span = max(12.0, (response + levels).maxOf { abs(it) }).toFloat()
            fun x(hz: Double) = left + (right - left) * (log10(hz / 20) / 3).toFloat()
            fun y(db: Double) = (top + bottom) / 2 - (bottom - top) * db.toFloat() / (2 * span)
            for (hz in listOf(31, 125, 500, 2000, 8000, 16000)) {
                val px = x(hz.toDouble())
                drawLine(grid, Offset(px, top), Offset(px, bottom))
                val label = when { hz == 31 -> "31 Hz"; hz < 1000 -> "$hz"; else -> "${hz / 1000}k" }
                val text = measurer.measure(label, style)
                drawText(text, topLeft = Offset(px - text.size.width / 2f, bottom + 3.dp.toPx()))
            }
            for (db in listOf(12, 0, -12)) {
                val py = y(db.toDouble())
                drawLine(if (db == 0) tokens.ctl else grid, Offset(left, py), Offset(right, py))
                val text = measurer.measure(when (db) { 12 -> "+12"; 0 -> "0 dB"; else -> "−12" }, style)
                drawText(text, topLeft = Offset(0f, py - text.size.height / 2f))
            }
            val line = Path()
            response.forEachIndexed { index, db ->
                val px = x(Peq.DEFAULT_RESPONSE_FREQS[index])
                if (index == 0) line.moveTo(px, y(db)) else line.lineTo(px, y(db))
            }
            val area = Path().apply {
                addPath(line)
                lineTo(right, bottom)
                lineTo(left, bottom)
                close()
            }
            drawPath(area, Brush.verticalGradient(listOf(ink.copy(alpha = .28f), ink.copy(alpha = .02f))))
            drawPath(line, ink, style = Stroke(2.dp.toPx()))
            markers.forEachIndexed { i, freq ->
                val point = Offset(x(freq), y(levels[i]))
                drawCircle(ink, 4.dp.toPx(), point)
                drawCircle(tokens.glassCardStrong, 2.dp.toPx(), point)
            }
        }
        if (headroom.hasClippingRisk) {
            Text(String.format(Locale.ROOT, "存在削波风险（+%.1f dB），建议前级 %.1f dB",
                headroom.clippingRiskDb, headroom.recommendedPreampDb),
                color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            GlassButton(onClick = { onProtect(headroom.recommendedPreampDb) }, enabled = editable) {
                Text("自动防削波")
            }
        }
    }
}
