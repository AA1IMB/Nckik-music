'use strict';
// 在独立目录中离线渲染播放器模板，无需加载主进程、账号和本地曲库。
const {app, BrowserWindow, session} = require('electron');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const fs = require('node:fs');
const qr = require('../player/node_modules/qrcode-generator');
const work = path.resolve(__dirname, '../.tmp/film');
const source = path.resolve(__dirname, '../player/renderer');
app.setPath('userData',path.join(work,'electron-profile'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor','2');
const save=(file,data)=>fs.writeFileSync(path.join(work,file),data);
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
const link='https://github.com/AA1IMB/Nckik-music/releases';
const q=qr(0,'M');
q.addData(link);
q.make();
const row=Array.from({length:q.getModuleCount()},(_,i)=>i);
save('qr.json', JSON.stringify(row.map(y=>row.map(x=>+q.isDark(y,x)))));
app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}));
  const template=fs.readFileSync(path.join(source,'index.html'),'utf8')
    .replace('<head>','<head><base href="'+pathToFileURL(source+'/').href+'">')
    .replace(/<script src="(?:app|p2)\.js"><\/script>/g,'');
  save('stage.html',template);
  const win=new BrowserWindow({width:1100,height:680,frame:false,show:false,webPreferences:{offscreen:true,backgroundThrottling:false}});
  const wc=win.webContents;
  wc.on('console-message',(_,level,message)=>{if(level>=2)console.log(message)});
  await win.loadFile(path.join(work,'stage.html'));
  const run=s=>wc.executeJavaScript(s);
  const data=[['落日回声','Nckik','Afterglow',218],['暮色之间','Luma','Violet Hour',241],['环形轨道','NOVA','Orbit',196],['夏日来信','林屿','Verdant',253]];
  const urls=data.map((_,i)=>pathToFileURL(path.join(work,'art'+(i%4)+'.png')).href);
  const geometry=await run(`(()=>{
    const data=${JSON.stringify(data)},urls=${JSON.stringify(urls)};
    const style=document.createElement('style');
    style.textContent='*{transition:none!important;animation:none!important}.stime{visibility:hidden}';
    document.head.append(style);
    S.settings={playlist:data.map(([title,artist,album,duration],i)=>({id:['/demo.flac','ne:2','qq:3','bil:4'][i],title,artist,album,duration}))};
    S.q=S.settings.playlist.map(item=>({id:item.id,item,t:{...item,path:item.id}}));
    S.i=0;
    S.favSet.add('/demo.flac');
    trackArt=t=>({kind:'url',key:urls[S.settings.playlist.findIndex(it=>it.id===t.id)]});
    fillThumbs=()=>{};
    $('#lyrEmpty').hidden=true;
    $('#lyrEmpty').style.display='none';
    $('#icPlay').style.display='none';$('#icPause').style.display='';
    $('#cover').className='cover has-art';
    $('#plNum').textContent=data.length;
    $('#plCount').textContent=data.length+' 首';
    $('#idnAva').textContent='N';
    window.setSong=async(i,light)=>{
      document.body.dataset.theme=light?'light':'dark';
      document.body.style.setProperty('--acRgb',['236,53,32','137,94,236','40,157,255'][i]);
      $('#npT').textContent=data[i][0];
      $('#npA').textContent=data[i][1]+'  ·  '+data[i][2];
      $('#npF').textContent='FLAC  ·  24 bit  ·  96 kHz  ·  '+fmt(data[i][3]);
      $('#coverImg').src=urls[i];
      await $('#coverImg').decode();
    };
    const measure=s=>{const r=$(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
    return [measure('.lyrcol'),measure('.track'),measure('#cover'),innerWidth,innerHeight];
  })()`);
  console.log(geometry);
  save('geometry.json',JSON.stringify(geometry));
  for(let i=0;i<3;i++){
    await run('setSong('+i+','+(i===1)+')');
    await sleep(280);
    const frame=await wc.capturePage();
    console.log(frame.getSize(),frame.getScaleFactors());
    save('ui'+i+'.png',frame.toPNG({scaleFactor:2}));
  }
  const box=await run(`(()=>{
    const pop=$('#popPl');
    pop.style.left='370px';pop.style.top='150px';
    pop.classList.add('show');
    renderPlRows();
    $$('.pl-row .th').forEach(n=>n.classList.add('art'));
    const r=pop.getBoundingClientRect();
    return {x:r.x,y:r.y,width:r.width,height:Math.ceil(r.height)};
  })()`);
  await sleep(370);
  console.log(box);
  save('queue.png',(await wc.capturePage(box)).toPNG({scaleFactor:2}));
  app.exit();
}).catch(e=>{console.error(e);app.exit(1)});
