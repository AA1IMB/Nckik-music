package com.nckik.music.ui

import com.nckik.music.sources.QrLoginSession
import com.nckik.music.sources.QrPollResult
import com.nckik.music.sources.SourceResult
import com.nckik.music.storage.MusicSourceId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

// 扫码由账号页面的 ViewModel 持有，离开前台或旋转屏幕不重建连接。只把二维码和状态交给界面。
internal class QrLoginFlow(
    private val scope: CoroutineScope,
    private val start: suspend (MusicSourceId) -> SourceResult<QrLoginSession>,
    private val poll: suspend (QrLoginSession) -> QrPollResult,
) {
    class State(val source: MusicSourceId? = null, val code: QrLoginSession? = null,
        val message: String = "正在获取二维码…", val expired: Boolean = false, val done: Boolean = false)
    private val mutable = MutableStateFlow(State())
    val state = mutable.asStateFlow()
    private var job: Job? = null

    fun open(source: MusicSourceId, refresh: Boolean = false) {
        if (!refresh && state.value.source == source) return
        close()
        mutable.value = State(source)
        job = scope.launch {
            var session: QrLoginSession? = null
            try {
                val result = start(source)
                session = result.data
                ensureActive()
                if (session == null) {
                    mutable.value = State(source, message = result.message.ifBlank { "无法获取二维码，请刷新" }, expired = true)
                    return@launch
                }
                val waiting = "请使用${source.label} App 扫码登录"
                mutable.value = State(source, session, waiting)
                while (true) {
                    session.awaitUpdate()
                    ensureActive()
                    val reply = poll(session)
                    ensureActive()
                    mutable.value = when (reply) {
                        QrPollResult.Waiting -> State(source, session, waiting)
                        QrPollResult.Scanned -> State(source, session, "已扫码，请在${source.label}中确认")
                        QrPollResult.Expired -> State(source, message = "二维码已过期，请刷新", expired = true)
                        is QrPollResult.Authorized -> State(source, message = "已登录", done = true)
                        is QrPollResult.Failed -> State(source, session.takeIf { reply.retryable }, reply.message, !reply.retryable)
                    }
                    if (mutable.value.done || mutable.value.expired) break
                }
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                ensureActive()
                mutable.value = State(source, message = "无法确认登录状态，请刷新二维码重试", expired = true)
            } finally {
                session?.close()
            }
        }
    }

    fun resume() = state.value.code?.onForeground()

    fun close() {
        job?.cancel()
        job = null
        mutable.value = State()
    }
}
