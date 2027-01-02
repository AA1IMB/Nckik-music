'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ipcMain, safeStorage } = require('electron');
const { readJSON } = require('../storage');
const { createNavidromeProvider, validateServerUrl } = require('../sources/navidrome');
const { createWebDavProvider, validateWebDavConfig } = require('../sources/webdav');

function createPrivateSources(ctx) {
  const nd = createNavidromeProvider();
  const wd = createWebDavProvider();
  const file = name => path.join(ctx.paths.userDir, name);
  const vault = file('private-sources.bin');
  const metadata = file('private-sources-meta.json');
  const index = file('webdav-index.json');
  let meta = readJSON(metadata, {}) || {};
  const cached = readJSON(index, null);
  let tracks = new Map();
  if (meta.webdav?.revision && cached?.revision === meta.webdav.revision && Array.isArray(cached.tracks)) {
    tracks = new Map(cached.tracks.filter(t => wd.matchKey(t?.id)).map(t => [t.id, t]));
  }

  function write(target, data) {
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, target);
  }

  function secrets() {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法保存或读取凭据');
    if (!fs.existsSync(vault)) return {};
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(vault)));
  }

  function config(key) {
    const info = meta[key];
    if (!info) throw new Error('请先连接私有曲库');
    const secret = secrets()[key];
    // 凭据与连接配置必须属于同一次保存，避免异常中断后将密码发给其他服务器。
    if (!secret || secret.revision !== info.revision || secret.serverUrl !== info.serverUrl) {
      throw new Error('请重新连接私有曲库');
    }
    return { ...info, ...secret };
  }

  function status() {
    const n = meta.navidrome, w = meta.webdav;
    const common = v => ({ configured: !!v, enabled: !!v && safeStorage.isEncryptionAvailable(),
      serverUrl: v?.serverUrl || '', username: v?.username || '',
      // 私有库同名用户可能分属不同服务器，只向收藏模块提供不可逆的作用域标识。
      accountId: v ? require('node:crypto').createHash('sha256')
        .update(JSON.stringify([v.serverUrl, v.username, v.rootPath])).digest('hex') : '' });
    return {
      navidrome: { ...common(n), serverVersion: n?.serverVersion || '' },
      webdav: { ...common(w), rootPath: w?.rootPath || '/', authType: w?.authType || 'basic', trackCount: tracks.size }
    };
  }

  function update(key, info, secret) {
    const next = { ...meta };
    const all = secrets();
    if (info) {
      const revision = randomUUID();
      next[key] = { ...info, revision };
      all[key] = { ...secret, revision, serverUrl: info.serverUrl };
    } else {
      delete next[key];
      delete all[key];
    }
    if (Object.keys(all).length) write(vault, safeStorage.encryptString(JSON.stringify(all)));
    else fs.rmSync(vault, { force: true });
    write(metadata, JSON.stringify(next));
    meta = next;
    ctx.exclusiveProxy?.invalidateHeadCache();
    if (key === 'webdav') {
      tracks.clear();
      fs.rmSync(index, { force: true });
    }
    return status();
  }

  async function checked(request) {
    const result = await request;
    if (!result.ok) throw new Error(result.error?.message || result.message || '私有曲库请求失败');
    return result.data;
  }

  function publicTrack(t) {
    const { id, title, artist, album, source, duration, suffix, bitRate } = t;
    const cover = source === 'webdav' ? t.coverPath && id.slice(3) : t.coverArtId;
    return { id, path: id, title, artist, album, source, ...(t.albumId ? { albumId:t.albumId } : {}), duration, codec: suffix || '', bitrate: (Number(bitRate) || 0) * 1000,
      coverUrl: cover ? 'privaudio://' + id.slice(0, 2) + '/' + encodeURIComponent(cover) + '?cover=1' : '' };
  }
  const webdavTracks = () => Array.from(tracks.values(), publicTrack);
  const nav = (method, arg) => checked(nd[method](config('navidrome'), arg));
  const handlers = {
    status,
    async saveNavidrome({ serverUrl, username, password }) {
      secrets();
      serverUrl = validateServerUrl(serverUrl);
      username = String(username || '').trim();
      const { serverVersion } = await checked(nd.testConnection({ serverUrl, username, password }));
      return update('navidrome', { serverUrl, username, serverVersion }, { password });
    },
    clearNavidrome: () => update('navidrome'),
    navidromeSearch: async query => (await nav('search', query)).map(publicTrack),
    navidromePlaylists: async () => (await nav('getPlaylists')).map(({ id, name, songCount, duration }) =>
      ({ id, name: String(name), songCount, duration })),
    navidromePlaylistTracks: async id => (await nav('getPlaylistTracks', id)).map(publicTrack),
    navidromeAlbums: async opts => (await nav('getAlbums', opts)).map(({ id, name, artist, songCount }) =>
      ({ id, name, artist, songCount })),
    async saveWebDav(input) {
      secrets();
      const { password, token, ...info } = validateWebDavConfig(input);
      const secret = info.authType === 'bearer' ? { token } : info.authType === 'basic' ? { password } : {};
      await checked(wd.testConnection({ ...info, ...secret }));
      return update('webdav', info, secret);
    },
    clearWebDav: () => update('webdav'),
    webdavTracks,
    async webdavScan() {
      const connection = config('webdav');
      const result = await checked(wd.scanLibrary(connection, { prevIndex: [...tracks.values()] }));
      if (connection.revision !== meta.webdav?.revision) throw new Error('连接已变更');
      write(index, JSON.stringify({ revision: connection.revision, tracks: result.tracks }));
      tracks = new Map(result.tracks.map(t => [t.id, t]));
      return { ok: true, tracks: webdavTracks() };
    },
    async lyrics({ id, artist, title }) {
      const data = nd.matchKey(id) ? await nav('getLyrics', { songId: id, artist, title })
        : tracks.has(id) ? await checked(wd.getLyrics(config('webdav'), tracks.get(id))) : null;
      return { text: data?.lrc || '', tr: data?.tr || '', source: data?.lrc ? '私有曲库' : '' };
    }
  };
  for (const [name, fn] of Object.entries(handlers)) {
    ipcMain.handle('priv:' + name, (event, arg) => {
      if (event.sender !== ctx.win?.webContents) throw new Error('无权访问私有曲库');
      return fn(arg);
    });
  }

  function resolvePrivateStream(id, quality) {
    if (nd.matchKey(id)) return nd.resolveStream(config('navidrome'), id, quality).data;
    if (tracks.has(id)) return wd.resolveStream(config('webdav'), tracks.get(id)).data;
    return null;
  }

  function resolvePrivateCover(id) {
    if (nd.matchKey(id)) return { url: nd.resolveCoverUrl(config('navidrome'), id.slice(3)) };
    const cover = tracks.get(id)?.coverPath;
    return cover ? wd.resolveStream(config('webdav'), { path: cover }).data : null;
  }
  return { resolvePrivateStream, resolvePrivateCover };
}

module.exports = { createPrivateSources };
