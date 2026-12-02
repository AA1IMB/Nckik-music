'use strict';

/* 用 Electron 运行本文件。曲库、设置和测试音频只写入独立临时目录。 */
const { app, BrowserWindow, globalShortcut, net, session } = require('electron');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual: equal } = require('node:util');

const root = path.join(__dirname, '..');
const tempRoot = path.resolve(os.tmpdir());
const tempPrefix = 'nckik-v14-batch-b-';
const defaults = {
  toggle: 'Control+Alt+P', prev: 'Control+Alt+Left', next: 'Control+Alt+Right',
  volUp: 'Control+Alt+Up', volDown: 'Control+Alt+Down', dlyrLock: 'Control+Alt+L'
};
const rg = { tg: 3.5, tp: 0.8, ag: -5.25, ap: 1.2 };
const rgTags = {
  REPLAYGAIN_TRACK_GAIN: '+3.50 dB', REPLAYGAIN_TRACK_PEAK: '0.800000',
  REPLAYGAIN_ALBUM_GAIN: '-5.25 dB', REPLAYGAIN_ALBUM_PEAK: '1.200000'
};
const offlineId = 'ne:12345';
const deniedKey = 'Control+Shift+F10';
const registrations = new Map();
const errors = [], mouseModes = [];
let tmp, profile, win, dwin, watchdog, finishing = false;
let pass = 0, fail = 0;

const js = code => win.webContents.executeJavaScript(code, true);
const djs = code => dwin.webContents.executeJavaScript(code, true);
const quote = JSON.stringify;
const click = selector => js('document.querySelector(' + quote(selector) + ').click(); void 0');
const read = name => JSON.parse(fs.readFileSync(path.join(profile, name), 'utf8'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const near = (actual, expected) => Math.abs(actual - expected) < 1e-6;

class ProbeFailure extends Error {}
function check(name, ok, detail) {
  if (ok) pass++;
  else fail++;
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (!ok && detail !== undefined ? ' · ' + quote(detail) : ''));
  return ok;
}

async function until(predicate, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await predicate();
    if (result) return result;
    await sleep(70);
  }
  return false;
}

async function expect(name, predicate, { required = false, timeout } = {}) {
  if (!check(name, await until(predicate, timeout)) && required) throw new ProbeFailure(name);
}

function riffChunk(id, data) {
  const header = Buffer.alloc(8);
  header.write(id, 0, 4, 'ascii');
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

function id3Chunk(tags) {
  // RIFF 的 id3 块承载 ID3v2.3。TXXX 帧使用 ISO-8859-1 描述符及数值。
  const frames = Buffer.concat(Object.entries(tags).map(([name, value]) => {
    const body = Buffer.from('\0' + name + '\0' + value, 'latin1');
    const header = Buffer.alloc(10);
    header.write('TXXX', 0, 4, 'ascii');
    header.writeUInt32BE(body.length, 4);
    return Buffer.concat([header, body]);
  }));
  const size = [21, 14, 7, 0].map(shift => (frames.length >>> shift) & 127);
  return riffChunk('id3 ', Buffer.concat([Buffer.from([73, 68, 51, 3, 0, 0, ...size]), frames]));
}

function wave(seconds, tags) {
  const rate = 48000;
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(2, 2);
  format.writeUInt32LE(rate, 4);
  format.writeUInt32LE(rate * 4, 8);
  format.writeUInt16LE(4, 12);
  format.writeUInt16LE(16, 14);
  const chunks = [Buffer.from('WAVE'), riffChunk('fmt ', format)];
  if (tags) chunks.push(id3Chunk(tags));
  chunks.push(riffChunk('data', Buffer.alloc(seconds * rate * 4)));
  return riffChunk('RIFF', Buffer.concat(chunks));
}

function setupProfile() {
  process.env.NCKIK_SKIP_MIGRATION = '1';
  for (const key of ['SHOT', 'SHOT_T', 'SHOT_OPEN']) delete process.env[key];
  tmp = fs.mkdtempSync(path.join(tempRoot, tempPrefix));
  profile = path.join(tmp, 'user-data');
  const media = path.join(tmp, 'media');
  const watched = path.join(media, '监控目录');
  fs.mkdirSync(profile);
  fs.mkdirSync(watched, { recursive: true });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);

  const cold = path.join(media, '冷启动响度探针.wav');
  const warm = path.join(media, '桌面歌词探针.wav');
  const first = path.join(watched, '保留.wav');
  const removed = path.join(watched, '删除.wav');
  fs.writeFileSync(cold, wave(25, rgTags));
  fs.writeFileSync(warm, wave(25));
  fs.writeFileSync(first, wave(1));
  fs.writeFileSync(removed, wave(1));
  fs.writeFileSync(warm.replace(/\.wav$/, '.lrc'), '[00:00.00]桌面探针当前句\n[00:01.20]桌面探针下一句\n');
  fs.writeFileSync(warm.replace(/\.wav$/, '.zh.lrc'), '[00:00.00]桌面探针译文\n[00:01.20]下一句译文\n');
  fs.writeFileSync(path.join(profile, 'settings.json'), quote({
    theme: 'dark', volume: 0.64, muted: false, globalKeys: true, autoCheckUpdate: false,
    lyricTrans: true, closeAction: 'exit', usbExclusive: false, autoSyncDirs: false, playlist: []
  }));
  fs.writeFileSync(path.join(profile, 'library.json'), quote([
    { path: first, title: '保留', codec: 'WAV' },
    { path: removed, title: '删除', codec: 'WAV' },
    { path: offlineId, title: '保留在线歌曲', source: 'netease', netId: 12345 }
  ]));
  process.argv.push(cold, cold);
  return { media, watched, cold, warm, first, removed };
}

function isolateEnvironment() {
  const offlineError = () => new Error('Batch B 探针已拦截外网请求');
  globalThis.fetch = net.fetch = async () => { throw offlineError(); };
  for (const transport of [require('node:http'), require('node:https')]) {
    transport.get = transport.request = () => { throw offlineError(); };
  }
  app.once('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest((request, callback) => {
      callback({ cancel: /^(?:https?|wss?):/i.test(request.url) });
    });
  });

  // 保留真实注册 IPC，用可控的系统注册结果避开机器上的全局键位差异。
  globalShortcut.unregisterAll = () => registrations.clear();
  globalShortcut.register = (accel, callback) => {
    if (accel === deniedKey || registrations.has(accel)) return false;
    registrations.set(accel, callback);
    return true;
  };
  app.on('browser-window-created', (_event, window) => {
    if (!win) win = window;
    else {
      dwin = window;
      const setIgnore = window.setIgnoreMouseEvents.bind(window);
      window.setIgnoreMouseEvents = (locked, options) => {
        setIgnore(locked, options);
        mouseModes.push({ locked, forward: options?.forward });
      };
    }
    window.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2 && !/Electron Security/.test(message)) errors.push(message);
    });
    window.webContents.on('render-process-gone', (_e, details) => {
      if (details.reason !== 'clean-exit') errors.push('渲染进程退出：' + details.reason);
    });
    window.webContents.on('preload-error', (_e, _file, error) => errors.push(String(error)));
  });
}

function playing(file) {
  return js('curTrack()?.path === ' + quote(file) + ' && audio.readyState >= 2 && !audio.paused');
}

async function probeColdStart({ cold }) {
  console.log('\nM6 文件关联冷启动');
  const ext = require('../package.json').build.fileAssociations.flatMap(item => item.ext).sort();
  check('安装配置关联全部七种音频扩展名', equal(ext, ['aac', 'flac', 'm4a', 'mp3', 'ogg', 'opus', 'wav']), ext);
  await expect('冷启动参数经过 pendingOpenFiles 自动导入并开始播放', async () =>
    win && !win.webContents.isLoading() && win.webContents.getURL()
      && await js('typeof S !== "undefined" && !!S.settings') && playing(cold), { required: true, timeout: 15000 });
  await expect('重复冷启动参数在曲库和播放列表中各只落盘一次', () =>
    read('library.json').filter(item => item.path === cold).length === 1
      && read('settings.json').playlist.filter(item => item.id === cold).length === 1);
}

function runNativeEngine(cold) {
  const commands = [
    { id: 1, cmd: 'ping' },
    { id: 2, cmd: 'load', path: cold, autoplay: false, volume: 1, rgGain: 0.625 },
    { id: 3, cmd: 'volume', volume: 1, rgGain: 0.75 },
    { id: 4, cmd: 'stop' },
    { id: 5, cmd: 'quit' }
  ];
  const result = spawnSync(path.join(root, 'bin', 'nckik-audio.exe'), [], {
    input: commands.map(command => quote(command) + '\n').join(''),
    encoding: 'utf8', windowsHide: true, timeout: 10000
  });
  const replies = new Map((result.stdout || '').trim().split(/\r?\n/).filter(Boolean).map(line => {
    const message = JSON.parse(line);
    return [message.id, message];
  }));
  const ping = replies.get(1), load = replies.get(2), volume = replies.get(3);
  const pkgVer = String(require('../package.json').version || '1.4.0');
  check('原生引擎 ping 返回当前协议版本', ping?.ok && ping.version === pkgVer, ping);
  const unavailable = ['DEVICE_NOT_FOUND', 'AUDIO_CLIENT_FAILED', 'DEVICE_IN_USE',
    'FORMAT_UNSUPPORTED', 'EXCLUSIVE_INIT_FAILED'];
  if (unavailable.includes(load?.code)) console.log('  独占端点不可用，继续验证参数协议 · ' + load.code);
  check('48 kHz WAV 独占载入回报增益，端点不可用时返回明确设备错误', load?.ok
    ? load.srcRate === 48000 && load.rgGain === 0.625 && load.bitPerfect === false
    : unavailable.includes(load?.code), load);
  check('原生 volume 接收并回报 rgGain', volume?.ok && volume.rgGain === 0.75
    && volume.volumeMode === 'software', volume);
  check('原生进程响应 stop 和 quit 并正常退出', replies.get(4)?.ok && replies.get(5)?.ok
    && result.status === 0 && !result.error, result.error?.message || result.stderr);
}

async function input(selector, value, type = 'input') {
  await js('(() => { const el = $(' + quote(selector) + '); el.value = ' + quote(value)
    + '; el.dispatchEvent(new Event(' + quote(type) + ', { bubbles: true })); })()');
}

async function probeReplayGain({ cold }) {
  console.log('\nM5 ReplayGain');
  const tracks = await js('window.api.scan([' + quote(cold) + '], [])');
  const detail = await js('window.api.trackDetail(' + quote(cold) + ')');
  check('lib:scan 从合规 WAV 的 ID3v2 TXXX 读取四个精确值',
    tracks.length === 1 && !tracks[0].error && equal(tracks[0].rg, rg), tracks[0]);
  check('track:detail 返回同一 ReplayGain 与 48 kHz PCM 信息',
    equal(detail.rg, rg) && detail.sampleRate === 48000 && detail.bitDepth === 16, detail);

  const { off, track, clipped, album, albumClipped, bypass, noBypass, reduced } = await js([
    '(() => { const pick = (replayGain, rgPreamp, vol = 0.9, rgBypassBitPerfect = true) =>',
    'window.__rgCalc(curTrack(), { replayGain, rgPreamp, rgBypassBitPerfect }, { isExclusive: true, vol, muted: false });',
    'return { off: pick("off", 0), track: pick("track", -6), clipped: pick("track", 6),',
    'album: pick("album", 0), albumClipped: pick("album", 6),',
    'bypass: pick("track", -6, 1), noBypass: pick("track", -6, 1, false), reduced: pick("track", -6, 0.9) }; })()'
  ].join(' '));
  const trackGain = 10 ** ((rg.tg - 6) / 20);
  check('关闭 ReplayGain 时 gain 为 1', off.gain === 1 && !off.active, off);
  check('单曲模式使用 track gain 与预增益', near(track.gain, trackGain) && track.active, track);
  check('单曲正增益受 track peak 防削波限制', near(clipped.gain, 1 / rg.tp), clipped);
  check('专辑模式优先使用 album gain 与 album peak', near(album.gain, 10 ** (rg.ag / 20))
    && near(albumClipped.gain, 1 / rg.ap) && album.mode === 'album', { album, albumClipped });
  check('独占 100% 音量按设置保持 Bit-Perfect 直通', bypass.gain === 1 && bypass.bypassed, bypass);
  check('关闭直通选项或将独占音量降至 90% 都会应用增益',
    [noBypass, reduced].every(item => near(item.gain, trackGain) && !item.bypassed), { noBypass, reduced });

  const baseline = await js('({ volume: S.settings.volume, display: $("#volRange").value, audio: audio.volume })');
  await input('#setRgPreamp', -6);
  await input('#setRgMode', 'track', 'change');
  const shared = await js('({ volume: S.settings.volume, display: $("#volRange").value, audio: audio.volume })');
  check('共享输出改变实际 audio.volume，保留音量设置与读数',
    shared.volume === baseline.volume && shared.display === baseline.display
      && shared.audio < baseline.audio && near(shared.audio, baseline.volume * trackGain), shared);
  check('ReplayGain 控件位于设置抽屉', await js(
    '["setRgMode", "setRgPreamp", "setRgBypass"].every(id => $("#popSet #" + id))'));
  await click('#btnFmt');
  check('音质弹层实时显示 ReplayGain 单曲状态', await js(
    '$("#popFmt").classList.contains("show") && /ReplayGain\s*-2\.5 dB（单曲）/.test($("#fmtList").textContent)'));
  await js('closePops(); void 0');
  check('主播放舞台、底栏和标题栏的按钮清单保持原样', await js(
    '[...document.querySelectorAll(".stage button, .ctrl button, .bar button")].map(b => b.id)'
  ).then(actual => equal(actual, [
    'btnLib', 'btnIdn', 'btnSet', 'btnMini', 'wFs', 'wMin', 'wMax', 'wClose',
    'btnLyrEmptyMatch', 'btnLyrMinus', 'btnLyrReset', 'btnLyrPlus', 'btnLyrMatch',
    'btnPl', 'btnMode', 'btnPrev', 'btnPlay', 'btnNext', 'btnVol', 'btnFmt', 'btnDev'
  ])));
  runNativeEngine(cold);
}

async function probeLibrary({ media, watched, cold, warm, first, removed }) {
  console.log('\nM6 文件关联与曲库增量同步');
  await js('window.probeOpenEvents = 0; window.api.onOpenFiles(() => { window.probeOpenEvents++; }); void 0');
  app.emit('second-instance', {}, ['electron', warm, warm], media);
  await expect('第二实例转发 app:open-files 后加载并播放指定曲目', () => playing(warm), { required: true });
  app.emit('second-instance', {}, ['electron', warm, warm], media);
  await expect('运行中重复打开会处理两次事件且落盘集合保持去重', async () => {
    if (!await js('window.probeOpenEvents === 2')) return false;
    await js('externalFileJobs');
    const library = read('library.json'), playlist = read('settings.json').playlist;
    return [cold, warm].every(file => library.filter(item => item.path === file).length === 1
      && playlist.filter(item => item.id === file).length === 1);
  });
  await js('audio.pause(); void 0');

  const sync = (dir, known) => js('window.api.syncWatchDirs(' + quote([dir]) + ', ' + quote(known) + ')');
  const initial = await sync(watched, {});
  check('监控目录首次扫描新增两首合法 WAV', initial.ok && initial.added.length === 2
    && initial.added.every(item => !item.error && item.sampleRate === 48000) && initial.skipped === 0, initial);
  const known = Object.fromEntries(initial.added.map(({ path: file, mtimeMs, size }) => [file, { mtimeMs, size }]));
  const unchanged = await sync(watched, known);
  check('未变文件按 mtimeMs 与大小跳过元数据解析', unchanged.ok && unchanged.added.length === 0
    && unchanged.updated.length === 0 && unchanged.skipped === 2, unchanged);
  fs.writeFileSync(first, wave(2));
  const changed = await sync(watched, known);
  check('文件大小改变时只更新对应曲目', changed.ok && changed.updated.length === 1
    && changed.updated[0].path === first && changed.updated[0].size !== known[first]?.size
    && changed.added.length === 0 && changed.skipped === 1, changed);
  if (changed.updated[0]) {
    const { mtimeMs, size } = changed.updated[0];
    known[first] = { mtimeMs, size };
  }
  fs.unlinkSync(removed);
  const deleted = await sync(watched, known);
  check('目录仍可读时报告唯一被删文件', deleted.ok && equal(deleted.removedPaths, [removed])
    && deleted.skipped === 1, deleted);
  const missingDir = path.join(media, '已拔出磁盘');
  const missing = await sync(missingDir, { [path.join(missingDir, '历史曲目.wav')]: { mtimeMs: 1, size: 44 } });
  check('监控目录不可用时保留其历史曲目', missing.ok && equal(missing.missingDirs, [missingDir])
    && missing.removedPaths.length === 0, missing);
  const pruned = await js('window.api.pruneMissing(' + quote([first, removed, offlineId]) + ')');
  check('lib:pruneMissing 仅检查本地曲目，只返回被删文件',
    pruned.ok && pruned.checked === 2 && equal(pruned.missing, [removed]), pruned);
  await click('#btnSet');
  await click('#btnWatchPrune');
  const keptPaths = [first, offlineId];
  await expect('清理结果同步到界面与磁盘，保留有效本地曲目和在线曲目', async () => {
    const onScreen = await js('S.tracks.map(item => item.path)');
    const onDisk = read('library.json').map(item => item.path);
    return [onScreen, onDisk].every(files => !files.includes(removed) && keptPaths.every(file => files.includes(file)));
  });
}

function keySelector(id) { return '.keychip[data-key-id="' + id + '"]'; }
function keyPress(id, key, code, modifiers = {}) {
  const args = { key, code, bubbles: true, cancelable: true, ...modifiers };
  return js('(() => { const button = $(' + quote(keySelector(id)) + '); const args = ' + quote(args)
    + '; const allowed = button.dispatchEvent(new KeyboardEvent("keydown", args));'
    + ' button.dispatchEvent(new KeyboardEvent("keyup", args)); return !allowed; })()');
}

const keyIdle = () => js('$("#keyState").textContent === "已注册" && !$(".keychip.recording")');

async function probeKeys() {
  console.log('\nM7 全局快捷键');
  check('旧设置自动补齐六项默认快捷键并注册', equal(await js('window.api.getSettings().then(s => s.keyMap)'), defaults)
    && equal([...registrations.keys()].sort(), Object.values(defaults).sort()));
  check('设置抽屉包含六个录制项、恢复按钮和状态读数', await js(
    '$$("#popSet .keychip[data-key-id]").length === 6 && !!$("#popSet #btnKeysReset") && !!$("#popSet #keyState")'
    + ' && $(".keychip[data-key-id=prev]").textContent === "Ctrl + Alt + ←"'));

  await click(keySelector('toggle'));
  const recording = await js('$(".keychip.recording")?.textContent');
  const swallowed = await keyPress('toggle', ' ', 'Space');
  check('录制态拦截窗口内空格，拒绝无修饰键的绑定', recording === '按下快捷键 · Esc 取消'
    && swallowed && await js('audio.paused && !!$(".keychip.recording") && $("#toast").textContent.includes("修饰键")'));
  await keyPress('toggle', 'Escape', 'Escape');
  await expect('Esc 取消录制并恢复已注册键位', async () => await keyIdle() && registrations.has(defaults.toggle));

  await click(keySelector('toggle'));
  await keyPress('toggle', 'F9', 'F9', { ctrlKey: true, shiftKey: true });
  const edited = { ...defaults, toggle: 'Control+Shift+F9' };
  await expect('录制成功后更新注册、友好键名与 settings.json', async () =>
    equal(read('settings.json').keyMap, edited) && registrations.has(edited.toggle)
      && !registrations.has(defaults.toggle)
      && await js('$(".keychip[data-key-id=toggle]").textContent === "Ctrl + Shift + F9"'));
  await click(keySelector('prev'));
  await keyPress('prev', 'F9', 'F9', { ctrlKey: true, shiftKey: true });
  check('与其他动作重复的绑定会提示冲突并保持现有映射', equal(await js('S.settings.keyMap'), edited)
    && await js('$("#toast").textContent.includes("与“播放 / 暂停”冲突")'));
  await keyPress('prev', 'Escape', 'Escape');
  await until(keyIdle);
  await click(keySelector('toggle'));
  await keyPress('toggle', 'F10', 'F10', { ctrlKey: true, shiftKey: true });
  await expect('主进程报告键位被占用时恢复旧映射，失败键位未落盘', async () =>
    registrations.has(edited.toggle) && !registrations.has(deniedKey)
      && await js('$("#toast").textContent.includes("其他软件占用") && $("#keyState").textContent === "已注册"')
      && equal(await js('S.settings.keyMap'), edited) && equal(read('settings.json').keyMap, edited));
  await click(keySelector('next'));
  await keyPress('next', 'Delete', 'Delete');
  await expect('Delete 禁用单项，空字符串持久化并停止注册', async () =>
    read('settings.json').keyMap?.next === '' && !registrations.has(defaults.next)
      && await js('$(".keychip[data-key-id=next]").textContent === "未设置"'));
  await click('#btnKeysReset');
  await expect('恢复默认还原六项配置及系统注册', () =>
    equal(read('settings.json').keyMap, defaults) && equal([...registrations.keys()].sort(), Object.values(defaults).sort()));
}

async function probeDesktopLyrics() {
  console.log('\nM7 桌面歌词定制');
  await expect('本地旁挂文件提供当前句、译文和下一句', () =>
    js('S.lyrics[0]?.tr === "桌面探针译文" && S.lyrics[1]?.text === "桌面探针下一句"'), { required: true });
  await js('pbSeek(0.5); void 0');
  await click('#swDlyr');
  await expect('设置开关创建默认约 108px 高的悬浮窗口并同步歌词', async () =>
    dwin && !dwin.isDestroyed() && !dwin.webContents.isLoading() && Math.abs(dwin.getBounds().height - 108) <= 8
      && await djs('document.getElementById("line").textContent === "桌面探针当前句"'), { required: true });
  check('开启桌面歌词时主窗口解除后台节流', win.webContents.getBackgroundThrottling() === false);

  const lockKey = registrations.get(defaults.dlyrLock);
  lockKey?.();
  const isLocked = async want => {
    const actual = await js('window.api.dlyrGet().then(st => [st.locked, P2.state.dlyrLocked, $("#swDlyrLock").classList.contains("on")])');
    return actual.every(value => value === want)
      && (await djs('document.body.classList.contains("locked")')) === want
      && mouseModes.at(-1)?.locked === want && mouseModes.at(-1)?.forward === true;
  };
  await expect('key:global 的 dlyrLock 锁定窗口穿透并同步设置开关', () => isLocked(true));
  lockKey?.();
  await expect('再次触发快捷键后解除穿透并恢复设置开关', () => isLocked(false));

  await input('#rngDlyrSize', 40);
  await input('#rngDlyrOp', 59);
  await click('#swDlyrDual');
  await click('#segDlyrColor [data-mode=custom]');
  await input('#inpDlyrColor', '#336699');
  const style = { fontSize: 40, opacity: 0.59, dualLine: true, colorMode: 'custom', customColor: '#336699' };
  await expect('五项桌面歌词样式同步到设置控件、运行状态与磁盘', async () =>
    equal(read('settings.json').dlyrStyle, style) && equal(await js('P2.getDlyrState().style'), style)
      && await js('$("#valDlyrSize").value === "40 px" && $("#valDlyrOp").value === "59%"'
        + ' && $("#swDlyrDual").getAttribute("aria-checked") === "true" && !$("#inpDlyrColor").disabled'));
  await expect('悬浮窗应用字号、不透明度和自定义色', () => djs(
    '(() => { const style = getComputedStyle(document.getElementById("line"));'
    + ' return style.getPropertyValue("--dlyr-fs").trim() === "40px" && style.getPropertyValue("--dlyr-op").trim() === "0.59"'
    + ' && style.getPropertyValue("--ac").trim() === "#336699" && style.fontSize === "40px"; })()'));
  await expect('双行预览显示真实下一句，译文和下一句都可见', () => djs(
    '(() => { const next = document.getElementById("nextLine"); const tr = document.getElementById("tr");'
    + ' return next.textContent === "桌面探针下一句" && tr.textContent === "桌面探针译文"'
    + ' && next.getBoundingClientRect().bottom <= innerHeight && next.offsetHeight > 0; })()'));

  const fontClick = id => djs('document.getElementById(' + quote(id) + ').click(); void 0');
  const sizeSynced = async size => read('settings.json').dlyrStyle?.fontSize === size
    && await js('S.settings.dlyrStyle.fontSize === ' + size + ' && $("#rngDlyrSize").valueAsNumber === ' + size)
    && await djs('getComputedStyle(document.getElementById("line")).fontSize === ' + quote(size + 'px'));
  await fontClick('bFontUp');
  await expect('悬浮窗 A+ 将主窗字号滑块与落盘值更新至 42px', () => sizeSynced(42));
  await fontClick('bFontUp');
  await fontClick('bFontDown');
  await expect('A+ 在 42px 封顶，A- 将字号同步回 40px', () => sizeSynced(40));
  await click('#segDlyrColor [data-mode=white]');
  await expect('纯白模式采用白色并停用自定义颜色输入', async () =>
    await js('$("#inpDlyrColor").disabled')
      && await djs('getComputedStyle(document.getElementById("line")).getPropertyValue("--ac").trim() === "#ffffff"'));

  const desktopLine = () => djs(`(() => {
    const line = document.getElementById('line');
    return { text: line.textContent, progress: parseFloat(line.style.getPropertyValue('--p')) };
  })()`);
  await js('pbSeek(0); audio.play().then(() => undefined)');
  win.minimize();
  try {
    await expect('主窗口真实最小化后启动后台歌词定时器并停止主窗逐帧渲染', () =>
      win.isMinimized() && js('P2.state.minimized && P2.state.winBg && P2.state.bgDlyrTimer > 0 && !rafId'),
    { required: true, timeout: 800 });
    let secondLineProgress = 0;
    await expect('保持最小化时播放自然越过 1.20 秒，桌面歌词自动换句', async () => {
      if (!win.isMinimized() || !await js('audio.currentTime >= 1.2 && S.lastLy === 0 && !rafId')) return false;
      const line = await desktopLine();
      if (line.text !== '桌面探针下一句') return false;
      secondLineProgress = line.progress;
      return true;
    }, { required: true, timeout: 2200 });
    await expect('保持最小化时第二句的高亮进度持续增加', async () => {
      const line = await desktopLine();
      return win.isMinimized() && line.text === '桌面探针下一句' && line.progress > secondLineProgress;
    }, { timeout: 700 });

    win.restore();
    win.showInactive();
    win.hide();
    await expect('隐藏未最小化的主窗口时，后台歌词定时器独立运行', () =>
      !win.isVisible() && !win.isMinimized()
        && js('P2.state.hiddenWin && !P2.state.minimized && P2.state.bgDlyrTimer > 0 && !rafId'),
    { required: true, timeout: 800 });
    const toggleKey = registrations.get(defaults.toggle);
    toggleKey?.();
    await expect('隐藏时用全局快捷键暂停会立即停止后台定时器', () =>
      js('audio.paused && !P2.state.bgDlyrTimer'), { required: true, timeout: 700 });
    await js('pbSeek(0); void 0');
    await expect('隐藏且暂停时跳转仍会立即更新桌面歌词', async () =>
      !win.isVisible() && (await desktopLine()).text === '桌面探针当前句', { required: true, timeout: 700 });
    toggleKey?.();
    await expect('隐藏时用全局快捷键继续，桌面歌词再次自动换句并推进高亮', async () => {
      if (win.isVisible() || !await js('audio.currentTime >= 1.2 && P2.state.bgDlyrTimer > 0 && !rafId')) return false;
      const line = await desktopLine();
      return line.text === '桌面探针下一句' && line.progress > 0;
    }, { required: true, timeout: 2200 });
  } finally {
    win.restore();
    win.showInactive();
  }
  await expect('主窗口还原后自动停止后台定时器并恢复主窗逐帧渲染', () =>
    win.isVisible() && !win.isMinimized() && js('!P2.state.winBg && !P2.state.bgDlyrTimer && rafId > 0'),
  { timeout: 1000 });
  await js('P2.toggleDlyr(false)');
  check('关闭桌面歌词后恢复主窗口后台节流且定时器保持停止',
    win.webContents.getBackgroundThrottling() === true && await js('!P2.state.dlyrOpen && !P2.state.bgDlyrTimer'));
  await js('audio.pause(); void 0');
}

function removeTemp() {
  try {
    if (tmp && path.dirname(path.resolve(tmp)) === tempRoot && path.basename(tmp).startsWith(tempPrefix)) {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  } catch {}
}

async function finish(code) {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  const force = setTimeout(() => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    removeTemp();
    app.exit(2);
  }, 8000);
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) {
    const stopped = await js('window.api.exclStop().then(async r => r.ok && !(await window.api.exclStatus()).running)').catch(() => false);
    check('exclStop 完成，播放器的原生引擎无残留进程', stopped);
    await js('window.api.dlyrClose()').catch(() => {});
  }
  if (!app.isReady()) {
    clearTimeout(force);
    removeTemp();
    app.exit(code || 2);
    return;
  }
  app.once('will-quit', event => {
    event.preventDefault();
    clearTimeout(force);
    setImmediate(() => {
      check('主窗和桌面歌词均已销毁，所有全局快捷键已释放',
        BrowserWindow.getAllWindows().length === 0 && registrations.size === 0);
      console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
      removeTemp();
      app.exit(code || (fail ? 1 : 0));
    });
  });
  app.quit();
}

async function run() {
  const files = setupProfile();
  isolateEnvironment();
  const listeners = new Set(app.listeners('window-all-closed'));
  require('../main');
  for (const listener of app.listeners('window-all-closed')) {
    if (!listeners.has(listener)) app.removeListener('window-all-closed', listener);
  }
  if (app.getPath('userData') !== profile) throw new Error('播放器未使用独立 userData');
  await probeColdStart(files);
  await probeReplayGain(files);
  await probeLibrary(files);
  await until(keyIdle);
  await probeKeys();
  await probeDesktopLyrics();
  check('主窗与桌面歌词窗口无渲染报错', errors.length === 0, errors);
}

if (!app) {
  console.error('请使用 Electron 运行 Batch B 专项探针');
  process.exitCode = 2;
} else {
  watchdog = setTimeout(() => {
    console.error('Batch B 专项探针执行超时');
    void finish(2);
  }, 90000);
  run().then(() => finish(0)).catch(error => {
    console.error(error.stack || error);
    void finish(error instanceof ProbeFailure ? 1 : 2);
  });
}
