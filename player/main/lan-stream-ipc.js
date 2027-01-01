'use strict';

const fs = require('node:fs/promises');
const { ipcMain } = require('electron');
const { createLanStreamServer } = require('./lan-stream');
const { listLanInterfaces } = require('./lan-transfer');
const { isLocalAudioPath, readTrack, sidecarCover, findLyricSidecars } = require('./local-library');
const { parseCueTrackPath } = require('../core/cue');

async function getTrackMedia(track, kind) {
  const filePath = track.audioFile || track.path;
  if (kind === 'stream') return { filePath };
  if (kind === 'lyrics') {
    const { side, trSide } = await findLyricSidecars(track.cueFile || filePath, track.cueFile ? track : null);
    const read = file => file ? fs.readFile(file, 'utf8').catch(() => '') : '';
    const [lrc, tr] = await Promise.all([read(side), read(trSide)]);
    return { lrc: lrc || (await readTrack(filePath)).embeddedLyrics || '', tr };
  }
  const data = (await readTrack(filePath, true)).cover || await sidecarCover(filePath);
  const match = /^data:(image\/[\w+.-]+);base64,(.+)$/.exec(data || '');
  return match ? { coverMime: match[1], cover: Buffer.from(match[2], 'base64') } : {};
}

function registerLanStreamIpc(ctx) {
  const pending = new Map();
  let sequence = 0;
  const writeChecks = new Map();
  function checkFiles() {
    const { hasReadProblem } = require('../storage');
    if ([ctx.paths.settingsPath, ctx.paths.userListsPath].some(hasReadProblem))
      throw Object.assign(Error('电脑曲库读取不完整，请恢复备份后重试'), { syncCode: 'damaged' });
  }
  function request(action, payload, valid) {
    const contents = ctx.win?.webContents;
    if (!contents || contents.isDestroyed()) throw new Error('播放窗口未就绪');
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(false), 15000);
      function finish(ok, result) {
        clearTimeout(timer);
        pending.delete(id);
        writeChecks.delete(id);
        if (ok) resolve(result);
        else reject(new Error('播放器未响应'));
      }
      pending.set(id, finish);
      if (valid) {
        writeChecks.set(id, valid);
        payload = { ...payload, requestId: id };
      }
      try { contents.send('lanStream:req', { id, action, payload }); }
      catch { finish(false); }
    });
  }

  ipcMain.on('lanStream:res', (event, { id, ok, result }) => {
    if (event.sender === ctx.win?.webContents) pending.get(id)?.(ok, result);
  });
  // 撤权、停止服务或渲染进程响应超时都使请求失效。实际落盘前只允许核对一次。
  ipcMain.on('lists:commit-collection', (event, payload) => {
    // Electron 首次设置 returnValue 时就会回复，必须等到写入结果确定后再设置。
    const valid = writeChecks.get(payload?.requestId);
    let result = 'denied';
    if (valid && event.sender === ctx.win?.webContents) {
      writeChecks.delete(payload.requestId);
      try {
        if (valid()) {
          checkFiles();
          ctx.system.commitCollection(payload);
          result = true;
        }
      } catch { result = false; }
    }
    event.returnValue = result;
  });
  const server = createLanStreamServer({
    appVersion: ctx.appVersion,
    collectionSession: require('./collection-session').createCollectionSession({
      directory: ctx.paths.userDir,
      read: () => {
        checkFiles();
        return request('collectionRead');
      },
      write: async (expected, next, valid) => {
        const code = await request('collectionWrite', { expected, next }, valid);
        if (code !== 'ok') throw Object.assign(Error(code), { syncCode: code });
      }
    }),
    openTrust: () => {
      const { app, safeStorage } = require('electron');
      return require('./lan-trust').openTrust(app.getPath('userData'), safeStorage);
    },
    getLibrary: async () => (await request('library')).filter(t => isLocalAudioPath(t.path)
      && (!parseCueTrackPath(t.path) || isLocalAudioPath(t.audioFile))
      && (!t.audioFile || isLocalAudioPath(t.audioFile))),
    getTrackMedia,
    getPlaylists: () => request('offlinePlaylists'),
    async syncCollection(incoming) {
      checkFiles();
      const { syncCollection } = require('../core/playlist-codec');
      return syncCollection(await request('collection', syncCollection(incoming)));
    },
    async syncStats(incoming) {
      const merged = await ctx.stats.mergeIncomingStats(incoming);
      void request('statsChanged').catch(() => {});
      return merged;
    },
    getPlayerState: () => request('state'),
    runRemoteCommand: payload => request('command', payload),
    exportHandoff: options => request('export', options),
    applyHandoff: payload => request('apply', payload)
  });
  function stop() {
    server.stop();
    for (const finish of pending.values()) finish(false);
    return server.status();
  }
  const actions = {
    interfaces: () => listLanInterfaces(), start: ({ host, secure, allowOffline, allowStats, allowCollection, rateMiB, sharePlaylists }) =>
      server.start({ host, secure, allowOffline, allowStats, allowCollection, rateMiB, sharePlaylists }),
    setTransfer: server.setTransfer, allowCollectionDevice: server.allowCollectionDevice,
    theme: server.theme, reviewCollection: server.reviewCollection,
    stop, status: server.status, regenerate: server.regenerateToken, setOffline: server.setOffline, revoke: server.revoke, allowDevice: server.allowDevice
  };
  for (const [name, fn] of Object.entries(actions)) {
    ipcMain.handle('lanStream:' + name, (event, payload) => {
      if (event.sender !== ctx.win?.webContents) throw new Error('无权操作局域网服务');
      return fn(payload);
    });
  }
  return { stop };
}

module.exports = { registerLanStreamIpc };
