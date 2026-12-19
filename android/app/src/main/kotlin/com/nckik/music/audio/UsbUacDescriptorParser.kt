package com.nckik.music.audio

import kotlin.math.abs
import kotlin.math.roundToInt

enum class UacVersion { UAC1, UAC2 }

data class UacFeatureUnit(
    val unitId: Int,
    val hasVolumeControl: Boolean,
    val hasMuteControl: Boolean,
    val sourceId: Int,
    val controlInterfaceNumber: Int,
    val writableVolumeChannels: List<Int>,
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
                            subtype == 6 && length >= 8 && u8(3) != 0 -> {
                                val start = if (v2) 5 else 6
                                val step = if (v2) 4 else u8(5)
                                val size = length - start - 1 // 末字节是 iFeature
                                if (step > 0 && size >= step && size % step == 0) {
                                    val writable = mutableListOf<Int>()
                                    var mute = false
                                    var volume = false
                                    repeat(size / step) { channel ->
                                        val flags = u8(start + channel * step)
                                        // UAC2 每项占两位，01 只读，11 可写。
                                        mute = mute || flags and 1 != 0
                                        volume = volume || flags and (if (v2) 4 else 2) != 0
                                        if (if (v2) flags and 12 == 12 else flags and 2 != 0) {
                                            writable.add(channel)
                                        }
                                    }
                                    units.add(UacFeatureUnit(u8(3), volume, mute, u8(4), control, writable))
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
            settings.firstOrNull()?.version ?: version, firstControl, units.toList(), clocks.values.flatten(), settings,
        )
    }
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

fun uacVolumeRawToPercent(raw: Int, min: Int, max: Int): Int {
    if (max <= min) return 0
    return ((raw.coerceIn(min, max) - min.toDouble()) * 100 / (max.toDouble() - min)).roundToInt()
}

fun percentToUacVolumeRaw(percent: Int, min: Int, max: Int, res: Int): Int {
    if (max <= min) return min
    val step = res.coerceAtLeast(1)
    val steps = ((max.toDouble() - min) * percent.coerceIn(0, 100) / 100 / step).roundToInt()
    return (min + steps.toLong() * step).coerceIn(min.toLong(), max.toLong()).toInt()
}
