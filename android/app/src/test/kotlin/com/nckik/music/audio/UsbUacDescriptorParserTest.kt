package com.nckik.music.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import kotlin.math.abs

class UsbUacDescriptorParserTest {
    private class Dump(val protocol: Int) {
        private val data = ByteArrayOutputStream()

        fun descriptor(vararg body: Int) {
            data.write(body.size + 1)
            body.forEach(data::write)
        }

        fun iface(number: Int, alt: Int, endpoints: Int, subclass: Int) =
            descriptor(4, number, alt, endpoints, 1, subclass, protocol, 0)

        fun endpoint(bytes: Int, address: Int = 1, attributes: Int = 5) {
            val interval = if (protocol == 0) 1 else 4
            if (protocol == 0) descriptor(5, address, attributes, bytes, bytes shr 8, interval, 0, 0)
            else descriptor(5, address, attributes, bytes, bytes shr 8, interval)
        }

        fun bytes(): ByteArray {
            val total = data.size() + 9
            return byteArrayOf(9, 2, total.toByte(), (total shr 8).toByte(), 2, 1, 0, -128, 50) +
                data.toByteArray()
        }
    }

    private fun uac1() = Dump(0).apply {
        iface(0, 0, 0, 1)
        descriptor(0x24, 1, 0, 1, 40, 0, 1, 1)
        descriptor(0x24, 2, 1, 1, 1, 0, 2, 3, 0, 0, 0)
        descriptor(0x24, 6, 2, 1, 1, 3, 0, 0, 0)
        descriptor(0x24, 3, 3, 1, 3, 0, 2, 0)
        iface(1, 0, 0, 2)
        iface(1, 1, 1, 2)
        descriptor(0x24, 1, 1, 1, 1, 0)
        descriptor(0x24, 2, 1, 2, 2, 16, 2, 0x44, 0xac, 0, 0x80, 0xbb, 0)
        endpoint(196, attributes = 9)
        descriptor(0x25, 1, 1, 0, 0, 0)
        iface(1, 2, 1, 2)
        descriptor(0x24, 1, 1, 1, 1, 0)
        descriptor(0x24, 2, 1, 2, 3, 24, 3, 0x44, 0xac, 0, 0x80, 0xbb, 0, 0, 0x77, 1)
        endpoint(582, attributes = 9)
        descriptor(0x25, 1, 1, 0, 0, 0)
    }.bytes()

    private fun uac2() = Dump(0x20).apply {
        descriptor(0x0b, 0, 2, 1, 0, 0x20, 0)
        iface(2, 0, 0, 1)
        descriptor(0x24, 1, 0, 2, 1, 64, 0, 0)
        descriptor(0x24, 0x0a, 9, 3, 7, 0, 0)
        descriptor(0x24, 2, 1, 1, 1, 0, 9, 2, 3, 0, 0, 0, 0, 0, 0, 0)
        descriptor(0x24, 6, 5, 1, 3, 0, 0, 0, 12, 0, 0, 0, 12, 0, 0, 0, 0)
        descriptor(0x24, 3, 6, 1, 3, 0, 5, 9, 0, 0, 0)
        iface(3, 0, 0, 2)
        for (alt in 1..2) {
            iface(3, alt, 2, 2)
            descriptor(0x24, 1, 1, 0, 1, 1, 0, 0, 0, 2, 3, 0, 0, 0, 0)
            descriptor(0x24, 2, 1, 4, if (alt == 1) 24 else 32)
            endpoint(776, address = 2)
            descriptor(0x25, 1, 0, 0, 0, 0, 0)
            endpoint(4, address = 0x82, attributes = 0x11)
        }
    }.bytes()

    @Test fun parsesUac1DiscreteRatesEndpointsAndMasterVolume() {
        val device = UsbUacDescriptorParser.parse(uac1())
        assertEquals(UacVersion.UAC1, device.version)
        assertEquals(0, device.controlInterfaceNumber)
        assertNull(device.clockId)
        val feature = device.featureUnits.single()
        assertEquals(2, feature.unitId)
        assertTrue(feature.hasVolumeControl && feature.hasMuteControl)
        assertEquals(listOf(0), feature.writableVolumeChannels)
        val (low, high) = device.streamingAltSettings
        assertEquals(listOf(44100, 48000), low.sampleRates)
        assertEquals(listOf(44100, 48000, 96000), high.sampleRates)
        assertEquals(16, low.bitResolution)
        assertEquals(24, high.bitResolution)
        assertEquals(3, high.subframeSize)
        assertEquals(2, high.channels)
        assertEquals(582, high.maxPacketSize)
        assertEquals(1, high.endpointAddress)
        assertEquals(1, high.interval)
        assertEquals(2, high.altSetting)
        assertEquals(high, selectBestUacAltSetting(device, 44100, 16, 2))
        assertEquals(high, selectBestUacAltSetting(device, 96000, 32, 2))
        assertNull(selectBestUacAltSetting(device, 88200, 16, 2))
        val mixed = device.copy(streamingAltSettings = listOf(low, high.copy(channels = 1)))
        assertEquals(low, selectBestUacAltSetting(mixed, 48000, 16, 2))
    }

    @Test fun parsesUac2ClockAndPerChannelVolume() {
        val device = UsbUacDescriptorParser.parse(uac2())
        assertEquals(UacVersion.UAC2, device.version)
        assertEquals(9, device.clockId)
        assertEquals(2, device.controlInterfaceNumber)
        val feature = device.featureUnits.single()
        assertEquals(5, feature.unitId)
        assertTrue(feature.hasMuteControl && feature.hasVolumeControl)
        assertEquals(listOf(1, 2), feature.writableVolumeChannels)
        assertEquals(listOf(24, 32), device.streamingAltSettings.map { it.bitResolution })
        val best = requireNotNull(selectBestUacAltSetting(device, 96000, 24, 2))
        assertEquals(9, best.clockId)
        assertEquals(32, best.bitResolution)
        assertEquals(4, best.subframeSize)
        assertEquals(4, best.interval)
        assertEquals(2, best.endpointAddress)
        assertEquals(776, best.maxPacketSize)
        assertEquals(2, best.channels)
        assertNull(selectBestUacAltSetting(device, 0, 24, 2))
    }

    @Test fun handlesContinuousRangeAndMultiByteControls() {
        val dump = Dump(0).apply {
            iface(0, 0, 0, 1)
            descriptor(0x24, 6, 4, 1, 2, 2, 0, 0)
            iface(1, 1, 1, 2)
            descriptor(0x24, 1, 1, 1, 1, 0)
            descriptor(0x24, 2, 1, 2, 2, 16, 0, 0, 0x7d, 0, 0, 0x77, 1)
            endpoint(388)
        }.bytes()
        val device = UsbUacDescriptorParser.parse(dump)
        val unit = device.featureUnits.single()
        assertTrue(unit.hasVolumeControl)
        assertFalse(unit.hasMuteControl)
        val alt = device.streamingAltSettings.single()
        assertEquals(32000..96000, alt.continuousSampleRateRange)
        assertTrue(alt.supportsRate(88200))
        assertFalse(alt.supportsRate(96001))
    }

    @Test fun rejectsNonPcmInputAndBulkEndpoints() {
        val dump = Dump(0).apply {
            iface(0, 0, 0, 1)
            for (alt in 1..3) {
                iface(1, alt, 1, 2)
                descriptor(0x24, 1, 1, 1, if (alt == 1) 3 else 1, 0)
                descriptor(0x24, 2, 1, 2, 2, 16, 1, 0x80, 0xbb, 0)
                endpoint(200, if (alt == 2) 0x81 else 1, if (alt == 3) 2 else 1)
            }
        }.bytes()
        assertTrue(UsbUacDescriptorParser.parse(dump).streamingAltSettings.isEmpty())
    }

    @Test fun truncatedOrMalformedDescriptorsStopSafely() {
        for (dump in listOf(uac1(), uac2())) {
            for (length in 0..dump.size) UsbUacDescriptorParser.parse(dump.copyOf(length))
        }
        assertTrue(UsbUacDescriptorParser.parse(byteArrayOf(0, 4)).streamingAltSettings.isEmpty())
        val broken = byteArrayOf(2, 4, 2, 0x24, 2, 5, -1, 4)
        assertTrue(UsbUacDescriptorParser.parse(broken).featureUnits.isEmpty())
    }

    @Test fun signedVolumeRoundTripsWithResolutionAndClamping() {
        val min = -60 * 256
        val max = 0
        val step = 128
        for (percent in 0..100) {
            val raw = percentToUacVolumeRaw(percent, min, max, step)
            assertEquals(0, (raw - min) % step)
            assertTrue(abs(uacVolumeRawToPercent(raw, min, max) - percent) <= 2)
        }
        // 感知对数曲线下 45%–50% 应落在温和的 -24 ~ -21 dB 区间，绝不炸耳
        val raw50 = percentToUacVolumeRaw(50, min, max, step)
        assertTrue("50% raw=$raw50", raw50 in (-24 * 256)..(-20 * 256))
        assertEquals(min, percentToUacVolumeRaw(0, min, max, step))
        assertEquals(min, percentToUacVolumeRaw(-1, min, max, step))
        assertEquals(max, percentToUacVolumeRaw(100, min, max, step))
        assertEquals(max, percentToUacVolumeRaw(120, min, max, step))
        assertEquals(0, uacVolumeRawToPercent(-32768, min, max))
        assertEquals(100, uacVolumeRawToPercent(256, min, max))
        assertEquals(0, uacVolumeRawToPercent(1, 0, 0))
        // 自带正增益 (+12 dB) 的 DAC 上限自动收敛至 0 dB，避免满格过推
        assertEquals(0, percentToUacVolumeRaw(100, -60 * 256, 12 * 256, 128))
        assertEquals(100, uacVolumeRawToPercent(0, -60 * 256, 12 * 256))
    }

    @Test fun perceptualExclusiveGainAndMultiSubrangeAndMuteChannels() {
        assertEquals(0.0, usbExclusivePercentToLinearGain(0, false), 0.0)
        assertEquals(0.0, usbExclusivePercentToLinearGain(80, true), 0.0)
        assertEquals(1.0, usbExclusivePercentToLinearGain(100, false), 0.0)
        val g45 = usbExclusivePercentToLinearGain(45, false)
        assertTrue("45% gain=$g45 should be gentle (~0.06)", g45 in 0.04..0.09)
        assertTrue(usbExclusivePercentToLinearGain(20) < g45)
        assertTrue(g45 < usbExclusivePercentToLinearGain(80))

        // UAC2 多子区间 RANGE 合并解析
        fun s16Le(v: Int) = byteArrayOf(v.toByte(), (v shr 8).toByte())
        val twoRanges = byteArrayOf(2, 0) +
            s16Le(-90 * 256) + s16Le(-30 * 256) + s16Le(256) +
            s16Le(-30 * 256) + s16Le(6 * 256) + s16Le(128)
        val parsedRange = requireNotNull(parseUac2VolumeRange(twoRanges))
        assertEquals(-90 * 256, parsedRange.first)
        assertEquals(6 * 256, parsedRange.second)
        assertEquals(128, parsedRange.third)

        // UAC1/UAC2 writableMuteChannels 与 Output Terminal 关联查找
        val u1 = UsbUacDescriptorParser.parse(uac1())
        assertEquals(listOf(0), u1.featureUnits.single().writableMuteChannels)
        assertEquals(1, u1.outputTerminals.size)
        assertEquals(2, findPlaybackFeatureUnit(u1, u1.streamingAltSettings.first())?.unitId)

        // 模拟带中间 Mixer 单元（sourceId != terminalLink），通过 Output Terminal 依然找到播放 Feature Unit
        val u2 = UsbUacDescriptorParser.parse(uac2())
        val indirect = u2.copy(
            featureUnits = listOf(u2.featureUnits.single().copy(sourceId = 99)),
        )
        assertEquals(5, findPlaybackFeatureUnit(indirect, indirect.streamingAltSettings.first())?.unitId)
    }

    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    @Test fun usbPcmConverterHandlesMuteAttenuationAndBitPerfect() {
        val conv = UsbPcmConverter(
            encoding = androidx.media3.common.C.ENCODING_PCM_16BIT,
            channels = 2, bytes = 2, bits = 16, sampleRate = 48_000,
        )
        val src = java.nio.ByteBuffer.allocateDirect(800).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        repeat(400) { src.putShort(20000) }
        src.flip()

        // 1. 100% 满增益：原样零修改位完美透传
        val bp = conv.prepare(src)
        assertEquals(20000.toShort(), bp.duplicate().order(java.nio.ByteOrder.LITTLE_ENDIAN).short)

        // 2. 0% 静音：输出全部为 0x00 绝对静音
        conv.setGain(0.0)
        val muted = conv.prepare(src)
        val mutedBytes = ByteArray(muted.remaining()).also { muted.duplicate().get(it) }
        assertTrue(mutedBytes.all { it == 0.toByte() })

        // 3. 首次初始化立即衰减（immediate = true）：第 1 个样本即处于安全音量，无 15ms 满幅尖峰
        val g45 = usbExclusivePercentToLinearGain(45, false)
        val freshConv = UsbPcmConverter(
            encoding = androidx.media3.common.C.ENCODING_PCM_16BIT,
            channels = 2, bytes = 2, bits = 16, sampleRate = 48_000,
        )
        freshConv.setGain(g45, immediate = true)
        val immediateFirst = freshConv.prepare(src).duplicate().order(java.nio.ByteOrder.LITTLE_ENDIAN).short.toInt()
        assertTrue("immediate first sample=$immediateFirst should already be attenuated", immediateFirst in 900..1500)

        // 4. 动态调节软件衰减 45%：越过 15ms 斜坡后稳态一致，且切回 100% 立即位完美透传
        conv.setGain(g45)
        repeat(6) { conv.prepare(src) }
        val att = conv.prepare(src).duplicate().order(java.nio.ByteOrder.LITTLE_ENDIAN)
        val lastSample = att.getShort(att.limit() - 2).toInt()
        assertTrue("attenuated sample=$lastSample", lastSample in 900..1500)
        conv.setGain(1.0)
        val backToBp = conv.prepare(src)
        assertEquals(20000.toShort(), backToBp.duplicate().order(java.nio.ByteOrder.LITTLE_ENDIAN).short)
    }
}
