'use strict';

// 在 player 目录运行 node_modules\electron\dist\electron.exe --no-sandbox demo/probe-v23.js
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeTrackTags } = require('../main/tag-writer');
process.env.NCKIK_SKIP_MIGRATION = '1';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nckik-probe-v23-'));
app.setPath('userData', root);
app.setPath('sessionData', root);
app.commandLine.appendSwitch('disable-background-networking');
const file = path.join(root, '海边.wav');
const second = path.join(root, '第二首.wav');
const errors = [];
let win, passed = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = code => win.webContents.executeJavaScript(code, true);
const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click(); void 0');
function check(name, ok) {
  if (!ok) throw Error(name + ' ' + errors.join(' / '));
  console.log('通过', ++passed, name);
}
async function wait(name, condition) {
  for (let i = 0; i < 160; i++) {
    if (win && !win.webContents.isLoading() && win.webContents.getURL() && await js('Boolean(' + condition + ')')) {
      check(name, true);
      return;
    }
    await sleep(75);
  }
  check(name, false);
}
async function run() {
  fs.copyFileSync(path.join(__dirname, 'demo.wav'), file);
  const tracks = [{ path: file, title: '海边', artist: '周杰伦', album: '回声', trackNumber: 1, duration: 42 },
  { path: second, title: '第二首', artist: '其他', album: '星空', codec: 'PCM', bitsPerSample: 24 }];
  fs.writeFileSync(path.join(root, 'library.json'), JSON.stringify(tracks));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
    muted: true, volume: 0, autoCheckUpdate: false,
    globalKeys: false, playlist: [{ id: file, title: '海边' }]
  }));
  app.on('browser-window-created', (_, w) => {
    win ||= w;
    w.webContents.on('console-message', (_, level, message) => { if (level >= 3) errors.push(message); });
  });
  // 必须在第一次异步等待之前注册播放器协议。
  require('../main');
  const { sample } = await import('../tools/tag-samples.mjs');
  fs.writeFileSync(second, sample('wav'));
  await writeTrackTags(file, tracks[0]);
  await writeTrackTags(second, tracks[1]);
  await wait('隔离曲库加载', "typeof S !== 'undefined' && S.tracks.length === 2 && S.q.length && S.i === 0 && audio.readyState >= 1");
  win.setContentSize(860, 560);
  win.showInactive();
  await click('#btnLib');
  await wait('本地抽屉', "$('#dLib').classList.contains('show')");
  for (const [mode, selector, count] of [
    ['albums', '.group-tile', 2], ['artists', '.group-tile', 2], ['folders', '.folder-row', 1],
    ['hires', '.item', 1], ['songs', '.item', 2]
  ]) {
    await click('[data-view="' + mode + '"]');
    check(mode, await js(`$$('#dLib ${selector}').length === ${count} && $('#dLib .dr-body').scrollWidth <= $('#dLib .dr-body').clientWidth`));
    if (mode === 'albums') {
      await click('.group-tile');
      check('专辑详情与批量操作', await js("$('#localDetail').textContent.includes('批量修改') && !!$('#libList .item')"));
    }
  }
  await js("$('#q').value='zjl'; $('#q').dispatchEvent(new Event('input'))");
  await wait('拼音简拼检索', "$$('#libList .item').length === 1 && $('#libList .item').dataset.i === '0'");
  await js('playAt(0, {autoplay:true, seekTo:3})');
  await wait('准备播放中写回', '!pbPaused() && pbTime() > 2');
  await click('[data-tags]');
  await click('#tagMenu button');
  await wait('打开标签窗口', "$('#tagEditor').open && $('#tagFields input').value === '海边'");
  await js("$('#tagFields input').value='落日回声'");
  await click('#tagSave');
  await wait('标题更新并恢复播放', "!$('#tagEditor').open && S.tracks[0].title === '落日回声' && !pbPaused() && pbTime()>2");
  check('曲库落盘', JSON.parse(fs.readFileSync(path.join(root, 'library.json')))[0].title === '落日回声');
  for (const action of ['Export', 'Embed']) {
    await click('[data-tags]');
    await click('[data-lyrics]');
    await wait('歌词维护窗口', "$('#tagEditor').open");
    await js("$('#tagText').value='[00:01.00]等风'; $('#tagOffset').value='.5'");
    await click('#tag' + action);
    await wait('完成 ' + action, "!$('#tagEditor').open");
  }
  check('导出偏移', fs.readFileSync(path.join(root, '海边.lrc'), 'utf8') === '[00:01.50]等风');
  check('内嵌歌词回读', (await js('window.api.readTrackTags(S.tracks[0].path)')).lyrics === '[00:01.50]等风');
  await click('#dLib [data-close]');
  await js('audio.pause()');
  await sleep(350);
  for (const [width, height] of [[860, 560], [1320, 800]]) {
    win.setContentSize(width, height);
    await sleep(200);
    for (const hidden of [false, true]) {
      const result = await js(`(() => {
        $('.app').classList.toggle('no-lyr', ${hidden});
        document.body.classList.add('rhy-bars');
        document.body.classList.remove('rhy-bars-backdrop');
        rhythm.bands.fill(.65);
        sizeRhythmCanvas();
        paintRhythmBars({barsMode:'compact',barOpacity:.85});
        const c=$('#rhyCanvas'), box=c.getBoundingClientRect(), col=$('.lyrcol').getBoundingClientRect();
        const {width:w,height:h}=c, data=rhythm.pen.getImageData(0,0,w,h).data;
        let count=0, prev=false, symmetric=true;
        for(let x=0;x<w;x++) {
          const ys=[];
          for(let y=0;y<h;y++) if(data[4*(y*w+x)+3]>24) ys.push(y);
          if(ys.length && !prev) count++;
          prev=!!ys.length;
          if(prev && Math.abs(ys[0]+ys.at(-1)-h+1)>2) symmetric=false;
        }
        const target=${hidden}?innerWidth/2:col.left+col.width/2;
        return {count,symmetric,aligned:Math.abs(box.left+box.width/2-target)<1,
          sharp:w===Math.round(box.width*devicePixelRatio)&&h===Math.round(box.height*devicePixelRatio),
          safe:box.left>=0 && box.right<=innerWidth && box.bottom<=$('.ctrl').getBoundingClientRect().top+1 &&
            (${hidden} || col.bottom<=box.top+1) && document.documentElement.scrollWidth<=innerWidth};
      })()`);
      check(width + (hidden ? ' 居中' : ' 双栏') + JSON.stringify(result),
        result.count >= 52 && result.count <= 68 && result.aligned && result.safe && result.symmetric && result.sharp);
    }
  }
  check('无渲染报错', !errors.length);
}
function finish(code) {
  console.log('通过', passed, '失败', code);
  app.once('will-quit', event => {
    event.preventDefault();
    app.releaseSingleInstanceLock();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
    catch (e) { console.warn('缓存仍被占用', e.message); }
    app.exit(code);
  });
  app.quit();
}
setTimeout(() => finish(1), 75000).unref();
run().then(() => finish(0), error => { console.error(error); finish(1); });
