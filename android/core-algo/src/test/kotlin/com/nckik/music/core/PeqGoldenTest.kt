package com.nckik.music.core

import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test

class PeqGoldenTest {
    @Test
    fun configLimits() {
        val raw = PeqConfig(
            presets = List(25) { PeqPreset("p$it", "长".repeat(61)) },
            devicePresets = (0..64).associate { it.toString() + "长".repeat(81) to "flat" },
        )
        val safe = Peq.normalizePeqConfig(raw)
        assertEquals(24, safe.presets.size)
        assertEquals(60, safe.presets.first().name.length)
        assertEquals(64, safe.devicePresets.size)
        assertEquals(80, safe.devicePresets.keys.first().length)
        assertEquals(safe, Peq.normalizePeqConfig(codecJson.encodeToJsonElement(raw).jsonObject))
    }

    @Test
    fun peqFixtures() = verifyFixture("peq") { operation, args ->
        fun sampleRate() = args.getOrNull(1)?.jsonPrimitive?.double ?: 48000.0
        fun preset() = codecJson.decodeFromJsonElement<PeqPreset>(args[0])
        when (operation) {
            "normalizePeqConfig" -> codecJson.encodeToJsonElement(Peq.normalizePeqConfig(args[0].jsonObject))
            "parseAutoEqText" -> codecJson.encodeToJsonElement(Peq.parseAutoEqText(
                args[0].jsonPrimitive.content, args.getOrNull(1)?.jsonPrimitive?.content ?: "AutoEQ",
            ))
            "exportAutoEqText" -> {
                val text = Peq.exportAutoEqText(preset())
                assertEquals(preset(), Peq.parseAutoEqText(text).preset)
                JsonPrimitive(text)
            }
            "computeBiquadCoeffs" -> codecJson.encodeToJsonElement(Peq.computeBiquadCoeffs(
                codecJson.decodeFromJsonElement<PeqBand>(args[0]), sampleRate(),
            ))
            "sampleFrequencyResponse" -> codecJson.encodeToJsonElement(Peq.sampleFrequencyResponse(
                preset(), sampleRate(), args.getOrNull(2)?.jsonArray?.map { it.jsonPrimitive.double } ?: Peq.DEFAULT_RESPONSE_FREQS,
            ))
            "computeHeadroomAnalysis" -> codecJson.encodeToJsonElement(Peq.computeHeadroomAnalysis(preset(), sampleRate()))
            "resolveEffectivePeq" -> codecJson.encodeToJsonElement(Peq.resolveEffectivePeq(
                codecJson.decodeFromJsonElement<PeqConfig>(args[0]), args[1].jsonPrimitive.content,
                args[2].jsonPrimitive.boolean, args[3].jsonPrimitive.boolean,
            ))
            else -> error("未知 PEQ 操作 $operation")
        }
    }
}
