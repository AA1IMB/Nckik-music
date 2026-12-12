package com.nckik.music.data

import com.nckik.music.audio.resolvePlaybackLyrics
import com.nckik.music.sources.LyricSearchCandidate
import com.nckik.music.sources.OnlineTrack
import com.nckik.music.sources.ResolvedLyrics
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LyricMatchStoreTest {
    @get:Rule val folder = TemporaryFolder()

    private val lyrics = ResolvedLyrics(
        lrc = "[00:01.00]逐字", tr = "[00:01.00]翻译",
        yrc = "[1200,800](1200,400,0)逐(1600,400,0)字", matchedSource = "netease",
    )
    private val candidate = LyricSearchCandidate(OnlineTrack("123", "netease", "歌名", "艺人"), "网易云", 1.0, true)
    private val local = "content://library/../album#2"
    private val online = "bilibili:123"

    @Test
    fun roundTripIncludesMetadataAndAllPayloads() {
        val store = LyricMatchStore(folder.root)
        assertNull(store.load(local))
        store.saveMatch(local, lyrics, candidate)
        store.saveCleared(online)
        val afterRestart = LyricMatchStore(folder.root)
        val saved = checkNotNull(afterRestart.load(local))
        assertEquals(lyrics, saved.lyrics)
        assertEquals("123", saved.candidateId)
        assertEquals("歌名", saved.candidateTitle)
        assertEquals("艺人", saved.candidateArtist)
        assertEquals("网易云", saved.sourceLabel)
        assertTrue(saved.updatedAtMs > 0)
        assertFalse(saved.cleared)
        assertTrue(afterRestart.load(online)!!.cleared)
        assertEquals(2, folder.root.walk().count { it.isFile })
    }

    @Test
    fun overwriteClearReapplyAndRemoveSurviveRestart() {
        val store = LyricMatchStore(folder.root)
        store.saveMatch(online, lyrics, candidate)
        val replacement = ResolvedLyrics(lrc = "[00:02]新词")
        store.saveMatch(online, replacement)
        assertEquals(replacement, store.load(online)!!.lyrics)
        assertNull(store.load(online)!!.candidateId)
        store.saveCleared(online)
        val cleared = LyricMatchStore(folder.root).load(online)!!
        assertTrue(cleared.cleared)
        assertEquals(ResolvedLyrics(), cleared.lyrics)
        store.saveMatch(online, lyrics)
        assertFalse(store.load(online)!!.cleared)
        store.remove(online)
        store.remove(online)
        assertFalse(store.hasEntry(online))
        assertNull(LyricMatchStore(folder.root).load(online))
    }

    @Test
    fun restartKeepsAccessOrderIncludingClearedRecords() {
        val store = LyricMatchStore(folder.root, capacity = 2)
        store.saveCleared(local)
        store.saveMatch(online, lyrics)
        assertTrue(store.load(local)!!.cleared)
        val afterRestart = LyricMatchStore(folder.root, capacity = 2)
        afterRestart.saveMatch("第三首", lyrics)
        assertTrue(afterRestart.hasEntry(local))
        assertFalse(afterRestart.hasEntry(online))
        assertTrue(afterRestart.hasEntry("第三首"))
    }

    @Test
    fun corruptRecordDoesNotHideOtherSongs() {
        val store = LyricMatchStore(folder.root)
        store.saveMatch(local, lyrics)
        folder.root.walk().single { it.isFile }.writeText("{")
        store.saveMatch(online, lyrics)
        assertNull(store.load(local))
        assertEquals(lyrics, store.load(online)!!.lyrics)
    }

    @Test
    fun generatedSidecarIsNotReimportedAsOriginalAfterRestore() {
        val exported = LocalLibraryScanner.exportedSidecar(lyrics.lrc)
        assertNull(LocalLibraryScanner.originalSidecar(exported))
        assertEquals(lyrics.lrc, LocalLibraryScanner.originalSidecar(lyrics.lrc))
        val edited = exported.replace("逐字", "手工修订")
        assertEquals(edited, LocalLibraryScanner.originalSidecar(edited))
    }

    @Test
    fun memoryIncludingExplicitClearSkipsDiskAndNetwork() = runBlocking {
        for (lines in listOf(emptyList(), listOf(LyricLine(t = 2.0, text = "内存")))) {
            val result = resolvePlaybackLyrics(lines, { error("不应读盘") }, 60.0, true,
                { error("不应加载原词") }, { error("不应联网") })
            assertEquals(lines, result.lines)
            assertTrue(result.remembered)
        }
    }

    @Test
    fun savedMatchAppliesCueOffsetOnceAndPreservesTranslationOffline() = runBlocking {
        LyricMatchStore(folder.root).saveMatch(local, lyrics)
        val store = LyricMatchStore(folder.root)
        val result = resolvePlaybackLyrics(null, { store.load(local) }, 30.0, false,
            { error("不应加载原词") }, { error("不应联网") })
        assertTrue(result.remembered)
        assertFalse(result.automatic)
        val line = result.lines.single()
        assertEquals("逐字", line.text)
        assertEquals("翻译", line.tr)
        assertEquals(31.2, line.t, .001)
        assertEquals(31.6, line.chars!!.last().t0, .001)
        assertEquals(32.0, line.chars!!.last().t1, .001)
    }

    @Test
    fun clearedStopsFallbackUntilDefaultIsRestored() = runBlocking {
        LyricMatchStore(folder.root).saveCleared(online)
        val store = LyricMatchStore(folder.root)
        val original = listOf(LyricLine(t = 1.0, text = "原词"))
        val muted = resolvePlaybackLyrics(null, { store.load(online) }, 0.0, true,
            { error("不应加载原词") }, { error("不应自动匹配") })
        assertTrue(muted.remembered)
        assertTrue(muted.lines.isEmpty())
        store.remove(online)
        val restored = resolvePlaybackLyrics(null, { store.load(online) }, 0.0, true,
            { original }, { error("原词优先") })
        assertEquals(original, restored.lines)
        assertFalse(restored.remembered)
        assertFalse(restored.automatic)
    }

    @Test
    fun automaticLyricsOnlyWhenEnabledAndNoOtherChoiceExists() = runBlocking {
        val auto = listOf(LyricLine(t = 1.0, text = "自动"))
        val enabled = resolvePlaybackLyrics(null, { null }, 0.0, true, { emptyList() }, { auto })
        assertTrue(enabled.automatic)
        assertEquals(auto, enabled.lines)
        val disabled = resolvePlaybackLyrics(null, { null }, 0.0, false, { emptyList() }, { error("不应联网") })
        assertTrue(disabled.lines.isEmpty())
        assertFalse(disabled.automatic)
    }
}
