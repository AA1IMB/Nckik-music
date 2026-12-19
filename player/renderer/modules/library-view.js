'use strict';

/* ---------------- 音质档位 ----------------
 * 与主进程 netease.js 的 QUALITY 一一对应；这里只是显示用的文案。
 * 「无损」在没有会员权限的账号上会被接口静默降级成 320k，所以档位只是「请求」，
 * 界面必须同时显示实际拿到的码率，否则用户会以为切成功了。 */
const QUALITY_LIST = [
  { k: 'standard', name: '标准', hint: '128 kbps · MP3' },
  { k: 'higher', name: '较高', hint: '192 kbps · MP3' },
  { k: 'exhigh', name: '极高', hint: '320 kbps · MP3' },
  { k: 'lossless', name: '无损', hint: 'FLAC' },
  { k: 'hires', name: 'Hi-Res', hint: 'FLAC 24-bit' }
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

function audioPathText(track) {
  const exclusive = !!S.excl?.active;
  const info = exclusive && S.excl.info;
  const rg = playbackRg(track, exclusive);
  const path = [exclusive ? 'WASAPI 独占' : '系统混音（Web Audio）'];
  if (info?.bitPerfect) {
    path.push('Bit-Perfect 直通');
  } else if (exclusive && (S.settings.muted || S.settings.volume < 0.999)) {
    path.push('软件音量');
  }
  if (rg.active && !info?.bitPerfect) {
    const db = info?.rgGain > 0 ? 20 * Math.log10(info.rgGain) : rg.db;
    path.push('ReplayGain ' + db.toFixed(1) + ' dB（' + (rg.mode === 'album' ? '专辑' : '单曲') + '）');
  }
  const peq = effectivePeq();
  if (peq.active) path.push('PEQ · ' + peq.preset.name + ' (' + peq.preset.preamp + ' dB)');
  const bypass = [rg.bypassed && 'ReplayGain', peq.bypassed && 'PEQ'].filter(Boolean);
  return path.join(' · ') + (bypass.length ? '（已旁路 ' + bypass.join('、') + '）' : '')
    + (peqCompare ? '（A/B 暂停 PEQ）' : '');
}

function renderFmtPopover() {
  renderQualityList();
  const original = curTrack();
  renderFmtFallback(original);
  const k = playbackTrackOf(original);
  const note = $('#fmtNote');
  if (!k) {
    $('#fmtList').innerHTML = '';
    if (note) {
      note.textContent = '';
      note.hidden = !note.textContent;
    }
    return;
  }

  const local = isLocalFile(k);
  const rows = [];
  if (local) {
    rows.push(['采样率', k.sampleRate ? `${k.sampleRate} Hz` : '—']);
    rows.push(['位深', k.bitDepth ? `${k.bitDepth} bit` : '—']);
  }
  const bitrate = k.bitrate ? `${Math.round(k.bitrate / 1000)} kbps` : '—';
  rows.push([local ? '码率' : '实际码率', bitrate]);
  const duration = k === original ? k.duration : pbDuration() || k.duration;
  rows.push(['时长', duration ? fmt(duration) : '未知']);
  rows.push(['歌词', S.lyricSrc || '无']);
  rows.push(['信号链路', audioPathText(original)]);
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
          : xi.peqActive ? '否（PEQ 生效）' : (xi.srcLossy ? '否（有损音源）' : '否（设备格式适配）'));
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
    if (local) {
      note.textContent = '本地文件按原文件播放。';
    } else if (isBil(k)) {
      note.textContent = '哔哩哔哩在无损和 Hi-Res 档位优先播放可用的 FLAC 音轨。';
    } else if (k.downgraded) {
      const actual = k.lossless && k.codec === 'FLAC' ? 'FLAC 无损' : (k.bitrate ? bitrate : '');
      note.textContent = `未取得「${QUALITY_NAME[curQuality()]}」音质，已按可用音质${actual ? ' ' + actual : ''}播放。`;
    } else {
      note.textContent = '';
    }
    note.hidden = !note.textContent;
  }
}

const ICON_CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.4l3 3 6-6.4"/></svg>';

function renderQualityList() {
  const on = curQuality();
  const box = $('#qualList');
  if (!box) return;
  box.innerHTML = QUALITY_LIST.map(q => `<button class="qopt${q.k === on ? ' on' : ''}" data-q="${q.k}">`
    + `<span class="qn">${q.name}</span><span class="qs">${q.hint}</span><span class="qk">${ICON_CHECK}</span></button>`).join('');
}

const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const subOf = t => {
  const bits = [t.artist, t.album].filter(Boolean).join(' · ') || '未知艺人';
  return t.unavailable ? bits + ' · ' + t.unavailable : bits;
};

const ROW_IC_HEART = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13.4C4.3 10.9 2.3 8.8 2.3 6.2a3.1 3.1 0 0 1 5.7-1.7 3.1 3.1 0 0 1 5.7 1.7c0 2.6-2 4.7-5.7 7.2z"/></svg>';
const ROW_IC_NEXT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 4.2h7.6M2.8 8h5.4M2.8 11.8h4.2M10.4 9.2l3 2.1-3 2.1v-4.2z"/></svg>';
const ROW_IC_PLUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.4v9.2M3.4 8h9.2"/></svg>';
const ROW_IC_MINUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.4 8h9.2"/></svg>';

const favoriteId = id => S.bil.firstPages.get(id)
  || (typeof id === 'string' && /^bil:[^:]+$/.test(id) && S.bil.firstPages.get(id + ':0')) || id;
const favoriteTitle = on => on ? '取消收藏' : '加入红心收藏';
function favoriteButton(rawId) {
  if (!rawId) return '';
  const id = favoriteId(rawId);
  const on = S.favSet.has(id);
  return `<button type="button" class="row-fav" data-fav="${esc(id)}" aria-label="红心收藏" aria-pressed="${on}" title="${favoriteTitle(on)}">${ROW_IC_HEART}</button>`;
}

function clickFavorite(e, track) {
  if (!e.target.closest('[data-fav]')) return false;
  e.stopPropagation();
  toggleFavorite(track);
  return true;
}

function addPlaylistButton(id) {
  return '<button type="button" class="row-addpl" data-addpl="' + esc(id)
    + '" title="加入歌单" aria-label="加入歌单" aria-haspopup="dialog" aria-expanded="false" aria-controls="popPlPicker">' + ROW_IC_PLUS + '</button>';
}

function itemActions(id, removable = false) {
  if (!id) return '';
  return `<div class="row-actions">
    <button type="button" class="row-next" data-next="${esc(id)}" aria-label="下一首播放" title="下一首播放">${ROW_IC_NEXT}</button>
    ${favoriteButton(id)}${addPlaylistButton(id)}
    ${removable ? '<button type="button" class="row-pl-remove" data-pl-remove="' + esc(id)
      + '" title="从歌单移出" aria-label="从歌单移出">' + ROW_IC_MINUS + '</button>' : ''}</div>`;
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
  const privateKey = isPrivateTrack(t) ? ' data-private-id="' + esc(t.path) + '"' : '';
  const neKey = isNet(t) ? t.netId : '';
  const bilKey = isBil(t) ? bilBvidOf(t) : '';
  const cid = bilKey ? ` data-bil-cid="${bilCidOf(t)}"` : '';
  return `<div class="item"${idx}${privateKey} data-ne="${neKey}" data-bil="${esc(bilKey)}"${cid}>
      ${thumbHTML(t.title, trackArt(t))}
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
/* QQ / 酷狗直接用图床，协议相对地址在 file: 页面也要显式补成 https:。 */
function upArt(cover, albumMid) {
  const url = typeof cover === 'string' ? cover.replace(/^(?:https?:)?\/\//i, 'https://') : '';
  const key = url.startsWith('https://') ? url
    : albumMid ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + albumMid + '.jpg' : '';
  return key ? { kind: 'url', key } : null;
}

function trackArt(t, lookup) {
  if (!t) return null;
  const extra = !t.coverUrl && !t.albumMid ? lookup?.(t.path || t.id) : null;
  const path = t.path || extra?.path || t.id;
  const source = sourceOf(path);
  const key = t.coverUrl || extra?.coverUrl;
  if (key?.startsWith('privaudio://')) return { kind: 'url', key };
  if (source === 'netease' || isNet(t)) return key ? { kind: 'ne', key } : null;
  if (source === 'bilibili' || isBil(t)) return key ? { kind: 'bil', key } : null;
  if (source === 'qqapp') return upArt(key, t.albumMid || extra?.albumMid);
  if (source === 'kugou') return upArt(key);
  return path && /^(?:[a-z]:)?[\\/]/i.test(path) ? { kind: 'file', key: path } : null;
}

function thumbHTML(title, art) {
  const direct = art?.kind === 'url';
  const attr = art?.key && !direct ? ` data-art="${art.kind}" data-key="${esc(art.key)}"` : '';
  const img = direct ? `<img src="${esc(art.key)}" alt="" loading="lazy">` : '';
  return `<div class="th"${attr}><span>${esc((title || '?').slice(0, 1))}</span>${img}</div>`;
}

const thumbUrl = new Map();          // key -> data URL（只缓存成功的：失败不能写死）
const thumbMiss = new Map();         // key -> 失败时刻：只短暂记住失败，避免滚动时每帧重请求
const THUMB_MISS_TTL = 5000;
const THUMB_RETRY_DELAY = 8000;      // 失败后自动补一次，用户不用手动刷新
const THUMB_CACHE_MAX = 320;
const thumbQ = new Set();
const thumbPending = new Map();      // 排队、请求和重试期间，同一张图只取一次
const thumbIO = new WeakMap();       // 曲库和播放列表各自重绘，互不打断
let thumbRun = 0;

function bindThumb(img) {
  const el = img.parentNode;
  img.onload = () => el.classList.add('art');
  img.onerror = () => {
    const src = img.getAttribute('src') || '';
    if (src.includes('T002R300x300M000')) {
      img.src = src.replace('T002R300x300M000', 'T002R500x500M000');
      return;
    }
    el.classList.remove('art');
    img.remove();
  };
  if (img.complete && img.naturalWidth) el.classList.add('art');
}

function applyThumb(el, url) {
  if (!el.isConnected || !url) return;
  let img = el.querySelector('img');
  if (!img) {
    img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    el.appendChild(img);
  }
  img.src = url;
  bindThumb(img);
}

function thumbEnqueue(el) {
  if (!el.isConnected) return;
  const key = el.dataset.key;
  const kind = el.dataset.art;
  if (!key || !kind) return;
  const hit = thumbUrl.get(key);
  if (hit !== undefined) { applyThumb(el, hit); return; }
  const job = thumbPending.get(key);
  if (job) { job.nodes.add(el); return; }
  // 刚刚失败过就先不重复打（失败原因通常是文件被占用 / 网络抖动，TTL 后自然重试）
  const miss = thumbMiss.get(key);
  if (miss && Date.now() - miss < THUMB_MISS_TTL) return;
  thumbPending.set(key, { kind, nodes: new Set([el]), retried: false });
  thumbQ.add(key);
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
    if (thumbMiss.size > THUMB_CACHE_MAX) thumbMiss.delete(thumbMiss.keys().next().value);
  }
  while (thumbUrl.size > THUMB_CACHE_MAX) thumbUrl.delete(thumbUrl.keys().next().value);
  return url;
}

function pumpThumbs() {
  while (thumbRun < 4 && thumbQ.size) {
    const key = thumbQ.values().next().value;
    thumbQ.delete(key);
    const job = thumbPending.get(key);
    const { kind, nodes } = job;
    if (![...nodes].some(el => el.isConnected)) { thumbPending.delete(key); continue; }
    thumbRun++;
    fetchThumb(kind, key)
      .then(url => {
        if (!url && !job.retried && nodes.size) {
          job.retried = true;
          setTimeout(() => {
            thumbQ.add(key);
            pumpThumbs();
          }, THUMB_RETRY_DELAY);
          return;
        }
        thumbPending.delete(key);
        if (url) for (const el of nodes) applyThumb(el, url);
      })
      .catch(() => {})
      .then(() => { thumbRun--; pumpThumbs(); });
  }
}

function fillThumbs(root, scroller = null) {
  thumbIO.get(root)?.disconnect();
  // 虚拟列表会整批替换节点，清掉失效的等待者，保留其他容器仍在用的请求。
  for (const [key, { nodes }] of thumbPending) {
    for (const el of nodes) if (!el.isConnected) nodes.delete(el);
    if (!nodes.size && thumbQ.delete(key)) thumbPending.delete(key);
  }
  $$('.th img', root).forEach(bindThumb);
  const rows = $$('.th[data-art]', root);
  if (!rows.length) return;
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      thumbEnqueue(e.target);
    }
    pumpThumbs();
  }, { root: scroller, rootMargin: '160px 0px' });
  thumbIO.set(root, io);
  for (const el of rows) {
    const hit = thumbUrl.get(el.dataset.key);
    if (hit) applyThumb(el, hit);
    else io.observe(el);
  }
}

/* 列表用事件委托 + 预计算下标：原来 items.map 里 indexOf 是 O(n²)，
 * 2000 首时单次渲染 120ms 以上，切歌/搜索都会卡一下。 */
/* QQ 音乐 / 酷狗 的曲库分段：两级视图（歌单 → 曲目），
 * 数据来自主进程 acc:playlists / acc:tracks（凭证在账号层，渲染层看不到 cookie）。 */
function normalizeUpTrack(provider, t) {
  const prefix = provider === 'kugou' ? 'kg:' : 'qq:';
  const key = String(t?.path || t?.id || '').trim().replace(/^(?:kg:|qq:)/i, '');
  const path = key ? prefix + key : '';
  return { ...t, id: path, path };
}

async function upEnsure(provider, force) {
  const st = S.up[provider] || (S.up[provider] = { status: 'idle', err: '', items: [], view: 'list', tracks: [], name: '', id: 0 });
  /* 卡在 loading 超过 20 秒就允许重来：上游偶尔会长时间不回应，
   * 不放行的话「选择歌单」会永远停在「正在读取…」。 */
  if (!force && st.status === 'loading' && Date.now() - (st.at || 0) < 20000) return;
  if (!force && (st.status === 'ready' || st.status === 'error')) return;
  st.status = 'loading'; st.err = ''; st.at = Date.now();
  const request = st.listRequest = (st.listRequest || 0) + 1;
  if (S.srcMode === provider) renderUp(provider);
  let r;
  try {
    /* 上游偶尔长时间不回应：给一次硬上限，宁可显示失败也别一直转圈。 */
    r = await Promise.race([
      window.api.accPlaylists(provider),
      new Promise(res => setTimeout(() => res({ ok: false, error: { message: '上游 30 秒没有回应，稍后重试' } }), 30000))
    ]);
  } catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (request !== st.listRequest) return;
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
        if (rr && rr.ok) st.rec = {
          daily: (rr.daily || []).map(t => normalizeUpTrack(provider, t)),
          playlists: rr.playlists || []
        };
      } catch { /* 推荐失败不影响「我创建的歌单」 */ }
    }
  }
  if (S.srcMode === provider) renderUp(provider);
  if (PL.view === 'pick') renderPl();
}

async function upOpen(provider, id, name, silent = false) {
  const st = S.up[provider] || (S.up[provider] = {});
  const request = st.trackRequest = (st.trackRequest || 0) + 1;
  st.view = 'tracks'; st.id = id; st.name = name || ''; st.tracks = []; st.trackErr = '';
  if (S.srcMode === provider) renderUp(provider);
  if (!silent) toast('正在读取「' + (name || '歌单') + '」…', 0);
  let r;
  const dirId = st.items?.find(p => p.id === id)?.dirId;
  try { r = await window.api.accTracks(provider, id, dirId); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (request !== st.trackRequest || st.id !== id) return;
  if (!r || !r.ok) {
    st.trackErr = (r && r.error && r.error.message) || '曲目读取失败';
    st.tracks = [];
  } else {
    st.tracks = (r.items || []).map(t => normalizeUpTrack(provider, t));
  }
  if (S.srcMode === provider) renderUp(provider);
  if (silent) return;
  if (r && r.ok) toast('「' + (name || '歌单') + '」共 ' + st.tracks.length + ' 首');
  else toast(st.trackErr || '曲目读取失败');
}

function upPlay(provider, idx) {
  const st = S.up[provider];
  if (!st?.tracks?.[idx]) return;
  const list = st.tracks.map(t => plToItem({ ...normalizeUpTrack(provider, t), album: t.album || st.name }));
  const item = list[idx];
  const want = item?.id || st.tracks[idx]?.path || st.tracks[idx]?.id;
  if (!want) return;
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  const qi = queueIndexOf(want);
  if (qi >= 0) void playAt(qi);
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
    st.search.items = (r.items || []).map(t => normalizeUpTrack(provider, t));
  }
  if (S.srcMode === provider) renderUp(provider);
}

function upPlaySearch(provider, idx) {
  const search = S.up[provider]?.search;
  const tracks = search?.items;
  if (!tracks?.[idx]) return;
  const list = tracks.map(t => plToItem({ ...normalizeUpTrack(provider, t), album: '搜索：' + search.q }));
  const item = list[idx];
  const want = item?.id || tracks[idx]?.path || tracks[idx]?.id;
  if (!want) return;
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  const qi = queueIndexOf(want);
  if (qi >= 0) void playAt(qi);
  plSyncBadge();
}

/* QQ 音乐的「每日推荐」：数据在 upEnsure 里一起拉好，这里只把视图切到曲目页 */
function upOpenDaily(provider) {
  const st = S.up[provider];
  if (!st || !st.rec || !st.rec.daily || !st.rec.daily.length) { toast('每日推荐还没有加载好'); return; }
  st.view = 'tracks';
  st.tracks = st.rec.daily.map(t => normalizeUpTrack(provider, t));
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
    + '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.8 3.6L5.4 8l4.4 4.4"/></svg>'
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
      ? items.map((t, i) => `<div class="item" data-ups="${i}" data-up-id="${esc(t.path)}">
          ${thumbHTML(t.title, upArt(t.coverUrl, t.albumMid))}
          <div class="ii"><div class="n">${esc(t.title || '未知曲目')}${t.vip ? '<span class="tag">VIP</span>' : ''}</div>
          <div class="d">${esc(t.artist || '未知歌手')}</div></div>
            <div class="r">${esc(fmt(Number(t.duration) || 0))}</div>${itemActions(t.path)}</div>`).join('')
      : emptyRow('没有找到「' + sr.q + '」');
    fillThumbs(list);
    list.onclick = e => {
      const row = e.target.closest('[data-ups]');
      if (!row) return;
      const i = Number(row.dataset.ups);
      if (!clickItemAction(e, items[i])) upPlaySearch(provider, i);
    };
    markCurrent();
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
          ${thumbHTML(p.name || '歌', upArt(p.cover))}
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
    fillThumbs(list);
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
    rows.push(`<div class="item" data-up="${i}" data-up-id="${esc(t.path)}">
      ${thumbHTML(t.title, upArt(t.coverUrl, t.albumMid))}
      <div class="ii"><div class="n">${esc(t.title || '未知曲目')}</div>
      <div class="d">${esc(sub || '未知歌手')}</div></div>
      <div class="r">${esc(fmt(Number(t.duration) || 0))}</div>
      ${itemActions(t.path)}
    </div>`);
  });
  $('#libCount').textContent = st.trackErr ? st.trackErr : (rows.length ? rows.length + ' 首 · ' + (st.name || '') : '0 首');
  list.innerHTML = backBtn('返回歌单', 'upback')
    + (st.trackErr ? emptyRow(st.trackErr) : (rows.join('') || emptyRow('这个歌单是空的')));
  fillThumbs(list);
  list.onclick = e => {
    if (e.target.closest('[data-act="upback"]')) { st.view = 'list'; renderUp(provider); return; }
    const row = e.target.closest('[data-up]');
    if (!row) return;
    const i = Number(row.dataset.up);
    if (!clickItemAction(e, st.tracks[i])) upPlay(provider, i);
  };
  markCurrent();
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
  fillThumbs(list, scroller);
  markedEl = null;
  markCurrent();
}

let privateStatus = null, privatePlaylist = null, privateRequest = 0;
async function renderPrivateLibrary() {
  const list = $('#libList');
  const seq = ++privateRequest;
  const query = $('#q').value.trim();
  if (query) privatePlaylist = null;
  const selected = privatePlaylist;
  const api = window.api;
  list.onclick = null;
  list.innerHTML = emptyRow('正在读取私有曲库…');
  const [nav, dav] = await Promise.allSettled([
    !privateStatus?.navidrome.enabled ? [] : selected ? api.privNavidromePlaylistTracks(selected.id)
      : query ? api.privNavidromeSearch(query) : api.privNavidromePlaylists(),
    !selected && privateStatus?.webdav.enabled ? api.privWebDavTracks() : []
  ]);
  if (seq !== privateRequest || S.srcMode !== 'private') return;
  const playlists = !query && !selected ? nav.value || [] : [];
  const web = (dav.value || []).filter(t => !query || trackSearchKey(t).includes(query.toLowerCase()));
  const rows = [...(query || selected ? nav.value || [] : []), ...web];
  $('#libCount').textContent = rows.length + ' 首';
  const buttons = selected ? '<button class="sleep-chip" data-back>返回 · ' + esc(selected.name) + '</button>'
    : playlists.map((p, i) => '<button class="sleep-chip" data-nd="' + i + '">' + esc(p.name) + ' · ' + p.songCount + '</button>').join('');
  const error = nav.reason ? 'Navidrome 读取失败' : dav.reason ? 'WebDAV 索引读取失败' : '';
  list.innerHTML = (buttons ? '<div class="private-playlists">' + buttons + '</div>' : '')
    + (error ? emptyRow(error) : '') + rows.map(itemHTML).join('')
    + (!rows.length && !error ? emptyRow(query || selected ? '没有匹配的曲目' : '搜索 Navidrome 曲目，或在账号设置中扫描 WebDAV 曲库') : '');
  markCurrent();
  list.onclick = e => {
    const button = e.target.closest('[data-nd], [data-back]');
    if (button) {
      privatePlaylist = playlists[button.dataset.nd] || null;
      return renderLibrary();
    }
    const row = e.target.closest('.item');
    const t = row && rows[Number(row.dataset.i)];
    if (t && !clickItemAction(e, t)) void playAt(plInsertAfterCurrent(t));
  };
}

function renderLibrary() {
  if (S.srcMode !== 'local') { libVirt.active = false; libVirt.items = []; libVirt.first = -1; libVirt.last = -1; }
  if (S.srcMode === 'private') { void renderPrivateLibrary(); return; }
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
  if (t && S.srcMode === 'private') {
    markedEl = $('#libList .item[data-private-id="' + CSS.escape(t.path) + '"]');
  } else if (t && isUserListMode(S.srcMode)) {
    markedEl = $(`#libList .item[data-user-id="${CSS.escape(favoriteId(t.path))}"]`);
  } else if (t && (S.srcMode === 'qqapp' || S.srcMode === 'kugou')) {
    markedEl = $(`#libList .item[data-up-id="${CSS.escape(t.path)}"]`);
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

/*
 * 抽屉里是「本地 / 网易云」两条音轨，共用一套列表与播放器：
 *   - 本地：搜索过滤已有曲库；
 *   - 网易云：搜索走在线接口，点一条 = 加入曲库并立即播放。
 * 搜索结果不落盘，只有点过的曲目才进 S.tracks（和本地文件一起持久化）。
 */
function setSource(mode, playlistId = '') {
  closePlaylistPicker();
  if (PICKER_SOURCES[mode]) playlistPicker.recent = PICKER_SOURCES[mode];
  if (S.srcMode === 'bil' || mode === 'bil') {
    S.bil.seq++;
    S.bil.busy = false;
    S.bil.pages = null;
  }
  S.activePlaylistId = mode === 'custom' && S.playlists.some(row => row.id === playlistId) ? playlistId : '';
  privatePlaylist = null;
  S.srcMode = S.activePlaylistId ? 'custom'
    : ['net', 'bil', 'qqapp', 'kugou', 'fav', 'recent', 'private'].includes(mode) ? mode : 'local';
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
