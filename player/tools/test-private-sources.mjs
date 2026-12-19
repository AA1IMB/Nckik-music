import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createNavidromeProvider, validateServerUrl, buildSubsonicAuthParams } from '../sources/navidrome.js';
import { createWebDavProvider, validateWebDavConfig, parsePropfindXml, pairSidecarAssets } from '../sources/webdav.js';

async function mock(t, handle) {
  const calls = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const call = { path: decodeURIComponent(url.pathname), params: Object.fromEntries(url.searchParams),
      headers: req.headers, method: req.method, url: req.url };
    calls.push(call);
    handle(call, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { serverUrl: 'http://127.0.0.1:' + server.address().port, calls };
}

function data(result) {
  assert.equal(result.ok, true, result.message);
  return result.data;
}

const song = { id: '42', title: '晴天', artist: '周杰伦', album: '叶惠美', duration: 269,
  coverArt: 'art', bitRate: 960, suffix: 'flac', contentType: 'audio/flac' };
const album = { id: 'a', name: song.album };
const playlist = { id: 'p', name: '收藏', duration: 269, songCount: 1, coverArt: 'art' };
const password = 'privatePassword!秘密';

async function nav(t) {
  const { serverUrl, calls } = await mock(t, ({ path, params }, res) => {
    const replies = {
      ping: { type: 'navidrome', serverVersion: '0.55' },
      search3: { searchResult3: { song: [song] } },
      getPlaylists: { playlists: { playlist: [playlist] } },
      getPlaylist: { playlist: { entry: [song] } },
      getAlbumList2: { albumList2: { album: [album] } },
      getAlbum: { album: { song: [song] } },
      getLyricsBySongId: params.id === '42' ? { lyricsList: { structuredLyrics: [
        { synced: true, line: [{ start: 0, value: '第一句' }, { start: 63549, value: '下一句' }] }
      ] } } : params.id === '43' ? { lyricsList: { structuredLyrics: [
        { synced: false, line: [{ value: '纯文本' }] }
      ] } } : { status: 'failed', error: { code: 70 } },
      getLyrics: { lyrics: { value: '经典歌词' } }
    };
    const payload = replies[/^\/music\/rest\/(\w+)\.view$/.exec(path)?.[1]];
    if (!payload) return res.writeHead(404).end();
    const valid = params.t === createHash('md5').update(password + params.s).digest('hex');
    res.end(JSON.stringify({ 'subsonic-response': valid ? { status: 'ok', ...payload }
      : { status: 'failed', error: { code: 40, message: 'unauthorized' } } }));
  });
  return { calls, config: { serverUrl: serverUrl + '/music///', username: '小明 & Bob', password } };
}

test('Navidrome 地址校验、盐值认证和错误码 40', async t => {
  for (const value of ['ftp://host', 'https://u:p@host', 'http://', 'https://host/?p=secret']) {
    assert.throws(() => validateServerUrl(value));
  }
  assert.equal(validateServerUrl('https://host/music///'), 'https://host/music');
  const { config, calls } = await nav(t);
  const provider = createNavidromeProvider({ randomBytes: n => Buffer.alloc(n, 11) });
  assert.deepEqual(data(await provider.testConnection(config)), { type: 'navidrome', serverVersion: '0.55' });
  const salt = '0b'.repeat(12);
  assert.deepEqual(calls[0].params, buildSubsonicAuthParams(config.username, password, salt));
  assert.deepEqual(calls[0].params, { u: config.username, s: salt,
    t: createHash('md5').update(password + salt).digest('hex'), v: '1.16.1', c: 'NckiksMusic', f: 'json' });
  assert.ok(!decodeURIComponent(calls[0].url).includes(password));
  const bad = await provider.testConnection({ ...config, password: 'wrong' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_AUTH_REQUIRED');
  assert.equal(bad.legacyCode, 40);
  assert.match(bad.message, /账号或密码错误/);
});

test('Navidrome 搜索、歌单、专辑和每次独立签名的播放与封面地址', async t => {
  const { config, calls } = await nav(t);
  const p = createNavidromeProvider();
  const songs = data(await p.search(config, '晴天', 7));
  const { coverArt, ...fields } = song;
  assert.deepEqual(songs, [{ ...fields, id: 'nd:42', key: 'nd:42', source: 'navidrome',
    coverArtId: coverArt, coverUrl: '', playable: true }]);
  assert.equal(p.parseKey(songs[0].id).id, '42');
  assert.equal(calls[0].params.query, '晴天');
  assert.equal(calls[0].params.songCount, '7');
  assert.equal(calls[0].params.albumCount, '0');
  assert.equal(calls[0].params.artistCount, '0');
  assert.deepEqual(data(await p.getPlaylists(config)), [{ id: 'p', name: '收藏',
    duration: 269, songCount: 1, coverArtId: 'art' }]);
  assert.deepEqual(data(await p.getPlaylistTracks(config, 'p')), songs);
  assert.equal(calls.at(-1).params.id, 'p');
  assert.deepEqual(data(await p.getAlbums(config)), [album]);
  assert.equal(calls.at(-1).params.type, 'newest');
  assert.equal(calls.at(-1).params.size, '30');
  assert.equal(calls.at(-1).params.offset, '0');
  assert.deepEqual(data(await p.getAlbumTracks(config, 'a')), songs);
  assert.equal(calls.at(-1).params.id, 'a');
  const salts = new Set();
  for (const quality of ['lossless', 'hires', 'standard', 'higher', 'exhigh']) {
    const stream = data(await p.resolveStream(config, 'nd:42', quality));
    assert.deepEqual(stream.headers, {});
    const { pathname, searchParams: q } = new URL(stream.url);
    assert.equal(pathname, '/music/rest/stream.view');
    assert.equal(q.get('id'), '42');
    assert.equal(q.get('t'), createHash('md5').update(password + q.get('s')).digest('hex'));
    salts.add(q.get('s'));
    if (['lossless', 'hires'].includes(quality)) {
      assert.equal(q.get('format'), 'raw');
      assert.equal(q.has('maxBitRate'), false);
    } else assert.equal(q.get('maxBitRate'), quality === 'standard' ? '128' : '320');
  }
  assert.equal(p.resolveCoverUrl(config, '  '), null);
  const cover = new URL(p.resolveCoverUrl(config, 'art'));
  assert.equal(cover.pathname, '/music/rest/getCoverArt.view');
  assert.equal(cover.searchParams.get('id'), 'art');
  assert.equal(cover.searchParams.get('size'), '500');
  salts.add(cover.searchParams.get('s'));
  assert.equal(salts.size, 6);
});

test('Navidrome 同步歌词、纯文本及经典接口回退', async t => {
  const { config, calls } = await nav(t);
  const p = createNavidromeProvider();
  const lyrics = async songId => data(await p.getLyrics(config, { ...song, songId })).lrc;
  assert.equal(await lyrics('nd:42'), '[00:00.00]第一句\n[01:03.54]下一句');
  assert.equal(await lyrics('43'), '纯文本');
  assert.equal(await lyrics('44'), '经典歌词');
  assert.equal(calls.length, 4);
  assert.equal(calls.at(-1).params.artist, song.artist);
  assert.equal(calls.at(-1).params.title, song.title);
});

function entry(path, dir = false, prefix = 'd:', props = '') {
  return '<' + prefix + 'response><href>' + encodeURI(path).replaceAll('&', '&amp;') +
    '</href><D:propstat><d:prop><resourcetype>' + (dir ? '<d:collection/>' : '') +
    '</resourcetype>' + props + '</d:prop><status>HTTP/1.1 200 OK</status></D:propstat></' + prefix + 'response>';
}
const xml = (...rows) => '<D:multistatus xmlns:D="DAV:" xmlns:d="DAV:">' + rows.join('') + '</D:multistatus>';

test('WebDAV 混合命名空间、中文路径、实体、目录及跨目录配对', () => {
  const entries = parsePropfindXml(xml(entry('/库/'), entry('/库/周杰伦/', true, 'D:'),
    entry('A & B/', true, '').replace('<d:collection/>', '<collection></collection>'),
    entry('A & B.FLAC', false, 'd:', '<getcontentlength>123</getcontentlength>' +
      '<getcontenttype>audio/flac</getcontenttype><getlastmodified>今天</getlastmodified>' +
      '<getetag>&quot;&lt;&gt;&apos;&amp;&#65;&#x42;&quot;</getetag>'),
    entry('A & B.LRC'), entry('folder.png'), entry('other/cover.jpg'), entry('https://example.org/music.mp3')
  ), 'https://dav.example/库/');
  assert.equal(entries.length, 6);
  assert.equal(entries[0].path, '/库/周杰伦');
  assert.ok(entries[0].isDirectory && entries[1].isDirectory);
  assert.deepEqual(entries[2], { path: '/库/A & B.FLAC', name: 'A & B.FLAC', isDirectory: false,
    size: 123, contentType: 'audio/flac', lastModified: '今天', etag: '"<>\'&AB"' });
  const [file] = pairSidecarAssets(entries);
  assert.equal(file.lrcPath, '/库/A & B.LRC');
  assert.equal(file.coverPath, '/库/folder.png');
});

const basic = 'Basic ' + Buffer.from('用户:密码').toString('base64');
const root = '/dav/音乐/';
const folder = root + '周杰伦/叶惠美/';
const stem = folder + '周杰伦 - 晴天';
async function dav(t) {
  const { calls, serverUrl } = await mock(t, ({ method, path, headers }, res) => {
    if (path === '/dav/public/') return res.writeHead(200).end();
    if (path === '/dav/forbidden/') return res.writeHead(403).end();
    if (![basic, 'Bearer secret'].includes(headers.authorization)) return res.writeHead(401).end();
    if (method === 'GET') {
      if (path === stem + '.lrc') return res.end('原文');
      if (path === stem + '.zh.lrc') return res.end('译文');
      if (path === stem + '.flac' && headers.range === 'bytes=2-') return res.writeHead(206).end('34');
      if (path === root + 'large.lrc') {
        res.write(Buffer.alloc(256 * 1024));
        return res.end('超限');
      }
      return res.writeHead(404).end();
    }
    if (method !== 'PROPFIND') return res.writeHead(405).end();
    const dirs = {
      [root]: [entry(root + '周杰伦/', true), entry(root + '周杰伦', true), entry('readme.txt'), entry('Solo.mp3')],
      [root + '周杰伦/']: [entry(root, true), entry(folder, true)],
      [folder]: [entry(stem + '.flac', false, 'D:', '<getetag>v1</getetag><getcontentlength>4</getcontentlength>'),
        entry(stem + '.lrc'), entry(stem + '.zh.lrc'), entry('cover.jpg'), entry('notes.pdf')]
    };
    if (!dirs[path]) return res.writeHead(404).end();
    res.writeHead(207).end(xml(entry(path, true), ...dirs[path]));
  });
  return { calls, config: { serverUrl: serverUrl + '/dav/', rootPath: '/音乐/', username: '用户', password: '密码' } };
}

test('WebDAV 连接验证、认证方式及目录错误', async t => {
  const { config, calls } = await dav(t);
  const p = createWebDavProvider();
  assert.throws(() => validateWebDavConfig({ ...config, rootPath: '../other' }));
  data(await p.testConnection(config));
  data(await p.testConnection({ ...config, authType: 'bearer', token: 'secret' }));
  data(await p.testConnection({ ...config, authType: 'anonymous', rootPath: 'public' }));
  assert.deepEqual(calls.map(c => c.headers.authorization), [basic, 'Bearer secret', undefined]);
  assert.ok(calls.every(c => c.headers.depth === '0'));
  assert.equal((await p.testConnection({ ...config, password: '错误' })).message, '账号或密码错误');
  assert.equal((await p.testConnection({ ...config, rootPath: 'forbidden' })).message, '账号或密码错误');
  assert.equal((await p.testConnection({ ...config, rootPath: '/missing' })).message, '目录不存在');
});

test('两种音源均限制请求时间，网络错误不会回显凭证', async () => {
  const config = { serverUrl: 'https://example.org', username: '用户', password };
  for (const create of [createNavidromeProvider, createWebDavProvider]) {
    let signal;
    const provider = create({ fetchImpl: async (_, options) => {
      signal = options.signal;
      throw new Error(password);
    } });
    const result = await provider.testConnection(config);
    assert.ok(signal instanceof AbortSignal);
    assert.equal(result.ok, false);
    assert.match(result.message, /网络/);
    assert.ok(!JSON.stringify(result).includes(password));
    const timeout = create({ fetchImpl: async () => { throw new DOMException('', 'TimeoutError'); } });
    assert.match((await timeout.testConnection(config)).message, /超时/);
  }
});

test('WebDAV 特殊字符只解码一次，播放时保留文件名原意', () => {
  const config = { serverUrl: 'https://example.org/dav', rootPath: '/音乐' };
  const name = '100% #1 ? %20 & 空格.opus';
  const encoded = encodeURIComponent(name);
  const [file] = parsePropfindXml(xml('<response><href>' + encoded + '</href></response>'),
    'https://example.org/dav/音乐/');
  assert.equal(file.name, name);
  const stream = data(createWebDavProvider().resolveStream(config, file));
  assert.equal(stream.url, encodeURI('https://example.org/dav/音乐/') + encoded);
  assert.equal(stream.mimeType, 'audio/opus');
  assert.deepEqual(stream.headers, {});
});

test('WebDAV 递归去重、文件配对、增量扫描、搜索及上限', async t => {
  const { config, calls } = await dav(t);
  const p = createWebDavProvider();
  const { tracks, index } = data(await p.scanLibrary(config));
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.headers.depth === '1'));
  assert.equal(tracks.length, 2);
  const [solo, track] = tracks;
  assert.equal(solo.title, 'Solo');
  assert.equal(solo.coverPath, '');
  assert.equal(track.id, 'wd:' + createHash('sha256').update(stem + '.flac').digest('hex').slice(0, 24));
  assert.equal(track.artist, '周杰伦');
  assert.equal(track.title, '晴天');
  assert.equal(track.album, '叶惠美');
  assert.equal(track.coverPath, folder + 'cover.jpg');
  assert.equal(track.lrcPath, stem + '.lrc');
  assert.equal(track.trPath, stem + '.zh.lrc');
  assert.deepEqual(data(p.search(tracks, 'sOLO')), [solo]);
  assert.deepEqual(data(p.search(tracks, '叶惠美')), [track]);
  track.duration = 269;
  track.title = '标签标题';
  const rescan = async opts => data(await p.scanLibrary(config, opts)).tracks;
  assert.equal((await rescan({ prevIndex: index }))[1].title, '标签标题');
  track.etag = 'v0';
  assert.equal((await rescan({ prevIndex: index }))[1].duration, 0);
  track.etag = 'v1';
  track.size++;
  assert.equal((await rescan({ prevIndex: index }))[1].title, '晴天');
  assert.equal((await rescan({ maxDepth: 1 })).length, 1);
  assert.equal((await rescan({ maxTracks: 1 })).length, 1);
});

test('WebDAV 播放地址、分段请求、双语歌词及流式大小限制', async t => {
  const { config, calls } = await dav(t);
  const p = createWebDavProvider();
  const track = data(await p.scanLibrary(config)).tracks[1];
  const stream = data(p.resolveStream(config, track));
  assert.equal(stream.url, new URL(config.serverUrl).origin + encodeURI(stem + '.flac'));
  assert.deepEqual(stream.headers, { Authorization: basic });
  assert.equal(stream.mimeType, 'audio/flac');
  const response = await fetch(stream.url, { headers: { ...stream.headers, Range: 'bytes=2-' } });
  assert.equal(response.status, 206);
  assert.equal(await response.text(), '34');
  assert.deepEqual(data(await p.getLyrics(config, track)), { lrc: '原文', tr: '译文' });
  assert.ok(calls.slice(-2).every(c => c.headers.authorization === basic));
  assert.match((await p.getLyrics(config, { lrcPath: root + 'large.lrc' })).message, /256 KiB/);
  assert.equal(p.resolveStream(config, { path: '/dav/其他/音乐.flac' }).ok, false);
});
