package com.nckik.music.ui

import com.nckik.music.data.*
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal data class OfflineStatus(
    val busy: Boolean = false,
    val pending: Boolean = false,
    val message: String = "",
    val titles: String = "",
    val fraction: Float? = null,
)

// 由主界面持有任务，关闭弹窗不会取消。进程重启后只恢复进度，不自行连接或下载。
internal class OfflineTransfers(
    private val scope: CoroutineScope,
    private val journal: OfflineJournal,
    private val audio: File,
    private val library: () -> List<LocalTrack>,
    private val target: () -> LanLinkTarget,
    private val save: suspend (String, LocalTrack, (Int) -> Unit) -> LocalTrack,
    private val finishPlaylist: suspend (String, String, List<LocalTrack>) -> Unit,
) {
    private val mutable = MutableStateFlow(OfflineStatus(busy = true))
    val status = mutable.asStateFlow()
    private var job: Job? = null

    suspend fun restore() {
        mutable.value = try {
            withContext(Dispatchers.IO) {
                journal.restore()?.let { pending(it, journal.completed(it, library(), audio), "已暂停") } ?: OfflineStatus()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            OfflineStatus(pending = true, message = "无法读取上次任务，可移除任务后重新保存")
        }
    }

    private fun pending(plan: OfflinePlan, done: Map<Int, LocalTrack>, reason: String): OfflineStatus {
        val names = plan.items.indices.asSequence().filterNot(done::containsKey)
            .map { plan.items[it].title }.joinToString("、", limit = 3)
        return OfflineStatus(pending = true, message = "已保存 ${done.size}/${plan.items.size} 首 · $reason", titles = names)
    }

    fun pause() { job?.cancel() }

    fun discard() {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true) }
        scope.launch {
            mutable.value = try {
                withContext(Dispatchers.IO) { journal.clear() }
                OfflineStatus(message = "已移除任务，保留已保存的音乐")
            } catch (_: java.io.IOException) {
                OfflineStatus(pending = true, message = "移除任务失败，请重试")
            }
        }
    }

    fun start(tracks: List<LocalTrack>? = null, playlist: String? = null) {
        val prior = mutable.value
        if (prior.busy || prior.pending != (tracks == null)) return
        mutable.value = OfflineStatus(busy = true, message = "正在准备保存")
        job = scope.launch {
            var recorded = prior.pending
            var plan: OfflinePlan? = null
            var done = mutableMapOf<Int, LocalTrack>()
            var reason = ""
            try {
                val batch = withContext(Dispatchers.IO) {
                    val pc = target()
                    if (tracks != null) {
                        OfflinePlan.create(pc, tracks, playlist).also {
                            journal.start(it)
                            recorded = true
                        }
                    } else {
                        val old = journal.restore() ?: throw LanTransferException("找不到任务，请移除后重新保存")
                        if (old.owner != pc.offlineIdentity()) throw LanTransferException("请连接原电脑，或移除任务后重新保存")
                        old
                    }
                }
                plan = batch
                done = withContext(Dispatchers.IO) { journal.completed(batch, library(), audio) }
                val total = batch.items.size
                for ((index, item) in batch.items.withIndex()) {
                    if (index in done) continue
                    ensureActive()
                    val completed = done.size
                    var previous = -1
                    fun report(percent: Int) {
                        if (previous == percent) return
                        previous = percent
                        val stage = if (percent == 100) "正在校验" else "正在保存 $percent%"
                        mutable.value = OfflineStatus(busy = true,
                            message = "$stage · ${index + 1}/$total · ${item.title}",
                            fraction = (completed + percent / 100f) / total)
                    }
                    report(0)
                    try {
                        val local = save(batch.owner, item.playable(), ::report)
                        withContext(NonCancellable + Dispatchers.IO) { journal.mark(batch, index, local.id) }
                        done[index] = local
                    } catch (e: LanTransferException) {
                        reason = e.message.orEmpty()
                        if (e.stopBatch) break
                    }
                }
                ensureActive()
                if (done.size == total) {
                    batch.playlist?.let { name ->
                        finishPlaylist(name, batch.id, batch.items.indices.map(done::getValue))
                    }
                    withContext(NonCancellable + Dispatchers.IO) { journal.clear() }
                    recorded = false
                    reason = batch.playlist?.let { "已保存歌单《$it》· $total 首" } ?: "已保存 $total 首到本地曲库"
                }
            } catch (e: CancellationException) {
                reason = "已暂停"
                throw e
            } catch (e: LanTransferException) {
                reason = e.message.orEmpty()
            } catch (_: com.nckik.music.sources.SourceFailure) {
                reason = "请先重新连接电脑"
            } catch (_: Exception) {
                reason = "保存中断，请检查连接和手机空间"
            } finally {
                mutable.value = if (recorded && plan != null) pending(plan, done, reason)
                    else OfflineStatus(pending = recorded, message = reason)
            }
        }
    }
}
