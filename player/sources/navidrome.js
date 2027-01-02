'use strict';

const crypto = require('node:crypto');
const { SourceError } = require('./contract');

function validateServerUrl(url) {
  let server;
  try { server = new URL(url); } catch { throw new Error('服务器地址无效'); }
  if (!['http:', 'https:'].includes(server.protocol) || !server.hostname ||
      server.username || server.password || /[?#]/.test(server.href)) {
    throw new Error('请填写不含账号、密码或查询参数的 HTTP 或 HTTPS 服务器地址');
  }
  return server.href.replace(/\/+$/, '');
}

function buildSubsonicAuthParams(username, password, salt) {
  return {
    u: username, s: salt, t: crypto.createHash('md5').update(password + salt).digest('hex'),
    v: '1.16.1', c: 'NckiksMusic', f: 'json'
  };
}

function failure(code, message) {
  const auth = [40, 41, 401, 403].includes(code);
  return new SourceError('navidrome', auth ? 'E_AUTH_REQUIRED' :
    code === 429 ? 'E_RATE_LIMITED' : 'E_UPSTREAM_UNAVAILABLE',
    auth ? '账号或密码错误' : message, { legacyCode: code });
}

function success(data) {
  return { ok: true, data };
}

function failed(err) {
  const error = err instanceof SourceError ? err :
    failure(undefined, err?.name === 'TimeoutError' ? '请求超时，请检查网络' : '无法连接 Navidrome，请检查服务器地址和网络');
  return { ok: false, data: null, ...error.toPayload() };
}

function tracks(songs = []) {
  return songs.filter(song => song?.id != null).map(song => ({
    source: 'navidrome', id: 'nd:' + song.id, key: 'nd:' + song.id,
    title: song.title || '', artist: song.artist || '', album: song.album || '',
    ...(song.albumId ? { albumId: String(song.albumId) } : {}),
    duration: Number(song.duration) || 0, coverArtId: song.coverArt || '', coverUrl: '',
    bitRate: Number(song.bitRate) || 0, suffix: song.suffix || '',
    contentType: song.contentType || '', playable: true
  }));
}

function lyricText(item) {
  if (typeof item === 'string') return item;
  if (!Array.isArray(item?.line)) return item?.value || '';
  return item.line.map(line => {
    const value = typeof line === 'string' ? line : line.value || '';
    if (!item.synced || !Number.isFinite(line.start)) return value;
    const cs = Math.floor(Math.max(0, line.start) / 10);
    const pad = n => String(n).padStart(2, '0');
    return '[' + pad(Math.floor(cs / 6000)) + ':' + pad(Math.floor(cs / 100) % 60) +
      '.' + pad(cs % 100) + ']' + value;
  }).join('\n');
}

const songIdOf = id => String(id ?? '').replace(/^nd:/, '');

function createNavidromeProvider({ fetchImpl = fetch, randomBytes = crypto.randomBytes } = {}) {
  function endpoint(config, method, params) {
    let base;
    try { base = validateServerUrl(config?.serverUrl); }
    catch (err) { throw failure(undefined, err.message); }
    if (!config.username || typeof config.password !== 'string') throw failure(40);
    const salt = randomBytes(12).toString('hex');
    const auth = buildSubsonicAuthParams(config.username, config.password, salt);
    return base + '/rest/' + method + '.view?' + new URLSearchParams({ ...auth, ...params });
  }

  async function request(config, method, params, signal = AbortSignal.timeout(12000)) {
    const response = await fetchImpl(endpoint(config, method, params), { signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw failure(response.status, '服务器请求失败（HTTP ' + response.status + '）');
    }
    const result = (await response.json())?.['subsonic-response'];
    if (result?.status !== 'ok') {
      throw failure(result?.error?.code == null ? undefined : Number(result.error.code),
        'Subsonic 请求失败，请检查服务器地址及接口版本');
    }
    return result;
  }

  function query(method, params, project) {
    return async (config, ...args) => {
      try { return success(project(await request(config, method, params(...args)))); }
      catch (err) { return failed(err); }
    };
  }

  async function getLyrics(config, { songId, artist = '', title = '' } = {}) {
    const signal = AbortSignal.timeout(12000);
    try {
      if (songId) {
        try {
          const result = await request(config, 'getLyricsBySongId', { id: songIdOf(songId) }, signal);
          const list = result.lyricsList?.structuredLyrics || [];
          const items = Array.isArray(list) ? list : [list];
          const lrc = items.map(lyricText).find(text => text.trim()) || lyricText(result.lyrics);
          if (lrc) return success({ lrc, tr: '' });
        } catch (err) {
          if (signal.aborted || err.code === 'E_AUTH_REQUIRED' || err.code === 'E_RATE_LIMITED') throw err;
        }
      }
      const result = await request(config, 'getLyrics', { artist, title }, signal);
      return success({ lrc: lyricText(result.lyrics), tr: '' });
    } catch (err) { return failed(err); }
  }

  function resolveCoverUrl(config, coverArtId, size = 500) {
    if (!String(coverArtId ?? '').trim()) return null;
    try { return endpoint(config, 'getCoverArt', { id: coverArtId, size }); }
    catch { return null; }
  }

  function resolveStream(config, songIdOrTrackId, quality = 'lossless') {
    const id = songIdOf(songIdOrTrackId);
    if (!id) return failed(failure(undefined, '缺少歌曲编号'));
    const rate = quality === 'standard' ? 128 : ['higher', 'exhigh', 'high'].includes(quality) ? 320 : 0;
    try {
      const url = endpoint(config, 'stream', rate ? { id, maxBitRate: rate } : { id, format: 'raw' });
      // 原始文件的编码由服务器决定，播放时以响应头为准。
      return success({ url, headers: {}, qualityLabel: rate ? rate + ' kbps' : '原始音质',
        mimeType: 'application/octet-stream' });
    } catch (err) { return failed(err); }
  }

  const parseKey = key => typeof key === 'string' && /^nd:.+$/.test(key)
    ? { source: 'navidrome', key, id: key.slice(3) } : null;
  return {
    id: 'navidrome', label: 'Navidrome', prefix: 'nd:', parseKey, matchKey: key => !!parseKey(key),
    capabilities: Object.freeze({ search: true, playlists: true, playlistTracks: true,
      stream: true, quality: true, lyrics: true, cover: true }),
    testConnection: query('ping', () => ({}), r => ({
      serverVersion: r.serverVersion || r.version || '', type: r.type || 'Subsonic'
    })),
    search: query('search3', (query, limit = 30) => ({
      query, songCount: limit, albumCount: 0, artistCount: 0
    }), r => tracks(r.searchResult3?.song)),
    getPlaylists: query('getPlaylists', () => ({}), r => (r.playlists?.playlist || []).map(p => ({
      id: String(p.id), name: p.name || '', songCount: Number(p.songCount) || 0,
      duration: Number(p.duration) || 0, coverArtId: p.coverArt || ''
    }))),
    getPlaylistTracks: query('getPlaylist', id => ({ id }), r => tracks(r.playlist?.entry)),
    getAlbums: query('getAlbumList2', ({ type = 'newest', size = 30, offset = 0 } = {}) =>
      ({ type, size, offset }), r => r.albumList2?.album || []),
    getAlbumTracks: query('getAlbum', id => ({ id }), r => tracks(r.album?.song)),
    resolveStream, resolveCoverUrl, getCover: resolveCoverUrl, getLyrics, getLyric: getLyrics
  };
}

module.exports = { createNavidromeProvider, validateServerUrl, buildSubsonicAuthParams };
