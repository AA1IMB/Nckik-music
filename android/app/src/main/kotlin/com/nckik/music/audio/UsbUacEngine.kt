package com.nckik.music.audio

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.Keep
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

@Keep
class UsbUacNative private constructor() {
    companion object {
        val isLoaded = runCatching { System.loadLibrary("nckik_usb_audio") }.isSuccess

        @JvmStatic external fun nativeGetSpeed(fd: Int): Int
        @JvmStatic external fun nativeRestoreAudioDriver(fd: Int, controlId: Int)
        @JvmStatic external fun nativeOpen(
            fd: Int, endpointAddress: Int, maxPacketSize: Int, sampleRate: Int,
            channels: Int, subframeBytes: Int, intervalFrames: Int, isHighSpeed: Boolean,
        ): Long
        @JvmStatic external fun nativeWritableFrames(handle: Long): Int
        @JvmStatic external fun nativeWrite(handle: Long, data: ByteBuffer, offset: Int, length: Int): Int
        @JvmStatic external fun nativeDrain(handle: Long)
        @JvmStatic external fun nativeGetPlayedFrames(handle: Long): Long
        @JvmStatic external fun nativeSetPaused(handle: Long, paused: Boolean)
        @JvmStatic external fun nativeSetMuted(handle: Long, muted: Boolean)
        @JvmStatic external fun nativeFlush(handle: Long)
        @JvmStatic external fun nativeIsDisconnected(handle: Long): Boolean
        @JvmStatic external fun nativeClose(handle: Long)
    }
}

@androidx.annotation.OptIn(UnstableApi::class)
class UsbUacEngine(context: Context) : AutoCloseable {
    private val app = context.applicationContext
    private val manager = app.getSystemService(UsbManager::class.java)
    private var connection: UsbDeviceConnection? = null
    private var control: UsbInterface? = null
    private var streaming: UsbInterface? = null
    private var idle: UsbInterface? = null
    private var receiver: BroadcastReceiver? = null
    private var handle = 0L
    private var volume: Volume? = null
    private var muteControl: MuteControl? = null
    private val savedControls = UsbControlSnapshot()
    private var inputFrameBytes = 0
    private var outputFrameBytes = 0
    private var writtenFrames = 0L
    private var converter: UsbPcmConverter? = null

    @Volatile var activeSetting: UacStreamingAltSetting? = null
        private set
    @Volatile var dacInfo: UsbDacInfo? = null
        private set
    val hasHardwareVolume: Boolean get() = volume != null

    fun connectedDevices(): List<UsbDevice> = runCatching {
        manager?.deviceList?.values.orEmpty().filter { device ->
            (0 until device.interfaceCount).any {
                val stream = device.getInterface(it)
                stream.interfaceClass == UsbConstants.USB_CLASS_AUDIO && stream.interfaceSubclass == 2 &&
                    (0 until stream.endpointCount).any { index ->
                        stream.getEndpoint(index).direction == UsbConstants.USB_DIR_OUT
                    }
            }
        }
    }.getOrDefault(emptyList())

    fun inspectConnectedDac(): UsbDacInfo? {
        dacInfo?.let { return it }
        val device = connectedDevices().firstOrNull() ?: return null
        val granted = hasPermission(device)
        val formats = if (granted) runCatching {
            val usb = manager?.openDevice(device) ?: return@runCatching null
            try {
                UsbUacDescriptorParser.parse(usb.rawDescriptors).streamingAltSettings
            } finally {
                usb.close()
            }
        }.getOrNull() else null
        return UsbDacInfo(
            displayName = runCatching { device.productName }.getOrNull().orEmpty().ifBlank { "USB DAC" },
            vendorId = device.vendorId, productId = device.productId, usbDeviceName = device.deviceName,
            supportsUserSpaceUac = formats?.isNotEmpty() ?: true, hasUsbPermission = granted,
            supportedSampleRates = formats.orEmpty().flatMap { it.sampleRates }.distinct().sorted(),
        )
    }

    fun hasPermission(device: UsbDevice): Boolean =
        runCatching { manager?.hasPermission(device) == true }.getOrDefault(false)

    fun requestPermission(context: Context, device: UsbDevice): Boolean = runCatching {
        val usb = manager ?: return false
        if (usb.hasPermission(device)) return true
        val intent = Intent(ACTION_USB_PERMISSION).setPackage(context.packageName)
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val callback = PendingIntent.getBroadcast(
            context, device.deviceId, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutable,
        )
        usb.requestPermission(device, callback)
        true
    }.getOrDefault(false)

    @Synchronized
    fun open(sampleRate: Int, encoding: Int, channels: Int, onDetached: () -> Unit = {}): Boolean {
        close()
        if (!UsbUacNative.isLoaded || !UsbPcmConverter.supports(encoding) ||
            sampleRate <= 0 || channels !in 1..255
        ) return false
        for (device in connectedDevices()) {
            if (!hasPermission(device)) continue
            val opened = runCatching {
                tryOpen(device, sampleRate, encoding, channels, onDetached)
            }.getOrDefault(false)
            if (opened) return true
            close()
        }
        return false
    }

    private fun tryOpen(
        device: UsbDevice, rate: Int, encoding: Int, channels: Int, onDetached: () -> Unit,
    ): Boolean {
        val usb = manager?.openDevice(device) ?: return false
        connection = usb
        val parsed = UsbUacDescriptorParser.parse(usb.rawDescriptors)
        // 直接查询总线速度，UAC 版本和 bcdUSB 均不能代表实际协商的速度。
        val highSpeed = when (UsbUacNative.nativeGetSpeed(usb.fileDescriptor)) {
            2 -> false
            3, 5, 6 -> true
            else -> return false
        }
        val ticks = if (highSpeed) 8000 else 1000
        val usable = parsed.streamingAltSettings.filter {
            val frames = (rate.toLong() * (1 shl (it.interval - 1)) + ticks - 1) / ticks
            it.channels == channels && frames * channels * it.subframeSize <= it.maxPacketSize
        }
        val depth = pcmEncodingToBitDepth(encoding)
        val alt = selectBestUacAltSetting(parsed.copy(streamingAltSettings = usable), rate, depth, channels)
            ?: return false
        val interfaces = List(device.interfaceCount, device::getInterface)
        val ac = interfaces.firstOrNull {
            it.id == alt.controlInterfaceNumber && it.interfaceClass == 1 && it.interfaceSubclass == 1
        } ?: return false
        val stream = interfaces.firstOrNull {
            it.id == alt.interfaceNumber && it.alternateSetting == alt.altSetting &&
                it.interfaceClass == 1 && it.interfaceSubclass == 2
        } ?: return false
        idle = interfaces.firstOrNull { it.id == stream.id && it.alternateSetting == 0 }
        if (!usb.claimInterface(ac, true)) {
            // 强制申请可能已解绑系统驱动，但第二次申请仍失败。
            UsbUacNative.nativeRestoreAudioDriver(usb.fileDescriptor, ac.id)
            return false
        }
        control = ac
        if (!usb.claimInterface(stream, true)) return false
        streaming = stream
        if (alt.version == UacVersion.UAC2 && !setRate(usb, alt, rate)) return false
        if (!usb.setInterface(stream)) return false
        if (alt.version == UacVersion.UAC1 && !setRate(usb, alt, rate)) return false

        val unit = findPlaybackFeatureUnit(parsed, alt)
        volume = unit?.let { runCatching { readVolume(usb, alt, it) }.getOrNull() }
        muteControl = unit?.takeIf { volume != null }?.let { buildMuteControl(usb, alt, it) }
        dacInfo = UsbDacInfo(
            displayName = device.productName?.takeIf { it.isNotBlank() } ?: "USB DAC",
            vendorId = device.vendorId, productId = device.productId, usbDeviceName = device.deviceName,
            supportsUserSpaceUac = true, hasUsbPermission = true,
            supportedSampleRates = (parsed.streamingAltSettings.flatMap { it.sampleRates } + rate).distinct().sorted(),
            hasHardwareVolume = volume != null, hardwareVolumePercent = volume?.percent,
        )
        inputFrameBytes = channels * (depth / 8)
        outputFrameBytes = channels * alt.subframeSize
        converter = UsbPcmConverter(encoding, channels, alt.subframeSize, alt.bitResolution, rate)
        handle = UsbUacNative.nativeOpen(
            usb.fileDescriptor, alt.endpointAddress, alt.maxPacketSize, rate, channels, alt.subframeSize,
            1 shl (alt.interval - 1), highSpeed,
        )
        if (handle == 0L) return false
        pause()
        watchDetach(device, onDetached)
        activeSetting = alt
        return !UsbUacNative.nativeIsDisconnected(handle)
    }

    private fun watchDetach(device: UsbDevice, onDetached: () -> Unit) {
        val watcher = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action != UsbManager.ACTION_USB_DEVICE_DETACHED) return
                synchronized(this@UsbUacEngine) {
                    if (receiver !== this || manager?.deviceList?.containsKey(device.deviceName) != false) return
                    close()
                }
                onDetached()
            }
        }
        val filter = IntentFilter(UsbManager.ACTION_USB_DEVICE_DETACHED)
        val handler = Looper.myLooper()?.let { Handler(it) }
        if (Build.VERSION.SDK_INT >= 33) {
            app.registerReceiver(watcher, filter, null, handler, Context.RECEIVER_NOT_EXPORTED)
        } else app.registerReceiver(watcher, filter, null, handler)
        receiver = watcher
    }

    private fun setRate(usb: UsbDeviceConnection, alt: UacStreamingAltSetting, rate: Int): Boolean {
        val v2 = alt.version == UacVersion.UAC2
        val index = if (v2) ((alt.clockId ?: return false) shl 8) or alt.controlInterfaceNumber
            else alt.endpointAddress
        val type = if (v2) 0x21 else 0x22
        val data = ByteArray(if (v2) 4 else 3) { (rate ushr (8 * it)).toByte() }
        fun current(): Int? {
            val result = ByteArray(data.size)
            if (!usb.transfer(type or 0x80, if (v2) 1 else 0x81, 0x0100, index, result)) return null
            return result.indices.fold(0) { value, i -> value or ((result[i].toInt() and 255) shl (8 * i)) }
        }
        if (v2 && current() == rate) return true
        val accepted = usb.transfer(type, 1, 0x0100, index, data)
        // 固定频率的 UAC1 端点可以没有采样率控制。
        if (!v2 && alt.sampleRates.singleOrNull() == rate) return true
        val confirmed = current()
        return if (confirmed != null) confirmed == rate else accepted && !v2
    }

    private fun UsbDeviceConnection.transfer(
        type: Int, request: Int, selector: Int, index: Int, bytes: ByteArray,
    ) = controlTransfer(type, request, selector, index, bytes, bytes.size, 300) == bytes.size

    private data class Volume(
        val index: Int, val selectors: List<Int>, val min: Int, val max: Int,
        val res: Int, val percent: Int,
    )

    private data class MuteControl(val index: Int, val selectors: List<Int>)

    private fun buildMuteControl(usb: UsbDeviceConnection, alt: UacStreamingAltSetting, unit: UacFeatureUnit): MuteControl? {
        val channels = unit.writableMuteChannels
        val selectors = when {
            0 in channels -> listOf(0x0100)
            channels.isNotEmpty() -> channels.filter { it in 1..alt.channels }.map { 0x0100 or it }
            else -> emptyList()
        }
        if (selectors.isEmpty()) return null
        val index = (unit.unitId shl 8) or alt.controlInterfaceNumber
        val readable = selectors.filter { selector ->
            val data = ByteArray(1)
            val request = if (alt.version == UacVersion.UAC2) 1 else 0x81
            val ok = runCatching { usb.transfer(0xa1, request, selector, index, data) }.getOrDefault(false)
            if (ok) savedControls.remember(index, selector, data)
            ok
        }
        return MuteControl(index, readable)
    }

    private fun applyHardwareMute(usb: UsbDeviceConnection, mute: Boolean) {
        val ctrl = muteControl ?: return
        val data = byteArrayOf(if (mute) 1 else 0)
        for (selector in ctrl.selectors) {
            runCatching { usb.transfer(0x21, 1, selector, ctrl.index, data) }
        }
    }

    private fun readVolume(usb: UsbDeviceConnection, alt: UacStreamingAltSetting, unit: UacFeatureUnit): Volume? {
        val channels = unit.writableVolumeChannels
        val selectors = when {
            0 in channels -> listOf(0x0200)
            (1..alt.channels).all { it in channels } -> (1..alt.channels).map { 0x0200 or it }
            else -> return null
        }
        val index = (unit.unitId shl 8) or alt.controlInterfaceNumber
        val v2 = alt.version == UacVersion.UAC2
        fun get(request: Int): Int? {
            val data = ByteArray(2)
            if (!usb.transfer(0xa1, request, selectors.first(), index, data)) return null
            return ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).short.toInt()
        }
        val min: Int
        val max: Int
        val res: Int
        if (v2) {
            // UAC2 RANGE 可能包含多个子区间，读取完整响应后合并有效范围。
            val data = ByteArray(64)
            val len = usb.controlTransfer(0xa1, 2, selectors.first(), index, data, data.size, 300)
            val parsedRange = parseUac2VolumeRange(data, len) ?: return null
            min = parsedRange.first
            max = parsedRange.second
            res = parsedRange.third
        } else {
            min = get(0x82) ?: return null
            max = get(0x83) ?: return null
            res = get(0x84) ?: 1
        }
        if (max <= min) return null
        val values = selectors.map { selector ->
            val data = ByteArray(2)
            if (!usb.transfer(0xa1, if (v2) 1 else 0x81, selector, index, data)) return null
            data
        }
        selectors.forEachIndexed { i, selector -> savedControls.remember(index, selector, values[i]) }
        val raw = ByteBuffer.wrap(values.first()).order(ByteOrder.LITTLE_ENDIAN).short.toInt()
        return Volume(index, selectors, min, max, res, uacVolumeRawToPercent(raw, min, max))
    }

    @Synchronized
    fun setDacHardwareVolume(percent: Int, muted: Boolean = percent <= 0): Boolean = runCatching {
        val usb = connection ?: return false
        val v = volume ?: return false
        val clamped = percent.coerceIn(0, 100)
        val isMuted = muted || clamped <= 0
        if (handle != 0L) UsbUacNative.nativeSetMuted(handle, isMuted)
        if (isMuted) {
            applyHardwareMute(usb, true)
            val minData = byteArrayOf(v.min.toByte(), (v.min shr 8).toByte())
            for (selector in v.selectors) {
                runCatching { usb.transfer(0x21, 1, selector, v.index, minData) }
            }
            dacInfo = dacInfo?.copy(hardwareVolumePercent = 0)
            return true
        }
        val raw = percentToUacVolumeRaw(clamped, v.min, v.max, v.res)
        val data = byteArrayOf(raw.toByte(), (raw shr 8).toByte())
        for (selector in v.selectors) {
            if (!usb.transfer(0x21, 1, selector, v.index, data)) return false
        }
        applyHardwareMute(usb, false)
        val actual = uacVolumeRawToPercent(raw, v.min, v.max)
        dacInfo = dacInfo?.copy(hardwareVolumePercent = actual)
        true
    }.getOrDefault(false)

    @Synchronized
    fun setOutputVolume(percent: Int, muted: Boolean = percent <= 0, immediate: Boolean = false): Boolean {
        val clamped = percent.coerceIn(0, 100)
        val isMuted = muted || clamped <= 0
        if (handle != 0L) UsbUacNative.nativeSetMuted(handle, isMuted)
        if (volume != null && setDacHardwareVolume(clamped, isMuted)) {
            converter?.setGain(1.0, immediate = true)
            return true
        }
        val gain = usbExclusivePercentToLinearGain(clamped, isMuted)
        converter?.setGain(gain, immediate = immediate)
        if (volume != null && !isMuted) {
            // 硬件写音量被拒时降级为软件音量控制，如实更新状态。
            volume = null
            dacInfo = dacInfo?.copy(hasHardwareVolume = false, hardwareVolumePercent = null)
        }
        return true
    }

    @Synchronized
    fun write(buffer: ByteBuffer): Int {
        val pcm = converter ?: return -1
        if (buffer.remaining() % inputFrameBytes != 0) return -1
        if (!buffer.hasRemaining()) return 0
        // 单写端只转换本轮能写入的帧，避免背压时反复转换同一段并提前推进音量渐变。
        val writable = UsbUacNative.nativeWritableFrames(handle)
        if (writable <= 0) return writable
        val data = pcm.prepare(buffer, writable)
        val accepted = UsbUacNative.nativeWrite(handle, data, data.position(), data.remaining())
        if (accepted < 0) {
            close()
            return -1
        }
        val frames = accepted / outputFrameBytes
        writtenFrames += frames
        val consumed = frames * inputFrameBytes
        buffer.position(buffer.position() + consumed)
        return consumed
    }

    @Synchronized fun play() {
        if (handle != 0L) UsbUacNative.nativeSetPaused(handle, false)
    }

    @Synchronized fun pause() {
        if (handle != 0L) UsbUacNative.nativeSetPaused(handle, true)
    }

    @Synchronized fun drain() {
        if (handle != 0L) UsbUacNative.nativeDrain(handle)
    }

    @Synchronized fun flush() {
        if (handle != 0L) UsbUacNative.nativeFlush(handle)
        writtenFrames = 0
    }

    @Synchronized fun playedFrames(): Long =
        if (handle == 0L) 0 else UsbUacNative.nativeGetPlayedFrames(handle)

    @Synchronized fun isDisconnected(): Boolean {
        if (handle != 0L && UsbUacNative.nativeIsDisconnected(handle)) close()
        return handle == 0L
    }

    @Synchronized fun hasPendingData(): Boolean = !isDisconnected() && playedFrames() < writtenFrames

    @Synchronized override fun close() {
        receiver?.let { runCatching { app.unregisterReceiver(it) } }
        receiver = null
        val nativeHandle = handle
        val usb = connection
        connection = null
        handle = 0L
        returnUsbToSystem(
            stopTransfers = { if (nativeHandle != 0L) UsbUacNative.nativeClose(nativeHandle) },
            idle = { if (streaming != null) idle?.let { usb?.setInterface(it) } },
            restoreControls = {
                savedControls.restore { index, selector, data ->
                    usb?.transfer(0x21, 1, selector, index, data)
                }
            },
            releaseStream = { streaming?.let { usb?.releaseInterface(it) } ?: true },
            releaseControl = { control?.let { usb?.releaseInterface(it) } ?: true },
            checkDriver = {
                if (usb != null) control?.let { UsbUacNative.nativeRestoreAudioDriver(usb.fileDescriptor, it.id) }
            },
            closeConnection = { usb?.close() },
        )
        control = null
        streaming = null
        idle = null
        activeSetting = null
        dacInfo = null
        volume = null
        muteControl = null
        converter = null
        writtenFrames = 0
    }

    companion object {
        const val ACTION_USB_PERMISSION = "com.nckik.music.action.USB_PERMISSION"
    }
}

// 统一以左对齐的有符号整数处理采样，低位填零。调用方按实际写入的完整帧推进原缓冲区。
@androidx.annotation.OptIn(UnstableApi::class)
internal class UsbPcmConverter(
    private val encoding: Int,
    private val channels: Int,
    private val bytes: Int,
    private val bits: Int,
    private val sampleRate: Int = 48_000,
) {
    private val inputBytes = pcmEncodingToBitDepth(encoding) / 8
    private val scratch by lazy {
        // 高采样率时为每次解码预留约 40 毫秒，仍按可写帧数限制实际转换量。
        val capacity = (sampleRate.toLong() * channels * bytes / 25).coerceIn(32L * 1024, 256L * 1024)
        ByteBuffer.allocateDirect(capacity.toInt()).order(ByteOrder.LITTLE_ENDIAN)
    }
    @Volatile private var targetGain = 1.0
    private var currentGain = 1.0
    private val stepPerFrame = 1.0 / (sampleRate.coerceAtLeast(8_000) * 0.015).coerceAtLeast(1.0)

    fun setGain(gain: Double, immediate: Boolean = false) {
        val clamped = gain.coerceIn(0.0, 1.0)
        targetGain = clamped
        if (immediate || clamped <= 0.000001 || clamped >= 0.999999) currentGain = clamped
    }

    fun prepare(input: ByteBuffer, maxFrames: Int = Int.MAX_VALUE): ByteBuffer {
        val goal = targetGain
        if (goal >= 0.999999 && input.isDirect && encoding != C.ENCODING_PCM_FLOAT && inputBytes == bytes && bits == bytes * 8) {
            currentGain = 1.0
            // 直通同样遵守背压。仅在尾部需要截断时创建视图，不修改解码器给出的边界。
            val frame = inputBytes * channels
            if (maxFrames >= input.remaining() / frame) return input
            return input.duplicate().order(input.order()).apply {
                limit(position() + maxFrames.coerceAtLeast(0) * frame)
            }
        }
        val out = scratch
        out.clear()
        val frames = minOf(maxFrames, minOf(input.remaining() / inputBytes, out.capacity() / bytes) / channels)
        if (goal <= 0.000001) {
            currentGain = 0.0
            val total = frames * channels * bytes
            repeat(total) { out.put(0) }
            out.flip()
            return out
        }
        val src = input.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val mask = -1 shl (32 - bits)
        repeat(frames) {
            if (currentGain != goal) {
                currentGain = if (currentGain < goal) minOf(goal, currentGain + stepPerFrame)
                else maxOf(goal, currentGain - stepPerFrame)
            }
            val g = currentGain
            repeat(channels) {
                val rawSample = when (encoding) {
                    C.ENCODING_PCM_16BIT -> src.short.toInt() shl 16
                    C.ENCODING_PCM_24BIT -> ((src.get().toInt() and 255) shl 8) or (src.short.toInt() shl 16)
                    C.ENCODING_PCM_FLOAT -> {
                        val value = src.float
                        if (value.isNaN()) 0 else (value.toDouble().coerceIn(-1.0, 1.0) * 2147483647.0).roundToInt()
                    }
                    else -> src.int
                }
                val scaled = if (g >= 0.999999) rawSample else (rawSample.toDouble() * g).roundToInt()
                val sample = scaled and mask
                when (bytes) {
                    2 -> out.putShort((sample shr 16).toShort())
                    3 -> {
                        out.put((sample shr 8).toByte())
                        out.putShort((sample shr 16).toShort())
                    }
                    4 -> out.putInt(sample)
                }
            }
        }
        out.flip()
        return out
    }

    companion object {
        fun supports(encoding: Int) = when (encoding) {
            C.ENCODING_PCM_16BIT, C.ENCODING_PCM_24BIT, C.ENCODING_PCM_32BIT, C.ENCODING_PCM_FLOAT -> true
            else -> false
        }
    }
}
