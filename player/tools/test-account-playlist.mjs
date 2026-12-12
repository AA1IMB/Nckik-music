import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { createQqSource } = require('../sources/qq');
const { createBilibiliSource } = require('../sources/bilibili');
const { createSourceRegistry } = require('../sources/registry');
const json = data => Response.json(data);
const playlist = { id: '81', name: '晚风' };
const mid = 'abcd1234EFGH12';
const bv = 'BVabcdefgh12';
const cred = { extra: { uin: '123', musickey: 'test' }, cookie: 'uin=123' };

test('网易云双层加密、同源精确写入、重复与权限错误、列表缓存失效', async () => {
  // 仅在加载被测模块时固定随机密钥，解开请求体核对实际发送的字段。
  const crypto = require('node:crypto');
  const original = crypto.randomBytes;
  const secret = '0123456789abcdef';
  let createNeteaseSource;
  try {
    crypto.randomBytes = () => Buffer.from(secret, 'hex');
    ({ createNeteaseSource } = require('../sources/netease'));
  } finally { crypto.randomBytes = original; }
  const decrypt = (text, key) => {
    const cipher = createDecipheriv('aes-128-cbc', key, '0102030405060708');
    return Buffer.concat([cipher.update(text, 'base64'), cipher.final()]).toString();
  };
  let code = 200, reads = 0;
  const source = createNeteaseSource({
    getCredential: () => ({ cookie: 'MUSIC_U=test; __csrf=x+y' }),
    fetch: async (url, init) => {
      if (url.includes('/account/get')) return json({ profile: { userId: 9 } });
      if (url.includes('/user/playlist')) {
        reads++;
        return json({ playlist: [{ ...playlist, userId: 9 }, { id: 82, userId: 20 }] });
      }
      assert.equal(url, 'https://music.163.com/weapi/playlist/manipulate/tracks?csrf_token=x%2By');
      assert.equal(init.method, 'POST');
      assert.match(init.headers.Cookie, /MUSIC_U=test/);
      const form = new URLSearchParams(init.body);
      assert.match(form.get('encSecKey'), /^[0-9a-f]{256}$/);
      assert.deepEqual(JSON.parse(decrypt(decrypt(form.get('params'), secret), '0CoJUm6Qyw8W8jud')),
        { op: 'add', pid: 81, trackIds: '[42]', imme: 'true', csrf_token: 'x+y' });
      return json({ code });
    }
  });
  const registry = createSourceRegistry({ providers: [source] });
  const add = () => registry.addTrackToAccountPlaylist('netease', playlist, { id: 'ne:42' });
  assert.deepEqual((await source.getPlaylists()).items.map(p => p.id), ['81']);
  assert.deepEqual(await add(), { ok: true, message: '已添加到「晚风」' });
  await source.getPlaylists();
  assert.equal(reads, 2);
  code = 502;
  assert.deepEqual(await add(), { ok: true, message: '该歌曲已在「晚风」中' });
  for (code of [301, 401, -462]) assert.equal((await add()).error.code, 'E_AUTH_REQUIRED');
  for (code of [400, 403]) assert.match((await add()).error.message, /权限/);
});

test('QQ 自建目录保留零值，先取数字歌曲编号再写入，缺码和失败码均拒绝', async () => {
  let response = { code: 0, req_0: { code: 0, data: { retCode: 0 } } };
  let directory = false, type = 3;
  const source = createQqSource({ getCredential: () => cred, fetch: async (url, init) => {
    const { req_0: req } = JSON.parse(init.body);
    if (req.method === 'GetPlaylistByUin') return json({ req_0: { code: 0, data: { v_playlist: [
      { tid: 81, dirId: 4, dirName: '晚风' }, { tid: 0, dirId: 0 }, { tid: 99, dirId: 2, dirType: 1 }
    ] } } });
    assert.equal(init.headers.Cookie, cred.cookie);
    if (req.method === 'get_song_detail_yqq') {
      assert.equal(req.module, 'music.pf_song_detail_svr');
      assert.deepEqual(req.param, { song_mid: mid });
      return json({ req_0: { code: 0, data: { track_info: { id: '1001', type } } } });
    }
    assert.equal(req.module, 'music.musicasset.PlaylistDetailWrite');
    assert.equal(req.method, 'AddSonglist');
    assert.deepEqual(req.param, { dirId: directory ? 0 : 4, tid: directory ? 0 : 81,
      bFmtUtf8: true, dirName: directory ? '歌单' : '晚风', v_songInfo: [{ songId: 1001, songType: type ?? 0 }] });
    return json(response);
  } });
  const { items } = await source.getPlaylists({ picker: true });
  assert.deepEqual(items.map(p => [p.id, p.dirId]), [['81', 4], ['dir:0', 0]]);
  const registry = createSourceRegistry({ providers: [source] });
  const add = () => registry.addTrackToAccountPlaylist('qqapp', items[Number(directory)], { path: 'qq:' + mid });
  assert.equal((await add()).message, '已添加到「晚风」');
  directory = true;
  type = undefined;
  assert.equal((await add()).ok, true);
  for (response of [{ code: 1, req_0: { code: 0, data: { retCode: 0 } } },
    { req_0: { code: 10006, data: { retCode: 0 } } }, { req_0: { code: 0, data: {} } },
    { req_0: { code: 0, data: { retCode: 1 } } }, { req_0: { data: { retCode: 0 } } }]) {
    assert.equal((await add()).ok, false);
  }
});

test('哔哩哔哩分 P 按视频 aid 收藏，校验凭证、表单、重复和过期', async () => {
  let cookie = 'SESSDATA=test', code = 0, requests = 0;
  const source = createBilibiliSource({ getCredential: () => ({ cookie }), fetch: async (url, init) => {
    requests++;
    if (url.endsWith('/x/web-interface/view?bvid=' + bv)) return json({ code: 0, data: { aid: 333 } });
    assert.equal(url, 'https://api.bilibili.com/x/v3/fav/resource/deal');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Cookie, cookie);
    assert.equal(init.headers.Origin, 'https://www.bilibili.com');
    assert.match(init.headers.Referer, /^https:\/\/www\.bilibili\.com\//);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)),
      { rid: '333', type: '2', add_media_ids: '81', del_media_ids: '', csrf: 'abc' });
    return json({ code });
  } });
  const registry = createSourceRegistry({ providers: [source] });
  const add = () => registry.addTrackToAccountPlaylist('bilibili', playlist, { id: 'bil:' + bv + ':222' });
  assert.equal((await add()).error.code, 'E_AUTH_REQUIRED');
  assert.equal(requests, 0);
  cookie += '; bili_jct=abc';
  assert.equal((await add()).message, '已添加到收藏夹「晚风」');
  code = 11201;
  assert.equal((await add()).message, '该视频已在收藏夹「晚风」中');
  for (code of [-101, -111]) assert.equal((await add()).error.code, 'E_AUTH_REQUIRED');
});

test('跨源和本地只向目标搜索，匹配最高分，低于 45 分或切号时不写入', async () => {
  const writes = [];
  const source = createQqSource();
  source.search = async () => ({ items: [
    { key: 'qq:00000000', title: '曲名', duration: 188 },
    { key: 'qq:' + mid, title: '曲名', artist: '歌手', duration: 180 },
    { key: 'ne:50', title: '曲名', artist: '歌手', duration: 180 }
  ] });
  source.addTrackToPlaylist = async (_, id) => { writes.push(id); return { message: '已添加' }; };
  const registry = createSourceRegistry({ providers: [source] });
  const add = (track, guard) => registry.addTrackToAccountPlaylist('qqapp', playlist, track, guard);
  const track = { id: 'ne:23', title: '曲名', artist: '歌手', duration: 180 };
  assert.equal((await add(track)).message, '已自动匹配并添加到「晚风」');
  assert.equal((await add({ ...track, id: 'D:/音乐.flac' })).ok, true);
  assert.equal((await add({ id: 'ne:23', title: '曲名' })).error.message, '在QQ 音乐未找到匹配曲目，可改添加到本地歌单');
  assert.equal((await add(track, () => false)).error.code, 'E_ACCOUNT_CHANGED');
  assert.deepEqual(writes, [mid, mid]);
});

test('IPC 拒绝其他窗口、伪造目录、过期账号和重复提交', async () => {
  const handlers = new Map();
  const original = Module._load;
  let createSourcesIpc;
  try {
    Module._load = function (name, ...args) {
      if (name === 'electron') return { ipcMain: { handle: (key, fn) => handlers.set(key, fn) } };
      if (name === '../bilibili-qr') return { createQrLogin: () => ({}) };
      return original.call(this, name, ...args);
    };
    ({ createSourcesIpc } = require('../main/sources-ipc'));
  } finally { Module._load = original; }
  const source = createQqSource();
  const writes = [];
  source.getPlaylists = async () => ({ items: [{ ...playlist, count: 1, dirId: 4, raw: {} }] });
  source.addTrackToPlaylist = async p => { writes.push(p.dirId); return { message: '成功' }; };
  let current = cred;
  const sender = { mainFrame: {} };
  const event = { sender, senderFrame: sender.mainFrame };
  const ctx = { paths: {}, win: { webContents: sender }, sourceRegistry: createSourceRegistry({ providers: [source] }),
    accAccounts: { manager: { credentialOf: () => current, current: () => ({ name: '测试' }) } } };
  createSourcesIpc(ctx).registerSourceAccountsIpc();
  const list = handlers.get('acc:playlistsForPicker'), write = handlers.get('acc:addToPlaylist');
  assert.equal((await list({}, 'qqapp')).ok, false);
  assert.equal((await list(event, 'kugou')).ok, false);
  const result = await list(event, 'qqapp');
  assert.deepEqual(result.items, [{ ...playlist, count: 1 }]);
  const args = { source: 'qqapp', revision: result.revision, playlistId: '81', dirId: 55, track: { id: 'qq:' + mid } };
  assert.equal((await write(event, { ...args, playlistId: '90' })).ok, false);
  current = null;
  assert.equal((await write(event, args)).ok, false);
  current = cred;
  const outcomes = await Promise.all([write(event, args), write(event, args), write(event, args)]);
  assert.deepEqual(outcomes.map(r => r.ok), [true, false, false]);
  assert.equal((await write(event, args)).ok, false);
  assert.deepEqual(writes, [4]);
});
