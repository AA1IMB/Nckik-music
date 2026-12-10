'use strict';

/* 用 Electron 运行本文件。模拟音源只走回环地址，所有测试数据都在临时目录。 */
const { app, dialog, net, session } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { once } = require('node:events');

const root = path.join(__dirname, '..');
const tempRoot = path.resolve(os.tmpdir());
const tempPrefix = 'nckik-v14-batch-a-';
const multiBv = 'BV1ProbeA123';
const singleBv = 'BV1ProbeB456';
const cids = [701, 702, 703];
const singleCid = 801;
const multiIds = cids.map(cid => 'bil:' + multiBv + ':' + cid);
const singleId = 'bil:' + singleBv + ':' + singleCid;
const lyrics = '[00:00.00]回环探针原词\n[00:04.00]第二行原词\n';
const translation = '[00:00.00]配词探针译文\n[00:04.00]第二行译文\n';

let tmp, profile, server, win, savePath, openPath, saveFilters, openFilters;
let finished = false, pass = 0, fail = 0;
const errors = [], audioHits = new Set(), searches = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const equal = isDeepStrictEqual;
const js = code => win.webContents.executeJavaScript(code, true);
const click = selector => js("document.querySelector(" + JSON.stringify(selector) + ").click()");

class ProbeFailure extends Error {}
function check(name, condition, detail = '') {
  if (condition) pass++;
  else fail++;
  console.log('  ' + (condition ? '✓ ' : '✗ ') + name + (detail ? ' · ' + detail : ''));
  return condition;
}

async function waitFor(predicate, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await sleep(80);
  }
  return false;
}

async function expect(name, code, timeout) {
  const ok = await waitFor(() => js(code), timeout);
  let detail = '';
  if (!ok) {
    try {
      const st = await js("({ path: curTrack()?.path, paused: audio.paused, ct: audio.currentTime, src: audio.src, err: audio.error?.code, toast: $('#toast')?.textContent, i: S.i, qLen: S.q.length })");
      detail = JSON.stringify({ ...st, audioHits: [...audioHits], errors });
    } catch {}
  }
  if (!check(name, ok, detail)) throw new ProbeFailure(name);
}

function writeJSON(file, value) {
  fs.writeFileSync(file, JSON.stringify(value), 'utf8');
}

function setupProfile() {
  app.commandLine.appendSwitch('no-proxy-server');
  process.env.NCKIK_SKIP_MIGRATION = '1';
  for (const key of ['SHOT', 'SHOT_T', 'SHOT_OPEN']) delete process.env[key];
  tmp = fs.mkdtempSync(path.join(tempRoot, tempPrefix));
  profile = path.join(tmp, 'user-data');
  const media = path.join(tmp, 'media');
  fs.mkdirSync(profile);
  fs.mkdirSync(media);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  const wav = fs.readFileSync(path.join(__dirname, 'demo.wav'));
  const tracks = Array.from({ length: 8 }, (_, i) => {
    const file = path.join(media, '探针曲目-' + (i + 1) + '.wav');
    fs.writeFileSync(file, wav);
    return {
      path: file, title: i === 0 ? '本地配词曲' : '本地曲目 ' + (i + 1),
      artist: '探针艺人', album: '探针专辑', duration: 42, codec: 'WAV'
    };
  });
  writeJSON(path.join(profile, 'library.json'), tracks);
  writeJSON(path.join(profile, 'settings.json'), {
    theme: 'dark', volume: 0, muted: true, globalKeys: false, autoCheckUpdate: false,
    playMode: 'seq', closeAction: 'exit', lyricTrans: true, usbExclusive: false,
    playlist: tracks.map(t => ({ ...t, id: t.path }))
  });
  return { media, tracks, wav };
}

function serveAudio(wav) {
  server = http.createServer((req, res) => {
    const match = /^\/bil\/(\d+)\.wav$/.exec(req.url);
    if (!match) { res.writeHead(404).end(); return; }
    audioHits.add(Number(match[1]));
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range && range[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
    if (start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + wav.length }).end(); return; }
    const headers = { 'Content-Type': 'audio/wav', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' };
    if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + wav.length;
    res.writeHead(range ? 206 : 200, headers).end(wav.subarray(start, end + 1));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

function installMocks(track) {
  const bil = require('../bilibili');
  const ne = require('../netease');
  const origin = () => 'http://127.0.0.1:' + server.address()?.port;
  bil.viewInfo = async bvid => {
    const found = bvid === multiBv ? cids : bvid === singleBv ? [singleCid] : null;
    if (!found) throw new Error('未配置模拟 BV 号');
    return {
      bvid, title: found.length > 1 ? '探针分P' : '探针单P', owner: '探针UP', pic: '', duration: found.length * 42,
      pages: found.map((cid, i) => ({ cid, page: i + 1, part: '分段' + (i + 1), duration: 42 }))
    };
  };
  bil.playUrl = async (_bvid, cid) => ({
    urls: [origin() + '/bil/' + cid + '.wav'], br: 705600, trackId: 30280, duration: 42
  });
  ne.home = async () => ({ loggedIn: false });
  ne.songDetail = async () => [];
  ne.searchSongs = async (q, limit) => {
    searches.push({ q, limit });
    const song = { title: track.title, artist: track.artist, album: '模拟网易云', source: 'netease' };
    return [
      { ...song, path: 'ne:902', netId: 902, duration: 90 },
      { ...song, path: 'ne:901', netId: 901, duration: 44 },
      ...[903, 904, 905, 906, 907].map(id => ({
        ...song, path: 'ne:' + id, netId: id, title: '其他曲目 ' + id, duration: 42
      }))
    ];
  };
  ne.lyric = async id => id === 901 ? { text: lyrics, tr: translation, source: '网易云' } : { text: '', tr: '' };
  const origNetFetch = net.fetch.bind(net);
  net.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    try {
      if (new URL(url).origin === origin()) return globalThis.fetch(input, init);
    } catch {}
    return origNetFetch(input, init);
  };
  app.once('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_req, cb) => {
      cb({ cancel: true });
    });
  });
  dialog.showSaveDialog = async (_win, opts) => {
    saveFilters = opts.filters;
    return { canceled: !savePath, filePath: savePath };
  };
  dialog.showOpenDialog = async (_win, opts) => {
    openFilters = opts.filters;
    return { canceled: !openPath, filePaths: openPath ? [openPath] : [] };
  };
}

async function waitForWindow(previous) {
  const ready = await waitFor(() => {
    if (!win || win === previous || win.isDestroyed() || win.webContents.isLoading() || !win.webContents.getURL()) return false;
    return js("typeof S !== 'undefined' && S.q.length > 0 && !!document.querySelector('#btnPl').onclick");
  }, 12000);
  if (!ready) throw new Error('播放器窗口未完成初始化');
}

async function searchLibrary(value) {
  await js("(() => { const q = $('#q'); q.value = " + JSON.stringify(value)
    + "; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()");
}

async function probeBilibili() {
  console.log('=== M1 哔哩哔哩多 P ===');
  await click('#btnLib');
  await click('#segSrc [data-s="bil"]');
  await searchLibrary(multiBv);
  await expect('BV 搜索展开三条分 P', "S.bil.view === 'pages' && $$('#libList .item[data-bil-cid]').length === 3");
  check('分 P 顺序与 CID 正确', equal(await js('S.bil.pages.items.map(t => t.path)'), multiIds));
  await click('#libList .item[data-bil-cid="702"]');
  await expect('可单独播放 P2', 'curTrack()?.path === ' + JSON.stringify(multiIds[1]) + ' && !audio.paused && audio.currentTime > 0');
  await click('#libList .item[data-bil-cid="703"] [data-next]');
  check('分 P 行可把 P3 插到正在播放的 P2 之后', await js(
    'curTrack()?.path === ' + JSON.stringify(multiIds[1]) + ' && S.q[S.i + 1].id === ' + JSON.stringify(multiIds[2]) + ' && !audio.paused'
  ));
  await click('#libList [data-act="bilpagesload"]');
  await expect('整单载入后从 P1 起播', 'curTrack()?.path === ' + JSON.stringify(multiIds[0]) + ' && S.i === 0 && !audio.paused && audio.currentTime > 0');
  check('队列恰好包含三个分 P', equal(await js('S.q.map(x => x.id)'), multiIds));
  await searchLibrary(singleBv);
  await expect('单 P 留在搜索结果页', "S.bil.view === 'search' && !S.bil.pages && $$('#libList .item').length === 1");
  await click('#libList .item[data-bil-cid="801"]');
  await expect('单 P 直接播放', 'curTrack()?.path === ' + JSON.stringify(singleId) + ' && !audio.paused && audio.currentTime > 0');
  check('实际取流命中回环 WAV', [cids[0], cids[1], singleCid].every(cid => audioHits.has(cid)));
  check('B 站曲目开放配词入口', await js("!$('#btnLyrMatch').hidden && !$('#btnLyrEmptyMatch').hidden"));
}

async function markPlayed() {
  return js("(() => { const id = curTrack().path; setHistoryPosition(false, 0);"
    + " samplePlaybackHistory(false, 14.9, 42); const before = S.history.some(t => t.id === id);"
    + " samplePlaybackHistory(false, 15.1, 42); return !before && S.history[0]?.id === id; })()");
}

async function probeLists(local) {
  console.log('=== M2 跨源用户歌单 ===');
  const pressF = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', bubbles: true }))";
  await js(pressF);
  check('F 收藏正在播放的 B 站曲目', await js('S.favSet.has(' + JSON.stringify(singleId) + ')'));
  await js('toggleFavorite(curTrack())');
  check('toggleFavorite 取消收藏', await js('!S.favSet.has(' + JSON.stringify(singleId) + ')'));
  await js('toggleFavorite(curTrack())');
  check('B 站实际累计播放达到 15 秒才入历史', await markPlayed());
  await click('#segSrc [data-s="local"]');
  await click('#libList .item[data-i="0"]');
  await expect('第二个来源可播放', 'curTrack()?.path === ' + JSON.stringify(local.path) + ' && !audio.paused && audio.currentTime > 0');
  await js(pressF);
  check('本地实际累计播放达到 15 秒才入历史', await markPlayed());

  for (const key of ['fav', 'recent']) {
    const chip = '#libQuick [data-qsrc="' + key + '"]';
    await click(chip);
    check((key === 'fav' ? '红心' : '最近播放') + '胶囊展示本地与 B 站', await js(
      "$(" + JSON.stringify(chip) + ").getAttribute('aria-pressed') === 'true' && "
      + "['本地', 'B站'].every(label => $$('#libList .item .tag').some(x => x.textContent === label))"
    ));
    await js("$('#q').value = '本地配词'; $('#q').dispatchEvent(new Event('input', { bubbles: true }))");
    check('关键字过滤当前胶囊', await js("$$('#libList .item').length === 1 && $('#libList .item').textContent.includes('本地配词曲')"));
  }
  check('歌单选择仍以本地曲库开头，随后是红心与最近播放',
    equal(await js('plSources().slice(0, 3).map(x => x.name)'), ['本地曲库', '红心收藏', '最近播放']));
  const lists = await js('({ favorites: S.favorites, history: S.history })');
  const old = win;
  const closed = once(old, 'closed');
  old.close();
  await closed;
  const stored = JSON.parse(fs.readFileSync(path.join(profile, 'user-lists.json'), 'utf8'));
  check('关窗后 user-lists.json 保留跨源收藏与历史',
    equal(stored.favorites.map(x => x.id), lists.favorites.map(x => x.id))
    && equal(stored.history.map(x => x.id), lists.history.map(x => x.id)));
  app.emit('activate');
  await waitForWindow(old);
  check('重开窗口从磁盘恢复收藏与历史',
    equal(await js('({ favorites: S.favorites, history: S.history })'), lists));
}

async function probePlaylist(tracks, media, wav) {
  console.log('=== M3 播放列表微交互 ===');
  const ids = tracks.map(t => t.path);
  await js('plReplace(' + JSON.stringify(tracks) + ".map(plToItem), '播放列表探针'); 0");
  await js('playAt(queueIndexOf(' + JSON.stringify(ids[0]) + '))');
  const before = await js('({ src: audio.src, t: audio.currentTime, seq: loadSeq })');
  await js('plReorder(0, 2)');
  check('重排更新队列顺序，并按 ID 保留当前播放游标', equal(await js('S.q.slice(0, 3).map(x => x.id)'), [ids[1], ids[2], ids[0]])
    && await js('S.i === 2 && curTrack().path === ' + JSON.stringify(ids[0])));
  await js('plPlayNext(resolveTrack(' + JSON.stringify(ids[1]) + '))');
  check('从当前曲之前移动目标到 S.i + 1，队列无重复', equal(await js('S.q.slice(0, 3).map(x => x.id)'), [ids[2], ids[0], ids[1]])
    && await js('S.i === 1 && S.q[S.i + 1].id === ' + JSON.stringify(ids[1])));
  await expect('重排与插队均不中断当前音频', '!audio.paused && audio.src === ' + JSON.stringify(before.src)
    + ' && loadSeq === ' + before.seq + ' && audio.currentTime > ' + before.t);

  await click('#btnLib');
  await click('#libList .item[data-i="3"] [data-next]');
  check('本地曲库行按钮插队，不触发行播放', await js('S.q[S.i + 1].id === ' + JSON.stringify(ids[3]) + ' && loadSeq === ' + before.seq));
  await js('closeDrawers()');
  await click('#btnPl');
  check('面板保留三个工具及所有原有行按钮', await js(
    "['#plSelect', '#plInsert', '#plClear'].every(id => $(id)) && "
    + "$$('#plBody .pl-row').every(row => ['[data-mv=\"-1\"]', '[data-mv=\"1\"]', '[data-del]', '[data-fav]'].every(sel => $(sel, row)))"
  ));
  const drag = await js("(() => { const body = $('#plBody'); body.scrollTop = 0; renderPlRows();"
    + " const row = $('.pl-row[data-i=\"0\"] .pl-main', body);"
    + " const rect = row.getBoundingClientRect(), target = $('.pl-row[data-i=\"2\"]', body).getBoundingClientRect();"
    + " const dispatch = (node, type, y) => node.dispatchEvent(new PointerEvent(type, {"
    + " bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: rect.left + 5, clientY: y }));"
    + " dispatch(row, 'pointerdown', rect.top + rect.height / 2);"
    + " dispatch(body, 'pointermove', target.top + target.height / 2);"
    + " const marker = !!$('.pl-row[data-i=\"2\"].pl-drop-after', body);"
    + " dispatch(body, 'pointerup', target.top + target.height / 2);"
    + " return { marker, id: S.q[2].id, path: curTrack().path, seq: loadSeq }; })()");
  check('指针拖拽显示插入线，松手重排并保留播放', drag.marker && drag.id === ids[2] && drag.path === ids[0] && drag.seq === before.seq);

  const items = [
    { id: ids[0], title: tracks[0].title, artist: tracks[0].artist, album: '本地专辑', albumMid: '', duration: 42 },
    { id: 'ne:901', title: '网易云曲目', artist: '歌手', album: '云专辑', albumMid: '', duration: 44 },
    { id: multiIds[1], title: 'P2 · 分段2', artist: '探针UP', album: '探针分P', albumMid: '', duration: 42 },
    { id: 'qq:123456789abcde', title: 'QQ 曲目', artist: '歌手', album: 'QQ 专辑', albumMid: '123456789ABCDE', duration: 38 },
    { id: 'kg:' + 'A'.repeat(32), title: '酷狗曲目', artist: '', album: '酷狗专辑', albumMid: '', duration: 51 }
  ];
  const common = row => ({ id: row.id, title: row.title, artist: row.artist, duration: row.duration });
  for (const [format, ext] of [['json', '.nckik-pl.json'], ['m3u8', '.m3u8']]) {
    savePath = path.join(tmp, '跨源往返' + ext);
    const exported = await js('window.api.exportPlaylist(' + JSON.stringify(items) + ')');
    openPath = savePath;
    const imported = await js('window.api.importPlaylist()');
    const file = fs.readFileSync(savePath, 'utf8');
    check(ext + ' 经主进程对话框导出和导入往返', exported.ok && exported.count === items.length
      && exported.format === format && exported.filePath === savePath && imported.ok && imported.format === format
      && (format === 'json'
        ? JSON.parse(file).version === 1 && Number.isFinite(Date.parse(JSON.parse(file).exportedAt)) && equal(imported.items, items)
        : file.startsWith('#EXTM3U\n') && equal(imported.items.map(common), items.map(common))));
  }
  check('两个系统对话框注册了对应扩展名',
    equal(saveFilters.flatMap(f => f.extensions), ['nckik-pl.json', 'm3u8'])
    && equal(openFilters.flatMap(f => f.extensions), ['nckik-pl.json', 'm3u8', 'm3u']));

  const importedAudio = path.join(media, '相对路径曲目.wav');
  fs.writeFileSync(importedAudio, wav);
  openPath = path.join(tmp, '相对路径.m3u');
  fs.writeFileSync(openPath, '\uFEFF#EXTM3U\r\n# 注释\r\n#EXTINF:42,探针艺人 - 从相对路径导入\r\nmedia/相对路径曲目.wav\r\n');
  await click('#plImport');
  await expect('导入通过 #plAsk 提供覆盖与追加', "$('#plAsk [data-pl=\"yes\"]')?.textContent === '覆盖' && !!$('#plAsk [data-pl=\"append\"]')");
  await click('#plAsk [data-pl="append"]');
  await expect('追加解析相对路径并使新本地曲目可播', 'S.q.at(-1).id === ' + JSON.stringify(importedAudio)
    + " && S.q.at(-1).item.title === '从相对路径导入' && !!qTrack(S.q.length - 1)");
  openPath = path.join(tmp, '跨源往返.nckik-pl.json');
  await click('#plImport');
  await expect('另一份歌单可覆盖', '!!$("#plAsk [data-pl=yes]")');
  await click('#plAsk [data-pl="yes"]');
  check('确认覆盖后恢复跨源队列并保留当前音频', equal(await js('S.q.map(row => row.id)'), items.map(row => row.id))
    && await js('!audio.paused && loadSeq === ' + before.seq));
  await js('closePops()');
}

async function probeLyrics(track, media) {
  console.log('=== M4 本地在线配词 ===');
  await expect('没有旁挂歌词的本地曲目显示匹配链接',
    "$('#lyrEmpty').classList.contains('show') && !$('#btnLyrEmptyMatch').hidden && !$('#btnLyrMatch').hidden");
  await click('#btnLyrEmptyMatch');
  await expect('默认歌名艺人参与排序，选出时差更小的候选',
    "$('#popLyrMatch').classList.contains('show') && $$('#lyrMatchResults button').length === 6"
    + " && $('#lyrMatchResults button').dataset.lyrKey === 'ne:901' && $('#lyrMatchResults button').textContent.includes('+2s')");
  check('预填原曲资料并请求网易云六条', await js("$('#lyrMatchQuery').value") === track.title + ' ' + track.artist
    && equal(searches.at(-1), { q: track.title + ' ' + track.artist, limit: 6 }));
  const candidate = '#lyrMatchResults [data-lyr-key="ne:901"]';
  await click(candidate);
  await expect('候选的原词与译文立即呈现在歌词区',
    "S.lyricSrc.includes('预览') && $('#lnInner .ln-tx').textContent.includes('回环探针原词')"
    + " && $('#lnInner .tr').textContent === '配词探针译文' && !$('#lyrMatchTr').hidden");
  await click('#lyrMatchCancel');
  check('取消预览恢复无歌词状态', await js("!$('#popLyrMatch').classList.contains('show') && !S.lyrics.length && !S.lyricSrc"));

  await click('#btnLyrMatch');
  await js("$('#lyrMatchQuery').value = '手工改词'; $('#lyrMatchForm').requestSubmit()");
  await expect('手工改词重搜仍可返回候选', "$$('#lyrMatchResults button').length === 6 && !!$('#lyrMatchResults [data-lyr-key=\"ne:901\"]')");
  check('手工关键词送达主进程', searches.at(-1).q === '手工改词');
  await click(candidate);
  await expect('预览后可同时保存原词和译文', "!$('#lyrMatchSave').disabled && $('#lyrMatchSaveTr').checked");
  const sidecar = track.path.replace(/\.wav$/i, '.lrc');
  const trSidecar = track.path.replace(/\.wav$/i, '.zh.lrc');
  const atomicTargets = new Set();
  const rename = fsp.rename;
  fsp.rename = async (from, to) => {
    await rename(from, to);
    if (from.endsWith('.tmp') && path.dirname(from) === path.dirname(to)) atomicTargets.add(to);
  };
  try {
    await click('#lyrMatchSave');
    await expect('保存后歌词源刷新为同目录文件', "S.lyricSrc === " + JSON.stringify(path.basename(sidecar)));
  } finally { fsp.rename = rename; }
  check('原词和译文都由同目录临时文件重命名且无残留', atomicTargets.has(sidecar) && atomicTargets.has(trSidecar)
    && fs.readFileSync(sidecar, 'utf8') === lyrics && fs.readFileSync(trSidecar, 'utf8') === translation
    && !fs.readdirSync(media).some(name => name.endsWith('.tmp')));
  await js('playAt(S.i, { autoplay: false })');
  check('再次载入曲目自动读取两份旁挂歌词', await js("S.lyricSrc === " + JSON.stringify(path.basename(sidecar))
    + " && $('#lnInner .tr').textContent === '配词探针译文'"));
  const txt = path.join(media, '拒绝写入.txt');
  const missing = path.join(media, '不存在.wav');
  fs.writeFileSync(txt, '非音频');
  const invalid = await js('Promise.all(' + JSON.stringify([txt, missing, '相对路径.wav'])
    + ".map(audioPath => window.api.lyricSaveSidecar({ audioPath, text: '[00:00.00]拒绝写入' })))");
  check('旁挂写入拒绝非音频、缺失文件及相对路径', invalid.every(r => r.ok === false)
    && !fs.existsSync(path.join(media, '拒绝写入.lrc')) && !fs.existsSync(path.join(media, '不存在.lrc')));
}

function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(watchdog);
  const clean = () => {
    server?.close();
    server?.closeAllConnections();
    try {
      if (tmp && path.dirname(path.resolve(tmp)) === tempRoot && path.basename(tmp).startsWith(tempPrefix)) {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
      }
    } catch {}
    app.exit(code);
  };
  if (!app.isReady()) { clean(); return; }
  const forced = setTimeout(() => { code = 2; clean(); }, 5000);
  app.once('will-quit', event => {
    event.preventDefault();
    clearTimeout(forced);
    setImmediate(clean);
  });
  app.quit();
}

const watchdog = setTimeout(() => {
  console.error('专项探针执行超时');
  if (app) finish(2);
}, 90000);

async function run() {
  const { media, tracks, wav } = setupProfile();
  const listening = serveAudio(wav);
  installMocks(tracks[0]);
  app.on('browser-window-created', (_e, w) => {
    win = w;
    w.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2 && !/Autofill|DevTools|Electron Security/.test(message)) errors.push(message);
    });
    w.webContents.on('render-process-gone', (_event, details) => errors.push('渲染进程退出：' + details.reason));
  });
  const listeners = new Set(app.listeners('window-all-closed'));
  require(path.join(root, 'main.js'));
  for (const fn of app.listeners('window-all-closed')) {
    if (!listeners.has(fn)) app.removeListener('window-all-closed', fn);
  }
  await listening;
  if (app.getPath('userData') !== profile) throw new Error('播放器未使用隔离的 userData');
  await waitForWindow();
  await probeBilibili();
  await probeLists(tracks[0]);
  await probePlaylist(tracks, media, wav);
  await probeLyrics(tracks[0], media);
  check('渲染层无报错', errors.length === 0, errors.slice(0, 4).join(' | '));
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  finish(fail ? 1 : 0);
}

if (!app) {
  clearTimeout(watchdog);
  console.error('请使用 Electron 运行专项探针');
  process.exitCode = 2;
} else run().catch(e => {
  console.error(e.stack || e);
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  finish(e instanceof ProbeFailure ? 1 : 2);
});
