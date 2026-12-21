package com.nckik.music.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ThemeAndCodecTest {
    @Test
    fun peqBackup() {
        val dirty = obj("""
            {"peq":{"enabled":true,"bypassBitPerfect":"false","activePresetId":" test ","secret":"private",
             "presets":[{"id":"test","name":" A\u0000 ","preamp":99,"path":"private",
             "bands":[{"type":"HS","freq":99999,"gain":-40,"q":50,"extra":true},{"type":"LP"}]}],
             "devicePresets":{"  USB  DAC ":"test","bad":"missing"}}}
        """)
        val safe = """
            {"enabled":true,"bypassBitPerfect":true,"activePresetId":"test",
             "presets":[{"id":"test","name":"A","preamp":12,
             "bands":[{"enabled":true,"type":"HSQ","freq":20000,"gain":-24,"q":20}]}],
             "devicePresets":{"usb dac":"test"}}
        """
        val backup = PlaylistCodec.createBackup("2.1.0", 1000, dirty)
        assertJson(safe, backup.child("settings").child("peq"))
        assertJson("""{"usb dac":{"peqPresetId":"test","updatedAt":0}}""", backup.child("settings").child("deviceProfiles"))
        assertJson(safe, PlaylistCodec.decodeBackup(backup.toString()).child("settings").child("peq"))
        fun decode(settings: JsonObject) = PlaylistCodec.decodeBackup(JsonObject(backup + ("settings" to settings)).toString())
        assertJson(safe, decode(dirty).child("settings").child("peq"))
        assertThrows(IllegalArgumentException::class.java) { decode(obj("""{"peq":[]}""")) }
        assertFalse("peq" in PlaylistCodec.createBackup("1", 0).child("settings"))
    }

    private fun parse(text: String): JsonElement = Json.parseToJsonElement(text)
    private fun obj(text: String): JsonObject = parse(text).jsonObject
    private fun JsonObject.value(key: String): String = getValue(key).jsonPrimitive.content
    private fun JsonObject.child(key: String): JsonObject = getValue(key).jsonObject
    private fun JsonObject.rows(key: String): List<JsonObject> = getValue(key).jsonArray.map { it.jsonObject }
    private fun assertJson(expected: String, actual: JsonElement) = assertGolden(actual, parse(expected), null, "")

    @Test
    fun themeFixtures() = verifyFixture("theme") { operation, args ->
        val options = args.getOrNull(1) as? JsonObject
        when (operation) {
            "normalizeCustomTheme" -> codecJson.encodeToJsonElement(
                CustomTheme.serializer(),
                Theme.normalizeCustomTheme(args[0], options?.get("stripLocal")?.jsonPrimitive?.booleanOrNull == true),
            )
            "resolveThemeTokens" -> codecJson.encodeToJsonElement(
                ResolvedThemeTokens.serializer(),
                Theme.resolveThemeTokens(
                    args[0], options?.get("resolvedMode")?.jsonPrimitive?.contentOrNull,
                    options?.get("coverAccent")?.jsonPrimitive?.contentOrNull,
                ),
            )
            "encodeThemeFile" -> parse(Theme.encodeThemeFile(args[0], args[1].jsonPrimitive.content))
            "decodeThemeFile" -> codecJson.encodeToJsonElement(
                CustomTheme.serializer(), Theme.decodeThemeFile(args[0].jsonPrimitive.content),
            )
            else -> error("未知主题测试操作 $operation")
        }
    }

    @Test
    fun rhythmMigrationAndValidation() {
        fun decode(rhythm: String) = Theme.decodeThemeFile(
            """{"schema":"nckik-theme","version":1,"theme":{"rhythm":$rhythm}}""",
        ).rhythm
        val defaults = Theme.DEFAULT_CUSTOM_THEME.rhythm
        for (style in listOf("off", "ambient", "bars", "ring")) {
            val raw = """{"enabled":true,"style":"$style"}"""
            val expected = defaults.copy(
                enabled = true, effects = RhythmEffects(style == "ambient", style == "bars", style == "ring"),
            )
            assertEquals(expected, decode(raw))
            assertEquals(expected, Theme.normalizeCustomTheme(obj("""{"rhythm":$raw}""")).rhythm)
        }
        assertEquals(RhythmEffects(false, false, false), decode(
            """{"style":"ambient","effects":{"ambient":false,"bars":false,"ring":false}}""",
        ).effects)
        assertEquals(RhythmEffects(true, true, true), decode(
            """{"style":"off","effects":{"ambient":true,"bars":true,"ring":true}}""",
        ).effects)
        assertEquals(defaults.copy(barScale = 0.5, barOpacity = 0.1, intensity = 0.0, smoothing = 0.0), decode(
            """{"barsMode":"compact","barScale":0.5,"barOpacity":0.1,"intensity":0,"smoothing":0}""",
        ))
        assertEquals(defaults.copy(barsMode = "backdrop", barScale = 2.0, barOpacity = 1.0, intensity = 1.5, smoothing = 1.0), decode(
            """{"barsMode":"backdrop","barScale":2,"barOpacity":1,"intensity":1.5,"smoothing":1}""",
        ))
        val invalid = listOf(
            """{"effects":null}""" to "effects",
            """{"effects":[]}""" to "effects",
            """{"effects":{"ambient":true}}""" to "effects",
            """{"effects":{"ambient":true,"bars":true,"ring":true,"extra":true}}""" to "未知字段",
            """{"effects":{"ambient":true,"bars":true,"ring":"true"}}""" to "ring",
            """{"style":"invalid","effects":{"ambient":true,"bars":true,"ring":true}}""" to "style",
            """{"barsMode":"cover"}""" to "barsMode",
            """{"barOpacity":0.099}""" to "barOpacity",
            """{"barOpacity":1.001}""" to "barOpacity",
            """{"barOpacity":"0.5"}""" to "barOpacity",
            """{"intensity":-1}""" to "intensity",
            """{"smoothing":1.01}""" to "smoothing",
        )
        for ((raw, field) in invalid) {
            assertTrue(assertThrows(IllegalArgumentException::class.java) { decode(raw) }.message.orEmpty().contains(field))
        }
        assertThrows(IllegalArgumentException::class.java) {
            Theme.decodeThemeFile("""{"schema":"nckik-theme","version":1,"theme":{},"extra":true}""")
        }
        for (raw in listOf("""{"radius":014}""", """{"cover3d":FALSE}""", """{"preset":default}""", "{\"fontFamily\":\"\n\"}")) {
            val error = assertThrows(IllegalArgumentException::class.java) {
                Theme.decodeThemeFile("""{"schema":"nckik-theme","version":1,"theme":$raw}""")
            }
            assertTrue(error.message.orEmpty().contains("JSON 无效"))
        }
    }

    @Test
    fun portableThemeAndContrast() {
        val theme = CustomTheme(
            fontFamily = "Noto Sans SC", radius = 9.0, cover3d = true, bgImage = """C:\图片\封面.png""",
            fontFile = "/字体/本机.ttf", rhythm = RhythmConfig(effects = RhythmEffects(true, true, true), barsMode = "backdrop"),
        )
        val exported = Theme.encodeThemeFile(theme, "1.6.1")
        val fields = obj(exported).child("theme")
        assertFalse("fontFile" in fields)
        assertFalse("bgImage" in fields)
        assertEquals(theme.copy(bgImage = "", fontFile = ""), Theme.decodeThemeFile(exported))
        assertEquals(listOf("default", "oled", "warm-paper", "mist"), Theme.THEME_PRESETS.keys.toList())
        val samples = Theme.THEME_PRESETS.keys.map { CustomTheme(preset = it) } + (0..255).map { grey ->
            CustomTheme(preset = "custom", customBase = Palette.rgb2hex(grey, grey, grey),
                customPanel = if (grey < 128) "#ffffff" else "#000000")
        }
        for (mode in listOf("light", "dark")) {
            for (sample in samples) {
                val tokens = Theme.resolveThemeTokens(sample, mode, "#ff3b30")
                assertTrue(tokens.toString(), Palette.contrast(tokens.fg, tokens.base) >= 4.5)
                assertTrue(tokens.toString(), Palette.contrast(tokens.fg, tokens.panel) >= 4.5)
                assertTrue(tokens.toString(), Palette.contrast(tokens.acInk, tokens.fg) >= Palette.INK_MIN_FG)
                assertTrue(tokens.toString(), Palette.contrast(tokens.acInk, tokens.base) >= Palette.INK_MIN_BG)
            }
        }
    }

    @Test
    fun playlistFormatsAndPaths() {
        val local = """C:\音乐\一 #1.flac"""
        val stamp = "2026-01-02T03:04:05.000Z"
        val items = PlaylistCodec.normalizePlaylistFileItems(parse("""
            [{"id":"C:\\音乐\\一 #1.flac","title":"一,「A」 - B","artist":"张 & 李","duration":"180.5","coverUrl":"https://img.example/封面?x=1"},
             {"id":"ne:12","title":"远方\n下句","artist":"甲\r\n乙","album":"精选","duration":-1},{"id":"ne:12"},{"id":"bad\u0000path"},null]
        """).jsonArray)
        assertEquals(listOf(local, "ne:12"), items.map { it.value("id") })
        val json = PlaylistCodec.encodePlaylist(items, "json", stamp)
        assertEquals("1", obj(json).value("version"))
        assertEquals(stamp, obj(json).value("exportedAt"))
        assertEquals(items, PlaylistCodec.decodePlaylist("\ufeff$json", "json"))
        assertThrows(IllegalArgumentException::class.java) { PlaylistCodec.decodePlaylist("""{"version":2,"items":[]}""", "json") }
        val m3u = PlaylistCodec.encodePlaylist(items, "m3u8")
        assertTrue(m3u.startsWith("#EXTM3U\n"))
        for (format in listOf("m3u", "m3u8")) {
            val rows = PlaylistCodec.decodePlaylist("\ufeff$m3u", format, """C:\歌单\播放.m3u8""")
            assertEquals(listOf(local, "ne:12"), rows.map { it.value("id") })
            assertEquals(listOf("一,「A」 - B", "远方 下句"), rows.map { it.value("title") })
            assertEquals(listOf("张 & 李", "甲 乙"), rows.map { it.value("artist") })
            assertEquals(listOf(180.5, 0.0), rows.map { it.value("duration").toDouble() })
        }
        val windows = PlaylistCodec.decodePlaylist(listOf(
            "#EXTM3U", "#EXTINF:42,甲 - 相对路径", "# comment", "", """..\音乐\春天.flac""",
            "file:///C:/Music/%E6%AD%8C%20%23.flac", "https://example.test/skip.mp3",
            "file:///C:/encoded%2fskip", """\\server\share\夜.mp3""", "qq:abcdefgh",
            "file:///C:/Music/disc.cue#nckik-cue-track=2",
        ).joinToString("\r\n"), "m3u", """C:\用户\歌单\播放.m3u""")
        assertEquals(listOf("""C:\用户\音乐\春天.flac""", """C:\Music\歌 #.flac""", """\\server\share\夜.mp3""",
            "qq:abcdefgh", """C:\Music\disc.cue"""), windows.map { it.value("id") })
        assertEquals(listOf("相对路径", "歌 #", "夜", "qq:abcdefgh", "disc"), windows.map { it.value("title") })
        val posix = PlaylistCodec.decodePlaylist(
            "../音频/甲.ogg\n/file.ogg\nfile:///file.ogg\n../../../../root.flac", "m3u", "/sdcard/歌单/list.m3u",
        )
        assertEquals(listOf("/sdcard/音频/甲.ogg", "/file.ogg", "/root.flac"), posix.map { it.value("id") })
        val custom = PlaylistCodec.decodePlaylist("local.flac\nfile:///virtual.flac", "m3u", "/lists/one.m3u",
            PlaylistCodec.PlaylistPaths({ _, file -> "$file/virtual.flac" }, { file, id -> "$file/$id" }, { "宿主标题" }))
        assertEquals(listOf("/lists/one.m3u/local.flac", "/lists/one.m3u/virtual.flac"), custom.map { it.value("id") })
        assertTrue(custom.all { it.value("title") == "宿主标题" })
        val cuePath = requireNotNull(Cue.cueTrackPath("/sdcard/disc.cue", 2))
        assertEquals(cuePath, PlaylistCodec.decodePlaylist("file://$cuePath", "m3u").single().value("id"))
    }

    @Test
    fun backupRoundTripAndAndroidRebinding() {
        val localPath = """C:\音乐\一 #1.flac"""
        val local = obj("""{"path":"C:\\音乐\\一 #1.flac","title":"本地","artist":"歌手","duration":80}""")
        val source = obj("""
            {"favorites":[{"id":"C:\\音乐\\一 #1.flac","title":"本地","coverUrl":"https://img.example/a.png?token=test#frag","albumMid":"C:\\私有\\专辑"},
             {"id":"ne:12","title":"网易云","coverUrl":"data:image/png;base64,AA=="}],
             "playlists":[{"id":"C:\\私密歌单","name":"跨源","tracks":[{"id":"ne:12"},{"id":"bil:BV1234567890"}]}],
             "sourceFallbacks":{"C:\\音乐\\一 #1.flac":{"targetId":"bil:BV1234567890"},"C:\\不在库中.flac":{"targetId":"bil:BV1234567890"}}}
        """)
        val settings = obj("""
            {"playMode":"one","muted":true,"volume":4,"sinkId":"device01","cookie":"private_sample","watchDirs":["C:\\私有"],
             "lyricOffsets":{"C:\\音乐\\一 #1.flac":2,"ne:12":30},"dlyrStyle":{"fontSize":100},
             "keyMap":{"next":"invalid/key","prev":"Alt+Left"},"customTheme":{"preset":"mist","bgImage":"C:\\私有\\背景.webp",
             "fontFile":"C:\\私有\\字体.woff2","rhythm":{"enabled":true,"style":"ring"}}}
        """)
        val backup = PlaylistCodec.createBackup("1.5.0", 1000, settings, source, listOf(local))
        val exported = backup.child("settings")
        assertEquals(setOf("shuffle", "repeat", "muted", "volume", "lyricOffsets", "dlyrStyle", "keyMap", "customTheme"), exported.keys)
        assertJson("""{"ne:12":15}""", exported.child("lyricOffsets"))
        assertEquals("42", exported.child("dlyrStyle").value("fontSize"))
        assertEquals("Alt+Left", exported.child("keyMap").value("prev"))
        assertEquals("Control+Alt+Right", exported.child("keyMap").value("next"))
        assertEquals("one", exported.value("repeat"))
        assertEquals("false", exported.value("shuffle"))
        assertEquals(1.0, exported.value("volume").toDouble(), 0.0)
        assertFalse("bgImage" in exported.child("customTheme"))
        assertFalse("fontFile" in exported.child("customTheme"))
        assertJson("""{"ambient":false,"bars":false,"ring":true}""", exported.child("customTheme").child("rhythm").child("effects"))
        val lists = backup.child("userLists")
        val portable = lists.rows("favorites").first()
        assertEquals("https://img.example/a.png", portable.value("coverUrl"))
        assertFalse("albumMid" in portable)
        assertFalse("coverUrl" in lists.rows("favorites")[1])
        val id = portable.value("id")
        assertEquals("local:e9ba6e0148da2e5c46620c504ded971555f222a2eb5a1c6897cecacb6179d4e7", id)
        assertEquals("pl_c27c8c94c68c40b229c1d7301ba78733290edde9296a3fcec702bb3fd8e12a80", lists.rows("playlists").single().value("id"))
        assertEquals(setOf(id), lists.child("sourceFallbacks").keys)
        val decoded = PlaylistCodec.decodeBackup("\ufeff$backup")
        assertEquals(JsonObject(backup - setOf("schema", "version")), decoded)
        assertJson("""{"appVersion":"1.5.0","exportedAt":1000,"favorites":2,"history":0,"playlists":1,"playlistTracks":2,"fallbacks":1,"settingsKeys":8}""",
            PlaylistCodec.backupSummary(decoded))
        val androidPath = "content://media/external/audio/media/42"
        val android = JsonObject(local + ("path" to JsonPrimitive(androidPath)))
        val bound = PlaylistCodec.bindBackupLocalTracks(decoded.child("userLists"), listOf(android, android))
        assertEquals(androidPath, bound.rows("favorites").first().value("id"))
        assertEquals(setOf(androidPath), bound.child("sourceFallbacks").keys)
        val ambiguous = PlaylistCodec.bindBackupLocalTracks(lists, listOf(local, android))
        assertEquals(id, ambiguous.rows("favorites").first().value("id"))
        assertFalse(localPath in decoded.toString())
        for ((key, value) in listOf("version" to JsonPrimitive(2), "userLists" to obj("""{"version":2}"""),
            "settings" to obj("""{"muted":"yes"}"""))) {
            assertThrows(IllegalArgumentException::class.java) {
                PlaylistCodec.decodeBackup(JsonObject(backup + (key to value)).toString())
            }
        }
    }

    @Test
    fun cueTrackNumbersKeepFingerprintsDistinct() {
        val paths = (1..2).map { requireNotNull(Cue.cueTrackPath("/sdcard/disc.cue", it)) }
        val library = paths.map { JsonObject(mapOf("path" to JsonPrimitive(it), "title" to JsonPrimitive("同名"))) }
        val source = JsonObject(mapOf("favorites" to JsonArray(paths.map { path ->
            JsonObject(mapOf("id" to JsonPrimitive(path), "title" to JsonPrimitive("同名")))
        })))
        val lists = PlaylistCodec.createBackup("1", 0, userLists = source, library = library).child("userLists")
        assertEquals(2, lists.rows("favorites").map { it.value("id") }.distinct().size)
        assertEquals(paths, PlaylistCodec.bindBackupLocalTracks(lists, library).rows("favorites").map { it.value("id") })
    }

    @Test
    fun normalizeAndMergeLists() {
        val history = (0..200).joinToString(",") { """{"id":"ne:$it","playedAt":$it}""" }
        val current = PlaylistCodec.normalizeUserLists(obj("""
            {"version":1,"updatedAt":99,"favorites":[{"id":"ne:12","title":"网易云","addedAt":42},{"id":"ne:12","title":"重复"}],
             "history":[$history],"playlists":[{"id":" p ","name":" 混合 ","tracks":[{"id":"ne:12"},{"id":"ne:12"}]},{"id":"p","name":"重复"}],
             "sourceFallbacks":{" ne:12 ":{"targetId":"bil:BV1234567890","updatedAt":1}}}
        """))
        assertEquals("2", current.value("version"))
        assertEquals(200, current.rows("history").size)
        assertEquals("199", current.rows("history").last().value("playedAt"))
        assertEquals("netease", current.rows("favorites").single().value("source"))
        assertEquals("p", current.rows("playlists").single().value("id"))
        val incoming = PlaylistCodec.normalizeUserLists(obj("""
            {"favorites":[{"id":"ne:12","title":"更新","addedAt":43},{"id":"bil:BV1234567890","artist":"前缀data%3aimage%2fpng"}],
             "playlists":[{"id":"another","name":"混合","tracks":[{"id":"ne:12"},{"id":"bil:BV1234567890"}]}],
             "sourceFallbacks":{"ne:12":{"targetId":"qq:abcdefgh","updatedAt":2}}}
        """))
        val merged = PlaylistCodec.mergeUserLists(current, incoming) { 500 }
        assertEquals("更新", merged.rows("favorites").first().value("title"))
        assertEquals("", merged.rows("favorites").last().value("artist"))
        assertEquals("qq:abcdefgh", merged.child("sourceFallbacks").child("ne:12").value("targetId"))
        val playlist = merged.rows("playlists").single()
        assertEquals("p", playlist.value("id"))
        assertEquals(500.0, playlist.value("updatedAt").toDouble(), 0.0)
        assertEquals(listOf("ne:12", "bil:BV1234567890"), playlist.rows("tracks").map { it.value("id") })
    }

    @Test
    fun backupSettingsAllowlistAndMerge() {
        val keys = """
            theme glassStyle customTheme volume shuffle repeat muted lat lon city globalKeys quality lyricTrans lyricOffsets
            closeAction taskbarProgress lowMotion dlyrLocked dlyrStyle keyMap usbExclusive gapless replayGain
            rgPreamp rgBypassBitPerfect peq rgTargetLufs crossfadeSec fadeOnPause crossfadeSameAlbumGapless
            deviceProfilesEnabled deviceSafeVolumeCap deviceSafeVolumeMax deviceProfiles autoSyncDirs autoSourceFallback unplayableAction bilAutoLyric bilLyricBindings lyricBindings
        """.trim().split(Regex("\\s+"))
        assertEquals(keys, PlaylistCodec.BACKUP_SETTINGS_ALLOWLIST)
        val all = JsonObject(PlaylistCodec.DEFAULT_BACKUP_SETTINGS + obj("""{"sinkId":"device","cookie":"private","watchDirs":[]}"""))
        assertEquals(keys.toSet(), PlaylistCodec.createBackup("1", 0, all).child("settings").keys)
        val current = obj("""
            {"playMode":"seq","lyricOffsets":{"ne:1":1},"sinkId":"device01","customTheme":{"bgImage":"/图片/封面.png","fontFile":"/字体/字体.ttf"},
             "bilLyricBindings":{"bil:BV1234567890:0":{"key":"ne:123","updatedAt":7},"bil:BV1234567890:1":{"key":"ne:234","updatedAt":5}}}
        """)
        val backup = PlaylistCodec.createBackup("1", 0, obj("""
            {"repeat":"one","lyricOffsets":{"ne:2":2},"customTheme":{"preset":"mist"},"bilAutoLyric":false,
             "bilLyricBindings":{"bil:BV1234567890:0":{"disabled":true,"updatedAt":5},"bil:BV1234567890:1":{"disabled":true,"updatedAt":5},
             "bil:BV1234567890:2":{"key":"qq:short"},"C:\\音乐.flac":{"disabled":true}}}
        """))
        val incoming = PlaylistCodec.decodeBackup(backup.toString()).child("settings")
        assertEquals("false", incoming.value("bilAutoLyric"))
        assertEquals(setOf("bil:BV1234567890:0", "bil:BV1234567890:1"), incoming.child("bilLyricBindings").keys)
        val merged = PlaylistCodec.mergeBackupSettings(current, incoming, "merge")
        assertJson("""{"ne:1":1,"ne:2":2}""", merged.child("lyricOffsets"))
        assertEquals("one", merged.value("playMode"))
        assertEquals("false", merged.value("shuffle"))
        assertEquals("/图片/封面.png", merged.child("customTheme").value("bgImage"))
        assertEquals("/字体/字体.ttf", merged.child("customTheme").value("fontFile"))
        val bindings = merged.child("bilLyricBindings")
        assertEquals("ne:123", bindings.child("bil:BV1234567890:0").value("key"))
        assertEquals("true", bindings.child("bil:BV1234567890:1").value("disabled"))
        assertEquals("ne:123", PlaylistCodec.bilLyricBindingFor(bindings, "bil:BV1234567890:9")?.value("key"))
        val overwritten = PlaylistCodec.mergeBackupSettings(current, obj("""{"shuffle":true}"""), "overwrite")
        assertEquals("shuffle", overwritten.value("playMode"))
        assertEquals("device01", overwritten.value("sinkId"))
        assertEquals("auto", overwritten.value("theme"))
        assertEquals("", overwritten.child("customTheme").value("bgImage"))
        assertEquals("", overwritten.child("customTheme").value("fontFile"))
    }

    @Test
    fun glassStyleHiResAndUnifiedLyricBindingsRoundTrip() {
        val liquidJson = Theme.encodeThemeFile(CustomTheme(preset = "oled"), "1.9.0", "liquid")
        assertEquals("liquid", obj(liquidJson).value("glassStyle"))
        assertEquals("liquid", Theme.decodeThemePackage(liquidJson).glassStyle)
        assertFalse("glassStyle" in obj(Theme.encodeThemeFile(CustomTheme(preset = "oled"), "1.9.0", "frosted")))
        assertThrows(IllegalArgumentException::class.java) {
            Theme.decodeThemePackage("""{"schema":"nckik-theme","version":1,"theme":{},"glassStyle":"crystal"}""")
        }

        val winPath = """C:\音乐\落日回声.flac"""
        val winTrack = obj("""{"path":"C:\\音乐\\落日回声.flac","title":"落日回声","artist":"Nckik","album":"Afterglow","duration":218}""")
        val settings = obj("""
            {"glassStyle":"liquid","quality":"hires","lyricBindings":{
              "C:\\音乐\\落日回声.flac":{"key":"ne:12345","saveTr":true,"title":"落日回声","artist":"Nckik","sourceLabel":"网易云","updatedAt":20},
              "ne:998":{"disabled":true,"updatedAt":30},
              "C:\\未入库.flac":{"disabled":true,"updatedAt":50}
            }}
        """)
        val backup = PlaylistCodec.createBackup("1.9.0", 2000, settings, null, listOf(winTrack))
        assertEquals("liquid", backup.child("settings").value("glassStyle"))
        assertEquals("hires", backup.child("settings").value("quality"))
        // 核查解析后的绑定键与字段，确保本机 Windows 路径未泄露且未入库曲目已被剥离。
        val exportedBindings = backup.child("settings").child("lyricBindings")
        assertEquals(2, exportedBindings.size)
        assertFalse(winPath in exportedBindings.keys)
        assertFalse("""C:\未入库.flac""" in exportedBindings.keys)
        assertTrue(exportedBindings.keys.all { it.startsWith("local:") || it == "ne:998" })
        val decoded = PlaylistCodec.decodeBackup(backup.toString())
        val androidTrack = JsonObject(winTrack + ("path" to JsonPrimitive("content://media/external/audio/media/9")))
        val rebound = PlaylistCodec.bindBackupLyricBindings(decoded.child("settings")["lyricBindings"], listOf(androidTrack))
        assertEquals("ne:12345", PlaylistCodec.lyricBindingFor(rebound, "content://media/external/audio/media/9")?.value("key"))
        assertEquals("true", PlaylistCodec.lyricBindingFor(rebound, "ne:998")?.value("disabled"))
    }
}
