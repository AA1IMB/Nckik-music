'use strict';
/**
 * 探针：品牌、系统字体栈、设置分栏和打包内容
 * ---------------------------------------------------------------------------
 * 检查应用名称和控件字体、在最小窗口验证设置分栏并截图，
 * 有打包产物时检查 app.asar 的内容。
 */
const { app } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const root = path.join(__dirname, '..');
const shots = process.env.NCKIK_BRAND_SHOTS || path.join(root, 'screenshots');
const dist = process.env.NCKIK_BRAND_DIST || path.join(root, 'dist');
// 探针必须隔离：绝不把本机旧配置搬进测试环境
process.env.NCKIK_SKIP_MIGRATION = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ymp-brand-'));
app.setPath('userData', tmp);
// 迁移守卫：阻止 main.js 把本机旧数据搬进探针环境
fs.writeFileSync(path.join(tmp, 'library.json'), '[]');

const logPath = path.join(root, 'demo', 'probe-brand.log');
fs.writeFileSync(logPath, '');
const log = (...a) => {
  const line = a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  fs.appendFileSync(logPath, line + '\n');
  try { console.log(line); } catch {}
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 8000, step = 120) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(step); }
  return false;
}
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
};

let win = null;
const errors = [];
app.on('browser-window-created', (_e, w) => {
  win = w;
  w.webContents.on('console-message', (_ev, lvl, msg) => {
    if (lvl >= 2 && !/Autofill|DevTools/.test(msg)) errors.push(msg);
  });
});

(async () => {
  require(path.join(root, 'main.js'));
  const js = code => win.webContents.executeJavaScript(code, true);
  await waitFor(() => !!win && !win.webContents.isLoading());
  win.showInactive();
  await waitFor(() => win.isVisible(), 6000);
  await sleep(900);
  await js(`(() => { const s = document.createElement('style'); s.textContent = '*{transition:none!important;animation-duration:0s!important}'; document.head.appendChild(s); })()`);

  log('=== 1. 名称 ===');
  const title = await js(`document.title`);
  const winTitle = await new Promise(r => { try { r(win.getTitle()); } catch { r(''); } });
  log('  ', JSON.stringify({ title, winTitle }));
  ok('页面 <title> 已更名', title.includes("Nckik′s music"), title);
  ok('窗口标题已更名', winTitle.includes("Nckik′s music"), winTitle);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  ok('打包产品名使用 ASCII', pkg.build.productName === "Nckik's music", pkg.build.productName);
  ok('关于页有「名称」行', await js(`[...document.querySelectorAll('.group .line')].some(l => { const k = l.querySelector('.k'), v = l.querySelector('.v'); return k && v && k.textContent.trim() === '名称' && v.textContent.includes("Nckik′s music"); })`));
  ok('没有残留旧名称（云音乐 ≠ 网易云）', await js(`(() => { try { return !document.body.innerText.split('网易云').join('').includes('云音乐'); } catch { return false; } })()`));

  log('\n=== 2. 系统字体 ===');
  ok('无过渡苹方字体资产', !fs.existsSync(path.join(root, 'assets', 'fonts', 'PingFangSC-Medium.woff2')));
  await js(`document.fonts.ready.then(() => true)`);
  const font = await js(`(() => {
    const probe = s => { const el = document.querySelector(s); return el ? getComputedStyle(el).fontFamily : '(missing)'; };
    return {
      bundledPingFang: [...document.fonts].some(face => /PingFang/i.test(face.family)),
      ui: getComputedStyle(document.body).getPropertyValue('--font-ui').trim(),
      sys: getComputedStyle(document.body).getPropertyValue('--font-sys').trim(),
      body: probe('body'),
      button: probe('#btnPlay'),
      input: probe('#q'),
      ghost: probe('.ghost'),
      tag: probe('#btnPl')
    };
  })()`);
  log('  ', JSON.stringify(font));
  const isSystemStack = value => /^["']?(Microsoft YaHei UI|Segoe UI)["']?\s*,/.test(value) && !/PingFang/i.test(value);
  const canonicalStack = value => value.split(',').map(name => name.trim().replace(/^["']|["']$/g, '')).join(',');
  ok('未注册或加载苹方字体', !font.bundledPingFang);
  ok('--font-ui 使用 --font-sys', isSystemStack(font.ui) && font.ui === font.sys, font.ui);
  for (const [key, label] of Object.entries({ body: '正文', button: '播放按钮', input: '搜索框', ghost: '操作按钮', tag: '播放列表入口' })) {
    ok(label + '使用统一系统字体栈', isSystemStack(font[key]) && canonicalStack(font[key]) === canonicalStack(font.ui), font[key]);
  }

  log('\n=== 3. 设置页截图 ===');
  win.setContentSize(860, 560);
  const atMinSize = await waitFor(() => js('Math.abs(innerWidth - 860) <= 4 && Math.abs(innerHeight - 560) <= 4'), 3000);
  await js(`openDrawer(document.querySelector('#dSet')); 0`);
  const settings = await js(`(() => {
    const box = $('#dSet').getBoundingClientRect();
    const nav = $('#setNav');
    const body = $('#setBody');
    const initial = $('#popSet .set-pane.active')?.dataset.pane;
    const sections = $$('#setNav button[data-sec]').map(button => {
      button.click();
      const shown = $$('.set-pane').filter(pane => getComputedStyle(pane).display !== 'none');
      return shown.length === 1 && shown[0].dataset.pane === button.dataset.sec
        && body.scrollWidth === body.clientWidth
        && button.classList.contains('on') && !!document.getElementById(button.dataset.sec);
    });
    $('#setNav [data-sec="secPlay"]').click();
    const navTop = nav.getBoundingClientRect().top;
    body.scrollTop = 150;
    const independentScroll = body.scrollTop > 0 && nav.getBoundingClientRect().top === navTop;
    $('#setNav [data-sec="secAbout"]').click();
    return {
      initial, sections, independentScroll, resetScroll: body.scrollTop === 0,
      active: $('#popSet .set-pane.active')?.dataset.pane,
      fontText: $('#aboutFont').textContent,
      fits: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
        && Math.abs(box.left + box.right - innerWidth) <= 1 && Math.abs(box.top + box.bottom - innerHeight) <= 1
        && body.scrollWidth === body.clientWidth && Math.round(nav.getBoundingClientRect().width) === 120
    };
  })()`);
  ok('最小窗口内完整居中显示设置面板', atMinSize && settings.fits, JSON.stringify(settings));
  ok('外观默认打开，五项导航各显示一个面板', settings.initial === 'secTheme'
    && settings.sections.length === 5 && settings.sections.every(Boolean));
  ok('右栏独立滚动，切换面板复位', settings.independentScroll && settings.resetScroll);
  ok('已打开关于与更新面板', settings.active === 'secAbout' && settings.fontText === '系统默认（Microsoft YaHei UI）');
  await sleep(250);
  let captured = false;
  for (let i = 0; i < 6; i++) {
    const png = (await win.webContents.capturePage()).toPNG();
    if (png.length > 3000) {
      fs.mkdirSync(shots, { recursive: true });
      fs.writeFileSync(path.join(shots, '32-about-renamed.png'), png);
      captured = true;
      break;
    }
    await sleep(280);
  }
  ok('关于与更新截图已写入', captured);

  log('\n=== 4. 产物检查（打包目录，若已构建） ===');
  const distExe = path.join(dist, 'win-unpacked');
  const asar = path.join(distExe, 'resources', 'app.asar');
  if (fs.existsSync(asar)) {
    const asarPkg = require('@electron/asar');
    const files = asarPkg.listPackage(asar);
    ok('包内无过渡苹方字体', !files.some(f => /PingFangSC-Medium\.(woff2|ttf)$/i.test(f)));
    ok('包内无核心测试向量', !files.some(f => /[\\/]core[\\/]fixtures(?:[\\/]|$)/.test(f)));
    const html = asarPkg.extractFile(asar, 'renderer/index.html').toString();
    ok('包内 <title> 已更名', html.includes("Nckik′s music"));
    const exe = fs.readdirSync(distExe).find(f => f.endsWith('.exe') && !f.startsWith('Uninstall'));
    ok('主程序名为新产品名', exe && exe.includes("Nckik's music"), exe);
  } else {
    log('  （跳过：尚未打包）');
  }

  log('\n=== 5. 报错 ===');
  ok('渲染层无 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '));

  log('\n----------------------------------------');
  log(`通过 ${pass} 项，失败 ${fail} 项`);
  app.exit(fail ? 1 : 0);
})().catch(e => {
  log('FAIL ' + (e && e.stack || e));
  app.exit(1);
});
