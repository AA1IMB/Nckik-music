'use strict';

/* ---------------- 100% 本地隐私听歌统计与视觉年报 ---------------- */
const statsCore = window.NckikCore.stats;
const STATS_SOURCE_LABELS = Object.freeze({
  local: '本地曲库',
  netease: '网易云',
  bilibili: '哔哩哔哩',
  qqapp: 'QQ 音乐',
  kugou: '酷狗',
  navidrome: 'Navidrome',
  webdav: 'WebDAV',
  lan: '局域网'
});

const STATS_SOURCE_COLORS = Object.freeze({
  local: '#69b3ff',
  netease: '#ef5b5b',
  bilibili: '#fb7299',
  qqapp: '#31c27c',
  kugou: '#3b82f6',
  navidrome: '#f59e0b',
  webdav: '#a78bfa',
  lan: '#2dd4bf'
});

const STATS_RANGES_LABEL = Object.freeze({
  '7d': '近 7 天',
  month: '本月',
  year: '年度',
  all: '全部'
});

const statsUi = {
  range: 'all',
  year: new Date().getFullYear(),
  mode: 'dashboard',      // dashboard | card
  rankTab: 'tracks',      // tracks | artists | albums
  cardStyle: 'white',     // white | black
  cardStyleInitialized: false,
  openedOnce: false,
  cardAspect: 'portrait', // portrait (1080x1920) | square (1080x1080)
  hideSourcesInCard: false,
  hideTitlesInCard: false,
  hiddenTracks: new Set(),
  hiddenSources: new Set(),
  privacyOpen: false,
  loaded: false,
  heatCells: []
};

function statsTzOffsetMin() {
  return -new Date().getTimezoneOffset();
}

function emptyStatsStore() {
  return { version: statsCore.STATS_VERSION, updatedAt: 0, events: [] };
}

function currentStatsStore() {
  if (!S.stats || !Array.isArray(S.stats.events)) S.stats = emptyStatsStore();
  return S.stats;
}

function statsAvailableYears(events) {
  const tz = statsTzOffsetMin();
  const years = new Set([new Date().getFullYear()]);
  for (const ev of events) {
    const parts = statsCore.localDateParts(ev.playedAt, tz);
    if (parts.year > 1970) years.add(parts.year);
  }
  return [...years].sort((a, b) => b - a);
}

// 仅使用本次安装生成的随机标记，避免将机器名或硬件编号写入同步记录。
let localStatsPrefix;
function statsOrigin() {
  if (!localStatsPrefix) {
    const key = 'statsOrigin294';
    let id;
    try { id = localStorage.getItem(key); } catch {}
    if (!/^[a-f0-9]{16}$/.test(id || '')) {
      id = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
      try { localStorage.setItem(key, id); } catch {}
    }
    localStatsPrefix = 'win_' + id + '_';
  }
  return localStatsPrefix;
}

function deviceEvents(events) {
  if (statsUi.device === 'here') return events.filter(ev => ev.id.startsWith(statsOrigin()));
  return statsUi.device ? events.filter(ev => ev.device === statsUi.device) : events;
}

function buildStatsReport(overrides = {}) {
  const store = currentStatsStore();
  return statsCore.aggregateStats(deviceEvents(store.events), {
    range: overrides.range ?? statsUi.range,
    year: overrides.year ?? statsUi.year,
    nowMs: Date.now(),
    tzOffsetMin: statsTzOffsetMin(),
    hiddenTracks: [...statsUi.hiddenTracks],
    hiddenSources: [...statsUi.hiddenSources],
    includeInsights: true,
    topLimit: overrides.topLimit ?? 12
  });
}

function refreshStatsStorageSummary() {
  const el = $('#statsStorageSummary');
  if (!el) return;
  const store = currentStatsStore();
  if (!store.events.length) {
    el.textContent = '尚无有效播放记录';
    return;
  }
  const totalSec = store.events.reduce((sum, e) => sum + (Number(e.listenedSec) || 0), 0);
  el.textContent = `已记录 ${store.events.length} 次有效播放 · 累计 ${statsCore.formatDurationText(totalSec)}`;
}

let statsReadRevision = 0;
function showStatsReview(review) {
  const box = $('#statsReview');
  if (!box) return;
  box.hidden = !review;
  if (!review) {
    $('#statsReviewText').textContent = '';
    $('#statsAccept').onclick = $('#statsReject').onclick = null;
    return;
  }
  const date = ms => new Date(ms).toLocaleDateString();
  $('#statsReviewText').textContent = '本次跳过旧记录或时间异常记录 ' + review.count + ' 条（' +
    date(review.from) + ' 至 ' + date(review.to) + '），5 分钟内可导入。';
  const decide = async accept => {
    try {
      if (!await window.api.reviewStats(review.token, accept)) toast('记录已更新或过期，请重新同步');
      await loadListeningStats();
    } catch { toast('处理失败，请重试'); }
  };
  $('#statsAccept').onclick = () => decide(true);
  $('#statsReject').onclick = () => decide(false);
}
async function loadListeningStats() {
  if (!window.api?.getStats) return currentStatsStore();
  try {
    const revision = ++statsReadRevision;
    const raw = await window.api.getStats();
    if (revision !== statsReadRevision) return currentStatsStore();
    showStatsReview(raw?.review);
    S.stats = statsCore.normalizeStatsStore(raw);
    statsUi.loaded = true;
    refreshStatsStorageSummary();
    if ($('#statsModal')?.open) renderStatsModal();
  } catch {}
  return currentStatsStore();
}

function applyMergedStatsFromBackup(store) {
  if (!store) return;
  ++statsReadRevision;
  showStatsReview(null);
  S.stats = statsCore.normalizeStatsStore(store);
  statsUi.loaded = true;
  refreshStatsStorageSummary();
  if ($('#statsModal')?.open) renderStatsModal();
}

/* ---------------- 实时播放采集（混音 + WASAPI 独占统一口） ---------------- */
let statsSession = null;

function buildStatsEventFromSession(session) {
  if (!session?.track) return null;
  const track = session.track;
  const durationSec = Math.max(0, Math.round(Number(session.durationSec || track.duration) || 0));
  const listenedSec = Math.round(session.listenedSec);
  if (!statsCore.isValidPlay(listenedSec, durationSec)) return null;

  const playbackTrack = playbackTrackOf(track) || track;
  const rawKey = String(track.path || track.id || '');
  const source = statsCore.normalizeSource(track.source || sourceOf(rawKey), rawKey);
  const libIndex = window.NckikCore.libraryIndex;
  const hiRes = !!(playbackTrack.level === 'hires' || (libIndex && libIndex.isHiResTrack(playbackTrack)));
  const lossless = !!(hiRes || playbackTrack.lossless || (libIndex && libIndex.isLosslessTrack(playbackTrack)));
  const codec = String(playbackTrack.codec || (hiRes || lossless ? 'FLAC' : '')).slice(0, 16).toUpperCase();

  return {
    id: session.eventId,
    trackKey: rawKey,
    title: String(track.title || '未知曲目').slice(0, 120),
    artist: String(track.artist || '').slice(0, 80),
    album: String(track.album || '').slice(0, 120),
    source,
    playedAt: session.startedAt,
    listenedSec,
    durationSec,
    hiRes,
    lossless,
    codec,
    device: 'windows'
  };
}

function commitStatsSession(session, { sync = false } = {}) {
  const payload = buildStatsEventFromSession(session);
  if (!payload) return false;
  if (payload.listenedSec <= session.lastCommittedSec) return false;
  session.lastCommittedSec = payload.listenedSec;
  if (sync) {
    if (window.api?.recordStatsEventSync) window.api.recordStatsEventSync(payload);
    return true;
  }
  if (window.api?.recordStatsEvent) {
    window.api.recordStatsEvent(payload).then(res => {
      if (res?.ok && res.event) {
        S.stats = statsCore.mergeStats(currentStatsStore(), {
          version: statsCore.STATS_VERSION,
          updatedAt: res.event.playedAt,
          events: [res.event]
        });
        refreshStatsStorageSummary();
        if ($('#statsModal')?.open) renderStatsModal();
      }
    }).catch(() => {});
  }
  return true;
}

function startStatsSession(track) {
  if (statsSession && (!track || statsSession.track?.path !== track.path)) {
    commitStatsSession(statsSession);
    statsSession = null;
  }
  if (!track) return;
  if (statsSession && statsSession.track?.path === track.path) return;
  const startedAt = Date.now();
  const keyHash = statsCore.fnv1a32(String(track.path || track.title || ''));
  statsSession = {
    track,
    eventId: `${statsOrigin()}${startedAt}_${keyHash}`,
    startedAt,
    listenedSec: 0,
    durationSec: Number(track.duration) || 0,
    lastCommittedSec: 0
  };
}

function accumulateStatsDelta(track, deltaSec, durationSec) {
  if (!track || !Number.isFinite(deltaSec) || deltaSec <= 0) return;
  if (!statsSession || statsSession.track?.path !== track.path) startStatsSession(track);
  if (!statsSession) return;
  const safeDelta = Math.min(5, deltaSec);
  statsSession.listenedSec += safeDelta;
  if (Number.isFinite(durationSec) && durationSec > 0) statsSession.durationSec = durationSec;
  // 首次达到有效阈值立即落盘一次防崩溃丢失，切歌/播完用同 eventId 幂等更新精准总时长。
  if (statsSession.lastCommittedSec === 0
      && statsCore.isValidPlay(statsSession.listenedSec, statsSession.durationSec)) {
    commitStatsSession(statsSession);
  }
}

function finishStatsSession(sync = false) {
  if (!statsSession) return;
  commitStatsSession(statsSession, { sync });
  statsSession = null;
}

/* ---------------- 原生 Canvas 图表渲染（零外部库） ---------------- */
function readThemePalette() {
  const body = document.body || document.documentElement;
  const style = getComputedStyle(body);
  const get = (name, fallback) => (style.getPropertyValue(name) || '').trim() || fallback;
  const tone = body.dataset?.tone || body.dataset?.theme || 'dark';
  const isLight = tone === 'light';
  const rawAc = S.accent || get('--ac', '');
  const rawAcInk = S.accentInk || get('--acInk', '');
  const chartAccent = isVibrantHex(rawAcInk) ? rawAcInk : (isVibrantHex(rawAc) ? rawAc : '#e62024');
  return {
    isLight,
    base: get('--base', isLight ? '#f2f2f6' : '#0b0b0e'),
    panel: get('--panel', isLight ? '#ffffff' : '#18181d'),
    fg: get('--fg', isLight ? '#141418' : '#f5f5f7'),
    fg2: get('--fg2', isLight ? 'rgba(20,20,24,.62)' : 'rgba(245,245,247,.62)'),
    ac: isVibrantHex(rawAc) ? rawAc : '#e62024',
    acInk: chartAccent
  };
}

function hexToRgba(hex, alpha) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return `rgba(138, 180, 255, ${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function setupHiDpiCanvas(canvas, cssW, cssH) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function traceMonotoneCurve(ctx, pts) {
  const n = pts.length;
  if (!n) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  if (n === 1) return;
  const dx = pts[1].x - pts[0].x;
  if (dx <= 0) {
    for (let i = 1; i < n; i++) ctx.lineTo(pts[i].x, pts[i].y);
    return;
  }
  const d = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) d[i] = (pts[i + 1].y - pts[i].y) / dx;
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = (d[i - 1] * d[i] <= 0) ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  }
  const step = dx / 3;
  for (let i = 0; i < n - 1; i++) {
    ctx.bezierCurveTo(
      pts[i].x + step, pts[i].y + m[i] * step,
      pts[i + 1].x - step, pts[i + 1].y - m[i + 1] * step,
      pts[i + 1].x, pts[i + 1].y
    );
  }
}

function drawHourlyChart(canvas, report) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(260, Math.round(rect.width || 460));
  const h = Math.max(120, Math.round(rect.height || 150));
  const ctx = setupHiDpiCanvas(canvas, w, h);
  const pal = readThemePalette();
  ctx.clearRect(0, 0, w, h);

  const padL = 14, padR = 14, padT = 22, padB = 24;
  const cw = w - padL - padR;
  const ch = h - padT - padB;
  const maxVal = Math.max(1, ...report.hourly.map(x => x.sec));

  // 背景细网格
  ctx.strokeStyle = pal.isLight ? 'rgba(20,20,24,0.08)' : 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = padT + (ch * i) / 3;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
  }

  const pts = report.hourly.map((bucket, i) => ({
    x: padL + (cw * i) / 23,
    y: padT + ch - (bucket.sec / maxVal) * ch * 0.92,
    bucket
  }));

  // 柔和面积填充（单调三次样条，严格穿过每个采样点与峰值点）
  const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
  grad.addColorStop(0, hexToRgba(pal.acInk, pal.isLight ? 0.24 : 0.34));
  grad.addColorStop(1, hexToRgba(pal.acInk, 0.02));
  ctx.beginPath();
  traceMonotoneCurve(ctx, pts);
  ctx.lineTo(pts[23].x, padT + ch);
  ctx.lineTo(pts[0].x, padT + ch);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // 主曲线描边
  ctx.beginPath();
  traceMonotoneCurve(ctx, pts);
  ctx.strokeStyle = pal.acInk;
  ctx.lineWidth = 2.2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();

  // 峰值标注
  if (report.peakHour >= 0 && report.totalPlays > 0) {
    const pk = pts[report.peakHour];
    ctx.beginPath();
    ctx.arc(pk.x, pk.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = pal.acInk;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = pal.isLight ? '#ffffff' : '#18181d';
    ctx.stroke();

    const label = `${String(report.peakHour).padStart(2, '0')}:00 峰值`;
    ctx.font = '600 11px system-ui, "Microsoft YaHei UI", sans-serif';
    ctx.textAlign = 'left';
    const tw = ctx.measureText(label).width;
    const lx = Math.max(padL, Math.min(w - padR - tw, pk.x - tw / 2));
    ctx.fillStyle = pal.isLight ? '#141418' : pal.acInk;
    ctx.fillText(label, lx, Math.max(13, pk.y - 9));
  }

  // X 轴刻度
  ctx.font = '11px system-ui, "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = pal.fg2;
  ctx.textAlign = 'center';
  for (const hr of [0, 4, 8, 12, 16, 20, 23]) {
    const x = padL + (cw * hr) / 23;
    ctx.fillText(String(hr).padStart(2, '0') + 'h', x, h - 6);
  }
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawHeatmapChart(canvas, report) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(240, Math.round(rect.width || 320));
  const h = Math.max(118, Math.round(rect.height || 136));
  const ctx = setupHiDpiCanvas(canvas, w, h);
  const pal = readThemePalette();
  ctx.clearRect(0, 0, w, h);

  const cols = 12;
  const rows = 7;
  const padL = 22, padT = 8, padR = 8, padB = 18;
  const gap = 4;
  const cellW = Math.max(8, Math.floor((w - padL - padR - gap * (cols - 1)) / cols));
  const cellH = Math.max(8, Math.floor((h - padT - padB - gap * (rows - 1)) / rows));
  const size = Math.min(cellW, cellH, 16);
  const gridW = cols * size + (cols - 1) * gap;
  const startX = padL + Math.max(0, Math.floor((w - padL - padR - gridW) / 2));

  const levels = pal.isLight
    ? ['rgba(20,20,24,0.08)', hexToRgba(pal.acInk, 0.28), hexToRgba(pal.acInk, 0.52), hexToRgba(pal.acInk, 0.78), pal.acInk]
    : ['rgba(255,255,255,0.09)', hexToRgba(pal.acInk, 0.28), hexToRgba(pal.acInk, 0.52), hexToRgba(pal.acInk, 0.78), pal.acInk];

  ctx.font = '10px system-ui, "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = pal.fg2;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const rowLabels = ['一', '', '三', '', '五', '', '日'];
  for (let r = 0; r < rows; r++) {
    if (rowLabels[r]) ctx.fillText(rowLabels[r], startX - 6, padT + r * (size + gap) + size / 2);
  }

  statsUi.heatCells = [];
  for (let i = 0; i < report.heatmap.length; i++) {
    const cell = report.heatmap[i];
    const col = Math.floor(i / rows);
    const row = i % rows;
    const x = startX + col * (size + gap);
    const y = padT + row * (size + gap);
    roundRectPath(ctx, x, y, size, size, 3.5);
    ctx.fillStyle = levels[Math.max(0, Math.min(4, cell.level))];
    ctx.fill();
    statsUi.heatCells.push({ x, y, size, cell });
  }

  // 图例
  const legendY = padT + rows * (size + gap) + 5;
  ctx.textAlign = 'left';
  ctx.fillStyle = pal.fg2;
  ctx.fillText('近 12 周活跃度', startX, legendY + 4);
  let lx = startX + gridW - (5 * 10 + 4 * 3);
  for (let lv = 0; lv < 5; lv++) {
    roundRectPath(ctx, lx + lv * 13, legendY, 10, 10, 2.5);
    ctx.fillStyle = levels[lv];
    ctx.fill();
  }
}

/* ---------------- 高清纯色极简听歌报告离屏渲染器（宣传片色调） ---------------- */
const graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

function splitGraphemes(str) {
  if (graphemeSegmenter) return [...graphemeSegmenter.segment(str)].map(seg => seg.segment);
  return Array.from(str);
}

function fitText(ctx, text, maxWidth) {
  const s = String(text || '');
  if (maxWidth <= 0 || !s) return '';
  if (ctx.measureText(s).width <= maxWidth) return s;
  const units = splitGraphemes(s);
  if (units.length <= 1) return '…';
  let lo = 0;
  let hi = units.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = units.slice(0, mid).join('') + '…';
    if (ctx.measureText(candidate).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo <= 0 ? '…' : units.slice(0, lo).join('') + '…';
}

function allocateSourceBarWidths(ratios, totalWidth, minSegmentWidth = 8) {
  const n = Array.isArray(ratios) ? ratios.length : 0;
  if (!n || totalWidth <= 0) return [];
  const effMin = Math.min(minSegmentWidth, totalWidth / n);
  const weights = ratios.map(r => Math.max(0, Number(r) || 0));
  const wSum = weights.reduce((a, b) => a + b, 0);
  if (wSum <= 0) weights.fill(1);
  const locked = new Array(n).fill(false);
  const widths = new Array(n).fill(0);
  let remaining = totalWidth;
  while (true) {
    let freeWeight = 0;
    let freeCount = 0;
    for (let i = 0; i < n; i++) {
      if (!locked[i]) { freeWeight += weights[i]; freeCount++; }
    }
    if (freeWeight <= 0) {
      if (freeCount > 0) {
        const share = Math.max(0, remaining / freeCount);
        for (let i = 0; i < n; i++) if (!locked[i]) widths[i] = share;
      }
      break;
    }
    let newlyLocked = false;
    for (let i = 0; i < n; i++) {
      if (!locked[i]) {
        const share = remaining * (weights[i] / freeWeight);
        if (share < effMin) {
          locked[i] = true;
          widths[i] = effMin;
          remaining -= effMin;
          newlyLocked = true;
        }
      }
    }
    if (!newlyLocked) {
      for (let i = 0; i < n; i++) {
        if (!locked[i]) widths[i] = Math.max(0, remaining * (weights[i] / freeWeight));
      }
      break;
    }
  }
  let sumBefore = 0;
  for (let i = 0; i < n - 1; i++) sumBefore += widths[i];
  widths[n - 1] = Math.max(0, totalWidth - sumBefore);
  return widths;
}

function isVibrantHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return (max - min) >= 36 && max >= 96;
}

const REPORT_THEMES = Object.freeze({
  white: {
    bg: '#f6f4ec',       // 宣传片暖白底色（纯色无渐变）
    surface: '#ffffff',
    chip: '#f3f0e6',
    fg: '#111115',       // 宣传片黑胶墨色
    muted: '#5d5d67',
    subtle: '#6e6e78',
    border: '#e3dfd3',
    rule: '#111115',
    accent: '#e62024',   // 宣传片黑胶红
    chartFill: 'rgba(230, 32, 36, 0.10)'
  },
  black: {
    bg: '#111115',       // 宣传片纯黑胶底色（纯色无渐变）
    surface: '#19191f',
    chip: '#121217',
    fg: '#f6f4ec',       // 宣传片暖白字色
    muted: '#9c9ca8',
    subtle: '#8e8e9a',
    border: '#272731',
    rule: '#2f2f3c',
    accent: '#e62024',   // 宣传片黑胶红
    chartFill: 'rgba(230, 32, 36, 0.14)'
  }
});

// 与应用图标（player/tools/make-ico.py 与 Android ic_launcher_foreground.xml）共用的 29 段手写 N 闭合三次贝塞尔轮廓
const HANDWRITTEN_N_CUBICS = [
  [[0.14680, 0.14017], [0.15998, 0.04977], [0.17157, -0.04096], [0.18417, -0.13146]],
  [[0.18417, -0.13146], [0.19307, -0.19536], [0.20195, -0.25926], [0.21111, -0.32313]],
  [[0.21111, -0.32313], [0.21655, -0.36101], [0.21952, -0.40621], [0.23245, -0.44203]],
  [[0.23245, -0.44203], [0.23696, -0.45454], [0.24324, -0.46698], [0.25239, -0.47677]],
  [[0.25239, -0.47677], [0.28527, -0.51189], [0.35183, -0.50898], [0.38272, -0.47259]],
  [[0.38272, -0.47259], [0.39734, -0.45536], [0.40149, -0.43425], [0.40050, -0.41224]],
  [[0.40050, -0.41224], [0.39918, -0.38327], [0.39239, -0.35315], [0.38734, -0.32456]],
  [[0.38734, -0.32456], [0.37893, -0.27689], [0.37120, -0.22916], [0.36399, -0.18130]],
  [[0.36399, -0.18130], [0.33955, -0.01915], [0.32046, 0.14387], [0.29557, 0.30586]],
  [[0.29557, 0.30586], [0.28694, 0.36201], [0.28415, 0.42448], [0.22284, 0.44774]],
  [[0.22284, 0.44774], [0.21271, 0.45159], [0.20222, 0.45362], [0.19143, 0.45454]],
  [[0.19143, 0.45454], [0.17788, 0.45570], [0.16458, 0.45508], [0.15153, 0.45100]],
  [[0.15153, 0.45100], [0.10303, 0.43585], [0.07493, 0.37069], [0.05158, 0.32937]],
  [[0.05158, 0.32937], [0.00156, 0.24085], [-0.04226, 0.14739], [-0.08549, 0.05537]],
  [[-0.08549, 0.05537], [-0.10716, 0.00923], [-0.12822, -0.03752], [-0.15115, -0.08304]],
  [[-0.15115, -0.08304], [-0.15379, -0.08620], [-0.15642, -0.08937], [-0.15905, -0.09253]],
  [[-0.15905, -0.09253], [-0.17381, -0.00506], [-0.18461, 0.08305], [-0.19585, 0.17102]],
  [[-0.19585, 0.17102], [-0.20370, 0.23238], [-0.21016, 0.29384], [-0.21764, 0.35523]],
  [[-0.21764, 0.35523], [-0.22192, 0.39036], [-0.22493, 0.44275], [-0.24826, 0.47076]],
  [[-0.24826, 0.47076], [-0.28045, 0.50942], [-0.35428, 0.50760], [-0.38340, 0.46606]],
  [[-0.38340, 0.46606], [-0.39895, 0.44388], [-0.39990, 0.41431], [-0.39751, 0.38833]],
  [[-0.39751, 0.38833], [-0.37722, 0.16734], [-0.33741, -0.05493], [-0.30529, -0.27462]],
  [[-0.30529, -0.27462], [-0.29730, -0.32931], [-0.29543, -0.41366], [-0.23215, -0.43299]],
  [[-0.23215, -0.43299], [-0.21918, -0.43696], [-0.20567, -0.43743], [-0.19222, -0.43678]],
  [[-0.19222, -0.43678], [-0.17639, -0.43602], [-0.15975, -0.43301], [-0.14510, -0.42683]],
  [[-0.14510, -0.42683], [-0.13238, -0.42147], [-0.12152, -0.41425], [-0.11286, -0.40339]],
  [[-0.11286, -0.40339], [-0.09035, -0.37516], [-0.07300, -0.32909], [-0.05807, -0.29575]],
  [[-0.05807, -0.29575], [-0.01304, -0.19515], [0.03051, -0.09400], [0.07722, 0.00586]],
  [[0.07722, 0.00586], [0.09810, 0.05051], [0.11937, 0.09990], [0.14680, 0.14017]]
];

function drawAppIconBadge(ctx, x, y, size, theme, isBlack) {
  const radius = size * 0.24;
  ctx.save();
  roundRectPath(ctx, x, y, size, size, radius);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  if (!isBlack) {
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  const cx = x + size / 2;
  const cy = y + size / 2;
  const scale = size * 0.72;
  ctx.beginPath();
  ctx.moveTo(cx + HANDWRITTEN_N_CUBICS[0][0][0] * scale, cy + HANDWRITTEN_N_CUBICS[0][0][1] * scale);
  for (const [, p1, p2, p3] of HANDWRITTEN_N_CUBICS) {
    ctx.bezierCurveTo(
      cx + p1[0] * scale, cy + p1[1] * scale,
      cx + p2[0] * scale, cy + p2[1] * scale,
      cx + p3[0] * scale, cy + p3[1] * scale
    );
  }
  ctx.closePath();
  ctx.fillStyle = '#e31e24';
  ctx.fill();
  ctx.restore();
  return size;
}

function drawSolidCard(ctx, x, y, w, h, r, theme) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = theme.surface;
  ctx.fill();
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function renderShareCardCanvas(canvas, report, opts = {}) {
  const style = opts.style === 'black' ? 'black' : 'white';
  const theme = REPORT_THEMES[style];
  const aspect = opts.aspect === 'square' ? 'square' : 'portrait';
  const W = 1080;
  const H = aspect === 'square' ? 1080 : 1920;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const fontStack = '"Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif';
  const displayStack = '"Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';

  // 1. 纯色背景（无渐变、无光晕、无玻璃层）
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, W, H);

  const pad = aspect === 'square' ? 64 : 72;
  const contentW = W - pad * 2;
  const rangeTitle = report.range === 'year'
    ? `${report.year} 听歌报告`
    : report.range === 'month' ? '本月听歌报告'
    : report.range === '7d' ? '近 7 天简报' : '听歌档案';

  // 2. 顶部极简宣传片风格品牌头（最新手写 N 应用图标）
  const iconSize = aspect === 'square' ? 36 : 44;
  const iconY = aspect === 'square' ? 52 : 68;
  const markW = drawAppIconBadge(ctx, pad, iconY, iconSize, theme, style === 'black');
  ctx.fillStyle = theme.fg;
  ctx.font = `700 ${aspect === 'square' ? 26 : 30}px ${displayStack}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText("Nckik's music", pad + markW + 14, iconY + iconSize * 0.73);

  ctx.fillStyle = theme.fg;
  ctx.font = `800 ${aspect === 'square' ? 48 : 60}px ${fontStack}`;
  const titleY = aspect === 'square' ? 150 : 188;
  ctx.fillText(rangeTitle, pad, titleY);

  const ruleY = titleY + (aspect === 'square' ? 22 : 28);
  ctx.fillStyle = theme.rule;
  ctx.fillRect(pad, ruleY, contentW, 2);

  // 3. Hero 卡片（听歌画像 + 4 项核心指标，零冗余小字）
  const heroY = ruleY + (aspect === 'square' ? 24 : 34);
  const heroH = aspect === 'square' ? 220 : 300;
  drawSolidCard(ctx, pad, heroY, contentW, heroH, 24, theme);

  // 宣传片黑胶红竖标点缀
  roundRectPath(ctx, pad + 36, heroY + (aspect === 'square' ? 32 : 42), 6, aspect === 'square' ? 38 : 48, 3);
  ctx.fillStyle = theme.accent;
  ctx.fill();

  ctx.fillStyle = theme.fg;
  ctx.font = `800 ${aspect === 'square' ? 38 : 48}px ${fontStack}`;
  ctx.fillText(
    fitText(ctx, report.persona, contentW - 96),
    pad + 58,
    heroY + (aspect === 'square' ? 64 : 82)
  );

  const hoursVal = report.totalSec >= 3600
    ? (report.totalSec / 3600).toFixed(1)
    : String(Math.floor(report.totalSec / 60));
  const hoursUnit = report.totalSec >= 3600 ? '小时' : '分钟';

  const metricsY = heroY + (aspect === 'square' ? 104 : 138);
  const metrics = [
    { val: hoursVal, label: hoursUnit, accent: true },
    { val: String(report.totalPlays), label: '播放' },
    { val: `${report.longestStreak} 天`, label: '连听' },
    { val: `${Math.round(report.hiResRatio * 100)}%`, label: 'Hi-Res' }
  ];
  const mGap = 16;
  const mW = (contentW - 72 - mGap * 3) / 4;
  const mH = aspect === 'square' ? 88 : 124;
  metrics.forEach((m, i) => {
    const mx = pad + 36 + i * (mW + mGap);
    roundRectPath(ctx, mx, metricsY, mW, mH, 16);
    ctx.fillStyle = theme.chip;
    ctx.fill();
    ctx.fillStyle = m.accent ? theme.accent : theme.fg;
    ctx.font = `800 ${aspect === 'square' ? 32 : 42}px ${displayStack}`;
    ctx.fillText(fitText(ctx, m.val, mW - 28), mx + 20, metricsY + (aspect === 'square' ? 46 : 64));
    ctx.fillStyle = theme.muted;
    ctx.font = `600 ${aspect === 'square' ? 17 : 20}px ${fontStack}`;
    ctx.fillText(fitText(ctx, m.label, mW - 28), mx + 20, metricsY + (aspect === 'square' ? 74 : 102));
  });

  if (aspect === 'portrait') {
    // 4. 竖版：最常聆听 Top 5
    const tracksY = heroY + heroH + 28;
    const tracksH = 456;
    drawSolidCard(ctx, pad, tracksY, contentW, tracksH, 24, theme);
    ctx.fillStyle = theme.muted;
    ctx.font = `700 22px ${fontStack}`;
    ctx.fillText('最常聆听', pad + 36, tracksY + 48);

    if (opts.hideTitlesInCard) {
      ctx.fillStyle = theme.fg;
      ctx.font = `700 32px ${fontStack}`;
      ctx.fillText(`${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手`, pad + 36, tracksY + 236);
    } else if (!report.topTracks.length) {
      ctx.fillStyle = theme.subtle;
      ctx.font = `500 26px ${fontStack}`;
      ctx.fillText('暂无曲目记录', pad + 36, tracksY + 236);
    } else {
      const list = report.topTracks.slice(0, 5);
      list.forEach((tr, idx) => {
        const ry = tracksY + 76 + idx * 72;
        if (idx > 0) {
          ctx.fillStyle = theme.border;
          ctx.fillRect(pad + 36, ry - 4, contentW - 72, 1);
        }
        ctx.font = `700 23px ${displayStack}`;
        const countStr = `${tr.plays} 次`;
        const countW = ctx.measureText(countStr).width;
        const maxTitleW = Math.max(120, (W - pad - 36) - countW - (pad + 96) - 18);

        ctx.fillStyle = idx === 0 ? theme.accent : theme.subtle;
        ctx.font = `800 26px ${displayStack}`;
        ctx.fillText(`0${idx + 1}`, pad + 36, ry + 38);

        ctx.fillStyle = theme.fg;
        ctx.font = `700 26px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.title, maxTitleW), pad + 96, ry + 30);

        ctx.fillStyle = theme.muted;
        ctx.font = `500 19px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.artist || '未知艺人', maxTitleW), pad + 96, ry + 56);

        ctx.textAlign = 'right';
        ctx.fillStyle = idx === 0 ? theme.accent : theme.muted;
        ctx.font = `700 23px ${displayStack}`;
        ctx.fillText(countStr, W - pad - 36, ry + 40);
        ctx.textAlign = 'left';
      });
    }

    // 5. 竖版：并排双卡（最爱歌手 + 24h 时段分布）
    const midY = tracksY + tracksH + 28;
    const midH = 344;
    const colGap = 24;
    const halfW = (contentW - colGap) / 2;
    drawSolidCard(ctx, pad, midY, halfW, midH, 24, theme);
    const rx = pad + halfW + colGap;
    drawSolidCard(ctx, rx, midY, halfW, midH, 24, theme);

    ctx.fillStyle = theme.muted;
    ctx.font = `700 22px ${fontStack}`;
    ctx.fillText('最爱歌手', pad + 32, midY + 46);
    const artists = report.topArtists.slice(0, 4);
    if (!artists.length || opts.hideTitlesInCard) {
      ctx.fillStyle = theme.subtle;
      ctx.font = `500 22px ${fontStack}`;
      ctx.fillText(opts.hideTitlesInCard ? '已隐藏' : '暂无记录', pad + 32, midY + 178);
    } else {
      artists.forEach((ar, idx) => {
        const ay = midY + 86 + idx * 60;
        const durStr = statsCore.formatDurationText(ar.sec);
        ctx.font = `500 19px ${fontStack}`;
        const durW = ctx.measureText(durStr).width;
        const maxNameW = Math.max(80, (pad + halfW - 30) - durW - (pad + 74) - 14);
        ctx.fillStyle = idx === 0 ? theme.accent : theme.subtle;
        ctx.font = `800 22px ${displayStack}`;
        ctx.fillText(`0${idx + 1}`, pad + 32, ay + 24);
        ctx.fillStyle = theme.fg;
        ctx.font = `700 24px ${fontStack}`;
        ctx.fillText(fitText(ctx, ar.artist, maxNameW), pad + 74, ay + 24);
        ctx.textAlign = 'right';
        ctx.fillStyle = theme.muted;
        ctx.font = `500 19px ${fontStack}`;
        ctx.fillText(durStr, pad + halfW - 30, ay + 24);
        ctx.textAlign = 'left';
      });
    }

    // 右卡：24h 时段分布（纯色面积 + 宣传片红主曲线）
    ctx.fillStyle = theme.muted;
    ctx.font = `700 22px ${fontStack}`;
    ctx.fillText('时段分布', rx + 32, midY + 46);
    if (report.peakHour >= 0 && report.totalPlays > 0) {
      ctx.textAlign = 'right';
      ctx.fillStyle = theme.accent;
      ctx.font = `700 22px ${displayStack}`;
      ctx.fillText(`${String(report.peakHour).padStart(2, '0')}:00`, rx + halfW - 32, midY + 46);
      ctx.textAlign = 'left';
    }

    const chartX = rx + 32, chartY = midY + 88, chartW = halfW - 64, chartH = 188;
    const maxSec = Math.max(1, ...report.hourly.map(b => b.sec));
    const hPts = report.hourly.map((b, i) => ({
      x: chartX + (chartW * i) / 23,
      y: chartY + chartH - (b.sec / maxSec) * chartH * 0.88
    }));
    ctx.beginPath();
    traceMonotoneCurve(ctx, hPts);
    ctx.lineTo(hPts[23].x, chartY + chartH);
    ctx.lineTo(hPts[0].x, chartY + chartH);
    ctx.closePath();
    ctx.fillStyle = theme.chartFill;
    ctx.fill();

    ctx.beginPath();
    traceMonotoneCurve(ctx, hPts);
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    if (report.peakHour >= 0 && report.totalPlays > 0) {
      const pk = hPts[report.peakHour];
      ctx.beginPath();
      ctx.arc(pk.x, pk.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = theme.accent;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = theme.surface;
      ctx.stroke();
    }

    ctx.fillStyle = theme.subtle;
    ctx.font = `600 18px ${displayStack}`;
    ctx.fillText('00', chartX, chartY + chartH + 30);
    ctx.textAlign = 'center';
    ctx.fillText('12', chartX + chartW / 2, chartY + chartH + 30);
    ctx.textAlign = 'right';
    ctx.fillText('23', chartX + chartW, chartY + chartH + 30);
    ctx.textAlign = 'left';

    // 6. 竖版底部：音源分布与徽章
    const botY = midY + midH + 28;
    const botH = 320;
    drawSolidCard(ctx, pad, botY, contentW, botH, 24, theme);
    ctx.fillStyle = theme.muted;
    ctx.font = `700 22px ${fontStack}`;
    ctx.fillText(opts.hideSourcesInCard ? '听歌印记' : '音源与印记', pad + 36, botY + 46);

    let badgeStartY = botY + 84;
    if (!opts.hideSourcesInCard && report.sources.length) {
      const barX = pad + 36, barY = botY + 76, barW = contentW - 72, barH = 22;
      ctx.save();
      roundRectPath(ctx, barX, barY, barW, barH, 11);
      ctx.clip();
      const segWidths = allocateSourceBarWidths(report.sources.map(s => s.ratio), barW, 8);
      let curX = barX;
      report.sources.forEach((s, idx) => {
        const segW = segWidths[idx] || 0;
        if (segW > 0) {
          ctx.fillStyle = STATS_SOURCE_COLORS[s.source] || theme.accent;
          ctx.fillRect(curX, barY, segW, barH);
          curX += segW;
        }
      });
      ctx.restore();

      let legX = barX;
      ctx.font = `600 20px ${fontStack}`;
      report.sources.slice(0, 5).forEach(s => {
        const txt = `${STATS_SOURCE_LABELS[s.source] || s.source} ${Math.round(s.ratio * 100)}%`;
        const wText = ctx.measureText(txt).width;
        if (legX + wText + 28 > barX + barW) return;
        ctx.beginPath();
        ctx.arc(legX + 7, barY + 48, 6, 0, Math.PI * 2);
        ctx.fillStyle = STATS_SOURCE_COLORS[s.source] || theme.accent;
        ctx.fill();
        ctx.fillStyle = theme.fg;
        ctx.fillText(txt, legX + 20, barY + 55);
        legX += wText + 40;
      });
      badgeStartY = botY + 162;
    }

    if (report.badges.length) {
      const bCols = Math.min(2, report.badges.length);
      const bW = (contentW - 72 - (bCols - 1) * 18) / bCols;
      report.badges.slice(0, 4).forEach((b, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const bx = pad + 36 + col * (bW + 18);
        const by = badgeStartY + row * 66;
        if (by + 52 > botY + botH - 16) return;
        roundRectPath(ctx, bx, by, bW, 52, 14);
        ctx.fillStyle = theme.chip;
        ctx.fill();
        ctx.fillStyle = theme.fg;
        ctx.font = `700 22px ${fontStack}`;
        ctx.fillText(fitText(ctx, b.title, bW - 36), bx + 20, by + 34);
      });
    }
  } else {
    // 方形卡片 1080×1080 紧凑双栏排版
    const bodyY = heroY + heroH + 24;
    const bodyH = 516;
    const colGap = 22;
    const leftW = Math.round(contentW * 0.57);
    const rightW = contentW - leftW - colGap;
    drawSolidCard(ctx, pad, bodyY, leftW, bodyH, 24, theme);
    const rx = pad + leftW + colGap;
    drawSolidCard(ctx, rx, bodyY, rightW, bodyH, 24, theme);

    ctx.fillStyle = theme.muted;
    ctx.font = `700 21px ${fontStack}`;
    ctx.fillText('最常聆听', pad + 32, bodyY + 46);
    if (opts.hideTitlesInCard) {
      ctx.fillStyle = theme.fg;
      ctx.font = `700 28px ${fontStack}`;
      ctx.fillText(`${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手`, pad + 32, bodyY + 250);
    } else if (!report.topTracks.length) {
      ctx.fillStyle = theme.subtle;
      ctx.font = `500 24px ${fontStack}`;
      ctx.fillText('暂无曲目记录', pad + 32, bodyY + 250);
    } else {
      report.topTracks.slice(0, 5).forEach((tr, idx) => {
        const ry = bodyY + 74 + idx * 84;
        if (idx > 0) {
          ctx.fillStyle = theme.border;
          ctx.fillRect(pad + 32, ry - 6, leftW - 64, 1);
        }
        const countStr = `${tr.plays} 次`;
        ctx.font = `700 22px ${displayStack}`;
        const countW = ctx.measureText(countStr).width;
        const maxTitleW = Math.max(100, (pad + leftW - 28) - countW - (pad + 82) - 14);
        ctx.fillStyle = idx === 0 ? theme.accent : theme.subtle;
        ctx.font = `800 24px ${displayStack}`;
        ctx.fillText(`0${idx + 1}`, pad + 32, ry + 34);
        ctx.fillStyle = theme.fg;
        ctx.font = `700 24px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.title, maxTitleW), pad + 82, ry + 28);
        ctx.fillStyle = theme.muted;
        ctx.font = `500 18px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.artist || '未知艺人', maxTitleW), pad + 82, ry + 54);
        ctx.textAlign = 'right';
        ctx.fillStyle = idx === 0 ? theme.accent : theme.muted;
        ctx.font = `700 22px ${displayStack}`;
        ctx.fillText(countStr, pad + leftW - 28, ry + 36);
        ctx.textAlign = 'left';
      });
    }

    ctx.fillStyle = theme.muted;
    ctx.font = `700 21px ${fontStack}`;
    ctx.fillText('最爱歌手', rx + 30, bodyY + 46);
    if (opts.hideTitlesInCard || !report.topArtists.length) {
      ctx.fillStyle = theme.subtle;
      ctx.font = `500 21px ${fontStack}`;
      ctx.fillText(opts.hideTitlesInCard ? '已隐藏' : '暂无记录', rx + 30, bodyY + 136);
    } else {
      report.topArtists.slice(0, 3).forEach((ar, idx) => {
        const ay = bodyY + 84 + idx * 58;
        ctx.fillStyle = idx === 0 ? theme.accent : theme.subtle;
        ctx.font = `800 21px ${displayStack}`;
        ctx.fillText(`0${idx + 1}`, rx + 30, ay + 24);
        ctx.fillStyle = theme.fg;
        ctx.font = `700 23px ${fontStack}`;
        ctx.fillText(fitText(ctx, ar.artist, rightW - 104), rx + 70, ay + 24);
      });
    }
    if (report.badges.length) {
      report.badges.slice(0, 3).forEach((b, idx) => {
        const by = bodyY + 292 + idx * 64;
        if (by + 50 > bodyY + bodyH - 16) return;
        roundRectPath(ctx, rx + 28, by, rightW - 56, 50, 14);
        ctx.fillStyle = theme.chip;
        ctx.fill();
        ctx.fillStyle = theme.fg;
        ctx.font = `700 21px ${fontStack}`;
        ctx.fillText(fitText(ctx, b.title, rightW - 88), rx + 46, by + 33);
      });
    }
  }

  // 7. 极简右下角日期落款（彻底移除左下角隐私小字）
  const today = new Date();
  const stamp = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getDate()).padStart(2, '0')}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = theme.subtle;
  ctx.font = `600 20px ${displayStack}`;
  ctx.fillText(`Nckik's music · ${stamp}`, W - pad, H - (aspect === 'square' ? 38 : 54));
  ctx.textAlign = 'left';
}

/* ---------------- 看板 UI 渲染与事件绑定 ---------------- */
function renderStatsModal() {
  const modal = $('#statsModal');
  if (!modal) return;
  const store = currentStatsStore();
  const years = statsAvailableYears(store.events);
  if (!years.includes(statsUi.year)) statsUi.year = years[0];

  const yearSel = $('#statsYearSel');
  if (yearSel) {
    yearSel.hidden = statsUi.range !== 'year';
    yearSel.replaceChildren(...years.map(y => new Option(`${y} 年`, String(y))));
    yearSel.value = String(statsUi.year);
  }

  for (const btn of $$('#statsRangeSeg button')) {
    const on = btn.dataset.range === statsUi.range;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  for (const btn of $$('#statsModeSeg button')) {
    const on = btn.dataset.mode === statsUi.mode;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }

  const report = buildStatsReport();
  const hiddenCount = statsUi.hiddenTracks.size + statsUi.hiddenSources.size;
  const privacyBtn = $('#btnStatsPrivacy');
  if (privacyBtn) {
    privacyBtn.textContent = hiddenCount ? `隐私筛选 (${hiddenCount})` : '隐私筛选';
    privacyBtn.classList.toggle('on', statsUi.privacyOpen || hiddenCount > 0);
  }
  const privacyPanel = $('#statsPrivacyPanel');
  if (privacyPanel) {
    privacyPanel.hidden = !statsUi.privacyOpen;
    if (statsUi.privacyOpen) renderPrivacyPanel();
  }

  $('#statsDashPane').hidden = statsUi.mode !== 'dashboard';
  $('#statsCardPane').hidden = statsUi.mode !== 'card';

  if (statsUi.mode === 'dashboard') {
    renderDashboardPane(report);
    renderDailyReview();
  } else {
    renderCardPane(report);
  }
}

function shiftStatsDate(date, delta) {
  return new Date(Date.parse(date + 'T00:00:00Z') + delta * 86400000).toISOString().slice(0, 10);
}

function renderDailyReview() {
  const nowMs = Date.now(), tzOffsetMin = statsTzOffsetMin();
  const today = statsCore.localDateParts(nowMs, tzOffsetMin).dateKey;
  const review = statsCore.dailyReview(deviceEvents(currentStatsStore().events), {
    nowMs, tzOffsetMin, range: statsUi.range, year: statsUi.year, hiddenTracks: [...statsUi.hiddenTracks], hiddenSources: [...statsUi.hiddenSources]
  });
  statsUi.review = review;
  const diff = review.recent - review.previous;
  const span = n => shiftStatsDate(today, n).slice(5);
  const fmt = s => s < 60 ? s + ' 秒' : statsCore.formatDurationText(s);
  $('#statsCompare').textContent = '近 7 天（' + span(-6) + ' 至今天，今日未结束）' + fmt(review.recent) +
    ' · 前 7 天（' + span(-13) + ' 至 ' + span(-7) + '）' + fmt(review.previous) +
    ' · ' + (diff ? (diff > 0 ? '增加 ' : '减少 ') + fmt(Math.abs(diff)) : '持平');
  if (statsUi.day) showStatsDay(statsUi.day, false);
}

function showStatsDay(date, focus = true) {
  const box = $('#statsDay');
  const nowMs = Date.now(), tzOffsetMin = statsTzOffsetMin();
  const today = statsCore.localDateParts(nowMs, tzOffsetMin).dateKey;
  if (date > today) return;
  statsUi.day = date;
  box.hidden = false;
  $('#dayTitle').textContent = date;
  $('#dayNext').disabled = date >= today;
  const day = statsCore.aggregateStats(statsUi.review.days.get(date) || [], { nowMs, tzOffsetMin, includeInsights: true });
  const names = {windows:'Windows',android:'Android',other:'其他设备'};
  const elapsed = sec => sec < 60 ? sec + ' 秒' : statsCore.formatDurationText(sec);
  const devices = Object.entries(day.insights.devices).map(([id, sec]) => names[id] + ' ' + elapsed(sec));
  $('#dayRows').innerHTML = '<p>' + [elapsed(day.totalSec), day.totalPlays + ' 次有效播放', ...devices].join(' · ') + '</p>' +
    (day.topTracks.map(t => `<div class="stats-rank-row"><span class="stats-rank-main">${esc([t.title, t.artist].filter(Boolean).join(" · "))}</span><span>${t.plays} 次</span></div>`).join('') || '当天没有听歌记录');
  if (focus) { box.scrollIntoView({block:'nearest'}); box.focus({preventScroll:true}); }
}

function renderPrivacyPanel() {
  const srcBox = $('#statsPrivacySources');
  if (srcBox) {
    srcBox.innerHTML = statsCore.SOURCES.map(src => {
      const hidden = statsUi.hiddenSources.has(src);
      return `<button type="button" class="sleep-chip${hidden ? ' on' : ''}" data-hide-src="${esc(src)}" aria-pressed="${hidden}">${hidden ? '已隐藏 · ' : ''}${esc(STATS_SOURCE_LABELS[src] || src)}</button>`;
    }).join('');
  }
  const info = $('#statsPrivacyHint');
  if (info) {
    info.textContent = statsUi.hiddenTracks.size || statsUi.hiddenSources.size
      ? `已临时隐藏 ${statsUi.hiddenTracks.size} 首曲目、${statsUi.hiddenSources.size} 个音源（仅影响看板与报告，不删除原记录）`
      : '点选音源或下方榜单隐藏按钮，可在看板和报告中隐藏敏感记录';
  }
  const resetBtn = $('#btnStatsPrivacyReset');
  if (resetBtn) resetBtn.hidden = statsUi.hiddenTracks.size === 0 && statsUi.hiddenSources.size === 0;
}

function renderDashboardPane(report) {
  $('#statsPersona').textContent = report.persona;
  $('#statsRangeSummary').textContent = report.totalPlays
    ? `${STATS_RANGES_LABEL[report.range]}${report.range === 'year' ? ' ' + report.year : ''} · 活跃 ${report.activeDays} 天 · 跨 ${report.sources.length} 个音源`
    : '播放曲目后自动累计';

  $('#stTotalTime').textContent = statsCore.formatDurationText(report.totalSec);
  $('#stTotalPlays').textContent = `${report.totalPlays} 次`;
  $('#stTotalSub').textContent = `${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手`;
  const playsSub = $('#stPlaysSub');
  if (playsSub) playsSub.textContent = `活跃 ${report.activeDays} 天`;
  $('#stStreak').textContent = `${report.currentStreak} 天`;
  $('#stStreakSub').textContent = `最长 ${report.longestStreak} 天`;
  $('#stHiRes').textContent = `${Math.round(report.hiResRatio * 100)}%`;
  $('#stHiResSub').textContent = `无损 ${Math.round(report.losslessRatio * 100)}%`;

  const badgesEl = $('#statsBadges');
  if (badgesEl) {
    badgesEl.innerHTML = report.badges.length
      ? report.badges.map(b => `<div class="stats-badge"><strong>${esc(b.title)}</strong><span>${esc(b.subtitle)}</span></div>`).join('')
      : '';
  }

  const deviceCard = $('#statsDevices');
  if (deviceCard) {
    const info = report.insights;
    deviceCard.hidden = !info || !report.totalSec;
    if (!deviceCard.hidden) {
      const duration = statsCore.formatDurationText;
      const labels = { windows: 'Windows', android: 'Android', other: '其他设备' };
      $('#statsDeviceList').innerHTML = Object.entries(labels).filter(([id]) => info.devices[id]).map(([id, name]) => {
        const sec = info.devices[id], pct = sec * 100 / report.totalSec;
        return `<div class="stats-src-row">
          <div class="stats-src-head"><span>${name}</span><small>${esc(duration(sec))} · ${Math.round(pct)}%</small></div>
          <div class="stats-bar"><i style="width:${pct}%;background:var(--acInk)"></i></div>
        </div>`;
      }).join('');
      $('#statsDailySummary').textContent = `活跃日平均 ${duration(Math.round(report.totalSec / report.activeDays))} · 单次平均 ${duration(Math.round(report.totalSec / report.totalPlays))} · 听得最久 ${info.peakDate}（${duration(info.peakSec)}）`;
    }
  }

  // 音源分布
  const srcList = $('#statsSourcesList');
  if (srcList) {
    if (!report.sources.length) {
      srcList.innerHTML = '<div class="stats-empty">这段时间没有播放记录</div>';
    } else {
      srcList.innerHTML = report.sources.map(row => {
        const pct = Math.max(2, Math.round(row.ratio * 100));
        const color = STATS_SOURCE_COLORS[row.source] || 'var(--acInk)';
        return `<div class="stats-src-row">
          <div class="stats-src-head">
            <span><i style="background:${color}"></i>${esc(STATS_SOURCE_LABELS[row.source] || row.source)}</span>
            <small>${row.plays} 次 · ${esc(statsCore.formatDurationText(row.sec))} · ${Math.round(row.ratio * 100)}%</small>
          </div>
          <div class="stats-bar"><i style="width:${pct}%;background:${color}"></i></div>
        </div>`;
      }).join('');
    }
  }

  // Top 榜单
  for (const btn of $$('#statsRankSeg button')) {
    const on = btn.dataset.rank === statsUi.rankTab;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  const rankList = $('#statsRankList');
  if (rankList) {
    if (statsUi.rankTab === 'tracks') {
      rankList.innerHTML = report.topTracks.length
        ? report.topTracks.map((tr, i) => `<div class="stats-rank-row">
            <span class="stats-rank-no">${String(i + 1).padStart(2, '0')}</span>
            <div class="stats-rank-main">
              <div class="stats-rank-t">${esc(tr.title)}${tr.hiRes ? '<em class="stats-hr">Hi-Res</em>' : ''}</div>
              <div class="stats-rank-s">${esc(tr.artist || '未知艺人')} · ${esc(STATS_SOURCE_LABELS[tr.source] || tr.source)}</div>
            </div>
            <span class="stats-rank-v">${tr.plays} 次 · ${esc(statsCore.formatDurationText(tr.sec))}</span>
            <button type="button" class="ghost mini stats-hide-btn" data-hide-track="${esc(tr.trackKey)}" title="在统计与报告中隐藏此曲">隐藏</button>
          </div>`).join('')
        : '<div class="stats-empty">暂无曲目榜单</div>';
    } else if (statsUi.rankTab === 'artists') {
      rankList.innerHTML = report.topArtists.length
        ? report.topArtists.map((ar, i) => `<div class="stats-rank-row">
            <span class="stats-rank-no">${String(i + 1).padStart(2, '0')}</span>
            <div class="stats-rank-main">
              <div class="stats-rank-t">${esc(ar.artist)}</div>
              <div class="stats-rank-s">听过 ${ar.trackCount} 首曲目</div>
            </div>
            <span class="stats-rank-v">${ar.plays} 次 · ${esc(statsCore.formatDurationText(ar.sec))}</span>
          </div>`).join('')
        : '<div class="stats-empty">暂无歌手榜单</div>';
    } else {
      rankList.innerHTML = report.topAlbums.length
        ? report.topAlbums.map((al, i) => `<div class="stats-rank-row">
            <span class="stats-rank-no">${String(i + 1).padStart(2, '0')}</span>
            <div class="stats-rank-main">
              <div class="stats-rank-t">${esc(al.album)}</div>
              <div class="stats-rank-s">${esc(al.artist || '群星')} · ${al.trackCount} 首</div>
            </div>
            <span class="stats-rank-v">${al.plays} 次 · ${esc(statsCore.formatDurationText(al.sec))}</span>
          </div>`).join('')
        : '<div class="stats-empty">暂无专辑榜单</div>';
    }
  }

  requestAnimationFrame(() => {
    drawHourlyChart($('#statsHourlyCanvas'), report);
    drawHeatmapChart($('#statsHeatCanvas'), report);
  });
}

function renderCardPane(report) {
  for (const btn of $$('#statsCardStyleSeg button')) {
    const on = btn.dataset.style === statsUi.cardStyle;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  for (const btn of $$('#statsCardAspectSeg button')) {
    const on = btn.dataset.aspect === statsUi.cardAspect;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  const lblSrc = $('#lblCardHideSources');
  if (lblSrc) lblSrc.hidden = statsUi.cardAspect !== 'portrait';
  const chkSrc = $('#chkCardHideSources');
  const chkTitle = $('#chkCardHideTitles');
  if (chkSrc) chkSrc.checked = statsUi.hideSourcesInCard;
  if (chkTitle) chkTitle.checked = statsUi.hideTitlesInCard;

  const canvas = $('#statsShareCanvas');
  if (canvas) {
    canvas.dataset.aspect = statsUi.cardAspect;
    renderShareCardCanvas(canvas, report, {
      style: statsUi.cardStyle,
      aspect: statsUi.cardAspect,
      hideSourcesInCard: statsUi.hideSourcesInCard,
      hideTitlesInCard: statsUi.hideTitlesInCard
    });
  }
}

async function openStatsModal(initialMode = 'dashboard') {
  const modal = $('#statsModal');
  if (!modal) return;
  closePops();
  statsUi.mode = initialMode;
  if (initialMode === 'card' && !statsUi.openedOnce) statsUi.range = 'year';
  // 首次打开按当前明暗色调默认选白色或黑色纯色报告（独立于启动时后台 loadListeningStats）
  if (!statsUi.cardStyleInitialized) {
    statsUi.cardStyle = readThemePalette().isLight ? 'white' : 'black';
    statsUi.cardStyleInitialized = true;
  }
  statsUi.openedOnce = true;
  await loadListeningStats();
  if (!modal.open) {
    modal.showModal();
    modal.focus({ preventScroll: true });
  }
  renderStatsModal();
}

function bindStatsUi() {
  const modal = $('#statsModal');
  if (!modal) return;

  const openFromLib = $('#btnOpenStats');
  if (openFromLib) openFromLib.onclick = () => { closeDrawers(); void openStatsModal('dashboard'); };
  const openFromSet = $('#btnStatsFromSet');
  if (openFromSet) openFromSet.onclick = () => { closeDrawers(); void openStatsModal('dashboard'); };
  const openCardFromSet = $('#btnStatsCardFromSet');
  if (openCardFromSet) openCardFromSet.onclick = () => { closeDrawers(); void openStatsModal('card'); };

  $('#btnStatsClose').onclick = () => modal.close();
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.close();
  });

  for (const btn of $$('#statsRangeSeg button')) {
    btn.onclick = () => { statsUi.range = btn.dataset.range; renderStatsModal(); };
  }
  for (const btn of $$('#statsModeSeg button')) {
    btn.onclick = () => { statsUi.mode = btn.dataset.mode; renderStatsModal(); };
  }
  const yearSel = $('#statsYearSel');
  if (yearSel) yearSel.onchange = () => { statsUi.year = Number(yearSel.value) || new Date().getFullYear(); renderStatsModal(); };

  for (const btn of $$('#statsRankSeg button')) {
    btn.onclick = () => { statsUi.rankTab = btn.dataset.rank; renderStatsModal(); };
  }
  for (const btn of $$('#statsCardStyleSeg button')) {
    btn.onclick = () => {
      statsUi.cardStyle = btn.dataset.style;
      statsUi.cardStyleInitialized = true;
      renderStatsModal();
    };
  }
  for (const btn of $$('#statsCardAspectSeg button')) {
    btn.onclick = () => { statsUi.cardAspect = btn.dataset.aspect; renderStatsModal(); };
  }

  $('#btnStatsPrivacy').onclick = () => { statsUi.privacyOpen = !statsUi.privacyOpen; renderStatsModal(); };
  $('#btnStatsPrivacyReset').onclick = () => {
    statsUi.hiddenTracks.clear();
    statsUi.hiddenSources.clear();
    renderStatsModal();
  };
  $('#statsPrivacySources').onclick = e => {
    const src = e.target.closest('[data-hide-src]')?.dataset.hideSrc;
    if (!src) return;
    if (statsUi.hiddenSources.has(src)) statsUi.hiddenSources.delete(src);
    else statsUi.hiddenSources.add(src);
    renderStatsModal();
  };
  $('#statsRankList').onclick = e => {
    const key = e.target.closest('[data-hide-track]')?.dataset.hideTrack;
    if (!key) return;
    statsUi.hiddenTracks.add(key);
    toast('已在统计与报告中隐藏该曲目');
    renderStatsModal();
  };

  $('#chkCardHideSources').onchange = e => { statsUi.hideSourcesInCard = !!e.target.checked; renderStatsModal(); };
  $('#chkCardHideTitles').onchange = e => { statsUi.hideTitlesInCard = !!e.target.checked; renderStatsModal(); };

  // 热力图悬停日期详情
  const heatCanvas = $('#statsHeatCanvas');
  const heatTip = $('#statsHeatTip');
  if (heatCanvas && heatTip) {
    $('#statsDevice').onchange = e => { statsUi.device = e.target.value; renderStatsModal(); };
    heatCanvas.tabIndex = 0;
    heatCanvas.onclick = e => {
      const r = heatCanvas.getBoundingClientRect();
      const hit = statsUi.heatCells.find(c => Math.abs(e.clientX - r.left - c.x - c.size/2) <= c.size/2 + 2 &&
        Math.abs(e.clientY - r.top - c.y - c.size/2) <= c.size/2 + 2);
      if (hit) showStatsDay(hit.cell.date);
    };
    heatCanvas.onkeydown = e => {
      const date = statsUi.day || statsUi.heatCells.at(-1)?.cell.date;
      if (e.key === 'Enter' && date) showStatsDay(date);
    };
    $('#dayClose').onclick = () => { $('#statsDay').hidden = true; statsUi.day = null; heatCanvas.focus(); };
    $('#dayPrev').onclick = () => showStatsDay(shiftStatsDate(statsUi.day, -1));
    $('#dayNext').onclick = () => showStatsDay(shiftStatsDate(statsUi.day, 1));
    $('#statsDay').onkeydown = e => {
      if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      showStatsDay(shiftStatsDate(statsUi.day, e.key === 'ArrowLeft' ? -1 : 1));
    };
    heatCanvas.addEventListener('mousemove', e => {
      const r = heatCanvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const hit = statsUi.heatCells.find(c => x >= c.x && x <= c.x + c.size && y >= c.y && y <= c.y + c.size);
      heatTip.textContent = hit
        ? `${hit.cell.date} · ${hit.cell.plays} 次 · ${statsCore.formatDurationText(hit.cell.sec)}`
        : '点击方格查看每日详情';
    });
    heatCanvas.addEventListener('mouseleave', () => { heatTip.textContent = '点击方格查看每日详情'; });
  }

  // 保存与复制高清 PNG
  $('#btnStatsExportPng').onclick = async () => {
    const canvas = $('#statsShareCanvas');
    if (!canvas || !window.api?.saveStatsImage) return;
    const report = buildStatsReport();
    renderShareCardCanvas(canvas, report, {
      style: statsUi.cardStyle,
      aspect: statsUi.cardAspect,
      hideSourcesInCard: statsUi.hideSourcesInCard,
      hideTitlesInCard: statsUi.hideTitlesInCard
    });
    const stamp = report.range === 'year' ? String(report.year) : report.range;
    const fileName = `nckik-report-${stamp}-${statsUi.cardStyle}-${statsUi.cardAspect}.png`;
    const res = await window.api.saveStatsImage({ dataUrl: canvas.toDataURL('image/png'), fileName });
    if (res?.canceled) return;
    if (res?.ok) {
      $('#statsCardStatus').textContent = '已保存高清报告：' + res.filePath.split(/[\\/]/).pop();
      toast('听歌报告已保存');
    } else {
      $('#statsCardStatus').textContent = '保存失败：' + (res?.error || '未知错误');
    }
  };

  $('#btnStatsCopyPng').onclick = async () => {
    const canvas = $('#statsShareCanvas');
    if (!canvas) return;
    try {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        throw new Error('当前环境不支持剪贴板写图');
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      $('#statsCardStatus').textContent = '已复制高清 PNG 到剪贴板';
      toast('分享图已复制到剪贴板');
    } catch {
      $('#statsCardStatus').textContent = '复制失败，请使用「保存高清 PNG」';
    }
  };

  // 设置 → 存储 同步与清空控制
  const chkBackupStats = $('#chkBackupStats');
  if (chkBackupStats) {
    chkBackupStats.checked = S.settings?.backupIncludeStats !== false;
    chkBackupStats.onchange = () => {
      S.settings.backupIncludeStats = !!chkBackupStats.checked;
      saveSettings();
    };
  }
  const clearAsk = $('#statsClearAsk');
  const btnClear = $('#btnStatsClear');
  if (btnClear && clearAsk) {
    btnClear.onclick = () => { clearAsk.hidden = !clearAsk.hidden; };
    $('#btnStatsClearNo').onclick = () => { clearAsk.hidden = true; };
    $('#btnStatsClearYes').onclick = async () => {
      clearAsk.hidden = true;
      const res = await window.api.clearStats?.();
      if (res?.ok) {
        ++statsReadRevision;
        statsSession = null;
        showStatsReview(null);
        S.stats = res.store || emptyStatsStore();
        statsUi.hiddenTracks.clear();
        statsUi.hiddenSources.clear();
        refreshStatsStorageSummary();
        if (modal.open) renderStatsModal();
        toast('已清空本机听歌统计');
      } else {
        toast('听歌统计未清空，请重试');
      }
    };
  }
}

window.__statsApi = {
  buildStatsReport,
  renderShareCardCanvas,
  allocateSourceBarWidths,
  openStatsModal,
  loadListeningStats,
  startStatsSession,
  accumulateStatsDelta,
  finishStatsSession
};
