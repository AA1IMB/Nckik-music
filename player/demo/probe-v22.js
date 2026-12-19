'use strict';

/* 在 player 目录运行 node node_modules/electron/cli.js --no-sandbox demo/probe-v22.js。 */
const { app, BrowserWindow, dialog, net, session } = require('electron');
const { isDeepStrictEqual } = require('node:util');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const jsQR = require('jsqr');
const pkg = require('../package.json');

const version = pkg.version;
const loopback = '127.0.0.1';
const prefix = 'nckik-v22-';
const stageButtons = [
  'btnLib', 'btnIdn', 'btnSet', 'btnMini', 'wFs', 'wMin', 'wMax', 'wClose',
  'btnLyrEmptyMatch', 'btnLyrMinus', 'btnLyrReset', 'btnLyrPlus', 'btnLyrMatch',
  'btnPl', 'btnMode', 'btnPrev', 'btnPlay', 'btnNext', 'btnVol', 'btnFmt', 'btnDev'
];
const settingsSections = [
  ['secTheme', '外观'], ['secAcc', '账号'], ['secPlay', '播放'],
  ['secCache', '存储'], ['secAbout', '更新']
];
const json = JSON.stringify;
const mocks = [];
const nd = { username: 'probeNdUser', password: 'secretNdPass' };
const wd = { username: 'probeWdUser', password: 'secretWdPass' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [];
let tempRoot, tmp, profile, fixture, win, pickerPath, watchdog, finishing, passed = 0;

class ProbeFailure extends Error {}

function check(name, ok, detail) {
  if (!ok) throw new ProbeFailure(name + (detail === undefined ? '' : ' · ' + json(detail)));
  passed++;
  console.log('  ✓ ' + name);
}

const readProfile = name => fs.readFileSync(path.join(profile, name), 'utf8');
const settings = () => JSON.parse(readProfile('settings.json'));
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
    'pane: $("#setNav .on")?.dataset.sec, window: [innerWidth, innerHeight], lan: $("#lanStreamState").textContent,' +
    'nd: $("#ndStatus").textContent, wd: $("#wdStatus").textContent, peq: $("#peqStatus").textContent, toast: $("#toast").textContent, path: curTrack()?.path, duration: pbDuration(), position: pbTime(),' +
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

  fixture = { media, wav: path.join(media, 'Probe22.wav'), pcm: pcmWav(), eq: path.join(tmp, 'Boost22.txt') };
  fs.writeFileSync(fixture.wav, fixture.pcm);
  fs.writeFileSync(fixture.eq, 'Preamp: 0 dB\r\nFilter 1: ON PK Fc 1000 Hz Gain 12 dB Q 1.0\r\n');
  fs.writeFileSync(path.join(profile, 'settings.json'), json({
    theme: 'dark', customTheme: { rhythm: { enabled: false } }, peq: { enabled: false },
    globalKeys: false, autoCheckUpdate: false, autoSyncDirs: false, volume: .12,
    closeAction: 'exit', playMode: 'seq', usbExclusive: false, playlist: []
  }));
  dialog.showOpenDialog = async () => pickerPath
    ? { canceled: false, filePaths: [pickerPath] } : { canceled: true, filePaths: [] };

  // 只放行两个本机模拟源。串流使用独立的 Node HTTP 客户端。
  const allowed = url => [nd.url, wd.url].includes(new URL(url).origin);
  for (const owner of [globalThis, net]) {
    const original = owner.fetch.bind(owner);
    owner.fetch = async (input, options) => {
      if (!allowed(input.url || input)) throw new Error('探针已拦截外网请求');
      return original(input, options);
    };
  }
  app.once('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
      ({ url }, respond) => respond({ cancel: !allowed(url) }));
  });
}

async function field(selector, value, event = 'input') {
  await js('(() => { const el = $(' + json(selector) + '); el.value = ' + json(value)
    + '; el.dispatchEvent(new Event(' + json(event) + ', { bubbles: true })); })()');
}

async function layout(section) {
  await selectSettings(section);
  await expect(section + ' 分组可见', '$("#dSet.show #setNav .on")?.dataset.sec === ' + json(section)
    + ' && $$(".set-pane.active").length === 1 && $(".set-pane.active").dataset.pane === ' + json(section));
  await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  const sizes = await js('[document.documentElement, $("#setBody"), $("#popSet"), $(".set-pane.active")]'
    + '.map(el => [el.id || el.tagName, el.clientWidth, el.scrollWidth])');
  check(section + ' 在最小窗口无横向溢出', sizes.every(([, width, scroll]) => width > 0 && scroll <= width), sizes);
}

async function probeBoot() {
  check('用户数据和 Chromium 缓存均已隔离', app.getPath('userData') === profile
    && app.getPath('sessionData') === path.join(tmp, 'chromium'));
  const reported = await js('window.api.appVersion()');
  check('包、版本 IPC 和界面均为 2.2.0', version === '2.2.0' && reported === version
    && await js('$("#verNum").textContent === ' + json('v' + version)), { version, reported });
  const buttons = await js('$$(".bar button, .stage button, .ctrl button").map(b => b.id)');
  check('顶栏、舞台和播放控制区按钮顺序不变', isDeepStrictEqual(buttons, stageButtons)
    && await js('[".bar",".stage",".ctrl"].every(s => $$(s).length === 1 && $(s).clientWidth > 0)'), buttons);
  const sections = await js('$$("#setNav button").map(b => [b.dataset.sec, b.textContent.trim()])');
  check('设置导航保留五个分类', isDeepStrictEqual(sections, settingsSections), sections);
  const minimum = win.getMinimumSize();
  check('Electron 最小窗口为 860×560', json(minimum) === '[860,560]', minimum);
  win.setContentSize(...minimum);
  await expect('视口恢复至最小尺寸', 'Math.abs(innerWidth - 860) <= 4 && Math.abs(innerHeight - 560) <= 4');
  await click('#btnLib');
  pickerPath = fixture.media;
  await click('#btnAddFolder');
  await expect('真实 WAV 导入曲库并进入混音播放队列', 'S.tracks.length === 1 && S.q.length === 1'
    + ' && curTrack()?.path === ' + json(fixture.wav) + ' && !pbPaused() && audio.readyState >= 2');
  pickerPath = null;
  check('关闭律动和 PEQ 时播放仍不创建 AudioContext', await js(
    '!S.settings.customTheme.rhythm.enabled && !S.settings.peq.enabled && rhythm.context === null'));
  await click('#btnPlay');
  await expect('暂停本地曲目', 'pbPaused() && !S.playing');
  await click('#btnSet');
  for (const section of ['secAcc', 'secCache', 'secPlay']) await layout(section);
}

async function probePeq() {
  await click('#swPeq');
  await field('#selPeqPreset', 'harman_bass', 'change');
  await expect('Harman 预设接入共享音频链路', 'S.settings.peq.enabled && effectivePeq().active'
    + ' && effectivePeq().preset.id === "harman_bass" && rhythm.context && rhythm.peqNodes.length > 1');
  await expect('频响画布已有非透明像素', '(() => { const c = $("#peqCurveCanvas");'
    + ' return c.clientWidth && c.clientHeight && c.getContext("2d").getImageData(0,0,c.width,c.height)'
    + '.data.some((v,i) => i % 4 === 3 && v > 0); })()');
  await closeSettings();
  await click('#btnFmt');
  await expect('音质弹层展示 PEQ 和当前预设', '$("#popFmt.show #fmtList")?.textContent.includes("PEQ · " + effectivePeq().preset.name)');
  await click('#btnFmt');
  await click('#btnSet');
  await selectSettings('secPlay');
  await click('#btnPeqAb');
  await expect('A/B 旁路移除滤波节点并保留开关', 'S.settings.peq.enabled && !effectivePeq().active'
    + ' && !rhythm.peqNodes.length && $("#btnPeqAb").getAttribute("aria-pressed") === "true"');
  await click('#btnPeqAb');
  await expect('A/B 恢复滤波节点', 'effectivePeq().active && rhythm.peqNodes.length > 1'
    + ' && $("#btnPeqAb").getAttribute("aria-pressed") === "false"');
  await click('#btnPeqBindDev');
  await expect('绑定当前输出设备', 'effectivePeq().fromDeviceMemory && !$("#btnPeqUnbindDev").disabled'
    + ' && S.settings.peq.devicePresets[peqCore.deviceName(effectivePeq().device)] === "harman_bass"');
  await click('#btnPeqUnbindDev');
  await expect('解绑后使用全局预设', '!effectivePeq().fromDeviceMemory && !Object.keys(S.settings.peq.devicePresets).length'
    + ' && effectivePeq().preset.id === "harman_bass"');
  pickerPath = fixture.eq;
  await click('#btnPeqImport');
  await expect('导入自定义 AutoEQ，提升 12 dB 触发削波警告', 'S.settings.peq.presets.length === 1'
    + ' && effectivePeq().preset.bands[0]?.gain === 12 && $("#peqHeadroom").textContent.includes("削波风险")'
    + ' && !$("#btnPeqAutoPreamp").hidden');
  pickerPath = null;
  await click('#btnPeqAutoPreamp');
  await expect('自动前级抵消峰值并清除警告', 'Math.abs(effectivePeq().preset.preamp + 12) <= .2'
    + ' && $("#btnPeqAutoPreamp").hidden && $("#peqHeadroom").textContent.startsWith("预计峰值")');
  const peq = await js('S.settings.peq');
  check('完整 PEQ 配置已写入 settings.json', await until(() => isDeepStrictEqual(settings().peq, peq)));
  await layout('secPlay');
}

async function verifyQr(status) {
  await expect('串流配对区显示当前链接和 SVG', '!$("#lanStreamPair").hidden && $("#lanStreamQr svg")?.getBoundingClientRect().width > 0'
    + ' && $("#lanStreamUrl").textContent === ' + json(status.pairUrl));
  const url = new URL(await js('$("#lanStreamUrl").textContent'));
  check('配对地址、端口和 192 位令牌有效', status.running && url.protocol === 'http:'
    && url.hostname === status.host && Number(url.port) === status.port && url.pathname === '/pair'
    && /^[A-Za-z0-9_-]{32}$/.test(url.searchParams.get('token') || ''));
  const pixels = await js('(async () => {'
    + ' const svg = $("#lanStreamQr svg").cloneNode(true);'
    + ' svg.setAttribute("width", "384"); svg.setAttribute("height", "384");'
    + ' const img = new Image(); img.src = "data:image/svg+xml;charset=utf-8,"'
    + ' + encodeURIComponent(new XMLSerializer().serializeToString(svg)); await img.decode();'
    + ' const canvas = document.createElement("canvas"); canvas.width = canvas.height = 384;'
    + ' const ctx = canvas.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0,0,384,384);'
    + ' ctx.drawImage(img,0,0,384,384); return ctx.getImageData(0,0,384,384).data; })()');
  check('实窗 SVG 二维码解码结果与配对链接一致', jsQR(new Uint8ClampedArray(pixels), 384, 384)?.data === url.href);
  return url;
}

function request(pair, route, { body, range } = {}) {
  const headers = { Authorization: 'Bearer ' + pair.searchParams.get('token') };
  if (body) headers['Content-Type'] = 'application/json';
  if (range) headers.Range = range;
  return new Promise((resolve, reject) => {
    const req = http.request(new URL('/api/' + route, pair), {
      method: body ? 'POST' : 'GET', headers, agent: false
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('串流请求超时 ' + route)));
    req.end(body && json(body));
  });
}

async function apiJson(pair, route, body) {
  const { status, data } = await request(pair, route, { body });
  check(route + ' 返回 HTTP 200', status === 200, status);
  const result = JSON.parse(data.toString('utf8'));
  check(route + ' 成功且未泄露本机路径', result.ok === true
    && !/[a-z]:(?:\\|\/)|file:|\\\\\\\\|%3a%5c/i.test(json(result))
    && !json(result).includes(path.basename(tmp)));
  return result;
}

async function probeLan() {
  const interfaces = await js('window.api.lanStreamInterfaces()');
  check('存在可绑定的私网 IPv4 网卡', interfaces.length > 0);
  const host = interfaces[0].address;
  try {
    const started = await js('window.api.lanStreamStart(' + json({ host }) + ')');
    check('串流服务监听所选网卡', started.running && started.host === host);
    await layout('secCache');
    const pair = await verifyQr(started);
    const info = await apiJson(pair, 'info');
    check('服务报告版本、曲目数和三种能力', info.appVersion === version && info.trackCount === 1
      && ['stream', 'remote', 'handoff'].every(key => info.capabilities.includes(key)));
    const library = await apiJson(pair, 'library');
    const track = library.items?.[0];
    check('仅暴露 WAV 的匿名标识和公开元数据', library.total === 1 && library.items.length === 1
      && /^lan:[0-9a-f]{24}$/.test(track.id) && track.mimeType === 'audio/wav'
      && !/"(?:path|filePath|audioFile|cueFile|directory)"\s*:/i.test(json(library)));
    const partial = await request(pair, 'stream/' + encodeURIComponent(track.id), { range: 'bytes=0-63' });
    check('HTTP 206 的范围和前 64 字节与原始 WAV 完全一致', partial.status === 206
      && partial.headers['content-range'] === 'bytes 0-63/' + fixture.pcm.length
      && partial.data.equals(fixture.pcm.subarray(0, 64)), { status: partial.status, length: partial.data.length });
    const { state } = await apiJson(pair, 'remote/state');
    check('遥控状态对应已暂停的本地曲目', state.track?.id === track.id && !state.playing && state.volume === .12);
    const changed = await apiJson(pair, 'remote/command', { command: 'volume', value: .37 });
    check('遥控音量同步到响应、播放器和滑块', changed.state.volume === .37
      && await js('S.settings.volume === .37 && $("#volRange").value === "37"'));
    const { handoff } = await apiJson(pair, 'handoff/export');
    check('接力包包含当前队列、位置和播放状态', handoff.schema === 'nckik-handoff' && handoff.version === 1
      && handoff.currentIndex === 0 && handoff.items.length === 1 && handoff.items[0].id === track.id
      && !handoff.playing && Math.abs(handoff.positionSec - state.positionSec) < .1);
    const rotated = await js('window.api.lanStreamRegenerate()');
    await js('refreshLanStream()');
    const next = await verifyQr(rotated);
    check('换码后旧令牌返回 403', next.origin === pair.origin && next.search !== pair.search
      && (await request(pair, 'info')).status === 403);
    await apiJson(next, 'info');
  } finally {
    await js('window.api.lanStreamStop()');
    await js('refreshLanStream()');
  }
  const stopped = await js('window.api.lanStreamStatus()');
  check('服务停止并清除配对信息', !stopped.running && !stopped.pairUrl
    && await js('$("#lanStreamPair").hidden && !$("#lanStreamQr svg")'));
}

async function listen(handler) {
  const server = http.createServer(handler);
  mocks.push(server);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, resolve);
  });
  return 'http://' + loopback + ':' + server.address().port;
}

const lyrics = '[00:00.00]探针歌词';
const basic = Buffer.from(wd.username + ':' + wd.password).toString('base64');
function mockNavidrome(req, res) {
  const { pathname, searchParams: params } = new URL(req.url, nd.url);
  const token = createHash('md5').update(nd.password + params.get('s')).digest('hex');
  if (params.get('u') !== nd.username || !params.get('s') || params.get('t') !== token) {
    return res.writeHead(401).end();
  }
  const response = { status: 'ok', version: '1.16.1', serverVersion: 'probe22', type: 'navidrome' };
  if (pathname === '/rest/getPlaylists.view') response.playlists = { playlist: [] };
  else if (pathname === '/rest/search3.view') {
    response.searchResult3 = { song: params.get('query') === 'Nav22'
      ? [{ id: '22', title: 'Nav22 Suite', artist: '探针艺人', duration: 12, suffix: 'wav' }] : [] };
  } else if (pathname !== '/rest/ping.view') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(json({ 'subsonic-response': response }));
}

function mockDav(req, res) {
  if (req.headers.authorization !== 'Basic ' + basic) return res.writeHead(401).end();
  const files = {
    '/Dav22.wav': ['audio/wav', fixture.pcm],
    '/Dav22.lrc': ['text/plain; charset=utf-8', Buffer.from(lyrics)]
  };
  if (req.method === 'PROPFIND' && req.url === '/') {
    const entries = req.headers.depth === '1' ? Object.entries(files) : [];
    const xml = entries.map(([href, [type, data]]) =>
      '<d:response><d:href>' + href + '</d:href><d:propstat><d:prop><d:resourcetype/>'
      + '<d:getcontenttype>' + type + '</d:getcontenttype><d:getcontentlength>' + data.length
      + '</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>').join('');
    return res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' })
      .end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' + xml + '</d:multistatus>');
  }
  if (req.method !== 'GET' || !Object.hasOwn(files, req.url)) return res.writeHead(404).end();
  const [type, data] = files[req.url];
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length }).end(data);
}

async function connectSource(id, source) {
  await field('#' + id + 'ServerUrl', source.url);
  await field('#' + id + 'Username', source.username);
  await field('#' + id + 'Password', source.password);
  await click(id === 'nd' ? '#btnNdSave' : '#btnWdSave');
}

async function probePrivate() {
  nd.url = await listen(mockNavidrome);
  wd.url = await listen(mockDav);
  await selectSettings('secAcc');
  await connectSource('nd', nd);
  await expect('Navidrome 鉴权成功并显示服务器版本', '$("#ndStatus").textContent === "已保存 · probe22" && !$("#ndPassword").value');
  await field('#wdAuthType', 'basic', 'change');
  await field('#wdRootPath', '/');
  await connectSource('wd', wd);
  await expect('WebDAV 验证成功并允许扫描', '!$("#btnWdScan").disabled && !$("#wdPassword").value'
    + ' && $("#wdStatus").textContent === "已保存 · 0 首"');
  await click('#btnWdScan');
  await expect('WebDAV 索引包含一首音频', '$("#wdStatus").textContent === "已保存 · 1 首"');
  await layout('secAcc');
  await closeSettings();
  await click('#btnLib');
  await expect('私有曲库入口可用', '$("#dLib.show") && !$("[data-qsrc=private]").hidden');
  await click('#libQuick [data-qsrc="private"]');
  await expect('曲库显示已索引的 WebDAV 曲目', 'S.srcMode === "private" && $("#dLib #libList .item")?.textContent.includes("Dav22")');
  const text = await js('(async () => { const [t] = await window.api.privWebDavTracks();'
    + ' return (await window.api.privLyrics({id:t.id})).text; })()');
  check('WebDAV 正确关联并读取同名歌词', text === lyrics);
  await field('#q', 'Nav22');
  await expect('搜索返回指定 Navidrome 曲目并过滤 WebDAV 条目', '$$("#dLib #libList .item").length === 1'
    + ' && $("#dLib #libList .item").textContent.includes("Nav22 Suite")');

  const vault = fs.readFileSync(path.join(profile, 'private-sources.bin'));
  check('凭据文件非空且不含明文密码', vault.length > 0 && [nd, wd].every(({ password }) =>
    !vault.includes(password) && !vault.includes(Buffer.from(password, 'utf16le'))));
  const filePath = path.join(tmp, 'probe22.nckik-backup.json');
  const result = await js('window.api.exportBackup(' + json({ filePath }) + ')');
  check('通过主进程导出真实备份', result.ok && result.filePath === filePath);
  const raw = fs.readFileSync(filePath, 'utf8');
  const backup = JSON.parse(raw);
  check('备份结构和版本正确', backup.schema === 'nckik-backup' && backup.appVersion === version
    && backup.settings && backup.userLists);
  const forbidden = [nd.username, nd.password, nd.url, wd.username, wd.password, wd.url, basic, loopback];
  check('备份未包含私有音源地址、账号或凭据', forbidden.every(value =>
    !raw.includes(value) && !json(backup).includes(value) && !raw.includes(encodeURIComponent(value)))
    && !/"(?:serverUrl|privateSources|navidrome|webdav|password|authorization)"\s*:/i.test(raw));
}

function finish(code) {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  for (const server of mocks) {
    server.close();
    server.closeAllConnections();
  }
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
    if (!code && errors.length) {
      console.error(errors);
      code = 1;
    }
    console.log('通过 ' + passed + ' 项' + '，退出码 ' + code);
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
  watchdog = setTimeout(() => { console.error('v22 专项探针超时'); finish(2); }, 90_000);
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
  await js('window.__probeErrors = [];'
    + ' window.addEventListener("error", e => window.__probeErrors.push(e.message + " " + e.filename + ":" + e.lineno));'
    + ' window.addEventListener("unhandledrejection", e => window.__probeErrors.push(String(e.reason))); void 0');
  await probeBoot();
  await probePeq();
  await probeLan();
  await probePrivate();
  errors.push(...await js('window.__probeErrors'));
  check('全程无未捕获渲染异常或预加载错误', !errors.length, errors);
  finish(0);
}

if (!app) {
  console.error('请使用 Electron 运行 v22 专项探针');
  process.exitCode = 2;
} else run().catch(error => {
  console.error(error.stack || error);
  finish(error instanceof ProbeFailure ? 1 : 2);
});
