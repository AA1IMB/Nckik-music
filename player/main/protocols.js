'use strict';

const { ipcMain, protocol, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');
const ne = require('../netease');
const bil = require('../bilibili');
const streams = require('../stream-resolve');
const { trialInfo } = require('../core/queue.js');
const { AUDIO_EXT } = require('./local-library');

const MIME = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff', '.aif': 'audio/aiff'
};

const isNeKey = p => typeof p === 'string' && p.startsWith('ne:');
/* 哔哩哔哩的键形如 bil:<bvid>:<cid>；cid 可能是 0（搜索阶段还没有），
 * 取流前由 bil:url 补齐 —— 所以这里只校验前缀与 bvid。 */
const isBilKey = p => typeof p === 'string' && p.startsWith('bil:') && /^bil:BV[0-9A-Za-z]{10}(:\d+)?$/.test(p);
const bilParts = p => {
  const [, bvid = '', cid = '0'] = String(p).split(':');
  return { bvid, cid: Number(cid) || 0 };
};

/* media 是本地文件；neaudio 是网易云音频，bilaudio 是哔哩哔哩音频（都由主进程代理，
 * 带 Range 透传）。远程地址会过期，且 http/https 混杂，交给自建协议统一处理：
 * 渲染层始终只看到 neaudio://s/<id> / bilaudio://s/<bvid>:<cid>，音频源换了服务器也不用改前端。 */
function registerPrivilegedSchemes() {
  protocol.registerSchemesAsPrivileged(['media', 'neaudio', 'bilaudio', 'upaudio'].map(scheme => ({
    scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true }
  })));
}

function createProtocols(ctx) {
  /* ---------------- 本地媒体协议：带 Range 支持，保证拖动进度条可 seek ---------------- */
  function handleAudioProtocol(scheme, handler) {
    protocol.handle(scheme, async request => {
      const response = await handler(request);
      // file: 渲染页的 Origin 为 null，授权给媒体分析器时也保留原有的响应状态。
      response.headers.set('Access-Control-Allow-Origin', 'null');
      return response;
    });
  }

  function registerMediaProtocol() {
    handleAudioProtocol('media', async request => {
      let filePath;
      try {
        // searchParams.get 已经做过百分号解码，这里绝不能再 decode 一次：
        // 路径里只要有一个裸 '%'（如 "100% Pure.mp3"），二次解码就会抛 URIError → 400。
        filePath = new URL(request.url).searchParams.get('p') || '';
      } catch { return new Response('bad url', { status: 400 }); }
      if (!filePath) return new Response('bad url', { status: 400 });
      if (!AUDIO_EXT.has(path.extname(filePath).toLowerCase())) return new Response('unsupported', { status: 415 });

      let stat;
      try { stat = await fsp.stat(filePath); } catch { return new Response('not found', { status: 404 }); }
      if (!stat.isFile()) return new Response('not found', { status: 404 });

      const total = stat.size;
      const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      const range = request.headers.get('range');

      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = 0;
        let end = total - 1;
        if (m) {
          if (!m[1] && m[2]) {
            // `bytes=-N` 是「最后 N 字节」，不是「0 到 N」。按 0..N 解会让播放器
            // 以为文件只有 N 字节，尾部请求也都拿到错误区间。
            const tail = parseInt(m[2], 10);
            start = Math.max(0, total - (Number.isFinite(tail) ? tail : 0));
          } else {
            if (m[1]) start = parseInt(m[1], 10);
            if (m[2]) end = parseInt(m[2], 10);
          }
        }
        if (Number.isNaN(start) || start < 0) start = 0;
        if (Number.isNaN(end) || end >= total) end = total - 1;
        if (start > end || total === 0) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
        const stream = fs.createReadStream(filePath, { start, end });
        return new Response(Readable.toWeb(stream), {
          status: 206,
          headers: {
            'Content-Type': type,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes'
          }
        });
      }

      return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
        status: 200,
        headers: { 'Content-Type': type, 'Content-Length': String(total), 'Accept-Ranges': 'bytes' }
      });
    });
  }

  /* ---------------- 网易云音频协议 ----------------
   * 渲染层拿到的地址是 neaudio://s/<id>，真正的 CDN 地址在这里解析并代理。
   * 必须做的点：
   *   1. 透传 Range —— 不转发 Range，audio 元素就无法 seek，进度条拖拽会退化成从头加载；
   *   2. 地址过期换一次 —— 网易云返回的直链 20 分钟失效，命中 401/403 时
   *      丢掉缓存重新解析一次，而不是让播放直接失败；
   *   3. 上游必须有超时，而且必须能被取消 —— 见下面的 NE_HEAD_TIMEOUT 与
   *      proxyBody 的注释：少这两条，切歌时会卡在「加载中」不动。
   */
  const PASSTHROUGH_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

  /* 等上游响应头的上限：CDN 偶尔会接受连接却迟迟不吐响应（实测有 20~35 秒的），
   * 没有上限时 audio 元素既拿不到数据也不会报 error，界面就永远停在「正在加载封面…」。 */
  const NE_HEAD_TIMEOUT = 15000;

  /* 诊断开关：NCKIK_TRACE_NE=1 时打印协议层每级耗时（songUrl / fetch 头 / 换链 / 取消），
   * 用来定位「请求被挂住」卡在哪一级。正常运行完全静默，没有开销。 */
  const NE_TRACE = !!process.env.NCKIK_TRACE_NE;
  let neTraceN = 0;
  function neTrace(...a) {
    if (!NE_TRACE) return;
    console.log('[neaudio]', String(Date.now() % 100000), '#' + (++neTraceN), ...a);
  }

  /* 把上游响应体接到协议响应上，并把「媒体元素中止」翻译成「取消上游」。
   *
   * 不能直接把 res.body 交出去：ProtocolRequest 上根本没有 signal，主进程无从得知
   * 渲染层已经放弃了这次加载（切歌 / 换源 / 关窗都会发生）。变成孤儿响应体之后，
   * 上游还会继续把整首（十几 MB）下完而没人消费；实测连着切歌十几次之后，
   * 新的请求要 20~35 秒才拿到响应头，媒体元素就一直卡在 loading。
   * 包一层流：Electron 取消响应体时会调到 cancel()，这里 abort 上游连接即刻释放。 */
  function proxyBody(res, ctrl, id) {
    if (!res.body) { ctrl.abort(); return new ReadableStream({ start: c => c.close() }); }
    const reader = res.body.getReader();
    const abort = () => { try { ctrl.abort(); } catch {} };
    return new ReadableStream({
      async pull(stream) {
        try {
          const { done, value } = await reader.read();
          if (done) { stream.close(); return; }
          stream.enqueue(value);
        } catch (e) {
          abort();
          try { stream.error(e); } catch {}
        }
      },
      cancel(reason) {
        neTrace('body cancel', 'id=' + id, String(reason || 'aborted'));
        abort();
        reader.cancel().catch(() => {});
      }
    });
  }

  function registerNeProtocol() {
    handleAudioProtocol('neaudio', async request => {
      let id = 0;
      let wantQuality = '';
      try {
        const u = new URL(request.url);
        id = Number((u.pathname || '').replace(/^\/+/, '')) || Number(u.searchParams.get('id')) || 0;
        wantQuality = String(u.searchParams.get('q') || '').trim();
      } catch {}
      if (!id) return new Response('bad id', { status: 400 });

      const range = request.headers.get('range');
      let lastStatus = 0;
      const tIn = Date.now();
      neTrace('in', 'id=' + id, 'range=' + range);

      for (let attempt = 0; attempt < 2; attempt++) {
        let info;
        try {
          const t0 = Date.now();
          info = await ne.songUrl(id, wantQuality || undefined);
          neTrace('songUrl ok', 'id=' + id, (Date.now() - t0) + 'ms', 'attempt=' + attempt);
        } catch (e) {
          // 需要会员 / 无版权：返回 404，渲染层按 mediaErr 走「跳过并提示」
          neTrace('songUrl fail', 'id=' + id, (e && e.code) || '', (e && e.message) || e);
          return new Response(String((e && e.message) || e), {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8', 'x-ne-reason': (e && e.code) || 'NE_ERROR' }
          });
        }

        const headers = {};
        if (range) headers.Range = range;

        /* 每次响应一个独立的 controller：既用来给「等响应头」设上限，
         * 也用来在媒体元素放弃这次加载时掐掉上游下载（见 proxyBody）。 */
        const ctrl = new AbortController();
        const headTimer = setTimeout(() => ctrl.abort(new Error('NE_HEAD_TIMEOUT')), NE_HEAD_TIMEOUT);
        let res;
        try {
          const tf = Date.now();
          res = await net.fetch(info.url, { headers, signal: ctrl.signal });
          neTrace('fetch ok', 'id=' + id, (Date.now() - tf) + 'ms', 'status=' + res.status);
        } catch (e) {
          /* 超时 / 连接失败：必须回一个真正的 HTTP 错误码。
           * 之前这里只有「不超时、不取消」，上游一慢，媒体元素就永远停在 loading：
           * 既没有数据也不派发 error，play() 的 Promise 不 settle，界面卡在加载态。
           * 回了 5xx，媒体元素才会走 error → 渲染层「跳过并提示」的既有路径。 */
          const timedOut = String((e && e.message) || e).includes('NE_HEAD_TIMEOUT');
          neTrace('fetch fail', 'id=' + id, timedOut ? 'TIMEOUT' : ((e && e.message) || e));
          return new Response(timedOut ? 'upstream timeout' : 'upstream failed', {
            status: timedOut ? 504 : 502,
            headers: { 'x-ne-reason': timedOut ? 'NE_UPSTREAM_TIMEOUT' : 'NE_UPSTREAM_FAIL' }
          });
        } finally {
          clearTimeout(headTimer);
        }
        lastStatus = res.status;

        if ((res.status === 401 || res.status === 403) && attempt === 0) {
          neTrace('expired', 'id=' + id, 'status=' + res.status, '换链重试');
          ctrl.abort();               // 这一份响应体不要了，别留着占连接
          ne.invalidateUrl(id);       // 直链过期，换一条再来
          continue;
        }

        const h = new Headers();
        for (const k of PASSTHROUGH_HEADERS) {
          const v = res.headers.get(k);
          if (v) h.set(k, v);
        }
        if (!h.has('accept-ranges')) h.set('accept-ranges', 'bytes');
        h.set('cache-control', 'no-store');
        neTrace('return', 'id=' + id, (Date.now() - tIn) + 'ms 总计', 'ct=' + h.get('content-type'));
        return new Response(proxyBody(res, ctrl, id), { status: res.status, headers: h });
      }
      neTrace('give up', 'id=' + id, 'lastStatus=' + lastStatus, (Date.now() - tIn) + 'ms');
      return new Response('upstream ' + lastStatus, { status: 410 });
    });
  }

  /* ---------------- 哔哩哔哩音频代理 ----------------
   * 与 neaudio 同一套骨架，差异只有三处：
   *   1. 一次取流会拿到多条 CDN 地址（主地址 + 备份），主地址常是 mcdn（P2P 节点，
   *      部分网络直接超时），所以这里按顺序逐个试，而不是只试一次；
   *   2. 上游把 m4s 的 content-type 报成 application/octet-stream，直接透传会让
   *      媒体元素不认，统一改写成 audio/mp4；
   *   3. 401/403/404 都当成「这条链失效」换下一条，全部失败才回 5xx/404。
   */
  const BIL_HEAD_TIMEOUT = 15000;

  function parseBilId(url) {
    try {
      const u = new URL(url);
      const rest = decodeURIComponent((u.pathname || '').replace(/^\/+/, ''));
      const id = /^BV/.test(rest) ? rest : '';
      const [bvid, cid] = id.split(':');
      return { bvid: bvid || '', cid: Number(cid) || 0 };
    } catch { return { bvid: '', cid: 0 }; }
  }

  /* ---------------- 上游音源协议（kugou / qqapp） ----------------
   * 与 bilaudio 同一套做法：解析直链 → 带 Referer/UA 代理 → 透传 Range。
   * 直链有时效（酷狗约几分钟、QQ 的 vkey 更长），所以每次请求都重新解析，
   * 但同一 track 在 90 秒内复用结果，避免 Range 请求把接口打爆。
   */
  const UP_HEAD_TIMEOUT = 15000;
  const UP_CACHE_TTL = 90_000;
  const UP_CACHE_MAX = 200;
  const upCache = new Map();
  let upRevision = 0;
  const VALID_QUALITIES = new Set(['standard', 'higher', 'exhigh', 'lossless']);
  let currentQuality = 'exhigh';
  function normalizeQuality(q) {
    const s = String(q || '').toLowerCase();
    return VALID_QUALITIES.has(s) ? s : 'exhigh';
  }
  function invalidateUpstreamAudio() {
    upRevision++;
    upCache.clear();
    ctx.exclusiveProxy.invalidateHeadCache();
  }

  function setGlobalQuality(q) {
    const next = normalizeQuality(q);
    if (next !== currentQuality) {
      currentQuality = next;
      invalidateUpstreamAudio();
    }
    ne.setQuality(next);
    return next;
  }

  function parseUpId(url) {
    const raw = String(url || '');
    const qIdx = raw.indexOf('?');
    const base = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
    const m = /^upaudio:\/\/s\/([a-z]+)\/(.+)$/.exec(base);
    if (!m) return { provider: '', id: '', quality: '' };
    let quality = '';
    if (qIdx >= 0) {
      try { quality = String(new URL(raw).searchParams.get('q') || '').trim(); } catch {}
    }
    return { provider: m[1], id: decodeURIComponent(m[2]), quality };
  }

  /* 合规上游地址：优先用设置里的（可随时改），其次环境变量。
   * 配了就走上游取流，VIP 曲由上游那个合法身份决定；没配就走本地免费链路。 */
  function upstreamCookieOf(provider) {
    try {
      const { upstream } = ctx.system.playbackSettings();
      return String(upstream?.[provider + 'Cookie'] || '').trim();
    } catch { return ''; }
  }

  function upstreamOf(provider) {
    const env = process.env['NCKK_' + String(provider).toUpperCase() + '_UPSTREAM'] || '';
    const { upstream } = ctx.system.playbackSettings();
    const saved = upstream?.[provider];
    return String(saved || env || '').trim();
  }

  async function upResolve(provider, id, qualityOverride) {
    const q = normalizeQuality(qualityOverride || currentQuality);
    const key = provider + ':' + id + ':' + q;
    const now = Date.now();
    const hit = upCache.get(key);
    if (hit && now - hit.at < UP_CACHE_TTL) return hit.info;

    const revision = upRevision;
    const cred = ctx.sources.credOf(provider);
    if (!cred) throw Object.assign(new Error('还没有登录该音源'), { code: 'E_AUTH_REQUIRED' });
    const extra = cred.extra || {};
    const info = provider === 'kugou'
      ? await streams.kgResolve(id, q === 'standard' ? 'standard' : 'high', cred, upstreamOf('kugou'), upstreamCookieOf('kugou'))
      : await streams.qqResolve(id, { uin: extra.uin, musickey: extra.musickey }, q);
    /* QQ 的 purl 只在部分 CDN 主机上有效：dl 常常 404，isure/ws 才是真正给播放器的。
     * 这里一次解析出候选主机列表，代理层按顺序试。 */
    if (provider === 'qqapp' && info.url) {
      const path = info.url.replace(/^https?:\/\/[^/]+\//, '');
      info.urls = [
        'https://sjy6.stream.qqmusic.qq.com/' + path,
        'https://isure.stream.qqmusic.qq.com/' + path,
        'https://dl.stream.qqmusic.qq.com/' + path,
        'https://ws.stream.qqmusic.qq.com/' + path
      ];
    }
    if (revision === upRevision) {
      const writtenAt = Date.now();
      for (const [oldKey, entry] of upCache) {
        if (writtenAt - entry.at >= UP_CACHE_TTL) upCache.delete(oldKey);
      }
      upCache.delete(key);
      upCache.set(key, { at: now, info });
      while (upCache.size > UP_CACHE_MAX) upCache.delete(upCache.keys().next().value);
    }
    return info;
  }

  /* ---------------- 统一多音源音质注册表（预留扩展接口） ----------------
   * 后续新增任意在线音源，只需调用 registerQualityProvider(...) 注册匹配与解析逻辑，
   * 渲染层左下角音质切换按键、降级提示、独占直通与共享回退全部自动复用。 */
  const QUALITY_PROVIDERS = [];
  function registerQualityProvider(def) {
    if (!def || !def.id || typeof def.match !== 'function' || typeof def.resolve !== 'function') return;
    const idx = QUALITY_PROVIDERS.findIndex(p => p.id === def.id);
    if (idx >= 0) QUALITY_PROVIDERS[idx] = def;
    else QUALITY_PROVIDERS.push(def);
  }

  registerQualityProvider({
    id: 'netease',
    name: '网易云',
    match: (key) => isNeKey(key),
    resolve: async (key, quality) => {
      const r = await ne.songUrl(Number(String(key).slice(3)), quality);
      return {
        ok: true,
        source: 'netease',
        sourceName: '网易云',
        codec: r.codec || 'MP3',
        bitrate: r.br || r.bitrate || 0,
        lossless: !!r.lossless,
        level: r.level || quality,
        requested: r.requested || quality,
        downgraded: !!r.downgraded,
        ...trialInfo(r)
      };
    }
  });

  registerQualityProvider({
    id: 'qqapp',
    name: 'QQ 音乐',
    match: (key) => /^qq:[0-9A-Za-z]{8,24}$/.test(String(key || '')),
    resolve: async (key, quality) => {
      const mid = String(key).slice(3);
      const info = await upResolve('qqapp', mid, quality);
      return {
        ok: true,
        source: 'qqapp',
        sourceName: 'QQ 音乐',
        codec: info.codec || (info.lossless ? 'FLAC' : 'MP3'),
        bitrate: info.bitrate || (info.lossless ? 900000 : (info.quality === '320k' ? 320000 : 128000)),
        lossless: !!info.lossless,
        level: info.level || (info.lossless ? 'lossless' : (info.quality === '320k' ? 'exhigh' : 'standard')),
        requested: info.requested || quality,
        downgraded: !!info.downgraded,
        ...trialInfo(info)
      };
    }
  });

  registerQualityProvider({
    id: 'kugou',
    name: '酷狗',
    match: (key) => /^kg:[0-9A-Fa-f]{32}$/.test(String(key || '')),
    resolve: async (key, quality) => {
      const hash = String(key).slice(3).toUpperCase();
      const info = await upResolve('kugou', hash, quality);
      const br = info.bitrate || (info.quality === '320k' ? 320000 : 128000);
      const lvl = br >= 300000 ? 'exhigh' : 'standard';
      return {
        ok: true,
        source: 'kugou',
        sourceName: '酷狗',
        codec: info.codec || 'MP3',
        bitrate: br,
        lossless: !!info.lossless,
        level: lvl,
        requested: quality,
        downgraded: quality === 'lossless' || ((quality === 'exhigh' || quality === 'higher') && lvl === 'standard'),
        ...trialInfo(info)
      };
    }
  });

  function registerUpProtocol() {
    handleAudioProtocol('upaudio', async request => {
      const { provider, id, quality } = parseUpId(request.url);
      if (!/^(kugou|qqapp)$/.test(provider) || !id) {
        return new Response('bad id', { status: 400, headers: { 'x-up-reason': 'UP_BAD_ID' } });
      }
      let info;
      try {
        info = await upResolve(provider, id, quality || undefined);
      } catch (e) {
        return new Response(String((e && e.message) || e), {
          status: 404,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'x-up-reason': (e && e.code) || 'UP_ERROR' }
        });
      }

      const range = request.headers.get('range');
      const targets = info.urls && info.urls.length ? info.urls : [info.url];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('UP_HEAD_TIMEOUT')), UP_HEAD_TIMEOUT);
      let res = null;
      for (const target of targets) {
        try {
          const r0 = await net.fetch(target, {
            headers: { ...(info.headers || {}), ...(range ? { Range: range } : {}) },
            signal: ctrl.signal
          });
          if (r0.status === 401 || r0.status === 403 || r0.status === 404 || r0.status === 410) { try { r0.body?.cancel(); } catch {} continue; }
          res = r0; break;
        } catch (e) { /* 换下一条 */ }
      }
      if (!res) { clearTimeout(timer); return new Response('upstream expired', { status: 502, headers: { 'x-up-reason': 'UP_EXPIRED' } }); }
      clearTimeout(timer);
      console.log('[up]', provider, res.status, String(res.headers.get('content-type') || ''), info.url.slice(0, 70));
      if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
        try { ctrl.abort(); } catch {}
        const prefix = provider + ':' + id + ':';
        for (const ck of upCache.keys()) { if (ck.startsWith(prefix)) upCache.delete(ck); }
        return new Response('upstream ' + res.status, { status: 502, headers: { 'x-up-reason': 'UP_EXPIRED' } });
      }

      const h = new Headers();
      for (const k of PASSTHROUGH_HEADERS) {
        const v = res.headers.get(k);
        if (v) h.set(k, v);
      }
      if (!h.has('accept-ranges')) h.set('accept-ranges', 'bytes');
      h.set('cache-control', 'no-store');
      const ct = String(h.get('content-type') || '').toLowerCase();
      if (!/^audio\//i.test(ct) && !/^video\//i.test(ct)) {
        const isFlac = info.lossless || info.ext === '.flac' || /\.flac(?:$|\?)/i.test(String(info.url || ''));
        h.set('content-type', isFlac ? 'audio/flac' : 'audio/mpeg');
      } else if (ct.startsWith('audio/x-flac')) {
        h.set('content-type', 'audio/flac');
      }
      return new Response(proxyBody(res, ctrl, provider + ':' + id), { status: res.status, headers: h });
    });
  }

  function registerBilProtocol() {
    handleAudioProtocol('bilaudio', async request => {
      const { bvid, cid } = parseBilId(request.url);
      if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) {
        return new Response('bad id', { status: 400, headers: { 'x-bil-reason': 'BIL_BAD_ID' } });
      }

      let info;
      try {
        info = await bil.playUrl(bvid, cid);
      } catch (e) {
        // 需要会员 / 无音轨：回 404 + 原因，渲染层按 mediaErr 走「跳过并提示」
        return new Response(String((e && e.message) || e), {
          status: 404,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'x-bil-reason': (e && e.code) || 'BIL_ERROR' }
        });
      }

      const range = request.headers.get('range');
      let last = 0;

      for (const target of info.urls) {
        const ctrl = new AbortController();
        const headTimer = setTimeout(() => ctrl.abort(new Error('BIL_HEAD_TIMEOUT')), BIL_HEAD_TIMEOUT);
        let res;
        try {
          res = await net.fetch(target, {
            headers: {
              // CDN 校验 Referer 与 UA，缺了直接 403 —— 这是 B 站取流最常见的坑
              Referer: 'https://www.bilibili.com/',
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              Origin: 'https://www.bilibili.com',
              ...(range ? { Range: range } : {})
            },
            signal: ctrl.signal
          });
        } catch (e) {
          clearTimeout(headTimer);
          last = 0;
          continue;                        // 这条链连不上，换下一条
        }
        clearTimeout(headTimer);
        last = res.status;

        if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
          try { ctrl.abort(); } catch {}
          continue;                        // 地址过期 / 权限不足，试下一条
        }
        if (res.status >= 500) {
          try { ctrl.abort(); } catch {}
          continue;
        }

        const h = new Headers();
        for (const k of PASSTHROUGH_HEADERS) {
          const v = res.headers.get(k);
          if (v) h.set(k, v);
        }
        if (!h.has('accept-ranges')) h.set('accept-ranges', 'bytes');
        const ct = String(h.get('content-type') || '');
        if (!/^audio\//i.test(ct) && !/^video\//i.test(ct)) {
          h.set('content-type', info.fallback ? 'video/mp4' : 'audio/mp4');
        }
        return new Response(proxyBody(res, ctrl, 'bil:' + bvid + ':' + cid), { status: res.status, headers: h });
      }

      return new Response('upstream ' + last, {
        status: last ? 502 : 504,
        headers: { 'x-bil-reason': last ? 'BIL_UPSTREAM_FAIL' : 'BIL_UPSTREAM_TIMEOUT' }
      });
    });
  }

  function registerQualityIpc() {
    /* 上游曲目为什么播不了：给渲染层一个「人话」的理由（VIP/版权/超时），
     * 别让 <audio> 只能报「格式不支持」。解析结果在主进程有 90s 缓存，问了不亏。 */
    ipcMain.handle('quality:resolve', async (_e, arg) => {
      const key = String((arg && arg.key) || '').trim();
      const q = setGlobalQuality((arg && arg.quality) || currentQuality);
      const prov = QUALITY_PROVIDERS.find(p => p.match(key));
      if (!prov) return { ok: true, supported: false, requested: q };
      try {
        const res = await prov.resolve(key, q);
        return { ...res, ok: true, supported: true };
      } catch (e) {
        return {
          ok: false,
          supported: true,
          source: prov.id,
          sourceName: prov.name,
          error: { code: String((e && e.code) || 'E_QUALITY'), message: String((e && e.message) || '音质解析失败') }
        };
      }
    });

    ipcMain.handle('up:check', async (_e, key) => {
      const s = String(key || '');
      const m = /^(kg|qq):(.+)$/.exec(s);
      if (!m) return { ok: false, code: 'E_BAD_KEY', message: '未知的上游曲目' };
      const provider = m[1] === 'kg' ? 'kugou' : 'qqapp';
      try {
        await upResolve(provider, m[2]);
        return { ok: true };
      } catch (e) {
        return { ok: false, code: String((e && e.code) || 'E_UPSTREAM'), message: String((e && e.message) || '上游取流失败') };
      }
    });
  }

  function registerMediaUrlIpc() {
    ipcMain.handle('media:url', (_e, file) => {
      const s = String(file || '');
      const qSuffix = '?q=' + encodeURIComponent(currentQuality);
      if (isNeKey(s)) return 'neaudio://s/' + s.slice(3) + qSuffix;
      if (isBilKey(s)) {
        const { bvid, cid } = bilParts(s);
        return 'bilaudio://s/' + bvid + ':' + cid;
      }
      /* 上游音源（酷狗 / QQ 音乐）的曲目在列表里用前缀 id 存：
       * 播放时映射到 upaudio 协议，由主进程解析直链并带 Referer 代理。 */
      if (/^kg:[0-9A-Fa-f]{32}$/.test(s)) return 'upaudio://s/kugou/' + s.slice(3).toUpperCase() + qSuffix;
      if (/^qq:[0-9A-Za-z]{8,24}$/.test(s)) return 'upaudio://s/qqapp/' + s.slice(3) + qSuffix;
      return `media://f/?p=${encodeURIComponent(s)}`;
    });
  }

  return {
    registerMediaProtocol,
    registerNeProtocol,
    registerBilProtocol,
    registerUpProtocol,
    registerQualityIpc,
    registerMediaUrlIpc,
    setGlobalQuality,
    invalidateUpstreamAudio,
    registerQualityProvider,
    upResolve,
    upstreamCookieOf,
    upCache
  };
}

module.exports = { registerPrivilegedSchemes, createProtocols, isNeKey, isBilKey };
