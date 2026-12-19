'use strict';

/* 从播放器目录运行 node_modules/.bin/electron demo/probe-v15-batch-a.js。 */
const { app, BrowserWindow, dialog, ipcMain, net, session } = require('electron');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual: equal } = require('node:util');

const tempRoot = fs.realpathSync(os.tmpdir());
const tempPrefix = 'nckik-v15-batch-a-';
const quote = JSON.stringify;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [], bilSearches = [], neSearches = [], bilResolves = [], audioGets = [], exclusive = [];
const secret = 'PROBE_ONLY_SAMPLE_CREDENTIAL';
const neTrack = (id, title) => ({ path: 'ne:' + id, netId: id, source: 'netease', title, artist: '探针艺人', album: '探针专辑', duration: 240 });
const bilTrack = (bvid, cid, title, duration = 240) => ({
  path: `bil:${bvid}:${cid}`, bilBvid: bvid, bilCid: cid, source: 'bilibili', title, artist: '探针艺人', duration
});
const gray = neTrack(12345, '跨源灰歌曲');
const trial = neTrack(12346, '试听标记曲');
const durationTrial = neTrack(12348, '时长识别曲');
const trialAlone = neTrack(12349, '只有试听曲');
const manual = bilTrack('BV1Manual001', 701, '手动换源曲');
const manualTarget = neTrack(12347, manual.title);
const grayBad = bilTrack('BV1NoAudio01', 801, gray.title);
const grayTarget = bilTrack('BV1GrayFull1', 802, gray.title + '（完整版）', 242);
const trialTarget = bilTrack('BV1Trial0001', 803, trial.title);
const durationTarget = bilTrack('BV1Trial0002', 804, durationTrial.title);
const thirdTarget = bilTrack('BV1Third0001', 805, gray.title, 246);
const previewCandidates = [811, 812, 813].map(cid => bilTrack('BV1Prev00' + cid, cid, trialAlone.title));
const blockedCids = new Set([grayBad.bilCid, 811, 812]);
const targets = [manual, grayBad, grayTarget, trialTarget, durationTarget, thirdTarget, ...previewCandidates];
const offlineCover = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'demo.png')).toString('base64');
const lyric = '[00:00.00]离线换源歌词\n[00:05.00]下一句\n';
const trackRef = ({ path: id, title, artist, album, duration, source }) => ({ id, title, artist, ...(album ? { album } : {}), duration, source });
const fallbackRef = (track, updatedAt) => {
  const { id: targetId, ...item } = trackRef(track);
  return { targetId, ...item, updatedAt };
};

let tmp, profile, watch, local, seed, oldLists, server, origin, win, openPath, openFilters, watchdog, finishing;
let checks = 0;
const js = code => win.webContents.executeJavaScript(code, true);
const click = selector => js(`document.querySelector(${quote(selector)}).click(); void 0`);
const read = name => JSON.parse(fs.readFileSync(path.join(profile, name), 'utf8'));
const write = (name, value) => fs.writeFileSync(name, quote(value), 'utf8');

class ProbeFailure extends Error {}
function check(name, condition, detail) {
  if (!condition) throw new ProbeFailure(name + (detail === undefined ? '' : ' · ' + quote(detail)));
  checks++;
  console.log('  ✓ ' + name);
}

async function until(predicate, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await sleep(65);
  }
  return false;
}

async function expect(name, code, timeout) {
  const passed = await until(() => js(code), timeout);
  let state;
  if (!passed) {
    state = await js(`({ id: curTrack()?.path, target: S.activeFallback?.targetId, src: audio.src,
      paused: audio.paused, error: audio.error?.code, t: audio.currentTime, toast: $('#toast').textContent })`).catch(() => ({}));
  }
  check(name, passed, state);
}

function wave(seconds) {
  const rate = 8000, data = Buffer.alloc(seconds * rate * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(data.length + 36, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function setupProfile() {
  process.env.NCKIK_SKIP_MIGRATION = '1';
  for (const key of ['SHOT', 'SHOT_T', 'SHOT_OPEN', 'SHOT_DPR']) delete process.env[key];
  for (const flag of ['no-proxy-server', 'disable-background-networking', 'disable-http-cache']) app.commandLine.appendSwitch(flag);
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  tmp = fs.mkdtempSync(path.join(tempRoot, tempPrefix));
  profile = path.join(tmp, 'user-data');
  const chromium = path.join(tmp, 'chromium');
  watch = path.join(tmp, '监控目录');
  for (const dir of [profile, chromium, watch]) fs.mkdirSync(dir);
  app.setPath('userData', profile);
  app.setPath('sessionData', chromium);
  local = { path: path.join(watch, '本地探针曲.wav'), title: '本地探针曲', artist: '本机艺人', album: '本机专辑', duration: 240, source: 'local' };
  seed = { ...local, path: path.join(watch, '覆盖前种子.wav'), title: '覆盖前种子曲' };
  const wav = wave(240);
  for (const track of [local, seed]) fs.writeFileSync(track.path, wav);
  oldLists = { version: 1, updatedAt: 13,
    favorites: [{ ...trackRef(local), addedAt: 11 }], history: [{ ...trackRef(seed), playedAt: 12 }] };
  write(path.join(profile, 'library.json'), [local, seed]);
  write(path.join(profile, 'user-lists.json'), oldLists);
  write(path.join(profile, 'settings.json'), {
    theme: 'dark', volume: 0, muted: true, globalKeys: false, autoCheckUpdate: false, autoSyncDirs: false,
    closeAction: 'exit', playMode: 'seq', playlist: [trackRef(seed)], watchDirs: [watch],
    sinkId: 'probe-shared-device', exclusiveDeviceId: 'probe-wasapi-device', dlyrBounds: { x: 20, y: 30, width: 600, height: 80 },
    playPos: { id: seed.path, t: 1, at: 10 },
    upstream: { kugouCookie: secret, qqappCookie: secret }, accessToken: secret
  });
  return wav;
}

function sendWave(req, res, wav) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
  if (start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + wav.length }).end(); return; }
  const headers = { 'Content-Type': 'audio/wav', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${wav.length}`;
  res.writeHead(range ? 206 : 200, headers).end(wav.subarray(start, end + 1));
}

async function serveAudio(wav) {
  const preview = wave(30);
  const previews = new Set([trial.netId, durationTrial.netId, trialAlone.netId]);
  server = http.createServer((req, res) => {
    const url = new URL(req.url, origin);
    if (url.pathname === '/api/song/enhance/player/url/v1') {
      const id = Number(url.searchParams.get('ids')?.match(/\d+/)?.[0]);
      const level = url.searchParams.get('level');
      const item = id === gray.netId ? { code: 404, url: null } : {
        code: 200, url: `${origin}/ne/${id}/${level}.wav`, level, br: level === 'standard' ? 128000 : 320000,
        type: 'wav', time: previews.has(id) ? 30000 : 240000,
        ...(id === trial.netId ? { freeTrialInfo: { start: 0, end: 30 } } : {})
      };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(quote({ code: 200, data: [item] }));
      return;
    }
    const match = /^\/(ne|bil)\/(\d+)(?:\/[^/]+)?\.wav$/.exec(url.pathname);
    if (!match) { res.writeHead(404).end(); return; }
    audioGets.push(url.pathname);
    sendWave(req, res, match[1] === 'ne' && previews.has(Number(match[2])) ? preview : wav);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  process.env.NE_BASE = origin;
}

function installMocks() {
  const ne = require('../netease');
  const bil = require('../bilibili');
  ne.home = async () => ({ loggedIn: false });
  ne.songDetail = async () => [];
  ne.lyric = async id => [gray.netId, manualTarget.netId].includes(id) ? { text: lyric, source: '网易云探针' } : { text: '' };
  ne.searchSongs = async (q, limit) => {
    neSearches.push({ q, limit });
    if (q.includes('局部失败')) throw new Error('模拟网易云搜索失败');
    if (q.includes('手动') || q.includes('自定关键词')) {
      return [
        { ...manualTarget, title: '手 动换源曲（专辑版）', coverUrl: offlineCover },
        { ...manualTarget, title: '低分重复条目', duration: 305 },
        { ...neTrack(12357, manual.title), duration: 248 },
        { ...neTrack(12358, manual.title), fee: 1 },
        { ...neTrack(12359, manual.title), duration: 300 },
        ...Array.from({ length: 5 }, (_, i) => neTrack(12360 + i, '无关曲目 ' + i))
      ];
    }
    return [gray];
  };
  bil.searchVideos = async (q, { page }) => {
    bilSearches.push({ q, page });
    const chosen = q.includes(trial.title) ? [trialTarget] : q.includes(durationTrial.title) ? [durationTarget]
      : q.includes(trialAlone.title) ? previewCandidates : [grayBad, grayTarget, thirdTarget];
    const items = chosen.map(track => ({ ...track, path: `bil:${track.bilBvid}:0`, bilCid: 0,
      ...(track === grayTarget ? { coverUrl: origin + '/cover.png?signature=' + secret } : {}) }));
    items.push(bilTrack('BV1TooShort1', 901, q, 15), bilTrack('BV1TooLong01', 902, q, 900));
    return { items };
  };
  bil.viewInfo = async bvid => {
    const track = targets.find(item => item.bilBvid === bvid);
    return { pages: track ? [{ cid: track.bilCid, duration: track.duration }] : [] };
  };
  bil.playUrl = async (_bvid, cid) => {
    bilResolves.push(cid);
    if (blockedCids.has(cid)) throw new bil.BilError('模拟无音轨', 'BIL_NO_AUDIO');
    return { urls: [`${origin}/bil/${cid}.wav`], br: 128000, trackId: 30280, duration: 240 };
  };
  bil.coverData = async () => offlineCover;

  const fetchLocal = globalThis.fetch.bind(globalThis);
  globalThis.fetch = net.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input.href);
    if (url.origin !== origin) return Promise.reject(new Error('离线探针拦截外网请求'));
    return fetchLocal(input, init);
  };
  app.once('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (req, cb) => {
      cb({ cancel: new URL(req.url).origin !== origin });
    });
  });
  dialog.showOpenDialog = async (_win, opts) => {
    openFilters = opts.filters;
    return { canceled: !openPath, filePaths: openPath ? [openPath] : [] };
  };
}

function mockExclusive() {
  const handlers = {
    'excl:status': () => ({ ok: true, available: true }), 'excl:devices': () => ({ ok: true, devices: [] }),
    'excl:stream-url': (_event, arg) => {
      exclusive.push(arg.key);
      return { ok: true, url: origin + '/bil/' + grayTarget.bilCid + '.wav' };
    },
    'excl:load': (_event, arg) => {
      exclusive.push(arg.path);
      return { ok: true, duration: 240, pos: arg.seekTo, hwRate: 48000, hwBits: 16 };
    },
    'excl:stop': () => ({ ok: true }), 'excl:clear-next': () => ({ ok: true })
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }
}

async function submit(form, input, value) {
  await js(`$(${quote(input)}).value = ${quote(value)}; $(${quote(form)}).requestSubmit(); void 0`);
}

async function librarySearch(value, enter = false) {
  await js(`$('#q').value = ${quote(value)}; $('#q').dispatchEvent(${enter
    ? "new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })"
    : "new Event('input', { bubbles: true })"}); void 0`);
}

async function createPlaylist(name) {
  await click('#btnNewPl');
  await submit('#plCreateForm', '#plCreateName', name);
  await expect('曲库已创建「' + name + '」', `$('#libList .lib-pl-name')?.textContent === ${quote(name)}`);
  return js('S.activePlaylistId');
}

async function addWithPicker(selector, id) {
  await click(selector + ' [data-addpl]');
  await expect('曲目打开加入歌单弹层', "$('#popPlPicker').classList.contains('show')");
  await click(`#plPickerList [data-pl-pick="${id}"]`);
  await expect('弹层勾选状态已同步', `$('#plPickerList [data-pl-pick="${id}"]').checked`);
}

async function probeLists() {
  console.log('=== S1 自建跨源歌单 ===');
  const initial = read('user-lists.json');
  check('启动将旧版快照无损升级并落盘', initial.version === 2 && initial.updatedAt === oldLists.updatedAt
    && equal(initial.favorites, oldLists.favorites) && equal(initial.history, oldLists.history)
    && equal(initial.playlists, []) && equal(initial.sourceFallbacks, {}));
  await click('#btnLib');
  await expect('红心与历史在曲库正确恢复', `$('#dLib').classList.contains('show') && S.favSet.has(${quote(local.path)}) && S.history[0]?.id === ${quote(seed.path)}`);
  const id = await createPlaylist('跨源测试歌单');
  await click('#btnRenamePl');
  await submit('#plRenameForm', '#plRenameName', '已重命名歌单');
  await expect('重命名更新页签与标题', "$('#libList .lib-pl-name')?.textContent === '已重命名歌单' && $('#libCustomList button').title === '已重命名歌单'");
  await click('#segSrc [data-s="local"]');
  await addWithPicker('#libList .item[data-i="0"]', id);
  await click('#segSrc [data-s="net"]');
  await librarySearch(gray.title, true);
  const neRow = `#libList .item[data-ne="${gray.netId}"]`;
  await expect('网易云搜索得到离线在线条目', `!!$(${quote(neRow)})`);
  await addWithPicker(neRow, id);
  await click(`#libCustomList [data-pl-id="${id}"]`);
  await expect('同一自建歌单展示本地与网易云条目', `$$('#libList [data-user-id]').map(row => row.dataset.userId).join('|') === ${quote([local.path, gray.path].join('|'))}`);
  await librarySearch(gray.title);
  await expect('在歌单内搜索只保留匹配曲目', `$$('#libList [data-user-id]').length === 1 && $('#libList [data-user-id]').dataset.userId === ${quote(gray.path)}`);
  await librarySearch('');
  check('重命名与两种音源的条目已落盘', await until(() => {
    const list = read('user-lists.json').playlists.find(row => row.id === id);
    return list?.name === '已重命名歌单' && equal(list.tracks.map(track => track.id), [local.path, gray.path]);
  }));

  await click('#dLib [data-close]');
  await click('#btnPl');
  await click('#plSelect');
  const choices = await js(`$$('#plBody [data-src] .pl-t').map(node => node.textContent)`);
  const custom = choices.indexOf('已重命名歌单');
  check('选择歌单的索引 0 是本地曲库，自建歌单也已列出', choices[0] === '本地曲库' && custom > 0, choices);
  await click(`#plBody [data-src="${custom}"]`);
  await expect('覆盖之前保留原队列并显示确认', `S.q[0]?.id === ${quote(seed.path)} && $('#plAsk [data-pl="yes"]')?.textContent === '覆盖'`);
  await click('#plAsk [data-pl="yes"]');
  await expect('确认覆盖后播放列表按顺序载入跨源条目', `S.q.map(row => row.id).join('|') === ${quote([local.path, gray.path].join('|'))}`);
  await js('closePops(); void 0');
  await click('#btnLib');
  await click(`#libCustomList [data-pl-id="${id}"]`);
  await click(`#libList [data-pl-remove="${gray.path}"]`);
  await expect('移出在线曲目后歌单只剩本地曲目', `$$('#libList [data-user-id]').length === 1 && $('#libList [data-user-id]').dataset.userId === ${quote(local.path)}`);
  check('移出结果已落盘', await until(() => read('user-lists.json').playlists[0]?.tracks.length === 1));
  await click('#btnDeletePl');
  await expect('删除前显示内嵌确认', "!$('#plDeleteBox').hidden");
  await click('#btnConfirmDeletePl');
  await expect('删除后界面恢复本地曲库', "S.srcMode === 'local' && !$('#libCustomList button')");
  check('删除后磁盘已清理歌单', await until(() => read('user-lists.json').playlists.length === 0));
  await click('#dLib [data-close]');
}

async function play(track) {
  await js(`(() => { const qi = plInsertAfterCurrent(${quote(track)}); void playAt(qi); })()`);
}

async function playing(track, target, duration = 240) {
  const src = target.path.startsWith('ne:') ? `neaudio://s/${target.netId}` : `bilaudio://s/${target.bilBvid}:${target.bilCid}`;
  await expect(`「${track.title}」从 ${src} 起播`, `curTrack()?.path === ${quote(track.path)} && audio.src.split('?')[0] === ${quote(src)}
    && !audio.paused && audio.currentTime > 0 && Math.abs(audio.duration - ${duration}) < 0.5`);
}

const navButtons = ['secTheme', 'secAcc', 'secPlay', 'secCache', 'secAbout'];
const stageButtons = [
  ['btnLyrEmptyMatch', 'btnLyrMinus', 'btnLyrReset', 'btnLyrPlus', 'btnLyrMatch'],
  ['btnPl', 'btnMode', 'btnPrev', 'btnPlay', 'btnNext', 'btnVol', 'btnFmt', 'btnDev'],
  ['btnLib', 'btnIdn', 'btnSet', 'btnMini', 'wFs', 'wMin', 'wMax', 'wClose']
];

async function checkStage() {
  const ids = await js(`['.stage', '.ctrl', '.bar'].map(sel => $$(sel + ' button, ' + sel + ' [role="button"], ' + sel + ' .chip, ' + sel + ' .sleep-chip').map(el => el.id))`);
  check('主播放舞台、控制区与标题栏沿用原有按钮及芯片', equal(ids, stageButtons), ids);
  check('设置导航仍然只有既有五项', equal(await js("$$('#setNav button').map(el => el.dataset.sec)"), navButtons));
}

async function probeFallbacks() {
  console.log('=== S2 自动与手动跨源换源 ===');
  await checkStage();
  await click('#btnSet');
  await click('#setNav [data-sec="secPlay"]');
  await expect('播放分组显示关闭态自动匹配开关', "$('#dSet').classList.contains('show') && $('#swAutoFallback').getAttribute('aria-checked') === 'false'");
  for (const enabled of [true, false, true]) {
    await click('#swAutoFallback');
    check(`自动换源开关 ${enabled ? '开启' : '关闭'}并落盘`, await until(() => read('settings.json').autoSourceFallback === enabled)
      && await js(`$('#swAutoFallback').getAttribute('aria-checked') === '${enabled}'`));
  }
  await click('#dSet [data-close]');

  const formatBox = `(() => { const pop = $('#popFmt'), sec = $('#fmtFallbackSec');
    const before = pop.scrollHeight, hidden = sec.hidden && getComputedStyle(sec).display === 'none';
    sec.remove(); const after = pop.scrollHeight; pop.append(sec);
    return hidden && before === after && pop.getBoundingClientRect().top >= 0 && pop.getBoundingClientRect().bottom <= innerHeight; })()`;
  win.setSize(860, 560);
  await click('#btnFmt');
  await expect('本地音质弹层的换源区不占高度，面板位于窗口内', formatBox);
  await js('closePops(); stopPlayback(); void 0');
  await click('#btnFmt');
  await expect('无曲目时换源区不占高度，档位仍显示', `${formatBox} && $$('#qualList .qopt').length === 5 && !$('#fmtList').children.length`);
  await js('closePops(); void 0');
  win.setSize(1100, 700);

  const noQuery = await js("window.api.findFallback({ artist: '未知艺人' })");
  check('缺少有效搜索词时直接返回空候选', equal(noQuery, { ok: true, items: [] }));
  const ranked = await js(`window.api.findFallback({ ...${quote(trackRef(manual))}, query: '  自定关键词  ', excludeSources: ['bilibili'] })`);
  check('候选截取前八条并按曲名、艺人、时差和会员状态排序', ranked.ok && ranked.items.length === 8
    && equal(ranked.items.slice(0, 4).map(row => row.targetId), [manualTarget.path, 'ne:12357', 'ne:12358', 'ne:12359'])
    && ranked.items[2].vip === true && !quote(ranked).includes('data:image')
    && equal(neSearches.at(-1), { q: '自定关键词', limit: 6 }), ranked.items?.map(row => [row.targetId, row.score]));
  const partial = await js(`window.api.findFallback({ ...${quote(trackRef(gray))}, id: 'local:测试', source: 'local', query: '局部失败' })`);
  check('单个音源失败仍返回其他音源，并剔除超短和超长视频', partial.ok && partial.items.length === 3
    && partial.items.every(row => row.source === 'bilibili' && row.duration > 15 && row.duration < 900));

  const queryStart = bilSearches.length;
  const grayInfo = await js(`window.api.neUrl(${gray.netId}, 'exhigh')`);
  check('灰歌 IPC 保留 NE_UNAVAILABLE 原因', !grayInfo.ok && grayInfo.error?.code === 'NE_UNAVAILABLE');
  await play(gray);
  await playing(gray, grayTarget);
  await expect('灰歌在实际取流后提示自动换源，使用候选封面与原曲歌词', `S.activeFallback?.targetId === ${quote(grayTarget.path)}
    && $('#toast').textContent.includes('已自动换源至 B站') && $('#coverImg').src.startsWith('data:image') && S.lyrics[0]?.text === '离线换源歌词'`);
  check('灰歌排除原音源，首个候选不可播时验证第二个且停止搜索', bilSearches.length === queryStart + 1
    && equal(bilSearches.at(-1), { q: `${gray.title} ${gray.artist}`, page: 1 })
    && bilResolves.filter(cid => cid === grayBad.bilCid).length === 1 && !bilResolves.includes(thirdTarget.bilCid)
    && audioGets.includes(`/bil/${grayTarget.bilCid}.wav`));
  await expect('灰歌队列、曲名与艺人沿用原曲', `S.q[S.i].id === ${quote(gray.path)} && curTrack().title === ${quote(gray.title)} && curTrack().artist === ${quote(gray.artist)}`);
  await js(`(() => {
    toggleFavorite(curTrack()); setLyricOffset(0.5); setHistoryPosition(false, 0); samplePlaybackHistory(false, 16, 240);
  })()`);
  check('换源、红心、历史均按原曲键落盘', await until(() => {
    const lists = read('user-lists.json');
    return lists.sourceFallbacks[gray.path]?.targetId === grayTarget.path && lists.favorites.some(row => row.id === gray.path)
      && lists.history.some(row => row.id === gray.path) && !lists.favorites.some(row => row.id === grayTarget.path);
  }));
  check('歌词偏移仍按原曲键保存', await js(`S.settings.lyricOffsets[${quote(gray.path)}] === 0.5 && S.settings.lyricOffsets[${quote(grayTarget.path)}] === undefined`));

  await js('pbSeek(10); void 0');
  await click('#btnSet');
  await click('#swUsbExcl');
  await expect('独占后端使用换源流并保持播放头', `S.excl.active && S.activeFallback?.targetId === ${quote(grayTarget.path)} && pbTime() >= 9 && pbTime() < 13`);
  check('独占代理收到目标 CID 和目标流地址', equal(exclusive.slice(0, 2), [grayTarget.path, `${origin}/bil/${grayTarget.bilCid}.wav`]));
  await click('#swUsbExcl');
  await expect('切回系统混音后保持换源流与播放头', `!S.excl.active && audio.src.split('?')[0].endsWith(${quote(`${grayTarget.bilBvid}:${grayTarget.bilCid}`)}) && pbTime() >= 9 && pbTime() < 16`);
  await click('#dSet [data-close]');

  for (const [source, target, freeTrial] of [[trial, trialTarget, true], [durationTrial, durationTarget, false]]) {
    const info = await js(`window.api.neUrl(${source.netId}, 'exhigh')`);
    check('网易云真实 IPC 透传试听标记与时长', info.ok && info.freeTrial === freeTrial && info.durationMs === 30000);
    await play(source);
    await playing(source, target);
    check('试听曲目的完整源已记住并落盘', await until(() => read('user-lists.json').sourceFallbacks[source.path]?.targetId === target.path));
  }
  const count = bilSearches.length;
  await js(`playAt(queueIndexOf(${quote(trial.path)}))`);
  await playing(trial, trialTarget);
  check('重播直接命中保存映射并清理上一首运行态', bilSearches.length === count
    && await js(`S.activeFallback?.origId === ${quote(trial.path)} && S.activeFallback.auto === false`));

  await play(trialAlone);
  await playing(trialAlone, trialAlone, 30);
  check('自动匹配最多验证两个候选，后续候选留给手动选择', equal(bilResolves.filter(cid => cid >= 811), [811, 812])
    && !read('user-lists.json').sourceFallbacks[trialAlone.path]);
  await click('#btnFmt');
  await expect('无完整候选时保留试听并显示原因', "$('#fmtFallbackState').textContent.includes('30 秒试听') && $('#toast').textContent.includes('未找到更佳完整源')");
  await js('closePops(); void 0');

  await play(manual);
  await playing(manual, manual);
  await click('#btnFmt');
  await expect('在线曲目显示手动入口，初始状态为原源', "$('#popFmt').classList.contains('show') && !$('#fmtFallbackSec').hidden && $('#fmtFallbackBox').hidden && $('#fmtFallbackState').textContent === '当前使用原源'");
  await click('#btnFmtFallback');
  const candidate = `#fmtFallbackList [data-target-id="${manualTarget.path}"]`;
  await expect('手动入口预填歌名和艺人并自动搜索', `$('#inpFmtFallbackQ').value === ${quote(`${manual.title} ${manual.artist}`)} && !!$(${quote(candidate)})`);
  const manualQueries = neSearches.length;
  await js("$('#inpFmtFallbackQ').value = '  自定关键词  '; void 0");
  await click('#btnFmtFallbackSearch');
  await expect('重搜更新候选分数与来源标签', `$(${quote(candidate)})?.textContent.includes('网易云') && $(${quote(candidate)})?.textContent.includes('80 分')`);
  check('重搜使用修剪后的关键词', neSearches.length === manualQueries + 1 && neSearches.at(-1).q === '自定关键词');
  await click(candidate);
  await playing(manual, manualTarget);
  await expect('手动换源收起候选区并显示切换状态和备用歌词', "$('#fmtFallbackBox').hidden && !$('#btnFmtFallbackClear').hidden && $('#fmtFallbackState').textContent.includes('已换源 → 网易云') && S.lyrics[0]?.text === '离线换源歌词'");
  check('手动映射持久化', await until(() => read('user-lists.json').sourceFallbacks[manual.path]?.targetId === manualTarget.path));
  await js('audio.pause(); pbSeek(11); void 0');
  await click('#qualList [data-q="standard"]');
  check('音质档位请求作用在目标流', await until(() => audioGets.includes(`/ne/${manualTarget.netId}/standard.wav`)),
    { audioGets: audioGets.slice(-10), state: await js('({ q: curQuality(), src: audio.src, cur: curTrack()?.path, pb: playbackTrackOf(curTrack())?.path, paused: audio.paused, ns: audio.networkState, rs: audio.readyState, dur: audio.duration, ct: audio.currentTime, err: audio.error?.code, toast: $("#toast").textContent })') });
  await expect('换档沿用已换源曲目、暂停状态与进度', `audio.src === 'neaudio://s/${manualTarget.netId}?q=standard' && audio.paused && Math.abs(pbTime() - 11) < 1 && playbackTrackOf(curTrack()).bitrate === 128000`);
  await click('#btnFmtFallbackClear');
  await playing(manual, manual);
  await expect('还原原源刷新面板并清理运行态', "$('#btnFmtFallbackClear').hidden && $('#fmtFallbackState').textContent === '当前使用原源' && S.activeFallback === null");
  check('还原原源删除映射且不重新搜索', await until(() => !read('user-lists.json').sourceFallbacks[manual.path])
    && neSearches.length === manualQueries + 1 && bilSearches.length === count + 1);
  await checkStage();
  await js('closePops(); stopPlayback(); void 0');
}

const backupKeys = ['theme', 'glassStyle', 'customTheme', 'volume', 'shuffle', 'repeat', 'muted', 'lat', 'lon', 'city', 'globalKeys',
  'quality', 'lyricTrans', 'lyricOffsets', 'bilAutoLyric', 'bilLyricBindings', 'lyricBindings', 'closeAction', 'taskbarProgress', 'lowMotion', 'dlyrLocked',
  'dlyrStyle', 'keyMap', 'usbExclusive', 'gapless', 'replayGain', 'rgPreamp', 'rgBypassBitPerfect', 'peq',
  'autoSyncDirs', 'autoSourceFallback', 'unplayableAction'];

function verifyPortable(data) {
  const forbidden = /^(watchDirs|sinkId|exclusiveDeviceId|dlyrBounds|playPos|upstream)$|cookie|token|password|authorization|sessdata|musickey/i;
  function safe(value) {
    if (typeof value === 'string') return !/data:image|^(?:[a-z]:[\\/]|\\\\|file:)/i.test(value)
      && !value.toLowerCase().includes(tmp.toLowerCase()) && !value.includes(secret);
    return value === null || typeof value !== 'object' || Object.entries(value).every(([key, v]) => !forbidden.test(key) && safe(key) && safe(v));
  }
  const pkgVer = String(require('../package.json').version || '1.5.0');
  check('备份顶层结构、版本和安全设置白名单准确', data.schema === 'nckik-backup' && data.version === 1 && data.appVersion === pkgVer
    && equal(Object.keys(data.settings).sort(), backupKeys.slice().sort()) && data.settings.autoSourceFallback === true
    && data.settings.unplayableAction === 'fallback');
  check('备份无本机路径、设备字段、封面 base64 或凭据', safe(data));
  check('歌词偏移仅保留在线前缀键', equal(data.settings.lyricOffsets, { [gray.path]: 0.5, [trial.path]: -1 }));
  const lists = data.userLists;
  check('红心、历史、自建歌单和换源实际写入备份，本地条目使用便携键', lists.version === 2
    && lists.favorites.some(row => /^local:[a-f0-9]{64}$/.test(row.id)) && lists.favorites.some(row => row.id === gray.path)
    && lists.history.some(row => /^local:[a-f0-9]{64}$/.test(row.id)) && lists.history.some(row => row.id === gray.path)
    && lists.playlists.some(row => row.tracks.some(t => /^local:[a-f0-9]{64}$/.test(t.id)))
    && lists.sourceFallbacks[gray.path]?.targetId === grayTarget.path && lists.sourceFallbacks[trial.path]?.targetId === trialTarget.path
    && lists.sourceFallbacks[gray.path].coverUrl === origin + '/cover.png');
}

async function previewBackup(file, summary) {
  openPath = file;
  await click('#btnBackupImport');
  await expect('设置抽屉显示备份预览和两种导入方式', `!$('#backupImportBox').hidden && $('#backupSummary').textContent.includes(${quote(summary)})
    && !$('#btnBackupMerge').disabled && !$('#btnBackupOverwrite').disabled`);
}

async function probeBackup() {
  console.log('=== S3 脱敏备份、合并与覆盖 ===');
  await click('#btnLib');
  const playlistId = await createPlaylist('备份跨源歌单');
  await click('#segSrc [data-s="local"]');
  await addWithPicker('#libList .item[data-i="0"]', playlistId);
  await click('#libQuick [data-qsrc="fav"]');
  await addWithPicker(`#libList [data-user-id="${gray.path}"]`, playlistId);
  await click('#dLib [data-close]');
  await js(`(async () => {
    Object.assign(S.settings.lyricOffsets, ${quote({ [local.path]: 2, [trial.path]: -1, 'other:value': 3 })});
    S.settings.playPos = { id: ${quote(local.path)}, t: 12, at: Date.now() };
    saveSettings(); await flushBackupChanges();
  })()`);
  const sourceSettings = read('settings.json');
  check('导出前本机路径、设备和模拟凭据均存在于设置', equal(sourceSettings.watchDirs, [watch])
    && sourceSettings.playPos?.id === local.path && !!sourceSettings.sinkId && !!sourceSettings.exclusiveDeviceId
    && !!sourceSettings.dlyrBounds && sourceSettings.upstream.kugouCookie === secret);

  const exportPath = path.join(tmp, '脱敏导出.nckik-backup.json');
  const exported = await js(`window.api.exportBackup(${quote({ filePath: exportPath })})`);
  check('导出 IPC 生成指定文件', exported.ok && exported.filePath === exportPath);
  const data = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
  verifyPortable(data);

  const sourceFiles = ['settings.json', 'user-lists.json'];
  const originals = sourceFiles.map(file => fs.readFileSync(path.join(profile, file), 'utf8'));
  const badJSON = path.join(tmp, '非法.nckik-backup.json');
  const badSchema = path.join(tmp, '错误格式.nckik-backup.json');
  fs.writeFileSync(badJSON, '{非法数据', 'utf8');
  write(badSchema, { ...data, schema: 'wrong-schema' });
  for (const filePath of [badJSON, badSchema]) {
    const results = await js(`Promise.all([
      window.api.inspectBackup(${quote({ filePath })}), window.api.importBackup(${quote({ filePath, mode: 'overwrite' })})
    ])`);
    check(`${path.basename(filePath)} 的预览和导入均拒绝且未改动配置快照`, results.every(result => !result.ok && result.error)
      && equal(originals, sourceFiles.map(file => fs.readFileSync(path.join(profile, file), 'utf8'))));
  }

  const incoming = neTrack(12370, '导入在线曲目');
  const mergedPath = path.join(tmp, '合并.nckik-backup.json');
  const overwritePath = path.join(tmp, '覆盖.nckik-backup.json');
  const now = Date.now() + 1000;
  const merge = structuredClone(data);
  const incomingFav = { ...trackRef(incoming), addedAt: now };
  const incomingHistory = { ...trackRef(incoming), playedAt: now };
  merge.settings = { autoSourceFallback: false, volume: 0.34, watchDirs: [path.join(tmp, '异机路径')] };
  merge.userLists.favorites.push(incomingFav);
  merge.userLists.history.push(incomingHistory);
  merge.userLists.playlists[0].tracks.push(incomingFav);
  merge.userLists.sourceFallbacks[gray.path] = fallbackRef(thirdTarget, now);
  merge.userLists.sourceFallbacks[incoming.path] = fallbackRef(durationTarget, now);
  write(mergedPath, merge);

  await click('#btnSet');
  await expect('数据备份操作位于设置抽屉内', "!!$('#dSet #secBackup') && $('#dSet').classList.contains('show')");
  await previewBackup(mergedPath, '红心 3 首');
  check('文件选择器支持备份扩展名', openFilters.some(filter => filter.extensions.includes('nckik-backup.json')));
  await click('#btnBackupMerge');
  await expect('界面合并导入后立即刷新设置和红心', `$('#backupStatus').textContent.includes('备份已合并') && $('#backupImportBox').hidden
    && $('#swAutoFallback').getAttribute('aria-checked') === 'false' && S.favSet.has(${quote(incoming.path)}) && $('#volRange').value === '34'`);
  const merged = read('user-lists.json');
  const mergedSettings = read('settings.json');
  check('合并保留本机设置并按 ID 去重红心、历史和同一歌单的曲目', equal(mergedSettings.watchDirs, [watch])
    && mergedSettings.autoSourceFallback === false && mergedSettings.volume === 0.34
    && equal(merged.favorites.map(row => row.id).sort(), [local.path, gray.path, incoming.path].sort())
    && equal(merged.history.map(row => row.id).sort(), [seed.path, gray.path, incoming.path].sort())
    && merged.playlists.length === 1 && merged.playlists[0].id === playlistId
    && equal(merged.playlists[0].tracks.map(row => row.id), [local.path, gray.path, incoming.path]));
  check('合并去重换源映射，同键取更新记录', Object.keys(merged.sourceFallbacks).length === Object.keys(data.userLists.sourceFallbacks).length + 1
    && merged.sourceFallbacks[gray.path].targetId === thirdTarget.path && merged.sourceFallbacks[incoming.path].targetId === durationTarget.path
    && merged.sourceFallbacks[trial.path].targetId === trialTarget.path);

  const replacement = {
    version: 2, updatedAt: now, favorites: [incomingFav], history: [incomingHistory],
    playlists: [{ id: 'pl_overwrite', name: '覆盖后的歌单', createdAt: now, updatedAt: now, tracks: [incomingFav] }],
    sourceFallbacks: { [incoming.path]: fallbackRef(thirdTarget, now) }
  };
  const replacementSettings = { ...data.settings, autoSourceFallback: true, theme: 'light', volume: 0.67, quality: 'higher', lyricOffsets: {} };
  write(overwritePath, { ...data, settings: { ...replacementSettings, watchDirs: [] }, userLists: replacement });
  await previewBackup(overwritePath, '红心 1 首');
  await click('#btnBackupOverwrite');
  await expect('覆盖导入刷新换源开关、音量、外观和用户列表', `$('#backupStatus').textContent.includes('备份已覆盖导入')
    && $('#swAutoFallback').getAttribute('aria-checked') === 'true' && $('#volRange').value === '67' && document.body.dataset.theme === 'light'
    && S.favorites.length === 1 && S.history.length === 1 && S.playlists[0]?.id === 'pl_overwrite'
    && S.sourceFallbacks[${quote(incoming.path)}]?.targetId === ${quote(thirdTarget.path)}`);
  const finalSettings = read('settings.json');
  const { unplayableAction: _, ...expectedReplacement } = replacementSettings;
  check('覆盖精确替换安全设置及用户列表，并保留原监控目录', equal(finalSettings.watchDirs, [watch])
    && finalSettings.unplayableAction === undefined
    && equal(Object.fromEntries(backupKeys.filter(key => key !== 'unplayableAction').map(key => [key, finalSettings[key]])),
      { ...expectedReplacement, customTheme: { ...expectedReplacement.customTheme, bgImage: '', fontFile: '' } })
    && equal(read('user-lists.json'), replacement));
}

function finish(code) {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  const clean = () => {
    server?.close();
    server?.closeAllConnections();
    app.releaseSingleInstanceLock();
    try {
      if (tmp) {
        const resolved = fs.realpathSync(tmp);
        if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith(tempPrefix)) throw new Error('临时目录路径校验失败');
        try {
          fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
        } catch (rmErr) {
          const isWinCacheLock = process.platform === 'win32'
            && (rmErr?.code === 'EPERM' || rmErr?.code === 'EBUSY')
            && /chromium|Cache/i.test(String(rmErr.path || rmErr.message || ''));
          if (!isWinCacheLock) throw rmErr;
        }
      }
    } catch (error) {
      console.error('临时目录清理失败：' + error.message);
      code = 2;
    }
    console.log(`通过 ${checks} 项，退出码 ${code}`);
    app.exit(code);
  };
  if (!app.isReady()) { clean(); return; }
  const forced = setTimeout(() => {
    code = 2;
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
    clean();
  }, 6000);
  app.once('will-quit', event => {
    event.preventDefault();
    clearTimeout(forced);
    setImmediate(clean);
  });
  app.quit();
}

async function run() {
  watchdog = setTimeout(() => { console.error('专项探针超时'); finish(2); }, 100_000);
  await serveAudio(setupProfile());
  installMocks();
  app.on('browser-window-created', (_event, w) => {
    win = w;
    w.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2 && !/Autofill|DevTools|Electron Security/.test(msg)) errors.push(msg);
    });
    w.webContents.on('render-process-gone', (_e, details) => errors.push('渲染进程退出：' + details.reason));
  });
  require('../main');
  mockExclusive();
  const ready = await until(() => win && !win.webContents.isLoading() && win.webContents.getURL()
    && js(`typeof S !== 'undefined' && curTrack()?.path === ${quote(seed.path)} && !!$('#btnPl').onclick`), 12_000);
  check('播放器使用独立目录并完成启动', ready && app.getPath('userData') === profile);
  win.showInactive();
  await js(`(() => { const style = document.createElement('style'); style.textContent = '*{transition:none!important;animation:none!important}'; document.head.append(style); })()`);
  await probeLists();
  await probeFallbacks();
  await probeBackup();
  check('渲染进程无错误', !errors.length, errors.slice(0, 5));
  finish(0);
}

if (!app) {
  console.error('请使用 Electron 运行专项探针');
  process.exitCode = 2;
} else run().catch(error => {
  console.error(error.stack || error);
  finish(error instanceof ProbeFailure ? 1 : 2);
});
