'use strict';

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { parseReplayGain } = require('../core/replaygain.js');
const { cueTrackPath, parseCueTrackPath, parseCueSheet } = require('../core/cue.js');

const ASSOCIATED_AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.mp4', '.aac', '.wav', '.ogg', '.opus']);
const AUDIO_EXT = new Set([...ASSOCIATED_AUDIO_EXT, '.wma', '.aiff', '.aif']);
const IMG_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const IMG_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const SIDECAR_NAMES = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg', 'albumart.jpg'];

const localPathKey = p => process.platform === 'win32' ? p.toLowerCase() : p;
const isCueFile = p => typeof p === 'string' && path.extname(p).toLowerCase() === '.cue';
const isLocalAudioPath = p => typeof p === 'string' && !p.includes('\0') && path.isAbsolute(p)
  && (AUDIO_EXT.has(path.extname(p).toLowerCase()) || parseCueTrackPath(p) !== null);

function extractAudioArgs(argv, cwd = process.cwd(), entryFile = path.join(__dirname, '..', 'main.js')) {
  const files = new Map();
  const appPaths = new Set([process.execPath, entryFile].map(file => localPathKey(path.resolve(file))));
  for (const arg of argv) {
    if (typeof arg !== 'string' || arg.startsWith('--')
      || (!isCueFile(arg) && !ASSOCIATED_AUDIO_EXT.has(path.extname(arg).toLowerCase()))) continue;
    const file = path.resolve(cwd, arg);
    const key = localPathKey(file);
    if (appPaths.has(key) || files.has(key)) continue;
    try { if (fs.statSync(file).isFile()) files.set(key, file); } catch {}
  }
  return [...files.values()];
}

/* ---------------- 元数据 ---------------- */
let mmPromise = null;
const getMM = () => (mmPromise ||= import('music-metadata'));

function guessFromName(file) {
  const base = path.basename(file, path.extname(file));
  const m = /^(.*?)\s+-\s+(.*)$/.exec(base);
  if (m) return { title: m[2].trim(), artist: m[1].trim(), album: '' };
  return { title: base, artist: '未知艺人', album: '' };
}

/* 同目录的通用封面只读一次：一张 cover.jpg 被整张专辑共享，没必要每首读一遍 */
const dirCoverCache = new Map();
const DIR_COVER_MAX_BYTES = 32 * 1024 * 1024;
let dirCoverBytes = 0;
let dirCoverRevision = 0;

function clearDirCoverCache() {
  dirCoverRevision++;
  dirCoverCache.clear();
  dirCoverBytes = 0;
}

async function readImage(dir, name) {
  const ext = path.extname(name).toLowerCase();
  if (!IMG_EXT.has(ext)) return null;
  try {
    const buf = await fsp.readFile(path.join(dir, name));
    if (buf.length > 12 * 1024 * 1024) return null;
    return `data:${IMG_MIME[ext]};base64,${buf.toString('base64')}`;
  } catch { return null; }
}

async function sidecarCover(file) {
  const revision = dirCoverRevision;
  const dir = path.dirname(file);
  let files;
  try { files = await fsp.readdir(dir); } catch { return null; }
  const lower = new Map();
  for (const name of files) lower.set(name.toLowerCase(), name);
  const base = path.basename(file, path.extname(file)).toLowerCase();

  // 1) 与曲目同名的封面：每首不同，不缓存
  for (const ext of IMG_EXT) {
    const real = lower.get(base + ext);
    if (real) { const data = await readImage(dir, real); if (data) return data; }
  }
  // 2) 目录通用封面：整目录共享，按目录缓存，避免 N 首重复读同一张图
  const cached = dirCoverCache.get(dir);
  if (cached) {
    dirCoverCache.delete(dir);
    dirCoverCache.set(dir, cached);
    return cached;
  }
  let found = null;
  for (const n of SIDECAR_NAMES) {
    const real = lower.get(n);
    if (real) { found = await readImage(dir, real); if (found) break; }
  }
  // 只缓存「读到了」的结果：之前这里把 null 也按目录写死，只要第一次读的时候封面还没就位
  // （正在拷文件、刚改完名），整个会话里这一整个目录都不会再有封面。
  // data URL 仅含 ASCII，按字符串长度估算缓存占用。
  if (found && revision === dirCoverRevision && found.length <= DIR_COVER_MAX_BYTES) {
    dirCoverBytes -= dirCoverCache.get(dir)?.length || 0;
    dirCoverCache.delete(dir);
    dirCoverCache.set(dir, found);
    dirCoverBytes += found.length;
    while (dirCoverBytes > DIR_COVER_MAX_BYTES) {
      const oldest = dirCoverCache.keys().next().value;
      dirCoverBytes -= dirCoverCache.get(oldest).length;
      dirCoverCache.delete(oldest);
    }
  }
  return found;
}

/* 内嵌歌词与封面互不影响：歌词无论 withCover 与否都要取，否则"内嵌兜底"永远为空 */
function pickLyrics(common, withTranslation = false) {
  const list = (common && common.lyrics) || [];
  let text = '', tr = '';
  for (const entry of list) {
    const value = entry?.syncText?.length && entry.syncText.every(line => Number.isFinite(line.timestamp)) ? entry.syncText.map(({timestamp, text}) => {
      const pad = n => String(n).padStart(2, '0');
      return '[' + pad(Math.floor(timestamp / 60000)) + ':' + pad(Math.floor(timestamp / 1000) % 60)
        + '.' + String(timestamp % 1000).padStart(3, '0') + ']' + text;
    }).join('\n') : typeof entry === 'string' ? entry : entry && entry.text;
    if (!value) continue;
    if (text) {
      // 只检查第二份非空歌词，即使第三份有时间轴也不替代它。
      if (/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(value)) tr = value;
      break;
    }
    text = value;
    if (!withTranslation) break;
  }
  return { text, tr };
}

async function readTrack(file, withCover = false, stat = null, { preciseDuration = false } = {}) {
  const g = guessFromName(file);
  const out = {
    path: file, title: g.title, artist: g.artist, album: g.album,
    duration: 0, codec: '', sampleRate: 0, bitDepth: 0, bitrate: 0, lossless: false, cover: null
  };
  try {
    const st = stat || await fsp.stat(file);
    out.mtimeMs = Math.round(st.mtimeMs);
    out.size = st.size;
    const mm = await getMM();
    const meta = await mm.parseFile(file, { duration: true, skipCovers: !withCover });
    const c = meta.common || {};
    if (c.title) out.title = c.title;
    if (c.artist) out.artist = c.artist;
    if (c.album) out.album = c.album;
    const duration = meta.format?.duration || 0;
    out.duration = preciseDuration ? duration : Math.round(duration);
    out.codec = (meta.format?.codec || path.extname(file).slice(1)).toUpperCase();
    out.sampleRate = meta.format?.sampleRate || 0;
    out.bitDepth = meta.format?.bitsPerSample || 0;
    if (out.codec === 'NON-PCM (65534)' && path.extname(file).toLowerCase() === '.wav') out.ext = 'wav';
    out.bitsPerSample = out.bitDepth;
    out.year = c.year || null;
    out.trackNumber = c.track?.no || null;
    out.discNumber = c.disk?.no || null;
    out.albumArtist = c.albumartist || '';
    out.bitrate = meta.format?.bitrate || 0;
    out.lossless = !!meta.format?.lossless;
    const rg = parseReplayGain(meta);
    if (rg) out.rg = rg;

    const { text } = pickLyrics(c);
    if (text) out.embeddedLyrics = text;

    if (withCover) {
      const pic = c.picture?.find(p => p.type === 'Cover (front)') || c.picture?.[0];
      out.cover = pic
        ? `data:${pic.format || 'image/jpeg'};base64,${Buffer.from(pic.data).toString('base64')}`
        : await sidecarCover(file);
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  }
  return out;
}

function decodeCueBuffer(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder('utf-8').decode(buf);
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('gb18030').decode(buf); }
}

async function statIfPresent(file) {
  try { return await fsp.stat(file); }
  catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
    return null;
  }
}

async function resolveCueAudioFile(cueFile, refName, dirNames = null) {
  const dir = path.dirname(cueFile);
  const ref = typeof refName === 'string' ? path.win32.basename(refName) : '';
  const base = path.basename(cueFile, path.extname(cueFile));
  const names = dirNames || await fsp.readdir(dir);
  const candidates = [...(AUDIO_EXT.has(path.extname(ref).toLowerCase()) ? [ref] : []),
    ...['.flac', '.wav', '.m4a', '.mp3', '.aac', '.ogg', '.opus', '.aiff', '.aif', '.wma'].map(ext => base + ext)];
  for (const candidate of new Set(candidates)) {
    const matches = names.filter(name => name.toLowerCase() === candidate.toLowerCase());
    if (matches[0] !== candidate && matches.includes(candidate)) matches.unshift(candidate);
    for (const name of new Set(matches)) {
      const file = path.join(dir, name);
      if ((await statIfPresent(file))?.isFile()) return file;
    }
  }
  return null;
}

const cueCache = new Map();
const pendingCueReads = new Map();
const CUE_CACHE_MAX = 128;
const statStamp = st => st ? `${st.mtimeMs}:${st.ctimeMs}:${st.size}` : '';
const cueRg = (cue, embedded) => {
  const rg = {
    trackGainDb: cue?.trackGainDb ?? embedded?.tg ?? null,
    trackPeak: cue?.trackPeak ?? embedded?.tp ?? null,
    albumGainDb: cue?.albumGainDb ?? embedded?.ag ?? null,
    albumPeak: cue?.albumPeak ?? embedded?.ap ?? null
  };
  return Object.values(rg).some(value => value !== null) ? rg : undefined;
};

function readCueTracks(cueFile, withCover = false) {
  cueFile = path.resolve(cueFile);
  if (withCover) return readCueTracksFromDisk(cueFile, true);
  const key = localPathKey(cueFile);
  if (pendingCueReads.has(key)) return pendingCueReads.get(key);
  const reading = readCueTracksFromDisk(cueFile, false).finally(() => pendingCueReads.delete(key));
  pendingCueReads.set(key, reading);
  return reading;
}

async function readCueTracksFromDisk(cueFile, withCover) {
  const cueStat = await statIfPresent(cueFile);
  if (!cueStat?.isFile()) return [];
  const dir = path.dirname(cueFile);
  const key = localPathKey(cueFile);
  const stamp = statStamp(cueStat);
  // 目录指纹同时发现新增文件和重命名，音频指纹发现原地修改。
  const dirStamp = statStamp(await statIfPresent(dir));
  const cached = !withCover && cueCache.get(key);
  if (cached?.stamp === stamp && cached.dirStamp === dirStamp) {
    const current = await Promise.all([...cached.audio].map(async ([file, audioStamp]) =>
      statStamp(await statIfPresent(file)) === audioStamp));
    if (current.every(Boolean)) return cached.tracks;
  }

  const sheet = parseCueSheet(decodeCueBuffer(await fsp.readFile(cueFile)));
  const dirNames = await fsp.readdir(dir);
  const audioFiles = new Map();
  const refs = new Map();
  const audio = new Map();
  const tracks = [];
  for (const t of sheet.tracks) {
    if (!refs.has(t.file)) refs.set(t.file, await resolveCueAudioFile(cueFile, t.file, dirNames));
    const audioFile = refs.get(t.file);
    if (!audioFile) continue;
    const audioKey = localPathKey(audioFile);
    if (!audioFiles.has(audioKey)) {
      const st = await statIfPresent(audioFile);
      audio.set(audioFile, statStamp(st));
      const meta = st?.isFile() ? await readTrack(audioFile, withCover, st, { preciseDuration: true }) : null;
      audioFiles.set(audioKey, meta && { ...meta, mtimeMs: st.mtimeMs });
    }
    const meta = audioFiles.get(audioKey);
    if (!meta || meta.error || !Number.isFinite(meta.duration) || meta.duration <= 0) continue;
    const endSec = t.endSec ?? meta.duration;
    if (endSec <= t.startSec || endSec > meta.duration) continue;
    const {
      codec, sampleRate, bitDepth, bitrate, lossless, cover, mtimeMs, size
    } = meta;
    tracks.push({
      path: cueTrackPath(cueFile, t.trackNo), cueFile, audioFile, trackNo: t.trackNo,
      startSec: t.startSec, endSec, duration: Math.round(endSec - t.startSec),
      title: t.title || `第 ${t.trackNo} 轨`, artist: t.artist || meta.artist, album: t.album || meta.album,
      year: Number(t.date?.slice?.(0, 4)) || meta.year, trackNumber: t.trackNo, bitsPerSample: bitDepth,
      date: t.date, genre: t.genre, codec, sampleRate, bitDepth, bitrate, lossless, cover,
      rg: cueRg(t.rg, meta.rg), mtimeMs, size, cueMtimeMs: cueStat.mtimeMs, cueSize: cueStat.size
    });
  }
  if (!withCover) {
    cueCache.delete(key);
    cueCache.set(key, { stamp, dirStamp, audio, tracks });
    if (cueCache.size > CUE_CACHE_MAX) cueCache.delete(cueCache.keys().next().value);
  }
  return tracks;
}

async function resolveCueTrackInfo(file) {
  const ref = parseCueTrackPath(file);
  if (!ref || !isLocalAudioPath(file)) return null;
  return (await readCueTracks(ref.cuePath)).find(t => t.trackNo === ref.trackNo) || null;
}

function cueLyricNames(track) {
  const title = Array.from(track.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '')).slice(0, 64).join('');
  const prefix = String(track.trackNo).padStart(2, '0');
  const names = [title ? `${prefix} - ${title}` : prefix];
  if (title) names.push(title);
  return names;
}

const TR_SIDECAR = ['.zh.lrc', '.zh-CN.lrc', '.trans.lrc', '.tlyric.lrc'];
async function findLyricSidecars(file, cueTrack = null) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  const bases = cueTrack ? [...cueLyricNames(cueTrack), base] : [base];
  let names = [];
  try { names = await fsp.readdir(dir); } catch {}
  const lower = new Map();
  for (const name of names) {
    const key = name.toLowerCase();
    if (!lower.has(key)) lower.set(key, name);
  }
  for (const stem of bases) {
    const filename = stem + '.lrc';
    let side = null;
    for (const name of new Set([lower.get(filename.toLowerCase()) || filename, filename])) {
      const candidate = path.join(dir, name);
      if (await fsp.stat(candidate).then(st => st.isFile(), () => false)) { side = candidate; break; }
    }
    if (!side && cueTrack) continue;
    for (const suffix of TR_SIDECAR) {
      const hit = lower.get((stem + suffix).toLowerCase());
      if (!hit) continue;
      const trSide = path.join(dir, hit);
      if (await fsp.stat(trSide).then(st => st.isFile(), () => false)) return { side, trSide };
    }
    return { side, trSide: null };
  }
  return { side: null, trSide: null };
}

async function scanFolder(dir, acc = [], onError = null, includeCue = false) {
  let list = [];
  try { list = await fsp.readdir(dir, { withFileTypes: true }); }
  catch { onError?.(dir); return acc; }
  for (const d of list) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) await scanFolder(full, acc, onError, includeCue);
    else if (AUDIO_EXT.has(path.extname(d.name).toLowerCase()) || (includeCue && isCueFile(d.name))) acc.push(full);
  }
  return acc;
}

/* 有限并发：串行解析大目录会把主进程 CPU 打满，1000 首要等很久且全程无反馈 */
async function mapLimit(items, limit, fn) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) || 1 }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

function normalizeWatchDirs(dirs) {
  const unique = new Map();
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) continue;
    const full = path.resolve(dir);
    const key = localPathKey(full);
    if (!unique.has(key)) unique.set(key, full);
  }
  return [...unique.values()];
}

function isInsideDir(file, dir) {
  const relative = path.relative(dir, file);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function missingLocalFile(file) {
  try {
    if (parseCueTrackPath(file)) return !(await resolveCueTrackInfo(file));
    return !(await fsp.stat(file)).isFile();
  }
  catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
}

async function expandCueFiles(files, onDone, isAborted = () => false) {
  const cues = new Map();
  const coveredAudioKeys = new Set();
  await mapLimit(files.filter(isCueFile), 6, async file => {
    if (isAborted()) return;
    const tracks = await readCueTracks(file).catch(() => []);
    cues.set(file, tracks);
    for (const track of tracks) coveredAudioKeys.add(localPathKey(track.audioFile));
    onDone?.();
  });
  return { cues, coveredAudioKeys };
}

async function scanLocalTracks(entries, onDone, isAborted = () => false) {
  const { cues, coveredAudioKeys } = await expandCueFiles(entries.map(([file]) => file), onDone, isAborted);
  const tracks = new Map(cues);
  const remaining = entries.filter(([file]) => !isCueFile(file));
  await mapLimit(remaining.filter(([file]) => parseCueTrackPath(file)), 6, async ([file]) => {
    if (isAborted()) return;
    const track = await resolveCueTrackInfo(file).catch(() => null);
    if (track) {
      tracks.set(file, [{ ...track, path: file }]);
      coveredAudioKeys.add(localPathKey(track.audioFile));
    }
    onDone?.();
  });
  await mapLimit(remaining.filter(([file]) => !parseCueTrackPath(file)), 6, async ([file, knownStat]) => {
    if (isAborted()) return;
    if (!coveredAudioKeys.has(localPathKey(file))) {
      const st = knownStat || await statIfPresent(file).catch(() => null);
      if (st?.isFile()) tracks.set(file, [await readTrack(file, false, st)]);
    }
    onDone?.();
  });
  const unique = new Map();
  for (const [file] of entries) {
    for (const track of tracks.get(file) || []) unique.set(localPathKey(track.path), track);
  }
  return [...unique.values()];
}

const sameFileSnapshot = (a, b) => !!a && !!b && a.mtimeMs === b.mtimeMs && a.size === b.size
  && a.cueMtimeMs === b.cueMtimeMs && a.cueSize === b.cueSize && a.audioFile === b.audioFile;

async function syncWatchDirs(dirs, known) {
  const roots = normalizeWatchDirs(dirs);
  const previous = new Map();
  for (const [file, info] of Object.entries(known || {})) {
    if (isLocalAudioPath(file)) previous.set(localPathKey(path.resolve(file)), { file, info });
  }
  const files = new Map();
  const unreadable = new Set();
  for (const root of roots) {
    const entries = await scanFolder(root, [], dir => unreadable.add(dir), true);
    for (const file of entries) files.set(localPathKey(file), file);
  }

  const { cues, coveredAudioKeys } = await expandCueFiles([...files.values()]);
  const found = new Set();
  const added = [], updated = [], removedPaths = [];
  let skipped = 0;
  function store(track) {
    const key = localPathKey(track.path);
    found.add(key);
    const old = previous.get(key);
    if (sameFileSnapshot(old?.info, track)) { skipped++; return; }
    (old ? updated : added).push(old ? { ...track, path: old.file } : track);
  }
  for (const tracks of cues.values()) for (const track of tracks) store(track);
  await mapLimit([...files], 6, async ([key, file]) => {
    if (isCueFile(file) || coveredAudioKeys.has(key)) return;
    found.add(key);
    const st = await fsp.stat(file).catch(() => null);
    if (!st?.isFile()) return;
    const old = previous.get(key);
    if (sameFileSnapshot(old?.info, { mtimeMs: Math.round(st.mtimeMs), size: st.size })) {
      skipped++;
      return;
    }
    store(await readTrack(file, false, st));
  });

  const available = roots.filter(dir => !unreadable.has(dir));
  const candidates = [];
  await mapLimit([...previous], 6, async ([key, { file }]) => {
    if (found.has(key) || !available.some(dir => isInsideDir(key, localPathKey(dir)))) return;
    for (const dir of unreadable) if (isInsideDir(key, localPathKey(dir))) return;
    if (coveredAudioKeys.has(key) || await missingLocalFile(file)) candidates.push({ key, file });
  });
  if (candidates.length) {
    // 删除前重新确认根目录仍可读，防止磁盘在扫描期间卸载。
    for (const dir of available) {
      try { await fsp.readdir(dir); } catch { unreadable.add(dir); }
    }
    for (const { key, file } of candidates) {
      if (available.some(dir => !unreadable.has(dir) && isInsideDir(key, localPathKey(dir)))) removedPaths.push(file);
    }
  }
  return { ok: true, added, updated, removedPaths, skipped, missingDirs: roots.filter(dir => unreadable.has(dir)) };
}

module.exports = {
  AUDIO_EXT,
  IMG_EXT,
  IMG_MIME,
  extractAudioArgs,
  localPathKey,
  isCueFile,
  isLocalAudioPath,
  getMM,
  clearDirCoverCache,
  sidecarCover,
  pickLyrics,
  readTrack,
  decodeCueBuffer,
  resolveCueAudioFile,
  readCueTracks,
  resolveCueTrackInfo,
  cueLyricNames,
  findLyricSidecars,
  scanFolder,
  scanLocalTracks,
  mapLimit,
  normalizeWatchDirs,
  missingLocalFile,
  syncWatchDirs
};
