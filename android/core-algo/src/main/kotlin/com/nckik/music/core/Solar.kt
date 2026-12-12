package com.nckik.music.core

import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import kotlinx.serialization.Serializable
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.sin
import kotlin.math.tan

object Solar {
    private const val RAD = Math.PI / 180
    private const val MINUTE_MS = 60_000.0
    private const val DAY_MS = 86_400_000.0
    private const val DATE_LIMIT_MS = 8_640_000_000_000_000.0

    @Serializable
    data class SunTimes(val rise: Double?, val set: Double?)

    /** 时区偏移与 Date.getTimezoneOffset() 同号，东八区为 -480。 */
    fun sunTimes(
        lat: Double,
        lon: Double,
        date: Instant = Instant.now(),
        tzOffsetMin: Number = systemOffset(date),
    ): SunTimes {
        val offset = tzOffsetMin.toDouble()
        val localMillis = dateMillis(date) - offset * MINUTE_MS
        if (!(abs(localMillis) <= DATE_LIMIT_MS && abs(lat) <= 90 && abs(lon) <= 180)) {
            return SunTimes(null, null)
        }
        val day = Instant.ofEpochMilli(localMillis.toLong()).atOffset(ZoneOffset.UTC).dayOfYear
        val lngHour = lon / 15
        val sinLat = sin(lat * RAD)
        val cosLat = cos(lat * RAD)

        fun eventHour(rise: Boolean): Double? {
            val t = day + ((if (rise) 6 else 18) - lngHour) / 24
            val anomaly = 0.9856 * t - 3.289
            val longitude = wrap(
                anomaly + 1.916 * sin(anomaly * RAD) + 0.020 * sin(2 * anomaly * RAD) + 282.634,
                360.0,
            )
            val ascension = wrap(atan(0.91764 * tan(longitude * RAD)) / RAD, 360.0)
            val quadrant = floor(longitude / 90) - floor(ascension / 90)
            val raHour = (ascension + quadrant * 90) / 15
            val sinDec = 0.39782 * sin(longitude * RAD)
            val cosDec = cos(asin(sinDec))
            val cosH = (cos(90.833 * RAD) - sinDec * sinLat) / (cosDec * cosLat)
            if (cosH > 1 || cosH < -1) return null
            val h = acos(cosH) / RAD
            val meanTime = (if (rise) 360 - h else h) / 15 + raHour - 0.06571 * t - 6.622
            return wrap(meanTime - lngHour - offset / 60, 24.0)
        }

        return SunTimes(eventHour(true), eventHour(false))
    }

    fun resolveAutoThemeMode(
        lat: Double,
        lon: Double,
        date: Instant = Instant.now(),
        tzOffsetMin: Number = systemOffset(date),
    ): String {
        val (rise, set) = sunTimes(lat, lon, date, tzOffsetMin)
        if (rise == null || set == null) return "dark"
        val hour = wrap(dateMillis(date) - tzOffsetMin.toDouble() * MINUTE_MS, DAY_MS) / (60 * MINUTE_MS)
        val daylight = if (rise <= set) hour >= rise && hour < set else hour >= rise || hour < set
        return if (daylight) "light" else "dark"
    }

    fun formatSunHour(hour: Double?): String {
        if (hour == null || !hour.isFinite() || hour < 0 || hour >= 24) return "--:--"
        val minutes = Math.round(hour * 60)
        return "${minutes / 60}:${(minutes % 60).toString().padStart(2, '0')}"
    }

    private fun wrap(value: Double, period: Double): Double = ((value % period) + period) % period

    private fun dateMillis(date: Instant): Double {
        if (abs(date.epochSecond) > DATE_LIMIT_MS / 1000 + 1) return Double.NaN
        return date.toEpochMilli().toDouble().takeIf { abs(it) <= DATE_LIMIT_MS } ?: Double.NaN
    }

    private fun systemOffset(date: Instant): Double =
        if (dateMillis(date).isNaN()) Double.NaN
        else -ZoneId.systemDefault().rules.getOffset(date).totalSeconds / 60.0
}
