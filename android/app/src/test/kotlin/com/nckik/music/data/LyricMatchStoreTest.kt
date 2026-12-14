package com.nckik.music.data

import com.nckik.music.audio.resolvePlaybackLyrics
import com.nckik.music.core.PlaylistCodec
import com.nckik.music.sources.LyricSearchCandidate
import com.nckik.music.sources.OnlineTrack
import com.nckik.music.sources.ResolvedLyrics
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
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

    @Test
    fun exportImportBindingsAndLazyCandidateResolutionWork() = runBlocking {
        val sourceStore = LyricMatchStore(folder.root)
        val bilTrack = "bil:BV1xx411c7mD:1001"
        val prefixedCandidate = LyricSearchCandidate(OnlineTrack("ne:123456", "netease", "歌名", "艺人"), "网易云", 1.0, true)
        sourceStore.saveMatch(local, lyrics, prefixedCandidate)
        sourceStore.saveCleared(bilTrack)
        val exported = sourceStore.exportBindings()
        assertEquals(JsonPrimitive("ne:123456"), exported[local]?.jsonObject?.get("key"))
        assertEquals(JsonPrimitive(true), exported[bilTrack]?.jsonObject?.get("disabled"))

        val targetStore = LyricMatchStore(folder.newFolder("imported"))
        targetStore.importBindings(exported)
        val imported = checkNotNull(targetStore.load(local))
        assertEquals("ne:123456", imported.candidateId)
        assertTrue(imported.lyrics.lrc.isEmpty())
        assertTrue(checkNotNull(targetStore.load(bilTrack)).cleared)

        val lazyResult = resolvePlaybackLyrics(
            override = null,
            remembered = { targetStore.load(local) },
            offset = 0.0,
            autoMatch = false,
            original = { error("命中导入绑定时不应回退原词") },
            automatic = { error("不应触发自动匹配") },
            resolveCandidate = { binding ->
                assertEquals("ne:123456", binding.candidateId)
                targetStore.saveResolvedForBinding(local, binding, lyrics)
                listOf(LyricLine(t = 1.2, text = "逐字", tr = "翻译"))
            },
        )
        assertTrue(lazyResult.remembered)
        assertEquals("逐字", lazyResult.lines.single().text)
        assertEquals(lyrics, targetStore.load(local)?.lyrics)
    }

    @Test
    fun staleLazyWritebackDoesNotOverwriteNewerClearOrRebind() {
        val store = LyricMatchStore(folder.root)
        val importedBinding = buildJsonObject {
            put(local, buildJsonObject {
                put("key", "ne:123456")
                put("saveTr", false)
                put("updatedAt", 100L)
            })
        }
        val updated = store.importBindings(importedBinding)
        assertEquals(setOf(local), updated)
        val staleSnapshot = checkNotNull(store.load(local))
        assertFalse(staleSnapshot.saveTr)
        assertEquals(JsonPrimitive(false), store.exportBindings()[local]?.jsonObject?.get("saveTr"))

        // 模拟联网期间用户主动清除该曲目配词：过期懒加载回写必须被拒绝。
        store.saveCleared(local)
        assertEquals(BindingSaveResult.STALE, store.saveResolvedForBinding(local, staleSnapshot, lyrics))
        assertTrue(checkNotNull(store.load(local)).cleared)

        // 同时间戳但 saveTr 从 true 改为 false 时，旧快照回写同样必须判为过期。
        val newerTs = System.currentTimeMillis() + 10_000L
        val withTr = buildJsonObject {
            put(local, buildJsonObject {
                put("key", "ne:123456")
                put("saveTr", true)
                put("updatedAt", newerTs)
            })
        }
        store.importBindings(withTr)
        val snapshotWithTr = checkNotNull(store.load(local))
        val withoutTrSameTs = buildJsonObject {
            put(local, buildJsonObject {
                put("key", "ne:123456")
                put("saveTr", false)
                put("updatedAt", newerTs)
            })
        }
        store.importBindings(withoutTrSameTs)
        assertEquals(BindingSaveResult.STALE, store.saveResolvedForBinding(local, snapshotWithTr, lyrics))
        assertFalse(checkNotNull(store.load(local)).saveTr)
    }

    @Test
    fun legacyRecordWithoutTrackIdExportsViaKnownIdsAndPostScanRebindsWithoutEvictingOthers() {
        val store = LyricMatchStore(folder.root)
        val track = LocalTrack(
            id = local, uri = local, title = "旧曲", artist = "歌手", album = "专辑", durationSec = 200.0,
        )
        val library = listOf(buildJsonObject {
            put("path", track.id)
            put("title", track.title)
            put("artist", track.artist)
            put("album", track.album)
            put("duration", track.durationSec)
        })
        // 写入不含 trackId 的旧版记录，验证导出时可通过 knownTrackIds 反查并补全。
        store.saveMatch(local, lyrics, LyricSearchCandidate(OnlineTrack("ne:888", "netease", "旧曲", "歌手"), "网易云", 1.0, true))
        val legacyFile = folder.root.walk().single { it.isFile }
        legacyFile.writeText(legacyFile.readText().replace("\"trackId\":\"$local\",", ""))
        val exported = store.exportBindings(listOf(local))
        assertEquals(JsonPrimitive("ne:888"), exported[local]?.jsonObject?.get("key"))

        // 模拟满容量（capacity = 2）时先有一条无关曲目和一条待重绑指纹，扫描重绑不得误淘汰无关曲目。
        val portable = PlaylistCodec.portableLyricBindings(exported, library)
        val fullStore = LyricMatchStore(folder.newFolder("post_scan"), capacity = 2)
        val otherTrack = "bil:BV1xx411c7mD:2002"
        fullStore.saveMatch(otherTrack, lyrics)
        fullStore.importBindings(portable)
        assertNull(fullStore.load(local))
        val recordedOut = linkedSetOf<String>()
        val reboundIds = fullStore.rebindLocalBindings(library, recordedOut)
        assertEquals(setOf(local), reboundIds)
        assertEquals(setOf(local), recordedOut)
        assertEquals("ne:888", fullStore.load(local)?.candidateId)
        assertTrue("满容量键迁移不应误删无关曲目", fullStore.hasEntry(otherTrack))
    }
}
