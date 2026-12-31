package com.nckik.music.ui

import com.nckik.music.sources.QrLoginSession
import com.nckik.music.sources.QrPollResult
import com.nckik.music.sources.SourceResult
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test

class QrLoginFlowTest {
    private class Code : QrLoginSession(MusicSourceId.QQ, "test", 1L) {
        val update = Channel<Unit>(Channel.CONFLATED)
        var closed = false
        override suspend fun awaitUpdate() = update.receive()
        override fun onForeground() { update.trySend(Unit) }
        override fun close() { closed = true }
    }

    @Test fun backgroundConfirmationAndRecreationUseOneSubscription() = runBlocking {
        withTimeout(3000) {
            val code = Code()
            var starts = 0
            var polls = 0
            val flow = QrLoginFlow(this, { starts++; SourceResult(true, code) }, {
                if (++polls == 1) QrPollResult.Scanned else QrPollResult.Authorized(AccountProfile("qq", true))
            })
            flow.open(MusicSourceId.QQ)
            flow.state.first { it.code != null }
            flow.open(MusicSourceId.QQ)
            flow.resume()
            flow.state.first { it.message.startsWith("已扫码") }
            code.update.send(Unit)
            flow.state.first { it.done }
            assertTrue(code.closed)
            assertEquals(1, starts)
            assertEquals(2, polls)
            flow.close()
        }
    }

    @Test fun refreshingAndClosingCancelExistingSubscriptions() = runBlocking {
        withTimeout(3000) {
            val codes = mutableListOf<Code>()
            val flow = QrLoginFlow(this, { SourceResult(true, Code().also(codes::add)) }, { error("意外轮询") })
            flow.open(MusicSourceId.QQ)
            val first = flow.state.first { it.code != null }.code
            flow.open(MusicSourceId.QQ, true)
            flow.state.first { it.code != null && it.code !== first }
            flow.close()
            kotlinx.coroutines.yield()
            assertTrue(codes.size == 2 && codes.all { it.closed })
            assertNull(flow.state.value.code)
        }
    }

    @Test fun recoverableDisconnectKeepsCodeAndExpiryReleasesIt() = runBlocking {
        withTimeout(3000) {
            val code = Code()
            var checks = 0
            val flow = QrLoginFlow(this, { SourceResult(true, code) }, {
                if (++checks == 1) QrPollResult.Failed("重新连接", true) else QrPollResult.Expired
            })
            flow.open(MusicSourceId.QQ)
            flow.state.first { it.code != null }
            flow.resume()
            assertSame(code, flow.state.first { it.message == "重新连接" }.code)
            assertFalse(code.closed)
            flow.resume()
            assertNull(flow.state.first { it.expired }.code)
            assertTrue(code.closed)
            flow.close()
        }
    }
}
