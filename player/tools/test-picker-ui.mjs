import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain']) require('../core/' + name);
const html = await readFile(new URL('../renderer/index.html', import.meta.url), 'utf8');
const scripts = await Promise.all(['state', 'library-view', 'playlists', 'online-sources'].map(name =>
  readFile(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8')));

function picker() {
  const elements = new Map();
  const noop = () => {};
  const $ = selector => {
    if (!elements.has(selector)) {
      assert.ok(html.includes('id="' + selector.slice(1) + '"') ||
        elements.get('#libList')?.innerHTML.includes('id="' + selector.slice(1) + '"'), selector);
      const classes = new Set();
      elements.set(selector, {
        classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle: noop },
        focus: noop, reset: noop, closest: () => null, querySelector: () => null,
        isConnected: true, setAttribute: noop, innerHTML: '', scrollTop: 0, querySelectorAll: () => []
      });
    }
    return elements.get(selector);
  };
  const select = $('#plPickerSource');
  select.options = ['netease', 'qqapp', 'bilibili'].map(value => ({ value }));
  Object.defineProperty(select, 'selectedOptions', { get: () => select.options.filter(o => o.value === select.value) });
  const track = { path: 'D:/测试.flac', title: '漫步', artist: '小雨' };
  const api = {}, messages = [], refreshed = [];
  const anchor = { dataset: { addpl: track.path }, isConnected: true, focus: noop, setAttribute: noop,
    closest: selector => selector === '[data-addpl]' ? anchor : $('#libList') };
  const observers = [];
  class IntersectionObserver {
    targets = new Set();
    constructor(callback, options) { this.callback = callback; this.root = options.root; observers.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
    show() { this.callback([...this.targets].map(target => ({ target, isIntersecting: true }))); }
  }
  const context = createContext({ track, anchor, Audio: class {}, IntersectionObserver, durationText: () => '—',
    closePops: noop, placePop: noop, idnLoad: noop, CSS: { escape: id => id },
    notify: msg => messages.push(msg), refresh: source => refreshed.push(source), noop,
    window: { api, NckikCore: globalThis.NckikCore, addEventListener: noop },
    document: { querySelector: $, querySelectorAll: () => [], addEventListener: noop,
      createElement: () => ({ complete: true, naturalWidth: 96 }) } });
  const run = code => runInContext(code, context);
  scripts.forEach(run);
  const S = run('S');
  S.settings = { playlist: [] };
  S.idn = { current: 'qqapp', providers: [{ id: 'qqapp', activeId: '1' }] };
  S.playlists = [{ id: '1', name: '周末', tracks: [] }];
  run('toast = notify; saveUserLists = refreshUserLists = renderNet = noop; upEnsure = refresh; bindCustomPlaylists(noop)');
  const open = () => run('clickItemAction({ stopPropagation: noop, target: anchor }, track)');
  return { $, S, select, open, api, run, messages, refreshed, observers };
}

const wait = () => new Promise(resolve => setImmediate(resolve));
const lists = { ok: true, revision: 7, nickname: '小青', items: [{ id: '10', name: '夜晚 <1>', count: 12 }] };

test('移除底栏入口，曲目行仍能打开账号和本地歌单选择弹窗', async () => {
  const { $, api, select, open, S } = picker();
  api.accPlaylistsForPicker = async () => lists;
  assert.doesNotMatch(html, /id="btnAddPlaying"/);
  assert.equal(open(), true);
  assert.ok($('#popPlPicker').classList.contains('show'));
  await wait();
  assert.equal(select.value, 'qqapp');
  assert.match(select.selectedOptions[0].textContent, /小青/);
  assert.match($('#plAccountList').innerHTML, /夜晚 &lt;1&gt;/);
  assert.equal($('#plPickerHint').hidden, false);
  for (const checked of [true, false]) {
    $('#plPickerList').onchange({ target: { closest: () => ({ checked, dataset: { plPick: '1' } }) } });
    assert.equal(S.playlists[0].tracks.length, Number(checked));
  }
});

test('当前页优先，换平台时旧请求不能覆盖登录提示', async () => {
  const { $, api, select, open, S } = picker();
  S.srcMode = 'net';
  const delayed = Promise.withResolvers();
  api.accPlaylistsForPicker = source => source === 'netease' ? delayed.promise : { error: { code: 'E_AUTH_REQUIRED' } };
  open();
  assert.equal(select.value, 'netease');
  select.value = 'bilibili';
  select.onchange({ target: select });
  delayed.resolve(lists);
  await wait();
  assert.match($('#plAccountList').innerHTML, /登录哔哩哔哩后可添加到账号歌单.*去登录/);
});

test('账号写入防连点，失败后可以重试，成功关闭并刷新', async () => {
  const { $, api, select, open, messages, refreshed, run } = picker();
  api.accPlaylistsForPicker = async () => lists;
  const calls = [];
  api.addToAccountPlaylist = async (...args) => {
    calls.push(args);
    return calls.length === 1 ? { ok: false, error: { message: '网络超时' } } : { ok: true, message: '已添加' };
  };
  open();
  await wait();
  const button = { dataset: { accountPl: '10' }, querySelector: () => ({}) };
  const click = () => $('#plAccountList').onclick({ target: { closest: () => button } });
  click();
  click();
  assert.equal(select.disabled, true);
  await wait();
  assert.equal(calls.length, 1);
  assert.equal(select.disabled, false);
  assert.deepEqual(calls[0].slice(0, 3), ['qqapp', 7, '10']);
  assert.equal(calls[0][3].id, 'D:/测试.flac');
  click();
  await wait();
  assert.equal(run('playlistPicker.item'), null);
  assert.deepEqual(messages, ['网络超时', '已添加']);
  assert.deepEqual(refreshed, ['qqapp']);
});

const tracks = [
  { path: 'D:/漫步.flac', title: '漫步' },
  { path: 'ne:1', title: '夜色', source: 'netease', coverUrl: 'https://img/ne' },
  { path: 'bil:BV1234567890:1', title: '海风', source: 'bilibili', coverUrl: 'https://img/bil' },
  { path: 'qq:12345678', title: '秋日', albumMid: 'abc' },
  { path: 'kg:123', title: '晨光', coverUrl: 'http://img/kg' },
  { path: 'ne:2', title: '空白', source: 'netease' }
];

function checkCovers(markup) {
  assert.equal(markup.match(/class="th"/g)?.length, tracks.length);
  assert.match(markup, /data-art="file" data-key="D:\/漫步.flac"/);
  assert.match(markup, /data-art="ne" data-key="https:\/\/img\/ne"/);
  assert.match(markup, /data-art="bil" data-key="https:\/\/img\/bil"/);
  assert.ok(markup.includes('src="https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg"'));
  assert.ok(markup.includes('src="https://img/kg"'));
  assert.doesNotMatch(markup, /src="http:/);
  assert.ok(markup.includes('<div class="th"><span>空</span></div>'));
  assert.ok(markup.includes('data-addpl="ne:1"'));
}

test('播放列表、插入歌曲和用户歌单共用封面，旧条目从曲库补齐，队列保留 46px 行高', () => {
  const { $, S, run } = picker();
  S.tracks = tracks;
  S.ne.view = 'search';
  S.ne.items = tracks.filter(t => t.source === 'netease');
  const items = run('plNormalize(S.tracks.map(userListItem))');
  assert.equal(items[1].coverUrl, tracks[1].coverUrl);
  assert.equal(items[3].albumMid, 'abc');
  delete items[1].coverUrl;
  delete items[3].albumMid;
  S.settings.playlist = S.favorites = S.history = S.playlists[0].tracks = items;
  S.activePlaylistId = '1';
  run('S.q = plItems().map(item => ({ id: item.id, item })); renderPlRows()');
  checkCovers($('#plBody').innerHTML);
  run('renderPlAdd($("#plBody"))');
  checkCovers($('#plBody').innerHTML);
  for (const mode of ['fav', 'recent', 'custom']) {
    S.srcMode = mode;
    run('renderUserList()');
    checkCovers($('#libList').innerHTML);
  }
  const body = $('#plBody');
  S.settings.playlist = Array.from({ length: 100 }, (_, i) => ({ id: 'ne:' + i, title: '歌曲' + i }));
  body.scrollTop = 46 * 20;
  body.clientHeight = 276;
  run('renderPlRows()');
  assert.equal(run('PL_ROW_H'), 46);
  assert.equal(body.innerHTML.match(/data-i="/g).length, 18);
  assert.ok(body.innerHTML.startsWith('<div class="pl-pad" style="height:644px"></div>'));
});

test('选择歌单优先显示平台封面，跨源歌单跳过无图曲目，空歌单显示首字', async () => {
  const { $, S, run, api } = picker();
  S.tracks = [tracks[0]];
  const [, ne, bil, qq, , empty] = tracks;
  S.favorites = [empty, bil];
  S.history = [qq];
  S.playlists.push({ id: '2', name: '云端', tracks: [empty, ne] });
  S.ne.home.data = { mine: { list: [{ id: 9, name: '自建', coverUrl: 'https://img/mine' }] } };
  api.nePlaylist = async () => ({ ok: true, coverUrl: 'https://img/coll', tracks: [empty, ne] });
  await run('neOpenColl("playlist", 9, "当前", "mine")');
  const pick = provider => {
    S.idn.current = provider;
    run('renderPlPick($("#plBody"))');
    const markup = $('#plBody').innerHTML;
    assert.equal(markup.match(/data-src="/g).length, markup.match(/class="th"/g).length);
    return markup;
  };
  const markup = pick('ne');
  assert.ok(markup.includes('data-art="file" data-key="D:/漫步.flac"'));
  assert.ok(markup.includes('data-art="bil" data-key="https://img/bil"><span>红'));
  assert.ok(markup.includes('T002R300x300M000abc.jpg'));
  assert.ok(markup.includes('<div class="th"><span>周</span></div>'));
  assert.ok(markup.includes('data-art="ne" data-key="https://img/ne"><span>云'));
  assert.ok(markup.includes('data-art="ne" data-key="https://img/mine"'));
  assert.ok(markup.includes('data-art="ne" data-key="https://img/coll"'));
  S.ne.coll.coverUrl = '';
  assert.ok(pick('ne').includes('data-art="ne" data-key="https://img/ne"><span>当'));
  S.bil.favs = { status: 'ready', items: [{ id: 1, name: '合集', coverUrl: 'https://img/favs' }] };
  assert.ok(pick('bil').includes('data-art="bil" data-key="https://img/favs"'));
  for (const provider of ['qqapp', 'kugou']) {
    S.up[provider] = { status: 'ready', items: [{ id: 2, name: '精选', cover: 'http://img/list' }] };
    assert.ok(pick(provider).includes('src="https://img/list"'));
  }
});

test('上游搜索封面只直连 HTTPS，QQ 小图失败后重试大图，仍失败只留首字', () => {
  const { $, S, run } = picker();
  const list = $('#libList');
  const img = { getAttribute: () => img.src, remove: () => { img.removed = true; }, parentNode: list };
  list.querySelectorAll = selector => selector === '.th img' ? [img] : [];
  S.up.qqapp.search = { q: '秋', items: [tracks[3]] };
  run('renderUp("qqapp")');
  assert.match(list.innerHTML, /data-ups="0"[\s\S]*<span>秋<\/span><img src="https:.*T002R300x300M000abc.jpg"/);
  img.src = list.innerHTML.match(/<img src="([^"]+)"/)[1];
  assert.equal(list.classList.contains('art'), false);
  img.onerror();
  assert.match(img.src, /T002R500x500M000abc.jpg$/);
  img.onerror();
  assert.equal(img.removed, true);
  assert.equal(list.classList.contains('art'), false);
  S.up.kugou.search = { q: '晨', items: [{ ...tracks[4], coverUrl: '//img/kg' }] };
  run('renderUp("kugou")');
  assert.ok(list.innerHTML.includes('src="https://img/kg"'));
});

test('缩略图按容器观察，重绘丢弃过期节点，重复请求合并，命中缓存同步显示', async () => {
  const { $, run, observers, api } = picker();
  const lib = $('#libList'), body = $('#plBody');
  const tile = (art, key) => ({
    dataset: { art, key }, isConnected: true, classList: new Set(),
    querySelector() { return this.img; }, appendChild(img) { this.img = img; img.parentNode = this; }
  });
  const shared = tile('ne', '共用');
  const old = ['共用', '乙', '丙', '丁', '待取'].map(key => tile('ne', key));
  let rows = old;
  lib.querySelectorAll = selector => selector === '.th[data-art]' ? [shared] : [];
  body.querySelectorAll = selector => selector === '.th[data-art]' ? rows : [];
  const calls = [], pending = Promise.withResolvers();
  api.neCover = key => { calls.push(key); return pending.promise; };
  run('fillThumbs($("#libList")); fillThumbs($("#plBody"), $("#plBody"))');
  assert.equal(observers[1].root, body);
  assert.ok(observers[0].targets.has(shared));
  observers[1].show();
  assert.equal(calls.length, 4);
  for (const el of old) el.isConnected = false;
  rows = [tile('ne', '共用'), tile('ne', '新图'), tile('ne', '新图')];
  run('fillThumbs($("#plBody"), $("#plBody"))');
  observers[0].show();
  observers[2].show();
  assert.equal(run('thumbQ.size'), 1);
  pending.resolve({ ok: true, dataUrl: 'data:image/png;base64,AA==' });
  await wait();
  assert.deepEqual(calls, ['共用', '乙', '丙', '丁', '新图']);
  assert.ok([shared, ...rows].every(el => el.classList.has('art')));
  assert.ok(old.every(el => !el.img));
  rows = [tile('ne', '共用')];
  run('fillThumbs($("#plBody"), $("#plBody"))');
  assert.ok(rows[0].classList.has('art'));
  assert.equal(observers.at(-1).targets.size, 0);
});
