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
      if (q === '重复') return { ok:true, tracks:Array.from({ length:18 }, (_,i) => ({
        path:channel === 'bil:search' ? 'bil:BV1234567890:0' : 'ne:99', netId:99,
        title:'重复曲目'.repeat(30), artist:'示例', album:'版本' + i, albumId:99
      })) };
      return { ok:true, tracks:['现场版','录音室版'].map((album,i) =>
        ({ path:channel.slice(0,3) + (i+1), title:q, artist:'示例', album })) };
    });
  }
  ipcMain.removeHandler('ne:album');
  ipcMain.handle('ne:album', (_, id) => ({ok:true, id, total:1, tracks:[
    { path:'ne:99', netId:99, title:'测试', artist:'示例', albumId:id }
  ]}));
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  win.setSize(1100,700);
  await wait(200);
  await js(`
    openDrawer($('#dLib'));
    $('#searchSources [value=bilibili]').click();
    $('#searchSources [value=netease]').click();
    $('#openMulti').click();
    const searchInput = $('#q');
    const sendSearch = value => {
      searchInput.value = value;
      searchInput.dispatchEvent(new Event('input', {bubbles:true}));
      searchInput.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
    };
    sendSearch('未选择');`);
  await wait(100);
  assert.equal(calls.length, 0);
  await js("$('#searchSources [value=netease]').click(); $('#searchSources [value=bilibili]').click(); sendSearch('旧词'); sendSearch('新词')");
  await wait(220);
  assert.equal(await js("$$('.multi-row').length"), 2);
  await js("$('.source-results section:last-child button').click()");
  await wait(800);
  const text = await js("$('.source-results').textContent");
  assert.ok(!text.includes('旧词') && text.includes('录音室版') && text.includes('现场版'));
  assert.equal(await js("$$('.multi-row').length"),4);
  assert.equal(calls.length,5);
  assert.equal(await js("$('#openMulti').getAttribute('aria-checked')"),'true');
  assert.equal(await js("$('.multi-row button').getBoundingClientRect().width > 30"),true);
  await js("$('.multi-row button:last-child').click()");
  assert.equal(await js("S.settings.playlist.some(t => t.sourceLocked)"),true);
  await js("$('#pinLibrary').click()");
  assert.equal(await js("libraryPinned && !libraryDocked && $('#scrim').classList.contains('show')"),true);
  win.setSize(1440,900);
  await wait(400);
  const dockVisible = `libraryDocked && $('#dLib').classList.contains('show') &&
    !$('#scrim').classList.contains('show') &&
    $('#dLib').getBoundingClientRect().right <= $('.app').getBoundingClientRect().left &&
    $('.ctrl').getBoundingClientRect().right <= innerWidth &&
    $('.stage').getBoundingClientRect().bottom <= $('.ctrl').getBoundingClientRect().top + 1`;
  assert.equal(await js(dockVisible),true);
  await js("closeDrawers(); $('#btnSet').click()");
  assert.equal(await js("$('#dSet').classList.contains('show') && $('#scrim').classList.contains('show')"),true);
  await js("closeDrawers(); sendSearch('重复')");
  assert.equal(await js(dockVisible),true);
  await wait(200);
  await js(`
    const group2 = $('.source-results section:last-child');
    group2.querySelector(':scope > button').click();
    const targetAlbum = group2.querySelectorAll('.multi-row')[9].children[1];
    targetAlbum.scrollIntoView({block:'center', behavior:'instant'});
    const beforeBrowse = JSON.stringify([S.settings.playlist,S.i,S.stats]);
    const oldCount = S.settings.playlist.length;
    targetAlbum.focus();
    targetAlbum.click();
  `);
  await wait(250);
  assert.equal(await js("$('#artistName').textContent"),'版本9');
  assert.equal(await js("JSON.stringify([S.settings.playlist,S.i,S.stats]) === beforeBrowse"),true);
  await js("$('#artistSongs [data-operation=next]').click()");
  win.setSize(860,560);
  await wait(180);
  assert.equal(await js("!libraryDocked && libraryPinned && $('#scrim').classList.contains('show')"),true);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
  win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await wait(300);
  assert.equal(await js("!$('#artistPanel').open && document.activeElement === targetAlbum && targetAlbum.closest('.search-selected') != null"),true);
  assert.equal(await js(`(() => {
    const viewport = $('#dLib .dr-body').getBoundingClientRect();
    const rect = targetAlbum.getBoundingClientRect();
    return rect.top >= viewport.top && rect.bottom <= viewport.bottom && rect.width > 0;
  })()`),true);
  assert.equal(await js("group2.querySelectorAll('.multi-row').length"),12);
  assert.equal(await js("$('#q').value"),'重复');
  assert.equal(await js("S.settings.playlist.length === oldCount+1 && S.settings.playlist.some(t => t.id.startsWith('bil:') && t.sourceLocked)"),true);
  assert.equal(calls.filter(([,q]) => q === '重复').length,2);
  await js("sendSearch('旧词'); PersonalMusic.accountChanged('net')");
  await wait(750);
  assert.equal(await js("$$('.multi-row').length"),0);
  await js("$('#openMulti').click(); setSource('net'); sendSearch('重复')");
  await wait(250);
  await js(`
    const singleAlbum = $('#libList [data-result-index="11"] [data-search-album]');
    singleAlbum.scrollIntoView({block:'center',behavior:'instant'});
    singleAlbum.click();
  `);
  await wait(180);
  assert.equal(await js("$('#artistName').textContent"),'版本11');
  win.setSize(1400,880);
  await js("$('#artistClose').click()");
  await wait(500);
  assert.equal(await js("document.activeElement === singleAlbum && $('#q').value === '重复'"),true);
  assert.equal(calls.filter(([,q]) => q === '重复').length,3);
  assert.equal(await js(dockVisible),true);
  await js("$('#pinLibrary').click()");
  assert.equal(await js("!libraryDocked && localStorage.getItem('library.pinned') === 'false'"),true);
  await js("PersonalMusic.accountChanged('net'); closeDrawers(); openStatsModal()");
  assert.equal(await js("S.ne.items.length"),0);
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
  await js("setLibraryPin(true)");
  const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload();
  await reloaded;
  for (let i = 0; i < 40 && !await js("typeof libraryDocked !== 'undefined' && libraryDocked"); i++) await wait(100);
  assert.equal(await js(dockVisible),true);
  await wait(800);
  // 全屏复用原有控制栏，进度条随封面居中，右侧歌词不再为页脚留空。
  await js(`
    S.lyrics = Array.from({length:11}, (_,i) => ({ t:i*20, text:'布局测试 · 第 ' + (i+1) + ' 行' }));
    renderLyrics();
    updateLyric(pbTime());
    applyFs(true);
  `);
  const fullscreenLayout = `(() => {
    const bounds = selector => $(selector).getBoundingClientRect();
    const art = bounds('.cover-art'), lyrics = bounds('.lyrcol'), controls = bounds('.ctrl');
    const active = S.lnNodes[S.lastLy]?.getBoundingClientRect();
    return active && Math.abs(active.top + active.height/2 - lyrics.top - lyrics.height/2) < 2 &&
      !libraryDocked && libraryPinned && !$('#scrim').classList.contains('show') &&
      Math.abs(art.left+art.width/2-controls.left-controls.width/2) < 1 &&
      art.bottom <= bounds('.meta').top && bounds('.meta').bottom <= controls.top + 1 &&
      Math.abs(bounds('#btnPlay').left+bounds('#btnPlay').width/2-art.left-art.width/2) < 1 &&
      controls.right < lyrics.left && controls.bottom <= innerHeight && art.top >= 0 &&
      lyrics.height >= innerHeight*.9 && trackW === $('#scrub').clientWidth &&
      bounds('#btnPlay').width > 0 && bounds('#btnDev').right <= controls.right + 1;
  })()`;
  await wait(650);
  assert.equal(await js(fullscreenLayout),true);
  win.setSize(860,560);
  await wait(400);
  assert.equal(await js(fullscreenLayout),true);
  await js("applyFs(false)");
  win.setSize(1300,560);
  await wait(350);
  assert.equal(await js(dockVisible),true);
  assert.equal(await js(`$('.cover-art').getBoundingClientRect().right < $('.lyrcol').getBoundingClientRect().left &&
    $('.ctrl').getBoundingClientRect().bottom <= innerHeight + 1`),true);
  await js("$('#dLib [data-close]').click()");
  assert.equal(await js("!libraryPinned && !$('#dLib').classList.contains('show')"),true);
  console.log('通过固定侧栏、重启恢复、搜索重试、单源与多源重复行定位、缩放、入队、账号隔离和统计筛选检查');
}
run().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
