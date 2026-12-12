import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const require = createRequire(import.meta.url);
const http = require('node:http');
const https = require('node:https');
const unexpectedNetwork = [];
const blocked = (...args) => {
  unexpectedNetwork.push(args[0]);
  throw new Error('测试禁止真实联网');
};
const originalNetwork = [globalThis.fetch, http.request, https.request, http.get, https.get];
[globalThis.fetch, http.request, https.request, http.get, https.get] = Array(5).fill(blocked);
after(() => {
  [globalThis.fetch, http.request, https.request, http.get, https.get] = originalNetwork;
  assert.deepEqual(unexpectedNetwork, []);
});

const { createNeteaseSource } = require('../sources/netease');
const { createBilibiliSource } = require('../sources/bilibili');
const { createQqSource } = require('../sources/qq');
const { createKugouSource } = require('../sources/kugou');
const { createSourceRegistry } = require('../sources/registry');
const {
  SourceError, SOURCE_IDS, QUALITY_TO_ACCOUNT, ACCOUNT_TO_QUALITY,
  createDefaultDeps, assertProviderContract, normalizeSourceError
} = require('../sources/contract');
const { NeError } = require('../netease');
const { BilError } = require('../bilibili');
const legacyStreams = require('../stream-resolve');
const { clearCache } = require('../upstream-meta');

const NOW = 1_700_000_000_000;
const QQ_MID = 'abcd1234EFGH12';
const KG_HASH = '0123456789ABCDEF'.repeat(2);
const BV = 'BVabcdefgh12';
const QQ_CRED = { cookie: 'uin=9', extra: { uin: '9', musickey: 'test' } };
const KG_CRED = { cookie: 'token=test; userid=9; mid=device; dfid=dev', extra: { token: 'test', userid: '9' } };
const TITLE = '同一首歌';
const ARTIST = '歌手';
const NE_ROW = { path: 'ne:123', netId: 123, title: TITLE, artist: ARTIST, duration: 180 };
const BIL_ROW = { path: 'bil:' + BV + ':0', bilBvid: BV, title: TITLE, artist: ARTIST, duration: 180 };
const deps = overrides => ({ fetch: blocked, now: () => NOW, md5: () => '模拟摘要', ...overrides });
const json = (data, status = 200) => Response.json(data, { status });
const musicu = data => json({ req_0: { code: 0, data } });
const vkey = info => musicu({ midurlinfo: [info] });
const songRow = (id, extra = {}) => ({ id, title: TITLE, artist: ARTIST, duration: 180, ...extra });
const errorOf = (code, message, extra) => Object.assign(new Error(message), { code, ...extra });

function mockFetch(t, handler) {
  const calls = [];
  const failures = [];
  t.after(() => assert.deepEqual(failures, []));
  return {
    calls,
    fetch: async (target, init = {}) => {
      const url = new URL(target);
      calls.push({ url, init });
      try { return await handler(url, init); }
      catch (err) { failures.push(err); throw err; }
    }
  };
}

function mockNetease() {
  return {
    searchSongs: async () => [NE_ROW],
    myPlaylists: async () => ({ list: [{ id: 7, name: '我的歌单', count: 1, coverUrl: 'https://cover.test/ne' }] }),
    playlistDetail: async () => ({ id: 7, tracks: [NE_ROW], count: 1 }),
    songDetail: async () => [{ ...NE_ROW, coverUrl: 'https://cover.test/ne' }],
    songUrl: async (_id, quality) => ({
      url: 'https://audio.test/ne.mp3', type: 'mp3', br: 320000, level: 'exhigh', requested: quality,
      downgraded: quality === 'lossless', freeTrial: true, durationMs: 30000, expi: 1200
    }),
    lyric: async () => ({ text: '', yrc: '[1000,1000](1000,1000,0)歌词', tr: '[00:01.00]译文' }),
    coverData: async () => ({ dataUrl: 'data:image/png;base64,AA==', bytes: 1 })
  };
}

test('四个音源的能力、键、别名与默认依赖', () => {
  const providers = [
    createNeteaseSource(deps()), createBilibiliSource(deps()), createQqSource(deps()), createKugouSource(deps())
  ];
  assert.deepEqual(providers.map(provider => provider.id), SOURCE_IDS);
  const registry = createSourceRegistry({ providers });
  const keys = ['ne:123', 'bil:' + BV + ':42', 'qq:' + QQ_MID, 'kg:' + KG_HASH.toLowerCase()];
  for (const [index, provider] of providers.entries()) {
    assert.equal(assertProviderContract(provider), provider);
    assert.equal(provider.matchKey(keys[index]), true);
    assert.equal(registry.matchKey(keys[index]), provider);
    assert.equal(registry.get(provider.prefix), provider);
    assert.equal(provider.parseKey(keys[(index + 1) % keys.length]), null);
    assert.equal(provider.capabilities.playlistTracks, true);
    assert.equal(provider.capabilities.stream, true);
  }
  assert.deepEqual(providers[1].parseKey(keys[1]), { source: 'bilibili', key: keys[1], id: BV, cid: 42 });
  assert.equal(providers[3].parseKey(keys[3]).id, KG_HASH);
  assert.equal(providers[1].capabilities.lyrics, false);
  assert.equal(providers[1].capabilities.quality, false);
  assert.equal(providers[2].capabilities.recommendations, true);
  assert.equal(providers[3].capabilities.vip, true);
  assert.throws(() => assertProviderContract({ ...providers[0], getLyric: undefined }), /lyrics/);
  assert.equal(QUALITY_TO_ACCOUNT.higher, 'high');
  assert.equal(ACCOUNT_TO_QUALITY.high, 'exhigh');
  const defaults = createDefaultDeps();
  assert.equal(defaults.md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(defaults.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(defaults.getCredential('qqapp'), null);
});

test('统一错误保留中文提示、旧码和可选重试信息', () => {
  const cases = [
    ['netease', new NeError('登录后才能加载你的歌单', 'NE_LOGIN_REQUIRED'), 'E_AUTH_REQUIRED'],
    ['netease', new NeError('该曲目需要登录后才有播放权限，扫码登录后再试', 'NE_UNAVAILABLE'), 'E_AUTH_REQUIRED'],
    ['netease', new NeError('该曲目暂无版权或已下架', 'NE_UNAVAILABLE'), 'E_NO_COPYRIGHT'],
    ['bilibili', new BilError('触发风控（-352），请稍后再试', 'BIL_403'), 'E_RISK_CONTROL'],
    ['bilibili', new BilError('音轨没有可用地址', 'BIL_NO_AUDIO'), 'E_NO_COPYRIGHT'],
    ['qqapp', errorOf('E_AUTH_REQUIRED', 'QQ 音乐还没有登录'), 'E_AUTH_REQUIRED'],
    ['qqapp', errorOf('E_UPSTREAM_HTTP', 'QQ 音乐接口返回 429'), 'E_RATE_LIMITED'],
    ['qqapp', errorOf('E_UPSTREAM_CODE', 'QQ 音乐搜索被限流（2001）'), 'E_RATE_LIMITED'],
    ['kugou', errorOf('E_NO_COPYRIGHT', '这首是 VIP/付费曲目'), 'E_NO_COPYRIGHT'],
    ['kugou', errorOf('E_NO_STREAM', '酷狗没有给出可播地址'), 'E_QUALITY_UNAVAILABLE'],
    ['kugou', errorOf('E_UPSTREAM_HTTP', '酷狗接口返回 503', { status: 503 }), 'E_UPSTREAM_UNAVAILABLE'],
    ['netease', new NeError('请求超时（12s）', 'NE_TIMEOUT'), 'E_UPSTREAM_UNAVAILABLE']
  ];
  for (const [source, error, code] of cases) {
    const result = normalizeSourceError(source, error);
    assert.ok(result instanceof SourceError);
    assert.deepEqual(result.toPayload(), { source, code, message: error.message, legacyCode: error.code });
    assert.equal(normalizeSourceError(source, result), result);
  }
  const throttled = normalizeSourceError('qqapp', errorOf('E_UPSTREAM_HTTP', '请求失败', { status: 429, retryAfterMs: 500 }));
  assert.equal(throttled.code, 'E_RATE_LIMITED');
  assert.equal(throttled.toPayload().retryAfterMs, 500);
});

test('网易云适配器保留曲目、歌单、降级、试听及逐字歌词', async () => {
  const source = createNeteaseSource(deps({ api: mockNetease() }));
  const page = await source.search(TITLE);
  assert.deepEqual(page.raw, [NE_ROW]);
  assert.equal(page.items[0].id, '123');
  assert.equal((await source.getPlaylists()).items[0].id, '7');
  assert.equal((await source.getPlaylistTracks('7')).items[0].key, 'ne:123');
  const stream = await source.resolveStream('123', { quality: 'lossless' });
  assert.equal(stream.quality, 'high');
  assert.equal(stream.expiresAt, NOW + 1_200_000);
  assert.equal(stream.bitrateKbps, 320);
  assert.equal(stream.downgraded, true);
  assert.deepEqual(stream.trial, { freeTrial: true, durationMs: 30_000 });
  assert.equal((await source.getLyric('123')).text, '[00:01.00]歌词');
  assert.equal((await source.getCover('123')).bytes, 1);
});

test('网易云底层使用注入的 fetch、凭证及时间', async t => {
  let cookie = 'MUSIC_U=first';
  const net = mockFetch(t, (url, init) => {
    assert.equal(init.redirect, 'manual');
    assert.ok(init.headers.Cookie.endsWith(cookie));
    assert.equal(url.pathname, '/api/song/enhance/player/url/v1');
    return json({ data: [{ url: 'https://audio.test/ne', level: 'standard', br: 128000, time: 30000, expi: 45 }] });
  });
  const source = createNeteaseSource(deps({ fetch: net.fetch, getCredential: () => ({ cookie }) }));
  const first = await source.resolveStream('123', { quality: 'standard' });
  assert.equal(first.expiresAt, NOW + 45_000);
  await source.resolveStream('123', { quality: 'standard' });
  assert.equal(net.calls.length, 1);
  cookie = 'MUSIC_U=second';
  await source.resolveStream('123', { quality: 'standard' });
  assert.equal(net.calls.length, 2);
});

test('网易云 Hi-Res 支持高阶档位，并按 v1 无损、v0 顺序回退', async t => {
  const scenarios = ['hires', 'jyeffect', 'sky', 'jymaster', 'lossless', 'v0'];
  const net = mockFetch(t, url => {
    const scenario = scenarios[JSON.parse(url.searchParams.get('ids'))[0] - 1];
    const level = url.searchParams.get('level');
    if (level) assert.equal(url.searchParams.get('encodeType'), 'flac');
    if ((level === 'hires' && ['lossless', 'v0'].includes(scenario))
      || (level === 'lossless' && scenario === 'v0')) return json({ data: [{ code: 404, url: null }] });
    if (!level) assert.equal(url.searchParams.get('br'), '1999000');
    return json({ data: [{
      url: 'https://audio.test/ne.flac', level: scenario === 'v0' ? undefined : scenario,
      type: 'flac', br: scenario === 'v0' ? 1200000 : 950000
    }] });
  });
  const source = createNeteaseSource(deps({ fetch: net.fetch }));
  const registry = createSourceRegistry({ providers: [source] });
  for (const [i, scenario] of scenarios.entries()) {
    const id = String(i + 1);
    const stream = await source.resolveStream(id, { quality: 'hires' });
    const legacy = await registry.resolveQuality('ne:' + id, 'hires');
    assert.equal(stream.quality, scenario === 'lossless' ? 'lossless' : 'hires');
    assert.equal(legacy.level, scenario === 'v0' ? 'hires' : scenario);
    assert.equal(legacy.codec, 'FLAC');
    assert.equal(legacy.downgraded, scenario === 'lossless');
  }
  assert.deepEqual(net.calls.map(({ url }) => url.searchParams.get('level')),
    ['hires', 'hires', 'hires', 'hires', 'hires', 'lossless', 'hires', 'lossless', null]);
});

test('网易云配词搜索只请求搜索接口，普通搜索继续补封面', async t => {
  const brief = { id: 123, name: TITLE, artists: [{ name: ARTIST }], duration: 180_000 };
  const net = mockFetch(t, url => {
    if (url.pathname === '/api/search/get') {
      assert.equal(url.searchParams.get('limit'), '8');
      return json({ result: { songs: [brief] } });
    }
    assert.equal(url.pathname, '/api/song/detail');
    return json({ songs: [{ ...brief, album: { picUrl: 'https://p1.music.126.net/cover.jpg' } }] });
  });
  const source = createNeteaseSource(deps({ fetch: net.fetch }));
  const lyrics = await source.search(TITLE, { limit: 8, purpose: 'lyrics' });
  assert.deepEqual(lyrics.items.map(({ title, artist, duration, coverUrl }) => [title, artist, duration, coverUrl]),
    [[TITLE, ARTIST, 180, '']]);
  assert.deepEqual(net.calls.map(call => call.url.pathname), ['/api/search/get']);
  const normal = await source.search(TITLE, { limit: 8 });
  assert.ok(normal.items[0].coverUrl.includes('cover.jpg'));
  assert.deepEqual(net.calls.slice(1).map(call => call.url.pathname), ['/api/search/get', '/api/song/detail']);
});

test('QQ 音乐匿名配词并在 2001 后冷却 90 秒', async t => {
  let clock = NOW;
  let attempts = 0;
  let cred = null;
  const net = mockFetch(t, (_url, init) => {
    const { comm, req_0 } = JSON.parse(init.body);
    assert.equal(comm.tmeLoginType, cred ? 2 : -1);
    assert.equal(init.headers.Cookie, cred ? 'uin=9; qm_keyst=test' : 'tmeLoginType=-1');
    assert.equal(req_0.param.query, TITLE);
    if (++attempts === 2) return json({ req_0: { code: 2001 } });
    return musicu({ body: { item_song: [{ mid: QQ_MID, title: TITLE, interval: 180 }] } });
  });
  const source = createQqSource(deps({ fetch: net.fetch, now: () => clock, getCredential: () => cred }));
  const options = { purpose: 'lyrics' };
  const rateLimited = { code: 'E_RATE_LIMITED', message: /2001/ };
  assert.equal(source.canSearch(), false);
  assert.equal(source.canSearch(options), true);
  await assert.rejects(source.search(TITLE), { code: 'E_AUTH_REQUIRED' });
  assert.equal((await source.search(TITLE, options)).items[0].key, 'qq:' + QQ_MID);
  await assert.rejects(source.search(TITLE, options), rateLimited);
  clock += 89_999;
  await assert.rejects(source.search(TITLE, options), rateLimited);
  assert.equal(net.calls.length, 2);
  cred = QQ_CRED;
  await source.search(TITLE);
  assert.equal(net.calls.length, 3);
  cred = null;
  ++clock;
  await source.search(TITLE, options);
  assert.equal(net.calls.length, 4);
});

test('B 站适配器搜索、分页读取收藏夹，并自动补齐 cid', async () => {
  const viewCalls = [];
  const playCalls = [];
  const source = createBilibiliSource(deps({
    api: {
      searchVideos: async (_query, { page }) => ({ items: [BIL_ROW], page, total: 20 }),
      favFolders: async () => ({ items: [{ id: '7', name: '收藏夹', count: 1 }], userId: 1 }),
      favList: async (_id, { page }) => ({ items: [BIL_ROW], page, total: 3, hasMore: true }),
      viewInfo: async bvid => { viewCalls.push(bvid); return { pic: 'https://cover.test/bil', pages: [{ cid: 18 }] }; },
      playUrl: async (bvid, cid) => {
        playCalls.push([bvid, cid]);
        return { urls: ['https://audio.test/bil', 'https://backup.test/bil'], br: 128, duration: 180 };
      },
      coverData: async url => {
        assert.equal(url, 'https://cover.test/bil');
        return 'data:image/png;base64,AA==';
      }
    }
  }));
  assert.equal((await source.search(TITLE, { page: 2 })).total, 20);
  assert.equal((await source.getPlaylists()).raw.userId, 1);
  assert.equal((await source.getPlaylistTracks('7', { page: 2 })).page, 2);
  const registry = createSourceRegistry({ providers: [source] });
  const result = await registry.resolveStream('bil:' + BV);
  assert.equal(result.cid, 18);
  assert.equal(result.codec, 'AAC');
  assert.equal(result.bitrateKbps, 128);
  assert.equal(result.duration, 180);
  assert.deepEqual(result.trial, { freeTrial: false, durationMs: 180_000 });
  assert.equal(result.urls.length, 2);
  await registry.resolveStream('bil:' + BV + ':42', {});
  assert.deepEqual(viewCalls, [BV]);
  assert.deepEqual(playCalls, [[BV, 18], [BV, 42]]);
  assert.equal((await source.getCover(BV)).dataUrl, 'data:image/png;base64,AA==');
});

test('B 站底层使用注入的 fetch、md5、时间及 Cookie', async t => {
  const digests = [];
  const net = mockFetch(t, (url, init) => {
    assert.equal(init.headers.Cookie, 'SESSDATA=test; DedeUserID=9');
    if (url.pathname.endsWith('/nav')) {
      return json({ code: 0, data: { wbi_img: { img_url: 'https://test/a.png', sub_url: 'https://test/b.png' } } });
    }
    assert.equal(url.pathname, '/x/web-interface/wbi/search/type');
    assert.equal(url.searchParams.get('wts'), String(NOW / 1000));
    assert.equal(url.searchParams.get('w_rid'), 'digest');
    return json({ code: 0, data: { result: [{ bvid: BV, title: '<em>' + TITLE + '&amp;&quot;</em>', duration: '03:00' }] } });
  });
  const source = createBilibiliSource(deps({
    fetch: net.fetch, md5: input => { digests.push(input); return 'digest'; },
    getCredential: () => ({ cookie: 'SESSDATA=test; DedeUserID=9' })
  }));
  const { title, duration } = (await source.search(TITLE)).items[0];
  assert.equal(title, TITLE + '&"');
  assert.equal(duration, 180);
  assert.equal(digests.length, 1);
  assert.equal(net.calls.length, 2);
});

test('B 站在无损和 Hi-Res 档位优先取 FLAC，普通视频保留最高码率 AAC', async t => {
  const net = mockFetch(t, url => {
    if (url.pathname.endsWith('/nav')) {
      return json({ code: 0, data: { wbi_img: { img_url: 'https://test/a.png', sub_url: 'https://test/b.png' } } });
    }
    assert.equal(url.pathname, '/x/player/wbi/playurl');
    assert.equal(url.searchParams.get('fnval'), '4048');
    return json({ code: 0, data: { dash: {
      audio: [
        { id: 1, bandwidth: 64000, baseUrl: 'https://audio.test/low.m4s' },
        { id: 2, bandwidth: 192000, baseUrl: 'https://audio.test/high.m4s' }
      ],
      flac: url.searchParams.get('cid') === '42'
        ? { audio: { bandwidth: 1800000, baseUrl: 'https://audio.test/flac.m4s' } } : null
    } } });
  });
  const source = createBilibiliSource(deps({ fetch: net.fetch }));
  const standard = await source.resolveStream(BV, { cid: 42, quality: 'standard' });
  assert.equal(standard.url, 'https://audio.test/high.m4s');
  for (const quality of ['lossless', 'hires']) {
    const stream = await source.resolveStream(BV, { cid: 42, quality });
    assert.equal(stream.url, 'https://audio.test/flac.m4s');
    assert.equal(stream.codec, 'FLAC');
    assert.equal(stream.quality, 'hires');
    assert.equal(stream.lossless, true);
  }
  const ordinary = await source.resolveStream(BV, { cid: 43, quality: 'hires' });
  assert.equal(ordinary.url, 'https://audio.test/high.m4s');
  assert.equal(ordinary.codec, 'AAC');
  assert.equal(ordinary.lossless, false);
});

test('酷狗上游网关、客户端权限、免费链路与付费拦截', async t => {
  const digestInputs = [];
  let scenario = 'gateway';
  const net = mockFetch(t, (url, init) => {
    if (url.hostname === 'gateway.test') {
      assert.equal(scenario, 'gateway');
      assert.equal(url.pathname, '/song/url');
      assert.equal(url.searchParams.get('hash'), KG_HASH.toLowerCase());
      assert.equal(url.searchParams.get('quality'), '320');
      assert.equal(init.headers.Cookie, '网关凭证');
      return json({ data: { url: [{ url: 'https://audio.test/gateway.mp3' }] } });
    }
    if (url.hostname === 'trackercdn.kugou.com') {
      assert.equal(url.searchParams.get('clienttime'), String(NOW / 1000));
      const offset = scenario === 'privilege' ? 0 : 2;
      assert.equal(url.searchParams.get('key'), 'digest' + (offset + 1));
      assert.equal(url.searchParams.get('signature'), 'digest' + (offset + 2));
      return json(scenario === 'privilege' ? { url: ['https://audio.test/privilege.mp3'] } : { url: [] });
    }
    assert.equal(url.searchParams.get('cmd'), 'playInfo');
    return json({
      url: 'https://audio.test/320.mp3', backup_url: 'https://audio.test/128.mp3', pay_type: scenario === 'paid' ? 1 : 0
    });
  });
  const source = createKugouSource(deps({
    fetch: net.fetch, md5: input => { digestInputs.push(input); return 'digest' + digestInputs.length; },
    getCredential: () => scenario === 'privilege' || scenario === 'free' ? KG_CRED : null,
    getUpstreamConfig: () => scenario === 'gateway' ? { baseUrl: 'https://gateway.test/', cookie: '网关凭证' } : null
  }));
  assert.equal((await source.resolveStream(KG_HASH)).url, 'https://audio.test/gateway.mp3');
  assert.equal(digestInputs.length, 0);
  scenario = 'privilege';
  assert.equal((await source.resolveStream(KG_HASH)).url, 'https://audio.test/privilege.mp3');
  assert.equal(digestInputs.length, 2);
  scenario = 'free';
  const free = await source.resolveStream(KG_HASH, { quality: 'standard' });
  assert.equal(free.url, 'https://audio.test/128.mp3');
  assert.equal(free.expiresAt, NOW + 90_000);
  scenario = 'paid';
  await assert.rejects(source.resolveStream(KG_HASH), { code: 'E_NO_COPYRIGHT', legacyCode: 'E_NO_COPYRIGHT' });
  await assert.rejects(source.resolveStream(KG_HASH, { requireCredential: true }), { code: 'E_AUTH_REQUIRED' });
  assert.equal(net.calls.length, 5);
});

test('酷狗 Hi-Res 优先查询网关 hires 和 flac，免费接口仍可回退至 320k', async t => {
  let available = 'hires';
  const net = mockFetch(t, url => {
    if (url.hostname === 'gateway.test') {
      const quality = url.searchParams.get('quality');
      return json({ data: { url: quality === available ? 'https://audio.test/kg.flac' : '' } });
    }
    assert.equal(url.searchParams.get('cmd'), 'playInfo');
    return json({ url: 'https://audio.test/kg.mp3' });
  });
  const source = createKugouSource(deps({
    fetch: net.fetch, getUpstreamConfig: () => ({ baseUrl: 'https://gateway.test' })
  }));
  const hires = await source.resolveStream(KG_HASH, { quality: 'hires' });
  assert.equal(hires.quality, 'hires');
  assert.equal(hires.codec, 'FLAC');
  available = 'flac';
  const lossless = await source.resolveStream(KG_HASH, { quality: 'hires' });
  assert.equal(lossless.quality, 'lossless');
  assert.equal(lossless.lossless, true);
  assert.equal(lossless.downgraded, true);
  available = '';
  const fallback = await source.resolveStream(KG_HASH, { quality: 'hires' });
  assert.equal(fallback.bitrateKbps, 320);
  assert.equal(fallback.downgraded, true);
  assert.deepEqual(net.calls.map(({ url }) => url.searchParams.get('quality')),
    ['hires', 'hires', 'flac', 'hires', 'flac', '320', null]);
});

test('酷狗歌单、搜索、VIP 及歌词复用底层注入', async t => {
  const net = mockFetch(t, (url, init) => {
    switch (url.pathname) {
      case '/v7/get_all_list':
        assert.equal(url.searchParams.get('signature'), '模拟摘要');
        assert.equal(url.searchParams.get('mid'), 'gateway-device');
        return json({ data: { info: [{ listid: '7', name: '歌单', m_count: 1 }] } });
      case '/api/v3/special/song':
        assert.equal(url.searchParams.get('specialid'), '7');
        return json({ data: { total: 1, info: [{ hash: KG_HASH, songname: TITLE, privilege: 10 }] } });
      case '/api/v3/search/song':
        assert.ok(init.headers.Cookie.includes('token=gateway'));
        return json({ data: { info: [{ hash: KG_HASH, filename: ARTIST + ' - ' + TITLE }] } });
      case '/v5/url':
        assert.equal(url.searchParams.get('signature'), '模拟摘要');
        return json({ priv_status: 1 });
      case '/app/i/getSongInfo.php': return json({ timeLength: 180, album_img: 'http://cover.test/{size}.jpg' });
      case '/app/i/krc.php':
        assert.equal(url.searchParams.get('timelength'), '180000');
        return new Response('[00:01.23]酷狗歌词');
      case '/400.jpg': return new Response('x', { headers: { 'content-type': 'image/jpeg' } });
      default: assert.fail(url.href);
    }
  });
  const source = createKugouSource(deps({
    fetch: net.fetch, getCredential: () => KG_CRED,
    getUpstreamConfig: () => ({ cookie: 'token=gateway; userid=9; KUGOU_API_MID=gateway-device' })
  }));
  assert.equal((await source.getPlaylists()).items[0].id, '7');
  const track = (await source.getPlaylistTracks('7')).items[0];
  assert.equal(track.key, 'kg:' + KG_HASH);
  assert.equal(track.raw.id, KG_HASH);
  assert.equal((await source.search(TITLE)).items[0].artist, ARTIST);
  assert.equal((await source.getVip()).vip, true);
  assert.equal((await source.getLyric(KG_HASH)).text, '[00:01.23]酷狗歌词');
  assert.equal((await source.getCover(KG_HASH)).dataUrl, 'data:image/jpeg;base64,eA==');
  assert.equal(net.calls.filter(({ url }) => url.pathname.endsWith('krc.php')).length, 1);
  clearCache();
  await source.getLyric(KG_HASH);
  assert.equal(net.calls.filter(({ url }) => url.pathname.endsWith('krc.php')).length, 2);
});

test('QQ GetVkey 展开四个 CDN、标注试听及保留旧取流接口', async t => {
  t.mock.method(console, 'log', () => {});
  let filePrefix = 'F000';
  let preview = true;
  let noCopyright = false;
  const net = mockFetch(t, (url, init) => {
    assert.equal(url.hostname, 'u.y.qq.com');
    const request = JSON.parse(init.body).req_0;
    assert.equal(request.method, 'UrlGetVkey');
    const file = request.param.filename[0];
    assert.ok(file.slice(4).startsWith(QQ_MID + QQ_MID));
    if (noCopyright) return vkey({ purl: '', pay_play: 1 });
    return vkey(file.startsWith(filePrefix)
      ? { purl: 'https://example.test/audio?p=1', expi: 120, ...(preview ? { freeTrialInfo: { start: 0, end: 30 } } : {}) }
      : { purl: '' });
  });
  const options = deps({ fetch: net.fetch, getCredential: () => QQ_CRED });
  const source = createQqSource(options);
  const high = await source.resolveStream(QQ_MID, { quality: 'lossless' });
  assert.equal(high.quality, 'lossless');
  assert.equal(high.codec, 'FLAC');
  assert.equal(high.expiresAt, NOW + 120_000);
  assert.deepEqual(high.trial, { freeTrial: true, durationMs: 30_000 });
  assert.deepEqual(high.urls, ['sjy6', 'isure', 'dl', 'ws'].map(host => `https://${host}.stream.qqmusic.qq.com/audio?p=1`));
  const legacy = await legacyStreams.qqResolve(QQ_MID, QQ_CRED.extra, 'lossless', options);
  assert.deepEqual(Object.keys(legacy), ['url', 'quality', 'codec', 'bitrate', 'lossless', 'level', 'requested', 'downgraded', 'ext', 'headers']);
  const downgraded = await source.resolveStream(QQ_MID, { quality: 'hires' });
  assert.equal(downgraded.quality, 'lossless');
  assert.equal(downgraded.downgraded, true);
  assert.deepEqual(downgraded.tried, ['hires']);
  filePrefix = 'RS01';
  const hires = await source.resolveStream(QQ_MID, { quality: 'hires' });
  assert.equal(hires.quality, 'hires');
  assert.equal(hires.bitrateKbps, 1800);
  assert.equal(hires.downgraded, false);
  preview = false;
  filePrefix = 'M800';
  const mp3 = await source.resolveStream(QQ_MID, { quality: 'lossless' });
  assert.equal(mp3.bitrateKbps, 320);
  assert.deepEqual(mp3.tried, ['lossless']);
  filePrefix = 'M500';
  const standard = await source.resolveStream(QQ_MID, { quality: 'lossless' });
  assert.equal(standard.quality, 'standard');
  assert.equal(standard.bitrateKbps, 128);
  assert.deepEqual(standard.tried, ['lossless', 'high']);
  assert.equal(standard.downgraded, true);
  noCopyright = true;
  await assert.rejects(source.resolveStream(QQ_MID), { code: 'E_NO_COPYRIGHT', legacyCode: 'E_NO_STREAM' });
  await assert.rejects(createQqSource(deps()).resolveStream(QQ_MID), { code: 'E_AUTH_REQUIRED' });
});

test('QQ 搜索、歌单、推荐、封面和歌词使用注入的传输', async t => {
  const qqSong = { mid: QQ_MID, title: TITLE, singer: [{ name: ARTIST }], interval: 180, album: { mid: 'ALBUM' } };
  const base64 = value => Buffer.from(value).toString('base64');
  const net = mockFetch(t, (url, init) => {
    if (url.hostname === 'c.y.qq.com') {
      assert.equal(url.searchParams.get('pcachetime'), String(NOW));
      if (url.pathname.includes('play_single_song')) return json({ data: [qqSong] });
      return json({ lyric: base64('[00:01.00]QQ歌词'), trans: base64('[00:01.00]QQ翻译') });
    }
    if (url.hostname === 'y.gtimg.cn') {
      assert.ok(url.pathname.endsWith('ALBUM.jpg'));
      return new Response('x', { headers: { 'content-type': 'image/jpeg' } });
    }
    const { method, param } = JSON.parse(init.body).req_0;
    switch (method) {
      case 'DoSearchForQQMusicLite':
        assert.equal(param.page_num, 2);
        assert.ok(param.search_id.startsWith(String(NOW)));
        return musicu({ body: { item_song: [qqSong] } });
      case 'GetPlaylistByUin': return musicu({ v_playlist: [{ tid: 7, dirId: 4, songNum: 1 }] });
      case 'CgiGetDiss':
        assert.equal(param.dirid, 4);
        return musicu({ songlist: [qqSong] });
      case 'uniform_get_Dissinfo': return musicu({ songlist: [qqSong] });
      case 'get_recommend_feed':
        assert.equal(param.client_time, NOW / 1000);
        return musicu({ v_shelf: [{ v_niche: [{ v_card: [{ type: 500, jumptype: 3003, subtype: 513, id: '8' }] }] }] });
      default: assert.fail(method);
    }
  });
  const source = createQqSource(deps({ fetch: net.fetch, getCredential: () => QQ_CRED }));
  assert.equal((await source.search(TITLE, { page: 2 })).items[0].albumMid, 'ALBUM');
  assert.match((await source.getPlaylists()).items[0].coverUrl, /ALBUM.jpg$/);
  assert.equal((await source.getPlaylistTracks('7', { dirId: 4 })).items[0].id, QQ_MID);
  const recommendation = await source.getRecommendations();
  assert.equal(recommendation.daily[0].key, 'qq:' + QQ_MID);
  assert.equal(recommendation.playlists[0].id, '8');
  const lyric = await source.getLyric(QQ_MID);
  assert.equal(lyric.text, '[00:01.00]QQ歌词');
  assert.equal(lyric.tr, '[00:01.00]QQ翻译');
  assert.equal((await source.getCover(QQ_MID)).dataUrl, 'data:image/jpeg;base64,eA==');
});

test('注册表音质响应兼容原字段、试听信息及扩展注册', async () => {
  const source = createNeteaseSource(deps({ api: mockNetease() }));
  const registry = createSourceRegistry({ providers: [source] });
  assert.deepEqual(await registry.resolveQuality(' ne:123 ', 'lossless'), {
    ok: true, supported: true, source: 'netease', sourceName: '网易云',
    codec: 'MP3', bitrate: 320000, lossless: false, level: 'exhigh', requested: 'lossless',
    downgraded: true, freeTrial: true, durationMs: 30000
  });
  assert.deepEqual(await registry.resolveQuality('bil:' + BV, 'higher'), { ok: true, supported: false, requested: 'higher' });
  const failure = createNeteaseSource(deps({
    api: { songUrl: async () => { throw new NeError('该曲目暂无版权或已下架', 'NE_UNAVAILABLE'); } }
  }));
  registry.register(failure);
  assert.deepEqual(await registry.resolveQuality('ne:123', 'exhigh'), {
    ok: false, supported: true, source: 'netease', sourceName: '网易云',
    error: { code: 'NE_UNAVAILABLE', message: '该曲目暂无版权或已下架' }
  });
  registry.registerQualityProvider({
    id: 'custom', name: '扩展', match: key => key === 'custom:1',
    resolve(...args) {
      assert.equal(this.id, 'custom');
      assert.deepEqual(args, ['custom:1', 'standard']);
      return { codec: 'AAC' };
    }
  });
  assert.deepEqual(await registry.resolveQuality('custom:1', 'standard'), { codec: 'AAC', ok: true, supported: true });
  assert.equal(registry.list()[0], failure);
});

test('跨源搜索并发执行、单源超时后继续排名，并排除当前音源', async () => {
  const searched = [];
  let allowBilibili;
  const qqStarted = new Promise(resolve => { allowBilibili = resolve; });
  const netease = createNeteaseSource(deps({
    api: { searchSongs: () => { searched.push('netease'); return new Promise(() => {}); } }
  }));
  const bilibili = createBilibiliSource(deps({
    api: { searchVideos: async () => {
      searched.push('bilibili');
      await qqStarted;
      return { items: [BIL_ROW, { ...BIL_ROW, duration: 900 }] };
    } }
  }));
  const qq = createQqSource(deps());
  const qqapp = {
    ...qq, canSearch: () => true, search: async () => {
      searched.push('qqapp');
      allowBilibili();
      return { items: [songRow(QQ_MID, { key: 'qq:' + QQ_MID, source: 'qqapp' })] };
    }
  };
  const kugou = {
    ...createKugouSource(deps()), canSearch: () => true,
    search: () => { assert.fail('不应搜索原音源'); }
  };
  const registry = createSourceRegistry({ providers: [netease, bilibili, qqapp, kugou], defaultTimeoutMs: 1000 });
  const orig = { id: 'kg:' + KG_HASH, title: TITLE, artist: ARTIST, duration: 180 };
  const result = await registry.searchFallback(orig, { timeoutBySource: { netease: 15 } });
  assert.deepEqual(searched, ['netease', 'bilibili', 'qqapp']);
  assert.equal(result.ok, true);
  assert.deepEqual(result.items.map(item => item.targetId), [BIL_ROW.path, 'qq:' + QQ_MID]);
  assert.ok(result.items.every(item => item.score >= 70));
  assert.deepEqual(await registry.searchFallback({ ...orig, excludeSources: ['bil', 'qq'] }, { timeoutMs: 1 }), {
    ok: false, items: [], error: { message: '可用音源搜索失败，请稍后重试' }
  });
  assert.deepEqual(await registry.searchFallback({}), { ok: true, items: [] });
});

test('注册表歌词搜索和候选抓取按能力调度，桌面可限制候选来源', async t => {
  const ne = createNeteaseSource(deps({ api: mockNetease() }));
  const qq = createQqSource(deps());
  const qkey = 'qq:' + QQ_MID;
  const qqTrack = songRow(QQ_MID, { key: qkey, source: 'qqapp', duration: 150 });
  const kg = createKugouSource(deps());
  const kkey = 'kg:' + KG_HASH;
  const net = mockFetch(t, () => assert.fail('本用例只使用注入的适配器方法'));
  const registry = createSourceRegistry({
    providers: [
      ne, createBilibiliSource(deps({ fetch: net.fetch })),
      { ...qq, canSearch: () => true, search: async () => ({ items: [qqTrack, qqTrack] }),
        getLyric: async () => ({ text: '[00:01.00]QQ', tr: '', source: 'QQ 音乐' }) },
      { ...kg, canSearch: () => true, search: async () => ({ items: [songRow(KG_HASH, { key: kkey, source: 'kugou' })] }),
        getLyric: async () => ({ text: '[00:01.00]酷狗', tr: '', source: '酷狗' }) }
    ]
  });
  const arg = { title: TITLE, artist: ARTIST, duration: 180 };
  assert.deepEqual((await registry.searchLyrics(arg)).items.map(item => item.key), ['ne:123', kkey, qkey]);
  const sources = ['netease', 'qqapp'];
  assert.deepEqual((await registry.searchLyrics(arg, { sources })).items.map(item => item.key), ['ne:123', qkey]);
  assert.deepEqual(await registry.fetchLyricCandidate('ne:123'), {
    ok: true, text: '[00:01.00]歌词', yrc: '[1000,1000](1000,1000,0)歌词', tr: '[00:01.00]译文', source: '网易云'
  });
  assert.deepEqual(await registry.fetchLyricCandidate(qkey), { ok: true, text: '[00:01.00]QQ', yrc: '', tr: '', source: 'QQ 音乐' });
  assert.equal((await registry.fetchLyricCandidate(kkey)).text, '[00:01.00]酷狗');
  assert.equal((await registry.fetchLyricCandidate(kkey, { sources })).error.code, 'E_LYRIC_KEY');
  assert.equal((await registry.fetchLyricCandidate('bil:' + BV)).error.code, 'E_LYRIC_KEY');
  registry.register(createNeteaseSource(deps({ api: {
    searchSongs: async () => { throw new NeError('请求超时', 'NE_TIMEOUT'); },
    lyric: async () => { throw new Error('歌词请求失败'); }
  } })));
  assert.deepEqual(await registry.searchLyrics(arg, { sources: ['netease'] }), {
    ok: false, error: { code: 'NE_TIMEOUT', message: '请求超时' }
  });
  assert.deepEqual(await registry.fetchLyricCandidate('ne:123'), {
    ok: false, error: { code: 'E_LYRIC_FETCH', message: '歌词请求失败' }
  });
});

test('B 站自动配词优先网易云，跳过无时间轴的候选并返回逐字歌词', async () => {
  const fetched = [];
  const yrc = '[1000,1000](1000,1000,0)晴天';
  const ne = createNeteaseSource(deps({ api: {
    async searchSongs(query, limit, options) {
      assert.deepEqual([query, limit, options], ['晴天 周杰伦', 8, { withDetail: false }]);
      return [1, 2, 3].map(netId => ({ netId, title: '晴天', artist: '周杰伦', duration: 240 }));
    },
    async lyric(id) {
      fetched.push(id);
      return id === 1 ? { text: '纯文本' } : { yrc, tr: '[00:01]译文' };
    }
  } }));
  const qq = createQqSource(deps());
  const registry = createSourceRegistry({ providers: [qq, ne] });
  assert.deepEqual(await registry.matchBilibiliLyric({ title: '【4K】周杰伦 - 晴天 MV', artist: '频道', duration: 250 }), {
    ok: true, matched: true, key: 'ne:2', text: '[00:01.00]晴天', yrc, tr: '[00:01]译文',
    source: '网易云 · 自动匹配', providerLabel: '网易云', title: '晴天', artist: '周杰伦', duration: 240
  });
  assert.deepEqual(fetched, [1, 2]);
});

test('B 站自动配词排除网易云翻唱并回落到 QQ 原唱，同时跳过不适合的视频', async () => {
  const searches = [];
  const fetched = [];
  const ne = createNeteaseSource(deps({ api: {
    async searchSongs(query) {
      searches.push(['网易云', query]);
      return [{ netId: 1, title: '晴天 (原唱 周杰伦)', artist: 'RyaVocal', duration: 240 }];
    },
    async lyric(id) { fetched.push(id); return { text: '[00:01]翻唱' }; }
  } }));
  const qq = {
    ...createQqSource(deps()),
    async search(query, options) {
      assert.equal(options.purpose, 'lyrics');
      searches.push(['QQ 音乐', query]);
      return { items: [{ key: 'qq:' + QQ_MID, title: '晴天', artist: '周杰伦', duration: 240 }] };
    },
    async getLyric() { return { text: '[00:01]晴天', tr: '' }; }
  };
  const registry = createSourceRegistry({ providers: [ne, qq] });
  const arg = { title: '《晴天》- 周杰伦 -‘故事的小黄花’', artist: '频道' };
  for (const duration of [44, 901]) {
    assert.deepEqual(await registry.matchBilibiliLyric({ ...arg, duration }), { ok: true, matched: false, reason: 'skip' });
  }
  assert.deepEqual(await registry.matchBilibiliLyric({ title: '【4K】【高清】', duration: 240 }), { ok: true, matched: false, reason: 'skip' });
  assert.deepEqual(searches, []);
  assert.deepEqual(await registry.matchBilibiliLyric({ ...arg, duration: 240 }), {
    ok: true, matched: true, key: 'qq:' + QQ_MID, text: '[00:01]晴天', yrc: '', tr: '',
    source: 'QQ 音乐 · 自动匹配', providerLabel: 'QQ 音乐', title: '晴天', artist: '周杰伦', duration: 240
  });
  assert.deepEqual(searches, [['网易云', '晴天 周杰伦'], ['QQ 音乐', '晴天 周杰伦']]);
  assert.deepEqual(await registry.matchBilibiliLyric({ ...arg, duration: 300 }), { ok: true, matched: false, reason: 'no-match' });
  assert.deepEqual(fetched, []);
});

test('B 站手动搜索和自动配词在单源超时后仍返回另一音源', async () => {
  const ne = createNeteaseSource(deps({ api: { searchSongs: () => new Promise(() => {}) } }));
  const queries = [];
  const qq = {
    ...createQqSource(deps()),
    async search(query) {
      queries.push(query);
      return { items: [{ key: 'qq:' + QQ_MID, title: TITLE, artist: ARTIST, duration: 180 }] };
    },
    async getLyric() { return { text: '[00:01]原词' }; }
  };
  const registry = createSourceRegistry({ providers: [ne, qq], defaultTimeoutMs: 5 });
  const arg = { title: `【高清】${ARTIST}《${TITLE}》`, artist: '上传者', duration: 180 };
  assert.equal((await registry.searchLyrics({ ...arg, source: 'bilibili' })).items[0].key, 'qq:' + QQ_MID);
  assert.equal((await registry.matchBilibiliLyric(arg, { timeoutMs: 5 })).matched, true);
  assert.equal((await registry.searchLyrics({ ...arg, source: 'bilibili', cleanQuery: '手动输入 MV' })).ok, true);
  assert.deepEqual(queries, [TITLE + ' ' + ARTIST, TITLE + ' ' + ARTIST, '手动输入 MV']);
});

test('B 站歌词 IPC 保留绑定和关闭状态，缓存命中与未命中并随目录切换清理', async t => {
  const Module = require('node:module');
  const handlers = new Map();
  const electron = {
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
    session: { defaultSession: { async clearCache() {} } }
  };
  const load = Module._load;
  let createSystemIpc;
  try {
    Module._load = (name, ...args) => {
      if (name === 'electron') return electron;
      if (name === './protocols') return { isNeKey: file => /^ne:/.test(file) };
      return load.call(Module, name, ...args);
    };
    ({ createSystemIpc } = require('../main/system-ipc'));
  } finally { Module._load = load; }

  const dir = await mkdtemp(join(tmpdir(), 'nckik-bil-lyric-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  const key = 'ne:123';
  const file = 'bil:' + BV + ':18';
  const legacy = 'bil:' + BV + ':0';
  const result = { text: '[00:01]歌词', tr: '[00:01]译文', yrc: '[1000,1000](1000,1000,0)歌词' };
  let searches = 0, fetches = 0;
  const ctx = {
    paths: { userDir: dir, settingsPath: join(dir, 'settings.json'), cacheConfigPath: join(dir, 'cache-config.json') },
    cache: { configuredDir: '' }, defaultCacheDir: dir, startupCacheDir: dir,
    getConfiguredCacheDir: () => ctx.cache.configuredDir || dir,
    windowShell: {}, protocols: { invalidateUpstreamAudio() {} }, sources: {},
    sourceRegistry: {
      async matchBilibiliLyric({ title }) {
        searches++;
        return title === TITLE ? { matched: true, key, ...result, source: '网易云 · 自动匹配', providerLabel: '网易云' } : { matched: false };
      },
      async fetchLyricCandidate(id, options) {
        fetches++;
        assert.deepEqual([id, options.sources], [key, ['netease', 'qqapp']]);
        return { ok: true, ...result, source: '网易云' };
      }
    }
  };
  const system = createSystemIpc(ctx);
  system.registerSettingsIpc();
  system.registerWindowAndSystemIpc();
  const call = (name, ...args) => handlers.get(name)(null, ...args);
  const read = (path, meta) => call('track:lyric', path, meta);
  const meta = { title: TITLE, artist: ARTIST, duration: 180, autoMatch: true };
  assert.match((await read(file)).note, /暂无歌词/);
  assert.equal((await call('settings:get')).bilAutoLyric, true);
  const [first, concurrent] = await Promise.all([read(file, meta), read(file, meta)]);
  assert.deepEqual(first, { ...result, source: '网易云 · 自动匹配', bilState: 'auto', matchedKey: key });
  assert.deepEqual(concurrent, first);
  assert.equal(searches, 1);
  const miss = () => read('bil:' + BV + ':19', { ...meta, title: '找不到的歌曲' });
  assert.equal((await miss()).bilState, 'none');
  assert.equal((await miss()).bilState, 'none');
  assert.equal(searches, 2);
  clock += 30 * 60 * 1000;
  assert.equal((await miss()).bilState, 'none');
  assert.equal(searches, 3);

  assert.equal((await read(file, { ...meta, binding: { disabled: true } })).bilState, 'disabled');
  assert.equal(searches, 3);
  await call('settings:set', { bilAutoLyric: false, bilLyricBindings: { [legacy]: { key, saveTr: false } } });
  const bound = { ...result, tr: '', source: '网易云 · 已绑定', bilState: 'bound', boundKey: key };
  assert.deepEqual(await read(file), bound);
  assert.equal(fetches, 0);
  const disk = join(dir, 'bil-lyrics');
  const name = createHash('sha256').update(key).digest('hex') + '.json';
  assert.deepEqual(await readdir(disk), [name]);
  assert.equal(JSON.parse(await readFile(join(disk, name), 'utf8')).value.tr, result.tr);
  assert.equal((await call('settings:get')).bilAutoLyric, false);

  clock += 7 * 24 * 60 * 60 * 1000;
  assert.deepEqual(await read(file), bound);
  assert.equal(fetches, 1);
  assert.equal((await call('cache:clear')).ok, true);
  assert.deepEqual(await readdir(disk), []);
  assert.deepEqual(await read(file), bound);
  assert.equal(fetches, 2);
  const nextDir = join(dir, 'new-cache');
  assert.equal((await call('cache:set', nextDir)).ok, true);
  assert.deepEqual(await readdir(disk), []);
  assert.deepEqual(await read(file), bound);
  assert.equal(fetches, 3);
  assert.equal((await call('cache:clear')).ok, true);
  assert.deepEqual(await readdir(join(nextDir, 'bil-lyrics')), []);
});

test('桌面 IPC 与代理在纯 Node 中保持响应格式和 90 秒缓存', async t => {
  const Module = require('node:module');
  const ipc = new Map();
  const protocols = new Map();
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args));
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  const electron = {
    ipcMain: { handle: (name, fn) => { assert.equal(ipc.has(name), false); ipc.set(name, fn); } },
    protocol: { handle: (name, fn) => protocols.set(name, fn) },
    net: { fetch: async (_target, { headers }) => {
      assert.equal(headers.Range, 'bytes=0-1');
      return new Response('ok', { status: 206, headers: { 'content-type': 'application/octet-stream' } });
    } }
  };
  const originalLoad = Module._load;
  let createProtocols;
  let createSourcesIpc;
  try {
    Module._load = (name, parent, isMain) => {
      if (name === 'electron') return electron;
      if (name === './local-library') return { AUDIO_EXT: new Set(['.mp3']) };
      if (name === './system-ipc') return {};
      if (name === '../bilibili-qr') return { createQrLogin: () => ({}) };
      return originalLoad.call(Module, name, parent, isMain);
    };
    ({ createProtocols } = require('../main/protocols'));
    ({ createSourcesIpc } = require('../main/sources-ipc'));
  } finally { Module._load = originalLoad; }

  let vkeyCalls = 0;
  let pauseRequest;
  const net = mockFetch(t, async (_url, init) => {
    const { method, param } = JSON.parse(init.body).req_0;
    if (method === 'UrlGetVkey') {
      vkeyCalls++;
      if (pauseRequest) await pauseRequest;
      const filename = param.filename[0];
      return vkey({ purl: filename });
    }
    if (method === 'GetPlaylistByUin') {
      return musicu({ v_playlist: [{ tid: '7', dirId: 3, dirName: '原字段', songNum: 1, picUrl: 'https://cover.test/' }] });
    }
    if (method === 'CgiGetDiss') {
      assert.equal(param.dirid, 3);
      return musicu({ songlist: [{ mid: QQ_MID, title: TITLE, interval: 180 }] });
    }
    assert.equal(method, 'DoSearchForQQMusicLite');
    return musicu({ body: { item_song: [{ mid: QQ_MID, title: TITLE, interval: 180 }] } });
  });
  const ctx = {
    paths: {}, exclusiveProxy: { invalidateHeadCache() {} },
    system: { playbackSettings: () => ({ upstream: {} }) },
    accAccounts: { manager: { credentialOf: id => id === 'qqapp' ? QQ_CRED : null } }
  };
  const testDeps = deps({ fetch: net.fetch, getCredential: id => ctx.sources.credOf(id) });
  ctx.sourceRegistry = createSourceRegistry({ providers: [
    createNeteaseSource(deps({ api: mockNetease() })), createQqSource(testDeps), createKugouSource(testDeps)
  ] });
  ctx.protocols = createProtocols(ctx);
  ctx.sources = createSourcesIpc(ctx);
  ctx.protocols.registerQualityIpc();
  ctx.protocols.registerUpProtocol();
  ctx.protocols.registerMediaUrlIpc();
  ctx.sources.registerFallbackIpc();
  ctx.sources.registerNeteaseIpc();
  ctx.sources.registerSourceAccountsIpc();
  const call = (name, ...args) => ipc.get(name)(null, ...args);
  const key = 'qq:' + QQ_MID;
  const resolved = await call('quality:resolve', { key, quality: 'standard' });
  assert.deepEqual(resolved, {
    ok: true, supported: true, source: 'qqapp', sourceName: 'QQ 音乐', codec: 'MP3', bitrate: 128000,
    lossless: false, level: 'standard', requested: 'standard', downgraded: false, freeTrial: false, durationMs: 0
  });
  const streamUrl = call('media:url', key);
  assert.equal(streamUrl, 'upaudio://s/qqapp/' + QQ_MID + '?q=standard');
  const getAudio = url => protocols.get('upaudio')(new Request(url, { headers: { Range: 'bytes=0-1' } }));
  clock += 89_999;
  const response = await getAudio(streamUrl);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  assert.equal(await response.text(), 'ok');
  assert.equal(vkeyCalls, 1);
  clock += 1;
  await (await getAudio(streamUrl)).text();
  assert.equal(vkeyCalls, 2);
  const flac = await getAudio(streamUrl.replace('q=standard', 'q=lossless'));
  assert.equal(flac.headers.get('content-type'), 'audio/flac');
  await flac.text();
  assert.equal(vkeyCalls, 3);
  ctx.protocols.invalidateUpstreamAudio();
  let finishRequest;
  pauseRequest = new Promise(resolve => { finishRequest = resolve; });
  const inFlight = call('up:check', key);
  ctx.protocols.invalidateUpstreamAudio();
  finishRequest();
  assert.deepEqual(await inFlight, { ok: true });
  assert.equal(ctx.protocols.upCache.size, 0);
  assert.equal(logs.filter(args => args[0] === '[qqvkey] ok').length, 4);
  assert.deepEqual(await call('acc:playlists', { provider: 'qqapp' }), {
    ok: true, items: [{ id: '7', dirId: 3, name: '原字段', count: 1, cover: 'https://cover.test/' }]
  });
  assert.deepEqual(await call('acc:tracks', { provider: 'qqapp', id: '7', dirId: 3 }), {
    ok: true, items: [{ id: key, title: TITLE, artist: '', duration: 180, albumMid: '' }]
  });
  assert.deepEqual(await call('acc:search', { provider: 'qqapp', keyword: TITLE }), {
    ok: true, items: [{ id: key, title: TITLE, artist: '', duration: 180, albumMid: '', vip: false }]
  });
  assert.deepEqual(await call('acc:playlists', { provider: 'kugou' }), {
    ok: false, error: { code: 'E_AUTH_REQUIRED', message: '还没有登录该音源' }
  });
  assert.equal((await call('track:findFallback', { id: key, title: TITLE })).items[0].targetId, 'ne:123');
  assert.equal((await call('lyric:search', { title: TITLE })).items[0].key, 'ne:123');
  assert.equal((await call('lyric:fetchCandidate', { key: 'ne:123' })).source, '网易云');
  assert.equal((await call('lyric:fetchCandidate', { key: 'kg:' + KG_HASH })).error.code, 'E_LYRIC_KEY');

  const hiRes = await call('quality:resolve', { key, quality: 'hires' });
  assert.equal(hiRes.level, 'hires');
  assert.equal(hiRes.bitrate, 1800000);
  assert.equal(call('media:url', key), 'upaudio://s/qqapp/' + QQ_MID + '?q=hires');

  const bil = require('../bilibili');
  t.after(() => bil.setQuality('exhigh'));
  t.mock.method(bil, 'playUrl', async (bvid, cid, quality) => {
    assert.deepEqual([bvid, cid, quality], [BV, 42, 'hires']);
    return {
      urls: ['https://audio.test/bil.flac'], br: 1800, mime: 'audio/flac',
      codec: 'FLAC', level: 'hires', lossless: true, trackId: 30251, duration: 180
    };
  });
  ctx.sourceRegistry.register(createBilibiliSource(deps({ api: bil })));
  ctx.protocols.registerBilProtocol();
  const bilInfo = await call('bil:url', BV, 42, 'hires');
  assert.deepEqual([bilInfo.codec, bilInfo.level, bilInfo.bitrate, bilInfo.lossless], ['FLAC', 'hires', 1800000, true]);
  const bilUrl = call('media:url', 'bil:' + BV + ':42');
  assert.equal(bilUrl, 'bilaudio://s/' + BV + ':42?q=hires');
  const bilResponse = await protocols.get('bilaudio')(new Request(bilUrl, { headers: { Range: 'bytes=0-1' } }));
  assert.equal(bilResponse.headers.get('content-type'), 'audio/flac');
  assert.equal(await bilResponse.text(), 'ok');
});
