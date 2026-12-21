package com.nckik.music.data

import com.nckik.music.core.ListeningStats
import com.nckik.music.core.PlaylistCodec
import com.nckik.music.ui.StatsCardExporter
import com.nckik.music.ui.StatsCardStyle
import java.nio.file.Files
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ListeningStatsStoreTest {
    private fun tempStore(): Pair<AppPreferencesStore, java.io.File> {
        val dir = Files.createTempDirectory("nckik-stats-store-").toFile()
        return AppPreferencesStore(dir) to dir
    }

    @Test
    fun recordIdempotentBackupAndClear() {
        val (store, dir) = tempStore()
        try {
            val localTrack = LocalTrack(
                id = "content://media/external/audio/media/99",
                uri = "content://media/external/audio/media/99",
                title = "落日回声",
                artist = "Nckik",
                album = "Afterglow",
                durationSec = 218.0,
                sampleRate = 96_000,
                bitDepth = 24,
                codec = "FLAC",
            )
            val portableKey = store.portableStatsKey(localTrack)
            assertTrue("本地曲目必须脱敏为 local:<sha256>: $portableKey", portableKey.startsWith("local:") && portableKey.length == 70)
            assertFalse("绝不能保留 content:// 路径", portableKey.contains("content://"))

            val wdTrack = LocalTrack(
                id = "wd:https://user:pass@nas.local/music/secret/track.flac",
                uri = "",
                title = "私有曲目",
                artist = "A",
                album = "B",
                durationSec = 200.0,
                sourceId = "webdav",
            )
            val wdKey = store.portableStatsKey(wdTrack)
            assertTrue(wdKey.startsWith("wd:"))
            assertFalse(wdKey.contains("nas.local"))
            assertFalse(wdKey.contains("pass"))

            val ev1 = ListeningStats.PlayEvent(
                id = "and_1000_a",
                trackKey = portableKey,
                title = localTrack.title,
                artist = localTrack.artist,
                album = localTrack.album,
                source = "local",
                playedAt = 1_734_700_000_000L,
                listenedSec = 60,
                durationSec = 218,
                hiRes = true,
                lossless = true,
                codec = "FLAC",
                device = "android",
            )
            store.recordPlayEvent(ev1)
            // 同 eventId 续报更长时长，应幂等覆盖而非新增
            store.recordPlayEvent(ev1.copy(listenedSec = 218))
            val loaded = store.loadListeningStats()
            assertEquals(1, loaded.events.size)
            assertEquals(218, loaded.events[0].listenedSec)

            // 导出带统计的备份
            val backupWithStats = store.exportBackupJson(listOf(localTrack), includeStats = true)
            val decoded = PlaylistCodec.decodeBackup(backupWithStats)
            assertEquals(1, PlaylistCodec.backupSummary(decoded)["statsEvents"]?.jsonPrimitive?.int)
            assertFalse("备份文本绝不能包含原始 content:// 路径", backupWithStats.contains("content://"))

            // 导出不含统计的备份
            val backupNoStats = store.exportBackupJson(listOf(localTrack), includeStats = false)
            assertFalse("listeningStats" in PlaylistCodec.decodeBackup(backupNoStats))

            // 清空后导入备份恢复，且再次导入严格幂等
            store.clearListeningStats()
            assertEquals(0, store.loadListeningStats().events.size)

            store.importBackupJson(backupWithStats, listOf(localTrack))
            assertEquals(1, store.loadListeningStats().events.size)
            store.importBackupJson(backupWithStats, listOf(localTrack))
            assertEquals(1, store.loadListeningStats().events.size)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun reportCardStylesRestrictedToPureWhiteAndBlack() {
        assertEquals(listOf("white", "black"), StatsCardStyle.entries.map { it.id })
        assertEquals(listOf("白色", "黑色"), StatsCardStyle.entries.map { it.label })
    }

    @Test
    fun sourceBarWidthAllocationNeverProducesNegativeSegments() {
        val widths = StatsCardExporter.allocateSourceBarWidths(listOf(0.998, 0.001, 0.001), 864f, 8f)
        assertEquals(3, widths.size)
        assertTrue("每段宽度均必须为正且不少于最小宽度: ${widths.toList()}", widths.all { it >= 8f - 1e-3f })
        assertEquals(864f, widths.sum(), 1e-2f)

        val tangents = StatsCardExporter.computeMonotoneTangents(floatArrayOf(100f, 100f, 20f, 100f), 0f)
        assertTrue("零间距不能产生 NaN", tangents.all { it.isFinite() && it == 0f })
    }
}
