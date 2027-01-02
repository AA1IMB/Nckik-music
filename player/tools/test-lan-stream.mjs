import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import trust from '../main/lan-trust.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import stream from '../main/lan-stream.js';

const { createLanStreamServer } = stream;
const host = '127.0.0.1';
const secret = 'C:\\私有\\不要公开.flac';
const cover = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const online = ['ne:123', 'bil:BV1234567890:2', 'qq:12345678', 'kg:' + 'a'.repeat(32)];
const bytes = Buffer.concat([Buffer.from('fLaC'), Buffer.from(Array.from({ length: 65537 }, (_, i) => i % 256))]);

async function setup(t, allowOffline = false) {
  const dir = await mkdtemp(join(tmpdir(), 'nckik-lan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, '原盘.FLAC');
  const wav = join(dir, '第二首.wav');
  await writeFile(filePath, bytes);
  await writeFile(wav, bytes.subarray(8));
  const tracks = [
    { path: join(dir, '原盘.cue#2'), audioFile: filePath, title: 'Echo', artist: '甲', album: 'Blue',
      startSec: 12.75, endSec: 80, duration: 67.25, hasCover: true, hasLyrics: true, filePath },
    { path: wav, title: '雨', artist: 'ECHO', album: 'Blue', filePath: secret },
    { path: secret, title: secret, artist: dir, album: 'Echo' }
  ];
  const id = 'lan:' + createHash('sha256').update(tracks[0].path).digest('hex').slice(0, 24);
  const commands = [];
  const playlists = [];
  const received = [];
  const state = {
    playing: false, positionSec: 1.25, durationSec: 67.25, volume: 0.8, muted: false, playMode: 'list',
    exclusive: true, bitPerfect: true, audioPath: secret, track: tracks[0], queueIndex: 0, queueLength: 2,
    queuePreview: [tracks[0], online[0]], filePath, revision: 'r1'
  };
  const server = createLanStreamServer({
    allowLoopback: true, appVersion: '2.2.0', getLibrary: async () => tracks,
    getPlaylists: async () => playlists,
    getTrackMedia(track) {
      if (track === tracks[2]) throw new Error(secret);
      return track === tracks[0] ? { filePath, cover: { buffer: cover, mime: 'image/jpeg' }, lrc: '歌词', tr: '翻译' } : {};
    },
    getPlayerState: () => state,
    runRemoteCommand(payload) {
      commands.push(payload);
      if (payload.command === 'pauseHandoff') return payload.revision === state.revision;
      state.playing = true;
    },
    exportHandoff: options => options?.preview ? {
      offset: 0, total: 5, revision: state.revision, currentIndex: 3, playing: true, positionSec: 2,
      items: [{ private: true }, { id: tracks[0].path }, { id: tracks[2].path }, { id: online[0] }, { id: online[0] }]
    } : ({
      exportedAt: 123, currentIndex: 1, playing: true, positionSec: 7.25,
      items: [tracks[0], tracks[1].path, ...online, {
        id: online[0], title: '歌名', source: 'ne', coverUrl: 'https://example.org/cover.jpg', startSec: 2, endSec: 19
      }]
    }),
    applyHandoff: payload => {
      if (payload.revision && payload.revision !== state.revision) return { applied: false };
      received.push(payload);
      return { applied: true, started: payload.playing };
    }
  });
  t.after(() => server.stop());
  const details = await server.start({ host, allowOffline });
  const url = new URL(details.pairUrl);
  const token = url.searchParams.get('token');
  const request = (path, options = {}) => fetch(url.origin + path, {
    ...options, headers: { Authorization: 'Bearer ' + token, ...options.headers }
  });
  async function json(path, status = 200, options) {
    const response = await request(path, options);
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const raw = await response.text();
    assert.doesNotMatch(raw, /filePath|C:\\\\/i);
    assert.ok(!raw.includes(JSON.stringify(dir).slice(1, -1)));
    return JSON.parse(raw);
  }
  const post = (path, body, status) => json(path, status, {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }
  });
  return { server, details, url, token, request, json, post, tracks, playlists, id, commands, received, dir };
}

test('自建歌单单独授权，仅共享当前曲库中的本地整曲并保留顺序', async t => {
  const { server, json, tracks, playlists, dir } = await setup(t, true);
  const second = { path: join(dir, '第三首.wav'), title: '风' };
  tracks.push(second);
  playlists.push({ name: '自建', id: 'hidden-id', tracks: [second.path, tracks[0].path, ...online, 'wd:a', 'nd:b',
    tracks[1].path, tracks[1].path, join(dir, '未入库.wav')] },
    { name: '不可保存', id: 'private', tracks: online });
  assert.equal((await json('/api/library')).offlinePlaylists, undefined);
  await json('/api/offline-playlists', 403);
  server.setTransfer({ rateMiB: 0, sharePlaylists: true });
  assert.equal((await json('/api/library')).offlinePlaylists, true);
  const { playlists: summary } = await json('/api/offline-playlists');
  assert.equal(summary.length, 1);
  assert.match(summary[0].id, /^[a-f0-9]{24}$/);
  assert.deepEqual(summary[0], { id: summary[0].id, name: '自建', count: 2 });
  const url = '/api/offline-playlists/' + summary[0].id;
  assert.deepEqual((await json(url)).items.map(i => i.title), ['风', '雨']);
  tracks.pop();
  assert.deepEqual((await json(url)).items.map(i => i.title), ['雨']);
  server.setOffline(false);
  await json(url, 403);
  server.setOffline(true);
  await json(url, 403);
  assert.equal(server.status().sharePlaylists, false);
});

test('限制保存速率时可串流、查看进度并实时调整，任务结束清空状态', async t => {
  const { server, json, request, tracks } = await setup(t, true);
  assert.throws(() => server.setTransfer({ rateMiB: -1 }));
  await writeFile(tracks[1].path, Buffer.alloc(1024 * 1024, 9));
  const id = (await json('/api/library')).items[1].id;
  const manifest = await json('/api/manifest/' + id);
  server.setTransfer({ rateMiB: 1 });
  const start = performance.now();
  const response = await request('/api/download/' + id, { headers: { Range: 'bytes=0-', 'If-Match': manifest.etag } });
  assert.equal(response.status, 206);
  const task = server.status().transfer;
  assert.equal(task.title, '雨');
  assert.equal(task.rateMiB, 1);
  assert.ok(task.done > 0 && task.done < task.size);
  const stream = await request('/api/stream/' + id, { headers: { Range: 'bytes=0-7' } });
  assert.equal((await stream.arrayBuffer()).byteLength, 8);
  await json('/api/manifest/' + id, 429);
  server.setTransfer({ rateMiB: 2 });
  assert.equal(server.status().transfer.rateMiB, 2);
  assert.equal((await response.arrayBuffer()).byteLength, manifest.size);
  assert.ok(performance.now() - start > 400);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(server.status().transfer, null);
});

test('保存默认关闭，授权后只接受本地整曲，文件替换后拒绝旧分段', async t => {
  const normal = await setup(t);
  const track = (await normal.json('/api/library')).items[1];
  assert.equal(track.canSave, undefined);
  await normal.json('/api/manifest/' + track.id, 403);
  const { request, json, tracks, id } = await setup(t, true);
  const items = (await json('/api/library')).items;
  assert.equal(items[0].canSave, undefined);
  await json('/api/manifest/' + id, 403);
  assert.equal(items[1].canSave, true);
  const manifest = await json('/api/manifest/' + items[1].id);
  assert.equal(manifest.sha256, createHash('sha256').update(bytes.subarray(8)).digest('hex'));
  const path = '/api/download/' + items[1].id;
  const headers = { Range: 'bytes=10-', 'If-Match': manifest.etag };
  const response = await request(path, { headers });
  assert.equal(response.status, 206);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(18));
  await writeFile(tracks[1].path, bytes);
  await json(path, 412, { headers });
});

test('离线专辑跨搜索分页，按碟号和曲号排序，隔离同名专辑和分轨', async t => {
  const { tracks, dir, json } = await setup(t, true);
  Object.assign(tracks[1], { albumArtist: '甲', trackNumber: 3, sampleRate: 96000, bitDepth: 24, year: 2024 });
  tracks.push({ ...tracks[1], path: join(dir, 'a.wav'), title: '开头', trackNumber: 1 },
    { ...tracks[1], path: join(dir, 'b.wav'), title: '下碟', discNumber: 2, trackNumber: 1 },
    { ...tracks[1], path: join(dir, 'c.wav'), albumArtist: '乙' });
  const [seed] = (await json('/api/library?q=雨&limit=1')).items;
  const { items } = await json('/api/album/' + seed.id);
  assert.deepEqual(items.map(row => row.title), ['开头', '雨', '下碟']);
  assert.deepEqual(items.map(row => row.trackNumber), [1, 2, 3]);
  assert.deepEqual(items.map(row => row.discNumber), [0, 0, 2]);
  assert.ok(items.every(row => row.albumArtist === '甲' && row.sampleRate === 96000 && row.bitDepth === 24 && row.year === '2024'));
  assert.ok(items.every(row => row.offlineAlbum === seed.offlineAlbum && row.canSave));
  const normal = await setup(t);
  await normal.json('/api/album/' + (await normal.json('/api/library')).items[1].id, 403);
});

test('运行中撤销保存权限会中断下载，保留原有串流和配对', async t => {
  const { server, request, json, tracks, details } = await setup(t);
  const item = (await json('/api/library')).items[1];
  await writeFile(tracks[1].path, Buffer.alloc(16 * 1024 * 1024));
  assert.equal(server.setOffline(true).pairUrl, details.pairUrl);
  const manifest = await json('/api/manifest/' + item.id);
  const response = await request('/api/download/' + item.id, {
    headers: { Range: 'bytes=0-', 'If-Match': manifest.etag }
  });
  assert.equal(response.status, 206);
  server.setOffline(false);
  await assert.rejects(response.arrayBuffer());
  const denied = await request('/api/manifest/' + item.id);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('x-nckik-offline'), 'disabled');
  assert.equal((await json('/api/library')).items[1].canSave, undefined);
  const stream = await request('/api/stream/' + item.id, { headers: { Range: 'bytes=0-7' } });
  assert.equal((await stream.arrayBuffer()).byteLength, 8);
  server.setOffline(true);
  assert.equal((await json('/api/library')).items[1].canSave, true);
});

test('播放期间自动收紧下载限速，结束串流后恢复用户选择', async t => {
  const { server, request, json, tracks } = await setup(t, true);
  await writeFile(tracks[1].path, Buffer.alloc(16 * 1024 * 1024));
  const item = (await json('/api/library')).items[1];
  const manifest = await json('/api/manifest/' + item.id);
  server.setTransfer({ rateMiB: 8 });
  const player = await request('/api/stream/' + item.id);
  const download = await request('/api/download/' + item.id, {
    headers: { Range: 'bytes=0-', 'If-Match': manifest.etag }
  });
  assert.equal(server.status().transfer.rateMiB, 4);
  server.setTransfer({ rateMiB: 2 });
  assert.equal(server.status().transfer.rateMiB, 2);
  server.setTransfer({ rateMiB: 0 });
  assert.equal(server.status().transfer.rateMiB, 4);
  await player.body.cancel();
  for (let i = 0; i < 40 && server.status().transfer?.rateMiB; i++)
    await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(server.status().transfer.rateMiB, 0);
  await download.body.cancel();
});

test('离线专辑仅列授权整曲，复用摘要且不返回不完整清单', async t => {
  const { server, tracks, json, request, dir } = await setup(t, true);
  const root = '/api/offline-album/';
  const seed = tracks[1];
  Object.assign(seed, { discNumber: 2, trackNumber: 1, year: 2024, albumArtist: '甲' });
  const first = { ...seed, path: tracks[0].audioFile, discNumber: 1, trackNumber: 7, title: dir };
  tracks.push(first, ...[...online, 'navidrome:123', 'https://private.invalid/a.wav', 'relative.wav']
    .map(path => ({ ...seed, path })), { ...seed, path: join(dir, '分轨.wav'), cueFile: '分轨.cue' },
    { ...seed, path: join(dir, '片段.wav'), endSec: 4 }, { ...seed, path: join(dir, '起点.wav'), startSec: 4 });
  const { offlineAlbum: key, id } = (await json('/api/library')).items[1];
  assert.ok((await json('/api/info')).capabilities.includes('offline-album-diff'));
  const manifest = await json('/api/manifest/' + id);
  const open = fs.open;
  let reads = 0;
  t.mock.method(fs, 'open', async (...args) => {
    const file = await open(...args);
    const stream = file.createReadStream.bind(file);
    file.createReadStream = options => { reads++; return stream(options); };
    return file;
  });
  const page = await json(root + key);
  assert.equal(reads, 2);
  assert.deepEqual(page.album, { albumKey: key, album: 'Blue', albumArtist: '甲', year: '2024',
    total: 2, revision: page.album.revision });
  assert.match(page.album.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(page.items.map(i => [i.title, i.discNumber, i.trackNumber]), [['', 1, 7], ['雨', 2, 1]]);
  const library = (await json('/api/library')).items;
  for (const item of page.items) {
    const expected = library.find(i => i.id === item.id);
    assert.deepEqual(item, { ...expected, size: item.size, etag: item.etag, sha256: item.sha256 });
    assert.equal(item.offlineAlbum, key);
    assert.match(item.etag, /^"[a-f0-9]{64}"$/);
    const content = item.id === id ? bytes.subarray(8) : bytes;
    assert.equal(item.size, content.length);
    assert.equal(item.sha256, createHash('sha256').update(content).digest('hex'));
  }
  assert.equal(page.items[1].etag, manifest.etag);
  assert.deepEqual(await json(root + encodeURIComponent(key)), page);
  assert.deepEqual(await json(root + key.slice(4)), page);
  assert.equal(reads, 2);
  await writeFile(seed.path, '新内容');
  const updated = await json(root + key);
  assert.equal(reads, 3);
  assert.notEqual(updated.album.revision, page.album.revision);
  for (const field of ['size', 'etag', 'sha256']) assert.notEqual(updated.items[1][field], page.items[1][field]);
  assert.deepEqual(await json(root + '0'.repeat(24), 404), {
    ok: false, code: 'ALBUM_NOT_FOUND', error: '未在电脑授权曲库中找到对应专辑，暂时无法核对'
  });
  await writeFile(first.path, '');
  assert.equal((await json(root + key, 503)).code, 'DIR_UNAVAILABLE');
  await rm(first.path);
  assert.deepEqual(await json(root + key, 503), {
    ok: false, code: 'DIR_UNAVAILABLE', error: '电脑目录或文件暂不可用，暂时无法核对'
  });
  server.setOffline(false);
  const denied = await request(root + key);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('x-nckik-offline'), 'disabled');
  assert.ok(!(await json('/api/info')).capabilities.includes('offline-album-diff'));
});

test('核对期间版本变化或撤权中止清单', async t => {
  const { tracks, server, json, request } = await setup(t, true);
  const url = '/api/offline-album/' + (await json('/api/library')).items[1].offlineAlbum;
  const open = fs.open;
  let revoke = false;
  t.mock.method(fs, 'open', async (...args) => {
    const file = await open(...args);
    const stat = file.stat.bind(file);
    let calls = 0;
    file.stat = async () => {
      if (++calls === 2) {
        if (revoke) server.setOffline(false);
        else await writeFile(tracks[1].path, '正在更新');
      }
      return stat();
    };
    return file;
  });
  assert.equal((await json(url, 409)).code, 'FILE_CHANGED');
  revoke = true;
  const denied = await request(url);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('x-nckik-offline'), 'disabled');
});

test('加密配对只有一次，重启可重连，撤权只影响指定手机', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nckik-trust-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = { isEncryptionAvailable: () => true, encryptString: v => Buffer.from(v), decryptString: v => v.toString() };
  const openTrust = () => trust.openTrust(dir, storage);
  const server = createLanStreamServer({ allowLoopback: true, openTrust, getLibrary: async () => [],
    getPlaylists: async () => [] });
  t.after(() => server.stop());
  const start = () => server.start({ host, secure: true });
  const identity = await openTrust();
  let url = new URL((await start()).pairUrl);
  assert.equal(url.hash, '#' + identity.pin);
  const call = (path, token, name) => new Promise((resolve, reject) => {
    const req = https.request(new URL(path, url), {
      method: name ? 'POST' : 'GET', ca: identity.tls.cert, agent: false,
      checkServerIdentity: (_, cert) => cert.fingerprint256.replaceAll(':', '').toLowerCase() === identity.pin
        ? undefined : Error('电脑身份不匹配'),
      headers: { Authorization: 'Bearer ' + token }
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, offlineHeader: res.headers['x-nckik-offline'], ...JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end(name ? JSON.stringify(typeof name === "object" ? name : { name }) : undefined);
  });
  const enroll = name => call('/api/enroll', url.searchParams.get('token'), name);
  const first = await enroll('手机甲');
  assert.equal(first.status, 200);
  assert.equal((await enroll('重复')).status, 403);
  assert.equal((await call('/api/library', url.searchParams.get('token'))).status, 403);
  url = new URL(server.regenerateToken().pairUrl);
  const second = await enroll('手机乙');
  assert.equal(second.status, 200);
  server.stop();
  url = new URL((await start()).pairUrl);
  const status = server.status();
  assert.equal(status.trustedDevices.length, 2);
  const id = status.trustedDevices[0].id;
  const packet = { action:'send', base:'#123456', panel:'#654321', accent:'#abcdef', fontFile:'拒绝传输' };
  const theme = (body, token = first.token) => call('/api/theme', token, body);
  assert.ok((await call('/api/info', first.token)).capabilities.includes('theme-v1'));
  assert.equal((await theme({ ...packet, base:'url(file:)' })).status, 409);
  assert.equal((await theme(packet)).status, 200);
  const incoming = server.status().trustedDevices[0].colors;
  assert.equal(incoming.base, packet.base);
  assert.ok(!('fontFile' in incoming));
  assert.equal(server.status().trustedDevices[1].colors, null);
  server.theme({ id, action:'consume', ticket:incoming.ticket });
  assert.throws(() => server.theme({ id, action:'consume', ticket:incoming.ticket }));
  server.theme({ id, ...packet });
  const sent = (await theme({ action:'peek' })).colors;
  assert.equal(sent.accent, packet.accent);
  assert.equal((await theme({ action:'peek' }, second.token)).colors, null);
  server.theme({ id, ...packet });
  assert.equal((await theme({ action:'consume', ticket:sent.ticket })).status, 409);
  const latest = (await theme({ action:'peek' })).colors;
  assert.equal((await theme({ action:'consume', ticket:latest.ticket })).status, 200);
  assert.equal((await theme({ action:'peek' })).colors, null);
  assert.ok(!JSON.stringify(status).includes(first.token));
  assert.equal((await call('/api/ping', first.token)).status, 204);
  server.setOffline(true);
  server.allowDevice({ id: status.trustedDevices[0].id, enabled: true });
  server.setTransfer({ rateMiB: 1, sharePlaylists: true });
  assert.equal((await call('/api/offline-playlists', first.token)).status, 200);
  assert.equal((await call('/api/offline-playlists', second.token)).status, 403);
  assert.ok((await call('/api/info', first.token)).capabilities.includes('offline'));
  assert.ok(!(await call('/api/info', second.token)).capabilities.includes('offline'));
  assert.ok((await call('/api/info', first.token)).capabilities.includes('offline-album-diff'));
  assert.ok(!(await call('/api/info', second.token)).capabilities.includes('offline-album-diff'));
  const albumUrl = '/api/offline-album/' + '0'.repeat(24);
  assert.equal((await call(albumUrl, first.token)).status, 404);
  assert.equal((await call(albumUrl, second.token)).offlineHeader, 'disabled');
  server.allowDevice({ id: status.trustedDevices[0].id, enabled: false });
  const denied = await call(albumUrl, first.token);
  assert.equal(denied.status, 403);
  assert.equal(denied.offlineHeader, 'disabled');
  assert.ok(!(await call('/api/info', first.token)).capabilities.includes('offline-album-diff'));
  assert.equal((await call('/api/offline-playlists', first.token)).status, 403);
  assert.ok(!(await call('/api/info', first.token)).capabilities.includes('offline'));
  server.revoke(status.trustedDevices[0].id);
  const revoked = await call(albumUrl, first.token);
  assert.equal(revoked.status, 403);
  assert.equal(revoked.offlineHeader, 'disabled');
  assert.equal((await call('/api/library', first.token)).status, 403);
  assert.equal((await call('/api/library', second.token)).status, 200);
  assert.equal((await openTrust()).list().length, 1);
});

test('只允许本机私网地址或显式启用的回环地址，配对页支持网页和 JSON', async t => {
  for (const allowLoopback of [false, 1]) {
    const server = createLanStreamServer({ allowLoopback });
    for (const address of [host, '127.0.0.2', '0.0.0.0', '8.8.8.8', '::1', 'localhost']) {
      await assert.rejects(server.start({ host: address }), /私有 IPv4/);
    }
  }
  const { details, token, url, json } = await setup(t);
  assert.equal(details.running, true);
  assert.equal(details.trackCount, 3);
  assert.equal(url.hostname, host);
  assert.equal(url.pathname, '/pair');
  assert.match(details.qrSvg, /^<svg/);
  assert.match(token, /^[\w-]{32}$/);
  assert.ok(!details.tokenPreview.includes(token));
  assert.match(await (await fetch(url)).text(), /配对成功/);
  const info = await json('/api/info');
  assert.deepEqual(info, {
    ok: true, schema: 'nckik-lan-link', version: 1, appVersion: '2.2.0',
    deviceName: details.deviceName, capabilities: ['stream', 'remote', 'handoff', 'handoff-preview'], trackCount: 3
  });
  assert.deepEqual(await (await fetch(url, { headers: { Accept: 'application/json' } })).json(), info);
});

test('鉴权成功重置计数，轮换后旧码失效，连续失败 20 次自动关闭', async t => {
  const { server, json, url, token } = await setup(t);
  assert.equal((await fetch(url.origin + '/pair')).status, 403);
  assert.equal((await fetch(url.origin + '/api/info')).status, 403);
  const wrong = { headers: { Authorization: 'Bearer ' + 'x'.repeat(32) } };
  await json('/api/info', 403, wrong);
  await json('/api/info');
  await json('/api/info?token=' + token, 200, wrong);
  const next = server.regenerateToken();
  assert.notEqual(next.pairUrl, url.href);
  await json('/api/info', 403);
  assert.equal((await fetch(next.pairUrl)).status, 200);
  for (let i = 0; i < 19; i++) await json('/api/info', 403, wrong);
  assert.deepEqual(await json('/api/info', 429, wrong), { ok: false, error: '鉴权失败次数过多，请重新生成配对码' });
  assert.equal(server.status().running, false);
  assert.equal((await fetch((await server.start({ host })).pairUrl)).status, 200);
});

test('曲库搜索、分页、实时更新及路径脱敏', async t => {
  const { json, tracks, id } = await setup(t);
  const page = await json('/api/library?q=eCho&offset=1&limit=1');
  assert.equal(page.total, 3);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].title, '雨');
  const all = await json('/api/library?limit=600&offset=-1');
  assert.equal(all.limit, 500);
  assert.equal(all.offset, 0);
  assert.equal(all.items[0].id, id);
  assert.equal(all.items[0].mimeType, 'audio/flac');
  assert.equal((await json('/api/library?limit=0')).limit, 1);
  await json('/api/lyrics/' + all.items[2].id, 500);
  tracks.shift();
  assert.equal((await json('/api/library?q=blue')).total, 1);
  await json('/api/stream/' + id, 404);
});

test('原盘字节、分轨边界、区间、封面与歌词', async t => {
  const { request, json, id } = await setup(t);
  const path = '/api/stream/' + encodeURIComponent(id);
  const range = (Range, method = 'GET') => request(path, { method, headers: { Range } });
  const full = await request('/api/stream/' + id.slice(4));
  assert.equal(full.status, 200);
  for (const [key, value] of Object.entries({
    'accept-ranges': 'bytes', 'content-type': 'audio/flac', 'cache-control': 'private, no-store',
    'x-nckik-start-sec': '12.75', 'x-nckik-end-sec': '80', 'content-length': String(bytes.length)
  })) assert.equal(full.headers.get(key), value);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  const head = await request(path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get('content-length')), bytes.length);
  assert.equal(await head.text(), '');
  for (const [spec, start, end] of [['0-15', 0, 15], ['128-888', 128, 888], ['-11', bytes.length - 11, bytes.length - 1],
    ['65530-', 65530, bytes.length - 1], ['65530-99999', 65530, bytes.length - 1]]) {
    const result = await range('bytes=' + spec);
    assert.equal(result.status, 206);
    assert.equal(result.headers.get('content-range'), 'bytes ' + start + '-' + end + '/' + bytes.length);
    assert.equal(Number(result.headers.get('content-length')), end - start + 1);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes.subarray(start, end + 1));
  }
  const multi = await range('bytes=0-3,8-10');
  assert.equal(multi.status, 206);
  assert.match(multi.headers.get('content-type'), /^multipart\/byteranges/);
  assert.match(await multi.text(), /fLaC[\s\S]+Content-Range: bytes 8-10/);
  for (const spec of ['bytes=9-4', 'bytes=-0', 'bytes=999999-', 'bytes=x', 'items=1-2']) {
    const result = await range(spec);
    assert.equal(result.status, 416);
    assert.equal(result.headers.get('content-range'), 'bytes */' + bytes.length);
  }
  const image = await request('/api/cover/' + id);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), cover);
  assert.deepEqual(await json('/api/lyrics/' + id), { ok: true, lrc: '歌词', tr: '翻译' });
  const wavId = (await json('/api/library')).items[1].id;
  const wav = await request('/api/stream/' + wavId);
  assert.equal(wav.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await wav.arrayBuffer()), bytes.subarray(8));
  await json('/api/cover/' + wavId, 404);
  assert.deepEqual(await json('/api/lyrics/' + wavId), { ok: true, lrc: '', tr: '' });
});

test('缺失文件和目录不能作为音频串流', async t => {
  const { tracks, dir, json } = await setup(t);
  tracks.push({ path: dir }, { path: join(dir, '不存在.flac') });
  const { items } = await json('/api/library?offset=3');
  assert.equal(items.length, 2);
  for (const { id } of items) await json('/api/stream/' + id, 404);
});

test('没有声明长度的分块上传也受大小限制', async t => {
  const { url, token, commands } = await setup(t);
  const req = http.request(url.origin + '/api/remote/command', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }
  });
  req.write(' '.repeat(65536));
  req.end('{"command":"play"}');
  const [response] = await once(req, 'response');
  response.resume();
  assert.equal(response.statusCode, 413);
  assert.equal(commands.length, 0);
});

test('遥控只接受白名单参数，并返回执行后的状态', async t => {
  const { json, post, commands, tracks, id } = await setup(t);
  const path = '/api/remote/command';
  const { state } = await json('/api/remote/state');
  assert.equal(state.playing, false);
  assert.equal(state.track.id, id);
  assert.equal(Object.hasOwn(state, 'queuePreview'), false);
  for (const body of [{ command: '删除' }, { command: 'pause', path: secret }, { command: 'volume', value: 2 },
    { command: 'seek', positionSec: -1 }, { command: 'playIndex', index: 1.5 }, { command: 'playTrackId', trackId: secret },
    { command: 'insertNext', trackId: 'lan:' + '0'.repeat(24) }, null]) await post(path, body, 400);
  await json(path, 400, { method: 'POST', body: '{' });
  await post(path, 'a'.repeat(65536), 413);
  assert.equal(commands.length, 0);
  for (const body of [...['toggle', 'play', 'pause', 'next', 'prev', 'mute'].map(command => ({ command })),
    { command: 'seek', positionSec: 1.2 }, { command: 'volume', value: 0 }, { command: 'playIndex', index: 3 }]) {
    assert.equal((await post(path, body)).state.playing, true);
    assert.deepEqual(commands.at(-1), body);
  }
  for (const command of ['playTrackId', 'insertNext']) {
    await post(path, { command, trackId: id });
    assert.deepEqual(commands.at(-1), { command, trackId: tracks[0].path });
  }
});

test('配对码轮换阻止已通过鉴权但尚未上传完的命令', async t => {
  const { server, url, token, commands } = await setup(t);
  const req = http.request(url.origin + '/api/remote/command', {
    method: 'POST', headers: { Expect: '100-continue', Authorization: 'Bearer ' + token }
  });
  req.flushHeaders();
  await once(req, 'continue');
  server.regenerateToken();
  req.end('{"command":"play"}');
  const [response] = await once(req, 'response');
  response.resume();
  assert.equal(response.statusCode, 403);
  assert.equal(commands.length, 0);
});

test('双向接力保留在线曲目并拒绝路径注入和无效播放进度', async t => {
  const { json, post, received, tracks, id } = await setup(t);
  const { handoff } = await json('/api/handoff/export');
  assert.equal(handoff.items[0].id, id);
  assert.deepEqual(handoff.items.slice(2, 6), online);
  assert.equal(handoff.items[6].coverUrl, 'https://example.org/cover.jpg');
  assert.equal(handoff.items[6].source, 'ne');
  const path = '/api/handoff/receive';
  for (const invalid of [{ schema: '其他' }, { items: Array(501).fill(id) }, { currentIndex: -1 },
    { currentIndex: handoff.items.length }, { positionSec: '1' }, { positionSec: -1 }, { items: [id, secret] },
    { items: [id, { id: online[0], path: secret }] }, { items: [id, 'lan:' + 'f'.repeat(24)] }]) {
    await post(path, { ...handoff, ...invalid }, 400);
  }
  await post(path, 'a'.repeat(512 * 1024), 413);
  assert.equal(received.length, 0);
  assert.deepEqual(await post(path, handoff), { ok: true, appliedCount: handoff.items.length });
  assert.equal(received[0].items[0].path, tracks[0].path);
  assert.equal(received[0].items[1], tracks[1].path);
  assert.deepEqual(received[0].items.slice(2), handoff.items.slice(2));
  assert.equal(received[0].positionSec, 7.25);
});

test('手动停止后清除配对信息并拒绝连接', async t => {
  const { server, url } = await setup(t);
  server.stop();
  assert.equal(server.status().running, false);
  assert.equal(server.status().pairUrl, '');
  await assert.rejects(fetch(url), error => error.cause?.code === 'ECONNREFUSED');
});

test('接力预览只列可用曲目，保留重复行和真实游标，普通遥控不携带队列', async t => {
  const { post, received, id } = await setup(t);
  const path = '/api/handoff/preview';
  const { review } = await post(path, { op: 'export' });
  assert.deepEqual(review.skipped, [{ index: 0, reason: 'private' }, { index: 2, reason: 'missing' }]);
  assert.equal(review.sourceIndex, 3);
  assert.equal(review.payload.currentIndex, 1);
  assert.deepEqual(review.payload.items.map(t => t.id), [id, online[0], online[0]]);
  const other = 'lan:' + '0'.repeat(24);
  const checked = await post(path, { op: 'check', ids: [id, other, other] });
  assert.deepEqual(checked.missing, [other]);
  await post(path, { op: 'check', ids: ['nd:private'] }, 400);
  await post(path, { op: 'check', ids: Array(501).fill(id) }, 400);
  await post(path, { op: 'pause' }, 400);
  assert.equal((await post(path, { op: 'pause', revision: 'expired' })).paused, false);
  assert.equal((await post(path, { op: 'pause', revision: checked.revision })).paused, true);
  assert.equal(received.length, 0);
  await post('/api/handoff/receive', { ...review.payload, revision: 'expired' }, 409);
  assert.equal(received.length, 0);
  const result = await post('/api/handoff/receive', { ...review.payload, revision: checked.revision });
  assert.equal(result.started, true);
  assert.equal(received.length, 1);
});

test('预览后本地文件消失，拒绝旧请求，不替换接收队列', async t => {
  const { post, tracks, received } = await setup(t);
  const { review } = await post('/api/handoff/preview', { op: 'export' });
  await rm(tracks[0].audioFile);
  await post('/api/handoff/receive', { ...review.payload, revision: review.revision }, 409);
  assert.equal(received.length, 0);
});
