package com.nckik.music.data

import com.nckik.music.audio.PlaybackUiState
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class HandoffPreviewTest {
    private fun track(id: String, row: Long = 0L, pin: String = "") =
        LocalTrack(id, "content://private/123", "第一首", "甲", "示例", 160.0,
            sourceId = id.trackSourceId(), offlineOwner = pin, queueEntryId = row)

    @Test fun privateAndMissingEntriesStayOnTheOriginalDevice() {
        val pin = "a".repeat(64)
        val lan = "lan:" + "c".repeat(24)
        val copy = track("pcfile:" + "e".repeat(64) + ":" + "c".repeat(24), pin = pin)
        val tracks = listOf(track("wd:remote"), copy, track("ne:15", 1), track("nd:remote"),
            track("ne:15", 2), track("local"), copy)
        val state = PlaybackUiState(queue = tracks, currentIndex = 4, isPlaying = true, positionSec = 7.5)
        val plan = state.phoneReview(pin)
        assertEquals(listOf(lan, "ne:15", "ne:15", lan), plan.payload.items.map { it.id })
        assertEquals(2, plan.payload.currentIndex)
        assertEquals(listOf(0, 3, 5), plan.skipped.map { it.index })
        assertEquals(listOf("private", "private", "local"), plan.skipped.map { it.reason })
        val sent = Json.encodeToString(plan.payload)
        for (text in listOf("private", "content:", "wd:", "nd:", "pcfile:", pin)) assertFalse(sent.contains(text))
        assertEquals(5, state.phoneReview("f".repeat(64)).skipped.size)
        val missing = state.phoneReview(pin, HandoffCheck("checked", setOf(lan)))
        assertEquals(1, missing.payload.currentIndex)
        assertFalse(plan.sameQueue(missing))
        assertFalse(state.copy(currentIndex = 1).phoneReview(pin, HandoffCheck(missing = setOf(lan))).allowed)
        assertFalse(state.copy(currentIndex = 0).phoneReview(pin).allowed)
        assertTrue(plan.sameQueue(state.copy(positionSec = 9.0).phoneReview(pin)))
        assertNotEquals(state.handoffMark(), state.copy(seekRevision = 9).handoffMark())
        assertNotEquals(state.handoffMark(), state.copy(queue = tracks.toMutableList().also {
            it[4] = tracks[2]
        }).handoffMark())
    }

    @Test fun largeQueuesKeepTheExactPlayingRowAndRejectBadSummaries() {
        val tracks = List(801) { track("ne:$it", it.toLong() + 1) }
        for (index in listOf(0, 20, 299, 300, 500, 799, 800)) {
            val state = PlaybackUiState(queue = tracks, currentIndex = index)
            val plan = state.phoneReview("")
            assertEquals(500, plan.payload.items.size)
            assertEquals(tracks[index].id, plan.current?.id)
            assertEquals(301, plan.omitted)
            assertEquals(index, plan.offset + plan.payload.currentIndex)
            assertThrows(IllegalArgumentException::class.java) { plan.copy(total = 2).validated() }
            assertThrows(IllegalArgumentException::class.java) {
                plan.copy(payload = plan.payload.copy(currentIndex = -1)).validated()
            }
        }
        val state = PlaybackUiState(queue = listOf(track("wd:test"), track("ne:15")), currentIndex = 1)
        val plan = state.phoneReview("")
        assertThrows(IllegalArgumentException::class.java) {
            plan.copy(skipped = listOf(HandoffSkip(1, "private"))).validated()
        }
        assertThrows(IllegalArgumentException::class.java) {
            plan.copy(payload = plan.payload.copy(items = listOf(LanHandoffItem("file:///hidden")))).validated()
        }
    }

    @Test fun encryptedDesktopCanPreviewReceiveAndPauseOnlyTheExpectedQueue() {
        val tools = File("../../player/tools")
        org.junit.Assume.assumeTrue(tools.resolve("../node_modules/node-forge").isDirectory)
        val process = ProcessBuilder("node", "lan-test-server.cjs").directory(tools).start()
        try {
            val link = LanLinkClient.parseAndValidatePairUrl(process.inputStream.bufferedReader().readLine())
            val target = LanLinkClient.enroll(link, "接力测试")
            assertTrue("handoff-preview" in LanLinkClient.fetchInfo(target).capabilities)
            val review = LanLinkClient.previewFromPc(target, true)
            assertEquals(3, review.payload.items.size)
            assertEquals(1, review.payload.currentIndex)
            assertEquals("private", review.skipped.single().reason)
            assertEquals(2.5, review.payload.positionSec, 0.0)
            val probe = LanLinkClient.checkHandoff(target, review.payload, true)
            assertEquals(review.revision, probe.revision)
            assertTrue(probe.missing.isEmpty())
            assertFalse(LanLinkClient.pauseHandoff(target, "expired"))
            assertTrue(LanLinkClient.sendReviewedHandoff(target, review))
            assertTrue(LanLinkClient.pauseHandoff(target, review.revision))
            val absent = "lan:" + "0".repeat(24)
            val result = LanLinkClient.checkHandoff(target,
                review.payload.copy(items = listOf(LanHandoffItem(absent))), true)
            assertEquals(setOf(absent), result.missing)
        } finally {
            process.outputStream.close()
            if (!process.waitFor(3, TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }
}
