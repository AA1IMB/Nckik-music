'use strict';

const { ipcMain, dialog } = require('electron');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { readJSON, writeJSON, writeJSONAsync, writeJSONBatch, waitForJSONWrites } = require('../storage');
const statsCore = require('../core/stats.js');
const { localBackupId } = require('../core/playlist-codec.js');

const MAX_EXPORT_IMAGE_BYTES = 16 * 1024 * 1024;
const PNG_DATA_URL_RE = /^data:image\/png;base64,([A-Za-z0-9+/=\r\n]+)$/;
const PATH_LIKE_RE = /[\\/]|^(?:[a-z]:|file:)/i;

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function createStatsIpc(ctx) {
  const { statsPath } = ctx.paths;

  // 清空时间只存在本机统计文件内，不能作为同步或备份的删除指令。
  let review = null;
  function localStore() {
    const raw = readJSON(statsPath, null);
    const clearedAt = Number.isSafeInteger(raw?.clearedAt) ? raw.clearedAt : 0;
    return { ...statsCore.normalizeStatsStore(raw), clearedAt };
  }
  function readStatsStore() {
    const { clearedAt, ...store } = localStore();
    return store;
  }
  function pendingReview() {
    if (review && review.expires <= Date.now()) review = null;
    return review;
  }
  function summary() {
    const pending = pendingReview();
    return pending ? { token: pending.token, count: pending.events.length,
      from: pending.events.at(-1).playedAt, to: pending.events[0].playedAt } : null;
  }

  function sanitizeRawEvent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const ev = { ...raw };
    const candidateKey = typeof ev.trackKey === 'string' ? ev.trackKey : (typeof ev.path === 'string' ? ev.path : '');
    if (PATH_LIKE_RE.test(candidateKey)) {
      ev.trackKey = localBackupId({
        path: candidateKey,
        title: ev.title,
        artist: ev.artist,
        album: ev.album,
        duration: ev.durationSec
      }, sha256);
      ev.source = 'local';
    } else if (/^wd:/i.test(candidateKey) && candidateKey.length > 48) {
      ev.trackKey = 'wd:' + sha256(candidateKey).slice(0, 32);
      ev.source = 'webdav';
    } else if (/^lan:/i.test(candidateKey)) {
      const basis = [ev.title || '', ev.artist || '', ev.album || '', Math.round(Number(ev.durationSec) || 0)].join('|');
      ev.trackKey = 'lan:' + sha256(basis).slice(0, 32);
      ev.source = 'lan';
    }
    delete ev.path;
    delete ev.localPath;
    if (!ev.device) ev.device = 'windows';
    return statsCore.normalizeEvent(ev);
  }

  // 串行执行读、合并和落盘，避免同步请求与切歌同时读取同一份旧统计。
  let pending = Promise.resolve();
  function serialize(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  function recordEvent(raw) { return serialize(() => appendEvent(raw)); }
  function mergeIncomingStats(incoming, mode) { return serialize(() => mergeStore(incoming, mode)); }
  function clearStats() { return serialize(resetStore); }

  async function appendEvent(raw) {
    const clean = sanitizeRawEvent(raw);
    if (!clean) return { ok: true, recorded: false };
    await waitForJSONWrites([statsPath]);
    const current = localStore();
    if (clean.playedAt <= current.clearedAt) return { ok: true, recorded: false };
    const next = statsCore.mergeStats(current, {
      version: statsCore.STATS_VERSION,
      updatedAt: clean.playedAt,
      events: [clean]
    });
    await writeJSONAsync(statsPath, { ...next, clearedAt: current.clearedAt }, false);
    return { ok: true, recorded: true, event: clean, totalEvents: next.events.length };
  }

  function recordEventSync(raw) {
    const clean = sanitizeRawEvent(raw);
    if (!clean) return false;
    const current = localStore();
    if (clean.playedAt <= current.clearedAt) return false;
    const next = statsCore.mergeStats(current, {
      version: statsCore.STATS_VERSION,
      updatedAt: clean.playedAt,
      events: [clean]
    });
    writeJSON(statsPath, { ...next, clearedAt: current.clearedAt }, false);
    return true;
  }

  async function mergeStore(incoming, mode = 'merge') {
    await waitForJSONWrites([statsPath]);
    if (!incoming || !Array.isArray(incoming.events)) return readStatsStore();
    const current = localStore();
    const candidate = statsCore.normalizeStatsStore(incoming);
    let pending = null;
    if (mode === 'merge' && current.clearedAt) {
      const known = new Set(current.events.map(e => e.id));
      const future = Date.now() + 300000;
      const blocked = [];
      candidate.events = candidate.events.filter(e => {
        if (e.playedAt > current.clearedAt && e.playedAt <= future) return true;
        if (!known.has(e.id)) blocked.push(e);
        return false;
      });
      if (blocked.length) pending = { events: blocked, token: require('node:crypto').randomUUID(), expires: Date.now() + 300000 };
    }
    const next = mode === 'overwrite' ? candidate : statsCore.mergeStats(current, candidate);
    await writeJSONAsync(statsPath, { ...next, clearedAt: current.clearedAt }, false);
    review = pending;
    return next;
  }

  async function resetStore() {
    await waitForJSONWrites([statsPath]);
    const empty = { version: statsCore.STATS_VERSION, updatedAt: Date.now(), events: [] };
    // 小文件原子替换成功后才回报，避免关窗同步写入抢先覆盖清空操作。
    writeJSONBatch([{ path: statsPath, value: { ...empty, clearedAt: empty.updatedAt } }]);
    review = null;
    return empty;
  }

  function registerStatsIpc() {
    ipcMain.handle('stats:get', async () => {
      await pending;
      await waitForJSONWrites([statsPath]);
      return { ...readStatsStore(), review: summary() };
    });

    ipcMain.handle('stats:review', (_e, token, accept) => serialize(async () => {
      const pending = pendingReview();
      if (!pending || pending.token !== token) return false;
      if (accept === true) await mergeStore(pending, 'restore');
      review = null;
      return true;
    }));

    ipcMain.handle('stats:record', async (_e, raw) => {
      try { return await recordEvent(raw); }
      catch (err) { return { ok: false, error: err?.message || '记录听歌统计失败' }; }
    });

    ipcMain.on('stats:record-sync', (e, raw) => {
      try { e.returnValue = recordEventSync(raw); }
      catch { e.returnValue = false; }
    });

    ipcMain.handle('stats:clear', async () => {
      try { return { ok: true, store: await clearStats() }; }
      catch (err) { return { ok: false, error: err?.message || '清空听歌统计失败' }; }
    });

    ipcMain.handle('stats:saveImage', async (_e, opts) => {
      try {
        const dataUrl = typeof opts?.dataUrl === 'string' ? opts.dataUrl : '';
        const match = PNG_DATA_URL_RE.exec(dataUrl);
        if (!match) return { ok: false, error: '无效的 PNG 图像数据' };
        const bytes = Buffer.from(match[1], 'base64');
        if (bytes.length < 32 || bytes.length > MAX_EXPORT_IMAGE_BYTES) {
          return { ok: false, error: '导出图像大小超出限制' };
        }
        if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
          return { ok: false, error: '无效的 PNG 文件头' };
        }
        let filePath = typeof opts?.filePath === 'string' && path.isAbsolute(opts.filePath) ? opts.filePath : '';
        if (!filePath) {
          const defaultName = typeof opts?.fileName === 'string' && /^[A-Za-z0-9._-]{1,80}\.png$/i.test(opts.fileName)
            ? opts.fileName
            : 'nckik-listening-report.png';
          const result = await dialog.showSaveDialog(ctx.win, {
            title: '保存听歌年报分享图',
            defaultPath: defaultName,
            filters: [{ name: 'PNG 图片', extensions: ['png'] }]
          });
          if (result.canceled || !result.filePath) return { ok: false, canceled: true };
          filePath = result.filePath;
          if (!filePath.toLowerCase().endsWith('.png')) filePath += '.png';
        }
        if (!filePath.toLowerCase().endsWith('.png')) return { ok: false, error: '请使用 .png 扩展名' };
        await fsp.writeFile(filePath, bytes);
        return { ok: true, filePath, bytes: bytes.length };
      } catch (err) {
        return { ok: false, error: err?.message || '保存分享图失败' };
      }
    });
  }

  return {
    readStatsStore,
    sanitizeRawEvent,
    recordEvent,
    mergeIncomingStats,
    clearStats,
    registerStatsIpc
  };
}

module.exports = { createStatsIpc };
