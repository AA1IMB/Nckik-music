package com.nckik.music.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.nckik.music.BuildConfig
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.io.StringReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.Instant
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import org.w3c.dom.Element
import org.xml.sax.InputSource
import org.xml.sax.SAXException

object AppUpdater {
    const val DEFAULT_REPO = "AA1IMB/Nckik-music"
    const val RELEASES_URL = "https://github.com/$DEFAULT_REPO/releases"
    private const val API_URL = "https://api.github.com/repos/$DEFAULT_REPO/releases?per_page=30"
    private const val NETWORK_TIMEOUT_MS = 15_000
    private const val CHECK_TIMEOUT_MS = 90_000L
    private const val DOWNLOAD_TIMEOUT_MS = 300_000L
    private const val MAX_REDIRECTS = 5
    private const val MAX_METADATA_BYTES = 4 * 1024 * 1024
    private const val MAX_APK_BYTES = 100L * 1024 * 1024

    private val allowedHosts = setOf(
        "github.com",
        "api.github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
        "github-releases.githubusercontent.com",
    )
    private val redirectCodes = setOf(301, 302, 303, 307, 308)
    private val apkMagic = byteArrayOf(0x50, 0x4b, 0x03, 0x04)
    private val downloadMutex = Mutex()
    private val abiPattern = Regex("""(?<![a-z0-9])(?:arm64-v8a|armeabi-v7a|x86_64|x86)(?![a-z0-9])""", RegexOption.IGNORE_CASE)
    private val apkSuffix = Regex("""[-_.](?:arm64-v8a|armeabi-v7a|x86_64|x86|universal)(?:[-_.](?:release|debug|unsigned|signed))*$""", RegexOption.IGNORE_CASE)
    private val semverPattern = Regex(
        """(?<![0-9A-Za-z.])[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)""" +
            """(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?![0-9A-Za-z+-]|\.[0-9A-Za-z])""",
    )

    data class Asset(val name: String, val url: String, val sizeBytes: Long = 0)

    data class Release(
        val version: Version,
        val prerelease: Boolean,
        val publishedAt: Instant?,
        val notes: String,
        val apk: Asset,
        val checksum: Asset?,
    )

    data class CheckResult(val release: Release?, val hasUpdate: Boolean)
    data class DownloadResult(val file: File, val sha256Verified: Boolean)

    enum class InstallLaunchResult { NeedsPermission, Launched }

    class UpdateException(message: String, cause: Throwable? = null) : IOException(message, cause)

    @ConsistentCopyVisibility
    data class Version internal constructor(
        val major: String,
        val minor: String,
        val patch: String,
        val prerelease: List<String>,
        val build: String,
    ) : Comparable<Version> {
        override fun compareTo(other: Version): Int {
            val core = listOf(major to other.major, minor to other.minor, patch to other.patch)
            for ((left, right) in core) {
                val comparison = compareNumber(left, right)
                if (comparison != 0) return comparison
            }
            if (prerelease.isEmpty() || other.prerelease.isEmpty()) {
                return prerelease.isEmpty().compareTo(other.prerelease.isEmpty())
            }
            for ((left, right) in prerelease.zip(other.prerelease)) {
                val leftNumeric = left.all(Char::isDigit)
                val rightNumeric = right.all(Char::isDigit)
                val comparison = when {
                    leftNumeric && rightNumeric -> compareNumber(left, right)
                    leftNumeric != rightNumeric -> if (leftNumeric) -1 else 1
                    else -> left.compareTo(right)
                }
                if (comparison != 0) return comparison
            }
            return prerelease.size.compareTo(other.prerelease.size)
        }

        override fun toString(): String = buildString {
            append("$major.$minor.$patch")
            if (prerelease.isNotEmpty()) append("-").append(prerelease.joinToString("."))
            if (build.isNotEmpty()) append("+").append(build)
        }

        private fun compareNumber(left: String, right: String): Int =
            if (left.length != right.length) left.length.compareTo(right.length) else left.compareTo(right)
    }

    internal fun parseVersion(text: String): Version? =
        semverPattern.findAll(text).mapNotNull { match ->
            val (major, minor, patch, pre, build) = match.destructured
            val identifiers = if (pre.isEmpty()) emptyList() else pre.split('.')
            if (identifiers.any { it.length > 1 && it.startsWith('0') && it.all(Char::isDigit) }) {
                null
            } else {
                Version(major, minor, patch, identifiers, build)
            }
        }.firstOrNull()

    fun isAllowedUrl(url: String): Boolean = trustedUri(url) != null

    private fun trustedUri(url: String): URI? {
        val uri = try {
            URI(url)
        } catch (_: URISyntaxException) {
            return null
        }
        val host = uri.host?.lowercase(Locale.ROOT) ?: return null
        return uri.takeIf {
            it.scheme.equals("https", ignoreCase = true) && it.rawUserInfo == null &&
                (host in allowedHosts || host.endsWith(".githubusercontent.com"))
        }
    }

    fun pickBestApkAsset(assets: List<Asset>, supportedAbis: List<String>): Asset? {
        val apks = assets.filter { it.isApk() && isAllowedUrl(it.url) }
        val preferredAbi = supportedAbis.firstOrNull()
        return apks.firstOrNull { apk ->
            abiPattern.findAll(apk.name).any { it.value.equals(preferredAbi, ignoreCase = true) }
        } ?: apks.firstOrNull { !abiPattern.containsMatchIn(it.name) } ?: apks.firstOrNull()
    }

    suspend fun checkForUpdate(
        currentVersion: String = BuildConfig.VERSION_NAME,
        supportedAbis: List<String> = Build.SUPPORTED_ABIS.toList(),
    ): CheckResult = withContext(Dispatchers.IO) {
        val installed = parseVersion(currentVersion) ?: throw UpdateException("当前应用版本号无法识别")
        withTimeoutOrNull(CHECK_TIMEOUT_MS) {
            val release = try {
                parseApiReleases(getText(API_URL, "application/vnd.github+json"), supportedAbis)
            } catch (_: IOException) {
                fetchViaAtom(supportedAbis)
            }
            CheckResult(release, release != null && release.version > installed)
        } ?: throw UpdateException("检查更新超时，请稍后重试")
    }

    internal fun parseApiReleases(response: String, supportedAbis: List<String>): Release? {
        val releases = try {
            Json.parseToJsonElement(response) as? JsonArray
        } catch (error: IllegalArgumentException) {
            throw UpdateException("GitHub API 返回的发布列表格式异常", error)
        } ?: throw UpdateException("GitHub API 返回的发布列表格式异常")

        return releases.filterIsInstance<JsonObject>().mapNotNull { release ->
            if (release.primitive("draft")?.booleanOrNull == true) return@mapNotNull null
            val assets = (release["assets"] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
                .mapNotNull asset@{ asset ->
                    val name = asset.text("name").takeIf(String::isNotBlank) ?: return@asset null
                    val url = asset.text("browser_download_url")
                    Asset(name, url, asset.primitive("size")?.longOrNull?.coerceAtLeast(0) ?: 0)
                }
            resolveRelease(
                tag = release.text("tag_name"),
                title = release.text("name"),
                notes = release.text("body").trim(),
                date = release.text("published_at").ifBlank { release.text("created_at") },
                prerelease = release.primitive("prerelease")?.booleanOrNull ?: false,
                assets = assets,
                supportedAbis = supportedAbis,
            )
        }.maxWithOrNull(releaseOrder)
    }

    internal data class AtomEntry(val tag: String, val title: String, val notes: String, val date: String)

    private suspend fun fetchViaAtom(supportedAbis: List<String>): Release? {
        val entries = parseAtomEntries(getText("$RELEASES_URL.atom", "application/atom+xml"))
        return entries.take(12).mapNotNull { entry ->
            val encodedTag = URLEncoder.encode(entry.tag, Charsets.UTF_8.name()).replace("+", "%20")
            val response = getText("$RELEASES_URL/expanded_assets/$encodedTag", "text/html")
            resolveRelease(
                tag = entry.tag,
                title = entry.title,
                notes = entry.notes,
                date = entry.date,
                prerelease = null,
                assets = parseExpandedAssets(response, entry.tag),
                supportedAbis = supportedAbis,
            )
        }.maxWithOrNull(releaseOrder)
    }

    internal fun parseAtomEntries(xml: String): List<AtomEntry> {
        val document = try {
            // GitHub 的 Atom 不使用 DTD。解析前拒绝文档类型，避免解析外部实体。
            if ("<!DOCTYPE" in xml) throw UpdateException("GitHub Atom 包含不支持的文档类型")
            val builder = DocumentBuilderFactory.newInstance().newDocumentBuilder()
            builder.setEntityResolver { _, _ -> InputSource(StringReader("")) }
            builder.parse(InputSource(StringReader(xml)))
        } catch (error: SAXException) {
            throw UpdateException("GitHub Atom 返回的发布列表格式异常", error)
        }
        val feed = document.documentElement
        if (feed?.tagName != "feed") throw UpdateException("GitHub Atom 返回的发布列表格式异常")
        val entries = feed.getElementsByTagName("entry")
        return (0 until minOf(entries.length, 20)).mapNotNull { index ->
            val entry = entries.item(index) as Element
            val links = entry.getElementsByTagName("link")
            val tag = (0 until links.length).firstNotNullOfOrNull { linkIndex ->
                val link = links.item(linkIndex) as Element
                val uri = trustedUri(link.getAttribute("href")) ?: return@firstNotNullOfOrNull null
                val prefix = "/$DEFAULT_REPO/releases/tag/"
                if (!uri.host.equals("github.com", ignoreCase = true) ||
                    !uri.rawPath.startsWith(prefix, ignoreCase = true)
                ) return@firstNotNullOfOrNull null
                uri.rawPath.drop(prefix.length).takeIf { it.isNotEmpty() && '/' !in it }?.let(::decodePathSegment)
            } ?: return@mapNotNull null
            AtomEntry(
                tag = tag,
                title = entry.text("title").trim(),
                notes = htmlToText(entry.text("content")),
                date = entry.text("published").ifBlank { entry.text("updated") }.trim(),
            )
        }
    }

    private val hrefPattern = Regex("""\bhref\s*=\s*["']([^"']+/releases/download/[^"']+)["']""", RegexOption.IGNORE_CASE)
    private val sizePattern = Regex("""([\d.]+)\s*(GiB|MiB|KiB|GB|MB|KB|B)\b""", RegexOption.IGNORE_CASE)

    internal fun parseExpandedAssets(html: String, expectedTag: String): List<Asset> =
        hrefPattern.findAll(html).mapNotNull { link ->
            val uri = try {
                URI("https://github.com/").resolve(decodeHtmlEntities(link.groupValues[1]))
            } catch (_: IllegalArgumentException) {
                return@mapNotNull null
            }
            val url = uri.toString()
            val prefix = "/$DEFAULT_REPO/releases/download/"
            if (!isAllowedUrl(url) || !uri.host.equals("github.com", ignoreCase = true) ||
                !uri.rawPath.startsWith(prefix, ignoreCase = true)
            ) return@mapNotNull null
            val path = uri.rawPath.drop(prefix.length).split('/')
            if (path.size != 2 || decodePathSegment(path[0]) != expectedTag) return@mapNotNull null
            val name = decodePathSegment(path[1]).takeIf(String::isNotBlank) ?: return@mapNotNull null
            val afterLink = html.substring(link.range.last + 1, minOf(link.range.last + 2401, html.length))
            val size = sizePattern.find(afterLink.substringBefore("</li>"))
            val multiplier = when (size?.groupValues?.get(2)?.uppercase(Locale.ROOT)) {
                "GIB", "GB" -> 1024L * 1024 * 1024
                "MIB", "MB" -> 1024L * 1024
                "KIB", "KB" -> 1024L
                else -> 1L
            }
            Asset(name, url, ((size?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.0) * multiplier).toLong())
        }.distinctBy { it.url }.toList()

    private val releaseOrder = compareBy<Release> { it.version }.thenBy { !it.prerelease }.thenBy { it.publishedAt }

    private fun resolveRelease(
        tag: String,
        title: String,
        notes: String,
        date: String,
        prerelease: Boolean?,
        assets: List<Asset>,
        supportedAbis: List<String>,
    ): Release? {
        val apk = pickBestApkAsset(assets, supportedAbis) ?: return null
        val version = versionFromApk(apk)
            ?: assets.asSequence().filter { it != apk && it.isApk() && isAllowedUrl(it.url) }
                .firstNotNullOfOrNull(::versionFromApk)
            ?: parseVersion(tag)
            ?: parseVersion(title)
            ?: return null
        return Release(
            version = version,
            prerelease = prerelease ?: (version.prerelease.isNotEmpty() || parseVersion(tag)?.prerelease?.isNotEmpty() == true),
            publishedAt = runCatching { Instant.parse(date) }.getOrNull(),
            notes = notes,
            apk = apk,
            checksum = assets.firstOrNull { it.name.equals("SHA256SUMS.txt", ignoreCase = true) },
        )
    }

    private fun versionFromApk(asset: Asset): Version? =
        parseVersion(asset.name.dropLast(4).replace(apkSuffix, ""))

    suspend fun downloadApk(
        context: Context,
        release: Release,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit,
    ): DownloadResult = withContext(Dispatchers.IO) {
        downloadMutex.withLock {
            withTimeoutOrNull(DOWNLOAD_TIMEOUT_MS) {
                downloadToCache(context.cacheDir, release, onProgress)
            } ?: throw UpdateException("下载更新超时，请稍后重试")
        }
    }

    private suspend fun downloadToCache(
        cacheDir: File,
        release: Release,
        onProgress: (Long, Long) -> Unit,
    ): DownloadResult {
        val asset = release.apk
        if (!asset.isApk()) throw UpdateException("更新文件不是 APK 安装包")
        checkSizeLimit(asset.sizeBytes)
        val directory = File(cacheDir, "updates")
        if (!directory.isDirectory && !directory.mkdirs()) throw UpdateException("无法创建更新缓存目录")
        val name = asset.name.dropLast(4).replace(Regex("""[^a-zA-Z0-9._+-]"""), "_")
            .trim('.').take(160).ifEmpty { "NckiksMusic-update" }
        val apkFile = File(directory, "$name.apk")
        val partFile = File(directory, "$name.apk.part")
        try {
            val checksum = release.checksum?.let {
                findChecksum(getText(it.url, "text/plain, application/octet-stream"), asset.name)
            }
            val digest = checksum?.let { MessageDigest.getInstance("SHA-256") }
            val downloaded = withResponse(asset.url, "application/octet-stream") { connection ->
                val length = connection.contentLengthLong
                checkSizeLimit(length)
                val total = length.takeIf { it > 0 } ?: asset.sizeBytes
                var bytes = 0L
                onProgress(bytes, total)
                connection.inputStream.use { input ->
                    partFile.outputStream().buffered().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val count = input.read(buffer)
                            if (count == -1) break
                            bytes += count
                            checkSizeLimit(bytes)
                            digest?.update(buffer, 0, count)
                            output.write(buffer, 0, count)
                            onProgress(bytes, total)
                        }
                    }
                }
                if (length >= 0 && bytes != length) throw UpdateException("安装包下载不完整，请重试")
                bytes
            }
            if (downloaded == 0L) throw UpdateException("下载的安装包为空")
            val magic = ByteArray(apkMagic.size)
            if (downloaded >= magic.size) DataInputStream(partFile.inputStream()).use { it.readFully(magic) }
            if (!magic.contentEquals(apkMagic)) throw UpdateException("安装包文件头校验失败")
            if (digest != null && digest.digest().joinToString("") { "%02x".format(it) } != checksum) {
                throw UpdateException("安装包 SHA-256 校验失败，请重新下载")
            }
            currentCoroutineContext().ensureActive()
            directory.listFiles()?.filter { it != apkFile && it.isFile && it.extension.equals("apk", ignoreCase = true) }
                ?.forEach { it.delete() }
            Files.move(partFile.toPath(), apkFile.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            return DownloadResult(apkFile, sha256Verified = digest != null)
        } finally {
            partFile.delete()
        }
    }

    private val gnuChecksum = Regex("""(\S+)[\t ]+[*]?(.+)""")
    private val bsdChecksum = Regex("""SHA256 \((.+)\)\s*=\s*(\S+)""", RegexOption.IGNORE_CASE)
    private val sha256Hex = Regex("[0-9a-fA-F]{64}")

    internal fun findChecksum(manifest: String, apkName: String): String? {
        val hashes = manifest.removePrefix("\uFEFF").lineSequence().mapNotNull { line ->
            val bsd = bsdChecksum.matchEntire(line.trim())
            val gnu = if (bsd == null) gnuChecksum.matchEntire(line.trim()) else null
            val name = bsd?.groupValues?.get(1) ?: gnu?.groupValues?.get(2)
            if (name?.removePrefix("./") != apkName) return@mapNotNull null
            val hash = bsd?.groupValues?.get(2) ?: gnu?.groupValues?.get(1).orEmpty()
            if (!sha256Hex.matches(hash)) throw UpdateException("安装包的 SHA-256 清单格式异常")
            hash.lowercase(Locale.ROOT)
        }.distinct().take(2).toList()
        if (hashes.size > 1) throw UpdateException("安装包的 SHA-256 清单包含冲突记录")
        return hashes.firstOrNull()
    }

    fun installApk(context: Context, apkFile: File): InstallLaunchResult {
        if (!apkFile.isFile) throw UpdateException("安装包已从缓存清除，请重新下载")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            context.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", context.packageName, null))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            return InstallLaunchResult.NeedsPermission
        }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", apkFile)
        context.startActivity(
            Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        return InstallLaunchResult.Launched
    }

    private suspend fun getText(url: String, accept: String): String = withResponse(url, accept) { connection ->
        connection.inputStream.use { input ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(8 * 1024)
            while (true) {
                currentCoroutineContext().ensureActive()
                val count = input.read(buffer)
                if (count == -1) break
                if (output.size() + count > MAX_METADATA_BYTES) throw UpdateException("GitHub 更新信息超出大小限制")
                output.write(buffer, 0, count)
            }
            output.toByteArray().toString(Charsets.UTF_8)
        }
    }

    private suspend fun <T> withResponse(
        url: String,
        accept: String,
        read: suspend (HttpURLConnection) -> T,
    ): T = coroutineScope {
        var next = url
        for (hop in 0..MAX_REDIRECTS) {
            ensureActive()
            val uri = trustedUri(next) ?: throw UpdateException("GitHub 更新地址不受信任")
            val connection = uri.toURL().openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = NETWORK_TIMEOUT_MS
            connection.readTimeout = NETWORK_TIMEOUT_MS
            connection.setRequestProperty("User-Agent", "NckiksMusic-Android/" + BuildConfig.VERSION_NAME)
            connection.setRequestProperty("Accept", accept)
            connection.setRequestProperty("Accept-Encoding", "identity")

            // 取消时关闭连接，使阻塞中的网络读取也能退出。
            val closeConnection = launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    awaitCancellation()
                } finally {
                    connection.disconnect()
                }
            }
            try {
                val status = connection.responseCode
                ensureActive()
                if (status !in redirectCodes) {
                    if (status != HttpURLConnection.HTTP_OK) throw UpdateException("GitHub 请求失败（HTTP $status）")
                    return@coroutineScope read(connection)
                }
                if (hop == MAX_REDIRECTS) break
                val location = connection.getHeaderField("Location") ?: throw UpdateException("GitHub 重定向缺少地址")
                next = try {
                    uri.resolve(location).toString()
                } catch (error: IllegalArgumentException) {
                    throw UpdateException("GitHub 重定向地址无效", error)
                }
            } finally {
                closeConnection.cancel()
            }
        }
        throw UpdateException("GitHub 请求的重定向次数过多")
    }

    private fun checkSizeLimit(size: Long) {
        if (size > MAX_APK_BYTES) throw UpdateException("安装包超过 100 MiB 大小限制")
    }

    private fun Asset.isApk(): Boolean = name.endsWith(".apk", ignoreCase = true)
    private fun JsonObject.primitive(key: String): JsonPrimitive? = get(key) as? JsonPrimitive
    private fun JsonObject.text(key: String): String = primitive(key)?.contentOrNull.orEmpty()
    private fun Element.text(tag: String): String = getElementsByTagName(tag).item(0)?.textContent.orEmpty()
    private fun decodePathSegment(segment: String): String =
        URLDecoder.decode(segment.replace("+", "%2B"), Charsets.UTF_8.name())

    private fun htmlToText(html: String): String = decodeHtmlEntities(
        html.replace(Regex("""<br\s*/?>|</(?:p|li|div|h[1-6])>""", RegexOption.IGNORE_CASE), "\n")
            .replace(Regex("<[^>]+>"), ""),
    ).replace(Regex("\n{3,}"), "\n\n").trim()

    private fun decodeHtmlEntities(text: String): String =
        Regex("&(amp|lt|gt|quot|apos|nbsp|#\\d+|#x[0-9a-fA-F]+);").replace(text) { match ->
            when (val entity = match.groupValues[1]) {
                "amp" -> "&"
                "lt" -> "<"
                "gt" -> ">"
                "quot" -> "\""
                "apos" -> "'"
                "nbsp" -> " "
                else -> {
                    val code = if (entity.startsWith("#x")) entity.drop(2).toIntOrNull(16) else entity.drop(1).toIntOrNull()
                    if (code != null && Character.isValidCodePoint(code)) String(Character.toChars(code)) else match.value
                }
            }
        }
}
