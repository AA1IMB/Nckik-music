import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const searchCatalog = require('../core/search-catalog');
const libraryIndex = require('../core/library-index');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('网易云按类型与偏移量分页，仅返回展示字段', async () => {
  const calls = [];
  const service = require('../netease').createNeteaseApi({ fetch: async url => {
    const { searchParams, pathname } = new URL(url);
    assert.equal(pathname, '/api/search/get');
    calls.push(Object.fromEntries(searchParams));
    const row = { id:51, name:'春', size:2, artist:{ name:'甲' }, alias:['乙'], albumSize:9, cookie:'秘密', url:'临时' };
    return Response.json({ result:{ albums:[row], artists:[row], songs:[], albumCount:4 } });
  } });
  const albums = await service.searchAlbums('春', 1, 2);
  const artists = await service.searchArtists('春', 1, 2);
  await service.searchSongs('春', 1, { offset:2 });
  assert.deepEqual(calls, ['10','100','1'].map(type => ({ s:'春', type, limit:'1', offset:'2' })));
  assert.equal(albums.items[0].artist, '甲');
  assert.equal(albums.more, true);
  assert.equal(artists.items[0].albumCount, 9);
  assert.doesNotMatch(JSON.stringify([albums, artists]), /秘密|临时/);
});

// 只模拟搜索抽屉和详情所用的节点操作，直接运行两个真实渲染模块。
function desktop(api, selected = ['netease'], privateStatus = null) {
  const nodes = new Map(), jobs = new Map();
  const document = { createElement: () => new Element(), querySelector: id => $(id),
    querySelectorAll: () => ['netease','qqapp','kugou','bilibili'].map(value => ({ value })) };
  class Element {
    children = [];
    dataset = {};
    style = {};
    scrollTop = 0;
    isConnected = true;
    classList = { add() {}, remove() {}, toggle() {}, contains: () => true };
    setAttribute(key, value) { this[key] = value; }
    addEventListener(key, fn) { this[key + 'Handler'] = fn; }
    append(...nodes) { for (const el of nodes) { this.children.push(el); el.parent = this; } }
    replaceChildren(...nodes) { this.children.forEach(el => { el.isConnected = false; }); this.children = []; this.append(...nodes); }
    set textContent(text) { this.text = text; this.replaceChildren(); }
    get textContent() { return this.text || ''; }
    closest(key) { return key === '.multi-row' ? this.parent : this; }
    querySelector(key) { return key === '.search-selected' ? null : $(key); }
    querySelectorAll() { return this.all().filter(e => e.onclick); }
    all() { return [this, ...this.children.flatMap(el => el.all())]; }
    getBoundingClientRect() { return { top:50 }; }
    focus() { document.activeElement = this; }
    click() { this.onclick(); }
    showModal() { this.open = true; }
    close() { this.open = false; this.closeHandler?.(); this.onclose?.(); }
  }
  function $(id) { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); }
  const S = { srcMode:'net', ne:{ seq:0 }, up:{}, tracks:[], settings:{ playlist:[{ id:'队列' }] }, favSet:new Set() };
  const window = { api, NckikCore:{ searchCatalog, libraryIndex } };
  const context = { $, window, S, document, privateStatus, localStorage:{ getItem: () => JSON.stringify(selected) },
    requestAnimationFrame: fn => fn(), setTimeout: (fn, ms) => { jobs.set(fn, ms); return fn; }, clearTimeout: fn => jobs.delete(fn),
    itemActions: () => '', normalizeUpTrack: (_, row) => row, curTrack: () => null,
    sourceOf: id => id.startsWith('nd:') ? 'navidrome' : id.startsWith('ne:') ? 'netease' : id.startsWith('qq:') ? 'qqapp' : 'local',
    esc: String, favoriteId: id => id, fetchThumb: async () => null };
  for (const module of ['personal-music','multi-search']) runInNewContext(
    readFileSync(new URL('../renderer/modules/' + module + '.js', import.meta.url), 'utf8'), context);
  const search = window.aggregateSearch;
  $('#q').value = '春';
  $('#q').oninput = () => search.input(false);
  const find = text => $('#multiResults').all().find(e => e.textContent.includes(text));
  return { search, $, S, document, find, timeout() { for (const [fn, ms] of jobs) if (ms === 18000) fn(); } };
}

test('聚合只查询选择来源，按需加载，部分登录与单源超时可独立重试', async () => {
  const calls = [];
  const d = desktop({
    neSearch: async () => { calls.push('单曲'); return { ok:true, tracks:[] }; },
    neSearchAlbums: async () => { calls.push('专辑'); return { ok:true, items:[] }; },
    accSearch: async source => {
      calls.push(source);
      if (source === 'kugou') return new Promise(() => {});
      if (calls.filter(x => x === source).length === 1) return { ok:false, error:{ message:'登录过期' } };
      return { ok:true, items:[{ path:'qq:1', albumMid:'m', album:'春', artist:'乙' }] };
    }
  }, ['netease','qqapp','kugou']);
  d.$('#openMulti').click();
  await tick();
  d.timeout();
  await tick();
  assert.ok(d.find('去登录'));
  assert.ok(d.find('请求超时'));
  d.find('重试 QQ').click();
  await tick();
  d.find('专辑').click();
  await tick();
  assert.ok(d.find('春 · 乙 · 1 首 · 编号 m · 来自当前结果'));
  d.find('单曲').click();
  d.find('专辑').click();
  d.find('重试 酷狗').click();
  assert.deepEqual(calls, ['单曲','qqapp','kugou','qqapp','专辑','kugou']);
});

test('改词及账号切换时立即丢弃旧响应', async () => {
  const pending = [];
  const d = desktop({ neSearch: () => new Promise(resolve => pending.push(resolve)) });
  d.search.submit();
  d.$('#q').value = '秋';
  d.search.input();
  d.search.submit();
  pending[0]({ ok:true, tracks:[{ path:'ne:1', title:'旧曲' }] });
  await tick();
  assert.equal(d.find('旧曲'), undefined);
  d.search.accountChanged('net');
  pending[1]({ ok:true, tracks:[{ path:'ne:2', title:'旧账号' }] });
  await tick();
  assert.equal(d.find('旧账号'), undefined);
  assert.equal(d.$('#multiResults').hidden, true);
});

test('本地完整索引可翻页，进入歌手及专辑后逐层恢复位置与焦点', async () => {
  const d = desktop({});
  d.S.srcMode = 'local';
  d.S.tracks = Array.from({ length:41 }, (_,i) => ({ path:'曲' + i, title:'歌', album:'春天' + i, artist:'春' + i }));
  d.search.submit();
  await tick();
  d.find('歌手').click();
  await tick();
  d.find('加载更多').click();
  await tick();
  const control = d.find('春40 · 1 首');
  d.$('.dr-body').scrollTop = 540;
  control.click();
  const songs = d.$('#artistSongs');
  assert.match(songs.innerHTML, /春天40/);
  songs.scrollTop = 67;
  songs.onclick({ target:{ closest: () => ({ dataset:{ albumIndex:'0' } }) } });
  assert.equal(d.$('#artistName').textContent, '春天40');
  d.$('#artistPanel').oncancel({ preventDefault() {} });
  assert.equal(d.$('#artistName').textContent, '春40');
  assert.equal(songs.scrollTop, 67);
  assert.equal(d.document.activeElement, d.$('[data-album-index="0"]'));
  d.$('#artistBack').click();
  assert.equal(d.document.activeElement, control);
  assert.equal(d.$('.dr-body').scrollTop, 540);
  assert.equal(d.find('歌手')['aria-selected'], 'true');
  assert.equal(d.$('#q').value, '春');
  assert.deepEqual(d.S.settings.playlist, [{ id:'队列' }]);
});

test('网易云歌手钻取后不重查，跨分类缓存和分页独立', async () => {
  const calls = [];
  const track = { path:'ne:9', albumId:8, album:'冬', title:'歌', artist:'甲' };
  const d = desktop({
    neSearch: async () => { calls.push('单曲'); return { ok:true, tracks:[track] }; },
    neSearchArtists: async (q, limit, offset) => {
      calls.push('歌手' + offset);
      return { ok:true, items:[{ stableId:String(offset + 1), name:'甲' }], more:!offset };
    },
    neArtist: async id => { calls.push('详情' + id); return { ok:true, tracks:[track] }; },
    neAlbum: async id => { calls.push('专辑' + id); return { ok:true, tracks:[track], id }; }
  });
  d.search.submit();
  await tick();
  d.find('歌手').click();
  await tick();
  d.find('加载更多').click();
  await tick();
  d.find('单曲').click();
  d.find('歌手').click();
  const control = d.find('编号 2');
  control.click();
  await tick();
  d.$('#artistSongs').onclick({ target:{ closest: () => ({ dataset:{ albumIndex:'0' } }) } });
  await tick();
  d.$('#artistBack').click();
  d.$('#artistBack').click();
  assert.equal(d.document.activeElement, control);
  assert.deepEqual(calls, ['单曲','歌手0','歌手1','详情2','专辑8']);
  assert.deepEqual(d.S.settings.playlist, [{ id:'队列' }]);
});

test('单源失败重试保留分页游标，旧请求无法覆盖下一页', () => {
  const session = searchCatalog.session();
  session.reset('春', ['local']);
  const req = session.begin('local');
  session.finish(req, ['一'], true);
  assert.equal(session.begin('local'), undefined);
  const more = session.begin('local', 'songs', 'more');
  session.finish(more, [], false, '超时');
  const retry = session.begin('local', 'songs', 'retry');
  assert.equal(retry.offset, 1);
  assert.equal(session.finish(more, ['旧']), false);
  session.finish(retry, ['二']);
  assert.deepEqual(session.page('local').rows, ['一','二']);
});

test('私有库只查已启用的服务，切分类不增加请求', async () => {
  let calls = 0;
  const d = desktop({
    privNavidromeSearch: async () => {
      calls++;
      return [{ path:'nd:x', source:'navidrome', artist:'柳', album:'春', title:'风' }];
    },
    privWebDavTracks: () => { calls++; throw Error('不应读取未启用的服务'); }
  }, [], { navidrome:{ enabled:true }, webdav:{ enabled:false } });
  d.S.srcMode = 'private';
  d.search.submit();
  await tick();
  d.find('专辑').click();
  assert.ok(d.find('春 · 柳 · 1 首 · 来自当前结果'));
  d.find('歌手').click();
  assert.ok(d.find('柳 · 1 首 · 1 张专辑 · 来自当前结果'));
  assert.equal(calls, 1);
});
