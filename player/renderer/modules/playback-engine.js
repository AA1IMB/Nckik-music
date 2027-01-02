'use strict';

/* ------------------------------------------------------------------ 播放 */
/*
 * 每次切歌递增一个序号。playIndex 里每一步 await 之后都校验序号，
 * 被后来的请求取代就静默退出 —— 否则旧请求的 play() 会以 AbortError 拒绝，
 * 被当成"无法播放"弹出来（连点下一首时必现）。
 */
let loadSeq = 0;
// 续听没有成功前不让加载中的零位置覆盖已保存的断点。
let startupResume = null;
let pendingQueueIndex = -1, pendingQueueItem = null;
let pendingQueueId = '';
let switchingStream = false;  // 提交游标后，旧音频仍可能在新地址返回前发出结束或错误事件

function clearPendingQueue() {
  pendingQueueIndex = -1;
  pendingQueueItem = null;
  pendingQueueId = '';
}

function relocatePendingQueue() {
  if (pendingQueueIndex < 0) return;
  if (pendingQueueItem) pendingQueueIndex = S.q.findIndex(entry => entry.item === pendingQueueItem);
  else pendingQueueIndex = queueIndexOf(pendingQueueId);
  if (pendingQueueIndex < 0) {
    ++loadSeq;
    clearPendingQueue();
    switchingStream = false;
  }
}
let errStreak = 0;    // 连续解码失败计数：坏文件跳过去，连续 3 次才停

const HISTORY_PLAY_SECONDS = 15;
let historyPlayback = null;

function prepareHistoryPlayback(track) {
  const previous = track && historyPlayback?.track.path === track.path ? historyPlayback : null;
  if (!previous && typeof startStatsSession === 'function') startStatsSession(track);
  historyPlayback = track ? {
    track, exclusive: null, position: null, seek: null,
    elapsed: previous?.elapsed || 0, recorded: !!previous?.recorded
  } : null;
}

function armHistoryPlayback(exclusive, position) {
  historyPlayback.exclusive = exclusive;
  historyPlayback.position = position;
}

function setHistoryPosition(exclusive, position) {
  if (historyPlayback?.exclusive === exclusive && !historyPlayback.seek) historyPlayback.position = position;
}

function samplePlaybackHistory(exclusive, position, duration) {
  const playback = historyPlayback;
  if (playback?.exclusive !== exclusive || playback.seek || S.seekDrag) return;
  if (!Number.isFinite(position)) return;
  if (playback.position === null) { playback.position = position; return; }
  const delta = position - playback.position;
  if (delta <= 0) return;
  playback.position = position;
  playback.elapsed += delta;
  if (typeof accumulateStatsDelta === 'function') accumulateStatsDelta(playback.track, delta, duration);
  if (playback.recorded) return;

  // 短曲须听到结尾附近，直接跳到末尾不会补足实际播放时间。
  const nearEnd = duration - Math.min(0.35, duration * 0.1);
  const shortPlayed = duration > 0 && duration < HISTORY_PLAY_SECONDS
    && position >= nearEnd && playback.elapsed >= nearEnd;
  if (playback.elapsed < HISTORY_PLAY_SECONDS && !shortPlayed) return;
  const item = userListItem(playback.track);
  if (!item) return;
  playback.recorded = true;
  if (duration > 0) item.duration = duration;
  S.history = [{ ...item, playedAt: Date.now() }, ...S.history.filter(row => row.id !== item.id)].slice(0, HISTORY_LIMIT);
  saveUserLists();
  refreshUserLists('recent');
}

function sampleCurrentPlaybackHistory() {
  if (!pbPaused() && (S.excl.active || !audio.seeking)) {
    samplePlaybackHistory(S.excl.active, pbTime(), pbDuration());
  }
}

function finishHistoryPlayback(exclusive, position, duration) {
  if (historyPlayback?.exclusive !== exclusive) return;
  if (exclusive || !audio.seeking) samplePlaybackHistory(exclusive, position, duration);
  if (typeof finishStatsSession === 'function') finishStatsSession(false);
  historyPlayback.position = null;
  historyPlayback.elapsed = 0;
  historyPlayback.recorded = false;
}

/**
 * 换档 = 换流：重新解析地址（主进程按新档位取）→ 重设 audio.src → 回到原进度。
 * 不重走 playIndex：那会把封面、歌词、主色全部重来一遍，界面闪一下，
 * 而且「暂停中换档」会被强行变成播放。
 */
let qualSeq = 0;
async function setQuality(q) {
  const next = QUALITY_NAME[q] ? q : 'exhigh';
  if (next === curQuality()) return;
  cancelCrossfade();
  S.settings.quality = next;
  saveSettings();
  renderFmtPopover();

  const k = curTrack();
  const playbackTrack = playbackTrackOf(k);
  const qs = qualitySourceOf(playbackTrack);
  if (isPrivateTrack(playbackTrack)) {
    if (playbackTrack.source === 'navidrome') {
      await playAt(S.i, { autoplay: !pbPaused(), seekTo: pbTime() });
    } else toast('WebDAV 按原文件播放');
    return;
  }
  if (!k || (!qs && !isBil(playbackTrack))) {
    toast(`音质：${QUALITY_NAME[next]}` + (k ? ' · 本地文件按原文件播放' : ''));
    return;
  }
  await applyQuality(k);
}

async function applyQuality(k) {
  const seq = ++qualSeq;                 // 连点两档时只认最后一次
  const loading = loadSeq;
  const playbackTrack = playbackTrackOf(k);
  const bil = isBil(playbackTrack);
  const stillCurrent = () => seq === qualSeq && loadSeq === loading && curTrack() === k;
  const at = pbTime();
  const wasPlaying = !pbPaused() && (S.excl.active ? true : !audio.ended);
  const target = curQuality();

  let info;
  try {
    info = bil ? await resolvePlaybackInfo(playbackTrack)
      : (window.api && window.api.resolveQuality)
        ? await window.api.resolveQuality(playbackTrack.path, target)
        : await window.api.neUrl(netIdOf(playbackTrack), target);
  } catch (e) {
    info = { ok: false, error: { message: String((e && e.message) || e) } };
  }
  if (!stillCurrent()) return;           // 期间切了歌/又换了档，这次结果作废

  if (!info || !info.ok) {
    // 解析失败就保持原流继续放，不写 audio.src，正在放的歌不中断
    toast('切换音质失败：' + ((info && info.error && info.error.message) || '未知原因'));
    return;
  }
  if (info.supported === false) return;

  const trial = isTrialPlayback(playbackTrack, info);
  if (trial && playbackTrack !== k) {
    toast('换源曲目在该音质下仅提供试听片段');
    return;
  }
  if (trial && S.settings.autoSourceFallback) {
    await playAt(S.i, { autoplay: wasPlaying, seekTo: at });
    return;
  }
  if (playbackTrack === k) {
    markTrial(k, info);
    S.libDirty = true;
  }
  applyStreamInfo(playbackTrack, info);
  paintMeta();
  renderFmtPopover();

  const codec = String(info.codec || '').toUpperCase();
  const actualLabel = info.level === 'hires' ? 'Hires'
    : info.lossless && codec === 'FLAC' ? 'FLAC'
      : info.bitrate ? `${Math.round(info.bitrate / 1000)} kbps` : codec;
  const message = info.downgraded
    ? `已切到${QUALITY_NAME[target]} · 实际音质 ${actualLabel}`
    : `音质：${QUALITY_NAME[target]} · ${actualLabel}`;

  if (shouldUseExclusive(playbackTrack)) {
    await playAt(S.i, { autoplay: wasPlaying, seekTo: at });
    if (seq !== qualSeq || curTrack() !== k) return;
    paintMeta();
    toast(message);
    return;
  }

  const url = await window.api.mediaUrl(playbackTrack.path);
  if (!stillCurrent()) return;

  audio.pause();
  audio.src = url;
  audio.load();
  await new Promise(res => {
    const done = () => { audio.removeEventListener('loadedmetadata', done); res(); };
    audio.addEventListener('loadedmetadata', done);
    setTimeout(done, 2500);              // 元数据拿不到也不能把播放状态卡死
  });
  if (!stillCurrent()) return;

  if (at > 0) { try { audio.currentTime = Math.min(at, audio.duration || at); } catch {} }
  if (wasPlaying) { try { await audio.play(); } catch {} }
  if (!stillCurrent()) return;
  paintMeta();

  toast(message);
}

let fmtFallbackSearch = null;

function closeFmtFallback() {
  fmtFallbackSearch = null;
  $('#fmtFallbackBox').hidden = true;
  $('#btnFmtFallback').setAttribute('aria-expanded', 'false');
}

function savedFallback(id) {
  return Object.hasOwn(S.sourceFallbacks, id) ? S.sourceFallbacks[id] : null;
}

function renderFmtFallback(track) {
  const id = favoriteId(track?.path);
  const saved = track && savedFallback(id);
  $('#fmtFallbackSec').hidden = !saved && !isOnlineTrack(track);
  $('#btnFmtFallbackClear').hidden = !saved;
  if (fmtFallbackSearch && (fmtFallbackSearch.track !== track || fmtFallbackSearch.id !== id)) closeFmtFallback();
  const active = activeFallbackOf(track);
  const status = $('#fmtFallbackState');
  status.textContent = active ? `已换源 → ${USER_LIST_SOURCES[sourceOf(active.targetId)]} · ${active.track.title}`
    : track?.trial ? (track.trialDuration ? `当前为 ${track.trialDuration} 秒试听` : '当前为试听片段') : '当前使用原源';
  status.title = status.textContent;
}

function fallbackQuery(track) {
  const artist = String(track.artist || '').trim();
  return [String(track.title || '').trim(), artist === '未知艺人' ? '' : artist].filter(Boolean).join(' ');
}

function findTrackFallbacks(track, id, query) {
  return window.api.findFallback({
    id, title: track.title, artist: track.artist, album: track.album, duration: track.duration, source: sourceOf(id),
    ...(query !== undefined ? { query } : {})
  });
}

async function searchFmtFallback() {
  const search = fmtFallbackSearch;
  if (!search) return;
  const request = ++search.request;
  const msg = $('#fmtFallbackMsg');
  const list = $('#fmtFallbackList');
  search.items = [];
  msg.textContent = '正在搜索其他音源…';
  list.replaceChildren();
  let result;
  try { result = await findTrackFallbacks(search.track, search.id, $('#inpFmtFallbackQ').value); }
  catch { result = { ok: false, error: { message: '换源搜索失败，请稍后重试' } }; }
  if (fmtFallbackSearch !== search || request !== search.request || curTrack() !== search.track) return;
  if (!result?.ok) {
    msg.textContent = result?.error?.message || '换源搜索失败，请稍后重试';
    return;
  }
  search.items = result.items;
  msg.textContent = result.items.length ? '选择后将记住这首歌的音源' : '没找到匹配的歌曲，换个关键词试试';
  list.innerHTML = result.items.map(item => `<button type="button" class="fmt-fallback-item" data-target-id="${esc(item.targetId)}">
    <span><span class="tag">${esc(USER_LIST_SOURCES[item.source])}</span>${esc(item.title)}</span>
    <span><small>${esc(item.artist || '未知艺人')} · ${esc(durationText(item))} · ${esc(String(item.score))} 分${item.vip ? ' · 可能需会员' : ''}</small></span>
  </button>`).join('');
}

function bindFmtFallback() {
  $('#btnFmtFallback').onclick = () => {
    if (fmtFallbackSearch) { closeFmtFallback(); return; }
    const track = curTrack();
    if (!track) return;
    fmtFallbackSearch = { track, id: favoriteId(track.path), request: 0, items: [] };
    $('#inpFmtFallbackQ').value = fallbackQuery(track);
    $('#fmtFallbackBox').hidden = false;
    $('#btnFmtFallback').setAttribute('aria-expanded', 'true');
    void searchFmtFallback();
  };
  $('#fmtFallbackForm').onsubmit = e => { e.preventDefault(); void searchFmtFallback(); };
  $('#fmtFallbackList').onclick = e => {
    const search = fmtFallbackSearch;
    if (!search || curTrack() !== search.track) return;
    const id = e.target.closest('[data-target-id]')?.dataset.targetId;
    const candidate = search.items.find(item => item.targetId === id);
    if (!candidate) return;
    rememberFallback(search.id, candidate);
    closeFmtFallback();
    renderFmtFallback(search.track);
    $('#btnFmtFallback').focus({ preventScroll: true });
    void playAt(S.i, { _fbTried: true });
  };
  $('#btnFmtFallbackClear').onclick = () => {
    const track = curTrack();
    if (!track) return;
    const id = favoriteId(track.path);
    if (!savedFallback(id)) return;
    delete S.sourceFallbacks[id];
    saveUserLists();
    closeFmtFallback();
    renderFmtFallback(track);
    $('#btnFmtFallback').focus({ preventScroll: true });
    void playAt(S.i, { ignoreFallback: true });
  };
}

/* 「开始播放」同样要有上限。
 *
 * 上游卡住时 audio.play() 的 Promise 既不 resolve 也不 reject —— 媒体元素只发了
 * loadstart + stalled，不会派发 error —— playIndex 就永远停在 await 上：
 * 封面停在「正在加载封面…」、进度条不走，也就是「界面卡在加载态」。
 * 给它一个上限，超时按「加载失败」处理，走和 media error 一样的「跳过并提示」。 */
const PLAY_TIMEOUT = 15000;

function withPlaybackTimeout(p, ms = PLAY_TIMEOUT) {
  let timer = 0;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => {
      const e = new Error('加载超时');
      e.name = 'TimeoutError';   // 和真错误区分开，调用方据此走「跳过」而不是「换格式」
      rej(e);
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function resolvePlaybackInfo(track) {
  try {
    const request = isNet(track) ? window.api.neUrl(netIdOf(track), curQuality())
      : isBil(track) ? window.api.bilUrl(bilBvidOf(track), bilCidOf(track), curQuality())
      : window.api.resolveQuality(track.path, curQuality());
    return await withPlaybackTimeout(request);
  } catch (e) {
    if (e?.name === 'TimeoutError') return { ok: false, error: { code: 'PLAY_TIMEOUT', message: '网络超时' } };
    return { ok: false, error: { message: e?.message || '暂时无法播放' } };
  }
}

function applyStreamInfo(track, info) {
  if (info.codec) track.codec = info.codec;
  if (typeof info.bitrate === 'number') track.bitrate = info.bitrate;
  if (typeof info.lossless === 'boolean') track.lossless = info.lossless;
  track.level = info.level || '';
  track.downgraded = !!info.downgraded;
}

function fallbackTrackFrom(fallback, original) {
  if (!fallback?.targetId || favoriteId(fallback.targetId) === favoriteId(original.path)) return null;
  const item = { ...fallback, id: fallback.targetId, title: fallback.title || original.title,
    artist: fallback.artist || original.artist, duration: fallback.duration || original.duration };
  const track = synthNetTrack(item) || synthBilTrack(item) || synthUpTrack(item) || resolveTrack(item.id);
  return track ? { ...track } : null;
}

async function resolveFallback(fallback, original) {
  const track = fallbackTrackFrom(fallback, original);
  if (!track) return null;
  if (isLocalFile(track)) {
    const detail = await getTrackDetail(track);
    return detail.path && !detail.error ? { track, detail } : null;
  }
  const info = await resolvePlaybackInfo(track);
  if (!info?.ok || info.supported === false || isTrialPlayback(track, info)) return null;
  if (isBil(track) && info.cid) {
    track.bilCid = info.cid;
    track.path = `${BIL_PREFIX}${track.bilBvid}:${info.cid}`;
  }
  return favoriteId(track.path) === favoriteId(original.path) ? null : { track, info };
}

function rememberFallback(origId, track) {
  const { id: targetId, ...item } = plToItem({ ...track, path: track.path || track.targetId });
  S.sourceFallbacks[origId] = { targetId, ...item, source: sourceOf(targetId), updatedAt: Date.now() };
  saveUserLists();
}

async function matchPlaybackFallback(track, id, failedTargetId, seq) {
  let result;
  try { result = await withPlaybackTimeout(findTrackFallbacks(track, id)); }
  catch { return null; }
  if (seq !== loadSeq || !result?.ok) return null;
  const candidates = result.items.filter(item => item.targetId !== failedTargetId && item.score >= 35).slice(0, 2);
  for (const candidate of candidates) {
    const resolved = await resolveFallback(candidate, track);
    if (seq !== loadSeq) return null;
    if (resolved) return resolved;
  }
  return null;
}

function canAutoFallback(track, info) {
  if (!isOnlineTrack(track)) return false;
  if (info?.ok) return isTrialPlayback(track, info);
  const code = info?.error?.code;
  if (isNet(track)) return code === 'NE_UNAVAILABLE';
  if (isBil(track)) return code === 'BIL_NO_AUDIO' || code === 'BIL_403';
  return code !== 'E_AUTH_REQUIRED';
}

function markTrial(track, info) {
  track.trial = isTrialPlayback(track, info);
  const seconds = Math.round(Number(info?.durationMs) / 1000);
  track.trialDuration = track.trial && seconds > 0 && seconds <= 45 ? seconds : 0;
}

function recoverFallbackStream(track) {
  const active = activeFallbackOf(track);
  if (!active || active.seq !== loadSeq) return false;
  S.activeFallback = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  toast('换源音频加载失败，正在尝试原源');
  void playAt(S.i, { ignoreFallback: true, autoplay: active.autoplay });
  return true;
}

/* 播放队列第 qi 项。opts = { seekTo, autoplay }。
 * 队列行可能没有曲目对象（列表里的歌已从曲库删掉），这种行直接跳过，
 * 不打断正在播的音频 —— 见 skipDead()。 */
// 主播放元素交接时一并迁移常驻监听器。临时的元数据监听仍归原元素。
const transportEvents = [];
function onTransport(event, handler) {
  transportEvents.push([event, handler]);
  audio.addEventListener(event, handler);
}
let overlap = null;
function cancelCrossfade() {
  const x = overlap;
  if (!x) return;
  overlap = null;
  clearInterval(x.timer);
  x.node?.disconnect();
  x.media.pause();
  x.media.removeAttribute('src');
  x.media.load();
  audio.volume = sharedPlaybackVolume();
}

function adoptCrossfade(x) {
  const old = audio;
  for (const [event, handler] of transportEvents) {
    old.removeEventListener(event, handler);
    x.media.addEventListener(event, handler);
  }
  old.pause();
  old.removeAttribute('src');
  old.load();
  audio = x.media;
  if (rhythm.source) {
    rhythm.source.disconnect();
    rhythm.source = x.node || rhythm.context.createMediaElementSource(audio);
    rhythm.source.disconnect();
    rhythm.source.connect(rhythm.peqNodes[0] || rhythm.context.destination);
    if (rhythm.analysing) rhythm.source.connect(rhythm.analyser);
  }
}

async function tryCrossfade() {
  const s = S.settings;
  if (window.Practice?.busy() || !s.crossfadeSec || overlap || switchingStream || S.excl.active || s.usbExclusive || audio.paused ||
      audio.seeking || S.seekDrag || fadeRaf || s.playMode === 'one' || window.P2?.sleepMode === 'track') return;
  const left = pbDuration() - pbTime();
  if (left <= 0 || left > s.crossfadeSec || !curTrack()) return;
  // 预听随机候选时不提前消费历史栈。
  const shuffle = s.playMode === 'shuffle';
  const qi = shuffle ? queueIndexOf(pickShuffleId(new Set([...S.shufPool].filter(id => id !== curTrack().path)),
    S.shufFail, id => queueIndexOf(id) >= 0)) : stepIndex(1);
  const track = qTrack(qi);
  if (!track || qi === S.i || savedFallback(favoriteId(track.path))) return;
  const plan = window.NckikCore.playbackFade.resolveTransitionPlan({ currentTrack: curTrack(), nextTrack: track,
    settings: s, gaplessEnabled: true, isManualSkip: false, isBitPerfect: false,
    maxCrossfadeSec: Math.min(left, (track.duration || 24) / 2) });
  if (!plan.crossfadeMs || left * 1000 > plan.crossfadeMs + 1) return;
  const media = new Audio();
  const x = overlap = { media, track, entry: S.q[qi].item, shuffle, mode: s.playMode };
  media.crossOrigin = 'anonymous';
  media.volume = 0;
  media.muted = !!s.muted;
  try {
    if (isLocalFile(track) && (isCueTrackPath(track.path) || needsRgDetail(track))) {
      x.detail = await prefetchTrackDetail(track);
      if (isCueTrackPath(track.path) && !mergeCueDetail(track, x.detail)) throw Error();
      mergeTrackRg(track, x.detail);
    } else if (isNet(track) || isBil(track) || qualitySourceOf(track)) {
      x.info = await resolvePlaybackInfo(track);
      if (!x.info?.ok || (window.PersonalMusic?.automatic?.(track.path) && isTrialPlayback(track, x.info))) throw Error();
    }
    const url = await window.api.mediaUrl(track.path, curQuality());
    if (!rhythm.context && audio.sinkId) await media.setSinkId(audio.sinkId);
    if (x !== overlap) return;
    if (audio.paused || !url) return cancelCrossfade();
    if (rhythm.context) {
      x.node = rhythm.context.createMediaElementSource(media);
      x.node.connect(rhythm.peqNodes[0] || rhythm.context.destination);
      if (rhythm.analysing) x.node.connect(rhythm.analyser);
    }
    media.src = url;
    if (track.startSec) media.currentTime = track.startSec;
    await withPlaybackTimeout(media.play());
    if (x !== overlap) return;
    x.ready = true;
    const duration = Math.max(0.001, pbDuration() - pbTime());
    x.timer = setInterval(() => {
      if (media.ended || media.error || queueIndexOf(track.path) < 0 || s.playMode !== x.mode ||
          (!shuffle && S.q[S.i + 1]?.id !== track.path)) return cancelCrossfade();
      const gains = window.NckikCore.playbackFade.equalPowerGains(1 - (pbDuration() - pbTime()) / duration);
      audio.volume = sharedPlaybackVolume() * gains.outGain;
      media.volume = sharedPlaybackVolume(track) * gains.inGain;
      media.muted = !!s.muted;
    }, 16);
  } catch { if (x === overlap) cancelCrossfade(); }
}

function finishCrossfade() {
  const x = overlap;
  if (!x) return false;
  const qi = x.entry ? S.q.findIndex(row => row.item === x.entry) : queueIndexOf(x.track.path);
  if (!x.ready || qi < 0 || x.media.ended || S.settings.usbExclusive) { cancelCrossfade(); return false; }
  clearInterval(x.timer);
  overlap = null;
  if (x.shuffle) { S.hist.push(S.i); if (S.hist.length > 500) S.hist.shift(); }
  adoptCrossfade(x);
  audio.volume = sharedPlaybackVolume(x.track);
  void playAt(qi, { handoff: x });
  return true;
}

// 暂时释放 WASAPI。只保存队列条目引用和实际端点，不在设备丢失时自动切到扬声器。
function holdExclusiveOutput(auto, position) {
  if (!S.excl.active) return;
  const id = S.excl.info?.deviceId || S.settings.exclusiveDeviceId || '';
  const at = Math.max(0, Number.isFinite(position) ? position : pbTime());
  const selected = S.settings.exclusiveDeviceId || '';
  const entry = S.q[S.i];
  const duration = pbDuration();
  const playing = !!(S.playing && S.excl.playing);
  sampleCurrentPlaybackHistory();
  deactivateExclusive(true);
  heldOutput = entry ? { entry, id, selected, at, duration, auto: auto && playing && !!id } : null;
  S.playing = false;
  syncPlayIcon();
  stopFrame();
  syncClock(at);
  renderFrameOnce();
  persistPos(true);
}

// 从枚举端点到静默加载完成都可以取消。二次休眠仅保留下一次唤醒的意图。
function cancelOutputRecovery(suspend = false) {
  const saved = heldPosition();
  if (!saved) return;
  const loading = saved.loading === loadSeq;
  saved.auto = suspend && (saved.auto || loading);
  saved.checking = null;
  saved.loading = null;
  if (loading) {
    ++loadSeq;
    clearPendingQueue();
    switchingStream = false;
    deactivateExclusive(true);
  }
}

async function handleExclusivePower(event) {
  if (event === 'suspend') {
    cancelOutputRecovery(true);
    if (switchingStream && (S.excl.active || exclusiveLoads)) {
      ++loadSeq;
      clearPendingQueue();
      switchingStream = false;
      if (!S.excl.active) deactivateExclusive(true);
    }
    holdExclusiveOutput(true);
    return;
  }
  const saved = heldPosition();
  if (event !== 'resume' || !saved?.auto || saved.checking) return;
  const seq = loadSeq, check = {};
  const current = () => heldPosition() === saved && saved.auto && saved.checking === check && seq === loadSeq &&
    S.settings.usbExclusive && (S.settings.exclusiveDeviceId || '') === saved.selected;
  saved.checking = check;
  try {
    // 唤醒后 USB 枚举可能延迟。仅在原端点重新出现时重开，期间任何播放操作都优先。
    for (const wait of [0, 400, 900, 1700]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (!current()) return;
      const result = await window.api.exclDevices().catch(() => null);
      if (!current()) return;
      if (result?.ok && result.devices?.some(d => d.id === saved.id)) {
        saved.auto = false;
        saved.checking = null;
        await playAt(S.i, { seekTo: saved.at, autoplay: true, resumeOutput: saved });
        return;
      }
    }
    toast('原输出设备尚未连接，已保留播放位置。连接后可继续播放', 4500);
  } finally {
    if (saved.checking === check) {
      saved.auto = false;
      saved.checking = null;
    }
  }
}

async function playAt(qi, opts = {}) {
  window.PersonalMusic?.cancelStart();
  if (window.PersonalMusic?.active || S.q[qi]?.item?.sourceLocked) opts = { ...opts, ignoreFallback: true };
  if (!Number.isInteger(qi) || qi < 0 || qi >= S.q.length) return;
  cancelCrossfade();
  cancelOutputRecovery();
  const seq = ++loadSeq;
  startupResume = opts.startup ? { seq, autoplay: opts.autoplay } : null;
  if (opts.resumeOutput) opts.resumeOutput.loading = seq;
  pendingQueueIndex = qi;
  pendingQueueItem = S.q[qi].item;
  pendingQueueId = S.q[qi].id;
  switchingStream = true;
  try {
    if (S.excl.queuedKey) clearGaplessQueue();
    await loadQueueTrack(qi, opts, seq);
  } catch (error) {
    if (seq === loadSeq) toast('无法播放：' + (error?.message || '加载失败，请稍后重试'));
  } finally {
    if (opts.resumeOutput?.loading === seq) opts.resumeOutput.loading = null;
    if (seq === loadSeq) {
      clearPendingQueue();
      switchingStream = false;
      window.PersonalMusic?.sync();
    }
  }
}

async function loadQueueTrack(qi, opts, seq) {
  const k = qTrack(qi);
  if (!k) return opts.startup ? toast('上次的歌曲不可用，请检查文件后重试')
    : opts.resumeOutput ? undefined : skipDead(qi, opts);
  const autoplay = opts.autoplay !== false;
  const originalPath = k.path;
  const origId = favoriteId(originalPath);
  const radioPick = window.PersonalMusic?.automatic?.(k.path);
  const remembered = !radioPick && !opts.handoff && !opts.ignoreFallback && savedFallback(origId);
  let fallback = null;
  let auto = false;
  let info = null;
  let localDetail = null;
  // 预检期间保持上一首的播放头。只有确定了可用流，才提交新的队列游标。
  if (remembered) {
    fallback = await resolveFallback(remembered, k);
    if (seq !== loadSeq) return;
    if (!fallback) opts = { ...opts, _fbMemoryFailed: true };
  }
  const preflight = isNet(k) || isBil(k) || (qualitySourceOf(k) && window.api.resolveQuality);
  if (!fallback && preflight) {
    info = opts.handoff?.info || await (window.PersonalMusic?.active ? window.PersonalMusic.preflight(k, () => seq === loadSeq) : resolvePlaybackInfo(k));
    if (seq !== loadSeq) return;
    markTrial(k, info);
    if (!radioPick && S.settings.autoSourceFallback === true && !opts._fbTried && !opts.ignoreFallback && canAutoFallback(k, info)) {
      opts = { ...opts, _fbTried: true };
      const mappings = S.sourceFallbacks;
      const match = await matchPlaybackFallback(k, origId, opts._fbMemoryFailed ? remembered?.targetId : '', seq);
      if (seq !== loadSeq) return;
      if (match && S.settings.autoSourceFallback && S.sourceFallbacks === mappings && !backupState.importing) {
        fallback = match;
        auto = true;
      }
    }
  }
  const isCue = isCueTrackPath(originalPath);
  if (!fallback && isLocalFile(k) && (isCue || needsRgDetail(k))) {
    localDetail = opts.handoff?.detail || await getTrackDetail(k);
    if (seq !== loadSeq) return;
    qi = pendingQueueIndex;
    if (isCue && !mergeCueDetail(k, localDetail)) {
      toast(`无法播放：${k.title}（CUE 分轨或关联音频不可用）`);
      if (!opts.startup && !opts.resumeOutput) skipFailedPreflight(qi, opts);
      return;
    }
    mergeTrackRg(k, localDetail);
  }

  if (pendingQueueIndex >= 0) qi = pendingQueueIndex;
  if (S.q[qi]?.id !== originalPath) qi = queueIndexOf(originalPath);
  if (qi < 0) return;
  // 电台自动选中的受限曲目从队列移除，同一下标已是下一首，保留手动插入和回退行为。
  if (!opts.resumeOutput && !fallback && preflight && opts.manualDir !== -1 && window.PersonalMusic?.skipRestricted?.(qi, k, info)) {
    return playAt(qi, { manualDir: opts.manualDir });
  }
  if (!fallback && radioPick && k.trial) {
    toast('这首歌只能试听，请切换音源或返回原队列');
    return;
  }
  if (!fallback && preflight && !info?.ok) {
    const code = info?.error?.code;
    const reason = code === 'NE_UNAVAILABLE' ? (info.error.message || '当前音源暂时无法播放')
      : code === 'BIL_NO_AUDIO' ? '没有可用音轨'
      : code === 'BIL_403' ? '接口被风控'
      : code === 'NE_TIMEOUT' || code === 'BIL_TIMEOUT' || code === 'PLAY_TIMEOUT' ? '网络超时'
      : !isNet(k) && !isBil(k) && info?.error?.message || '暂时无法播放';
    k.unavailable = code === 'E_AUTH_REQUIRED' ? '需重新登录' : reason;
    if (S.settings.playMode === 'shuffle') markShufFail(k.path);
    toast(`无法播放：${k.title}（${opts._fbMemoryFailed ? '已记住的换源失效，原源' : ''}${reason}）`, 3600);
    if (S.i === qi) paintMeta();
    if (!opts.startup && !opts.resumeOutput && code !== 'E_AUTH_REQUIRED') skipFailedPreflight(qi, opts);
    return;
  }

  if (!fallback && isBil(k) && info?.cid) patchBilCid(qi, k, info.cid);
  k.unavailable = '';
  const playbackTrack = fallback?.track || k;
  const playbackPath = playbackTrack.path;
  const net = isNet(playbackTrack);
  const bilT = isBil(playbackTrack);
  if (fallback) {
    info = fallback.info;
    localDetail = fallback.detail;
    if (isCueTrackPath(playbackPath)) mergeCueDetail(playbackTrack, localDetail);
    mergeTrackRg(playbackTrack, localDetail);
    if (auto || (savedFallback(origId) === remembered && remembered.targetId !== playbackPath)) {
      rememberFallback(origId, playbackTrack);
    }
  }
  const cue = isCueTrackPath(playbackPath) ? cueBoundsOf(playbackTrack) : null;

  const resume = opts.resumeOutput;
  if (resume && (heldPosition() !== resume || S.q[qi] !== resume.entry ||
      (S.settings.exclusiveDeviceId || '') !== resume.selected || !shouldUseExclusive(playbackTrack))) return;
  const micro = !opts.handoff && !S.excl.active && !audio.paused && autoplay &&
    window.NckikCore.playbackFade.resolveTransitionPlan({ settings: S.settings, isManualSkip: true, isBitPerfect: false });
  if (micro?.fadeOutMs && !audio.muted && !isPlayerWindowBackground()) {
    fadeAudioTo(0, micro.fadeOutMs);
    await new Promise(resolve => setTimeout(resolve, micro.fadeOutMs));
    if (seq !== loadSeq) return;
    qi = pendingQueueIndex >= 0 ? pendingQueueIndex : queueIndexOf(originalPath);
    if (qi < 0) { cancelAudioFade(); audio.volume = sharedPlaybackVolume(); return; }
  }
  sampleCurrentPlaybackHistory();
  if (!opts.handoff && (sharedCue || cue)) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  sharedCue = null;
  prepareHistoryPlayback(k);
  finishLyricMatch(false);
  if (curTrack()?.path !== k.path || S.i !== qi) window.Practice?.reset();
  S.i = qi;
  if (!resume) heldOutput = null;
  clearPendingQueue();
  S.activeFallback = fallback ? { origId, targetId: playbackPath, track: playbackTrack, auto, seq, autoplay } : null;
  if (info?.ok) {
    applyStreamInfo(playbackTrack, info);
    if (!fallback) S.libDirty = true;
  }
  S.prefetchedFor = '';
  stopRhythm();
  cancelAudioFade();
  // 随机模式下，「手点」或自动续播落到的那首也算本轮已播：
  // 否则本轮洗牌里还能再抽到它，听感就是「随机又切回刚才那首」。
  if (S.settings.playMode === 'shuffle') {
    S.shufDone.add(k.path);
    S.shufPool.delete(k.path);
  }

  S.lyrics = [];
  S.lyricSrc = '';
  renderLyrics();
  setLyrHint(k, null);
  paintMeta();
  markCurrent();

  let usedExcl = false;
  if (!opts.forceShared && shouldUseExclusive(playbackTrack)) {
    try { audio.pause(); audio.removeAttribute('src'); } catch {}
    const seekToVal = opts && Number.isFinite(Number(opts.seekTo)) && Number(opts.seekTo) > 0 ? Number(opts.seekTo) : 0;
    let exclPath = cue ? playbackTrack.audioFile : playbackPath;
    let er = null;
    let loadGain;
    if (!isLocalFile(playbackTrack)) {
      if (window.api && window.api.exclStreamUrl) {
        try {
          const sr = await window.api.exclStreamUrl(playbackPath, playbackTrack.codec || '', curQuality());
          if (sr && sr.ok && sr.url) exclPath = sr.url;
          else er = { ok: false, code: (sr && sr.code) || 'PROXY_ERR', message: (sr && sr.message) || '在线独占流地址获取失败' };
        } catch (e) {
          er = { ok: false, code: 'PROXY_ERR', message: String((e && e.message) || e) };
        }
      } else {
        er = { ok: false, code: 'NO_PROXY', message: '未启用在线独占回环代理' };
      }
    }
    if (seq !== loadSeq) return;
    if (!er) {
      exclusiveLoads++;
      try {
        loadGain = {
          volume: exclusiveLevel(),
          fadeOnPause: S.settings.fadeOnPause,
          muted: !!S.settings.muted,
          rgGain: playbackRg(k, true).gain
        };
        er = await window.api.exclLoad({
          path: exclPath,
          deviceId: resume?.id || S.settings.exclusiveDeviceId || '',
          ...loadGain,
          peq: nativePeqConfig(effectivePeq(true, null, k)),
          ...(cue ? { startSec: cue.start, endSec: cue.end } : {}),
          // 自动续听也先静默加载，确认请求和输出仍有效后再出声。
          autoplay: resume || opts.startup ? false : autoplay,
          seekTo: seekToVal
        });
      } catch (e) {
        er = { ok: false, code: 'IPC_ERR', message: String((e && e.message) || e) };
      } finally {
        exclusiveLoads--;
      }
    }
    if (seq !== loadSeq) return;
    if (opts.startup && (!er?.ok || !S.settings.usbExclusive ||
        (S.settings.exclusiveDeviceId && er.deviceId !== S.settings.exclusiveDeviceId))) {
      if (er?.ok) void window.api.exclStop().catch(() => {});
      deactivateExclusive(false);
      S.playing = false;
      syncPlayIcon();
      toast('原独占输出不可用，已保留进度，请检查设备后重试', 4000);
      return;
    }
    if (resume && (!er?.ok || (resume.id && er.deviceId !== resume.id) || heldPosition() !== resume ||
        !S.settings.usbExclusive || (S.settings.exclusiveDeviceId || '') !== resume.selected)) {
      if (er?.ok) void window.api.exclStop().catch(() => {});
      toast('无法恢复原输出，请检查设备或重新选择输出', 4000);
      return;
    }
    if (er && er.ok) {
      heldOutput = null;
      switchingStream = false;
      usedExcl = true;
      S.excl.active = true;
      if (opts.startup && startupResume?.seq === seq) startupResume = null;
      S.excl.playing = !resume && !opts.startup && !!autoplay;
      S.excl.queuedKey = '';
      S.excl.queuedIndex = -1;
      S.excl.queuedCompatible = false;
      S.excl.pos = Number.isFinite(Number(er.pos)) ? Number(er.pos) : seekToVal;
      S.excl.dur = Number(er.duration) || Number(playbackTrack.duration) || 0;
      S.excl.info = er;
      syncPeq();
      if (loadGain && (loadGain.volume !== exclusiveLevel() || loadGain.muted !== !!S.settings.muted
          || loadGain.rgGain !== playbackRg(k, true).gain)) applyPlaybackGain();
      armHistoryPlayback(true, S.excl.pos);
      errStreak = 0;
      clock.stalled = false;
      prevPct = -1;
      prevSec = -1;
      prevDurSec = -1;
      S.playing = S.excl.playing;
      syncPlayIcon();
      syncClock();
      renderFrameOnce();
      if ((resume || opts.startup) && autoplay) {
        await requestExclusivePlay();
        if (seq !== loadSeq) return;
      } else if (autoplay) {
        startFrame();
        maybeQueueGaplessNext(false);
      } else {
        stopFrame();
      }
    } else {
      deactivateExclusive(false);
      toast(((er && er.message) || '独占模式启动失败') + '，已回退系统混音', 3200);
    }
  } else {
    deactivateExclusive(true);
  }

  if (!usedExcl) {
    const url = opts.handoff ? audio.src : await window.api.mediaUrl(playbackPath, curQuality());
    if (seq !== loadSeq) return;
    if (cue && !url) {
      audio.removeAttribute('src');
      audio.load();
      S.playing = false;
      syncPlayIcon();
      toast(`无法播放：${k.title}（关联音频不可用）`);
      return;
    }

    const seekTo = Number.isFinite(Number(opts.seekTo)) ? Math.max(0, Number(opts.seekTo)) : 0;
    sharedCue = cue ? { ...cue, seq, seekTo } : null;
    armHistoryPlayback(false, 0);
    if (!opts.handoff) { audio.src = url; audio.load(); }
    if (S.settings.peq) syncPeq();
    switchingStream = false;
    prevPct = -1;
    prevSec = -1;
    prevDurSec = -1;
    renderFrameOnce();
    audio.volume = micro?.fadeInMs ? 0 : sharedPlaybackVolume(k);
    audio.muted = !!S.settings.muted;
    // 共享与独占互换时也要恢复播放头，等到元数据可用再定位。
    if (opts.handoff) {
      S.playing = true; clock.stalled = false;
      syncClock(); syncPlayIcon(); startFrame(); scheduleSharedCueEnd();
    } else if (cue || seekTo > 0) {
      const apply = () => {
        if (seq !== loadSeq) return;
        const target = cue ? cue.start + Math.min(sharedCue.seekTo, cue.dur)
          : Math.min(seekTo, Math.max(0, (audio.duration || 0) - 0.5));
        try { audio.currentTime = target; } catch {}
        syncClock();
        updateLyric();
      };
      // 元数据就绪前写入默认起点，避免音频就绪时短暂从整轨开头出声。
      if (audio.readyState < 1) {
        try { audio.currentTime = cue ? cue.start + Math.min(seekTo, cue.dur) : seekTo; } catch {}
      }
      if (audio.readyState >= 1) apply();
      else audio.addEventListener('loadedmetadata', apply, { once: true });
    }
    if (!autoplay) {
      S.playing = false;
      syncPlayIcon();
    } else try {
      await withPlaybackTimeout(audio.play());
      if (seq !== loadSeq) return;
      if (micro?.fadeInMs) fadeAudioTo(sharedPlaybackVolume, micro.fadeInMs);
    } catch (e) {
      if (seq !== loadSeq) return;
      if (e.name === 'AbortError') {
        // 起播瞬间被用户暂停打断：仍是当前曲目，同步暂停态并继续加载封面与歌词
        S.playing = false;
        syncPlayIcon();
      } else if (e.name === 'TimeoutError') {
        /* 卡住了：先停下这次加载（下面的 src 变更也会中止它），再按「跳过并提示」处理。
         * 不这么做的话就一直停在「正在加载封面…」，用户只能重启软件。 */
        if (recoverFallbackStream(k)) return;
        audio.pause();
        if (opts.startup) { toast('续听超时，已保留进度，请重试'); return; }
        toast(`加载超时，已跳过：${k.title || '该曲目'}`);
        if (S.q.length > 1 && errStreak < 3) {
          errStreak++;
          const ni = stepIndex(1, qi);
          if (ni >= 0) return playAt(ni);
        }
        setCoverEmpty('暂无封面', '加载超时 · 换个音质或稍后重试');
        paintMeta();
        return;
      } else {
        if (recoverFallbackStream(k)) return;
        toast('无法播放：' + (k.title || '该曲目')
          + (net ? '（网易云加载失败）' : `（${playbackTrack.codec || '未知格式'} 可能不被支持）`));
      }
    }
  }

  // 收到起播结果即可通知发起端，不必等封面或歌词下载完成。
  if (seq === loadSeq && opts.onHandoffReady) opts.onHandoffReady(autoplay && !pbPaused());

  if (auto) toast(`原源受限，已自动换源至 ${USER_LIST_SOURCES[sourceOf(playbackPath)]}（${playbackTrack.title}）`);
  else if (!fallback && k.trial && !opts.ignoreFallback && (opts._fbTried || opts._fbMemoryFailed)) {
    toast('当前为试听片段，未找到更佳完整源，可在音质面板手动换源', 3600);
  } else if (opts._fbMemoryFailed) toast('已记住的换源暂不可用，已回到原源', 3200);

  const bilLyrics = isBil(k);
  if (bilLyrics) void readPlaybackLyrics(k, seq, true).catch(() => {});

  // 封面 + 主色（每步都要确认自己还是"当前"的那次请求）
  try {
    let art = null;
    if (isPrivateTrack(playbackTrack)) {
      art = playbackTrack.coverUrl;
    } else if (net || bilT) {
      art = await loadArt(playbackTrack);
    } else if (/^(kg|qq):/.test(playbackPath)) {
      /* 上游曲目没有本地文件，别去问 trackDetail（它会回「元数据读取失败」，
       * 界面就顶着一行红字）。封面与码率一起从上游拿。 */
      try {
        const am = playbackTrack.albumMid || albumMidOf(playbackTrack, 'qq');
        const m = await window.api.accMeta(playbackPath, am);
        if (seq !== loadSeq) return;
        if (m && m.ok) {
          art = m.cover || null;
          // 预检返回的编码和码率属于当前请求音质，元数据仅用作缺省。
          if (!info?.codec && m.codec) playbackTrack.codec = m.codec;
          if (!info?.bitrate && m.bitrate) { playbackTrack.bitrate = m.bitrate; if (!fallback) S.libDirty = true; }
        }
      } catch {}
    } else {
      const detail = localDetail || await getTrackDetail(playbackTrack);
      if (seq !== loadSeq) return;
      if (mergeTrackRg(playbackTrack, detail)) applyPlaybackGain();
      playbackTrack.error = detail.error;
      if (!detail.error && !fallback) {
        for (const key of ['bitsPerSample', 'bitDepth', 'sampleRate', 'codec', 'year', 'trackNumber', 'albumArtist']) {
          if (detail[key] !== undefined && k[key] !== detail[key]) {
            k[key] = detail[key];
            S.libDirty = true;
          }
        }
      }
      if (!cue && !fallback && detail.duration && detail.duration !== k.duration) {
        k.duration = detail.duration;
        S.libDirty = true;
        updateRowDuration(k);
      }
      art = detail.cover || (await window.Health?.cache(k.path).catch(()=>null))?.cover || null;
    }
    if (seq !== loadSeq) return;

    /* 上游曲目（kg: / qq:）没有「详情」接口，封面单独问一次上游；
     * 歌词不在这里处理 —— track:lyric 已经按同样前缀路由。 */
    if (!art && /^(kg|qq):/.test(playbackPath)) {
      try {
        const meta = await window.api.accMeta(playbackPath, albumMidOf(playbackTrack, 'qq'));
        if (meta && meta.ok && meta.cover) art = meta.cover;
      } catch { /* 封面拿不到就用兜底 */ }
    }
    if (seq !== loadSeq) return;
    if (art) setCover(playbackPath, art);
    const cover = art || playbackCover(k);
    if (cover) {
      const c = await accentFrom(cover);
      if (seq !== loadSeq) return;
      setAccent(c || NEUTRAL);
    } else {
      setAccent(NEUTRAL);
    }
    if (S.i === qi && seq === loadSeq) paintMeta();
    renderMediaSession();
  } catch {}

  // 歌词
  try {
    if (!bilLyrics) await readPlaybackLyrics(k, seq, !!opts.handoff);
    if (seq !== loadSeq) return;
    const qt = new URLSearchParams(location.search).get('t');
    if (qt) setTimeout(() => { if (seq === loadSeq) { pbSeek(Number(qt)); updateLyric(); } }, 400);
  } catch {}

  if (seq !== loadSeq) return;
  applyTheme();
}

/* ---------------- 下一首静默预取（播完前 18s 提前预热 URL / 封面 / 歌词） ---------------- */
const lyricPrefetch = new Map();
const detailPrefetch = new Map();
const rgDetailsRead = new WeakSet();
const PREFETCH_CACHE_MAX = 4;
let lyricReadSeq = 0;
let lyricPrefetchRevision = 0;

function needsRgDetail(track) {
  return S.settings.replayGain !== 'off' && !track.rg
    && !Number.isFinite(track.mtimeMs) && !rgDetailsRead.has(track);
}

function mergeCueDetail(track, detail) {
  if (!detail?.audioFile || !cueBoundsOf(detail)) return false;
  const { cover, duration, ...fields } = detail;
  if (track.rg?.tg != null) fields.rg = track.rg;
  const roundedDuration = Math.round(duration);
  if (Object.entries(fields).some(([key, value]) => key !== 'rg' && track[key] !== value) || track.duration !== roundedDuration) {
    Object.assign(track, fields, { duration: roundedDuration });
    S.libDirty = true;
    updateRowDuration(track);
  }
  return true;
}

function mergeTrackRg(track, detail) {
  if (!detail?.path || detail.error) return false;
  if (isCueTrackPath(track.path) && track.rg?.tg != null) return false;
  rgDetailsRead.add(track);
  if (['tg', 'tp', 'ag', 'ap', 'trackGainDb', 'trackPeak', 'albumGainDb', 'albumPeak']
    .every(key => track.rg?.[key] === detail.rg?.[key])) return false;
  if (detail.rg) track.rg = detail.rg;
  else delete track.rg;
  S.libDirty = true;
  return true;
}

function prefetchTrackDetail(track) {
  let request = detailPrefetch.get(track.path);
  if (!request) {
    const { mtimeMs, size, cueMtimeMs, cueSize, audioFile } = track;
    request = window.api.trackDetail(track.path).then(detail =>
      mtimeMs === track.mtimeMs && size === track.size && cueMtimeMs === track.cueMtimeMs
        && cueSize === track.cueSize && audioFile === track.audioFile ? detail : {});
    putPrefetch(detailPrefetch, track.path, request);
  }
  return request;
}

function getTrackDetail(track) {
  const request = prefetchTrackDetail(track);
  detailPrefetch.delete(track.path);
  return request.catch(() => ({}));
}

function lyricReadMeta(track, opts = {}) {
  const ignoreBinding = opts.ignoreBinding === true;
  const binding = ignoreBinding ? undefined : lyricBindingOf(track);
  const duration = Number(track.duration) || (opts.useCurrentDuration ? pbDuration() : 0);
  return {
    title: track.title,
    artist: track.artist,
    duration,
    autoMatch: S.settings.bilAutoLyric !== false,
    binding,
    ...(ignoreBinding ? { ignoreBinding: true } : {})
  };
}

function requestTrackLyrics(track, meta) {
  if (isPrivateTrack(track)) {
    return window.api.privLyrics({ id: track.path, artist: track.artist, title: track.title });
  }
  if (window.Health && !meta?.ignoreBinding && !meta?.binding && sourceOf(track.path) === 'local') {
    return window.Health.cache(track.path).catch(()=>null).then(data => data?.lyrics || window.api.trackLyric(track.path,meta));
  }
  return window.api.trackLyric(track.path, meta);
}

async function readPlaybackLyrics(track, seq, atPosition = false, opts = {}) {
  const request = ++lyricReadSeq;
  const cached = opts.ignoreBinding ? null : lyricPrefetch.get(track.path);
  lyricPrefetch.delete(track.path);
  const current = () => seq === loadSeq && request === lyricReadSeq && curTrack()?.path === track.path;
  const meta = lyricReadMeta(track, { ...opts, useCurrentDuration: true });
  let ly = cached || await requestTrackLyrics(track, meta).catch(() => null);
  if (!current()) return;
  let lyrics = buildLyrics(ly);
  const target = activeFallbackOf(track)?.targetId;
  if (target && !lyrics.length && !meta.binding && ly?.bilState !== 'disabled') {
    const alternative = await window.api.trackLyric(target).catch(() => null);
    if (!current()) return;
    const lines = buildLyrics(alternative);
    if (lines.length) { ly = alternative; lyrics = lines; }
  }
  showPlaybackLyrics(track, ly, seq, atPosition, lyrics);
}

function clearLyricPrefetch() {
  lyricPrefetch.clear();
  ++lyricPrefetchRevision;
}

function prefetchLyrics(track) {
  if (lyricPrefetch.has(track.path) || !window.api?.trackLyric) return;
  const bilibili = isBil(track);
  const meta = lyricReadMeta(track);
  if (bilibili && !meta.binding?.key) return;
  const revision = lyricPrefetchRevision;
  const file = track.path;
  requestTrackLyrics(track, meta).then(ly => {
    if (revision !== lyricPrefetchRevision) return;
    // 仅在存在可解析歌词行或显式禁用状态时缓存预取结果，避免空词或纯元标签进入预取缓存。
    const hasContent = buildLyrics(ly).length > 0 || ly?.bilState === 'disabled';
    if (bilibili ? ly?.bilState === 'bound' : hasContent) {
      putPrefetch(lyricPrefetch, file, ly);
    }
  }).catch(() => {});
}

function putPrefetch(map, key, val) {
  if (!key || !val) return;
  map.delete(key);
  map.set(key, val);
  while (map.size > PREFETCH_CACHE_MAX) map.delete(map.keys().next().value);
}

function prefetchNext(force = false) {
  const cur = curTrack();
  if (!cur || !cur.path) return false;
  if (!force) {
    const dur = pbDuration();
    if (!dur || dur < 10) return false;
    if (dur - pbTime() > 18) return false;
  }
  if (S.prefetchedFor === cur.path) return false;
  S.prefetchedFor = cur.path;

  // 仅在顺序播放下静默窥视下一首，不改动随机池/历史栈
  if (!S.settings || S.settings.playMode !== 'seq') return false;
  const ni = S.i < 0 ? -1 : computeNextIndex(S.q.length, S.i, 'seq');
  if (ni < 0) return false;
  const nextTrack = qTrack(ni);
  if (!nextTrack || !nextTrack.path || nextTrack.path === cur.path) return false;

  prefetchLyrics(nextTrack);
  const nxt = window.PersonalMusic?.active ? nextTrack : fallbackTrackFrom(savedFallback(favoriteId(nextTrack.path)), nextTrack) || nextTrack;
  if (isNet(nxt)) {
    const nid = netIdOf(nxt);
    if (nid && window.api.neUrl) window.api.neUrl(nid, S.settings.quality).catch(() => {});
    if (nxt.coverUrl) loadArt(nxt).catch(() => {});
  } else if (isBil(nxt)) {
    const bv = bilBvidOf(nxt);
    if (bv && window.api.bilUrl) window.api.bilUrl(bv, bilCidOf(nxt), curQuality()).catch(() => {});
    if (nxt.coverUrl) loadArt(nxt).catch(() => {});
  } else if (/^(kg|qq):/.test(String(nxt.path))) {
    if (window.api.accMeta) window.api.accMeta(nxt.path, nxt.albumMid || albumMidOf(nxt, 'qq')).catch(() => {});
  } else if (!isPrivateTrack(nxt) && !detailPrefetch.has(nxt.path) && window.api && window.api.trackDetail) {
    prefetchTrackDetail(nxt).catch(() => {});
  }
  return true;
}

/* ---------------- Phase 3：原生双解码缓冲无缝播放（Gapless） ---------------- */
let gaplessRequest = 0;

function clearGaplessQueue() {
  if (!S.excl) return;
  S.excl.queuedKey = '';
  S.excl.queuedIndex = -1;
  S.excl.queuedCompatible = false;
  if (window.api && window.api.exclClearNext) {
    window.api.exclClearNext().catch(() => {});
  }
}

async function maybeQueueGaplessNext(force = false) {
  if (window.Practice?.busy()) return;
  if (switchingStream || !S.excl?.active || exclusiveLoads || !S.settings?.usbExclusive || !S.settings.gapless) return false;
  if (!window.api || !window.api.exclQueueNext) return false;
  if (window.P2 && window.P2.state && window.P2.state.sleepMode === 'track') {
    if (S.excl.queuedKey) clearGaplessQueue();
    return false;
  }
  const dur = pbDuration();
  const remain = dur > 0 ? dur - pbTime() : Infinity;
  if (!force && !(dur > 0 && (dur < 18 || remain <= 15))) return false;

  const mode = S.settings.playMode;
  if (S.i < 0 || (mode !== 'one' && mode !== 'seq')) return false;
  const ni = computeNextIndex(S.q.length, S.i, mode, { automatic: true });

  const nxt = qTrack(ni);
  if (!nxt || !nxt.path || !isExclEligible(nxt)) return false;
  // 换源曲目在曲间交给 playAt 预检，避免原生预载绕过换源后直接播放原源。
  if (savedFallback(favoriteId(nxt.path)) || (S.settings.autoSourceFallback && isOnlineTrack(nxt))) {
    if (S.excl.queuedKey) clearGaplessQueue();
    return false;
  }

  const qKey = ni + '|' + nxt.path;
  if (S.excl.queuedKey === qKey) return true;
  const requestId = ++gaplessRequest;
  S.excl.queuedKey = qKey;
  S.excl.queuedIndex = ni;
  S.excl.queuedCompatible = false;
  const isCurrent = () => S.excl.active && !exclusiveLoads
    && S.excl.queuedKey === qKey && gaplessRequest === requestId;

  // 顺手提前预热下一首歌词、封面与本地详情，做到零间隙切歌时封面/歌词同步秒出
  prefetchLyrics(nxt);
  if (isLocalFile(nxt) && window.api?.trackDetail) {
    const request = prefetchTrackDetail(nxt);
    if (isCueTrackPath(nxt.path) || needsRgDetail(nxt)) {
      const detail = await request.catch(() => null);
      if (!isCurrent()) return false;
      if (isCueTrackPath(nxt.path) && !mergeCueDetail(nxt, detail)) { clearGaplessQueue(); return false; }
      mergeTrackRg(nxt, detail);
    } else {
      request.then(detail => {
        if (isCurrent() && mergeTrackRg(nxt, detail)) applyPlaybackGain();
      }).catch(() => {});
    }
  } else if ((isNet(nxt) || isBil(nxt)) && nxt.coverUrl) {
    loadArt(nxt).catch(() => {});
  }

  const cue = isCueTrackPath(nxt.path) ? cueBoundsOf(nxt) : null;
  let targetPath = cue ? nxt.audioFile : nxt.path;
  if (!isLocalFile(nxt)) {
    if (!window.api.exclStreamUrl) {
      if (isCurrent()) clearGaplessQueue();
      return false;
    }
    if (window.PersonalMusic?.automatic?.(nxt.path)) {
      const info = await window.PersonalMusic.preflight(nxt, isCurrent);
      if (!isCurrent()) return false;
      if (!info?.ok || isTrialPlayback(nxt, info)) {
        clearGaplessQueue();
        return false;
      }
    }
    const sr = await window.api.exclStreamUrl(nxt.path, nxt.codec || '', curQuality()).catch(() => null);
    if (!sr || !sr.ok || !sr.url || !isCurrent()) return false;
    targetPath = sr.url;
  }

  const qr = await window.api.exclQueueNext({
    path: targetPath, trackId: qKey, rgGain: playbackRg(nxt, true).gain,
    ...(cue ? { startSec: cue.start, endSec: cue.end } : {})
  }).catch(() => null);
  if (!isCurrent()) return false;
  S.excl.queuedCompatible = !!(qr && qr.ok && qr.compatible);
  if ($('#popFmt') && $('#popFmt').classList.contains('show')) renderFmtPopover();
  return S.excl.queuedCompatible;
}

async function handleGaplessAdvanced(ev) {
  if (switchingStream || !S.excl?.active || exclusiveLoads || !S.excl.queuedKey) return;
  let ni = S.excl.queuedIndex;
  const tid = String((ev && ev.trackId) || '');
  if (tid && tid !== S.excl.queuedKey) return;
  const bar = tid.indexOf('|');
  if (bar > 0) {
    const parsed = Number(tid.slice(0, bar));
    const id = tid.slice(bar + 1);
    ni = S.q[parsed]?.id === id ? parsed : queueIndexOf(id);
    if (ni < 0) { stopPlayback(); return; }
  }
  const k = qTrack(ni);
  if (!k) return;

  stopRhythm();
  finishHistoryPlayback(true, S.excl.dur || S.excl.pos, S.excl.dur);
  prepareHistoryPlayback(k);
  armHistoryPlayback(true, 0);
  const seq = ++loadSeq;
  finishLyricMatch(false);
  S.i = ni;
  S.activeFallback = null;
  k.trial = false;
  S.prefetchedFor = '';
  S.excl.queuedKey = '';
  S.excl.queuedIndex = -1;
  S.excl.queuedCompatible = false;
  S.excl.active = true;
  S.excl.playing = true;
  S.excl.pos = 0;
  S.excl.dur = Number(ev.duration) || Number(k.duration) || 0;
  S.excl.info = ev;
  syncPeq();
  if (Math.abs((ev.rgGain ?? 1) - playbackRg(k, true).gain) > 1e-6) applyPlaybackGain();
  errStreak = 0;
  clock.stalled = false;
  prevPct = -1;
  prevSec = -1;
  prevDurSec = -1;
  S.playing = true;

  S.lyrics = [];
  S.lyricSrc = '';
  renderLyrics();
  setLyrHint(k, null);
  paintMeta();
  markCurrent();
  syncPlayIcon();
  syncClock(0);
  renderFrameOnce();
  startFrame();
  renderFmtPopover();
  persistPos(true);

  // 立即检查是否继续预载下下一首（适合连续短轨 / 现场专辑）
  maybeQueueGaplessNext(false);

  // 异步刷新封面、主色与歌词（完整复用 playAt 的本地 / 网易云 / B站 / QQ / 酷狗封面逻辑）
  async function refreshArt() {
    let art = null;
    const net = isNet(k);
    const bilT = isBil(k);
    if (isPrivateTrack(k)) {
      art = k.coverUrl;
    } else if (net || bilT) {
      art = await loadArt(k);
    } else if (/^(kg|qq):/.test(String(k.path || ''))) {
      try {
        const am = k.albumMid || albumMidOf(k, 'qq');
        const m = await window.api.accMeta(k.path, am);
        if (seq !== loadSeq) return;
        if (m && m.ok) {
          art = m.cover || null;
          if (m.codec) k.codec = m.codec;
          if (m.bitrate) { k.bitrate = m.bitrate; S.libDirty = true; }
        }
      } catch {}
    } else {
      const detail = await getTrackDetail(k);
      if (seq !== loadSeq) return;
      if (detail) {
        if (mergeTrackRg(k, detail)) applyPlaybackGain();
        k.error = detail.error;
        if (detail.duration && detail.duration !== k.duration) {
          k.duration = detail.duration;
          S.libDirty = true;
          updateRowDuration(k);
        }
        art = detail.cover || (await window.Health?.cache(k.path).catch(()=>null))?.cover || null;
      }
    }
    if (seq !== loadSeq) return;
    if (art) {
      setCover(k.path, art);
      const c = await accentFrom(art);
      if (seq !== loadSeq) return;
      setAccent(c || NEUTRAL);
    } else {
      setAccent(NEUTRAL);
    }
    if (S.i === ni && seq === loadSeq) paintMeta();
    renderMediaSession();
  }

  const art = refreshArt();
  if (isBil(k)) {
    void readPlaybackLyrics(k, seq, true).catch(() => {});
    await Promise.allSettled([art]);
  } else {
    await Promise.allSettled([art, readPlaybackLyrics(k, seq)]);
  }
  if (seq === loadSeq) applyTheme();
}

function toggleGapless(want) {
  const on = !!want;
  S.settings.gapless = on;
  syncToggles();
  saveSettings();
  if (on) {
    if (S.excl && S.excl.active) maybeQueueGaplessNext(true);
    toast(S.settings.usbExclusive
      ? '已开启无缝播放（同采样率曲目零间隙衔接）'
      : '已开启无缝播放（开启 USB 独占后生效）');
  } else {
    clearGaplessQueue();
    toast('已关闭无缝播放');
  }
  renderFmtPopover();
}

/* ---------------- 播放/暂停平滑淡入淡出（约 110ms，消除扬声器爆音） ---------------- */
const FADE_MS = 110;
let fadeRaf = 0, finishAudioFade = null;
function cancelAudioFade() {
  if (fadeRaf) { cancelAnimationFrame(fadeRaf); fadeRaf = 0; }
  finishAudioFade = null;
}
function fadeAudioTo(targetVol, ms, onDone) {
  cancelAudioFade();
  const target = typeof targetVol === 'function' ? targetVol : () => clamp(Number(targetVol) || 0, 0, 1);
  const dst = target();
  // 窗口最小化/隐藏时 Chromium 会冻结 rAF 与限频定时器，必须立即完成以免后台播停卡住
  if (audio.muted || isPlayerWindowBackground() || ms <= 0 || Math.abs(audio.volume - dst) < 0.004) {
    audio.volume = dst;
    if (onDone) onDone();
    return;
  }
  const src = audio.volume;
  const t0 = performance.now();
  finishAudioFade = () => {
    cancelAudioFade();
    audio.volume = target();
    if (onDone) onDone();
  };
  const step = now => {
    const p = clamp((now - t0) / ms, 0, 1);
    if (p >= 1) { finishAudioFade(); return; }
    audio.volume = clamp(src + (target() - src) * p, 0, 1);
    fadeRaf = requestAnimationFrame(step);
  };
  fadeRaf = requestAnimationFrame(step);
}

let lastTaskbarKey = '';
function syncTaskbarState(force = false) {
  if (!window.api || !window.api.syncPlayState) return;
  const playing = !!S.playing;
  const hasQueue = S.q.length > 0;
  const k = curTrack();
  const title = (k && k.title) ? String(k.title) : '';
  const artist = (k && k.artist) ? String(k.artist) : '';
  const key = `${playing ? 1 : 0}:${hasQueue ? 1 : 0}:${title}:${artist}`;
  if (!force && key === lastTaskbarKey) return;
  lastTaskbarKey = key;
  try { window.api.syncPlayState({ playing, hasQueue, title, artist }); } catch {}
}

function syncPlayIcon() {
  // 独占引擎可能重复上报同一状态，避免重置闲置计时。
  if (typeof isFs !== 'undefined' && isFs && fsWasPlaying !== S.playing) resetFullscreenIdle();
  if (window.PersonalMusic) window.PersonalMusic.sync();
  $('#icPlay').style.display = S.playing ? 'none' : 'block';
  $('#icPause').style.display = S.playing ? 'block' : 'none';
  syncTaskbarState();
  if (window.P2) window.P2.syncPlay();
  syncRhythm();
}

// 暂停是明确指令，即使正在等待设备、尚未收到播放回执也要生效。
function pausePlayback() {
  window.PersonalMusic?.cancelStart();
  if (startupResume?.autoplay && !S.playing) {
    ++loadSeq;
    clearPendingQueue();
    switchingStream = false;
    startupResume.autoplay = false;
    audio.pause();
    return;
  }
  if (heldPosition()) cancelOutputRecovery();
  else if (S.playing || exclusivePlayPending()) togglePlay();
}

function togglePlay() {
  window.PersonalMusic?.cancelStart();
  cancelCrossfade();
  if (!S.q.length) { toast(S.settings.playlist.length ? '曲库中找不到这些歌曲，请重新导入' : '播放列表为空，请先添加歌曲'); return; }
  if (startupResume && !S.playing) {
    const cancel = startupResume.autoplay && (switchingStream || (!audio.paused && !audio.error));
    if (cancel) {
      pausePlayback();
      toast('已取消自动播放');
    } else void restorePos(true);
    return;
  }
  if (S.i < 0) { playAt(0); return; }
  if (S.excl && S.excl.active) {
    if (S.playing || exclusivePlayPending()) {
      if (S.playing) S.excl.pos = clockNow(performance.now());
      S.excl.playing = false;
      S.playing = false;
      syncPlayIcon();
      stopFrame();
      renderFrameOnce();
      requestExclusivePause();
      persistPos(true);
      return;
    }
    const dur = pbDuration();
    if (dur > 0 && pbTime() >= dur - 0.05) S.excl.pos = 0;
    requestExclusivePlay();
    return;
  }
  if (heldPosition() || (!audio.src && S.i >= 0)) {
    const saved = heldPosition();
    const resumeOutput = saved && S.settings.usbExclusive &&
      saved.selected === (S.settings.exclusiveDeviceId || '') ? saved : null;
    if (saved) saved.auto = false;
    playAt(S.i, { autoplay: true, seekTo: saved?.at ?? 0, resumeOutput });
    return;
  }
  const targetVol = sharedPlaybackVolume();
  if (S.playing) {
    cancelAudioFade();
    if (!S.settings.fadeOnPause || audio.muted || isPlayerWindowBackground() || targetVol <= 0.001) { audio.pause(); return; }
    S.playing = false;
    syncPlayIcon();
    fadeAudioTo(0, FADE_MS, () => {
      audio.pause();
      audio.volume = sharedPlaybackVolume();
    });
    return;
  }
  cancelAudioFade();
  if (audio.ended || (sharedCue && cueEndedSeq === sharedCue.seq)) pbSeek(0);
  const useFade = S.settings.fadeOnPause && !audio.muted && !isPlayerWindowBackground() && targetVol > 0.001;
  if (useFade) audio.volume = 0;
  const seq = loadSeq;
  audio.play().then(() => {
    if (seq !== loadSeq) return;
    if (useFade && !audio.paused) fadeAudioTo(sharedPlaybackVolume, FADE_MS);
    else audio.volume = sharedPlaybackVolume();
  }).catch(e => {
    if (seq !== loadSeq) return;
    audio.volume = sharedPlaybackVolume();
    if (e.name !== 'AbortError') toast('无法播放：' + ((curTrack() && curTrack().codec) || '未知格式'));
  });
}

/* ---------------------------------------------------------------- 索引推进
 * 所有「下一首 / 上一首 / 播完自动续」都从这里取下标，避免三处各写一套导致行为打架。
 * 返回 -1 = 没有下一首（顺序模式到末尾、随机池空、历史栈空）。
 */
const MODE_META = {
  seq: { name: '顺序播放', icon: 'icSeq' },
  one: { name: '单曲循环', icon: 'icOne' },
  shuffle: { name: '随机播放', icon: 'icShuffle' }
};

function stepIndex(dir = 1, from = S.i) {
  const n = S.q.length;
  if (!n) return -1;
  const mode = S.settings.playMode;
  const shuffleIndex = mode === 'shuffle' ? (dir < 0 ? shufBack(from) : shufNext(from)) : -1;
  return computeStepIndex(n, from, dir, mode, { shuffleIndex });
}

/* 队列行指向一首曲库里没有的歌时（本地文件删了 / 挪走了）：
 * 随机模式必须继续「随机」找下一首，不能按列表顺序往后扫 —— 顺序扫描会反复落到
 * 同一批可播的邻居上，听感就是「在两三首之间来回跳」。顺序模式才按列表往下找，
 * 最多绕一圈；都找不到就停下并说明，不要静默卡住。 */
async function skipDead(qi, opts) {
  const n = S.q.length;
  if (opts.manualDir) {
    const visited = new Set([qi]);
    let base = qi;
    while (visited.size < n) {
      base = manualTarget(opts.manualDir, base);
      if (base < 0 || base === S.i || visited.has(base)) break;
      if (qTrack(base)) return playAt(base, opts);
      visited.add(base);
    }
    toast('该方向没有可播放的曲目');
    return;
  }
  if (S.settings.playMode === 'shuffle') {
    for (let i = 0; i < n; i++) {
      const ni = shufNext();
      if (ni < 0) break;
      if (qTrack(ni)) return playAt(ni, opts);
    }
  }
  for (let step = 1; step <= n; step++) {
    const cand = (qi + step) % n;
    if (cand === qi) break;
    if (qTrack(cand)) return playAt(cand, opts);
  }
  toast('播放列表里的歌都不在曲库里了 · 重新导入或换个歌单');
  S.playing = false;
  syncPlayIcon();
  paintMeta();
}

/* 曲库行的「播放」：不在列表里就插到当前曲之后，再跳过去播；已在列表就直接跳。
 * 名字沿用 playIndex（参数是曲库下标），探针与网易云入口都从这里进。 */
async function playIndex(libIdx) { return playLibRow(libIdx); }

async function playLibRow(libIdx) {
  const t = S.tracks[libIdx];
  if (!t) return;
  const at = queueIndexOf(t.path);
  if (at >= 0) return playAt(at);
  const qi = plInsertAfterCurrent(t);
  if (qi >= 0) return playAt(qi);
}

/* 把一首歌插到当前曲之后（列表空则放第一首），返回它在队列里的下标。
 * 已在列表里就不重复插，直接返回已有位置。 */
function plInsertAfterCurrent(t, sourceLocked = false) {
  const item = plToItem(t);
  if (sourceLocked) item.sourceLocked = true;
  const list = plItems();
  const at0 = list.findIndex(x => x.id === item.id);
  if (at0 < 0) {
    const at = S.i >= 0 && S.i < list.length ? S.i + 1 : list.length;
    list.splice(at, 0, item);
    S.settings.playlist = list;
    plSave();
    rebuildQueue('id');
  }
  return queueIndexOf(item.id);
}

function manualTarget(dir, base) {
  const i = stepIndex(dir, base);
  if (i >= 0) return i;
  const mode = S.settings.playMode;
  if (mode === 'one' || mode === 'shuffle') {
    const start = base >= 0 ? base : (dir > 0 ? -1 : 0);
    return (start + dir + S.q.length) % S.q.length;
  }
  return -1;
}

// 预检失败时保持用户的方向，避免上一首无版权时又向前跳回原曲重播。
function skipFailedPreflight(qi, { manualDir }) {
  if (S.q.length < 2 || errStreak >= 3) return;
  const ni = manualDir ? manualTarget(manualDir, qi) : stepIndex(1, qi);
  if (ni < 0 || ni === qi || (manualDir && ni === S.i)) return;
  errStreak++;
  void playAt(ni, { manualDir });
}

function manualStep(dir) {
  window.PersonalMusic?.manual(dir);
  errStreak = 0;
  if (!S.q.length) { toast('播放列表为空，请先添加歌曲'); return; }
  const base = pendingQueueIndex >= 0 && pendingQueueIndex < S.q.length ? pendingQueueIndex : S.i;
  const i = manualTarget(dir, base);
  if (i >= 0) return playAt(i, { manualDir: dir });
  toast(dir > 0 ? '已经是最后一首' : '已经是第一首');
}
function next() { return manualStep(1); }
function prev() { return manualStep(-1); }

/* 播放模式：三态一键循环 seq → one → shuffle → seq。
 * 切模式只改偏好，不碰 audio.src / 不 seek / 不动 S.i，所以不会打断播放。 */
function cycleMode() {
  if (window.PersonalMusic?.active) { toast('请先在播放列表返回原队列，再切换播放模式'); return; }
  const at = MODES.indexOf(S.settings.playMode);
  S.settings.playMode = MODES[(at + 1) % MODES.length];
  syncModeBtn();
  toast(MODE_META[S.settings.playMode].name);
  saveSettings();
  clearGaplessQueue();
  maybeQueueGaplessNext(false);
}

function syncModeBtn() {
  if (!MODES.includes(S.settings.playMode)) S.settings.playMode = 'seq';
  const meta = MODE_META[S.settings.playMode];
  for (const m of MODES) {
    const el = $('#' + MODE_META[m].icon);
    if (el) el.style.display = m === S.settings.playMode ? 'block' : 'none';
  }
  const btn = $('#btnMode');
  if (btn) {
    btn.classList.toggle('on', S.settings.playMode !== 'seq');
    btn.classList.toggle('off', S.settings.playMode === 'seq');
    btn.title = meta.name + ' (R)';
    btn.setAttribute('aria-label', meta.name);
  }
  const row = $('#setMode');
  if (row) row.textContent = meta.name;
}

/* 播放位置：只记「哪首 + 到哪秒」，5 秒节流，暂停和关窗时补一次。 */
let posClock = 0;
function persistPos(force, writeSettings = true) {
  if (window.PersonalMusic?.active || startupResume) return;
  const k = curTrack();
  if (!k) {
    S.settings.playPos = null;
    if (force && window.api && window.api.setPlayPos) window.api.setPlayPos(null);
    return;
  }
  const now = performance.now();
  if (!force && now - posClock < 5000) return;
  posClock = now;
  const pos = { id: k.path, index: S.i, t: pbTime(), at: Date.now() };
  S.settings.playPos = pos;
  // 播放中每 5 秒只异步落盘极小的 playpos.json，不再重写整份 settings.json；
  // 暂停 / 播完 / 显式 force 时同步落进 settings.json，兼顾性能与既有契约。
  if (window.api && window.api.setPlayPos) window.api.setPlayPos(pos);
  if (force && writeSettings) saveSettings();
}

// 仅显式冷启动允许出声。旧记录缺少下标时再按曲目标识查找。
function restorePos(autoplay = false) {
  const pos = S.settings.playPos;
  if (!S.q.length) {
    S.i = -1;
    if (pos?.id) startupResume = { seq: loadSeq, autoplay: false };
    return;
  }
  if (!pos?.id) return;
  const qi = Number.isInteger(pos.index) && S.q[pos.index]?.id === pos.id ? pos.index : queueIndexOf(pos.id);
  if (qi < 0 || !qTrack(qi)) {
    startupResume = { seq: loadSeq, autoplay: false };
    toast('上次的歌曲不可用，请检查曲库后重试');
    return;
  }
  const track = qTrack(qi);
  if (!track.coverUrl && /^(ne|bil|qq|kg):/.test(pos.id)) {
    const prior = S.history?.find(row => row.id === pos.id && row.coverUrl)
      || S.favorites?.find(row => row.id === pos.id && row.coverUrl);
    if (prior) {
      track.coverUrl = prior.coverUrl;
      if (!track.albumMid && prior.albumMid) track.albumMid = prior.albumMid;
    }
  }
  const seekTo = Number.isFinite(Number(pos.t)) ? Math.max(0, Number(pos.t)) : 0;
  return playAt(qi, { autoplay, seekTo, startup: true });
}

function seek(delta) {
  const d = pbDuration();
  // 没有曲目时 duration 是 NaN：clamp(…, 0, NaN) 还是 NaN，写进 currentTime 会抛
  // InvalidStateError，方向键就变成「按一下就报错」。
  if (!Number.isFinite(d) || d <= 0) return;
  const t = pbTime();
  pbSeek(clamp(t + delta, 0, d));
}

/* 列表空了 / 全部失效：停下来并把界面摆回「没有曲目」的样子，
 * 但不能只 pause —— src 还指着旧文件，点播放会又响起来。 */
function stopPlayback() {
  startupResume = null;
  window.Practice?.reset();
  cancelCrossfade();
  ++loadSeq;                              // 丢掉还在路上的加载
  clearPendingQueue();
  switchingStream = false;
  cancelAudioFade();
  finishLyricMatch(false);
  sampleCurrentPlaybackHistory();
  prepareHistoryPlayback(null);
  heldOutput = null;
  deactivateExclusive(true);
  audio.pause();
  sharedCue = null;
  try { audio.removeAttribute('src'); audio.load(); } catch {}
  S.playing = false;
  S.i = -1;
  S.activeFallback = null;
  S.lyrics = [];
  S.lyricSrc = '';
  renderLyrics();
  setLyrHint(null, null);
  paintMeta();
  markCurrent();
  syncPlayIcon();
  renderMediaSession();
  S.settings.playPos = null;
  if (window.api && window.api.setPlayPos) window.api.setPlayPos(null);
  stopFrame();
  resetProgressUI();
  saveSettings();
}

function renderMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const k = curTrack();
  if (!k) return;
  try {
    const cov = playbackCover(k);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: k.title || '', artist: k.artist || '', album: k.album || '',
      artwork: cov ? [{ src: cov, type: 'image/jpeg' }] : []   // 不谎报尺寸，交给系统自己读
    });
  } catch {}
}

// 局域网只传曲目标识和展示字段，路径与手机端标识的映射由主进程完成。
function lanQueueItem({ id, item }) {
  return { id, title: item.title, artist: item.artist, album: item.album, duration: item.duration };
}

// 编号只在当前窗口内有效。换歌、拖动进度或更改队列后，旧的接力请求不能再暂停新曲。
let lanStamp = null;
function lanRevision() {
  if (!lanStamp || lanStamp.queue !== S.q || lanStamp.index !== S.i || lanStamp.load !== loadSeq ||
      lanStamp.seek !== seekRevision || lanStamp.playing !== S.playing) {
    lanStamp = { queue: S.q, index: S.i, load: loadSeq, seek: seekRevision, playing: S.playing,
      token: crypto.randomUUID() };
  }
  return lanStamp.token;
}

function lanPlayerState() {
  return {
    playing: S.playing, positionSec: pbTime(), durationSec: pbDuration(),
    volume: S.settings.volume, muted: S.settings.muted, playMode: S.settings.playMode,
    exclusive: S.excl.active, bitPerfect: S.excl.active && S.excl.info?.bitPerfect,
    audioPath: S.excl.active ? 'WASAPI 独占' : '系统混音',
    track: S.q[S.i] ? lanQueueItem(S.q[S.i]) : null, queueIndex: S.i,
    queueLength: S.q.length, revision: lanRevision()
  };
}

function lanCommand({ command, value, positionSec, index, trackId, revision }) {
  switch (command) {
    case 'toggle': return togglePlay();
    case 'play': if (!S.playing && !exclusivePlayPending()) togglePlay(); break;
    case 'pause': pausePlayback(); break;
    case 'pauseHandoff':
      if (revision !== lanRevision() || !S.playing || pbPaused() || pendingQueueIndex >= 0) return false;
      togglePlay();
      return true;
    case 'next': return next();
    case 'prev': return prev();
    case 'seek': return pbSeek(positionSec);
    case 'volume':
      $('#volRange').value = Math.round(value * 100);
      $('#volRange').dispatchEvent(new Event('input'));
      break;
    case 'mute': $('#muteRow').click(); break;
    case 'playIndex':
      if (!S.q[index]) throw new Error('队列下标无效');
      return playAt(index);
    case 'playTrackId':
    case 'insertNext': {
      const track = resolveTrack(trackId);
      if (!isLocalFile(track)) throw new Error('曲目已移除');
      if (command === 'insertNext') return plPlayNext(track);
      return playAt(plInsertAfterCurrent(track));
    }
  }
}

function lanRequest(action, payload) {
  switch (action) {
    case 'library':
      return S.tracks.filter(isLocalFile).map(({ path, title, artist, album, duration, audioFile,
        cueFile, trackNo, trackNumber, discNumber, albumArtist, year, sampleRate, bitDepth, bitsPerSample,
        startSec, endSec, cover, embeddedLyrics }) => ({
        path, title, artist, album, duration, audioFile, cueFile, trackNo, trackNumber, discNumber, albumArtist, year, startSec, endSec,
        sampleRate, bitDepth, bitsPerSample,
        hasCover: !!cover || !!getCover(path), hasLyrics: !!embeddedLyrics
      }));
    case 'offlinePlaylists':
      return S.playlists.map(({ id, name, tracks }) => ({ id, name, tracks: tracks.map(track => track.id) }));
    case 'collection': return window.PersonalMusic.syncCollection(payload);
    case 'collectionRead': return window.PersonalMusic.collectionRead();
    case 'collectionWrite': return window.PersonalMusic.collectionWrite(payload);
    case 'statsChanged': return loadListeningStats().then(() => true);
    case 'state': return lanPlayerState();
    case 'command': return lanCommand(payload);
    case 'export': {
      const start = Math.max(0, Math.min(S.i, S.q.length - 500));
      const windowed = S.q.slice(start, start + 500);
      const hidden = row => /^(nd|wd):/.test(row.id);
      if (payload?.preview) {
        return { revision: lanRevision(), offset: start, total: S.q.length,
          items: windowed.map(row => hidden(row) ? { private: true } : lanQueueItem(row)),
          currentIndex: S.i - start, positionSec: pbTime(), playing: S.playing };
      }
      const rows = windowed.filter(row => !hidden(row));
      return { items: rows.map(lanQueueItem), currentIndex: rows.indexOf(S.q[S.i]),
        positionSec: pbTime(), playing: S.playing };
    }
    case 'apply': {
      if (payload.revision && (payload.revision !== lanRevision() || pendingQueueIndex >= 0)) return { applied: false };
      const items = payload.items.map(entry => {
        const id = typeof entry === 'string' ? entry : entry.id || entry.path || entry.trackId;
        const local = resolveTrack(id);
        if (local) return plToItem(local);
        if (!synthNetTrack({ id }) && !synthBilTrack({ id }) && !synthUpTrack({ id })) throw new Error('曲目不可用');
        return plToItem({ id, title: entry.title, artist: entry.artist, album: entry.album, duration: entry.duration });
      });
      window.PersonalMusic?.replaceQueue();
      S.settings.playlist = items;
      plSave();
      rebuildQueue();
      renderPl();
      const opts = { autoplay: payload.playing, seekTo: payload.positionSec };
      if (!payload.revision) return playAt(payload.currentIndex, opts);
      const expected = S.q[payload.currentIndex];
      return new Promise(resolve => {
        const finish = playing => {
          clearTimeout(timer);
          resolve({ applied: true, started: !!playing && expected === S.q[S.i] && !pbPaused() });
        };
        const timer = setTimeout(() => finish(false), 12000);
        playAt(payload.currentIndex, { ...opts, onHandoffReady: finish }).finally(() => finish(false));
      });
    }
  }
}
