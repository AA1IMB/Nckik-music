'use strict';
// 使用隔离资料和合成歌词检查实际布局，不打开用户曲库。
const { app, session, globalShortcut } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrics294-'));
process.env.NCKIK_SKIP_MIGRATION = '1';
app.setPath('userData', tmp);
app.setPath('sessionData', tmp);
globalShortcut.register = () => true;
let win;
app.on('browser-window-created', (_, w) => {
  win ||= w;
  w.show = () => {};
  w.setSkipTaskbar(true);
  w.webContents.setBackgroundThrottling(false);
});
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest(
  { urls: ['http://*/*', 'https://*/*'] }, (_, cb) => cb({cancel: true})));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = code => win.webContents.executeJavaScript(code, true);
async function checkCenter(index) {
  await wait(850);
  const [active, height, error] = await js(`(() => {
    const col = $('.lyrcol').getBoundingClientRect();
    const row = $('.ln.on').getBoundingClientRect();
    return [S.lastLy, col.height, (row.top + row.bottom - col.top - col.bottom) / 2];
  })()`);
  console.log('歌词行', active, '中线偏差', error);
  if (Math.abs(error) >= 1.5) console.log(await js(`[
    $('.lyrcol').clientHeight, $('#lnInner').offsetTop, $('#lnInner').style.transform,
    $('.ln.on').offsetTop, $('.ln.on').offsetHeight, getComputedStyle($('.ln.on')).transform,
    $('.ln.on').getAnimations().map(a=>[a.currentTime,a.playState])
  ]`));
  assert.equal(active, index);
  assert.ok(height > 0 && Math.abs(error) < 1.5);
}
async function checkButton(id, hover) {
  const dbg = win.webContents.debugger;
  const {root} = await dbg.sendCommand('DOM.getDocument');
  const {nodeId} = await dbg.sendCommand('DOM.querySelector', {nodeId:root.nodeId, selector:id});
  const color = () => js(`getComputedStyle($('${id}')).backgroundColor`);
  const clear = 'rgba(0, 0, 0, 0)';
  assert.equal(await color(), clear);
  await dbg.sendCommand('CSS.forcePseudoState', {nodeId, forcedPseudoClasses:['hover']});
  await wait(250);
  const bg = await color();
  assert.notEqual(bg, clear);
  if (hover) assert.equal(bg, hover);
  await dbg.sendCommand('CSS.forcePseudoState', {nodeId, forcedPseudoClasses:[]});
  await wait(250);
  assert.equal(await color(), clear);
  return bg;
}
async function run() {
  require('../main.js');
  for (let n = 0; n < 100; n++) {
    if (win && !win.webContents.isLoading() && await js('typeof S !== "undefined" && !!S.settings').catch(() => false)) break;
    await wait(150);
  }
  await wait(600);
  // 保持合成动画时钟运行，不抢占焦点。加载歌词后立即跳到中间一行。
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  await wait(350);
  await js(`
    $('.app').classList.remove('no-lyr');
    const sample = Array.from({length:10}, (_,i) => '[00:0'+i+'.00]' + (i===5?'折行测试'.repeat(12):'第'+i+'行')).join('\\n');
    showPlaybackLyrics({path:'sample.wav'}, {text:sample}, loadSeq, false);
    updateLyric(5.1);`);
  await checkCenter(5);
  await js("S.lnNodes[1].style.paddingBottom='45px'");
  await checkCenter(5);
  await js('updateLyric(6.1); updateLyric(7.1)');
  await checkCenter(7);
  win.setSize(1024, 700);
  await checkCenter(7);
  await js('updateLyric(9.1)');
  await checkCenter(9);
  await js('updateLyric(0.1)');
  await checkCenter(0);
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('DOM.enable');
  await dbg.sendCommand('CSS.enable');
  for (const tone of ['dark','light']) {
    for (const mini of [false,true]) {
      await js(`document.body.dataset.tone='${tone}'; document.body.classList.toggle('mini', ${mini})`);
      await wait(300);
      const bg = await checkButton(mini ? '#miniPrev' : '#btnPrev');
      await checkButton(mini ? '#miniPlay' : '#btnPlay', bg);
      console.log(tone, mini ? '迷你' : '主界面', bg);
    }
  }
  dbg.detach();
}
run().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
