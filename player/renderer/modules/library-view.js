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
    path.push('Bit-Perfect 直通', '位完美直通已旁路淡变');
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
      const actual = k.lossless && k.codec === 'FLAC' ? 'FLAC' : (k.bitrate ? bitrate : '');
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

function searchAlbumAction(track) {
  return track.album?.trim() ? '<button class="ghost mini" data-search-album aria-label="查看专辑 · ' +
    esc(track.album) + '">专辑</button>' : '';
}

function clickItemAction(e, track) {
  const picker = e.target.closest('[data-addpl]');
  if (picker) {
    e.stopPropagation();
    openPlaylistPicker(picker, track);
    return true;
  }
  const album = e.target.closest('[data-search-album]');
  if (album) {
    e.stopPropagation();
    window.aggregateSearch.openAlbum(track, album);
    return true;
  }
  if (e.target.closest('[data-next]')) {
    e.stopPropagation();
    plPlayNext(track, track.sourceLocked === true);
    return true;
  }
  return clickFavorite(e, track);
}

/* 本地 / 网易云 / 哔哩哔哩共用一套行模板：只差右上角的来源角标与封面来源 */
function itemHTML(t, i, resultIndex) {
  const tag = isNet(t)
    ? `<span class="tag">${t.vip ? 'VIP' : '云'}</span>`
    : isBil(t)
      /* 置顶 UP 的内容多一个 VV 标，看列表时能一眼认出是「优先展示」那一组 */
      ? `<span class="tag${t.pinned ? ' vv' : ''}">${t.pinned ? 'VV' : (t.vip ? 'UP' : 'B')}</span>`
      : '';
  const idx = resultIndex != null ? ` data-result-index="${resultIndex}"` : i == null ? '' : ` data-i="${i}"`;
  const privateKey = isPrivateTrack(t) ? ' data-private-id="' + esc(t.path) + '"' : '';
  const neKey = isNet(t) ? t.netId : '';
  const bilKey = isBil(t) ? bilBvidOf(t) : '';
  const cid = bilKey ? ` data-bil-cid="${bilCidOf(t)}"` : '';
  return `<div class="item"${idx}${privateKey} data-ne="${neKey}" data-bil="${esc(bilKey)}"${cid}>
      ${thumbHTML(t.title, trackArt(t))}
      <div class="ii"><div class="n">${esc(t.title || '未知曲目')}${tag}</div>
      <div class="d">${i != null && localView.mode === 'hires' ? esc([t.bitsPerSample || t.bitDepth ? (t.bitsPerSample || t.bitDepth) + ' bit' : '', t.sampleRate ? t.sampleRate / 1000 + ' kHz' : '', t.artist].filter(Boolean).join(' · ')) : esc(subOf(t))}</div></div>
      <div class="r"${i == null ? '' : ` data-dur="${i}"`}>${esc(durationText(t))}</div>
      ${i != null && isLocalFile(t) ? '<button data-tags aria-label="曲目操作">•••</button>' : ''}
      ${resultIndex != null || (i != null && $('#q').value.trim()) ? searchAlbumAction(t) : ''}${itemActions(t.path)}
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
  const url = r?.dataUrl || (kind !== 'ne' && kind !== 'bil' && window.Health ? (await window.Health.cache(key).catch(()=>null))?.cover : '') || '';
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
  window.PersonalMusic?.replaceQueue();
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
  const request = st.search = { ...st.search, q: kw };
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
  if (st.search !== request || S.up[provider] !== st) return;              /* 期间又改了关键字：丢弃这次结果 */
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
  window.PersonalMusic?.replaceQueue();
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
            <div class="r">${esc(fmt(Number(t.duration) || 0))}</div>${searchAlbumAction(t)}${itemActions(t.path)}</div>`).join('')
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
    const msg = st.err || (label + '：还没有登录账号（设置 → 账号）');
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
  const listTop = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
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

const localView = { mode: 'songs', detail: '', query: '' };

function localAlbumGroups(hits, indices) {
  // 来源或版本有歧义时仍由收藏模块拆桶，保留其完整的分组规则。
  if (hits.some(t => t.version || t.isPcCopy || t.albumId || t.albumMid || sourceOf(t.path || t.id) !== 'local')) {
    return window.FavoriteAlbums.groups(hits);
  }
  const groups = NckikCore.libraryIndex.groupByAlbums(hits);
  for (const group of groups) {
    // 索引已按碟号、曲号排序。仅在平局、缺号或非标准编号时恢复曲库顺序再稳定排序。
    let disc = 0, number = 0;
    for (const t of group.tracks) {
      const d = Number(t.discNumber || 1), n = Number(t.trackNumber);
      if (!Number.isSafeInteger(d) || d < 1 || !Number.isSafeInteger(n) || n < 1 ||
          String(d) !== String(t.discNumber || 1) || String(n) !== String(t.trackNumber) ||
          d < disc || (d === disc && n <= number)) {
        group.tracks.sort((a,b) => indices.get(a) - indices.get(b));
        group.tracks = NckikCore.favoriteAlbums.buildAlbumPlaybackPlan(group.tracks).ordered;
        break;
      }
      disc = d;
      number = n;
    }
    group.version = group.tracks[0].version;
  }
  return groups;
}

function localRows(query, navigation) {
  const core = NckikCore.libraryIndex;
  const nav = $('#localViews'), list = $('#libList'), head = $('#localDetail');
  const mode = localView.mode;
  if (query !== localView.query) {
    localView.query = query;
    localView.detail = '';
    $('#dLib .dr-body').scrollTop = 0;
  }
  nav.onclick = e => {
    if (!e.target.dataset.view) return;
    localView.mode = e.target.dataset.view;
    localView.detail = '';
    $('#dLib .dr-body').scrollTop = 0;
    renderLibrary();
  };
  for (const b of nav.children) b.setAttribute('aria-pressed', String(b.dataset.view === mode));
  // 只在当前墙与详情之间传递结果。标签写回、曲库刷新等普通重绘一律重建。
  const cached = mode === 'albums' && navigation?.library === S.tracks &&
    navigation.positions === S.libPosIndex && navigation.size === S.tracks.length && navigation.query === query;
  const indices = cached ? navigation.indices : new Map();
  if (!cached) S.tracks.forEach((t, i) => indices.set(t, i));
  $('#q').placeholder = '歌名 / 歌手 / 专辑 / 文件名 / 拼音首字母';
  const hits = cached ? navigation.hits : core.searchLocalTracks(S.tracks, query);
  let tracks = hits, groups, detail;
  head.replaceChildren();
  list.classList.remove('album-wall');
  const button = (text, action) => {
    const el = document.createElement('button');
    el.className = 'ghost mini';
    el.textContent = text;
    el.onclick = action;
    head.append(el);
  };
  const enter = key => {
    localView.detail = key;
    $('#dLib .dr-body').scrollTop = 0;
    renderLibrary(mode === 'albums' ? albumView : undefined);
  };
  let albumView;
  if (mode === 'smart') {
    button('曲库体检', () => window.Health.open());
    const groups = { top: '常听前 50', added: '近 30 天新增', unplayed: '从未听过', rediscover: '久未听过',
      duplicates: '疑似重复', tags: '标签不全' };
    const selected = localView.smart || 'top';
    for (const [id, label] of Object.entries(groups)) {
      button(label, () => { localView.smart = id; enter(''); });
      head.lastChild.setAttribute('aria-pressed', String(id === selected));
    }
    const smart = core.smartTracks(S.tracks, currentStatsStore().events, selected, statsUi);
    const matches = new Set(hits);
    tracks = smart.filter(t => matches.has(t));
    if (tracks.length) button('播放全部', () => playGroup(tracks, groups[selected]));
    if (['duplicates', 'tags', 'added'].includes(selected)) {
      const hint = document.createElement('small');
      hint.className = 'smart-hint';
      hint.textContent = selected === 'duplicates' ? '歌名、歌手、专辑和时长相同，仅供核对。'
        : selected === 'tags' ? '缺少歌手或专辑，可在曲目菜单中编辑。' : '从本版本起记录导入日期。';
      head.append(hint);
    }
  }
  if (mode === 'songs') ({ tracks } = core.groupBySongs(hits));
  if (mode === 'hires') tracks = core.filterHiRes(hits);
  let hasFavorites = false;
  if (mode === 'albums' || mode === 'artists') {
    const albums = mode === 'albums';
    if (albums) {
      groups = cached ? navigation.groups : localAlbumGroups(hits, indices);
      albumView = { library:S.tracks, positions:S.libPosIndex, size:S.tracks.length, query, indices, hits, groups };
    } else groups = core.groupByArtists(hits);
    const key = g => {
      if (!albums) return g.artist;
      const first = g.tracks[0];
      if (first.version || first.isPcCopy || first.albumId || first.albumMid || sourceOf(first.path || first.id) !== 'local') {
        return JSON.stringify([sourceOf(first.path || first.id),g.album,g.albumArtist,g.year,first.version,first.isPcCopy,first.albumId,first.albumMid]);
      }
      return JSON.stringify(g.year ? [g.album, g.albumArtist, g.year] : [g.album, g.albumArtist]);
    };
    detail = localView.detail && groups.find(g => key(g) === localView.detail);
    if (detail) {
      tracks = detail.tracks;
      button('‹ ' + (detail.album || detail.artist), () => enter(''));
      if (!albums) button('播放全部', () => playGroup(tracks, detail.artist));
      else {
        const track = { ...tracks[0], year:detail.year };
        const source = sourceOf(track.path || track.id);
        const host = document.createElement('span');
        head.append(host);
        window.FavoriteAlbums.menu(host,track,tracks,source);
        const play = document.createElement('button');
        play.className = 'ghost mini';
        play.textContent = '正在核对曲目…';
        play.disabled = true;
        head.append(play);
        const showPlan = rows => {
          const plan = NckikCore.favoriteAlbums.buildAlbumPlaybackPlan(rows);
          play.disabled = !plan.playableCount;
          play.textContent = plan.skippedCount ? '可播放 ' + plan.playableCount + ' 首（跳过 ' + plan.skippedCount + ' 首不可播）' : '播放整张专辑';
          play.onclick = () => playGroup(plan.playable,detail.album);
        };
        if (source === 'local') window.FavoriteAlbums.checkFiles(tracks).then(showPlan).catch(() => { play.textContent = '无法核对文件'; });
        else showPlan(tracks);
        if (track.album?.trim()) button('专辑详情', () => window.PersonalMusic.showAlbum(track, tracks));
      }
      if (albums) button('扫描专辑响度', () => startLoudnessScan('album', tracks));
      if (albums) button('批量修改专辑标签/封面', () => openTagEditor(tracks, true));
    } else if (groups.length || albums) {
      list.classList.toggle('album-wall', albums);
      list.innerHTML = groups.map((g, i) =>
        '<button class="group-tile" data-group="' + i + '">' + thumbHTML(g.album || g.artist, trackArt(g.tracks[0]))
        + '<span><b>' + esc([g.album || g.artist,g.version].filter(Boolean).join(' · ')) + '</b><small>' + (albums ? esc(g.albumArtist) + ' · ' + (g.year ? esc(String(g.year)) + ' · ' : '') : '')
        + g.trackCount + ' 首' + (g.isHiRes ? ' <em>Hi-Res</em>' : '') + '</small></span></button>').join('');
      if (albums) hasFavorites = window.FavoriteAlbums.wall(list,query,groups.length);
      if (!groups.length && !hasFavorites) list.classList.remove('album-wall');
      list.onclick = e => {
        const tile = e.target.closest('[data-group]');
        if (tile) enter(key(groups[+tile.dataset.group]));
      };
    } else {
      tracks = [];
    }
  }
  if (mode === 'folders') {
    const tree = core.buildFolderTree(hits);
    const byPath = new Map(tree.folders.map(n => [n.path, n]));
    const node = byPath.get(localView.detail);
    tracks = node?.directTracks || [];
    button('全部目录', () => enter(''));
    const crumbs = [];
    for (let n = node; n; n = byPath.get(n.parentPath)) crumbs.unshift(n);
    for (const n of crumbs) button('› ' + n.name, () => enter(n.path));
    if (node) button('播放文件夹 · ' + node.totalTrackCount, () => {
      const all = n => n.directTracks.concat(n.childPaths.flatMap(k => all(byPath.get(k))));
      playGroup(all(node), node.name);
    });
    for (const path of node?.childPaths || tree.rootPaths) {
      const child = byPath.get(path);
      button('▸  ' + child.name + '  ·  ' + child.totalTrackCount, () => enter(path));
      head.lastChild.classList.add('folder-row');
    }
  }
  function playGroup(items, name) {
    plReplace(plNormalize(items.map(plToItem)), name, true);
  }
  $('#libCount').textContent = (query ? (mode === 'smart' ? tracks.length : hits.length) + ' / ' + S.tracks.length : tracks.length) + ' 首';
  if ((groups?.length || hasFavorites) && !detail) {
    libVirt.active = false;
    fillThumbs(list);
    return null;
  }
  return tracks.map(t => ({ t, i: indices.get(t) }));
}

function localMenu(track, anchor) {
  const menu = $('#tagMenu');
  menu.querySelector('[data-artist]').hidden = !track.artist;
  menu.showModal();
  const r = anchor.getBoundingClientRect();
  menu.style.top = Math.min(r.bottom, innerHeight - menu.offsetHeight - 12) + 'px';
  menu.style.left = Math.max(12, r.right - menu.offsetWidth) + 'px';
  menu.onclick = e => {
    menu.close();
    if (e.target.matches('[data-artist]')) return window.PersonalMusic.showArtist(track);
    if (e.target.matches('[data-scan]')) return startLoudnessScan('tracks', [track]);
    if (e.target.matches('button')) void openTagEditor([track], false, e.target.hasAttribute('data-lyrics'));
  };
}

async function updateLocalTags(track, patch) {
  if (isCueTrackPath(track.path)) throw Error('CUE 整轨分轨暂不支持直接改写音频标签，请使用导出 .lrc');
  const active = curTrack()?.path === track.path;
  const preloaded = !active && S.excl.active && qTrack(S.excl.queuedIndex)?.path === track.path;
  const resume = active && { seekTo: pbTime(), autoplay: !pbPaused() };
  const seq = loadSeq;
  try {
    if (preloaded) {
      ++gaplessRequest;
      clearGaplessQueue();
    }
    if (active) {
      cancelAudioFade();
      if (S.excl.active) {
        deactivateExclusive(false);
        await window.api.exclStop();
      }
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    const result = await window.api.writeTrackTags(track.path, patch);
    if (!result.ok) throw Error(result.error);
    for (const item of new Set([track, S.tracks.find(t => t.path === track.path), curTrack()])) {
      if (item?.path !== track.path) continue;
      delete item.embeddedLyrics;
      delete item._searchKey;
      Object.assign(item, result.track);
    }
    const queued = plItems().filter(item => item.id === track.path);
    if (queued.length) {
      const nextItem = { ...plToItem(track), album: track.album || '' };
      for (const item of queued) Object.assign(item, nextItem);
      plSave();
      renderPl();
    }
    if (active && typeof paintMeta === 'function') paintMeta();
    detailPrefetch.delete(track.path);
    coverCache.delete(track.path);
    thumbUrl.delete(track.path);
    thumbMiss.delete(track.path);
    lyricPrefetch.delete(track.path);
  } finally {
    if (preloaded) void maybeQueueGaplessNext(true);
    if (resume && loadSeq === seq && curTrack()?.path === track.path) await playAt(S.i, resume);
  }
}

function currentLrc(track, fallback) {
  if (curTrack()?.path !== track.path || !S.lyrics?.length) return fallback;
  const line = key => S.lyrics.filter(l => l[key]).map(l => '[' + Math.round(l.t * 1000) + ',0]' + l[key]).join('\n');
  return { lrc: line('text'), tr: line('tr') };
}

async function saveLocalLyrics(track, payload, embed) {
  const lyrics = NckikCore.libraryIndex.buildExportLrc(payload);
  if (!lyrics) throw Error('请先加载带时间轴的歌词');
  if (embed) await updateLocalTags(track, { lyrics });
  else {
    const result = await window.api.exportTrackLrc(track.path, payload);
    if (!result.ok) throw Error(result.error);
  }
  lyricPrefetch.delete(track.path);
  if (curTrack()?.path === track.path) {
    if (lyricMatch?.path === track.path) finishLyricMatch(false);
    if (payload.offsetSec && curLyricOffset()) setLyricOffset(0);
    showPlaybackLyrics(track, { text: lyrics, source: embed ? '内嵌' : '本地 .lrc' }, loadSeq, true);
  }
  return embed ? '歌词已写回音频' : '已导出同目录 .lrc';
}

async function openTagEditor(items, batch = false, lyricsOnly = false) {
  const track = batch ? items.find(t => !isCueTrackPath(t.path) && /\.(wav|mp3|m4a|mp4|flac|ogg|opus)$/i.test(t.path)) || items[0] : items[0];
  const dialog = $('#tagEditor');
  const tags = await window.api.readTrackTags(track.path);
  if (!tags.ok) { toast(tags.error); return; }
  const fields = batch ? ['artist','album','year'] : ['title','artist','album','year','trackNumber'];
  const names = { title: '歌名', artist: '歌手', album: '专辑', year: '年份', trackNumber: '曲目号' };
  const values = {};
  const form = $('#tagFields');
  form.replaceChildren();
  for (const key of fields) {
    const label = document.createElement('label'), input = document.createElement('input');
    label.textContent = names[key];
    input.name = key;
    input.className = 'lin';
    values[key] = input.value = batch && items.some(t => t[key] !== track[key]) ? '' : String(tags[key]);
    if (batch) input.placeholder = '留空保持原值';
    input.disabled = !tags.writable;
    label.append(input);
    form.append(label);
  }
  $('#tagTitle').textContent = batch ? '批量修改 · ' + items.length + ' 首' : lyricsOnly ? '导出 / 写回歌词' : '编辑标签';
  $('#tagMeta').hidden = lyricsOnly;
  $('#tagLyrics').hidden = batch;
  $('#tagSave').hidden = lyricsOnly || (!batch && !tags.writable);
  $('#tagEmbed').disabled = $('#tagPick').disabled = $('#tagRemove').disabled = !tags.writable;
  const status = $('#tagStatus');
  status.textContent = tags.reason || '';
  let imagePatch = {};
  function preview(url) {
    $('#tagArt').hidden = !url;
    if (url) $('#tagArt').src = url;
  }
  preview(tags.cover);
  $('#tagPick').onclick = async () => {
    const picked = await window.api.pickTagCover();
    if (!picked.ok) {
      if (!picked.canceled) status.textContent = picked.error;
      return;
    }
    try {
      let url = picked.dataUrl;
      if (url.startsWith('data:image/webp;')) {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement('canvas');
        const ratio = Math.min(1, 2048 / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.round(img.width * ratio));
        canvas.height = Math.max(1, Math.round(img.height * ratio));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        url = canvas.toDataURL('image/jpeg', .9);
        if (url.length > 5592429) throw Error('转换后的封面超过 4 MB');
      }
      imagePatch = { cover: url };
      preview(url);
    } catch (e) { status.textContent = e.message; }
  };
  $('#tagRemove').onclick = () => { imagePatch = { removeCover: true }; preview(''); };
  const loaded = currentLrc(track, { lrc: tags.lyrics, tr: tags.tr });
  const box = $('#tagText');
  box.value = NckikCore.libraryIndex.buildExportLrc({ ...loaded, includeTranslation: false }) || loaded.lrc;
  $('#tagTr').checked = true;
  $('#tagTr').parentElement.hidden = !loaded.tr;
  $('#tagOffset').value = -(Number(S.settings.lyricOffsets?.[favoriteId(track.path)]) || 0);
  const firstInput = form.querySelector('input');
  dialog.showModal();
  if (!batch && !box.value) {
    window.api.trackLyric(track.path, lyricReadMeta(track)).then(ly => {
      if (!ly || !dialog.open || form.firstChild?.querySelector('input') !== firstInput || box.value) return;
      box.value = ly.text || ly.yrc || '';
      loaded.tr = ly.tr;
      $('#tagTr').parentElement.hidden = !loaded.tr;
    }).catch(() => {});
  }
  const run = async fn => {
    if (dialog.inert) return;
    dialog.inert = true;
    try {
      const message = await fn();
      dialog.close();
      toast(message);
    } catch (e) { status.textContent = e.message; }
    finally { dialog.inert = false; renderLibrary(); }
  };
  $('#tagClose').onclick = () => dialog.close();
  $('#tagSave').onclick = () => run(async () => {
    const patch = { ...imagePatch };
    for (const input of form.querySelectorAll('input')) {
      if (input.value !== values[input.name] && (!batch || input.value)) patch[input.name] = input.value;
    }
    if (!Object.keys(patch).length) throw Error('没有修改项');
    let done = 0;
    const errors = [];
    for (const t of items) {
      status.textContent = '正在写入 ' + (done + errors.length + 1) + ' / ' + items.length;
      try { await updateLocalTags(t, patch); done++; }
      catch (e) { errors.push(t.title + ' · ' + e.message); }
    }
    if (errors.length) throw Error('已写入 ' + done + ' 首，失败 ' + errors.length + ' 首。' + errors[0]);
    return '已更新 ' + done + ' 首';
  });
  for (const embed of [true, false]) {
    $(embed ? '#tagEmbed' : '#tagExport').onclick = () => run(() => saveLocalLyrics(track, {
      lrc: box.value, tr: loaded.tr, offsetSec: Number($('#tagOffset').value), includeTranslation: $('#tagTr').checked
    }, embed));
  }
}

function renderLibrary(navigation) {
  if (window.aggregateSearch?.active) return;
  const local = S.srcMode === 'local';
  $('#localViews').hidden = $('#localDetail').hidden = !local;
  if (!local) {
    $('#libList').classList.remove('album-wall');
  }
  if (S.srcMode !== 'local') { libVirt.active = false; libVirt.items = []; libVirt.first = -1; libVirt.last = -1; }
  if (S.srcMode === 'private') { void renderPrivateLibrary(); return; }
  if (isUserListMode(S.srcMode)) { renderUserList(); return; }
  if (S.srcMode === 'net') { renderNet(); return; }
  if (S.srcMode === 'bil') { renderBil(); return; }
  if (S.srcMode === 'qqapp' || S.srcMode === 'kugou') { renderUp(S.srcMode); return; }
  const q = ($('#q').value || '').trim().toLowerCase();
  const filtered = localRows(q, navigation);
  if (!filtered) return;
  const list = $('#libList');
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const i = Number(el.dataset.i);
    const menu = e.target.closest('[data-tags]');
    if (menu) return localMenu(S.tracks[i], menu);
    if (clickItemAction(e, S.tracks[i])) return;
    if (localView.mode !== 'smart') return playIndex(i);
    const items = plNormalize(filtered.map(row => plToItem(row.t)));
    const at = items.findIndex(item => item.id === S.tracks[i].path);
    if (at < 0) return;
    window.PersonalMusic?.replaceQueue();
    plCommitOrder(items);
    void playAt(at);
  };

  if (!filtered.length) {
    libVirt.active = false;
    libVirt.items = [];
    list.innerHTML = $('#localDetail .folder-row') ? '' : emptyRow(S.tracks.length ? '没有匹配的曲目' : '曲库还是空的 · 拖入文件或点上方「导入」');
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
  window.aggregateSearch?.reset();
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
  window.PersonalMusic?.sourceChanged(S.srcMode);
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
      : upMode ? '搜索单曲 / 专辑 / 歌手'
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
