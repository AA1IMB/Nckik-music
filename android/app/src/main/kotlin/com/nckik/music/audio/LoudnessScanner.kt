package com.nckik.music.audio

import android.content.Context
import android.content.IntentSender
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import android.os.Process
import android.provider.MediaStore
import com.nckik.music.core.Loudness
import com.nckik.music.core.LoudnessAnalyzer
import com.nckik.music.core.ReplayGain
import com.nckik.music.data.LocalTrack
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.nio.ByteBuffer
import java.nio.ByteOrder

data class LoudnessScanProgress(
    val running: Boolean = false, val done: Int = 0, val total: Int = 0, val currentTitle: String = "",
    val written: Int = 0, val skipped: Int = 0, val failed: Int = 0, val error: String? = null,
)

internal fun LocalTrack.canWriteGain() = !isOnline && !isPcCopy && cueSourceUri == null && cueTrackIndex == null &&
    startSec == null && endSec == null && uri.isNotBlank()

internal fun poolAlbum(tracks: List<Loudness.Track>, target: Double) =
    Loudness.computeAlbumLoudness(tracks.map { it.blockEnergies }, tracks.map { it.truePeak }, target)

internal class LoudnessScanner(private val scope: CoroutineScope) {
    private val state = MutableStateFlow(LoudnessScanProgress())
    val progress = state.asStateFlow()
    private var job: Job? = null

    fun cancel() = job?.cancel() ?: Unit

    internal fun launchScan(total: Int, task: suspend () -> Unit) {
        if (state.value.running) return
        state.value = LoudnessScanProgress(running = true, total = total)
        job = scope.launch(Dispatchers.Default) {
            try {
                task()
            } catch (e: CancellationException) {
                state.value = state.value.copy(error = "已取消")
                throw e
            } catch (e: Exception) {
                state.value = state.value.copy(error = e.message ?: "扫描失败")
            }
        }.also { it.invokeOnCompletion { state.value = state.value.copy(running = false, currentTitle = "") } }
    }

    fun scan(context: Context, tracks: List<LocalTrack>, target: Double, missingOnly: Boolean,
             oneAlbum: Boolean, consent: suspend (IntentSender) -> Boolean,
             currentTrack: () -> String?, publish: suspend (List<LocalTrack>) -> Unit) {
        val local = tracks.filterNot { it.isOnline }.distinctBy { it.id }
        launchScan(local.size) {
            fun needed(t: LocalTrack) = !missingOnly || (t.replayGain?.trackGainDb ?: t.replayGain?.tg) == null
            val groups = if (oneAlbum) listOf(local) else local.groupBy {
                if (it.isPcCopy && it.albumId != null) it.albumId to ""
                else it.album.ifBlank { it.id } to it.artist
            }.values
            val denied = mutableSetOf<String>()
            if (Build.VERSION.SDK_INT >= 30) {
                val requests = local.filter { needed(it) && it.canWriteGain() }.map { Uri.parse(it.uri) }
                    .filter { it.authority == MediaStore.AUTHORITY && context.checkUriPermission(it,
                        Process.myPid(), Process.myUid(), android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION) !=
                        PackageManager.PERMISSION_GRANTED }.distinct()
                for (batch in requests.chunked(500)) {
                    currentCoroutineContext().ensureActive()
                    val sender = runCatching { MediaStore.createWriteRequest(context.contentResolver, batch).intentSender }.getOrNull()
                    if (sender != null && !consent(sender)) batch.mapTo(denied) { it.toString() }
                }
            }
            val changes = mutableListOf<LocalTrack>()
            try {
                for (group in groups) {
                    currentCoroutineContext().ensureActive()
                    val results = linkedMapOf<LocalTrack, Loudness.Track>()
                    val analyze = group.any(::needed)
                    for (track in group) {
                        currentCoroutineContext().ensureActive()
                        state.value = state.value.copy(currentTitle = track.title)
                        if (analyze) try {
                            results[track] = decode(context, track, target)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            state.value = state.value.copy(error = "${track.title} · ${e.message ?: "解码失败"}")
                        }
                        if (!needed(track)) complete(skipped = true)
                        else if (results[track]?.trackGainDb == null) complete(failed = true)
                    }
                    val album = poolAlbum(results.values.toList(), target)
                    for ((track, result) in results) {
                        currentCoroutineContext().ensureActive()
                        if (!needed(track) || result.trackGainDb == null) continue
                        state.value = state.value.copy(currentTitle = track.title)
                        val tags = Loudness.formatReplayGainTags(result, album)
                        val patch = AudioTags(replaygainTrackGain = tags["replaygainTrackGain"],
                            replaygainTrackPeak = tags["replaygainTrackPeak"], replaygainAlbumGain = tags["replaygainAlbumGain"],
                            replaygainAlbumPeak = tags["replaygainAlbumPeak"])
                        val saved = if (!track.canWriteGain() || track.uri in denied) null else try {
                            try {
                                TagStorage.write(context, track, patch)
                            } catch (request: WriteConsent) {
                                if (consent(request.sender)) TagStorage.write(context, track, patch) else null
                            }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            state.value = state.value.copy(error = "${track.title} · 仅缓存 · ${e.message}")
                            null
                        }
                        changes += (saved ?: track).copy(localGainOnly = saved == null, replayGain = ReplayGain.Tags(result.trackGainDb,
                            result.truePeak, album.albumGainDb, album.albumPeak))
                        complete(skipped = saved == null)
                    }
                    if (changes.size >= 32 || results.keys.any { it.id == currentTrack() }) {
                        withContext(NonCancellable + Dispatchers.Main) { publish(changes) }
                        changes.clear()
                    }
                }
            } finally {
                if (changes.isNotEmpty()) withContext(NonCancellable + Dispatchers.Main) { publish(changes) }
            }
        }
    }

    private fun complete(skipped: Boolean = false, failed: Boolean = false) {
        val s = state.value
        state.value = s.copy(done = s.done + 1, written = s.written + if (skipped || failed) 0 else 1,
            skipped = s.skipped + if (skipped) 1 else 0, failed = s.failed + if (failed) 1 else 0)
    }

    private suspend fun decode(context: Context, track: LocalTrack, target: Double): Loudness.Track {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(context, Uri.parse(track.uri), null)
            val index = (0 until extractor.trackCount).first {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            }
            extractor.selectTrack(index)
            val format = extractor.getTrackFormat(index)
            val start = ((track.startSec ?: 0.0) * 1e6).toLong()
            val end = track.endSec?.let { (it * 1e6).toLong() } ?: Long.MAX_VALUE
            if (start > 0) extractor.seekTo(start, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
            var analyzer: LoudnessAnalyzer? = null
            val pcm = FloatArray(16384)
            fun feed(buffer: ByteBuffer, output: MediaFormat, time: Long) {
                val rate = output.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                val channels = output.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                require(rate > 0 && channels in 1..32)
                val meter = analyzer ?: LoudnessAnalyzer(rate, channels).also { analyzer = it }
                val encoding = if (output.containsKey(MediaFormat.KEY_PCM_ENCODING)) output.getInteger(MediaFormat.KEY_PCM_ENCODING)
                    else AudioFormat.ENCODING_PCM_16BIT
                val bytes = when (encoding) {
                    AudioFormat.ENCODING_PCM_8BIT -> 1
                    AudioFormat.ENCODING_PCM_16BIT -> 2
                    AudioFormat.ENCODING_PCM_24BIT_PACKED -> 3
                    AudioFormat.ENCODING_PCM_32BIT, AudioFormat.ENCODING_PCM_FLOAT -> 4
                    else -> error("不支持的 PCM 编码 $encoding")
                }
                buffer.order(ByteOrder.LITTLE_ENDIAN)
                val stride = bytes * channels
                val count = buffer.remaining() / stride
                fun frame(us: Long) = if (us == Long.MAX_VALUE) count else
                    kotlin.math.ceil((us - time) * rate.toDouble() / 1e6).toInt().coerceIn(0, count)
                val first = frame(start)
                var left = frame(end) - first
                buffer.position(buffer.position() + first * stride)
                while (left > 0) {
                    val n = minOf(left, pcm.size / channels)
                    for (i in 0 until n * channels) pcm[i] = when (encoding) {
                        AudioFormat.ENCODING_PCM_8BIT -> ((buffer.get().toInt() and 255) - 128) / 128f
                        AudioFormat.ENCODING_PCM_16BIT -> buffer.short / 32768f
                        AudioFormat.ENCODING_PCM_24BIT_PACKED ->
                            ((buffer.short.toInt() and 65535) or (buffer.get().toInt() shl 16)) / 8388608f
                        AudioFormat.ENCODING_PCM_32BIT -> buffer.int / 2147483648f
                        else -> buffer.float
                    }
                    meter.processInterleaved(pcm, n)
                    left -= n
                }
            }
            val mime = requireNotNull(format.getString(MediaFormat.KEY_MIME))
            if (mime == "audio/raw") {
                val buffer = ByteBuffer.allocateDirect(262144)
                while (extractor.sampleTime in 0 until end) {
                    currentCoroutineContext().ensureActive()
                    buffer.clear()
                    val size = extractor.readSampleData(buffer, 0)
                    if (size < 0) break
                    buffer.position(0).limit(size)
                    feed(buffer, format, extractor.sampleTime)
                    if (!extractor.advance()) break
                }
            } else {
                val codec = MediaCodec.createDecoderByType(mime)
                try {
                    codec.configure(format, null, null, 0)
                    codec.start()
                    val info = MediaCodec.BufferInfo()
                    var eos = false
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val input = if (eos) -1 else codec.dequeueInputBuffer(10000)
                        if (input >= 0) {
                            val time = extractor.sampleTime
                            val size = if (time < 0 || time >= end) -1 else
                                extractor.readSampleData(requireNotNull(codec.getInputBuffer(input)), 0)
                            eos = size < 0
                            codec.queueInputBuffer(input, 0, size.coerceAtLeast(0), time.coerceAtLeast(0),
                                if (eos) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                            if (!eos) extractor.advance()
                        }
                        val output = codec.dequeueOutputBuffer(info, 10000)
                        if (output >= 0) {
                            try {
                                if (info.size > 0) feed(requireNotNull(codec.getOutputBuffer(output)),
                                    codec.getOutputFormat(output), info.presentationTimeUs)
                            } finally {
                                codec.releaseOutputBuffer(output, false)
                            }
                            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
                        }
                    }
                } finally { codec.release() }
            }
            return checkNotNull(analyzer) { "没有可分析的音频" }.finish(target)
        } finally { extractor.release() }
    }
}
