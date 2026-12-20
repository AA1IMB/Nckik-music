'use strict';

/* 在 player 目录运行 node node_modules/electron/cli.js --no-sandbox demo/probe-v17.js。 */
const { app, BrowserWindow, dialog, ipcMain, net, session } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const jsQR = require('jsqr');
const pkg = require('../package.json');

const version = pkg.version;
const loopback = '127.0.0.1';
const prefix = 'nckik-v17-';
const stageButtons = [
  'btnLib', 'btnIdn', 'btnSet', 'btnMini', 'wFs', 'wMin', 'wMax', 'wClose',
  'btnLyrEmptyMatch', 'btnLyrMinus', 'btnLyrReset', 'btnLyrPlus', 'btnLyrMatch',
  'btnPl', 'btnMode', 'btnPrev', 'btnPlay', 'btnNext', 'btnVol', 'btnFmt', 'btnDev'
];
const settingsSections = [
  ['secTheme', '外观'], ['secAcc', '账号'], ['secPlay', '播放'],
  ['secCache', '存储'], ['secAbout', '更新']
];
const moduleExports = {
  state: ['pbTime', 'pbDuration', 'pbSeek'],
  'theme-rhythm': ['applyTheme', 'bindThemeSettings'],
  'lyrics-stage': ['paintMeta', 'renderLyrics'],
  'library-view': ['renderLibrary', 'setSource', 'upSearch'],
  playlists: ['plSources', 'toggleFavorite'],
  'online-sources': ['neSearch', 'updateBilNote'],
  'playback-engine': ['playAt', 'playIndex'],
  'stats-view': ['openStatsModal', 'renderShareCardCanvas'],
  'settings-shell': ['bind', 'showSettingsPane'],
  'settings-tools': ['bindBackup', 'bindLanTransfer']
};
const titles = ['探针序曲', '探针间奏', '探针终曲'];
const cookieSample = 'MUSIC_U=isolated-v17-cookie; SESSDATA=isolated-v17-session';
const foreignAssets = { bgImage: 'C:/外来素材/injected.png', fontFile: 'C:/外来素材/injected.woff2' };
// 与 v16 探针相同的合成单字形 WOFF2。背景图为 1×1 像素 PNG。
const fontSample = [
  'd09GMgABAAAAAAFkAAoAAAAAAzwAAAEbAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAocNgE2AiQDBgsGAAQgBYIpByYbmALg',
  'ngU52WkKpzqFJiy2+2VTPJkQzz9/qOf+9zImpZMmSLgbrOIlnVTjmlRr5Ryd+yI4kJU3ztYaVTS2ka4erAr433IHT7+WcHTivxTb',
  'kraAQssjSCB8i7AtoLzXk73YFdurIYiSF1XLl4nmIeDHYxDyzCg4AFQXfgQAXEAYKOxQwQ5zAWkteD6MixMAAzSCwhTQgNTqtda/',
  'XwSC8Hbt/kLy/7wa/D5f7j1B9VNQBgjLz5onei3gmKfhCcZQAgaRuvaNAmKCMdXMREDZWCeyMbFypk9t3KDSC7G0B4atW5RzpmxM',
  'HEsXU+ful2VM8k9UVMHyBdr2vFj0nBWyLEaJnCNX2nVi6AH/BnKLVW00ABKeOBzjBgilZrkBAAA='
].join('');
const pngSample = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQN3D/DwACfgGOR1CJhgAAAABJRU5ErkJggg==';

const json = JSON.stringify;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [];
let tempRoot, tmp, profile, fixture, win, pickerPath, watchdog, finishing, passed = 0;
let nativeSkipped = false;

class ProbeFailure extends Error {}

function check(name, ok, detail) {
  if (!ok) throw new ProbeFailure(name + (detail === undefined ? '' : ' · ' + json(detail)));
  passed++;
  console.log('  ✓ ' + name);
}

const readProfile = name => fs.readFileSync(path.join(profile, name), 'utf8');
const settings = () => JSON.parse(readProfile('settings.json'));
const lists = () => JSON.parse(readProfile('user-lists.json'));
const profileSnapshot = () => [readProfile('settings.json'), readProfile('user-lists.json')];
const js = code => win.webContents.executeJavaScript(code, true);
const click = selector => js('document.querySelector(' + json(selector) + ').click(); void 0');
const selectSettings = section => click('#setNav [data-sec="' + section + '"]');
const closeSettings = () => click('#dSet [data-close]');

async function until(predicate, timeout = 6500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(25);
  }
  return false;
}

async function expect(name, expression, timeout) {
  const ok = await until(() => js('Boolean(' + expression + ')'), timeout);
  const detail = ok ? undefined : await js('({' +
    'pane: $("#setNav .on")?.dataset.sec, window: [innerWidth, innerHeight], lan: $("#lanStatus").textContent,' +
    'toast: $("#toast").textContent, path: curTrack()?.path, duration: pbDuration(), position: pbTime(),' +
    'audio: audio.currentTime, paused: audio.paused, mediaError: audio.error?.message' +
  '})').catch(() => undefined);
  check(name, ok, detail);
}

function pcmWav() {
  const rate = 48000, frames = rate * 12, block = 4;
  const wav = Buffer.alloc(44 + frames * block);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * block, 28);
  wav.writeUInt16LE(block, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(frames * block, 40);
  const frequencies = [220, 440, 660];
  for (let frame = 0; frame < frames; frame++) {
    const phase = 2 * Math.PI * frequencies[Math.floor(frame / (4 * rate))] * frame / rate;
    wav.writeInt16LE(Math.round(4200 * Math.sin(phase)), 44 + frame * block);
    wav.writeInt16LE(Math.round(2800 * Math.sin(phase)), 46 + frame * block);
  }
  return wav;
}

function prepare() {
  process.env.NCKIK_SKIP_MIGRATION = '1';
  for (const key of ['SHOT', 'SHOT_T', 'SHOT_OPEN', 'SHOT_DPR']) delete process.env[key];
  for (const flag of ['disable-background-networking', 'disable-http-cache', 'disable-gpu-shader-disk-cache', 'no-proxy-server']) {
    app.commandLine.appendSwitch(flag);
  }
  tempRoot = fs.realpathSync(os.tmpdir());
  tmp = fs.mkdtempSync(path.join(tempRoot, prefix));
  profile = path.join(tmp, 'user-data');
  const chromium = path.join(tmp, 'chromium');
  const media = path.join(tmp, 'media');
  for (const dir of [profile, chromium, media]) fs.mkdirSync(dir);
  app.setPath('userData', profile);
  app.setPath('sessionData', chromium);

  const cue = path.join(media, '01-整轨.cue');
  const gbCue = path.join(media, '02-旧版.cue');
  const wav = path.join(media, '整轨 #100%.wav');
  const gbWav = path.join(media, 'legacy.wav');
  const bgImage = path.join(tmp, '本机背景.png');
  const fontFile = path.join(tmp, '本机字体.woff2');
  fixture = { media, wav, gbWav, bgImage, fontFile, gbId: gbCue + '#t01', ids: [1, 2, 3].map(n => cue + '#t0' + n) };
  const pcm = pcmWav();
  fs.writeFileSync(wav, pcm);
  fs.writeFileSync(gbWav, pcm);
  fs.writeFileSync(cue, [
    'TITLE "探针专辑"', 'PERFORMER "探针艺人"', 'REM REPLAYGAIN_ALBUM_GAIN -4.50 dB',
    'FILE "整轨 #100%.wav" WAVE',
    'TRACK 01 AUDIO', 'TITLE "' + titles[0] + '"', 'INDEX 01 00:00:00',
    'TRACK 02 AUDIO', 'TITLE "' + titles[1] + '"', 'REM REPLAYGAIN_TRACK_GAIN -2.25 dB',
    'REM REPLAYGAIN_TRACK_PEAK 0.91', 'INDEX 01 00:04:00',
    'TRACK 03 AUDIO', 'TITLE "' + titles[2] + '"', 'INDEX 01 00:08:00', ''
  ].join('\r\n'), 'utf8');
  // 分别为「中文专辑」「中文歌手」「旧版𠮷曲」。𠮷 使用 GB18030 的四字节编码。
  fs.writeFileSync(gbCue, Buffer.concat([
    Buffer.from('TITLE "'), Buffer.from('d6d0cec4d7a8bcad', 'hex'),
    Buffer.from('"\r\nPERFORMER "'), Buffer.from('d6d0cec4b8e8cad6', 'hex'),
    Buffer.from('"\r\nFILE "legacy.wav" WAVE\r\nTRACK 01 AUDIO\r\nTITLE "'),
    Buffer.from('bec9b0e69534b235c7fa', 'hex'), Buffer.from('"\r\nINDEX 01 00:00:00\r\n')
  ]));
  fs.writeFileSync(bgImage, Buffer.from(pngSample, 'base64'));
  fs.writeFileSync(fontFile, Buffer.from(fontSample, 'base64'));
  fs.writeFileSync(path.join(profile, 'settings.json'), json({
    theme: 'dark', customTheme: { preset: 'mist', radius: 11, bgImage, fontFile },
    cookie: cookieSample, upstream: { qq: { cookie: cookieSample } },
    globalKeys: false, autoCheckUpdate: false, autoSyncDirs: false, volume: .12,
    closeAction: 'exit', playMode: 'seq', usbExclusive: false, playlist: []
  }));
  fs.writeFileSync(path.join(profile, 'user-lists.json'), json({
    version: 2, favorites: [], history: [], playlists: [{ id: 'probe-local-list', name: '本机歌单', tracks: [] }],
    sourceFallbacks: {}
  }));

  // 保持应用离线，局域网探针通过独立的 Node HTTP 客户端访问真正的回环服务。
  const offline = () => Promise.reject(new Error('离线探针已拦截外网请求'));
  globalThis.fetch = net.fetch = offline;
  const pick = dialog.showOpenDialog.bind(dialog);
  dialog.showOpenDialog = (owner, options) => pickerPath
    ? Promise.resolve({ canceled: false, filePaths: [pickerPath] }) : pick(owner, options);
  app.once('ready', () => {
    const { webRequest } = session.defaultSession;
    webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_req, respond) => respond({ cancel: true }));
    webRequest.onErrorOccurred(({ error, url }) => {
      // 切轨会主动中止上一首的媒体请求。
      if (error !== 'net::ERR_ABORTED' || !url.startsWith('media:')) errors.push(error + ' ' + url);
    });
  });
}

async function probeModules() {
  check('应用以隔离配置启动，包版本、界面版本和产品名准确',
    app.getPath('userData') === profile && app.getPath('sessionData') === path.join(tmp, 'chromium')
    && pkg.build.productName === "Nckik's music"
    && await js('$("#verNum").textContent === ' + json('v' + version)));
  const buttons = await js('$$(".bar button, .stage button, .ctrl button").map(button => button.id)');
  check('主舞台按钮清单未漂移', json(buttons) === json(stageButtons), buttons);
  check('播放列表第一个音源为本地曲库', await js('plSources()[0]?.name === "本地曲库"'));
  const sections = await js('$$("#setNav button").map(button => [button.dataset.sec, button.textContent.trim()])');
  check('设置导航恰好包含五个约定分类', json(sections) === json(settingsSections), sections);
  check('渲染脚本按十个模块的顺序加载', await js(
    '$$("script[src^=\'modules/\']").map(script => script.getAttribute("src")).join(",") === '
    + json(Object.keys(moduleExports).map(name => 'modules/' + name + '.js').join(','))));
  for (const [name, exports] of Object.entries(moduleExports)) {
    check(name + ' 的渲染导出就绪', await js(exports.map(key => 'typeof ' + key + ' === "function"').join(' && ')));
  }
  const cueExports = ['parseCueTime', 'cueTrackPath', 'isCueTrackPath', 'parseCueTrackPath', 'parseCueSheet'];
  check('共享 CUE 核心导出完整', await js(json(cueExports)
    + '.every(key => typeof window.NckikCore?.cue?.[key] === "function")'));
  check('启动时无渲染错误', errors.length === 0, errors);
}

function libraryFavorite(id) {
  return '#libList [data-fav="' + id.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"]';
}

async function probeCue() {
  const [, second, third] = fixture.ids;
  const scanned = await js('window.api.scan([], [' + json(fixture.media) + '])');
  const scannedIds = scanned.map(track => track.path);
  check('扫出 UTF-8 三首与 GB18030 一首，隐藏两份裸 WAV',
    json(scannedIds.sort()) === json([...fixture.ids, fixture.gbId].sort()), scannedIds);
  const tracks = fixture.ids.map(id => scanned.find(track => track.path === id));
  check('UTF-8 分轨索引、艺人、专辑和 48 kHz/16 bit 无损属性准确',
    tracks.every((track, i) => track.title === titles[i] && track.artist === '探针艺人' && track.album === '探针专辑'
      && track.trackNo === i + 1 && track.startSec === 4 * i && track.endSec === 4 * (i + 1)
      && track.sampleRate === 48000 && track.bitDepth === 16 && track.lossless === true), tracks);
  const legacy = scanned.find(track => track.path === fixture.gbId);
  check('GB18030 的中文标题、歌手和专辑无乱码',
    legacy.title === '旧版𠮷曲' && legacy.artist === '中文歌手' && legacy.album === '中文专辑', legacy);
  const [detail, media] = await js('Promise.all([window.api.trackDetail(' + json(second)
    + '), window.api.mediaUrl(' + json(second) + ')])');
  check('分轨详情包含 4–8 秒区间与 ReplayGain 标签',
    detail?.path === second && detail.duration === 4 && detail.startSec === 4 && detail.endSec === 8
    && detail.rg?.trackGainDb === -2.25 && detail.rg?.trackPeak === .91 && detail.rg?.albumGainDb === -4.5, detail);
  check('分轨媒体 URL 指向正确整轨文件',
    typeof media === 'string' && media.startsWith('media://local?') && new URL(media).searchParams.get('p') === fixture.wav, media);

  await click('#btnLib');
  pickerPath = fixture.media;
  await click('#btnAddFolder');
  await expect('通过曲库按钮导入分轨并开始混音播放', 'S.tracks.length === 4 && !pbPaused() && audio.readyState >= 2');
  pickerPath = null;
  await click('#btnLib');
  check('本地曲库渲染四个分轨', await js('$$("#libList .item[data-i]").length === 4 && $("#libList").textContent.includes("旧版𠮷曲")'));
  await js('void plReplace(' + json(fixture.ids) + '.map(id => plToItem(S.tracks.find(track => track.path === id))), "CUE 探针队列")');
  check('队列依次排入三个 UTF-8 分轨', await js('JSON.stringify(S.q.map(row => row.id)) === ' + json(json(fixture.ids))));
  const startSecond = 'curTrack()?.path === ' + json(second);
  await js('window.__cueStart = null; audio.addEventListener("playing", () => { if (' + startSecond
    + ' && !window.__cueStart) window.__cueStart = { position: pbTime(), actual: audio.currentTime }; }); void 0');
  await js('document.querySelector(' + json(libraryFavorite(second)) + ').closest(".item").click(); void 0');
  await expect('分轨 2 从相对零点播放，底层音频从整轨 4 秒开始',
    'window.__cueStart && window.__cueStart.position >= 0 && window.__cueStart.position < .25'
    + ' && window.__cueStart.actual >= 4 && window.__cueStart.actual < 4.25'
    + ' && ' + startSecond + ' && !S.excl.active && !pbPaused() && Math.abs(pbDuration() - 4) < .01'
    + ' && Math.abs(audio.duration - 12) < .01');
  await js('pbSeek(2); void 0');
  await expect('混音定位到分轨 2 的第 2 秒，同时命中整轨第 6 秒',
    startSecond + ' && !audio.seeking && Math.abs(pbTime() - 2) < .25 && Math.abs(audio.currentTime - 6) < .25');
  await js('(() => { const samples = window.__cueTail = [];'
    + ' const record = () => { if (!(' + startSecond + ')) return;'
    + ' if (!audio.seeking && !audio.paused) samples.push(audio.currentTime); requestAnimationFrame(record); };'
    + ' pbSeek(3.85); samples.push(audio.currentTime); requestAnimationFrame(record); })()');
  await expect('分轨 2 到点自动切到分轨 3，并从整轨 8 秒继续播放',
    'curTrack()?.path === ' + json(third) + ' && !pbPaused() && !audio.seeking'
    + ' && pbTime() >= 0 && pbTime() < 1 && audio.currentTime >= 8 && audio.currentTime < 9'
    + ' && Math.abs(pbDuration() - 4) < .01');
  const tail = await js('window.__cueTail');
  check('分轨 2 没有继续播放超出 8 秒边界的整轨数据',
    tail[0] >= 7.82 && tail.every(time => time <= 8.03), tail);
  await click('#btnPlay');
  await expect('暂停后可以验证收藏与迁移', 'pbPaused()');

  await click(libraryFavorite(second));
  await expect('分轨 2 的红心立即显示', 'document.querySelector(' + json(libraryFavorite(second))
    + ')?.getAttribute("aria-pressed") === "true"');
  await click('#libQuick [data-qsrc="fav"]');
  check('切换到红心收藏触发重渲染，分轨标识和红心仍然保留', await js(
    'S.srcMode === "fav" && document.querySelector(' + json(libraryFavorite(second))
    + ')?.getAttribute("aria-pressed") === "true" && $("#libList").textContent.includes(' + json(titles[1]) + ')'));
  check('分轨 2 红心写入 user-lists.json', await until(() =>
    lists().favorites.some(item => item.id === second && item.title === titles[1])));
  await click('#dLib [data-close]');
  await js('stopPlayback(); void 0');
  return detail;
}

function nativeCommands(...commands) {
  const exe = path.join(__dirname, '..', 'bin', 'nckik-audio.exe');
  return new Promise((resolve, reject) => {
    const child = execFile(exe, { windowsHide: true, timeout: 8500 }, (error, stdout) => {
      if (error) { reject(error); return; }
      try {
        const replies = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
        resolve(commands.map((_, index) => replies.find(reply => reply.id === index + 1)));
      } catch (parseError) { reject(parseError); }
    });
    child.stdin.on('error', reject);
    child.stdin.end([...commands, { cmd: 'quit' }].map((command, i) => json({ id: i + 1, ...command })).join('\n') + '\n');
  });
}

async function probeNative(detail) {
  const [ping, enumeration] = await nativeCommands({ cmd: 'ping' }, { cmd: 'devices' });
  check('原生引擎 ping 返回 ' + version, ping?.id === 1 && ping.ok === true && ping.version === version, ping);
  check('原生引擎返回设备枚举结果',
    (enumeration?.ok === true && Array.isArray(enumeration.devices))
    || (enumeration?.ok === false && enumeration.code === 'NO_ENUM'), enumeration);
  const unavailable = new Set(['DEVICE_NOT_FOUND', 'DEVICE_IN_USE', 'FORMAT_UNSUPPORTED', 'AUDIO_CLIENT_FAILED', 'EXCLUSIVE_INIT_FAILED']);
  const devices = [...(enumeration.devices || [])].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  const failures = [];
  for (const device of devices) {
    const load = { cmd: 'load', path: detail.audioFile, deviceId: device.id, autoplay: false, volume: 1, rgGain: 1 };
    const [baseline] = await nativeCommands(load);
    if (unavailable.has(baseline?.code) || (baseline?.ok && baseline.bitPerfect === false)) {
      failures.push(device.name + ' · ' + (baseline.code || '整轨无法位完美直通'));
      continue;
    }
    check('有效输出设备先验证未裁剪的整轨可位完美直通',
      baseline?.ok === true && baseline.bitPerfect === true && baseline.duration === 12, baseline);
    const [clipped, seek] = await nativeCommands(
      { ...load, startSec: detail.startSec, endSec: detail.endSec }, { cmd: 'seek', time: 2 });
    check('WASAPI 独占裁剪仅保留 4 秒且维持 100% 音量位完美',
      clipped?.ok === true && Math.abs(clipped.duration - 4) < .01 && Math.abs(clipped.pos) < .01
      && clipped.srcRate === 48000 && clipped.srcBits === 16 && clipped.srcChannels === 2
      && clipped.bitPerfect === true && clipped.volumeMode === 'bypass', clipped);
    check('原生裁剪后按分轨相对时间定位', seek?.ok === true && Math.abs(seek.pos - 2) < .01, seek);
    return;
  }
  nativeSkipped = true;
  console.log('  ⊘ 跳过 WASAPI 裁剪实测 · ' + (failures.join('；') || enumeration.code || '无活动输出设备'));
}

function request(target, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const headers = body === undefined ? {} : {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body)
    };
    const req = http.request(target, { method, headers, agent: false, timeout: 3500 }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('timeout', () => req.destroy(new Error('局域网请求超时')));
    req.on('error', reject);
    req.end(body);
  });
}

function endpoint(url, pathname, token = url.searchParams.get('token')) {
  const target = new URL(pathname, url);
  if (token !== null) target.searchParams.set('token', token);
  return target;
}

async function checkLanLayout(name, box) {
  await js('document.querySelector(' + json(box) + ').scrollIntoView({ block: "end" }); void 0');
  await expect(name, '(() => {'
    + ' const panel = $("#dSet").getBoundingClientRect(), content = $("#setBody"), area = content.getBoundingClientRect();'
    + ' const wrap = $("#lanTransferWrap"), target = document.querySelector(' + json(box) + ');'
    + ' const range = target.getBoundingClientRect(), card = $("#secBackup").nextElementSibling;'
    + ' const visible = [...wrap.querySelectorAll("button, img, select, #lanUrl, .lan-box")].filter(el => el.getClientRects().length);'
    + ' return Math.abs(innerWidth - 860) <= 4 && Math.abs(innerHeight - 560) <= 4'
    + ' && card.contains(wrap) && $("#secBackup").textContent.trim() === "数据备份与迁移"'
    + ' && $(".set-pane.active").dataset.pane === "secCache"'
    + ' && panel.left >= 0 && panel.top >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight'
    + ' && content.scrollWidth <= content.clientWidth + 1 && wrap.scrollWidth <= wrap.clientWidth + 1'
    + ' && range.width > 0 && range.height > 0 && range.bottom <= area.bottom + 1 && range.top >= area.top - 1'
    + ' && visible.every(el => { const r = el.getBoundingClientRect(); return r.left >= area.left - 1 && r.right <= area.right + 1; });'
    + ' })()');
}

async function startLan(mode, kind) {
  // 指定回环网卡，使没有私有网络接口的测试主机也能走真实 IPC、二维码和 HTTP 服务。
  const result = await js('(async () => { if (' + json(mode) + ' === "send") await flushBackupChanges();'
    + ' return window.api.lanStart({ mode: ' + json(mode) + ', kind: ' + json(kind) + ', host: ' + json(loopback) + ' }); })()');
  check('开启局域网 ' + mode + ' / ' + kind + ' 会话',
    result?.ok === true && result.mode === mode && result.kind === kind && result.host === loopback, result?.error);
  await expect('传输卡片显示对应会话的二维码和链接', '!$("#lanQrBox").hidden'
    + ' && $("#lanUrl").textContent === ' + json(result.url)
    + ' && $("#lanQrShot").complete && $("#lanQrShot").naturalWidth > 0'
    + ' && !$("#btnLanStop").hidden && !!$("#lanCountdown").textContent.trim()');
  const url = new URL(await js('$("#lanUrl").textContent'));
  const token = url.searchParams.get('token');
  check('链接为回环地址且使用 192-bit 一次性 Token', url.protocol === 'http:' && url.hostname === loopback
    && url.pathname === '/t' && Number(url.port) > 0 && /^[A-Za-z0-9_-]{32}$/.test(token ?? ''));
  const qr = await js('(() => {'
    + ' const img = $("#lanQrShot"), canvas = document.createElement("canvas"); canvas.width = canvas.height = 384;'
    + ' const ctx = canvas.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 384, 384);'
    + ' ctx.drawImage(img, 0, 0, 384, 384);'
    + ' return { src: img.getAttribute("src"), pixels: ctx.getImageData(0, 0, 384, 384).data }; })()');
  const svg = decodeURIComponent(qr.src.split(',', 2)[1]);
  const decoded = jsQR(new Uint8ClampedArray(qr.pixels), 384, 384);
  check('实窗 SVG 二维码可以解码回界面原链接',
    qr.src.startsWith('data:image/svg+xml;') && /^<svg\b/.test(svg) && decoded?.data === url.href);
  return { url, id: result.sessionId };
}

function checkSanitized(body) {
  const privateData = [fixture.bgImage, fixture.fontFile, ...cookieSample.split('; '), ...Object.values(foreignAssets)];
  return !/"(?:bgImage|fontFile|cookie|cookies|MUSIC_U|SESSDATA)"\s*:/i.test(body)
    && !privateData.some(value => body.includes(json(value).slice(1, -1)));
}

async function assertClosed(url) {
  const code = await request(endpoint(url, '/api/info')).then(() => 'HTTP 仍可访问', error => error.code || error.message);
  check('一次性传输结束后原端口拒绝新连接', code === 'ECONNREFUSED', code);
}

async function sendLan(kind) {
  const { url, id } = await startLan('send', kind);
  await checkLanLayout('最小窗口完整容纳发送二维码与长链接', '#lanQrBox');
  if (kind === 'backup') {
    const token = url.searchParams.get('token');
    const wrong = (token.startsWith('A') ? 'B' : 'A') + token.slice(1);
    const rejected = await Promise.all([
      request(endpoint(url, '/api/info', null)),
      request(endpoint(url, '/api/info', wrong))
    ]);
    check('缺 Token 与错 Token 的请求都返回 403', rejected.every(row => row.status === 403));
  }
  const response = await request(endpoint(url, '/api/info'));
  const info = JSON.parse(response.body);
  check('会话 info 返回正确协议、版本、方向和类型',
    response.status === 200 && info.schema === 'nckik-lan-transfer' && info.version === 1
    && info.appVersion === version && info.mode === 'send' && info.kind === kind
    && info.apiUrl === endpoint(url, '/api/payload').href, { ...info, apiUrl: undefined });
  const payload = await request(endpoint(url, '/api/payload'));
  check('下载文件的类型与缓存头正确，已剥离本机素材和 Cookie',
    payload.status === 200 && payload.headers['cache-control'] === 'no-store'
    && payload.headers['content-disposition']?.includes('.nckik-' + kind + '.json') && checkSanitized(payload.body));
  const data = JSON.parse(payload.body);
  check('下载内容符合对应 JSON 文件协议', data.schema === 'nckik-' + kind && data.version === 1 && data.appVersion === version);
  await expect('发送消费后界面收到 completed 并关闭二维码',
    'window.__lanEvents.some(event => event.ev === "completed" && event.sessionId === ' + json(id)
    + ') && $("#lanQrBox").hidden && $("#btnLanStop").hidden && $("#lanStatus").textContent === "已发送，链接已关闭"');
  await assertClosed(url);
  return data;
}

async function receiveLan(kind, data, summary, buttons, rejectedData = null) {
  await js('flushBackupChanges()');
  const before = profileSnapshot();
  const { url, id } = await startLan('receive', kind);
  if (rejectedData) {
    const rejected = await request(endpoint(url, '/api/upload'), 'POST', json(rejectedData));
    check('含非法本机素材字段的上传被严格拒绝（400）且会话继续存活', rejected.status === 400, rejected.body);
  }
  const file = path.join(tmp, '接收测试.nckik-' + kind + '.json');
  fs.writeFileSync(file, json(data), 'utf8');
  const uploaded = await request(endpoint(url, '/api/upload'), 'POST', fs.readFileSync(file, 'utf8'));
  const receipt = JSON.parse(uploaded.body);
  check('HTTP 上传返回待确认数据的类型', uploaded.status === 200 && receipt.ok && receipt.kind === kind, receipt);
  await expect('已收到数据，桌面显示与会话对应的摘要和确认按钮',
    'window.__lanEvents.some(event => event.ev === "received" && event.sessionId === ' + json(id)
    + ') && $("#lanQrBox").hidden && !$("#lanRecvBox").hidden'
    + ' && $("#lanStatus").textContent === "已收到数据，请确认。"'
    + ' && ' + json(summary) + '.every(text => $("#lanRecvSummary").textContent.includes(text))'
    + ' && $$("#lanRecvBox button:not([hidden])").map(button => button.id).join(",") === ' + json(buttons.join(',')));
  await checkLanLayout('最小窗口完整容纳接收摘要与确认按钮', '#lanRecvBox');
  await assertClosed(url);
  check('收到文件后、确认前，配置和歌单文件都未改变', json(profileSnapshot()) === json(before));
}

function inboundBackup(item, playlistId, playlistName, theme, portableCue) {
  return {
    schema: 'nckik-backup', version: 1, appVersion: version, exportedAt: Date.now(),
    settings: { customTheme: { ...theme, ...foreignAssets }, cookie: cookieSample },
    userLists: {
      version: 2, favorites: portableCue ? [item, portableCue] : [item], history: [],
      playlists: [{ id: playlistId, name: playlistName, tracks: [item] }], sourceFallbacks: {}
    }
  };
}

function assetsVisible() {
  return 'S.settings.customTheme.bgImage === ' + json(fixture.bgImage)
    + ' && S.settings.customTheme.fontFile === ' + json(fixture.fontFile)
    + ' && !$("#bgPhotoLayer").hidden && $("#bgPhotoLayer").complete && $("#bgPhotoLayer").naturalWidth > 0'
    + ' && themeFont.face?.status === "loaded" && document.fonts.has(themeFont.face)';
}

function themeApplied(theme) {
  return 'S.settings.customTheme.preset === ' + json(theme.preset)
    + ' && S.settings.customTheme.radius === ' + theme.radius
    + ' && document.body.style.getPropertyValue("--r") === ' + json(theme.radius + 'px');
}

async function verifyLists(favoriteIds, playlists) {
  const playlistIds = playlists.map(playlist => playlist.id);
  const hasIds = (rows, ids) => json(rows.map(row => row.id).sort()) === json([...ids].sort());
  const saved = lists();
  check('确认后相应红心和自建歌单已写入磁盘',
    hasIds(saved.favorites, favoriteIds) && hasIds(saved.playlists, playlistIds) && playlists.every(expected => {
      const found = saved.playlists.find(row => row.id === expected.id);
      return found?.name === expected.name && hasIds(found.tracks, expected.tracks);
    }), saved);
  await closeSettings();
  await click('#btnLib');
  await click('#libQuick [data-qsrc="fav"]');
  check('界面已刷新红心状态与自建歌单列表', await js(
    'JSON.stringify($$("#libList [data-fav][aria-pressed=true]").map(button => button.dataset.fav).sort()) === '
    + json(json([...favoriteIds].sort()))
    + ' && JSON.stringify($$("#libCustomList [data-pl-id]").map(button => button.dataset.plId).sort()) === '
    + json(json([...playlistIds].sort()))
    + ' && ' + json(playlists) + '.every(playlist => $$("#libCustomList [data-pl-id]").some(button =>'
    + ' button.dataset.plId === playlist.id && button.title === playlist.name))'));
  await click('#dLib [data-close]');
  await click('#btnSet');
  await selectSettings('secCache');
}

async function probeLan() {
  await click('#btnSet');
  for (const [section] of settingsSections) {
    await selectSettings(section);
    check('设置分类切换至 ' + section, await js(
      '$("#setNav [aria-current=true]")?.dataset.sec === ' + json(section)
      + ' && $$(".set-pane.active").length === 1 && $(".set-pane.active").dataset.pane === ' + json(section)));
  }
  const minimum = win.getMinimumSize();
  check('Electron 窗口最小尺寸为 860×560', json(minimum) === '[860,560]', minimum);
  win.setContentSize(...minimum);
  await expect('渲染视口已恢复到目标最小尺寸', 'Math.abs(innerWidth - 860) <= 4 && Math.abs(innerHeight - 560) <= 4');
  await selectSettings('secCache');
  await checkLanLayout('860×560 下数据备份卡片的局域网操作区布局完整', '#lanTransferWrap');
  await expect('发送前的本机字体和背景实际可用', assetsVisible());
  const local = settings();
  check('发送前隔离配置包含用于验证脱敏的合成 Cookie',
    local.cookie === cookieSample && local.upstream?.qq?.cookie === cookieSample);
  await js('window.__lanEvents = []; window.api.onLanEvent(event => window.__lanEvents.push(event)); void 0');

  const backup = await sendLan('backup');
  const portableCue = backup.userLists.favorites.find(item => item.title === titles[1]);
  check('备份保存 CUE 分轨红心的跨机指纹，剥离实际路径',
    /^local:[a-f0-9]{64}$/.test(portableCue?.id ?? '') && !json(backup).includes(json(fixture.ids[1]).slice(1, -1)));
  const backupButtons = ['btnLanMerge', 'btnLanOverwrite', 'btnLanDiscard'];
  const imported = { id: 'ne:71001', title: '扫码合并红心', artist: '探针', source: 'netease' };
  const mergeTheme = { preset: 'warm-paper', radius: 17 };
  await receiveLan('backup', inboundBackup(imported, 'probe-merge-list', '扫码合并歌单', mergeTheme, portableCue),
    ['红心 2 首', '自建歌单 1 个', '设置 1 项'], backupButtons);
  await click('#btnLanMerge');
  await expect('合并确认刷新主题，保留本机字体与背景',
    '$("#lanRecvBox").hidden && $("#lanStatus").textContent === "备份已合并" && ' + themeApplied(mergeTheme)
    + ' && ' + assetsVisible());
  const merged = settings().customTheme;
  check('合并主题和本机素材落盘，外来素材未写入',
    merged.radius === mergeTheme.radius && merged.bgImage === fixture.bgImage && merged.fontFile === fixture.fontFile);
  await verifyLists([fixture.ids[1], imported.id], [
    { id: 'probe-local-list', name: '本机歌单', tracks: [] },
    { id: 'probe-merge-list', name: '扫码合并歌单', tracks: [imported.id] }
  ]);
  check('跨机指纹回绑后仍是同一 CUE 分轨红心',
    !lists().favorites.some(item => item.id === portableCue.id) && lists().favorites.some(item => item.id === fixture.ids[1]));

  const replacement = { id: 'ne:71002', title: '扫码覆盖红心', artist: '探针', source: 'netease' };
  const overwriteTheme = { preset: 'oled', radius: 13 };
  const replacementPlaylist = { id: 'probe-overwrite-list', name: '扫码覆盖歌单', tracks: [replacement.id] };
  await receiveLan('backup', inboundBackup(replacement, 'probe-overwrite-list', '扫码覆盖歌单', overwriteTheme),
    ['红心 1 首', '自建歌单 1 个', '设置 1 项'], backupButtons);
  await click('#btnLanOverwrite');
  await expect('覆盖确认刷新主题并清除本机背景与字体',
    '$("#lanRecvBox").hidden && $("#lanStatus").textContent === "备份已覆盖导入" && ' + themeApplied(overwriteTheme)
    + ' && !S.settings.customTheme.bgImage && !S.settings.customTheme.fontFile && $("#bgPhotoLayer").hidden && !themeFont.face');
  const overwritten = settings().customTheme;
  check('覆盖主题已落盘，素材字段均已清空',
    overwritten.radius === overwriteTheme.radius && overwritten.bgImage === '' && overwritten.fontFile === '');
  await verifyLists([replacement.id], [replacementPlaylist]);

  await selectSettings('secTheme');
  pickerPath = fixture.bgImage;
  await click('#btnThemeBgPick');
  await expect('通过外观设置重新导入本机背景', '$("#bgPhotoLayer").complete && $("#bgPhotoLayer").naturalWidth > 0');
  pickerPath = fixture.fontFile;
  await click('#btnThemeFontPick');
  await expect('通过外观设置重新导入本机字体', assetsVisible());
  pickerPath = null;
  await selectSettings('secCache');
  await click('#segLanKind [data-kind="theme"]');
  check('局域网类型切换到主题', await js('$("#segLanKind [data-kind=theme]").getAttribute("aria-pressed") === "true"'));
  const outboundTheme = await sendLan('theme');
  check('主题下载包含当前生效的外观配置',
    outboundTheme.theme?.preset === overwriteTheme.preset && outboundTheme.theme.radius === overwriteTheme.radius);

  const incomingTheme = { preset: 'custom', customBase: '#193247', customPanel: '#254258', radius: 19 };
  const tamperedTheme = { schema: 'nckik-theme', version: 1, appVersion: version, theme: { ...incomingTheme, ...foreignAssets } };
  await receiveLan('theme', { schema: 'nckik-theme', version: 1, appVersion: version, theme: incomingTheme },
    ['主题预设 自定义', '律动已关闭'], ['btnLanApplyTheme', 'btnLanDiscard'], tamperedTheme);
  await click('#btnLanApplyTheme');
  await expect('点击应用主题后 CSS 实时刷新且本机素材继续生效',
    '$("#lanRecvBox").hidden && $("#lanStatus").textContent === "主题已应用" && ' + themeApplied(incomingTheme)
    + ' && document.body.style.getPropertyValue("--base") === "#193247" && ' + assetsVisible());
  const finalTheme = settings().customTheme;
  check('接收主题持久化，外来素材不覆盖本机文件',
    finalTheme.customBase === incomingTheme.customBase && finalTheme.radius === incomingTheme.radius
    && finalTheme.bgImage === fixture.bgImage && finalTheme.fontFile === fixture.fontFile);
  await verifyLists([replacement.id], [replacementPlaylist]);
}

async function probeQqDaily() {
  const daily = [1, 2, 3].map(i => ({ id: 'qq:ProbeDaily0' + i, title: '每日推荐探针 ' + i, duration: 12 }));
  const thirdId = daily[2].id;
  const mediaRequests = [];
  // 用本地音频替代 QQ 取流，保留队列、点播和媒体加载的真实流程。
  const handlers = {
    'quality:resolve': (_event, { key }) => ({ ok: daily.some(track => track.id === key), codec: 'PCM' }),
    'media:url': (_event, key) => {
      mediaRequests.push(key);
      return 'media://local?p=' + encodeURIComponent(fixture.wav) + '&track=' + encodeURIComponent(key);
    },
    'acc:meta': () => ({ ok: true }),
    'track:lyric': () => ({ text: '', tr: '' })
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }

  await click('#btnLib');
  await js(`S.up.qqapp = { status: 'ready', items: [], rec: { daily: ${json(daily)} } };
    setSource('qqapp'); upOpenDaily('qqapp'); void 0`);
  const row = '#libList [data-up="2"]';
  check('QQ 每日推荐从只有 id 的数据补齐 path 和行操作标识', await js(`
    S.up.qqapp.tracks[2].path === ${json(thirdId)} &&
    ['fav', 'next', 'addpl'].every(action => $(${json(row)} + ' [data-' + action + ']')?.dataset[action] === ${json(thirdId)})`));
  await click(row);
  await expect('点击 QQ 每日推荐第 3 首，实际加载该曲音频并高亮该行', `
    curTrack()?.path === ${json(thirdId)} && !pbPaused() && audio.readyState >= 2 &&
    new URL(audio.currentSrc).searchParams.get('track') === ${json(thirdId)} && $(${json(row)}).classList.contains('on')`);
  check('点播只加载第 3 首的媒体地址', json(mediaRequests) === json([thirdId]), mediaRequests);
  await js('stopPlayback(); void 0');
  await click('#dLib [data-close]');
}

async function probeDesktopLyric() {
  await js('window.api.dlyrOpen({ bounds: { width: 440, height: 160 }, locked: false })');
  let desktop;
  const ready = await until(() => {
    desktop = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/desktop-lyric.html'));
    return desktop?.isVisible() && !desktop.webContents.isLoading();
  });
  check('桌面歌词窗口已打开', ready);

  const text = '横向滚动测试 · This is a long karaoke line · 長い歌詞が続きます · '.repeat(8) + '句尾';
  const tr = '这是一句用于测试同步横向滚动的长译文。'.repeat(12);
  const nextText = '下一句从开头显示。'.repeat(12);
  const push = (progress, overrides = {}) => js('window.api.dlyrPush(' + json({
    text, tr, nextText, progress, playing: progress > 0, style: { fontSize: 32, dualLine: true }, ...overrides
  }) + '); void 0');
  const read = () => desktop.webContents.executeJavaScript(`(() => {
    const line = document.getElementById('line');
    const viewport = line.parentElement;
    const tr = document.getElementById('tr');
    const next = document.getElementById('nextLine');
    const rect = line.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    const offset = el => {
      const transform = getComputedStyle(el).transform;
      return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m41;
    };
    return {
      text: line.textContent, p: parseFloat(line.style.getPropertyValue('--p')),
      clipped: viewport.scrollWidth > viewport.clientWidth, textOverflow: getComputedStyle(line).textOverflow,
      viewWidth: view.width, width: rect.width, transform: line.style.transform, x: offset(line), trX: offset(tr),
      centerDelta: rect.left + rect.width / 2 - view.left - view.width / 2, rightDelta: rect.right - view.right,
      trRightDelta: tr.getBoundingClientRect().right - tr.parentElement.getBoundingClientRect().right,
      nextVisible: next.offsetHeight > 0 && next.getBoundingClientRect().bottom <= innerHeight,
      nextHeight: next.parentElement.offsetHeight
    };
  })()`);
  async function sample(name, matches) {
    let state;
    const ok = await until(async () => matches(state = await read()));
    check(name, ok, state);
    return state;
  }

  await push(0);
  await sample('超长主句在 0% 完整保留文本、从句首展示，且下一句在窗口内',
    s => s.text === text && s.p === 0 && s.clipped && s.textOverflow !== 'ellipsis' && s.x === 0 && s.nextVisible);
  await push(55);
  const middle = await sample('55% 时主句负向平移并跟随高亮前沿，长译文同步滚动', s => s.p === 55
    && s.transform.startsWith('translate3d(-') && s.x < 0 && s.trX < 0
    && Math.abs(s.x + s.width * 0.55 - s.viewWidth * 0.52) < 1);
  await push(100);
  await sample('100% 时主句和译文的句尾完整滚入窗口', s => s.p === 100
    && s.transform.startsWith('translate3d(-') && s.x < middle.x
    && Math.abs(s.rightDelta) < 1 && Math.abs(s.trRightDelta) < 1);
  const short = '短句自动居中';
  await push(0, { text: short, tr: '', nextText: '' });
  await sample('切到短句立即归零并居中，空下一句不占高度', s => s.text === short && s.p === 0
    && s.x === 0 && !s.transform && Math.abs(s.centerDelta) < 1 && s.nextHeight === 0);
  await js('window.api.dlyrClose()');
}

function finish(code) {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  const clean = () => {
    try {
      if (tmp && path.dirname(tmp) === tempRoot && path.basename(tmp).startsWith(prefix)) {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
      }
    } catch (error) {
      if (error.code !== 'EBUSY') {
        console.error('清理探针临时目录失败：' + error.message);
        code = 2;
      }
    }
    console.log('通过 ' + passed + ' 项' + (nativeSkipped ? '，跳过 1 个 WASAPI 实测环节' : '') + '，退出码 ' + code);
    app.exit(code);
  };
  if (!app.isReady()) { clean(); return; }
  const force = setTimeout(() => {
    code = 2;
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    clean();
  }, 5500);
  app.once('will-quit', event => {
    event.preventDefault();
    clearTimeout(force);
    setImmediate(clean);
  });
  app.quit();
}

async function run() {
  watchdog = setTimeout(() => { console.error('v17 专项探针超时'); finish(2); }, 90_000);
  prepare();
  app.on('browser-window-created', (_event, window) => {
    win ||= window;
    const wc = window.webContents;
    wc.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
    wc.on('render-process-gone', (_e, details) => errors.push('渲染进程退出：' + details.reason));
    wc.on('preload-error', (_e, _path, error) => errors.push('预加载失败：' + error.message));
    wc.on('did-fail-load', (_e, code, reason, url) => {
      if (code !== -3) errors.push('页面加载失败：' + code + ' ' + reason + ' ' + url);
    });
  });
  require('../main');
  const ready = await until(() => win && !win.webContents.isLoading() && win.webContents.getURL()
    && js('typeof S !== "undefined" && $("#verNum")?.textContent.startsWith("v")'), 12_000);
  check('Electron 主窗口完成初始化', ready, errors);
  win.showInactive();
  await js('window.__resourceErrors = [];'
    + ' window.addEventListener("error", event => {'
    + ' if (event.target instanceof Element) window.__resourceErrors.push(event.target.tagName + " " +'
    + ' (event.target.currentSrc || event.target.src || event.target.href || "")); }, true);'
    + ' audio.addEventListener("error", () => {'
    + ' if (audio.error) window.__resourceErrors.push(audio.error.message || String(audio.error.code)); }); void 0');
  await probeModules();
  const detail = await probeCue();
  await probeNative(detail);
  await probeLan();
  await probeDesktopLyric();
  await probeQqDaily();
  const resourceErrors = await js('window.__resourceErrors');
  check('全程无渲染 JavaScript 错误或资源加载失败', !errors.length && !resourceErrors.length, [...errors, ...resourceErrors]);
  finish(0);
}

if (!app) {
  console.error('请使用 Electron 运行 v17 专项探针');
  process.exitCode = 2;
} else run().catch(error => {
  console.error(error.stack || error);
  finish(error instanceof ProbeFailure ? 1 : 2);
});
