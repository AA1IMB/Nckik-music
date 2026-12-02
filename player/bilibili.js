'use strict';
/* 哔哩哔哩音源层：只做 HTTP 与字段归一化，不碰 DOM、不碰 Electron API。
 *
 * 与 netease.js 同构：对外抛 BilError(code)，由主进程 IPC 包成 { ok:false, error }。
 * 三条链路：
 *   搜索  GET /x/web-interface/wbi/search/type   —— 必须 WBI 签名（裸调 -403）
 *   详情  GET /x/web-interface/view?bvid=        —— 取 cid（playurl 必须要）
 *   取流  GET /x/player/wbi/playurl?fnval=16     —— dash.audio[]，多 CDN 备份地址
 *
 * 为什么不直接给渲染层 CDN 地址：地址约 2 小时过期、绑定 Referer 与 IP，
 * 且主 CDN 有时是 mcdn（P2P 节点，实测在部分网络直接超时）—— 所以统一走
 * bilaudio:// 协议，由主进程换链重试（见 main.js 的 registerBilProtocol）。
 */
const https = require('node:https');
const http = require('node:http');
const crypto = require('node:crypto');
const qrcode = require('qrcode-generator');

const API = 'https://api.bilibili.com';
const PASSPORT = 'https://passport.bilibili.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';

const REQ_TIMEOUT = 12000;
const JSON_MAX = 16 * 1024 * 1024;
const COVER_MAX = 8 * 1024 * 1024;
const COVER_CACHE_MAX = 60;
const COVER_TTL = 10 * 60 * 1000;
const URL_TTL = 100 * 60 * 1000;        // 官方约 2h，留一小时余量
const WBI_TTL = 20 * 60 * 1000;         // 混表 key 官方 20 分钟一换

class BilError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'BilError';
    this.code = code || 'BIL_ERROR';
  }
}

/* WBI 混表：imgKey+subKey 拼成 64 字符后按这张表取前 32 位。
 * 表本身是固定的，会变的是 key —— 所以 key 放缓存、失败时刷新一次即可。 */
const MIXIN_TAB = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];

const state = {
  cookie: '',
  sessdata: '',
  biliJct: '',
  userId: 0,
  nickname: '',
  verified: false,
  expired: false,     // 凭证过期/失效：界面据此引导重新扫码，而不是当成「未登录」或「正常」
  /* 设备指纹：B 站的账号接口会看 buvid3/buvid4。扫码那一段必须和后面取数据
   * 用同一对值，否则 SESSDATA 会被判「不是这台机器登的」（nav 回 -101）。 */
  device: { buvid3: '', buvid4: '' },
  qr: null
};

function request(target, { method = 'GET', headers = {}, timeout = REQ_TIMEOUT, maxBytes = JSON_MAX, body = null } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(target); } catch (e) { return reject(new BilError('地址不合法：' + target, 'BIL_BAD_URL')); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request({
      method,
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      headers: {
        'User-Agent': UA,
        Referer: REFERER,
        Origin: 'https://www.bilibili.com',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
        ...headers
      },
      timeout
    }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new BilError('响应过大', 'BIL_TOO_BIG')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new BilError('请求超时', 'BIL_TIMEOUT')));
    req.on('error', e => reject(e instanceof BilError ? e : new BilError(String((e && e.message) || e), 'BIL_NET')));
    if (body) req.write(body);
    req.end();
  });
}

async function getJSON(target, opts) {
  const r = await request(target, opts);
  if (r.status === 404) throw new BilError('接口不存在（404）', 'BIL_404');
  if (r.status === 412) throw new BilError('被风控拦截（412），请稍后重试', 'BIL_403');
  if (r.status >= 500) throw new BilError('B 站服务异常（' + r.status + '）', 'BIL_5XX');
  let json;
  try { json = JSON.parse(r.body.toString('utf8')); }
  catch (e) { throw new BilError('返回不是 JSON（HTTP ' + r.status + '）', 'BIL_BAD_JSON'); }
  return { json, headers: r.headers, status: r.status };
}

/* ---------------- WBI 签名 ---------------- */
let wbi = { key: '', at: 0 };

const pickName = u => String(u || '').split('/').pop().replace(/\.(png|jpg|jpeg|webp)$/i, '');

async function wbiKey(force) {
  if (!force && wbi.key && Date.now() - wbi.at < WBI_TTL) return wbi.key;
  const { json } = await getJSON(API + '/x/web-interface/nav', {
    headers: state.cookie ? { Cookie: state.cookie } : {}
  });
  const img = (json.data && json.data.wbi_img) || {};
  if (!img.img_url || !img.sub_url) {
    // nav 有时在风控下只回 code=-101 且 data 里没有 wbi_img：这时候重试也没用
    throw new BilError('没能取到 WBI 密钥（code=' + json.code + '）', 'BIL_WBI_KEY');
  }
  const raw = pickName(img.img_url) + pickName(img.sub_url);
  wbi = { key: MIXIN_TAB.slice(0, 32).map(n => raw[n] || '').join(''), at: Date.now() };
  return wbi.key;
}

function signParams(params, key) {
  const clean = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    clean[k] = String(v).replace(/[!'()*]/g, '');
  }
  const qs = Object.keys(clean).sort()
    .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(clean[k]))
    .join('&');
  const wts = Math.floor(Date.now() / 1000);
  const w_rid = crypto.createHash('md5').update(qs + '&wts=' + wts + key).digest('hex');
  return qs + '&wts=' + wts + '&w_rid=' + w_rid;
}

/* 签名请求：-403 表示 key 轮换了（或参数不被接受），刷新一次 key 再试；
 * 仍然 -403 才向上抛，交给界面提示「被风控」。 */
async function signedGet(pathname, params) {
  const call = async force => {
    const key = await wbiKey(force);
    return getJSON(API + pathname + '?' + signParams(params, key), {
      headers: state.cookie ? { Cookie: state.cookie } : {}
    });
  };
  let r = await call(false);
  if (r.json.code === -403) r = await call(true);
  if (r.json.code === -403) throw new BilError('搜索接口要求签名，刷新密钥后仍被拒（-403）', 'BIL_403');
  if (r.json.code === -352) throw new BilError('触发风控（-352），请稍后再试', 'BIL_403');
  return r;
}

/* ---------------- 字段归一化 ---------------- */
const httpsify = s => (typeof s === 'string' && s.startsWith('//') ? 'https:' + s : s || '');

function parseDur(v) {
  if (typeof v === 'number') return v;
  const s = String(v || '');
  const parts = s.split(':').map(Number);
  if (parts.some(n => Number.isNaN(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function stripTags(s) {
  return String(s || '').replace(/<[^>]*>/g, '');
}

/* 搜索结果 → Track。duration 在视频搜索里是 "mm:ss"，view 里是秒。 */
function mapVideo(v, extra = {}) {
  const bvid = String(v.bvid || extra.bvid || '');
  const cid = Number(v.cid || extra.cid || 0) || 0;
  return {
    source: 'bilibili',
    path: 'bil:' + bvid + ':' + cid,
    bilBvid: bvid,
    bilCid: cid,
    title: stripTags(v.title).slice(0, 120) || bvid,
    artist: String(v.author || (v.owner && v.owner.name) || '').slice(0, 80),
    album: '哔哩哔哩',
    duration: parseDur(v.duration || extra.duration),
    coverUrl: httpsify(v.pic || v.cover || extra.pic),
    playCount: Number(v.play) || 0,
    codec: 'aac',
    sampleRate: 0,
    bitDepth: 0,
    bitrate: 0,
    lossless: false
  };
}

/* ---------------- 搜索 ---------------- */
async function searchVideos(kw, { page = 1, order = 'click' } = {}) {
  const q = String(kw || '').trim();
  if (!q) return { items: [], page, total: 0, hasMore: false };
  const { json } = await signedGet('/x/web-interface/wbi/search/type', {
    search_type: 'video', keyword: q, order, page
  });
  if (json.code !== 0) throw new BilError(String(json.message || '搜索失败'), 'BIL_SEARCH');
  const data = json.data || {};
  const items = sortPinned((data.result || [])
    .filter(v => v && v.bvid)
    .map(v => mapVideo(v)));
  return { items, page, total: Number(data.numResults) || items.length, hasMore: items.length > 0 };
}

/* ---------------- 详情（多 P 展开） ---------------- */
async function viewInfo(bvid) {
  const id = String(bvid || '');
  if (!/^BV[0-9A-Za-z]{10}$/.test(id)) throw new BilError('视频号不合法', 'BIL_BAD_ID');
  const { json } = await getJSON(API + '/x/web-interface/view?bvid=' + encodeURIComponent(id));
  if (json.code !== 0 || !json.data) throw new BilError(String(json.message || '取不到视频详情'), 'BIL_VIEW');
  const d = json.data;
  const pages = (d.pages || []).map(p => ({
    cid: Number(p.cid) || 0,
    page: Number(p.page) || 0,
    part: String(p.part || ''),
    duration: Number(p.duration) || 0
  })).filter(p => p.cid);
  return {
    bvid: id,
    title: stripTags(d.title),
    owner: String((d.owner && d.owner.name) || ''),
    pic: httpsify(d.pic),
    duration: Number(d.duration) || 0,
    pages
  };
}

/* ---------------- 置顶 UP ---------------- */

/* 「VV音乐局」发的内容优先展示：只做一次稳定分区（置顶组保持上游顺序，
 * 其余也保持原顺序），不伪造排序权重、不丢结果；同名 UP 也一起置顶。 */
const PIN_UP = 'VV音乐局';

function isPinnedUp(name) {
  /* 只认这一个账号本身：名字里带相同字样的搬运号不跟着置顶，
   * 否则这个位置的排序会被无关账号挤占。 */
  return String(name || '').trim() === PIN_UP;
}

function sortPinned(items) {
  const hot = [];
  const rest = [];
  for (const t of items || []) {
    if (isPinnedUp(t && t.artist)) hot.push(Object.assign({}, t, { pinned: true }));
    else rest.push(t);
  }
  return hot.concat(rest);
}

/* ---------------- 收藏夹 ----------------
 * 两个接口都要带 Cookie：list-all 拿「我创建的收藏夹」，resource/list 分页拿条目。
 * 未登录直接抛 BIL_NOT_LOGIN，由 IPC 层转成「登录引导」而不是报错。
 */
function authHeaders() {
  return state.cookie ? { Cookie: state.cookie } : {};
}

function assertLogin() {
  if (!loggedIn()) throw new BilError('未登录：扫码或导入 Cookie 后才能看收藏夹', 'BIL_NOT_LOGIN');
}

function favError(json, what) {
  const code = Number(json && json.code);
  if (code === -101) {
    state.expired = true;                 // 上游明确说「账号未登录」：凭证真的失效了
    throw new BilError('登录已失效，请重新扫码后再看' + what, 'BIL_NOT_LOGIN');
  }
  if (code === -352 || code === -412) {
    throw new BilError('被 B 站风控拦了（' + code + '），过一会儿再试', 'BIL_403');
  }
  throw new BilError(String((json && json.message) || ('取' + what + '失败')), 'BIL_FAV');
}

async function favFolders() {
  assertLogin();
  /* 扫码拿到的 Cookie 不一定带 DedeUserID（不同入口差别很大），
   * 没带就先用 nav 问一次 —— 顺便把「这个 Cookie 到底还有效吗」一起确认掉。 */
  if (!state.userId || !state.verified) {
    const check = await verify();
    if (!check.ok) {
      state.expired = true;
      throw new BilError('登录态已失效，请重新扫码登录后再看收藏夹', 'BIL_NOT_LOGIN');
    }
  }
  const mid = Number(state.userId) || 0;
  if (!mid) throw new BilError('登录信息里没有 DedeUserID，没法列收藏夹；请重新扫码登录', 'BIL_NO_MID');
  await ensureDeviceCookie();
  const { json } = await getJSON(API + '/x/v3/fav/folder/created/list-all?up_mid=' + mid, {
    headers: authHeaders()
  });
  if (Number(json.code) !== 0) favError(json, '收藏夹列表');
  /* 未登录访问这个接口是 code=0 + data=null；带着失效的 SESSDATA 也是这个形状。
   * 不把 null 当「没有收藏夹」，否则界面会停在空态、用户以为收藏夹丢了。 */
  if (!json.data) {
    state.expired = true;
    throw new BilError('接口没有认可当前登录态（返回空数据），请重新扫码登录', 'BIL_NOT_LOGIN');
  }
  const rows = ((json.data && json.data.list) || []);
  const items = rows.map(f => ({
    source: 'bilibili',
    id: String(f.id),
    name: String(f.title || '').slice(0, 120) || '未命名收藏夹',
    coverUrl: httpsify(f.cover || ''),
    count: Number(f.media_count) || 0,
    sub: (Number(f.media_count) || 0) + ' 个内容'
  }));
  return { items, userId: mid };
}

function mapFavItem(v) {
  const bvid = String((v && v.bvid) || '');
  const t = mapVideo({
    bvid,
    title: v.title,
    author: (v.upper && v.upper.name) || '',
    pic: v.cover,
    duration: Number(v.duration) || 0,
    play: 0
  });
  t.album = '哔哩哔哩收藏夹';
  /* attr 非 0 = 稿件已失效（删除/私有）。保留在列表里但标出来，点播时会被跳过。 */
  if (Number(v.attr) !== 0) t.unavailable = '稿件已失效';
  return t;
}

async function favList(mediaId, { page = 1, size = 20 } = {}) {
  assertLogin();
  const id = String(mediaId || '').trim();
  if (!/^\d+$/.test(id)) throw new BilError('收藏夹标识不合法', 'BIL_BAD_ID');
  const pn = Math.max(1, Number(page) || 1);
  const ps = Math.min(20, Math.max(1, Number(size) || 20));   // 上游上限 20
  const url = API + '/x/v3/fav/resource/list?media_id=' + id + '&pn=' + pn + '&ps=' + ps +
    '&platform=web&keyword=&order=mtime&type=0&tid=0';
  const { json } = await getJSON(url, { headers: authHeaders() });
  if (Number(json.code) !== 0) favError(json, '收藏夹内容');
  if (!json.data) {
    state.expired = true;
    throw new BilError('接口没有认可当前登录态（返回空数据），请重新扫码登录', 'BIL_NOT_LOGIN');
  }
  const d = json.data || {};
  const items = ((d.medias || [])).filter(v => v && v.bvid).map(mapFavItem);
  return {
    items,
    page: pn,
    size: ps,
    title: String((d.info && d.info.title) || ''),
    total: Number((d.info && d.info.media_count) || 0),
    hasMore: !!d.has_more
  };
}

/* ---------------- 取流 ---------------- */
const urlCache = new Map();     // "bvid:cid" -> { info, at }
let urlRevision = 0;

/* mcdn 是 P2P 节点：同一份文件在部分网络会连不上（实测 20 秒超时），
 * 备份地址反而是常规 CDN。这里把 mcdn 排到最后，主进程再按顺序重试。 */
const hostRank = u => {
  try {
    const h = new URL(u).host;
    return /mcdn/i.test(h) ? 1 : 0;
  } catch { return 0; }
};

function sortUrls(urls) {
  return [...new Set(urls.filter(Boolean))].sort((a, b) => hostRank(a) - hostRank(b));
}

async function playUrl(bvid, cid) {
  const key = String(bvid) + ':' + String(cid);
  const hit = urlCache.get(key);
  if (hit && Date.now() - hit.at < URL_TTL) return hit.info;

  const revision = urlRevision;
  const { json } = await signedGet('/x/player/wbi/playurl', {
    bvid, cid, fnval: 16, fnver: 0, fourk: 1
  });
  if (json.code !== 0) throw new BilError(String(json.message || '取不到播放地址'), 'BIL_PLAYURL');
  const d = json.data || {};
  const dash = d.dash || {};
  const audios = (dash.audio || []).slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));

  let info = null;
  if (audios.length) {
    const best = audios[0];
    const urls = sortUrls([best.base_url || best.baseUrl, ...(best.backup_url || best.backupUrl || [])]);
    if (!urls.length) throw new BilError('音轨没有可用地址', 'BIL_NO_AUDIO');
    info = {
      urls,
      br: Math.round((best.bandwidth || 0) / 1000),
      mime: best.mime_type || 'audio/mp4',
      codecs: String(best.codecs || ''),
      trackId: Number(best.id) || 0,
      duration: Number(dash.duration) || 0,
      at: Date.now()
    };
  } else if (Array.isArray(d.durl) && d.durl[0] && d.durl[0].url) {
    /* 极少数稿件没有 DASH（老视频/直播回放）：退回 durl，音质会很差但至少能响 */
    info = {
      urls: sortUrls([d.durl[0].url, ...((d.durl[0].backup_url) || [])]),
      br: 0, mime: 'video/mp4', codecs: '', trackId: 0,
      duration: Number(d.timelength || 0) / 1000, at: Date.now(), fallback: true
    };
  } else {
    throw new BilError('这个视频没有可用的音轨（可能需要登录或大会员）', 'BIL_NO_AUDIO');
  }

  if (revision === urlRevision) urlCache.set(key, { info, at: Date.now() });
  while (urlCache.size > 200) urlCache.delete(urlCache.keys().next().value);
  return info;
}

function invalidateUrl(bvid, cid) {
  urlCache.delete(String(bvid) + ':' + String(cid));
}

/* ---------------- 封面 ---------------- */
const coverCache = new Map();   // url@size -> { dataUrl, at }

async function coverData(rawUrl, size = 300) {
  const src = httpsify(String(rawUrl || ''));
  if (!src) throw new BilError('没有封面地址', 'BIL_NO_COVER');
  const px = [96, 160, 300, 480].find(n => n >= Number(size)) || 480;
  const key = src + '@' + px;
  const hit = coverCache.get(key);
  if (hit && Date.now() - hit.at < COVER_TTL) return hit.dataUrl;

  // B 站图片 CDN 支持 @<宽>w_<高>h 后缀缩放，省流量也省解码时间
  const u = /@\d+w_\d+h/.test(src) ? src : src + '@' + px + 'w_' + px + 'h.jpg';
  const r = await request(u, { maxBytes: COVER_MAX });
  if (r.status === 404) throw new BilError('封面不存在', 'BIL_NO_COVER');
  if (r.status !== 200) throw new BilError('封面下载失败（' + r.status + '）', 'BIL_COVER_HTTP');
  const type = String(r.headers['content-type'] || 'image/jpeg');
  if (!/^image\//.test(type)) throw new BilError('封面不是图片：' + type, 'BIL_COVER_TYPE');
  const dataUrl = 'data:' + type + ';base64,' + r.body.toString('base64');
  coverCache.set(key, { dataUrl, at: Date.now() });
  while (coverCache.size > COVER_CACHE_MAX) coverCache.delete(coverCache.keys().next().value);
  return dataUrl;
}

/* ---------------- 扫码登录 ---------------- */
const QR_TTL = 180 * 1000;
const QR_GUARD = 20 * 1000;

function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(String(text));
  qr.make();
  const n = qr.getModuleCount();
  const margin = 3;
  const total = n + margin * 2;
  let d = '';
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (!qr.isDark(y, x)) { x++; continue; }
      let w = 1;
      while (x + w < n && qr.isDark(y, x + w)) w++;
      d += 'M' + (x + margin) + ' ' + (y + margin) + 'h' + w + 'v1h-' + w + 'z';
      x += w;
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total +
    '" shape-rendering="crispEdges" role="img" aria-label="哔哩哔哩登录二维码">' +
    '<rect width="' + total + '" height="' + total + '" fill="#ffffff"/>' +
    '<path d="' + d + '" fill="#111111"/></svg>';
}

async function qrCreate() {
  /* 先备好设备指纹，并让 generate/poll 都带着它 —— B 站把 SESSDATA 绑在 buvid3 上，
   * 换一对新 buvid3 再取数据会被判 -101（这就是「扫码成功但收藏夹打不开」的真因）。 */
  await ensureDeviceCookie();
  const dev = deviceCookieHeader();
  const { json } = await getJSON(PASSPORT + '/x/passport-login/web/qrcode/generate',
    dev ? { headers: { Cookie: dev } } : {});
  const d = (json && json.data) || {};
  if (json.code !== 0 || !d.url || !d.qrcode_key) {
    throw new BilError('没能取到二维码（code=' + json.code + '）', 'BIL_QR_KEY');
  }
  state.qr = { key: d.qrcode_key, at: Date.now() };
  return { key: d.qrcode_key, url: d.url, ttl: QR_TTL };
}

function cookieFromSetCookie(list) {
  const arr = Array.isArray(list) ? list : (list ? [list] : []);
  const keep = new Map();
  for (const line of arr) {
    const first = String(line).split(';')[0].trim();
    const i = first.indexOf('=');
    if (i <= 0) continue;
    const k = first.slice(0, i).trim();
    const v = first.slice(i + 1).trim();
    if (!k) continue;
    keep.set(k, v);                // 同名后者覆盖前者，避免拼出半截旧值
  }
  return [...keep.entries()].map(([k, v]) => k + '=' + v).join('; ');
}

async function qrPoll() {
  const q = state.qr;
  if (!q || !q.key) throw new BilError('二维码已失效，请重新获取', 'BIL_QR_GONE');
  if (Date.now() - q.at > QR_TTL + QR_GUARD) {
    state.qr = null;
    throw new BilError('二维码已过期，请重新获取', 'BIL_QR_EXPIRED');
  }
  const dev = deviceCookieHeader();
  const { json, headers } = await getJSON(
    PASSPORT + '/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(q.key),
    dev ? { headers: { Cookie: dev } } : {}
  );
  const d = (json && json.data) || {};
  const code = Number(d.code);
  const out = { code, message: String(d.message || '') };

  if (code === 0) {
    state.qr = null;
    const cookie = cookieFromSetCookie(headers['set-cookie']);
    if (!/(^|;\s*)SESSDATA=/.test(cookie)) {
      throw new BilError('登录成功但没拿到 SESSDATA，请重新扫码', 'BIL_QR_NO_COOKIE');
    }
    /* 把同一对 buvid 拼进会话串：以后取数据必须用这一对，否则又会被判异地 */
    const withDev = deviceCookieHeader();
    const merged = withDev ? (/\bbuvid3=/.test(cookie) ? cookie : withDev + '; ' + cookie) : cookie;
    applyAuth(merged);
    out.cookie = merged;
  } else if (code === 86101) out.state = 'waiting';
  else if (code === 86090) out.state = 'scanned';
  else if (code === 86038) out.state = 'expired';
  return out;
}

/* ---------------- 凭证 ---------------- */
/* cookie 名是大小写敏感的：B 站只认 `SESSDATA` / `DedeUserID`，把名字小写发过去
 * 会被当成「没有登录态」（nav 回 -101）。parseCookie 为了好取值统一存小写，所以
 * 拼回请求头时要用这里保留原写法的版本。 */
function parseCookiePairs(raw) {
  const keep = new Map();          // 小写名 → [原名, 值]，同名后者覆盖
  String(raw || '')
    .replace(/^cookie:\s*/i, '')
    .split(/[;\n\r]+/)
    .forEach(part => {
      const s2 = part.trim();
      if (!s2) return;
      const i = s2.indexOf('=');
      if (i <= 0) return;
      const name = s2.slice(0, i).trim();
      if (!name) return;
      keep.set(name.toLowerCase(), [name, s2.slice(i + 1).trim()]);
    });
  return [...keep.values()];
}

function parseCookie(raw) {
  const out = {};
  String(raw || '')
    .replace(/^cookie:\s*/i, '')
    .split(/[;\n\r]+/)
    .forEach(part => {
      const s = part.trim();
      if (!s) return;
      const i = s.indexOf('=');
      if (i <= 0) return;
      out[s.slice(0, i).trim().toLowerCase()] = s.slice(i + 1).trim();
    });
  return out;
}

function applyAuth(rawCookie) {
  const c = parseCookie(rawCookie);
  /* 用保留原名大小写的键值拼请求头（小写名的 cookie 头等于没发，见 parseCookiePairs 注释） */
  state.cookie = parseCookiePairs(rawCookie).map(([k, v]) => k + '=' + v).join('; ');
  state.sessdata = c.sessdata || '';
  state.biliJct = c.bili_jct || '';
  state.userId = Number(c.dedeuserid || 0) || 0;
  state.nickname = '';
  state.verified = false;
  state.expired = false;
  urlRevision++;
  urlCache.clear();          // 身份变了，缓存的地址可能对应不同权限，别复用
  return loggedIn();
}

function loggedIn() { return !!state.sessdata; }

/* 诊断/探针用：当前会写进请求头的 Cookie 字符串（含大小写） */
function cookieHeader() { return state.cookie; }

/* SESSDATA 的「形状」诊断：只看长度、分隔符个数与字符类别，不暴露值本身。
 * B 站的值是 `xxx%2C<时间戳>%2C<校验>` 三段；逗号数与长度不对就说明取回来时被
 * 解码/拼接坏了，这跟「登录态过期」是两回事，日志里必须能分开。 */
function sessdataShape() {
  const v = String(state.sessdata || '');
  if (!v) return { len: 0 };
  const pct2c = (v.match(/%2C/gi) || []).length;
  return {
    len: v.length,
    pct2c,
    realComma: (v.match(/,/g) || []).length,
    pctAny: (v.match(/%/g) || []).length,
    head4: v.slice(0, 4),
    hasUpper: /[A-Z]/.test(v),
    hasDash: /[-_]/.test(v)
  };
}

function authInfo() {
  return {
    provider: 'bilibili',
    loggedIn: loggedIn(),
    userId: state.userId,
    nickname: state.nickname,
    sessdataMasked: state.sessdata ? state.sessdata.slice(0, 4) + '…(' + state.sessdata.length + ')' : '',
    verified: state.verified,
    expired: state.expired
  };
}

/* 设备指纹：网页登录会带 buvid3/buvid4，我们只存了登录 Cookie。
 * 缺这两个时有接口会把我们当匿名（返回 data:null）或直接风控，所以在第一次
 * 需要鉴权的请求前向 /x/frontend/finger/spi 要一对，补进 Cookie 里缓存住。 */
let deviceCookieAt = 0;
async function ensureDeviceCookie() {
  const m = /\bbuvid3=([^;]*)/.exec(state.cookie);
  if (m && m[1]) { state.device.buvid3 = m[1]; return state.device; }
  if (!state.device.buvid3 && Date.now() - deviceCookieAt < 10 * 60 * 1000) return state.device;  // 刚试过，别连着打
  deviceCookieAt = Date.now();
  try {
    const { json } = await getJSON(API + '/x/frontend/finger/spi');
    const d = (json && json.data) || {};
    if (!d.b_3) return state.device;
    state.device = { buvid3: d.b_3, buvid4: d.b_4 || '' };
    state.cookie = state.cookie + '; buvid3=' + d.b_3 + (d.b_4 ? '; buvid4=' + d.b_4 : '');
  } catch { /* 拿不到就照旧，不影响主流 */ }
  return state.device;
}

/* 只带设备指纹的 Cookie 头：扫码那两步要它，才不会让会话绑到一个「无设备」上 */
function deviceCookieHeader() {
  const d = state.device || {};
  const parts = [];
  if (d.buvid3) parts.push('buvid3=' + d.buvid3);
  if (d.buvid4) parts.push('buvid4=' + d.buvid4);
  return parts.join('; ');
}

/* 校验：nav 带 Cookie 请求，code=0 且 isLogin=true 才算真的登录上了。
 * 只判断「有没有 SESSDATA」是不够的 —— 过期的 SESSDATA 也能拼出字符串。 */
async function verify() {
  if (!loggedIn()) { state.verified = false; return { loggedIn: false, ok: false, reason: 'no-auth' }; }
  await ensureDeviceCookie();
  try {
    const { json } = await getJSON(API + '/x/web-interface/nav', { headers: { Cookie: state.cookie } });
    const d = (json && json.data) || {};
    state.verified = json.code === 0 && !!d.isLogin;
    if (Number(json.code) === -101 || (json.code === 0 && !d.isLogin)) state.expired = true;
    state.nickname = String(d.uname || '');
    state.userId = Number(d.mid || state.userId) || state.userId;
    return {
      loggedIn: state.verified, ok: state.verified, nickname: state.nickname,
      userId: state.userId, vip: Number((d.vipStatus || 0)) > 0,
      /* 诊断用：nav 的原话与「有没有带设备指纹」，出问题时一眼看出卡在哪 */
      navCode: Number(json.code), isLogin: !!d.isLogin, hasBuvid3: !!state.device.buvid3
    };
  } catch (e) {
    state.verified = false;
    return { loggedIn: false, ok: false, reason: (e && e.code) || 'BIL_NET', message: String((e && e.message) || e) };
  }
}

function status() {
  return {
    ...authInfo(),
    note: state.expired
      ? '登录已失效：收藏夹需要重新扫码'
      : (loggedIn()
        ? (state.verified ? '已登录：会员稿件可尝试高音质' : '已登录：尚未验证，播放时以实际取流为准')
        : '未登录：只能播放公开稿件，收藏夹不可用')
  };
}

function logout() {
  applyAuth('');
  return status();
}

module.exports = {
  sessdataShape,
  BilError, request, getJSON,
  searchVideos, viewInfo, playUrl, invalidateUrl, coverData,
  sortPinned, isPinnedUp, favFolders, favList, mapFavItem,
  qrCreate, qrPoll, qrSvg,
  applyAuth, authInfo, status, verify, logout, loggedIn, parseCookiePairs, cookieHeader,
  mapVideo, parseCookie, httpsify
};
