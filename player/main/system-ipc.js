'use strict';

const { app, ipcMain, dialog, shell, net, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { fileURLToPath } = require('node:url');
const ne = require('../netease');
const bil = require('../bilibili');
const upmeta = require('../upstream-meta');
const { createUpdater } = require('../updater');
const { readJSON, writeJSON, writeJSONAsync, calcDirStats, cleanDirContents } = require('../storage');
const { DEFAULT_KEY_MAP, DEFAULT_DLYR_STYLE, normalizeKeyMap, normalizeDlyrStyle } = require('../renderer/settings-m7');
const { createAudioExclusive } = require('../audio-exclusive');
const { createExclusiveStreamProxy } = require('../exclusive-proxy');
const { upstreamLyricLrc, parseLRC, parseYRC } = require('../core/lyrics.js');
const { isCueTrackPath } = require('../core/cue.js');
const themeCore = require('../core/theme.js');
const {
  PLAYLIST_JSON_EXT, normalizePlaylistFileItems, encodePlaylist, decodePlaylist, normalizeUserLists,
  normalizeBilLyricBinding, normalizeBilLyricBindings, bilLyricBindingFor,
  normalizeLyricBinding, normalizeLyricBindings, lyricBindingFor, textField
} = require('../core/playlist-codec.js');
const {
  AUDIO_EXT, localPathKey, isCueFile, isLocalAudioPath, getMM, clearDirCoverCache, pickLyrics, readTrack,
  resolveCueTrackInfo, findLyricSidecars, scanFolder, scanLocalTracks, mapLimit, normalizeWatchDirs, missingLocalFile, syncWatchDirs
} = require('./local-library');
const { isNeKey, isBilKey } = require('./protocols');

const peqCore = require('../core/peq');
const DEFAULT_SETTINGS = {
  peq: peqCore.DEFAULT_PEQ_CONFIG,
  theme: 'auto', glassStyle: 'frosted', volume: 0.78, shuffle: false, repeat: 'off', sinkId: '', muted: false,
  customTheme: { ...themeCore.DEFAULT_CUSTOM_THEME },
  lat: 31.2304, lon: 121.4737, city: '上海', globalKeys: true,
  quality: 'exhigh',           // 网易云音质档位：standard / higher / exhigh / lossless / hires
  lyricTrans: true,            // 歌词翻译默认显示；没有译文的歌不受影响
  wholeLineLrc: true,
  lyricOffsets: {},            // 每首歌独立歌词时间偏移（秒），按 track.path 键存
  bilAutoLyric: true, bilLyricBindings: {}, lyricBindings: {},
  closeAction: 'exit',         // 点击关闭按钮行为：exit 直接退出 / tray 最小化到系统托盘
  taskbarProgress: true,       // 任务栏图标播放进度条
  lowMotion: false,            // 省电 / 低动效模式（关闭非激活歌词模糊与大半径玻璃滤镜）
  dlyrLocked: false,           // 桌面悬浮歌词鼠标穿透锁定
  dlyrBounds: null,            // 桌面悬浮歌词上次位置与尺寸
  dlyrStyle: DEFAULT_DLYR_STYLE,
  keyMap: DEFAULT_KEY_MAP,
  usbExclusive: false,         // WASAPI USB 独占输出开关（Phase 1+2：本地与在线直通）
  exclusiveDeviceId: '',       // WASAPI 独占输出目标端点 ID（空串=默认输出端点）
  gapless: false,              // Phase 3：原生双解码缓冲无缝播放开关（同采样率零间隙衔接）
  rgTargetLufs: -18, crossfadeSec: 0, fadeOnPause: true, crossfadeSameAlbumGapless: true,
  deviceProfilesEnabled: true, deviceSafeVolumeCap: true, deviceSafeVolumeMax: 0.45, deviceProfiles: {},
  replayGain: 'off', rgPreamp: 0, rgBypassBitPerfect: true,
  watchDirs: [], autoSyncDirs: true,
  autoSourceFallback: false,
  backupIncludeStats: true
};

const BIL_LYRIC_SOURCES = ['netease', 'qqapp'];
const BIL_LYRIC_TTL = 7 * 24 * 60 * 60 * 1000;
const BIL_AUTO_LYRIC_TTL = 30 * 60 * 1000;
const BIL_LYRIC_CACHE_MAX = 64;

/* ---------------- 歌单文件 ---------------- */
const PLAYLIST_FILTERS = [
  { name: 'Nckik 跨源歌单', extensions: ['nckik-pl.json'] },
  { name: 'M3U8 播放列表', extensions: ['m3u8'] }
];
const playlistPaths = {
  fileURLToPath: id => fileURLToPath(id),
  resolveRelative: (filePath, id) => path.resolve(path.dirname(filePath), id),
  basename: id => path.win32.parse(path.basename(id)).name
};
const ipcResultError = (e, code) => ({
  ok: false, error: { code: e?.code || code, message: e?.message || String(e) }
});

/* 先写完所有临时文件，再用同目录重命名发布，读取方始终只看到完整的文件。 */
async function writeTextFiles(files) {
  const pending = [];
  const published = [];
  try {
    for (const [filePath, text] of files) {
      const tmp = path.join(path.dirname(filePath), '.nckik-' + randomUUID() + '.tmp');
      const file = await fsp.open(tmp, 'wx');
      pending.push([tmp, filePath]);
      try { await file.writeFile(text, 'utf8'); }
      finally { await file.close(); }
    }
    for (const [tmp, filePath] of pending.slice(0, -1)) {
      const old = await fsp.readFile(filePath).catch(e => {
        if (e.code !== 'ENOENT') throw e;
        return null;
      });
      await fsp.rename(tmp, filePath);
      published.push([filePath, old]);
    }
    await fsp.rename(...pending.at(-1));
  } catch (e) {
    // 原词发布失败时还原先发布的译文，保留重试前的两份歌词。
    for (const [filePath, old] of published.reverse()) {
      if (old === null) await fsp.unlink(filePath);
      else await writeTextFiles([[filePath, old]]);
    }
    throw e;
  } finally {
    await Promise.all(pending.map(([tmp]) => fsp.unlink(tmp).catch(() => {})));
  }
}

function normalizeSettings(s) {
  const st = { ...DEFAULT_SETTINGS, ...s };
  st.peq = peqCore.normalizePeqConfig(st.peq);
  Object.assign(st, require('../core/playback-fade').normalizeFadeSettings(st));
  st.crossfadeSec = Math.round(st.crossfadeSec);
  st.rgTargetLufs = st.rgTargetLufs === -14 ? -14 : -18;
  st.deviceProfilesEnabled = st.deviceProfilesEnabled !== false;
  st.deviceSafeVolumeCap = st.deviceSafeVolumeCap !== false;
  st.deviceSafeVolumeMax = Number.isFinite(st.deviceSafeVolumeMax)
    ? Math.min(1, Math.max(0.15, st.deviceSafeVolumeMax)) : 0.45;
  st.deviceProfiles = require('../core/device-profiles').normalizeDeviceProfiles(st.deviceProfiles, st.peq.devicePresets);
  for (const [name, profile] of Object.entries(st.deviceProfiles)) {
    if (profile.peqPresetId) st.peq.devicePresets[peqCore.deviceName(name)] = profile.peqPresetId;
  }
  st.peq = peqCore.normalizePeqConfig(st.peq);
  st.glassStyle = themeCore.normalizeGlassStyle(st.glassStyle);
  st.watchDirs = normalizeWatchDirs(st.watchDirs);
  st.keyMap = normalizeKeyMap(st.keyMap);
  st.dlyrStyle = normalizeDlyrStyle(st.dlyrStyle);
  st.customTheme = themeCore.normalizeCustomTheme(st.customTheme);
  st.autoSourceFallback = Boolean(st.autoSourceFallback);
  st.backupIncludeStats = st.backupIncludeStats !== false;
  st.bilAutoLyric = st.bilAutoLyric !== false;
  st.bilLyricBindings = normalizeBilLyricBindings(st.bilLyricBindings);
  st.lyricBindings = normalizeLyricBindings(st.lyricBindings, { allowLocalPath: true });
  return st;
}

function createSystemIpc(ctx) {
  const { baseDir, appVersion: APP_VERSION, logCrash, cache, defaultCacheDir, startupCacheDir, getConfiguredCacheDir } = ctx;
  const { userDir, settingsPath, libraryPath, userListsPath, playPosPath, cacheConfigPath } = ctx.paths;
  const scanState = { busy: false, abort: false };

  /* ---------------- 持久化（实现见 storage.js） ---------------- */
  function readPlayPosFile() {
    try {
      const raw = JSON.parse(fs.readFileSync(playPosPath, 'utf8'));
      if (raw && typeof raw === 'object' && typeof raw.id === 'string' && raw.id) return raw;
    } catch {}
    return null;
  }

  let cachedPlaybackSettings = null;
  function playbackSettings() {
    return cachedPlaybackSettings || readJSON(settingsPath, {}) || {};
  }
  function refreshPlaybackSettings(s) {
    cachedPlaybackSettings = {
      upstream: s?.upstream || {},
      dlyrBounds: s?.dlyrBounds || null,
      bilLyricBindings: normalizeBilLyricBindings(s?.bilLyricBindings),
      lyricBindings: normalizeLyricBindings(s?.lyricBindings, { allowLocalPath: true })
    };
  }

  function applySavedSettings(s) {
    refreshPlaybackSettings(s);
    // 音质档位不只是界面开关：neaudio / upaudio / 回环微代理在解析地址时共用主进程这一份。
    if (s && s.quality) ctx.protocols.setGlobalQuality(s.quality);
    if (s && (s.closeAction === 'tray' || s.closeAction === 'exit')) ctx.closeAction = s.closeAction;
  }

  const bilBoundLyrics = new Map();
  const bilAutoLyrics = new Map();
  let bilCacheRevision = 0;
  let bilDiskQueue = Promise.resolve();

  function cachedBilLyric(entries, key, ttl, load) {
    const hit = entries.get(key);
    entries.delete(key);
    if (hit && (hit.pending || Date.now() - hit.at < ttl)) {
      entries.set(key, hit);
      return hit.pending || hit.value;
    }
    const revision = bilCacheRevision;
    const entry = {};
    entry.pending = Promise.resolve().then(() => load(revision)).catch(() => null).then(result => {
      delete entry.pending;
      if (result) Object.assign(entry, result);
      else if (entries.get(key) === entry) entries.delete(key);
      return result?.value;
    });
    entries.set(key, entry);
    if (entries.size > BIL_LYRIC_CACHE_MAX) entries.delete(entries.keys().next().value);
    return entry.pending;
  }

  function bilLyricFile(key) {
    const name = createHash('sha256').update(key).digest('hex') + '.json';
    return path.join(getConfiguredCacheDir(), 'bil-lyrics', name);
  }

  async function readBilLyricFile(key) {
    try {
      await bilDiskQueue;
      const row = JSON.parse(await fsp.readFile(bilLyricFile(key), 'utf8'));
      if (Number.isFinite(row.at) && Date.now() - row.at < BIL_LYRIC_TTL && validBilLyric(row.value)) return row;
    } catch { /* 缓存不可读时重新获取歌词。 */ }
  }

  function writeBilLyricFile(key, row, revision) {
    const file = bilLyricFile(key);
    bilDiskQueue = bilDiskQueue.then(async () => {
      if (revision !== bilCacheRevision) return;
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await writeTextFiles([[file, JSON.stringify(row)]]);
    }).catch(() => {});
  }

  function clearBilLyricCache(dirs) {
    ++bilCacheRevision;
    bilBoundLyrics.clear();
    bilAutoLyrics.clear();
    // 等待已开始的写入，防止清理后旧请求把缓存写回来。
    bilDiskQueue = bilDiskQueue.then(() => Promise.all([...dirs].map(dir => cleanDirContents(path.join(dir, 'bil-lyrics')))));
    return bilDiskQueue;
  }

  function validBilLyric(ly) {
    return parseLRC(textField(ly?.text)).length > 0 || parseYRC(textField(ly?.yrc)).length > 0;
  }

  // 全来源通用配词记忆查询与缓存拉取（优先于原生歌词，B 站沿用原有文案以兼容既有测试）
  async function readBoundLyric(file, meta, isBilTrack) {
    if (meta?.ignoreBinding === true) return null;
    const saved = playbackSettings();
    const binding = normalizeLyricBinding(meta?.binding)
      || normalizeLyricBinding(lyricBindingFor(saved.lyricBindings, file))
      || (isBilTrack ? normalizeBilLyricBinding(bilLyricBindingFor(saved.bilLyricBindings, file)) : null);
    if (!binding) return null;
    if (binding.disabled) {
      return {
        text: '', tr: '', yrc: '', source: '',
        note: isBilTrack ? '已关闭该视频的在线歌词 · 可点下方手动匹配' : '已清除该曲目的配词 · 可点下方手动匹配或恢复默认',
        bilState: 'disabled'
      };
    }
    if (!binding.key) return null;
    const { key } = binding;
    const ly = await cachedBilLyric(bilBoundLyrics, key, BIL_LYRIC_TTL, async revision => {
      const cached = await readBilLyricFile(key);
      if (cached) return cached;
      const result = await ctx.sourceRegistry.fetchLyricCandidate(key, { sources: BIL_LYRIC_SOURCES });
      if (!result.ok || !validBilLyric(result)) return null;
      const row = { at: Date.now(), value: {
        text: textField(result.text), yrc: textField(result.yrc), tr: textField(result.tr), ...(result.roma ? { roma: textField(result.roma) } : {}), source: textField(result.source)
      } };
      writeBilLyricFile(key, row, revision);
      return row;
    });
    if (!ly) return { text: '', source: '', note: '已绑定的在线歌词暂不可用，可重新匹配' };
    return {
      text: textField(ly.text), yrc: textField(ly.yrc), tr: binding.saveTr ? textField(ly.tr) : '', ...(ly.roma ? { roma: textField(ly.roma) } : {}),
      source: (binding.sourceLabel || textField(ly.source) || '在线') + ' · 已绑定',
      bilState: 'bound', boundKey: binding.key
    };
  }

  async function readAutoMatchedLyric(file, meta, isBilTrack) {
    if (meta?.autoMatch !== true || !meta.title) return null;
    return cachedBilLyric(bilAutoLyrics, file, BIL_AUTO_LYRIC_TTL, async revision => {
      let result;
      try {
        result = await ctx.sourceRegistry.matchBilibiliLyric({ title: meta.title, artist: meta.artist, duration: meta.duration });
      } catch {}
      const at = Date.now();
      if (result?.matched) {
        const { key, text, yrc, tr, source, providerLabel } = result;
        writeBilLyricFile(key, { at, value: { text, yrc, tr, source: providerLabel } }, revision);
        return { at, value: { text, yrc, tr, source, bilState: 'auto', matchedKey: key } };
      }
      if (!isBilTrack) return null;
      return { at, value: { text: '', source: '', note: '未自动匹配到合适歌词 · 可点击在线匹配歌词', bilState: 'none' } };
    });
  }

  async function readBilibiliLyric(file, meta) {
    const bound = await readBoundLyric(file, meta, true);
    if (bound) return bound;
    const auto = await readAutoMatchedLyric(file, meta, true);
    if (auto) return auto;
    return { text: '', source: '', note: '哔哩哔哩视频暂无歌词 · 可在线匹配' };
  }

  /* ---------------- 软件缓存目录管理（自定义位置 / 体积统计 / 清理） ---------------- */
  async function buildCacheInfo() {
    const dir = getConfiguredCacheDir();
    const { configuredDir } = cache;
    const isCustom = !!configuredDir && path.resolve(configuredDir) !== path.resolve(defaultCacheDir);
    const pendingRestart = path.resolve(dir) !== path.resolve(startupCacheDir);
    const stCur = await calcDirStats(dir);
    const stActive = pendingRestart ? await calcDirStats(startupCacheDir) : { bytes: 0, files: 0 };
    return {
      ok: true,
      dir,
      activeDir: startupCacheDir,
      defaultDir: defaultCacheDir,
      isCustom,
      pendingRestart,
      bytes: stCur.bytes + stActive.bytes,
      files: stCur.files + stActive.files
    };
  }

  async function applyCacheDir(rawDir) {
    const input = String(rawDir || '').trim();
    if (!input) {
      return { ok: false, error: { code: 'CACHE_BAD_DIR', message: '请选择有效的文件夹路径' } };
    }
    const resolved = path.resolve(input);
    try {
      await fsp.mkdir(resolved, { recursive: true });
      const probe = path.join(resolved, `.nckik-write-${process.pid}-${Date.now()}.tmp`);
      await fsp.writeFile(probe, 'ok');
      await fsp.unlink(probe);
      await fsp.mkdir(path.join(resolved, 'http'), { recursive: true });
      await fsp.mkdir(path.join(resolved, 'updates'), { recursive: true });
    } catch (e) {
      return { ok: false, error: { code: 'CACHE_NOT_WRITABLE', message: '该目录不可写入：' + ((e && e.message) || e) } };
    }
    const sameDefault = resolved.toLowerCase() === path.resolve(defaultCacheDir).toLowerCase();
    const previous = path.resolve(getConfiguredCacheDir());
    cache.configuredDir = sameDefault ? '' : resolved;
    if (previous !== resolved) await clearBilLyricCache(new Set([previous, resolved]));
    await writeJSONAsync(cacheConfigPath, { cacheDir: cache.configuredDir }, true);
    return buildCacheInfo();
  }

  function registerLibraryIpc() {
    const { send } = ctx.windowShell;

    ipcMain.handle('dialog:files', async () => {
      if (!ctx.win || ctx.win.isDestroyed()) return [];
      const r = await dialog.showOpenDialog(ctx.win, {
        title: '选择音乐文件', properties: ['openFile', 'multiSelections'],
        filters: [{ name: '音频', extensions: [...AUDIO_EXT].map(e => e.slice(1)).concat('cue') }]
      });
      return r.canceled ? [] : r.filePaths;
    });

    ipcMain.handle('dialog:folder', async () => {
      if (!ctx.win || ctx.win.isDestroyed()) return [];
      const r = await dialog.showOpenDialog(ctx.win, { title: '选择音乐文件夹', properties: ['openDirectory'] });
      return r.canceled ? [] : r.filePaths;
    });

    ipcMain.handle('playlist:export', async (_e, arg) => {
      if (!ctx.win || ctx.win.isDestroyed()) return { ok: true, canceled: true };
      try {
        if (!Array.isArray(arg?.items)) throw new Error('歌单曲目格式无效');
        const items = normalizePlaylistFileItems(arg.items);
        const r = await dialog.showSaveDialog(ctx.win, {
          title: '导出播放列表', defaultPath: '播放列表', filters: PLAYLIST_FILTERS
        });
        if (r.canceled || !r.filePath) return { ok: true, canceled: true };
        let filePath = r.filePath;
        const format = /\.m3u8$/i.test(filePath) ? 'm3u8' : 'json';
        if (format === 'json' && !filePath.toLowerCase().endsWith(PLAYLIST_JSON_EXT)) filePath += PLAYLIST_JSON_EXT;
        await writeTextFiles([[filePath, encodePlaylist(items, format)]]);
        return { ok: true, filePath, count: items.length, format };
      } catch (e) { return ipcResultError(e, 'E_PLAYLIST_EXPORT'); }
    });

    ipcMain.handle('playlist:import', async () => {
      if (!ctx.win || ctx.win.isDestroyed()) return { ok: true, canceled: true };
      try {
        const r = await dialog.showOpenDialog(ctx.win, {
          title: '导入播放列表', properties: ['openFile'],
          filters: [PLAYLIST_FILTERS[0], { name: 'M3U 播放列表', extensions: ['m3u8', 'm3u'] }]
        });
        if (r.canceled || !r.filePaths?.length) return { ok: true, canceled: true };
        const [filePath] = r.filePaths;
        const format = filePath.toLowerCase().endsWith(PLAYLIST_JSON_EXT) ? 'json' : 'm3u8';
        if (format === 'm3u8' && !/\.m3u8?$/i.test(filePath)) throw new Error('不支持这种歌单格式');
        const items = decodePlaylist(await fsp.readFile(filePath, 'utf8'), format, filePath, playlistPaths);
        return { ok: true, items, format, filePath };
      } catch (e) { return ipcResultError(e, 'E_PLAYLIST_IMPORT'); }
    });

    ipcMain.handle('scan:cancel', () => { scanState.abort = true; return true; });

    ipcMain.handle('lib:scan', async (_e, { files = [], dirs = [] } = {}) => {
      if (scanState.busy) return [];
      scanState.busy = true;
      scanState.abort = false;
      try {
        const all = new Map();
        const add = (file, stat = null) => {
          const key = localPathKey(file);
          if (stat || !all.has(key)) all.set(key, [file, stat]);
        };
        // 拖进来的路径可能是文件也可能是目录，两种都收。
        for (const f of files) {
          if (scanState.abort) return [];
          try {
            const full = path.resolve(f);
            if (isCueTrackPath(full)) { add(full); continue; }
            const st = await fsp.stat(full);
            if (st.isDirectory()) {
              for (const file of await scanFolder(full, [], null, true)) add(file);
            } else if (st.isFile() && (isCueFile(full) || isLocalAudioPath(full))) add(full, st);
          } catch {}
        }
        for (const d of dirs) {
          if (scanState.abort) return [];
          for (const file of await scanFolder(path.resolve(d), [], null, true)) add(file);
        }
        const list = [...all.values()];
        let done = 0;
        send('scan:progress', { done: 0, total: list.length });
        return await scanLocalTracks(list, () => {
          done++;
          if (done % 8 === 0 || done === list.length) send('scan:progress', { done, total: list.length });
        }, () => scanState.abort);
      } finally {
        scanState.busy = false;
      }
    });

    ipcMain.handle('lib:syncDirs', (_e, { dirs, known } = {}) => {
      if (!known || typeof known !== 'object' || Array.isArray(known)) {
        const library = readJSON(libraryPath, []);
        known = Object.fromEntries((Array.isArray(library) ? library : [])
          .filter(t => isLocalAudioPath(t?.path))
          .map(t => [t.path, {
            mtimeMs: t.mtimeMs, size: t.size, cueMtimeMs: t.cueMtimeMs, cueSize: t.cueSize, audioFile: t.audioFile
          }]));
      }
      return syncWatchDirs(dirs, known);
    });

    ipcMain.handle('lib:pruneMissing', async (_e, paths) => {
      const local = [...new Set((Array.isArray(paths) ? paths : []).filter(isLocalAudioPath))];
      const missing = [];
      await mapLimit(local, 6, async file => {
        if (await missingLocalFile(file)) missing.push(file);
      });
      return { ok: true, missing, checked: local.length };
    });

    const tags = require('./tag-writer');
    const { nativeImage } = require('electron');
    const { parseCueTrackPath } = require('../core/cue');
    const handleTags = (channel, action) => ipcMain.handle('tags:' + channel, async (_event, ...args) => {
      try { return await action(...args); }
      catch (e) { return { ok: false, error: e.message }; }
    });
    handleTags('cover', async () => {
      const result = await dialog.showOpenDialog(ctx.win, { title: '选择专辑封面', properties: ['openFile'],
        filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
      if (result.canceled) return { ok: false, canceled: true };
      const file = result.filePaths[0];
      if (!/\.(jpe?g|png|webp)$/i.test(file) || (await fsp.stat(file)).size > 4194304) throw Error('请选择 4 MB 以内的 JPEG、PNG 或 WebP');
      const data = await fsp.readFile(file);
      if (data.length > 4194304) throw Error('图片超过 4 MB');
      // WebP 交给 Chromium 解码，避免依赖系统图片编解码器。
      if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
        return { ok: true, dataUrl: 'data:image/webp;base64,' + data.toString('base64') };
      }
      if (nativeImage.createFromBuffer(data).isEmpty()) throw Error('无法解码图片');
      return { ok: true, dataUrl: 'data:image/' + (data[0] === 137 ? 'png' : 'jpeg') + ';base64,' + data.toString('base64') };
    });
    handleTags('read', async file => {
      const cue = parseCueTrackPath(file);
      await tags.validate(cue?.cuePath || file, !!cue);
      const track = cue ? await resolveCueTrackInfo(file) : null;
      if (cue && !track) throw Error('CUE 分轨或关联音频不可用');
      const { common } = await (await getMM()).parseFile(track?.audioFile || file);
      const pic = common.picture?.find(p => p.type === 'Cover (front)') || common.picture?.[0];
      const image = pic && nativeImage.createFromBuffer(Buffer.from(pic.data));
      const { text, tr } = pickLyrics(common, true);
      let writable = !cue && tags.canWrite(file);
      if (writable) await fsp.access(file, fs.constants.W_OK).catch(() => { writable = false; });
      return { ok: true, writable, reason: cue ? tags.unsupportedCue : writable ? '' : '此文件暂不支持写回',
        title: track?.title ?? common.title ?? '', artist: track?.artist ?? common.artist ?? '',
        album: track?.album ?? common.album ?? '', year: track?.year ?? common.year ?? '',
        trackNumber: track?.trackNumber ?? common.track?.no ?? '', lyrics: cue ? '' : text, tr: cue ? '' : tr,
        cover: image && !image.isEmpty() ? image.resize({ width: 144 }).toDataURL() : '' };
    });
    handleTags('export', tags.exportLrcFile);
    handleTags('write', async (file, patch) => {
      await tags.writeTrackTags(file, patch);
      clearDirCoverCache();
      const track = await readTrack(file);
      const list = readJSON(libraryPath, []);
      const old = Array.isArray(list) && list.find(t => t?.path && localPathKey(t.path) === localPathKey(file));
      if (old && !track.error) {
        delete old.embeddedLyrics;
        Object.assign(old, track);
        delete old.error;
        delete old.cover;
        await writeJSONAsync(libraryPath, list, false);
      }
      return { ok: true, track };
    });

    ipcMain.handle('track:detail', async (_e, file) => {
      // 远程音源的封面/时长在搜索与详情阶段已经拿到，没有本地文件可解析
      if (isNeKey(file)) return { source: 'netease' };
      if (isBilKey(file) || (typeof file === 'string' && file.startsWith('bil:'))) return { source: 'bilibili' };
      if (isCueTrackPath(file)) {
        const track = await resolveCueTrackInfo(file).catch(() => null);
        if (!track) return { error: 'CUE 分轨或关联音频不可用' };
        const { cover } = await readTrack(track.audioFile, true);
        const indexed = readJSON(libraryPath, []).find(t => t.path === file);
        const valid = indexed?.rg?.tg != null && indexed.mtimeMs === track.mtimeMs
          && indexed.cueMtimeMs === track.cueMtimeMs && indexed.audioFile === track.audioFile;
        return { ...track, path: file, duration: track.endSec - track.startSec, cover,
          rg: valid ? indexed.rg : track.rg };
      }
      return readTrack(file, true);
    });
  }

  function registerSettingsIpc() {
    ipcMain.handle('track:lyric', async (_e, file, meta) => {
      const isBilTrack = typeof file === 'string' && file.startsWith('bil:');
      if (isBilTrack) {
        return readBilibiliLyric(file, meta);
      }
      const isOnlineTrack = typeof file === 'string' && (/^(kg|qq):/.test(file) || isNeKey(file));
      if (isOnlineTrack) {
        // 在线来源优先命中持久化配词记忆（含手动绑定与清除记录）
        const remembered = await readBoundLyric(file, meta, false);
        if (remembered) return remembered;
      }

      let baseResult;
      /* 上游曲目（kg:<hash> / qq:<mid>）的歌词同样在这里返回，
       * 渲染层不用为「歌词从哪来」分叉。 */
      if (typeof file === 'string' && /^(kg|qq):/.test(file)) {
        try {
          const upstream = await ctx.sources.upstreamMetaOf(file, '', { needCover: false });
          const text = upstreamLyricLrc(upstream.lyric);
          /* 译文与原文同形（都是 LRC 文本），渲染层用既有的 mergeTranslation 按时间轴对齐 */
          const tr = upstreamLyricLrc(upstream.trans);
          baseResult = { text, tr, source: file.slice(0, 2) === 'kg' ? '酷狗' : 'QQ 音乐', note: text ? '' : '这首歌上游没有提供歌词' };
        } catch (e) {
          baseResult = { text: '', source: '', note: String((e && e.message) || e) };
        }
      } else if (isNeKey(file)) {
        try { baseResult = await ne.lyric(Number(file.slice(3))); }
        catch (e) { baseResult = { text: '', source: '', note: String((e && e.message) || e) }; }
      } else {
        // 本地曲目：若用户明确清除配词则直接生效；否则优先读同目录旁挂 .lrc，缺失时再回落到跨端持久化绑定
        const saved = playbackSettings();
        const localBinding = meta?.ignoreBinding === true ? null : (
          normalizeLyricBinding(meta?.binding)
          || normalizeLyricBinding(lyricBindingFor(saved.lyricBindings, file))
        );
        if (localBinding?.disabled) {
          return {
            text: '', tr: '', yrc: '', source: '',
            note: '已清除该曲目的配词 · 可点下方手动匹配或恢复默认',
            bilState: 'disabled'
          };
        }
        const cue = isCueTrackPath(file) ? await resolveCueTrackInfo(file).catch(() => null) : null;
        if (!cue && isCueTrackPath(file)) return { text: '', source: '', note: 'CUE 分轨或关联音频不可用' };
        const { side, trSide } = await findLyricSidecars(cue?.cueFile || file, cue);
        const readTr = async () => {
          if (!trSide) return '';
          try { return await fsp.readFile(trSide, 'utf8'); } catch { return ''; }
        };
        if (side) {
          try {
            baseResult = { text: await fsp.readFile(side, 'utf8'), tr: await readTr(), source: path.basename(side) };
          } catch {}
        }
        if (!meta?.localOnly && !baseResult && localBinding?.key) {
          const bound = await readBoundLyric(file, meta, false);
          if (bound) return bound;
        }
        if (!baseResult) {
          // 只取歌词：不解析封面、不读时长，比整条 readTrack 轻得多
          try {
            const mm = await getMM();
            const parsedMeta = await mm.parseFile(cue?.audioFile || file, { duration: false, skipCovers: true });
            const { text, tr } = pickLyrics(parsedMeta.common, true);
            baseResult = { text, tr, source: text ? '内嵌' : '' };
          } catch { baseResult = { text: '', source: '' }; }
        }
      }
      if (meta?.localOnly || validBilLyric(baseResult)) return baseResult;
      const auto = await readAutoMatchedLyric(file, meta, false);
      return auto || baseResult;
    });

    ipcMain.handle('settings:get', () => {
      const st = normalizeSettings(readJSON(settingsPath, {}, require('./collection-delta').settingsIntact));
      const sep = readPlayPosFile();
      if (sep) {
        const curAt = (st.playPos && Number(st.playPos.at)) || 0;
        const sepAt = Number(sep.at) || 0;
        if (!st.playPos || sepAt >= curAt) st.playPos = sep;
      }
      return st;
    });

    ipcMain.handle('settings:set', async (_e, s) => {
      applySavedSettings(s);
      await writeJSONAsync(settingsPath, normalizeSettings(s), true);
      return true;
    });

    ipcMain.on('playpos:set', (_e, pos) => {
      const clean = (pos && typeof pos === 'object' && typeof pos.id === 'string' && pos.id)
        ? { id: pos.id, index: Number.isInteger(pos.index) ? pos.index : undefined, t: Number(pos.t) || 0, at: Number(pos.at) || Date.now() }
        : null;
      writeJSONAsync(playPosPath, clean, false);
    });

    const send = ctx.windowShell?.send || (() => {});
    const pendingDecodes = new Map();
    ipcMain.on?.('loudness:decoded', (event, id, result) => {
      if (event.sender === ctx.win?.webContents) pendingDecodes.get(id)?.(result);
    });
    const lockedWrites = new Map();
    ipcMain.on?.('loudness:retried', (event, id, ok) => {
      if (event.sender === ctx.win?.webContents) lockedWrites.get(id)?.(ok === true);
    });
    const scanner = require('./loudness-scanner').createScanner({
      exe: path.join((app?.isPackaged ? process.resourcesPath : baseDir) || path.join(__dirname, '..'), 'bin', 'nckik-audio.exe'),
      progress: state => {
        if (state.status === 'running') send('loudness:progress', state);
      },
      update: patch => send('loudness:update', patch),
      // 原生独占播放可能持有文件句柄。仅在重命名被拒时让渲染端释放并恢复播放。
      retryLocked: (file, tags) => new Promise((resolve, reject) => {
        const id = randomUUID();
        const finish = ok => {
          lockedWrites.delete(id);
          clearTimeout(timer);
          if (ok) resolve();
          else reject(Error('文件被占用'));
        };
        const timer = setTimeout(() => finish(false), 30000);
        lockedWrites.set(id, finish);
        send('loudness:retry', { id, file, tags });
      }),
      fallback: (track, signal) => new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const id = randomUUID();
        const abort = () => {
          pendingDecodes.delete(id);
          send('loudness:abort', id);
          reject(signal.reason);
        };
        pendingDecodes.set(id, result => {
          signal.removeEventListener('abort', abort);
          pendingDecodes.delete(id);
          if (Array.isArray(result?.blockEnergies)) resolve(result);
          else reject(Error('解码失败'));
        });
        signal.addEventListener('abort', abort, { once: true });
        const file = isCueTrackPath(track.path) ? track.audioFile : track.path;
        if (!isLocalAudioPath(file)) return pendingDecodes.get(id)(null);
        fsp.readFile(file, { signal }).then(bytes => {
          if (!signal.aborted) send('loudness:decode', { id, bytes,
            startSec: track.startSec, endSec: track.endSec, rate: track.sampleRate });
        }).catch(() => pendingDecodes.get(id)?.(null));
      })
    });
    ipcMain.handle('loudness:cancel', (_, id) => scanner.cancel(id));
    ipcMain.handle('loudness:scan', async (_, options = {}) => {
      const list = readJSON(libraryPath, []);
      const before = new Map(list.map(t => [t.path, t.rg]));
      const target = options.target ?? readJSON(settingsPath, {})?.rgTargetLufs;
      const result = await scanner.scan(list, { ...options, target });
      const changes = new Map(list.filter(t => before.get(t.path) !== t.rg).map(t => [t.path, t]));
      if (changes.size) {
        const latest = readJSON(libraryPath, []);
        for (const track of latest) {
          const updated = changes.get(track.path);
          if (updated) Object.assign(track, { rg: updated.rg, size: updated.size, mtimeMs: updated.mtimeMs });
        }
        await writeJSONAsync(libraryPath, latest, false);
      }
      send('loudness:progress', result);
      return result;
    });
    ipcMain.handle('library:get', () => readJSON(libraryPath, []));
    ipcMain.handle('library:set', async (_e, list) => {
      if (!Array.isArray(list)) return false;
      await writeJSONAsync(libraryPath, list.map(({ cover, ...rest }) => rest), false);
      return true;
    });

    /* 关窗前等待主进程提交最后的快照，覆盖 200ms 防抖窗口内的改动。 */
    ipcMain.on('settings:set-sync', (e, s) => {
      if (s && typeof s === 'object') {
        writeJSON(settingsPath, normalizeSettings(s), true);
        if (s.playPos && typeof s.playPos === 'object' && s.playPos.id) {
          writeJSON(playPosPath, { id: s.playPos.id, index: Number.isInteger(s.playPos.index) ? s.playPos.index : undefined, t: Number(s.playPos.t) || 0, at: Number(s.playPos.at) || Date.now() }, false);
        } else if (s.playPos === null) {
          writeJSON(playPosPath, null, false);
        }
        applySavedSettings(s);
      }
      e.returnValue = true;
    });
    ipcMain.on('library:set-sync', (e, list) => {
      if (Array.isArray(list)) writeJSON(libraryPath, list.map(({ cover, ...rest }) => rest), false);
      e.returnValue = true;
    });
  }

  // 两份文件必须同时成功。与关窗快照共用写入版本，避免旧的防抖任务覆盖新结果。
  function commitCollection({ lists, settings }) {
    require('../storage').writeJSONBatch([
      { path: userListsPath, value: normalizeUserLists(lists) },
      { path: settingsPath, value: normalizeSettings(settings), pretty: true }
    ]);
  }

  function registerListsIpc() {
    const { normalizeStore } = require('../core/favorite-albums');
    const { favoriteAlbumsPath } = ctx.paths;
    const saveAlbums = data => {
      writeJSON(favoriteAlbumsPath, normalizeStore(data), false, true);
      return true;
    };
    ipcMain.handle('favAlbums:get', () => normalizeStore(readJSON(favoriteAlbumsPath, null)));
    ipcMain.handle('favAlbums:set', (_e, data) => saveAlbums(data));
    ipcMain.on('favAlbums:set-sync', (e, data) => {
      try { e.returnValue = saveAlbums(data); }
      catch { e.returnValue = false; }
    });
    // 仅读取专辑内文件的可访问性，不参与曲库清理。
    ipcMain.handle('favAlbums:unavailable', async (_e, paths) => {
      const files = [...new Set((Array.isArray(paths) ? paths : []).filter(isLocalAudioPath))];
      const unavailable = [];
      await mapLimit(files, 6, async file => {
        try {
          const path = isCueTrackPath(file) ? (await resolveCueTrackInfo(file))?.audioFile : file;
          await fsp.access(path, fs.constants.R_OK);
          if (!(await fsp.stat(path)).isFile()) unavailable.push(file);
        } catch { unavailable.push(file); }
      });
      return unavailable;
    });

    ipcMain.handle('lists:get', () => {
      const raw = readJSON(userListsPath, null, require('./collection-delta').listsIntact);
      const lists = normalizeUserLists(raw);
      if (raw?.version === 1) writeJSON(userListsPath, lists, false);
      return lists;
    });
    ipcMain.handle('lists:set', async (_e, data) => {
      await writeJSONAsync(userListsPath, normalizeUserLists(data), false);
      return true;
    });
    ipcMain.on('lists:set-sync', (e, data) => {
      writeJSON(userListsPath, normalizeUserLists(data), false);
      e.returnValue = true;
    });
  }

  function registerAppVersionIpc() {
    ipcMain.handle('app:version', () => APP_VERSION);
  }

  function registerWindowAndSystemIpc() {
    const {
      send, syncMainWindowVisibility, setFullscreen, setMiniMode, checkElevated, registerKeys, clearKeys, thumbar, desktopLyric, appTray
    } = ctx.windowShell;
    const { upResolve, upCache, invalidateUpstreamAudio } = ctx.protocols;

    ipcMain.handle('win:min', () => { if (ctx.win && !ctx.win.isDestroyed()) ctx.win.minimize(); });
    ipcMain.handle('win:max', () => {
      if (!ctx.win || ctx.win.isDestroyed()) return false;
      if (ctx.win.isFullScreen() || ctx.windowShell.isMini) return false;          // 全屏或迷你模式下最大化没有意义，忽略
      if (ctx.win.isMaximized()) ctx.win.unmaximize(); else ctx.win.maximize();
      return ctx.win.isMaximized();
    });
    ipcMain.handle('win:close', () => { if (ctx.win && !ctx.win.isDestroyed()) ctx.win.close(); });
    ipcMain.handle('win:fullscreen', (_e, on) => setFullscreen(!!on));
    ipcMain.handle('win:fullscreen:get', () => !!ctx.win && !ctx.win.isDestroyed() && ctx.win.isFullScreen());
    ipcMain.handle('win:mini', (_e, on) => setMiniMode(!!on));
    ipcMain.handle('win:mini:get', () => ctx.windowShell.isMini);
    ipcMain.on('win:state:request', e => {
      if (ctx.win && !ctx.win.isDestroyed() && e.sender === ctx.win.webContents) syncMainWindowVisibility();
    });
    ipcMain.on('win:progress', (_e, p) => {
      if (!p || typeof p !== 'object') { thumbar.setProgress(-1, 'none'); return; }
      thumbar.setProgress(p.progress, p.mode || 'normal');
    });
    ipcMain.handle('sys:elevation', () => checkElevated());
    ipcMain.handle('tray:info', () => ({ ready: appTray.isReady(), closeAction: ctx.closeAction }));

    /* ---------------- 桌面悬浮歌词 IPC ---------------- */
    ipcMain.handle('dlyr:open', (_e, opts) => desktopLyric.open(opts || {}));
    ipcMain.handle('dlyr:close', () => desktopLyric.close());
    ipcMain.handle('dlyr:toggle', (_e, opts) => desktopLyric.toggle(opts || {}));
    ipcMain.handle('dlyr:lock', (_e, on) => desktopLyric.applyLock(!!on));
    ipcMain.handle('dlyr:get', () => desktopLyric.getState());
    ipcMain.on('dlyr:push', (_e, payload) => { desktopLyric.push(payload); });
    ipcMain.on('dlyr:cmd', (_e, cmd) => {
      if (cmd === 'prev' || cmd === 'toggle' || cmd === 'next') send('player:cmd', cmd);
      else if (cmd === 'font-up' || cmd === 'font-down') send('player:cmd', 'dlyr:' + cmd);
    });

    ipcMain.on('player:state', (_e, st) => {
      thumbar.updatePlayState(st);
      appTray.updateState({
        playing: !!(st && st.playing),
        title: (st && typeof st.title === 'string') ? st.title.trim() : '',
        artist: (st && typeof st.artist === 'string') ? st.artist.trim() : ''
      });
    });

    /* ---------------- WASAPI USB 独占音频后端（nckik-audio.exe 懒启动） ---------------- */
    const audioExclusive = ctx.audioExclusive = createAudioExclusive({
      app,
      baseDir,
      userDir,
      send,
      logCrash
    });
    const exclusiveProxy = ctx.exclusiveProxy = createExclusiveStreamProxy({
      resolvePrivateStream: ctx.privateSources?.resolvePrivateStream,
      getQuality: ctx.protocols.getQuality,
      net,
      ne,
      bil,
      upResolve,
      upCache,
      log: (...a) => console.log('[excl-proxy]', ...a)
    });
    ipcMain.handle('excl:status', () => ({ ...audioExclusive.status(), proxy: exclusiveProxy.status() }));
    ipcMain.handle('excl:devices', () => audioExclusive.listDevices());
    ipcMain.handle('excl:stream-url', (_e, arg) => exclusiveProxy.createStreamUrl(arg?.key, arg?.codec, arg?.quality));
    ipcMain.handle('excl:load', (_e, arg) => audioExclusive.load(arg || {}));
    ipcMain.handle('excl:play', () => audioExclusive.play());
    ipcMain.handle('excl:pause', () => audioExclusive.pause());
    ipcMain.handle('excl:stop', () => audioExclusive.stop());
    ipcMain.handle('excl:seek', (_e, time) => audioExclusive.seek(time));
    ipcMain.handle('excl:volume', (_e, arg = {}) => audioExclusive.setVolume(arg?.volume, arg?.muted, arg?.rgGain, arg?.next, arg?.fadeOnPause));
    ipcMain.handle('excl:peq', (_e, cfg) => audioExclusive.setPeq(cfg));
    ipcMain.handle('excl:queue-next', (_e, arg) => audioExclusive.queueNext(arg || {}));
    ipcMain.handle('excl:clear-next', () => audioExclusive.clearNext());
    ipcMain.handle('excl:telemetry', (_e, enabled) => audioExclusive.setTelemetry(
      enabled === true && !!ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible() && !ctx.win.isMinimized()
    ));

    /* ---------------- 检查更新与播放器内更新（GitHub Releases） ---------------- */
    const updater = createUpdater({
      app,
      net,
      shell,
      userDir,
      getUpdatesDir: () => path.join(getConfiguredCacheDir(), 'updates'),
      sendProgress: (p) => send('upd:progress', p),
      logError: (where, err) => logCrash(where, err)
    });
    ipcMain.handle('upd:check', () => updater.check());
    ipcMain.handle('upd:download', (_e, arg) => updater.download(arg || {}));
    ipcMain.handle('upd:cancel', () => updater.cancel());
    ipcMain.handle('upd:install', (_e, arg) => updater.install(arg || {}));
    ipcMain.handle('upd:open', (_e, url) => updater.openRelease(url));
    ipcMain.handle('upd:reveal', (_e, filePath) => updater.reveal(filePath));

    ipcMain.handle('cache:info', () => buildCacheInfo());
    ipcMain.handle('cache:set', (_e, dir) => applyCacheDir(dir));
    ipcMain.handle('cache:pick', async () => {
      if (!ctx.win || ctx.win.isDestroyed()) return { ok: false, error: { code: 'CACHE_NO_WIN', message: '窗口不可用' } };
      const r = await dialog.showOpenDialog(ctx.win, {
        title: '选择缓存保存位置',
        defaultPath: getConfiguredCacheDir(),
        properties: ['openDirectory', 'createDirectory']
      });
      if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: true, canceled: true };
      return applyCacheDir(r.filePaths[0]);
    });
    ipcMain.handle('cache:reset', async () => {
      const previous = path.resolve(getConfiguredCacheDir());
      cache.configuredDir = '';
      const current = path.resolve(getConfiguredCacheDir());
      if (previous !== current) await clearBilLyricCache(new Set([previous, current]));
      await writeJSONAsync(cacheConfigPath, { cacheDir: '' }, true);
      return buildCacheInfo();
    });
    ipcMain.handle('cache:open', async () => {
      const dir = getConfiguredCacheDir();
      try { await fsp.mkdir(dir, { recursive: true }); } catch {}
      const err = await shell.openPath(dir);
      return err ? { ok: false, error: { code: 'CACHE_OPEN_FAILED', message: err } } : { ok: true, dir };
    });
    ipcMain.handle('cache:clear', async () => {
      const before = await buildCacheInfo();
      try { await session.defaultSession.clearCache(); } catch {}
      try { ctx.sources.clearThumbCache(); } catch {}
      clearDirCoverCache();
      upmeta.clearCache();
      ne.clearCoverCache();
      bil.clearCoverCache();
      invalidateUpstreamAudio();
      const dirs = new Set([path.resolve(getConfiguredCacheDir()), path.resolve(startupCacheDir)]);
      await clearBilLyricCache(dirs);
      for (const d of dirs) {
        await cleanDirContents(path.join(d, 'updates'));
        await cleanDirContents(path.join(d, 'http'));
      }
      const after = await buildCacheInfo();
      return { ...after, clearedBytes: Math.max(0, before.bytes - after.bytes) };
    });

    ipcMain.handle('keys:register', (_e, list, report = false) => registerKeys(list, report));
    ipcMain.handle('keys:clear', () => clearKeys());

    /* ---------------- 关联文件 ---------------- */
    ipcMain.handle('app:consume-open-files', e => {
      if (!ctx.win || e.sender !== ctx.win.webContents) return [];
      ctx.openFiles.ready = true;
      const files = ctx.openFiles.pending;
      ctx.openFiles.pending = [];
      return files;
    });
  }

  return {
    readPlayPosFile,
    playbackSettings,
    refreshPlaybackSettings,
    applySavedSettings,
    registerLibraryIpc,
    registerSettingsIpc,
    registerListsIpc,
    commitCollection,
    registerAppVersionIpc,
    registerWindowAndSystemIpc
  };
}

module.exports = { createSystemIpc, DEFAULT_SETTINGS, normalizeSettings, ipcResultError, writeTextFiles };
