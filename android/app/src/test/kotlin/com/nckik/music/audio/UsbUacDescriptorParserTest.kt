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
            assertTrue(abs(uacVolumeRawToPercent(raw, min, max) - percent) <= 1)
        }
        assertEquals(-30 * 256, percentToUacVolumeRaw(50, min, max, step))
        assertEquals(min, percentToUacVolumeRaw(-1, min, max, step))
        assertEquals(max, percentToUacVolumeRaw(120, min, max, step))
        assertEquals(0, uacVolumeRawToPercent(-32768, min, max))
        assertEquals(100, uacVolumeRawToPercent(256, min, max))
        assertEquals(0, uacVolumeRawToPercent(1, 0, 0))
        assertEquals(-256, percentToUacVolumeRaw(50, -512, 0, 0))
    }
}
