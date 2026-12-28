package com.nckik.music.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PracticeRangeTest {
    @Test fun changingSpeedDoesNotOverrideDevicePreference() {
        for (preference in UsbExclusiveMode.entries) {
            for (rate in listOf(.5f, .95f, 1.05f, 1.25f, 2f)) {
                assertTrue(practiceOutput(rate, preference) == UsbExclusiveMode.Off)
            }
            assertTrue(practiceOutput(1f, preference) == preference)
        }
    }

    @Test fun respectsEndAndMinimumLength() {
        assertTrue(validPracticeRange(1000, 1400, 1400))
        assertTrue(validPracticeRange(0, null, 400))
        assertFalse(validPracticeRange(1001, null, 1400))
        assertFalse(validPracticeRange(1000, 1399, 1400))
        assertFalse(validPracticeRange(0, 1401, 1400))
        assertFalse(validPracticeRange(-1, 400, 1400))
    }

    @Test fun unknownDurationAllowsOnlyReset() {
        assertTrue(validPracticeRange(null, null, Long.MIN_VALUE))
        assertFalse(validPracticeRange(0, null, Long.MIN_VALUE))
        assertFalse(validPracticeRange(null, 500, 1400))
    }
}
