(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.NckikCore = root.NckikCore || {};
    root.NckikCore.lyrics = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const htmlEntities = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: '\u00a0' };

  function decodeHtmlEntities(input) {
    return String(input ?? '').replace(/&(#(?:\d+|x[\da-f]+)|quot|amp|lt|gt|apos|nbsp);/gi, (entity, name) => {
      if (name[0] !== '#') return htmlEntities[name.toLowerCase()];
      const hex = name[1].toLowerCase() === 'x';
      const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : entity;
    });
  }

  const normalizedTitle = value => decodeHtmlEntities(value).normalize('NFKC');
  const lyricIdentity = value => normalizedTitle(value).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  const coverVersion = /翻唱|\bcover\b/i;
  const instrumentalVersion = /伴奏|纯音乐|\b(?:instrumental|bgm)\b/i;
  const cantoneseVersion = /粤语/;
  const remixVersion = /混音|\b(?:dj|remix)\b/i;
  const versionSuffix = /\s*(?:[-–—:]\s*)?(?:翻唱|伴奏|纯音乐|粤语|混音|\b(?:cover|instrumental|bgm|dj(?:\s+remix)?|remix)\b)(?:版)?$/i;
  const videoLabels = /【[^】]*】|\[[^\]]*\]|\([^)]*\)/g;
  const videoNoise = /official\s*(?:music\s*)?video|music\s*video|\b(?:mv|pv|4k|2160p|1080p|60fps|hi[\s-]*res|flac)\b|无损音质|无损|高清|修复版?|歌词版|纯享版|完整版|动态歌词|中日双语|中文字幕|双语字幕|中字|官方|原版|神级现场|现场版|翻唱|\bcover\b/gi;
  const liveSuffix = /(?:现场(?:实录)?|\blive(?:\s+version)?)$/i;
  const trimVideoText = value => value.replace(/\s+/g, ' ').replace(/^[\s|｜:：·—–-]+|[\s|｜:：·—–-]+$/g, '');
  const stripVideoNoise = value => trimVideoText(value.replace(videoLabels, ' ').replace(videoNoise, ' '));
  const quoteNoise = /演唱会|音乐节|音乐会|歌友会|歌会|巡演|电视剧|电影|动画|舞台剧|合集|歌单|\b(?:concert|tour)\b/i;
  const titleSeparator = /\s+[-–—]\s+|\s*[|｜]\s*/;

  function cleanBilibiliLyricQuery(rawTitle, rawArtist = '') {
    const original = normalizedTitle(rawTitle).trim();
    const liveOrMv = /\b(?:mv|pv|live|tour|concert)\b|official\s*(?:music\s*)?video|music\s*video|现场|演唱|歌会/i.test(original);
    const upHint = normalizedTitle(rawArtist).trim().replace(/^未知艺人$/, '');
    const quoted = [...original.matchAll(/《([^》]+)》|「([^」]+)」|『([^』]+)』/g)].find(match => {
      const name = (match[1] || match[2] || match[3]).trim();
      const letters = lyricIdentity(name);
      const after = original.slice(match.index + match[0].length);
      return letters && name.length <= 60 && !quoteNoise.test(name)
        && !/^\s*(?:演唱会|音乐节|音乐会|巡演|电视剧|电影|动画|主题曲|插曲|片[头尾]曲)/.test(after);
    });
    let title = '', artist = '';
    if (quoted) {
      title = trimVideoText(quoted[1] || quoted[2] || quoted[3]);
      const after = original.slice(quoted.index + quoted[0].length).match(/^\s*[-–—]\s*(.+)/);
      const before = original.slice(0, quoted.index).split(titleSeparator).at(-1);
      const names = after ? after[1].split(/\s+[-–—]\s*|\s*[-–—]\s*['‘’“”「『"]|\s*[|｜]\s*/)[0] : before;
      const name = stripVideoNoise(names).split(/(?:大声听|正在听|来听|一起听|聆听|演唱[:：]?)/).at(-1).trim();
      if (name.length <= 45 && !quoteNoise.test(name) && /^[\p{L}\p{M}\p{N} .·/&,、’'-]+$/u.test(name)) artist = name;
    } else {
      const wrapped = /^(?:【([^】]+)】|\[([^\]]+)\]|\(([^)]+)\))$/.exec(original);
      const cleaned = stripVideoNoise(original) || (wrapped ? stripVideoNoise(wrapped[1] || wrapped[2] || wrapped[3]) : '');
      const parts = cleaned.split(/\s+[-–—]\s+/);
      if (parts.length > 1) [artist, title] = parts.map(trimVideoText);
      else {
        title = cleaned.split(/\s*[|｜]\s*/)[0];
        const japanese = /^([A-Z\d][A-Z\d ]{1,29})\s+(.+)$/.exec(title);
        if (japanese && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(japanese[2])) [, artist, title] = japanese;
      }
    }
    if (title && !quoted) title = trimVideoText(title.replace(versionSuffix, '').trimEnd().replace(liveSuffix, '')) || title;
    if (!lyricIdentity(title)) title = '';
    return {
      query: title ? [title, artist].filter(Boolean).join(' ') : '', title, artist, upHint, liveOrMv,
      wantCover: coverVersion.test(original), wantInstrumental: instrumentalVersion.test(original),
      wantCantonese: cantoneseVersion.test(original), wantRemix: remixVersion.test(original)
    };
  }

  function scoreBilibiliLyricCandidate(candidate, parsed, durationSec) {
    const parsedTitle = normalizedTitle(parsed.title);
    const title = lyricIdentity(parsedTitle);
    const main = lyricIdentity(parsedTitle.replace(videoLabels, ''));
    const rawTitle = normalizedTitle(candidate.title);
    const candidateTitle = lyricIdentity(rawTitle);
    const candidateMain = rawTitle.replace(videoLabels, '').trim();
    const mainTitle = lyricIdentity(candidateMain);
    const titleWithoutVersion = lyricIdentity(candidateMain.replace(versionSuffix, ''));
    const artistNames = value => normalizedTitle(value).split(/[/、,&;]+/).map(lyricIdentity)
      .filter(name => name && name !== '未知艺人' && name !== 'unknown');
    const names = artistNames(candidate.artist);
    const requestedArtists = artistNames(parsed.artist);
    const artistInTitle = names.find(name => name.length >= 2 && title.includes(name));
    const strongArtist = !!artistInTitle || names.some(name => requestedArtists.includes(name));
    const upHint = lyricIdentity(parsed.upHint);
    const upMatch = names.some(name => name.length >= 2 && upHint.includes(name));
    const artistMatched = strongArtist || upMatch;
    const artistConflict = requestedArtists.length > 0 && names.length > 0 && !strongArtist;
    const titles = new Set([title, main]);
    if (artistInTitle && main.startsWith(artistInTitle)) titles.add(main.slice(artistInTitle.length));
    if (artistInTitle && main.endsWith(artistInTitle)) titles.add(main.slice(0, -artistInTitle.length));
    titles.delete('');
    const titleMatched = [candidateTitle, mainTitle, titleWithoutVersion].some(name => titles.has(name));
    const diff = durationSec > 0 && candidate.duration > 0 ? Math.abs(candidate.duration - durationSec) : null;

    // 标记属于歌名本身时，仍按同名曲目处理。
    const version = candidateTitle === title ? '' : rawTitle;
    const wrongVersion = [
      [coverVersion, parsed.wantCover], [instrumentalVersion, parsed.wantInstrumental],
      [cantoneseVersion, parsed.wantCantonese], [remixVersion, parsed.wantRemix]
    ].some(([pattern, wanted]) => wanted ? !pattern.test(rawTitle) : pattern.test(version))
      || /原唱|铃声|吉他弹唱|改编/.test(version);

    let score = titleMatched ? (candidateTitle === title ? 60 : 56) : 0;
    score += strongArtist ? 30 : upMatch ? 12 : 0;
    if (artistConflict) score -= 35;
    if (wrongVersion) score -= 60;
    const maxDiff = parsed.liveOrMv ? 50 : 25;
    if (diff !== null) {
      if (diff <= 5) score += 24 - diff;
      else if (diff <= 15) score += 16 - (diff - 5) / 2;
      else if (diff <= maxDiff) score -= diff / 5;
      else score -= diff > (parsed.liveOrMv ? 65 : 25) ? 65 : 25;
    }
    // 无法确认艺人时，只在录音室版本的歌名与时长都吻合时自动匹配。
    const verified = strongArtist ? diff === null || diff <= maxDiff
      : !parsed.liveOrMv && title.length >= 2 && diff !== null && diff <= 15;
    const confident = titleMatched && !wrongVersion && !artistConflict && verified;
    return { score, confident, titleMatched, artistMatched, diff };
  }

  function isBilibiliDurationAutoEligible(durationSec) {
    return !(durationSec > 0 && (durationSec < 45 || durationSec > 900));
  }

  /* 增强型 LRC 的行内逐字标签：<mm:ss.xx>字。QQ / 酷狗 与部分本地 LRC 会带。
   * 返回 [{ t, text }]；没有标签返回 null，交给「按字摊开」的兜底。 */
  function parseWordTags(raw) {
    const marks = [...raw.matchAll(/<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/g)];
    if (!marks.length) return null;
    const words = [];
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i];
      const from = m.index + m[0].length;
      const to = i + 1 < marks.length ? marks[i + 1].index : raw.length;
      const seg = raw.slice(from, to).replace(/<[^>]*>/g, '');
      const ss = parseFloat(String(m[2]).replace(':', '.'));
      const t = parseInt(m[1], 10) * 60 + ss;
      if (!Number.isNaN(t) && seg) words.push({ t, text: seg });
    }
    return words.length ? words : null;
  }

  function parseLRC(src) {
    if (!src) return [];
    const lines = src.split(/\r?\n/);
    let offset = 0;
    const tag = /^\[(ti|ar|al|by|offset):(.*)\]$/i;
    for (const l of lines) {
      const m = tag.exec(l.trim());
      if (m && m[1].toLowerCase() === 'offset') offset = (parseInt(m[2], 10) || 0) / 1000;
    }
    const out = [];
    for (const raw of lines) {
      const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
      if (!stamps.length) continue;
      const words = parseWordTags(raw);
      // 行内 <...> 是时间标签，不能留在正文里（老代码只剥了 [...]，带逐字标签的
      // LRC 会把尖括号原样画出来）
      const text = raw.replace(/\[[^\]]*\]/g, '').replace(/<[^>]*>/g, '').trim();
      if (!text) continue;
      for (const s of stamps) {
        const mm = parseInt(s[1], 10);
        const ss = parseFloat(String(s[2]).replace(':', '.'));
        if (Number.isNaN(ss)) continue;
        out.push({ t: mm * 60 + ss - offset, text, words });
      }
    }
    out.sort((a, b) => a.t - b.t);
    /* 双语 LRC 的常见写法：同一个时间戳连着两行，第二行是译文。
     * 早先这里直接按时间戳去重，第二行会被整行丢掉；现在挂到前一行上当译文。 */
    const merged = [];
    for (const l of out) {
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(l.t - prev.t) < 0.001) {
        if (!prev.tr && l.text !== prev.text) prev.tr = l.text;
        continue;
      }
      merged.push(l);
    }
    return merged;
  }

  /* ------------------------------------------------------------ 逐字时间轴
   * 填充的粒度是「一个字」，所以每行先摊出一串 { c, t0, t1 }。
   * 时间来源三级，越靠前越准：
   *   1. 网易云 yrc：每个字都有真实起止（parseYRC）；
   *   2. 增强型 LRC 的行内 <mm:ss.xx>：每段真实起点，段内再按字宽分；
   *   3. 只有行时间戳：把 [本行, 下一行) 按字宽摊开。这条是估计，但单位仍是
   *      「字」——每个字有自己的起止，不会出现整行一口气扫过去的忽快忽慢。
   * 摊开时给每个字压上限（MAX_CH）：长间奏就提前唱完，剩下交给「…」占位，
   * 而不是让最后一个字拖十几秒才填满。
   */
  const MAX_CH = 1.4;        // 单字填充时长上限（秒）
  /* 空档的判定与节奏：
   * 两句之间真的空出 GAP_MIN 秒以上，才把「…」当成一句来唱 —— 句间正常换气
   * （0.5–2 秒）不该闪一下「…」。填满的时机与渐隐都相对下一句的起点算，
   * 而不是相对上一句的结尾，这样不管间奏多长，收尾都落在同一个位置。 */
  const GAP_MIN = 3;         // 空档超过 3 秒才启用「…」
  const GAP_LEAD = 0.5;      // 下一句开口前 0.5 秒正好填满
  const GAP_FADE = 0.5;      // 填满后的渐隐时长（收在下一句起点上）
  const GAP_IN = 0.25;       // 「…」出现时的淡入

  function charWeight(c) {
    if (!c || /\s/.test(c)) return 0.34;                                 // 空格几乎没有字宽
    if (/[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(c)) return 1;   // 汉字 / 假名 / 谚文 / 全角
    if (/[，。！？、；：,.!?;:'"（）()]/.test(c)) return 0.85;             // 标点：有字宽但短
    return 0.55;                                                        // 拉丁字母 / 数字
  }

  /* 把一段文字按字宽摊到 [t0, t0 + span) 上 */
  function spreadChars(out, text, t0, span) {
    const list = [...String(text)];
    if (!list.length || !(span > 0)) return;
    const wsum = list.reduce((s, c) => s + charWeight(c), 0) || 1;
    const per = Math.min(span / wsum, MAX_CH);
    let t = t0;
    for (const c of list) {
      const d = per * charWeight(c);
      out.push({ c, t0: t, t1: t + d });
      t += d;
    }
  }

  function assignChars(lines) {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.chars && l.chars.length) continue;
      const next = lines[i + 1];
      const chars = [];
      if (l.words && l.words.length) {
        for (let w = 0; w < l.words.length; w++) {
          const seg = l.words[w];
          const end = w + 1 < l.words.length
            ? l.words[w + 1].t
            : Math.min(seg.t + 2.4, next ? next.t : seg.t + 2.4);
          spreadChars(chars, seg.text, seg.t, Math.max(0.12, end - seg.t));
        }
      } else {
        l.estimatedTiming = true;
        spreadChars(chars, l.text, l.t, next ? Math.max(0.3, next.t - l.t) : 4);
      }
      l.chars = chars;
    }
    return lines;
  }

  /* 网易云 yrc（逐字歌词）：一行形如
   *   [1000,2000](1000,300,0)你(1300,250,0)好
   * 时间单位是毫秒：行首 [起点, 行时长]，每个 (字起点, 字时长, 0) 后面跟这个字。
   * 有它就能真正按字对齐，不需要任何估计。 */
  function parseYRC(src) {
    if (!src) return [];
    const out = [];
    for (const raw of String(src).split(/\r?\n/)) {
      const head = /^\[(\d+),(\d+)\](.*)$/.exec(raw.trim());
      if (!head) continue;
      const chars = [];
      const re = /\((\d+),(\d+),-?\d+\)([^()]*)/g;
      let m;
      while ((m = re.exec(head[3]))) {
        const st = Number(m[1]) / 1000;
        const du = Number(m[2]) / 1000;
        const txt = m[3];
        if (!txt) continue;
        // 一个时间戳可能带多个字（含空格），按字宽均分这一小段
        const list = [...txt];
        const wsum = list.reduce((s, c) => s + charWeight(c), 0) || 1;
        let t = st;
        for (const c of list) {
          const d = du > 0 ? (du / wsum) * charWeight(c) : 0;
          chars.push({ c, t0: t, t1: t + d });
          t += d;
        }
      }
      /* yrc 的正文带前导空格（「 作词 : 法老」这种元信息行），
       * 而行文本要 trim，否则「字数 = 节点数」对不上、行首还会多一个空 span。
       * 两边一起去掉首尾空白字，保持一致。 */
      while (chars.length && !chars[0].c.trim()) chars.shift();
      while (chars.length && !chars[chars.length - 1].c.trim()) chars.pop();
      const text = chars.map(c => c.c).join('').trim();
      if (!text) continue;
      out.push({ t: Number(head[1]) / 1000, text, chars });
    }
    out.sort((a, b) => a.t - b.t);
    return out.filter((l, i) => i === 0 || l.t !== out[i - 1].t);
  }

  /* 给每行记下「下一句开口的时刻」和「最近一句有字的行」，都跳过空行。
   * 空档判定因此是一次减法，不用每帧往后扫歌词；空行（有 [mm:ss] 但没文字）
   * 不会被当成一个空档的边界，而是直接跨过去。 */
  function linkLines(lines) {
    let next = Infinity;
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      l.nextT = next;
      if (l.chars && l.chars.length) next = l.chars[0].t0;
    }
    let prev = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].chars && lines[i].chars.length) prev = i;
      lines[i].prevTimed = prev;
    }
    return lines;
  }

  /* 歌词入口：有逐字数据就用逐字，否则按行时间摊到字。
   * 译文只是「挂在行上的一个字符串」，合并完原词的时间轴与字数完全不变 ——
   * 逐字填充、空档「…」都只认 chars / nextT / prevTimed，看不到 tr。 */
  function buildLyrics(ly) {
    if (!ly) return [];
    const lrc = parseLRC(ly.text);
    const trs = ly.tr ? parseLRC(ly.tr) : [];
    /* 译文先挂到 lrc 行上：tlyric 与 lrc 是同一次接口返回的，行首时间戳一一对应，
     * 这一层几乎不会错。注意不能直接拿 yrc 的行首去对译文 —— 见下面的注释。 */
    if (trs.length) mergeTranslation(lrc, trs);
    const y = parseYRC(ly.yrc);
    if (ly.roma) {
      const romanized = parseLRC(ly.roma);
      const original = lrc.map(({ t, text }) => ({ t, text }));
      mergeTranslation(original, romanized);
      const timed = y.map(({ t, text }) => ({ t, text }));
      if (timed.length) {
        transferTranslation(timed, original);
        mergeTranslation(timed, romanized);
      }
      const target = y.length ? y : lrc;
      (y.length ? timed : original).forEach((row, i) => {
        if (row.tr && row.tr !== target[i].text) target[i].roma = row.tr;
      });
    }
    if (!y.length) return linkLines(assignChars(lrc));
    /* 有逐字数据时，行序与 lrc 是同一份（同一首歌、同一段歌词），
     * 但 yrc 的行首是「真正开口的时刻」，比 lrc 的行首晚，实测能差 0.7s 以上
     * （lrc 5.45 / yrc 5.46、lrc 8.12 / yrc 8.73……）。若按时间戳去配译文，
     * 一大半会超出容差被丢掉 —— 这正是「有译文的句子空白」的根因。
     * 所以先按行序把译文搬过来，再对剩下没搬到的行用时间戳兜底。 */
    transferTranslation(y, lrc);
    if (trs.length) mergeTranslation(y, trs);
    return linkLines(y);
  }

  /* ------------------------------------------------------------ 歌词翻译
   * 数据来源三级，越靠前越可信：
   *   1. 行内译文：同一个时间戳连着两行（双语 LRC），parseLRC 已挂到 l.tr；
   *   2. 独立翻译时间轴：网易云 tlyric / 本地 `同名.zh.lrc` / 内嵌第二条，
   *      先对齐到 lrc 行（时间戳一一对应），再按行序搬到逐字行上；
   *   3. 没有译文：l.tr 为空，渲染层不生成节点，布局与改动前完全一致。
   * 任何不确定的情况都选择「不显示」，而不是把上一句的译文错位贴到这一句。
   */
  const TR_TOL = 0.4;                                   // 译文与原文的行首允许偏差（秒）

  const normText = s => String(s || '').replace(/[\s\p{P}\p{S}]/gu, '');
  const hasLetter = s => /[0-9A-Za-z\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(s || ''));

  function mergeTranslation(lines, trs) {
    if (!lines.length || !trs || !trs.length) return lines;
    const inOrder = rows => rows.every((row, i) => i === 0 || rows[i - 1].t <= row.t)
      ? rows : rows.slice().sort((a, b) => a.t - b.t);
    trs = inOrder(trs);
    let j = 0;
    for (const l of inOrder(lines)) {
      // 两个时间轴都单调，指针只往前走
      while (j + 1 < trs.length && Math.abs(trs[j + 1].t - l.t) <= Math.abs(trs[j].t - l.t)) j++;
      const c = trs[j];
      if (!c) break;
      if (l.tr) continue;                               // 行内译文优先
      if (Math.abs(c.t - l.t) > TR_TOL) continue;        // 对不上就不挂
      if (!hasLetter(c.text)) continue;                 // 「//」之类的占位
      if (normText(c.text) === normText(l.text)) continue;  // 中文歌的「译文」与原文相同
      l.tr = c.text;
    }
    return lines;
  }

  /* 把 lrc 行上已挂好的译文，按「同样的行序 + 同样的正文」搬到逐字行上。
   * 只认归一化后正文完全相同的行，且在 6 行窗口内找 —— 对不上就不搬，
   * 后面还有时间戳兜底，宁可不显示也不贴错。 */
  function transferTranslation(lines, lrc) {
    if (!lines.length || !lrc.length) return lines;
    let j = 0;
    for (const l of lines) {
      const key = normText(l.text);
      let hit = -1;
      for (let w = 0; w < 6 && j + w < lrc.length; w++) {
        if (normText(lrc[j + w].text) === key) { hit = j + w; break; }
      }
      if (hit < 0) continue;
      if (!l.tr && lrc[hit].tr) l.tr = lrc[hit].tr;
      j = hit + 1;
    }
    return lines;
  }

  // 提前 40 毫秒切行，连续播放时优先检查上一帧及其后继。
  function findActiveLyricIndex(arr, timeSec, prev = -1) {
    const at = timeSec + 0.04;
    if (prev >= 0 && prev < arr.length) {
      const next = prev + 1;
      if (arr[prev].t <= at && (next === arr.length || at < arr[next].t)) return prev;
      if (next < arr.length && arr[next].t <= at
          && (next + 1 === arr.length || at < arr[next + 1].t)) return next;
    }
    let lo = 0, hi = arr.length - 1, idx = -1;
    while (lo <= hi) {                 // 二分，长歌词也不至于每帧线性扫
      const mid = (lo + hi) >> 1;
      if (arr[mid].t <= at) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return idx;
  }

  function findLyricGap(lines, index, timeSec) {
    const host = index >= 0 ? (lines[index].prevTimed ?? -1) : -1;
    if (host < 0) return null;
    const { chars, nextT: to } = lines[host];
    const from = chars[chars.length - 1].t1;
    // 最后一句没有下一句，填满就停。
    if (Number.isFinite(to) && to - from > GAP_MIN && timeSec >= from && timeSec < to) {
      return { index: host, from, to, charCount: chars.length };
    }
    return null;
  }

  function computeGapProgress(t, from, to) {
    const fillEnd = to - GAP_LEAD;
    const p = clamp((t - from) / Math.max(0.2, fillEnd - from), 0, 1);
    let op = clamp((t - from) / GAP_IN, 0, 1);          // 出现时淡入，别硬闪
    if (t > fillEnd) {
      const k = clamp((t - fillEnd) / GAP_FADE, 0, 1);
      op *= 1 - k * k * (3 - 2 * k);                    // smoothstep：收尾不硬切
    }
    const pp = Math.round(p * 1000) / 10;
    const oo = Math.round(op * 100) / 100;
    return { percent: pp, opacity: oo };
  }

  function charFraction({ t0, t1 }, timeSec) {
    const span = t1 - t0;
    return span > 0 ? clamp((timeSec - t0) / span, 0, 1) : 1;
  }

  function findActiveLyricChar(chars, lt) {
    let chIdx = -2;                        // -2 一个字还没唱；n 表示已唱完 n 个字
    let frac = 0;
    if (chars?.length && lt >= chars[0].t0) {
      let k = 0;
      for (let j = 0; j < chars.length; j++) {            // 字是顺序的，扫一遍就够（一句最多几十字）
        if (lt >= chars[j].t0) k = j; else break;
      }
      frac = charFraction(chars[k], lt);
      /* 当前字已播完（常见于空格 0ms 切片或空格后的句内停顿）时，推进到下一字的同时
       * 必须把 frac 归零，否则下一字会被误刷成 --p: 100%，到其 t0 时再跳回 0% 引发闪烁。 */
      if (frac >= 1) {
        chIdx = k + 1;
        frac = 0;
      } else {
        chIdx = k;
      }
      if (chIdx >= chars.length) { chIdx = chars.length; frac = 0; }    // 整句唱完，保持填满
    }
    return { chIdx, frac };
  }

  // 悬浮歌词按整行字数计算填充百分比。
  function computeLineProgress(chars, lt) {
    let pct = 0;
    if (chars && chars.length) {
      const firstT = chars[0].t0;
      const lastT = chars[chars.length - 1].t1;
      if (lt >= lastT) pct = 100;
      else if (lt > firstT) {
        let done = 0;
        for (let j = 0; j < chars.length; j++) {
          if (lt >= chars[j].t1) done = j + 1;
          else if (lt >= chars[j].t0) {
            done = j + charFraction(chars[j], lt);
            break;
          } else break;
        }
        pct = clamp((done / chars.length) * 100, 0, 100);
      }
    }
    return pct;
  }

  function upstreamLyricLrc(lines) {
    return (lines || []).map(l => {
      const ticks = Math.round(l.t * 100);
      const minute = String(Math.floor(ticks / 6000)).padStart(2, '0');
      const second = String(Math.floor(ticks / 100) % 60).padStart(2, '0');
      const fraction = String(ticks % 100).padStart(2, '0');
      return `[${minute}:${second}.${fraction}]${l.text}`;
    }).join('\n');
  }

  function yrcToLrc(yrc) {
    const lines = [];
    for (const raw of (typeof yrc === 'string' ? yrc : '').split(/\r?\n/)) {
      const line = /^\[(\d+),\d+\](.*)$/.exec(raw.trim());
      if (!line) continue;
      const text = line[2].replace(/\(\d+,\d+,-?\d+\)/g, '').trim();
      if (text) lines.push({ t: Number(line[1]) / 1000, text });
    }
    return upstreamLyricLrc(lines);
  }

  return {
    decodeHtmlEntities, cleanBilibiliLyricQuery, scoreBilibiliLyricCandidate, isBilibiliDurationAutoEligible,
    parseLRC, parseYRC, buildLyrics, mergeTranslation, findActiveLyricIndex,
    findActiveLyricChar, computeLineProgress, findLyricGap, computeGapProgress, upstreamLyricLrc, yrcToLrc
  };
});
