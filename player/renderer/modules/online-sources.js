'use strict';

/* ------------------------------------------------------------------ 网易云 */
/* 账号状态只在这里汇总成三个值（hasCookie / loggedIn / nick），
 * 文案全部由 paintNeNote 统一画，登录、过期、退出、刷新后都不会出现两套说法。 */
function paintNeNote() {
  const has = S.ne.hasCookie;
  const ok = S.ne.loggedIn;
  S.ne.loggedIn = ok;
  window.FavoriteAlbums?.neteaseChanged();
  const el = $('#neNote');
  if (el) {
    el.textContent = ok
      ? `已登录${S.ne.nick ? ' · ' + S.ne.nick : ''} · 音源按账号权限解析；无权限的曲目会自动跳过`
      : has
        ? '登录已过期 · 点这里重新扫码，否则只能播放免费曲目'
        : '未登录 · 只能播放免费曲目，点这里扫码登录';
    el.title = ok ? '' : '前往设置扫码登录';
    el.classList.toggle('linked', !ok);
  }
  const ast = $('#neAuthState');
  if (ast) ast.textContent = ok ? (S.ne.nick || '已登录') : has ? '登录已过期' : '未登录';
}

async function updateNeNote() {
  let st = null;
  try { st = await window.api.neStatus(); } catch {}
  // 有凭证 ≠ 还有效：cookie 过期时接口返回 profile:null，这里区分「未登录 / 已过期 / 已登录」
  if (st) {
    S.ne.hasCookie = !!st.hasCookie;
    S.ne.loggedIn = !!st.loggedIn;
    S.ne.nick = st.nickname || S.ne.nick;
    if (st.uid) S.ne.uid = st.uid;
  }
  paintNeNote();
}

/* ---- 扫码登录 ----
 * 二维码的生成和轮询都在主进程，这里只负责展示与节流：
 *   801 等待扫码 → 802 已扫码待确认 → 803 成功；800 过期，必须重新取码。
 * 用 token 作废在途响应：面板关了/刷新了，晚到的回调不能再写状态，
 * 否则会出现「已经关掉的码又跳成已扫码」这种鬼影。
 */
const QR_POLL_MS = 2000;
let qrTimer = 0, qrToken = 0, qrFails = 0;

function qrStateSet(text, kind) {
  const el = $('#qrState');
  if (!el) return;
  el.textContent = text;
  el.className = 'qrstate' + (kind ? ' ' + kind : '');
}
function qrSetDead(dead, maskText) {
  const shot = $('#qrShot');
  if (shot && shot.parentElement) shot.parentElement.classList.toggle('dead', !!dead);
  const m = $('#qrMask');
  if (m && maskText != null) m.textContent = maskText;
}
function qrStop() {
  clearTimeout(qrTimer);
  qrTimer = 0;
  qrToken++;
  qrFails = 0;
}
function qrShown() {
  const w = $('#qrWrap');
  return !!w && w.classList.contains('show');
}
function qrHide() {
  qrStop();
  const w = $('#qrWrap');
  if (w) w.classList.remove('show');
}

async function qrStart() {
  qrStop();
  const token = qrToken;
  const w = $('#qrWrap');
  if (w) w.classList.add('show');
  qrSetDead(false);
  const shot = $('#qrShot');
  if (shot) shot.innerHTML = '';
  qrStateSet('正在获取二维码…');
  const btn = $('#btnQrRefresh');
  if (btn) btn.disabled = true;

  let r;
  try { r = await window.api.neQr(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (token !== qrToken) return;          // 期间又刷新/收起过，这次结果作废
  if (btn) btn.disabled = false;

  if (!r || !r.ok) {
    qrSetDead(true, '获取失败');
    qrStateSet((r && r.error && r.error.message) || '二维码获取失败', 'err');
    return;
  }
  if (shot) shot.innerHTML = r.svg || '';  // 主进程本地拼的静态 SVG，不来自网络
  qrStateSet('请用手机扫码');
  qrTimer = setTimeout(() => qrPoll(token), 700);
}

async function qrPoll(token) {
  if (token !== qrToken) return;
  let r;
  try { r = await window.api.neQrPoll(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (token !== qrToken) return;

  if (!r || !r.ok) {
    // 网络抖动不该把二维码判死：连续失败三次才停，避免一次超时就让用户重扫
    qrFails++;
    if (qrFails < 3) {
      qrStateSet('网络不稳，正在重试…', 'err');
      qrTimer = setTimeout(() => qrPoll(token), QR_POLL_MS * 2);
      return;
    }
    qrSetDead(true, '连接中断');
    qrStateSet((r && r.error && r.error.message) || '登录检查失败，请刷新二维码', 'err');
    return;
  }
  qrFails = 0;

  if (r.code === 803) {
    window.PersonalMusic?.accountChanged('net');
    qrSetDead(false, '');
    qrStateSet('登录成功' + (r.nickname ? ' · ' + r.nickname : ''), 'ok');
    toast(r.warning || ('已登录网易云' + (r.nickname ? '：' + r.nickname : '')));
    // 先用 803 自带的信息落 UI，稍后再用账号接口校准：
    // 刚登录就立刻校验有竞态（cookie 生效有毫秒级延迟），不该让界面先闪一下「已过期」
    S.ne.loggedIn = true;
    S.ne.hasCookie = true;
    S.ne.nick = r.nickname || '';
    S.ne.uid = r.uid || r.userId || 0;
    paintNeNote();
    // 登录成功后立刻把当前账号的歌单拉回来；上一个账号的歌单/打开的列表一并作废
    S.ne.view = 'home';
    S.ne.coll = null;
    S.ne.collSeq++;
    S.ne.items = [];
    neEnsureHome(true);
    setTimeout(updateNeNote, 1500);
    const t = qrToken;
    setTimeout(() => { if (qrToken === t) qrHide(); }, 1400);
    return;
  }
  if (r.code === 800) {
    qrSetDead(true, '二维码已过期');
    qrStateSet('二维码已过期，刷新后重新扫', 'err');
    return;
  }
  if (r.code === 802) qrStateSet('已扫码，请在手机上确认', 'ok');
  else qrStateSet('请用手机扫码');
  qrTimer = setTimeout(() => qrPoll(token), QR_POLL_MS);
}

let neTimer = 0;
async function neSearch() {
  const q = ($('#q').value || '').trim();
  const seq = ++S.ne.seq;
  if (!q) {
    // 清空搜索 = 回歌单首页，而不是留一块「未搜索」的空列表
    S.ne.items = [];
    S.ne.busy = false;
    S.ne.err = '';
    S.ne.view = 'home';
    neEnsureHome();
    renderNet();
    return;
  }
  S.ne.view = 'search';
  S.ne.busy = true;
  S.ne.err = '';
  renderNet();
  let r;
  try { r = await window.api.neSearch(q, 40); }
  catch (e) { r = { ok: false, error: { message: String(e && e.message || e) } }; }
  if (seq !== S.ne.seq) return;           // 输入太快，只认最后一次
  S.ne.busy = false;
  if (!r || !r.ok) {
    S.ne.items = [];
    S.ne.err = (r && r.error && r.error.message) || '搜索失败';
  } else {
    S.ne.items = r.tracks || [];
    S.ne.err = '';
  }
  renderNet();
}

/* ---- 网易云首页 ----
 * 登录成功后这里才有内容：当前账号自己创建的歌单 + 推荐歌单，
 * 上面再放「每日推荐 / 私人FM」两个入口。所有分支都先画骨架或提示，
 * 不让抽屉出现「空白一片但也没在加载」的状态。
 */
const ICON_SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.64 5.64l1.42 1.42M16.94 16.94l1.42 1.42M18.36 5.64l-1.42 1.42M7.06 16.94l-1.42 1.42"/></svg>';
const ICON_FM = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 15.5a5 5 0 0 0 0-7M5.7 5.7a9 9 0 0 0 0 12.6M18.3 18.3a9 9 0 0 0 0-12.6"/></svg>';
const ICON_CHEVRON_R = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 3.6L10.6 8l-4.4 4.4"/></svg>';

const neBigNum = n => {
  n = Number(n) || 0;
  if (n >= 1e8) return (n / 1e8).toFixed(1).replace(/\.0$/, '') + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return String(n);
};
const skeletonRows = n => Array.from({ length: n }, () => '<div class="sk"><i class="s1"></i><i class="s2"></i></div>').join('');
const neMsg = (html, extra = '') => `<div class="ne-msg">${html}</div>${extra}`;
const neLoginBox = '<div class="ne-act"><button class="ghost" data-act="login">扫码登录</button></div>';

function neRow(p, origin) {
  const sub = p.special === 'like'
    ? `我喜欢的音乐 · ${p.count} 首`
    : origin === 'picked'
      ? (p.playCount ? neBigNum(p.playCount) + ' 次播放' : (p.count || 0) + ' 首')
      : (p.count || 0) + ' 首';
  return `<div class="plrow" data-act="pl" data-id="${p.id}" data-origin="${origin}" data-name="${esc(p.name)}">
    <div class="pth" data-cover="${esc(p.coverUrl)}"><span>${esc((p.name || '歌').slice(0, 1))}</span></div>
    <div class="pi"><div class="pn">${esc(p.name)}</div><div class="pd">${esc(sub)}</div></div>
    <div class="pr">${ICON_CHEVRON_R}</div>
  </div>`;
}

/* 封面是装饰：下不回来就留首字底色，不报错、不占位、不阻塞列表渲染。
 * 一次最多 4 个在飞，20 个歌单也不会同时压 20 个请求。 */
const coverQ = [];
let coverRun = 0;
function fillCovers(root) {
  for (const el of $$('.pth[data-cover]', root)) {
    const url = el.dataset.cover;
    el.removeAttribute('data-cover');       // 只试一次，重绘不会重复排队
    if (url) coverQ.push([el, url]);
  }
  pumpCovers();
}
function pumpCovers() {
  while (coverRun < 4 && coverQ.length) {
    const [el, url] = coverQ.shift();
    if (!el.isConnected) continue;          // 已经被重新渲染替换掉，白请求就别发了
    coverRun++;
    window.api.neCover(url)
      .then(r => {
        if (r && r.ok && r.dataUrl && el.isConnected) {
          el.style.backgroundImage = `url("${r.dataUrl}")`;
          el.classList.add('img');
        }
      })
      .catch(() => {})
      .then(() => { coverRun--; pumpCovers(); });
  }
}

async function neEnsureHome(force = false) {
  const h = S.ne.home;
  if (!force && (h.status === 'loading' || h.status === 'ready')) return;
  const seq = ++S.ne.homeSeq;
  S.ne.home = { status: 'loading', err: '', data: null };
  if (S.srcMode === 'net' && S.ne.view === 'home') renderNet();

  let r;
  try { r = await window.api.neHome(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (seq !== S.ne.homeSeq) return;         // 期间又刷新/登录过，这次结果作废

  if (!r || !r.ok) {
    S.ne.home = { status: 'error', err: (r && r.error && r.error.message) || '加载失败', data: null };
  } else {
    S.ne.home = { status: 'ready', err: '', data: r };
    S.ne.hasCookie = !!r.hasCookie;
    S.ne.loggedIn = !!r.loggedIn;
    S.ne.uid = r.uid || 0;
    if (r.nickname) S.ne.nick = r.nickname;
    paintNeNote();
  }
  if (S.srcMode === 'net' && S.ne.view === 'home') renderNet();
}

/* 播放前补到 cid 之后，所有「以曲目 id 为键」的地方都要一起改：曲库索引、队列行、
 * 播放列表项、随机池。只改曲目对象的 path 是不够的 —— 播放列表里存的还是插入时的
 * bil:<bvid>:0，下一次点同一条会因为 id 对不上而被当成新曲目再插一遍。 */
function patchBilCid(qi, k, cid) {
  const n = Number(cid) || 0;
  if (!n || !k || n === Number(k.bilCid)) return;
  const oldPath = k.path;
  const libIdx = libTrackPosition(k);
  k.bilCid = n;
  k.path = 'bil:' + k.bilBvid + ':' + n;
  if (oldPath !== k.path && S.libIndex) {
    S.libIndex.delete(oldPath);
    S.libIndex.set(k.path, k);
    if (S.libPosIndex.get(oldPath) === libIdx) S.libPosIndex.delete(oldPath);
    if (libIdx >= 0 && libIdx < (S.libPosIndex.get(k.path) ?? Infinity)) S.libPosIndex.set(k.path, libIdx);
  }
  const row = S.q[qi];
  if (row) {
    row.id = k.path;
    row.t = k;
    indexQueue();  // 补齐 cid 后可能与另一行同名，仍以第一行为准
  }
  const list = plItems();
  const at = plIndexOf(oldPath, list);
  if (at >= 0) { list[at] = plToItem(k); S.settings.playlist = list; plSave(); }
  if (S.shufPool) {
    if (S.shufPool.delete(oldPath)) S.shufPool.add(k.path);
    if (S.shufDone && S.shufDone.delete(oldPath)) S.shufDone.add(k.path);
  }
  S.libDirty = true;
  if (oldPath === bilDefaultId(k.bilBvid)) rememberBilFirstPage(k.bilBvid, n);
}

/* ------------------------------------------------------------------ 哔哩哔哩 */
/*
 * 与网易云共用同一套「搜索 → 点一条 → 加入曲库并播放」的交互，差别只有两点：
 *   1. 没有歌单/推荐首页，进来就是一句「搜个标题或 UP 主」；
 *   2. 播放前要补 cid（搜索结果只给 bvid），这一步在 playAt 的 bil 分支里做。
 * 登录是可选的：不登录也能播公开稿件，只是收藏夹之类用不了 —— 所以未登录不拦搜索。
 */
function paintBilNote() {
  const el = $('#bilNote');
  if (!el) return;
  const st = S.bil.status;
  const ok = !!(st && st.loggedIn);
  const expired = !!(st && st.expired);
  el.textContent = expired
    ? '登录已失效 · 点这里重新扫码（收藏夹需要重新登录）'
    : (ok
      ? `已登录${st.nickname ? ' · ' + st.nickname : ''}${st.userId ? ' (uid ' + st.userId + ')' : ''} · 播放按账号权限取流`
      : '未登录 · 只能播放公开稿件，点这里扫码登录');
  el.classList.toggle('linked', !ok || expired);
  const ast = $('#bilAuthState');
  if (ast) ast.textContent = expired ? '登录已失效' : (ok ? (st.nickname || '已登录') : '未登录');
}

async function updateBilNote() {
  try {
    const r = await window.api.bilStatus();
    if (r && r.ok) S.bil.status = r.status;
  } catch { /* 网络异常不阻塞浏览：状态未知就按未登录显示 */ }
  paintBilNote();
}

/* ---------------- 哔哩哔哩收藏夹 ----------------
 * 未登录不是错误：给出「扫码登录」引导即可，搜索与播放不受影响。
 * 文件夹列表与条目都按登录态缓存，切回来不重复请求；点「刷新」才强制重取。
 */
function bilFavsReset() {
  S.bil.favs = { status: 'idle', err: '', items: [], seq: 0 };
  S.bil.fav = { id: '', title: '', page: 0, hasMore: false, items: [], busy: false, err: '' };
  if (S.bil.view === 'fav' || S.bil.pages?.prevView === 'fav') {
    S.bil.seq++;
    S.bil.pages = null;
    S.bil.view = 'idle';
  }
}

async function bilEnsureFavs(force) {
  const st = S.bil.status;
  if (!st || !st.loggedIn || st.expired) {
    bilFavsReset();
    if (S.srcMode === 'bil') renderBil();
    return;
  }
  const f = S.bil.favs;
  if (!force && (f.status === 'ready' || f.status === 'loading')) return;
  const seq = ++f.seq;
  f.status = 'loading';
  f.err = '';
  if (S.srcMode === 'bil' && S.bil.view !== 'fav') renderBil();

  let r;
  try { r = await window.api.bilFavs(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (seq !== f.seq) return;

  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    f.status = code === 'BIL_NOT_LOGIN' ? 'guest' : 'error';
    f.err = (r && r.error && r.error.message) || '收藏夹加载失败';
    if (code === 'BIL_NOT_LOGIN') {
      /* 上游说登录失效：把状态改成「失效」，界面才会给出重新扫码的入口 */
      S.bil.status = Object.assign({}, S.bil.status, { loggedIn: false, expired: true });
      paintBilNote();
    }
  } else {
    f.status = 'ready';
    f.items = r.items || [];
    f.err = '';
  }
  if (S.srcMode === 'bil' && S.bil.view !== 'fav') renderBil();
}

function bilFavRowHTML(f) {
  /* 封面先留首字磁贴，再由 bilPaintFavCovers() 异步换成真实缩略图：
   * 行是批量 render 出来的，同步等图会把整块面板卡住。 */
  return `<div class="plrow" data-bil-fav="${esc(f.id)}" data-bil-favname="${esc(f.name)}">
      <div class="pth${f.coverUrl ? ' img' : ''}"${f.coverUrl ? ` data-cover="${esc(f.coverUrl)}"` : ''}><span>${esc((f.name || '?').slice(0, 1))}</span></div>
      <div class="pi"><div class="pn">${esc(f.name)}</div>
        <div class="pd">${esc(f.sub || '')}</div></div>
      <span class="pr">${ICON_CHEVRON_R}</span>
    </div>`;
}

/* 文件夹封面：与列表缩略图同一条路（bilCover 取 120px），失败就留着首字磁贴，
 * 不报错、不重试到死 —— 收藏夹的可用性不依赖封面。 */
const bilFavCoverQueue = [];
let bilFavCoverRunning = 0;
function bilPaintFavCovers() {
  const els = $$('#bilHome .pth[data-cover]');
  for (const el of els) {
    const url = el.dataset.cover;
    if (!url || el.dataset.done) continue;
    el.dataset.done = '1';
    bilFavCoverQueue.push([el, url]);
  }
  pumpBilFavCovers();
}

function pumpBilFavCovers() {
  while (bilFavCoverRunning < 4 && bilFavCoverQueue.length) {
    const [el, url] = bilFavCoverQueue.shift();
    if (!el.isConnected) continue;
    bilFavCoverRunning++;
    window.api.bilCover(url, 120).then(r => {
      if (r && r.ok && r.dataUrl && el.isConnected) {
        el.style.backgroundImage = 'url("' + r.dataUrl + '")';
        el.classList.add('img');
      }
    }).catch(() => { /* 没封面不影响点进收藏夹 */ }).finally(() => {
      bilFavCoverRunning--;
      pumpBilFavCovers();
    });
  }
}

function bilFavsHTML() {
  const st = S.bil.status;
  const expired = !!(st && st.expired);
  const f = S.bil.favs;
  if (!st || !st.loggedIn || expired) {
    return `<div class="ne-msg">${expired ? '登录已失效，重新扫码后可看收藏夹。' : '登录后可看「我的收藏夹」；不登录也能搜索与播放公开稿件。'}
      <span class="lnk" data-bil-login="1">${expired ? '重新扫码' : '扫码登录'}</span></div>`;
  }
  if (f.status === 'loading') return `<div class="ne-msg">正在读取收藏夹…</div>`;
  if (f.status === 'error') {
    return `<div class="ne-msg">收藏夹加载失败：${esc(f.err || '未知原因')}
      <span class="lnk" data-bil-favretry="1">重试</span></div>`;
  }
  if (!f.items.length) {
    /* 「登录着但一个都没返回」几乎都是登录态没被接口认可，不是账号真的没有收藏夹：
     * 给重新扫码的出口，别让用户以为收藏夹丢了。 */
    return `<div class="ne-msg">接口没有返回任何收藏夹。这通常意味着当前登录态已失效。
      <span class="lnk" data-bil-login="1">重新扫码</span>
      <span class="lnk" data-bil-favretry="1">再试一次</span></div>`;
  }
  return `<div class="ne-sec">我的收藏夹 <em>${f.items.length} 个</em><button data-bil-favretry="1">刷新</button></div>`
    + f.items.map(bilFavRowHTML).join('');
}

function renderBilFavs() {
  const home = $('#bilHome');
  if (!home) return;
  home.innerHTML = bilFavsHTML();
  home.classList.add('show');
  bilPaintFavCovers();
}

async function bilOpenFav(id, title) {
  S.bil.seq++;
  S.bil.pages = null;
  S.bil.busy = false;
  S.bil.view = 'fav';
  S.bil.fav = { id: String(id), title: String(title || ''), page: 0, hasMore: false, items: [], busy: true, err: '' };
  renderBil();
  await bilFavPage(1);
}

async function bilFavPage(page) {
  const fav = S.bil.fav;
  if (!fav.id) return;
  fav.busy = page === 1;
  if (page === 1) { fav.items = []; fav.err = ''; }
  renderBil();

  let r;
  try { r = await window.api.bilFavList(fav.id, page); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (fav !== S.bil.fav) return;

  fav.busy = false;
  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    fav.err = (r && r.error && r.error.message) || '收藏夹内容加载失败';
    if (code === 'BIL_NOT_LOGIN') {
      S.bil.status = Object.assign({}, S.bil.status, { loggedIn: false, expired: true });
      paintBilNote();
    }
  } else {
    const seen = new Set(fav.items.map(t => bilBvidOf(t)));
    for (const t of (r.items || [])) {
      if (seen.has(bilBvidOf(t))) continue;      // 翻页时上游偶尔重复，按 bvid 去重
      seen.add(bilBvidOf(t));
      fav.items.push(t);
    }
    fav.page = page;
    fav.hasMore = !!r.hasMore;
    if (r.title && !fav.title) fav.title = r.title;
  }
  if (S.bil.view === 'fav') renderBil();
}

async function bilLoadMore() {
  const fav = S.bil.fav;
  if (!fav.id || fav.busy || !fav.hasMore) return;
  await bilFavPage(fav.page + 1);
}

async function bilSearch() {
  if (S.srcMode !== 'bil') return;
  const st = S.bil;
  const seq = ++st.seq;
  const q = ($('#q').value || '').trim();
  st.pages = null;
  if (!q) {
    st.items = [];
    st.view = 'idle';
    st.err = '';
    st.busy = false;
    renderBil();
    return;
  }
  st.busy = true;
  st.err = '';
  st.view = 'search';
  renderBil();

  const bvid = q.match(/BV[0-9A-Za-z]{10}/)?.[0];
  let r;
  try { r = await (bvid ? window.api.bilView(bvid) : window.api.bilSearch(q, 40)); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (seq !== st.seq || S.srcMode !== 'bil') return;

  st.busy = false;
  if (!r?.ok || (bvid && !r.pages?.length)) {
    st.items = [];
    st.view = 'error';
    st.err = r?.error?.code === 'BIL_403'
      ? '被 B 站风控拦了（-403/-352），过一会儿再试'
      : (r?.error?.message || (bvid ? '这个视频没有可用分 P' : '搜索失败'));
    renderBil();
    return;
  }
  if (bvid) {
    const video = {
      source: 'bilibili', path: bilDefaultId(bvid), bilBvid: bvid, bilCid: 0,
      title: r.title || bvid, artist: r.owner || '', album: '哔哩哔哩',
      duration: r.duration || 0, coverUrl: r.pic || ''
    };
    st.items = [video];
    st.total = 1;
    if (r.pages.length > 1) { bilShowPages(r, video, 'search'); return; }
    const page = r.pages[0];
    st.items = [{
      ...video, path: BIL_PREFIX + bvid + ':' + page.cid, bilCid: page.cid,
      bilPage: page.page || 1, duration: page.duration || video.duration
    }];
    rememberBilFirstPage(bvid, page.cid);
  } else {
    st.items = r.tracks || [];
    st.total = r.total || st.items.length;
    st.view = st.items.length ? 'search' : 'idle';
  }
  renderBil();
}

function bilShowPages(info, track, prevView) {
  const bvid = bilBvidOf(track);
  const title = info.title || track.title || '';
  const owner = info.owner || track.artist || '';
  const pic = info.pic || track.coverUrl || '';
  const items = [...info.pages].sort((a, b) => a.page - b.page).map(p => ({
    source: 'bilibili',
    path: BIL_PREFIX + bvid + ':' + p.cid,
    bilBvid: bvid,
    bilCid: p.cid,
    bilPage: p.page,
    title: p.part ? 'P' + p.page + ' · ' + p.part : title + ' (P' + p.page + ')',
    artist: owner,
    album: title,
    duration: p.duration || 0,
    coverUrl: pic
  }));
  S.bil.pages = { bvid, title: title || bvid, owner, pic, prevView, items };
  S.bil.view = 'pages';
  if (items[0].bilPage === 1) rememberBilFirstPage(bvid, items[0].bilCid);
  renderBil();
  $('#dLib .dr-body').scrollTop = 0;
}

async function bilOpenItem(t, prevView) {
  if (!t) return;
  const st = S.bil;
  const seq = ++st.seq;
  const bvid = bilBvidOf(t);
  if (t.bilPage || !bvid) return playBil(t);
  let info;
  try { info = await window.api.bilView(bvid); } catch {}
  if (seq !== st.seq || S.srcMode !== 'bil' || st.view !== prevView) return;
  if (info?.ok && info.pages?.length > 1) {
    bilShowPages(info, t, prevView);
    return;
  }
  if (info?.ok && info.pages?.length === 1) rememberBilFirstPage(bvid, info.pages[0].cid);
  // 曲库会补写 CID 与分 P 信息，搜索或收藏夹仍保留稿件本身。
  return playBil({ ...t });
}

function bilBack(view) {
  S.bil.seq++;
  S.bil.pages = null;
  S.bil.view = view;
  renderBil();
}

function renderBil() {
  if (S.srcMode !== 'bil') return;
  const list = $('#libList');
  const count = $('#libCount');
  const home = $('#bilHome');
  const st = S.bil;

  if (st.view === 'pages' && st.pages) {
    if (home) home.classList.remove('show');
    const { title, items, prevView } = st.pages;
    count.textContent = '';
    list.innerHTML = backBtn(prevView === 'fav' ? '返回收藏夹' : '返回搜索结果', 'bilpagesback')
      + `<div class="ne-head bil-pages-head">
          <div class="ne-title"><b>${esc(title)}</b><small>${items.length} 个分 P</small></div>
          <button type="button" class="ghost lib-action" data-act="bilpagesload" title="覆盖播放列表并播放第一 P">全部载入播放列表</button>
        </div>`
      + items.map(t => itemHTML(t, null)).join('');
    fillThumbs(list);
    list.onclick = e => {
      if (e.target.closest('[data-act="bilpagesback"]')) { bilBack(prevView); return; }
      if (e.target.closest('[data-act="bilpagesload"]')) {
        for (const t of items) mergeBilPageMetadata(t, resolveTrack(t.path));
        mergeTracks(items, { sort: false, silent: true, autoplay: false });
        plReplace(plNormalize(items.map(plToItem)), title, true);
        return;
      }
      const row = e.target.closest('[data-bil-cid]');
      const t = row && items.find(item => item.bilCid === Number(row.dataset.bilCid));
      if (t && !clickItemAction(e, t)) playBil(t);
    };
    markedEl = null;
    markCurrent();
    return;
  }

  /* 收藏夹条目视图：列表区画条目，顶部面板收起。 */
  if (st.view === 'fav') {
    if (home) home.classList.remove('show');
    const fav = st.fav;
    if (fav.busy && !fav.items.length) {
      list.innerHTML = backBtn('返回收藏夹', 'bilfavback')
        + emptyRow('正在读取「' + esc(fav.title || '收藏夹') + '」…');
      count.textContent = '哔哩哔哩 · 收藏夹';
      list.onclick = e => {
        if (e.target.closest('[data-act="bilfavback"]')) bilBack('idle');
      };
      return;
    }
    if (fav.err && !fav.items.length) {
      list.innerHTML = emptyRow('收藏夹内容加载失败：' + esc(fav.err)
        + backBtn('返回收藏夹', 'bilfavback')
        + ' · <span class="lnk" data-bil-favretry2="1">重试</span>');
      count.textContent = '哔哩哔哩 · 失败';
      list.onclick = e => {
        if (e.target.closest('[data-act="bilfavback"]')) { bilBack('idle'); return; }
        if (e.target.closest('[data-bil-favretry2]')) bilFavPage(1);
      };
      return;
    }
    if (!fav.items.length) {
      list.innerHTML = emptyRow('这个收藏夹是空的。'
        + backBtn('返回收藏夹', 'bilfavback'));
      count.textContent = '哔哩哔哩 · 0 首';
      list.onclick = e => {
        if (e.target.closest('[data-act="bilfavback"]')) bilBack('idle');
      };
      return;
    }
    list.innerHTML = backBtn('返回收藏夹', 'bilfavback')
      + fav.items.map(t => itemHTML(t, null)).join('')
      + (fav.hasMore
        ? `<div class="empty-row"><span class="lnk" data-bil-more="1">${fav.busy ? '正在加载…' : '加载更多'}</span></div>`
        : '');
    fillThumbs(list);
    count.textContent = `${fav.title || '收藏夹'} · 已加载 ${fav.items.length} 首`
      + (fav.hasMore ? ' · 还有更多' : '');
    list.onclick = e => {
      if (e.target.closest('[data-act="bilfavback"]')) { bilBack('idle'); return; }
      const more = e.target.closest('[data-bil-more]');
      if (more) { bilLoadMore(); return; }
      const el = e.target.closest('.item');
      if (!el) return;
      const bvid = el.dataset.bil;
      const t = fav.items.find(x => bilBvidOf(x) === bvid);
      if (t && !clickItemAction(e, t)) bilOpenItem(t, 'fav');
    };
    markedEl = null;
    markCurrent();
    return;
  }

  /* 搜索态（有结果/加载中/失败）时收起首页面板 */
  if (st.view === 'search' || st.view === 'error' || st.busy) {
    if (home) home.classList.remove('show');
  } else {
    /* 空态：先画「我的收藏夹」，下面是搜索引导 */
    renderBilFavs();
  }

  if (st.busy) {
    list.innerHTML = emptyRow('正在搜索哔哩哔哩…');
    count.textContent = '哔哩哔哩';
    list.onclick = null;
    return;
  }
  if (st.view === 'error') {
    list.innerHTML = emptyRow('搜索失败：' + esc(st.err || '未知原因')
      + '<br>检查网络，或换个关键词再试。');
    count.textContent = '哔哩哔哩 · 失败';
    list.onclick = null;
    return;
  }
  if (!st.items.length) {
    list.innerHTML = emptyRow(
      '搜索视频标题、UP 主，或粘贴 BV 号和视频链接。'
    );
    count.textContent = '哔哩哔哩';
    list.onclick = null;
    return;
  }
  list.innerHTML = st.items.map((t, i) => itemHTML(t, null, i)).join('');
  fillThumbs(list);
  const pinned = st.items.filter(t => t.pinned).length;
  count.textContent = `搜索到 ${st.items.length} 条` + (st.total > st.items.length ? ` / 共 ${st.total}` : '')
    + (pinned ? ` · 置顶 ${pinned} 条` : '')
    + ' · 播放或查看分集';
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const t = st.items[el.dataset.resultIndex];
      if (t && !clickItemAction(e, t)) bilOpenItem(t, 'search');
  };
  markedEl = null;
  markCurrent();
}

function mergeBilPageMetadata(t, known) {
  if (t.bilPage && known && known !== t) {
    Object.assign(known, t);
    delete known._searchKey;
  }
}

async function playBil(t, sourceLocked = false) {
  if (!t) return;
  /* 搜索结果里没有 cid，点播放后 cid 会被补进曲目、path 跟着从 bil:BV…:0 变成
   * bil:BV…:<cid>。所以再点同一条时不能只看 path —— 先按 bvid 找回已有曲目，
   * 否则同一条视频会在播放列表里出现两次。已明确的分 P 按完整 path 查找。 */
  const bvid = bilBvidOf(t);
  if (t.bilPage === 1 && queueIndexOf(t.path) < 0 && !resolveTrack(t.path)) {
    const qi = queueIndexOf(bilDefaultId(bvid));
    if (qi >= 0) patchBilCid(qi, qTrack(qi), t.bilCid);
  }
  const known = S.tracks.findIndex(x => t.bilPage ? x.path === t.path
    : isBil(x) && bilBvidOf(x) === bvid && (!x.bilPage || x.bilPage === 1));
  const fresh = known < 0;
  const i = fresh ? addTrack(t) : known;
  if (i < 0) return;
  const track = S.tracks[i];
  mergeBilPageMetadata(t, track);
  const qi = t.bilPage ? queueIndexOf(track.path) : -1;
  if (qi >= 0) {
    const item = plToItem(track);
    plItems()[qi] = item;
    Object.assign(S.q[qi], { item, t: track });
    plSave();
  }
  S.libDirty = true;
  if (fresh) toast(`已加入曲库 · ${t.title}`);
  persistLibrary();
  if (sourceLocked) await playAt(plInsertAfterCurrent(S.tracks[i], true), { ignoreFallback:true });
  else await playIndex(i);
}

/* ---------------- 哔哩哔哩登录 ----------------
 * 两条路：扫码（默认，不接触账号密码）与手工导入 Cookie（浏览器里已登录过的人
 * 直接复制一行就行）。两者最终都走同一个保存路径：bil:login / bil:qrPoll → 主进程。
 */
let bilQrTimer = 0;
let bilQrToken = 0;

function bilQrStop(hide) {
  clearTimeout(bilQrTimer);
  bilQrTimer = 0;
  bilQrToken++;
  if (hide) {
    const w = $('#bilQrWrap');
    if (w) w.classList.remove('show');
    const img = $('#bilQrShot');
    if (img) img.innerHTML = '';
    /* 关掉主进程里那个隐藏登录窗，不然它会一直挂着 */
    try { window.api.bilQrCancel(); } catch { /* 忽略 */ }
  }
}

function bilQrState(text, bad) {
  const el = $('#bilQrState');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('err', !!bad);
}

async function bilQrStart() {
  const wrap = $('#bilQrWrap');
  const shot = $('#bilQrShot');
  const box = $('#bilQrBox');
  if (!wrap || !shot) return;
  wrap.classList.add('show');
  box.classList.remove('dead');
  shot.innerHTML = '';
  bilQrState('正在获取二维码…');
  bilQrStop(false);

  let r;
  try { r = await window.api.bilQr(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (!r || !r.ok) {
    box.classList.add('dead');
    bilQrState('获取二维码失败：' + ((r && r.error && r.error.message) || '未知原因')
      + ' · 可以改用下面的「导入 Cookie」', true);
    return;
  }
  /* 主进程会返回官方登录页里的二维码位图（data:image/png）；老版本回的是 svg，两种都认 */
  const qrBox = r.qr || r;
  if (qrBox.img) shot.innerHTML = '<div class="qrimg"><img alt="" src="' + qrBox.img + '"></div>';
  else shot.innerHTML = '<div class="qrimg">' + (qrBox.svg || '') + '</div>';
  bilQrState('请用哔哩哔哩手机客户端扫码');
  const token = ++bilQrToken;
  bilQrTimer = setTimeout(() => bilQrPoll(token), 1500);
}

async function bilQrPoll(token) {
  if (token !== bilQrToken) return;
  let r;
  try { r = await window.api.bilQrPoll(); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (token !== bilQrToken) return;

  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    if (code === 'BIL_QR_GONE' || code === 'BIL_QR_EXPIRED') {
      bilQrStop(false);
      const box = $('#bilQrBox');
      if (box) box.classList.add('dead');
      bilQrState('二维码已失效（约 3 分钟）· 点「重新获取」', true);
      return;
    }
    bilQrState('轮询失败：' + ((r && r.error && r.error.message) || '未知原因'), true);
    bilQrTimer = setTimeout(() => bilQrPoll(token), 3000);
    return;
  }

  if (r.loggedIn) {
    window.PersonalMusic?.accountChanged('bil');
    bilQrStop(true);
    await updateBilNote();
    bilFavsReset();
    await bilEnsureFavs(true);
    toast(`已登录哔哩哔哩${r.nickname ? ' · ' + r.nickname : ''}${r.warning ? '（' + r.warning + '）' : ''}`);
    if (S.srcMode === 'bil') renderBil();
    return;
  }
  if (r.img) {
    const cur = $('#bilQrShot img');
    if (cur && cur.getAttribute('src') !== r.img) cur.setAttribute('src', r.img);
  }
  if (r.state === 'scanned') bilQrState('已扫码，请在手机上确认');
  else if (r.state === 'expired') {
    bilQrStop(false);
    const box = $('#bilQrBox');
    if (box) box.classList.add('dead');
    bilQrState('二维码已失效（约 3 分钟）· 点「重新获取」', true);
    return;
  } else bilQrState('请用哔哩哔哩手机客户端扫码');
  bilQrTimer = setTimeout(() => bilQrPoll(token), 2000);
}

async function bilSaveAuth() {
  const ta = $('#bilCookie');
  const msg = $('#bilMsg');
  const raw = (ta && ta.value || '').trim();
  const say = (t, bad) => { if (msg) { msg.textContent = t; msg.classList.toggle('err', !!bad); } };
  if (!raw) { say('先粘贴 Cookie', true); return; }
  const btn = $('#bilAuthSave');
  if (btn) btn.disabled = true;
  say('正在验证…');
  let r;
  try { r = await window.api.bilLogin(raw); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (btn) btn.disabled = false;

  if (!r || !r.ok) {
    const code = (r && r.error && r.error.code) || '';
    say(code === 'BIL_AUTH_NO_IDENTITY'
      ? '这份 Cookie 里没有 SESSDATA，可能复制的是未登录页面'
      : '保存失败：' + ((r && r.error && r.error.message) || '未知原因'), true);
    return;
  }
  if (ta) ta.value = '';
  S.bil.status = r.status;
  paintBilNote();
  bilFavsReset();
  bilEnsureFavs(true);
  closePops();
  const chk = r.check || {};
  const okVerify = !!chk.ok;
  window.PersonalMusic?.accountChanged('bil');
  toast(okVerify
    ? `已登录哔哩哔哩${chk.nickname ? ' · ' + chk.nickname : ''}`
    : 'Cookie 已保存，但这台机器上没能验证通过（可能是网络或 Cookie 已过期）');
  /* 面板已经关了，但这行字留着也有用：下次打开能立刻看出上次是「验过」还是「只存下」 */
  say(okVerify ? `已保存并验证${chk.nickname ? ' · ' + chk.nickname : ''}` : '已保存（未通过验证，检查网络或 Cookie 是否过期）', !okVerify);
  if (S.srcMode === 'bil') renderBil();
}

async function bilLogout() {
  window.PersonalMusic?.accountChanged('bil');
  try { await window.api.bilLogout(); } catch {}
  S.bil.status = { loggedIn: false };
  bilFavsReset();
  paintBilNote();
  toast('已退出哔哩哔哩');
  if (S.srcMode === 'bil') renderBil();
}

function renderNet() {
  if (S.srcMode !== 'net') return;
  // 顶部这块面板只在「首页 / 歌单详情」出现；搜索时让位给结果列表
  $('#neHome').classList.toggle('show', S.ne.view !== 'search');
  if (S.ne.view === 'coll' && S.ne.coll) return renderColl();
  if (S.ne.view === 'search') return renderSearch();
  return renderHome();
}

function renderSearch() {
  const list = $('#libList');
  const count = $('#libCount');
  if (S.ne.busy) {
    list.innerHTML = emptyRow('正在搜索…');
    count.textContent = '网易云';
    return;
  }
  if (S.ne.err) {
    list.innerHTML = emptyRow('搜索失败：' + esc(S.ne.err));
    count.textContent = '网易云';
    return;
  }
  if (!S.ne.items.length) {
    list.innerHTML = emptyRow(
      '没有找到匹配的曲目。<br>换个关键词，或清空搜索看你的歌单。'
    );
    count.textContent = '网易云 · 无结果';
    list.onclick = null;
    return;
  }
  list.innerHTML = S.ne.items.map((t, i) => itemHTML(t, null, i)).join('');
  fillThumbs(list);
  count.textContent = `搜索到 ${S.ne.items.length} 条 · 播放后自动加入曲库`;
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const t = S.ne.items[el.dataset.resultIndex];
    if (t && !clickItemAction(e, t)) playNet(t);
  };
  markedEl = null;
  markCurrent();
}

function renderHome() {
  const box = $('#neHome');
  const list = $('#libList');
  const cnt = $('#libCount');
  const h = S.ne.home;
  const d = h.data;
  const loading = h.status === 'loading' || h.status === 'idle';
  const guest = !!d && !d.loggedIn;
  const expired = guest && !!d.hasCookie;

  list.innerHTML = '';          // 首页不使用下面的曲目列表，清掉搜索/歌单残留
  list.onclick = null;

  // 整页失败（账号接口都没通）：只留一条可读原因 + 重试，不要半截界面
  if (h.status === 'error') {
    box.innerHTML = neMsg('歌单加载失败：' + esc(h.err), '<div class="ne-act"><button class="ghost" data-act="refresh">重试</button></div>');
    cnt.textContent = '网易云';
    return;
  }

  const parts = [];

  // 1) 两个推荐入口：卡片常驻，未登录只是不可点
  parts.push('<div class="ne-sec"><span>推荐</span><em>' + (guest ? '登录后可用' : '') + '</em></div>');
  parts.push('<div class="ne-recs">'
    + '<div class="rec' + (guest ? ' off' : '') + '" data-act="daily">'
    + '<div class="ri">' + ICON_SUN + '</div><div class="rt">每日推荐</div>'
    + '<div class="rd">' + (guest ? '扫码登录后每天更新' : '按你的口味生成 · 每天更新') + '</div></div>'
    + '<div class="rec' + (guest ? ' off' : '') + '" data-act="fm">'
    + '<div class="ri">' + ICON_FM + '</div><div class="rt">私人FM</div>'
    + '<div class="rd">' + (guest ? '扫码登录后可用' : '无限流 · 每次加载一批') + '</div></div>'
    + '</div>');

  // 2) 推荐歌单：公开接口，未登录也能看，所以它单独成败
  const picked = d && d.picked && d.picked.list;
  parts.push('<div class="ne-sec"><span>推荐歌单</span>' + (picked && picked.length ? '<em>' + picked.length + ' 个</em>' : '') + '</div>');
  if (loading) parts.push(skeletonRows(2));
  else if (picked && picked.length) parts.push(picked.map(p => neRow(p, 'picked')).join(''));
  else if (d && d.pickedError) parts.push(neMsg('推荐歌单加载失败：' + esc(d.pickedError.message)));
  else if (d) parts.push(neMsg('暂时没有推荐歌单。'));

  // 3) 我创建的歌单
  const mineList = d && d.mine && d.mine.list;
  parts.push('<div class="ne-sec"><span>我创建的歌单</span>'
    + (mineList ? '<em>' + mineList.length + ' 个</em>' : '')
    + '<button data-act="refresh">刷新</button></div>');

  if (loading) {
    parts.push(skeletonRows(3));
  } else if (guest) {
    parts.push(neMsg(
      expired
        ? '登录已过期，重新扫码后加载你的歌单。'
        : '未登录。扫码后显示这个账号下你创建的歌单、每日推荐和私人FM。',
      neLoginBox
    ));
  } else if (d.mineError) {
    const e = d.mineError;
    const auth = e.code === 'NE_LOGIN_REQUIRED';
    parts.push(neMsg(
      auth ? '登录已过期，重新扫码后加载你的歌单。' : '你的歌单加载失败：' + esc(e.message),
      auth ? neLoginBox : '<div class="ne-act"><button class="ghost" data-act="refresh">重试</button></div>'
    ));
  } else if (mineList && mineList.length) {
    parts.push(mineList.map(p => neRow(p, p.special === 'like' ? 'like' : 'mine')).join(''));
    if (d.mine.subscribed) parts.push('<div class="ne-foot">已隐藏 ' + d.mine.subscribed + ' 个收藏的歌单 · 这里只列你自己创建的</div>');
  } else {
    parts.push(neMsg('这个账号还没有创建歌单，可以在网易云 App 里新建后再刷新。'));
  }

  box.innerHTML = parts.join('');
  cnt.textContent = mineList ? mineList.length + ' 个歌单' : '网易云';
  fillCovers(box);
}

function renderColl() {
  const c = S.ne.coll;
  const box = $('#neHome');
  const list = $('#libList');
  const cnt = $('#libCount');

  box.innerHTML = backBtn('返回歌单', 'back')
    + '<div class="ne-head"><div class="ne-title"><b>' + esc(c.name) + '</b><small>' + esc(c.sub || '') + '</small></div>'
    + (c.kind === 'fm' ? '<button class="ne-mini" data-act="fm">换一批</button>' : '')
    + '</div>';

  if (c.status === 'loading') {
    list.innerHTML = emptyRow('正在读取…');
    list.onclick = null;
    cnt.textContent = '网易云';
    return;
  }
  if (c.status === 'error') {
    const auth = c.err && c.err.code === 'NE_LOGIN_REQUIRED';
    list.innerHTML = emptyRow(auth
      ? '登录已过期，重新扫码后再试。' + neLoginBox
      : '读取失败：' + esc((c.err && c.err.message) || '未知原因') + '<br>返回后重新打开，或稍后再试。');
    list.onclick = null;
    cnt.textContent = '网易云';
    return;
  }
  if (!c.tracks.length) {
    list.innerHTML = emptyRow(c.kind === 'fm' ? '私人FM 这次没有返回曲目，点「换一批」再试。' : '这个歌单是空的。');
    list.onclick = null;
    cnt.textContent = '网易云';
    return;
  }

  list.innerHTML = c.tracks.map(t => itemHTML(t, null)).join('');
  fillThumbs(list);
  cnt.textContent = '播放后自动加入曲库';    // 数量已经在标题下写了，这里不再重复
  list.onclick = e => {
    const el = e.target.closest('.item');
    if (!el) return;
    const t = c.tracks.find(x => String(x.netId) === el.dataset.ne);
    if (t && !clickItemAction(e, t)) playNet(t);
  };
  markedEl = null;
  markCurrent();
}

const NE_ORIGIN = { like: '我喜欢的音乐', picked: '推荐歌单', mine: '我创建的歌单' };

async function neOpenColl(kind, id, name, origin) {
  const seq = ++S.ne.collSeq;
  S.ne.view = 'coll';
  S.ne.coll = {
    kind, id,
    name: name || (kind === 'daily' ? '每日推荐' : kind === 'fm' ? '私人FM' : '歌单'),
    sub: kind === 'playlist' ? (NE_ORIGIN[origin] || '歌单') : '',
    status: 'loading', err: null, tracks: []
  };
  renderNet();

  let r;
  try {
    if (kind === 'daily') r = await window.api.neDaily();
    else if (kind === 'fm') r = await window.api.neFm(8);
    else r = await window.api.nePlaylist(id);
  } catch (e) { r = { ok: false, error: { code: 'NE_ERROR', message: String((e && e.message) || e) } }; }
  if (seq !== S.ne.collSeq) return;          // 期间返回/又开了别的，旧结果丢掉

  if (!r || !r.ok) {
    S.ne.coll.status = 'error';
    S.ne.coll.err = (r && r.error) || { code: 'NE_ERROR', message: '读取失败' };
    if (S.ne.coll.err.code === 'NE_LOGIN_REQUIRED') {
      // 登录失效：顺手把首页也标成过期，否则用户会以为只是这个歌单坏了
      S.ne.loggedIn = false;
      paintNeNote();
      S.ne.home = { status: 'idle', err: '', data: null };
      neEnsureHome(true);
    }
    renderNet();
    return;
  }

  const tracks = r.tracks || [];
  S.ne.coll.tracks = tracks;
  S.ne.coll.coverUrl = r.coverUrl || '';
  S.ne.coll.status = 'ready';
  if (kind === 'playlist') {
    S.ne.coll.name = r.name || S.ne.coll.name;
    S.ne.coll.id = r.id || id;
    S.ne.coll.sub = `${r.count || tracks.length} 首 · ${NE_ORIGIN[origin] || '歌单'}`;
  } else if (kind === 'daily') {
    S.ne.coll.sub = `${tracks.length} 首 · ${r.day || '今天'}`;
  } else {
    S.ne.coll.sub = `${tracks.length} 首 · 每次换一批`;
  }
  renderNet();
}

/* 抽屉里所有带 data-act 的元素都从这里派发（首页与列表容器是兄弟节点，
 * 必须在共同父级上委托，否则歌单详情里的按钮会收不到点击）。 */
function onNeAction(e) {
  const el = e.target.closest('[data-act]');
  if (!el || !$('#dLib').contains(el)) return;
  const act = el.dataset.act;

  if (act === 'login') { neGotoLogin(); return; }
  if (act === 'refresh') { neEnsureHome(true); return; }
  if (act === 'back') {
    S.ne.collSeq++;
    S.ne.coll = null;
    S.ne.view = 'home';
    neEnsureHome();
    renderNet();
    return;
  }
  if (act === 'daily' || act === 'fm') {
    const d = S.ne.home.data;
    if (!d) { neEnsureHome(true); return; }            // 还没拿到数据（或刚好失败）
    if (!d.loggedIn) {
      toast('扫码登录后才能用' + (act === 'daily' ? '每日推荐' : '私人FM'));
      neGotoLogin();
      return;
    }
    neOpenColl(act, 0, act === 'daily' ? '每日推荐' : '私人FM', '');
    return;
  }
  if (act === 'pl') {
    const id = Number(el.dataset.id);
    if (!id) return;
    neOpenColl('playlist', id, el.dataset.name || '', el.dataset.origin || 'mine');
  }
}

function neGotoLogin() {
  openDrawer($('#dSet'), 'secAcc');
  if (!qrShown()) setTimeout(qrStart, 80);
}

async function playNet(t, sourceLocked = false) {
  const fresh = !S.tracks.some(x => x.path === t.path);
  const i = addTrack(t);
  if (i < 0) return;
  S.libDirty = true;
  if (S.srcMode === 'local') renderLibrary();
  persistLibrary();
  if (fresh) toast(`已加入曲库 · ${t.title}`);
  if (sourceLocked) await playAt(plInsertAfterCurrent(S.tracks[i], true), { ignoreFallback:true });
  else await playIndex(i);
}

async function openNeLink() {
  const el = $('#neLink');
  const v = (el.value || '').trim();
  if (!v) { toast('先粘贴链接或 ID'); return; }

  el.disabled = true;
  let r;
  try { r = await window.api.neLink(v); }
  catch (e) { r = { ok: false, error: { message: String(e && e.message || e) } }; }
  if (!r || !r.ok) {
    el.disabled = false;
    toast('链接解析失败：' + ((r && r.error && r.error.message) || '未知原因'));
    return;
  }
  if (!r.link) {
    el.disabled = false;
    toast('没认出链接 · 支持歌曲 / 歌单 / 专辑');
    return;
  }

  if (r.link.kind === 'song') {
    let d;
    try { d = await window.api.neSongs([r.link.id]); }
    catch (e) { d = { ok: false, error: { message: String(e && e.message || e) } }; }
    el.disabled = false;
    if (!d || !d.ok) { toast('读取失败：' + ((d && d.error && d.error.message) || '')); return; }
    if (!d.tracks || !d.tracks.length) { toast('没找到这首歌（可能已下架）'); return; }
    el.value = '';
    await playNet(d.tracks[0]);
    return;
  }

  toast(r.link.kind === 'playlist' ? '正在读取歌单…' : '正在读取专辑…', 0);
  let d;
  try {
    d = r.link.kind === 'playlist'
      ? await window.api.nePlaylist(r.link.id)
      : await window.api.neAlbum(r.link.id);
  } catch (e) { d = { ok: false, error: { message: String(e && e.message || e) } }; }
  el.disabled = false;
  if (!d || !d.ok) { toast('读取失败：' + ((d && d.error && d.error.message) || '')); return; }
  if (!d.tracks || !d.tracks.length) { toast('这个' + (r.link.kind === 'playlist' ? '歌单' : '专辑') + '是空的'); return; }

  el.value = '';
  const n = mergeTracks(d.tracks, { sort: false, silent: true });
  setSource('local');       // 导入后直接看曲库，比自己再切一次顺
  toast(`${r.link.kind === 'playlist' ? '歌单' : '专辑'}「${d.name}」· 共 ${d.count || d.tracks.length} 首${n ? `，新增 ${n} 首` : '，已全部在曲库中'}`, 3200);
}
