package com.nckik.music.audio

import android.media.AudioFormat
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

@androidx.annotation.OptIn(UnstableApi::class)
class AudioPathStateTest {
    @Test fun onlyAskOnceForTheConnectedDacWhenUserSpaceIsNeeded() {
        val prompt = UsbPermissionPrompt()
        val dac = UsbDacInfo("测试设备", usbDeviceName = "a", supportsUserSpaceUac = true)
        val official = dac.copy(supportsOfficialBitPerfect = true)
        assertNull(prompt.take(null, true))
        assertNull(prompt.take(dac.copy(hasUsbPermission = true), true))
        assertNull(prompt.take(dac.copy(supportsUserSpaceUac = false), true))
        assertNull(prompt.take(official, false))
        assertEquals("a", prompt.take(official, true))
        assertNull(prompt.take(official, true))
        assertNull(prompt.take(dac, false))
        prompt.reset()
        assertEquals("a", prompt.take(dac, false))
        assertEquals("b", prompt.take(dac.copy(usbDeviceName = "b"), false))
    }

    @Test fun officialUsbReservesOneSecondWithoutReducingPlatformMinimum() {
        assertEquals(176400, usbOutputBufferBytes(44100, 44100, 4))
        assertEquals(1152000, usbOutputBufferBytes(100000, 192000, 6))
        assertEquals(3_000_000, usbOutputBufferBytes(3_000_000, 192000, 8))
        assertEquals(8192, usbOutputBufferBytes(8192, -1, 0))
        val large = usbOutputBufferBytes(1024, 768000, 18)
        assertTrue(large <= 2 * 1024 * 1024)
        assertEquals(0, large % 18)
    }

    @Test fun usbHighRateCanSupplyFortyMillisecondsWithoutTruncatingFrames() {
        val frames = 384000 / 25
        val input = ByteBuffer.allocateDirect(frames * 8).order(ByteOrder.LITTLE_ENDIAN)
        repeat(frames * 2) { input.putFloat(.25f) }
        input.flip()
        val converter = UsbPcmConverter(C.ENCODING_PCM_FLOAT, 2, 4, 32, 384000)
        assertEquals(frames * 8, converter.prepare(input).remaining())
        assertEquals(5 * 8, converter.prepare(input, 5).remaining())
        assertEquals(0, input.position())
    }

    @Test fun usbDirectWriteRespectsBackpressureAndDecoderBufferBoundaries() {
        val input = ByteBuffer.allocateDirect(48).order(ByteOrder.LITTLE_ENDIAN)
        input.position(6)
        val converter = UsbPcmConverter(C.ENCODING_PCM_24BIT, 2, 3, 24)
        assertEquals(0, converter.prepare(input, 0).remaining())
        val limited = converter.prepare(input, 2)
        assertTrue(limited.isDirect)
        assertEquals(12, limited.remaining())
        assertEquals(6, limited.position())
        assertEquals(48, input.limit())
        assertEquals(6, input.position())
        assertTrue(converter.prepare(input, 7) === input)
    }

    @Test fun usbBackpressureAdvancesGainOnlyForWritableFrames() {
        val input = ByteBuffer.allocateDirect(40).order(ByteOrder.LITTLE_ENDIAN)
        repeat(20) { input.putShort(30000) }
        input.flip()
        fun converter() = UsbPcmConverter(C.ENCODING_PCM_16BIT, 2, 2, 16).apply { setGain(.5) }
        val reference = converter().prepare(input)
        val limited = converter()
        assertEquals(0, limited.prepare(input, 0).remaining())
        val first = limited.prepare(input, 1)
        assertEquals(4, first.remaining())
        assertEquals(reference.int, first.int)
        input.position(4)
        assertEquals(reference.int, limited.prepare(input, 1).int)
        assertEquals(4, input.position())
    }

    @Test fun modeIdsAreStableAndUnknownValuesDisableExclusiveOutput() {
        assertEquals(listOf("off", "auto", "bit_perfect", "user_space"), UsbExclusiveMode.entries.map { it.id })
        UsbExclusiveMode.entries.forEach { assertEquals(it, UsbExclusiveMode.fromId(it.id)) }
        assertEquals(UsbExclusiveMode.Off, UsbExclusiveMode.fromId(null))
        assertEquals(UsbExclusiveMode.Off, UsbExclusiveMode.fromId("invalid"))
    }

    @Test fun sampleRateFormattingKeepsPrecision() {
        assertEquals("", formatSampleRateHz(0))
        assertEquals("", formatSampleRateHz(-1))
        assertEquals("44.1 kHz", formatSampleRateHz(44100))
        assertEquals("96 kHz", formatSampleRateHz(96000))
        assertEquals("192 kHz", formatSampleRateHz(192000))
        assertEquals("11.025 kHz", formatSampleRateHz(11025))
    }

    @Test fun resolvesAndroidAndMedia3PcmDepths() {
        assertEquals(8, pcmEncodingToBitDepth(C.ENCODING_PCM_8BIT))
        assertEquals(16, pcmEncodingToBitDepth(AudioFormat.ENCODING_PCM_16BIT))
        assertEquals(16, pcmEncodingToBitDepth(C.ENCODING_PCM_16BIT_BIG_ENDIAN))
        assertEquals(24, pcmEncodingToBitDepth(C.ENCODING_PCM_24BIT))
        assertEquals(24, pcmEncodingToBitDepth(C.ENCODING_PCM_24BIT_BIG_ENDIAN))
        assertEquals(24, pcmEncodingToBitDepth(AudioFormat.ENCODING_PCM_24BIT_PACKED))
        assertEquals(32, pcmEncodingToBitDepth(AudioFormat.ENCODING_PCM_32BIT))
        assertEquals(32, pcmEncodingToBitDepth(C.ENCODING_PCM_32BIT_BIG_ENDIAN))
        assertEquals(32, pcmEncodingToBitDepth(C.ENCODING_PCM_FLOAT))
        assertEquals(0, pcmEncodingToBitDepth(C.ENCODING_INVALID))
    }

    @Test fun codecNamesAndSummaries() {
        val names = mapOf(
            "audio/flac" to "FLAC", "audio/mpeg" to "MP3", "audio/mp4a-latm" to "AAC",
            "audio/raw" to "PCM", "audio/opus" to "OPUS", "audio/vorbis" to "OGG", "audio/alac" to "ALAC",
        )
        names.forEach { (mime, expected) -> assertEquals(expected, codecNameFromMime(mime)) }
        assertEquals("", codecNameFromMime(null))
        assertEquals("FLAC", codecNameFromMime("Audio/FLAC; codecs=flac"))
        assertFalse(AudioPathSnapshot().isHiRes())
        val path = AudioPathSnapshot("FLAC", 96000, 24, 2, outputSampleRateHz = 48000)
        assertTrue(path.isHiRes())
        assertEquals("FLAC · 96 kHz · 24 bit · 2 声道", path.sourceSummary())
        assertEquals("系统混音 · 48 kHz", path.outputSummary())
    }

    private val exact = MixerCandidate(C.ENCODING_PCM_16BIT, 44100, AudioFormat.CHANNEL_OUT_STEREO, true)
    private val high = exact.copy(encoding = C.ENCODING_PCM_32BIT)
    private val medium = exact.copy(encoding = C.ENCODING_PCM_24BIT)

    private fun select(vararg options: MixerCandidate) =
        selectBestBitPerfectCandidate(options.toList(), 44100, exact.encoding, exact.channelMask)

    @Test fun exactMixerFormatWins() {
        assertEquals(exact, select(high, medium, exact))
        assertEquals(medium, select(high.copy(channelMask = AudioFormat.CHANNEL_OUT_MONO), medium))
    }

    @Test fun promotesToHighestDepthButDoesNotTruncate() {
        assertEquals(high, select(medium, high))
        assertEquals(medium, select(medium))
        assertNull(selectBestBitPerfectCandidate(listOf(exact), 44100, medium.encoding, exact.channelMask))
    }

    @Test fun neverResamplesOrSelectsDefaultMixer() {
        assertNull(select(exact.copy(sampleRate = 48000), high.copy(isBitPerfect = false)))
        assertNull(select())
    }

    @Test fun floatConversionSaturatesAndDoesNotAdvanceInputBeforeWrite() {
        val input = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN)
        listOf(-2f, -0.5f, Float.NaN, 0f, 0.5f, 1.1f).forEach(input::putFloat)
        input.flip()
        val packed = UsbPcmConverter(C.ENCODING_PCM_FLOAT, 2, 3, 24).prepare(input)
        assertEquals(0, input.position())
        assertEquals(18, packed.remaining())
        val ints = UsbPcmConverter(C.ENCODING_PCM_24BIT, 2, 4, 32).prepare(packed)
        assertEquals(
            listOf(Int.MIN_VALUE, -1073741824, 0, 0, 1073741824, 0x7fffff00),
            List(6) { ints.int },
        )
        val full = UsbPcmConverter(C.ENCODING_PCM_FLOAT, 2, 4, 32).prepare(input)
        assertEquals(Int.MAX_VALUE, full.getInt(20))
    }

    @Test fun signAndPaddingArePreservedInFourByteSubframes() {
        val buffer = ByteBuffer.wrap(byteArrayOf(0, -128, -1, 127))
        val result = UsbPcmConverter(C.ENCODING_PCM_16BIT, 2, 4, 24).prepare(buffer)
        assertEquals(Int.MIN_VALUE, result.int)
        assertEquals(0x7fff0000, result.int)
    }
}
