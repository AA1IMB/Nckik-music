'use strict';

// 同步面板使用原生按钮和展开控件，曲库内容只作为文本插入。
function createCollectionReview(api) {
  const panel = $('#lanSyncReview');
  const categories = { f: '红心', p: '歌单', b: '配词', o: '歌词偏移', r: '电台已播', d: '不感兴趣' };
  const kinds = { add: '新增', edit: '修改', remove: '移除', conflict: '冲突', restore: '恢复' };
  function node(tag, text = '', cls = '') {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function button(label, action) {
    const el = node('button', label, 'ghost');
    el.type = 'button';
    el.onclick = async () => {
      el.disabled = true;
      try { await action(); }
      catch { toast('同步状态已变化，请重新查看变更'); }
      finally { el.disabled = false; }
    };
    return el;
  }
  function close() {
    panel.hidden = true;
    panel.replaceChildren();
    delete panel.dataset.device;
    delete panel.dataset.ticket;
  }
  function describe(key, value) {
    if (value == null) return '无记录';
    if (key[0] === 'p') return value.name + ' · ' + value.tracks.length + ' 首';
    if (key[0] === 'o') return (value > 0 ? '+' : '') + value + ' 秒';
    if (key[0] === 'b') return value.disabled ? '已清除配词' : value.title || value.key;
    if (key[0] === 'f') return [value.title, value.artist].filter(Boolean).join(' · ');
    return '已记录';
  }
  function detail(row, side, label, query) {
    const col = node('div');
    col.append(node('small', label), node('div', describe(row.key, row[side])));
    const tracks = row[side]?.tracks;
    if (tracks?.length) {
      const names = node('ol');
      let first;
      for (const t of tracks) {
        const title = describe('f', t);
        const li = node('li', title);
        if (query && !first && title.toLowerCase().includes(query)) {
          first = li;
          first.className = 'sync-hit';
        }
        names.append(li);
      }
      col.append(names);
    }
    return col;
  }
  function options(row) {
    const labels = { skip: '暂时跳过' };
    for (const side of ['pc', 'phone']) {
      if (row.kind !== 'conflict' && row.suggested !== side) continue;
      const dest = side === 'pc' ? '手机' : '电脑';
      if (row[side] == null) labels[side] = {
        f: '取消' + dest + '上的红心', p: '删除' + dest + '上的歌单',
        b: '清除' + dest + '上的配词', o: '重置' + dest + '上的偏移',
        r: '移除' + dest + '上的已播记录', d: '允许' + dest + '再次推荐'
      }[row.key[0]];
      else if (row.kind === 'add') labels[side] = '同步到' + dest;
      else if (row.kind === 'remove' && row.key[0] === 'p') labels[side] = '更新' + dest + '歌单并移除歌曲';
      else if (row.kind === 'remove' && row.key[0] === 'b') labels[side] = '清除' + dest + '配词';
      else labels[side] = side === 'pc' ? '采用电脑版' : '采用手机版';
    }
    if (row.copyKey) labels.copy = '另存副本';
    return labels;
  }
  function trackLabels(rows) {
    const index = new Map();
    for (const { key, pc, phone } of rows) {
      for (const side of [pc, phone]) {
        if (key[0] === 'f' && side) index.set(side.id, describe('f', side));
        for (const t of side?.tracks ?? []) index.set(t.id, describe('f', t));
      }
    }
    const sources = { ne: '网易云', bil: '哔哩哔哩', qq: 'QQ 音乐', kg: '酷狗', lan: '离线曲目' };
    return id => index.get(id) || (sources[id.split(':')[0]] + ' · ' + id.slice(id.indexOf(':') + 1).slice(-10));
  }
  async function show(device, restore) {
    const { id, sync } = device;
    const action = restore ? 'restore' : 'view';
    const { rows, excluded, skipped = [], choices: initial } = await api.lanStreamReview({ id, action, ticket: sync.ticket });
    const choices = { ...initial };
    // 人工核对的项目优先。排序只影响显示，不改动协议顺序或恢复快照。
    const priority = row => row.kind === 'conflict' ? 0 : row.kind === 'remove' ? 1 : row.pick === 'skip' ? 2 : 3;
    const ordered = restore ? rows : [...rows].sort((a, b) => priority(a) - priority(b));
    let visible = ordered;
    const header = node('div', '', 'sync-actions');
    header.append(node('strong', restore ? '恢复电脑曲库' : device.name + ' · 待同步'),
      button('关闭', close));
    const summary = Object.entries(kinds).map(([key, label]) => {
      const count = rows.filter(r => r.kind === key).length;
      return count ? label + ' ' + count : '';
    }).filter(Boolean).join('　');
    const list = node('div', '', 'sync-rows');
    const footer = node('div', '', 'sync-actions');
    const summaryLine = node('div', summary || '没有待处理的变更');
    panel.replaceChildren(header, summaryLine, list, footer);
    panel.dataset.device = id;
    panel.dataset.ticket = restore ? 'restore' : sync.ticket;
    const labelFor = trackLabels(rows);
    panel.hidden = false;
    if (excluded && restore) footer.append(node('small', '已跳过后来修改或无法匹配的 ' + excluded + ' 项'));
    const skippedItems = node('details');
    if (skipped.length) {
      const detail = skippedItems;
      detail.append(node('summary', '已跳过 ' + excluded + ' 项 · 查看原因'));
      detail.ontoggle = () => {
        if (!detail.open || detail.children.length > 1) return;
        detail.append(node('small', '部分曲目只在一台设备上可用。含这些曲目的歌单会完整保留。'));
        const names = node('ol');
        for (const { type, label } of skipped) names.append(node('li', categories[type] + ' · ' + label));
        detail.append(names);
      };
      list.append(detail);
    }
    const label = restore ? '恢复电脑记录' : '发送选择到手机';
    let submit, search;
    if (rows.length) {
      footer.append(node('small', restore ? '仅恢复电脑上的记录，音乐文件不变' : '在手机上确认后，两端才会同步'));
      submit = button(label, async () => {
        if (search?.value.trim()) {
          search.value = '';
          filterRows();
          search.focus();
          return;
        }
        await api.lanStreamReview({ id, action: restore ? 'restore' : 'send', ticket: sync.ticket,
          choices, rows: restore ? rows : undefined });
        close();
        toast(restore ? '已恢复电脑记录' : '已发送，请在手机上确认');
      });
      footer.append(submit);
    }
    // 分页载入，避免首次同步时一次性创建几万行。
    let cursor = 0;
    function page() {
      const end = Math.min(cursor + 40, visible.length);
      for (; cursor < end; cursor++) {
        const row = visible[cursor], { kind, key, pc, phone } = row;
        const item = node('details');
        const label = (key[0] === 'p' || key[0] === 'f') ? describe(key, pc ?? phone) : labelFor(key.slice(2));
        const title = node('summary', kinds[kind] + ' · ' + categories[key[0]] + ' · ' + label);
        const marked = node('small');
        title.append(marked);
        item.append(title);
        const labels = options(row);
        if (!restore) marked.textContent = labels[choices[key] || row.pick];
        item.ontoggle = () => {
          if (!item.open || item.children.length > 1) return;
          const columns = node('div', '', 'sync-compare');
          const query = search?.value.trim().toLowerCase();
          columns.append(detail(row, 'pc', restore ? '当前' : '电脑', query), detail(row, 'phone', restore ? '恢复后' : '手机', query));
          item.append(columns);
          // 两列都挂载后再测量，避免遮挡窗口暂停动画帧时定位失效。
          for (const hit of columns.querySelectorAll('.sync-hit')) {
            hit.parentElement.scrollTop = hit.offsetTop;
          }
          item.scrollIntoView({ block: 'nearest' });
          if (restore) return;
          const group = node('div', '', 'sync-actions');
          for (const [value, text] of Object.entries(labels)) {
            const choice = button(text, () => {
              choices[key] = value;
              marked.textContent = text;
              for (const b of group.children) b.setAttribute('aria-pressed', String(b === choice));
            });
            choice.setAttribute('aria-pressed', String((choices[key] || row.pick) === value));
            group.append(choice);
          }
          item.append(group);
          if (row.copyKey) item.append(node('small', '另存副本会保留电脑歌单，并将手机歌单另存一份。'));
        };
        list.append(item);
      }
      if (cursor < visible.length) {
        const more = button('显示更多', () => { more.remove(); page(); });
        list.append(more);
      }
    }
    // 搜索只改变可见范围。处理决定按条目保留，确认前必须先回到完整列表。
    function filterRows() {
      const query = search.value.trim().toLowerCase();
      visible = query ? ordered.filter(row => {
        const { key, kind, pc, phone } = row;
        if ([kinds[kind], categories[key[0]], key.slice(2), key[0] === 'p' ? '' : labelFor(key.slice(2))].some(s => s.toLowerCase().includes(query))) return true;
        return [pc, phone].some(value => value && (describe(key, value).toLowerCase().includes(query)
          || value.tracks?.some(track => describe('f', track).toLowerCase().includes(query))));
      }) : ordered;
      list.replaceChildren();
      if (!query && skipped.length) list.append(skippedItems);
      list.scrollTop = cursor = 0;
      summaryLine.textContent = query ? (visible.length ? '找到 ' + visible.length + ' 项变更' : '没有匹配的变更') : summary;
      submit.textContent = query ? '返回全部变更' : label;
      page();
    }
    if (rows.length > 40 || rows.some(r => r.pc?.tracks?.length > 40 || r.phone?.tracks?.length > 40)) {
      const box = node('div', '', 'search');
      search = node('input');
      search.type = 'search';
      search.placeholder = '搜索变更、歌曲或歌单';
      search.setAttribute('aria-label', search.placeholder);
      search.oninput = filterRows;
      box.append(search);
      header.after(box);
    }
    page();
    panel.scrollIntoView({ block: 'nearest' });
  }
  function actions(device, row, meta = row) {
    const { sync, id } = device;
    row.append(button(device.collection ? '禁止同步' : '允许同步', async () => {
      await api.lanStreamAllowCollection({ id, enabled: !device.collection });
      close();
    }));
    if (!device.collection || !sync) return;
    if (sync.at) meta.append(node('small', '上次同步 ' + new Date(sync.at).toLocaleString()));
    if (sync.pending) meta.append(node('small', '请在手机上继续同步'));
    else {
      if (sync.ticket) row.append(button('查看变更 · ' + sync.count, () => show(device, false)));
      else if (sync.requested) meta.append(node('small', '等待手机预览'));
      else row.append(button('请求预览', async () => {
        await api.lanStreamReview({ id, action: 'request' });
        toast('请在手机的「设备互联」中预览曲库变更');
      }));
      if (sync.undo) row.append(button('预览恢复', () => show(device, true)));
    }
  }
  function reconcile(status) {
    if (panel.hidden) return;
    const sync = status.allowCollection && status.trustedDevices?.find(d => d.collection && d.id === panel.dataset.device)?.sync;
    if (!sync || sync.pending || (panel.dataset.ticket === 'restore' ? !sync.undo : sync.ticket !== panel.dataset.ticket)) close();
  }
  return { actions, close, reconcile };
}
