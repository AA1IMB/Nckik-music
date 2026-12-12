package com.nckik.music.data

import com.nckik.music.data.AppUpdater.Asset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdaterTest {
    @Test
    fun semverOrdersPrereleaseIdentifiersAndIgnoresBuildMetadata() {
        val ordered = listOf(
            "1.9.0-alpha", "1.9.0-alpha.1", "1.9.0-beta.1", "1.9.0-beta.2",
            "1.9.0-beta.10", "1.9.0-beta.test", "1.9.0-rc.1", "1.9.0", "1.9.1",
        ).map { requireNotNull(AppUpdater.parseVersion(it)) }
        ordered.zipWithNext().forEach { (older, newer) -> assertTrue(older < newer) }
        val tagged = requireNotNull(AppUpdater.parseVersion("android-v1.9.1+build.001"))
        assertEquals(0, tagged.compareTo(ordered.last()))
        assertEquals("1.9.1+build.001", tagged.toString())
        assertNull(AppUpdater.parseVersion("v01.9.0"))
        assertNull(AppUpdater.parseVersion("1.9.0-beta.01"))
    }

    @Test
    fun onlyAllowsHttpsGithubHostsWithoutUserInfo() {
        listOf(
            "https://github.com/path",
            "https://api.github.com/path",
            "https://objects.githubusercontent.com/file",
            "https://release-assets.githubusercontent.com/file",
            "https://github-releases.githubusercontent.com/file",
            "https://another.githubusercontent.com/file",
        ).forEach { assertTrue(it, AppUpdater.isAllowedUrl(it)) }
        listOf(
            "http://github.com/path",
            "https://github.com.evil.example/file",
            "https://fakegithubusercontent.com/file",
            "https://githubusercontent.com/file",
            "https://user@github.com/path",
            "https://@github.com/path",
            "https://github.com@evil.example/file",
            "//github.com/path",
        ).forEach { assertFalse(it, AppUpdater.isAllowedUrl(it)) }
    }

    @Test
    fun picksPreferredAbiThenUniversalThenAnyApk() {
        val x64 = asset("NckiksMusic-1.9.1-x86_64.apk")
        val x86 = asset("NckiksMusic-1.9.1-x86.apk")
        val arm64 = asset("NckiksMusic-1.9.1-arm64-v8a.apk")
        val arm32 = asset("NckiksMusic-1.9.1-armeabi-v7a.apk")
        val universal = asset("NckiksMusic-1.9.1.apk")
        val desktop = asset("NckiksMusic-Setup-1.9.1.exe")
        val assets = listOf(desktop, x64, arm32, universal, arm64, x86)
        assertEquals(arm64, AppUpdater.pickBestApkAsset(assets, listOf("arm64-v8a", "armeabi-v7a")))
        assertEquals(universal, AppUpdater.pickBestApkAsset(assets - arm64, listOf("arm64-v8a", "armeabi-v7a")))
        assertEquals(x86, AppUpdater.pickBestApkAsset(assets, listOf("x86")))
        assertEquals(x64, AppUpdater.pickBestApkAsset(assets - universal - arm64, listOf("arm64-v8a")))
        assertNull(AppUpdater.pickBestApkAsset(listOf(desktop), listOf("arm64-v8a")))
    }

    @Test
    fun apiRanksApkReleasesUsingFilenameVersionAndTracksTheirChecksum() {
        val response = """
            [
              {"tag_name":"v9.1.0","assets":[
                {"name":"NckiksMusic-9.1.0.exe","browser_download_url":"https://github.com/desktop.exe"}]},
              {"tag_name":"android-v8.0.0","draft":true,"assets":[
                {"name":"NckiksMusic-8.0.0.apk","browser_download_url":"https://github.com/draft.apk"}]},
              {"tag_name":"android-v5.0.0","assets":[
                {"name":"NckiksMusic-5.0.0.apk","browser_download_url":"http://github.com/app.apk"}]},
              {"tag_name":"android-v1.0.0","prerelease":true,"assets":[
                {"name":"NckiksMusic-1.9.0-beta.2-arm64-v8a.apk","browser_download_url":"https://github.com/beta.apk","size":1024},
                {"name":"SHA256SUMS.txt","browser_download_url":"https://github.com/checksums.txt"}]},
              {"tag_name":"v1.9.0-beta.1","assets":[
                {"name":"NckiksMusic-arm64-v8a.apk","browser_download_url":"https://github.com/previous.apk"}]}
            ]
        """.trimIndent()

        val release = requireNotNull(AppUpdater.parseApiReleases(response, listOf("arm64-v8a")))
        assertEquals("1.9.0-beta.2", release.version.toString())
        assertTrue(release.prerelease)
        assertEquals(1024L, release.apk.sizeBytes)
        assertEquals("SHA256SUMS.txt", release.checksum?.name)
    }

    @Test
    fun apiBreaksVersionTiesByReleaseTypeThenPublicationDate() {
        val response = """
            [
              {"tag_name":"v1.9.1","prerelease":true,"published_at":"2026-12-20T00:00:00Z","assets":[
                {"name":"NckiksMusic.apk","browser_download_url":"https://github.com/newer-preview.apk"}]},
              {"name":"Android v1.9.1","published_at":"2026-12-15T00:00:00Z","assets":[
                {"name":"NckiksMusic-Android-1.9.1-arm64-v8a-release.apk","browser_download_url":"https://github.com/newer-stable.apk"}]},
              {"name":"Android v1.9.1","published_at":"2026-12-14T00:00:00Z","assets":[
                {"name":"NckiksMusic.apk","browser_download_url":"https://github.com/older-stable.apk"}]}
            ]
        """.trimIndent()

        val release = requireNotNull(AppUpdater.parseApiReleases(response, listOf("arm64-v8a")))
        assertEquals("1.9.1", release.version.toString())
        assertFalse(release.prerelease)
        assertEquals("https://github.com/newer-stable.apk", release.apk.url)
    }

    @Test
    fun atomParsesOnlyFirstTwentyEntriesAndRecognizesReleaseAssets() {
        val feed = (1..21).joinToString("", "<feed xmlns=\"http://www.w3.org/2005/Atom\">", "</feed>") { number ->
            """
                <entry>
                  <link rel="alternate" href="https://github.com/AA1IMB/Nckik-music/releases/tag/android-v1.9.0-beta.$number"/>
                  <title>安卓 $number</title>
                  <content type="html">&lt;p&gt;更新 &amp;amp; 修复&lt;/p&gt;</content>
                  <updated>2026-12-01T00:00:00Z</updated>
                </entry>
            """.trimIndent()
        }
        val entries = AppUpdater.parseAtomEntries(feed)
        assertEquals(20, entries.size)
        assertEquals("android-v1.9.0-beta.1", entries.first().tag)
        assertEquals("更新 & 修复", entries.first().notes)
        assertThrows(AppUpdater.UpdateException::class.java) {
            AppUpdater.parseAtomEntries("<!DOCTYPE feed SYSTEM 'https://invalid.example/atom.dtd'><feed/>")
        }

        val assets = AppUpdater.parseExpandedAssets(
            """
                <li><a href="/AA1IMB/Nckik-music/releases/download/android-v1.9.0-beta.1/NckiksMusic-1.9.0-beta.1-arm64-v8a.apk">APK</a>
                    <span>5.5 MB</span></li>
                <li><a href='/AA1IMB/Nckik-music/releases/download/android-v1.9.0-beta.1/SHA256SUMS.txt'>摘要</a></li>
                <li><a href="/AA1IMB/Nckik-music/releases/download/android-v1.9.0-beta.2/unrelated.apk">其他版本</a></li>
            """.trimIndent(),
            entries.first().tag,
        )
        assertEquals(listOf("NckiksMusic-1.9.0-beta.1-arm64-v8a.apk", "SHA256SUMS.txt"), assets.map { it.name })
        assertEquals(5_767_168L, assets.first().sizeBytes)
    }

    @Test
    fun checksumMatchesExactApkNameAndRejectsMalformedOrConflictingHashes() {
        val hash = "AB".repeat(32)
        val apk = "NckiksMusic-1.9.1-arm64-v8a.apk"
        assertEquals(hash.lowercase(), AppUpdater.findChecksum("\uFEFF$hash *$apk\r\n", apk))
        assertEquals(hash.lowercase(), AppUpdater.findChecksum("SHA256 ($apk) = $hash", apk))
        assertNull(AppUpdater.findChecksum("$hash  backup-$apk\n$hash  $apk.bak", apk))
        assertThrows(AppUpdater.UpdateException::class.java) { AppUpdater.findChecksum("0123  $apk", apk) }
        assertThrows(AppUpdater.UpdateException::class.java) {
            AppUpdater.findChecksum("$hash  $apk\n" + "00".repeat(32) + "  $apk", apk)
        }
    }

    private fun asset(name: String) = Asset(name, "https://github.com/$name")
}
