package com.nckik.music.audio

import com.nckik.music.data.toPlayableTrack
import com.nckik.music.sources.OnlineTrack
import com.nckik.music.sources.ResolvedStream
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceResult
import com.nckik.music.sources.StreamResolver
import com.nckik.music.sources.StreamSelection
import com.nckik.music.storage.MusicSourceId
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UnplayableTrackPolicyTest {
    @Test
    fun explicitActionOverridesLegacyFlag() {
        assertEquals(UnplayableTrackAction.Skip, UnplayableTrackAction.fromSetting("skip", true))
        assertEquals(UnplayableTrackAction.Fallback, UnplayableTrackAction.fromSetting("fallback", false))
        for (action in UnplayableTrackAction.entries) {
            assertEquals(action, UnplayableTrackAction.fromSetting(action.id))
        }
    }

    @Test
    fun missingOrUnknownActionUsesLegacyFlagAndDefaultsToFallback() {
        for (raw in listOf(null, "", "  ", "unknown", "SKIP")) {
            assertEquals(UnplayableTrackAction.Fallback, UnplayableTrackAction.fromSetting(raw))
            assertEquals(UnplayableTrackAction.Fallback, UnplayableTrackAction.fromSetting(raw, true))
            assertEquals(UnplayableTrackAction.Skip, UnplayableTrackAction.fromSetting(raw, false))
        }
    }

    @Test
    fun invalidPositionOrSingleTrackStopsWithoutReadingQueue() {
        val guard = UnplayableSkipGuard()
        for ((size, index) in listOf(0 to 0, 1 to 0, 3 to -1, 3 to 3)) {
            val decision = guard.onUnplayable(size, index, null, "loop") { error("不应访问队列") }
            assertEquals(SkipDecision.Stop("当前曲目无法播放"), decision)
        }
    }

    @Test
    fun repeatOneStopsImmediately() {
        val decision = UnplayableSkipGuard().onUnplayable(3, 1, "b", "one") { error("不应查找下一首") }
        assertEquals(SkipDecision.Stop("单曲循环曲目无法播放，已停止"), decision)
    }

    @Test
    fun sequentialPlaybackStopsAtEndEvenWithUntriedEarlierTracks() {
        val guard = UnplayableSkipGuard()
        assertEquals(SkipDecision.SkipTo(2), guard.onUnplayable(3, 1, "1", "seq") { it.toString() })
        assertEquals(SkipDecision.Stop("队列后续曲目均无法播放"), guard.onUnplayable(3, 2, "2", "seq") { it.toString() })
    }

    @Test
    fun loopWrapsAndResetMakesFailedPositionsAvailableAgain() {
        val guard = UnplayableSkipGuard()
        fun fail(index: Int) = guard.onUnplayable(3, index, "重复", "loop") { "重复" }
        assertEquals(SkipDecision.SkipTo(0), fail(2))
        assertEquals(SkipDecision.SkipTo(1), fail(0))
        guard.reset()
        assertEquals(SkipDecision.SkipTo(2), fail(1))
    }

    @Test
    fun stalePlayerIdDoesNotReopenAFailedQueuePosition() {
        val guard = UnplayableSkipGuard()
        val ids = listOf("a", "b")
        assertEquals(SkipDecision.SkipTo(1), guard.onUnplayable(2, 0, "旧曲目", "loop", trackIdAt = ids::get))
        val decision = guard.onUnplayable(2, 1, "b", "loop", trackIdAt = ids::get)
        assertEquals(SkipDecision.Stop("当前队列曲目均无法播放，已停止"), decision)
    }

    @Test
    fun shufflePrefersPlayerOrderThenWalksPastFailures() {
        val guard = UnplayableSkipGuard()
        fun fail(index: Int, next: Int) =
            guard.onUnplayable(5, index, index.toString(), "shuffle", next) { it.toString() }
        assertEquals(SkipDecision.SkipTo(3), fail(0, 3))
        assertEquals(SkipDecision.SkipTo(4), fail(3, 3))
        assertEquals(SkipDecision.SkipTo(1), fail(4, 0))
        assertEquals(SkipDecision.SkipTo(2), fail(1, 5))
        assertEquals(SkipDecision.Stop("当前队列曲目均无法播放，已停止"), fail(2, -1))
    }

    @Test
    fun everyStartingPositionStopsWithinOnePassEvenWithDuplicateOrMissingIds() {
        for (mode in listOf("loop", "shuffle")) {
            for (size in 2..12) {
                for (start in 0 until size) {
                    val guard = UnplayableSkipGuard()
                    val visited = mutableSetOf<Int>()
                    val ids = List(size) { if (it % 2 == 0) "重复" else null }
                    var index = start
                    repeat(size) { step ->
                        assertTrue(visited.add(index))
                        val decision = guard.onUnplayable(size, index, ids[index], mode, start, ids::get)
                        if (step == size - 1) {
                            assertEquals(SkipDecision.Stop("当前队列曲目均无法播放，已停止"), decision)
                        } else {
                            assertTrue(decision is SkipDecision.SkipTo)
                            index = (decision as SkipDecision.SkipTo).index
                        }
                    }
                }
            }
        }
    }

    @Test
    fun noticeNamesTheSkippedTrack() {
        assertEquals("已跳过不可播放曲目：《晴天》", buildSkippedTrackNotice("晴天"))
    }

    private val original = OnlineTrack("ne:1", "netease", "晴天")
    private val alternate = original.copy(id = "qq:12345678", sourceId = "qq")
    private val full = ResolvedStream("https://audio.example.org/full.mp3")
    private val trial = ResolvedStream("https://audio.example.org/trial.mp3", isTrial = true)
    private val failure = SourceResult<ResolvedStream>(false, code = SourceErrorCode.NETWORK, message = "取流失败")
    private val streams = mutableMapOf(original.id to failure, alternate.id to SourceResult(true, full))
    private var matches = listOf(alternate)
    private val searches = mutableListOf<OnlineTrack>()
    private val requests = mutableListOf<Pair<String, String>>()
    private val resolver = StreamResolver(
        resolveStream = { track, quality ->
            requests += track.id to quality
            streams.getValue(track.id)
        },
        findS2Fallback = { track ->
            searches += track
            SourceResult(true, matches)
        },
        sourceFor = { track -> MusicSourceId.entries.single { it.id == track.sourceId } },
    )

    private fun assertUnplayable(result: SourceResult<StreamSelection>) {
        assertFalse(result.ok)
        assertNull(result.data)
        assertEquals(SourceErrorCode.UNPLAYABLE, result.code)
        assertTrue(result.message.isNotBlank())
    }

    @Test
    fun skipNeverSearchesForMissingFailedInvalidOrTrialStreams() = runBlocking {
        val track = original.toPlayableTrack()
        val responses = listOf(
            failure, SourceResult(true), SourceResult(true, ResolvedStream("")), SourceResult(true, trial),
        )
        for (response in responses) {
            streams[original.id] = response
            assertUnplayable(resolver.resolveStreamWithAction(track, "high", UnplayableTrackAction.Skip))
            assertUnplayable(resolver.resolveStreamWithFallback(track, "high", autoFallback = false))
        }
        assertTrue(searches.isEmpty())
        assertEquals(List(responses.size * 2) { original.id to "high" }, requests)
    }

    @Test
    fun explicitSourceDoesNotFallback() = runBlocking {
        val track = original.toPlayableTrack().copy(sourceLocked = true)
        streams[original.id] = failure
        assertUnplayable(resolver.resolveStreamWithFallback(track, "high", autoFallback = true))
        assertTrue(searches.isEmpty())
    }

    @Test
    fun radioKeepsNetworkFailureDistinctFromTrial() = runBlocking {
        val track = original.toPlayableTrack().copy(radioItem = true)
        streams[original.id] = SourceResult(false, code = SourceErrorCode.NETWORK)
        assertEquals(SourceErrorCode.NETWORK, resolver.resolveStreamWithAction(track, "high", UnplayableTrackAction.Skip).code)
        streams[original.id] = SourceResult(true, trial)
        assertUnplayable(resolver.resolveStreamWithAction(track, "high", UnplayableTrackAction.Skip))
        assertTrue(searches.isEmpty())
    }

    @Test
    fun skipAlsoHonorsUnplayableAndTrialTrackMetadata() = runBlocking {
        streams[original.id] = SourceResult(true, full)
        for (track in listOf(original.copy(playable = false), original.copy(isTrial = true))) {
            val result = resolver.resolveStreamWithAction(track.toPlayableTrack(), "high", UnplayableTrackAction.Skip)
            assertUnplayable(result)
        }
        assertTrue(searches.isEmpty())
    }

    @Test
    fun completePrimaryStreamAlwaysWinsWithoutSearching() = runBlocking {
        streams[original.id] = SourceResult(true, full.copy(url = "http://audio.example.org/full.mp3"))
        for (action in UnplayableTrackAction.entries) {
            val result = resolver.resolveStreamWithAction(original.toPlayableTrack(), "high", action)
            assertEquals(SourceResult(true, StreamSelection(full)), result)
        }
        assertTrue(searches.isEmpty())
    }

    @Test
    fun fallbackAfterFailedPrimarySkipsResolvedTrialAndPreservesQuality() = runBlocking {
        val trialCandidate = alternate.copy(id = "qq:87654321")
        streams[trialCandidate.id] = SourceResult(true, trial)
        matches = listOf(trialCandidate, alternate)
        val result = resolver.resolveStreamWithAction(
            original.toPlayableTrack(), "lossless", UnplayableTrackAction.Fallback,
        )
        assertEquals(SourceResult(true, StreamSelection(full, MusicSourceId.QQ)), result)
        assertEquals(listOf(original.id), searches.map { it.id })
        assertEquals(listOf(original.id, trialCandidate.id, alternate.id).map { it to "lossless" }, requests)
    }

    @Test
    fun legacyFallbackReplacesTrialWithFullStream() = runBlocking {
        streams[original.id] = SourceResult(true, trial)
        matches = listOf(alternate.copy(id = "qq:87654321", isTrial = true), alternate)
        val result = resolver.resolveStreamWithFallback(original.toPlayableTrack(), "high", autoFallback = true)
        assertEquals(SourceResult(true, StreamSelection(full, MusicSourceId.QQ)), result)
        assertEquals(1, searches.size)
        assertEquals(listOf(original.id to "high", alternate.id to "high"), requests)
    }

    @Test
    fun exhaustedFallbackKeepsOnlyAnAvailableOriginalTrial() = runBlocking {
        streams[alternate.id] = SourceResult(true, trial)
        val track = original.toPlayableTrack()
        assertUnplayable(resolver.resolveStreamWithAction(track, "high", UnplayableTrackAction.Fallback))
        streams[original.id] = SourceResult(true, trial)
        val result = resolver.resolveStreamWithAction(track, "high", UnplayableTrackAction.Fallback)
        assertEquals(SourceResult(true, StreamSelection(trial)), result)
        assertEquals(2, searches.size)
    }
}
