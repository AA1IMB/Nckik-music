'use strict';

const { createHash } = require('node:crypto');
const { posix } = require('node:path');
const { SourceError } = require('./contract');
const { validateServerUrl } = require('./navidrome');

const audio = new Map(Object.entries({
  flac: 'audio/flac', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4',
  aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/opus', ape: 'audio/ape', alac: 'audio/mp4'
}));
const covers = ['cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp', 'folder.jpg', 'folder.png', 'front.jpg'];
const lyricLimit = 256 * 1024;

function normalize(path) {
  return posix.normalize('/' + path).replace(/\/+$/, '') || '/';
}

function validateWebDavConfig(config = {}) {
  const { serverUrl, rootPath = '/', authType = 'basic', username = '', password = '', token = '' } = config;
  const base = validateServerUrl(serverUrl);
  if (!['basic', 'bearer', 'anonymous', 'none'].includes(authType)) throw new Error('不支持的认证方式');
  if (authType === 'bearer' && (!token.trim() || /[\r\n]/.test(token))) throw new Error('请填写有效的访问令牌');
  if (typeof rootPath !== 'string' || /[\\\0]/.test(rootPath) || rootPath.split('/').includes('..')) {
    throw new Error('音乐目录路径无效');
  }
  return { serverUrl: base, rootPath: normalize(rootPath), authType, username, password, token };
}

function error(message, status) {
  const auth = status === 401 || status === 403;
  return new SourceError('webdav', auth ? 'E_AUTH_REQUIRED' :
    status === 429 ? 'E_RATE_LIMITED' : 'E_UPSTREAM_UNAVAILABLE',
    auth ? '账号或密码错误' : message, { legacyCode: status });
}

function failed(err) {
  const cause = err instanceof SourceError ? err : error(err?.name === 'TimeoutError'
    ? '请求超时，请检查网络' : '无法连接 WebDAV，请检查服务器地址和网络');
  return { ok: false, data: null, ...cause.toPayload() };
}

const success = data => ({ ok: true, data });

// 索引只保存解码后的绝对路径，发请求时逐段编码，避免重复解码文件名。
function connection(config) {
  let settings;
  try { settings = validateWebDavConfig(config); }
  catch (err) { throw error(err.message); }
  const { serverUrl, rootPath, authType, username, password, token } = settings;
  const headers = {};
  if (authType === 'basic' && (username || password)) {
    headers.Authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
  } else if (authType === 'bearer') headers.Authorization = 'Bearer ' + token;
  const base = new URL(serverUrl);
  const root = normalize(decodeURIComponent(base.pathname) + rootPath);
  function url(path, directory = false) {
    if (!path || normalize(path) !== path || /[\\\0]/.test(path) ||
        (root !== '/' && path !== root && !path.startsWith(root + '/'))) throw error('文件不在音乐目录内');
    return base.origin + path.split('/').map(encodeURIComponent).join('/') + (directory && path !== '/' ? '/' : '');
  }
  return { headers, root, url };
}

function unescapeXml(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (raw, name) => {
    if (name[0] !== '#') return entities[name];
    const n = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : raw;
  });
}

function elements(xml, tag) {
  const name = '(?:[\\w.-]+:)?' + tag;
  const pattern = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '\\s*>', 'gi');
  return Array.from(xml.matchAll(pattern), match => match[1]);
}

function field(xml, tag) {
  return unescapeXml(elements(xml, tag)[0]?.trim() || '');
}

function parsePropfindXml(xmlText, baseUrl) {
  const base = new URL(baseUrl);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const self = normalize(decodeURIComponent(base.pathname));
  const entries = [];
  for (const block of elements(xmlText.replace(/<!--[\s\S]*?-->/g, ''), 'response')) {
    const href = field(block, 'href');
    if (!href) continue;
    let path;
    try {
      const url = new URL(href, base);
      if (url.origin !== base.origin || url.username || url.password || /%2f/i.test(url.pathname)) continue;
      path = normalize(decodeURIComponent(url.pathname));
    } catch { continue; }
    if (path === self || /[\\\0]/.test(path)) continue;
    const stats = elements(block, 'propstat');
    const props = stats.length ? stats.filter(stat => {
      const status = field(stat, 'status');
      return !status || /\s2\d\d\b/.test(status);
    }).join('') : block;
    if (!props) continue;
    entries.push({
      path, name: posix.basename(path), isDirectory: /<(?:[\w.-]+:)?collection(?=[\s/>])/i.test(props),
      size: Number(field(props, 'getcontentlength')) || 0, contentType: field(props, 'getcontenttype'),
      etag: field(props, 'getetag'), lastModified: field(props, 'getlastmodified')
    });
  }
  return entries;
}

function pairSidecarAssets(entries) {
  const files = entries.filter(entry => !entry.isDirectory);
  const paths = new Map(files.map(file => [file.path.toLowerCase(), file.path]));
  const paired = [];
  for (const file of files) {
    const ext = posix.extname(file.path);
    const suffix = ext.slice(1).toLowerCase();
    if (!audio.has(suffix)) continue;
    const stem = file.path.slice(0, -ext.length).toLowerCase();
    const dir = posix.dirname(stem);
    paired.push({
      ...file, suffix, lrcPath: paths.get(stem + '.lrc') || '',
      trPath: paths.get(stem + '.zh.lrc') || '',
      coverPath: covers.map(name => paths.get(posix.join(dir, name))).find(Boolean) || ''
    });
  }
  return paired;
}

function indexedTrack(file, previous) {
  const { path, size, etag, suffix } = file;
  const id = 'wd:' + createHash('sha256').update(path).digest('hex').slice(0, 24);
  const stem = posix.parse(path).name;
  const parts = stem.split(/\s+-\s+/);
  const artist = parts.length > 1 ? parts.shift().trim() : '';
  const cached = previous?.path === path && previous.etag === etag && previous.size === size ? previous : {};
  return {
    artist, title: parts.join(' - ').trim(), album: posix.basename(posix.dirname(path)), duration: 0,
    coverUrl: '', ...cached, ...file, source: 'webdav', id, key: id, playable: true,
    mimeType: file.contentType?.startsWith('audio/') ? file.contentType : audio.get(suffix)
  };
}

async function readLyrics(response) {
  const tooLarge = () => error('歌词文件超过 256 KiB');
  if (Number(response.headers.get('content-length')) > lyricLimit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > lyricLimit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
}

function createWebDavProvider({ fetchImpl = fetch } = {}) {
  async function request(client, path, depth) {
    const directory = depth != null;
    const url = client.url(path, directory);
    const response = await fetchImpl(url, {
      method: directory ? 'PROPFIND' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: directory ? { ...client.headers, Depth: String(depth) } : client.headers
    });
    if (response.status !== 200 && !(directory && response.status === 207)) {
      await response.body?.cancel();
      throw error(response.status === 404 ? (directory ? '目录不存在' : '歌词文件不存在') :
        'WebDAV 请求失败（HTTP ' + response.status + '）', response.status);
    }
    if (!directory) return readLyrics(response);
    if (depth === 0) {
      await response.body?.cancel();
      return true;
    }
    const xml = await response.text();
    if (!/<(?:[\w.-]+:)?multistatus\b/i.test(xml)) throw error('服务器未返回 WebDAV 目录列表');
    return parsePropfindXml(xml, url);
  }

  async function testConnection(config) {
    try {
      const client = connection(config);
      return success(await request(client, client.root, 0));
    } catch (err) { return failed(err); }
  }

  async function scanLibrary(config, { maxDepth = 6, maxTracks = 5000, prevIndex = null } = {}) {
    try {
      const client = connection(config);
      if (![maxDepth, maxTracks].every(n => Number.isSafeInteger(n) && n >= 0)) throw error('扫描上限无效');
      const previous = Array.isArray(prevIndex) ? new Map(prevIndex.map(t => [t.path, t])) : prevIndex;
      const tracks = [];
      const index = Object.create(null);
      const visited = new Set([client.root]);
      const queue = [{ path: client.root, depth: 0 }];
      for (let i = 0; i < queue.length && tracks.length < maxTracks; i++) {
        const { path, depth } = queue[i];
        const entries = (await request(client, path, 1)).filter(e => posix.dirname(e.path) === path);
        for (const file of pairSidecarAssets(entries)) {
          if (index[file.path]) continue;
          const old = previous instanceof Map ? previous.get(file.path) : previous?.[file.path];
          const track = indexedTrack(file, old);
          index[file.path] = track;
          tracks.push(track);
          if (tracks.length >= maxTracks) break;
        }
        if (depth >= maxDepth) continue;
        for (const entry of entries) {
          if (!entry.isDirectory || visited.has(entry.path)) continue;
          visited.add(entry.path);
          queue.push({ path: entry.path, depth: depth + 1 });
        }
      }
      return success({ tracks, index });
    } catch (err) { return failed(err); }
  }

  function resolveStream(config, track) {
    try {
      const client = connection(config);
      const url = client.url(track.path);
      // 保留播放器按需设置 Range 的能力。
      const suffix = track.suffix || posix.extname(track.path).slice(1).toLowerCase();
      return success({ url, headers: client.headers, mimeType: track.mimeType || audio.get(suffix)
        || 'application/octet-stream', qualityLabel: '原始音质' });
    } catch (err) { return failed(err); }
  }

  async function getLyrics(config, track) {
    try {
      const client = connection(config);
      const [lrc, tr] = await Promise.all([track.lrcPath, track.trPath].map(path =>
        path ? request(client, path) : ''));
      return success({ lrc, tr });
    } catch (err) { return failed(err); }
  }

  function search(tracks, query) {
    const needle = String(query ?? '').trim().toLowerCase();
    return success(tracks.filter(track => [track.title, track.artist, track.album, track.path]
      .some(value => value?.toLowerCase().includes(needle))));
  }

  const parseKey = key => typeof key === 'string' && /^wd:[a-f0-9]{24}$/.test(key)
    ? { source: 'webdav', key, id: key.slice(3) } : null;
  const unsupported = () => failed(new SourceError('webdav', 'E_NOT_IMPLEMENTED', 'WebDAV 不支持远程歌单'));
  return {
    id: 'webdav', label: 'WebDAV', prefix: 'wd:', parseKey, matchKey: key => !!parseKey(key),
    capabilities: Object.freeze({ search: true, playlists: false, playlistTracks: false,
      stream: true, quality: false, lyrics: true, cover: false }),
    testConnection, scanLibrary, search, resolveStream, getLyrics, getLyric: getLyrics,
    getPlaylists: unsupported, getPlaylistTracks: unsupported
  };
}

module.exports = { createWebDavProvider, validateWebDavConfig, parsePropfindXml, pairSidecarAssets };
