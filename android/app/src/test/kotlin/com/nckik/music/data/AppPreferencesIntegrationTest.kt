package com.nckik.music.data

import com.nckik.music.core.ListeningStats
import com.nckik.music.core.PeqConfig
import com.nckik.music.core.PeqPreset
import com.nckik.music.core.PeqBand
import com.nckik.music.audio.DesktopLyricConfig
import com.nckik.music.audio.UnplayableTrackAction
import com.nckik.music.core.PlaylistCodec
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AppPreferencesIntegrationTest {
    @get:Rule val directory = TemporaryFolder()
    private val store get() = AppPreferencesStore(directory.root)
    @Test
    fun mergeDesktopAndPhoneListeningTimeOnce() {
        val local = ListeningStats.PlayEvent("and1", "ne:12", "测试", source = "netease",
            playedAt = 1734700800000, listenedSec = 40, durationSec = 90, device = "android")
        store.recordPlayEvent(local)
        val desktop = local.copy(id = "win1", trackKey = "ne:11", listenedSec = 61, device = "windows")
        val incoming = ListeningStats.StatsStore(events = listOf(local, desktop))
        repeat(2) { store.mergeListeningStats(incoming) }
        assertEquals(101, store.loadListeningStats().events.sumOf { it.listenedSec })
    }

    @Test
    fun clearHistorySurvivesRestartAndLateSync() {
        val fixture = Json.parseToJsonElement(File("../../player/core/fixtures/daily-294.json").readText())
        val old = ListeningStats.normalizeStatsStore(fixture).events.first { it.id == "record294_0" }
            .copy(playedAt = System.currentTimeMillis() - 60000)
        store.recordPlayEvent(old)
        val cleared = store.clearListeningStats()
        val fresh = old.copy(id = "new_record295", playedAt = cleared.updatedAt + 1000)
        val remote = ListeningStats.StatsStore(events = listOf(old, fresh))
        val reboot = store
        assertTrue(reboot.recordPlayEvent(old).events.isEmpty())
        assertEquals(listOf(fresh), reboot.mergeListeningStats(remote).events)
        val first = requireNotNull(reboot.statsReview.value)
        assertEquals(1, first.count)
        reboot.mergeListeningStats(remote)
        assertEquals(null, reboot.reviewHistory(first.token, true))
        reboot.reviewHistory(requireNotNull(reboot.statsReview.value).token, false)
        assertEquals(1, store.loadListeningStats().events.size)
        reboot.mergeListeningStats(remote)
        reboot.reviewHistory(requireNotNull(reboot.statsReview.value).token, true)
        assertEquals(2, reboot.mergeListeningStats(remote).events.size)
        assertEquals(null, reboot.statsReview.value)
        reboot.clearListeningStats()
        reboot.mergeListeningStats(remote.copy(events = listOf(old, fresh.copy(playedAt = System.currentTimeMillis() + 3600000))))
        val stale = requireNotNull(reboot.statsReview.value)
        assertEquals(2, stale.count)
        reboot.clearListeningStats()
        assertEquals(null, reboot.reviewHistory(stale.token, true))
        assertTrue(store.loadListeningStats().events.isEmpty())
    }

    @Test
    fun startupMigratesLegacyRadioWithoutOverwritingExplicitChoice() {
        val settings = File(directory.root, "settings.json")
        assertFalse(store.loadSettings().startupAutoplay)
        settings.writeText("""{"radioEnabled":true}""")
        val radio = store.loadSettings()
        assertTrue(radio.startupAutoplay && radio.radioEnabled)
        store.saveSettings(radio.copy(startupAutoplay = false))
        assertFalse(store.loadSettings().startupAutoplay)
        assertTrue(store.loadSettings().radioEnabled)
        settings.writeText("""{"radioEnabled":false}""")
        store.saveSettings(store.loadSettings().copy(startupAutoplay = true))
        assertTrue(store.loadSettings().startupAutoplay)
        assertFalse(store.loadSettings().radioEnabled)
    }

    @Test
    fun resumeUsesExactDuplicateAndRejectsStalePositions() {
        val local = LocalTrack("cue", "content://local/test", "测试", "甲", "合辑", 150.0,
            startSec = 30.0, endSec = 180.0, queueEntryId = 77)
        val online = local.copy(id = "ne:1", sourceId = "netease", uri = "https://example.invalid/secret", coverUrl = "secret")
        val artwork = online.copy(coverUrl = "https://example.invalid/album.jpg?token=secret")
        val covers = ResumeQueue(listOf(artwork, artwork.copy(id = "nd:1")), ResumePosition("art", 0, "ne:1", 0, "seq")).forStorage()
        assertEquals("https://example.invalid/album.jpg", covers.tracks[0].coverUrl)
        assertEquals(null, covers.tracks[1].coverUrl)
        val point = ResumePosition("first", 2, local.id, 83000, "shuffle")
        val queue = ResumeQueue(listOf(local, online, local), point)
        assertEquals(null, store.loadResume())
        store.saveResume(queue, true)
        val saved = requireNotNull(store.loadResume())
        assertEquals(point, saved.position)
        assertEquals(point, saved.withPosition(point.copy(positionMs = Long.MAX_VALUE))?.position)
        assertEquals(point, saved.withPosition(point.copy(playMode = "broken"))?.position)
        assertEquals(null, saved.copy(position = point.copy(revision = "")).withPosition(null))
        assertEquals(0L, saved.tracks[2].queueEntryId)
        assertEquals(30.0, saved.tracks[2].startSec)
        assertFalse(File(directory.root, "resume_queue.json").readText().contains("secret"))
        store.saveResume(queue.copy(position = point.copy(positionMs = 87000)), false)
        assertEquals(87000L, store.loadResume()?.position?.positionMs)
        store.saveResume(queue.copy(position = point.copy(revision = "new")), true)
        assertEquals(83000L, store.loadResume()?.position?.positionMs)
        assertEquals(null, queue.copy(position = point.copy(index = 1)).withPosition(null))
        store.clearResume()
        assertEquals(null, store.loadResume())
    }

    @Test
    fun radioOptInIsLocalAndSurvivesRestart() {
        assertFalse(store.loadSettings().radioEnabled)
        assertEquals("follow", store.loadSettings().radioSource)
        store.saveSettings(AppSettingsState(radioEnabled = true, radioSource = "qq"))
        assertTrue(store.loadSettings().radioEnabled)
        assertEquals("qq", store.loadSettings().radioSource)
    }

    @Test
    fun peqBackupRestoresCustomBandsAndDeviceMemory() {
        val preset = PeqPreset("studio", "监听", -3.5, listOf(
            PeqBand("PK", 1200.0, 3.0, 1.25), PeqBand("LSQ", 90.0, -2.0, enabled = false),
        ))
        val config = PeqConfig(true, false, preset.id, listOf(preset),
            mapOf("usb · dac" to preset.id, "扬声器" to "vocal_clear"))
        store.saveSettings(AppSettingsState(peq = config.copy(devicePresets =
            mapOf(" USB  · DAC " to preset.id, "扬声器" to "vocal_clear", "无效" to "missing"))))
        assertEquals(config, store.loadSettings().peq)
        val backup = store.exportBackupJson(emptyList())
        store.saveSettings(AppSettingsState())
        store.importBackupJson(backup, emptyList())
        assertEquals(config, store.loadSettings().peq)
    }

    private val custom = AppSettingsState(
        themeMode = "light",
        customFontName = "本地专用字体",
        customFontFile = "custom_923841.ttf",
        customFontRevision = 783646292022L,
        desktopLyrics = DesktopLyricConfig(
            true, true, .31f, 1.2f, .25f, false, false, sungColor = "#F472B6", unsungColor = "#1C1F26",
        ),
        lyricShowTranslation = false,
        lyricOffsets = mapOf("ne:7" to .3, "qq:abcdefgh" to -1.5),
    ).withTrackAction(UnplayableTrackAction.Skip)

    @Test
    fun oldSettingsKeepExistingValuesAndUseLegacySwitch() {
        File(directory.root, "settings.json").writeText(
            """{"themeMode":"light","autoFallback":false,"safFolderUris":["content://old"],"unknown":123}""",
        )
        val legacy = store.loadSettings()
        assertEquals(AppSettingsState(themeMode = "light", autoFallback = false, safFolderUris = listOf("content://old")), legacy)
        assertEquals(UnplayableTrackAction.Skip, legacy.trackAction)
        assertEquals(UnplayableTrackAction.Fallback, AppSettingsState().trackAction)
        assertEquals("", legacy.unplayableAction)
        assertEquals(DesktopLyricConfig(), legacy.desktopLyrics)
        assertTrue(legacy.lyricShowTranslation)
        assertTrue(legacy.lyricOffsets.isEmpty())
    }

    @Test
    fun legacyDesktopLyricsKeepExplicitBackgroundAndDefaultMissingColors() {
        val file = File(directory.root, "settings.json")
        file.writeText("""{"desktopLyrics":{"enabled":true,"locked":true,"bgAlpha":0.56,"twoLine":false}}""")
        assertEquals(DesktopLyricConfig(enabled = true, locked = true, bgAlpha = .56f, twoLine = false),
            store.loadSettings().desktopLyrics)
        file.writeText("""{"desktopLyrics":{"enabled":true,"yFraction":0.35}}""")
        val config = store.loadSettings().desktopLyrics
        assertEquals(DesktopLyricConfig(enabled = true, yFraction = .35f, bgAlpha = 0f), config)
        assertEquals("", config.sungColor)
        assertEquals("", config.unsungColor)
    }

    @Test
    fun desktopColorsNormalizeOnReadAndCanBeResetIndependently() {
        File(directory.root, "settings.json").writeText(
            """{"desktopLyrics":{"sungColor":"f472b6","unsungColor":"bad"}}""",
        )
        assertEquals(DesktopLyricConfig(sungColor = "#F472B6"), store.loadSettings().desktopLyrics)
        store.saveSettings(custom.copy(desktopLyrics = custom.desktopLyrics.copy(unsungColor = " 1c1f26 ")))
        assertEquals(custom, store.loadSettings())
        val reset = custom.desktopLyrics.copy(sungColor = "")
        store.saveDesktopLyrics(reset) { true }
        assertEquals(custom.copy(desktopLyrics = reset), store.loadSettings())
    }

    @Test
    fun settingsRoundTripAndExplicitActionRepairsTheLegacyFlag() {
        store.saveSettings(custom.copy(autoFallback = true))
        assertEquals(custom, store.loadSettings())
        store.saveSettings(custom.copy(unplayableAction = "fallback"))
        assertEquals(custom.withTrackAction(UnplayableTrackAction.Fallback), store.loadSettings())
    }

    @Test
    fun overlayWritesArePartialNormalizedAndIgnoreStaleUpdates() {
        store.saveSettings(custom)
        val dragged = custom.desktopLyrics.copy(yFraction = 2f, fontScale = .2f, bgAlpha = -.5f)
        store.saveDesktopLyrics(dragged) { true }
        store.saveDesktopLyrics(DesktopLyricConfig()) { false }
        assertEquals(custom.copy(desktopLyrics = dragged.copy(yFraction = .88f, fontScale = .8f, bgAlpha = 0f)), store.loadSettings())
    }

    @Test
    fun exportNeverContainsLocalFontMetadataAndImportsCannotReplaceIt() {
        store.saveSettings(custom)
        val backup = store.exportBackupJson(emptyList())
        val theme = store.exportThemeJson()
        for (text in listOf(backup, theme)) {
            for (privateField in listOf(
                "customFontName", "customFontFile", "customFontRevision",
                custom.customFontName, custom.customFontFile, custom.customFontRevision.toString(),
            )) assertFalse(text.contains(privateField))
        }
        val exported = Json.parseToJsonElement(backup).jsonObject.getValue("settings").jsonObject
        assertEquals(JsonPrimitive(false), exported["autoSourceFallback"])
        assertEquals(JsonPrimitive(false), exported["lyricTrans"])
        val injected = backup.replace("\"settings\":{", "\"settings\":{\"customFontFile\":\"other.ttf\",\"customFontName\":\"外部\",\"customFontRevision\":5,")
        store.saveSettings(custom.withTrackAction(UnplayableTrackAction.Fallback).copy(lyricShowTranslation = true, lyricOffsets = emptyMap()))
        store.importBackupJson(injected, emptyList())
        store.importThemeJson(theme)
        val restored = store.loadSettings()
        assertEquals(custom.customFontFile, restored.customFontFile)
        assertEquals(custom.customFontName, restored.customFontName)
        assertEquals(custom.customFontRevision, restored.customFontRevision)
        assertEquals(custom.desktopLyrics, restored.desktopLyrics)
        assertEquals(custom.lyricOffsets, restored.lyricOffsets)
        assertFalse(restored.lyricShowTranslation)
        assertFalse(restored.autoFallback)
        assertEquals("skip", restored.unplayableAction)
    }

    @Test
    fun backupPrefersExplicitActionAndDiscardsUnknownValues() {
        for (action in listOf("fallback", "skip")) {
            val backup = PlaylistCodec.createBackup("2.0.0", 1, buildJsonObject {
                put("unplayableAction", action)
                put("autoSourceFallback", action != "fallback")
            })
            store.importBackupJson(backup.toString(), emptyList())
            assertEquals(action, store.loadSettings().unplayableAction)
            val exported = decodeAndroidBackup(store.exportBackupJson(emptyList())).getValue("settings").jsonObject
            assertEquals(JsonPrimitive(action), exported["unplayableAction"])
            assertEquals(JsonPrimitive(action == "fallback"), exported["autoSourceFallback"])
        }
        val invalid = PlaylistCodec.createBackup("2.0.0", 1, buildJsonObject {
            put("unplayableAction", "repeat")
            put("autoSourceFallback", true)
        })
        assertFalse("unplayableAction" in invalid.getValue("settings").jsonObject)
        store.importBackupJson(invalid.toString(), emptyList())
        assertEquals("fallback", store.loadSettings().unplayableAction)
    }

    @Test
    fun oldBackupCanSwitchBothWaysWithoutErasingOtherOffsets() {
        store.saveSettings(custom)
        for (enabled in listOf(true, false)) {
            val backup = PlaylistCodec.createBackup("1.0", 1, buildJsonObject { put("autoSourceFallback", enabled) })
            store.importBackupJson(backup.toString(), emptyList())
            val saved = store.loadSettings()
            assertEquals(enabled, saved.autoFallback)
            assertEquals(if (enabled) "fallback" else "skip", saved.unplayableAction)
            assertEquals(custom.lyricOffsets, saved.lyricOffsets)
            val exported = decodeAndroidBackup(store.exportBackupJson(emptyList())).getValue("settings").jsonObject
            assertEquals(JsonPrimitive(enabled), exported["autoSourceFallback"])
        }
    }

    @Test
    fun adjustmentsMoveToTheEndAndSurviveDiskRoundTrip() {
        val entries = (1..201).associate { "ne:$it" to 1.24 }
        store.saveSettings(custom.copy(lyricOffsets = entries))
        val first = store.loadSettings().lyricOffsets
        assertEquals(200, first.size)
        assertEquals("ne:2", first.keys.first())
        assertEquals(1.2, first.getValue("ne:2"), 0.0)
        val recent = mergeLyricOffsets(first, mapOf("ne:2" to 40.0, "ne:202" to -40.0))
        store.saveSettings(custom.copy(lyricOffsets = recent))
        val result = store.loadSettings().lyricOffsets
        assertEquals(200, result.size)
        assertFalse("ne:3" in result)
        assertEquals(listOf("ne:2", "ne:202"), result.keys.toList().takeLast(2))
        assertEquals(15.0, result.getValue("ne:2"), 0.0)
        assertEquals(-15.0, result.getValue("ne:202"), 0.0)
        assertFalse("ne:2" in mergeLyricOffsets(result, mapOf("ne:2" to 0.0)))
    }

    @Test
    fun oversizedBackupMergesTheMostRecentTwoHundredNormalizedValues() {
        store.saveSettings(custom)
        val backup = PlaylistCodec.createBackup("1.0", 1, buildJsonObject {
            put("lyricOffsets", buildJsonObject {
                for (id in 1..205) put("ne:$id", 1.28)
                put("ne:206", 20)
                put("ne:207", -20)
            })
        })
        store.importBackupJson(backup.toString(), emptyList())
        val offsets = store.loadSettings().lyricOffsets
        assertEquals(200, offsets.size)
        assertEquals("ne:8", offsets.keys.first())
        assertEquals(1.3, offsets.getValue("ne:8"), 0.0)
        assertEquals(15.0, offsets.getValue("ne:206"), 0.0)
        assertEquals(-15.0, offsets.getValue("ne:207"), 0.0)
        val exported = decodeAndroidBackup(store.exportBackupJson(emptyList())).getValue("settings").jsonObject
        assertEquals(200, exported.getValue("lyricOffsets").jsonObject.size)
    }

    @Test
    fun localOffsetsUseFingerprintsAndOnlyRebindUniqueLibraryMatches() {
        val path = "content://media/external/audio/media/42"
        val track = LocalTrack(path, path, "本地歌曲", "歌手", "专辑", 123.0)
        store.saveSettings(custom.copy(lyricOffsets = mapOf(path to -.27, "content://unknown" to 2.0)))
        val backup = store.exportBackupJson(listOf(track))
        assertFalse(backup.contains("content://"))
        val restored = track.copy(id = "content://media/new/5")
        store.saveSettings(AppSettingsState())
        store.importBackupJson(backup, listOf(restored))
        assertEquals(mapOf(restored.id to -.3), store.loadSettings().lyricOffsets)
        store.saveSettings(AppSettingsState())
        store.importBackupJson(backup, listOf(track, restored))
        val portable = store.loadSettings().lyricOffsets
        assertTrue(portable.keys.single().matches(Regex("local:[a-f0-9]{64}")))
        assertEquals(mapOf(path to -.3), PlaylistCodec.bindBackupLyricOffsets(portable, store.backupLibrary(listOf(track))))
    }
}
