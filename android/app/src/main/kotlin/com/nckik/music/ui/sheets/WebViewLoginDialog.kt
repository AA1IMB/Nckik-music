package com.nckik.music.ui.sheets

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.os.SystemClock
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.nckik.music.sources.SourceResult
import com.nckik.music.sources.WEB_USER_AGENT
import com.nckik.music.sources.cookieFields
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.components.AccountAvatar
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

internal enum class WebLoginPlatform(
    val source: MusicSourceId,
    val loginUrl: String,
    private val domains: Set<String>,
    private val cookieUrls: List<String>,
    private val authKeys: Set<String>,
    private val savedKeys: Set<String>,
    val mobile: Boolean = false,
) {
    BILIBILI(
        MusicSourceId.BILIBILI, "https://passport.bilibili.com/h5-app/passport/login", setOf("bilibili.com"),
        listOf("https://api.bilibili.com/x/web-interface/nav", "https://www.bilibili.com/",
            "https://passport.bilibili.com/h5-app/passport/login"),
        setOf("SESSDATA"), setOf("SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5", "buvid3", "buvid4"),
        mobile = true,
    );

    fun allows(uri: Uri): Boolean {
        val host = uri.host?.lowercase() ?: return false
        return uri.scheme == "https" && uri.userInfo == null && domains.any { host == it || host.endsWith(".$it") }
    }

    fun credential(currentUrl: String?): String? {
        val manager = CookieManager.getInstance()
        val fields = linkedMapOf<String, String>()
        probeUrls(currentUrl).forEach { url ->
            manager.getCookie(url).orEmpty().cookieFields().forEach { (name, value) ->
                if (name in savedKeys) fields.putIfAbsent(name, value)
            }
        }
        if (authKeys.none { it in fields }) return null
        return fields.entries.joinToString("; ") { (name, value) -> "$name=$value" }
    }

    suspend fun awaitClear(currentUrl: String? = null) = suspendCancellableCoroutine<Unit> { continuation ->
        clearCookies(currentUrl) { if (continuation.isActive) continuation.resume(Unit) }
    }

    fun clearCookies(currentUrl: String? = null, visitedUrls: Set<String> = emptySet(), done: () -> Unit = {}) {
        val manager = CookieManager.getInstance()
        val operations = linkedSetOf<Pair<String, String>>()
        val storage = WebStorage.getInstance()
        val visited = probeUrls(currentUrl) + visitedUrls
        for (url in visited) {
            val uri = Uri.parse(url)
            val host = checkNotNull(uri.host)
            val origin = "https://$host"
            storage.deleteOrigin(origin)
            val names = manager.getCookie(url).orEmpty().cookieFields().keys
            val scopes = generateSequence(host) { it.substringAfter('.', "").ifEmpty { null } }
                .takeWhile { candidate -> domains.any { candidate == it || candidate.endsWith(".$it") } }.toList()
            val path = uri.encodedPath.orEmpty()
            val paths = listOf("/") + path.split('/').filter(String::isNotBlank)
                .runningFold("") { prefix, segment -> "$prefix/$segment" }.drop(1).flatMap { listOf(it, "$it/") }
            for (name in names) {
                if (!COOKIE_NAME.matches(name)) continue
                for (scopePath in paths.distinct()) {
                    val expired = "$name=; Max-Age=0; Path=$scopePath; Secure; HttpOnly"
                    operations += origin to expired
                    for (scope in scopes) operations += origin to "$expired; Domain=$scope"
                }
            }
        }
        if (operations.isEmpty()) {
            done()
            return
        }
        var pending = operations.size
        for ((url, cookie) in operations) {
            manager.setCookie(url, cookie) {
                pending--
                if (pending == 0) {
                    manager.flush()
                    done()
                }
            }
        }
    }

    private fun probeUrls(currentUrl: String?): List<String> =
        (cookieUrls + loginUrl + listOfNotNull(currentUrl?.takeIf { allows(Uri.parse(it)) })).distinct()

    companion object {
        private val COOKIE_NAME = Regex("[!#$%&'*+.^_`|~0-9A-Za-z-]+")
        fun forSource(source: MusicSourceId): WebLoginPlatform? = entries.firstOrNull { it.source == source }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun WebViewLoginDialog(
    platform: WebLoginPlatform,
    verify: suspend (MusicSourceId, String) -> SourceResult<AccountProfile>,
    onDismiss: () -> Unit,
) {
    val extract = remember(platform) { Channel<Unit>(Channel.CONFLATED) }
    val visitedUrls = remember(platform) { linkedSetOf<String>() }
    val dismiss by rememberUpdatedState(onDismiss)
    val validate by rememberUpdatedState(verify)
    var webView by remember(platform) { mutableStateOf<WebView?>(null) }
    var checking by remember(platform) { mutableStateOf(false) }
    var status by remember(platform) { mutableStateOf("") }
    var profile by remember(platform) { mutableStateOf<AccountProfile?>(null) }
    var ready by remember(platform) { mutableStateOf(false) }

    LaunchedEffect(platform, webView) {
        val view = webView ?: return@LaunchedEffect
        platform.awaitClear()
        view.loadUrl(platform.loginUrl)
        ready = true
        var previous: String? = null
        var nextAttemptAt = 0L
        while (true) {
            val manual = withTimeoutOrNull(2_000) { extract.receive() } != null
            val cookie = platform.credential(view.url)
            if (cookie == null) {
                if (manual) status = "尚未检测到登录凭据，请先在网页中完成登录"
                continue
            }
            if (!manual && cookie == previous && SystemClock.elapsedRealtime() < nextAttemptAt) continue
            previous = cookie
            checking = true
            status = "正在验证登录…"
            val result = validate(platform.source, cookie)
            checking = false
            val verified = result.data
            if (result.ok && verified?.loggedIn == true) {
                view.stopLoading()
                profile = verified
                status = "登录成功"
                delay(1_500)
                dismiss()
                break
            }
            nextAttemptAt = SystemClock.elapsedRealtime() + 30_000
            status = result.message.ifBlank { "验证失败，请重新登录后重试" }
        }
    }

    Dialog(
        onDismissRequest = { if (!checking) onDismiss() },
        properties = DialogProperties(dismissOnBackPress = !checking, dismissOnClickOutside = false, usePlatformDefaultWidth = false),
    ) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).imePadding()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("${platform.source.label} · 登录", style = MaterialTheme.typography.titleLarge)
                    TextButton(onClick = onDismiss, enabled = !checking) { Text("关闭") }
                }
                Button(
                    onClick = { extract.trySend(Unit) },
                    enabled = ready && !checking && profile == null,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                ) { Text("我已完成登录 · 提取凭据") }
                val verified = profile
                if (verified != null) {
                    Row(Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        AccountAvatar(platform.source, verified, MaterialTheme.colorScheme.onSurface)
                        Text("$status · ${verified.nickname}")
                    }
                } else if (status.isNotEmpty()) {
                    Text(status, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = MaterialTheme.typography.bodyMedium)
                }
                AndroidView(
                    modifier = Modifier.fillMaxWidth().weight(1f),
                    factory = { context ->
                        WebView(context).apply web@{
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                            settings.cacheMode = WebSettings.LOAD_NO_CACHE
                            if (!platform.mobile) {
                                settings.userAgentString = WEB_USER_AGENT
                                settings.useWideViewPort = true
                                settings.loadWithOverviewMode = true
                            }
                            CookieManager.getInstance().apply {
                                setAcceptCookie(true)
                                setAcceptThirdPartyCookies(this@web, false)
                            }
                            webViewClient = object : WebViewClient() {
                                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                                    !platform.allows(request.url)

                                override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                                    val uri = Uri.parse(url)
                                    if (visitedUrls.size < 64 && platform.allows(uri)) {
                                        visitedUrls += uri.buildUpon().clearQuery().fragment(null).build().toString()
                                    }
                                }

                                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                                    if (request.isForMainFrame && profile == null && !checking) {
                                        status = "无法打开登录网页，请检查网络后重试"
                                    }
                                }
                            }
                            webView = this
                        }
                    },
                    onRelease = { view ->
                        val url = view.url
                        view.stopLoading()
                        view.destroy()
                        platform.clearCookies(url, visitedUrls)
                    },
                )
            }
        }
    }
}

