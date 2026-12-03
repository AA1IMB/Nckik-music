'use strict';

/* 使用 player/node_modules/electron/dist/electron.exe player/demo/probe-v16.js 运行。 */
const { app, BrowserWindow, dialog, ipcMain, net, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { isDeepStrictEqual, promisify } = require('node:util');
const { DEFAULT_CUSTOM_THEME, encodeThemeFile } = require('../core/theme');

const prefix = 'nckik-v16-';
const restartArg = process.argv.indexOf('--probe-font-restart');
const isRestart = restartArg !== -1;
const execFileAsync = promisify(execFile);
// 探针专用合成字体，只含一个三角形测试字形，TTF 与 WOFF2 来自同一份字形数据。
const fontSamples = {
  ttf: [
    'AAEAAAAKAIAAAwAgT1MvMkU5RcUAAAEoAAAAYGNtYXAADACUAAABkAAAADRnbHlmAwE7wwAAAcwAAAAaaGVhZC4K8PgAAACsAAAA',
    'NmhoZWEHIgNiAAAA5AAAACRobXR4BEAAAAAAAYgAAAAGbG9jYQANAAAAAAHEAAAABm1heHAABAAFAAABCAAAACBuYW1lAqLMTwAA',
    'AegAAAEpcG9zdAAoAAAAAAMUAAAAJgABAAAAAQAAnHoVsF8PPPUAAwQAAAAAAOV6VoAAAAAA5XpWgABAAAADwAMAAAAAAwACAAAA',
    'AAAAAAEAAAMg/yAAAAQAAEAAQAPAAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAMAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwQA',
    'AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAAEEAQQMg/yAAAAMgAOAA',
    'AAAAAAAAAAAAAAAAAAAgAAAEAAAAAEAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAIAAAAAQABAABAAAAQf//AAAAQf///8AAAQAA',
    'AAAAAAAAAA0AAAABAEAAAAPAAwAAAgAAMwEBQAHAAcADAP0AAAAAAAAMAJYAAQAAAAAAAQAFAAAAAQAAAAAAAgAHAAUAAQAAAAAA',
    'AwANAAwAAQAAAAAABAANAAwAAQAAAAAABQALABkAAQAAAAAABgANACQAAwABBAkAAQAKADEAAwABBAkAAgAOADsAAwABBAkAAwAa',
    'AEkAAwABBAkABAAaAEkAAwABBAkABQAWAGMAAwABBAkABgAaAHlQcm9iZVJlZ3VsYXJQcm9iZSBSZWd1bGFyVmVyc2lvbiAxLjBQ',
    'cm9iZS1SZWd1bGFyAFAAcgBvAGIAZQBSAGUAZwB1AGwAYQByAFAAcgBvAGIAZQAgAFIAZQBnAHUAbABhAHIAVgBlAHIAcwBpAG8A',
    'bgAgADEALgAwAFAAcgBvAGIAZQAtAFIAZQBnAHUAbABhAHIAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAA',
    'JAAA'
  ].join(''),
  woff2: [
    'd09GMgABAAAAAAFkAAoAAAAAAzwAAAEbAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAocNgE2AiQDBgsGAAQgBYIpByYbmALg',
    'ngU52WkKpzqFJiy2+2VTPJkQzz9/qOf+9zImpZMmSLgbrOIlnVTjmlRr5Ryd+yI4kJU3ztYaVTS2ka4erAr433IHT7+WcHTivxTb',
    'kraAQssjSCB8i7AtoLzXk73YFdurIYiSF1XLl4nmIeDHYxDyzCg4AFQXfgQAXEAYKOxQwQ5zAWkteD6MixMAAzSCwhTQgNTqtda/',
    'XwSC8Hbt/kLy/7wa/D5f7j1B9VNQBgjLz5onei3gmKfhCcZQAgaRuvaNAmKCMdXMREDZWCeyMbFypk9t3KDSC7G0B4atW5RzpmxM',
    'HEsXU+ful2VM8k9UVMHyBdr2vFj0nBWyLEaJnCNX2nVi6AH/BnKLVW00ABKeOBzjBgilZrkBAAA='
  ].join(''),
};
const sections = ['secTheme', 'secAcc', 'secPlay', 'secCache', 'secAbout'];
const stageButtons = [
  'btnLib', 'btnIdn', 'btnSet', 'btnMini', 'wFs', 'wMin', 'wMax', 'wClose',
  'btnLyrEmptyMatch', 'btnLyrMinus', 'btnLyrReset', 'btnLyrPlus', 'btnLyrMatch',
  'btnPl', 'btnMode', 'btnPrev', 'btnPlay', 'btnNext', 'btnVol', 'btnFmt', 'btnDev'
];
const errors = [], telemetryCalls = [];
const json = JSON.stringify;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let tmp, profile, win, track, photo, otherPhoto, fonts, openPath, openOptions, savePath, watchdog, finishing;
let passed = 0;
const file = name => path.join(tmp, name);
const read = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const js = code => win.webContents.executeJavaScript(code, true);
const click = selector => js(`$(${json(selector)}).click(); void 0`);
const segment = (id, value) => click(`#${id} button[data-value="${value}"]`);
const input = (id, value, event = 'input') =>
  js(`(() => { const el = $(${json('#' + id)}); el.value = ${json(String(value))}; el.dispatchEvent(new Event(${json(event)}, { bubbles: true })); })()`);
const css = key => `getComputedStyle(document.body).getPropertyValue(${json('--' + key)}).trim()`;
const active = (id, value) => `$(${json('#' + id + ' .on')})?.dataset.value === ${json(value)}`;
const faceCount = "[...document.fonts].filter(face => face.family === 'NckikImportedFont').length";
const systemFont = `(${faceCount}) === 0 && !${css('font-ui')}.includes('NckikImportedFont')
  && $('#aboutFont').textContent.startsWith('系统默认')`;
const importedFont = filePath => `S.settings.customTheme.fontFile === ${json(filePath)}
  && (${faceCount}) === 1 && document.fonts.check('14px NckikImportedFont', 'A')
  && getComputedStyle($('#btnSet')).fontFamily.includes('NckikImportedFont')
  && $('#themeFontName').textContent === ${json(path.basename(filePath))}
  && $('#aboutFont').textContent === ${json('已导入（' + path.basename(filePath) + '）')}`;

class ProbeFailure extends Error {}
function check(name, ok, detail) {
  if (!ok) throw new ProbeFailure(name + (detail === undefined ? '' : ' · ' + json(detail)));
  passed++;
  console.log('  ✓ ' + name);
}

async function until(predicate, timeout = 6500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await sleep(60);
  }
  return false;
}

async function expect(name, expression, timeout) {
  const ok = await until(() => js('Boolean(' + expression + ')'), timeout);
  const detail = ok ? undefined : await js(`({
    pane: $('#setNav .on')?.dataset.sec, src: audio.currentSrc, paused: audio.paused, mediaError: audio.error?.message,
    backend: rhythm.backend, audioContext: rhythm.context?.state, style: document.body.dataset.rhythm,
    bass: ${css('rhy-bass')}, theme: S.settings?.customTheme, status: $('#themeStatus').textContent,
    fontReadout: $('#themeFontName').textContent, aboutFont: $('#aboutFont').textContent
  })`).catch(() => undefined);
  check(name, ok, detail);
}

function wave() {
  const rate = 48000, frames = rate * 24;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const phase = 2 * Math.PI * i / rate;
    wav.writeInt16LE(Math.round(8500 * Math.sin(375 * phase) + 3800 * Math.sin(9000 * phase)), 44 + i * 2);
  }
  return wav;
}

function prepare() {
  process.env.NCKIK_SKIP_MIGRATION = '1';
  for (const key of ['SHOT', 'SHOT_T', 'SHOT_OPEN', 'SHOT_DPR']) delete process.env[key];
  for (const flag of ['disable-background-networking', 'disable-http-cache', 'disable-gpu-shader-disk-cache', 'no-proxy-server']) {
    app.commandLine.appendSwitch(flag);
  }
  const tempRoot = fs.realpathSync(os.tmpdir());
  tmp = isRestart ? fs.realpathSync(process.argv[restartArg + 1]) : fs.mkdtempSync(path.join(tempRoot, prefix));
  if (path.dirname(tmp) !== tempRoot || !path.basename(tmp).startsWith(prefix)) throw new Error('临时目录路径校验失败');
  profile = file(isRestart ? 'restart-data' : 'user-data');
  const chromium = file(isRestart ? 'restart-chromium' : 'chromium');
  fs.mkdirSync(profile);
  fs.mkdirSync(chromium);
  app.setPath('userData', profile);
  app.setPath('sessionData', chromium);
  fonts = { ttf: file('本机字体.ttf'), woff2: file('本机字体.woff2') };
  if (isRestart) {
    for (const name of ['settings.json', 'library.json']) fs.copyFileSync(file(path.join('user-data', name)), path.join(profile, name));
  } else {
    prepareFiles();
  }
  const offline = () => Promise.reject(new Error('离线探针已拦截外网请求'));
  globalThis.fetch = net.fetch = offline;
  app.once('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_req, respond) => respond({ cancel: true }));
  });
  dialog.showOpenDialog = async (_window, options) => {
    openOptions = options;
    return { canceled: !openPath, filePaths: openPath ? [openPath] : [] };
  };
  dialog.showSaveDialog = async () => ({ canceled: !savePath, filePath: savePath });
}

function prepareFiles() {
  track = { path: file('离线探针.wav'), title: '离线探针', artist: '本机', duration: 24, source: 'local' };
  fs.writeFileSync(track.path, wave());
  fs.writeFileSync(track.path.replace(/\.wav$/, '.lrc'), '[00:00.00]离线测试歌词\n[00:03.00]下一句\n');
  photo = file('本机背景.png');
  otherPhoto = file('另一本机背景.png');
  for (const target of [photo, otherPhoto]) fs.copyFileSync(path.join(__dirname, 'demo.png'), target);
  for (const [format, target] of Object.entries(fonts)) fs.writeFileSync(target, Buffer.from(fontSamples[format], 'base64'));
  fs.writeFileSync(path.join(profile, 'library.json'), json([track]));
  fs.writeFileSync(path.join(profile, 'settings.json'), json({
    theme: 'dark', globalKeys: false, autoCheckUpdate: false, autoSyncDirs: false, volume: .15,
    closeAction: 'exit', playlist: [{ ...track, id: track.path }]
  }));
}

function mockNativePlayback() {
  const result = () => ({ ok: true });
  const handlers = {
    'excl:status': () => ({ ok: true, available: true }), 'excl:devices': () => ({ ok: true, devices: [] }),
    'excl:load': (_e, args) => ({ ok: true, pos: args.seekTo, duration: 24, hwRate: 48000, hwBits: 16 }),
    'excl:pause': result, 'excl:play': result, 'excl:stop': result,
    'excl:volume': result, 'excl:clear-next': result,
    'excl:telemetry': (_e, enabled) => { telemetryCalls.push(enabled); return result(); }
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }
}

async function probeLayout() {
  const buttons = await js(`$$('.bar button, .stage button, .ctrl button').map(el => el.id)`);
  check('主界面按钮清单与本地曲库入口符合基线', isDeepStrictEqual(buttons, stageButtons)
    && await js("plSources()[0].name === '本地曲库'"), buttons);
  await click('#btnSet');
  check('侧栏保持五个分区', isDeepStrictEqual(await js("$$('#setNav button[data-sec]').map(el => el.dataset.sec)"), sections));
  for (const id of sections) {
    await click(`#setNav button[data-sec="${id}"]`);
    check('切换到设置分区 ' + id, await js(`$('#setNav [aria-current]').dataset.sec === ${json(id)}
      && $$('.set-pane.active').length === 1 && $('.set-pane.active').dataset.pane === ${json(id)}`));
  }
  await js("$('#setNav .on').focus(); showSettingsPane('secTheme'); void 0");
  check('脚本切页撤掉旧侧栏按钮焦点', await js("!$('#setNav [data-sec=secAbout]').matches(':focus')"));
  const [width, height] = win.getMinimumSize();
  win.setContentSize(width, height);
  await expect('最小窗口完整容纳设置分栏，外观内容独立滚动', `(() => {
    const panel = $('#dSet').getBoundingClientRect(), nav = $('#setNav').getBoundingClientRect(), body = $('#setBody');
    const area = body.getBoundingClientRect(), last = $('#segThemePreset button:last-child').getBoundingClientRect();
    return Math.abs(innerWidth - ${width}) <= 4 && Math.abs(innerHeight - ${height}) <= 4 && panel.top >= 0 && panel.left >= 0
      && panel.right <= innerWidth && panel.bottom <= innerHeight && nav.right <= area.left + 1
      && last.right <= area.right && body.scrollHeight > body.clientHeight && body.scrollWidth <= body.clientWidth;
  })()`);
}

async function probeAccountCards() {
  const account = { id: 'probe-qq', name: '离线探针的长账号名'.repeat(16), userId: '123456789', current: true };
  ipcMain.removeHandler('acc:status');
  ipcMain.handle('acc:status', () => ({ ok: true, data: { account, upstreamReady: false } }));
  ipcMain.removeHandler('acc:list');
  ipcMain.handle('acc:list', () => ({ ok: true, data: [account] }));
  await js("window.AccountPanel.mount($('#accCards')).refreshAll().then(() => undefined)");
  await input('rngFontScale', 125);
  await click('#setNav [data-sec=secAcc]');
  await js("$('.acccard[data-p=qqapp] .qrwrap').classList.add('show'); void 0");
  for (const mode of ['dark', 'light']) {
    await click('#setNav [data-sec=secTheme]');
    await click('#segTheme [data-t=' + mode + ']');
    await click('#setNav [data-sec=secAcc]');
    const layout = await js(String.raw`(() => {
      const mount = $('#accCards'), [qq, kugou] = mount.children, body = $('#setBody');
      const cards = [qq, kugou].map(card => {
        const rect = card.getBoundingClientRect(), style = getComputedStyle(card);
        const contrastOnWhite = el => {
          const [r, g, b, alpha = 1] = getComputedStyle(el).color.match(/[\d.]+/g).map(Number);
          const hex = '#' + [r,g,b].map(c => Math.round(c * alpha + 255 * (1 - alpha)).toString(16).padStart(2, '0')).join('');
          return contrast(hex, '#ffffff');
        };
        const text = '.acctitle-name, .acctitle-tag, .line .k, .line small, .line .v, .authrow button, .qrhelp, '
          + '.qracts button, .acc-name, .acc-sub, .acc-rowacts button, .acc-coming-t, .acc-coming small';
        return {
          provider: card.dataset.p, top: rect.top, bottom: rect.bottom,
          white: style.backgroundColor === 'rgb(255, 255, 255)', radius: parseFloat(style.borderTopLeftRadius),
          contrast: Math.min(...$$(text, card).map(contrastOnWhite)),
          padded: ['.acctitle', '.line', '.authrow', '.qrwrap', '.acc-list', '.acc-coming'].every(sel => {
            const el = $(sel, card);
            if (!el) return true;
            const cs = getComputedStyle(el);
            return parseFloat(cs.paddingLeft) >= 14 && cs.paddingRight === cs.paddingLeft;
          }),
          inBounds: rect.left >= body.getBoundingClientRect().left && rect.right <= body.getBoundingClientRect().right
            && card.scrollWidth <= card.clientWidth
        };
      });
      return { cards, gap: cards[1].top - cards[0].bottom, bodyFits: body.scrollWidth <= body.clientWidth,
        hasAccount: !!$('.acc-row', qq), statusNoWrap: getComputedStyle($('.accstate', qq)).whiteSpace === 'nowrap',
        separate: !mount.classList.contains('group') && mount.children.length === 2 && document.body.dataset.theme === ${json(mode)} };
    })()`);
    check('最小窗口的' + (mode === 'dark' ? '深色' : '浅色') + '主题中，两张白卡独立、有间距且文字对比度达标',
      layout.separate && layout.gap >= 14 && layout.bodyFits && layout.hasAccount && layout.statusNoWrap
        && layout.cards.map(card => card.provider).join() === 'qqapp,kugou'
        && layout.cards.every(card => card.white && card.radius > 0 && card.padded && card.inBounds && card.contrast >= 4.5), layout);
  }
  await js("$('.acccard[data-p=qqapp] .qrwrap').classList.remove('show'); void 0");
  await click('#setNav [data-sec=secTheme]');
  await click('#segTheme [data-t=dark]');
  await input('rngFontScale', 100);
}

async function pickFont(filePath) {
  openPath = filePath;
  await click('#btnThemeFontPick');
  await expect('已挂载本机字体 ' + path.basename(filePath), importedFont(filePath));
}

async function reloadRenderer() {
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload();
  await loaded;
}

async function probeFonts() {
  const readFonts = await js(`Promise.all(${json(Object.values(fonts))}.map(async filePath => {
    const { ok, name, bytes } = await api.readThemeFont(filePath);
    return { ok, name, binary: bytes instanceof Uint8Array, bytes: bytes && Array.from(bytes) };
  }))`);
  check('字体 IPC 返回中文文件名和原始二进制', Object.keys(fonts).every((format, i) => {
    const result = readFonts[i];
    return result.ok && result.name === path.basename(fonts[format]) && result.binary
      && Buffer.from(result.bytes).equals(Buffer.from(fontSamples[format], 'base64'));
  }), readFonts.map(({ bytes, ...info }) => info));

  const notFont = file('不是字体.txt'), badFont = file('伪装成字体.ttf'), wrongExt = file('扩展名不匹配.woff2');
  const forged = file('伪造签名.woff2'), forgedSfnt = file('伪造字体表.ttf');
  const huge = file('超限字体.ttf'), folder = file('目录.ttf');
  fs.copyFileSync(fonts.ttf, notFont);
  fs.copyFileSync(fonts.ttf, wrongExt);
  fs.writeFileSync(badFont, '<style>body{color:red}</style>');
  fs.writeFileSync(forged, Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(60)]));
  const corrupted = fs.readFileSync(fonts.ttf);
  const head = corrupted.indexOf(Buffer.from('head'));
  corrupted.writeUInt32BE(0, corrupted.readUInt32BE(head + 8) + 12);
  fs.writeFileSync(forgedSfnt, corrupted);
  fs.copyFileSync(fonts.ttf, huge);
  fs.truncateSync(huge, 32 * 1024 * 1024 + 1);
  fs.mkdirSync(folder);
  const invalidPaths = [notFont, badFont, wrongExt, forged, forgedSfnt, huge, folder, '相对路径.ttf', file('缺失.ttf')];
  const results = await js(`Promise.all(${json(invalidPaths)}.map(filePath => api.readThemeFont(filePath)))`);
  check('字体 IPC 拒绝非字体、扩展名不匹配、伪造头部、超限、目录、相对及缺失路径',
    results.every(result => result.ok === false && !Object.hasOwn(result, 'bytes')), results);
  openPath = fonts.ttf;
  check('字体选择对话框仅列出四种支持格式', isDeepStrictEqual(await js('api.pickThemeFont()'), { ok: true, filePath: fonts.ttf })
    && openOptions.filters[0].extensions.join() === 'woff2,woff,ttf,otf');
  await input('selThemeFont', '', 'change');
  await pickFont(fonts.ttf);
  openPath = badFont;
  await click('#btnThemeFontPick');
  await expect('选择无效字体时保留已加载字体', `$('#themeFontName').textContent.includes('无法读取字体')
    && S.settings.customTheme.fontFile === ${json(fonts.ttf)} && (${faceCount}) === 1`);
  await click('#btnThemeFontClear');
  await expect('清除导入字体时卸载并回退到系统字体', `${systemFont} && $('#btnThemeFontClear').disabled
    && $('#themeFontName').textContent === '未导入字体' && S.settings.customTheme.fontFile === ''`);

  await pickFont(fonts.woff2);
  await input('selThemeFont', 'Arial', 'change');
  check('选择白名单字体时卸载导入字体', await js(`(${faceCount}) === 0 && S.settings.customTheme.fontFile === ''
    && $('#aboutFont').textContent === 'Arial' && $('#btnThemeFontClear').disabled`));
  await pickFont(fonts.ttf);
  await input('selThemeFont', '', 'change');
  check('即使原设置使用系统默认，仍可从导入字体直接切回系统字体', await js(`${systemFont} && S.settings.customTheme.fontFile === ''`));
  await input('selThemeFont', 'Arial', 'change');
  await pickFont(fonts.woff2);
}

async function probeTheme() {
  for (const [preset, base] of [['oled', '#000000'], ['warm-paper', '#211a16'], ['mist', '#171f29'], ['custom', '#0b0b0e']]) {
    await segment('segThemePreset', preset);
    check('预设实时生效 ' + preset, await js(`${active('segThemePreset', preset)} && ${css('base')} === ${json(base)}`));
  }
  await segment('segThemePreset', 'warm-paper');
  await click('#segTheme [data-t=light]');
  check('预设跟随日间配色切换', await js(`${css('base')} === '#f3e8d6' && ${css('panel')} === '#fff7e9'`));
  await click('#segTheme [data-t=dark]');
  await segment('segThemePreset', 'custom');
  await input('inpThemeBase', '#161b20');
  await input('inpThemePanel', '#252d36');
  check('自定义底色与面板色同步生效', await js(`!$('#themeCustomColors').hidden
    && ${css('base')} === '#161b20' && ${css('panel')} === '#252d36'`));
  await js("setAccent('#226699', false); void 0");
  check('封面模式使用当前封面主色', await js(`${css('ac')} === '#226699' && $('#themeFixedColor').hidden`));
  await segment('segAccentMode', 'fixed');
  await input('inpThemeAccent', '#c45386');
  await js("setAccent('#204050', false); void 0");
  check('固定主色与衍生色独立于封面变更', await js(`${css('ac')} === '#c45386' && ${css('acRgb')} === '196,83,134'
    && /^#[0-9a-f]{6}$/.test(${css('acDeep')}) && /^#[0-9a-f]{6}$/.test(${css('acInk')}) && !$('#themeFixedColor').hidden`));
  await segment('segAccentMode', 'mono');
  check('纯灰阶生效', await js(`${css('ac')} === '#808080' && $('#themeFixedColor').hidden`));
  await segment('segAccentMode', 'fixed');
  check('八种极端色在日夜模式均通过歌词双边对比度', await js(`['dark','light'].every(mode =>
    ['#000000','#ffffff','#ff0000','#00ff00','#0000ff','#ff00ff','#00ffff','#ffff00'].every(hex => {
      const ink = inkFor(hex, mode === 'dark');
      return contrast(ink, BG[mode]) >= 3 && contrast(ink, FG[mode]) >= 2;
    }))`));

  const initialSize = await js("parseFloat(getComputedStyle($('#npT')).fontSize)");
  for (const [id, value] of Object.entries({ rngGlowStrength: 125, rngThemeRadius: 20, rngLyricBlur: 73, rngFontScale: 120,
    rngBgBlur: 12, rngBgOpacity: 43 })) await input(id, value);
  await input('selThemeFont', 'Arial', 'change');
  check('圆角、光晕、模糊与字号实时应用到 CSS', await js(`${css('r')} === '20px'
    && Math.abs(+${css('acA1')} - .425) < .0001 && Math.abs(+${css('acA2')} - .225) < .0001
    && ${css('lyr-blur-mul')} === '0.73' && ${css('font-scale')} === '1.2'
    && Math.abs(parseFloat(getComputedStyle($('#npT')).fontSize) - ${initialSize} * 1.2) < .05`));
  check('字体白名单应用到界面和关于页', await js("getComputedStyle($('#btnSet')).fontFamily.startsWith('Arial') && $('#aboutFont').textContent === 'Arial'"));
  await probeFonts();
  await input('rngRhythmSize', 180);

  openPath = photo;
  await click('#btnThemeBgPick');
  await expect('本机背景图显示并应用模糊与不透明度', `(() => {
    const img = $('#bgPhotoLayer'), style = getComputedStyle(img);
    return !img.hidden && img.naturalWidth > 0 && style.pointerEvents === 'none' && style.zIndex === '0'
      && style.filter === 'blur(12px)' && style.opacity === '0.43';
  })()`);
  await click('#swLowMotion');
  check('低动效关闭背景滤镜并保留图片', await js("!$('#bgPhotoLayer').hidden && getComputedStyle($('#bgPhotoLayer')).filter === 'none'"));
  await click('#swLowMotion');
  const tooLarge = file('超过限制.png');
  const badImage = file('伪装成图片.png');
  fs.writeFileSync(tooLarge, Buffer.alloc(8 * 1024 * 1024 + 1));
  fs.writeFileSync(badImage, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const results = await js(`Promise.all(${json([tooLarge, badImage, track.path, 'relative.png'])}.map(p => api.readThemeBg(p)))`);
  check('背景 IPC 拒绝超限、伪造格式、非图片扩展名与相对路径', results.every(r => r.ok === false), results);

  const settingsFile = path.join(profile, 'settings.json');
  const persisted = await until(() => {
    const theme = read(settingsFile).customTheme;
    return theme?.bgImage === photo && theme.fontFile === fonts.woff2 && theme.rhythm.barScale === 1.8;
  });
  check('主题、本机素材和频谱倍率已落盘', persisted && isDeepStrictEqual(read(settingsFile).customTheme, await js('S.settings.customTheme')));
  await probeFreshStartup();
  await reloadRenderer();
  await expect('重载后主题、CSS、字体和外观控件恢复', `S.settings?.customTheme.bgImage === ${json(photo)}
    && ${css('r')} === '20px' && ${active('segThemePreset', 'custom')} && $('#selThemeFont').value === 'imported'
    && ${importedFont(fonts.woff2)} && ${css('rhy-bar-scale')} === '1.8' && $('#rngRhythmSize').nextElementSibling.value === '180%'`);
  await click('#btnSet');

  const exportedPath = file('导出.nckik-theme.json');
  savePath = exportedPath;
  await click('#btnThemeExport');
  await expect('设置内导出主题成功', "$('#themeStatus').textContent === '主题已导出'");
  const exported = read(exportedPath);
  check('主题文件保存版本、外观和频谱倍率，去除本机路径与字体内容', exported.schema === 'nckik-theme'
    && exported.appVersion === app.getVersion() && exported.theme.accentColor === '#c45386'
    && exported.theme.rhythm.barScale === 1.8 && hasNoLocalAssets(exportedPath, exported.theme), exported);
  const silentPath = file('静默.nckik-theme.json');
  check('主题导出与导入支持显式绝对路径', (await js(`api.exportTheme({ filePath: ${json(silentPath)} })`)).ok
    && (await js(`api.importTheme({ filePath: ${json(silentPath)} })`)).filePath === silentPath);

  openPath = file('无效.nckik-theme.json');
  fs.writeFileSync(openPath, '{');
  const invalid = await js(`api.importTheme({ filePath: ${json(openPath)} })`);
  check('拒绝无效 JSON', !invalid.ok && /JSON/.test(invalid.error), invalid);
  for (const tampered of [{ fontFamily: 'Arial; color:red' }, { customBase: 'var(--injected)' }, { bgImage: photo },
    { fontFile: fonts.ttf }, { fontFile: 'url(file:///字体.ttf)' }, { rhythm: { barScale: 3 } }]) {
    fs.writeFileSync(openPath, json({ ...exported, theme: { ...exported.theme, ...tampered } }));
    const invalid = await js(`api.importTheme({ filePath: ${json(openPath)} })`);
    check('严格拒绝主题字段 ' + Object.keys(tampered)[0], !invalid.ok && !!invalid.error, invalid);
  }
  await probeUnavailableFont();
  openPath = file('有效.nckik-theme.json');
  fs.writeFileSync(openPath, encodeThemeFile({ preset: 'warm-paper', radius: 9, fontFamily: 'Segoe UI', rhythm: { barScale: .77 } }, '1.6.0'));
  await click('#btnThemeImport');
  await expect('合法主题经设置导入并实时应用', `$('#themeStatus').textContent === '主题已导入'
    && ${active('segThemePreset', 'warm-paper')} && ${css('r')} === '9px' && $('#bgPhotoLayer').hidden
    && S.settings.customTheme.fontFile === '' && (${faceCount}) === 0 && ${css('rhy-bar-scale')} === '0.77'
    && $('#rngRhythmSize').nextElementSibling.value === '77%'`);
  await pickFont(fonts.ttf);
  await click('#btnThemeReset');
  check('一键恢复默认外观', isDeepStrictEqual(await js('S.settings.customTheme'), DEFAULT_CUSTOM_THEME)
    && await js(`${css('base')} === '#0b0b0e' && ${css('font-scale')} === '1' && $('#selThemeFont').value === ''
      && ${systemFont} && $('#rngRhythmSize').nextElementSibling.value === '100%'`));
}

function hasNoLocalAssets(filePath, theme) {
  const exported = fs.readFileSync(filePath, 'utf8');
  return ['bgImage', 'fontFile', 'fontBytes'].every(key => !Object.hasOwn(theme, key))
    && [photo, otherPhoto, ...Object.values(fonts)].every(local => !exported.includes(path.basename(local)))
    && Object.values(fontSamples).every(sample => !exported.includes(sample));
}

async function probeFreshStartup() {
  const flags = app.commandLine.hasSwitch('no-sandbox') ? ['--no-sandbox'] : [];
  const { stdout, stderr } = await execFileAsync(process.execPath, [...flags, __filename, '--probe-font-restart', tmp],
    { timeout: 22_000, windowsHide: true });
  check('新 Electron 进程从落盘配置恢复导入字体及频谱倍率', stdout.includes('启动恢复确认'), { stdout, stderr });
}

async function probeUnavailableFont() {
  const unavailable = fonts.woff2, original = unavailable + '.origin';
  fs.renameSync(unavailable, original);
  try {
    for (const mode of ['缺失', '损坏']) {
      if (mode === '损坏') fs.writeFileSync(unavailable, 'wOF2');
      await reloadRenderer();
      await expect('重载时字体文件' + mode + '，回退系统字体并支持清除', `${systemFont}
        && S.settings.customTheme.fontFile === ${json(unavailable)} && !$('#btnThemeFontClear').disabled
        && $('#themeFontName').textContent.includes('无法加载字体')`);
    }
  } finally {
    if (fs.existsSync(unavailable)) fs.unlinkSync(unavailable);
    fs.renameSync(original, unavailable);
  }
  await click('#btnSet');
  await pickFont(unavailable);
}

async function probeBackup() {
  openPath = photo;
  await click('#btnThemeBgPick');
  await expect('导出备份前已选本机图片', `S.settings.customTheme.bgImage === ${json(photo)}`);
  await pickFont(fonts.woff2);
  await segment('segThemePreset', 'mist');
  await segment('segRhythmStyle', 'ring');
  await input('rngRhythmIntensity', 1.32);
  await input('rngRhythmSmooth', .86);
  await input('rngRhythmSize', 165);
  await click('#swRhythm');
  savePath = file('备份.nckik-backup.json');
  await click('#setNav [data-sec=secCache]');
  await click('#btnBackupExport');
  await expect('设置内导出备份成功', "$('#backupStatus').textContent.includes('已导出')");
  const { customTheme } = read(savePath).settings;
  check('备份包含主题与律动设置，剥离本机路径和字体内容', customTheme.preset === 'mist' && hasNoLocalAssets(savePath, customTheme)
    && isDeepStrictEqual(customTheme.rhythm, { enabled: true, style: 'ring', intensity: 1.32, smoothing: .86, barScale: 1.65 }), customTheme);
  for (const [mode, button] of [['merge', 'Merge'], ['overwrite', 'Overwrite']]) {
    await click('#setNav [data-sec=secTheme]');
    await click('#btnThemeReset');
    openPath = otherPhoto;
    await click('#btnThemeBgPick');
    await expect('设置导入前更换为另一张本机背景', `S.settings.customTheme.bgImage === ${json(otherPhoto)}`);
    await pickFont(fonts.ttf);
    openPath = savePath;
    await click('#setNav [data-sec=secCache]');
    await click('#btnBackupImport');
    await expect('备份进入导入确认', "!$('#backupImportBox').hidden");
    await click('#btnBackup' + button);
    await expect('备份' + (mode === 'merge' ? '合并' : '覆盖') + '后立即更新外观与律动控件', `
      ${active('segThemePreset', 'mist')} && ${css('base')} === '#171f29' && ${active('segRhythmStyle', 'ring')}
      && $('#swRhythm').getAttribute('aria-checked') === 'true' && $('#rngRhythmIntensity').value === '1.32'
      && $('#rngRhythmSmooth').value === '0.86' && $('#rngRhythmSize').nextElementSibling.value === '165%'
      && ${css('rhy-bar-scale')} === '1.65' && S.settings.customTheme.bgImage === ${json(mode === 'merge' ? otherPhoto : '')}
      && (${mode === 'merge' ? importedFont(fonts.ttf) : systemFont + " && S.settings.customTheme.fontFile === ''"})`);
    const localTheme = read(path.join(profile, 'settings.json')).customTheme;
    check('备份' + (mode === 'merge' ? '合并保留' : '覆盖清空') + '磁盘中的本机素材', mode === 'merge'
      ? localTheme.fontFile === fonts.ttf && localTheme.bgImage === otherPhoto
      : localTheme.fontFile === '' && localTheme.bgImage === '');
  }
  await click('#setNav [data-sec=secTheme]');
  await click('#btnThemeReset');
}

async function probeRhythm() {
  const sleeping = `!rhythm.frame && !document.body.dataset.rhythm && +${css('rhy-glow')} === 0 && +${css('rhy-bass')} === 0`;
  await js('void playAt(0)');
  await expect('默认关闭时真实混音播放，未创建 AudioContext', "audio.currentTime > .1 && !pbPaused() && !rhythm.context && !rhythm.frame");
  await click('#swRhythm');
  await expect('混音分析器由真实 WAV 驱动氛围呼吸', `rhythm.backend === 'shared' && rhythm.analyser?.fftSize === 256
    && rhythm.context.state === 'running' && document.body.dataset.rhythm === 'ambient' && +${css('rhy-glow')} > .05`);
  await segment('segRhythmStyle', 'bars');
  const hasBars = `(() => {
    const { canvas } = rhythm.pen;
    const scratch = window.__probeRhyScratch ||= document.createElement('canvas');
    scratch.width = canvas.width; scratch.height = canvas.height;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, scratch.width, scratch.height);
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(0, 0, scratch.width, scratch.height).data.some((v, i) => i % 4 === 3 && v > 0);
  })()`;
  await expect('混音频谱在画布绘出细条', "document.body.dataset.rhythm === 'bars' && " + hasBars);
  const canvasGeometry = `(() => {
    const canvas = $('#rhyCanvas'), rect = canvas.getBoundingClientRect();
    return { width: rect.width, height: rect.height, pixelsWide: canvas.width, pixelsHigh: canvas.height,
      sharp: canvas.width === Math.round(rect.width * devicePixelRatio) && canvas.height === Math.round(rect.height * devicePixelRatio),
      safe: rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= $('.ctrl').getBoundingClientRect().top + 1 };
  })()`;
  await input('rngRhythmSize', 50);
  const smaller = await js(canvasGeometry);
  check('50% 滑块立即更新倍率、读数和画布像素', smaller.sharp && smaller.safe
    && await js(`${css('rhy-bar-scale')} === '0.5' && $('#rngRhythmSize').nextElementSibling.value === '50%'`), smaller);
  await input('rngRhythmSize', 180);
  const larger = await js(canvasGeometry);
  check('180% 频谱等比放大并保持清晰、避开控制栏', larger.sharp && larger.safe
    && Math.abs(larger.width / smaller.width - 3.6) < .05 && Math.abs(larger.height / smaller.height - 3.6) < .05
    && larger.pixelsWide > smaller.pixelsWide && larger.pixelsHigh > smaller.pixelsHigh
    && await js(`${css('rhy-bar-scale')} === '1.8' && $('#rngRhythmSize').nextElementSibling.value === '180%'`), { smaller, larger });
  await expect('放大后的画布仍在绘制频谱', hasBars);
  await input('rngRhythmSize', 200);
  check('200% 上限在最小窗口内避开控制栏', (await js(canvasGeometry)).safe);
  await input('rngRhythmSize', 180);
  check('拖动频谱滑块后 180% 持久化', await until(() => read(path.join(profile, 'settings.json')).customTheme.rhythm.barScale === 1.8));
  await js('window.probeRhythmSource = rhythm.source; void 0');
  await click('#swRhythm');
  await expect('关闭律动立即清空画布及 CSS，混音继续播放', `(${sleeping}) && !(${hasBars}) && !audio.paused && !rhythm.analysing`);
  await click('#swRhythm');
  await expect('再次开启复用已连接的媒体源', "rhythm.source === window.probeRhythmSource && rhythm.analysing && document.body.dataset.rhythm === 'bars'");

  await js('void toggleUsbExclusive(true)');
  await expect('切换模拟 WASAPI 独占并退出混音分析', "S.excl.active && rhythm.backend === 'exclusive' && !rhythm.analysing");
  check('独占会话请求启用遥测', await until(() => telemetryCalls.at(-1) === true), telemetryCalls);
  const packet = () => win.webContents.send('excl:event', {
    ev: 'rhythm', bass: .9, level: .7, bands: Array.from({ length: 16 }, (_, i) => (16 - i) / 16)
  });
  for (const style of ['ambient', 'bars', 'ring']) {
    await segment('segRhythmStyle', style);
    packet();
    await expect('模拟独占遥测驱动 ' + style, `document.body.dataset.rhythm === ${json(style)} && +${css('rhy-bass')} > .05
      && (${style === 'ambient' ? `+${css('rhy-glow')} > .05` : style === 'bars' ? hasBars
        : "getComputedStyle($('.rhy-ring')).display === 'block' && +getComputedStyle($('.rhy-ring')).opacity > 0"})`);
  }

  await click('#swLowMotion');
  packet();
  await expect('低动效即时归零，忽略后续遥测并关闭歌词模糊', `(${sleeping}) && +${css('lyr-blur-mul')} === 0`);
  check('低动效向主进程关闭遥测', await until(() => telemetryCalls.at(-1) === false), telemetryCalls);
  await click('#swLowMotion');
  await expect('退出低动效后恢复律动', "document.body.dataset.rhythm === 'ring'");
  await js("Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange'));");
  packet();
  await expect('document.hidden 即时停止绘制和遥测', sleeping);
  check('隐藏态向主进程关闭遥测', await until(() => telemetryCalls.at(-1) === false), telemetryCalls);
  await js("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'));");
  await expect('页面重新可见后恢复律动', "document.body.dataset.rhythm === 'ring'");
  win.hide();
  await expect('主窗口隐藏也会休眠', sleeping);
  win.showInactive();
  await expect('主窗口恢复后重新绘制', "document.body.dataset.rhythm === 'ring'");
  win.webContents.send('excl:event', { ev: 'state', playing: false });
  await expect('独占暂停停止绘制和遥测', sleeping);
  check('暂停向主进程关闭遥测', await until(() => telemetryCalls.at(-1) === false), telemetryCalls);
  check('三种律动均为不可交互的辅助装饰', await js(`['#rhyCanvas','.rhy-ring'].every(s =>
    $(s).getAttribute('aria-hidden') === 'true' && getComputedStyle($(s)).pointerEvents === 'none')
    && ${json(stageButtons)}.join() === $$('.bar button,.stage button,.ctrl button').map(b => b.id).join()`));
}

function finish(code) {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  const clean = () => {
    app.releaseSingleInstanceLock();
    try {
      if (tmp && !isRestart) {
        const resolved = fs.realpathSync(tmp);
        if (path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) || !path.basename(resolved).startsWith(prefix)) {
          throw new Error('临时目录路径校验失败');
        }
        try {
          fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
        } catch (error) {
          const sessionDir = path.join(resolved, 'chromium') + path.sep;
          const lockedSession = process.platform === 'win32' && ['EPERM', 'EBUSY'].includes(error.code)
            && typeof error.path === 'string' && path.resolve(error.path).startsWith(sessionDir);
          if (!lockedSession) throw error;
          // Chromium 退出后才释放部分缓存文件，应用配置可先删掉。
          fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
        }
      }
    } catch (error) {
      console.error('临时目录清理失败：' + error.message);
      code = 2;
    }
    console.log(`通过 ${passed} 项，退出码 ${code}`);
    app.exit(code);
  };
  if (!app.isReady()) { clean(); return; }
  const forced = setTimeout(() => {
    code = 2;
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    clean();
  }, 5500);
  app.once('will-quit', event => {
    event.preventDefault();
    clearTimeout(forced);
    setImmediate(clean);
  });
  app.quit();
}

async function run() {
  watchdog = setTimeout(() => { console.error('离线端到端探针超时'); finish(2); }, 90_000);
  prepare();
  app.on('browser-window-created', (_event, window) => {
    win = window;
    window.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2 && !/Autofill|DevTools|Electron Security/.test(msg)) errors.push(msg);
    });
    window.webContents.on('render-process-gone', (_e, details) => errors.push('渲染进程退出：' + details.reason));
    window.webContents.on('preload-error', (_e, _path, error) => errors.push('预加载失败：' + error.message));
    window.webContents.on('did-fail-load', (_e, code, reason, _url, mainFrame) => {
      if (mainFrame) errors.push('页面加载失败：' + code + ' ' + reason);
    });
  });
  require('../main');
  mockNativePlayback();
  const ready = await until(() =>
    win && !win.webContents.isLoading() && win.webContents.getURL()
    && js("typeof S !== 'undefined' && S.q.length === 1 && $('#verNum').textContent === 'v1.6.0'"), 12_000);
  if (!ready) throw new Error('播放器未能启动：' + json({
    url: win?.webContents.getURL(), loading: win?.webContents.isLoading(), errors
  }));
  if (isRestart) {
    await expect('启动恢复确认', `${importedFont(fonts.woff2)}
      && ${css('rhy-bar-scale')} === '1.8' && $('#rngRhythmSize').nextElementSibling.value === '180%'`);
    check('独立启动无渲染错误', errors.length === 0, errors);
    finish(0);
    return;
  }
  check('播放器以隔离配置启动且版本为 1.6.0', app.getPath('userData') === profile);
  win.showInactive();
  await js(`(() => { const style = document.createElement('style'); style.textContent =
    '*{transition:none!important;animation:none!important}'; document.head.append(style); })()`);
  await probeLayout();
  await probeAccountCards();
  await probeTheme();
  await probeBackup();
  await probeRhythm();
  check('渲染层无 JavaScript 或资源加载错误', errors.length === 0, errors);
  finish(0);
}

if (!app) {
  console.error('请使用 Electron 运行离线端到端探针');
  process.exitCode = 2;
} else run().catch(error => {
  console.error(error.stack || error);
  finish(error instanceof ProbeFailure ? 1 : 2);
});
