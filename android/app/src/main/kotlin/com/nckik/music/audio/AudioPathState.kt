package com.nckik.music.audio

import com.nckik.music.core.EffectivePeq
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import kotlinx.serialization.Serializable

@Serializable
enum class UsbExclusiveMode(val id: String, val label: String) {
    Off("off", "关闭"),
    Auto("auto", "自动（系统优先）"),
    BitPerfect("bit_perfect", "Android 14+ 位完美"),
    UserSpace("user_space", "NDK 用户态独占");

    companion object {
        fun fromId(raw: String?): UsbExclusiveMode = entries.firstOrNull { it.id == raw } ?: Off
    }
}

// 系统 USB 输出预留一秒，目标容量上限为 2 MiB，并始终保留系统要求的最小值。
internal fun usbOutputBufferBytes(standard: Int, sampleRate: Int, frameBytes: Int): Int {
    if (sampleRate <= 0 || frameBytes <= 0) return standard
    val frames = minOf(sampleRate, 2 * 1024 * 1024 / frameBytes)
    return maxOf(standard, frames * frameBytes)
}

@Serializable
enum class OutputEngineKind(val label: String) {
    SystemMix("系统混音"),
    LowLatency("低延迟 AAudio"),
    AndroidBitPerfect("Android 14+ 位完美 USB"),
    UsbUserSpace("NDK 用户态 USB 独占"),
}

@Serializable
data class UsbDacInfo(
    val displayName: String,
    val vendorId: Int = 0,
    val productId: Int = 0,
    val audioDeviceId: Int? = null,
    val usbDeviceName: String? = null,
    val supportsOfficialBitPerfect: Boolean = false,
    val supportsUserSpaceUac: Boolean = false,
    val hasUsbPermission: Boolean = false,
    val supportedSampleRates: List<Int> = emptyList(),
    val hasHardwareVolume: Boolean = false,
    val hardwareVolumePercent: Int? = null,
)

// 同一次连接只询问一次。用户拒绝后，重新插入设备或重新打开开关才再次询问。
internal class UsbPermissionPrompt {
    private var requested: String? = null

    fun reset() { requested = null }

    fun take(dac: UsbDacInfo?, needsFallback: Boolean): String? {
        val name = dac?.usbDeviceName ?: return null
        if (name == requested || dac.hasUsbPermission || !dac.supportsUserSpaceUac) return null
        if (dac.supportsOfficialBitPerfect && !needsFallback) return null
        requested = name
        return name
    }
}

@Serializable
data class AudioPathSnapshot(
    val sourceCodec: String = "",
    val sourceSampleRateHz: Int = 0,
    val sourceBitDepth: Int = 0,
    val sourceChannels: Int = 0,
    val sourceQualityLabel: String = "",
    val isOnline: Boolean = false,
    val replayGainMode: String = "off",
    val replayGainDb: Double? = null,
    val replayGainBypassed: Boolean = false,
    val fadeLabel: String = "",
    val dspLabel: String = "直通",
    val engineKind: OutputEngineKind = OutputEngineKind.SystemMix,
    val exclusiveActive: Boolean = false,
    val bitPerfect: Boolean = false,
    val outputSampleRateHz: Int = 0,
    val outputBitDepth: Int = 0,
    val outputChannels: Int = 0,
    val outputDeviceLabel: String = "",
    val dacHardwareVolumePercent: Int? = null,
    val statusNote: String = "",
    val needsUsbFallback: Boolean = false,
) {
    fun sourceSummary(): String = summary(
        sourceCodec, sourceSampleRateHz, sourceBitDepth, sourceChannels, sourceQualityLabel,
    )

    fun outputSummary(): String = summary(
        engineKind.label, outputSampleRateHz, outputBitDepth, outputChannels, outputDeviceLabel,
    )

    fun isHiRes(): Boolean = sourceSampleRateHz > 48_000 || sourceBitDepth > 16

    private fun summary(name: String, rate: Int, depth: Int, channels: Int, label: String) =
        listOf(
            name, formatSampleRateHz(rate),
            if (depth > 0) "$depth bit" else "",
            if (channels > 0) "$channels 声道" else "",
            label,
        ).filter(String::isNotBlank).joinToString(" · ")
}

internal fun EffectivePeq.dspSummary(): String = when {
    bypassed -> "位完美直通已旁路 PEQ"
    active -> "PEQ · ${preset.name} (${String.format(java.util.Locale.ROOT, "%+.1f", preset.preamp)} dB)"
    else -> ""
}

fun formatSampleRateHz(hz: Int): String {
    if (hz <= 0) return ""
    val fraction = (hz % 1000).toString().padStart(3, '0').trimEnd('0')
    return (hz / 1000).toString() + (if (fraction.isEmpty()) "" else ".$fraction") + " kHz"
}

// Media3 1.5.1 中的小端 PCM 常量与 AudioFormat 的对应值相同。
@androidx.annotation.OptIn(UnstableApi::class)
fun pcmEncodingToBitDepth(encoding: Int): Int = when (encoding) {
    C.ENCODING_PCM_8BIT -> 8
    C.ENCODING_PCM_16BIT, C.ENCODING_PCM_16BIT_BIG_ENDIAN -> 16
    C.ENCODING_PCM_24BIT, C.ENCODING_PCM_24BIT_BIG_ENDIAN -> 24
    C.ENCODING_PCM_32BIT, C.ENCODING_PCM_32BIT_BIG_ENDIAN, C.ENCODING_PCM_FLOAT -> 32
    else -> 0
}

fun codecNameFromMime(mimeType: String?): String = when (
    val mime = mimeType.orEmpty().substringBefore(';').trim().lowercase()
) {
    "audio/flac", "audio/x-flac" -> "FLAC"
    "audio/mpeg", "audio/mp3" -> "MP3"
    "audio/mp4a-latm", "audio/aac", "audio/aacp" -> "AAC"
    "audio/raw", "audio/pcm" -> "PCM"
    "audio/opus" -> "OPUS"
    "audio/vorbis", "audio/ogg" -> "OGG"
    "audio/alac", "audio/x-alac" -> "ALAC"
    "audio/wav", "audio/x-wav", "audio/wave" -> "WAV"
    "audio/x-ape", "audio/ape" -> "APE"
    "audio/ac3" -> "AC-3"
    "audio/eac3" -> "E-AC-3"
    else -> mime.substringAfterLast('/').removePrefix("x-").uppercase()
}

@Serializable
data class MixerCandidate(
    val encoding: Int,
    val sampleRate: Int,
    val channelMask: Int,
    val isBitPerfect: Boolean,
)

fun selectBestBitPerfectCandidate(
    candidates: List<MixerCandidate>,
    targetSampleRate: Int,
    targetEncoding: Int,
    targetChannelMask: Int,
): MixerCandidate? {
    val depth = pcmEncodingToBitDepth(targetEncoding)
    if (targetSampleRate <= 0 || depth == 0) return null
    return candidates.asSequence()
        .filter { it.isBitPerfect && it.sampleRate == targetSampleRate && pcmEncodingToBitDepth(it.encoding) >= depth }
        .maxWithOrNull(
            compareBy<MixerCandidate> { it.channelMask == targetChannelMask }
                .thenBy { it.encoding == targetEncoding }
                .thenBy { pcmEncodingToBitDepth(it.encoding) },
        )
}
