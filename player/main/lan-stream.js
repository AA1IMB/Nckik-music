'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { setTimeout: delay } = require('node:timers/promises');
const qrcode = require('qrcode-generator');
const { isLanAddress, listLanInterfaces } = require('./lan-transfer');

const LOOPBACK = '127.0.0.1';
const MAX_ERRORS = 20;
const ONLINE = /^(?:ne|bil|qq|kg):[\w:-]+$/;
const LAN_ID = /^lan:[a-f0-9]{24}$/;
const MIME = new Map(Object.entries({
  flac: 'audio/flac', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4',
  alac: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus', aac: 'audio/aac'
}));

function tokenMatches(value, expected) {
  if (typeof value !== 'string' || value.length !== expected.length) return false;
  const candidate = Buffer.from(value);
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function respond(res, status, body, headers) {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(data);
}

function reject(res, status, error) {
  respond(res, status, { ok: false, error });
}

// 只输出白名单字段，避免标题回退到绝对路径或歌词带有本地文件引用。
function text(value) {
  return typeof value === 'string' && !/(?:[a-z]:\/|\\|file:|(?:^|[\s("'=:])\/[^\s/]|\/\/[^/])/i.test(value) ? value : '';
}

const seconds = value => Number.isFinite(value) && value >= 0;
const index = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const trackId = file => 'lan:' + crypto.createHash('sha256').update(file).digest('hex').slice(0, 24);

function extension(track, file) {
  const ext = path.extname(file || track.audioFile || track.path).slice(1) || track.ext || '';
  return /^[.]?[a-z0-9]{1,10}$/i.test(ext) ? ext.toLowerCase().replace(/^\./, '') : '';
}

function metadata(track) {
  return {
    title: text(track.title), artist: text(track.artist), album: text(track.album),
    duration: seconds(track.duration) ? track.duration : 0
  };
}

function libraryItem(id, track) {
  const ext = extension(track);
  return {
    id, ...metadata(track), mimeType: MIME.get(ext) || 'application/octet-stream', ext,
    startSec: seconds(track.startSec) ? track.startSec : 0, endSec: seconds(track.endSec) ? track.endSec : null,
    hasCover: Boolean(track.hasCover ?? track.cover), hasLyrics: Boolean(track.hasLyrics ?? (track.lrc || track.lyrics))
  };
}

function canSave(track) {
  return !track.cueFile && !track.audioFile && !track.startSec && track.endSec == null
    && path.isAbsolute(track.path) && MIME.has(extension(track));
}

// 同名专辑优先按专辑艺人和年份区分，缺少艺人标签时限于同一目录。目录不离开电脑。
function albumKey(track) {
  const name = text(track.album).trim().toLowerCase();
  if (!name) return null;
  const artist = text(track.albumArtist).trim().toLowerCase();
  return trackId(JSON.stringify([name, artist || path.dirname(track.path).toLowerCase(), track.year || '']));
}

function offlineItem(id, track) {
  return { ...libraryItem(id, track), canSave: true, offlineAlbum: albumKey(track),
    albumArtist: text(track.albumArtist), year: /^\d{4}$/.test(track.year) ? String(track.year) : '',
    discNumber: index(track.discNumber) ? track.discNumber : 0,
    sampleRate: index(track.sampleRate) ? track.sampleRate : 0,
    bitDepth: index(track.bitDepth || track.bitsPerSample) ? track.bitDepth || track.bitsPerSample : 0,
    trackNumber: index(track.trackNumber) ? track.trackNumber : 0 };
}

function albumTracks(tracks, key) {
  return [...tracks].filter(([, track]) => canSave(track) && albumKey(track) === key)
    .sort(([, a], [, b]) => (a.discNumber || 1) - (b.discNumber || 1)
      || (a.trackNumber || Infinity) - (b.trackNumber || Infinity)
      || a.path.localeCompare(b.path, 'zh-CN', { numeric: true }));
}

function albumPage(tracks, key) {
  const items = albumTracks(tracks, key).map(([id, track], i) => ({ ...offlineItem(id, track), trackNumber: i + 1 }));
  return { ok: true, items, total: items.length, offset: 0, limit: items.length };
}

// 歌单只接受已共享曲库中的本地整曲。路径、内部歌单标识和其他来源的曲目不出电脑。
function sharedPlaylists(lists, tracks, selected) {
  const ids = new Map();
  for (const [id, track] of tracks) if (canSave(track)) ids.set(track.path, id);
  const playlists = [];
  for (const list of lists.slice(0, 100)) {
    const name = text(list?.name).trim().slice(0, 60);
    if (!name || !list.id || !Array.isArray(list.tracks)) continue;
    const id = trackId('playlist:' + list.id).slice(4);
    if (selected && id !== selected) continue;
    const keys = [...new Set(list.tracks.map(key => ids.get(key)).filter(Boolean))].slice(0, 2000);
    if (!keys.length) continue;
    if (selected) {
      const items = keys.map(key => offlineItem(key, tracks.get(key)));
      return { ok: true, name, items, total: items.length, offset: 0, limit: items.length };
    }
    playlists.push({ id, name, count: keys.length });
  }
  return selected ? null : { ok: true, playlists };
}

const limits = [0, 1, 2, 4, 8, 16];
function transferLimit(session) {
  const limit = session.details.rateMiB;
  return session.streams ? Math.min(limit || 4, 4) : limit;
}

// 只对保存请求节流。按实际发出的块计算等待时间，背压恢复后不补发突发流量。
async function* paced(source, session, signal) {
  let next = 0;
  for await (const chunk of source) {
    const limit = transferLimit(session);
    const wait = next - performance.now();
    if (limit && wait > 0) await delay(wait, undefined, { signal });
    signal.throwIfAborted();
    next = limit ? Math.max(next, performance.now()) + chunk.length * 1000 / (limit * 1048576) : 0;
    session.transfer.done += chunk.length;
    yield chunk;
  }
}

const version = s => crypto.createHash('sha256').update([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':')).digest('hex');
const unavailable = res => respond(res, 503, {
  ok: false, code: 'DIR_UNAVAILABLE', error: '电脑目录或文件暂不可用，暂时无法核对'
});

const fileChanged = new Error('文件正在修改');

async function albumDigest(cache, track, allowed) {
  const file = await fs.promises.open(track.path, 'r');
  try {
    if (!allowed()) return;
    const stat = await file.stat();
    if (!allowed()) return;
    if (!stat.isFile() || stat.size <= 0) throw Error('文件不可用');
    const etag = '"' + version(stat) + '"';
    const cached = cache.get(track.path);
    if (cached?.etag === etag) return cached;
    const hash = crypto.createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      if (!allowed()) return;
      hash.update(chunk);
    }
    const after = await file.stat();
    if (!allowed()) return;
    if (version(after) !== version(stat)) throw fileChanged;
    const digest = { etag, size: stat.size, sha256: hash.digest('hex') };
    cache.delete(track.path);
    if (cache.size >= 2000) cache.delete(cache.keys().next().value);
    cache.set(track.path, digest);
    return digest;
  } finally {
    await file.close();
  }
}

// 会话内一次核对一张专辑，四路读取。任一路失败都不返回部分清单。
async function offlineAlbum(session, res, tracks, key, authorized) {
  const rows = albumTracks(tracks, key);
  if (!rows.length) return respond(res, 404, {
    ok: false, code: 'ALBUM_NOT_FOUND', error: '未在电脑授权曲库中找到对应专辑，暂时无法核对'
  });
  if (session.checkingAlbum) return reject(res, 429, '正在核对其他专辑，请稍后重试');
  session.checkingAlbum = true;
  const items = new Array(rows.length);
  let next = 0, failure;
  const allowed = () => !failure && authorized();
  async function worker() {
    try {
      while (next < rows.length && allowed()) {
        const i = next++;
        const [id, track] = rows[i];
        const digest = await albumDigest(session.albumDigestCache, track, allowed);
        if (!allowed() || !digest) return;
        items[i] = { ...offlineItem(id, track), ...digest };
      }
    } catch (err) {
      failure ??= err;
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
    if (!authorized()) return;
    if (failure === fileChanged) return respond(res, 409, {
      ok: false, code: 'FILE_CHANGED', error: '电脑文件正在修改，请稍后重试'
    });
    if (failure) return unavailable(res);
    const { album, albumArtist, year } = items[0];
    const revision = crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex');
    respond(res, 200, { ok: true, album: { albumKey: key, album, albumArtist, year, total: items.length, revision }, items });
  } finally {
    session.checkingAlbum = false;
  }
}

async function offlineFile(session, req, res, track, valid, manifest) {
  if (!session.details.allowOffline || !canSave(track)) return reject(res, 403, '未允许保存这首歌');
  if (session.saving) return reject(res, 429, '正在传输其他歌曲，请稍后重试');
  session.saving = req.socket;
  let file;
  try {
    file = await fs.promises.open(track.path, 'r');
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size) return reject(res, 404, '文件不可用');
    const tag = '"' + version(stat) + '"';
    if (!valid()) return;
    session.transfer = {
      device: session.authorized.get(req.socket)?.name || '临时连接', title: text(track.title) || '未命名歌曲',
      phase: manifest ? 'verify' : 'send', size: stat.size, done: 0
    };
    if (manifest) {
      const hash = crypto.createHash('sha256');
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        if (!valid()) return;
        hash.update(chunk);
        session.transfer.done += chunk.length;
      }
      if (version(await file.stat()) !== version(stat)) return reject(res, 409, '文件已更改，请重试');
      if (valid()) respond(res, 200, { ok: true, size: stat.size, etag: tag, sha256: hash.digest('hex'), ext: extension(track) });
      return;
    }
    if (req.headers['if-match'] !== tag) return reject(res, 412, '文件已更改，请重新获取');
    const ranges = parseRanges(req.headers.range, stat.size);
    if (ranges.length !== 1) return reject(res, 416, '无效的下载范围');
    const [{ start, end }] = ranges;
    session.transfer.done = start;
    res.writeHead(206, { ETag: tag, 'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1, 'Content-Type': MIME.get(extension(track)) });
    await pipeline(file.createReadStream({ start, end, highWaterMark: 65536 }),
      (source, { signal }) => paced(source, session, signal), res);
  } finally {
    session.transfer = null;
    session.saving = null;
    await file?.close();
  }
}

function libraryPage(tracks, params, offline) {
  const q = (params.get('q') || '').trim().toLowerCase();
  const start = Math.trunc(Number(params.get('offset')));
  const count = Math.trunc(Number(params.get('limit') ?? 200));
  const offset = index(start) ? start : 0;
  const limit = Number.isFinite(count) ? Math.max(1, Math.min(500, count)) : 200;
  const items = [];
  let total = 0;
  for (const [id, track] of tracks) {
    if (q && ![track.title, track.artist, track.album].some(field => text(field).toLowerCase().includes(q))) continue;
    if (total++ >= offset && items.length < limit) items.push(offline && canSave(track) ? offlineItem(id, track) : libraryItem(id, track));
  }
  return { ok: true, total, offset, limit, items };
}

function publicTrack(item, tracks) {
  const ref = typeof item === 'string' ? item : item?.path ?? item?.id ?? item?.trackId;
  if (typeof ref !== 'string') return null;
  const online = ONLINE.test(ref);
  const id = online || LAN_ID.test(ref) ? ref : trackId(ref);
  if (!online && !tracks.has(id)) return null;
  if (typeof item === 'string') return id;
  const key = item.path != null ? 'path' : item.id != null ? 'id' : 'trackId';
  if (!online) return { ...libraryItem(id, tracks.get(id)), [key]: id };
  const result = { [key]: id };
  for (const [name, value] of Object.entries({ ...metadata(item), source: text(item.source) })) {
    if (Object.hasOwn(item, name)) result[name] = value;
  }
  for (const name of ['startSec', 'endSec']) {
    if (item[name] === null || seconds(item[name])) result[name] = item[name];
  }
  if (item.coverUrl === null) result.coverUrl = null;
  if (typeof item.coverUrl === 'string' && /^https?:\/\/[^/]/i.test(item.coverUrl)
      && !/[a-z]:[\\/]|\\|file:/i.test(item.coverUrl.slice(item.coverUrl.indexOf('//') + 2))) {
    result.coverUrl = item.coverUrl;
  }
  return result;
}

function playerState(state, tracks) {
  const { playing, positionSec, durationSec, volume, muted, playMode, exclusive, bitPerfect, audioPath,
    track, queueIndex, queueLength } = state;
  return {
    playing: !!playing, positionSec: seconds(positionSec) ? positionSec : 0,
    durationSec: seconds(durationSec) ? durationSec : 0, volume: seconds(volume) ? Math.min(1, volume) : 0,
    muted: !!muted, playMode: index(playMode) ? playMode : text(playMode), exclusive: !!exclusive,
    bitPerfect: !!bitPerfect, audioPath: text(audioPath), track: publicTrack(track, tracks),
    queueIndex: index(queueIndex) ? queueIndex : -1, queueLength: index(queueLength) ? queueLength : 0
  };
}

function commandPayload(body, tracks) {
  if (!record(body)) return null;
  const { command, positionSec, value, index: i, trackId: id } = body;
  const fields = Object.keys(body).length;
  if (fields === 1 && ['toggle', 'play', 'pause', 'next', 'prev', 'mute'].includes(command)) return { command };
  if (fields !== 2) return null;
  if (command === 'seek' && seconds(positionSec)) return { command, positionSec };
  if (command === 'volume' && seconds(value) && value <= 1) return { command, value };
  if (command === 'playIndex' && index(i)) return { command, index: i };
  if ((command === 'playTrackId' || command === 'insertNext') && tracks.has(id)) {
    return { command, trackId: tracks.get(id).path };
  }
  return null;
}

function localTrack(item, tracks) {
  const ref = typeof item === 'string' ? item : item?.path ?? item?.id ?? item?.trackId;
  if (typeof ref !== 'string') return null;
  const track = tracks.get(ref);
  if (!track && !ONLINE.test(ref)) return null;
  if (typeof item === 'string') return track ? track.path : ref;
  if (['path', 'id', 'trackId'].some(key => Object.hasOwn(item, key) && item[key] !== ref)) return null;
  if (!track) return publicTrack(item, tracks);
  return { path: track.path, ...metadata(track) };
}

function handoffPayload(body, tracks, receive) {
  if (!record(body)) return null;
  const { schema, version, exportedAt, playing, positionSec, currentIndex, items } = body;
  if ((receive && schema !== 'nckik-handoff') || (version !== undefined && version !== 1)
      || !Array.isArray(items) || items.length > 500 || !index(currentIndex) || currentIndex >= items.length
      || !seconds(positionSec) || (playing !== undefined && typeof playing !== 'boolean')) return null;
  const queue = items.map(item => receive ? localTrack(item, tracks) : publicTrack(item, tracks));
  if (queue.includes(null)) return null;
  return {
    schema: 'nckik-handoff', version: 1, exportedAt: index(exportedAt) ? exportedAt : text(exportedAt) || Date.now(),
    playing: !!playing, positionSec, currentIndex, items: queue
  };
}

// 只有用户主动预览接力时才检查队列。限制文件并发，避免大歌单阻塞正在播放的音频。
async function missingFiles(ids, tracks) {
  const missing = new Set(), unique = [...new Set(ids)];
  let i = 0;
  async function checkNext() {
    while (i < unique.length) {
      const id = unique[i++], track = tracks.get(id);
      if (!track || !await fs.promises.stat(track.audioFile || track.path).then(s => s.isFile(), () => false)) {
        missing.add(id);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, unique.length) }, checkNext));
  return missing;
}

async function handoffPreview(snapshot, tracks) {
  const { items, currentIndex, offset, total, revision, positionSec, playing } = snapshot;
  if (!Array.isArray(items) || !index(total) || !index(offset) || offset + items.length > total ||
      items.length !== Math.min(total, 500) || !revision || !index(currentIndex) || currentIndex >= items.length) return null;
  const rows = items.map(item => publicTrack(item, tracks));
  const missing = await missingFiles(rows.map(row => row?.id).filter(id => LAN_ID.test(id)), tracks);
  const skipped = [], queue = [];
  let selected = -1;
  for (const [i, row] of rows.entries()) {
    if (!row || missing.has(row.id)) {
      skipped.push({ index: offset + i, reason: items[i]?.private === true ? 'private' : 'missing' });
      continue;
    }
    if (i === currentIndex) selected = queue.length;
    queue.push(row);
  }
  return { revision, total, offset, sourceIndex: offset + currentIndex, skipped,
    payload: { schema: 'nckik-handoff', version: 1, playing: !!playing, positionSec: seconds(positionSec) ? positionSec : 0,
      currentIndex: selected, items: queue } };
}

async function readBody(req, res, maxKiB) {
  function tooLarge() {
    // 等待客户端读到 413 后再关闭，避免 Windows 丢弃仍有上传数据的连接。
    if (!req.headers.expect) {
      res.removeHeader('Connection');
      req.resume();
      req.once('end', () => req.socket.destroySoon());
    }
    reject(res, 413, '数据超过 ' + maxKiB + ' KiB');
  }
  if (Number(req.headers['content-length']) > maxKiB * 1024) return tooLarge();
  if (req.headers.expect) res.writeContinue();
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxKiB * 1024) return tooLarge();
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch {
    reject(res, 400, 'JSON 格式无效');
  }
}

function parseRanges(header, size) {
  if (!/^bytes=/i.test(header)) return [];
  const parts = header.slice(6).split(',');
  if (parts.length > 16) return [];
  const ranges = [];
  for (const part of parts) {
    const match = /^(\d*)-(\d*)$/.exec(part.trim());
    if (!match || (!match[1] && !match[2])) return [];
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start < size && start <= end) ranges.push({ start, end });
  }
  return ranges;
}

async function streamFile(req, res, track, media) {
  const file = media.filePath || track.audioFile || track.path;
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat?.isFile()) return reject(res, 404, '音频文件不存在');
  const { size } = stat;
  const type = MIME.get(extension(track, file)) || 'application/octet-stream';
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'private, no-store');
  const startSec = media.startSec ?? track.startSec;
  const endSec = media.endSec ?? track.endSec;
  if (seconds(startSec)) res.setHeader('X-Nckik-Start-Sec', startSec);
  if (seconds(endSec)) res.setHeader('X-Nckik-End-Sec', endSec);
  const partial = req.headers.range !== undefined;
  const ranges = partial ? parseRanges(req.headers.range, size) : [{ start: 0, end: size - 1 }];
  if (!ranges.length) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size, 'Content-Length': 0 });
    return res.end();
  }
  const contentRange = ({ start, end }) => `bytes ${start}-${end}/${size}`;
  if (ranges.length === 1) {
    if (partial) res.setHeader('Content-Range', contentRange(ranges[0]));
    res.writeHead(partial ? 206 : 200, { 'Content-Length': ranges[0].end - ranges[0].start + 1 });
    if (req.method === 'HEAD' || !size) return res.end();
    return pipeline(fs.createReadStream(file, ranges[0]), res);
  }
  const boundary = crypto.randomBytes(16).toString('hex');
  const header = range => `--${boundary}\r\nContent-Type: ${type}\r\nContent-Range: ${contentRange(range)}\r\n\r\n`;
  const tail = `--${boundary}--\r\n`;
  const length = ranges.reduce((sum, range) => sum + header(range).length + range.end - range.start + 3, tail.length);
  res.writeHead(206, { 'Content-Type': 'multipart/byteranges; boundary=' + boundary, 'Content-Length': length });
  if (req.method === 'HEAD') return res.end();
  return pipeline(async function* ({ signal }) {
    for (const range of ranges) {
      yield header(range);
      yield* fs.createReadStream(file, { ...range, signal });
      yield '\r\n';
    }
    yield tail;
  }, res);
}

function createLanStreamServer({
  getLibrary, getPlaylists, getPlayerState, runRemoteCommand, exportHandoff, applyHandoff, getTrackMedia,
  appVersion, syncStats, syncCollection, collectionSession, openTrust, allowLoopback = false
}) {
  // 每台已配对手机各保留一份待收、待发配色。停止服务时随会话销毁。
  function pending(session, key) {
    const item = session.colors?.get(key);
    if (item && Date.now() < item.expires) return item;
    session.colors?.delete(key);
    return null;
  }

  function exchangeColors(session, id, desktop, body) {
    const inbox = (desktop ? 'pc:' : 'phone:') + id;
    const outbox = (desktop ? 'phone:' : 'pc:') + id;
    if (body?.action === 'send') {
      const { base, panel, accent } = body;
      if (![base, panel, accent].every(v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v))) return null;
      session.colors ??= new Map();
      session.colors.set(outbox, { base, panel, accent, ticket: crypto.randomUUID(), expires: Date.now() + 300000 });
    } else if (body?.action === 'consume') {
      const item = pending(session, inbox);
      if (!item || item.ticket !== body.ticket) return null;
      session.colors.delete(inbox);
    } else if (body?.action !== 'peek') return null;
    return { ok: true, colors: pending(session, inbox) };
  }

  function theme(body) {
    if (!active?.trust?.list().some(d => d.id === body?.id) || !exchangeColors(active, body.id, true, body)) {
      throw Error('配色已失效，请重新接收');
    }
    return status();
  }

  const deviceName = text(os.hostname());
  let active = null;

  function status() {
    return {
      running: !!active?.details, host: '', port: 0, pairUrl: '', qrSvg: '', tokenPreview: '', deviceName,
      startedAt: null, trackCount: active?.trackCount ?? 0, activeClients: active?.sockets.size ?? 0,
      ...active?.details,
      transfer: active?.transfer ? { ...active.transfer, rateMiB: transferLimit(active) } : null,
      ...(active?.trust && active.secret && Date.now() >= active.expires
        ? { pairUrl: '', qrSvg: '', expired: true } : {}),
      trustedDevices: (active?.trust?.list() || []).map(d => ({ ...d, colors: pending(active, "pc:" + d.id), sync: collectionSession?.status(d.id) }))
    };
  }

  function setOffline(allowed) {
    if (!active?.details) throw new Error('局域网串流未启动');
    active.details.allowOffline = allowed === true;
    if (!active.details.allowOffline) {
      active.details.sharePlaylists = false;
      active.saving?.destroy();
    }
    return status();
  }

  function setTransfer({ rateMiB, sharePlaylists }) {
    if (!active?.details) throw new Error('局域网串流未启动');
    if (!limits.includes(rateMiB)) throw new Error('请选择有效的传输限速');
    active.details.rateMiB = rateMiB;
    active.details.sharePlaylists = active.details.allowOffline && sharePlaylists === true && !!getPlaylists;
    return status();
  }

  function allowDevice({ id, enabled }) {
    if (!active?.trust) throw Error('请先开启加密配对');
    active.trust.allow(id, enabled);
    if (enabled !== true && active.authorized.get(active.saving)?.id === id) active.saving.destroy();
    return status();
  }

  function allowCollectionDevice({ id, enabled }) {
    if (!active?.trust) throw Error('请先开启加密配对');
    active.trust.allowCollection(id, enabled);
    collectionSession?.reset(id);
    return status();
  }

  async function reviewCollection({ id, action, ticket, choices, rows }) {
    const session = active;
    const device = session?.trust?.list().find(d => d.id === id);
    if (!device || !session.details.allowCollection || !device.collection) throw Error('请先允许这台手机同步曲库');
    const offline = device.offline && session.details.allowOffline;
    const lists = !!(offline && session.details.sharePlaylists);
    const current = () => active === session && session.details.allowCollection &&
      session.trust.list().some(d => d.id === id && d.collection && (!offline || (d.offline && session.details.allowOffline)))
      && (!lists || session.details.sharePlaylists);
    if (action === 'restore') {
      const paths = new Map();
      if (offline) {
        for (const [key, t] of await library(session)) if (canSave(t)) paths.set(t.path, key);
      }
      return collectionSession.restore(id, paths, lists, rows, current);
    }
    return collectionSession.review(id, action, ticket, choices, current);
  }

  function revoke(id) {
    if (!active?.trust) throw Error('请先开启加密配对');
    active.trust.revoke(id);
    active.colors?.delete('pc:' + id);
    active.colors?.delete('phone:' + id);
    void collectionSession?.forget(id).catch(() => {});
    for (const [socket, device] of active.authorized) if (device.id === id) socket.destroy();
    return status();
  }

  function regenerateToken() {
    if (!active?.details) throw new Error('局域网串流未启动');
    const { host, port } = active.details;
    const token = crypto.randomBytes(24).toString('base64url');
    const pairUrl = active.trust
      ? `https://${host}:${port}/pair?token=${token}#${active.trust.pin}`
      : `http://${host}:${port}/pair?token=${token}`;
    active.expires = Date.now() + 120000;
    const qr = qrcode(0, 'M');
    qr.addData(pairUrl);
    qr.make();
    const qrSvg = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
    if (!active.trust) active.saving?.destroy();
    active.secret = Buffer.from(token);
    active.errors = 0;
    Object.assign(active.details, { pairUrl, qrSvg, tokenPreview: token.slice(0, 6) + '…' });
    return status();
  }

  function closeSession(session, response) {
    if (session !== active) return;
    active = null;
    collectionSession?.reset();
    const socket = response?.req.socket;
    if (socket) response.once('finish', () => socket.destroySoon());
    session.unpublish?.();
    session.server?.close();
    for (const connection of session.sockets) {
      if (connection !== socket) connection.destroy();
    }
  }

  function stop() {
    if (active) closeSession(active);
    return { ok: true };
  }

  async function library(session) {
    const tracks = new Map();
    const ids = new Map();
    for (const track of await getLibrary()) {
      if (typeof track?.path === 'string' && track.path && !ONLINE.test(track.path)) {
        const id = session.ids?.get(track.path) ?? trackId(track.path);
        ids.set(track.path, id);
        tracks.set(id, track);
      }
    }
    session.ids = ids;
    session.trackCount = tracks.size;
    return tracks;
  }

  async function request(session, req, res) {
    if (session !== active || !session.details) return req.socket.destroy();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Connection', 'close');
    if (!isLanAddress(req.socket.remoteAddress)) return reject(res, 403, '访问被拒绝');
    const url = new URL('http://localhost' + (req.url.startsWith('/') ? req.url : '/'));
    const bearer = /^Bearer +(.+)$/i.exec(req.headers.authorization || '');
    const { secret } = session;
    const albumRoute = /^\/api\/offline-album\/(?:lan(?::|%3[Aa]))?([a-f0-9]{24})$/.exec(url.pathname);
    const denyAccess = message => {
      if (albumRoute) res.setHeader('X-Nckik-Offline', 'disabled');
      return reject(res, 403, message);
    };
    const device = session.trust?.identify(bearer?.[1]);
    if (session.trust && req.method === 'POST' && url.pathname === '/api/enroll') {
      if (!secret || Date.now() >= session.expires || !tokenMatches(bearer?.[1], secret)) return reject(res, 403, '请刷新配对码');
      const body = await readBody(req, res, 1);
      if (res.writableEnded || session !== active || res.destroyed) return;
      if (secret !== session.secret || Date.now() >= session.expires) return reject(res, 403, '配对码已过期');
      session.secret = null;
      session.details.qrSvg = session.details.pairUrl = '';
      return respond(res, 200, { ok: true, token: session.trust.issue(text(body?.name), session.details.allowOffline, session.details.allowCollection) });
    }
    if (device) {
      if (!session.authorized.has(req.socket)) req.socket.once('close', () => session.authorized.delete(req.socket));
      session.authorized.set(req.socket, device);
    } else if (session.trust) {
      return denyAccess('设备未授权');
    } else if (!tokenMatches(bearer?.[1], secret) && !tokenMatches(url.searchParams.get('token'), secret)) {
      if (++session.errors >= MAX_ERRORS) {
        closeSession(session, res);
        return reject(res, 429, '鉴权失败次数过多，请重新生成配对码');
      }
      return denyAccess('访问被拒绝');
    }
    session.errors = 0;
    const valid = () => {
      if (session !== active || res.destroyed) return false;
      if (device ? session.trust.identify(bearer[1])?.id === device.id : secret === session.secret) return true;
      denyAccess('访问被拒绝');
      return false;
    };
    const { pathname, searchParams } = url;
    const get = req.method === 'GET';
    if (device && get && pathname === '/api/ping') {
      res.writeHead(204);
      return res.end();
    }
    const command = pathname === '/api/remote/command';
    const receive = pathname === '/api/handoff/receive';
    const preview = pathname === '/api/handoff/preview' && exportHandoff && getPlayerState;
    const stats = pathname === '/api/stats/sync' && session.details.allowStats;
    const permitted = session.details.allowCollection && (!device || device.collection === true);
    const collection = pathname === '/api/collection/sync' && permitted;
    const delta = pathname === '/api/collection/delta' && collectionSession;
    if (delta && (!device || !permitted)) return reject(res, 403, '请在电脑上允许这台手机同步曲库');
    const colors = pathname === '/api/theme';
    if (colors && !device) return reject(res, 403, '仅已配对设备可共享配色');
    const post = req.method === 'POST' && (colors || command || receive || preview || stats || collection || delta);
    const mediaRoute = /^\/api\/(stream|cover|lyrics|manifest|download|album)\/(?:lan(?::|%3[Aa]))?([a-f0-9]{24})$/.exec(pathname);
    const playlist = /^\/api\/offline-playlists(?:\/([a-f0-9]{24}))?$/.exec(pathname);
    const read = get && (albumRoute || playlist || ['/pair', '/api/info', '/api/library', '/api/remote/state', '/api/handoff/export'].includes(pathname));
    if (!read && !post && !(mediaRoute && (get || (req.method === 'HEAD' && mediaRoute[1] === 'stream')))) {
      return reject(res, 404, '端点不存在');
    }
    const body = post ? await readBody(req, res, colors ? 1 : collection || delta ? 8192 : stats ? 32768 : command ? 64 : 512) : null;
    if (res.writableEnded || !valid()) return;
    if (colors) {
      const result = exchangeColors(session, device.id, false, body);
      return result ? respond(res, 200, result) : reject(res, 409, '配色无效或已过期');
    }
    if (delta) {
      const copies = body?.copies ?? [];
      if (!Array.isArray(copies) || copies.length > 20000 || !copies.every(k => typeof k === 'string' && LAN_ID.test(k))) {
        return reject(res, 400, '离线曲目列表无效');
      }
      const paths = new Map(), wanted = new Set(copies);
      const share = device.offline && session.details.allowOffline;
      const lists = !!(share && session.details.sharePlaylists);
      if (share && wanted.size) {
        for (const [k, t] of await library(session)) if (wanted.has(k) && canSave(t)) paths.set(t.path, k);
      }
      const current = () => valid() && session.trust.identify(bearer[1])?.collection === true &&
        (!share || (session.trust.identify(bearer[1])?.offline && session.details.allowOffline)) &&
        (!lists || session.details.sharePlaylists);
      const result = await collectionSession.exchange(device.id, body, { valid: current, paths, lists });
      if (current()) respond(res, 200, { ok: true, ...result });
      else if (!res.writableEnded) reject(res, 403, '授权已变更');
      return;
    }
    if (collection) {
      if (body?.version !== 1 || !Array.isArray(body.favorites) || !Array.isArray(body.playlists)
          || body.playlists.length > 100 || !Array.isArray(body.played)) return reject(res, 400, '曲库格式无效');
      const merge = () => {
        if (!valid() || (device && !session.trust.identify(bearer[1])?.collection)) throw Error('授权已变更');
        return syncCollection(body);
      };
      const merged = await (collectionSession ? collectionSession.legacy(merge) : merge());
      if (valid()) respond(res, 200, { ok: true, collection: merged });
      return;
    }
    if (stats) {
      if (body?.version !== 1 || !Array.isArray(body.events) || body.events.length > 50000) {
        return reject(res, 400, '听歌统计格式无效');
      }
      const merged = await syncStats(body);
      if (valid()) respond(res, 200, { ok: true, stats: merged });
      return;
    }
    const canDownload = () => session.details.allowOffline && (!device || session.trust.identify(bearer[1])?.offline === true);
    if (albumRoute) {
      const authorized = () => {
        if (res.writableEnded || !valid()) return false;
        if (canDownload()) return true;
        denyAccess('电脑已关闭保存权限');
        return false;
      };
      if (!authorized()) return;
      let tracks;
      try { tracks = await library(session); }
      catch { if (authorized()) unavailable(res); return; }
      if (authorized()) return offlineAlbum(session, res, tracks, 'lan:' + albumRoute[1], authorized);
      return;
    }
    const tracks = await library(session);
    if (!valid()) return;
    const offline = canDownload();
    const canList = () => session.details.sharePlaylists && canDownload();
    if (playlist) {
      if (!canList()) return reject(res, 403, '电脑未共享本地歌单');
      const lists = await getPlaylists();
      if (!valid()) return;
      if (!canList()) return reject(res, 403, '电脑已停止共享歌单');
      const page = sharedPlaylists(lists, tracks, playlist[1]);
      return page ? respond(res, 200, page) : reject(res, 404, '歌单已更改，请刷新');
    }
    if (pathname === '/pair' || pathname === '/api/info') {
      const info = {
        ok: true, schema: 'nckik-lan-link', version: 1, appVersion: text(appVersion), deviceName,
        capabilities: [...(device ? ['theme-v1'] : []), 'stream', 'remote', 'handoff', ...(exportHandoff && getPlayerState ? ['handoff-preview'] : []), ...(offline ? ['offline', 'offline-album-diff'] : []), ...(session.details.allowStats ? ['stats'] : []), ...(permitted ? ['collection'] : []), ...(permitted && device && collectionSession ? ['collection-v2'] : [])], trackCount: tracks.size
      };
      const wantsJson = req.headers.accept?.split(',').some(type => type.split(';')[0].trim() === 'application/json');
      if (pathname === '/api/info' || wantsJson) return respond(res, 200, info, { Vary: 'Accept' });
      const name = deviceName.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      return respond(res, 200, `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>局域网配对</title>
<main><h1>${name}</h1><p>配对成功 · 曲库 ${tracks.size} 首 · 支持无损串流、遥控和播放接力</p></main></html>`, {
        'Content-Type': 'text/html; charset=utf-8', Vary: 'Accept',
        'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'"
      });
    }
    if (pathname === '/api/library') {
      const page = libraryPage(tracks, searchParams, offline);
      if (canList()) page.offlinePlaylists = true;
      return respond(res, 200, page);
    }
    if (mediaRoute) {
      const track = tracks.get('lan:' + mediaRoute[2]);
      if (!track) return reject(res, 404, '曲目不存在');
      if (['album', 'manifest', 'download'].includes(mediaRoute[1]) && !offline) {
        res.setHeader('X-Nckik-Offline', 'disabled');
        return reject(res, 403, '电脑已关闭保存权限');
      }
      if (mediaRoute[1] === 'album') {
        if (!session.details.allowOffline || !canSave(track) || !albumKey(track)) return reject(res, 403, '无法保存此专辑');
        return respond(res, 200, albumPage(tracks, albumKey(track)));
      }
      if (['manifest', 'download'].includes(mediaRoute[1])) {
        return offlineFile(session, req, res, track, valid, mediaRoute[1] === 'manifest');
      }
      const media = await getTrackMedia(track, mediaRoute[1]) || {};
      if (!valid()) return;
      if (mediaRoute[1] === 'stream') {
        session.streams++;
        try { return await streamFile(req, res, track, media); }
        finally { session.streams--; }
      }
      if (mediaRoute[1] === 'lyrics') {
        const { lrc, tr } = media.lyrics || media;
        return respond(res, 200, { ok: true, lrc: text(lrc), tr: text(tr) });
      }
      const { cover, coverMime } = media;
      const buffer = Buffer.isBuffer(cover) ? cover : cover?.buffer ?? cover?.data;
      const mime = coverMime || cover?.mime || cover?.mimeType;
      if (!Buffer.isBuffer(buffer) || !buffer.length || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
        return reject(res, 404, '封面不存在');
      }
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buffer.length });
      return res.end(buffer);
    }
    if (command || pathname === '/api/remote/state') {
      if (command) {
        const payload = commandPayload(body, tracks);
        if (!payload) return reject(res, 400, '遥控命令或参数无效');
        await runRemoteCommand(payload);
      }
      const state = playerState(await getPlayerState(), tracks);
      return respond(res, 200, { ok: true, state });
    }
    if (preview) {
      if (body?.op === 'export') {
        const result = await handoffPreview(await exportHandoff({ preview: true }), tracks);
        if (!valid()) return;
        return result ? respond(res, 200, { ok: true, review: result }) : reject(res, 409, '电脑没有正在播放的队列');
      }
      if (body?.op === 'check' && Array.isArray(body.ids) && body.ids.length <= 500 &&
          body.ids.every(id => typeof id === 'string' && LAN_ID.test(id))) {
        const missing = [...await missingFiles(body.ids, tracks)];
        const { revision } = await getPlayerState();
        if (valid()) respond(res, 200, { ok: true, revision, missing });
        return;
      }
      if (body?.op === 'pause' && typeof body.revision === 'string' && body.revision.length > 0 &&
          body.revision.length <= 100) {
        const paused = await runRemoteCommand({ command: 'pauseHandoff', revision: body.revision });
        if (valid()) respond(res, 200, { ok: true, paused: paused === true });
        return;
      }
      return reject(res, 400, '接力预览参数无效');
    }
    const handoff = handoffPayload(receive ? body : await exportHandoff(), tracks, receive);
    if (!handoff) return reject(res, 400, '播放接力数据无效');
    if (!receive) return respond(res, 200, { ok: true, handoff });
    const appliedCount = handoff.items.length;
    if (Object.hasOwn(body, 'revision')) {
      const ids = body.items.map(row => row?.id).filter(id => LAN_ID.test(id));
      if (typeof body.revision !== 'string' || !body.revision || body.revision.length > 100 ||
          (await missingFiles(ids, tracks)).size) return reject(res, 409, '曲目已变更，请重新预览');
      if (!valid()) return;
      const result = await applyHandoff({ ...handoff, revision: body.revision });
      if (!valid()) return;
      if (!result?.applied) return reject(res, 409, '播放队列已变更，请重新预览');
      return respond(res, 200, { ok: true, appliedCount, started: result.started === true });
    }
    await applyHandoff(handoff);
    if (valid()) respond(res, 200, { ok: true, appliedCount });
  }

  async function start({ host, secure = false, allowOffline = false, allowStats = false, allowCollection = false,
    rateMiB = 0, sharePlaylists = false } = {}) {
    const available = listLanInterfaces();
    host ??= available[0]?.address;
    if (!host) throw new Error('未检测到私有 IPv4 网卡，请连接局域网后重试');
    if (!(allowLoopback === true && host === LOOPBACK) && !available.some(entry => entry.address === host)) {
      throw new Error('请选择本机私有 IPv4 网卡');
    }
    stop();
    const session = active = { albumDigestCache: new Map(), sockets: new Set(), authorized: new Map(), errors: 0, streams: 0 };
    const checkActive = () => { if (session !== active) throw new Error('会话已取消'); };
    try {
      await library(session);
      checkActive();
      if (allowCollection && collectionSession) await collectionSession.load();
      checkActive();
      const handle = (req, res) => request(session, req, res).catch(error => {
        if (res.headersSent) res.destroy();
        else if (!res.destroyed && !res.writableEnded && error?.syncCode) {
          respond(res, 200, { ok: true, syncError: error.syncCode });
        } else if (!res.destroyed && !res.writableEnded) reject(res, 500, '局域网串流请求失败');
      });
      if (secure === true) {
        session.trust = await openTrust();
        checkActive();
      }
      const transport = session.trust ? require('node:https') : http;
      const server = session.server = transport.createServer({
        ...session.trust?.tls,
        headersTimeout: 10_000, requestTimeout: 30_000, connectionsCheckingInterval: 1000
      }, handle);
      server.maxConnections = 16;
      server.setTimeout(30_000, socket => socket.destroy());
      server.on('checkContinue', handle);
      server.on('connection', socket => {
        session.sockets.add(socket);
        socket.once('close', () => session.sockets.delete(socket));
      });
      await new Promise((resolve, rejectListen) => {
        server.once('listening', resolve);
        server.once('close', () => rejectListen(new Error('会话已取消')));
        server.on('error', error => {
          rejectListen(error);
          closeSession(session);
        });
        server.listen({ host, port: 0 });
      });
      checkActive();
      if (session.trust && host !== LOOPBACK) session.unpublish = require('./lan-trust').advertise(host, server.address().port, session.trust.pin);
      session.details = { host, secure: !!session.trust, port: server.address().port, startedAt: Date.now(), allowOffline: allowOffline === true, allowStats: allowStats === true && !!syncStats, allowCollection: allowCollection === true && !!(syncCollection || collectionSession) };
      setTransfer({ rateMiB, sharePlaylists });
      return regenerateToken();
    } catch (error) {
      closeSession(session);
      throw error;
    }
  }

  return { start, stop, status, theme, regenerateToken, setOffline, setTransfer, revoke, allowDevice, allowCollectionDevice, reviewCollection };
}

module.exports = { createLanStreamServer };
