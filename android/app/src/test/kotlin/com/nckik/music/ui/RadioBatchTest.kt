package com.nckik.music.ui

import com.nckik.music.data.LocalTrack
import com.nckik.music.sources.OnlineTrack
import com.nckik.music.sources.ResolvedStream
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class RadioBatchTest {
    private val song = LocalTrack("本地1", "file:///1", "夜晚", "歌手", "专辑", 180.0)
    @Test fun feedbackWaitsForStorageWithoutBlockingPlaybackCallbacks() = runBlocking {
        val gate = RadioWrites(this)
        val started = CompletableDeferred<Unit>()
        val release = java.util.concurrent.CountDownLatch(1)
        val events = mutableListOf<String>()
        val saving = launch(kotlinx.coroutines.Dispatchers.IO) {
            gate.transaction {
                started.complete(Unit)
                check(release.await(5, java.util.concurrent.TimeUnit.SECONDS))
                events.add("同步完成")
            }
        }
        started.await()
        val first = gate.edit { events.add("刚刚播放") }
        val second = gate.edit { events.add("不感兴趣") }
        val last = gate.edit { events.add("撤销") }
        kotlinx.coroutines.yield()
        try {
            assertFalse(first.isCompleted)
            assertTrue(events.isEmpty())
            events.add("更新播放进度")
        } finally { release.countDown() }
        for (job in listOf(saving, first, second, last)) job.join()
        assertEquals(listOf("更新播放进度", "同步完成", "刚刚播放", "不感兴趣", "撤销"), events)
        runCatching { gate.transaction { throw java.io.IOException("写入失败") } }
        gate.edit { events.add("重试成功") }.join()
        assertEquals("重试成功", events.last())
    }

    @Test fun sameRecordingAcrossSourcesKeepsSeparateLiveVersions() {
        assertEquals(song.radioIdentity(), song.copy(id="其他", artist=" 歌手 ").radioIdentity())
        assertNotEquals(song.radioIdentity(), song.copy(title="夜晚 (Live)").radioIdentity())
        assertNotEquals(song.radioIdentity(), song.copy(artist="另一位").radioIdentity())
        assertEquals(song.id,song.copy(artist="").radioIdentity())
    }
    @Test fun refillRechecksManualInsertsHistoryAndFeedback() {
        val live = song.copy(id = "现场", title = "夜晚 (Live)")
        val heard = song.copy(id = "已播", title = "日出")
        val disliked = song.copy(id = "排除", title = "日落")
        val same = song.copy(id = "另一音源", artist = " 歌手 ")
        val picks = listOf(same, heard, disliked, live, live.copy(id = "重复现场"))
        assertEquals(listOf(live), freshRadioTracks(picks, listOf(song),
            setOf(heard.radioIdentity())::contains, setOf(disliked.radioIdentity())::contains))
        assertTrue(freshRadioTracks(listOf(song), emptyList(), setOf(song.id)::contains, { false }).isEmpty())
        assertEquals(song.id, song.copy(artist = " 未知艺人 ").radioIdentity())
    }

    @Test fun synchronizedFeedbackOnlyPrunesAutomaticFutureRadioRows() {
        val automatic = song.copy(radioItem = true)
        val rows = listOf(automatic, automatic, automatic.copy(radioItem = false), automatic,
            automatic.copy(id = "ne:29"), automatic.copy(id = "ne:30"))
        val remove = com.nckik.music.audio.QueueEdits.pendingRadio(rows, 1, setOf("ne:29")) { it.id != "ne:30" }
        assertEquals(setOf(3), remove)
    }

    @Test fun cancelledScanKeepsCompletedRowsAndSkipsHealthyTracks() = runBlocking {
        var visible = emptyList<Inspection>()
        try {
            collectInspections(List(24) { song.copy(id = it.toString()) }, { visible = it }) { index, track ->
                if (index == 23) throw kotlinx.coroutines.CancellationException()
                Inspection(track, if (index == 0) emptySet() else setOf("缺封面", "缺译文"), "")
            }
            fail("应当传播取消")
        } catch (_: kotlinx.coroutines.CancellationException) {
            assertEquals(22, visible.size)
            assertEquals("22", visible.last().track.id)
            assertFalse(visible.last().needsLyrics(false))
            assertTrue(visible.last().needsLyrics(true))
        }
    }

    @Test fun translationPreviewRequiresNewTranslation() {
        val row = Inspection(song, setOf("缺译文"), "")
        val plain = com.nckik.music.sources.ResolvedLyrics(lrc = "[00:01]原文")
        assertFalse(row.acceptsLyrics(plain))
        assertTrue(row.acceptsLyrics(plain.copy(tr = "[00:01]译文")))
        assertTrue(row.copy(flags = setOf("缺歌词")).acceptsLyrics(plain))
    }

    @Test fun batchRequiresArtistTitleAndDuration() {
        val candidate = OnlineTrack("ne:5","netease","夜晚","歌手","专辑",183.0)
        assertEquals(100,healthScore(song,candidate))
        assertEquals(100, healthScore(song.copy(artist = "甲  乙"), candidate.copy(artist = "甲 乙")))
        assertTrue(healthScore(song.copy(artist = "未知艺人"), candidate.copy(artist = "未知艺人")) < 90)
        assertEquals(90,healthScore(song,candidate.copy(album="其他")))
        assertTrue(healthScore(song,candidate.copy(durationSec=184.0)) < 90)
        assertTrue(healthScore(song,candidate.copy(artist="未知")) < 90)
        assertTrue(healthScore(song,candidate.copy(title="夜晚 Remix")) < 90)
    }

    private fun row(n: Int) = OnlineTrack("ne:$n", "netease", "测试曲目$n")
    private fun group(vararg rows: OnlineTrack) = SourceResult(true, rows.toList())
    private val ok = SourceResult(true, ResolvedStream("https://example.org/test"))
    private val rejected = mutableSetOf<String>()
    private fun batch(
        initial: Boolean = true,
        resolve: suspend (LocalTrack) -> SourceResult<ResolvedStream> = { ok },
    ) = RadioBatch("netease", initial, setOf("ne:1", "ne:2"), rejected,
        { tracks -> tracks.take(RADIO_BATCH_SIZE).map { it.copy(radioItem = true) } }, resolve)

    @Test fun exhaustedDailyFallsThroughToFm() = runBlocking {
        val batch = batch()
        assertNull(batch.offer(group(row(1), row(2), row(3).copy(isTrial = true),
            row(4).copy(playable = false), row(5).copy(sourceId = "qq"))))
        val selected = batch.offer(group(row(2), row(6), row(6), row(7)))!!
        assertEquals(listOf("ne:6", "ne:7"), selected.map { it.id })
        assertTrue(selected.all { it.radioItem })
    }

    @Test fun skipsRestrictedAndTrialBeforeReplacingQueue() = runBlocking {
        val batch = batch {
            when (it.id) {
                "ne:3" -> SourceResult(false, code = SourceErrorCode.UNPLAYABLE)
                "ne:4" -> SourceResult(true, ResolvedStream("https://example.org/test", isTrial = true))
                else -> ok
            }
        }
        assertNull(batch.offer(group(row(3), row(4))))
        assertEquals(setOf("ne:3", "ne:4"), rejected)
        assertEquals("ne:5", batch.offer(group(row(3), row(5)))!!.single().id)
    }

    @Test fun refillMergesWithoutResolvingEveryTrack() = runBlocking {
        val batch = batch(false) { error("后台补歌不应预取整批地址") }
        assertNull(batch.offer(group(*(1..8).map(::row).toTypedArray())))
        val songs = batch.offer(group(*(6..24).map(::row).toTypedArray()))!!
        assertEquals(20, songs.map { it.id }.distinct().size)
        assertEquals("ne:3", songs.first().id)
    }

    @Test fun networkFailureKeepsPartialRefillAndDoesNotBlockSongs() = runBlocking {
        val batch = batch(false)
        batch.offer(group(row(3)))
        batch.offer(SourceResult(false, code = SourceErrorCode.NETWORK, message = "网络超时"))
        assertEquals("ne:3", batch.finish().single().id)
        assertTrue(rejected.isEmpty())
    }

    @Test fun expiredLoginDoesNotLookLikeExhaustion() = runBlocking {
        val failure = runCatching {
            batch().offer(SourceResult(false, code = SourceErrorCode.EXPIRED, message = "请重新登录"))
        }.exceptionOrNull()
        assertEquals("请重新登录", failure?.message)
        assertTrue(rejected.isEmpty())
    }

    @Test fun cancelDuringPreflightDoesNotBlockTrack() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val pending = CompletableDeferred<SourceResult<ResolvedStream>>()
        val batch = batch { started.complete(Unit); pending.await() }
        val job = launch { batch.offer(group(row(3))) }
        started.await()
        job.cancelAndJoin()
        assertTrue(rejected.isEmpty())
    }
}
