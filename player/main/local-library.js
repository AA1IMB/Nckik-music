'use strict';

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { parseReplayGain } = require('../core/replaygain.js');

const ASSOCIATED_AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus']);
const AUDIO_EXT = new Set([...ASSOCIATED_AUDIO_EXT, '.wma', '.aiff', '.aif']);
const IMG_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const IMG_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const SIDECAR_NAMES = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg', 'albumart.jpg'];

const localPathKey = p => process.platform === 'win32' ? p.toLowerCase() : p;
const isLocalAudioPath = p => typeof p === 'string' && path.isAbsolute(p)
  && AUDIO_EXT.has(path.extname(p).toLowerCase());

function extractAudioArgs(argv, cwd = process.cwd(), entryFile = path.join(__dirname, '..', 'main.js')) {
  const files = new Map();
  const appPaths = new Set([process.execPath, entryFile].map(file => localPathKey(path.resolve(file))));
  for (const arg of argv) {
    if (typeof arg !== 'string' || arg.startsWith('--') || !ASSOCIATED_AUDIO_EXT.has(path.extname(arg).toLowerCase())) continue;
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
    const value = typeof entry === 'string' ? entry : entry && entry.text;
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

async function readTrack(file, withCover = false, stat = null) {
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
    out.duration = Math.round(meta.format?.duration || 0);
    out.codec = (meta.format?.codec || path.extname(file).slice(1)).toUpperCase();
    out.sampleRate = meta.format?.sampleRate || 0;
    out.bitDepth = meta.format?.bitsPerSample || 0;
    out.bitrate = meta.format?.bitrate || 0;
    out.lossless = !!meta.format?.lossless;
    const rg = parseReplayGain(meta);
    if (rg) out.rg = rg;

    const { text } = pickLyrics(c);
    if (text) out.embeddedLyrics = text;

    if (withCover) {
      const pic = (c.picture || [])[0];
      out.cover = pic
        ? `data:${pic.format || 'image/jpeg'};base64,${Buffer.from(pic.data).toString('base64')}`
        : await sidecarCover(file);
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  }
  return out;
}

const TR_SIDECAR = ['.zh.lrc', '.zh-CN.lrc', '.trans.lrc', '.tlyric.lrc'];
async function findLyricSidecars(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  let names = [];
  try { names = await fsp.readdir(dir); } catch {}
  const lower = new Map();
  const mainKey = base.toLowerCase() + '.lrc';
  let mainName;
  for (const name of names) {
    const key = name.toLowerCase();
    if (!mainName && key === mainKey) mainName = name;
    lower.set(key, name);
  }
  // 原词优先目录中首个同名文件，目录枚举失败时仍尝试精确文件名。
  let side = null, trSide = null;
  const candidates = [base + '.lrc'];
  if (mainName) candidates.unshift(path.join(dir, mainName));
  for (const candidate of candidates) {
    const p = path.isAbsolute(candidate) ? candidate : path.join(dir, candidate);
    try { if ((await fsp.stat(p)).isFile()) { side = p; break; } } catch {}
  }
  for (const suf of TR_SIDECAR) {
    const hit = lower.get((base + suf).toLowerCase());
    if (!hit) continue;
    const p = path.join(dir, hit);
    try { if ((await fsp.stat(p)).isFile()) { trSide = p; break; } } catch {}
  }
  return { side, trSide };
}

async function scanFolder(dir, acc = [], onError = null) {
  let list = [];
  try { list = await fsp.readdir(dir, { withFileTypes: true }); }
  catch { onError?.(dir); return acc; }
  for (const d of list) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) await scanFolder(full, acc, onError);
    else if (AUDIO_EXT.has(path.extname(d.name).toLowerCase())) acc.push(full);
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
  try { return !(await fsp.stat(file)).isFile(); }
  catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
}

async function syncWatchDirs(dirs, known) {
  const roots = normalizeWatchDirs(dirs);
  const previous = new Map();
  for (const [file, info] of Object.entries(known || {})) {
    if (isLocalAudioPath(file)) previous.set(localPathKey(path.resolve(file)), { file, info });
  }
  const found = new Map();
  const unreadable = new Set();
  for (const root of roots) {
    const files = await scanFolder(root, [], dir => unreadable.add(dir));
    for (const file of files) found.set(localPathKey(file), file);
  }

  const added = [], updated = [], removedPaths = [];
  let skipped = 0;
  await mapLimit([...found], 6, async ([key, file]) => {
    const st = await fsp.stat(file).catch(() => null);
    if (!st?.isFile()) return;
    const old = previous.get(key);
    if (old?.info?.mtimeMs === Math.round(st.mtimeMs) && old.info.size === st.size) {
      skipped++;
      return;
    }
    const track = await readTrack(file, false, st);
    if (old) track.path = old.file;
    (old ? updated : added).push(track);
  });

  const available = roots.filter(dir => !unreadable.has(dir));
  const candidates = [];
  await mapLimit([...previous], 6, async ([key, { file }]) => {
    if (found.has(key) || !available.some(dir => isInsideDir(key, localPathKey(dir)))) return;
    for (const dir of unreadable) if (isInsideDir(key, localPathKey(dir))) return;
    if (await missingLocalFile(file)) candidates.push({ key, file });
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
  isLocalAudioPath,
  getMM,
  clearDirCoverCache,
  sidecarCover,
  pickLyrics,
  readTrack,
  findLyricSidecars,
  scanFolder,
  mapLimit,
  normalizeWatchDirs,
  missingLocalFile,
  syncWatchDirs
};
