'use strict';

const { app, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { waitForJSONWrites, writeJSONBatch } = require('../storage');
const { DEFAULT_KEY_MAP, normalizeKeyMap, normalizeDlyrStyle } = require('../renderer/settings-m7');
const { exportAutoEqText } = require('../core/peq');
const themeCore = require('../core/theme.js');
const {
  normalizeUserLists, createBackup, decodeBackup, backupSummary, bindBackupLocalTracks, bindBackupLyricBindings, mergeUserLists, mergeBackupSettings
} = require('../core/playlist-codec.js');
const { IMG_EXT, IMG_MIME, localPathKey } = require('./local-library');
const { DEFAULT_SETTINGS, normalizeSettings, writeTextFiles } = require('./system-ipc');

function registerBackupThemeIpc(ctx) {
  const { appVersion: APP_VERSION } = ctx;
  const { settingsPath, userListsPath, libraryPath, playPosPath, cacheConfigPath } = ctx.paths;
  const { readPlayPosFile, applySavedSettings } = ctx.system;
  const { desktopLyric, registerKeys, send } = ctx.windowShell;

  const backupOptions = {
    defaultSettings: DEFAULT_SETTINGS, normalizeDlyrStyle, normalizeKeyMap,
    hashFn: text => createHash('sha256').update(text).digest('hex')
  };

  /* ---------------- 脱敏备份与跨设备迁移 ---------------- */
  const peqFilters = [{ name: 'AutoEQ 参数均衡', extensions: ['txt'] }];
  ipcMain.handle('peq:importFile', async () => {
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(ctx.win, {
        title: '导入 AutoEQ', properties: ['openFile'], filters: peqFilters
      });
      if (canceled) return { canceled };
      const file = filePaths[0];
      if (path.extname(file).toLowerCase() !== '.txt') throw new Error('请选择 .txt 文件');
      const handle = await fsp.open(file, 'r');
      try {
        const limit = 256 * 1024;
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > limit) throw new Error('请选择不超过 256 KB 的文本文件');
        const data = Buffer.alloc(limit + 1);
        let size = 0;
        while (size <= limit) {
          const { bytesRead } = await handle.read(data, size, data.length - size);
          if (!bytesRead) break;
          size += bytesRead;
        }
        if (size > limit) throw new Error('文件超过 256 KB');
        return { ok: true, text: data.toString('utf8', 0, size), name: path.parse(file).name };
      } finally { await handle.close(); }
    } catch (error) { return backupError(error); }
  });

  ipcMain.handle('peq:exportFile', async (_event, preset) => {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(ctx.win, {
        title: '导出 AutoEQ', defaultPath: 'AutoEQ.txt', filters: peqFilters
      });
      if (canceled) return { canceled };
      if (path.extname(filePath).toLowerCase() !== '.txt') throw new Error('请使用 .txt 扩展名');
      await fsp.writeFile(filePath, exportAutoEqText(preset), 'utf8');
      return { ok: true };
    } catch (error) { return backupError(error); }
  });

  const backupFilters = [{ name: 'Nckik 备份', extensions: ['nckik-backup.json'] }, { name: 'JSON', extensions: ['json'] }];
  async function readBackup(filePath) {
    return decodeBackup(await fsp.readFile(filePath, 'utf8'), backupOptions);
  }

  function readBackupProfile(filePath, fallback) {
    try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
  }

  function readBackupLibrary() {
    try { return readBackupProfile(libraryPath, []); }
    catch { return []; }
  }

  const backupError = error => ({ ok: false, error: error instanceof SyntaxError ? 'JSON 格式无效' : error.message });
  const backupProfilePaths = [settingsPath, userListsPath, ...(ctx.paths.statsPath ? [ctx.paths.statsPath] : [])];
  const explicitBackupPath = opts => typeof opts?.filePath === 'string' && path.isAbsolute(opts.filePath) ? opts.filePath : '';

  async function exportBackup(opts) {
    await waitForJSONWrites(backupProfilePaths);
    const settings = normalizeSettings(readBackupProfile(settingsPath, {}));
    settings.unplayableAction = settings.autoSourceFallback ? 'fallback' : 'skip';
    const includeStats = opts?.includeStats !== undefined ? !!opts.includeStats : settings.backupIncludeStats !== false;
    const listeningStats = includeStats && ctx.stats ? ctx.stats.readStatsStore() : null;
    return createBackup({
      appVersion: APP_VERSION, exportedAt: Date.now(), settings,
      userLists: readBackupProfile(userListsPath, null), library: readBackupLibrary(),
      listeningStats
    }, backupOptions);
  }

  async function applyBackupPayload({ payload, mode = 'merge' }) {
    if (!['merge', 'overwrite'].includes(mode)) throw new Error('备份导入模式无效');
    await waitForJSONWrites(backupProfilePaths);
    const current = normalizeSettings(readBackupProfile(settingsPath, {}));
    const lists = normalizeUserLists(readBackupProfile(userListsPath, null));
    const library = readBackupLibrary();
    const settings = mergeBackupSettings(current, payload.settings, mode, DEFAULT_SETTINGS);
    // 桌面播放与开关仍以布尔值为准，枚举只在备份边界转换。
    if (payload.settings.unplayableAction) {
      settings.autoSourceFallback = payload.settings.unplayableAction === 'fallback';
    }
    delete settings.unplayableAction;
    if (settings.lyricBindings) {
      settings.lyricBindings = bindBackupLyricBindings(settings.lyricBindings, library, backupOptions.hashFn);
    }
    const playPos = readPlayPosFile();
    if (playPos && (playPos.at || 0) >= (settings.playPos?.at || 0)) settings.playPos = playPos;
    const nextSettings = normalizeSettings(settings);
    const imported = bindBackupLocalTracks(payload.userLists, library, backupOptions.hashFn);
    const nextLists = mode === 'merge' ? mergeUserLists(lists, imported) : imported;
    writeJSONBatch([
      { path: settingsPath, value: nextSettings, pretty: true },
      { path: userListsPath, value: nextLists }
    ]);
    require('../storage').markRestored([settingsPath, userListsPath]);
    let nextStats = null;
    if (ctx.stats && payload.listeningStats) {
      nextStats = await ctx.stats.mergeIncomingStats(payload.listeningStats, mode === 'overwrite' ? mode : 'restore');
    }
    applySavedSettings(nextSettings);
    if (current.dlyrLocked !== nextSettings.dlyrLocked) desktopLyric.applyLock(nextSettings.dlyrLocked);
    const keysChanged = current.globalKeys !== nextSettings.globalKeys
      || Object.keys(DEFAULT_KEY_MAP).some(id => current.keyMap[id] !== nextSettings.keyMap[id]);
    const keyRegistration = keysChanged ? registerKeys(nextSettings.globalKeys
      ? Object.entries(nextSettings.keyMap).filter(([, accel]) => accel).map(([id, accel]) => ({ id, accel })) : [], true) : null;
    const result = { ok: true, mode, settings: nextSettings, userLists: nextLists, stats: nextStats, summary: backupSummary(payload) };
    send('backup:imported', { ...result, keyRegistration });
    return result;
  }

  /* ---------------- 自定义主题与本机素材 ---------------- */
  const THEME_EXT = '.nckik-theme.json';
  const themeFilters = [{ name: 'Nckik 主题', extensions: [THEME_EXT.slice(1)] }];
  const themeImageFilters = [{ name: '背景图片', extensions: [...IMG_EXT].map(ext => ext.slice(1)) }];
  const sfntSignatures = ['\x00\x01\x00\x00', 'OTTO', 'true'];
  const fontSignatures = new Map([
    ['.woff2', ['wOF2']], ['.woff', ['wOFF']],
    ['.ttf', ['\x00\x01\x00\x00', 'true', 'ttcf']], ['.otf', [...sfntSignatures, 'ttcf']]
  ]);
  const themeFontFilters = [{ name: '字体文件', extensions: [...fontSignatures.keys()].map(ext => ext.slice(1)) }];
  const localThemePath = filePath => typeof filePath === 'string'
    && (process.platform === 'win32' ? /^[a-z]:[\\/][^:]+$/i.test(filePath) : /^\/(?!\/)/.test(filePath))
    && !/[\x00-\x1f\x7f]/.test(filePath);
  const localThemeImage = filePath => localThemePath(filePath) && IMG_EXT.has(path.extname(filePath).toLowerCase());
  const localThemeFont = filePath => localThemePath(filePath) && fontSignatures.has(path.extname(filePath).toLowerCase());

  async function exportThemeJson(customTheme, version = APP_VERSION, glassStyle) {
    await waitForJSONWrites([settingsPath]);
    const profile = readBackupProfile(settingsPath, {});
    return themeCore.encodeThemeFile(
      customTheme ?? profile.customTheme,
      version,
      glassStyle ?? profile.glassStyle
    ) + '\n';
  }

  async function applyThemePayload({ payload, glassStyle }) {
    await waitForJSONWrites([settingsPath]);
    const settings = normalizeSettings(readBackupProfile(settingsPath, {}));
    const { bgImage, fontFile } = settings.customTheme;
    settings.customTheme = { ...payload, bgImage, fontFile };
    if (glassStyle) settings.glassStyle = themeCore.normalizeGlassStyle(glassStyle);
    writeJSONBatch([{ path: settingsPath, value: settings, pretty: true }]);
    return { ok: true, theme: settings.customTheme, glassStyle: settings.glassStyle };
  }

  ipcMain.handle('theme:export', async (_e, opts) => {
    try {
      let filePath = explicitBackupPath(opts);
      if (!filePath) {
        const result = await dialog.showSaveDialog(ctx.win, {
          title: '导出主题', defaultPath: 'nckik-theme' + THEME_EXT, filters: themeFilters
        });
        if (result.canceled || !result.filePath) return { ok: false, canceled: true };
        filePath = result.filePath;
        if (!filePath.toLowerCase().endsWith(THEME_EXT)) filePath += THEME_EXT;
      }
      if (!filePath.toLowerCase().endsWith(THEME_EXT)) throw new Error('主题文件扩展名无效');
      const themeVersion = typeof app?.getVersion === 'function' ? app.getVersion() : APP_VERSION;
      await writeTextFiles([[filePath, await exportThemeJson(opts?.customTheme, themeVersion, opts?.glassStyle)]]);
      return { ok: true, filePath };
    } catch (error) { return backupError(error); }
  });

  ipcMain.handle('theme:import', async (_e, opts) => {
    try {
      let filePath = explicitBackupPath(opts);
      if (!filePath) {
        const result = await dialog.showOpenDialog(ctx.win, {
          title: '导入主题', properties: ['openFile'], filters: themeFilters
        });
        if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
        [filePath] = result.filePaths;
      }
      if (!filePath.toLowerCase().endsWith(THEME_EXT)) throw new Error('主题文件扩展名无效');
      const decoded = themeCore.decodeThemePackage(await fsp.readFile(filePath, 'utf8'));
      return { ok: true, theme: decoded.theme, glassStyle: decoded.glassStyle, filePath };
    } catch (error) { return backupError(error); }
  });

  ipcMain.handle('theme:pickBg', async () => {
    const result = await dialog.showOpenDialog(ctx.win, {
      title: '选择背景图片', properties: ['openFile'], filters: themeImageFilters
    });
    const filePath = result.filePaths?.[0];
    return !result.canceled && localThemeImage(filePath) ? filePath : '';
  });

  function matchesImageMime(bytes, mime) {
    if (mime === 'image/png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  }

  async function readLocalThemeAsset(filePath, allowed, maxBytes) {
    if (!allowed(filePath)) return null;
    try {
      const resolved = await fsp.realpath(filePath);
      if (!allowed(resolved) || !(await fsp.stat(resolved)).isFile()) return null;
      const file = await fsp.open(resolved, 'r');
      try {
        const stat = await file.stat();
        const { size } = stat;
        if (!stat.isFile() || !size || size > maxBytes) return null;
        const bytes = Buffer.allocUnsafe(size);
        let offset = 0;
        while (offset < size) {
          const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
          if (!bytesRead) return null;
          offset += bytesRead;
        }
        if ((await file.stat()).size !== size) return null;
        return { bytes, ext: path.extname(resolved).toLowerCase() };
      } finally { await file.close(); }
    } catch { return null; }
  }

  ipcMain.handle('theme:readBg', async (_e, filePath) => {
    const asset = await readLocalThemeAsset(filePath, localThemeImage, 8 * 1024 * 1024);
    if (!asset) return { ok: false };
    const { bytes, ext } = asset;
    const mime = IMG_MIME[ext];
    if (!matchesImageMime(bytes, mime)) return { ok: false };
    return { ok: true, dataUrl: 'data:' + mime + ';base64,' + bytes.toString('base64') };
  });

  ipcMain.handle('theme:pickFont', async () => {
    try {
      const result = await dialog.showOpenDialog(ctx.win, {
        title: '导入字体', properties: ['openFile'], filters: themeFontFilters
      });
      const filePath = result.filePaths?.[0];
      if (result.canceled || !filePath) return { ok: false, filePath: '' };
      if (!localThemeFont(filePath)) return { ok: false, filePath: '', error: '请选择支持的本机字体文件' };
      return { ok: true, filePath };
    } catch (error) { return backupError(error); }
  });

  function validSfntDirectory(bytes, start) {
    if (start > bytes.length - 12 || !sfntSignatures.includes(bytes.toString('latin1', start, start + 4))) return false;
    const tables = bytes.readUInt16BE(start + 4);
    const directoryEnd = start + 12 + tables * 16;
    if (!tables || directoryEnd > bytes.length) return false;
    let hasHead = false;
    for (let i = start + 12; i < directoryEnd; i += 16) {
      const offset = bytes.readUInt32BE(i + 8), length = bytes.readUInt32BE(i + 12);
      if (!offset || offset + length > bytes.length) return false;
      if (bytes.toString('latin1', i, i + 4) === 'head') {
        if (length < 54 || bytes.readUInt32BE(offset + 12) !== 0x5f0f3cf5) return false;
        hasHead = true;
      }
    }
    return hasHead;
  }

  function matchesFontFormat(bytes, ext) {
    const signature = bytes.toString('latin1', 0, 4);
    if (!fontSignatures.get(ext).includes(signature)) return false;
    // 检查头部和目录边界，拦截只伪造文件签名的内容。字体表由 Chromium 校验。
    if (signature === 'wOFF' || signature === 'wOF2') {
      const woff2 = signature === 'wOF2', headerSize = woff2 ? 48 : 44;
      if (bytes.length < headerSize || bytes.readUInt32BE(8) !== bytes.length || bytes.readUInt16BE(14) !== 0) return false;
      const flavor = bytes.toString('latin1', 4, 8);
      if (!sfntSignatures.includes(flavor) && !(woff2 && flavor === 'ttcf')) return false;
      const tables = bytes.readUInt16BE(12);
      if (!tables || !bytes.readUInt32BE(16)) return false;
      if (woff2) {
        const compressedSize = bytes.readUInt32BE(20);
        return compressedSize > 0 && headerSize + tables * 2 + compressedSize <= bytes.length;
      }
      const directoryEnd = headerSize + tables * 20;
      if (directoryEnd > bytes.length) return false;
      let hasHead = false;
      for (let i = headerSize; i < directoryEnd; i += 20) {
        const offset = bytes.readUInt32BE(i + 4), compressedSize = bytes.readUInt32BE(i + 8);
        if (offset < directoryEnd || offset + compressedSize > bytes.length || compressedSize > bytes.readUInt32BE(i + 12)) return false;
        if (bytes.toString('latin1', i, i + 4) === 'head' && compressedSize) hasHead = true;
      }
      return hasHead;
    }
    if (signature === 'ttcf') {
      if (bytes.length < 16 || ![0x00010000, 0x00020000].includes(bytes.readUInt32BE(4))) return false;
      const count = bytes.readUInt32BE(8), dataStart = 12 + count * 4;
      const firstFont = bytes.readUInt32BE(12);
      return count > 0 && firstFont >= dataStart && validSfntDirectory(bytes, firstFont);
    }
    return validSfntDirectory(bytes, 0);
  }

  ipcMain.handle('theme:readFont', async (_e, filePath) => {
    const asset = await readLocalThemeAsset(filePath, localThemeFont, 32 * 1024 * 1024);
    if (!asset || !matchesFontFormat(asset.bytes, asset.ext)) return { ok: false };
    const requestedExt = path.extname(filePath).toLowerCase();
    if (requestedExt !== asset.ext && !matchesFontFormat(asset.bytes, requestedExt)) return { ok: false };
    return { ok: true, name: path.basename(filePath), bytes: asset.bytes };
  });

  ipcMain.handle('backup:export', async (_e, opts) => {
    try {
      let filePath = explicitBackupPath(opts);
      if (!filePath) {
        const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
        const result = await dialog.showSaveDialog(ctx.win, {
          title: '导出备份', defaultPath: 'nckik-backup-' + stamp + '.nckik-backup.json', filters: backupFilters
        });
        if (result.canceled || !result.filePath) return { ok: false, canceled: true };
        filePath = result.filePath;
      }
      if ([...backupProfilePaths, libraryPath, playPosPath, cacheConfigPath]
        .some(file => localPathKey(file) === localPathKey(path.resolve(filePath)))) {
        throw new Error('请选择其他备份文件位置');
      }
      const data = await exportBackup(opts);
      writeJSONBatch([{ path: filePath, value: data, pretty: true }]);
      return { ok: true, filePath, summary: backupSummary(data) };
    } catch (error) { return backupError(error); }
  });

  ipcMain.handle('backup:inspect', async (_e, opts) => {
    try {
      let filePath = explicitBackupPath(opts);
      if (!filePath) {
        const result = await dialog.showOpenDialog(ctx.win, { title: '导入备份', properties: ['openFile'], filters: backupFilters });
        if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
        [filePath] = result.filePaths;
      }
      const data = await readBackup(filePath);
      return { ok: true, filePath, summary: backupSummary(data) };
    } catch (error) { return backupError(error); }
  });

  ipcMain.handle('backup:import', async (_e, opts) => {
    try {
      const filePath = explicitBackupPath(opts);
      const mode = opts?.mode ?? 'merge';
      if (!filePath || !['merge', 'overwrite'].includes(mode)) throw new Error('备份文件路径或导入模式无效');
      return await applyBackupPayload({ payload: await readBackup(filePath), mode });
    } catch (error) { return backupError(error); }
  });

  return { backupOptions, exportBackup, exportThemeJson, applyBackupPayload, applyThemePayload };
}

module.exports = { registerBackupThemeIpc };
