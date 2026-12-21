package com.nckik.music.audio

import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.roundToInt

enum class UacVersion { UAC1, UAC2 }

data class UacOutputTerminal(
    val terminalId: Int,
    val terminalType: Int,
    val sourceId: Int,
    val controlInterfaceNumber: Int,
)

data class UacFeatureUnit(
    val unitId: Int,
    val hasVolumeControl: Boolean,
    val hasMuteControl: Boolean,
    val sourceId: Int,
    val controlInterfaceNumber: Int,
    val writableVolumeChannels: List<Int>,
    val writableMuteChannels: List<Int> = emptyList(),
)

data class UacStreamingAltSetting(
    val version: UacVersion,
    val interfaceNumber: Int,
    val altSetting: Int,
    val controlInterfaceNumber: Int,
    val channels: Int,
    val subframeSize: Int,
    val bitResolution: Int,
    val sampleRates: List<Int>,
    val continuousSampleRateRange: IntRange?,
    val endpointAddress: Int,
    val maxPacketSize: Int,
    val interval: Int,
    val terminalLink: Int,
    val clockId: Int?,
) {
    fun supportsRate(rate: Int): Boolean = rate > 0 && (
        rate in sampleRates || continuousSampleRateRange?.contains(rate) == true ||
            (version == UacVersion.UAC2 && clockId != null)
        )
}

data class ParsedUacDevice(
    val version: UacVersion,
    val controlInterfaceNumber: Int,
    val featureUnits: List<UacFeatureUnit>,
    val clockIds: List<Int>,
    val streamingAltSettings: List<UacStreamingAltSetting>,
    val outputTerminals: List<UacOutputTerminal> = emptyList(),
) {
    val clockId: Int? get() = clockIds.firstOrNull()
}

object UsbUacDescriptorParser {
    private class Stream(
        val version: UacVersion,
        val number: Int,
        val alt: Int,
        val control: Int,
    ) {
        var pcm = false
        var terminal = 0
        var channels = 0
        var bytes = 0
        var bits = 0
        var rates = emptyList<Int>()
        var range: IntRange? = null
        var address = 0
        var packet = 0
        var interval = 0

        fun finish(clock: Int?): UacStreamingAltSetting? {
            if (!pcm || channels == 0 || bytes !in 2..4 || bits !in listOf(16, 24, 32) ||
                bits > bytes * 8 || address == 0 || packet < bytes * channels || interval !in 1..16
            ) return null
            if (version == UacVersion.UAC1 && rates.isEmpty() && range == null) return null
            return UacStreamingAltSetting(
                version, number, alt, control, channels, bytes, bits, rates, range,
                address, packet, interval, terminal, clock,
            )
        }
    }

    fun parse(raw: ByteArray): ParsedUacDevice {
        val units = mutableListOf<UacFeatureUnit>()
        val outputs = mutableListOf<UacOutputTerminal>()
        val clocks = mutableMapOf<Int, MutableList<Int>>()
        val terminalClocks = mutableMapOf<Pair<Int, Int>, Int>()
        val streams = mutableListOf<Stream>()
        var control = -1
        var firstControl = -1
        var version = UacVersion.UAC1
        var inControl = false
        var stream: Stream? = null
        var offset = 0
        while (offset + 2 <= raw.size) {
            fun u8(i: Int) = raw[offset + i].toInt() and 0xff
            fun u16(i: Int) = u8(i) or (u8(i + 1) shl 8)
            fun rate(i: Int) = u16(i) or (u8(i + 2) shl 16)
            val length = u8(0)
            if (length < 2 || length > raw.size - offset) break
            val s = stream
            when (u8(1)) {
                0x02 -> {
                    // 不把其他配置的接口号与当前配置混用。
                    if (firstControl >= 0 || streams.isNotEmpty()) break
                    stream = null
                    inControl = false
                }
                0x04 -> {
                    stream = null
                    inControl = false
                    if (length >= 9 && u8(5) == 1 && (u8(7) == 0 || u8(7) == 0x20)) {
                        val protocol = if (u8(7) == 0x20) UacVersion.UAC2 else UacVersion.UAC1
                        if (u8(6) == 1) {
                            inControl = true
                            control = u8(2)
                            if (firstControl < 0) firstControl = control
                            version = protocol
                        } else if (u8(6) == 2 && u8(3) > 0) {
                            stream = Stream(protocol, u8(2), u8(3), control).also { streams.add(it) }
                        }
                    }
                }
                0x24 -> if (length >= 3) {
                    val subtype = u8(2)
                    if (inControl) {
                        val v2 = version == UacVersion.UAC2
                        when {
                            v2 && subtype == 0x0a && length >= 8 && u8(3) != 0 ->
                                clocks.getOrPut(control) { mutableListOf() }.add(u8(3))
                            v2 && subtype == 2 && length >= 8 ->
                                terminalClocks[control to u8(3)] = u8(7)
                            subtype == 3 && length >= (if (v2) 12 else 9) && u8(3) != 0 ->
                                outputs.add(UacOutputTerminal(u8(3), u16(4), u8(7), control))
                            subtype == 6 && length >= 8 && u8(3) != 0 -> {
                                val start = if (v2) 5 else 6
                                val step = if (v2) 4 else u8(5)
                                val size = length - start - 1 // 末字节是 iFeature
                                if (step > 0 && size >= step && size % step == 0) {
                                    val writable = mutableListOf<Int>()
                                    val writableMute = mutableListOf<Int>()
                                    var mute = false
                                    var volume = false
                                    repeat(size / step) { channel ->
                                        val flags = u8(start + channel * step)
                                        // UAC2 每项占两位，01 只读，11 可写。
                                        mute = mute || flags and 1 != 0
                                        volume = volume || flags and (if (v2) 4 else 2) != 0
                                        if (if (v2) flags and 3 == 3 else flags and 1 != 0) {
                                            writableMute.add(channel)
                                        }
                                        if (if (v2) flags and 12 == 12 else flags and 2 != 0) {
                                            writable.add(channel)
                                        }
                                    }
                                    units.add(UacFeatureUnit(u8(3), volume, mute, u8(4), control, writable, writableMute))
                                }
                            }
                        }
                    } else if (s != null) {
                        val v2 = s.version == UacVersion.UAC2
                        when {
                            subtype == 1 && v2 && length >= 16 -> {
                                s.terminal = u8(3)
                                s.pcm = u8(5) == 1 && u8(6) and 1 != 0
                                s.channels = u8(10)
                            }
                            subtype == 1 && !v2 && length >= 7 -> {
                                s.terminal = u8(3)
                                s.pcm = u16(5) == 1
                            }
                            subtype == 2 && v2 && length >= 6 && u8(3) == 1 -> {
                                s.bytes = u8(4)
                                s.bits = u8(5)
                            }
                            subtype == 2 && !v2 && length >= 8 && u8(3) == 1 -> {
                                s.channels = u8(4)
                                s.bytes = u8(5)
                                s.bits = u8(6)
                                val count = u8(7)
                                if (count == 0 && length >= 14) {
                                    val low = rate(8)
                                    val high = rate(11)
                                    if (low in 1..high) s.range = low..high
                                } else if (count > 0 && length >= 8 + 3 * count) {
                                    s.rates = List(count) { rate(8 + 3 * it) }.filter { it > 0 }.distinct()
                                }
                            }
                        }
                    }
                }
                0x05 -> if (s != null && length >= 7 && u8(2) in 1..15 &&
                    u8(3) and 3 == 1 && u8(3) and 0x30 != 0x10
                ) {
                    val size = u16(4)
                    val transactions = 1 + ((size shr 11) and 3)
                    if (transactions <= 3 && size and 0x7ff in 1..1024) {
                        s.address = u8(2)
                        s.packet = (size and 0x7ff) * transactions
                        s.interval = u8(6)
                    }
                }
            }
            offset += length
        }
        val settings = streams.mapNotNull { s ->
            val ids = clocks[s.control].orEmpty()
            val linked = terminalClocks[s.control to s.terminal]
            val clock = if (linked == null) ids.singleOrNull() else linked.takeIf { it in ids }
            s.finish(clock)
        }
        return ParsedUacDevice(
            settings.firstOrNull()?.version ?: version, firstControl, units.toList(),
            clocks.values.flatten(), settings, outputs.toList(),
        )
    }
}

fun findPlaybackFeatureUnit(parsed: ParsedUacDevice, alt: UacStreamingAltSetting): UacFeatureUnit? {
    val sameIface = parsed.featureUnits.filter {
        it.controlInterfaceNumber == alt.controlInterfaceNumber &&
            (it.writableVolumeChannels.isNotEmpty() || it.writableMuteChannels.isNotEmpty())
    }
    sameIface.firstOrNull { it.sourceId == alt.terminalLink && it.writableVolumeChannels.isNotEmpty() }?.let { return it }
    val playbackUnitIds = parsed.outputTerminals
        .filter { it.controlInterfaceNumber == alt.controlInterfaceNumber && it.terminalType in 0x0300..0x03ff }
        .map { it.sourceId }
        .toSet()
    sameIface.firstOrNull { it.unitId in playbackUnitIds && it.writableVolumeChannels.isNotEmpty() }?.let { return it }
    sameIface.firstOrNull { it.writableVolumeChannels.isNotEmpty() }?.let { return it }
    return sameIface.firstOrNull { it.sourceId == alt.terminalLink || it.unitId in playbackUnitIds }
}

internal fun parseUac2VolumeRange(data: ByteArray, length: Int = data.size): Triple<Int, Int, Int>? {
    if (length < 8 || length > data.size) return null
    val subRanges = (data[0].toInt() and 0xff) or ((data[1].toInt() and 0xff) shl 8)
    if (subRanges <= 0 || length < 2 + subRanges * 6) return null
    fun s16(pos: Int): Int = ((data[pos].toInt() and 0xff) or (data[pos + 1].toInt() shl 8))
    var overallMin = Int.MAX_VALUE
    var overallMax = Int.MIN_VALUE
    var bestRes = 0
    for (i in 0 until subRanges) {
        val base = 2 + i * 6
        val lo = s16(base)
        val hi = s16(base + 2)
        val r = s16(base + 4)
        if (hi < lo) continue
        if (lo < overallMin) overallMin = lo
        if (hi > overallMax) overallMax = hi
        if (r > 0 && (bestRes == 0 || r < bestRes)) bestRes = r
    }
    if (overallMax <= overallMin) return null
    return Triple(overallMin, overallMax, if (bestRes > 0) bestRes else 1)
}

fun selectBestUacAltSetting(
    device: ParsedUacDevice,
    targetSampleRate: Int,
    targetBitDepth: Int,
    targetChannels: Int,
): UacStreamingAltSetting? {
    if (targetBitDepth <= 0 || targetChannels <= 0) return null
    return device.streamingAltSettings.asSequence()
        .filter { it.supportsRate(targetSampleRate) }
        .maxWithOrNull(
            compareBy<UacStreamingAltSetting> { it.channels == targetChannels }
                .thenBy { -abs(it.channels - targetChannels) }
                .thenBy { it.bitResolution >= targetBitDepth }
                .thenBy { it.bitResolution }
                .thenBy { -it.subframeSize },
        )
}

private const val USB_VOLUME_CURVE_EXPONENT = 0.65
private const val USB_VOLUME_FLOOR_DB = -60.0

fun usbExclusivePercentToLinearGain(percent: Int, muted: Boolean = false): Double {
    if (muted || percent <= 0) return 0.0
    if (percent >= 100) return 1.0
    val db = USB_VOLUME_FLOOR_DB * (1.0 - (percent / 100.0).pow(USB_VOLUME_CURVE_EXPONENT))
    return 10.0.pow(db / 20.0)
}

internal fun uacEffectiveVolumeRange(min: Int, max: Int): Pair<Int, Int> {
    // 防止自带正增益（如 +6/+12 dB）的 USB DAC 在默认满格时过推炸耳。
    val effMax = if (min < 0 && max > 0) 0 else max
    val effMin = maxOf(min, effMax - 60 * 256)
    return effMin to effMax
}

fun uacVolumeRawToPercent(raw: Int, min: Int, max: Int): Int {
    if (max <= min) return 0
    val (effMin, effMax) = uacEffectiveVolumeRange(min, max)
    if (effMax <= effMin || raw <= effMin) return 0
    if (raw >= effMax) return 100
    val t = ((raw - effMin).toDouble() / (effMax - effMin)).coerceIn(0.0, 1.0)
    return (t.pow(1.0 / USB_VOLUME_CURVE_EXPONENT) * 100.0).roundToInt().coerceIn(0, 100)
}

fun percentToUacVolumeRaw(percent: Int, min: Int, max: Int, res: Int): Int {
    if (max <= min) return min
    val clamped = percent.coerceIn(0, 100)
    if (clamped == 0) return min
    val (effMin, effMax) = uacEffectiveVolumeRange(min, max)
    val step = res.coerceAtLeast(1)
    if (clamped >= 100) {
        val steps = ((effMax.toDouble() - min) / step).roundToInt()
        return (min + steps.toLong() * step).coerceIn(min.toLong(), effMax.toLong()).toInt()
    }
    val t = (clamped / 100.0).pow(USB_VOLUME_CURVE_EXPONENT)
    val target = effMin + (effMax - effMin).toDouble() * t
    val steps = ((target - min) / step).roundToInt()
    return (min + steps.toLong() * step).coerceIn(min.toLong(), effMax.toLong()).toInt()
}
