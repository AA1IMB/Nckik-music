'use strict';

const {
  parseYRC, buildLyrics, findActiveLyricIndex, findActiveLyricChar, findLyricGap, computeGapProgress
} = window.NckikCore.lyrics;
const { computeRgGain } = window.NckikCore.replaygain;
const { isCueTrackPath } = window.NckikCore.cue;
const {
  isTrialPlayback, buildShufflePool, pickShuffleId, findShuffleHistoryPosition,
  computeStepIndex, computeNextIndex, MODES, migratePlayMode
} = window.NckikCore.queue;
const { sunTimes, resolveAutoThemeMode, formatSunHour } = window.NckikCore.solar;
const { clamp, mixHex: mix, contrast, FG, BG, extractAccentFromRgba } = window.NckikCore.palette;
const { FONT_FAMILIES, THEME_PRESETS, normalizeCustomTheme, resolveThemeTokens } = window.NckikCore.theme;
// 探针也通过 window.inkFor 读取取色算法。
var { inkFor } = window.NckikCore.palette;

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let audio = new Audio();
let sleepLevel = 1;
function exclusiveLevel() {
  return S.settings.volume * (S.settings.volume >= 0.999 && S.settings.rgBypassBitPerfect && S.excl.info?.bitPerfect !== false ? 1 : sleepLevel);
}
function setSleepLevel(value) {
  if (sleepLevel === value) return;
  sleepLevel = value;
  if (S.excl.active && S.excl.info?.bitPerfect && S.settings.rgBypassBitPerfect) return;
  if (S.excl.active) {
    window.api.exclVolume(exclusiveLevel(), !!S.settings.muted, playbackRg(curTrack(), true).gain,
      undefined, S.settings.fadeOnPause).catch(() => {});
  } else if (!fadeRaf) audio.volume = sharedPlaybackVolume();
}
audio.preload = 'auto';
audio.crossOrigin = 'anonymous';

/* 统一播放后端读写（HTML5 <audio> 与 WASAPI 独占子进程共用） */
const isLocalFile = k => typeof k?.path === 'string' && !!k.path
  && !isNet(k) && !isBil(k) && !/^(ne|bil|kg|qq|nd|wd):/i.test(k.path);
const localPathKey = path => window.api?.isWindows ? path.replace(/\//g, '\\').toLowerCase() : path;
const isExclEligible = k => !!k && (isLocalFile(k) || isNet(k) || isBil(k) || /^(kg|qq|nd|wd):/.test(String(k.path || '')));
const shouldUseExclusive = k => !window.Practice?.altered() && !!(S.settings && S.settings.usbExclusive && isExclEligible(k) && window.api && window.api.exclLoad);
function cueBoundsOf(track) {
  const start = track?.startSec;
  const end = track?.endSec;
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end, dur: end - start } : null;
}
let sharedCue = null, cueEndedSeq = -1;
// 独占端点暂时不可用时，仍然展示原播放头，避免写回一个假的零秒进度。
let heldOutput = null;
function heldPosition() {
  return heldOutput && heldOutput.entry === S.q[S.i] ? heldOutput : null;
}
function pbTime() {
  if (S.excl?.active) return Number(S.excl.pos) || 0;
  if (heldPosition()) return heldOutput.at;
  const time = audio.currentTime || 0;
  if (!sharedCue) return time;
  return cueEndedSeq === sharedCue.seq ? sharedCue.dur : clamp(time - sharedCue.start, 0, sharedCue.dur);
}
const pbDuration = () => (S.excl && S.excl.active
  ? (Number(S.excl.dur) || 0)
  : (heldPosition()?.duration ?? sharedCue?.dur ?? (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0)));
const pbPaused = () => (S.excl && S.excl.active ? !S.excl.playing : audio.paused || audio.ended);
let exclusiveLoads = 0;

window.__rgCalc = computeRgGain;

function playbackRg(track, isExclusive) {
  return computeRgGain(playbackTrackOf(track), S.settings, {
    isExclusive, vol: S.settings.volume, muted: !!S.settings.muted
  });
}

function sharedPlaybackVolume(track = curTrack()) {
  return clamp(S.settings.volume * playbackRg(track, false).gain, 0, 1) * sleepLevel;
}

const peqCore = window.NckikCore.peq;
let peqCompare = false;

function peqUsesExclusive() {
  return S.excl.active || (S.settings.usbExclusive && !audio.getAttribute('src'));
}

function peqDeviceName(exclusive) {
  if (exclusive) return S.excl.devices.find(d => d.id === S.excl.info?.deviceId)?.name
    || S.excl.deviceName || '默认设备';
  const id = S.settings.sinkId || 'default';
  return S.devices.find(d => d.deviceId === id)?.label || '默认设备';
}

function effectivePeq(exclusive = S.excl.active, info = S.excl.info, track = curTrack()) {
  const cfg = S.settings.peq;
  // 原生 bitPerfect 已包含 PEQ 的影响，不能用它反推旁路资格。加载前优先保护直通。
  const eligible = exclusive && !S.settings.muted && S.settings.volume >= 0.999
    && Math.abs(playbackRg(track, true).gain - 1) < 1e-4 && !info?.srcLossy
    && (!info?.srcRate || info.srcRate === info.hwRate && info.hwBits >= info.srcBits);
  const device = exclusive && !info ? S.excl.deviceName || '默认设备' : peqDeviceName(exclusive);
  const config = peqCompare ? { ...cfg, enabled: false } : cfg;
  return { ...peqCore.resolveEffectivePeq(config, device, false, eligible), device };
}

function nativePeqConfig(effective) {
  return effective.active
    ? { enabled: true, preamp: effective.preset.preamp, bands: effective.activeBands }
    : { enabled: false, preamp: 0, bands: [] };
}

function applyPlaybackGain() {
  if (S.settings.peq && peqUsesExclusive()) syncPeq();
  if (!fadeRaf) audio.volume = sharedPlaybackVolume();
  audio.muted = !!S.settings.muted;
  const refreshFormat = () => {
    if ($('#popFmt').classList.contains('show')) renderFmtPopover();
  };
  if (!S.excl.active || !window.api?.exclVolume) { refreshFormat(); return; }
  const info = S.excl.info;
  const rgGain = playbackRg(curTrack(), true).gain;
  const trackId = S.excl.queuedKey;
  const next = trackId ? { trackId, rgGain: playbackRg(qTrack(S.excl.queuedIndex), true).gain } : undefined;
  window.api.exclVolume(exclusiveLevel(), !!S.settings.muted, rgGain, next, S.settings.fadeOnPause).then(result => {
    if (result?.ok && info && S.excl.info === info) {
      info.bitPerfect = !!result.bitPerfect;
      info.rgGain = result.rgGain;
      info.volumeMode = result.volumeMode || info.volumeMode;
      if (typeof result.hwVolumeAvailable === 'boolean') info.hwVolumeAvailable = result.hwVolumeAvailable;
      refreshFormat();
    }
  }).catch(() => {});
  refreshFormat();
}

let seekRevision = 0, pendingExclusiveSeek = 0, exclusiveIntent = 0;
let exclusiveCommand = null;
function currentExclusiveCommand() {
  const cmd = exclusiveCommand;
  return cmd && cmd.request === exclusiveIntent && cmd.sequence === loadSeq && S.excl.active ? cmd : null;
}
function exclusivePlayPending() {
  return !!currentExclusiveCommand()?.playing;
}
function ignoreExclusiveState(playing) {
  const cmd = currentExclusiveCommand();
  return !!cmd && cmd.playing !== !!playing;
}
async function requestExclusiveState(playing) {
  const cmd = { request: ++exclusiveIntent, sequence: loadSeq, playing };
  exclusiveCommand = cmd;
  let result;
  try {
    result = await (playing ? window.api.exclPlay() : window.api.exclPause());
  } catch { /* 失败时主动释放设备，防止界面显示暂停但仍在播放。 */ }
  if (currentExclusiveCommand() !== cmd) return false;
  exclusiveCommand = null;
  if (!result?.ok) {
    holdExclusiveOutput(false);
    toast(result?.message || '独占输出未响应，请检查设备后重试');
    return false;
  }
  if (playing) {
    S.excl.playing = S.playing = true;
    syncPlayIcon();
    syncClock();
    startFrame();
  }
  return true;
}
function requestExclusivePlay() { return requestExclusiveState(true); }
function requestExclusivePause() { return requestExclusiveState(false); }
function pbSeek(sec) {
  const revision = ++seekRevision;
  cancelCrossfade();
  const dur = pbDuration();
  const target = dur > 0 ? clamp(Number(sec) || 0, 0, dur) : Math.max(0, Number(sec) || 0);
  if (S.excl && S.excl.active) {
    S.excl.pos = target;
    syncClock();
    renderFrameOnce();
    if (window.api && window.api.exclSeek) {
      const playback = historyPlayback?.exclusive === true ? historyPlayback : null;
      const seek = {};
      if (playback) {
        playback.position = null;
        playback.seek = seek;
      }
      const sequence = loadSeq;
      pendingExclusiveSeek = revision;
      window.api.exclSeek(target).then(r => {
        // 连续拖动、复读回跳或换曲后，旧请求的回执不能覆盖新位置。
        if (sequence !== loadSeq || revision !== seekRevision || !S.excl?.active) return;
        if (r && r.ok && Number.isFinite(Number(r.pos))) {
          S.excl.pos = Number(r.pos);
          persistPos(true, false);
          if (playback?.seek === seek) playback.position = S.excl.pos;
          syncClock();
          renderFrameOnce();
        }
      }).catch(() => {}).finally(() => {
        if (pendingExclusiveSeek === revision) pendingExclusiveSeek = 0;
        if (playback?.seek === seek) playback.seek = null;
      });
    }
    return;
  }
  if (heldPosition()) {
    cancelOutputRecovery();
    heldOutput.at = target;
    syncClock(target);
    renderFrameOnce();
    persistPos(true);
    return;
  }
  setHistoryPosition(false, null);
  if (sharedCue && target < sharedCue.dur) cueEndedSeq = -1;
  if (sharedCue && audio.readyState < 1) sharedCue.seekTo = target;
  try { audio.currentTime = (sharedCue?.start || 0) + target; } catch {}
}

function deactivateExclusive(stopNative = true) {
  if (!S.excl) return;
  ++exclusiveIntent;
  exclusiveCommand = null;
  ++seekRevision;
  pendingExclusiveSeek = 0;
  const was = S.excl.active;
  S.excl.active = false;
  S.excl.playing = false;
  S.excl.pos = 0;
  S.excl.dur = 0;
  S.excl.info = null;
  S.excl.queuedKey = '';
  S.excl.queuedIndex = -1;
  S.excl.queuedCompatible = false;
  if (was) {
    window.P2?.syncBgLoop();
    if (S.settings.peq) syncPeq();
  }
  if (stopNative && (was || exclusiveLoads) && window.api?.exclStop) {
    window.api.exclStop().catch(() => {});
  }
}

const S = {
  tracks: [],                       // 曲库（素材库）：导入/搜索得到的曲目，不决定播放顺序
  libIndex: new Map(),              // path -> track，队列解析用 O(1) 定位
  libPosIndex: new Map(),           // path -> 曲库下标
  q: [],                            // 播放队列：settings.playlist 的运行时投影，等长同序
  qIndex: new Map(),                // 曲目 id → 第一次出现的队列下标
  shufPool: new Set(),              // 随机播放「本轮还没播过」的 id 池（存 id 不存下标）
  shufDone: new Set(),              // 本轮已经播过的 id：列表增删重排时重建池也不许把它们放回来
  shufFail: new Map(),              // id -> 本轮失败次数：连着放不出来的歌暂时别抽（避免两首坏歌来回跳）
  i: -1,                            // ★ 队列下标（不是曲库下标）；取当前曲目请用 curTrack()
  playing: false,
  lyrics: [],
  lyIdx: -1,
  lyricSrc: '',
  accent: '#5b5b66',
  coverAccent: '#5b5b66',
  accentInk: '',
  idn: { current: '', providers: [] },   // 当前账号（标题栏右上角头像）
  up: { qqapp: { status: 'idle', items: [], err: '' }, kugou: { status: 'idle', items: [], err: '' } },
  settings: null,
  devices: [],
  seekDrag: false,
  lastLy: -1,
  lnNodes: [],
  lnChars: [],                     // 每行的字节点数组（没有逐字数据的行是 null）
  lnGaps: [],                      // 每行的空档节点
  curChLine: -1,                   // 上次逐字填充所在的行
  curCh: -2,                       // 当前正在填的字下标：-2 还没开始，n 已完成 n 个
  curFrac: -1,                     // 当前字内的比例，避免每帧重复写同一个样式值
  gapNode: null,                   // 正在演的空档「…」节点（没有就是 null）
  gapP: -1,                        // 「…」上一帧的填充比例，避免重复写样式
  gapOp: -1,                       // 「…」上一帧的透明度，同上
  hist: [],
  favorites: [],
  favSet: new Set(),
  history: [],
  stats: { version: 1, updatedAt: 0, events: [] },
  playlists: [],
  sourceFallbacks: {},
  activeFallback: null,
  activePlaylistId: '',
  listsUpdatedAt: 0,
  listsDirty: false,
  libDirty: false,
  prefetchedFor: '',
  excl: { active: false, playing: false, pos: 0, dur: 0, info: null, devices: [], deviceName: '', queuedKey: '', queuedIndex: -1, queuedCompatible: false },
  srcMode: 'local',                 // 曲库抽屉的音源或跨源歌单
  ne: {
    items: [], busy: false, err: '', loggedIn: false, nick: '', seq: 0,
    hasCookie: false, uid: 0,
    /* view：home 歌单首页 / search 搜索结果 / coll 打开的歌单
     * 三者共用下面同一个列表容器，靠 view 决定画哪一块，避免多套 DOM 抢同一块空间 */
    view: 'home',
    home: { status: 'idle', err: '', data: null },   // idle / loading / ready / error
    homeSeq: 0,
    coll: null,                                      // { kind, id, name, sub, status, err, tracks }
    collSeq: 0
  },
  /* 哔哩哔哩：搜索、收藏夹和分 P 共用列表容器。 */
  bil: {
    items: [], busy: false, err: '', seq: 0, view: 'idle',
    status: null, total: 0, pages: null, firstPages: new Map(),
    favs: { status: 'idle', err: '', items: [], seq: 0 },   // 收藏夹（文件夹）列表
    fav: { id: '', title: '', page: 0, hasMore: false, items: [], busy: false, err: '' }
  }
};

/* ------------------------------------------------------------------ 音源 */
/*
 * 网易云曲目的 path 是 `ne:<id>`、哔哩哔哩的是 `bil:<bvid>:<cid>`，与本地路径
 * 共用同一个唯一键空间：去重、封面缓存、排序后重定位、写盘全都沿用原有逻辑，
 * 不需要到处加 source 分支 —— 只有「取封面 / 取流」这两处必须按音源分流。
 */
const NET_PREFIX = 'ne:';
const isNet = k => !!k && k.source === 'netease';
const netIdOf = k => (isNet(k) ? Number(k.netId || String(k.path).slice(NET_PREFIX.length)) : 0);

const BIL_PREFIX = 'bil:';
const isBil = k => !!k && k.source === 'bilibili';
const bilBvidOf = k => (isBil(k) ? String(k.bilBvid || String(k.path).split(':')[1] || '') : '');
const bilCidOf = k => (isBil(k) ? Number(k.bilCid || String(k.path).split(':')[2] || 0) : 0);
const bilDefaultId = bvid => BIL_PREFIX + bvid + ':0';
const TRACK_SOURCES = new Map([[NET_PREFIX, 'netease'], [BIL_PREFIX, 'bilibili'], ['qq:', 'qqapp'], ['kg:', 'kugou'], ['nd:', 'navidrome'], ['wd:', 'webdav']]);
const sourceOf = id => TRACK_SOURCES.get(String(id || '').split(':', 1)[0] + ':') || 'local';
const isPrivateTrack = track => /^(nd|wd):/.test(track?.path || '');
const isOnlineTrack = track => sourceOf(track?.path) !== 'local';
const activeFallbackOf = track => track && S.activeFallback?.origId === favoriteId(track.path) ? S.activeFallback : null;
const playbackTrackOf = track => activeFallbackOf(track)?.track || track;

/* ------------------------------------------------------------------ 播放队列
 * 播放列表是唯一播放源：S.q 是 settings.playlist 的运行时投影，等长同序。
 * 曲库 S.tracks 只是素材库，负责提供曲目对象；顺序完全由列表决定。
 * S.i 是「队列下标」——所有取当前曲目的地方都走 curTrack()，别再写 S.tracks[S.i]。
 *
 * 队列行复用已有曲目对象，未入库的在线曲目由 qTrack 按需合成。
 */
function trackSearchKey(t) {
  if (!t) return '';
  if (typeof t._searchKey !== 'string') {
    t._searchKey = [t.title, t.artist, t.album].filter(Boolean).join(' ').toLowerCase();
  }
  return t._searchKey;
}

function rebuildLibIndex() {
  S.libIndex = new Map();
  S.libPosIndex = new Map();
  S.tracks.forEach((t, i) => {
    if (t && t.path) {
      S.libIndex.set(t.path, t);
      if (!S.libPosIndex.has(t.path)) S.libPosIndex.set(t.path, i);
      if ((!t.bilPage || t.bilPage === 1) && bilCidOf(t)) {
        const id = bilDefaultId(bilBvidOf(t));
        if (!S.bil.firstPages.has(id)) S.bil.firstPages.set(id, t.path);
      }
      trackSearchKey(t);
    }
  });
}

function libTrackPosition(t) {
  const i = S.libPosIndex.get(t.path);
  if (i !== undefined && S.tracks[i] === t) return i;
  return S.tracks.indexOf(t);
}

/* path → track。表里没有就回曲库线性找一次并补进表：
 * 曲库也可能被别的路径改动（导入、探针直接 push），不能假设表永远最新。 */
function resolveTrack(id) {
  let t = S.libIndex.get(id) || null;
  if (!t) {
    t = S.tracks.find(x => x && x.path === id) || null;
    if (t) S.libIndex.set(id, t);
  }
  return t;
}

/* 一批同步查询中，首次未命中才补齐曲库索引。直接追加的重复路径沿用
 * resolveTrack 的首项规则，下一批查询仍能发现后来补入的曲目。 */
function batchTrackLookup() {
  let checked = false;
  return id => {
    if (!checked && !S.libIndex.has(id)) {
      for (const t of S.tracks) {
        if (t && t.path && !S.libIndex.has(t.path)) S.libIndex.set(t.path, t);
      }
      checked = true;
    }
    return S.libIndex.get(id) || null;
  };
}

/** 加入曲库（去重），返回下标；不排序，保持用户点选/歌单的原始顺序 */
function addTrack(t) {
  if (!t || !t.path) return -1;
  const i = S.tracks.findIndex(x => x.path === t.path);
  if (i >= 0) return i;
  trackSearchKey(t);
  if (!t.libraryAddedAt) t.libraryAddedAt = Date.now();
  S.tracks.push(t);
  S.libIndex.set(t.path, t);        // 队列靠这张表解析曲目，新加的必须立刻可用
  S.libPosIndex.set(t.path, S.tracks.length - 1);
  return S.tracks.length - 1;
}

function indexQueue() {
  S.qIndex.clear();
  S.q.forEach(({ id }, i) => {
    if (!S.qIndex.has(id)) S.qIndex.set(id, i);
  });
}

const queueIndexOf = id => S.qIndex.get(id) ?? -1;

/* 队列重建。keep='id' 表示按 id 保住当前曲目（重排、插歌都走这条）；
 * 不传就只把下标夹回合法范围。历史栈一律清空——它的下标已经失效了。
 * 返回当前曲是否还在新队列里：调用方（尤其是「覆盖导入」）要据此决定播放头怎么摆。 */
function rebuildQueue(keep) {
  const cur = keep === 'id' ? curTrack() : null;
  const prior = S.q[S.i];
  const lookup = batchTrackLookup();
  S.q = plItems().map(item => ({ id: item.id, item, t: lookup(item.id) }));
  indexQueue();
  relocatePendingQueue();
  const exact = cur && prior?.item ? S.q.findIndex(entry => entry.item === prior.item) : -1;
  const at = exact >= 0 ? exact : cur ? queueIndexOf(cur.path) : -1;
  if (heldOutput && heldOutput.entry === prior) {
    if (exact >= 0) heldOutput.entry = S.q[exact];
    else heldOutput = null;
  }
  if (at >= 0) {
    S.i = at;
    S.q[at].t ||= cur;
  }
  /* 当前曲已经不在新列表里：游标必须清空。
   * 之前这里只是「不越界就保留旧下标」，于是导入之后游标会落在新列表的第 N 首上，
   * 顺序播放就从中间开始、前面的歌永远播不到。 */
  else if (cur) S.i = -1;
  else if (S.i >= S.q.length) S.i = S.q.length ? S.q.length - 1 : -1;
  S.hist.length = 0;
  resetShufPool(keep === 'id');           // 只是列表变了 → 保留本轮已播；整单换掉 → 开新一轮
  syncTaskbarState();
  return at >= 0;
}

/* 队列里可能有一首「曲库里没有、但确实是网易云曲目」的歌：导入歌单时并没有把整张单子
 * 塞进曲库（曲库是「我的收藏」，不是「当前歌单」），于是这些行的 id 在 S.tracks 里查不到。
 * 这类行不是坏行 —— neaudio 只认 ne:<id>，按 id 现造一个最小 Track 就能播。
 * 以前它们被当成坏行交给 skipDead 按列表顺序往后找，随机播放就会老跳回那两三首可播的邻居。 */
function synthNetTrack(item) {
  const id = String((item && item.id) || '');
  if (!id.startsWith(NET_PREFIX)) return null;
  const netId = Number(id.slice(NET_PREFIX.length));
  if (!netId) return null;
  return {
    path: id,                        // 队列/持久化都以 path 为键，合成曲目也用同一个 id
    source: 'netease',
    netId,
    albumId: item.albumId,
    title: item.title || '',
    artist: item.artist || '',
    album: item.album || '',
    duration: Number(item.duration) || 0,
    codec: '', bitrate: 0, lossless: false, coverUrl: item.coverUrl || ''
  };
}

/* 哔哩哔哩同理：点「加入播放列表」时只拿到 bvid（搜索结果里没有 cid），
 * 播放列表里这一行存的就是 bil:<bvid>:0。播放时 playAt 会把 cid 补进去并把
 * 曲目与列表项一起改成 bil:<bvid>:<cid>；但重启后（或没播过就关掉）列表里仍是 :0，
 * 这些行必须还能解析成可播曲目，否则会被当成坏行跳过。 */
function synthBilTrack(item) {
  const id = String((item && item.id) || '');
  if (!id.startsWith(BIL_PREFIX)) return null;
  const parts = id.slice(BIL_PREFIX.length).split(':');
  const bvid = parts[0] || '';
  const cid = Number(parts[1] || 0) || 0;
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) return null;
  return {
    path: id,
    source: 'bilibili',
    bilBvid: bvid,
    bilCid: cid,                     // 0 表示还没补，playAt 的预检会填
    title: item.title || '',
    artist: item.artist || '',
    album: item.album || '哔哩哔哩',
    duration: Number(item.duration) || 0,
    codec: 'aac', bitrate: 0, lossless: false,
    coverUrl: item.coverUrl || ''
  };
}

/* 上游音源（酷狗 kg:<hash> / QQ 音乐 qq:<mid>）的曲目不进本地曲库，
 * 但它们照样能播：用队列里的元数据现造一条可播行，别再判成「不在曲库里」。 */
function synthUpTrack(item) {
  if (!item) return null;
  const id = String(item.id || '');
  if (/^(nd|wd):/.test(id)) return { ...item, path: id, source: sourceOf(id) };
  if (!/^(kg:[0-9A-Fa-f]{32}|qq:[0-9A-Za-z]{8,24})$/.test(id)) return null;
  return {
    path: id,
    title: item.title || item.name || '未知曲目',
    artist: item.artist || '',
    album: item.album || '',
    duration: Number(item.duration || 0) || 0,
    codec: id.startsWith('kg:') ? 'MP3' : 'AAC',
    albumId: item.albumId,
    albumMid: item.albumMid ? String(item.albumMid) : '',
    coverUrl: item.coverUrl || ''
  };
}

function qTrack(qi, lookup = resolveTrack) {
  const row = S.q[qi];
  if (!row) return null;
  if (!row.t) {
    row.t = lookup(row.id) || synthNetTrack(row.item) || synthBilTrack(row.item) || synthUpTrack(row.item);
  }
  // 曲库索引可能早于队列缓存，恢复同一首歌时补齐缺失的封面信息。
  if (row.t && row.item) {
    if (!row.t.coverUrl && row.item.coverUrl) row.t.coverUrl = row.item.coverUrl;
    if (!row.t.albumMid && row.item.albumMid) row.t.albumMid = row.item.albumMid;
  }
  return row.t;
}

/* 兜底查专辑 mid：只在队列/曲库条目里找不到时才用，失败一律当没有 */
function albumMidOf(k, provider) {
  try {
    if (k && k.albumMid) return String(k.albumMid);
    const id = String((k && k.path) || '');
    if (!id) return '';
    const pools = [];
    if (typeof S !== 'undefined') {
      if (S.up && S.up[provider] && Array.isArray(S.up[provider].tracks)) pools.push(S.up[provider].tracks);
      if (Array.isArray(S.tracks)) pools.push(S.tracks);
    }
    for (const list of pools) {
      for (const t of list) {
        if (!t || !t.albumMid) continue;
        const tid = String(t.id || '');
        if (tid === id || ('qq:' + tid) === id || ('kg:' + tid) === id) return String(t.albumMid);
      }
    }
  } catch { /* 兜底查询，失败当没有 */ }
  return '';
}

const curTrack = () => (S.i >= 0 ? qTrack(S.i) : null);
const curItem = () => (S.i >= 0 && S.q[S.i] ? S.q[S.i].item : null);

/* 随机池：只装「还没播过」的 id。用 id 而不是下标，
 * 这样重排/删除/失效之后池也不会指错歌。
 * soft=true：列表只是增删/重排，本轮已播的记录要留着 —— 否则 rebuildQueue 一调用，
 * 播过的歌就会重新进池，用户就会听到「随机又切回刚才那首」。 */
function resetShufPool(soft, base = S.i) {
  if (!soft || !S.shufDone) S.shufDone = new Set();
  S.shufPool = buildShufflePool(S.qIndex.keys(), S.shufDone, S.q[base]?.id);
}

function shufNext(base = S.i) {
  S.shufPool.delete(S.q[base]?.id);
  if (!S.shufPool.size) {                 // 一轮播完 → 开新一轮（清空已播记录再洗）
    S.shufFail = new Map();               // 新一轮给坏歌一次机会
    resetShufPool(false, base);
  }
  if (!S.shufPool.size) return -1;        // 只有一首且就是当前曲
  const lookup = batchTrackLookup();
  while (S.shufPool.size) {
    const pick = pickShuffleId(S.shufPool, S.shufFail, id => {
      const qi = queueIndexOf(id);
      return qi >= 0 && !!qTrack(qi, lookup);
    });
    S.shufPool.delete(pick);
    const qi = queueIndexOf(pick);
    if (qi < 0) continue;
    S.shufDone.add(pick);
    if (base >= 0 && base < S.q.length) {
      S.hist.push(base);
      if (S.hist.length > 500) S.hist.shift();
    }
    return qi;
  }
  return -1;
}

/* 随机模式下「放不出来」记账：同一首连失两次就暂时踢出本轮候选。 */
function markShufFail(path) {
  if (!path) return;
  const n = (S.shufFail.get(path) || 0) + 1;
  S.shufFail.set(path, n);
}

function shufBack(base = S.i) {
  while (S.hist.length) {
    const at = findShuffleHistoryPosition(S.hist, S.q.length);
    const qi = at >= 0 ? S.hist[at] : -1;
    S.hist.length = Math.max(0, at);
    if (qi !== base) return qi;
  }
  return -1;
}

/* 无封面 / 取色失败时的中性色（方案 3.1：低饱和或黑白封面降级为中性灰，不引入第二种彩色） */
const NEUTRAL = '#5b5b66';

/* ------------------------------------------------------------------ 工具 */
const fmt = t => {
  t = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
};

/* 账号切换/登录/退出：主进程推来的 revision 一变就作废该平台的相关缓存。
 * 这里只做「失效」，真正重新拉取由各平台自己的 ensureXxx() 在需要时触发，
 * 避免切号瞬间同时打十几个请求。 */
window.__accToast = (m) => toast(m);
window.__accOnAccountChange = (provider, revision) => {
  try {
    thumbUrl.clear();
    if (window.api && window.api.accInvalidate) window.api.accInvalidate(provider);
    S.accRev = S.accRev || {};
    S.accRev[provider] = revision;
    if (window.api?.idnGet) void idnLoad(false);
    if (provider === 'bil' || provider === 'bilibili') bilFavsReset();
  } catch (e) { /* 缓存清理失败不影响主流程 */ }
};

function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.classList.remove('act');
  scanToastActive = false;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  if (ms > 0) toast._t = setTimeout(() => el.classList.remove('show'), ms);
}
