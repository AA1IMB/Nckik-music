package com.nckik.music.core

import java.io.File
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue

internal val fixtureJson = Json { allowSpecialFloatingPointValues = true }

internal fun assertGolden(actual: JsonElement, expected: JsonElement, tolerance: Double?, path: String) {
    when (expected) {
        is JsonArray -> {
            assertTrue("$path 应为数组，实际为 $actual", actual is JsonArray)
            actual as JsonArray
            assertEquals("$path 数组长度", expected.size, actual.size)
            for (index in expected.indices) assertGolden(actual[index], expected[index], tolerance, "$path.$index")
        }
        is JsonObject -> {
            assertTrue("$path 应为对象，实际为 $actual", actual is JsonObject)
            actual as JsonObject
            assertEquals("$path 对象字段", expected.keys, actual.keys)
            for ((key, value) in expected) assertGolden(actual.getValue(key), value, tolerance, "$path.$key")
        }
        is JsonPrimitive -> {
            val expectedNumber = expected.takeUnless { it.isString }?.doubleOrNull
            if (expectedNumber == null) {
                assertEquals(path, expected, actual)
                return
            }
            val actualNumber = (actual as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
            val equal = actualNumber != null && if (tolerance != null && tolerance != 0.0 && !tolerance.isNaN()) {
                kotlin.math.abs(actualNumber - expectedNumber) <= tolerance
            } else {
                actualNumber.compareTo(expectedNumber) == 0
            }
            assertTrue("$path 预期 $expected，实际 $actual", equal)
        }
    }
}

internal fun verifyFixture(
    module: String,
    afterCase: (String, String, JsonArray, JsonElement) -> Unit = { _, _, _, _ -> },
    run: (String, JsonArray) -> JsonElement,
) {
    val fixturesDir = File(System.getProperty("nckik.fixtures.dir") ?: "../player/core/fixtures")
    val fixture = fixtureJson.parseToJsonElement(fixturesDir.resolve("$module.json").readText()).jsonObject
    assertEquals("$module 向量格式版本", 1, fixture.getValue("version").jsonPrimitive.int)
    for (item in fixture.getValue("cases").jsonArray) {
        val vector = item.jsonObject
        val name = vector.getValue("name").jsonPrimitive.content
        val operation = vector.getValue("operation").jsonPrimitive.content
        val args = vector.getValue("args").jsonArray
        val path = "$module · $name · $operation"
        val error = vector["error"]?.jsonPrimitive?.takeIf { it.isString }?.content
        if (!error.isNullOrEmpty()) {
            val exception = assertThrows(path, Exception::class.java) { run(operation, args) }
            assertTrue("$path 预期异常包含「$error」，实际为「${exception.message}」", exception.message.orEmpty().contains(error))
        } else {
            val actual = run(operation, args)
            val tolerance = vector["tolerance"]?.jsonPrimitive?.doubleOrNull
            assertGolden(actual, vector.getValue("expected"), tolerance, path)
            afterCase(path, operation, args, actual)
        }
    }
}

internal inline fun <reified T> goldenJson(value: T): JsonElement =
    fixtureJson.parseToJsonElement(fixtureJson.encodeToString(value))
