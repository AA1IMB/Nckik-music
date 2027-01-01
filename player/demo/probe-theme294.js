'use strict';
// 使用隔离资料和模拟配对响应检查预览、发送和撤销，不打开用户曲库。
const { app, session, globalShortcut } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'palette294-'));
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
  const a = {id: 'test-device',name:'测试手机',savedAt:Date.now(),
    colors:{base:'#203447',panel:'#24384b',accent:'#f387bc',ticket:'a'}};
  const status=()=>({running:true,secure:true,trackCount:0,trustedDevices:[a],allowCollection:false});
  const calls=[];
  ipcMain.removeHandler('lanStream:status');
  ipcMain.handle('lanStream:status',status);
  ipcMain.removeHandler('lanStream:theme');
  ipcMain.handle('lanStream:theme',(_,body)=>{
    calls.push(body);
    if(body.action==='consume') a.colors=null;
    return status();
  });
  await js('refreshLanStream()');
  const click=label=>js(`[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`);
  const theme=()=>js('S.settings.customTheme');
  const before=await theme();
  await click('预览配色');
  assert.equal(await js("$$('.shared-colors div').length"),2);
  assert.deepEqual(await theme(),before);
  await click('应用配色');
  await wait(450);
  assert.equal((await theme()).accentColor,'#f387bc');
  await click('发送配色');
  await wait(450);
  assert.deepEqual(Object.keys(calls[1]).sort(),['accent','action','base','id','panel']);
  await click('撤销应用配色');
  assert.deepEqual(await theme(),before);
  console.log('电脑配色并排预览、确认、发送和撤销均通过');
}
run().then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)});
