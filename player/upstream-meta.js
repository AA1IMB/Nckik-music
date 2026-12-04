'use strict';
/* ---------------- 上游曲目的封面与歌词 ----------------
 * 曲目本身只有 id（kg:<hash> / qq:<songmid>），封面和歌词要单独问上游：
 *   - 酷狗：playInfo 里带 album_img（128/240 尺寸占位符），歌词用 krc.php?cmd=100&hash=
 *   - QQ ：musicu 的 music.musichallSong.PlayLyricInfo / GetPlayLyricInfo
 * 只读、不签名；拿不到就回空，播放不受影响。
 */

const KG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const QQ_UA = 'QQMusic 14090008(android 12)';
const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

const { createDefaultDeps } = require('./sources/contract');
const defaultDeps = createDefaultDeps();
let caches = new WeakMap();
const TTL = 10 * 60 * 1000;
const MAX_ENTRIES = 120;
let cacheRevision = 0;

function clearCache() {
  cacheRevision++;
  caches = new WeakMap();
}

function cacheFor(deps) {
  let state = caches.get(deps);
  if (!state) {
    state = { revision: cacheRevision, entries: new Map() };
    caches.set(deps, state);
  }
  return state;
}

function get(key, { entries }, now) {
  const hit = entries.get(key);
  if (hit && now() - hit.at < TTL) return hit.value;
  return null;
}
function put(key, value, { entries: cache, revision }, clock) {
  if (revision !== cacheRevision) return value;
  const now = clock();
  // 按写入时间排列，写新曲目时顺手释放过期的封面与歌词。
  for (const [oldKey, entry] of cache) {
    if (now - entry.at < TTL) break;
    cache.delete(oldKey);
  }
  cache.delete(key);
  cache.set(key, { at: now, value });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return value;
}

/* ---- 歌词解析：LRC -> [{t, text}]，与渲染层既有格式保持一致 ---- */
function parseLrc(text) {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const t = Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number('0.' + m[3]) : 0);
    const body = (m[4] || '').trim();
    if (!body) continue;
    out.push({ t: Math.round(t * 100) / 100, text: body });
  }
  return out.sort((a, b) => a.t - b.t);
}

/* ---------------- 酷狗 ---------------- */

/* 封面统一转成 data URL：
 * 酷狗给的是 http:// 地址，渲染层 CSP 只放行 https/data，直接塞会被拦掉
 * （现象就是「有封面对象但画面空白」）。顺手也绕开防盗链。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
async function coverDataUrl(url, referer, overrides = defaultDeps) {
  const { fetch } = { ...defaultDeps, ...overrides };
  if (!url) return '';
  if (/^data:/i.test(url)) return url;
  const abs = String(url).replace(/^http:\/\//i, 'https://');
  try {
    const r = await fetch(abs, { headers: { 'User-Agent': UA, Referer: referer || 'https://www.kugou.com/' } });
    if (!r.ok) return abs;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 3 * 1024 * 1024) return abs;
    const mime = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
    return 'data:' + mime + ';base64,' + buf.toString('base64');
  } catch {
    return abs;
  }
}

async function kgMeta(hash, durationSec, overrides = defaultDeps) {
  const { fetch, now } = { ...defaultDeps, ...overrides };
  const h = String(hash || '').toUpperCase();
  if (!/^[0-9A-F]{32}$/.test(h)) return { cover: '', lyric: [] };
  const key = 'kg:' + h;
  const state = cacheFor(overrides);
  const hit = get(key, state, now);
  if (hit) return hit;

  let cover = '';
  let durSec = Number(durationSec || 0) || 0;
  try {
    const r = await fetch(`https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${h}`, {
      headers: { 'User-Agent': KG_UA, Referer: 'https://www.kugou.com/' }
    });
    const j = await r.json();
    cover = String(j.album_img || j.imgUrl || '').replace('{size}', '400');
    if (!durSec) durSec = Number(j.timeLength || j.timeLengthMs / 1000 || 0) || 0;
    if (!cover && j.albumid) cover = `https://imge.kugou.com/stdmusic/400/${j.albumid}.jpg`;
  } catch { /* 封面拿不到就算了 */ }

  let lyric = [];
  try {
    /* timelength 必填：不带时长时接口返回空字符串，这是酷狗歌词「拿不到」的主因 */
    const ms = Math.max(0, Math.round(durSec * 1000));
    const r = await fetch(`https://m.kugou.com/app/i/krc.php?cmd=100&hash=${h}&timelength=${ms}`, {
      headers: { 'User-Agent': KG_UA, Referer: 'https://www.kugou.com/' }
    });
    const text = await r.text();
    lyric = parseLrc(text);
  } catch { /* 歌词同理 */ }

  return put(key, { cover, lyric }, state, now);
}

/* ---------------- QQ 音乐 ---------------- */
/* QQ 音乐的「歌词翻译」补强接口：music.musichallSong.PlayLyricInfo / GetPlayLyricInfo。
 * 参数照 folia 的 playLyricTranslation：crypt:0（要可读文本）、trans:1、ct:19、cv:2111；
 * comm 用匿名精简版（tmeAppID=qqmusiclight），不需要登录。失败一律回空串。 */
const LRC_TIME_TAG = /\[\d{1,3}:\d{2}/;
async function qqTrans(songmid, { fetch }) {
  try {
    const body = {
      comm: { ct: 11, cv: '1003006', v: '1003006', tmeAppID: 'qqmusiclight', nettype: 'NETWORK_WIFI', udid: '0', uid: '0' },
      req_0: {
        module: 'music.musichallSong.PlayLyricInfo', method: 'GetPlayLyricInfo',
        param: {
          songMID: songmid, songName: '', singerName: '', albumName: '', interval: 0,
          crypt: 0, ct: 19, cv: 2111, lrc_t: 0, qrc: 0, qrc_t: 0, roma: 0, roma_t: 0,
          trans: 1, trans_t: 0, type: 0
        }
      }
    };
    const r = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'okhttp/3.14.9', Cookie: 'tmeLoginType=-1' },
      body: JSON.stringify(body)
    });
    if (!r.ok) return '';
    const j = await r.json();
    const d = (j && j.req_0 && j.req_0.data) || {};
    const raw = String(d.trans || '');
    if (!raw) return '';
    const text = Buffer.from(raw, 'base64').toString('utf8');
    return LRC_TIME_TAG.test(text) ? raw : '';
  } catch { return ''; }
}

/* 旧播放列表条目可能没有专辑 mid，按歌曲 mid 反查。 */
async function qqAlbumMid(mid, { fetch, now }) {
  try {
    const u = 'https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=' + encodeURIComponent(mid)
      + '&format=json&platform=yqq&outCharset=utf-8&pcachetime=' + now();
    const r = await fetch(u, {
      headers: { 'User-Agent': QQ_UA, Referer: 'https://y.qq.com/portal/player.html' }
    });
    const j = await r.json();
    return String(j?.data?.[0]?.album?.mid || '');
  } catch { return ''; }
}

/* 旧版歌词接口返回 base64 编码的 UTF-8 歌词。 */
async function qqLyrics(mid, deps) {
  const { fetch, now } = deps;
  let lyric = [];
  let trans = [];
  try {
    const u = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' + encodeURIComponent(mid)
      + '&format=json&outCharset=utf-8&nobase64=0&g_tk=5381&pcachetime=' + now();
    const r = await fetch(u, {
      headers: {
        'User-Agent': QQ_UA,
        Referer: 'https://y.qq.com/portal/player.html',
        Accept: '*/*'
      }
    });
    let text = await r.text();
    /* 有些出口会回 JSONP（MusicJsonCallback({...})），先剥壳 */
    const m2 = /^[^(]*\((.*)\)\s*;?\s*$/s.exec(text);
    if (m2) text = m2[1];
    const j = JSON.parse(text);
    const raw = String(j.lyric || '');
    if (raw) lyric = parseLrc(Buffer.from(raw, 'base64').toString('utf8'));
    /* 旧接口的 trans 常常是空的（实测十几首外文歌全空），所以再做一次补强：
     * GetPlayLyricInfo 带 crypt:0/trans:1 会回可读的 base64 LRC 翻译，
     * 用匿名精简版身份即可，不需要会话。 */
    let rawTr = String(j.trans || '');
    if (!rawTr) rawTr = await qqTrans(mid, deps);
    if (rawTr) trans = parseLrc(Buffer.from(rawTr, 'base64').toString('utf8'));
  } catch { /* 歌词拿不到就留空，界面会明确写「没有提供歌词」 */ }

  return { lyric, trans };
}

async function qqMeta(mid, cred, albumMid, overrides = defaultDeps) {
  const deps = { ...defaultDeps, ...overrides };
  const m = String(mid || '').trim();
  if (!/^[0-9A-Za-z]{8,24}$/.test(m)) return { cover: '', lyric: [], trans: [] };
  const key = 'qq:' + m + (albumMid ? '|' + albumMid : '');
  const state = cacheFor(overrides);
  const hit = get(key, state, deps.now);
  if (hit) return hit;

  const [am, { lyric, trans }] = await Promise.all([String(albumMid || '') || qqAlbumMid(m, deps), qqLyrics(m, deps)]);
  const cover = am ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + am + '.jpg' : '';
  return put(key, { cover, lyric, trans }, state, deps.now);
}

function decodeURIComponentSafe(s) {
  /* QQ 的歌词是 URL 编码的（%5B00%3A12...），个别内容可能带裸 % ，解不开就原样用 */
  try { return decodeURIComponent(s); } catch { return s; }
}

module.exports = {
  coverDataUrl, kgMeta, qqMeta, parseLrc, clearCache };
