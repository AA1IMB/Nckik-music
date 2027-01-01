'use strict';
// 使用隔离资料和模拟响应检查多源搜索和统计，不打开用户曲库。
const { app, session, globalShortcut } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'discovery294-'));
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
async function run() {
  require('../main.js');
  for (let n = 0; n < 100; n++) {
    if (win && !win.webContents.isLoading() && await js('typeof S !== "undefined" && !!S.settings').catch(() => false)) break;
    await wait(150);
  }
  await wait(600);
  const { ipcMain } = require('electron');
  const calls = [];
  let failed = false;
  for (const channel of ['ne:search', 'bil:search']) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (_, { q }) => {
      calls.push([channel, q]);
      if (q === '旧词') await wait(650);
      if (channel === 'bil:search' && q === '新词' && !failed) {
        failed = true;
        return { ok:false };
      }
      return { ok:true, tracks:['现场版','录音室版'].map((album,i) =>
        ({ path:channel.slice(0,3) + (i+1), title:q, artist:'示例', album })) };
    });
  }
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  await js(`
    $('#openMulti').click();
    const searchInput = $('#multiSearch form input');
    const sendSearch = value => {
      searchInput.value = value;
      searchInput.dispatchEvent(new Event('input', {bubbles:true}));
      $('#multiSearch form').requestSubmit();
    };
    $('#multiSearch [value=netease]').click();
    sendSearch('单选');`);
  await wait(100);
  assert.equal(calls.length, 0);
  await js("$('#multiSearch [value=bilibili]').click(); sendSearch('旧词'); sendSearch('新词')");
  await wait(220);
  assert.equal(await js("$$('.multi-row').length"), 2);
  await js("$('.source-results section:last-child button').click()");
  await wait(800);
  const text = await js("$('.source-results').textContent");
  assert.ok(!text.includes('旧词') && text.includes('录音室版') && text.includes('现场版'));
  assert.equal(await js("$$('.multi-row').length"),4);
  assert.equal(calls.length,5);
  await js("$('#multiSearch').close(); openStatsModal()");
  await wait(320);
  const fixture = require('../core/fixtures/daily-294.json');
  await js(`S.stats = statsCore.normalizeStatsStore(${JSON.stringify(fixture)});
    statsUi.hiddenTracks.add('ne:3'); renderStatsModal();
    showStatsDay('2026-12-31');`);
  await wait(120);
  assert.match(await js("$('#dayRows').textContent"), /2 次有效播放/);
  await js("$('#statsDevice').value='windows'; $('#statsDevice').dispatchEvent(new Event('change'))");
  assert.match(await js("$('#dayRows').textContent"), /当天没有/);
  await js("$('#dayPrev').click()");
  assert.match(await js("$('#dayRows').textContent"), /1 次有效播放/);
  assert.equal(await js('statsUi.heatCells.length'),84);
  assert.equal(await js(`statsUi.device='here';
    deviceEvents([{id:statsOrigin()+'1'}, {id:'win_other_1'}, {id:'win_1'}]).length`),1);
  console.log('通过多源搜索授权、连续改词、单源重试、版本区分和统计筛选检查');
}
run().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
