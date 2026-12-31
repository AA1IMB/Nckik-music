'use strict';

/* ------------------------------------------------------------------ 封面缓存 */
/* 内嵌封面动辄几 MB 的 base64，不能永久挂在曲目对象上；只留最近若干张。 */
const coverCache = new Map();
const COVER_MAX = 10;
const getCover = p => coverCache.get(p) || null;
const playbackCover = track => getCover(playbackTrackOf(track).path) || getCover(track.path);
function setCover(p, dataUrl) {
  if (!dataUrl) return;
  coverCache.delete(p);
  coverCache.set(p, dataUrl);
  while (coverCache.size > COVER_MAX) coverCache.delete(coverCache.keys().next().value);
}

/* 封面取不到时 5 分钟内不再重试：切歌来回跳不至于每次都打一次网络。
 * 超过时限再试，避免一次断网把封面永久钉死。 */
const coverFail = new Map();
const COVER_FAIL_TTL = 5 * 60 * 1000;

/**
 * 封面唯一入口。三条来源最终都变成 data URL：
 *   本地内嵌图 / 同目录 cover.*（主进程读文件）→ trackDetail.cover
 *   网易云 coverUrl（主进程下载）            → neCover
 * 失败一律返回 null，由调用方降级到中性色与占位文案，不抛异常打断播放链。
 */
async function loadArt(k) {
  if (!k) return null;
  const hit = getCover(k.path);
  if (hit) return hit;

  /* 哔哩哔哩：封面就是搜索结果里的 pic，按 URL 向主进程要一次小图。
   * 没有 pic 的稿件给 null，由调用方降级到中性色占位。 */
  if (isBil(k)) {
    if (!k.coverUrl) { k.coverError = ''; return null; }
    const failAt = coverFail.get(k.path);
    if (failAt && Date.now() - failAt < COVER_FAIL_TTL) return null;
    let rb;
    try { rb = await window.api.bilCover(k.coverUrl, 500); }
    catch (e) { rb = { ok: false, error: { message: String((e && e.message) || e) } }; }
    if (rb && rb.ok && rb.dataUrl) {
      setCover(k.path, rb.dataUrl);
      k.coverError = '';
      return rb.dataUrl;
    }
    coverFail.set(k.path, Date.now());
    k.coverError = (rb && rb.error && rb.error.message) || '封面加载失败';
    return null;
  }

  if (!isNet(k)) return null;

  if (!k.coverUrl) {
    /* 早期版本从搜索结果入库的曲目没有专辑图字段，库里的 coverUrl 就是空的；
     * 光靠本机数据永远补不上，先按 netId 向接口要一次再决定要不要放弃。 */
    if (await healNetCover(k)) persistLibrary();
  }
  if (!k.coverUrl) { k.coverError = ''; return null; }   // 接口也没给：不是加载失败
  const at = coverFail.get(k.path);
  if (at && Date.now() - at < COVER_FAIL_TTL) return null;

  let r;
  try { r = await window.api.neCover(k.coverUrl); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }

  if (r && r.ok && r.dataUrl) {
    setCover(k.path, r.dataUrl);
    k.coverError = '';
    return r.dataUrl;
  }
  coverFail.set(k.path, Date.now());
  k.coverError = (r && r.error && r.error.message) || '封面加载失败';
  return null;
}

/* 网易云曲目缺封面地址时按 netId 向接口补一次。
 * 背景：早期版本从搜索结果入库的歌没有专辑图字段，coverUrl 一直是空的，
 * 界面上就是「网易云没有为该曲目提供封面」——其实接口是有的，只是没再问过。
 * 只补内存字段，落盘由调用方决定。 */
const coverHeal = new Set();         // 正在补的 netId，避免同一首并发打两次
async function healNetCover(t) {
  if (!t || !isNet(t) || t.coverUrl || !t.netId) return false;
  if (coverHeal.has(t.netId)) return false;
  coverHeal.add(t.netId);
  try {
    const r = await window.api.neSongs([t.netId]);
    const hit = (r && r.ok && Array.isArray(r.tracks)) ? r.tracks[0] : null;
    if (!hit || !hit.coverUrl) return false;
    t.coverUrl = hit.coverUrl;
    if (!t.album && hit.album) t.album = hit.album;
    if (!t.albumId && hit.albumId) t.albumId = hit.albumId;
    return true;
  } catch { return false; }          // 离线：保持占位，下次启动再补
  finally { coverHeal.delete(t.netId); }
}

/* 启动后扫一遍曲库里缺封面的网易云曲目（一次接口最多 200 个 id），
 * 补到的写回 library.json 并重画列表，用户不用手动清缓存。 */
async function healNetCovers() {
  const miss = S.tracks.filter(t => isNet(t) && t.netId && !t.coverUrl);
  if (!miss.length) return 0;
  let changed = 0;
  for (let i = 0; i < miss.length; i += 100) {
    const chunk = miss.slice(i, i + 100);
    let tracks = null;
    try {
      const r = await window.api.neSongs(chunk.map(t => t.netId));
      tracks = (r && r.ok && Array.isArray(r.tracks)) ? r.tracks : null;
    } catch { tracks = null; }
    if (!tracks) continue;
    const byId = new Map(tracks.map(x => [x.netId, x]));
    for (const t of chunk) {
      const hit = byId.get(t.netId);
      if (!hit || !hit.coverUrl) continue;
      t.coverUrl = hit.coverUrl;
      if (!t.album && hit.album) t.album = hit.album;
      if (!t.albumId && hit.albumId) t.albumId = hit.albumId;
      changed++;
    }
  }
  if (!changed) return 0;
  persistLibrary();
  if (S.srcMode !== 'net') renderLibrary();
  // 正在放的这首刚好就是补到的：把封面和主色一起补上
  const k = curTrack();
  if (k && isNet(k) && k.coverUrl && !getCover(k.path)) {
    const art = await loadArt(k);
    if (art) {
      const c = await accentFrom(art);
      if (c) setAccent(c);
      paintMeta();
    }
  }
  return changed;
}

/* 歌词每首歌独立时间偏移（秒）：正数=歌词提前显示，负数=歌词延后 */
function curLyricOffset() {
  const k = curTrack();
  const map = S.settings && S.settings.lyricOffsets;
  if (!k || !k.path || !map || typeof map !== 'object') return 0;
  const v = Number(map[favoriteId(k.path)]);
  return Number.isFinite(v) ? clamp(Math.round(v * 10) / 10, -15, 15) : 0;
}

const canMatchLyrics = k => !!(k && k.path);
const bilBindingKey = track => isBil(track) ? favoriteId(track.path) : '';
const lyricBindingKey = track => track?.path ? favoriteId(track.path) : '';
const lyricBindingOf = track => {
  const key = lyricBindingKey(track);
  if (!key) return undefined;
  return NckikCore.playlistCodec.lyricBindingFor(S.settings?.lyricBindings, key)
    || (isBil(track) ? NckikCore.playlistCodec.bilLyricBindingFor(S.settings?.bilLyricBindings, key) : undefined);
};
const bilLyricBindingOf = track => lyricBindingOf(track);
const BIL_LYRIC_DISABLED_HINT = '已关闭该视频的在线歌词 · 可点下方手动匹配';
const LYRIC_DISABLED_HINT = '已清除该曲目的配词 · 可点下方手动匹配或恢复默认';

function paintLyricTools() {
  const box = $('#lyrTools');
  if (!box) return;
  const has = S.lyrics.length > 0;
  const canMatch = canMatchLyrics(curTrack());
  const off = curLyricOffset();
  box.classList.toggle('show', has || canMatch);
  box.classList.toggle('shifted', has && Math.abs(off) >= 0.05);
  box.classList.toggle('match-only', canMatch && !has);
  $('#btnLyrMatch').hidden = !canMatch;
  $('#btnLyrEmptyMatch').hidden = !canMatch;
  const btn = $('#btnLyrReset');
  if (btn) btn.textContent = (off > 0 ? '+' : '') + off.toFixed(1) + 's';
}

function setLyricOffset(nextVal) {
  const k = curTrack();
  if (!k || !k.path) return;
  if (!S.settings.lyricOffsets || typeof S.settings.lyricOffsets !== 'object') {
    S.settings.lyricOffsets = {};
  }
  const v = clamp(Math.round(Number(nextVal || 0) * 10) / 10, -15, 15);
  const id = favoriteId(k.path);
  if (Math.abs(v) < 0.05) {
    delete S.settings.lyricOffsets[id];
  } else {
    delete S.settings.lyricOffsets[id];
    S.settings.lyricOffsets[id] = v;
    const keys = Object.keys(S.settings.lyricOffsets);
    while (keys.length > 200) delete S.settings.lyricOffsets[keys.shift()];
  }
  paintLyricTools();
  saveSettings();
  renderFrameOnce();
}

function renderLyrics() {
  stopLyricAnimations();
  const box = $('#lnInner');
  box.innerHTML = '';
  S.lnNodes = [];
  S.lnChars = [];
  S.lnGaps = [];
  S.curChLine = -1;
  S.curCh = -2;
  S.curFrac = -1;
  S.gapNode = null;
  S.gapP = -1;
  S.gapOp = -1;
  S.lastLy = -1;
  $('#lyrEmpty').classList.toggle('show', S.lyrics.length === 0);
  paintLyricTools();
  if (!S.lyrics.length) {
    box.style.transform = 'translateY(0)';
    box.style.paddingTop = '0px';       // 不清掉会残留上一首的居中补白
    box.style.paddingBottom = '0px';
    delete box.dataset.pad;
    return;
  }
  const frag = document.createDocumentFragment();
  S.lyrics.forEach((l, i) => {
    const d = document.createElement('div');
    d.className = 'ln';
    d.dataset.i = i;
    /* 原文与「…」都放进 .ln-tx：它是 inline-block，宽度贴合文字本身，
     * 「…」才能靠 left:100% 挂在句子末尾。译文 .tr 是它的兄弟块 ——
     * 长译文只会自己换行，不会把行宽撑宽、把「…」推到右边去。 */
    const tx = document.createElement('span');
    tx.className = 'ln-tx';
    /* 每个字一个 span：填充按字推进（--p 逐字写），不是整行扫一条渐变。
     * 单个 span 仍然只栅格化一层渐变裁进字形，不会出现两层文字的白边。 */
    const chars = l.chars && l.chars.length ? l.chars : null;
    if (chars) {
      const spans = [];
      const cf = document.createDocumentFragment();
      for (const ch of chars) {
        const s = document.createElement('span');
        s.className = 'ch';
        s.textContent = ch.c;
        cf.appendChild(s);
        spans.push(s);
      }
      tx.appendChild(cf);
      S.lnChars.push(spans);
    } else {
      tx.textContent = l.text;         // 兜底：没有任何字级数据时按整行
      S.lnChars.push(null);
    }
    /* 空档里的「…」：它不是装饰，而是「这一句还没唱完」的延续 ——
     * 挂在本句末尾，跟着时间轴匀速填满、再渐隐，细节见 paintGap()。
     * 分两层：外层 .gap 由 JS 按时间轴写出入场 / 渐隐（--p 也写在它上面），
     * 内层 .gap-t 只用 CSS 关键帧做呼吸 —— 两者相乘，互不干扰。 */
    const gap = document.createElement('span');
    gap.className = 'gap';
    const gapText = document.createElement('span');
    gapText.className = 'gap-t';
    gapText.textContent = '…';
    gap.appendChild(gapText);
    tx.appendChild(gap);
    S.lnGaps.push(gap);
    d.appendChild(tx);
    /* 译文：只有真的对齐上了、且不是空白才建节点。它是纯静态文本，不参与 --p、
     * 不参与空档判定 —— 逐字填充与「…」永远只作用在原文那一层。
     * 匹配不到时干脆不建节点（降级为不显示），而不是留一个空块把行撑高。 */
    const trText = l.tr ? String(l.tr).trim() : '';
    if (l.roma) {
      const roma = document.createElement('div');
      roma.className = 'roma' + (l.roma === trText ? ' same-tr' : '');
      roma.textContent = l.roma;
      d.appendChild(roma);
    }
    if (trText) {
      const tr = document.createElement('div');
      tr.className = 'tr';
      tr.textContent = trText;
      d.appendChild(tr);
    }
    frag.appendChild(d);
    S.lnNodes.push(d);
  });
  box.appendChild(frag);
}

function currentLineIndex(t = pbTime()) {
  return findActiveLyricIndex(S.lyrics, t, S.lastLy);
}

let lyricPadTop;
function centerLine(i) {
  const box = $('#lnInner');
  const col = box.parentElement;
  const el = box.children[i];
  if (!el) return;
  // 上下各补「容器的一半」：首句与尾句也能滚到中轴，而不是被顶在边上。
  // 补白只跟容器高度有关，不跟某一行的行高有关 —— 早先按
  // (容器高 − 本行高)/2 算，长句折行时 padding 会突变，而 padding 不受
  // transition 管、transform 有 0.55s 过渡，两者叠在一起，切行时能看见
  // 歌词「先跳一下再滑过去」。固定半高后只有 transform 在动。
  const height = col.clientHeight;
  const pad = Math.max(0, Math.round(height / 2));
  if (box.dataset.pad !== String(pad)) {
    box.style.paddingTop = pad + 'px';
    box.style.paddingBottom = pad + 'px';
    box.dataset.pad = String(pad);
    lyricPadTop = undefined;
  }
  // offsetTop 从列的 padding 盒算起，而中轴要的是整列（含 padding）的中线，
  // 少补这一项，窗口模式下每一句都会整体偏低 8px（列有 padding-top: 8px）
  lyricPadTop ??= parseFloat(getComputedStyle(col).paddingTop) || 0;
  const y = el.offsetTop + el.offsetHeight / 2 + lyricPadTop - height / 2;
  box.style.transform = 'translateY(' + (-y) + 'px)';
}

// 切换字号前记录邻近行的可见位置，布局只更新一次，再用合成层消化位移。
const lyricAnimations = new Set();
function stopLyricAnimations() {
  for (const animation of lyricAnimations) animation.cancel();
  lyricAnimations.clear();
}

function lyricTravelMs(speed, rate, interval) {
  const pace = clamp(Number(speed) || 100,50,150) / 100;
  const playback = clamp(Number(rate) || 1,.5,2);
  const budget = interval > 0 ? interval * 800 / playback : 800;
  return Math.round(clamp(Math.min(480 / pace / Math.sqrt(playback),budget),110,800));
}

function switchLyricLine(nodes, from, to) {
  const interval = S.lyrics[to+1]?.t - S.lyrics[to]?.t;
  const duration = lyricTravelMs(S.settings.lyricSpeed, S.excl.active ? 1 : audio.playbackRate, interval);
  $('#lnInner').style.setProperty('--line-fade', Math.round(duration * .75) + 'ms');
  const animate = from >= 0 && to >= 0 && Math.abs(to - from) <= 3 && !audio.seeking &&
    !S.settings.lowMotion && !isPlayerWindowBackground() && !document.body.classList.contains('lyr-resize') &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 仅在视口附近测量两次布局。提前记录中断状态，连续换句时平缓接续。
  const continuing = lyricAnimations.size > 0;
  const visible = animate ? nodes.slice(Math.max(0, to - 10), to + 11) : [];
  const before = visible.map(node => node.getBoundingClientRect());
  stopLyricAnimations();
  nodes[from]?.classList.remove('on');
  nodes[to]?.classList.add('on');
  if (to >= 0) centerLine(to);
  const after = visible.map(node => node.getBoundingClientRect());
  visible.forEach((node, index) => {
    const delta = before[index].top - after[index].top;
    if (Math.abs(delta) > window.innerHeight * .85) return;
    if (Math.max(before[index].bottom, after[index].bottom) < 0 ||
        Math.min(before[index].top, after[index].top) > window.innerHeight) return;
    // 长句换行可能令行高成倍变化，限制缩放以免遮挡邻行。
    const scale = Math.max(.64, Math.min(1.55, before[index].height / after[index].height));
    if (!Number.isFinite(scale) || !scale || (Math.abs(delta) < .2 && scale === 1)) return;
    const animation = node.animate([
      { transform: `translateY(${delta}px) scale(${scale})` },
      { transform: 'none' }
    ], { duration, easing: continuing ? 'cubic-bezier(.2,.52,.27,1)' : 'cubic-bezier(.25,.68,.24,1)' });
    lyricAnimations.add(animation);
    animation.onfinish = animation.oncancel = () => lyricAnimations.delete(animation);
  });
}

let lyrLockTimer = 0, lyrLockRAF = 0;

function centerFrame() {
  if (S.lastLy >= 0) centerLine(S.lastLy);
}

function lockLyricMotion(hold = 220, morph = false) {
  stopLyricAnimations();
  document.body.classList.add('lyr-resize');
  /* morph：进/出全屏时顺带把「换版」软化成一次 240ms 的推近 + 淡入
   * （样式在 app.css 的 fsSettle）。正在拖窗口边时不加，拖动要跟手。 */
  if (morph) document.body.classList.add('fs-swap');
  centerFrame();
  if (!lyrLockRAF) {
    const step = () => {
      lyrLockRAF = 0;
      if (!document.body.classList.contains('lyr-resize')) return;
      centerFrame();
      lyrLockRAF = requestAnimationFrame(step);
    };
    lyrLockRAF = requestAnimationFrame(step);
  }
  clearTimeout(lyrLockTimer);
  lyrLockTimer = setTimeout(unlockLyricMotion, hold);
}

function unlockLyricMotion() {
  document.body.classList.remove('lyr-resize');
  document.body.classList.remove('fs-swap');
  clearTimeout(lyrLockTimer);
  if (lyrLockRAF) { cancelAnimationFrame(lyrLockRAF); lyrLockRAF = 0; }
  centerFrame();
}

/* 逐字填充：算出「该填到第几个字、这个字填了几成」，只写变化的那几个 span。
 * 已完成 / 还没轮到的字只在字下标变化时批量刷一次，不每帧写几十个样式。 */
function paintChars(i, chIdx, frac) {
  const spans = S.lnChars[i];
  const chars = S.lyrics[i] && S.lyrics[i].chars;
  if (!spans || !chars || !chars.length) return;
  const sameLine = S.curChLine === i;
  // 尚未开唱时沿用样式表的初始值，已填过的行在回跳时清空。
  if (chIdx !== S.curCh || (!sameLine && chIdx >= 0)) {
    if (sameLine && S.curCh >= 0 && chIdx > S.curCh && chIdx <= spans.length) {
      for (let j = S.curCh; j < chIdx; j++) spans[j].style.setProperty('--p', '100%');
    } else {
      for (let j = 0; j < spans.length; j++) {
        spans[j].style.setProperty('--p', j < chIdx ? '100%' : '0%');
      }
    }
    S.curChLine = i;
    S.curCh = chIdx;
    S.curFrac = -1;
  }
  if (chIdx >= 0 && chIdx < spans.length) {
    const p = Math.round(frac * 1000) / 10;      // 0.1% 精度够用，省掉无谓重绘
    if (p !== S.curFrac) {
      S.curFrac = p;
      spans[chIdx].style.setProperty('--p', p + '%');
    }
  }
}

/* 空档期的「…」：把它当成一句来唱。
 * 从上一句最后一个字唱完起匀速填，到下一句开口前 GAP_LEAD 秒正好填满，
 * 再用 GAP_FADE 秒平滑收没 —— 不做放大缩小的脉冲，节奏完全由时间轴决定。
 * 透明度逐帧写、不交给 CSS transition：seek 之后要立刻对上，不能被过渡拖住。 */
function paintGap(at, t, from, to) {
  const gap = S.lnGaps[at] || S.lnNodes[at]?.querySelector('.gap');
  if (!gap) return;
  if (gap !== S.gapNode) {
    hideGap();                            // 换了一句：先把上一行的收掉
    S.gapNode = gap;
    gap.classList.add('ongap');           // 呼吸动画随空档开场，天然从最暗的相位起
  }
  const { percent: pp, opacity: oo } = computeGapProgress(t, from, to);
  if (pp !== S.gapP) { S.gapP = pp; gap.style.setProperty('--p', pp + '%'); }
  if (oo !== S.gapOp) { S.gapOp = oo; gap.style.opacity = String(oo); }
}

function hideGap() {
  if (!S.gapNode) return;
  S.gapNode.classList.remove('ongap');   // 摘掉呼吸：隐藏的歌词不该继续跑动画
  S.gapNode.style.opacity = '0';
  S.gapNode.style.setProperty('--p', '0%');
  S.gapNode = null;
  S.gapP = -1;
  S.gapOp = -1;
}

/* t 由播放时钟传入，不再取 audio.currentTime —— 后者只有 ~4Hz，逐帧插值才顺滑 */
function updateLyric(t) {
  if (t == null) t = pbTime();
  if (!S.lyrics.length || !S.lnNodes.length) return;
  const lt = t + curLyricOffset();
  const i = currentLineIndex(lt);
  if (i !== S.lastLy) {
    const nodes = S.lnNodes;
    if (S.lastLy >= 0 && nodes[S.lastLy]) {
      paintChars(S.lastLy, -2, 0);        // 上一句清空，回跳时重新填
    }
    switchLyricLine(nodes, S.lastLy, i);
    S.lastLy = i;
    S.curChLine = -1;
    S.curCh = -2;
    S.curFrac = -1;
  }

  /* 先看是不是落在两句之间的大空档里：整段交给「…」，正文不再动 */
  const gap = findLyricGap(S.lyrics, i, lt);
  if (gap) {
    paintChars(gap.index, gap.charCount, 0);
    paintGap(gap.index, lt, gap.from, gap.to);
    return;
  }
  hideGap();

  const at = i >= 0 ? i : 0;
  const line = S.lyrics[at];
  if (!line) return;
  const chars = line.chars;
  // 空行（只有 [mm:ss] 没有字）不参与填充：「…」只服务真正的空档
  if (!chars || !chars.length) return;

  if (line.estimatedTiming && S.settings.wholeLineLrc !== false) {
    if (i >= 0) paintChars(at, chars.length, 0);
    return;
  }
  const { chIdx, frac } = findActiveLyricChar(chars, lt);
  paintChars(at, chIdx, frac);
}

/* 翻译的显隐只用一个 body 类：切的时候不重建歌词节点、不碰 audio，
 * 关掉后行高变化会让列表偏离中轴，顺手重新居中一次。 */
function applyTransVisibility() {
  document.body.classList.toggle('show-roma', !!S.settings.lyricRoma);
  document.body.classList.toggle('no-tr', S.settings.lyricTrans === false);
  if (S.lastLy >= 0) centerLine(S.lastLy);
}

function lyricHint(k, ly) {
  if (ly?.note) return ly.note;
  const binding = lyricBindingOf(k);
  if (binding?.disabled) return isBil(k) ? BIL_LYRIC_DISABLED_HINT : LYRIC_DISABLED_HINT;
  return isBil(k) || isNet(k) ? '暂无歌词，可在线匹配' : '暂无歌词。可在线匹配，或将同名 .lrc 文件放入歌曲所在文件夹。';
}

function setLyrHint(k, ly) {
  $('#lyrEmptyHint').textContent = lyricHint(k, ly);
}

let lyricMatch = null;

function restoreLyricPreview(match) {
  const original = match.original;
  match.original = null;
  match.preview = null;
  if (!original || curTrack()?.path !== match.path) return;
  S.lyrics = original.lyrics;
  S.lyricSrc = original.source;
  $('#lyrEmptyHint').textContent = original.hint;
  renderLyrics();
  renderFrameOnce();
  renderFmtPopover();
}

function finishLyricMatch(restore = true) {
  const match = lyricMatch;
  if (!match) return;
  lyricMatch = null;
  const pop = $('#popLyrMatch');
  pop.classList.remove('show');
  popRO?.unobserve(pop);
  if (restore) restoreLyricPreview(match);
}

function paintLyricMatch(match, status) {
  const binding = lyricBindingOf(curTrack());
  if (binding?.disabled && !match.preview) {
    status = (match.bilibili ? '已关闭该视频的在线歌词 · ' : '已清除该曲目配词 · ') + status;
  } else if (binding?.key && !match.preview && !match.pending) {
    const label = [binding.sourceLabel, binding.title].filter(Boolean).join(' · ');
    if (label) status = '当前记忆：' + label + ' · ' + status;
  }
  $('#lyrMatchStatus').textContent = status;
  syncLyricMatchClear(match);
  $('#lyrMatchTr').hidden = !match.preview?.tr;
  $('#lyrMatchSave').disabled = !match.preview || match.pending || match.saving;
  $('#lyrMatchSearch').disabled = match.saving;
  $('#lyrMatchQuery').disabled = match.saving;
  for (const btn of $$('#lyrMatchResults [data-lyr-key]')) {
    btn.disabled = match.saving;
    btn.setAttribute('aria-pressed', String(btn.dataset.lyrKey === match.preview?.key));
  }
}

function syncLyricMatchClear(match) {
  const clear = $('#lyrMatchClear');
  const restore = $('#lyrMatchRestore');
  const binding = lyricBindingOf(curTrack());
  const lyrics = match.original?.lyrics || S.lyrics;
  clear.hidden = binding?.disabled === true || (!lyrics.length && !binding?.key);
  clear.disabled = match.saving;
  if (restore) {
    restore.hidden = !binding;
    restore.disabled = match.saving;
  }
}

function renderLyricCandidates(match) {
  $('#lyrMatchResults').innerHTML = match.items.map(item => {
    const diff = item.duration > 0 && match.duration > 0 ? Math.round(item.duration - match.duration) : null;
    const gap = diff === null ? '时长未知' : '时差 ' + (diff > 0 ? '+' : '') + diff + 's';
    return `<button type="button" class="lyr-match-result" data-lyr-key="${esc(item.key)}">
      <span class="lyr-match-source">${esc(item.sourceLabel)}</span>
      <span><b>${esc(item.title || '未知曲目')}</b><small>${esc(item.artist || '未知艺人')}</small></span>
      <span class="lyr-match-gap">${gap}</span></button>`;
  }).join('');
}

async function searchLyricMatch() {
  const match = lyricMatch;
  if (!match || match.saving) return;
  const request = ++match.request;
  const query = $('#lyrMatchQuery').value.trim();
  match.items = [];
  restoreLyricPreview(match);
  renderLyricCandidates(match);
  match.pending = !!query;
  paintLyricMatch(match, query ? '正在匹配歌词…' : '输入歌名或艺人开始搜索');
  if (!query) return;
  let status;
  try {
    const original = query === match.query;
    const r = await window.api.lyricSearch({
      title: original ? match.title : query, artist: original ? match.artist : '', duration: match.duration,
      ...(match.bilibili && { source: 'bilibili', cleanQuery: query })
    });
    if (lyricMatch !== match || request !== match.request) return;
    if (!r?.ok) throw new Error(r?.error?.message || '搜索失败');
    match.items = r.items || [];
    renderLyricCandidates(match);
    status = match.items.length ? '选择歌曲预览歌词' : '没找到匹配的歌词，换个关键词试试';
  } catch (e) {
    status = '搜索失败：' + e.message;
  }
  if (lyricMatch !== match || request !== match.request) return;
  match.pending = false;
  paintLyricMatch(match, status);
}

async function previewLyricMatch(item) {
  const match = lyricMatch;
  if (!match || match.saving || !item) return;
  const request = ++match.request;
  match.pending = true;
  paintLyricMatch(match, '正在获取歌词…');
  let status;
  try {
    const ly = await window.api.lyricFetchCandidate({ key: item.key });
    if (lyricMatch !== match || request !== match.request) return;
    if (!ly?.ok) throw new Error(ly?.error?.message || '读取失败');
    const preview = {
      key: item.key, text: ly.text || '', roma: ly.roma || '', yrc: ly.yrc || '', tr: ly.tr || '',
      title: item.title, artist: item.artist, sourceLabel: ly.source || item.sourceLabel
    };
    const lyrics = buildLyrics(preview);
    if (!lyrics.some(line => line.text)) throw new Error('这首歌的歌词没有时间标记');
    match.original ||= {
      lyrics: S.lyrics, source: S.lyricSrc, hint: $('#lyrEmptyHint').textContent
    };
    match.preview = preview;
    S.lyrics = lyrics;
    S.lyricSrc = preview.sourceLabel + ' · 预览';
    renderLyrics();
    renderFrameOnce();
    renderFmtPopover();
    status = match.local ? '正在预览 · 保存并记住后下次播放自动加载' : '正在预览 · 记住配词后下次播放自动加载';
  } catch (e) {
    status = e.message;
  }
  if (lyricMatch !== match || request !== match.request) return;
  match.pending = false;
  paintLyricMatch(match, status);
}

function commitLyricBinding(track, binding, ly, message) {
  const key = lyricBindingKey(track);
  if (!key) return;
  const record = { ...binding, updatedAt: Date.now() };
  const nextAll = { ...S.settings.lyricBindings, [key]: record };
  if (isBil(track)) {
    const base = key.replace(/:\d+$/, '');
    const nextBil = { ...S.settings.bilLyricBindings, [key]: record };
    for (const legacy of [base, base + ':0']) {
      if (legacy !== key) {
        delete nextBil[legacy];
        delete nextAll[legacy];
      }
    }
    S.settings.bilLyricBindings = NckikCore.playlistCodec.normalizeBilLyricBindings(nextBil);
  }
  S.settings.lyricBindings = NckikCore.playlistCodec.normalizeLyricBindings(nextAll, { allowLocalPath: true });
  // 立即同步设置到主进程，避免 200ms 防抖窗口内紧接着的 track:lyric 读到过期绑定。
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!backupState.importing) window.api.setSettings(window.PersonalMusic?.settings() ?? S.settings);
  ++lyricReadSeq;
  clearLyricPrefetch();
  finishLyricMatch(false);
  showPlaybackLyrics(track, ly, loadSeq, true);
  toast(message);
}

function restoreDefaultLyricMatch() {
  const track = curTrack();
  if (!lyricMatch || lyricMatch.path !== track?.path) return;
  const key = lyricBindingKey(track);
  if (!key) return;
  const nextAll = { ...S.settings.lyricBindings };
  delete nextAll[key];
  if (isBil(track)) {
    const base = key.replace(/:\d+$/, '');
    const nextBil = { ...S.settings.bilLyricBindings };
    for (const k of [key, base, base + ':0']) {
      delete nextBil[k];
      delete nextAll[k];
    }
    S.settings.bilLyricBindings = NckikCore.playlistCodec.normalizeBilLyricBindings(nextBil);
  }
  S.settings.lyricBindings = NckikCore.playlistCodec.normalizeLyricBindings(nextAll, { allowLocalPath: true });
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!backupState.importing) window.api.setSettings(window.PersonalMusic?.settings() ?? S.settings);
  clearLyricPrefetch();
  finishLyricMatch(false);
  void readPlaybackLyrics(track, loadSeq, true, { ignoreBinding: true }).catch(() => {});
  toast('已恢复默认歌词');
}

function clearBilLyricMatch() {
  const track = curTrack();
  if (!lyricMatch || lyricMatch.path !== track?.path || $('#lyrMatchClear').hidden) return;
  const note = isBil(track) ? BIL_LYRIC_DISABLED_HINT : LYRIC_DISABLED_HINT;
  commitLyricBinding(track, { disabled: true }, { note }, isBil(track) ? '已清除该视频的在线歌词' : '已清除该曲目配词');
}

async function saveLyricMatch() {
  const match = lyricMatch;
  const playing = curTrack();
  if (!match?.preview || match.pending || match.saving || playing?.path !== match.path) return;
  const saveTr = $('#lyrMatchSaveTr').checked;
  const { key, title, artist, sourceLabel, text, yrc, tr } = match.preview;
  if (!match.local) {
    commitLyricBinding(playing, { key, title, artist, sourceLabel, saveTr },
      { text, yrc, tr: saveTr ? tr : '', source: sourceLabel + ' · 已绑定' },
      saveTr && tr ? '已绑定歌词和译文' : '已绑定歌词');
    return;
  }
  match.saving = true;
  paintLyricMatch(match, '正在保存歌词…');
  let r;
  try {
    r = await window.api.lyricSaveSidecar({ audioPath: match.path, text, tr, saveTr });
    if (!r?.ok) throw new Error(r?.error?.message || '无法保存歌词');
  } catch (e) {
    if (lyricMatch === match) {
      match.saving = false;
      paintLyricMatch(match, '保存失败：' + e.message);
    } else toast('保存歌词失败：' + e.message);
    return;
  }
  // 本地曲目写旁挂 .lrc 的同时记录持久化配词绑定，保留逐字 yrc 并支持跨端备份迁移。
  const nextAll = { ...S.settings.lyricBindings, [lyricBindingKey(playing)]: { key, title, artist, sourceLabel, saveTr, updatedAt: Date.now() } };
  S.settings.lyricBindings = NckikCore.playlistCodec.normalizeLyricBindings(nextAll, { allowLocalPath: true });
  saveSettings();
  if (lyricMatch === match) finishLyricMatch(false);
  lyricPrefetch.delete(match.path);
  lyricPrefetchRevision++;
  const track = curTrack();
  if (track?.path === match.path) {
    const seq = loadSeq;
    try { await readPlaybackLyrics(track, seq, true); }
    catch {
      if (seq === loadSeq) showPlaybackLyrics(track, {
        text, yrc, tr: r.trPath ? tr : '', source: r.lrcPath.split(/[\\/]/).pop()
      }, seq, true);
    }
  }
  toast(r.trPath ? '已保存并记住歌词与译文' : '已保存并记住歌词');
}

function placeLyricMatch(pop) {
  const r = $('.lyrcol').getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const left = clamp(r.left - pop.offsetWidth - 12, 12, Math.max(12, vw - pop.offsetWidth - 12));
  const top = clamp(r.top + (r.height - pop.offsetHeight) / 2, 12, Math.max(12, vh - pop.offsetHeight - 12));
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

function openLyricMatch(anchor) {
  const track = curTrack();
  if (!canMatchLyrics(track)) return;
  const pop = $('#popLyrMatch');
  pop._place = placeLyricMatch;
  openPop(pop, anchor);
  if (!pop.classList.contains('show')) return;
  const bilibili = isBil(track);
  const local = isLocalFile(track);
  const rawTitle = String(track.title || '').trim();
  const rawArtist = String(track.artist || '').trim().replace(/^未知艺人$/, '');
  const parsed = bilibili ? NckikCore.lyrics.cleanBilibiliLyricQuery(rawTitle, rawArtist) : null;
  const title = parsed?.title || rawTitle;
  const artist = parsed ? parsed.artist : rawArtist;
  const query = parsed ? parsed.query || rawTitle : [title, artist].filter(Boolean).join(' ');
  lyricMatch = {
    path: track.path, title, artist, query, bilibili, local, duration: Number(track.duration) || pbDuration(),
    request: 0, items: [], pending: false, saving: false, original: null, preview: null
  };
  const input = $('#lyrMatchQuery');
  input.value = query;
  $('#lyrMatchTrLabel').textContent = local ? '同时保存译文 .zh.lrc' : '显示译文';
  $('#matchLocal').hidden = !local;
  for (const embed of [false, true]) {
    const btn = $(embed ? '#matchEmbed' : '#matchExport');
    btn.onclick = async () => {
      const match = lyricMatch;
      if (!match || match.pending || match.saving || curTrack()?.path !== track.path) return;
      const preview = match.preview;
      const source = preview ? { lrc: preview.text || preview.yrc, tr: preview.tr } : currentLrc(track, {});
      match.saving = true;
      try {
        const message = await saveLocalLyrics(track, { ...source, offsetSec: -curLyricOffset(),
          includeTranslation: $('#lyrMatchSaveTr').checked }, embed);
        toast(message);
      } catch (e) { toast(e.message); }
      finally { match.saving = false; }
    };
  }
  $('#lyrMatchSave').textContent = local ? '保存为 .lrc' : '绑定歌词';
  $('#lyrMatchSaveTr').checked = local || lyricBindingOf(track)?.saveTr !== false;
  void searchLyricMatch();
  input.focus({ preventScroll: true });
}

function bindLyricMatch() {
  for (const btn of [$('#btnLyrMatch'), $('#btnLyrEmptyMatch')]) {
    btn.onclick = e => { e.stopPropagation(); openLyricMatch(btn); };
  }
  $('#lyrMatchForm').onsubmit = e => { e.preventDefault(); void searchLyricMatch(); };
  $('#lyrMatchResults').onclick = e => {
    const key = e.target.closest('[data-lyr-key]')?.dataset.lyrKey;
    if (key) void previewLyricMatch(lyricMatch?.items.find(item => item.key === key));
  };
  $('#lyrMatchCancel').onclick = () => finishLyricMatch();
  $('#lyrMatchRestore').onclick = restoreDefaultLyricMatch;
  $('#lyrMatchClear').onclick = clearBilLyricMatch;
  $('#lyrMatchSave').onclick = () => { void saveLyricMatch(); };
}

function showPlaybackLyrics(track, ly, seq, atPosition, lyrics = buildLyrics(ly)) {
  const source = ly?.source || '';
  if (lyricMatch?.path === track.path && lyricMatch.preview) {
    lyricMatch.original = { lyrics, source, hint: lyricHint(track, ly) };
    syncLyricMatchClear(lyricMatch);
    return;
  }
  S.lyrics = lyrics;
  S.lyricSrc = source;
  setLyrHint(track, ly);
  renderLyrics();
  if (lyricMatch?.path === track.path) syncLyricMatchClear(lyricMatch);
  if (atPosition) renderFrameOnce();
  else {
    window.P2?.syncDlyr();
    if (lyrics.length && !isPlayerWindowBackground()) {
      setTimeout(() => { if (seq === loadSeq && S.lyrics === lyrics && !isPlayerWindowBackground()) centerLine(0); }, 60);
    }
  }
  renderFmtPopover();
}

/* ------------------------------------------------------------------ 渲染 */
function setCoverEmpty(main, sub) {
  const t = $('#ceT'), d = $('#ceD');
  if (t) t.textContent = main;
  if (d) d.textContent = sub;
}

function durationText(t) {
  return t && t.duration ? fmt(t.duration) : '—';
}

function paintMeta() {
  const k = curTrack();
  const artist = k?.artist?.trim(), album = k?.album?.trim();
  $('#npArtist').textContent = artist || '';
  $('#npArtist').hidden = !artist;
  $('#npAlbum').textContent = album || '';
  $('#npAlbum').hidden = !album;
  $('#npDivider').textContent = artist && album ? ' · ' : k && !artist && !album ? '未知艺人' : '';
  const cover = $('#cover'), img = $('#coverImg');
  if (!k) {
    $('#npT').textContent = '未播放';
    $('#npF').textContent = '';
    $('#btnPl').title = '播放列表';
    cover.classList.add('empty', 'onboard');
    cover.classList.remove('has-art');
    img.removeAttribute('src');
    refreshFlowArtwork();
    setCoverEmpty('还没有音乐', '拖入音乐文件或按 Ctrl+O 导入');
    renderFmtFallback(null);
    return;
  }
  cover.classList.remove('onboard');
  $('#npT').textContent = k.title || '未知曲目';
  const playing = playbackTrackOf(k);
  const hiRes = playing.level === 'hires' ||
    (!playing.level && !playing.downgraded && window.NckikCore.libraryIndex?.isHiResTrack(playing));
  const hiResLabel = hiRes ? 'Hires' : '';
  if (hiResLabel) {
    const bits = [hiResLabel];
    if (playing.bitrate) bits.push(`${Math.round(playing.bitrate / 1000)}kbps`);
    if (playing.duration) bits.push(fmt(playing.duration));
    $('#npF').textContent = bits.join(' · ');
  } else if (isNet(k)) {
    const bits = [];
    if (k.codec) bits.push(k.codec);
    if (k.bitrate) bits.push(`${Math.round(k.bitrate / 1000)}kbps`);
    if (k.lossless && k.codec?.toUpperCase() !== 'FLAC') bits.push('无损');
    bits.push(k.duration ? fmt(k.duration) : '时长未知');
    $('#npF').textContent = (k.unavailable ? k.unavailable + ' · ' : '') + bits.join(' · ');
  } else if (k.error) {
    $('#npF').textContent = '元数据读取失败 · 可能仍可播放';
  } else {
    const bits = [];
    if (k.codec) bits.push(k.codec);
    if (k.sampleRate) bits.push(`${(k.sampleRate / 1000).toFixed(1).replace('.0', '')}kHz`);
    if (k.bitDepth) bits.push(`${k.bitDepth}bit`);
    bits.push(fmt(k.duration));
    $('#npF').textContent = bits.join(' · ');
  }

  // 左下角现在是播放列表入口：把原来那行「WAV 无损」的信息挪进按钮的 tooltip，
  // 音质实测仍可看右下角波形按钮里的面板
  $('#btnPl').title = '播放列表 · 当前 ' + (k.error
    ? '解析失败'
    : k.unavailable
      ? '不可播放'
      : hiResLabel || (k.lossless && k.codec?.toUpperCase() !== 'FLAC' ? `${k.codec} 无损` : k.codec || (isNet(k) ? '网易云' : '音频')));

  const cov = playbackCover(k);
  if (cov) {
    if (img.getAttribute('src') !== cov) img.src = cov;
    cover.classList.add('has-art');
    cover.classList.remove('empty');
  } else {
    img.removeAttribute('src');
    refreshFlowArtwork();
    cover.classList.remove('has-art');
    cover.classList.add('empty');
    if (isNet(k)) {
      // 四种情况给四种说法：库里没地址 / 已补到地址正在取 / 取失败 / 真没有
      const sub = !k.coverUrl
        ? (k.netId ? '封面地址缺失 · 联网后会自动补' : '网易云没有为该曲目提供封面')
        : k.coverError
          ? '封面加载失败 · 已用中性底色'
          : '正在加载封面…';
      setCoverEmpty('暂无封面', sub);
    } else {
      const up = /^(kg|qq):/.test(String(k.path || ''));
      setCoverEmpty('暂无封面', up
        ? '上游这首歌没有提供封面'
        : (k.error ? '元数据读取失败，封面未知' : '该文件没有内嵌封面，也没有同名图片'));
    }
  }
  renderFmtPopover();
  renderMediaSession();
  syncTaskbarState();
  if (window.P2) window.P2.syncMeta();
}
