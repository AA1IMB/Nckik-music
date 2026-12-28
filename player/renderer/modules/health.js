'use strict';
// 本地扫描不联网，只有用户主动匹配才会发送歌名、歌手和时长。
window.Health = (() => {
  const dlg = $('#health'), list = $('#healthRows'), status = $('#healthStatus');
  const issues = ['全部','缺封面','缺歌词','缺译文','标签不全','疑似重复','无法读取','低码率','匹配失败'];
  const norm = s => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const tag = value => {
    const text = norm(value);
    return text === '未知艺人' || text === '<unknown>' ? '' : text;
  };
  const key = t => norm(t.title) + '|' + norm(t.artist);
  let db, rows = [], filter = '全部', job, page = 0, preview = 0, saving = false;
  async function cache(path, value) {
    db ||= new Promise((resolve,reject) => {
      const req = indexedDB.open('library-health',1);
      req.onupgradeneeded = () => req.result.createObjectStore('matches');
      req.onsuccess = () => {
        const store = req.result;
        store.onversionchange = () => { store.close(); db = null; };
        store.onclose = () => { db = null; };
        resolve(store);
      };
      req.onerror = () => { db = null; reject(req.error); };
    });
    const store = await db;
    return new Promise((resolve,reject) => {
      const tx = store.transaction('matches',value ? 'readwrite' : 'readonly');
      const table = tx.objectStore('matches');
      const req = value ? table.put(value,path) : table.get(path);
      tx.oncomplete = () => resolve(req.result || {});
      tx.onabort = () => reject(tx.error);
    });
  }
  function button(parent,label,action) {
    const b = document.createElement('button');
    b.className = 'ghost mini'; b.textContent = label; b.onclick = action;
    parent.append(b); return b;
  }
  function score(t,c) {
    const same = field => tag(t[field]) && tag(t[field]) === tag(c[field]);
    return (same('title') ? 45 : 0) + (same('artist') ? 30 : 0) + (same('album') ? 10 : 0) +
      (t.duration > 0 && c.duration > 0 && Math.abs(t.duration-c.duration) <= 3 ? 15 : 0);
  }
  const visible = () => rows.filter(r => filter === '全部' || r.flags.includes(filter));
  const eligible = r => r.flags.includes('缺封面') || r.flags.includes('缺歌词');
  function paint() {
    $('#healthPause').hidden = $('#healthCancel').hidden = !job;
    $('#healthBatch').disabled = saving || !!job || !visible().some(eligible);
    $('#healthPause').textContent = job?.paused ? '继续' : '暂停';
    $('#healthScan').disabled = saving || !!job;
    list.replaceChildren();
    const items = visible();
    page = Math.min(page,Math.max(0,Math.ceil(items.length/40)-1));
    $('#healthCount').textContent = items.length + ' 首 · 第 ' + (page+1) + ' 页';
    $('#healthPrev').disabled = !page;
    $('#healthNext').disabled = (page+1)*40 >= items.length;
    for (const r of items.slice(page*40,page*40+40)) {
      const row = document.createElement('div'), info = document.createElement('span'), t = r.track;
      row.className = 'healthRow';
      info.textContent = [t.title, t.artist, t.album, r.flags.join(' / ') || '已补齐', '\n'+r.info, '\n'+t.path].filter(Boolean).join('  ');
      row.append(info);
      if (eligible(r) || r.flags.includes('缺译文')) button(row,'匹配',() => choose(r)).disabled = saving || !!job;
      list.append(row);
    }
  }
  async function scan(track, counts) {
    const t = await window.api.trackDetail(track.path);
    if (!t || t.error) throw Error();
    const saved = await cache(track.path);
    const ly = await window.api.trackLyric(track.path,{localOnly:true});
    const flags = [];
    if (!t.cover && !saved.cover) flags.push('缺封面');
    const lyrics = saved.lyrics || ly;
    if (!lyrics?.text && !lyrics?.yrc) flags.push('缺歌词');
    else if (!lyrics.tr) flags.push('缺译文');
    if (![track.title,track.artist,track.album].every(tag)) flags.push('标签不全');
    if (counts.get(key(track)) > 1 && tag(track.artist) && tag(track.title)) flags.push('疑似重复');
    if (t.bitrate && t.bitrate < 192000 && !t.lossless) flags.push('低码率');
    const info = [t.codec,t.sampleRate && t.sampleRate+' Hz',t.bitDepth && t.bitDepth+' bit',
      t.bitrate && Math.round(t.bitrate/1000)+' kbps',t.size && (t.size/1048576).toFixed(1)+' MB'].filter(Boolean).join(' · ');
    if (flags.length) rows.push({track,flags,info});
  }
  async function search(r) {
    const t = r.track;
    const res = await window.api.lyricSearch({title:t.title,artist:t.artist,duration:t.duration});
    if (!res?.ok) throw Error();
    const source = $('#healthSource').value;
    return res.items.sort((a,b) => score(t,b)-score(t,a) || Number(b.source===source)-Number(a.source===source));
  }
  async function fetchMatch(r,c,manual,proceed) {
    const cover = r.flags.includes('缺封面') ? await window.api.healthCover(c.key).catch(()=>null) : null;
    // 批量补封面时不额外请求已有歌词的译文，译文由用户手动预览。
    const missing = r.flags.includes('缺歌词');
    const needsLyrics = missing || (manual && r.flags.includes('缺译文'));
    const lyrics = needsLyrics && await proceed() ? await window.api.lyricFetchCandidate({key:c.key}).catch(()=>null) : null;
    const usable = lyrics?.ok && (lyrics.text || lyrics.yrc) && (missing || lyrics.tr?.trim());
    return {cover,lyrics:usable ? lyrics : null};
  }
  async function apply(r,data,manual) {
    const path = r.track.path, saved = await cache(path);
    const flags = new Set(r.flags);
    if (data.cover) { saved.cover = data.cover; flags.delete('缺封面'); }
    if (data.lyrics && (flags.has('缺歌词') || (manual && data.lyrics.tr))) {
      saved.lyrics = data.lyrics;
      flags.delete('缺歌词');
      if (data.lyrics.tr) flags.delete('缺译文'); else flags.add('缺译文');
    } else if (!data.cover) throw Error();
    await cache(path,saved);
    flags.delete('匹配失败');
    r.flags = [...flags];
    thumbMiss.delete(path);
    lyricPrefetch.delete(path);
  }
  async function choose(r) {
    const box = $('#healthPreview'), token = ++preview;
    box.textContent = '正在查找匹配项…';
    try {
      const choices = await search(r);
      if (token !== preview) return;
      box.textContent = choices.length ? '选择版本预览' : '没有找到匹配项';
      const detail = document.createElement('div');
      let selected = 0;
      for (const c of choices.slice(0,6)) button(box,[c.title,c.artist,c.album,c.sourceLabel].filter(Boolean).join(' · '), async () => {
        const seq = ++selected;
        detail.textContent = '正在加载…';
        const data = await fetchMatch(r,c,true,() => seq === selected && token === preview);
        if (seq !== selected || token !== preview) return;
        detail.textContent = (data.lyrics?.text || '').slice(0,100);
        if (data.cover) { const img = new Image(72,72); img.src = data.cover; detail.append(img); }
        if (!data.cover && !data.lyrics) { detail.textContent = '没有可用的封面或歌词'; return; }
        button(detail,'应用到曲库',async () => {
          if (saving || job || seq !== selected || token !== preview) return;
          saving = true;
          box.textContent = '正在保存…';
          paint();
          try {
            await apply(r,data,true);
            if (token === preview) box.textContent = '已保存，下次播放时生效';
          } catch {
            if (token === preview) box.textContent = '未能补齐，请换个版本重试';
          } finally {
            saving = false;
            paint();
          }
        });
      });
      box.append(detail);
    } catch { if (token===preview) box.textContent = '查询失败，请检查网络后重试'; }
  }
  async function run(batch) {
    if (job || saving) return;
    const work = batch ? visible().filter(eligible) : S.tracks.filter(t => isLocalFile(t) && !t.path.startsWith("lan:")).sort((a,b)=>key(a).localeCompare(key(b)));
    const counts = new Map();
    if (!batch) {
      for (const t of work) counts.set(key(t),(counts.get(key(t))||0)+1);
      rows = []; page = 0;
    }
    clearPreview();
    const task = job = {paused:false,cancel:false};
    $('#healthSource').disabled = true;
    status.textContent = batch ? '正在匹配…' : '正在检查…';
    let done = 0, applied = 0;
    paint();
    for (const row of work) {
      const proceed = async () => {
        while (task.paused && !task.cancel) await new Promise(resolve=>setTimeout(resolve,100));
        return !task.cancel;
      };
      if (!await proceed() || task.cancel) break;
      try {
        if (!batch) await scan(row,counts);
        else {
          const [best] = await search(row);
          if (best && score(row.track,best)>=90 && await proceed()) {
            const data = await fetchMatch(row,best,false,proceed);
            if (await proceed()) { await apply(row,data,false); applied++; }
          }
        }
      } catch {
        if (task.cancel) break;
        if (!batch) rows.push({track:row,flags:['无法读取'],info:''});
        else if (!row.flags.includes('匹配失败')) row.flags.push('匹配失败');
      }
      status.textContent = (++done)+' / '+work.length;
      if (done%20===0) paint();
    }
    status.textContent = (task.cancel ? '已取消 · ' : '') + (batch ? '已更新 '+applied+' 首，其余可手动匹配' : '已检查 '+done+' 首');
    $('#healthSource').disabled = false;
    job = null; paint();
  }
  for (const label of issues) $('#healthFilter').add(new Option(label,label));
  function clearPreview() {
    ++preview;
    $('#healthPreview').replaceChildren();
  }
  dlg.addEventListener('close', clearPreview);
  $('#healthSource').onchange = clearPreview;
  $('#healthFilter').onchange = e => {
    clearPreview();
    filter = e.target.value;
    page = 0;
    paint();
  };
  $('#healthScan').onclick = () => run(false);
  $('#healthBatch').onclick = () => run(true);
  $('#healthPause').onclick = () => { job.paused = !job.paused; paint(); };
  $('#healthCancel').onclick = () => { job.cancel = true; };
  $('#healthPrev').onclick = () => { clearPreview(); page--; paint(); };
  $('#healthNext').onclick = () => { clearPreview(); page++; paint(); };
  $('#healthClose').onclick = () => dlg.close();
  return {open() { dlg.showModal(); paint(); },cache,score};
})();