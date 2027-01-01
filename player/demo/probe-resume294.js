'use strict';
// 启动时使用独立目录。无参数验证暂停，--resume 验证续听，--resume --missing 验证文件丢失。
const { app, session, globalShortcut } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume294-'));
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
  const file = path.join(tmp,'silent.wav');
  // 合成 160 秒静音，仅验证播放时钟与重复条目，不访问外部媒体。
  const wav = Buffer.alloc(44 + 160 * 32000);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  const missing = process.argv.includes('--missing');
  if (!missing) fs.writeFileSync(file,wav);
  const track = {path:file, title:'静音测试',artist:'测试', duration:160, codec:'PCM'};
  const playlist = [0,1].map(()=>({id:file,title:track.title,duration:160}));
  const auto = process.argv.includes('--resume');
  fs.writeFileSync(path.join(tmp,'library.json'),JSON.stringify([track]));
  fs.writeFileSync(path.join(tmp,'settings.json'),JSON.stringify({playlist,playMode:'shuffle',startupAutoplay:auto,radioEnabled:false,playPos:{index:1,id:file,t:83,at:Date.now()}}));
  require('../main.js');
  if (missing) {
    for (let i=0; i<100; i++) {
      if (win && !win.webContents.isLoading() && await js('typeof startupResume!=="undefined" && !!startupResume && !switchingStream').catch(()=>false)) break;
      await wait(100);
    }
    await wait(800);
    const result = await js('persistPos(true); [S.i, S.settings.playPos?.index, S.settings.playPos?.t, S.playing]');
    console.log('缺失文件', result);
    assert.deepEqual(result.slice(1),[1,83,false]);
    assert.notEqual(result[0],0);
    return;
  }
  for (let i=0;i<150;i++) {
    if (win && !win.webContents.isLoading() && await js('typeof S!=="undefined" && S.i===1 && audio.readyState>=2 && !switchingStream').catch(()=>false)) break;
    await wait(100);
  }
  const state = await js('[S.i,pbTime(),audio.paused,S.settings.playMode,S.q.length,S.settings.playPos?.t,document.querySelector("#startupAutoplay").checked]');
  console.log(state);
  assert.equal(state[0],1);
  assert.ok(Math.abs(state[1]-83)<1);
  assert.equal(state[2],!auto);
  assert.equal(state[3],'shuffle');
  assert.equal(state[4],2);
  assert.equal(state[6],auto);
  await js('audio.pause(); pbSeek(92.4)');
  await wait(450);
  const next = await js('S.settings.playPos');
  console.log(next.index,next.t);
  assert.equal(next.index,1);
  assert.ok(Math.abs(next.t-92.4)<0.1);
}
run().then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)});
