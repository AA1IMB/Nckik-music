'use strict';

const {
  parseYRC, buildLyrics, findActiveLyricIndex, findActiveLyricChar, findLyricGap, computeGapProgress
} = window.NckikCore.lyrics;
const { computeRgGain } = window.NckikCore.replaygain;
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

const audio = new Audio();
audio.preload = 'auto';
audio.crossOrigin = 'anonymous';

/* 统一播放后端读写（HTML5 <audio> 与 WASAPI 独占子进程共用） */
const isLocalFile = k => typeof k?.path === 'string' && !!k.path
  && !isNet(k) && !isBil(k) && !/^(ne|bil|kg|qq):/i.test(k.path);
const localPathKey = path => window.api?.isWindows ? path.replace(/\//g, '\\').toLowerCase() : path;
const isExclEligible = k => !!k && (isLocalFile(k) || isNet(k) || isBil(k) || /^(kg|qq):/.test(String(k.path || '')));
const shouldUseExclusive = k => !!(S.settings && S.settings.usbExclusive && isExclEligible(k) && window.api && window.api.exclLoad);
const pbTime = () => (S.excl && S.excl.active ? (Number(S.excl.pos) || 0) : (audio.currentTime || 0));
const pbDuration = () => (S.excl && S.excl.active
  ? (Number(S.excl.dur) || 0)
  : (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0));
const pbPaused = () => (S.excl && S.excl.active ? !S.excl.playing : audio.paused || audio.ended);
let exclusiveLoads = 0;

window.__rgCalc = computeRgGain;

function playbackRg(track, isExclusive) {
  return computeRgGain(playbackTrackOf(track), S.settings, {
    isExclusive, vol: S.settings.volume, muted: !!S.settings.muted
  });
}

function sharedPlaybackVolume(track = curTrack()) {
  return clamp(S.settings.volume * playbackRg(track, false).gain, 0, 1);
}

function applyPlaybackGain() {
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
  window.api.exclVolume(S.settings.volume, !!S.settings.muted, rgGain, next).then(result => {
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

function pbSeek(sec) {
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
      window.api.exclSeek(target).then(r => {
        if (r && r.ok && Number.isFinite(Number(r.pos))) {
          S.excl.pos = Number(r.pos);
          if (playback?.seek === seek) playback.position = S.excl.pos;
          syncClock();
          renderFrameOnce();
        }
      }).catch(() => {}).finally(() => {
        if (playback?.seek === seek) playback.seek = null;
      });
    }
    return;
  }
  setHistoryPosition(false, null);
  try { audio.currentTime = target; } catch {}
}

function deactivateExclusive(stopNative = true) {
  if (!S.excl) return;
  const was = S.excl.active;
  S.excl.active = false;
  S.excl.playing = false;
  S.excl.pos = 0;
  S.excl.dur = 0;
  S.excl.info = null;
  S.excl.queuedKey = '';
  S.excl.queuedIndex = -1;
  S.excl.queuedCompatible = false;
  if (was) window.P2?.syncBgLoop();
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
const TRACK_SOURCES = new Map([[NET_PREFIX, 'netease'], [BIL_PREFIX, 'bilibili'], ['qq:', 'qqapp'], ['kg:', 'kugou']]);
const sourceOf = id => TRACK_SOURCES.get(String(id || '').split(':', 1)[0] + ':') || 'local';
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
  const lookup = batchTrackLookup();
  S.q = plItems().map(item => ({ id: item.id, item, t: lookup(item.id) }));
  indexQueue();
  const at = cur ? queueIndexOf(cur.path) : -1;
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
  if (!/^(kg:[0-9A-Fa-f]{32}|qq:[0-9A-Za-z]{8,24})$/.test(id)) return null;
  return {
    path: id,
    title: item.title || item.name || '未知曲目',
    artist: item.artist || '',
    album: item.album || '',
    duration: Number(item.duration || 0) || 0,
    codec: id.startsWith('kg:') ? 'MP3' : 'AAC',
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
function resetShufPool(soft) {
  if (!soft || !S.shufDone) S.shufDone = new Set();
  S.shufPool = buildShufflePool(S.qIndex.keys(), S.shufDone, curTrack()?.path);
}

function shufNext() {
  if (!S.shufPool.size) {                 // 一轮播完 → 开新一轮（清空已播记录再洗）
    S.shufFail = new Map();               // 新一轮给坏歌一次机会
    resetShufPool(false);
  }
  if (!S.shufPool.size) return -1;        // 只有一首且就是当前曲
  const lookup = batchTrackLookup();
  const pick = pickShuffleId(S.shufPool, S.shufFail, id => {
    const qi = queueIndexOf(id);
    return qi >= 0 && !!qTrack(qi, lookup);
  });
  S.shufPool.delete(pick);
  S.shufDone.add(pick);
  const qi = queueIndexOf(pick);
  if (qi < 0) return -1;
  if (S.i >= 0) { S.hist.push(S.i); if (S.hist.length > 500) S.hist.shift(); }
  return qi;
}

/* 随机模式下「放不出来」记账：同一首连失两次就暂时踢出本轮候选。 */
function markShufFail(path) {
  if (!path) return;
  const n = (S.shufFail.get(path) || 0) + 1;
  S.shufFail.set(path, n);
}

function shufBack() {
  const at = findShuffleHistoryPosition(S.hist, S.q.length);
  const qi = at >= 0 ? S.hist[at] : -1;
  S.hist.length = Math.max(0, at);
  return qi;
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

/* ------------------------------------------------------------------ 主题 */
function applyAccentTokens(tokens) {
  const body = document.body.style;
  S.accent = tokens.accent;
  S.accentInk = tokens.acInk;
  body.setProperty('--ac', tokens.accent);
  body.setProperty('--acDeep', tokens.acDeep);
  body.setProperty('--acRgb', tokens.acRgb);
  body.setProperty('--acInk', tokens.acInk);
  $('#acTxt').textContent = tokens.accent.toUpperCase();
}

let themeBgPath, themeBgRevision = 0;
function applyThemeBackground(filePath) {
  if (filePath === themeBgPath) return;
  themeBgPath = filePath;
  const revision = ++themeBgRevision;
  const photo = $('#bgPhotoLayer');
  photo.hidden = true;
  photo.onerror = null;
  photo.removeAttribute('src');
  if (!filePath) return;
  window.api.readThemeBg(filePath).catch(() => ({ ok: false })).then(result => {
    if (revision !== themeBgRevision) return;
    if (!result?.ok) { $('#themeStatus').textContent = '图片无法读取，请选择 8 MB 以内的本机图片'; return; }
    photo.onerror = () => {
      if (revision !== themeBgRevision) return;
      photo.hidden = true;
      $('#themeStatus').textContent = '图片无法显示，请重新选择';
    };
    photo.src = result.dataUrl;
    photo.hidden = false;
  });
}

const themeFont = { filePath: '', revision: 0, face: null, name: '', readout: '未导入字体' };
const importedFontFamily = 'NckikImportedFont';

async function loadThemeFont(filePath) {
  const result = await window.api.readThemeFont(filePath);
  if (!result?.ok) throw new Error('无法读取字体，请选择 32 MB 以内的本机字体');
  try {
    const face = new FontFace(importedFontFamily, result.bytes);
    return { face: await face.load(), name: result.name };
  } catch {
    throw new Error('字体损坏或格式不受支持，请重新选择');
  }
}

function setThemeFont(filePath, imported = null) {
  if (themeFont.face) document.fonts.delete(themeFont.face);
  if (imported) document.fonts.add(imported.face);
  themeFont.filePath = filePath;
  themeFont.face = imported?.face ?? null;
  themeFont.name = imported?.name ?? '';
  themeFont.readout = imported?.name ?? (filePath ? '正在加载字体…' : '未导入字体');
}

function resetThemeFont() {
  themeFont.revision++;
  setThemeFont('');
}

function syncThemeFont(filePath) {
  if (filePath === themeFont.filePath) return;
  const revision = ++themeFont.revision;
  setThemeFont(filePath);
  if (!filePath) return;
  loadThemeFont(filePath).then(imported => {
    if (revision !== themeFont.revision) return;
    setThemeFont(filePath, imported);
    applyThemeTypography(S.settings.customTheme);
  }, () => {
    if (revision !== themeFont.revision) return;
    themeFont.readout = '无法加载字体，已使用系统默认';
    applyThemeTypography(S.settings.customTheme);
  });
}

function applyThemeTypography({ fontFile, fontFamily, fontScale }) {
  const root = document.documentElement.style;
  const body = document.body.style;
  const family = fontFile ? (themeFont.face ? importedFontFamily : '') : fontFamily;
  const typography = ['system-ui', 'sans-serif', 'serif', 'monospace'].includes(family)
    ? family : family ? '"' + family + '", var(--font-sys)' : 'var(--font-sys)';
  const changed = root.getPropertyValue('--font-scale') !== String(fontScale)
    || body.getPropertyValue('--font-ui') !== typography;
  root.setProperty('--font-scale', fontScale);
  body.setProperty('--font-ui', typography);
  $('#aboutFont').textContent = themeFont.face
    ? '已导入（' + themeFont.name + '）' : family || '系统默认（Microsoft YaHei UI）';
  const readout = $('#themeFontName');
  if (readout.textContent !== themeFont.readout) readout.textContent = themeFont.readout;
  if (changed && S.lyIdx >= 0) centerAfterGrow(S.lyIdx);
}

function applyTheme() {
  const st = S.settings;
  const now = new Date();
  const { rise, set } = sunTimes(st.lat, st.lon, now);
  const mode = st.theme === 'auto' ? resolveAutoThemeMode(st.lat, st.lon, now) : st.theme;
  const tokens = resolveThemeTokens(st.customTheme, { resolvedMode: mode, coverAccent: S.coverAccent });
  const body = document.body;
  const tone = contrast(tokens.fg, '#000000') > contrast(tokens.fg, '#ffffff') ? 'dark' : 'light';
  body.dataset.theme = mode;
  body.dataset.tone = tone;
  for (const [key, value] of Object.entries({
    '--base': tokens.base, '--panel': tokens.panel, '--fg': tokens.fg, '--r': tokens.radius + 'px',
    '--acA1': (tone === 'dark' ? .34 : .26) * tokens.glowStrength,
    '--acA2': (tone === 'dark' ? .18 : .14) * tokens.glowStrength,
    '--bg-blur': tokens.bgBlur + 'px', '--bg-opacity': tokens.bgOpacity, '--rhy-bar-scale': tokens.rhythm.barScale
  })) body.style.setProperty(key, value);
  syncThemeFont(tokens.fontFile);
  applyThemeTypography(tokens);
  applyAccentTokens(tokens);
  applyThemeBackground(tokens.bgImage);
  syncThemeMotion(true);
  syncThemeControls(tokens);
  $$('#segTheme b').forEach(b => b.classList.toggle('on', b.dataset.t === st.theme));
  $('#sunTxt').textContent = rise === null || set === null
    ? '极昼 / 极夜'
    : formatSunHour(rise) + ' · ' + formatSunHour(set);
}

const themeSegments = { segThemePreset: 'preset', segAccentMode: 'accentMode', segRhythmBarsMode: 'barsMode' };
const themeColors = { inpThemeBase: 'customBase', inpThemePanel: 'customPanel', inpThemeAccent: 'accentColor' };
const themeRanges = {
  rngGlowStrength: ['glowStrength', 100, '%'], rngThemeRadius: ['radius', 1, ' px'],
  rngLyricBlur: ['lyricBlur', 100, '%'], rngFontScale: ['fontScale', 100, '%'],
  rngBgBlur: ['bgBlur', 1, ' px'], rngBgOpacity: ['bgOpacity', 100, '%'],
  rngRhythmIntensity: ['intensity', 1, ''], rngRhythmSmooth: ['smoothing', 1, ''],
  rngRhythmSize: ['barScale', 100, '%'], rngRhythmOpacity: ['barOpacity', 100, '%']
};
const isRhythmField = key => ['enabled', 'effects', 'barsMode', 'barScale', 'barOpacity', 'intensity', 'smoothing'].includes(key);

function syncThemeButton(button, active, attribute) {
  button.classList.toggle('on', active);
  button.setAttribute(attribute, String(active));
}

function syncThemeControls(tokens) {
  const theme = S.settings.customTheme;
  for (const [id, key] of Object.entries(themeSegments)) {
    const value = (isRhythmField(key) ? theme.rhythm : theme)[key];
    for (const button of $$('#' + id + ' button')) {
      syncThemeButton(button, button.dataset.value === value, 'aria-pressed');
    }
  }
  $('#themeCustomColors').hidden = theme.preset !== 'custom';
  $('#themeFixedColor').hidden = theme.accentMode !== 'fixed';
  $('#inpThemeBase').value = theme.customBase || tokens.base;
  $('#inpThemePanel').value = theme.customPanel || THEME_PRESETS.default[tokens.mode].panel;
  $('#inpThemeAccent').value = theme.accentColor;
  const fontSelect = $('#selThemeFont');
  fontSelect.options[0].hidden = !theme.fontFile;
  fontSelect.value = theme.fontFile ? 'imported' : theme.fontFamily;
  $('#btnThemeFontClear').disabled = !theme.fontFile;
  $('#btnThemeBgClear').disabled = !theme.bgImage;
  syncThemeButton($('#swRhythm'), theme.rhythm.enabled, 'aria-checked');
  syncThemeButton($('#swCover3d'), theme.cover3d, 'aria-checked');
  for (const button of $$('#segRhythmStyle button')) {
    syncThemeButton(button, theme.rhythm.effects[button.dataset.effect], 'aria-pressed');
  }
  for (const [id, [key, scale, suffix]] of Object.entries(themeRanges)) {
    const input = $('#' + id);
    const value = (isRhythmField(key) ? theme.rhythm : theme)[key];
    const exact = String(Number((value * scale).toFixed(2)));
    input.value = exact;
    const label = (key === 'barScale' || key === 'barOpacity' ? exact : input.value) + suffix;
    input.nextElementSibling.value = label;
    if (suffix) input.setAttribute('aria-valuetext', label);
  }
}

function bindThemeSettings() {
  const fontSelect = $('#selThemeFont');
  const importedOption = new Option('已导入字体', 'imported');
  importedOption.disabled = true;
  fontSelect.add(importedOption);
  for (const font of FONT_FAMILIES) fontSelect.add(new Option(font || '系统默认', font));
  const status = $('#themeStatus');
  function commit(value) {
    S.settings.customTheme = normalizeCustomTheme(value);
    applyTheme();
    saveSettings();
  }
  function change(key, value) {
    const theme = S.settings.customTheme;
    commit(isRhythmField(key) ? { ...theme, rhythm: { ...theme.rhythm, [key]: value } } : { ...theme, [key]: value });
  }
  for (const [id, key] of Object.entries(themeSegments)) {
    for (const button of $$('#' + id + ' button')) button.onclick = () => change(key, button.dataset.value);
  }
  for (const [id, key] of Object.entries(themeColors)) {
    $('#' + id).oninput = event => change(key, event.target.value);
  }
  for (const [id, [key, scale]] of Object.entries(themeRanges)) {
    $('#' + id).oninput = event => change(key, event.target.valueAsNumber / scale);
  }
  fontSelect.onchange = () => {
    resetThemeFont();
    commit({ ...S.settings.customTheme, fontFamily: fontSelect.value, fontFile: '' });
  };
  $('#swRhythm').onclick = () => change('enabled', !S.settings.customTheme.rhythm.enabled);
  $('#swCover3d').onclick = () => change('cover3d', !S.settings.customTheme.cover3d);
  for (const button of $$('#segRhythmStyle button')) {
    button.onclick = () => {
      const effects = S.settings.customTheme.rhythm.effects;
      const effect = button.dataset.effect;
      change('effects', { ...effects, [effect]: !effects[effect] });
    };
  }

  const actions = $$('.theme-actions button');
  function run(action) {
    return async () => {
      for (const button of actions) button.disabled = true;
      status.textContent = '';
      try { await action(); }
      catch (error) { status.textContent = error.message || '主题操作失败'; }
      finally {
        for (const button of actions) button.disabled = false;
        $('#btnThemeBgClear').disabled = !S.settings.customTheme.bgImage;
        $('#btnThemeFontClear').disabled = !S.settings.customTheme.fontFile;
      }
    };
  }
  $('#btnThemeFontPick').onclick = run(async () => {
    const revision = themeFont.revision;
    let picked, imported;
    try {
      picked = await window.api.pickThemeFont();
      if (revision !== themeFont.revision) return;
      if (picked.error) throw new Error(picked.error);
      if (!picked.ok) return;
      imported = await loadThemeFont(picked.filePath);
    } catch (error) {
      if (revision !== themeFont.revision) return;
      // 在字体有效之前保留当前外观，错误紧邻导入控件展示。
      themeFont.readout = [error.message, themeFont.name].filter(Boolean).join(' · ');
      applyThemeTypography(S.settings.customTheme);
      return;
    }
    if (revision !== themeFont.revision) return;
    themeFont.revision++;
    setThemeFont(picked.filePath, imported);
    change('fontFile', picked.filePath);
  });
  $('#btnThemeFontClear').onclick = run(() => change('fontFile', ''));
  $('#btnThemeBgPick').onclick = run(async () => {
    const filePath = await window.api.pickThemeBg();
    if (filePath) {
      themeBgPath = undefined;
      change('bgImage', filePath);
    }
  });
  $('#btnThemeBgClear').onclick = run(() => change('bgImage', ''));
  $('#btnThemeExport').onclick = run(async () => {
    const result = await window.api.exportTheme({ customTheme: S.settings.customTheme });
    if (!result.canceled) status.textContent = result.ok ? '主题已导出' : result.error;
  });
  $('#btnThemeImport').onclick = run(async () => {
    const result = await window.api.importTheme();
    if (result.canceled) return;
    if (result.ok) {
      resetThemeFont();
      commit(result.theme);
    }
    status.textContent = result.ok ? '主题已导入' : result.error;
  });
  $('#btnThemeReset').onclick = run(() => {
    resetThemeFont();
    commit(undefined);
    status.textContent = '已恢复默认外观';
  });
}

function syncThemeMotion(resizeBars = false) {
  document.body.style.setProperty('--lyr-blur-mul', S.settings.lowMotion ? 0 : S.settings.customTheme.lyricBlur);
  if (!coverTiltEnabled()) resetCoverTilt();
  syncRhythm(resizeBars);
}

function commitGeo() {
  const el = $('#inGeo');
  const m = /(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)/.exec(el.value || '');
  if (!m) {
    el.value = `${S.settings.lat}, ${S.settings.lon}`;
    toast('坐标格式：纬度, 经度');
    return;
  }
  S.settings.lat = clamp(parseFloat(m[1]), -89.9, 89.9);
  S.settings.lon = clamp(parseFloat(m[2]), -180, 180);
  el.value = `${S.settings.lat}, ${S.settings.lon}`;
  applyTheme();
  saveSettings();
  toast('已按新坐标计算日出日落');
}

/* ------------------------------------------------------------------ 取色 */
/**
 * Palette：从「真实封面」取唯一主色。
 *
 * 数据源可能是本地内嵌图、同目录 cover.jpg，或网易云返回的封面（已在主进程转成
 * data URL）。三条来源最终都落成同一个 src，所以取色只有这一份实现。
 *
 * 返回 null 表示「没取到」（解码失败 / 图是坏的），由调用方降级为中性色；
 * 返回中性灰表示「取到了但封面是黑白的」—— 两者原因不同，日志与文案要能分开。
 */
async function accentFrom(src) {
  if (!src) return null;
  let img;
  try {
    img = new Image();
    img.src = src;
    await img.decode();
  } catch { return null; }

  try {
    const c = document.createElement('canvas');
    c.width = c.height = 28;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, 28, 28);
    return extractAccentFromRgba(x.getImageData(0, 0, 28, 28).data);
  } catch { return null; }   // canvas 被污染 / 显存不足
}

let acTween = 0;
function applyAccentVars(hex) {
  S.coverAccent = hex;
  if (S.settings.customTheme.accentMode === 'cover') {
    applyAccentTokens(resolveThemeTokens(S.settings.customTheme, {
      resolvedMode: document.body.dataset.theme, coverAccent: hex
    }));
  }
}
/* 主色做一次短补间：渐变 background 无法被 CSS transition 平滑插值，
 * 直接换变量会"跳一下"，所以在 JS 里插值 --ac。 */
function setAccent(hex, animate = true) {
  cancelAnimationFrame(acTween);
  const from = S.coverAccent;
  if (!animate || from === hex || S.settings.lowMotion || S.settings.customTheme.accentMode !== 'cover') {
    applyAccentVars(hex);
    return;
  }
  const t0 = performance.now(), dur = 380;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur);
    applyAccentVars(mix(from, hex, 1 - Math.pow(1 - k, 3)));
    if (k < 1) acTween = requestAnimationFrame(step);
  };
  acTween = requestAnimationFrame(step);
}

/* ------------------------------------------------------------------ 音乐律动 */
const rhythm = {
  backend: '', frame: 0, lastFrame: 0, lastPacket: 0, targetBass: 0, bass: 0,
  targetLevel: 0, glowBaseline: null, glow: 0, samples: null,
  target: new Float32Array(16), bands: new Float32Array(16),
  context: null, contextPlaying: null, source: null, analyser: null, frequency: null, analysing: false,
  pen: null
};

function activeRhythmBackend() {
  const settings = S.settings?.customTheme?.rhythm;
  if (!settings?.enabled || !(settings.effects.ambient || settings.effects.bars || settings.effects.ring)
      || S.settings.lowMotion || window.P2?.state.mini
      || isPlayerWindowBackground() || !S.playing || pbPaused()) return '';
  return S.excl.active ? 'exclusive' : 'shared';
}

function setSharedAnalysis(enabled) {
  if (enabled && !rhythm.source) {
    if (!window.AudioContext) return;
    try {
      rhythm.context = new AudioContext({ sinkId: audio.sinkId || '' });
      rhythm.analyser = rhythm.context.createAnalyser();
      rhythm.analyser.fftSize = 256;
      rhythm.analyser.smoothingTimeConstant = 0;
      rhythm.analyser.minDecibels = -90;
      rhythm.analyser.maxDecibels = -20;
      rhythm.frequency = new Uint8Array(rhythm.analyser.frequencyBinCount);
      rhythm.source = rhythm.context.createMediaElementSource(audio);
      // 保留媒体元素的直出链路，休眠只断开并行的分析器。
      rhythm.source.connect(rhythm.context.destination);
    } catch {
      if (!rhythm.source) {
        rhythm.context?.close().catch(() => {});
        rhythm.context = null;
      }
      return;
    }
  }
  if (rhythm.source && enabled !== rhythm.analysing) {
    if (enabled) rhythm.source.connect(rhythm.analyser);
    else rhythm.source.disconnect(rhythm.analyser);
    rhythm.analysing = enabled;
  }
}

function syncSharedAudioContext() {
  if (!rhythm.source) return;
  const playing = !S.excl.active && !audio.paused && !audio.ended;
  if (rhythm.contextPlaying === playing) return;
  rhythm.contextPlaying = playing;
  const result = playing ? rhythm.context.resume() : rhythm.context.suspend();
  result.catch(() => { if (rhythm.contextPlaying === playing) rhythm.contextPlaying = null; });
}

function clearRhythmCanvas() {
  if (!rhythm.pen) return;
  const { canvas } = rhythm.pen;
  rhythm.pen.clearRect(0, 0, canvas.width, canvas.height);
}

function resetRhythmGlow() {
  rhythm.targetLevel = rhythm.glow = 0;
  rhythm.glowBaseline = null;
  document.body.style.setProperty('--rhy-glow', '0');
}

function stopRhythm() {
  if (!rhythm.backend) return;
  const wasExclusive = rhythm.backend === 'exclusive';
  rhythm.backend = '';
  cancelAnimationFrame(rhythm.frame);
  rhythm.frame = rhythm.lastFrame = rhythm.lastPacket = 0;
  rhythm.bass = rhythm.targetBass = 0;
  rhythm.bands.fill(0);
  rhythm.target.fill(0);
  document.body.classList.remove('rhy-ambient', 'rhy-bars', 'rhy-ring', 'rhy-bars-backdrop');
  resetRhythmGlow();
  document.body.style.setProperty('--rhy-bass', '0');
  clearRhythmCanvas();
  setSharedAnalysis(false);
  if (wasExclusive) window.api.exclTelemetry(false).catch(() => {});
}

function sizeRhythmCanvas() {
  if (!document.body.classList.contains('rhy-bars')) return;
  const canvas = $('#rhyCanvas');
  const { width, height } = canvas.getBoundingClientRect();
  const pixelsWide = Math.round(width * devicePixelRatio), pixelsHigh = Math.round(height * devicePixelRatio);
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
  rhythm.pen ||= canvas.getContext('2d');
  paintRhythmBars(S.settings.customTheme.rhythm);
}

function syncRhythm(resizeBars = false) {
  const backend = activeRhythmBackend();
  if (backend !== rhythm.backend) {
    stopRhythm();
    rhythm.backend = backend;
    if (backend === 'exclusive') window.api.exclTelemetry(true).catch(() => {});
    else if (backend === 'shared') setSharedAnalysis(true);
  }
  syncSharedAudioContext();
  const { effects, barsMode } = S.settings.customTheme.rhythm;
  const body = document.body;
  const barsWereVisible = body.classList.contains('rhy-bars');
  const wasBackdrop = body.classList.contains('rhy-bars-backdrop');
  const ambient = body.classList.toggle('rhy-ambient', Boolean(backend && effects.ambient));
  const bars = body.classList.toggle('rhy-bars', Boolean(backend && effects.bars));
  const ring = body.classList.toggle('rhy-ring', Boolean(backend && effects.ring));
  const backdrop = body.classList.toggle('rhy-bars-backdrop', bars && barsMode === 'backdrop');
  if (!ambient) resetRhythmGlow();
  if (!ring) body.style.setProperty('--rhy-bass', '0');
  if (bars && (resizeBars || !barsWereVisible || backdrop !== wasBackdrop)) sizeRhythmCanvas();
  if (!bars && barsWereVisible) clearRhythmCanvas();
  if (backend && !rhythm.frame) rhythm.frame = requestAnimationFrame(drawRhythm);
}

function readRhythmPacket(event) {
  if (rhythm.backend !== 'exclusive' || activeRhythmBackend() !== 'exclusive'
      || !Array.isArray(event.bands) || event.bands.length !== 16) return;
  const unit = value => Number.isFinite(value) ? clamp(value, 0, 1) : 0;
  rhythm.targetBass = unit(event.bass);
  if (S.settings.customTheme.rhythm.effects.ambient) rhythm.targetLevel = unit(event.level);
  for (let i = 0; i < 16; i++) rhythm.target[i] = unit(event.bands[i]);
  rhythm.lastPacket = performance.now();
}

function readSharedRhythm(ambient) {
  if (!rhythm.analysing || rhythm.context.state !== 'running') return;
  const { analyser, frequency, target } = rhythm;
  analyser.getByteFrequencyData(frequency);
  rhythm.targetBass = Math.max(frequency[1], frequency[2]) / 255;
  if (ambient) {
    const samples = rhythm.samples ||= new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    rhythm.targetLevel = Math.min(1, Math.sqrt(power / samples.length));
  }
  for (let band = 0; band < 16; band++) {
    let peak = 0;
    for (let bin = Math.max(1, band * 8); bin < (band + 1) * 8; bin++) peak = Math.max(peak, frequency[bin]);
    target[band] = peak / 255;
  }
}

function smoothRhythmBand(bands, index) {
  const last = bands.length - 1;
  return bands[Math.max(0, index - 1)] * .1 + bands[index] * .8 + bands[Math.min(last, index + 1)] * .1;
}

function paintRhythmBars(settings) {
  const pen = rhythm.pen;
  if (!pen) return;
  const { width, height } = pen.canvas;
  const backdrop = settings.barsMode === 'backdrop';
  const { bands } = rhythm;
  const count = backdrop ? clamp(Math.round(width / devicePixelRatio / 28), 32, 48) : bands.length;
  const pitch = width / count;
  const barWidth = backdrop ? Math.min(pitch * .42, 8 * devicePixelRatio) : Math.min(pitch * .24, height * .16);
  if (!barWidth) return;
  const minHeight = Math.max(1, height * .04);
  const radius = barWidth * .5;
  const ink = S.accentInk || S.accent;
  pen.clearRect(0, 0, width, height);
  pen.fillStyle = ink;
  pen.globalAlpha = settings.barOpacity;
  pen.beginPath();
  for (let i = 0; i < count; i++) {
    let energy = bands[i];
    if (backdrop) {
      const band = i * (bands.length - 1) / (count - 1);
      const left = Math.floor(band), right = Math.min(left + 1, bands.length - 1);
      const mix = band - left;
      energy = smoothRhythmBand(bands, left) * (1 - mix) + smoothRhythmBand(bands, right) * mix;
    }
    const h = energy * height;
    if (h < height * .016) continue;
    const barHeight = Math.max(h, minHeight);
    const top = height - barHeight;
    if (backdrop) {
      const gradient = pen.createLinearGradient(0, height, 0, top);
      gradient.addColorStop(0, ink + '20');
      gradient.addColorStop(1, ink);
      pen.fillStyle = gradient;
      pen.beginPath();
    }
    pen.roundRect((i + .5) * pitch - radius, top, barWidth, barHeight, Math.min(radius, barHeight / 2));
    if (backdrop) pen.fill();
  }
  if (!backdrop) pen.fill();
}

function drawRhythm(now) {
  rhythm.frame = 0;
  if (activeRhythmBackend() !== rhythm.backend) { syncRhythm(); return; }
  if (!rhythm.backend) return;
  const settings = S.settings.customTheme.rhythm;
  const { effects } = settings;
  if (rhythm.backend === 'shared') readSharedRhythm(effects.ambient);
  else if (now - rhythm.lastPacket > 150) {
    rhythm.targetBass = rhythm.targetLevel = 0;
    rhythm.target.fill(0);
  }
  const intensity = clamp(settings.intensity, .2, 1.5);
  const smoothing = clamp(settings.smoothing, .4, .92);
  const frameSpan = rhythm.lastFrame ? (now - rhythm.lastFrame) / 16.7 : 1;
  rhythm.lastFrame = now;
  const keep = Math.pow(smoothing, frameSpan);
  rhythm.bass = rhythm.bass * keep + clamp(rhythm.targetBass * intensity, 0, 1) * (1 - keep);
  for (let i = 0; i < 16; i++) {
    rhythm.bands[i] = rhythm.bands[i] * keep + clamp(rhythm.target[i] * intensity, 0, 1) * (1 - keep);
  }
  if (effects.ring) document.body.style.setProperty('--rhy-bass', rhythm.bass.toFixed(3));
  if (effects.ambient) {
    // 响度在低频测量饱和时仍能保留起伏，慢速基线拉开重拍与句间的落差。
    const energy = rhythm.targetBass * .55 + Math.sqrt(rhythm.targetLevel) * .45;
    const baseline = rhythm.glowBaseline ?? energy;
    rhythm.glowBaseline = energy + (baseline - energy) * Math.pow(.98, frameSpan);
    const target = clamp((Math.pow(energy, 1.25) * .52 + (energy - baseline) * 2.4) * intensity, 0, 1);
    // 起拍快速展开，回落按平滑阻尼收拢。按帧间隔计算，保持不同刷新率下的节奏。
    const glowKeep = Math.pow(target > rhythm.glow ? .35 : .74 + smoothing * .21, frameSpan);
    rhythm.glow = target + (rhythm.glow - target) * glowKeep;
    document.body.style.setProperty('--rhy-glow', rhythm.glow < .0005 ? '0' : rhythm.glow.toFixed(3));
  }
  if (effects.bars) paintRhythmBars(settings);
  rhythm.frame = requestAnimationFrame(drawRhythm);
}

/* ------------------------------------------------------------------ 封面悬停动效 */
const coverTilt = {
  el: $('#coverTilt'), frame: 0, lastFrame: 0,
  x: 0, y: 0, scale: 1, targetX: 0, targetY: 0, targetScale: 1
};

function coverTiltEnabled() {
  return S.settings.customTheme.cover3d && !S.settings.lowMotion && !window.P2?.state.mini && !document.hidden;
}

function resetCoverTilt() {
  if (!coverTilt.frame && !coverTilt.el.classList.contains('tilting')) return;
  if (coverTilt.frame) cancelAnimationFrame(coverTilt.frame);
  Object.assign(coverTilt, { frame: 0, lastFrame: 0, x: 0, y: 0, scale: 1, targetX: 0, targetY: 0, targetScale: 1 });
  coverTilt.el.classList.remove('tilting');
  for (const prop of ['--tilt-rx', '--tilt-ry', '--tilt-scale', '--sheen-x', '--sheen-y']) {
    coverTilt.el.style.removeProperty(prop);
  }
}

function drawCoverTilt(now) {
  coverTilt.frame = 0;
  if (!coverTiltEnabled()) { resetCoverTilt(); return; }
  const { el, lastFrame, targetX, targetY, targetScale } = coverTilt;
  const keep = Math.pow(.74, (lastFrame ? now - lastFrame : 16.7) / 16.7);
  coverTilt.x = targetX + (coverTilt.x - targetX) * keep;
  coverTilt.y = targetY + (coverTilt.y - targetY) * keep;
  coverTilt.scale = targetScale + (coverTilt.scale - targetScale) * keep;
  const settled = Math.abs(coverTilt.x - targetX) < .001 && Math.abs(coverTilt.y - targetY) < .001
    && Math.abs(coverTilt.scale - targetScale) < .0001;
  if (settled && targetScale === 1) { resetCoverTilt(); return; }
  if (settled) Object.assign(coverTilt, { x: targetX, y: targetY, scale: targetScale });
  const { x, y, scale } = coverTilt;
  el.style.setProperty('--tilt-rx', (-y * 10) + 'deg');
  el.style.setProperty('--tilt-ry', (x * 10) + 'deg');
  el.style.setProperty('--tilt-scale', scale);
  el.style.setProperty('--sheen-x', (20 - x * 24) + '%');
  el.style.setProperty('--sheen-y', (4 - y * 18) + '%');
  coverTilt.lastFrame = settled ? 0 : now;
  if (!settled) coverTilt.frame = requestAnimationFrame(drawCoverTilt);
}

function bindCoverTilt() {
  const art = coverTilt.el.parentElement;
  function leave() {
    if (coverTilt.targetScale === 1) return;
    Object.assign(coverTilt, { targetX: 0, targetY: 0, targetScale: 1 });
    if (!coverTilt.frame) coverTilt.frame = requestAnimationFrame(drawCoverTilt);
  }
  function move(event) {
    if (event.pointerType !== 'mouse' || !coverTiltEnabled()) return;
    const { left, top, right, bottom, width, height } = art.getBoundingClientRect();
    const { clientX, clientY } = event;
    if (!width || !height || clientX < left || clientX > right || clientY < top || clientY > bottom) {
      leave();
      return;
    }
    const x = clamp((clientX - left) * 2 / width - 1, -1, 1);
    const y = clamp((clientY - top) * 2 / height - 1, -1, 1);
    if (coverTilt.targetX === x && coverTilt.targetY === y && coverTilt.targetScale === 1.018) return;
    Object.assign(coverTilt, { targetX: x, targetY: y, targetScale: 1.018 });
    coverTilt.el.classList.add('tilting');
    if (!coverTilt.frame) coverTilt.frame = requestAnimationFrame(drawCoverTilt);
  }
  art.addEventListener('pointerenter', move);
  art.addEventListener('pointermove', move);
  art.addEventListener('pointerleave', leave);
  window.addEventListener('blur', resetCoverTilt);
}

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

function paintLyricTools() {
  const box = $('#lyrTools');
  if (!box) return;
  const has = S.lyrics.length > 0;
  const local = isLocalFile(curTrack());
  const off = curLyricOffset();
  box.classList.toggle('show', has || local);
  box.classList.toggle('shifted', has && Math.abs(off) >= 0.05);
  box.classList.toggle('match-only', local && !has);
  $('#btnLyrMatch').hidden = !local;
  $('#btnLyrEmptyMatch').hidden = !local;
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

let centerTimer = 0;
/**
 * 当前句字号是 0.4s 过渡过去的，过渡期间读到的 offsetHeight 还是中间值，
 * 位移就会算偏（实测首句偏 18px）。所以切行后先按当时的值走，
 * 等字号过渡结束再按最终行高校正一次 —— transform 自己也有过渡，
 * 这次校正是在滑动途中改目标，看起来是平滑收尾，不会跳。
 */
function centerAfterGrow(i) {
  clearTimeout(centerTimer);
  centerTimer = setTimeout(() => {
    if (S.lastLy === i) centerLine(i);
  }, 430);
}

/* 窗口尺寸变化（含进/出全屏）期间的歌词稳定器
 * ---------------------------------------------------------------------------
 * 让歌词「抽搐」的是两组过渡撞在一起：`.ln` 的字号有 0.4s 过渡，行高在过渡
 * 期间一直在变；`.ln-inner` 的位移又有 0.55s 过渡。改一次尺寸，我们按当时的
 * 中间值算好位移并起一段过渡，字号却还在长，等 480ms 后再校正第二遍 ——
 * 眼睛里就是先抖一下、再滑一段。全屏来回切时尺寸连变好几次，抖动被叠加得更明显。
 *
 * 做法：尺寸变化期间给 body 挂 `lyr-resize`（CSS 里把这两条过渡都关掉），
 * 并逐帧把当前句钉在中轴上；最后一帧尺寸稳定后再等 hold 毫秒，摘掉类、
 * 把过渡交还给正常切行。因为解锁时布局已经不动了，那一次 centerLine 的目标
 * 与当前值相同，不会再产生可见位移。
 */
let lyrLockTimer = 0, lyrLockRAF = 0;

function centerFrame() {
  if (S.lastLy >= 0) centerLine(S.lastLy);
}

function lockLyricMotion(hold = 220, morph = false) {
  clearTimeout(centerTimer);          // 别让字号过渡的旧校正插入这一次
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
      nodes[S.lastLy].classList.remove('on');
    }
    if (i >= 0 && nodes[i]) {
      nodes[i].classList.add('on');
      centerLine(i);
    }
    S.lastLy = i;
    S.curChLine = -1;
    S.curCh = -2;
    S.curFrac = -1;
    if (i >= 0) centerAfterGrow(i);
    else clearTimeout(centerTimer);      // 间奏 / 开头没有当前句，别留一个迟到的校正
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

  const { chIdx, frac } = findActiveLyricChar(chars, lt);
  paintChars(at, chIdx, frac);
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
  const cover = $('#cover'), img = $('#coverImg');
  if (!k) {
    $('#npT').textContent = '未载入';
    $('#npA').textContent = '支持 MP3 / FLAC / WAV / M4A / OGG';
    $('#npF').textContent = '把文件拖进窗口，或按 Ctrl+O 导入';
    $('#btnPl').title = '播放列表';
    cover.classList.add('empty', 'onboard');
    cover.classList.remove('has-art');
    img.removeAttribute('src');
    setCoverEmpty('还没有音乐', '拖入文件，或点击导入');
    renderFmtFallback(null);
    return;
  }
  cover.classList.remove('onboard');
  $('#npT').textContent = k.title || '未知曲目';
  $('#npA').textContent = [k.artist, k.album].filter(Boolean).join(' · ') || '未知艺人';

  if (isNet(k)) {
    const bits = [];
    if (k.codec) bits.push(k.codec);
    if (k.bitrate) bits.push(`${Math.round(k.bitrate / 1000)}kbps`);
    if (k.lossless) bits.push('无损');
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
      : k.lossless ? `${k.codec} 无损` : k.codec || (isNet(k) ? '网易云' : '音频'));

  const cov = playbackCover(k);
  if (cov) {
    if (img.getAttribute('src') !== cov) img.src = cov;
    cover.classList.add('has-art');
    cover.classList.remove('empty');
  } else {
    img.removeAttribute('src');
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

/* ---------------- 音质档位 ----------------
 * 与主进程 netease.js 的 QUALITY 一一对应；这里只是显示用的文案。
 * 「无损」在没有会员权限的账号上会被接口静默降级成 320k，所以档位只是「请求」，
 * 界面必须同时显示实际拿到的码率，否则用户会以为切成功了。 */
const QUALITY_LIST = [
  { k: 'standard', name: '标准', hint: '128 kbps · MP3' },
  { k: 'higher', name: '较高', hint: '192 kbps · MP3' },
  { k: 'exhigh', name: '极高', hint: '320 kbps · MP3' },
  { k: 'lossless', name: '无损', hint: 'FLAC · 需账号有权限' }
];
const QUALITY_NAME = QUALITY_LIST.reduce((m, q) => (m[q.k] = q.name, m), {});
const curQuality = () => (QUALITY_NAME[S.settings && S.settings.quality] ? S.settings.quality : 'exhigh');

/* 统一多音源音质注册表（与主进程 QUALITY_PROVIDERS 对齐，后续新音源只需注册一次） */
const QUALITY_SOURCES = [
  { id: 'netease', label: '网易云', match: k => isNet(k) },
  { id: 'qqapp',   label: 'QQ 音乐', match: k => !!k && /^qq:/.test(String(k.path || '')) },
  { id: 'kugou',   label: '酷狗',    match: k => !!k && /^kg:/.test(String(k.path || '')) }
];
function registerQualitySource(def) {
  if (!def || !def.id || typeof def.match !== 'function') return;
  const idx = QUALITY_SOURCES.findIndex(s => s.id === def.id);
  if (idx >= 0) QUALITY_SOURCES[idx] = def;
  else QUALITY_SOURCES.push(def);
}
window.registerQualitySource = registerQualitySource;
const qualitySourceOf = k => (k ? QUALITY_SOURCES.find(s => s.match(k)) || null : null);
const trackSourceLabel = k => {
  const qs = qualitySourceOf(k);
  if (qs) return qs.label;
  if (isBil(k)) return '哔哩哔哩';
  return '本地文件';
};

function renderFmtPopover() {
  renderQualityList();
  const original = curTrack();
  renderFmtFallback(original);
  const k = playbackTrackOf(original);
  const note = $('#fmtNote');
  if (!k) {
    $('#fmtList').innerHTML = '';
    if (note) note.textContent = '选一个档位，之后播放的在线曲目（网易云 / QQ 音乐等）按它解析；本地文件不受影响。';
    return;
  }

  const qs = qualitySourceOf(k);
  const rows = [['来源', trackSourceLabel(k)]];
  if (qs) {
    rows.push(['请求音质', QUALITY_NAME[curQuality()]]);
    rows.push(['实际码率', k.bitrate ? `${Math.round(k.bitrate / 1000)} kbps` : '—']);
    rows.push(['编码', k.codec || '—']);
    rows.push(['是否无损', k.lossless ? '是' : '否']);
  } else {
    // 只有本地文件展示原始采样率/位深元数据
    rows.push(['编码', k.codec || '—']);
    rows.push(['采样率', k.sampleRate ? `${k.sampleRate} Hz` : '—']);
    rows.push(['位深', k.bitDepth ? `${k.bitDepth} bit` : '—']);
    rows.push(['码率', k.bitrate ? `${Math.round(k.bitrate / 1000)} kbps` : '—']);
    rows.push(['是否无损', k.lossless ? '是' : '否']);
  }
  const duration = k === original ? k.duration : pbDuration() || k.duration;
  rows.push(['时长', duration ? fmt(duration) : '未知']);
  rows.push(['歌词', S.lyricSrc || '无']);
  const rg = playbackRg(k, S.excl.active);
  const rgText = rg.bypassed ? 'Bit-Perfect 已跳过'
    : rg.active ? `${rg.db > 0 ? '+' : ''}${rg.db.toFixed(1)} dB（${rg.mode === 'album' ? '专辑' : '单曲'}）`
      : (S.settings.replayGain === 'off' ? '关闭' : '无响度增益标签');
  rows.push(['ReplayGain', rgText]);
  if (S.excl && S.excl.active && S.excl.info) {
    const xi = S.excl.info;
    rows.push(['输出链路', `WASAPI 独占（${xi.driverMode === 'timer' ? '定时' : '事件驱动'}）`]);
    const hwText = `${xi.hwRate} Hz · ${xi.hwBits} bit`
      + (xi.hwContainerBits && xi.hwContainerBits !== xi.hwBits ? `（${xi.hwContainerBits}bit 容器）` : '');
    rows.push(['硬件输出', hwText]);
    const bpText = xi.bitPerfect
      ? (xi.hwVolumeAvailable ? '是（100% 旁路 · 支持系统/DAC 硬件调音）' : '是（100% 旁路）')
      : (xi.volumeMode === 'software' || S.settings.muted || S.settings.volume < 0.999
          ? '否（软件增益生效）'
          : (xi.srcLossy ? '否（有损音源）' : '否（设备格式适配）'));
    rows.push(['位完美直通', bpText]);
    if (S.settings && S.settings.gapless) {
      rows.push(['无缝衔接', S.excl.queuedCompatible ? '已就绪（下一首已预载）' : '已开启（等待同采样率预载）']);
    }
  } else if (S.settings && S.settings.usbExclusive && isExclEligible(k)) {
    rows.push(['输出链路', '系统混音（已自动回退）']);
  }
  if (k.error) rows.push(['元数据', '解析失败']);
  if (k.unavailable) rows.push(['状态', k.unavailable]);

  $('#fmtList').innerHTML = rows
    .map(([a, b]) => `<div class="pop-row"><span>${esc(a)}</span><span>${esc(b)}</span></div>`)
    .join('');

  if (note) {
    note.textContent = !qs
      ? (isBil(k)
          ? '哔哩哔哩曲目按视频原音轨播放，音质档位仅作用于支持分档的在线音源。'
          : '本地文件按文件本身播放，音质档位作用于网易云 / QQ 音乐等在线曲目。')
      : k.downgraded
        ? `账号没有「${QUALITY_NAME[curQuality()]}」权限，已按实际可用的 ${k.lossless && k.codec === 'FLAC' ? 'FLAC 无损' : `${Math.round((k.bitrate || 0) / 1000)} kbps`} 播放。`
        : '显示的是接口实际返回的码率与格式，不是宣传参数。';
  }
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
  msg.textContent = result.items.length ? '选择一个音源并记住换源' : '没有找到候选，试试修改搜索词';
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

function renderQualityList() {
  const on = curQuality();
  const box = $('#qualList');
  if (!box) return;
  box.innerHTML = QUALITY_LIST.map(q => `<button class="qopt${q.k === on ? ' on' : ''}" data-q="${q.k}">`
    + `<span class="qn">${q.name}</span><span class="qs">${q.hint}</span><span class="qk">✓</span></button>`).join('');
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
  S.settings.quality = next;
  saveSettings();
  renderFmtPopover();

  const k = curTrack();
  const playbackTrack = playbackTrackOf(k);
  const qs = qualitySourceOf(playbackTrack);
  if (!k || !qs) {
    toast(`音质：${QUALITY_NAME[next]}` + (k ? (isBil(playbackTrack) ? ' · 哔哩哔哩按原音轨播放' : ' · 本地文件按原文件播放') : ''));
    return;
  }
  await applyQuality(k);
}

async function applyQuality(k) {
  const seq = ++qualSeq;                 // 连点两档时只认最后一次
  const loading = loadSeq;
  const playbackTrack = playbackTrackOf(k);
  const stillCurrent = () => seq === qualSeq && loadSeq === loading && curTrack() === k;
  const at = pbTime();
  const wasPlaying = !pbPaused() && (S.excl.active ? true : !audio.ended);
  const target = curQuality();

  let info;
  try {
    info = (window.api && window.api.resolveQuality)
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

  const actualLabel = (info.lossless && String(info.codec || '').toUpperCase() === 'FLAC')
    ? '无损 FLAC'
    : `${Math.round((info.bitrate || 0) / 1000)} kbps`;

  if (shouldUseExclusive(playbackTrack)) {
    await playAt(S.i, { autoplay: wasPlaying, seekTo: at });
    if (seq !== qualSeq || curTrack() !== k) return;
    paintMeta();
    toast(info.downgraded
      ? `已切到${QUALITY_NAME[target]} · 账号只能取到 ${actualLabel}`
      : `音质：${QUALITY_NAME[target]} · ${actualLabel}`);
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

  toast(info.downgraded
    ? `已切到${QUALITY_NAME[target]} · 账号只能取到 ${actualLabel}`
    : `音质：${QUALITY_NAME[target]} · ${actualLabel}`);
}

const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const subOf = t => {
  const bits = [t.artist, t.album].filter(Boolean).join(' · ') || '未知艺人';
  return t.unavailable ? bits + ' · ' + t.unavailable : bits;
};

const favoriteId = id => S.bil.firstPages.get(id)
  || (typeof id === 'string' && /^bil:[^:]+$/.test(id) && S.bil.firstPages.get(id + ':0')) || id;
const favoriteTitle = on => on ? '取消收藏' : '加入红心收藏';
function favoriteButton(rawId) {
  if (!rawId) return '';
  const id = favoriteId(rawId);
  const on = S.favSet.has(id);
  return `<button type="button" class="row-fav" data-fav="${esc(id)}" aria-label="红心收藏" aria-pressed="${on}" title="${favoriteTitle(on)}"></button>`;
}

function clickFavorite(e, track) {
  if (!e.target.closest('[data-fav]')) return false;
  e.stopPropagation();
  toggleFavorite(track);
  return true;
}

function addPlaylistButton(id) {
  return '<button type="button" class="row-addpl" data-addpl="' + esc(id)
    + '" title="加入歌单" aria-label="加入歌单" aria-haspopup="dialog" aria-expanded="false" aria-controls="popPlPicker"></button>';
}

function itemActions(id, removable = false) {
  if (!id) return '';
  return `<div class="row-actions">
    <button type="button" class="row-next" data-next="${esc(id)}" aria-label="下一首播放" title="下一首播放"></button>
    ${favoriteButton(id)}${addPlaylistButton(id)}
    ${removable ? '<button type="button" class="row-pl-remove" data-pl-remove="' + esc(id)
      + '" title="从歌单移出" aria-label="从歌单移出"></button>' : ''}</div>`;
}

function clickItemAction(e, track) {
  const picker = e.target.closest('[data-addpl]');
  if (picker) {
    e.stopPropagation();
    openPlaylistPicker(picker, track);
    return true;
  }
  if (e.target.closest('[data-next]')) {
    e.stopPropagation();
    plPlayNext(track);
    return true;
  }
  return clickFavorite(e, track);
}

/* 本地 / 网易云 / 哔哩哔哩共用一套行模板：只差右上角的来源角标与封面来源 */
function itemHTML(t, i) {
  const tag = isNet(t)
    ? `<span class="tag">${t.vip ? 'VIP' : '云'}</span>`
    : isBil(t)
      /* 置顶 UP 的内容多一个 VV 标，看列表时能一眼认出是「优先展示」那一组 */
      ? `<span class="tag${t.pinned ? ' vv' : ''}">${t.pinned ? 'VV' : (t.vip ? 'UP' : 'B')}</span>`
      : '';
  const idx = i == null ? '' : ` data-i="${i}"`;
  /* 封面：本地走 trackCover（主进程读内嵌图/同目录图，缩到 96px 再回传），
   * 网易云走 neCover，哔哩哔哩走 bilCover（都按 URL 取小图）。没封面地址就不挂
   * data-art，直接留「首字磁贴」占位，不会去请求一个注定失败的地址。 */
  const art = isNet(t)
    ? (t.coverUrl ? ` data-art="ne" data-key="${esc(t.coverUrl)}"` : '')
    : isBil(t)
      ? (t.coverUrl ? ` data-art="bil" data-key="${esc(t.coverUrl)}"` : '')
      : (t.path ? ` data-art="file" data-key="${esc(t.path)}"` : '');
  const neKey = isNet(t) ? t.netId : '';
  const bilKey = isBil(t) ? bilBvidOf(t) : '';
  const cid = bilKey ? ` data-bil-cid="${bilCidOf(t)}"` : '';
  return `<div class="item"${idx} data-ne="${neKey}" data-bil="${esc(bilKey)}"${cid}>
      <div class="th"${art}><span>${esc((t.title || '?').slice(0, 1))}</span></div>
      <div class="ii"><div class="n">${esc(t.title || '未知曲目')}${tag}</div>
      <div class="d">${esc(subOf(t))}</div></div>
      <div class="r"${i == null ? '' : ` data-dur="${i}"`}>${esc(durationText(t))}</div>
      ${itemActions(t.path)}
    </div>`;
}

const emptyRow = html => `<div class="empty-row">${html}</div>`;

/* ------------------------------------------------------------------ 列表缩略封面
 * 曲库可能上千首，不能在渲染时逐行发 IPC（那是上千次文件解析）。
 * 做法：先全部画成「首字磁贴」占位，再由 IntersectionObserver 只给进入视口
 * 的行取图，并发上限 4；结果按 key 缓存，滚动来回不重复请求。
 */
const thumbUrl = new Map();          // key -> data URL（只缓存成功的：失败不能写死）
const thumbMiss = new Map();         // key -> 失败时刻：只短暂记住失败，避免滚动时每帧重请求
const thumbRetry = new Set();        // 正在等自动重试的 key（每个 key 只挂一个定时器）
const THUMB_MISS_TTL = 5000;
const THUMB_RETRY_DELAY = 8000;      // 失败后自动补一次，用户不用手动刷新
const THUMB_CACHE_MAX = 320;
const thumbQ = [];
let thumbRun = 0;
let thumbIO = null;

function applyThumb(el, url) {
  if (!el.isConnected || !url) return;
  let img = el.querySelector('img');
  if (!img) {
    img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    el.appendChild(img);
  }
  img.onload = () => el.classList.add('art');
  img.src = url;
  if (img.complete) el.classList.add('art');     // 缓存命中的 data URL 不会触发 load
}

function thumbEnqueue(el) {
  const key = el.dataset.key;
  const kind = el.dataset.art;
  if (!key || !kind) return;
  const hit = thumbUrl.get(key);
  if (hit !== undefined) { applyThumb(el, hit); return; }
  // 刚刚失败过就先不重复打（失败原因通常是文件被占用 / 网络抖动，TTL 后自然重试）
  const miss = thumbMiss.get(key);
  if (miss && Date.now() - miss < THUMB_MISS_TTL) return;
  thumbQ.push([el, kind, key]);
}

async function fetchThumb(kind, key) {
  let r = null;
  try {
    r = kind === 'ne' ? await window.api.neCover(key, 96)
      : kind === 'bil' ? await window.api.bilCover(key, 160)
        : await window.api.trackCover(key);
  } catch { r = null; }
  const url = r && r.ok && r.dataUrl ? r.dataUrl : '';
  if (url) {
    thumbUrl.set(key, url);
    thumbMiss.delete(key);
  } else {
    thumbMiss.set(key, Date.now());     // 只记失败时间，不把「没封面」写死到会话结束
  }
  while (thumbUrl.size > THUMB_CACHE_MAX) thumbUrl.delete(thumbUrl.keys().next().value);
  return url;
}

function pumpThumbs() {
  while (thumbRun < 4 && thumbQ.length) {
    const [el, kind, key] = thumbQ.shift();
    if (!el.isConnected) continue;        // 行已经被重绘替换掉，不必请求
    thumbRun++;
    fetchThumb(kind, key)
      .then(url => {
        if (url) applyThumb(el, url);
        // 失败不留白也不摆烂：只要这行还在文档里，稍后自动补一次
        else if (el.isConnected && !thumbRetry.has(key)) {
          thumbRetry.add(key);
          setTimeout(() => {
            thumbRetry.delete(key);
            thumbMiss.delete(key);
            if (el.isConnected) { thumbQ.push([el, kind, key]); pumpThumbs(); }
          }, THUMB_RETRY_DELAY);
        }
      })
      .catch(() => {})
      .then(() => { thumbRun--; pumpThumbs(); });
  }
}

function fillThumbs(root) {
  if (thumbIO) thumbIO.disconnect();       // 上一批的行已经不在文档里了
  thumbMiss.clear();                       // 列表重画 = 用户想再看一次，之前失败的也重新试
  const rows = $$('.item .th[data-art]', root);
  if (!rows.length) return;
  thumbIO = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbIO.unobserve(e.target);
      thumbEnqueue(e.target);
    }
    pumpThumbs();
  }, { rootMargin: '160px 0px' });         // 提前一屏取，滚动时不会看到一片空磁贴
  for (const el of rows) thumbIO.observe(el);
}

/* 列表用事件委托 + 预计算下标：原来 items.map 里 indexOf 是 O(n²)，
 * 2000 首时单次渲染 120ms 以上，切歌/搜索都会卡一下。 */
/* QQ 音乐 / 酷狗 的曲库分段：两级视图（歌单 → 曲目），
 * 数据来自主进程 acc:playlists / acc:tracks（凭证在账号层，渲染层看不到 cookie）。 */
async function upEnsure(provider, force) {
  const st = S.up[provider] || (S.up[provider] = { status: 'idle', err: '', items: [], view: 'list', tracks: [], name: '', id: 0 });
  /* 卡在 loading 超过 20 秒就允许重来：上游偶尔会长时间不回应，
   * 不放行的话「选择歌单」会永远停在「正在读取…」。 */
  if (st.status === 'loading' && Date.now() - (st.at || 0) < 20000) return;
  if (!force && (st.status === 'ready' || st.status === 'error')) return;
  st.status = 'loading'; st.err = ''; st.at = Date.now();
  if (S.srcMode === provider) renderUp(provider);
  let r;
  try {
    /* 上游偶尔长时间不回应：给一次硬上限，宁可显示失败也别一直转圈。 */
    r = await Promise.race([
      window.api.accPlaylists(provider),
      new Promise(res => setTimeout(() => res({ ok: false, error: { message: '上游 30 秒没有回应，稍后重试' } }), 30000))
    ]);
  } catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (!r || !r.ok) {
    st.status = 'error';
    st.err = (r && r.error && r.error.message) || '歌单读取失败';
  } else {
    st.status = 'ready';
    st.items = r.items || [];
    /* QQ 音乐额外要「每日推荐 + 推荐歌单」（和网易云那两栏对齐） */
    if (provider === 'qqapp' && (!st.rec || force)) {
      try {
        const rr = await window.api.accRecommend(provider);
        if (rr && rr.ok) st.rec = { daily: rr.daily || [], playlists: rr.playlists || [] };
      } catch { /* 推荐失败不影响「我创建的歌单」 */ }
    }
  }
  if (S.srcMode === provider) renderUp(provider);
  if (PL.view === 'pick') renderPl();
}

async function upOpen(provider, id, name) {
  const st = S.up[provider] || (S.up[provider] = {});
  st.view = 'tracks'; st.id = id; st.name = name || ''; st.tracks = []; st.trackErr = '';
  renderUp(provider);
  toast('正在读取「' + (name || '歌单') + '」…', 0);
  let r;
  try { r = await window.api.accTracks(provider, id); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (!r || !r.ok) {
    st.trackErr = (r && r.error && r.error.message) || '曲目读取失败';
    st.tracks = [];
  } else {
    /* 上游曲目只有裸 id（酷狗 hash / QQ songmid），列表里必须存成带前缀的 path，
     * 播放层才知道该走 kg: 还是 qq: —— 和「选择歌单」那条路保持一致。 */
    st.tracks = (r.items || []).map(t => ({
      ...t,
      path: provider === 'kugou' ? 'kg:' + t.id : (String(t.id).startsWith('qq:') ? t.id : 'qq:' + t.id)
    }));
  }
  if (S.srcMode === provider) renderUp(provider);
  if (r && r.ok) toast('「' + (name || '歌单') + '」共 ' + st.tracks.length + ' 首');
  else toast(st.trackErr || '曲目读取失败');
}

function upPlay(provider, idx) {
  const st = S.up[provider];
  if (!st || !st.tracks.length) return;
  const list = st.tracks.map(t => plToItem({ ...t, album: t.album || st.name }));
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  const want = st.tracks[idx] && st.tracks[idx].path;
  const qi = queueIndexOf(want);
  playAt(qi >= 0 ? qi : 0);
  plSyncBadge();
}

/* 上游搜索：输入即搜（380ms 防抖），结果和歌单曲目共用一套行样式 */
async function upSearch(provider, keyword) {
  const st = S.up[provider] || (S.up[provider] = { status: 'idle', items: [], tracks: [] });
  const kw = String(keyword || '').trim();
  if (!st.search) st.search = { q: '', status: 'idle', err: '', items: [], at: 0 };
  st.search.q = kw;
  if (!kw) {
    st.search.status = 'idle'; st.search.items = []; st.search.err = '';
    if (S.srcMode === provider) renderUp(provider);
    return;
  }
  st.search.status = 'loading'; st.search.err = ''; st.search.at = Date.now();
  if (S.srcMode === provider) renderUp(provider);
  let r;
  try { r = await window.api.accSearch(provider, kw); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (st.search.q !== kw) return;              /* 期间又改了关键字：丢弃这次结果 */
  if (!r || !r.ok) {
    st.search.status = 'error';
    st.search.err = (r && r.error && r.error.message) || '搜索失败';
    st.search.items = [];
  } else {
    st.search.status = 'ready';
    st.search.items = (r.items || []).map(t => ({ ...t, path: String(t.id) }));
  }
  if (S.srcMode === provider) renderUp(provider);
}

function upPlaySearch(provider, idx) {
  const st = S.up[provider];
  const it = st && st.search && st.search.items[idx];
  if (!it) return;
  const list = st.search.items.map(t => plToItem({ ...t, album: '搜索：' + st.search.q }));
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  const qi = queueIndexOf(it.path);
  playAt(qi >= 0 ? qi : 0);
  plSyncBadge();
}

/* QQ 音乐的「每日推荐」：数据在 upEnsure 里一起拉好，这里只把视图切到曲目页 */
function upOpenDaily(provider) {
  const st = S.up[provider];
  if (!st || !st.rec || !st.rec.daily || !st.rec.daily.length) { toast('每日推荐还没有加载好'); return; }
  st.view = 'tracks';
  st.tracks = st.rec.daily.slice();
  st.name = '每日推荐';
  st.id = 0;
  st.trackErr = '';
  renderUp(provider);
}

/* 曲库二级界面统一的「返回上一级」按键。
 * 尺寸/颜色/间距只由 .backbtn 决定（= 原网易云 .ne-back 规格），各页面只传文案与动作名，
 * 不允许逐页写 padding / font-size —— 想改外观就改这一条 CSS。 */
function backBtn(label, act) {
  return '<button class="backbtn" data-act="' + act + '">'
    + '<svg viewBox="0 0 16 16"><path d="M9.6 3.4L5 8l4.6 4.6"/></svg>'
    + esc(label) + '</button>';
}

function renderUp(provider) {
  const st = S.up[provider] || {};
  const list = $('#libList');
  const label = provider === 'kugou' ? '酷狗音乐' : 'QQ 音乐';

  /* 搜索态：输入框有内容时只显示搜索结果，清空就回到歌单列表 */
  const sr = st.search;
  if (sr && sr.q) {
    if (sr.status === 'loading') {
      list.innerHTML = emptyRow('正在搜索「' + sr.q + '」…');
      $('#libCount').textContent = '';
      list.onclick = null;
      return;
    }
    if (sr.status === 'error') {
      $('#libCount').textContent = '搜索失败';
      list.innerHTML = emptyRow(sr.err || '搜索失败');
      list.onclick = null;
      return;
    }
    const items = sr.items || [];
    $('#libCount').textContent = items.length ? '搜索「' + sr.q + '」· ' + items.length + ' 首' : '搜索「' + sr.q + '」· 没有结果';
    list.innerHTML = items.length
      ? items.map((t, i) => `<div class="item" data-ups="${i}">
          <div class="th"><span>${esc((t.title || '?').slice(0, 1))}</span></div>
          <div class="ii"><div class="n">${esc(t.title || '未知曲目')}${t.vip ? '<span class="tag">VIP</span>' : ''}</div>
          <div class="d">${esc(t.artist || '未知歌手')}</div></div>
            <div class="r">${esc(fmt(Number(t.duration) || 0))}</div>${itemActions(t.path)}</div>`).join('')
      : emptyRow('没有找到「' + sr.q + '」');
    list.onclick = e => {
      const row = e.target.closest('[data-ups]');
      if (!row) return;
      const i = Number(row.dataset.ups);
      if (!clickItemAction(e, items[i])) upPlaySearch(provider, i);
    };
    return;
  }
  if (st.status === 'loading') {
    list.innerHTML = emptyRow('正在读取' + label + '的歌单…（首次会慢几秒）');
    $('#libCount').textContent = '';
    list.onclick = null;
    /* 兜底：万一上一次请求既没成功也没报错，22 秒后自动重来一次 */
    setTimeout(() => {
      if (st.status === 'loading' && Date.now() - (st.at || 0) > 20000) upEnsure(provider, true);
    }, 22000);
    return;
  }
  if (st.status === 'error' || st.status === 'idle') {
    const msg = st.err || (label + '：还没有登录账号（设置 → 播放账号）');
    list.innerHTML = emptyRow(msg);
    $('#libCount').textContent = '';
    list.onclick = null;
    return;
  }
  if (st.view !== 'tracks') {
    const items = st.items || [];
    const rec = (provider === 'qqapp' && st.rec) ? st.rec : null;
    const daily = (rec && rec.daily) || [];
    const recPls = (rec && rec.playlists) || [];
    const rowHTML = (p, attr) => `<div class="item" ${attr}>
          <div class="th${p.cover ? ' art' : ''}" data-ch="${esc((p.name || '歌').slice(0, 1))}">${p.cover ? `<img src="${esc(String(p.cover).replace(/^http:/i, 'https:'))}" alt="">` : `<span>${esc((p.name || '歌').slice(0, 1))}</span>`}</div>
          <div class="ii"><div class="n">${esc(p.name || '未命名歌单')}</div>
          <div class="d">${esc(p.count ? (p.count + ' 首') : (p.sub || ''))}</div></div>
          <div class="r">›</div></div>`;
    let html = '';
    if (daily.length) {
      html += '<div class="sect">每日推荐</div>'
        + rowHTML({ name: '每日推荐 · ' + daily.length + ' 首', count: 0, sub: '每天更新' }, 'data-daily="1"');
    }
    if (recPls.length) {
      html += '<div class="sect">推荐歌单</div>'
        + recPls.map(p => rowHTML(p, `data-recpl="${esc(String(p.id))}" data-name="${esc(p.name || '')}"`)).join('');
    }
    html += `<div class="sect">我创建的歌单</div>`;
    html += items.length
      ? items.map(p => rowHTML(p, `data-pl="${esc(String(p.id))}" data-name="${esc(p.name || '')}"`)).join('')
      : emptyRow(label + '账号下还没有自建歌单');
    $('#libCount').textContent = items.length ? items.length + ' 个自建歌单' : '';
    list.innerHTML = html;
    /* 上游给的封面 URL 偶尔 404（尤其自建歌单第一首的专辑图）；
     * 先试 500x500，再退回首字磁贴，别留一个碎图标。 */
    list.querySelectorAll('.th.art img').forEach(im => {
      im.onerror = () => {
        const th = im.parentNode;
        const src = im.getAttribute('src') || '';
        if (src.includes('T002R300x300M000')) { im.src = src.replace('T002R300x300M000', 'T002R500x500M000'); return; }
        th.classList.remove('art');
        th.innerHTML = `<span>${esc(th.dataset.ch || '歌')}</span>`;
      };
    });
    list.onclick = e => {
      if (e.target.closest('[data-daily]')) { upOpenDaily(provider); return; }
      const row = e.target.closest('[data-pl],[data-recpl]');
      if (row) upOpen(provider, row.dataset.pl || row.dataset.recpl, row.dataset.name);
    };
    return;
  }
  const q = ($('#q').value || '').trim().toLowerCase();
  const rows = [];
  st.tracks.forEach((t, i) => {
    if (q) {
      const hay = [t.title, t.artist].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return;
    }
    /* 与网易云那段保持一致：首字磁贴 + 标题/副标题 + 右侧时长 */
    const sub = [t.artist, t.album].filter(Boolean).join(' · ');
    /* QQ 的曲目行也带封面：专辑 mid 由歌单/日推接口一起返回，直接拼官方图床，
     * 不再只显示首字磁贴（网易云那一栏本来就有封面，两栏观感要一致）。 */
    const cover = t.albumMid ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + t.albumMid + '.jpg' : '';
    rows.push(`<div class="item" data-up="${i}">
      <div class="th${cover ? ' art' : ''}" data-ch="${esc((t.title || '?').slice(0, 1))}">${cover ? `<img src="${esc(cover)}" alt="">` : `<span>${esc((t.title || '?').slice(0, 1))}</span>`}</div>
      <div class="ii"><div class="n">${esc(t.title || '未知曲目')}</div>
      <div class="d">${esc(sub || '未知歌手')}</div></div>
      <div class="r">${esc(fmt(Number(t.duration) || 0))}</div>
      ${itemActions(t.path)}
    </div>`);
  });
  $('#libCount').textContent = st.trackErr ? st.trackErr : (rows.length ? rows.length + ' 首 · ' + (st.name || '') : '0 首');
  list.innerHTML = backBtn('返回歌单', 'upback')
    + (st.trackErr ? emptyRow(st.trackErr) : (rows.join('') || emptyRow('这个歌单是空的')));
  list.querySelectorAll('.th.art img').forEach(im => {
    im.onerror = () => {
      const th = im.parentNode;
      const src = im.getAttribute('src') || '';
      if (src.includes('T002R300x300M000')) { im.src = src.replace('T002R300x300M000', 'T002R500x500M000'); return; }
      th.classList.remove('art');
      th.innerHTML = `<span>${esc(th.dataset.ch || '?')}</span>`;
    };
  });
  list.onclick = e => {
    if (e.target.closest('[data-act="upback"]')) { st.view = 'list'; renderUp(provider); return; }
    const badImg = e.target.closest('.th.art img');
    if (badImg) { /* 图床偶发 404：退回首字磁贴，别留碎图标 */ }
    const row = e.target.closest('[data-up]');
    if (!row) return;
    const i = Number(row.dataset.up);
    if (!clickItemAction(e, st.tracks[i])) upPlay(provider, i);
  };
}

/* 本地曲库超 500 首时启用虚拟滚动，避免数千条 DOM 拖慢打开/过滤；500 首以内全量渲染保持兼容性。 */
const LIB_VIRT_THRESHOLD = 500;
const LIB_ROW_H = 56;
const LIB_VIRT_BUF = 10;
const libVirt = { active: false, items: [], first: -1, last: -1, raf: 0 };

function renderLibVirtRows(force = false) {
  if (!libVirt.active || S.srcMode !== 'local') return;
  const list = $('#libList');
  if (!list) return;
  const items = libVirt.items;
  const scroller = $('#dLib .dr-body');
  const listTop = list.offsetTop || 0;
  const viewTop = Math.max(0, (scroller ? scroller.scrollTop : 0) - listTop);
  const viewH = (scroller && scroller.clientHeight) || 600;
  const first = Math.max(0, Math.floor(viewTop / LIB_ROW_H) - LIB_VIRT_BUF);
  const last = Math.min(items.length, Math.ceil((viewTop + viewH) / LIB_ROW_H) + LIB_VIRT_BUF);
  if (!force && first === libVirt.first && last === libVirt.last) return;
  libVirt.first = first;
  libVirt.last = last;

  const parts = [`<div class="lib-pad" style="height:${first * LIB_ROW_H}px"></div>`];
  for (let k = first; k < last; k++) {
    const entry = items[k];
    parts.push(itemHTML(entry.t, entry.i));
  }
  parts.push(`<div class="lib-pad" style="height:${Math.max(0, (items.length - last) * LIB_ROW_H)}px"></div>`);
  list.innerHTML = parts.join('');
  fillThumbs(list);
  markedEl = null;
  markCurrent();
}

function renderLibrary() {
  if (S.srcMode !== 'local') { libVirt.active = false; libVirt.items = []; libVirt.first = -1; libVirt.last = -1; }
  if (isUserListMode(S.srcMode)) { renderUserList(); return; }
  if (S.srcMode === 'net') { renderNet(); return; }
  if (S.srcMode === 'bil') { renderBil(); return; }
  if (S.srcMode === 'qqapp' || S.srcMode === 'kugou') { renderUp(S.srcMode); return; }
  const q = ($('#q').value || '').trim().toLowerCase();
  const filtered = [];
  for (let i = 0; i < S.tracks.length; i++) {
    const t = S.tracks[i];
    if (q && !trackSearchKey(t).includes(q)) continue;
    filtered.push({ t, i });
  }
  const list = $('#libList');
  $('#libCount').textContent = q ? `${filtered.length} / ${S.tracks.length} 首` : `${S.tracks.length} 首`;
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const i = Number(el.dataset.i);
    if (!clickItemAction(e, S.tracks[i])) playIndex(i);
  };

  if (!filtered.length) {
    libVirt.active = false;
    libVirt.items = [];
    list.innerHTML = emptyRow(q ? '没有匹配的曲目' : '曲库还是空的 · 拖入文件或点上方「导入」');
    markedEl = null;
    return;
  }

  if (filtered.length > LIB_VIRT_THRESHOLD) {
    libVirt.active = true;
    libVirt.items = filtered;
    libVirt.first = -1;
    libVirt.last = -1;
    renderLibVirtRows(true);
    return;
  }

  libVirt.active = false;
  libVirt.items = [];
  list.innerHTML = filtered.map(({ t, i }) => itemHTML(t, i)).join('');
  fillThumbs(list);
  markedEl = null;
  markCurrent();
}

let markedEl = null;
function markCurrent() {
  if (markedEl) markedEl.classList.remove('on');
  markedEl = null;
  const t = S.i >= 0 ? curTrack() : null;
  /* 曲库行按曲库下标定位（S.i 现在是队列下标，所以要先翻回曲库下标）；
   * 网易云的搜索/歌单列表没有下标，只能按曲目 id 找。 */
  if (t && isUserListMode(S.srcMode)) {
    markedEl = $(`#libList .item[data-user-id="${CSS.escape(favoriteId(t.path))}"]`);
  } else if (t) {
    const libIdx = libTrackPosition(t);
    const bvid = esc(bilBvidOf(t));
    markedEl = (isNet(t) ? $(`#libList .item[data-ne="${t.netId}"]`) : null)
      || (bvid ? $(`#libList .item[data-bil="${bvid}"][data-bil-cid="${bilCidOf(t)}"]`) : null)
      || (bvid && S.bil.view !== 'pages' ? $(`#libList .item[data-bil="${bvid}"]`) : null)
      || (libIdx >= 0 ? $(`#libList .item[data-i="${libIdx}"]`) : null);
  }
  if (markedEl) markedEl.classList.add('on');
  if ($('#popPl').classList.contains('show') && PL.view === 'list') renderPlRows();
  plSyncBadge();
}
function updateRowDuration(t) {
  const i = libTrackPosition(t);
  const el = $(`#libList .r[data-dur="${i}"]`);
  if (el) el.textContent = durationText(t);
}

/* ------------------------------------------------------------------ 播放列表
 * 结构：S.settings.playlist = [{ id, title, artist, duration }]
 *
 * id 复用全局唯一键（本地是绝对路径，网易云是 `ne:<id>`），和曲库去重、封面缓存
 * 用的是同一套键，所以同一首歌不会因为来源不同而出现两份。
 *
 * 列表只描述「播哪些、按什么顺序播」，不复制曲目对象：播放时按 id 回曲库定位下标；
 * 不在曲库里的网易云曲目按 id 重建一条，交给 playNet（它本来就会「加入曲库并播放」）。
 * 任何修改都立刻写回 settings.json，刷新后原样恢复。
 */
const PL_ROW_H = 46;      // 列表行固定高度，虚拟滚动按这个数算窗口
const PL_BUF = 6;         // 上下各多画几行，滚动时不至于出现白条

/* 面板自己的小状态：list 列表页 / pick 选歌单页 / add 挑歌页；
 * ask 是覆盖前的确认条（不弹 window.confirm，免得打断播放界面的手感）。 */
const PL = { view: 'list', ask: null, busy: false, sources: [], cands: [] };

const plItems = () => (Array.isArray(S.settings.playlist) ? S.settings.playlist : []);
const plIdIndex = new Map();
let plVersion = 0;
let plIndexed = null;
let plRendered = null;
let plScrollRaf = null;

function plIndexOf(id, items = plItems()) {
  if (!plIndexed || plIndexed.items !== items || plIndexed.length !== items.length || plIndexed.version !== plVersion) {
    plIdIndex.clear();
    items.forEach((item, i) => {
      if (!plIdIndex.has(item.id)) plIdIndex.set(item.id, i);
    });
    plIndexed = { items, length: items.length, version: plVersion };
  }
  return plIdIndex.get(id) ?? -1;
}

function plToItem(t) {
  const it = {
    id: String((t && (t.path || t.id)) || ''),
    title: String((t && t.title) || '未知曲目').slice(0, 120),
    artist: String((t && t.artist) || '').slice(0, 80),
    duration: Number(t && t.duration) || 0
  };
  /* 上游曲目要带 albumMid：QQ 的封面地址是按「专辑 mid」拼的，丢了就只剩占位图 */
  if (t && t.albumMid) it.albumMid = String(t.albumMid);
  if (t && t.album) it.album = String(t.album).slice(0, 120);
  if (typeof t?.coverUrl === 'string' && /^(?:https?:)?\/\//i.test(t.coverUrl)) {
    it.coverUrl = t.coverUrl.slice(0, 2048);
  }
  return it;
}

/* 手改过 settings.json 的人可以把这里写成任何东西：逐条校验、按 id 去重（不设上限） */
function plNormalize(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const id = String(x.id == null ? '' : x.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const it = {
      id,
      title: String(x.title || '未知曲目').slice(0, 120),
      artist: String(x.artist || '').slice(0, 80),
      duration: Number(x.duration) || 0
    };
    /* 落盘的播放列表要能复原上游封面：albumMid 是 QQ 拼封面图的关键字段 */
    if (x.albumMid) it.albumMid = String(x.albumMid).slice(0, 40);
    if (x.album) it.album = String(x.album).slice(0, 120);
    if (typeof x.coverUrl === 'string' && /^(?:https?:)?\/\//i.test(x.coverUrl)) {
      it.coverUrl = x.coverUrl.slice(0, 2048);
    }
    out.push(it);
  }
  return out;
}

function plSave() {
  plVersion++;
  saveSettings();
  plSyncBadge();
}

/* 入口按钮上的角标 + 「当前曲目在列表里」的高亮 */
function plSyncBadge() {
  const items = plItems();
  const n = items.length;
  const num = $('#plNum');
  if (num) num.textContent = n > 99 ? '99+' : String(n);
  const btn = $('#btnPl');
  if (btn) {
    const cur = curTrack();
    btn.classList.toggle('live', !!cur && plIndexOf(cur.path, items) >= 0);
  }
}

function renderPl() {
  plSyncBadge();
  const pop = $('#popPl');
  if (!pop.classList.contains('show')) return;

  const items = plItems();
  $('#plCount').textContent = items.length ? items.length + ' 首' : '空';
  $('#plClear').disabled = !items.length;

  const body = $('#plBody');
  /* 换视图前先把上一个视图留在 DOM 上的东西清掉，否则会串到新视图上：
   * - `onscroll` 只有列表视图用（它重画的是播放列表那套歌曲行）。留在选择/插入
   *   视图上，只要面板能滚动，滚一下就会把内容换回歌曲行——用户看到的就是
   *   「点了选择歌单、一滚又跳回播放列表，再点一下就开始放歌」。
   * - `#plAsk` 的确认条同理：从列表切到选择面板时不该还挂着上一步的确认。 */
  body.onscroll = null;
  if (plScrollRaf !== null) cancelAnimationFrame(plScrollRaf);
  plScrollRaf = null;
  plRendered = null;
  if (PL.view === 'pick') { $('#plAsk').innerHTML = ''; return renderPlPick(body); }
  if (PL.view === 'add') { $('#plAsk').innerHTML = ''; return renderPlAdd(body); }

  $('#plAsk').innerHTML = PL.ask
    ? '<div class="pl-ask"><div>' + esc(PL.ask.text) + '</div><div class="row2">'
      + '<button class="ghost mini" data-pl="no">取消</button>'
      + (PL.ask.append ? '<button class="ghost mini" data-pl="append">追加</button>' : '')
      + '<button class="ghost mini" data-pl="yes">' + esc(PL.ask.ok) + '</button></div></div>'
    : '';

  renderPlRows();
  if (items.length) {
    body.onscroll = () => {
      if (plScrollRaf !== null) return;
      plScrollRaf = requestAnimationFrame(() => {
        plScrollRaf = null;
        if (pop.classList.contains('show') && PL.view === 'list') renderPlRows();
      });
    };
    scrollCurIntoView();
  }
  $('#plNote').textContent = '点条目播放 · 拖拽/↑↓ 排序 · × 只从本列表移除，不改动源歌单';
}

/* 虚拟滚动：列表不设上限，几千上万首也只画可视窗口那几十行。
 * 行高固定 PL_ROW_H，上下用两个 spacer 撑出总高度，滚动条比例才正确。 */
function renderPlRows() {
  const body = $('#plBody');
  if (!body) return;
  const items = plItems();
  if (!items.length) {
    if (plRendered?.length === 0) return;
    body.innerHTML = '<div class="pl-empty">播放列表是空的'
      + '<small>「选择歌单」整单载入 · 「插入歌曲」逐首添加</small></div>';
    plRendered = { length: 0 };
    return;
  }
  const cur = curTrack();
  const curId = cur ? cur.path : '';
  const viewH = body.clientHeight || 300;
  const scrollTop = Math.min(body.scrollTop, Math.max(0, items.length * PL_ROW_H - viewH));
  const first = Math.max(0, Math.floor(scrollTop / PL_ROW_H) - PL_BUF);
  const last = Math.min(items.length, first + Math.ceil(viewH / PL_ROW_H) + PL_BUF * 2);
  if (plRendered && plRendered.first === first && plRendered.last === last && plRendered.curId === curId
      && plRendered.items === items && plRendered.length === items.length && plRendered.version === plVersion) return;

  const parts = ['<div class="pl-pad" style="height:' + (first * PL_ROW_H) + 'px"></div>'];
  for (let i = first; i < last; i++) {
    const x = items[i];
    const on = x.id === curId;
    parts.push('<div class="pl-row' + (on ? ' on' : '') + '" data-i="' + i + '" title="播放">'
      + '<div class="pl-main"><div class="pl-t">' + esc(x.title) + '</div>'
      + '<div class="pl-a">' + esc(x.artist || '未知艺人') + '</div></div>'
      + '<span class="pl-dur">' + (x.duration ? fmt(x.duration) : '—') + '</span>'
      + favoriteButton(x.id)
      + addPlaylistButton(x.id)
      + '<button class="pl-mv" data-mv="-1" title="上移">↑</button>'
      + '<button class="pl-mv" data-mv="1" title="下移">↓</button>'
      + '<button class="pl-x" data-del="' + esc(x.id) + '" title="从播放列表移除">✕</button></div>');
  }
  parts.push('<div class="pl-pad" style="height:' + Math.max(0, (items.length - last) * PL_ROW_H) + 'px"></div>');
  body.innerHTML = parts.join('');
  plRendered = { first, last, curId, items, length: items.length, version: plVersion };
}

function scrollCurIntoView() {
  const body = $('#plBody');
  const cur = curTrack();
  if (!body || !cur) return;
  const at = plIndexOf(cur.path);
  if (at < 0) return;
  const top = at * PL_ROW_H;
  if (top < body.scrollTop || top + PL_ROW_H > body.scrollTop + body.clientHeight) {
    body.scrollTop = Math.max(0, top - Math.floor(body.clientHeight / 2) + PL_ROW_H / 2);
  }
}

/* ---- 可选歌单：本地曲库 / 跨源歌单 / 当前账号的歌单 ---- */
function plSources() {
  /* 列什么取决于「当前账号」（标题栏右上角头像）：
   * 切到酷狗/QQ 音乐时，把网易云歌单塞进来只会让人点进去报错，
   * 所以这里按 S.idn.current 过滤；本地曲库任何账号下都在。 */
  const cur = (S.idn && S.idn.current) || '';
  const local = S.tracks.filter(t => !isNet(t));
  const out = [{ key: 'local', name: '本地曲库', sub: local.length + ' 首 · 本机文件', tracks: local }];
  for (const mode of ['fav', 'recent']) {
    const tracks = userListEntries(mode);
    if (tracks.length) {
      out.push({ key: mode, name: USER_LIST_NAMES[mode], sub: tracks.length + ' 首 · 跨源歌单', tracks });
    }
  }
  for (const playlist of S.playlists) {
    out.push({ key: 'custom', id: playlist.id, name: playlist.name,
      sub: playlist.tracks.length + ' 首 · 自建歌单', tracks: playlist.tracks });
  }
  if (!cur || cur === 'ne') {
    const coll = S.ne.coll;
    if (coll && coll.status === 'ready' && coll.tracks && coll.tracks.length) {
      out.push({
        key: 'coll', name: coll.name || '当前歌单',
        sub: coll.tracks.length + ' 首 · 网易云', tracks: coll.tracks
      });
    }
    const d = S.ne.home.data;
    const mine = d && d.mine && d.mine.list;
    if (Array.isArray(mine)) {
      for (const p of mine) {
        if (!p || !p.id) continue;
        out.push({
          key: 'ne', id: p.id, name: p.name || '网易云歌单',
          sub: (p.count || 0) + ' 首 · 网易云（打开时读取）'
        });
      }
    }
  }
  /* QQ 音乐 / 酷狗：上游歌单（upEnsure 预取），按当前账号所属平台列 */
  if ((cur === 'qqapp' || cur === 'kugou') && S.up[cur]) {
    const st = S.up[cur];
    const label = cur === 'qqapp' ? 'QQ 音乐' : '酷狗音乐';
    if (st.status === 'ready') {
      for (const p of st.items) {
        out.push({
          key: cur, kind: 'up', provider: cur, id: p.id, dirId: p.dirId || 0,
          name: p.name, sub: (p.count ? p.count + ' 首 · ' : '') + label + '（打开时读取）'
        });
      }
    } else if (st.status === 'error') {
      out.push({ key: cur, name: label + '：歌单读取失败', sub: st.err || '稍后重试', disabled: true });
    }
  }
  /* 哔哩哔哩收藏夹只读已有结果：不为一个下拉框去发网络请求，
   * 列表本身在曲库抽屉里刷新（bilEnsureFavs）。 */
  if (cur === 'bil') {
    const f = S.bil.favs;
    if (f && f.status === 'ready' && Array.isArray(f.items)) {
      for (const it of f.items) {
        if (!it || !it.id) continue;
        /* 收藏夹条目的字段是 name / sub（不是 title/count），与曲库抽屉里的行同源 */
        out.push({
          key: 'bil', kind: 'bil', id: it.id, name: it.name || '收藏夹',
          sub: (it.sub ? it.sub + ' · ' : '') + '哔哩哔哩（打开时读取）'
        });
      }
    }
  }
  return out;
}
function renderPlPick(body) {
  const src = plSources();
  PL.sources = src;
  const n = plItems().length;
  const back = '<div class="pl-back" data-view="list">‹ 返回列表</div>';
  $('#plNote').textContent = '选定歌单后先确认，再整体覆盖；不追加';
  const head = back + '<div class="pl-sec">选一个歌单 · 会整体覆盖当前列表（' + n + ' 首）</div>';
  if (PL.busy) {
    body.innerHTML = back + '<div class="pl-sec">正在读取歌单…</div>';
    return;
  }
  body.innerHTML = head + src.map((s, i) =>
    '<div class="pl-row" data-src="' + i + '"><div class="pl-main">'
    + '<div class="pl-t">' + esc(s.name) + '</div>'
    + '<div class="pl-a">' + esc(s.sub) + '</div></div><span class="pl-plus">›</span></div>'
  ).join('');
}

/* ---- 挑歌：当前歌单 / 本地曲库 / 当前搜索结果 ---- */
function plCandidates() {
  const groups = [];
  const coll = S.ne.coll;
  if (coll && coll.status === 'ready' && coll.tracks && coll.tracks.length) {
    groups.push({ title: '当前歌单 · ' + (coll.name || '网易云'), tracks: coll.tracks.slice(0, 60) });
  }
  const local = S.tracks.filter(t => !isNet(t));
  if (local.length) {
    groups.push({ title: '本地曲库 · ' + local.length + ' 首', tracks: local.slice(0, 60) });
  }
  const q = ($('#q').value || '').trim().toLowerCase();
  const found = S.ne.view === 'search' ? S.ne.items : [];
  const hits = q
    ? found.filter(t => [t.title, t.artist, t.album].filter(Boolean).join(' ').toLowerCase().includes(q))
    : found;
  if (hits.length) {
    groups.push({ title: (q ? '搜索结果' : '网易云搜索') + ' · ' + hits.length + ' 首', tracks: hits.slice(0, 60) });
  }
  return groups;
}

function renderPlAdd(body) {
  const groups = plCandidates();
  PL.cands = [];
  const back = '<div class="pl-back" data-view="list">‹ 返回列表</div>';
  $('#plNote').textContent = '点一首追加到末尾；同一首不会重复加入';
  if (!groups.length) {
    body.innerHTML = back + '<div class="pl-sec">挑一首歌加入末尾</div>'
      + '<div class="pl-empty">没有可挑的歌<small>先在曲库导入文件，或在网易云搜索</small></div>';
    return;
  }
  const curIds = new Set(plItems().map(x => x.id));
  const parts = [back, '<div class="pl-sec">挑一首歌加入末尾 · 已在列表里的会标出来</div>'];
  for (const g of groups) {
    parts.push('<div class="pl-sec">' + esc(g.title) + '</div>');
    for (const t of g.tracks) {
      const item = plToItem(t);
      const dup = curIds.has(item.id);
      const idx = PL.cands.push(t) - 1;
      parts.push('<div class="pl-row" data-add="' + idx + '"><div class="pl-main">'
        + '<div class="pl-t">' + esc(item.title) + '</div>'
        + '<div class="pl-a">' + esc(item.artist || '未知艺人') + (dup ? ' · 已在列表' : '') + '</div></div>'
        + favoriteButton(item.id)
        + addPlaylistButton(item.id)
        + '<span class="pl-plus">+</span></div>');
    }
  }
  body.innerHTML = parts.join('');
}

/* ---- 选择：整单覆盖（先确认） ---- */
async function plSelectSource(src) {
  if (!src || PL.busy) return;
  let tracks = src.tracks;
  if (!tracks) {
    PL.busy = true;
    renderPl();
    try {
      /* 哔哩哔哩走收藏夹接口，网易云走歌单接口：两者的返回都是 { ok, tracks }，
       * 只有入口不同，所以在这里分一次叉，下面的覆盖逻辑完全复用。 */
      let r;
      if (src.kind === 'bil') r = await window.api.bilFavList(src.id, 1);
      else if (src.kind === 'up') r = await window.api.accTracks(src.provider, src.id, src.dirId);
      else r = await window.api.nePlaylist(src.id);
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '读取失败');
      /* 上游歌单给的是 { id, title, artist, duration }，没有 path：
       * 用 id 当 path，这样列表能落盘；取流是否支持由播放层决定（见下方提示）。 */
      tracks = src.kind === 'up'
        ? (r.items || []).map(t => ({
            title: t.title, artist: t.artist, duration: t.duration,
            /* 上游曲目在列表里用前缀 id 存，media:url 据此选协议：
             * 酷狗 kg:<32位hash>，QQ 音乐 qq:<songmid>。 */
            path: src.provider === 'kugou' ? 'kg:' + t.id : (String(t.id).startsWith('qq:') ? t.id : 'qq:' + t.id)
          }))
        : (r.tracks || []);
    } catch (e) {
      PL.busy = false;
      renderPl();
      toast('读取歌单失败：' + ((e && e.message) || e));
      return;
    }
    PL.busy = false;
  }
  const items = plNormalize((tracks || []).map(plToItem));
  if (!items.length) { toast('这个歌单里没有可用的曲目'); return; }
  const old = plItems().length;
  PL.ask = {
    text: '用「' + src.name + '」的 ' + items.length + ' 首覆盖播放列表？'
      + (old ? '当前 ' + old + ' 首会被清空，不追加。' : '当前列表是空的。'),
    ok: '覆盖',
    run: () => plReplace(items, src.name)
  };
  PL.view = 'list';
  renderPl();
}

function plReplace(items, name, playFirst = false) {
  const wasPlaying = !pbPaused();
  S.settings.playlist = items;
  plSave();
  const kept = rebuildQueue('id');
  renderPl();
  if (!S.q.length) { stopPlayback(); toast('这个歌单没有可用曲目'); return; }
  if (playFirst || !kept) {
    void playAt(0, { autoplay: playFirst || wasPlaying });
  } else if (S.settings.playMode === 'shuffle' && curTrack()) {
    // 保留当前曲时，随机池仍要把它算作本轮已播。
    S.shufDone.add(curTrack().path);
    S.shufPool.delete(curTrack().path);
  }
  if (kept && !playFirst) plRefreshNext();
  toast('已载入 ' + items.length + ' 首 · ' + name);
}

/* ---- 插入：追加到末尾，按 id 去重 ---- */
function plAppend(t) {
  const item = plToItem(t);
  if (!item.id) return;
  const list = plItems();
  if (list.some(x => x.id === item.id)) { toast('已在播放列表中：' + item.title); return; }
  list.push(item);                        // 追加到末尾；列表不设上限
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  renderPl();
  toast('已加入播放列表 · ' + item.title);
}

/* ---- 删除：只动本列表；删的正好是当前曲目就按顺序切下一首 ---- */
async function plRemove(id) {
  const list = plItems();
  const at = list.findIndex(x => x.id === id);
  if (at < 0) return;
  const cur = curTrack();
  const wasCurrent = !!cur && cur.path === id;
  list.splice(at, 1);                     // 只从列表里摘掉，曲库与源歌单都不动
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  if (!list.length) {
    stopPlayback();
    renderPl();
    toast('已移除，播放列表空了');
    return;
  }
  renderPl();
  if (!wasCurrent) return;
  /* 删的是正在放的那首：按顺序顶上来的下一首接着放；
   * 删的是最后一首时回退到新的末尾，不要突然跳回开头。 */
  const qi = Math.min(at, S.q.length - 1);
  await plPlay(qi);
}

/* 从队列下标播放；曲目不在曲库里时按 id 重建（网易云）或提示（本地文件） */
async function plPlay(qi) {
  const row = S.q[qi];
  if (!row) return;
  if (qTrack(qi)) { closePops(); return playAt(qi); }
  if (String(row.id).startsWith(NET_PREFIX)) {
    closePops();
    await playNet({
      source: 'netease', path: row.id,
      netId: Number(String(row.id).slice(NET_PREFIX.length)),
      title: row.item.title, artist: row.item.artist, duration: row.item.duration
    });
    return;
  }
  // 本地文件已经不在曲库（删了 / 挪走了）：先说一声，再按队列顺序往下继续。
  // 不能只 toast 就 return —— 点了没反应会让人以为界面卡死；这里的策略与
  // playAt 遇到失效行时一致（skipDead 往下找第一首能放的）。
  toast('这首不在曲库里了，已跳过：' + row.item.title);
  return playAt(qi);
}

function plRefreshNext() {
  S.prefetchedFor = '';
  if (!S.excl.queuedKey) return;
  const mode = S.settings.playMode;
  const ni = mode === 'one' ? S.i : S.i + 1;
  if (S.excl.queuedKey === ni + '|' + S.q[ni]?.id) return;
  clearGaplessQueue();
  void maybeQueueGaplessNext();
}

function plCommitOrder(list) {
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  plRefreshNext();
  renderPl();
}

/* 拖拽和上移／下移共用排序，按曲目 ID 保留当前播放位置。 */
function plReorder(fromIdx, toIdx) {
  const list = plItems();
  if (![fromIdx, toIdx].every(i => Number.isInteger(i) && i >= 0 && i < list.length) || fromIdx === toIdx) return;
  const [item] = list.splice(fromIdx, 1);
  list.splice(toIdx, 0, item);
  plCommitOrder(list);
}

function plMove(i, dir) {
  plReorder(i, i + dir);
}

function plPlayNext(track) {
  const item = plToItem(track);
  if (!item.id) return;
  item.id = favoriteId(item.id);
  const list = plItems();
  const current = S.q[S.i]?.id;
  if (current && favoriteId(current) === item.id) { toast('正在播放这首歌'); return; }
  let from = plIndexOf(item.id, list);
  if (from < 0 && item.id.startsWith(BIL_PREFIX)) from = list.findIndex(x => favoriteId(x.id) === item.id);
  // 前方的条目移除后，当前曲目的下标也向前移一位。
  const to = current ? S.i + 1 - Number(from >= 0 && from < S.i) : 0;
  const queued = from < 0 ? item : list.splice(from, 1)[0];
  list.splice(to, 0, queued);
  plCommitOrder(list);
  toast('已设为下一首播放');
}

async function plApplyImport(items, name, append) {
  PL.busy = true;
  try {
    const lookup = batchTrackLookup();
    const files = items.map(item => item.id).filter(id => /^(?:[a-z]:)?[\\/]/i.test(id) && !lookup(id));
    if (files.length) {
      const tracks = await scanPaths(files, []);
      if (!tracks) return;
      if (tracks.length) mergeTracks(tracks, { silent: true, autoplay: false });
    }
    if (!append) { plReplace(items, name); return; }
    const list = plItems();
    const known = new Set(list.map(item => item.id));
    const additions = items.filter(item => !known.has(item.id));
    if (additions.length) plCommitOrder([...list, ...additions]);
    toast('已追加 ' + additions.length + ' 首 · ' + name);
  } catch (e) {
    toast('导入失败：' + e.message);
  } finally { PL.busy = false; }
}

async function plFileAction(action) {
  if (PL.busy) return;
  PL.busy = true;
  try {
    const r = action === 'export' ? await window.api.exportPlaylist(plItems()) : await window.api.importPlaylist();
    if (!r?.ok) throw new Error(r?.error?.message || '无法读取或写入歌单');
    if (r.canceled) return;
    if (action === 'export') { toast('已导出 ' + r.count + ' 首'); return; }
    const items = plNormalize(r.items);
    if (!items.length) { toast('歌单里没有可用曲目'); return; }
    if (!$('#popPl').classList.contains('show')) return;
    const name = r.filePath.split(/[\\/]/).pop();
    PL.view = 'list';
    PL.ask = {
      text: '导入「' + name + '」的 ' + items.length + ' 首，覆盖或追加到播放列表？',
      ok: '覆盖',
      run: () => plApplyImport(items, name, false),
      append: () => plApplyImport(items, name, true)
    };
    renderPl();
  } catch (e) {
    toast((action === 'export' ? '导出失败：' : '导入失败：') + e.message);
  } finally { PL.busy = false; }
}

/* 列表空了 / 全部失效：停下来并把界面摆回「没有曲目」的样子，
 * 但不能只 pause —— src 还指着旧文件，点播放会又响起来。 */
function stopPlayback() {
  ++loadSeq;                              // 丢掉还在路上的加载
  cancelAudioFade();
  finishLyricMatch(false);
  sampleCurrentPlaybackHistory();
  prepareHistoryPlayback(null);
  deactivateExclusive(true);
  audio.pause();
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

function plClearAsk() {
  const n = plItems().length;
  if (!n) return;
  PL.view = 'list';
  PL.ask = {
    text: '清空播放列表里的 ' + n + ' 首？（不改动源歌单，也不动曲库）',
    ok: '清空',
    run: () => {
      S.settings.playlist = [];
      plSave();
      rebuildQueue();
      stopPlayback();
      toast('播放列表已清空');
    }
  };
  renderPl();
}

function plBindDrag(pop, body) {
  let drag = null;
  let frame = 0;
  let suppressClick = false;
  const valid = () => drag.version === plVersion && PL.view === 'list' && pop.classList.contains('show');
  const clearMarker = () => drag.marker?.classList.remove('pl-drop-before', 'pl-drop-after');

  function updateTarget(scroll) {
    const rect = body.getBoundingClientRect();
    const height = body.clientHeight;
    const y = clamp(drag.y - rect.top, 0, height - 1);
    const edge = Math.min(30, height / 3);
    if (scroll && edge > 0) {
      const down = y - (height - edge);
      if (y < edge) body.scrollTop -= Math.ceil(6 * (edge - y) / edge);
      else if (down > 0) body.scrollTop += Math.ceil(6 * down / edge);
    }
    const to = Math.min(plItems().length - 1, Math.floor((y + body.scrollTop) / PL_ROW_H));
    if (to === drag.to && drag.marker?.isConnected) return;
    clearMarker();
    drag.to = to;
    drag.marker = to === drag.from ? null : $(`.pl-row[data-i="${to}"]`, body);
    drag.marker?.classList.add(to < drag.from ? 'pl-drop-before' : 'pl-drop-after');
  }

  function finish(drop) {
    if (!drag) return;
    const { id, from, to, active } = drag;
    const commit = drop && active && valid();
    clearMarker();
    drag = null;
    cancelAnimationFrame(frame);
    body.classList.remove('dragging');
    if (body.hasPointerCapture(id)) body.releasePointerCapture(id);
    if (active) suppressClick = true;
    if (commit) plReorder(from, to);
  }

  function tick() {
    if (!valid()) { finish(false); return; }
    updateTarget(true);
    frame = requestAnimationFrame(tick);
  }

  window.addEventListener('pointerdown', () => { suppressClick = false; }, true);
  window.addEventListener('click', e => {
    if (!suppressClick || !e.detail) return;
    suppressClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  body.addEventListener('pointerdown', e => {
    if (drag || e.button !== 0 || PL.view !== 'list' || e.target.closest('button')) return;
    const row = e.target.closest('.pl-row[data-i]');
    if (!row) return;
    const from = Number(row.dataset.i);
    drag = { id: e.pointerId, from, to: from, startY: e.clientY, y: e.clientY, version: plVersion, active: false, marker: null };
  });
  window.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!valid()) { finish(false); return; }
    if (!drag.active) {
      if (Math.abs(e.clientY - drag.startY) <= 6) return;
      drag.active = true;
      body.classList.add('dragging');
      try { body.setPointerCapture(e.pointerId); } catch {}
      frame = requestAnimationFrame(tick);
    }
    e.preventDefault();
    drag.y = e.clientY;
    updateTarget(false);
  });
  window.addEventListener('pointerup', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.active && valid()) {
      drag.y = e.clientY;
      updateTarget(false);
    }
    finish(true);
  });
  const cancel = e => { if (drag?.id === e.pointerId) finish(false); };
  window.addEventListener('pointercancel', cancel);
  body.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', () => finish(false));
}

function plBind() {
  const btn = $('#btnPl');
  const pop = $('#popPl');
  plBindDrag(pop, $('#plBody'));
  btn.onclick = e => {
    e.stopPropagation();
    if (pop.classList.contains('show')) { closePops(); return; }
    PL.view = 'list';
    PL.ask = null;
    pop._place = placePl;
    openPop(pop, btn);
    btn.classList.add('open');
    renderPl();
  };
  $('#plSelect').onclick = e => { e.stopPropagation(); PL.view = 'pick'; PL.ask = null; renderPl(); };
  $('#plInsert').onclick = e => { e.stopPropagation(); PL.view = 'add'; PL.ask = null; renderPl(); };
  $('#plClear').onclick = e => { e.stopPropagation(); plClearAsk(); };
  $('#plImport').onclick = () => plFileAction('import');
  $('#plExport').onclick = () => plFileAction('export');

  // 面板内统一委托：删除 / 确认条 / 选歌单 / 加歌 / 播放
  pop.addEventListener('click', e => {
    const t = e.target;
    const action = t.closest('[data-fav], [data-addpl]');
    if (action) {
      const row = action.closest('.pl-row');
      const i = Number(row.dataset.i);
      const track = PL.view === 'add' ? PL.cands[Number(row.dataset.add)] : qTrack(i) || plItems()[i];
      clickItemAction(e, track);
      return;
    }
    const del = t.closest('[data-del]');
    if (del) { e.stopPropagation(); plRemove(del.dataset.del); return; }
    const mv = t.closest('[data-mv]');
    if (mv) {
      e.stopPropagation();
      const row = mv.closest('.pl-row[data-i]');
      if (row) plMove(Number(row.dataset.i), Number(mv.dataset.mv));
      return;
    }
    const ans = t.closest('[data-pl]');
    if (ans) {
      e.stopPropagation();
      const ask = PL.ask;
      PL.ask = null;
      if (ans.dataset.pl === 'yes') ask?.run();
      if (ans.dataset.pl === 'append') ask?.append?.();
      renderPl();
      return;
    }
    const back = t.closest('[data-view]');
    if (back) { e.stopPropagation(); PL.view = back.dataset.view; PL.ask = null; renderPl(); return; }
    const sel = t.closest('[data-src]');
    if (sel) { e.stopPropagation(); plSelectSource(PL.sources[Number(sel.dataset.src)]); return; }
    const add = t.closest('[data-add]');
    if (add) { e.stopPropagation(); plAppend(PL.cands[Number(add.dataset.add)]); return; }
    const row = t.closest('.pl-row[data-i]');
    if (row && PL.view === 'list') plPlay(Number(row.dataset.i));
  });
}

/* ------------------------------------------------------------------ 红心、最近播放与自建歌单 */
const USER_LIST_NAMES = { fav: '红心收藏', recent: '最近播放' };
const USER_LIST_SOURCES = { local: '本地', netease: '网易云', bilibili: 'B站', qqapp: 'QQ', kugou: '酷狗' };
const HISTORY_LIMIT = 200;
const MAX_CUSTOM_PLAYLISTS = 100;
const MAX_CUSTOM_TRACKS = 2000;
const isUserListMode = mode => mode === 'fav' || mode === 'recent' || mode === 'custom';
const activePlaylist = () => S.playlists.find(playlist => playlist.id === S.activePlaylistId);
const userListEntries = mode => mode === 'fav' ? S.favorites : mode === 'recent' ? S.history : activePlaylist()?.tracks || [];

function paintCustomPlaylists() {
  const list = $('#libCustomList');
  const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.plId : '';
  const scrollLeft = list.scrollLeft;
  list.innerHTML = S.playlists.map(playlist => {
    const on = S.srcMode === 'custom' && playlist.id === S.activePlaylistId;
    return '<button type="button" class="sleep-chip' + (on ? ' on' : '') + '" data-pl-id="' + esc(playlist.id)
      + '" title="' + esc(playlist.name) + '" aria-pressed="' + on + '"><span>' + esc(playlist.name)
      + '</span><span class="lib-quick-count">' + playlist.tracks.length + '</span></button>';
  }).join('');
  list.scrollLeft = scrollLeft;
  if (focusedId) list.querySelector('[data-pl-id="' + CSS.escape(focusedId) + '"]')?.focus({ preventScroll: true });
}

function playlistName(value) {
  const name = value.trim().slice(0, 60).trimEnd();
  if (!name || /^data:/i.test(name)) { toast('请输入有效的歌单名称'); return ''; }
  return name;
}

function createCustomPlaylist(value, item) {
  const name = playlistName(value);
  if (!name) return null;
  if (S.playlists.length >= MAX_CUSTOM_PLAYLISTS) { toast('最多可创建 100 个歌单'); return null; }
  const now = Date.now();
  const id = 'pl_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  S.playlists.push({ id, name, createdAt: now, updatedAt: now, tracks: item ? [{ ...item, addedAt: now }] : [] });
  saveUserLists();
  refreshUserLists('custom');
  return id;
}

const playlistPicker = { item: null, owner: null };

function closePlaylistPicker(restoreFocus = false) {
  const pop = $('#popPlPicker');
  if (pop._anchor) {
    pop._anchor.setAttribute('aria-expanded', 'false');
    if (restoreFocus) pop._anchor.focus({ preventScroll: true });
  }
  pop._anchor = null;
  pop.classList.remove('show');
  playlistPicker.item = null;
  playlistPicker.owner = null;
}

function renderPlaylistPicker(focusedId = '') {
  const { item, owner } = playlistPicker;
  if (!item) return;
  const pop = $('#popPlPicker');
  item.id = favoriteId(item.id);
  $('#plPickerTrack').textContent = [item.title, item.artist].filter(Boolean).join(' · ');
  const list = $('#plPickerList');
  const top = list.scrollTop;
  list.innerHTML = S.playlists.map(playlist => {
    const checked = playlist.tracks.some(track => track.id === item.id);
    return '<label class="pl-picker-option" title="' + esc(playlist.name) + '">'
      + '<input type="checkbox" data-pl-pick="' + esc(playlist.id) + '"' + (checked ? ' checked' : '')
      + '><span>' + esc(playlist.name) + '</span><small>' + playlist.tracks.length + '</small></label>';
  }).join('');
  list.scrollTop = top;
  if (focusedId) list.querySelector('[data-pl-pick="' + CSS.escape(focusedId) + '"]')?.focus({ preventScroll: true });
  if (!pop._anchor?.isConnected) {
    pop._anchor = [...owner.querySelectorAll('[data-addpl]')].find(button => favoriteId(button.dataset.addpl) === item.id) || null;
  }
  pop._anchor?.setAttribute('aria-expanded', 'true');
  placePop(pop);
}

function openPlaylistPicker(anchor, track) {
  const pop = $('#popPlPicker');
  const same = pop.classList.contains('show') && pop._anchor === anchor;
  closePlaylistPicker();
  if (same) return;
  const item = userListItem(track);
  if (!item) return;
  playlistPicker.item = item;
  playlistPicker.owner = anchor.closest('#popPl, #libList');
  pop._anchor = anchor;
  $('#plPickerForm').reset();
  pop.classList.add('show');
  renderPlaylistPicker();
  ($('#plPickerList input') || $('#plPickerName')).focus({ preventScroll: true });
}

function updateCustomPlaylistTracks(playlist, tracks) {
  playlist.tracks = tracks;
  playlist.updatedAt = Date.now();
  saveUserLists();
  refreshUserLists('custom');
}

function bindCustomPlaylists(cancelSearch) {
  const form = $('#plCreateForm');
  const toggleCreate = show => {
    form.hidden = !show;
    $('#btnNewPl').setAttribute('aria-expanded', String(show));
    if (show) $('#plCreateName').focus();
    else form.reset();
  };
  $('#btnNewPl').onclick = () => toggleCreate(form.hidden);
  $('#btnCancelNewPl').onclick = () => { toggleCreate(false); $('#btnNewPl').focus(); };
  form.onsubmit = e => {
    e.preventDefault();
    const id = createCustomPlaylist($('#plCreateName').value);
    if (!id) return;
    toggleCreate(false);
    cancelSearch();
    setSource('custom', id);
    $('#libCustomList [aria-pressed="true"]')?.focus();
  };
  $('#libCustomList').onclick = e => {
    const button = e.target.closest('[data-pl-id]');
    if (!button) return;
    toggleCreate(false);
    cancelSearch();
    setSource('custom', button.dataset.plId);
    $('#libCustomList [aria-pressed="true"]')?.focus({ preventScroll: true });
  };
  $('#plPickerList').onchange = e => {
    const input = e.target.closest('[data-pl-pick]');
    if (!input || !playlistPicker.item) return;
    const playlist = S.playlists.find(row => row.id === input.dataset.plPick);
    if (!playlist) return;
    const item = playlistPicker.item;
    if (input.checked && playlist.tracks.length >= MAX_CUSTOM_TRACKS) {
      input.checked = false;
      toast('这个歌单最多收录 2000 首');
      return;
    }
    const tracks = playlist.tracks.filter(track => track.id !== item.id);
    if (input.checked) tracks.push({ ...item, addedAt: Date.now() });
    updateCustomPlaylistTracks(playlist, tracks);
    renderPlaylistPicker(playlist.id);
  };
  $('#plPickerForm').onsubmit = e => {
    e.preventDefault();
    if (!playlistPicker.item) return;
    const id = createCustomPlaylist($('#plPickerName').value, playlistPicker.item);
    if (!id) return;
    e.target.reset();
    renderPlaylistPicker(id);
  };
  document.addEventListener('click', e => {
    if (playlistPicker.item && !e.target.closest('#popPlPicker, [data-addpl]')) closePlaylistPicker();
  }, true);
  window.addEventListener('resize', () => placePop($('#popPlPicker')));
  document.addEventListener('scroll', e => {
    const pop = $('#popPlPicker');
    if (pop._anchor?.isConnected && !pop.contains(e.target)) placePop(pop);
  }, true);
}

function userListItem(track) {
  const item = plToItem(track);
  if (!item.id) return null;
  item.id = favoriteId(item.id);
  item.source = sourceOf(item.id);
  return item;
}

function paintLibQuick() {
  $$('#libQuick [data-qsrc]').forEach(button => {
    const mode = button.dataset.qsrc;
    const on = S.srcMode === mode;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    $('.lib-quick-count', button).textContent = String(userListEntries(mode).length);
  });
}

function syncFavoriteButtons() {
  for (const button of $$('[data-fav]')) {
    const id = favoriteId(button.dataset.fav);
    const on = S.favSet.has(id);
    button.dataset.fav = id;
    button.setAttribute('aria-pressed', String(on));
    button.title = favoriteTitle(on);
  }
}

function refreshUserLists(mode) {
  paintLibQuick();
  if (!mode || mode === 'custom') paintCustomPlaylists();
  if (isUserListMode(S.srcMode) && (!mode || S.srcMode === mode)) renderUserList();
  if (PL.view === 'pick' && $('#popPl').classList.contains('show')) renderPl();
}

let listsSaveTimer = null;
let listsSaveRevision = 0;
const userListsSnapshot = () => ({
  version: 2, updatedAt: S.listsUpdatedAt, favorites: S.favorites, history: S.history,
  playlists: S.playlists, sourceFallbacks: S.sourceFallbacks
});

function installUserLists(lists) {
  clearTimeout(listsSaveTimer);
  listsSaveRevision++;
  S.favorites = lists.favorites;
  S.favSet = new Set(lists.favorites.map(item => item.id));
  S.history = lists.history;
  S.playlists = lists.playlists || [];
  S.sourceFallbacks = lists.sourceFallbacks || {};
  S.listsUpdatedAt = lists.updatedAt;
  S.listsDirty = false;
}

function saveUserLists() {
  S.listsDirty = true;
  S.listsUpdatedAt = Date.now();
  const revision = ++listsSaveRevision;
  clearTimeout(listsSaveTimer);
  if (!backupState.importing) listsSaveTimer = setTimeout(() => persistUserLists(revision).catch(() => {}), 200);
}

async function persistUserLists(revision = listsSaveRevision) {
  const saved = await window.api.setUserLists(userListsSnapshot());
  if (saved && revision === listsSaveRevision) S.listsDirty = false;
}

function toggleFavorite(trackOrItem) {
  const item = userListItem(trackOrItem);
  if (!item) return;
  const on = S.favSet.has(item.id);
  if (on) {
    S.favSet.delete(item.id);
    S.favorites = S.favorites.filter(x => x.id !== item.id);
  } else {
    S.favSet.add(item.id);
    S.favorites.unshift({ ...item, addedAt: Date.now() });
  }
  saveUserLists();
  refreshUserLists('fav');
  syncFavoriteButtons();
  toast(on ? '已取消收藏' : '已加入红心收藏');
}

/* BV 的普通视频行可在 CID 未知时收藏，识别出 P1 后沿用该收藏与播放记录。 */
function reconcileUserListIds() {
  const remap = list => {
    if (!list.some(item => favoriteId(item.id) !== item.id)) return list;
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const id = favoriteId(item.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id === item.id ? item : { ...item, id });
    }
    return out;
  };
  const favorites = remap(S.favorites);
  const history = remap(S.history);
  let playlistChanged = false;
  for (const playlist of S.playlists) {
    const tracks = remap(playlist.tracks);
    if (tracks === playlist.tracks) continue;
    playlist.tracks = tracks;
    playlist.updatedAt = Date.now();
    playlistChanged = true;
  }
  if (favorites === S.favorites && history === S.history && !playlistChanged) return;
  S.favorites = favorites;
  S.favSet = new Set(favorites.map(item => item.id));
  S.history = history;
  saveUserLists();
  refreshUserLists();
  renderPlaylistPicker();
}

function rememberBilFirstPage(bvid, cid) {
  const id = bilDefaultId(bvid);
  const path = BIL_PREFIX + bvid + ':' + cid;
  if (S.bil.firstPages.get(id) === path) return;
  S.bil.firstPages.set(id, path);
  const bare = BIL_PREFIX + bvid;
  for (const key of [id, bare]) {
    const old = savedFallback(key);
    if (!old) continue;
    const current = savedFallback(path);
    if (!current || old.updatedAt > current.updatedAt) S.sourceFallbacks[path] = old;
    delete S.sourceFallbacks[key];
    saveUserLists();
  }
  const matches = item => item.id === id || item.id === bare;
  if (S.favSet.has(id) || S.favSet.has(bare) || S.history.some(matches)
      || S.playlists.some(playlist => playlist.tracks.some(matches))) reconcileUserListIds();
  syncFavoriteButtons();
}

function renderUserList() {
  const mode = S.srcMode;
  const playlist = mode === 'custom' ? activePlaylist() : null;
  const items = userListEntries(mode);
  const name = playlist?.name || USER_LIST_NAMES[mode];
  const q = ($('#q').value || '').trim().toLowerCase();
  const rows = q ? items.filter(item => [item.title, item.artist, item.album].join(' ').toLowerCase().includes(q)) : items;
  const list = $('#libList');
  const disabled = items.length ? '' : ' disabled';
  $('#libCount').textContent = (q ? rows.length + ' / ' : '') + items.length + ' 首';
  list.innerHTML = (playlist ? '<h4 class="lib-pl-name">' + esc(name) + '</h4>' : '')
    + '<div class="lib-list-actions">'
    + '<button type="button" class="ghost lib-action" data-act="userlistsload" title="覆盖播放列表"' + disabled + '>全部载入播放列表</button>'
    + (playlist ? '<button type="button" class="ghost lib-action" id="btnRenamePl" aria-controls="plRenameForm" aria-expanded="false">重命名</button>'
      + '<button type="button" class="ghost lib-action" id="btnDeletePl" aria-controls="plDeleteBox" aria-expanded="false">删除歌单</button>' : '')
    + (mode === 'recent'
      ? '<button type="button" class="ghost lib-action" data-act="userlistsclear"' + disabled + '>清空最近播放</button>'
      : '')
    + '</div>'
    + (playlist ? '<form class="pl-name-form" id="plRenameForm" hidden>'
      + '<input class="lin" id="plRenameName" aria-label="歌单名称" maxlength="60" required autocomplete="off" value="' + esc(name) + '">'
      + '<button type="submit" class="ghost lib-action">保存</button>'
      + '<button type="button" class="ghost lib-action" id="btnCancelRenamePl">取消</button></form>'
      + '<div class="lib-pl-confirm" id="plDeleteBox" hidden>删除「' + esc(name) + '」？'
      + '<button type="button" class="ghost lib-action" id="btnConfirmDeletePl">确认删除</button>'
      + '<button type="button" class="ghost lib-action" id="btnCancelDeletePl">取消</button></div>' : '')
    + (rows.length ? rows.map((item, i) => `<div class="item" data-qitem="${i}" data-user-id="${esc(item.id)}">
        <div class="ii"><div class="n">${esc(item.title)}<span class="tag">${USER_LIST_SOURCES[item.source] || '本地'}</span></div>
        <div class="d">${esc(item.artist || '未知艺人')}</div></div>
        <div class="r">${esc(durationText(item))}</div>${itemActions(item.id, !!playlist)}
      </div>`).join('') : emptyRow(q ? '没有匹配的曲目' : (mode === 'fav'
      ? '点曲目旁的红心，收藏的歌曲会出现在这里。'
      : playlist ? '点曲目旁的「加入歌单」收录歌曲。' : '播放过的曲目会出现在这里。')));
  if (playlist) bindCustomPlaylistActions(playlist);
  list.onclick = e => {
    if (e.target.closest('[data-act="userlistsload"]')) {
      if (items.length) plReplace(plNormalize(items.map(plToItem)), name);
      return;
    }
    if (mode === 'recent' && e.target.closest('[data-act="userlistsclear"]')) {
      S.history = [];
      saveUserLists();
      refreshUserLists('recent');
      toast('已清空最近播放');
      return;
    }
    const row = e.target.closest('[data-qitem]');
    if (!row) return;
    const item = rows[Number(row.dataset.qitem)];
    if (playlist && e.target.closest('[data-pl-remove]')) {
      updateCustomPlaylistTracks(playlist, items.filter(track => track.id !== item.id));
      return;
    }
    if (clickItemAction(e, item)) return;
    const track = resolveTrack(item.id);
    if (!track && item.source === 'local') { toast('这首不在曲库里了：' + item.title); return; }
    const qi = plInsertAfterCurrent(track || item);
    if (qi >= 0) void playAt(qi);
  };
  markedEl = null;
  markCurrent();
}

function bindCustomPlaylistActions(playlist) {
  const rename = $('#plRenameForm');
  const deletion = $('#plDeleteBox');
  const show = (renameOpen, deleteOpen) => {
    rename.hidden = !renameOpen;
    deletion.hidden = !deleteOpen;
    $('#btnRenamePl').setAttribute('aria-expanded', String(renameOpen));
    $('#btnDeletePl').setAttribute('aria-expanded', String(deleteOpen));
  };
  $('#btnRenamePl').onclick = () => {
    show(true, false);
    $('#plRenameName').focus();
    $('#plRenameName').select();
  };
  $('#btnCancelRenamePl').onclick = () => { show(false, false); rename.reset(); $('#btnRenamePl').focus(); };
  rename.onsubmit = e => {
    e.preventDefault();
    const name = playlistName($('#plRenameName').value);
    if (!name) return;
    playlist.name = name;
    playlist.updatedAt = Date.now();
    saveUserLists();
    refreshUserLists('custom');
    $('#btnRenamePl').focus();
  };
  $('#btnDeletePl').onclick = () => { show(false, true); $('#btnConfirmDeletePl').focus(); };
  $('#btnCancelDeletePl').onclick = () => { show(false, false); $('#btnDeletePl').focus(); };
  $('#btnConfirmDeletePl').onclick = () => {
    S.playlists = S.playlists.filter(row => row.id !== playlist.id);
    saveUserLists();
    setSource('local');
    refreshUserLists('custom');
    $('#btnNewPl').focus();
    toast('已删除歌单');
  };
}

/* ------------------------------------------------------------------ 网易云 */
/*
 * 抽屉里是「本地 / 网易云」两条音轨，共用一套列表与播放器：
 *   - 本地：搜索过滤已有曲库；
 *   - 网易云：搜索走在线接口，点一条 = 加入曲库并立即播放。
 * 搜索结果不落盘，只有点过的曲目才进 S.tracks（和本地文件一起持久化）。
 */
function setSource(mode, playlistId = '') {
  closePlaylistPicker();
  if (S.srcMode === 'bil' || mode === 'bil') {
    S.bil.seq++;
    S.bil.busy = false;
    S.bil.pages = null;
  }
  S.activePlaylistId = mode === 'custom' && S.playlists.some(row => row.id === playlistId) ? playlistId : '';
  S.srcMode = S.activePlaylistId ? 'custom'
    : ['net', 'bil', 'qqapp', 'kugou', 'fav', 'recent'].includes(mode) ? mode : 'local';
  const net = S.srcMode === 'net';
  const bilMode = S.srcMode === 'bil';
  const upMode = S.srcMode === 'qqapp' || S.srcMode === 'kugou';
  $$('#segSrc b').forEach(b => b.classList.toggle('on', b.dataset.s === S.srcMode));
  paintLibQuick();
  paintCustomPlaylists();
  $('#localActions').style.display = S.srcMode === 'local' ? 'flex' : 'none';
  $('#netActions').style.display = net ? 'flex' : 'none';
  $('#neNote').style.display = net ? 'block' : 'none';
  const bilNote = $('#bilNote');
  if (bilNote) bilNote.style.display = bilMode ? 'block' : 'none';
  if (!net) $('#neHome').classList.remove('show');
  if (!bilMode) $('#bilHome').classList.remove('show');
  const q = $('#q');
  q.value = '';
  q.placeholder = net ? '搜索网易云：曲名 / 艺人 / 专辑'
    : bilMode ? '搜索哔哩哔哩：标题 / UP 主 / BV 号或链接'
      : upMode ? '在已读取的歌单里筛选曲目'
        : '搜索曲名 / 艺人 / 专辑';
  if (net) {
    updateNeNote();
    if (S.ne.view !== 'coll') S.ne.view = 'home';
    neEnsureHome();          // 首次进来才真的打接口，之后复用缓存
  }
  if (upMode) upEnsure(S.srcMode, false);
  if (bilMode) {
    S.bil.items = [];
    S.bil.err = '';
    S.bil.view = 'idle';
    bilFavsReset();
    updateBilNote().then(() => bilEnsureFavs());
  }
  renderLibrary();
  if (net || bilMode) setTimeout(() => q.focus(), 60);
}

/* 账号状态只在这里汇总成三个值（hasCookie / loggedIn / nick），
 * 文案全部由 paintNeNote 统一画，登录、过期、退出、刷新后都不会出现两套说法。 */
function paintNeNote() {
  const has = S.ne.hasCookie;
  const ok = S.ne.loggedIn;
  S.ne.loggedIn = ok;
  const el = $('#neNote');
  if (el) {
    el.textContent = ok
      ? `已登录${S.ne.nick ? ' · ' + S.ne.nick : ''} · 音源按账号权限解析；无权限的曲目会自动跳过`
      : has
        ? '登录已过期 · 点这里重新扫码，否则只能播放免费曲目'
        : '未登录 · 只能播放免费曲目，点这里扫码登录';
    el.title = ok ? '' : '点击打开设置扫码登录';
    el.classList.toggle('linked', !ok);
  }
  const ast = $('#neAuthState');
  if (ast) ast.textContent = ok ? (S.ne.nick || '已登录') : has ? '登录已过期' : '未登录';
}

async function updateNeNote() {
  let st = null;
  try { st = await window.api.neStatus(); } catch {}
  // 有凭证 ≠ 还有效：cookie 过期时接口返回 profile:null，这里区分「未登录 / 已过期 / 已登录」
  if (st) {
    S.ne.hasCookie = !!st.hasCookie;
    S.ne.loggedIn = !!st.loggedIn;
    S.ne.nick = st.nickname || S.ne.nick;
    if (st.uid) S.ne.uid = st.uid;
  }
  paintNeNote();
}

/* ---- 扫码登录 ----
 * 二维码的生成和轮询都在主进程，这里只负责展示与节流：
 *   801 等待扫码 → 802 已扫码待确认 → 803 成功；800 过期，必须重新取码。
 * 用 token 作废在途响应：面板关了/刷新了，晚到的回调不能再写状态，
 * 否则会出现「已经关掉的码又跳成已扫码」这种鬼影。
 */
const QR_POLL_MS = 2000;
let qrTimer = 0, qrToken = 0, qrFails = 0;

function qrStateSet(text, kind) {
  const el = $('#qrState');
  if (!el) return;
  el.textContent = text;
  el.className = 'qrstate' + (kind ? ' ' + kind : '');
}
function qrSetDead(dead, maskText) {
  const shot = $('#qrShot');
  if (shot && shot.parentElement) shot.parentElement.classList.toggle('dead', !!dead);
  const m = $('#qrMask');
  if (m && maskText != null) m.textContent = maskText;
}
function qrStop() {
  clearTimeout(qrTimer);
  qrTimer = 0;
  qrToken++;
  qrFails = 0;
}
function qrShown() {
  const w = $('#qrWrap');
  return !!w && w.classList.contains('show');
}
function qrHide() {
  qrStop();
  const w = $('#qrWrap');
  if (w) w.classList.remove('show');
}

async function qrStart() {
  qrStop();
  const token = qrToken;
  const w = $('#qrWrap');
  if (w) w.classList.add('show');
  qrSetDead(false);
  const shot = $('#qrShot');
  if (shot) shot.innerHTML = '';
  qrStateSet('正在获取二维码…');
  const btn = $('#btnQrRefresh');
  if (btn) btn.disabled = true;

  let r;
  try { r = await window.api.neQr(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (token !== qrToken) return;          // 期间又刷新/收起过，这次结果作废
  if (btn) btn.disabled = false;

  if (!r || !r.ok) {
    qrSetDead(true, '获取失败');
    qrStateSet((r && r.error && r.error.message) || '二维码获取失败', 'err');
    return;
  }
  if (shot) shot.innerHTML = r.svg || '';  // 主进程本地拼的静态 SVG，不来自网络
  qrStateSet('请用手机扫码');
  qrTimer = setTimeout(() => qrPoll(token), 700);
}

async function qrPoll(token) {
  if (token !== qrToken) return;
  let r;
  try { r = await window.api.neQrPoll(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (token !== qrToken) return;

  if (!r || !r.ok) {
    // 网络抖动不该把二维码判死：连续失败三次才停，避免一次超时就让用户重扫
    qrFails++;
    if (qrFails < 3) {
      qrStateSet('网络不稳，正在重试…', 'err');
      qrTimer = setTimeout(() => qrPoll(token), QR_POLL_MS * 2);
      return;
    }
    qrSetDead(true, '连接中断');
    qrStateSet((r && r.error && r.error.message) || '登录检查失败，请刷新二维码', 'err');
    return;
  }
  qrFails = 0;

  if (r.code === 803) {
    qrSetDead(false, '');
    qrStateSet('登录成功' + (r.nickname ? ' · ' + r.nickname : ''), 'ok');
    toast(r.warning || ('已登录网易云' + (r.nickname ? '：' + r.nickname : '')));
    // 先用 803 自带的信息落 UI，稍后再用账号接口校准：
    // 刚登录就立刻校验有竞态（cookie 生效有毫秒级延迟），不该让界面先闪一下「已过期」
    S.ne.loggedIn = true;
    S.ne.hasCookie = true;
    S.ne.nick = r.nickname || '';
    paintNeNote();
    // 登录成功后立刻把当前账号的歌单拉回来；上一个账号的歌单/打开的列表一并作废
    S.ne.view = 'home';
    S.ne.coll = null;
    S.ne.collSeq++;
    S.ne.items = [];
    neEnsureHome(true);
    setTimeout(updateNeNote, 1500);
    const t = qrToken;
    setTimeout(() => { if (qrToken === t) qrHide(); }, 1400);
    return;
  }
  if (r.code === 800) {
    qrSetDead(true, '二维码已过期');
    qrStateSet('二维码已过期，刷新后重新扫', 'err');
    return;
  }
  if (r.code === 802) qrStateSet('已扫码，请在手机上确认', 'ok');
  else qrStateSet('请用手机扫码');
  qrTimer = setTimeout(() => qrPoll(token), QR_POLL_MS);
}

let neTimer = 0;
async function neSearch() {
  const q = ($('#q').value || '').trim();
  const seq = ++S.ne.seq;
  if (!q) {
    // 清空搜索 = 回歌单首页，而不是留一块「未搜索」的空列表
    S.ne.items = [];
    S.ne.busy = false;
    S.ne.err = '';
    S.ne.view = 'home';
    neEnsureHome();
    renderNet();
    return;
  }
  S.ne.view = 'search';
  S.ne.busy = true;
  S.ne.err = '';
  renderNet();
  let r;
  try { r = await window.api.neSearch(q, 40); }
  catch (e) { r = { ok: false, error: { message: String(e && e.message || e) } }; }
  if (seq !== S.ne.seq) return;           // 输入太快，只认最后一次
  S.ne.busy = false;
  if (!r || !r.ok) {
    S.ne.items = [];
    S.ne.err = (r && r.error && r.error.message) || '搜索失败';
  } else {
    S.ne.items = r.tracks || [];
    S.ne.err = '';
  }
  renderNet();
}

/* ---- 网易云首页 ----
 * 登录成功后这里才有内容：当前账号自己创建的歌单 + 推荐歌单，
 * 上面再放「每日推荐 / 私人FM」两个入口。所有分支都先画骨架或提示，
 * 不让抽屉出现「空白一片但也没在加载」的状态。
 */
const ICON_SUN = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.1"/><path d="M12 2.7v2.2M12 19.1v2.2M2.7 12h2.2M19.1 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"/></svg>';
const ICON_FM = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.3"/><path d="M8.3 8.3a5.2 5.2 0 000 7.4M15.7 15.7a5.2 5.2 0 000-7.4M5.5 5.5a9.2 9.2 0 000 13M18.5 18.5a9.2 9.2 0 000-13"/></svg>';

const neBigNum = n => {
  n = Number(n) || 0;
  if (n >= 1e8) return (n / 1e8).toFixed(1).replace(/\.0$/, '') + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return String(n);
};
const skeletonRows = n => Array.from({ length: n }, () => '<div class="sk"><i class="s1"></i><i class="s2"></i></div>').join('');
const neMsg = (html, extra = '') => `<div class="ne-msg">${html}</div>${extra}`;
const neLoginBox = '<div class="ne-act"><button class="ghost" data-act="login">扫码登录</button></div>';

function neRow(p, origin) {
  const sub = p.special === 'like'
    ? `我喜欢的音乐 · ${p.count} 首`
    : origin === 'picked'
      ? (p.playCount ? neBigNum(p.playCount) + ' 次播放' : (p.count || 0) + ' 首')
      : (p.count || 0) + ' 首';
  return `<div class="plrow" data-act="pl" data-id="${p.id}" data-origin="${origin}" data-name="${esc(p.name)}">
    <div class="pth" data-cover="${esc(p.coverUrl)}"><span>${esc((p.name || '歌').slice(0, 1))}</span></div>
    <div class="pi"><div class="pn">${esc(p.name)}</div><div class="pd">${esc(sub)}</div></div>
    <div class="pr">›</div>
  </div>`;
}

/* 封面是装饰：下不回来就留首字底色，不报错、不占位、不阻塞列表渲染。
 * 一次最多 4 个在飞，20 个歌单也不会同时压 20 个请求。 */
const coverQ = [];
let coverRun = 0;
function fillCovers(root) {
  for (const el of $$('.pth[data-cover]', root)) {
    const url = el.dataset.cover;
    el.removeAttribute('data-cover');       // 只试一次，重绘不会重复排队
    if (url) coverQ.push([el, url]);
  }
  pumpCovers();
}
function pumpCovers() {
  while (coverRun < 4 && coverQ.length) {
    const [el, url] = coverQ.shift();
    if (!el.isConnected) continue;          // 已经被重新渲染替换掉，白请求就别发了
    coverRun++;
    window.api.neCover(url)
      .then(r => {
        if (r && r.ok && r.dataUrl && el.isConnected) {
          el.style.backgroundImage = `url("${r.dataUrl}")`;
          el.classList.add('img');
        }
      })
      .catch(() => {})
      .then(() => { coverRun--; pumpCovers(); });
  }
}

async function neEnsureHome(force = false) {
  const h = S.ne.home;
  if (!force && (h.status === 'loading' || h.status === 'ready')) return;
  const seq = ++S.ne.homeSeq;
  S.ne.home = { status: 'loading', err: '', data: null };
  if (S.srcMode === 'net' && S.ne.view === 'home') renderNet();

  let r;
  try { r = await window.api.neHome(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (seq !== S.ne.homeSeq) return;         // 期间又刷新/登录过，这次结果作废

  if (!r || !r.ok) {
    S.ne.home = { status: 'error', err: (r && r.error && r.error.message) || '加载失败', data: null };
  } else {
    S.ne.home = { status: 'ready', err: '', data: r };
    S.ne.hasCookie = !!r.hasCookie;
    S.ne.loggedIn = !!r.loggedIn;
    S.ne.uid = r.uid || 0;
    if (r.nickname) S.ne.nick = r.nickname;
    paintNeNote();
  }
  if (S.srcMode === 'net' && S.ne.view === 'home') renderNet();
}

/* 播放前补到 cid 之后，所有「以曲目 id 为键」的地方都要一起改：曲库索引、队列行、
 * 播放列表项、随机池。只改曲目对象的 path 是不够的 —— 播放列表里存的还是插入时的
 * bil:<bvid>:0，下一次点同一条会因为 id 对不上而被当成新曲目再插一遍。 */
function patchBilCid(qi, k, cid) {
  const n = Number(cid) || 0;
  if (!n || !k || n === Number(k.bilCid)) return;
  const oldPath = k.path;
  const libIdx = libTrackPosition(k);
  k.bilCid = n;
  k.path = 'bil:' + k.bilBvid + ':' + n;
  if (oldPath !== k.path && S.libIndex) {
    S.libIndex.delete(oldPath);
    S.libIndex.set(k.path, k);
    if (S.libPosIndex.get(oldPath) === libIdx) S.libPosIndex.delete(oldPath);
    if (libIdx >= 0 && libIdx < (S.libPosIndex.get(k.path) ?? Infinity)) S.libPosIndex.set(k.path, libIdx);
  }
  const row = S.q[qi];
  if (row) {
    row.id = k.path;
    row.t = k;
    indexQueue();  // 补齐 cid 后可能与另一行同名，仍以第一行为准
  }
  const list = plItems();
  const at = plIndexOf(oldPath, list);
  if (at >= 0) { list[at] = plToItem(k); S.settings.playlist = list; plSave(); }
  if (S.shufPool) {
    if (S.shufPool.delete(oldPath)) S.shufPool.add(k.path);
    if (S.shufDone && S.shufDone.delete(oldPath)) S.shufDone.add(k.path);
  }
  S.libDirty = true;
  if (oldPath === bilDefaultId(k.bilBvid)) rememberBilFirstPage(k.bilBvid, n);
}

/* ------------------------------------------------------------------ 哔哩哔哩 */
/*
 * 与网易云共用同一套「搜索 → 点一条 → 加入曲库并播放」的交互，差别只有两点：
 *   1. 没有歌单/推荐首页，进来就是一句「搜个标题或 UP 主」；
 *   2. 播放前要补 cid（搜索结果只给 bvid），这一步在 playAt 的 bil 分支里做。
 * 登录是可选的：不登录也能播公开稿件，只是收藏夹之类用不了 —— 所以未登录不拦搜索。
 */
function paintBilNote() {
  const el = $('#bilNote');
  if (!el) return;
  const st = S.bil.status;
  const ok = !!(st && st.loggedIn);
  const expired = !!(st && st.expired);
  el.textContent = expired
    ? '登录已失效 · 点这里重新扫码（收藏夹需要重新登录）'
    : (ok
      ? `已登录${st.nickname ? ' · ' + st.nickname : ''}${st.userId ? ' (uid ' + st.userId + ')' : ''} · 播放按账号权限取流`
      : '未登录 · 只能播放公开稿件，点这里扫码登录');
  el.classList.toggle('linked', !ok || expired);
  const ast = $('#bilAuthState');
  if (ast) ast.textContent = expired ? '登录已失效' : (ok ? (st.nickname || '已登录') : '未登录');
}

async function updateBilNote() {
  try {
    const r = await window.api.bilStatus();
    if (r && r.ok) S.bil.status = r.status;
  } catch { /* 网络异常不阻塞浏览：状态未知就按未登录显示 */ }
  paintBilNote();
}

/* ---------------- 哔哩哔哩收藏夹 ----------------
 * 未登录不是错误：给出「扫码登录」引导即可，搜索与播放不受影响。
 * 文件夹列表与条目都按登录态缓存，切回来不重复请求；点「刷新」才强制重取。
 */
function bilFavsReset() {
  S.bil.favs = { status: 'idle', err: '', items: [], seq: 0 };
  S.bil.fav = { id: '', title: '', page: 0, hasMore: false, items: [], busy: false, err: '' };
  if (S.bil.view === 'fav' || S.bil.pages?.prevView === 'fav') {
    S.bil.seq++;
    S.bil.pages = null;
    S.bil.view = 'idle';
  }
}

async function bilEnsureFavs(force) {
  const st = S.bil.status;
  if (!st || !st.loggedIn || st.expired) {
    bilFavsReset();
    if (S.srcMode === 'bil') renderBil();
    return;
  }
  const f = S.bil.favs;
  if (!force && (f.status === 'ready' || f.status === 'loading')) return;
  const seq = ++f.seq;
  f.status = 'loading';
  f.err = '';
  if (S.srcMode === 'bil' && S.bil.view !== 'fav') renderBil();

  let r;
  try { r = await window.api.bilFavs(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (seq !== f.seq) return;

  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    f.status = code === 'BIL_NOT_LOGIN' ? 'guest' : 'error';
    f.err = (r && r.error && r.error.message) || '收藏夹加载失败';
    if (code === 'BIL_NOT_LOGIN') {
      /* 上游说登录失效：把状态改成「失效」，界面才会给出重新扫码的入口 */
      S.bil.status = Object.assign({}, S.bil.status, { loggedIn: false, expired: true });
      paintBilNote();
    }
  } else {
    f.status = 'ready';
    f.items = r.items || [];
    f.err = '';
  }
  if (S.srcMode === 'bil' && S.bil.view !== 'fav') renderBil();
}

function bilFavRowHTML(f) {
  /* 封面先留首字磁贴，再由 bilPaintFavCovers() 异步换成真实缩略图：
   * 行是批量 render 出来的，同步等图会把整块面板卡住。 */
  return `<div class="plrow" data-bil-fav="${esc(f.id)}" data-bil-favname="${esc(f.name)}">
      <div class="pth${f.coverUrl ? ' img' : ''}"${f.coverUrl ? ` data-cover="${esc(f.coverUrl)}"` : ''}><span>${esc((f.name || '?').slice(0, 1))}</span></div>
      <div class="pi"><div class="pn">${esc(f.name)}</div>
        <div class="pd">${esc(f.sub || '')}</div></div>
      <span class="pr">›</span>
    </div>`;
}

/* 文件夹封面：与列表缩略图同一条路（bilCover 取 120px），失败就留着首字磁贴，
 * 不报错、不重试到死 —— 收藏夹的可用性不依赖封面。 */
const bilFavCoverQueue = [];
let bilFavCoverRunning = 0;
function bilPaintFavCovers() {
  const els = $$('#bilHome .pth[data-cover]');
  for (const el of els) {
    const url = el.dataset.cover;
    if (!url || el.dataset.done) continue;
    el.dataset.done = '1';
    bilFavCoverQueue.push([el, url]);
  }
  pumpBilFavCovers();
}

function pumpBilFavCovers() {
  while (bilFavCoverRunning < 4 && bilFavCoverQueue.length) {
    const [el, url] = bilFavCoverQueue.shift();
    if (!el.isConnected) continue;
    bilFavCoverRunning++;
    window.api.bilCover(url, 120).then(r => {
      if (r && r.ok && r.dataUrl && el.isConnected) {
        el.style.backgroundImage = 'url("' + r.dataUrl + '")';
        el.classList.add('img');
      }
    }).catch(() => { /* 没封面不影响点进收藏夹 */ }).finally(() => {
      bilFavCoverRunning--;
      pumpBilFavCovers();
    });
  }
}

function bilFavsHTML() {
  const st = S.bil.status;
  const expired = !!(st && st.expired);
  const f = S.bil.favs;
  if (!st || !st.loggedIn || expired) {
    return `<div class="ne-msg">${expired ? '登录已失效，重新扫码后可看收藏夹。' : '登录后可看「我的收藏夹」；不登录也能搜索与播放公开稿件。'}
      <span class="lnk" data-bil-login="1">${expired ? '重新扫码' : '扫码登录'}</span></div>`;
  }
  if (f.status === 'loading') return `<div class="ne-msg">正在读取收藏夹…</div>`;
  if (f.status === 'error') {
    return `<div class="ne-msg">收藏夹加载失败：${esc(f.err || '未知原因')}
      <span class="lnk" data-bil-favretry="1">重试</span></div>`;
  }
  if (!f.items.length) {
    /* 「登录着但一个都没返回」几乎都是登录态没被接口认可，不是账号真的没有收藏夹：
     * 给重新扫码的出口，别让用户以为收藏夹丢了。 */
    return `<div class="ne-msg">接口没有返回任何收藏夹。这通常意味着当前登录态已失效。
      <span class="lnk" data-bil-login="1">重新扫码</span>
      <span class="lnk" data-bil-favretry="1">再试一次</span></div>`;
  }
  return `<div class="ne-sec">我的收藏夹 <em>${f.items.length} 个</em><button data-bil-favretry="1">刷新</button></div>`
    + f.items.map(bilFavRowHTML).join('');
}

function renderBilFavs() {
  const home = $('#bilHome');
  if (!home) return;
  home.innerHTML = bilFavsHTML();
  home.classList.add('show');
  bilPaintFavCovers();
}

async function bilOpenFav(id, title) {
  S.bil.seq++;
  S.bil.pages = null;
  S.bil.busy = false;
  S.bil.view = 'fav';
  S.bil.fav = { id: String(id), title: String(title || ''), page: 0, hasMore: false, items: [], busy: true, err: '' };
  renderBil();
  await bilFavPage(1);
}

async function bilFavPage(page) {
  const fav = S.bil.fav;
  if (!fav.id) return;
  fav.busy = page === 1;
  if (page === 1) { fav.items = []; fav.err = ''; }
  renderBil();

  let r;
  try { r = await window.api.bilFavList(fav.id, page); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (fav !== S.bil.fav) return;

  fav.busy = false;
  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    fav.err = (r && r.error && r.error.message) || '收藏夹内容加载失败';
    if (code === 'BIL_NOT_LOGIN') {
      S.bil.status = Object.assign({}, S.bil.status, { loggedIn: false, expired: true });
      paintBilNote();
    }
  } else {
    const seen = new Set(fav.items.map(t => bilBvidOf(t)));
    for (const t of (r.items || [])) {
      if (seen.has(bilBvidOf(t))) continue;      // 翻页时上游偶尔重复，按 bvid 去重
      seen.add(bilBvidOf(t));
      fav.items.push(t);
    }
    fav.page = page;
    fav.hasMore = !!r.hasMore;
    if (r.title && !fav.title) fav.title = r.title;
  }
  if (S.bil.view === 'fav') renderBil();
}

async function bilLoadMore() {
  const fav = S.bil.fav;
  if (!fav.id || fav.busy || !fav.hasMore) return;
  await bilFavPage(fav.page + 1);
}

async function bilSearch() {
  if (S.srcMode !== 'bil') return;
  const st = S.bil;
  const seq = ++st.seq;
  const q = ($('#q').value || '').trim();
  st.pages = null;
  if (!q) {
    st.items = [];
    st.view = 'idle';
    st.err = '';
    st.busy = false;
    renderBil();
    return;
  }
  st.busy = true;
  st.err = '';
  st.view = 'search';
  renderBil();

  const bvid = q.match(/BV[0-9A-Za-z]{10}/)?.[0];
  let r;
  try { r = await (bvid ? window.api.bilView(bvid) : window.api.bilSearch(q, 40)); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (seq !== st.seq || S.srcMode !== 'bil') return;

  st.busy = false;
  if (!r?.ok || (bvid && !r.pages?.length)) {
    st.items = [];
    st.view = 'error';
    st.err = r?.error?.code === 'BIL_403'
      ? '被 B 站风控拦了（-403/-352），过一会儿再试'
      : (r?.error?.message || (bvid ? '这个视频没有可用分 P' : '搜索失败'));
    renderBil();
    return;
  }
  if (bvid) {
    const video = {
      source: 'bilibili', path: bilDefaultId(bvid), bilBvid: bvid, bilCid: 0,
      title: r.title || bvid, artist: r.owner || '', album: '哔哩哔哩',
      duration: r.duration || 0, coverUrl: r.pic || ''
    };
    st.items = [video];
    st.total = 1;
    if (r.pages.length > 1) { bilShowPages(r, video, 'search'); return; }
    const page = r.pages[0];
    st.items = [{
      ...video, path: BIL_PREFIX + bvid + ':' + page.cid, bilCid: page.cid,
      bilPage: page.page || 1, duration: page.duration || video.duration
    }];
    rememberBilFirstPage(bvid, page.cid);
  } else {
    st.items = r.tracks || [];
    st.total = r.total || st.items.length;
    st.view = st.items.length ? 'search' : 'idle';
  }
  renderBil();
}

function bilShowPages(info, track, prevView) {
  const bvid = bilBvidOf(track);
  const title = info.title || track.title || '';
  const owner = info.owner || track.artist || '';
  const pic = info.pic || track.coverUrl || '';
  const items = [...info.pages].sort((a, b) => a.page - b.page).map(p => ({
    source: 'bilibili',
    path: BIL_PREFIX + bvid + ':' + p.cid,
    bilBvid: bvid,
    bilCid: p.cid,
    bilPage: p.page,
    title: p.part ? 'P' + p.page + ' · ' + p.part : title + ' (P' + p.page + ')',
    artist: owner,
    album: title,
    duration: p.duration || 0,
    coverUrl: pic
  }));
  S.bil.pages = { bvid, title: title || bvid, owner, pic, prevView, items };
  S.bil.view = 'pages';
  if (items[0].bilPage === 1) rememberBilFirstPage(bvid, items[0].bilCid);
  renderBil();
  $('#dLib .dr-body').scrollTop = 0;
}

async function bilOpenItem(t, prevView) {
  if (!t) return;
  const st = S.bil;
  const seq = ++st.seq;
  const bvid = bilBvidOf(t);
  if (t.bilPage || !bvid) return playBil(t);
  let info;
  try { info = await window.api.bilView(bvid); } catch {}
  if (seq !== st.seq || S.srcMode !== 'bil' || st.view !== prevView) return;
  if (info?.ok && info.pages?.length > 1) {
    bilShowPages(info, t, prevView);
    return;
  }
  if (info?.ok && info.pages?.length === 1) rememberBilFirstPage(bvid, info.pages[0].cid);
  // 曲库会补写 CID 与分 P 信息，搜索或收藏夹仍保留稿件本身。
  return playBil({ ...t });
}

function bilBack(view) {
  S.bil.seq++;
  S.bil.pages = null;
  S.bil.view = view;
  renderBil();
}

function renderBil() {
  if (S.srcMode !== 'bil') return;
  const list = $('#libList');
  const count = $('#libCount');
  const home = $('#bilHome');
  const st = S.bil;

  if (st.view === 'pages' && st.pages) {
    if (home) home.classList.remove('show');
    const { title, items, prevView } = st.pages;
    count.textContent = '';
    list.innerHTML = backBtn(prevView === 'fav' ? '返回收藏夹' : '返回搜索结果', 'bilpagesback')
      + `<div class="ne-head bil-pages-head">
          <div class="ne-title"><b>${esc(title)}</b><small>${items.length} 个分 P</small></div>
          <button type="button" class="ghost lib-action" data-act="bilpagesload" title="覆盖播放列表并播放第一 P">全部载入播放列表</button>
        </div>`
      + items.map(t => itemHTML(t, null)).join('');
    fillThumbs(list);
    list.onclick = e => {
      if (e.target.closest('[data-act="bilpagesback"]')) { bilBack(prevView); return; }
      if (e.target.closest('[data-act="bilpagesload"]')) {
        for (const t of items) mergeBilPageMetadata(t, resolveTrack(t.path));
        mergeTracks(items, { sort: false, silent: true, autoplay: false });
        plReplace(plNormalize(items.map(plToItem)), title, true);
        return;
      }
      const row = e.target.closest('[data-bil-cid]');
      const t = row && items.find(item => item.bilCid === Number(row.dataset.bilCid));
      if (t && !clickItemAction(e, t)) playBil(t);
    };
    markedEl = null;
    markCurrent();
    return;
  }

  /* 收藏夹条目视图：列表区画条目，顶部面板收起。 */
  if (st.view === 'fav') {
    if (home) home.classList.remove('show');
    const fav = st.fav;
    if (fav.busy && !fav.items.length) {
      list.innerHTML = backBtn('返回收藏夹', 'bilfavback')
        + emptyRow('正在读取「' + esc(fav.title || '收藏夹') + '」…');
      count.textContent = '哔哩哔哩 · 收藏夹';
      list.onclick = e => {
        if (e.target.closest('[data-act="bilfavback"]')) bilBack('idle');
      };
      return;
    }
    if (fav.err && !fav.items.length) {
      list.innerHTML = emptyRow('收藏夹内容加载失败：' + esc(fav.err)
        + backBtn('返回收藏夹', 'bilfavback')
        + ' · <span class="lnk" data-bil-favretry2="1">重试</span>');
      count.textContent = '哔哩哔哩 · 失败';
      list.onclick = e => {
        if (e.target.closest('[data-act="bilfavback"]')) { bilBack('idle'); return; }
        if (e.target.closest('[data-bil-favretry2]')) bilFavPage(1);
      };
      return;
    }
    if (!fav.items.length) {
      list.innerHTML = emptyRow('这个收藏夹是空的。'
        + backBtn('返回收藏夹', 'bilfavback'));
      count.textContent = '哔哩哔哩 · 0 首';
      list.onclick = e => {
        if (e.target.closest('[data-act="bilfavback"]')) bilBack('idle');
      };
      return;
    }
    list.innerHTML = backBtn('返回收藏夹', 'bilfavback')
      + fav.items.map(t => itemHTML(t, null)).join('')
      + (fav.hasMore
        ? `<div class="empty-row"><span class="lnk" data-bil-more="1">${fav.busy ? '正在加载…' : '加载更多'}</span></div>`
        : '');
    fillThumbs(list);
    count.textContent = `${fav.title || '收藏夹'} · 已加载 ${fav.items.length} 首`
      + (fav.hasMore ? ' · 还有更多' : '');
    list.onclick = e => {
      if (e.target.closest('[data-act="bilfavback"]')) { bilBack('idle'); return; }
      const more = e.target.closest('[data-bil-more]');
      if (more) { bilLoadMore(); return; }
      const el = e.target.closest('.item');
      if (!el) return;
      const bvid = el.dataset.bil;
      const t = fav.items.find(x => bilBvidOf(x) === bvid);
      if (t && !clickItemAction(e, t)) bilOpenItem(t, 'fav');
    };
    markedEl = null;
    markCurrent();
    return;
  }

  /* 搜索态（有结果/加载中/失败）时收起首页面板 */
  if (st.view === 'search' || st.view === 'error' || st.busy) {
    if (home) home.classList.remove('show');
  } else {
    /* 空态：先画「我的收藏夹」，下面是搜索引导 */
    renderBilFavs();
  }

  if (st.busy) {
    list.innerHTML = emptyRow('正在搜索哔哩哔哩…');
    count.textContent = '哔哩哔哩';
    list.onclick = null;
    return;
  }
  if (st.view === 'error') {
    list.innerHTML = emptyRow('搜索失败：' + esc(st.err || '未知原因')
      + '<br>检查网络，或换个关键词再试。');
    count.textContent = '哔哩哔哩 · 失败';
    list.onclick = null;
    return;
  }
  if (!st.items.length) {
    list.innerHTML = emptyRow(
      '搜索视频标题、UP 主，或粘贴 BV 号和视频链接。'
    );
    count.textContent = '哔哩哔哩';
    list.onclick = null;
    return;
  }
  list.innerHTML = st.items.map(t => itemHTML(t, null)).join('');
  fillThumbs(list);
  const pinned = st.items.filter(t => t.pinned).length;
  count.textContent = `搜索到 ${st.items.length} 条` + (st.total > st.items.length ? ` / 共 ${st.total}` : '')
    + (pinned ? ` · 置顶 ${pinned} 条` : '')
    + ' · 点击播放或展开分 P';
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const bvid = el.dataset.bil;
    const t = st.items.find(x => bilBvidOf(x) === bvid);
      if (t && !clickItemAction(e, t)) bilOpenItem(t, 'search');
  };
  markedEl = null;
  markCurrent();
}

function mergeBilPageMetadata(t, known) {
  if (t.bilPage && known && known !== t) {
    Object.assign(known, t);
    delete known._searchKey;
  }
}

async function playBil(t) {
  if (!t) return;
  /* 搜索结果里没有 cid，点播放后 cid 会被补进曲目、path 跟着从 bil:BV…:0 变成
   * bil:BV…:<cid>。所以再点同一条时不能只看 path —— 先按 bvid 找回已有曲目，
   * 否则同一条视频会在播放列表里出现两次。已明确的分 P 按完整 path 查找。 */
  const bvid = bilBvidOf(t);
  if (t.bilPage === 1 && queueIndexOf(t.path) < 0 && !resolveTrack(t.path)) {
    const qi = queueIndexOf(bilDefaultId(bvid));
    if (qi >= 0) patchBilCid(qi, qTrack(qi), t.bilCid);
  }
  const known = S.tracks.findIndex(x => t.bilPage ? x.path === t.path
    : isBil(x) && bilBvidOf(x) === bvid && (!x.bilPage || x.bilPage === 1));
  const fresh = known < 0;
  const i = fresh ? addTrack(t) : known;
  if (i < 0) return;
  const track = S.tracks[i];
  mergeBilPageMetadata(t, track);
  const qi = t.bilPage ? queueIndexOf(track.path) : -1;
  if (qi >= 0) {
    const item = plToItem(track);
    plItems()[qi] = item;
    Object.assign(S.q[qi], { item, t: track });
    plSave();
  }
  S.libDirty = true;
  if (fresh) toast(`已加入曲库 · ${t.title}`);
  persistLibrary();
  await playIndex(i);
}

/* ---------------- 哔哩哔哩登录 ----------------
 * 两条路：扫码（默认，不接触账号密码）与手工导入 Cookie（浏览器里已登录过的人
 * 直接复制一行就行）。两者最终都走同一个保存路径：bil:login / bil:qrPoll → 主进程。
 */
let bilQrTimer = 0;
let bilQrToken = 0;

function bilQrStop(hide) {
  clearTimeout(bilQrTimer);
  bilQrTimer = 0;
  bilQrToken++;
  if (hide) {
    const w = $('#bilQrWrap');
    if (w) w.classList.remove('show');
    const img = $('#bilQrShot');
    if (img) img.innerHTML = '';
    /* 关掉主进程里那个隐藏登录窗，不然它会一直挂着 */
    try { window.api.bilQrCancel(); } catch { /* 忽略 */ }
  }
}

function bilQrState(text, bad) {
  const el = $('#bilQrState');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('err', !!bad);
}

async function bilQrStart() {
  const wrap = $('#bilQrWrap');
  const shot = $('#bilQrShot');
  const box = $('#bilQrBox');
  if (!wrap || !shot) return;
  wrap.classList.add('show');
  box.classList.remove('dead');
  shot.innerHTML = '';
  bilQrState('正在获取二维码…');
  bilQrStop(false);

  let r;
  try { r = await window.api.bilQr(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (!r || !r.ok) {
    box.classList.add('dead');
    bilQrState('获取二维码失败：' + ((r && r.error && r.error.message) || '未知原因')
      + ' · 可以改用下面的「导入 Cookie」', true);
    return;
  }
  /* 主进程会返回官方登录页里的二维码位图（data:image/png）；老版本回的是 svg，两种都认 */
  const qrBox = r.qr || r;
  if (qrBox.img) shot.innerHTML = '<div class="qrimg"><img alt="" src="' + qrBox.img + '"></div>';
  else shot.innerHTML = '<div class="qrimg">' + (qrBox.svg || '') + '</div>';
  bilQrState('请用哔哩哔哩手机客户端扫码');
  const token = ++bilQrToken;
  bilQrTimer = setTimeout(() => bilQrPoll(token), 1500);
}

async function bilQrPoll(token) {
  if (token !== bilQrToken) return;
  let r;
  try { r = await window.api.bilQrPoll(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (token !== bilQrToken) return;

  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    if (code === 'BIL_QR_GONE' || code === 'BIL_QR_EXPIRED') {
      bilQrStop(false);
      const box = $('#bilQrBox');
      if (box) box.classList.add('dead');
      bilQrState('二维码已失效（约 3 分钟）· 点「重新获取」', true);
      return;
    }
    bilQrState('轮询失败：' + ((r && r.error && r.error.message) || '未知原因'), true);
    bilQrTimer = setTimeout(() => bilQrPoll(token), 3000);
    return;
  }

  if (r.loggedIn) {
    bilQrStop(true);
    await updateBilNote();
    bilFavsReset();
    await bilEnsureFavs(true);
    toast(`已登录哔哩哔哩${r.nickname ? ' · ' + r.nickname : ''}${r.warning ? '（' + r.warning + '）' : ''}`);
    if (S.srcMode === 'bil') renderBil();
    return;
  }
  if (r.img) {
    const cur = $('#bilQrShot img');
    if (cur && cur.getAttribute('src') !== r.img) cur.setAttribute('src', r.img);
  }
  if (r.state === 'scanned') bilQrState('已扫码，请在手机上确认');
  else if (r.state === 'expired') {
    bilQrStop(false);
    const box = $('#bilQrBox');
    if (box) box.classList.add('dead');
    bilQrState('二维码已失效（约 3 分钟）· 点「重新获取」', true);
    return;
  } else bilQrState('请用哔哩哔哩手机客户端扫码');
  bilQrTimer = setTimeout(() => bilQrPoll(token), 2000);
}

async function bilSaveAuth() {
  const ta = $('#bilCookie');
  const msg = $('#bilMsg');
  const raw = (ta && ta.value || '').trim();
  const say = (t, bad) => { if (msg) { msg.textContent = t; msg.classList.toggle('err', !!bad); } };
  if (!raw) { say('先粘贴 Cookie', true); return; }
  const btn = $('#bilAuthSave');
  if (btn) btn.disabled = true;
  say('正在验证…');
  let r;
  try { r = await window.api.bilLogin(raw); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (btn) btn.disabled = false;

  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    say(code === 'BIL_AUTH_NO_IDENTITY'
      ? '这份 Cookie 里没有 SESSDATA，可能复制的是未登录页面'
      : '保存失败：' + ((r && r.error && r.error.message) || '未知原因'), true);
    return;
  }
  if (ta) ta.value = '';
  S.bil.status = r.status;
  paintBilNote();
  bilFavsReset();
  bilEnsureFavs(true);
  closePops();
  const chk = r.check || {};
  const okVerify = !!chk.ok;
  toast(okVerify
    ? `已登录哔哩哔哩${chk.nickname ? ' · ' + chk.nickname : ''}`
    : 'Cookie 已保存，但这台机器上没能验证通过（可能是网络或 Cookie 已过期）');
  /* 面板已经关了，但这行字留着也有用：下次打开能立刻看出上次是「验过」还是「只存下」 */
  say(okVerify ? `已保存并验证${chk.nickname ? ' · ' + chk.nickname : ''}` : '已保存（未通过验证，检查网络或 Cookie 是否过期）', !okVerify);
  if (S.srcMode === 'bil') renderBil();
}

async function bilLogout() {
  try { await window.api.bilLogout(); } catch {}
  S.bil.status = { loggedIn: false };
  bilFavsReset();
  paintBilNote();
  toast('已退出哔哩哔哩');
  if (S.srcMode === 'bil') renderBil();
}

function renderNet() {
  if (S.srcMode !== 'net') return;
  // 顶部这块面板只在「首页 / 歌单详情」出现；搜索时让位给结果列表
  $('#neHome').classList.toggle('show', S.ne.view !== 'search');
  if (S.ne.view === 'coll' && S.ne.coll) return renderColl();
  if (S.ne.view === 'search') return renderSearch();
  return renderHome();
}

function renderSearch() {
  const list = $('#libList');
  const count = $('#libCount');
  if (S.ne.busy) {
    list.innerHTML = emptyRow('正在搜索…');
    count.textContent = '网易云';
    return;
  }
  if (S.ne.err) {
    list.innerHTML = emptyRow('搜索失败：' + esc(S.ne.err));
    count.textContent = '网易云';
    return;
  }
  if (!S.ne.items.length) {
    list.innerHTML = emptyRow(
      '没有找到匹配的曲目。<br>换个关键词，或清空搜索看你的歌单。'
    );
    count.textContent = '网易云 · 无结果';
    list.onclick = null;
    return;
  }
  list.innerHTML = S.ne.items.map(t => itemHTML(t, null)).join('');
  fillThumbs(list);
  count.textContent = `搜索到 ${S.ne.items.length} 条 · 点击播放并加入曲库`;
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const t = S.ne.items.find(x => String(x.netId) === el.dataset.ne);
    if (t && !clickItemAction(e, t)) playNet(t);
  };
  markedEl = null;
  markCurrent();
}

function renderHome() {
  const box = $('#neHome');
  const list = $('#libList');
  const cnt = $('#libCount');
  const h = S.ne.home;
  const d = h.data;
  const loading = h.status === 'loading' || h.status === 'idle';
  const guest = !!d && !d.loggedIn;
  const expired = guest && !!d.hasCookie;

  list.innerHTML = '';          // 首页不使用下面的曲目列表，清掉搜索/歌单残留
  list.onclick = null;

  // 整页失败（账号接口都没通）：只留一条可读原因 + 重试，不要半截界面
  if (h.status === 'error') {
    box.innerHTML = neMsg('歌单加载失败：' + esc(h.err), '<div class="ne-act"><button class="ghost" data-act="refresh">重试</button></div>');
    cnt.textContent = '网易云';
    return;
  }

  const parts = [];

  // 1) 两个推荐入口：卡片常驻，未登录只是不可点
  parts.push('<div class="ne-sec"><span>推荐</span><em>' + (guest ? '登录后可用' : '') + '</em></div>');
  parts.push('<div class="ne-recs">'
    + '<div class="rec' + (guest ? ' off' : '') + '" data-act="daily">'
    + '<div class="ri">' + ICON_SUN + '</div><div class="rt">每日推荐</div>'
    + '<div class="rd">' + (guest ? '扫码登录后每天更新' : '按你的口味生成 · 每天更新') + '</div></div>'
    + '<div class="rec' + (guest ? ' off' : '') + '" data-act="fm">'
    + '<div class="ri">' + ICON_FM + '</div><div class="rt">私人FM</div>'
    + '<div class="rd">' + (guest ? '扫码登录后可用' : '无限流 · 每次加载一批') + '</div></div>'
    + '</div>');

  // 2) 推荐歌单：公开接口，未登录也能看，所以它单独成败
  const picked = d && d.picked && d.picked.list;
  parts.push('<div class="ne-sec"><span>推荐歌单</span>' + (picked && picked.length ? '<em>' + picked.length + ' 个</em>' : '') + '</div>');
  if (loading) parts.push(skeletonRows(2));
  else if (picked && picked.length) parts.push(picked.map(p => neRow(p, 'picked')).join(''));
  else if (d && d.pickedError) parts.push(neMsg('推荐歌单加载失败：' + esc(d.pickedError.message)));
  else if (d) parts.push(neMsg('暂时没有推荐歌单。'));

  // 3) 我创建的歌单
  const mineList = d && d.mine && d.mine.list;
  parts.push('<div class="ne-sec"><span>我创建的歌单</span>'
    + (mineList ? '<em>' + mineList.length + ' 个</em>' : '')
    + '<button data-act="refresh">刷新</button></div>');

  if (loading) {
    parts.push(skeletonRows(3));
  } else if (guest) {
    parts.push(neMsg(
      expired
        ? '登录已过期，重新扫码后加载你的歌单。'
        : '未登录。扫码后显示这个账号下你创建的歌单、每日推荐和私人FM。',
      neLoginBox
    ));
  } else if (d.mineError) {
    const e = d.mineError;
    const auth = e.code === 'NE_LOGIN_REQUIRED';
    parts.push(neMsg(
      auth ? '登录已过期，重新扫码后加载你的歌单。' : '你的歌单加载失败：' + esc(e.message),
      auth ? neLoginBox : '<div class="ne-act"><button class="ghost" data-act="refresh">重试</button></div>'
    ));
  } else if (mineList && mineList.length) {
    parts.push(mineList.map(p => neRow(p, p.special === 'like' ? 'like' : 'mine')).join(''));
    if (d.mine.subscribed) parts.push('<div class="ne-foot">已隐藏 ' + d.mine.subscribed + ' 个收藏的歌单 · 这里只列你自己创建的</div>');
  } else {
    parts.push(neMsg('这个账号还没有创建歌单，可以在网易云 App 里新建后再刷新。'));
  }

  box.innerHTML = parts.join('');
  cnt.textContent = mineList ? mineList.length + ' 个歌单' : '网易云';
  fillCovers(box);
}

function renderColl() {
  const c = S.ne.coll;
  const box = $('#neHome');
  const list = $('#libList');
  const cnt = $('#libCount');

  box.innerHTML = backBtn('返回歌单', 'back')
    + '<div class="ne-head"><div class="ne-title"><b>' + esc(c.name) + '</b><small>' + esc(c.sub || '') + '</small></div>'
    + (c.kind === 'fm' ? '<button class="ne-mini" data-act="fm">换一批</button>' : '')
    + '</div>';

  if (c.status === 'loading') {
    list.innerHTML = emptyRow('正在读取…');
    list.onclick = null;
    cnt.textContent = '网易云';
    return;
  }
  if (c.status === 'error') {
    const auth = c.err && c.err.code === 'NE_LOGIN_REQUIRED';
    list.innerHTML = emptyRow(auth
      ? '登录已过期，重新扫码后再试。' + neLoginBox
      : '读取失败：' + esc((c.err && c.err.message) || '未知原因') + '<br>返回后重新打开，或稍后再试。');
    list.onclick = null;
    cnt.textContent = '网易云';
    return;
  }
  if (!c.tracks.length) {
    list.innerHTML = emptyRow(c.kind === 'fm' ? '私人FM 这次没有返回曲目，点「换一批」再试。' : '这个歌单是空的。');
    list.onclick = null;
    cnt.textContent = '网易云';
    return;
  }

  list.innerHTML = c.tracks.map(t => itemHTML(t, null)).join('');
  fillThumbs(list);
  cnt.textContent = '点击播放并加入曲库';    // 数量已经在标题下写了，这里不再重复
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const t = c.tracks.find(x => String(x.netId) === el.dataset.ne);
    if (t && !clickItemAction(e, t)) playNet(t);
  };
  markedEl = null;
  markCurrent();
}

const NE_ORIGIN = { like: '我喜欢的音乐', picked: '推荐歌单', mine: '我创建的歌单' };

async function neOpenColl(kind, id, name, origin) {
  const seq = ++S.ne.collSeq;
  S.ne.view = 'coll';
  S.ne.coll = {
    kind, id,
    name: name || (kind === 'daily' ? '每日推荐' : kind === 'fm' ? '私人FM' : '歌单'),
    sub: kind === 'playlist' ? (NE_ORIGIN[origin] || '歌单') : '',
    status: 'loading', err: null, tracks: []
  };
  renderNet();

  let r;
  try {
    if (kind === 'daily') r = await window.api.neDaily();
    else if (kind === 'fm') r = await window.api.neFm(8);
    else r = await window.api.nePlaylist(id);
  } catch (e) { r = { ok: false, error: { code: 'NE_ERROR', message: String((e && e.message) || e) } }; }
  if (seq !== S.ne.collSeq) return;          // 期间返回/又开了别的，旧结果丢掉

  if (!r || !r.ok) {
    S.ne.coll.status = 'error';
    S.ne.coll.err = (r && r.error) || { code: 'NE_ERROR', message: '读取失败' };
    if (S.ne.coll.err.code === 'NE_LOGIN_REQUIRED') {
      // 登录失效：顺手把首页也标成过期，否则用户会以为只是这个歌单坏了
      S.ne.loggedIn = false;
      paintNeNote();
      S.ne.home = { status: 'idle', err: '', data: null };
      neEnsureHome(true);
    }
    renderNet();
    return;
  }

  const tracks = r.tracks || [];
  S.ne.coll.tracks = tracks;
  S.ne.coll.status = 'ready';
  if (kind === 'playlist') {
    S.ne.coll.name = r.name || S.ne.coll.name;
    S.ne.coll.id = r.id || id;
    S.ne.coll.sub = `${r.count || tracks.length} 首 · ${NE_ORIGIN[origin] || '歌单'}`;
  } else if (kind === 'daily') {
    S.ne.coll.sub = `${tracks.length} 首 · ${r.day || '今天'}`;
  } else {
    S.ne.coll.sub = `${tracks.length} 首 · 每次换一批`;
  }
  renderNet();
}

/* 抽屉里所有带 data-act 的元素都从这里派发（首页与列表容器是兄弟节点，
 * 必须在共同父级上委托，否则歌单详情里的按钮会收不到点击）。 */
function onNeAction(e) {
  const el = e.target.closest('[data-act]');
  if (!el || !$('#dLib').contains(el)) return;
  const act = el.dataset.act;

  if (act === 'login') { neGotoLogin(); return; }
  if (act === 'refresh') { neEnsureHome(true); return; }
  if (act === 'back') {
    S.ne.collSeq++;
    S.ne.coll = null;
    S.ne.view = 'home';
    neEnsureHome();
    renderNet();
    return;
  }
  if (act === 'daily' || act === 'fm') {
    const d = S.ne.home.data;
    if (!d) { neEnsureHome(true); return; }            // 还没拿到数据（或刚好失败）
    if (!d.loggedIn) {
      toast('扫码登录后才能用' + (act === 'daily' ? '每日推荐' : '私人FM'));
      neGotoLogin();
      return;
    }
    neOpenColl(act, 0, act === 'daily' ? '每日推荐' : '私人FM', '');
    return;
  }
  if (act === 'pl') {
    const id = Number(el.dataset.id);
    if (!id) return;
    neOpenColl('playlist', id, el.dataset.name || '', el.dataset.origin || 'mine');
  }
}

function neGotoLogin() {
  openDrawer($('#dSet'), 'secAcc');
  if (!qrShown()) setTimeout(qrStart, 80);
}

/** 加入曲库（去重），返回下标；不排序，保持用户点选/歌单的原始顺序 */
function addTrack(t) {
  if (!t || !t.path) return -1;
  const i = S.tracks.findIndex(x => x.path === t.path);
  if (i >= 0) return i;
  trackSearchKey(t);
  S.tracks.push(t);
  S.libIndex.set(t.path, t);        // 队列靠这张表解析曲目，新加的必须立刻可用
  S.libPosIndex.set(t.path, S.tracks.length - 1);
  return S.tracks.length - 1;
}

async function playNet(t) {
  const fresh = !S.tracks.some(x => x.path === t.path);
  const i = addTrack(t);
  if (i < 0) return;
  S.libDirty = true;
  if (S.srcMode === 'local') renderLibrary();
  persistLibrary();
  if (fresh) toast(`已加入曲库 · ${t.title}`);
  await playIndex(i);
}

async function openNeLink() {
  const el = $('#neLink');
  const v = (el.value || '').trim();
  if (!v) { toast('先粘贴链接或 ID'); return; }

  el.disabled = true;
  let r;
  try { r = await window.api.neLink(v); }
  catch (e) { r = { ok: false, error: { message: String(e && e.message || e) } }; }
  if (!r || !r.ok) {
    el.disabled = false;
    toast('链接解析失败：' + ((r && r.error && r.error.message) || '未知原因'));
    return;
  }
  if (!r.link) {
    el.disabled = false;
    toast('没认出链接 · 支持歌曲 / 歌单 / 专辑');
    return;
  }

  if (r.link.kind === 'song') {
    let d;
    try { d = await window.api.neSongs([r.link.id]); }
    catch (e) { d = { ok: false, error: { message: String(e && e.message || e) } }; }
    el.disabled = false;
    if (!d || !d.ok) { toast('读取失败：' + ((d && d.error && d.error.message) || '')); return; }
    if (!d.tracks || !d.tracks.length) { toast('没找到这首歌（可能已下架）'); return; }
    el.value = '';
    await playNet(d.tracks[0]);
    return;
  }

  toast(r.link.kind === 'playlist' ? '正在读取歌单…' : '正在读取专辑…', 0);
  let d;
  try {
    d = r.link.kind === 'playlist'
      ? await window.api.nePlaylist(r.link.id)
      : await window.api.neAlbum(r.link.id);
  } catch (e) { d = { ok: false, error: { message: String(e && e.message || e) } }; }
  el.disabled = false;
  if (!d || !d.ok) { toast('读取失败：' + ((d && d.error && d.error.message) || '')); return; }
  if (!d.tracks || !d.tracks.length) { toast('这个' + (r.link.kind === 'playlist' ? '歌单' : '专辑') + '是空的'); return; }

  el.value = '';
  const n = mergeTracks(d.tracks, { sort: false, silent: true });
  setSource('local');       // 导入后直接看曲库，比自己再切一次顺
  toast(`${r.link.kind === 'playlist' ? '歌单' : '专辑'}「${d.name}」· 共 ${d.count || d.tracks.length} 首${n ? `，新增 ${n} 首` : '，已全部在曲库中'}`, 3200);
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

/* ------------------------------------------------------------------ 播放 */
/*
 * 每次切歌递增一个序号。playIndex 里每一步 await 之后都校验序号，
 * 被后来的请求取代就静默退出 —— 否则旧请求的 play() 会以 AbortError 拒绝，
 * 被当成"无法播放"弹出来（连点下一首时必现）。
 */
let loadSeq = 0;
let errStreak = 0;    // 连续解码失败计数：坏文件跳过去，连续 3 次才停

const HISTORY_PLAY_SECONDS = 15;
let historyPlayback = null;

function prepareHistoryPlayback(track) {
  const previous = track && historyPlayback?.track.path === track.path ? historyPlayback : null;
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
  if (playback?.exclusive !== exclusive || playback.seek || playback.recorded || S.seekDrag) return;
  if (!Number.isFinite(position)) return;
  if (playback.position === null) { playback.position = position; return; }
  const delta = position - playback.position;
  if (delta <= 0) return;
  playback.position = position;
  playback.elapsed += delta;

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
  historyPlayback.position = null;
  historyPlayback.elapsed = 0;
  historyPlayback.recorded = false;
}

function lyricHint(k, ly) {
  return ly?.note || (isNet(k) ? '该曲目暂无歌词' : '暂无歌词 · 同目录放置同名 .lrc 即可');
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
  $('#lyrMatchStatus').textContent = status;
  $('#lyrMatchTr').hidden = !match.preview?.tr;
  $('#lyrMatchSave').disabled = !match.preview || match.pending || match.saving;
  $('#lyrMatchSearch').disabled = match.saving;
  $('#lyrMatchQuery').disabled = match.saving;
  for (const btn of $$('#lyrMatchResults [data-lyr-key]')) {
    btn.disabled = match.saving;
    btn.setAttribute('aria-pressed', String(btn.dataset.lyrKey === match.preview?.key));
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
      title: original ? match.title : query, artist: original ? match.artist : '', duration: match.duration
    });
    if (lyricMatch !== match || request !== match.request) return;
    if (!r?.ok) throw new Error(r?.error?.message || '搜索失败');
    match.items = r.items || [];
    renderLyricCandidates(match);
    status = match.items.length ? '点选候选预览歌词' : '未找到候选，可以修改关键词重搜';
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
    const lyrics = buildLyrics(ly);
    if (!lyrics.some(line => line.text)) throw new Error('该候选没有带时间轴的歌词');
    match.original ||= {
      lyrics: S.lyrics, source: S.lyricSrc, hint: $('#lyrEmptyHint').textContent
    };
    match.preview = { key: item.key, text: ly.text, tr: ly.tr || '' };
    S.lyrics = lyrics;
    S.lyricSrc = (ly.source || item.sourceLabel) + ' · 预览';
    renderLyrics();
    renderFrameOnce();
    renderFmtPopover();
    status = '正在预览 · 保存后下次播放自动加载';
  } catch (e) {
    status = e.message;
  }
  if (lyricMatch !== match || request !== match.request) return;
  match.pending = false;
  paintLyricMatch(match, status);
}

async function saveLyricMatch() {
  const match = lyricMatch;
  if (!match?.preview || match.pending || match.saving || curTrack()?.path !== match.path) return;
  match.saving = true;
  paintLyricMatch(match, '正在保存歌词…');
  const { text, tr } = match.preview;
  let r;
  try {
    r = await window.api.lyricSaveSidecar({ audioPath: match.path, text, tr, saveTr: $('#lyrMatchSaveTr').checked });
    if (!r?.ok) throw new Error(r?.error?.message || '无法保存歌词');
  } catch (e) {
    if (lyricMatch === match) {
      match.saving = false;
      paintLyricMatch(match, '保存失败：' + e.message);
    } else toast('保存歌词失败：' + e.message);
    return;
  }
  if (lyricMatch === match) finishLyricMatch(false);
  lyricPrefetch.delete(match.path);
  lyricPrefetchRevision++;
  const track = curTrack();
  if (track?.path === match.path) {
    const seq = loadSeq;
    try { await readPlaybackLyrics(track, seq, true); }
    catch {
      if (seq === loadSeq) showPlaybackLyrics(track, {
        text, tr: r.trPath ? tr : '', source: r.lrcPath.split(/[\\/]/).pop()
      }, seq, true);
    }
  }
  toast(r.trPath ? '已保存歌词和译文' : '已保存歌词');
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
  if (!isLocalFile(track)) return;
  const pop = $('#popLyrMatch');
  pop._place = placeLyricMatch;
  openPop(pop, anchor);
  if (!pop.classList.contains('show')) return;
  const title = String(track.title || '').trim();
  const artist = String(track.artist || '').trim().replace(/^未知艺人$/, '');
  const query = [title, artist].filter(Boolean).join(' ');
  lyricMatch = {
    path: track.path, title, artist, query, duration: Number(track.duration) || pbDuration(),
    request: 0, items: [], pending: false, saving: false, original: null, preview: null
  };
  const input = $('#lyrMatchQuery');
  input.value = query;
  $('#lyrMatchSaveTr').checked = true;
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
  $('#lyrMatchSave').onclick = () => { void saveLyricMatch(); };
}

/* 「开始播放」同样要有上限。
 *
 * 上游卡住时 audio.play() 的 Promise 既不 resolve 也不 reject —— 媒体元素只发了
 * loadstart + stalled，不会派发 error —— playIndex 就永远停在 await 上：
 * 封面停在「正在加载封面…」、进度条不走，也就是「界面卡在加载态」。
 * 给它一个上限，超时按「加载失败」处理，走和 media error 一样的「跳过并提示」。 */
const PLAY_TIMEOUT = 15000;

function playGuarded(ms = PLAY_TIMEOUT) {
  const p = audio.play();
  p.catch(() => {});          // 超时之后它仍可能 reject（被 pause 打断），先挂个空处理
  let timer = 0;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => {
      const e = new Error('play timeout');
      e.name = 'TimeoutError';   // 和真错误区分开，调用方据此走「跳过」而不是「换格式」
      rej(e);
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function resolvePlaybackInfo(track) {
  try {
    if (isNet(track)) return await window.api.neUrl(netIdOf(track), curQuality());
    if (isBil(track)) return await window.api.bilUrl(bilBvidOf(track), bilCidOf(track));
    return await window.api.resolveQuality(track.path, curQuality());
  } catch (e) {
    return { ok: false, error: { message: e?.message || '暂时无法播放' } };
  }
}

function applyStreamInfo(track, info) {
  if (info.codec) track.codec = info.codec;
  if (info.bitrate) track.bitrate = info.bitrate;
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
  try { result = await findTrackFallbacks(track, id); }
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
async function playAt(qi, opts = {}) {
  if (qi < 0 || qi >= S.q.length) return;
  const k = qTrack(qi);
  if (!k) return skipDead(qi, opts);
  const seq = ++loadSeq;
  const autoplay = opts.autoplay !== false;
  const originalPath = k.path;
  const origId = favoriteId(originalPath);
  const remembered = !opts.ignoreFallback && savedFallback(origId);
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
    info = await resolvePlaybackInfo(k);
    if (seq !== loadSeq) return;
    markTrial(k, info);
    if (S.settings.autoSourceFallback === true && !opts._fbTried && !opts.ignoreFallback && canAutoFallback(k, info)) {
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
  if (!fallback && isLocalFile(k) && needsRgDetail(k)) {
    localDetail = await getTrackDetail(k);
    if (seq !== loadSeq) return;
    mergeTrackRg(k, localDetail);
  }

  if (S.q[qi]?.id !== originalPath) qi = queueIndexOf(originalPath);
  if (qi < 0) return;
  if (!fallback && preflight && !info?.ok) {
    const code = info?.error?.code;
    const reason = code === 'NE_UNAVAILABLE' ? (k.fee === 1 || k.fee === 4 ? '需会员' : '无版权')
      : code === 'BIL_NO_AUDIO' ? '没有可用音轨'
      : code === 'BIL_403' ? '接口被风控'
      : code === 'NE_TIMEOUT' || code === 'BIL_TIMEOUT' ? '网络超时'
      : !isNet(k) && !isBil(k) && info?.error?.message || '暂时无法播放';
    k.unavailable = code === 'E_AUTH_REQUIRED' ? '需重新登录' : reason;
    if (S.settings.playMode === 'shuffle') markShufFail(k.path);
    toast(`无法播放：${k.title}（${opts._fbMemoryFailed ? '已记住的换源失效，原源' : ''}${reason}）`, 3600);
    if (code !== 'E_AUTH_REQUIRED' && S.q.length > 1 && errStreak < 3) {
      errStreak++;
      const ni = stepIndex(1, qi);
      if (ni >= 0) void playAt(ni);
    } else if (S.i === qi) paintMeta();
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
    if (auto || (savedFallback(origId) === remembered && remembered.targetId !== playbackPath)) {
      rememberFallback(origId, playbackTrack);
    }
  }

  sampleCurrentPlaybackHistory();
  if (S.excl.queuedKey) clearGaplessQueue();
  prepareHistoryPlayback(k);
  finishLyricMatch(false);
  S.i = qi;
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
    let exclPath = playbackPath;
    let er = null;
    let loadGain;
    if (!isLocalFile(playbackTrack)) {
      if (window.api && window.api.exclStreamUrl) {
        try {
          const sr = await window.api.exclStreamUrl(playbackPath, playbackTrack.codec || '');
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
          volume: S.settings.volume,
          muted: !!S.settings.muted,
          rgGain: playbackRg(k, true).gain
        };
        er = await window.api.exclLoad({
          path: exclPath,
          deviceId: S.settings.exclusiveDeviceId || '',
          ...loadGain,
          autoplay,
          seekTo: seekToVal
        });
      } catch (e) {
        er = { ok: false, code: 'IPC_ERR', message: String((e && e.message) || e) };
      } finally {
        exclusiveLoads--;
      }
    }
    if (seq !== loadSeq) return;
    if (er && er.ok) {
      usedExcl = true;
      S.excl.active = true;
      S.excl.playing = !!autoplay;
      S.excl.resumeAt = 0;
      S.excl.queuedKey = '';
      S.excl.queuedIndex = -1;
      S.excl.queuedCompatible = false;
      S.excl.pos = Number.isFinite(Number(er.pos)) ? Number(er.pos) : seekToVal;
      S.excl.dur = Number(er.duration) || Number(playbackTrack.duration) || 0;
      S.excl.info = er;
      if (loadGain && (loadGain.volume !== S.settings.volume || loadGain.muted !== !!S.settings.muted
          || loadGain.rgGain !== playbackRg(k, true).gain)) applyPlaybackGain();
      armHistoryPlayback(true, S.excl.pos);
      errStreak = 0;
      clock.stalled = false;
      prevPct = -1;
      prevSec = -1;
      prevDurSec = -1;
      S.playing = !!autoplay;
      syncPlayIcon();
      syncClock();
      renderFrameOnce();
      if (autoplay) {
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
    const url = await window.api.mediaUrl(playbackPath);
    if (seq !== loadSeq) return;

    armHistoryPlayback(false, 0);
    audio.src = url;
    audio.load();
    prevPct = -1;
    prevSec = -1;
    prevDurSec = -1;
    renderFrameOnce();
    audio.volume = sharedPlaybackVolume(k);
    audio.muted = !!S.settings.muted;
    // 共享与独占互换时也要恢复播放头，等到元数据可用再定位。
    const seekTo = Number(opts.seekTo);
    if (Number.isFinite(seekTo) && seekTo > 0) {
      const apply = () => {
        if (seq !== loadSeq) return;
        try { audio.currentTime = Math.min(seekTo, Math.max(0, (audio.duration || 0) - 0.5)); } catch {}
        syncClock();
        updateLyric();
      };
      if (audio.readyState >= 1) apply();
      else audio.addEventListener('loadedmetadata', apply, { once: true });
    }
    if (!autoplay) {
      S.playing = false;
      syncPlayIcon();
    } else try {
      await playGuarded();
      if (seq !== loadSeq) return;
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

  if (auto) toast(`原源受限，已自动换源至 ${USER_LIST_SOURCES[sourceOf(playbackPath)]}（${playbackTrack.title}）`);
  else if (!fallback && k.trial && !opts.ignoreFallback && (opts._fbTried || opts._fbMemoryFailed)) {
    toast('当前为试听片段，未找到更佳完整源，可在音质面板手动换源', 3600);
  } else if (opts._fbMemoryFailed) toast('已记住的换源暂不可用，已回到原源', 3200);

  // 封面 + 主色（每步都要确认自己还是"当前"的那次请求）
  try {
    let art = null;
    if (net || bilT) {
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
      if (!fallback && detail.duration && detail.duration !== k.duration) {
        k.duration = detail.duration;
        S.libDirty = true;
        updateRowDuration(k);
      }
      art = detail.cover || null;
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
    await readPlaybackLyrics(k, seq);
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

function mergeTrackRg(track, detail) {
  if (!detail?.path || detail.error) return false;
  rgDetailsRead.add(track);
  if (['tg', 'tp', 'ag', 'ap'].every(key => track.rg?.[key] === detail.rg?.[key])) return false;
  if (detail.rg) track.rg = detail.rg;
  else delete track.rg;
  S.libDirty = true;
  return true;
}

function prefetchTrackDetail(track) {
  let request = detailPrefetch.get(track.path);
  if (!request) {
    const { mtimeMs, size } = track;
    request = window.api.trackDetail(track.path).then(detail =>
      mtimeMs === track.mtimeMs && size === track.size ? detail : {});
    putPrefetch(detailPrefetch, track.path, request);
  }
  return request;
}

function getTrackDetail(track) {
  const request = prefetchTrackDetail(track);
  detailPrefetch.delete(track.path);
  return request.catch(() => ({}));
}

function showPlaybackLyrics(track, ly, seq, atPosition, lyrics = buildLyrics(ly)) {
  const source = ly?.source || '';
  if (lyricMatch?.path === track.path && lyricMatch.preview) {
    lyricMatch.original = { lyrics, source, hint: lyricHint(track, ly) };
    return;
  }
  S.lyrics = lyrics;
  S.lyricSrc = source;
  setLyrHint(track, ly);
  renderLyrics();
  if (atPosition) renderFrameOnce();
  else {
    window.P2?.syncDlyr();
    if (lyrics.length && !isPlayerWindowBackground()) {
      setTimeout(() => { if (seq === loadSeq && S.lyrics === lyrics && !isPlayerWindowBackground()) centerLine(0); }, 60);
    }
  }
  renderFmtPopover();
}

async function readPlaybackLyrics(track, seq, atPosition = false) {
  const request = ++lyricReadSeq;
  const cached = lyricPrefetch.get(track.path);
  lyricPrefetch.delete(track.path);
  const current = () => seq === loadSeq && request === lyricReadSeq;
  let ly = cached || await window.api.trackLyric(track.path).catch(() => null);
  if (!current()) return;
  let lyrics = buildLyrics(ly);
  const target = activeFallbackOf(track)?.targetId;
  if (target && !lyrics.length) {
    const alternative = await window.api.trackLyric(target).catch(() => null);
    if (!current()) return;
    const lines = buildLyrics(alternative);
    if (lines.length) { ly = alternative; lyrics = lines; }
  }
  showPlaybackLyrics(track, ly, seq, atPosition, lyrics);
}

function prefetchLyrics(track) {
  if (lyricPrefetch.has(track.path) || isBil(track) || !window.api?.trackLyric) return;
  const revision = lyricPrefetchRevision;
  window.api.trackLyric(track.path).then(ly => {
    if (revision === lyricPrefetchRevision) putPrefetch(lyricPrefetch, track.path, ly);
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
  const nxt = fallbackTrackFrom(savedFallback(favoriteId(nextTrack.path)), nextTrack) || nextTrack;
  if (isNet(nxt)) {
    const nid = netIdOf(nxt);
    if (nid && window.api.neUrl) window.api.neUrl(nid, S.settings.quality).catch(() => {});
    if (nxt.coverUrl) loadArt(nxt).catch(() => {});
  } else if (isBil(nxt)) {
    const bv = bilBvidOf(nxt);
    if (bv && window.api.bilUrl) window.api.bilUrl(bv, bilCidOf(nxt)).catch(() => {});
    if (nxt.coverUrl) loadArt(nxt).catch(() => {});
  } else if (/^(kg|qq):/.test(String(nxt.path))) {
    if (window.api.accMeta) window.api.accMeta(nxt.path, nxt.albumMid || albumMidOf(nxt, 'qq')).catch(() => {});
  } else if (!detailPrefetch.has(nxt.path) && window.api && window.api.trackDetail) {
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
  if (!S.excl?.active || exclusiveLoads || !S.settings?.usbExclusive || !S.settings.gapless) return false;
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
    if (needsRgDetail(nxt)) {
      const detail = await request.catch(() => null);
      if (!isCurrent()) return false;
      mergeTrackRg(nxt, detail);
    } else {
      request.then(detail => {
        if (isCurrent() && mergeTrackRg(nxt, detail)) applyPlaybackGain();
      }).catch(() => {});
    }
  } else if ((isNet(nxt) || isBil(nxt)) && nxt.coverUrl) {
    loadArt(nxt).catch(() => {});
  }

  let targetPath = nxt.path;
  if (!isLocalFile(nxt)) {
    if (!window.api.exclStreamUrl) {
      if (isCurrent()) clearGaplessQueue();
      return false;
    }
    const sr = await window.api.exclStreamUrl(nxt.path, nxt.codec || '').catch(() => null);
    if (!sr || !sr.ok || !sr.url || !isCurrent()) return false;
    targetPath = sr.url;
  }

  const qr = await window.api.exclQueueNext({
    path: targetPath, trackId: qKey, rgGain: playbackRg(nxt, true).gain
  }).catch(() => null);
  if (!isCurrent()) return false;
  S.excl.queuedCompatible = !!(qr && qr.ok && qr.compatible);
  if ($('#popFmt') && $('#popFmt').classList.contains('show')) renderFmtPopover();
  return S.excl.queuedCompatible;
}

async function handleGaplessAdvanced(ev) {
  if (!S.excl?.active || exclusiveLoads || !S.excl.queuedKey) return;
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
    if (net || bilT) {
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
        art = detail.cover || null;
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

  await Promise.allSettled([refreshArt(), readPlaybackLyrics(k, seq)]);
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
  $('#icPlay').style.display = S.playing ? 'none' : 'block';
  $('#icPause').style.display = S.playing ? 'block' : 'none';
  syncTaskbarState();
  if (window.P2) window.P2.syncPlay();
  syncRhythm();
}

function togglePlay() {
  if (!S.q.length) { toast(S.settings.playlist.length ? '播放列表里的歌都不在曲库了' : '播放列表是空的 · 先去「选择歌单」或「插入歌曲」'); return; }
  if (S.i < 0) { playAt(0); return; }
  if (S.excl && S.excl.active) {
    if (S.playing) {
      S.excl.pos = clockNow(performance.now());
      S.excl.playing = false;
      S.playing = false;
      syncPlayIcon();
      stopFrame();
      renderFrameOnce();
      window.api.exclPause().catch(() => {});
      persistPos(true);
      return;
    }
    const dur = pbDuration();
    if (dur > 0 && pbTime() >= dur - 0.05) S.excl.pos = 0;
    window.api.exclPlay().then(r => {
      if (r && r.ok) {
        S.excl.playing = true;
        S.playing = true;
        syncPlayIcon();
        syncClock();
        startFrame();
      } else {
        toast((r && r.message) || '独占播放恢复失败');
      }
    }).catch(() => {});
    return;
  }
  if (!audio.src && S.i >= 0) {
    const resumeAt = S.excl && Number(S.excl.resumeAt) > 0 ? Number(S.excl.resumeAt) : 0;
    playAt(S.i, { autoplay: true, seekTo: resumeAt });
    return;
  }
  const targetVol = sharedPlaybackVolume();
  if (S.playing) {
    cancelAudioFade();
    if (audio.muted || isPlayerWindowBackground() || targetVol <= 0.001) { audio.pause(); return; }
    S.playing = false;
    syncPlayIcon();
    fadeAudioTo(0, FADE_MS, () => {
      audio.pause();
      audio.volume = sharedPlaybackVolume();
    });
    return;
  }
  cancelAudioFade();
  if (audio.ended) audio.currentTime = 0;
  const useFade = !audio.muted && !isPlayerWindowBackground() && targetVol > 0.001;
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
  const shuffleIndex = mode === 'shuffle' ? (dir < 0 ? shufBack() : shufNext()) : -1;
  return computeStepIndex(n, from, dir, mode, { shuffleIndex });
}

/* 队列行指向一首曲库里没有的歌时（本地文件删了 / 挪走了）：
 * 随机模式必须继续「随机」找下一首，不能按列表顺序往后扫 —— 顺序扫描会反复落到
 * 同一批可播的邻居上，听感就是「在两三首之间来回跳」。顺序模式才按列表往下找，
 * 最多绕一圈；都找不到就停下并说明，不要静默卡住。 */
async function skipDead(qi, opts) {
  const n = S.q.length;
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
function plInsertAfterCurrent(t) {
  const item = plToItem(t);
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

function next() {
  const i = stepIndex(1);
  if (i >= 0) playAt(i);
  else if (S.settings.playMode === 'seq' && S.q.length) toast('已经是最后一首');
}
function prev() {
  if (!S.q.length) { toast('播放列表是空的'); return; }
  if (S.i >= 0 && pbTime() > 3) { pbSeek(0); return; }
  const i = stepIndex(-1);
  if (i >= 0) playAt(i);
  else if (S.settings.playMode === 'seq') toast('已经是第一首');
}

/* 播放模式：三态一键循环 seq → one → shuffle → seq。
 * 切模式只改偏好，不碰 audio.src / 不 seek / 不动 S.i，所以不会打断播放。 */
function cycleMode() {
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
function persistPos(force) {
  const k = curTrack();
  if (!k) {
    S.settings.playPos = null;
    if (force && window.api && window.api.setPlayPos) window.api.setPlayPos(null);
    return;
  }
  const now = performance.now();
  if (!force && now - posClock < 5000) return;
  posClock = now;
  const pos = { id: k.path, t: pbTime(), at: Date.now() };
  S.settings.playPos = pos;
  // 播放中每 5 秒只异步落盘极小的 playpos.json，不再重写整份 settings.json；
  // 暂停 / 播完 / 显式 force 时同步落进 settings.json，兼顾性能与既有契约。
  if (window.api && window.api.setPlayPos) window.api.setPlayPos(pos);
  if (force) saveSettings();
}

/* 启动时把播放头摆到上次的位置，但不出声：自动播放会跟用户的预期打架，
 * 也容易和系统媒体控件抢焦点。 */
function restorePos() {
  if (!S.q.length) { S.i = -1; return; }
  const pos = S.settings.playPos;
  let qi = pos && pos.id ? queueIndexOf(pos.id) : -1;
  const seekTo = qi >= 0 ? (Number(pos.t) || 0) : 0;
  if (qi < 0) qi = 0;
  return playAt(qi, { autoplay: false, seekTo });
}

/* 读不到设置（磁盘只读 / IPC 异常）时的兜底：界面必须能开，不能因为一份配置白屏 */
const FALLBACK_SETTINGS = {
  theme: 'auto', volume: 0.78, sinkId: '', muted: false,
  lat: 31.2304, lon: 121.4737, city: '上海', globalKeys: true, quality: 'exhigh',
  lyricTrans: true, autoCheckUpdate: true, playlist: [], playMode: 'seq', playPos: null,
  usbExclusive: false, exclusiveDeviceId: '', gapless: false,
  replayGain: 'off', rgPreamp: 0, rgBypassBitPerfect: true, watchDirs: [], autoSyncDirs: true, autoSourceFallback: false
};

function seek(delta) {
  const d = pbDuration();
  // 没有曲目时 duration 是 NaN：clamp(…, 0, NaN) 还是 NaN，写进 currentTime 会抛
  // InvalidStateError，方向键就变成「按一下就报错」。
  if (!Number.isFinite(d) || d <= 0) return;
  const t = pbTime();
  pbSeek(clamp(t + delta, 0, d));
}

/* ------------------------------------------------------------------ 输出设备 */
async function loadDevices() {
  if (S.settings && S.settings.usbExclusive && window.api && window.api.exclDevices) {
    let res = null;
    try { res = await window.api.exclDevices(); } catch { res = null; }
    const devs = (res && res.ok && Array.isArray(res.devices)) ? res.devices : [];
    S.excl.devices = devs;
    const list = $('#devList');
    let curId = S.settings.exclusiveDeviceId || '';
    if (!curId && devs.length) {
      const def = devs.find(d => d.isUsb) || devs.find(d => d.isDefault) || devs[0];
      curId = def ? def.id : '';
    }
    if (!devs.length) {
      list.innerHTML = '<div class="pop-row"><span>未发现 WASAPI 输出设备</span></div>';
    } else {
      list.innerHTML = devs.map((d) => {
        const badges = (d.isUsb ? '<span class="dev-tag">USB</span>' : '')
          + (d.isDefault ? '<span class="dev-tag">默认</span>' : '');
        const on = d.id === curId;
        return `<div class="pop-row" data-id="${esc(d.id)}" data-name="${esc(d.name)}"><span>${esc(d.name)}${badges}</span><span>${on ? '✓' : ''}</span></div>`;
      }).join('');
      $$('#devList .pop-row').forEach(el => {
        el.onclick = async () => {
          const id = el.dataset.id || '';
          const name = el.dataset.name || '系统默认';
          S.settings.exclusiveDeviceId = id;
          S.excl.deviceName = name;
          saveSettings();
          $('#setDev').textContent = name;
          toast('独占输出目标：' + name);
          loadDevices();
          closePops();
          const cur = curTrack();
          if (cur && S.i >= 0 && isExclEligible(cur)) {
            const wasPlaying = !pbPaused();
            const at = pbTime();
            await playAt(S.i, { autoplay: wasPlaying, seekTo: at });
          }
        };
      });
    }
    $('#devNote').textContent = devs.length
      ? 'USB 独占模式直接枚举 Windows WASAPI 硬件端点，按曲目原生采样率直通；独占期间其他应用无法通过该设备发声。'
      : '未发现可用的 WASAPI 音频端点。';
    const curDev = devs.find(d => d.id === curId) || devs.find(d => d.isDefault);
    S.excl.deviceName = curDev ? curDev.name : '默认音频端点';
    $('#setDev').textContent = S.excl.deviceName;
    return;
  }

  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    S.devices = all.filter(d => d.kind === 'audiooutput');
  } catch { S.devices = []; }
  const list = $('#devList');
  if (!S.devices.length) {
    list.innerHTML = '<div class="pop-row"><span>未发现输出设备</span></div>';
  } else {
    list.innerHTML = S.devices.map((d, i) =>
      `<div class="pop-row" data-id="${esc(d.deviceId)}"><span>${esc(d.label || '输出设备 ' + (i + 1))}</span><span>${d.deviceId === (S.settings.sinkId || '') ? '✓' : ''}</span></div>`
    ).join('');
    $$('#devList .pop-row').forEach(el => {
      el.onclick = async () => {
        const id = el.dataset.id;
        try {
          if (rhythm.context) await rhythm.context.setSinkId(id || '');
          else await audio.setSinkId(id || '');
          S.settings.sinkId = id;
          saveSettings();
          $('#setDev').textContent = el.firstChild.textContent;
          toast('已切换到 ' + el.firstChild.textContent);
          loadDevices();
          closePops();
        } catch (e) { toast('切换失败：' + e.message); }
      };
    });
  }
  $('#devNote').textContent = S.devices.length
    ? '设备列表与切换由 Chromium 的 setSinkId 完成，是真实路由；采样率与独占模式可在设置中开启「USB 独占」接管。'
    : '系统未暴露输出设备。';
  const cur = S.devices.find(d => d.deviceId === S.settings.sinkId);
  $('#setDev').textContent = cur ? cur.label : '系统默认';
}

async function toggleUsbExclusive(want) {
  const on = !!want;
  if (on && window.api && window.api.exclStatus) {
    const st = await window.api.exclStatus().catch(() => null);
    if (!st || !st.available) {
      toast('未找到 WASAPI 独占音频引擎，无法开启 USB 独占');
      S.settings.usbExclusive = false;
      syncToggles();
      return;
    }
    if (!S.settings.exclusiveDeviceId && window.api.exclDevices) {
      const dr = await window.api.exclDevices().catch(() => null);
      const devs = (dr && dr.ok && Array.isArray(dr.devices)) ? dr.devices : [];
      const pick = devs.find(d => d.isUsb) || devs.find(d => d.isDefault) || devs[0];
      if (pick) S.settings.exclusiveDeviceId = pick.id;
    }
  }
  S.settings.usbExclusive = on;
  syncToggles();
  saveSettings();
  await loadDevices();

  const cur = curTrack();
  if (cur && S.i >= 0 && isExclEligible(cur)) {
    const wasPlaying = !pbPaused();
    const at = pbTime();
    await playAt(S.i, { autoplay: wasPlaying, seekTo: at });
  } else if (!on) {
    deactivateExclusive(true);
  }
  renderFmtPopover();
  toast(on ? '已开启 USB 独占（本地与在线音源直通）' : '已关闭 USB 独占，恢复系统混音');
}

/* ------------------------------------------------------------------ 弹层 */
function closePops() {
  finishLyricMatch();
  closePlaylistPicker();
  closeFmtFallback();
  $$('.pop').forEach(p => {
    p.classList.remove('show');
    if (popRO) popRO.unobserve(p);
  });
  // 播放列表入口的高亮与内部页签跟着一起复位：下次打开总是从列表页开始
  const btn = $('#btnPl');
  if (btn) btn.classList.remove('open');
  PL.view = 'list';
  PL.ask = null;
}

/* 弹层尺寸不是常量：字体加载完成后文字会变宽，内容超高又多出一条滚动条。
 * 只在打开那一刻算一次位置，就会出现「右边贴着窗口」或者「底部出屏」。
 * 所以用 ResizeObserver 盯住面板本身，尺寸一变就重新贴边。 */
let popRO = null;

function placePop(pop) {
  const anchor = pop._anchor;
  if (!anchor || !pop.classList.contains('show')) return;
  if (typeof pop._place === 'function') { pop._place(pop, anchor); return; }   // 自定义贴边（播放列表）
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  /* 用 clientWidth/Height 而不是 innerWidth/Height：后者含页面纵向滚动条的宽度，
   * 面板会正好压在滚动条下面（最右边 12px 被吃掉，看着像被窗口切掉了）。 */
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const left = clamp(r.left + r.width / 2 - w / 2, 12, Math.max(12, vw - w - 12));

  let top = r.top - h - 10;
  if (top < 70) top = r.bottom + 10;          // 上面放不下就翻到下方
  // 面板比窗口还高时，上面两步都会把 top 推到屏幕外；这里再夹一次，
  // 配合 .pop 的 max-height + overflow，窗口再小也能完整看到面板内容。
  top = clamp(top, 12, Math.max(12, vh - h - 12));

  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

/* 播放列表的贴边规则和其它弹层不同：左对齐到入口按钮，底边压在整个控制栏之上，
 * 这样面板再长也不会盖住播放键与进度条（歌词区是临时被盖一下，点条目就关）。 */
function placePl(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const ctrl = $('.ctrl');
  const footTop = (ctrl ? ctrl.getBoundingClientRect().top : r.top) - 12;
  pop.style.left = clamp(r.left, 12, Math.max(12, vw - w - 12)) + 'px';
  pop.style.top = clamp(footTop - h, 12, Math.max(12, vh - h - 12)) + 'px';
}

function openPop(pop, anchor) {
  const wasOpen = pop.classList.contains('show');
  closePops();
  if (wasOpen) return;
  pop.classList.add('show');
  pop._anchor = anchor;
  placePop(pop);                              // 先摆一次，再交给 ResizeObserver 兜后续尺寸变化
  if (!popRO) {
    /* 回调里直接改 left/top 会触发下一轮布局，Chromium 会报
     * 「ResizeObserver loop completed with undelivered notifications」——
     * 挪到下一帧改就绕开了这个自反馈。 */
    popRO = new ResizeObserver(list => {
      for (const e of list) {
        const p = e.target;
        if (p._raf) continue;
        p._raf = requestAnimationFrame(() => { p._raf = 0; placePop(p); });
      }
    });
  }
  popRO.observe(pop);
}
function closeDrawers() {
  cancelKeyRecording();
  closePlaylistPicker();
  const restoreSettingsFocus = $('#dSet').contains(document.activeElement);
  $$('.drawer').forEach(d => d.classList.remove('show'));
  $('#scrim').classList.remove('show');
  qrStop();                       // 抽屉一关就不再轮询，别让请求在后台空转
  if (restoreSettingsFocus) $('#btnSet').focus();
}
function showSettingsPane(secId) {
  const panes = $$('#popSet .set-pane');
  const target = panes.find(pane => pane.dataset.pane === secId);
  if (!target) return false;
  if (secId !== 'secPlay') cancelKeyRecording();
  const focusedNav = $('#setNav button:focus');
  if (focusedNav && focusedNav.dataset.sec !== secId) focusedNav.blur();
  for (const pane of panes) pane.classList.toggle('active', pane === target);
  for (const button of $$('#setNav button[data-sec]')) {
    const active = button.dataset.sec === secId;
    button.classList.toggle('on', active);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  $('#setBody').scrollTop = 0;
  return true;
}
function openDrawer(el, settingsPane) {
  closeDrawers();
  el.classList.add('show');
  $('#scrim').classList.add('show');
  if (el.id === 'dLib') {
    renderLibrary();
    if (S.srcMode === 'net') neEnsureHome();     // 抽屉一开就先把歌单准备好，别等看到空白再加载
    setTimeout(() => $('#q').focus(), 120);
  }
  // 设置重新打开时，如果二维码面板还开着就换一张新码：旧 key 很可能已经过期
  else if (el.id === 'dSet') {
    if (settingsPane) showSettingsPane(settingsPane);
    if (!$('#popSet .set-pane.active')) showSettingsPane('secTheme');
    $('#setNav .on').focus();
    if (qrShown()) setTimeout(qrStart, 60);
    /* 重启后是「先恢复凭证、后补验」：这一段回来时设置面板往往已经画过了，
     * 所以打开面板就再取一次状态，否则会一直显示上一次的「未登录」。 */
    updateBilNote();
    if (S.srcMode === 'bil') bilEnsureFavs();
    /* 播放账号（QQ 音乐 App / 酷狗）：面板是懒挂载的，第一次打开设置才建卡片 */
    if (window.AccountPanel) window.AccountPanel.mount($('#accCards'));
    cacheRefresh().catch(() => {});
  }
}

/* ------------------------------------------------------------------ 设置 */
let saveTimer = null;
function saveSettings() {
  if (backupState.importing) { backupState.settingsDeferred = true; return; }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    window.api.setSettings(S.settings);
  }, 200);
}
/* 关窗口时把防抖窗口里还没落盘的那一笔补上 */
function flushSettings() {
  clearTimeout(saveTimer);
  sampleCurrentPlaybackHistory();
  clearTimeout(listsSaveTimer);
  if (S.listsDirty && !backupState.importing) {
    try { if (window.api.setUserListsSync(userListsSnapshot())) S.listsDirty = false; } catch {}
  }
  if (!backupState.importing) {
    try { window.api.setSettingsSync(S.settings); } catch {}
  }
  if (S.libDirty) {
    S.libDirty = false;
    try { window.api.setLibrarySync(S.tracks.map(stripHeavy)); } catch {}
  }
}

const keyNames = {
  control: 'Ctrl', left: '←', right: '→', up: '↑', down: '↓', space: '空格'
};
const acceleratorKeys = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
  ' ': 'Space', '+': 'Plus', AudioVolumeUp: 'VolumeUp', AudioVolumeDown: 'VolumeDown',
  AudioVolumeMute: 'VolumeMute', MediaPlayPause: 'MediaPlayPause', MediaStop: 'MediaStop',
  MediaTrackNext: 'MediaNextTrack', MediaTrackPrevious: 'MediaPreviousTrack',
  MediaNextTrack: 'MediaNextTrack', MediaPreviousTrack: 'MediaPreviousTrack'
};
const modifierKeys = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'Super']);
const formatKey = accel => accel
  ? accel.split('+').map(part => keyNames[part.toLowerCase()] || part).join(' + ') : '未设置';
let recordingKey = '';
let capturedKey = '';
let registeringKeys = false;

function renderKeySettings() {
  for (const chip of $$('.keychip[data-key-id]')) {
    const id = chip.dataset.keyId;
    const recording = id === recordingKey;
    chip.classList.toggle('recording', recording);
    chip.setAttribute('aria-pressed', String(recording));
    chip.textContent = recording ? '按下快捷键 · Esc 取消' : formatKey(S.settings.keyMap[id]);
  }
}

function setKeyStatus(text, error = false) {
  const status = $('#keyState');
  status.textContent = text;
  status.classList.toggle('err', error);
}

async function requestKeyRegistration(keyMap) {
  if (!S.settings.globalKeys) {
    await window.api.clearKeys();
    return { total: 0, failed: [] };
  }
  const list = Object.entries(keyMap).filter(([, accel]) => accel).map(([id, accel]) => ({ id, accel }));
  return window.api.registerKeys(list, true);
}

async function registerGlobalKeys(keyMap = S.settings.keyMap, changedId = '') {
  if (registeringKeys) return;
  const oldMap = S.settings.keyMap;
  const oldGlobal = S.settings.globalKeys;
  registeringKeys = true;
  setKeyStatus('正在注册');
  try {
    let result = await requestKeyRegistration(keyMap);
    if (S.settings.globalKeys !== oldGlobal
        || Object.keys(oldMap).some(id => S.settings.keyMap[id] !== oldMap[id])) return;
    const rejected = result.failed.find(item => item.id === changedId);
    if (rejected) {
      result = await requestKeyRegistration(oldMap);
      toast(`无法注册 ${formatKey(rejected.accel)}，可能已被系统或其他软件占用`);
    } else if (keyMap !== oldMap) {
      S.settings.keyMap = keyMap;
      saveSettings();
    }
    const failed = result.failed;
    if (!S.settings.globalKeys) setKeyStatus('已关闭');
    else if (!result.total) setKeyStatus('未设置');
    else if (!failed.length) setKeyStatus('已注册');
    else {
      setKeyStatus(`${failed.length} 个键位注册失败`, true);
      if (!rejected) toast('快捷键注册失败：' + failed.map(item => formatKey(item.accel)).join('、'));
    }
  } catch {
    if (keyMap !== oldMap) {
      try { await requestKeyRegistration(oldMap); } catch {}
    }
    setKeyStatus('注册失败', true);
    toast('暂时无法注册快捷键');
  } finally {
    registeringKeys = false;
    renderKeySettings();
  }
}

function cancelKeyRecording() {
  if (!recordingKey) return;
  recordingKey = '';
  renderKeySettings();
  void registerGlobalKeys();
}

function keyEventAccelerator(e, modifiers) {
  const key = e.key;
  const main = (Object.hasOwn(acceleratorKeys, key) ? acceleratorKeys[key] : '')
    || (/^[a-z\d]$/i.test(key) ? key.toUpperCase() : '')
    || (/^Digit\d$/.test(e.code) ? e.code.slice(-1) : '')
    || (/^(F(?:[1-9]|1[0-2])|Backspace|Delete|Enter|Tab|Home|End|PageUp|PageDown|Insert|[\x21-\x7e])$/.test(key) ? key : '')
    || (/^Key[A-Z]$/.test(e.code) ? e.code.slice(-1) : '');
  return main ? [...modifiers, main].join('+') : '';
}

function bindKeySettings() {
  renderKeySettings();
  const master = $('#swKeys');
  master.classList.toggle('on', !!S.settings.globalKeys);
  master.onclick = () => {
    if (registeringKeys) return;
    recordingKey = '';
    S.settings.globalKeys = !S.settings.globalKeys;
    master.classList.toggle('on', S.settings.globalKeys);
    renderKeySettings();
    void registerGlobalKeys();
    saveSettings();
  };
  $('#btnKeysReset').onclick = () => {
    if (registeringKeys) return;
    recordingKey = '';
    renderKeySettings();
    void registerGlobalKeys({ ...M7Settings.DEFAULT_KEY_MAP });
  };
  for (const chip of $$('.keychip[data-key-id]')) {
    chip.onclick = () => {
      if (registeringKeys) return;
      const id = chip.dataset.keyId;
      if (recordingKey === id) { cancelKeyRecording(); return; }
      if (!recordingKey && S.settings.globalKeys) {
        // 释放本应用当前的组合键，让按键能到达录制控件。
        window.api.clearKeys().catch(cancelKeyRecording);
      }
      recordingKey = id;
      renderKeySettings();
      setKeyStatus('录制中');
    };
  }
  window.addEventListener('blur', () => {
    capturedKey = '';
    cancelKeyRecording();
  });
  window.addEventListener('keyup', e => {
    if (!capturedKey || capturedKey !== (e.code || e.key)) return;
    capturedKey = '';
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  window.addEventListener('keydown', e => {
    const physicalKey = e.code || e.key;
    if (!recordingKey && (!capturedKey || capturedKey !== physicalKey)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!recordingKey || e.repeat || e.isComposing) return;
    capturedKey = physicalKey;
    if (e.key === 'Escape') { cancelKeyRecording(); return; }
    if (modifierKeys.has(e.key)) return;
    const modifiers = [];
    if (e.ctrlKey) modifiers.push('Control');
    if (e.altKey) modifiers.push('Alt');
    if (e.shiftKey) modifiers.push('Shift');
    if (e.metaKey) modifiers.push('Super');
    const disable = !modifiers.length && (e.key === 'Backspace' || e.key === 'Delete');
    const accel = modifiers.length ? keyEventAccelerator(e, modifiers) : '';
    if (!disable && !accel) { toast('请按下修饰键与一个可用主键'); return; }
    const id = recordingKey;
    const conflict = accel && Object.keys(S.settings.keyMap).find(other =>
      other !== id && S.settings.keyMap[other].toLowerCase() === accel.toLowerCase());
    if (conflict) {
      const chip = $(`.keychip[data-key-id="${conflict}"]`);
      const label = document.getElementById(chip.getAttribute('aria-labelledby')).textContent;
      toast(`与“${label}”冲突`);
      return;
    }
    recordingKey = '';
    renderKeySettings();
    void registerGlobalKeys({ ...S.settings.keyMap, [id]: accel }, id);
  }, true);
}

/* ------------------------------------------------------------------ 导入 */
const stripHeavy = t => {
  // 封面和当前流的状态都属于本次会话，不写进曲库。
  const { cover, coverError, unavailable, _searchKey, trial, trialDuration, ...rest } = t;
  return rest;
};
function persistLibrary() {
  S.libDirty = true; // 异步写盘尚未提交时，关窗仍能补交当前曲库。
  return window.api.setLibrary(S.tracks.map(stripHeavy));
}

/**
 * 合并到曲库。
 * opt.sort=false 用于歌单/专辑：导入顺序本身就是信息，按标题重排会把
 * 「第 1 首」变成随机位置。本地文件导入保持原有的按标题排序。
 */
function mergeTracks(scanned, opt = {}) {
  const sort = opt.sort !== false;
  const known = new Set(S.tracks.map(t => t.path));
  let added = 0;
  for (const t of scanned) {
    if (!t || !t.path || known.has(t.path)) continue;
    known.add(t.path);
    delete t.cover;                 // 扫描结果不带封面，这里再兜一次底
    S.tracks.push(t);
    added++;
  }
  // 曲库变了：重建 path→track 表，并把队列里还没解析出来的行补上。
  // 注意 S.i 是队列下标、不是曲库下标，排序前后都不用动它。
  if (added) {
    if (sort) S.tracks.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN'));
    rebuildLibIndex();
    for (const row of S.q) if (!row.t) row.t = S.libIndex.get(row.id) || null;
  }
  renderLibrary();
  persistLibrary();
  if (!opt.silent) toast(added ? `已导入 ${added} 首` : '没有新的音频文件');
  if (opt.autoplay !== false && S.i < 0 && S.tracks.length) playIndex(0);
  return added;
}

/* 扫描期间的进度气泡（终态文案由调用方覆盖） */
let scanTick = { done: 0, total: 0 };
let scanToastActive = false;
let activeScan = null;             // 同时只允许一个完整扫描
function scanToastShow() {
  const el = $('#toast');
  clearTimeout(toast._t);
  scanToastActive = true;
  el.classList.add('show', 'act');
  el.textContent = scanTick.total
    ? `正在读取 ${scanTick.done}/${scanTick.total} · 点此停止`
    : '正在扫描曲库…';
}
function scanToastHide() {
  scanToastActive = false;
  $('#toast').classList.remove('act');
}

async function scanPaths(files, dirs) {
  // 主进程同一时间只跑一个扫描：并发调用会直接返回空数组，
  // 上层就会把「正在扫描」误报成「没有新文件」。这里先拦住。
  if (activeScan) { toast('正在扫描，请稍候'); return null; }
  scanTick = { done: 0, total: 0 };
  scanToastShow();
  let list = null;
  try {
    activeScan = window.api.scan(files, dirs);
    list = await activeScan;
  } catch { list = null; }
  finally { activeScan = null; scanToastHide(); }
  if (list === null) { toast('扫描失败，请重试'); return null; }
  return list || [];
}

async function addPaths(paths) {
  paths = (paths || []).filter(Boolean);
  if (!paths.length) { toast('没有可导入的音频文件'); return; }
  const list = await scanPaths(paths, []);
  if (!list) return;                    // 正在扫描 / 扫描失败：提示已经给过，不要再叠一句「没有新文件」
  mergeTracks(list);
}

function applyLocalLibraryChanges(tracks, removedPaths = [], baseline = null) {
  const local = new Map(S.tracks.filter(isLocalFile).map(track => [localPathKey(track.path), track]));
  // 手动导入可以与目录同步并行。保留扫描期间已写入的新文件快照。
  const matchesBaseline = key => {
    if (!baseline) return true;
    const previous = baseline.get(key);
    const current = local.get(key);
    return !!previous === !!current && previous?.mtimeMs === current?.mtimeMs && previous?.size === current?.size;
  };
  const removed = new Set(removedPaths.map(localPathKey).filter(key => local.has(key) && matchesBaseline(key)));
  const cur = curTrack();
  const changed = new Map();
  let added = 0;
  let updated = 0;
  let removedCount = 0;
  for (const incoming of tracks) {
    const key = localPathKey(incoming.path);
    if (!matchesBaseline(key)) continue;
    const existing = local.get(key);
    if (!existing) {
      const track = stripHeavy(incoming);
      S.tracks.push(track);
      local.set(key, track);
      changed.set(key, track);
      added++;
    } else if (incoming.mtimeMs !== existing.mtimeMs || incoming.size !== existing.size) {
      const { path, ...fields } = stripHeavy(incoming);
      delete existing._searchKey;
      delete existing.error;
      delete existing.embeddedLyrics;
      delete existing.rg;
      Object.assign(existing, fields);
      detailPrefetch.delete(path);
      detailPrefetch.delete(existing.path);
      lyricPrefetch.delete(existing.path);
      changed.set(key, existing);
      updated++;
    }
  }
  if (removed.size) {
    if (cur && isLocalFile(cur) && removed.has(localPathKey(cur.path))) stopPlayback();
    S.tracks = S.tracks.filter(track => {
      if (!isLocalFile(track) || !removed.has(localPathKey(track.path))) return true;
      detailPrefetch.delete(track.path);
      lyricPrefetch.delete(track.path);
      removedCount++;
      return false;
    });
    if (S.settings.playPos?.id && removed.has(localPathKey(S.settings.playPos.id))) {
      S.settings.playPos = null;
      window.api.setPlayPos?.(null);
      saveSettings();
    }
  }
  if (changed.size || removedCount) {
    const list = plItems();
    const items = list.filter(item => !removed.has(localPathKey(item.id)));
    let queueChanged = items.length !== list.length;
    for (const item of items) {
      const track = changed.get(localPathKey(item.id));
      if (!track || track.path !== item.id) continue;
      Object.assign(item, plToItem(track));
      queueChanged = true;
    }
    if (queueChanged) {
      S.settings.playlist = items;
      plSave();
    }
    if (changed.size) S.tracks.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN'));
    rebuildLibIndex();
    rebuildQueue('id');
    const nextTrack = qTrack(S.excl.queuedIndex);
    if (nextTrack && changed.has(localPathKey(nextTrack.path))) {
      clearGaplessQueue();
      void maybeQueueGaplessNext();
    } else plRefreshNext();
    if (cur && curTrack() === cur && changed.has(localPathKey(cur.path))) {
      applyPlaybackGain();
      paintMeta();
    }
    renderLibrary();
    renderPl();
    persistLibrary().catch(() => {});
  }
  return { local, added, updated, removed: removedCount };
}

async function openExternalFiles(files) {
  if (!files?.length) return false;
  while (activeScan) await activeScan.catch(() => {});
  const scanned = await scanPaths(files, []);
  if (!scanned?.length) return false;
  const { local } = applyLocalLibraryChanges(scanned);
  const imported = new Set(scanned.map(track => localPathKey(track.path)));
  const batch = [...new Set(files.map(localPathKey))].filter(key => imported.has(key)).map(key => local.get(key));
  if (!batch.length) return false;

  const list = plItems();
  const oldIndex = list.findIndex(item => localPathKey(item.id) === localPathKey(batch[0].path));
  const anchor = oldIndex >= 0 ? oldIndex : Math.max(0, S.i + 1);
  const before = list.slice(0, anchor).filter(item => !imported.has(localPathKey(item.id)));
  const after = list.slice(anchor).filter(item => !imported.has(localPathKey(item.id)));
  S.settings.playlist = [...before, ...batch.map(plToItem), ...after];
  plSave();
  rebuildQueue('id');
  plRefreshNext();
  renderPl();
  void playAt(before.length);
  return true;
}

let externalFileJobs = Promise.resolve();
function enqueueOpenFiles(files, restore = false) {
  externalFileJobs = externalFileJobs.then(async () => {
    if (!(await openExternalFiles(await files)) && restore) restorePos();
  }).catch(() => { toast('打开音频文件失败'); });
}

const watchState = { busy: false, resync: false, status: '尚未同步' };
function renderWatchDirs() {
  const dirs = S.settings.watchDirs;
  const list = $('#watchDirs');
  list.replaceChildren(...dirs.map((dir, index) => {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'cache-path';
    label.textContent = label.title = dir;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ghost mini';
    remove.textContent = '移除';
    remove.setAttribute('aria-label', '移除监控目录 ' + dir);
    remove.dataset.watchIndex = index;
    remove.disabled = watchState.busy;
    row.append(label, remove);
    return row;
  }));
  $('#watchStatus').textContent = watchState.status;
  $('#setAutoSyncDirs').checked = S.settings.autoSyncDirs;
  $('#btnWatchAdd').disabled = watchState.busy;
  $('#btnWatchSync').disabled = watchState.busy || !dirs.length;
  $('#btnWatchPrune').disabled = watchState.busy;
}

async function syncLocalLibrary({ prune = false, silent = false } = {}) {
  if (watchState.busy || (!prune && !S.settings.watchDirs.length)) return;
  const known = Object.fromEntries(S.tracks.filter(isLocalFile)
    .map(track => [track.path, { mtimeMs: track.mtimeMs, size: track.size }]));
  const baseline = new Map(Object.entries(known).map(([file, info]) => [localPathKey(file), info]));
  watchState.busy = true;
  watchState.status = prune ? '正在检查本地曲目…' : '正在同步监控目录…';
  renderWatchDirs();
  let notify = !silent;
  try {
    if (prune) {
      const result = await window.api.pruneMissing(Object.keys(known));
      if (!result?.ok) throw new Error('检查失败');
      const { removed } = applyLocalLibraryChanges([], result.missing, baseline);
      watchState.status = `已检查 ${result.checked} 首 · 清理 ${removed} 首`;
    } else {
      const result = await window.api.syncWatchDirs(S.settings.watchDirs, known);
      if (!result?.ok) throw new Error('同步失败');
      const { added, updated, removed } = applyLocalLibraryChanges([...result.added, ...result.updated], result.removedPaths, baseline);
      watchState.status = `新增 ${added} · 更新 ${updated} · 跳过 ${result.skipped} · 清理 ${removed}`;
      if (result.missingDirs.length) watchState.status += ` · ${result.missingDirs.length} 个目录不可用`;
      notify ||= !!(added || updated || removed);
    }
  } catch {
    watchState.status = prune ? '检查失效曲目失败' : '同步监控目录失败';
  } finally {
    watchState.busy = false;
    renderWatchDirs();
    if (notify) toast(watchState.status);
    if (watchState.resync) {
      watchState.resync = false;
      void syncLocalLibrary();
    }
  }
}

/* ------------------------------------------------------- 播放时钟与逐帧渲染 */
/*
 * audio.currentTime 的更新粒度很粗（约 4Hz），用它直接驱动进度条和歌词，
 * 一秒只跳 4 次，看起来就是卡顿。这里用 performance.now 在两次锚点之间插值，
 * 偏离真实播放时间超过 0.3s 再由真实值拉回，既顺滑又不会累积漂移。
 */
const clock = { base: 0, wall: 0, rate: 1, stalled: false };
function syncClock(pos) {
  clock.base = pos != null ? (Number(pos) || 0) : pbTime();
  clock.wall = performance.now();
  clock.rate = 1;
}
function clockNow(now) {
  if (pbPaused() || (!S.excl.active && audio.seeking) || clock.stalled) return pbTime();
  const guess = clock.base + ((now - clock.wall) / 1000) * (clock.rate || 1);
  if (S.excl && S.excl.active) {
    // 独占模式：tick 为离散快照，绝不在 rAF 中拿旧快照硬拉回退，避免每 80ms 锯齿回跳闪烁；
    // 仅由 tick 到达时刻通过软锁相微调 rate 平滑收敛（严格单调递增）。
    const dur = pbDuration();
    const clamped = dur > 0 ? Math.min(guess, dur) : guess;
    return Math.max(0, clamped);
  }
  const real = pbTime();
  if (Math.abs(guess - real) > 0.3) { clock.base = real; clock.wall = now; clock.rate = 1; return real; }
  return guess;
}

/* 进度条与旋钮都只写 transform：width/left 每帧都会触发布局，
 * 而且原来 .fill 上那条 .12s 过渡会让填充永远比歌词慢约 120ms。
 * rAF 按播放态启停并缓存常用节点，暂停/空队列/页面隐藏时不再 60fps 空转。 */
let rafId = 0, prevPct = -1, prevSec = -1, prevDurSec = -1, trackW = 0;
let _elFill = null, _elKnob = null, _elBub = null, _elTCur = null, _elTDur = null;
const elFill = () => (_elFill ||= $('#fill'));
const elKnob = () => (_elKnob ||= $('#knob'));
const elBub = () => (_elBub ||= $('#bub'));
const elTCur = () => (_elTCur ||= $('#tCur'));
const elTDur = () => (_elTDur ||= $('#tDur'));
function measureScrub() { const el = $('#scrub'); trackW = el ? el.clientWidth : 0; }

function resetProgressUI() {
  prevPct = -1;
  prevSec = -1;
  prevDurSec = -1;
  const fill = elFill(), knob = elKnob(), bub = elBub(), tc = elTCur(), td = elTDur();
  if (fill) fill.style.transform = 'scaleX(0)';
  if (knob) knob.style.transform = 'translate3d(-5.0px,0,0)';
  if (bub && !S.seekDrag) bub.textContent = '0:00';
  if (tc) tc.textContent = '0:00';
  if (td) td.textContent = '0:00';
}

function renderFrameAt(t) {
  const d = pbDuration();
  if (d) {
    const p = clamp(t / d, 0, 1);
    if (prevPct < 0 || Math.abs(p - prevPct) >= 0.0004) {   // 0.04% ≈ 半像素，够细但不浪费
      prevPct = p;
      if (!trackW) measureScrub();
      elFill().style.transform = 'scaleX(' + p.toFixed(4) + ')';
      elKnob().style.transform = 'translate3d(' + (p * trackW - 5).toFixed(1) + 'px,0,0)';
    }
    const dSec = Math.floor(d);
    if (dSec !== prevDurSec) {
      prevDurSec = dSec;
      const td = elTDur();
      if (td) td.textContent = fmt(d);
    }
  } else if (prevDurSec !== 0) {
    const k = playbackTrackOf(curTrack());
    const fallbackDur = k && Number(k.duration) > 0 ? Number(k.duration) : 0;
    prevDurSec = Math.floor(fallbackDur);
    const td = elTDur();
    if (td) td.textContent = fallbackDur ? fmt(fallbackDur) : '0:00';
  }
  const sec = Math.max(0, Math.floor(t || 0));
  if (sec !== prevSec) {
    prevSec = sec;
    const txt = fmt(t || 0);
    if (!S.seekDrag && elBub()) elBub().textContent = txt;
    const tc = elTCur();
    if (tc) tc.textContent = txt;
  }
  updateLyric(t);
  if (window.P2) window.P2.onFrame(t);
}

function renderFrameOnce() {
  const t = pbTime();
  window.P2?.syncDlyr(t);
  if (!isPlayerWindowBackground()) renderFrameAt(t);
}

function isPlayerWindowBackground() {
  return document.hidden || window.P2?.state.winBg === true;
}

function syncFrameVisibility() {
  syncRhythm();
  if (isPlayerWindowBackground()) {
    stopFrame();
    finishAudioFade?.();
  } else if (!pbPaused()) {
    if (!S.excl.active) syncClock();
    startFrame();
  } else {
    renderFrameOnce();
  }
}

function startFrame() {
  if (rafId || isPlayerWindowBackground()) return;
  rafId = requestAnimationFrame(frame);
}

function stopFrame() {
  if (!rafId) return;
  cancelAnimationFrame(rafId);
  rafId = 0;
}

function frame(now) {
  if (isPlayerWindowBackground() || (pbPaused() && !S.seekDrag)) {
    rafId = 0;
    return;
  }
  rafId = requestAnimationFrame(frame);
  renderFrameAt(clockNow(now));
}

/* ------------------------------------------------------------------ 全屏 */
let isFs = false, fsTimer = 0;

function applyFs(on) {
  isFs = !!on;
  document.body.classList.toggle('fs', isFs);
  $('.app').classList.toggle('fs', isFs);
  $('#wFs').title = isFs ? '退出全屏 (F11)' : '全屏 (F11)';
  if (isFs) pokeFsHint();
  else { $('#fsExit').classList.remove('show'); clearTimeout(fsTimer); }
  sizeRhythmCanvas();
  // 封面与字号都随视口变了：先把歌词的过渡锁住并逐帧居中，等窗口尺寸稳定
  // 再交还过渡。锁得比尺寸变化久一点（520ms），避免最后一帧 resize 落在解锁之后。
  // 第二个参数 true：这次是「换版」而不是拖动窗口，允许一次短促的推近 + 淡入。
  lockLyricMotion(520, true);
}

function pokeFsHint() {
  const el = $('#fsExit');
  if (!el) return;
  el.classList.add('show');
  clearTimeout(fsTimer);
  fsTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function setFullscreen(on) {
  try {
    const state = await window.api.winFullscreen(on);
    applyFs(state);        // 以主进程回报的状态为准，连点也不会错位
  } catch { /* 窗口已销毁时忽略 */ }
}
function toggleFullscreen() { setFullscreen(!isFs); }

/* ------------------------------------------------------------------ 事件 */
function bind() {
  $('#lnInner').addEventListener('click', e => {
    const node = e.target.closest('.ln');
    const line = node && S.lyrics[Number(node.dataset.i)];
    if (!line || (!audio.src && !(S.excl && S.excl.active) && !curTrack())) return;
    const target = Math.max(0, line.t - curLyricOffset());
    const dur = pbDuration() || target;
    pbSeek(clamp(target, 0, Math.max(dur, target)));
    syncClock();
    renderFrameOnce();
  });

  // 窗口
  $('#wMin').onclick = () => window.api.winMin();
  $('#wMax').onclick = () => window.api.winMax();
  $('#wClose').onclick = () => window.api.winClose();
  $('#drag').ondblclick = () => window.api.winMax();
  $('#wFs').onclick = () => toggleFullscreen();
  $('#fsExit').onclick = () => setFullscreen(false);
  // 鼠标一动就浮出「退出全屏」，静置 2.2 秒后自动淡出，不长期占画面
  window.addEventListener('mousemove', () => { if (isFs) pokeFsHint(); });

  // 抽屉
  $('#btnLib').onclick = () => openDrawer($('#dLib'));
  $('#btnSet').onclick = () => openDrawer($('#dSet'));
  $$('[data-close]').forEach(b => b.onclick = closeDrawers);
  $('#scrim').onclick = closeDrawers;

  $('#btnAddFiles').onclick = async () => {
    const f = await window.api.pickFiles();
    closeDrawers();
    addPaths(f);
  };
  $('#btnAddFolder').onclick = async () => {
    const d = await window.api.pickFolder();
    closeDrawers();
    if (!d.length) return;
    const list = await scanPaths([], d);
    if (list) mergeTracks(list);
  };
  /* 每敲一个字符就重绘整个列表，在几千首时输入法会掉字；这里加一层防抖。
   * 网易云走网络，防抖拉长到 380ms，避免每个字符都打一次接口。 */
  let qTimer = 0;
  $('#q').oninput = () => {
    clearTimeout(qTimer);
    if (S.srcMode === 'net') {
      const v = ($('#q').value || '').trim();
      // 一有输入就切到搜索结果，清空则回歌单首页：两种状态互斥，不会叠在一起
      S.ne.view = v ? 'search' : 'home';
      if (!v) {
        S.ne.seq++;
        S.ne.items = [];
        S.ne.busy = false;
        S.ne.err = '';
        renderNet();
        return;
      }
      qTimer = setTimeout(neSearch, 380);
    } else if (S.srcMode === 'bil') {
      const v = ($('#q').value || '').trim();
      S.bil.seq++;
      S.bil.pages = null;
      if (!v) {
        S.bil.items = [];
        S.bil.busy = false;
        S.bil.err = '';
        S.bil.view = 'idle';
        renderBil();
        return;
      }
      if (!S.bil.busy) {
        S.bil.busy = true;
        S.bil.view = 'search';
        renderBil();
      }
      qTimer = setTimeout(bilSearch, 380);   // B 站接口有频控，比本地列表等得更久
    } else if (S.srcMode === 'qqapp' || S.srcMode === 'kugou') {
      const provider = S.srcMode;
      const v = ($('#q').value || '').trim();
      if (!v) {
        upSearch(provider, '');
        return;
      }
      qTimer = setTimeout(() => upSearch(provider, v), 380);
    } else if (isUserListMode(S.srcMode)) {
      renderUserList();
    } else {
      qTimer = setTimeout(renderLibrary, 120);
    }
  };
  const libBody = $('#dLib .dr-body');
  if (libBody) {
    libBody.addEventListener('scroll', () => {
      if (!libVirt.active || S.srcMode !== 'local') return;
      if (libVirt.raf) return;
      libVirt.raf = requestAnimationFrame(() => {
        libVirt.raf = 0;
        renderLibVirtRows();
      });
    }, { passive: true });
  }
  $('#q').onkeydown = e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(qTimer);
    if (S.srcMode === 'net') neSearch();
    else if (S.srcMode === 'bil') bilSearch();
    else if (S.srcMode === 'qqapp' || S.srcMode === 'kugou') upSearch(S.srcMode, ($('#q').value || '').trim());
    else renderLibrary();
  };

  // 抽屉里所有 data-act（扫码登录 / 刷新 / 进歌单 / 返回）统一委托到抽屉根节点
  $('#dLib').onclick = onNeAction;

  // 音源切换 / 链接导入
  bindCustomPlaylists(() => clearTimeout(qTimer));
  $$('#libQuick [data-qsrc]').forEach(b => {
    b.onclick = () => { clearTimeout(qTimer); setSource(b.dataset.qsrc); };
  });
  $$('#segSrc b').forEach(b => {
    b.onclick = () => { clearTimeout(qTimer); setSource(b.dataset.s); };
  });
  $('#btnNeOpen').onclick = openNeLink;
  $('#neLink').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); openNeLink(); } };

  // 扫描进度 / 点击气泡取消
  if (window.api.onScanProgress) window.api.onScanProgress(p => { scanTick = p || scanTick; if (scanToastActive) scanToastShow(); });
  $('#toast').onclick = () => {
    if (!scanToastActive) return;
    window.api.cancelScan();
    $('#toast').textContent = '正在停止…';
  };

  // 播放控制
  $('#btnPlay').onclick = togglePlay;
  $('#btnNext').onclick = next;
  $('#btnPrev').onclick = prev;

  $('#btnMode').onclick = cycleMode;

  // 弹层
  $('#btnVol').onclick = e => { e.stopPropagation(); openPop($('#popVol'), $('#btnVol')); };
  $('#btnFmt').onclick = e => {
    e.stopPropagation();
    renderFmtPopover();                       // 每次打开都按当前曲目重画，避免旧数据
    openPop($('#popFmt'), $('#btnFmt'));
  };
  bindFmtFallback();
  // 档位整行可点：切换要真的换流（见 setQuality），不是只改一行字
  $('#qualList').onclick = e => {
    const b = e.target.closest('.qopt');
    if (!b) return;
    e.stopPropagation();                      // 别让弹层的手势监听把面板关掉
    setQuality(b.dataset.q);
  };
  $('#btnDev').onclick = e => { e.stopPropagation(); loadDevices(); openPop($('#popDev'), $('#btnDev')); };
  document.addEventListener('click', e => {
    if (lyricMatch && e.target.closest('#lnInner')) return;
    if (!e.target.closest('.pop')) closePops();
  });

  $('#volRange').oninput = e => {
    S.settings.volume = Number(e.target.value) / 100;
    S.settings.muted = false;
    $('#muteMark').classList.remove('on');
    saveSettings();
    applyPlaybackGain();
  };
  $('#muteRow').onclick = () => {
    S.settings.muted = !S.settings.muted;
    $('#muteMark').classList.toggle('on', S.settings.muted);
    saveSettings();
    applyPlaybackGain();
  };

  // 进度条
  const scrub = $('#scrub');
  let bubW = 0;
  const seekTo = e => {
    const r = scrub.getBoundingClientRect();
    const p = clamp((e.clientX - r.left) / r.width, 0, 1);
    const dur = pbDuration();
    if (dur) pbSeek(p * dur);
  };
  const moveBub = e => {
    const r = scrub.getBoundingClientRect();
    const p = clamp((e.clientX - r.left) / r.width, 0, 1);
    const half = (bubW || 0) / 2;
    const x = clamp(p * r.width, half + 2, r.width - half - 2);
    $('#bub').style.left = x + 'px';
    $('#bub').textContent = fmt(pbDuration() * p);
  };
  /* 拖拽态用 .scrubbing 而不是 .drag——.drag 是标题栏拖拽区的样式
     （flex:1 / height:100% / -webkit-app-region:drag），一旦撞上就会
     把进度条从 18px 撑成弹性高度，整个页脚下移。 */
  const endDrag = () => {
    if (!S.seekDrag && !scrub.classList.contains('scrubbing')) return;
    S.seekDrag = false;
    scrub.classList.remove('scrubbing');
  };
  scrub.onpointerdown = e => {
    if (!pbDuration()) return;
    S.seekDrag = true;
    bubW = $('#bub').offsetWidth;
    scrub.classList.add('scrubbing');
    try { scrub.setPointerCapture(e.pointerId); } catch {}
    moveBub(e);
    seekTo(e);
  };
  scrub.onpointermove = e => {
    moveBub(e);
    if (S.seekDrag) seekTo(e);
  };
  scrub.onpointerup = endDrag;
  scrub.onpointercancel = endDrag;          // 拖拽被系统打断（Alt+Tab / UAC）时也要复位
  scrub.onlostpointercapture = endDrag;
  /* 指针移到进度条外松开、或窗口失焦时，scrub 上收不到 pointerup，
     拖拽态会一直卡着（时间气泡不再跟随）。补一层全局兜底。 */
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  window.addEventListener('blur', endDrag);

  // 音频事件：只作为平滑时钟的锚点，不再逐事件驱动界面刷新。
  // 注意不要把 timeupdate 也塞进来——它只有 4Hz，每来一次就把锚点重置到
  // 它那一步的值，插值刚追上又被拽回去，反而会产生周期性的回跳。
  ['loadedmetadata', 'play', 'pause', 'seeking', 'seeked', 'ratechange', 'ended']
    .forEach(ev => audio.addEventListener(ev, () => { syncClock(); renderFrameOnce(); }));
  audio.addEventListener('play', () => {
    if (historyPlayback?.position === null && !audio.seeking) setHistoryPosition(false, audio.currentTime);
    S.playing = true; syncPlayIcon(); startFrame();
  });
  audio.addEventListener('pause', () => {
    if (!audio.seeking) samplePlaybackHistory(false, audio.currentTime, pbDuration());
    setHistoryPosition(false, null);
    S.playing = false; syncPlayIcon(); stopFrame(); renderFrameOnce();
  });
  audio.addEventListener('seeking', () => setHistoryPosition(false, null));
  audio.addEventListener('seeked', () => setHistoryPosition(false, audio.currentTime));
  audio.addEventListener('waiting', () => { clock.stalled = true; });
  audio.addEventListener('playing', () => {
    clock.stalled = false;
    errStreak = 0;
    S.playing = true;
    syncPlayIcon();
    const k = curTrack();
    if (k) S.shufFail.delete(k.path);      // 这轮放出来了，把失败记录清掉
    syncClock();
    startFrame();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) resetCoverTilt();
    if (!window.P2 || window.P2.syncWinVisibility()) syncFrameVisibility();
  });
  window.addEventListener('resize', sizeRhythmCanvas);
  if (window.api && window.api.onExclEvent) {
    window.api.onExclEvent(ev => {
      if (!ev || typeof ev !== 'object') return;
      if (ev.ev === 'rhythm') {
        readRhythmPacket(ev);
      } else if (ev.ev === 'tick') {
        if (!S.excl.active) return;
        const nextPos = Number(ev.pos) || 0;
        S.excl.pos = nextPos;
        if (Number(ev.dur) > 0) S.excl.dur = Number(ev.dur);
        // 主窗在后台时，桌面歌词定时器也依赖这个时钟的校准。
        if (!S.seekDrag && !pbPaused()) {
          samplePlaybackHistory(true, nextPos, S.excl.dur);
          const now = performance.now();
          const cur = clock.base + ((now - clock.wall) / 1000) * (clock.rate || 1);
          const err = nextPos - cur;
          if (Math.abs(err) >= 0.35) {
            // 仅在大偏差（如跳转/硬件锁频）时硬对齐
            clock.base = nextPos;
            clock.wall = now;
            clock.rate = 1;
          } else {
            // 软锁相（PLL）：锚定当前已渲染位置绝不回退，以 ±6% 无感速率差平滑追平误差
            clock.base = Math.max(0, cur);
            clock.wall = now;
            clock.rate = Math.abs(err) < 0.012 ? 1 : clamp(1 + err * 0.65, 0.94, 1.06);
          }
        }
        persistPos(false);
        prefetchNext(false);
        maybeQueueGaplessNext(false);
      } else if (ev.ev === 'gapless_advanced') {
        handleGaplessAdvanced(ev);
      } else if (ev.ev === 'state') {
        if (!S.excl.active) return;
        S.excl.playing = !!ev.playing;
        S.playing = !!ev.playing;
        syncPlayIcon();
        syncClock();
        if (S.playing) {
          if (historyPlayback?.position === null) setHistoryPosition(true, S.excl.pos);
          startFrame();
        }
        else { stopFrame(); renderFrameOnce(); }
      } else if (ev.ev === 'ended') {
        if (!S.excl.active) return;
        S.excl.playing = false;
        stopRhythm();
        S.excl.pos = S.excl.dur || S.excl.pos;
        window.P2?.syncBgLoop();
        finishHistoryPlayback(true, S.excl.pos, S.excl.dur);
        if (window.P2 && window.P2.onTrackEnded()) return;
        if (S.settings.playMode === 'one') {
          pbSeek(0);
          window.api.exclPlay().then(r => {
            if (r && r.ok) {
              S.excl.playing = true;
              S.playing = true;
              syncPlayIcon();
              syncClock();
              startFrame();
            }
          }).catch(() => {});
          return;
        }
        const ni = stepIndex(1);
        if (ni >= 0) { playAt(ni); return; }
        S.playing = false;
        syncPlayIcon();
        stopFrame();
        renderFrameOnce();
        persistPos(true);
      } else if (ev.ev === 'device_lost') {
        if (!S.excl.active) return;
        const at = clockNow(performance.now());
        deactivateExclusive(false);
        S.excl.resumeAt = at;
        S.excl.pos = at;
        S.playing = false;
        syncPlayIcon();
        stopFrame();
        renderFrameOnce();
        persistPos(true);
        toast(ev.message || 'USB 音频设备已断开，已暂停播放', 4000);
      } else if (ev.ev === 'error') {
        if (!S.excl.active) return;
        const at = Number.isFinite(Number(ev.pos)) ? Number(ev.pos) : clockNow(performance.now());
        const wasPlaying = S.playing;
        deactivateExclusive(false);
        S.excl.resumeAt = at;
        S.playing = false;
        syncPlayIcon();
        stopFrame();
        renderFrameOnce();
        toast((ev.message || '独占音频流中断') + '，已自动回退系统混音', 3500);
        if (wasPlaying && S.i >= 0) {
          playAt(S.i, { autoplay: true, seekTo: at, forceShared: true });
        }
      } else if (ev.ev === 'devices_changed') {
        if (S.settings && S.settings.usbExclusive && ($('#popDev').classList.contains('show') || $('#dSet').classList.contains('show'))) {
          loadDevices();
        }
      } else if (ev.ev === 'crashed') {
        if (S.excl.active) {
          deactivateExclusive(false);
          S.playing = false;
          syncPlayIcon();
          stopFrame();
          renderFrameOnce();
          toast('独占音频引擎已异常退出，已切换回待机状态', 3500);
        }
      }
    });
  }
  /* 播完自动续：睡眠定时「播完当前曲」优先停止；单曲循环重播当前；其余交给 stepIndex */
  audio.addEventListener('ended', () => {
    stopRhythm();
    finishHistoryPlayback(false, audio.currentTime, pbDuration());
    if (window.P2 && window.P2.onTrackEnded()) return;
    if (S.settings.playMode === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
    const ni = stepIndex(1);
    if (ni >= 0) { playAt(ni); return; }
    S.playing = false;
    syncPlayIcon();
    stopFrame();
    renderFrameOnce();
    persistPos(true);
  });
  audio.addEventListener('timeupdate', () => {
    if (!S.excl.active) sampleCurrentPlaybackHistory();
    persistPos(false);
    prefetchNext();
  });
  audio.addEventListener('pause', () => persistPos(true));
  /* 坏文件不能把整条播放链掐断：跳过去继续放，连续失败 3 次才停 */
  audio.addEventListener('error', () => {
    if (!audio.src) return;
    stopRhythm();
    const k = curTrack();
    if (recoverFallbackStream(k)) return;
    const name = (k && k.title) || '该曲目';
    if (isNet(k)) k.unavailable = '加载失败';
    if (k && S.settings.playMode === 'shuffle') markShufFail(k.path);   // 连着坏两次就先别抽它
    /* 上游曲目先问一句「为什么播不了」：VIP/版权/超时 都该说人话，
     * 否则 <audio> 只会给一个「格式不支持」的假象。 */
    if (k && /^(kg|qq):/.test(String(k.path || ''))) {
      window.api.upCheck(k.path).then(r => {
        if (r && !r.ok && r.message) toast(`跳过：${name}（${r.message}）`);
      }).catch(() => {});
    }
    if (S.q.length > 1 && errStreak < 3) {
      errStreak++;
      toast(isNet(k) ? `跳过：${name}（网易云加载失败）` : `跳过无法播放的曲目：${name}`);
      next();
    } else {
      errStreak = 0;
      S.playing = false; syncPlayIcon(); stopFrame();
      toast(isNet(k)
        ? `无法播放：${name}（网易云加载失败）`
        : `无法播放：${name}（${(k && k.codec) || '未知格式'}）`);
    }
    if (k && S.i >= 0) paintMeta();
  });

  // 键盘
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && playlistPicker.item) { e.preventDefault(); closePlaylistPicker(true); return; }
    if (e.key === 'Escape' && lyricMatch) { e.preventDefault(); finishLyricMatch(); return; }
    const tag = e.target && e.target.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      || (e.target && e.target.isContentEditable);
    if (typing) {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    // 长按空格会变成高频播放/暂停抖动；方向键保留连按快进
    if (e.repeat && e.code !== 'ArrowRight' && e.code !== 'ArrowLeft') return;
    if (e.key === 'F11') { e.preventDefault(); toggleFullscreen(); return; }
    if (e.key === 'Escape') {
      if (isFs) { setFullscreen(false); return; }   // 全屏下 Esc 先退全屏，再谈关抽屉
      closeDrawers(); closePops(); return;
    }
    if ((e.code === 'KeyF' || e.key?.toLowerCase() === 'f') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
      e.preventDefault();
      toggleFavorite(curTrack());
      return;
    }
    if (e.code === 'Space' && e.target.closest?.(
      '[data-fav], [data-next], [data-addpl], [data-qsrc], #libCustomBar button, .lib-action, #plImport, #plExport, #btnLyrMatch, #btnLyrEmptyMatch, #popLyrMatch button, #dSet button'
    )) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowRight') seek(5);
    else if (e.code === 'ArrowLeft') seek(-5);
    else if (e.code === 'KeyL') $('.app').classList.toggle('no-lyr');
    else if (e.code === 'KeyM' && window.P2) window.P2.toggleMini();
    else if (e.code === 'KeyR') cycleMode();
    else if (e.ctrlKey && e.code === 'KeyO') { e.preventDefault(); $('#btnAddFiles').click(); }
  });

  // 拖放
  const hint = document.createElement('div');
  hint.className = 'drop-hint';
  hint.textContent = '松手导入音频文件 / 文件夹';
  document.body.appendChild(hint);
  let dragDepth = 0;
  const resetDrag = () => { dragDepth = 0; hint.classList.remove('show'); };
  window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; hint.classList.add('show'); });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('dragleave', e => {
    // relatedTarget 为空 = 直接离开了窗口（拖到桌面上松手），必须整体复位
    if (!e.relatedTarget) { resetDrag(); return; }
    if (--dragDepth <= 0) resetDrag();
  });
  window.addEventListener('dragend', resetDrag);
  window.addEventListener('blur', resetDrag);
  window.addEventListener('drop', e => {
    e.preventDefault();
    resetDrag();
    const paths = [...(e.dataTransfer ? e.dataTransfer.files : [])].map(f => window.api.pathOf(f)).filter(Boolean);
    addPaths(paths);
  });

  // 设置项
  $$('#segTheme b').forEach(b => b.onclick = () => {
    S.settings.theme = b.dataset.t;
    applyTheme(); saveSettings();
  });
  const geo = $('#inGeo');
  geo.onchange = commitGeo;
  geo.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); geo.blur(); } };
  bindKeySettings();
  /* 歌词翻译：即时生效 —— 只切 body 上的一个类，不动音频、不重发歌词请求。
   * 行高会跟着变，所以顺手把当前句重新居中一次。 */
  $('#swTr').onclick = () => {
    S.settings.lyricTrans = !S.settings.lyricTrans;
    $('#swTr').classList.toggle('on', S.settings.lyricTrans);
    applyTransVisibility(); saveSettings();
  };
  const swAutoUpd = $('#swAutoUpd');
  if (swAutoUpd) {
    swAutoUpd.onclick = () => {
      S.settings.autoCheckUpdate = !(S.settings.autoCheckUpdate !== false);
      swAutoUpd.classList.toggle('on', S.settings.autoCheckUpdate);
      saveSettings();
    };
  }
  $('#swAutoFallback').onclick = () => {
    S.settings.autoSourceFallback = !S.settings.autoSourceFallback;
    syncAutoFallbackToggle();
    saveSettings();
    if (S.excl.active) {
      clearGaplessQueue();
      void maybeQueueGaplessNext(false);
    }
  };
  const swUsbExcl = $('#swUsbExcl');
  if (swUsbExcl) {
    swUsbExcl.onclick = () => toggleUsbExclusive(!S.settings.usbExclusive);
  }
  const swGapless = $('#swGapless');
  if (swGapless) {
    swGapless.onclick = () => toggleGapless(!S.settings.gapless);
  }
  function updateReplayGain() {
    renderReplayGainSettings();
    saveSettings();
    applyPlaybackGain();
  }
  $('#setRgMode').onchange = e => {
    S.settings.replayGain = e.target.value;
    updateReplayGain();
  };
  $('#setRgPreamp').oninput = e => {
    S.settings.rgPreamp = Number(e.target.value);
    updateReplayGain();
  };
  $('#setRgBypass').onchange = e => {
    S.settings.rgBypassBitPerfect = e.target.checked;
    updateReplayGain();
  };
  $('#setAutoSyncDirs').onchange = e => {
    S.settings.autoSyncDirs = e.target.checked;
    saveSettings();
  };
  $('#btnWatchAdd').onclick = async () => {
    const dirs = await window.api.pickFolder().catch(() => []);
    if (!dirs.length) return;
    const known = new Set(S.settings.watchDirs.map(localPathKey));
    const added = dirs.filter(dir => !known.has(localPathKey(dir)));
    if (!added.length) { toast('监控目录已添加'); return; }
    S.settings.watchDirs.push(...added);
    saveSettings();
    renderWatchDirs();
    if (watchState.busy) watchState.resync = true;
    else void syncLocalLibrary();
  };
  $('#watchDirs').onclick = e => {
    const remove = e.target.closest('button[data-watch-index]');
    if (!remove || watchState.busy) return;
    S.settings.watchDirs.splice(Number(remove.dataset.watchIndex), 1);
    saveSettings();
    renderWatchDirs();
  };
  $('#btnWatchSync').onclick = () => syncLocalLibrary();
  $('#btnWatchPrune').onclick = () => syncLocalLibrary({ prune: true });
  const btnLyrMinus = $('#btnLyrMinus');
  const btnLyrPlus = $('#btnLyrPlus');
  const btnLyrReset = $('#btnLyrReset');
  if (btnLyrMinus) btnLyrMinus.onclick = () => setLyricOffset(curLyricOffset() - 0.5);
  if (btnLyrPlus) btnLyrPlus.onclick = () => setLyricOffset(curLyricOffset() + 0.5);
  if (btnLyrReset) btnLyrReset.onclick = () => setLyricOffset(0);
  bindLyricMatch();

  for (const button of $$('#setNav button[data-sec]')) {
    button.onclick = () => showSettingsPane(button.dataset.sec);
  }
  cacheBind();
  bindBackup();
  bindThemeSettings();
  bindCoverTilt();
  updBind();

  // 网易云：扫码登录。二维码由主进程生成，这里只管开关与状态文案
  $('#btnNeQr').onclick = () => {
    if (qrShown()) qrHide(); else qrStart();
  };
  $('#btnQrRefresh').onclick = () => qrStart();
  $('#qrShot').onclick = () => { if ($('#qrWrap').querySelector('.qrbox.dead')) qrStart(); };
  $('#btnNeLogout').onclick = async () => {
    qrHide();
    try { await window.api.neLogout(); } catch {}
    // 退出必须把上一个账号留下的东西全部丢掉：歌单、头像、打开着的列表
    S.ne.loggedIn = false;
    S.ne.hasCookie = false;
    S.ne.nick = '';
    S.ne.uid = 0;
    S.ne.items = [];
    S.ne.view = 'home';
    S.ne.coll = null;
    S.ne.collSeq++;
    S.ne.home = { status: 'idle', err: '', data: null };
    await updateNeNote();
    neEnsureHome(true);      // 重新拿一次：未登录时仍要显示公开的推荐歌单
    toast('已退出网易云');
  };
  // 列表上方的未登录提示直接跳到扫码，少一步「先找到设置」
  $('#neNote').onclick = () => {
    if (!S.ne.loggedIn) neGotoLogin();
  };

  // 哔哩哔哩：扫码 / 导入 Cookie / 退出
  $('#btnBilQr').onclick = () => {
    const w = $('#bilQrWrap');
    if (w && w.classList.contains('show')) { bilQrStop(true); return; }
    bilQrStart();
  };
  $('#btnBilQrRetry').onclick = () => bilQrStart();
  $('#btnBilQrCookie').onclick = e => {
    e.stopPropagation();                    // 别让全局「点弹层外面就关」把刚开的面板关掉
    bilQrStop(true);
    openPop($('#popBilAuth'), $('#btnBilCookie'));
  };
  $('#btnBilCookie').onclick = e => {
    e.stopPropagation();
    openPop($('#popBilAuth'), e.currentTarget);
  };
  $('#btnBilLogout').onclick = () => { bilQrStop(true); bilLogout(); };
  $('#bilAuthSave').onclick = () => bilSaveAuth();
  $('#bilAuthCancel').onclick = () => closePops();
  $('#bilCookie').onkeydown = e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); bilSaveAuth(); }
  };
  // 收藏夹面板：文件夹行 / 重试 / 登录引导，都是事件委托
  const bilHome = $('#bilHome');
  if (bilHome) {
    bilHome.onclick = e => {
      if (e.target.closest('[data-bil-login]')) { $('#bilNote').onclick(); return; }
      if (e.target.closest('[data-bil-favretry]')) { bilEnsureFavs(true); return; }
      const row = e.target.closest('[data-bil-fav]');
      if (row) bilOpenFav(row.dataset.bilFav, row.dataset.bilFavname);
    };
  }

  // 曲库里那句「点这里扫码登录」也走同一条路：先开设置抽屉，再开扫码面板
  $('#bilNote').onclick = () => {
    const st = S.bil.status;
    if (st && st.loggedIn) return;
    openDrawer($('#dSet'), 'secAcc');
    setTimeout(() => {
      const w = $('#bilQrWrap');
      if (!$('#dSet.show [data-pane="secAcc"].active')) return;
      if (!w.classList.contains('show')) bilQrStart();
      w.scrollIntoView({ block: 'nearest' });
    }, 80);
  };

  window.addEventListener('resize', () => {
    measureScrub();
    // 尺寸每变一次就重新锁一轮（逐帧居中、关掉字号与位移过渡）：
    // 连续 resize（拖动窗口边、系统全屏动画）也不会让歌词在中间态里抖
    lockLyricMotion();
  });
  window.addEventListener('beforeunload', flushSettings);

  window.api.onGlobalKey(id => {
    if (recordingKey || registeringKeys) return;
    if (id === 'toggle') togglePlay();
    else if (id === 'prev') prev();
    else if (id === 'next') next();
    else if (id === 'volUp') stepVolume(0.02);
    else if (id === 'volDown') stepVolume(-0.02);
    else if (id === 'dlyrLock') window.P2?.toggleDlyrLock();
  });
  if (window.api.onPlayerCmd) {
    window.api.onPlayerCmd(cmd => {
      if (cmd === 'toggle') togglePlay();
      else if (cmd === 'prev') prev();
      else if (cmd === 'next') next();
    });
  }
  window.api.onWinState(s => {
    if (typeof s.fullscreen === 'boolean') applyFs(s.fullscreen);
    if (typeof s.maximized === 'boolean') $('#wMax').title = s.maximized ? '还原' : '最大化';
    if (window.P2?.onWinState(s)) syncFrameVisibility();
  });

  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => { if (!S.playing) togglePlay(); });
    ms.setActionHandler('pause', () => { if (S.playing) togglePlay(); });
    ms.setActionHandler('nexttrack', next);
    ms.setActionHandler('previoustrack', prev);
    ms.setActionHandler('seekto', d => {
      const dur = pbDuration();
      if (typeof d.seekTime === 'number' && Number.isFinite(dur) && dur > 0) {
        pbSeek(clamp(d.seekTime, 0, dur));
      }
    });
    ms.setActionHandler('seekbackward', d => seek(-(d.seekOffset || 10)));
    ms.setActionHandler('seekforward', d => seek(d.seekOffset || 10));
  }
}

function stepVolume(delta) {
  S.settings.volume = clamp(S.settings.volume + delta, 0, 1);
  $('#volRange').value = Math.round(S.settings.volume * 100);
  saveSettings();
  applyPlaybackGain();
}

function renderReplayGainSettings() {
  const preamp = S.settings.rgPreamp;
  $('#setRgMode').value = S.settings.replayGain;
  $('#setRgPreamp').value = preamp;
  $('#setRgPreampVal').value = `${preamp > 0 ? '+' : ''}${preamp} dB`;
  $('#setRgBypass').checked = S.settings.rgBypassBitPerfect;
}

function syncAutoFallbackToggle() {
  const sw = $('#swAutoFallback');
  const enabled = S.settings.autoSourceFallback === true;
  sw.classList.toggle('on', enabled);
  sw.setAttribute('aria-checked', String(enabled));
}

function syncToggles() {
  syncModeBtn();
  syncAutoFallbackToggle();
  $('#swTr').classList.toggle('on', S.settings.lyricTrans !== false);
  const swAutoUpd = $('#swAutoUpd');
  if (swAutoUpd) swAutoUpd.classList.toggle('on', S.settings.autoCheckUpdate !== false);
  const swUsbExcl = $('#swUsbExcl');
  if (swUsbExcl) swUsbExcl.classList.toggle('on', !!S.settings.usbExclusive);
  const usbSub = $('#usbExclSub');
  if (usbSub) {
    usbSub.textContent = S.settings.usbExclusive
      ? '已开启：本地与在线音源均通过 WASAPI 独占直通硬件 DAC（异常自动回退系统混音）'
      : '绕过系统混音直通 USB DAC（WASAPI 独占，支持本地无损与在线音源自适应直通）';
  }
  const swGapless = $('#swGapless');
  if (swGapless) swGapless.classList.toggle('on', !!S.settings.gapless);
  const gapSub = $('#gaplessSub');
  if (gapSub) {
    gapSub.textContent = !S.settings.gapless
      ? '开启后同采样率曲目在 USB 独占下零间隙衔接（适合现场与概念专辑）'
      : (S.settings.usbExclusive
          ? '已开启：同采样率曲目原生双缓冲零间隙衔接（跨采样率自动无爆音切频）'
          : '已开启（待生效）：开启「USB 独占」后即可启用原生双缓冲零间隙衔接');
  }
}

/* ---------------- 数据备份与迁移 ---------------- */
const backupState = { busy: false, importing: false, settingsDeferred: false, selected: null };

async function flushBackupChanges() {
  const pending = [];
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
    pending.push(window.api.setSettings(S.settings));
  }
  if (S.listsDirty) {
    clearTimeout(listsSaveTimer);
    pending.push(persistUserLists());
  }
  // 本地曲目迁移会用到刚导入的曲库，等待已有异步写盘即可。
  if (S.libDirty) {
    await window.api.setLibrary(S.tracks.map(stripHeavy));
  }
  await Promise.all(pending);
}

function applyImportedBackup(result) {
  backupState.importing = false;
  clearTimeout(saveTimer);
  saveTimer = null;
  const old = S.settings;
  S.settings = { ...old, ...result.settings, playlist: old.playlist };
  if (result.mode === 'overwrite' || (themeFont.filePath && !themeFont.face)) resetThemeFont();
  if ((old.playPos?.at || 0) > (S.settings.playPos?.at || 0)) S.settings.playPos = old.playPos;
  S.settings.playMode = migratePlayMode(S.settings);
  installUserLists(result.userLists);
  closePlaylistPicker();
  if (S.srcMode === 'custom' && !activePlaylist()) setSource('local');
  else renderLibrary();
  paintLibQuick();
  paintCustomPlaylists();
  reconcileUserListIds();
  plRendered = null;
  renderPl();
  syncFavoriteButtons();

  $('#volRange').value = Math.round(S.settings.volume * 100);
  $('#muteMark').classList.toggle('on', !!S.settings.muted);
  $('#inGeo').value = S.settings.lat + ', ' + S.settings.lon;
  $('#swKeys').classList.toggle('on', !!S.settings.globalKeys);
  renderKeySettings();
  const keys = result.keyRegistration;
  if (keys) {
    if (!S.settings.globalKeys) setKeyStatus('已关闭');
    else if (keys.failed.length) setKeyStatus(keys.failed.length + ' 个键位注册失败', true);
    else setKeyStatus(keys.total ? '已注册' : '未设置');
  }
  applyPlaybackGain();
  applyTheme();
  syncToggles();
  renderReplayGainSettings();
  renderWatchDirs();
  renderFmtPopover();
  applyTransVisibility();
  paintLyricTools();
  renderFrameOnce();
  if (window.P2) window.P2.syncSettings();
  syncTaskbarState(true);
  if (old.playMode !== S.settings.playMode) resetShufPool();
  if (old.usbExclusive !== S.settings.usbExclusive) {
    void loadDevices();
    if (curTrack() && isExclEligible(curTrack())) void playAt(S.i, { autoplay: !pbPaused(), seekTo: pbTime() });
  } else if (old.gapless !== S.settings.gapless || old.playMode !== S.settings.playMode || old.quality !== S.settings.quality
      || old.autoSourceFallback !== S.settings.autoSourceFallback
      || savedFallback(favoriteId(qTrack(S.excl.queuedIndex)?.path))) {
    clearGaplessQueue();
    maybeQueueGaplessNext(false);
  }
}

function bindBackup() {
  const box = $('#backupImportBox');
  const status = $('#backupStatus');
  const buttons = $$('.backup-actions button');
  window.api.onBackupImported(applyImportedBackup);
  const clearSelection = () => { backupState.selected = null; box.hidden = true; };
  const run = async action => {
    if (backupState.busy) return;
    backupState.busy = true;
    for (const button of buttons) button.disabled = true;
    status.textContent = '';
    try { await action(); }
    catch (error) { status.textContent = error.message || '备份操作失败'; }
    finally {
      backupState.busy = false;
      for (const button of buttons) button.disabled = false;
    }
  };
  $('#btnBackupExport').onclick = () => run(async () => {
    await flushBackupChanges();
    const result = await window.api.exportBackup();
    if (result.canceled) return;
    if (!result.ok) throw new Error('导出失败：' + result.error);
    status.textContent = '已导出 ' + result.filePath.split(/[\\/]/).pop();
    toast('备份已导出');
  });
  $('#btnBackupImport').onclick = () => run(async () => {
    clearSelection();
    const result = await window.api.inspectBackup();
    if (result.canceled) return;
    if (!result.ok) throw new Error('无法读取备份：' + result.error);
    const info = result.summary;
    $('#backupSummary').textContent = '版本 ' + info.appVersion + ' · ' + new Date(info.exportedAt).toLocaleString()
      + ' · 红心 ' + info.favorites + ' 首 · 自建歌单 ' + info.playlists + ' 个 · 设置 ' + info.settingsKeys + ' 项';
    backupState.selected = result;
    box.hidden = false;
  });
  const importSelected = mode => run(async () => {
    if (!backupState.selected) return;
    const filePath = backupState.selected.filePath;
    backupState.settingsDeferred = false;
    backupState.importing = true;
    let result;
    try {
      await flushBackupChanges();
      result = await window.api.importBackup({ filePath, mode });
    } finally {
      backupState.importing = false;
      if (!result?.ok) {
        if (backupState.settingsDeferred) saveSettings();
        if (S.listsDirty) saveUserLists();
      }
    }
    if (!result.ok) throw new Error('导入失败：' + result.error);
    clearSelection();
    const message = mode === 'merge' ? '备份已合并' : '备份已覆盖导入';
    status.textContent = message + ' · 当前有 ' + result.userLists.favorites.length + ' 首红心、'
      + result.userLists.playlists.length + ' 个自建歌单';
    toast(message);
  });
  $('#btnBackupMerge').onclick = () => importSelected('merge');
  $('#btnBackupOverwrite').onclick = () => importSelected('overwrite');
  $('#btnBackupCancel').onclick = () => { clearSelection(); status.textContent = ''; };
}

/* ---------------- 存储与缓存目录（设置页） ---------------- */
const cacheState = { busy: false, info: null };

function cacheRender(info) {
  if (info && info.ok) cacheState.info = info;
  const st = cacheState.info;
  const pathEl = $('#cachePath');
  const sizeEl = $('#cacheSize');
  const noteEl = $('#cacheNote');
  const btnPick = $('#btnCachePick');
  const btnOpen = $('#btnCacheOpen');
  const btnClear = $('#btnCacheClear');
  const btnReset = $('#btnCacheReset');
  if (pathEl) {
    pathEl.textContent = st ? st.dir : '无法读取';
    pathEl.title = st ? st.dir : '';
  }
  if (sizeEl) {
    sizeEl.textContent = cacheState.busy ? '处理中…' : (st ? fmtBytes(st.bytes) : '—');
  }
  if (noteEl && st) {
    if (st.pendingRestart) {
      noteEl.textContent = '新位置已保存：更新包已立即生效，网络缓存将在重启后切换至此目录';
    } else if (st.isCustom) {
      noteEl.textContent = '当前使用自定义缓存目录（含网络缓存与更新安装包）';
    } else {
      noteEl.textContent = '默认位置，存放音频网络缓存与更新安装包，可自由更改目录';
    }
  }
  if (btnPick) btnPick.disabled = cacheState.busy;
  if (btnOpen) btnOpen.disabled = cacheState.busy;
  if (btnClear) btnClear.disabled = cacheState.busy;
  if (btnReset) btnReset.disabled = cacheState.busy || !(st && st.isCustom);
}

async function cacheRefresh() {
  if (!window.api || !window.api.cacheInfo) return null;
  try {
    const r = await window.api.cacheInfo();
    if (r && r.ok) cacheRender(r);
    return r;
  } catch { return null; }
}

function cacheBind() {
  const btnPick = $('#btnCachePick');
  const btnOpen = $('#btnCacheOpen');
  const btnClear = $('#btnCacheClear');
  const btnReset = $('#btnCacheReset');

  if (btnPick) {
    btnPick.onclick = async () => {
      if (cacheState.busy || !window.api || !window.api.cachePick) return;
      cacheState.busy = true;
      cacheRender();
      try {
        const r = await window.api.cachePick();
        if (r && r.canceled) return;
        if (!r || !r.ok) { toast((r && r.error && r.error.message) || '更改缓存位置失败'); return; }
        cacheRender(r);
        toast(r.pendingRestart ? '缓存位置已更改，重启后网络缓存完全生效' : '缓存位置已更新', 3200);
      } catch (e) {
        toast('更改缓存位置失败：' + ((e && e.message) || e));
      } finally {
        cacheState.busy = false;
        cacheRender();
      }
    };
  }
  if (btnOpen) {
    btnOpen.onclick = async () => {
      if (!window.api || !window.api.cacheOpen) return;
      const r = await window.api.cacheOpen();
      if (!r || !r.ok) toast((r && r.error && r.error.message) || '无法打开缓存目录');
    };
  }
  if (btnClear) {
    btnClear.onclick = async () => {
      if (cacheState.busy || !window.api || !window.api.cacheClear) return;
      cacheState.busy = true;
      cacheRender();
      try {
        const r = await window.api.cacheClear();
        thumbUrl.clear();
        lyricPrefetch.clear();
        detailPrefetch.clear();
        if (r && r.ok) {
          cacheRender(r);
          toast(r.clearedBytes > 0 ? `已清理 ${fmtBytes(r.clearedBytes)} 缓存` : '缓存已清理');
        } else {
          toast('清理缓存失败');
        }
      } catch (e) {
        toast('清理缓存失败：' + ((e && e.message) || e));
      } finally {
        cacheState.busy = false;
        cacheRender();
      }
    };
  }
  if (btnReset) {
    btnReset.onclick = async () => {
      if (cacheState.busy || !window.api || !window.api.cacheReset) return;
      cacheState.busy = true;
      cacheRender();
      try {
        const r = await window.api.cacheReset();
        if (r && r.ok) {
          cacheRender(r);
          toast(r.pendingRestart ? '已恢复默认缓存位置，重启后完全生效' : '已恢复默认缓存位置', 3000);
        }
      } catch (e) {
        toast('恢复默认失败：' + ((e && e.message) || e));
      } finally {
        cacheState.busy = false;
        cacheRender();
      }
    };
  }
  cacheRefresh().catch(() => {});
}

/* ---------------- 软件更新（GitHub Releases） ---------------- */
const upd = {
  status: 'idle',    // idle | checking | latest | available | downloading | downloaded | error
  info: null,
  downloaded: 0,
  total: 0,
  percent: 0,
  filePath: '',
  err: ''
};

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

function updRender() {
  const stEl = $('#updState');
  const subEl = $('#updSub');
  const notesEl = $('#updNotes');
  const progEl = $('#updProg');
  const barEl = $('#updProgBar');
  const ptxtEl = $('#updProgTxt');
  const btnCheck = $('#btnUpdCheck');
  const btnAct = $('#btnUpdAction');
  const btnCancel = $('#btnUpdCancel');
  const btnSet = $('#btnSet');
  if (!stEl || !subEl) return;

  const info = upd.info;
  const hasNew = !!(info && info.hasUpdate);
  if (btnSet) btnSet.classList.toggle('has-upd', hasNew && (upd.status === 'available' || upd.status === 'downloaded'));

  stEl.className = 'v';
  if (upd.status === 'idle') {
    stEl.textContent = '未检查';
    stEl.classList.add('dim');
    subEl.textContent = '点击下方按钮检查 GitHub 最新发布';
  } else if (upd.status === 'checking') {
    stEl.textContent = '正在检查…';
    subEl.textContent = '正在连接 GitHub（AA1IMB/Nckik-music）…';
  } else if (upd.status === 'latest') {
    stEl.textContent = '已是最新';
    stEl.classList.add('ok');
    subEl.textContent = info
      ? `当前 v${info.currentVersion} 已是最新版本`
      : '当前已是最新版本';
  } else if (upd.status === 'available') {
    stEl.textContent = info ? `发现 v${info.latestVersion}` : '发现新版本';
    stEl.classList.add('new');
    if (info && info.asset) {
      const sz = info.asset.size ? ` · ${fmtBytes(info.asset.size)}` : '';
      subEl.textContent = `当前 v${info.currentVersion} → v${info.latestVersion}（${info.asset.name}${sz}）`;
    } else if (info) {
      subEl.textContent = `当前 v${info.currentVersion} → v${info.latestVersion}（发布页暂未附带安装包）`;
    }
  } else if (upd.status === 'downloading') {
    stEl.textContent = `${upd.percent}%`;
    stEl.classList.add('new');
    subEl.textContent = info && info.asset ? `正在下载 ${info.asset.name}…` : '正在下载更新包…';
  } else if (upd.status === 'downloaded') {
    stEl.textContent = '已就绪';
    stEl.classList.add('ok');
    subEl.textContent = info
      ? `v${info.latestVersion} 安装包已下载完成，点击「立即安装」启动更新`
      : '更新包已下载完成，点击「立即安装」启动更新';
  } else if (upd.status === 'error') {
    stEl.textContent = '检查失败';
    stEl.classList.add('err');
    subEl.textContent = upd.err || '检查更新时出现错误';
  }

  if (notesEl) {
    const showNotes = !!(info && info.hasUpdate && info.notes);
    notesEl.hidden = !showNotes;
    if (showNotes) notesEl.textContent = info.notes;
  }

  if (progEl && barEl && ptxtEl) {
    const showProg = upd.status === 'downloading' || upd.status === 'downloaded';
    progEl.hidden = !showProg;
    if (showProg) {
      barEl.style.width = `${clamp(upd.percent, 0, 100)}%`;
      ptxtEl.textContent = upd.total > 0
        ? `${upd.percent}% · ${fmtBytes(upd.downloaded)} / ${fmtBytes(upd.total)}`
        : (upd.downloaded > 0 ? `${fmtBytes(upd.downloaded)}` : `${upd.percent}%`);
    }
  }

  if (btnCheck) {
    btnCheck.disabled = upd.status === 'checking' || upd.status === 'downloading';
    btnCheck.textContent = upd.status === 'checking' ? '检查中…' : '检查更新';
  }
  if (btnAct) {
    if (upd.status === 'available') {
      btnAct.hidden = false;
      btnAct.disabled = false;
      btnAct.textContent = (info && info.asset) ? '下载更新' : '前往下载';
    } else if (upd.status === 'downloaded') {
      btnAct.hidden = false;
      btnAct.disabled = false;
      btnAct.textContent = '立即安装';
    } else {
      btnAct.hidden = true;
    }
  }
  if (btnCancel) {
    btnCancel.hidden = upd.status !== 'downloading';
  }
}

async function updCheck({ silent = false } = {}) {
  if (!window.api || !window.api.updCheck) return null;
  if (silent && upd.status !== 'idle') return null;
  if (upd.status === 'checking' || upd.status === 'downloading') return null;
  upd.status = 'checking';
  upd.err = '';
  updRender();
  try {
    const res = await window.api.updCheck();
    if (!res || !res.ok) {
      const msg = (res && res.error && res.error.message) || '检查更新失败';
      if (silent) {
        upd.status = 'idle';
        updRender();
      } else {
        upd.status = 'error';
        upd.err = msg;
        updRender();
        toast(msg);
      }
      return res;
    }
    upd.info = res;
    if (res.hasUpdate) {
      if (upd.filePath && upd.status === 'downloaded') {
        upd.status = 'downloaded';
      } else {
        upd.status = 'available';
        upd.filePath = '';
      }
      updRender();
      toast(`发现新版本 v${res.latestVersion} · 可在设置中直接更新`, 4200);
    } else {
      upd.status = 'latest';
      upd.filePath = '';
      updRender();
      if (!silent) toast(`当前 v${res.currentVersion} 已是最新版本`);
    }
    return res;
  } catch (e) {
    const msg = String((e && e.message) || e || '检查更新失败');
    if (silent) {
      upd.status = 'idle';
      updRender();
    } else {
      upd.status = 'error';
      upd.err = msg;
      updRender();
      toast(msg);
    }
    return null;
  }
}

async function updAction() {
  if (!window.api) return;
  const info = upd.info;
  if (upd.status === 'downloaded' && upd.filePath) {
    const r = await window.api.updInstall({ filePath: upd.filePath });
    if (!r || !r.ok) {
      const msg = (r && r.error && r.error.message) || '启动安装程序失败';
      upd.status = 'error';
      upd.err = msg;
      updRender();
      toast(msg);
      return;
    }
    toast('正在启动新版安装程序，播放器即将退出…', 4000);
    return;
  }
  if (!info || !info.asset) {
    window.api.updOpen(info && info.htmlUrl);
    return;
  }
  upd.status = 'downloading';
  upd.downloaded = 0;
  upd.total = info.asset.size || 0;
  upd.percent = 0;
  upd.err = '';
  updRender();
  const r = await window.api.updDownload({
    url: info.asset.url,
    name: info.asset.name,
    expectedSize: info.asset.size || 0
  });
  if (!r || !r.ok) {
    const cancelled = r && r.error && r.error.code === 'UPD_CANCELLED';
    if (cancelled) {
      upd.status = 'available';
      updRender();
      toast('已取消下载更新');
    } else {
      upd.status = 'error';
      upd.err = (r && r.error && r.error.message) || '下载更新失败';
      updRender();
      toast(upd.err);
    }
    return;
  }
  upd.status = 'downloaded';
  upd.filePath = r.filePath;
  upd.percent = 100;
  upd.downloaded = r.size || upd.downloaded;
  upd.total = r.size || upd.total;
  updRender();
  toast(`v${info.latestVersion} 已下载完成，点击「立即安装」开始更新`, 4500);
}

function updBind() {
  const btnCheck = $('#btnUpdCheck');
  const btnAct = $('#btnUpdAction');
  const btnCancel = $('#btnUpdCancel');
  const btnPage = $('#btnUpdPage');
  if (btnCheck) btnCheck.onclick = () => updCheck({ silent: false });
  if (btnAct) btnAct.onclick = () => updAction();
  if (btnCancel) btnCancel.onclick = () => { if (window.api && window.api.updCancel) window.api.updCancel(); };
  if (btnPage) btnPage.onclick = () => {
    if (window.api && window.api.updOpen) window.api.updOpen(upd.info && upd.info.htmlUrl);
  };
  if (window.api && window.api.onUpdProgress) {
    window.api.onUpdProgress(p => {
      if (!p || typeof p !== 'object') return;
      if (p.state === 'downloading') {
        upd.status = 'downloading';
        upd.downloaded = Number(p.downloaded) || 0;
        upd.total = Number(p.total) || 0;
        upd.percent = Number(p.percent) || 0;
        updRender();
      } else if (p.state === 'downloaded') {
        upd.status = 'downloaded';
        upd.percent = 100;
        if (p.filePath) upd.filePath = p.filePath;
        updRender();
      }
    });
  }
  updRender();
}

/* 翻译的显隐只用一个 body 类：切的时候不重建歌词节点、不碰 audio，
 * 关掉后行高变化会让列表偏离中轴，顺手重新居中一次。 */
function applyTransVisibility() {
  document.body.classList.toggle('no-tr', S.settings.lyricTrans === false);
  if (S.lastLy >= 0) centerLine(S.lastLy);
}

/* ------------------------------------------------------------------ 当前账号 */
/* 标题栏右上角的头像就是「现在用谁在听歌」：
 *   - 右键（或点击）展开下拉，四个音源各自的登录账号一览；
 *   - 点一条 → 主进程写 identity.json 并（QQ/酷狗）真正 switchTo；
 *   - 切完刷新歌单来源：网易云重拉首页、哔哩哔哩重置收藏夹、QQ/酷狗清缓存；
 *   - 播放列表的「选择歌单」按 S.idn.current 过滤，见 plSources()。
 * 身份只存 id 与昵称，凭证仍在主进程各自的安全存储里。
 */
const IDN = { open: false };

function idnRow(id) {
  return (S.idn.providers || []).find(x => x.id === id) || null;
}

function idnActiveAccount() {
  const row = idnRow(S.idn.current);
  if (!row) return null;
  const list = row.accounts || [];
  return list.find(a => a.id === (row.activeId || '')) || list[0] || null;
}

function idnPaint() {
  const btn = $('#btnIdn');
  const box = $('#idnAva');
  const now = $('#idnNow');
  if (!btn || !box) return;
  const row = idnRow(S.idn.current);
  const a = idnActiveAccount();
  const label = row ? row.label : '';
  btn.title = '当前账号：' + (a ? a.name + '（' + label + '）' : '未登录')
    + '\n右键切换音源账号';
  btn.classList.toggle('on', !!a);
  const ch = a ? String(a.name || '?').trim().charAt(0) : '';
  if (a && a.avatarUrl) {
    box.innerHTML = '<img alt="" src="' + esc(a.avatarUrl) + '">';
    /* 头像 URL 可能是别人的 CDN，过期/防盗链都正常发生：
     * 加载失败就回落到首字母，别留一个破图标。 */
    const im = box.querySelector('img');
    if (im) im.onerror = () => { box.textContent = ch || '·'; };
  } else {
    box.textContent = ch || '·';
  }
  if (now) now.textContent = a ? (a.name + ' · ' + label) : '未登录（点设置里的播放账号登录）';
}

function idnRenderList() {
  const box = $('#idnList');
  if (!box) return;
  const rows = [];
  for (const p of (S.idn.providers || [])) {
    const accs = p.accounts || [];
    const cur = p.id === S.idn.current;
    rows.push('<div class="idn-sec' + (cur ? ' on' : '') + '">' + esc(p.label)
      + '<small>' + (accs.length ? accs.length + ' 个账号' : (p.error ? '读取失败' : '未登录')) + '</small></div>');
    if (!accs.length) {
      rows.push('<div class="idn-empty">在「设置 → 播放账号」里扫码登录</div>');
      continue;
    }
    for (const a of accs) {
      const on = cur && (a.id === (p.activeId || '') || (!p.activeId && accs[0] === a));
      rows.push('<button class="idn-item' + (on ? ' on' : '') + '" data-p="' + esc(p.id)
        + '" data-a="' + esc(a.id) + '">'
        + '<span class="idn-ico" data-ch="' + esc(String(a.name || '?').trim().charAt(0) || '·') + '">'
        + (a.avatarUrl ? '<img alt="" src="' + esc(a.avatarUrl) + '">'
          : esc(String(a.name || '?').trim().charAt(0) || '·')) + '</span>'
        + '<span class="idn-meta"><b>' + esc(a.name) + '</b><small>' + esc(a.sub || '') + '</small></span>'
        + (on ? '<span class="idn-tick">当前</span>' : '') + '</button>');
    }
  }
  box.innerHTML = rows.join('') || '<div class="idn-empty">还没有任何账号</div>';
  box.querySelectorAll('.idn-ico img').forEach(im => {
    im.onerror = () => { im.parentNode.textContent = im.parentNode.dataset.ch || '·'; };
  });
  box.querySelectorAll('.idn-item').forEach(b => {
    b.onclick = () => idnSwitch(b.dataset.p, b.dataset.a);
  });
}

function idnPlace() {
  const pop = $('#idnPop');
  const btn = $('#btnIdn');
  if (!pop || !btn) return;
  const r = btn.getBoundingClientRect();
  pop.style.top = Math.round(r.bottom + 6) + 'px';
  pop.style.right = Math.max(8, Math.round(window.innerWidth - r.right)) + 'px';
}

function idnOpen(on) {
  const pop = $('#idnPop');
  if (!pop) return;
  IDN.open = !!on;
  pop.hidden = !IDN.open;
  if (IDN.open) { idnPlace(); idnLoad(true); }
}

function idnHide() { if (IDN.open) idnOpen(false); }

async function idnLoad(force) {
  try {
    const r = await window.api.idnGet();
    if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '读取失败');
    S.idn.current = r.current || '';
    S.idn.providers = r.providers || [];
  } catch (e) {
    if (force) toast('账号信息读取失败：' + ((e && e.message) || e));
    S.idn.providers = S.idn.providers || [];
  }
  idnPaint();
  if (IDN.open) idnRenderList();
}

/* 切过去之后，各音源要做的事不一样：
 *   网易云 → 重拉「我创建的歌单」，否则列表还是上一个人的；
 *   哔哩哔哩 → 清掉收藏夹缓存，下一次读会按新账号拉；
 *   QQ / 酷狗 → 清封面与取流缓存（歌单接口待接上游，如实提示）。 */
async function idnSwitch(provider, accountId) {
  idnHide();
  const row = idnRow(provider);
  const label = row ? row.label : provider;
  let r;
  try { r = await window.api.idnSet(provider, accountId); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (!r || !r.ok) {
    toast('切换失败：' + ((r && r.error && r.error.message) || '未知原因'), 3200);
    return;
  }
  if (r.snapshot) { S.idn.current = r.snapshot.current || provider; S.idn.providers = r.snapshot.providers || []; }
  idnPaint();
  thumbUrl.clear();
  try { await window.api.accInvalidate(provider); } catch {}

  if (provider === 'ne') {
    S.ne.home = { status: 'idle', err: '', data: null };
    S.ne.coll = null;
    neEnsureHome();
  } else if (provider === 'bil') {
    /* 先把登录态取回来再拉收藏夹：S.bil.status 还没就绪时
     * bilEnsureFavs 会直接按「未登录」返回，收藏夹就永远空着。 */
    await updateBilNote();
    bilFavsReset();
    bilEnsureFavs(true);
  }
  else if (provider === 'qqapp' || provider === 'kugou') {
    upEnsure(provider, true);
  }
  if (PL.view === 'pick') renderPl(); else if ($('#dLib').classList.contains('show')) renderLibrary();
  toast('已切换到 ' + label + (accountId ? '' : '（未登录）'), 2400);
}

function idnInit() {
  const btn = $('#btnIdn');
  if (!btn || !window.api.idnGet) return;
  btn.onclick = (e) => { e.stopPropagation(); idnOpen(!IDN.open); };
  btn.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); idnOpen(true); };
  document.addEventListener('click', (e) => {
    if (!IDN.open) return;
    if (e.target.closest('#idnPop') || e.target.closest('#btnIdn')) return;
    idnHide();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') idnHide(); });
  window.addEventListener('resize', () => { if (IDN.open) idnPlace(); });
  window.api.onIdnChanged ? window.api.onIdnChanged((snap) => {
    if (!snap) return;
    S.idn.current = snap.current || '';
    S.idn.providers = snap.providers || [];
    idnPaint();
    if (IDN.open) idnRenderList();
  }) : null;
  idnLoad(false);
  /* 当前账号是 QQ 音乐 / 酷狗时先预取歌单：等用户打开「选择歌单」再请求，
   * 那一下会看到空列表。失败也不打断启动（面板里会显示原因）。 */
  setTimeout(() => {
    const cur = S.idn.current;
    if (cur === 'qqapp' || cur === 'kugou') upEnsure(cur, false);
  }, 1200);
}

/* ------------------------------------------------------------------ 启动 */
(async function init() {
  if (!window.api) {                       // preload 没加载起来时不要抛一堆看不懂的错
    document.body.innerHTML = '<div style="padding:40px;font-size:14px">预加载脚本未加载，请重新安装应用。</div>';
    return;
  }
  // 配置读不出来也要能开：坏文件已在主进程改名留档，这里退到默认值继续跑
  const [settings, userLists] = await Promise.allSettled([window.api.getSettings(), window.api.getUserLists?.()]);
  S.settings = settings.status === 'fulfilled' ? settings.value : null;
  if (userLists.status === 'fulfilled' && userLists.value) installUserLists(userLists.value);
  const saved = (S.settings && typeof S.settings === 'object') ? S.settings : {};
  // 有没有显式存过 playlist：没有（= 这个功能上线前的老配置）就在曲库加载后用曲库播一次种
  const hadPlaylist = Object.prototype.hasOwnProperty.call(saved, 'playlist');
  if (!S.settings || typeof S.settings !== 'object') S.settings = { ...FALLBACK_SETTINGS };
  S.settings = { ...FALLBACK_SETTINGS, ...S.settings };
  S.settings.keyMap = M7Settings.normalizeKeyMap(S.settings.keyMap);
  S.settings.customTheme = normalizeCustomTheme(S.settings.customTheme);
  // 手改过 settings.json 的人什么都能写出来：只保留类型/范围可信的值，
  // 否则 audio.volume 超范围会直接抛 IndexSizeError。
  S.settings.volume = clamp(Number(S.settings.volume), 0, 1);
  if (!Number.isFinite(S.settings.volume)) S.settings.volume = 0.78;
  S.settings.playMode = migratePlayMode(saved);
  if (!S.settings.playPos || typeof S.settings.playPos !== 'object') S.settings.playPos = null;
  if (typeof S.settings.lyricTrans !== 'boolean') S.settings.lyricTrans = true;
  if (!S.settings.lyricOffsets || typeof S.settings.lyricOffsets !== 'object' || Array.isArray(S.settings.lyricOffsets)) S.settings.lyricOffsets = {};
  if (typeof S.settings.autoCheckUpdate !== 'boolean') S.settings.autoCheckUpdate = true;
  S.settings.usbExclusive = !!S.settings.usbExclusive;
  if (typeof S.settings.exclusiveDeviceId !== 'string') S.settings.exclusiveDeviceId = '';
  if (!['off', 'track', 'album'].includes(S.settings.replayGain)) S.settings.replayGain = 'off';
  S.settings.rgPreamp = Math.round(clamp(Number(S.settings.rgPreamp) || 0, -6, 6) * 2) / 2;
  S.settings.rgBypassBitPerfect = S.settings.rgBypassBitPerfect !== false;
  S.settings.watchDirs = Array.isArray(S.settings.watchDirs) ? S.settings.watchDirs.filter(dir => typeof dir === 'string' && dir) : [];
  S.settings.autoSyncDirs = S.settings.autoSyncDirs !== false;
  S.settings.playlist = plNormalize(S.settings.playlist);
  if (!['auto', 'dark', 'light'].includes(S.settings.theme)) S.settings.theme = 'auto';
  S.settings.lat = Number.isFinite(Number(S.settings.lat)) ? clamp(Number(S.settings.lat), -89.9, 89.9) : 31.2304;
  S.settings.lon = Number.isFinite(Number(S.settings.lon)) ? clamp(Number(S.settings.lon), -180, 180) : 121.4737;

  audio.volume = S.settings.volume;
  audio.muted = !!S.settings.muted;
  $('#volRange').value = Math.round(S.settings.volume * 100);
  $('#muteMark').classList.toggle('on', !!S.settings.muted);
  $('#inGeo').value = `${S.settings.lat}, ${S.settings.lon}`;

  bind();
  plBind();                             // 播放列表入口（原音质标签位置）
  if (window.P2) window.P2.init();
  syncToggles();
  renderReplayGainSettings();
  renderWatchDirs();
  plSyncBadge();
  applyTransVisibility();               // 先按上次的选择定好译文显隐，再画歌词
  setSource('local');
  // 上次扫过码的话，开机就把歌单在后台取回来：等用户点开「网易云」时已经是现成的
  updateNeNote().then(() => { if (S.ne.loggedIn) neEnsureHome(); }).catch(() => {});
  setAccent(NEUTRAL, false);
  applyTheme();
  measureScrub();
  paintMeta();
  renderLyrics();
  // 只有「曲库是空的」时候封面才是导入入口；有歌但没封面时点它不该弹文件框
  $('#cover').onclick = () => { if ($('#cover').classList.contains('onboard')) $('#btnAddFiles').click(); };

  syncClock();
  renderFrameOnce();                         // 初始静止态画一帧即可，播放时再启动 rAF 循环
  window.api.isFullscreen().then(applyFs).catch(() => {});

  try { S.tracks = ((await window.api.getLibrary()) || []).map(stripHeavy); }
  catch { S.tracks = []; }
  rebuildLibIndex();
  reconcileUserListIds();
  /* 老配置里没有 playlist（这个版本之前没有这个功能）：用曲库播一次种，
   * 免得升级后一开就是空列表、什么都播不了。用户清空过列表（存了 []）就不再播种。 */
  if (!hadPlaylist && S.tracks.length) {
    S.settings.playlist = S.tracks.map(plToItem);
    plSave();
  }
  rebuildQueue();
  renderLibrary();
  plSyncBadge();
  renderPl();
  if (window.api.consumeOpenFiles) {
    window.api.onOpenFiles(files => enqueueOpenFiles(files));
    enqueueOpenFiles(window.api.consumeOpenFiles().catch(() => []), true);
  } else restorePos();
  setTimeout(() => {
    if (S.settings.autoSyncDirs && S.settings.watchDirs.length) void syncLocalLibrary({ silent: true });
  }, 2000);
  syncTaskbarState(true);
  healNetCovers();                       // 补齐老数据里缺失的网易云封面（后台跑，不挡启动）

  loadDevices();
  idnInit();
  registerGlobalKeys();
  /* 设置页的版本号取自打包元数据（package.json 的 version），不再手写常量 */
  if (window.api && window.api.appVersion) {
    window.api.appVersion().then(v => { const el = document.getElementById('verNum'); if (el) el.textContent = 'v' + v; }).catch(() => {});
  }
  if (S.settings.autoCheckUpdate !== false) {
    setTimeout(() => { updCheck({ silent: true }).catch(() => {}); }, 3500);
  }
  const op = new URLSearchParams(location.search).get('open');
  if (op === 'lib') openDrawer($('#dLib'));
  else if (op === 'set') openDrawer($('#dSet'));
  setInterval(() => { if (S.settings.theme === 'auto') applyTheme(); }, 60000);
})().catch(e => {
  // 任何初始化异常都别留一块白屏：至少给一句人话
  try { toast('初始化失败：' + ((e && e.message) || e), 6000); } catch {}
  console.error('init failed', e);
});
