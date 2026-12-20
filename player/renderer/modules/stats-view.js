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
  cardStyle: 'frosted',   // frosted | liquid | dark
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

function buildStatsReport(overrides = {}) {
  const store = currentStatsStore();
  return statsCore.aggregateStats(store.events, {
    range: overrides.range ?? statsUi.range,
    year: overrides.year ?? statsUi.year,
    nowMs: Date.now(),
    tzOffsetMin: statsTzOffsetMin(),
    hiddenTracks: [...statsUi.hiddenTracks],
    hiddenSources: [...statsUi.hiddenSources],
    topLimit: overrides.topLimit ?? 12
  });
}

function refreshStatsStorageSummary() {
  const el = $('#statsStorageSummary');
  if (!el) return;
  const store = currentStatsStore();
  if (!store.events.length) {
    el.textContent = '尚无有效播放记录 · 单曲收听满 30 秒或 50% 自动记录（100% 本地）';
    return;
  }
  const totalSec = store.events.reduce((sum, e) => sum + (Number(e.listenedSec) || 0), 0);
  el.textContent = `已记录 ${store.events.length} 次有效播放 · 累计 ${statsCore.formatDurationText(totalSec)}`;
}

async function loadListeningStats() {
  if (!window.api?.getStats) return currentStatsStore();
  try {
    const raw = await window.api.getStats();
    S.stats = statsCore.normalizeStatsStore(raw);
    statsUi.loaded = true;
    refreshStatsStorageSummary();
    if ($('#statsModal')?.open) renderStatsModal();
  } catch {}
  return currentStatsStore();
}

function applyMergedStatsFromBackup(store) {
  if (!store) return;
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
    eventId: `win_${startedAt}_${keyHash}`,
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
  const style = getComputedStyle(document.documentElement);
  const get = (name, fallback) => (style.getPropertyValue(name) || '').trim() || fallback;
  const isLight = document.documentElement.dataset.theme === 'light';
  const glass = document.documentElement.dataset.glass || S.settings?.glassStyle || 'frosted';
  return {
    isLight,
    glass,
    base: get('--base', isLight ? '#f4f4f6' : '#0b0b0d'),
    panel: get('--panel', isLight ? '#ffffff' : '#16161b'),
    fg: get('--fg', isLight ? '#18181b' : '#f4f4f6'),
    ctl: get('--ctl', isLight ? 'rgba(24,24,27,.62)' : 'rgba(244,244,246,.62)'),
    ac: S.accent || get('--ac', '#69b3ff'),
    acInk: S.accentInk || get('--acInk', '#8ab4ff')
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
  ctx.strokeStyle = pal.isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.07)';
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

  // 面积填充
  const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
  grad.addColorStop(0, hexToRgba(pal.acInk, pal.isLight ? 0.36 : 0.42));
  grad.addColorStop(1, hexToRgba(pal.acInk, 0.02));
  ctx.beginPath();
  ctx.moveTo(pts[0].x, padT + ch);
  ctx.lineTo(pts[0].x, pts[0].y);
  for (let i = 0; i < pts.length - 1; i++) {
    const midX = (pts[i].x + pts[i + 1].x) / 2;
    const midY = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
  }
  ctx.lineTo(pts[23].x, pts[23].y);
  ctx.lineTo(pts[23].x, padT + ch);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // 主曲线描边
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < pts.length - 1; i++) {
    const midX = (pts[i].x + pts[i + 1].x) / 2;
    const midY = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
  }
  ctx.lineTo(pts[23].x, pts[23].y);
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
    ctx.strokeStyle = pal.panel;
    ctx.stroke();

    const label = `${String(report.peakHour).padStart(2, '0')}:00 峰值`;
    ctx.font = '600 11px system-ui, "Microsoft YaHei UI", sans-serif';
    const tw = ctx.measureText(label).width;
    const lx = Math.max(padL, Math.min(w - padR - tw, pk.x - tw / 2));
    ctx.fillStyle = pal.acInk;
    ctx.fillText(label, lx, Math.max(13, pk.y - 9));
  }

  // X 轴刻度
  ctx.font = '11px system-ui, "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = pal.ctl;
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
    ? ['rgba(0,0,0,0.06)', hexToRgba(pal.acInk, 0.24), hexToRgba(pal.acInk, 0.48), hexToRgba(pal.acInk, 0.72), pal.acInk]
    : ['rgba(255,255,255,0.07)', hexToRgba(pal.acInk, 0.26), hexToRgba(pal.acInk, 0.50), hexToRgba(pal.acInk, 0.76), pal.acInk];

  ctx.font = '10px system-ui, "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = pal.ctl;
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
  ctx.fillStyle = pal.ctl;
  ctx.fillText('近 12 周活跃度', startX, legendY + 4);
  let lx = startX + gridW - (5 * 10 + 4 * 3);
  for (let lv = 0; lv < 5; lv++) {
    roundRectPath(ctx, lx + lv * 13, legendY, 10, 10, 2.5);
    ctx.fillStyle = levels[lv];
    ctx.fill();
  }
}

/* ---------------- 高清毛玻璃 / 液态玻璃视觉年报离屏渲染器 ---------------- */
function fitText(ctx, text, maxWidth) {
  const s = String(text || '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  let end = s.length;
  while (end > 1 && ctx.measureText(s.slice(0, end) + '…').width > maxWidth) end--;
  return s.slice(0, end) + '…';
}

function drawGlassPanel(ctx, x, y, w, h, r, style, accent) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  if (style === 'liquid') {
    const bg = ctx.createLinearGradient(x, y, x + w, y + h);
    bg.addColorStop(0, 'rgba(255,255,255,0.22)');
    bg.addColorStop(0.42, 'rgba(255,255,255,0.08)');
    bg.addColorStop(1, hexToRgba(accent, 0.16));
    ctx.fillStyle = bg;
    ctx.fill();
    // 液态玻璃折射斜高光带
    ctx.save();
    ctx.clip();
    const sheen = ctx.createLinearGradient(x, y, x + w * 0.55, y + h * 0.72);
    sheen.addColorStop(0, 'rgba(255,255,255,0.32)');
    sheen.addColorStop(0.32, 'rgba(255,255,255,0.06)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
    // 外棱镜描边
    const rim = ctx.createLinearGradient(x, y, x + w, y + h);
    rim.addColorStop(0, 'rgba(255,255,255,0.68)');
    rim.addColorStop(0.48, 'rgba(255,255,255,0.16)');
    rim.addColorStop(1, hexToRgba(accent, 0.55));
    ctx.strokeStyle = rim;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  } else if (style === 'frosted') {
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.8;
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(22,22,28,0.84)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

function isVibrantHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return (max - min) >= 36 && max >= 96;
}

function renderShareCardCanvas(canvas, report, opts = {}) {
  const style = ['frosted', 'liquid', 'dark'].includes(opts.style) ? opts.style : 'frosted';
  const aspect = opts.aspect === 'square' ? 'square' : 'portrait';
  const W = 1080;
  const H = aspect === 'square' ? 1080 : 1920;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const pal = readThemePalette();
  const vibrant = isVibrantHex(pal.ac);
  const ac = vibrant ? pal.ac : '#5d9eff';
  const acInk = isVibrantHex(pal.acInk) ? pal.acInk : '#8ec5ff';
  const fontStack = '"Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif';

  // 1. 多层极光背景
  const baseGrad = ctx.createLinearGradient(0, 0, W, H);
  if (style === 'liquid') {
    baseGrad.addColorStop(0, '#090d1a');
    baseGrad.addColorStop(0.48, '#111626');
    baseGrad.addColorStop(1, '#080b14');
  } else if (style === 'frosted') {
    baseGrad.addColorStop(0, '#10121c');
    baseGrad.addColorStop(0.55, '#171925');
    baseGrad.addColorStop(1, '#0c0d14');
  } else {
    baseGrad.addColorStop(0, '#070709');
    baseGrad.addColorStop(1, '#0e0e13');
  }
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, W, H);

  const drawGlow = (cx, cy, rad, color, alpha) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, hexToRgba(color, alpha));
    g.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  };
  if (style === 'liquid') {
    drawGlow(W * 0.16, H * 0.14, W * 0.72, ac, 0.56);
    drawGlow(W * 0.88, H * 0.34, W * 0.65, acInk, 0.42);
    drawGlow(W * 0.32, H * 0.82, W * 0.78, '#7c6cff', 0.28);
    drawGlow(W * 0.85, H * 0.90, W * 0.55, ac, 0.34);
  } else if (style === 'frosted') {
    drawGlow(W * 0.22, H * 0.16, W * 0.75, ac, 0.42);
    drawGlow(W * 0.82, H * 0.78, W * 0.68, acInk, 0.30);
  } else {
    drawGlow(W * 0.5, H * 0.12, W * 0.62, ac, 0.20);
    drawGlow(W * 0.85, H * 0.86, W * 0.48, acInk, 0.12);
  }

  const pad = 64;
  const contentW = W - pad * 2;
  const rangeTitle = report.range === 'year'
    ? `${report.year} 年度听歌报告`
    : report.range === 'month' ? '本月听歌报告'
    : report.range === '7d' ? '近 7 天听歌简报' : '本地听歌档案';

  // 2. 顶部品牌与标题栏
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.font = `600 22px ${fontStack}`;
  ctx.fillText('NCKIK′S MUSIC  ·  LOCAL PRIVACY REPORT', pad, 92);

  const styleTag = style === 'liquid' ? 'LIQUID GLASS' : style === 'frosted' ? 'FROSTED GLASS' : 'OBSIDIAN DARK';
  ctx.textAlign = 'right';
  ctx.fillStyle = hexToRgba(acInk, 0.9);
  ctx.font = `700 20px ${fontStack}`;
  ctx.fillText(styleTag, W - pad, 92);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${aspect === 'square' ? 52 : 62}px ${fontStack}`;
  ctx.fillText(rangeTitle, pad, aspect === 'square' ? 160 : 178);

  // 3. Hero 核心统计玻璃卡
  const heroY = aspect === 'square' ? 194 : 220;
  const heroH = aspect === 'square' ? 256 : 340;
  drawGlassPanel(ctx, pad, heroY, contentW, heroH, 36, style, acInk);

  ctx.fillStyle = hexToRgba(acInk, 0.95);
  ctx.font = `600 24px ${fontStack}`;
  ctx.fillText('听歌画像', pad + 40, heroY + 54);

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${aspect === 'square' ? 40 : 48}px ${fontStack}`;
  ctx.fillText(fitText(ctx, report.persona, contentW - 80), pad + 40, heroY + (aspect === 'square' ? 106 : 118));

  const hoursVal = report.totalSec >= 3600
    ? (report.totalSec / 3600).toFixed(1)
    : String(Math.floor(report.totalSec / 60));
  const hoursUnit = report.totalSec >= 3600 ? '小时累计收听' : '分钟累计收听';

  const metricsY = heroY + (aspect === 'square' ? 140 : 172);
  const metrics = [
    { val: hoursVal, label: hoursUnit },
    { val: String(report.totalPlays), label: '有效播放次' },
    { val: `${report.longestStreak} 天`, label: '最长连续听歌' },
    { val: `${Math.round(report.hiResRatio * 100)}%`, label: 'Hi-Res 占比' }
  ];
  const mGap = 18;
  const mW = (contentW - 80 - mGap * 3) / 4;
  const mH = aspect === 'square' ? 88 : 124;
  metrics.forEach((m, i) => {
    const mx = pad + 40 + i * (mW + mGap);
    roundRectPath(ctx, mx, metricsY, mW, mH, 20);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${aspect === 'square' ? 32 : 40}px ${fontStack}`;
    ctx.fillText(fitText(ctx, m.val, mW - 24), mx + 18, metricsY + (aspect === 'square' ? 46 : 62));
    ctx.fillStyle = 'rgba(255,255,255,0.64)';
    ctx.font = `500 ${aspect === 'square' ? 17 : 20}px ${fontStack}`;
    ctx.fillText(fitText(ctx, m.label, mW - 24), mx + 18, metricsY + (aspect === 'square' ? 74 : 100));
  });

  if (aspect === 'portrait') {
    // 4. 竖版：最爱单曲 Top 5 玻璃卡
    const tracksY = heroY + heroH + 32;
    const tracksH = 440;
    drawGlassPanel(ctx, pad, tracksY, contentW, tracksH, 32, style, acInk);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = `600 24px ${fontStack}`;
    ctx.fillText('循环最多 · TOP TRACKS', pad + 40, tracksY + 52);

    if (opts.hideTitlesInCard) {
      ctx.fillStyle = '#ffffff';
      ctx.font = `600 32px ${fontStack}`;
      ctx.fillText(`共沉浸聆听 ${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手`, pad + 40, tracksY + 210);
      ctx.fillStyle = 'rgba(255,255,255,0.58)';
      ctx.font = `500 22px ${fontStack}`;
      ctx.fillText('已开启隐私模式，隐藏具体曲目名称', pad + 40, tracksY + 260);
    } else if (!report.topTracks.length) {
      ctx.fillStyle = 'rgba(255,255,255,0.52)';
      ctx.font = `500 28px ${fontStack}`;
      ctx.fillText('暂无曲目数据，听几首歌再来生成年报吧', pad + 40, tracksY + 220);
    } else {
      const list = report.topTracks.slice(0, 5);
      list.forEach((tr, idx) => {
        const ry = tracksY + 86 + idx * 68;
        ctx.fillStyle = idx === 0 ? acInk : 'rgba(255,255,255,0.45)';
        ctx.font = `700 28px ${fontStack}`;
        ctx.fillText(`0${idx + 1}`, pad + 40, ry + 34);

        ctx.fillStyle = '#ffffff';
        ctx.font = `600 26px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.title, contentW - 290), pad + 102, ry + 26);

        ctx.fillStyle = 'rgba(255,255,255,0.58)';
        ctx.font = `500 20px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.artist || '未知艺人', contentW - 290), pad + 102, ry + 54);

        ctx.textAlign = 'right';
        ctx.fillStyle = hexToRgba(acInk, 0.95);
        ctx.font = `700 24px ${fontStack}`;
        ctx.fillText(`${tr.plays} 次`, W - pad - 40, ry + 36);
        ctx.textAlign = 'left';
      });
    }

    // 5. 竖版：并排双玻璃卡（最爱歌手 + 24h 时段剪影）
    const midY = tracksY + tracksH + 32;
    const midH = 340;
    const colGap = 28;
    const halfW = (contentW - colGap) / 2;
    drawGlassPanel(ctx, pad, midY, halfW, midH, 32, style, acInk);
    drawGlassPanel(ctx, pad + halfW + colGap, midY, halfW, midH, 32, style, acInk);

    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = `600 22px ${fontStack}`;
    ctx.fillText('最爱歌手', pad + 34, midY + 48);
    const artists = report.topArtists.slice(0, 4);
    if (!artists.length || opts.hideTitlesInCard) {
      ctx.fillStyle = 'rgba(255,255,255,0.52)';
      ctx.font = `500 22px ${fontStack}`;
      ctx.fillText(opts.hideTitlesInCard ? '隐私模式已隐藏' : '暂无歌手数据', pad + 34, midY + 150);
    } else {
      artists.forEach((ar, idx) => {
        const ay = midY + 86 + idx * 60;
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 25px ${fontStack}`;
        ctx.fillText(fitText(ctx, `${idx + 1}. ${ar.artist}`, halfW - 150), pad + 34, ay + 24);
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(255,255,255,0.62)';
        ctx.font = `500 20px ${fontStack}`;
        ctx.fillText(statsCore.formatDurationText(ar.sec), pad + halfW - 30, ay + 24);
        ctx.textAlign = 'left';
      });
    }

    // 右卡：24h 曲线
    const rx = pad + halfW + colGap;
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = `600 22px ${fontStack}`;
    const pkTxt = report.peakHour >= 0 ? `峰值 ${String(report.peakHour).padStart(2, '0')}:00` : '24h 分布';
    ctx.fillText(`24h 节律 · ${pkTxt}`, rx + 34, midY + 48);

    const chartX = rx + 34, chartY = midY + 90, chartW = halfW - 68, chartH = 185;
    const maxSec = Math.max(1, ...report.hourly.map(b => b.sec));
    const hPts = report.hourly.map((b, i) => ({
      x: chartX + (chartW * i) / 23,
      y: chartY + chartH - (b.sec / maxSec) * chartH * 0.9
    }));
    const cGrad = ctx.createLinearGradient(0, chartY, 0, chartY + chartH);
    cGrad.addColorStop(0, hexToRgba(acInk, 0.52));
    cGrad.addColorStop(1, hexToRgba(acInk, 0.02));
    ctx.beginPath();
    ctx.moveTo(hPts[0].x, chartY + chartH);
    ctx.lineTo(hPts[0].x, hPts[0].y);
    for (let i = 0; i < 23; i++) {
      ctx.quadraticCurveTo(hPts[i].x, hPts[i].y, (hPts[i].x + hPts[i + 1].x) / 2, (hPts[i].y + hPts[i + 1].y) / 2);
    }
    ctx.lineTo(hPts[23].x, hPts[23].y);
    ctx.lineTo(hPts[23].x, chartY + chartH);
    ctx.closePath();
    ctx.fillStyle = cGrad;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(hPts[0].x, hPts[0].y);
    for (let i = 0; i < 23; i++) {
      ctx.quadraticCurveTo(hPts[i].x, hPts[i].y, (hPts[i].x + hPts[i + 1].x) / 2, (hPts[i].y + hPts[i + 1].y) / 2);
    }
    ctx.lineTo(hPts[23].x, hPts[23].y);
    ctx.strokeStyle = acInk;
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.48)';
    ctx.font = `500 18px ${fontStack}`;
    ctx.fillText('00h', chartX, chartY + chartH + 28);
    ctx.textAlign = 'center';
    ctx.fillText('12h', chartX + chartW / 2, chartY + chartH + 28);
    ctx.textAlign = 'right';
    ctx.fillText('23h', chartX + chartW, chartY + chartH + 28);
    ctx.textAlign = 'left';

    // 6. 竖版底部：音源分布 + 听歌徽章玻璃卡
    const botY = midY + midH + 32;
    const botH = 340;
    drawGlassPanel(ctx, pad, botY, contentW, botH, 32, style, acInk);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = `600 22px ${fontStack}`;
    ctx.fillText(opts.hideSourcesInCard ? '听歌印记 · BADGES' : '音源足迹与听歌印记', pad + 40, botY + 48);

    let badgeStartY = botY + 86;
    if (!opts.hideSourcesInCard && report.sources.length) {
      const barX = pad + 40, barY = botY + 78, barW = contentW - 80, barH = 26;
      ctx.save();
      roundRectPath(ctx, barX, barY, barW, barH, 13);
      ctx.clip();
      let curX = barX;
      report.sources.forEach((s, idx) => {
        const segW = idx === report.sources.length - 1 ? (barX + barW - curX) : Math.max(8, barW * s.ratio);
        ctx.fillStyle = STATS_SOURCE_COLORS[s.source] || acInk;
        ctx.fillRect(curX, barY, segW, barH);
        curX += segW;
      });
      ctx.restore();

      let legX = barX;
      ctx.font = `500 20px ${fontStack}`;
      report.sources.slice(0, 5).forEach(s => {
        const txt = `${STATS_SOURCE_LABELS[s.source] || s.source} ${Math.round(s.ratio * 100)}%`;
        const wText = ctx.measureText(txt).width;
        if (legX + wText + 28 > barX + barW) return;
        ctx.beginPath();
        ctx.arc(legX + 7, barY + 52, 6, 0, Math.PI * 2);
        ctx.fillStyle = STATS_SOURCE_COLORS[s.source] || acInk;
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.fillText(txt, legX + 20, barY + 59);
        legX += wText + 42;
      });
      badgeStartY = botY + 174;
    }

    const badges = report.badges.length ? report.badges : [{ title: '本地隐私守护', subtitle: '数据仅留存在本机' }];
    const bCols = Math.min(2, badges.length);
    const bW = (contentW - 80 - (bCols - 1) * 20) / bCols;
    badges.slice(0, 4).forEach((b, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const bx = pad + 40 + col * (bW + 20);
      const by = badgeStartY + row * 74;
      if (by + 62 > botY + botH - 16) return;
      roundRectPath(ctx, bx, by, bW, 62, 18);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `600 22px ${fontStack}`;
      ctx.fillText(fitText(ctx, b.title, bW - 30), bx + 18, by + 28);
      ctx.fillStyle = 'rgba(255,255,255,0.58)';
      ctx.font = `500 17px ${fontStack}`;
      ctx.fillText(fitText(ctx, b.subtitle, bW - 30), bx + 18, by + 51);
    });
  } else {
    // 方形卡片 1080x1080 紧凑排版
    const bodyY = heroY + heroH + 26;
    const bodyH = 496;
    const colGap = 24;
    const leftW = Math.round(contentW * 0.56);
    const rightW = contentW - leftW - colGap;
    drawGlassPanel(ctx, pad, bodyY, leftW, bodyH, 30, style, acInk);
    drawGlassPanel(ctx, pad + leftW + colGap, bodyY, rightW, bodyH, 30, style, acInk);

    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = `600 22px ${fontStack}`;
    ctx.fillText('TOP TRACKS', pad + 34, bodyY + 46);
    if (opts.hideTitlesInCard) {
      ctx.fillStyle = '#ffffff';
      ctx.font = `600 26px ${fontStack}`;
      ctx.fillText(`聆听 ${report.uniqueTracks} 首曲目`, pad + 34, bodyY + 180);
      ctx.fillStyle = 'rgba(255,255,255,0.58)';
      ctx.font = `500 20px ${fontStack}`;
      ctx.fillText('隐私模式已隐藏曲名', pad + 34, bodyY + 224);
    } else if (!report.topTracks.length) {
      ctx.fillStyle = 'rgba(255,255,255,0.52)';
      ctx.font = `500 24px ${fontStack}`;
      ctx.fillText('暂无曲目数据', pad + 34, bodyY + 180);
    } else {
      report.topTracks.slice(0, 5).forEach((tr, idx) => {
        const ry = bodyY + 80 + idx * 78;
        ctx.fillStyle = idx === 0 ? acInk : 'rgba(255,255,255,0.45)';
        ctx.font = `700 24px ${fontStack}`;
        ctx.fillText(`0${idx + 1}`, pad + 34, ry + 28);
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 23px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.title, leftW - 190), pad + 84, ry + 24);
        ctx.fillStyle = 'rgba(255,255,255,0.58)';
        ctx.font = `500 18px ${fontStack}`;
        ctx.fillText(fitText(ctx, tr.artist || '未知艺人', leftW - 190), pad + 84, ry + 50);
        ctx.textAlign = 'right';
        ctx.fillStyle = hexToRgba(acInk, 0.95);
        ctx.font = `700 22px ${fontStack}`;
        ctx.fillText(`${tr.plays}次`, pad + leftW - 28, ry + 32);
        ctx.textAlign = 'left';
      });
    }

    const rx = pad + leftW + colGap;
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = `600 22px ${fontStack}`;
    ctx.fillText('最爱歌手与徽章', rx + 30, bodyY + 46);
    if (!opts.hideTitlesInCard && report.topArtists.length) {
      report.topArtists.slice(0, 3).forEach((ar, idx) => {
        const ay = bodyY + 82 + idx * 54;
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 23px ${fontStack}`;
        ctx.fillText(fitText(ctx, `${idx + 1}. ${ar.artist}`, rightW - 60), rx + 30, ay + 24);
      });
    }
    const badges = report.badges.length ? report.badges : [{ title: '本地隐私守护', subtitle: '零云端上报' }];
    badges.slice(0, 3).forEach((b, idx) => {
      const by = bodyY + 266 + idx * 70;
      roundRectPath(ctx, rx + 28, by, rightW - 56, 58, 16);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `600 20px ${fontStack}`;
      ctx.fillText(fitText(ctx, b.title, rightW - 88), rx + 44, by + 26);
      ctx.fillStyle = 'rgba(255,255,255,0.58)';
      ctx.font = `500 16px ${fontStack}`;
      ctx.fillText(fitText(ctx, b.subtitle, rightW - 88), rx + 44, by + 48);
    });
  }

  // 7. 底部隐私页脚
  const today = new Date();
  const stamp = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getDate()).padStart(2, '0')}`;
  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.font = `500 20px ${fontStack}`;
  ctx.fillText('100% 本地离线生成 · 零云端上报', pad, H - 48);
  ctx.textAlign = 'right';
  ctx.fillText(`Nckik′s music · ${stamp}`, W - pad, H - 48);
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
  } else {
    renderCardPane(report);
  }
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
    info.textContent = statsUi.hiddenTracks.size
      ? `已临时隐藏 ${statsUi.hiddenTracks.size} 首曲目、${statsUi.hiddenSources.size} 个音源（仅影响看板与导出图，不删除原始记录）`
      : '点选音源或下方榜单右侧隐藏按钮，可在预览和年报分享图中隐藏敏感记录（不删除原数据）';
  }
  const resetBtn = $('#btnStatsPrivacyReset');
  if (resetBtn) resetBtn.hidden = statsUi.hiddenTracks.size === 0 && statsUi.hiddenSources.size === 0;
}

function renderDashboardPane(report) {
  $('#statsPersona').textContent = report.persona;
  $('#statsRangeSummary').textContent = report.totalPlays
    ? `${STATS_RANGES_LABEL[report.range]}${report.range === 'year' ? ' ' + report.year : ''} · 活跃 ${report.activeDays} 天 · 跨 ${report.sources.length} 个音源`
    : '单曲收听满 30 秒或 50% 后自动累计，100% 存储在本机';

  $('#stTotalTime').textContent = statsCore.formatDurationText(report.totalSec);
  $('#stTotalPlays').textContent = `${report.totalPlays} 次`;
  $('#stTotalSub').textContent = `${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手`;
  $('#stStreak').textContent = `${report.currentStreak} 天`;
  $('#stStreakSub').textContent = `最长连续 ${report.longestStreak} 天`;
  $('#stHiRes').textContent = `${Math.round(report.hiResRatio * 100)}%`;
  $('#stHiResSub').textContent = `无损占比 ${Math.round(report.losslessRatio * 100)}%`;

  const badgesEl = $('#statsBadges');
  if (badgesEl) {
    badgesEl.innerHTML = report.badges.length
      ? report.badges.map(b => `<div class="stats-badge"><strong>${esc(b.title)}</strong><span>${esc(b.subtitle)}</span></div>`).join('')
      : '<div class="stats-badge dim"><strong>100% 本地隐私</strong><span>零云端上报 · 离线生成</span></div>';
  }

  // 音源分布
  const srcList = $('#statsSourcesList');
  if (srcList) {
    if (!report.sources.length) {
      srcList.innerHTML = '<div class="stats-empty">当前时间范围暂无播放记录</div>';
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
            <button type="button" class="ghost mini stats-hide-btn" data-hide-track="${esc(tr.trackKey)}" title="在统计与年报中隐藏此曲">隐藏</button>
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
  if (initialMode === 'card' && !statsUi.loaded) statsUi.range = 'year';
  // 首次打开若当前玻璃材质是 liquid，默认年报也对齐液态玻璃！
  if (!statsUi.loaded) {
    statsUi.cardStyle = (S.settings?.glassStyle === 'liquid') ? 'liquid' : 'frosted';
  }
  await loadListeningStats();
  if (!modal.open) modal.showModal();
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
    btn.onclick = () => { statsUi.cardStyle = btn.dataset.style; renderStatsModal(); };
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
    toast('已在看板与年报中隐藏该曲目');
    renderStatsModal();
  };

  $('#chkCardHideSources').onchange = e => { statsUi.hideSourcesInCard = !!e.target.checked; renderStatsModal(); };
  $('#chkCardHideTitles').onchange = e => { statsUi.hideTitlesInCard = !!e.target.checked; renderStatsModal(); };

  // 热力图悬停日期详情
  const heatCanvas = $('#statsHeatCanvas');
  const heatTip = $('#statsHeatTip');
  if (heatCanvas && heatTip) {
    heatCanvas.addEventListener('mousemove', e => {
      const r = heatCanvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const hit = statsUi.heatCells.find(c => x >= c.x && x <= c.x + c.size && y >= c.y && y <= c.y + c.size);
      heatTip.textContent = hit
        ? `${hit.cell.date} · ${hit.cell.plays} 次 · ${statsCore.formatDurationText(hit.cell.sec)}`
        : '悬停方格查看每日详情';
    });
    heatCanvas.addEventListener('mouseleave', () => { heatTip.textContent = '悬停方格查看每日详情'; });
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
      $('#statsCardStatus').textContent = '已保存高清分享图：' + res.filePath.split(/[\\/]/).pop();
      toast('年报分享图已保存');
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
        S.stats = res.store || emptyStatsStore();
        statsUi.hiddenTracks.clear();
        statsUi.hiddenSources.clear();
        refreshStatsStorageSummary();
        if (modal.open) renderStatsModal();
        toast('已清空全部本地听歌统计');
      }
    };
  }
}

window.__statsApi = {
  buildStatsReport,
  renderShareCardCanvas,
  openStatsModal,
  loadListeningStats,
  startStatsSession,
  accumulateStatsDelta,
  finishStatsSession
};
