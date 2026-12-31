package com.nckik.music.core

import java.text.Normalizer
import kotlinx.serialization.Serializable
import kotlin.math.abs
import kotlin.math.floor

object Lyrics {
    @Serializable
    data class Source(val text: String? = null, val tr: String? = null, val yrc: String? = null, val roma: String? = null)

    @Serializable
    data class Word(val t: Double, val text: String)

    @Serializable
    data class TimedChar(val c: String, val t0: Double, val t1: Double)

    @Serializable
    data class Line(
        val t: Double,
        val text: String,
        val words: List<Word>? = null,
        var tr: String? = null,
        var chars: List<TimedChar>? = null,
        var nextT: Double? = null,
        var prevTimed: Int? = null,
        var roma: String? = null,
        var estimatedTiming: Boolean = false,
    )

    @Serializable
    data class ActiveChar(val chIdx: Int, val frac: Double)

    @Serializable
    data class Gap(val index: Int, val from: Double, val to: Double, val charCount: Int)

    @Serializable
    data class GapProgress(val percent: Double, val opacity: Double)

    @Serializable
    data class BilibiliLyricQuery(
        val query: String,
        val title: String,
        val artist: String = "",
        val upHint: String = "",
        val liveOrMv: Boolean = false,
        val wantCover: Boolean = false,
        val wantInstrumental: Boolean = false,
        val wantCantonese: Boolean = false,
        val wantRemix: Boolean = false,
    )

    @Serializable
    data class BilibiliLyricCandidate(val title: String, val artist: String = "", val duration: Double = 0.0)

    @Serializable
    data class BilibiliLyricScore(
        val score: Double,
        val confident: Boolean,
        val titleMatched: Boolean,
        val artistMatched: Boolean,
        val diff: Double?,
    )

    private const val SPACE = """[\s\p{Z}\uFEFF]"""
    private const val LINE_CHAR = """[^\r\n\u2028\u2029]"""
    private const val LRC_TIME = """(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)"""
    private const val MAX_CHAR_SEC = 1.4
    private const val GAP_MIN_SEC = 3.0
    private const val GAP_LEAD_SEC = 0.5
    private const val GAP_FADE_SEC = 0.5
    private const val GAP_IN_SEC = 0.25
    private const val TRANSLATION_TOLERANCE = 0.4

    private val newline = Regex("""\r?\n""")
    private val edgeSpace = Regex("^$SPACE+|$SPACE+\\z")
    private val space = Regex(SPACE)
    private val spaceRun = Regex("$SPACE+")
    private val lrcOffset = Regex("""\[offset:($LINE_CHAR*)\]""", RegexOption.IGNORE_CASE)
    private val integerPrefix = Regex("""^$SPACE*([+-]?\d+)""")
    private val lrcStamp = Regex("""\[$LRC_TIME\]""")
    private val wordStamp = Regex("""<$LRC_TIME>""")
    private val angleTag = Regex("""<[^>]*>""")
    private val squareTag = Regex("""\[[^\]]*\]""")
    private val yrcHead = Regex("""\[(\d+),\d+\]($LINE_CHAR*)""")
    private const val YRC_STAMP = """\((\d+),(\d+),-?\d+\)"""
    private val yrcWord = Regex("""$YRC_STAMP([^()]*)""")
    private val yrcStamp = Regex(YRC_STAMP)
    private val punctuationOrSpace = Regex("""[\s\p{Z}\uFEFF\p{P}\p{S}]""")
    private val translationLetter = Regex("""[0-9A-Za-z\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]""")

    private const val WORD_START = "(?<![A-Za-z0-9_])"
    private const val WORD_END = "(?![A-Za-z0-9_])"
    private val htmlEntities = mapOf("quot" to "\"", "amp" to "&", "lt" to "<", "gt" to ">", "apos" to "'", "nbsp" to "\u00a0")
    private val htmlEntity = Regex("""&(#(?:\d+|x[\da-f]+)|quot|amp|lt|gt|apos|nbsp);""", RegexOption.IGNORE_CASE)
    private val nonIdentity = Regex("""[^\p{L}\p{M}\p{N}]""")
    private val coverVersion = Regex("""翻唱|${WORD_START}cover$WORD_END""", RegexOption.IGNORE_CASE)
    private val instrumentalVersion = Regex("""伴奏|纯音乐|$WORD_START(?:instrumental|bgm)$WORD_END""", RegexOption.IGNORE_CASE)
    private val cantoneseVersion = Regex("粤语")
    private val remixVersion = Regex("""混音|$WORD_START(?:dj|remix)$WORD_END""", RegexOption.IGNORE_CASE)
    private val versionSuffix = Regex(
        """$SPACE*(?:[-–—:]$SPACE*)?(?:翻唱|伴奏|纯音乐|粤语|混音|$WORD_START(?:cover|instrumental|bgm|dj(?:${SPACE}+remix)?|remix)$WORD_END)(?:版)?\z""",
        RegexOption.IGNORE_CASE,
    )
    private val videoLabels = Regex("""【[^】]*】|\[[^\]]*\]|\([^)]*\)""")
    private val videoNoise = Regex(
        """official$SPACE*(?:music$SPACE*)?video|music$SPACE*video|$WORD_START(?:mv|pv|4k|2160p|1080p|60fps|hi[\s\p{Z}\uFEFF-]*res|flac)$WORD_END|无损音质|无损|高清|修复版?|歌词版|纯享版|完整版|动态歌词|中日双语|中文字幕|双语字幕|中字|官方|原版|神级现场|现场版|翻唱|${WORD_START}cover$WORD_END""",
        RegexOption.IGNORE_CASE,
    )
    private val liveSuffix = Regex("""(?:现场(?:实录)?|${WORD_START}live(?:${SPACE}+version)?)\z""", RegexOption.IGNORE_CASE)
    private val liveOrMvPattern = Regex(
        """$WORD_START(?:mv|pv|live|tour|concert)$WORD_END|official$SPACE*(?:music$SPACE*)?video|music$SPACE*video|现场|演唱|歌会""",
        RegexOption.IGNORE_CASE,
    )
    private val videoEdge = Regex("""^[\s\p{Z}\uFEFF|｜:：·—–-]+|[\s\p{Z}\uFEFF|｜:：·—–-]+\z""")
    private val quoteNoise = Regex(
        """演唱会|音乐节|音乐会|歌友会|歌会|巡演|电视剧|电影|动画|舞台剧|合集|歌单|$WORD_START(?:concert|tour)$WORD_END""",
        RegexOption.IGNORE_CASE,
    )
    private val quotedTitle = Regex("""《([^》]+)》|「([^」]+)」|『([^』]+)』""")
    private val afterQuoteNoise = Regex("""^$SPACE*(?:演唱会|音乐节|音乐会|巡演|电视剧|电影|动画|主题曲|插曲|片[头尾]曲)""")
    private val artistAfterQuote = Regex("""^$SPACE*[-–—]$SPACE*($LINE_CHAR+)""")
    private val hyphenSeparator = Regex("""$SPACE+[-–—]$SPACE+""")
    private val barSeparator = Regex("""$SPACE*[|｜]$SPACE*""")
    private val titleSeparator = Regex("$hyphenSeparator|$barSeparator")
    private val afterQuoteSeparator = Regex("""$SPACE+[-–—]$SPACE*|$SPACE*[-–—]$SPACE*['‘’“”「『"]|$barSeparator""")
    private val artistIntro = Regex("""大声听|正在听|来听|一起听|聆听|演唱[:：]?""")
    private val artistChars = Regex("""[\p{L}\p{M}\p{N} .·/&,、’'-]+""")
    private val wrappedTitle = Regex("""(?:【([^】]+)】|\[([^\]]+)\]|\(([^)]+)\))""")
    private val japaneseTitle = Regex("""([A-Z\d][A-Z\d ]{1,29})$SPACE+($LINE_CHAR+)""")
    private val kana = Regex("""[\p{IsHiragana}\p{IsKatakana}]""")
    private val artistSeparator = Regex("""[/、,&;]+""")
    private val otherVersion = Regex("原唱|铃声|吉他弹唱|改编")

    fun decodeHtmlEntities(input: String?): String = input.orEmpty().replace(htmlEntity) { match ->
        val entity = match.groupValues[1].lowercase()
        if (!entity.startsWith('#')) {
            htmlEntities.getValue(entity)
        } else {
            val hex = entity.startsWith("#x")
            val code = entity.drop(if (hex) 2 else 1).toIntOrNull(if (hex) 16 else 10)
            if (code != null && code in 1..0x10ffff && code !in 0xd800..0xdfff) {
                String(Character.toChars(code))
            } else match.value
        }
    }

    fun cleanBilibiliLyricQuery(rawTitle: String?, rawArtist: String? = ""): BilibiliLyricQuery {
        val original = trim(normalizedTitle(rawTitle))
        val liveOrMv = liveOrMvPattern.containsMatchIn(original)
        val upHint = trim(normalizedTitle(rawArtist)).takeUnless { it == "未知艺人" }.orEmpty()
        val quoted = quotedTitle.findAll(original).firstOrNull { match ->
            val name = trim(firstCapture(match))
            val after = original.substring(match.range.last + 1)
            lyricIdentity(name).isNotEmpty() && name.length <= 60 && !quoteNoise.containsMatchIn(name) &&
                !afterQuoteNoise.containsMatchIn(after)
        }
        var artist = ""
        var title: String
        if (quoted != null) {
            title = trimVideoText(firstCapture(quoted))
            val after = artistAfterQuote.find(original.substring(quoted.range.last + 1))
            val before = original.substring(0, quoted.range.first).split(titleSeparator).last()
            val names = after?.groupValues?.get(1)?.split(afterQuoteSeparator)?.first() ?: before
            val name = trim(stripVideoNoise(names).split(artistIntro).last())
            if (name.length <= 45 && !quoteNoise.containsMatchIn(name) && artistChars.matches(name)) artist = name
        } else {
            val cleaned = stripVideoNoise(original).ifEmpty {
                wrappedTitle.matchEntire(original)?.let { stripVideoNoise(firstCapture(it)) }.orEmpty()
            }
            val parts = cleaned.split(hyphenSeparator)
            if (parts.size > 1) {
                artist = trimVideoText(parts[0])
                title = trimVideoText(parts[1])
            } else {
                title = cleaned.split(barSeparator).first()
                val match = japaneseTitle.matchEntire(title)
                if (match != null && kana.containsMatchIn(match.groupValues[2])) {
                    artist = match.groupValues[1]
                    title = match.groupValues[2]
                }
            }
            title = trimVideoText(trim(title.replace(versionSuffix, "")).replace(liveSuffix, "")).ifEmpty { title }
        }
        if (lyricIdentity(title).isEmpty()) title = ""
        val query = if (title.isEmpty() || artist.isEmpty()) title else "$title $artist"
        return BilibiliLyricQuery(
            query, title, artist, upHint, liveOrMv, coverVersion.containsMatchIn(original),
            instrumentalVersion.containsMatchIn(original), cantoneseVersion.containsMatchIn(original),
            remixVersion.containsMatchIn(original),
        )
    }

    fun scoreBilibiliLyricCandidate(
        candidate: BilibiliLyricCandidate,
        parsed: BilibiliLyricQuery,
        durationSec: Double,
    ): BilibiliLyricScore {
        val parsedTitle = normalizedTitle(parsed.title)
        val title = lyricIdentity(parsedTitle)
        val main = lyricIdentity(parsedTitle.replace(videoLabels, ""))
        val rawTitle = normalizedTitle(candidate.title)
        val candidateTitle = lyricIdentity(rawTitle)
        val candidateMain = trim(rawTitle.replace(videoLabels, ""))
        val mainTitle = lyricIdentity(candidateMain)
        val titleWithoutVersion = lyricIdentity(candidateMain.replace(versionSuffix, ""))
        val names = artistNames(candidate.artist)
        val requestedArtists = artistNames(parsed.artist)
        val artistInTitle = names.firstOrNull { it.length >= 2 && title.contains(it) }
        val strongArtist = artistInTitle != null || names.any { it in requestedArtists }
        val upHint = lyricIdentity(parsed.upHint)
        val upMatch = names.any { it.length >= 2 && upHint.contains(it) }
        val artistConflict = names.isNotEmpty() && requestedArtists.isNotEmpty() && !strongArtist
        val titles = mutableSetOf(title, main)
        if (artistInTitle != null) {
            if (main.startsWith(artistInTitle)) titles += main.removePrefix(artistInTitle)
            if (main.endsWith(artistInTitle)) titles += main.removeSuffix(artistInTitle)
        }
        titles.remove("")
        val titleMatched = candidateTitle in titles || mainTitle in titles || titleWithoutVersion in titles
        val diff = if (durationSec > 0 && candidate.duration > 0) abs(candidate.duration - durationSec) else null

        // 请求中的版本标记属于歌名时，允许匹配同名曲目。
        val version = if (candidateTitle == title) "" else rawTitle
        val requestedVersions = listOf(
            coverVersion to parsed.wantCover, instrumentalVersion to parsed.wantInstrumental,
            cantoneseVersion to parsed.wantCantonese, remixVersion to parsed.wantRemix,
        )
        val wrongVersion = requestedVersions.any { (pattern, wanted) ->
            if (wanted) !pattern.containsMatchIn(rawTitle) else pattern.containsMatchIn(version)
        } || otherVersion.containsMatchIn(version)

        var score = if (titleMatched) (if (candidateTitle == title) 60.0 else 56.0) else 0.0
        score += if (strongArtist) 30 else if (upMatch) 12 else 0
        if (artistConflict) score -= 35
        if (wrongVersion) score -= 60
        val maxDiff = if (parsed.liveOrMv) 50 else 25
        if (diff != null) {
            score += when {
                diff <= 5 -> 24 - diff
                diff <= 15 -> 16 - (diff - 5) / 2
                diff <= maxDiff -> -diff / 5
                diff > (if (parsed.liveOrMv) 65 else 25) -> -65.0
                else -> -25.0
            }
        }
        val verified = if (strongArtist) diff == null || diff <= maxDiff
            else !parsed.liveOrMv && title.length >= 2 && diff != null && diff <= 15
        return BilibiliLyricScore(score, titleMatched && !wrongVersion && !artistConflict && verified, titleMatched, strongArtist || upMatch, diff)
    }

    fun isBilibiliDurationAutoEligible(durationSec: Double): Boolean =
        !(durationSec > 0 && (durationSec < 45 || durationSec > 900))

    fun parseLRC(src: String?): List<Line> {
        if (src.isNullOrEmpty()) return emptyList()
        val lines = src.split(newline)
        var offset = 0.0
        for (line in lines) {
            val match = lrcOffset.matchEntire(trim(line)) ?: continue
            val number = integerPrefix.find(match.groupValues[1])?.groupValues?.get(1)?.toDouble()
            offset = (number ?: 0.0) / 1000
        }

        val parsed = mutableListOf<Line>()
        for (raw in lines) {
            val stamps = lrcStamp.findAll(raw).toList()
            if (stamps.isEmpty()) continue
            val text = trim(raw.replace(squareTag, "").replace(angleTag, ""))
            if (text.isEmpty()) continue
            val words = parseWordTags(raw)
            for (stamp in stamps) parsed += Line(lrcSeconds(stamp) - offset, text, words)
        }

        val merged = mutableListOf<Line>()
        for (line in parsed.sortedBy { it.t }) {
            val previous = merged.lastOrNull()
            if (previous != null && abs(line.t - previous.t) < 0.001) {
                if (previous.tr.isNullOrEmpty() && line.text != previous.text) previous.tr = line.text
            } else merged += line
        }
        return merged
    }

    fun parseYRC(src: String?): List<Line> {
        if (src.isNullOrEmpty()) return emptyList()
        val lines = mutableListOf<Line>()
        for (raw in src.split(newline)) {
            val (timestamp, content) = yrcHead.matchEntire(trim(raw))?.destructured ?: continue
            val chars = mutableListOf<TimedChar>()
            for (match in yrcWord.findAll(content)) {
                val (start, duration, text) = match.destructured
                spreadChars(chars, text, start.toDouble() / 1000, duration.toDouble() / 1000, capped = false)
            }
            val trimmedChars = chars.dropWhile { trim(it.c).isEmpty() }.dropLastWhile { trim(it.c).isEmpty() }
            if (trimmedChars.isEmpty()) continue
            val text = trim(trimmedChars.joinToString("") { it.c })
            if (text.isNotEmpty()) lines += Line(timestamp.toDouble() / 1000, text, chars = trimmedChars)
        }
        return lines.sortedBy { it.t }.distinctBy { it.t }
    }

    fun buildLyrics(source: Source?): List<Line> {
        if (source == null) return emptyList()
        val lrc = parseLRC(source.text)
        val translations = parseLRC(source.tr)
        mergeTranslation(lrc, translations)
        val yrc = parseYRC(source.yrc)
        if (!source.roma.isNullOrBlank()) {
            // 复用译文的时间容差和逐字行序匹配，独立保存音译，避免覆盖译文。
            val original = lrc.map { Line(it.t, it.text) }
            val romanized = parseLRC(source.roma)
            mergeTranslation(original, romanized)
            val timed = yrc.map { Line(it.t, it.text) }
            if (timed.isNotEmpty()) {
                transferTranslation(timed, original)
                mergeTranslation(timed, romanized)
            }
            val target = yrc.ifEmpty { lrc }
            timed.ifEmpty { original }.forEachIndexed { i, row ->
                target[i].roma = row.tr?.takeUnless { it == target[i].text }
            }
        }
        if (yrc.isEmpty()) {
            assignChars(lrc)
            linkLines(lrc)
            return lrc
        }
        // 逐字行的开口时间可能比 LRC 晚，先按行序搬译文，再按时间补齐。
        transferTranslation(yrc, lrc)
        mergeTranslation(yrc, translations)
        linkLines(yrc)
        return yrc
    }

    /** 原地赋值并返回原列表，同距时选时间轴上的后一个译文。 */
    fun mergeTranslation(lines: List<Line>, translations: List<Line>?): List<Line> {
        if (lines.isEmpty() || translations.isNullOrEmpty()) return lines
        val orderedTranslations = timelineOrder(translations)
        var j = 0
        for (line in timelineOrder(lines)) {
            while (j + 1 < orderedTranslations.size &&
                abs(orderedTranslations[j + 1].t - line.t) <= abs(orderedTranslations[j].t - line.t)
            ) j++
            val translation = orderedTranslations[j]
            if (!line.tr.isNullOrEmpty() || abs(translation.t - line.t) > TRANSLATION_TOLERANCE) continue
            if (!translationLetter.containsMatchIn(translation.text)) continue
            if (normalizeText(translation.text) == normalizeText(line.text)) continue
            line.tr = translation.text
        }
        return lines
    }

    fun findActiveLyricIndex(lines: List<Line>, timeSec: Double, prev: Int = -1): Int {
        val at = timeSec + 0.04
        if (prev in lines.indices) {
            val next = prev + 1
            if (lines[prev].t <= at && (next == lines.size || at < lines[next].t)) return prev
            if (next < lines.size && lines[next].t <= at &&
                (next + 1 == lines.size || at < lines[next + 1].t)
            ) return next
        }
        var low = 0
        var high = lines.lastIndex
        while (low <= high) {
            val mid = low + (high - low) / 2
            if (lines[mid].t <= at) low = mid + 1 else high = mid - 1
        }
        return high
    }

    fun findLyricGap(lines: List<Line>, index: Int, timeSec: Double): Gap? {
        val host = if (index >= 0) lines[index].prevTimed ?: -1 else -1
        if (host < 0) return null
        val line = lines[host]
        val to = line.nextT ?: return null
        val chars = line.chars.orEmpty()
        val from = chars.lastOrNull()?.t1 ?: return null
        return if (to.isFinite() && to - from > GAP_MIN_SEC && timeSec >= from && timeSec < to) {
            Gap(host, from, to, chars.size)
        } else null
    }

    fun computeGapProgress(t: Double, from: Double, to: Double): GapProgress {
        val fillEnd = to - GAP_LEAD_SEC
        val fraction = unit((t - from) / maxOf(0.2, fillEnd - from))
        var opacity = unit((t - from) / GAP_IN_SEC)
        if (t > fillEnd) {
            val fade = unit((t - fillEnd) / GAP_FADE_SEC)
            opacity *= 1 - fade * fade * (3 - 2 * fade)
        }
        return GapProgress(round(fraction * 1000) / 10, round(opacity * 100) / 100)
    }

    fun findActiveLyricChar(chars: List<TimedChar>?, timeSec: Double): ActiveChar {
        if (chars.isNullOrEmpty() || !(timeSec >= chars[0].t0)) return ActiveChar(-2, 0.0)
        var index = 0
        for (i in chars.indices) {
            if (timeSec >= chars[i].t0) index = i else break
        }
        val fraction = charFraction(chars[index], timeSec)
        // 字间停顿时推进索引并清零进度，避免下一个字提前填满。
        return if (fraction >= 1) ActiveChar(index + 1, 0.0) else ActiveChar(index, fraction)
    }

    fun computeLineProgress(chars: List<TimedChar>?, timeSec: Double): Double {
        if (chars.isNullOrEmpty()) return 0.0
        if (timeSec >= chars.last().t1) return 100.0
        if (!(timeSec > chars[0].t0)) return 0.0
        var done = 0.0
        for ((index, char) in chars.withIndex()) {
            when {
                timeSec >= char.t1 -> done = (index + 1).toDouble()
                timeSec >= char.t0 -> {
                    done = index + charFraction(char, timeSec)
                    break
                }
                else -> break
            }
        }
        return minOf(100.0, maxOf(0.0, (done / chars.size) * 100))
    }

    fun upstreamLyricLrc(lines: List<Line>?): String = lines.orEmpty().joinToString("\n") { line ->
        val ticks = round(line.t * 100)
        val minute = lrcField(floor(ticks / 6000))
        val second = lrcField(floor(ticks / 100) % 60)
        val fraction = lrcField(ticks % 100)
        "[$minute:$second.$fraction]${line.text}"
    }

    fun yrcToLrc(yrc: String?): String {
        val lines = yrc.orEmpty().split(newline).mapNotNull { raw ->
            val (timestamp, content) = yrcHead.matchEntire(trim(raw))?.destructured ?: return@mapNotNull null
            val text = trim(content.replace(yrcStamp, ""))
            if (text.isEmpty()) null else Line(timestamp.toDouble() / 1000, text)
        }
        return upstreamLyricLrc(lines)
    }

    private fun parseWordTags(raw: String): List<Word>? {
        val marks = wordStamp.findAll(raw).toList()
        val words = marks.mapIndexedNotNull { i, mark ->
            val end = marks.getOrNull(i + 1)?.range?.first ?: raw.length
            val text = raw.substring(mark.range.last + 1, end).replace(angleTag, "")
            if (text.isEmpty()) null else Word(lrcSeconds(mark), text)
        }
        return words.ifEmpty { null }
    }

    private fun lrcSeconds(mark: MatchResult): Double =
        mark.groupValues[1].toInt() * 60 + mark.groupValues[2].replace(':', '.').toDouble()

    private fun assignChars(lines: List<Line>) {
        for ((index, line) in lines.withIndex()) {
            if (!line.chars.isNullOrEmpty()) continue
            val next = lines.getOrNull(index + 1)
            val chars = mutableListOf<TimedChar>()
            val words = line.words
            if (!words.isNullOrEmpty()) {
                for ((i, word) in words.withIndex()) {
                    val end = words.getOrNull(i + 1)?.t ?: minOf(word.t + 2.4, next?.t ?: word.t + 2.4)
                    spreadChars(chars, word.text, word.t, maxOf(0.12, end - word.t), capped = true)
                }
            } else {
                line.estimatedTiming = true
                val span = if (next == null) 4.0 else maxOf(0.3, next.t - line.t)
                spreadChars(chars, line.text, line.t, span, capped = true)
            }
            line.chars = chars
        }
    }

    private fun spreadChars(out: MutableList<TimedChar>, text: String, start: Double, span: Double, capped: Boolean) {
        if (text.isEmpty() || (capped && !(span > 0))) return
        // 以 Unicode 码点分片，补充平面字符的代理对共用一个时间片。
        val chars = buildList {
            var index = 0
            while (index < text.length) {
                val end = index + Character.charCount(text.codePointAt(index))
                add(text.substring(index, end))
                index = end
            }
        }
        val perChar = span / chars.sumOf(::charWeight)
        val unit = if (capped) minOf(perChar, MAX_CHAR_SEC) else if (span > 0) perChar else 0.0
        var t = start
        for (char in chars) {
            val end = t + unit * charWeight(char)
            out += TimedChar(char, t, end)
            t = end
        }
    }

    private fun charWeight(char: String): Double {
        val first = char[0]
        return when {
            space.matches(char) -> 0.34
            first in '\u2e80'..'\u9fff' || first in '\uac00'..'\ud7af' || first in '\uff00'..'\uffef' -> 1.0
            first in "，。！？、；：,.!?;:'\"（）()" -> 0.85
            else -> 0.55
        }
    }

    private fun linkLines(lines: List<Line>) {
        var next = Double.POSITIVE_INFINITY
        for (line in lines.asReversed()) {
            line.nextT = next
            line.chars?.firstOrNull()?.let { next = it.t0 }
        }
        var previous = -1
        for ((index, line) in lines.withIndex()) {
            if (!line.chars.isNullOrEmpty()) previous = index
            line.prevTimed = previous
        }
    }

    private fun transferTranslation(lines: List<Line>, lrc: List<Line>) {
        var j = 0
        for (line in lines) {
            val key = normalizeText(line.text)
            val hit = (j until minOf(j + 6, lrc.size)).firstOrNull { normalizeText(lrc[it].text) == key } ?: continue
            if (line.tr.isNullOrEmpty() && !lrc[hit].tr.isNullOrEmpty()) line.tr = lrc[hit].tr
            j = hit + 1
        }
    }

    private fun timelineOrder(lines: List<Line>): List<Line> =
        if ((1 until lines.size).all { lines[it - 1].t <= lines[it].t }) lines else lines.sortedBy { it.t }

    private fun charFraction(char: TimedChar, timeSec: Double): Double {
        val span = char.t1 - char.t0
        return if (span > 0) unit((timeSec - char.t0) / span) else 1.0
    }

    private fun normalizeText(text: String): String = text.replace(punctuationOrSpace, "")

    private fun normalizedTitle(text: String?): String = Normalizer.normalize(decodeHtmlEntities(text), Normalizer.Form.NFKC)

    private fun lyricIdentity(text: String): String = normalizedTitle(text).lowercase().replace(nonIdentity, "")

    private fun artistNames(text: String): List<String> = normalizedTitle(text).split(artistSeparator).map(::lyricIdentity)
        .filter { it.isNotEmpty() && it != "未知艺人" && it != "unknown" }

    private fun firstCapture(match: MatchResult): String = match.groupValues.drop(1).first { it.isNotEmpty() }

    private fun trimVideoText(text: String): String = text.replace(spaceRun, " ").replace(videoEdge, "")

    private fun stripVideoNoise(text: String): String = trimVideoText(text.replace(videoLabels, " ").replace(videoNoise, " "))

    private fun trim(text: String): String = text.replace(edgeSpace, "")

    private fun unit(value: Double): Double = minOf(1.0, maxOf(0.0, value))

    private fun round(value: Double): Double =
        if (abs(value) < 4_503_599_627_370_496.0) Math.round(value).toDouble() else value

    private fun lrcField(value: Double): String =
        (if (abs(value) < Long.MAX_VALUE.toDouble()) value.toLong().toString() else value.toString()).padStart(2, '0')
}
