'use strict';

/* ------------------------------------------------------------------ 启动 */
(async function init() {
  if (!window.api) {                       // preload 没加载起来时不要抛一堆看不懂的错
    document.body.innerHTML = '<div style="padding:40px;font-size:14px">预加载脚本未加载，请重新安装应用。</div>';
    return;
  }
  // 配置读不出来也要能开：坏文件已在主进程改名留档，这里退到默认值继续跑
  const [settings, userLists] = await Promise.allSettled([window.api.getSettings(), window.api.getUserLists?.()]);
  S.settings = settings.status === 'fulfilled' ? settings.value : null;
  if (userLists.status === 'fulfilled' && userLists.value) installUserLists(userLists.value);
  const saved = (S.settings && typeof S.settings === 'object') ? S.settings : {};
  // 有没有显式存过 playlist：没有（= 这个功能上线前的老配置）就在曲库加载后用曲库播一次种
  const hadPlaylist = Object.prototype.hasOwnProperty.call(saved, 'playlist');
  if (!S.settings || typeof S.settings !== 'object') S.settings = { ...FALLBACK_SETTINGS };
  S.settings = { ...FALLBACK_SETTINGS, ...S.settings };
  S.settings.keyMap = M7Settings.normalizeKeyMap(S.settings.keyMap);
  S.settings.customTheme = normalizeCustomTheme(S.settings.customTheme);
  // 手改过 settings.json 的人什么都能写出来：只保留类型/范围可信的值，
  // 否则 audio.volume 超范围会直接抛 IndexSizeError。
  S.settings.volume = clamp(Number(S.settings.volume), 0, 1);
  if (!Number.isFinite(S.settings.volume)) S.settings.volume = 0.78;
  S.settings.playMode = migratePlayMode(saved);
  if (!S.settings.playPos || typeof S.settings.playPos !== 'object') S.settings.playPos = null;
  if (typeof S.settings.lyricTrans !== 'boolean') S.settings.lyricTrans = true;
  if (!S.settings.lyricOffsets || typeof S.settings.lyricOffsets !== 'object' || Array.isArray(S.settings.lyricOffsets)) S.settings.lyricOffsets = {};
  if (typeof S.settings.autoCheckUpdate !== 'boolean') S.settings.autoCheckUpdate = true;
  S.settings.usbExclusive = !!S.settings.usbExclusive;
  if (typeof S.settings.exclusiveDeviceId !== 'string') S.settings.exclusiveDeviceId = '';
  if (!['off', 'track', 'album'].includes(S.settings.replayGain)) S.settings.replayGain = 'off';
  S.settings.rgPreamp = Math.round(clamp(Number(S.settings.rgPreamp) || 0, -6, 6) * 2) / 2;
  S.settings.rgBypassBitPerfect = S.settings.rgBypassBitPerfect !== false;
  S.settings.peq = peqCore.normalizePeqConfig(S.settings.peq);
  S.settings.watchDirs = Array.isArray(S.settings.watchDirs) ? S.settings.watchDirs.filter(dir => typeof dir === 'string' && dir) : [];
  S.settings.autoSyncDirs = S.settings.autoSyncDirs !== false;
  S.settings.playlist = plNormalize(S.settings.playlist);
  if (!['auto', 'dark', 'light'].includes(S.settings.theme)) S.settings.theme = 'auto';
  S.settings.lat = Number.isFinite(Number(S.settings.lat)) ? clamp(Number(S.settings.lat), -89.9, 89.9) : 31.2304;
  S.settings.lon = Number.isFinite(Number(S.settings.lon)) ? clamp(Number(S.settings.lon), -180, 180) : 121.4737;

  audio.volume = S.settings.volume;
  audio.muted = !!S.settings.muted;
  $('#volRange').value = Math.round(S.settings.volume * 100);
  $('#muteMark').classList.toggle('on', !!S.settings.muted);
  $('#inGeo').value = `${S.settings.lat}, ${S.settings.lon}`;

  if (S.settings.sinkId) {
    try { await audio.setSinkId(S.settings.sinkId); }
    catch {}
  }
  bind();
  plBind();                             // 播放列表入口（原音质标签位置）
  if (window.P2) window.P2.init();
  syncToggles();
  renderReplayGainSettings();
  renderWatchDirs();
  plSyncBadge();
  applyTransVisibility();               // 先按上次的选择定好译文显隐，再画歌词
  setSource(S.settings.radioEnabled === true ? window.PersonalMusic.lastSource() : 'local');
  // 上次扫过码的话，开机就把歌单在后台取回来：等用户点开「网易云」时已经是现成的
  updateNeNote().then(() => { if (S.ne.loggedIn) neEnsureHome(); }).catch(() => {});
  setAccent(NEUTRAL, false);
  applyTheme();
  measureScrub();
  paintMeta();
  renderLyrics();
  // 只有「曲库是空的」时候封面才是导入入口；有歌但没封面时点它不该弹文件框
  $('#cover').onclick = () => { if ($('#cover').classList.contains('onboard')) $('#btnAddFiles').click(); };

  syncClock();
  renderFrameOnce();                         // 初始静止态画一帧即可，播放时再启动 rAF 循环
  window.api.isFullscreen().then(applyFs).catch(() => {});

  try { S.tracks = ((await window.api.getLibrary()) || []).map(stripHeavy); }
  catch { S.tracks = []; }
  rebuildLibIndex();
  reconcileUserListIds();
  /* 老配置里没有 playlist（这个版本之前没有这个功能）：用曲库播一次种，
   * 免得升级后一开就是空列表、什么都播不了。用户清空过列表（存了 []）就不再播种。 */
  if (!hadPlaylist && S.tracks.length) {
    S.settings.playlist = S.tracks.map(plToItem);
    plSave();
  }
  rebuildQueue();
  renderLibrary();
  plSyncBadge();
  renderPl();
  window.PersonalMusic.bind();
  await loadDevices();
  if (window.api.consumeOpenFiles) {
    window.api.onOpenFiles(files => enqueueOpenFiles(files));
    enqueueOpenFiles(window.api.consumeOpenFiles().catch(() => []), true);
  } else window.PersonalMusic.coldStart();
  setTimeout(() => {
    if (S.settings.autoSyncDirs && S.settings.watchDirs.length) void syncLocalLibrary({ silent: true });
  }, 2000);

  syncTaskbarState(true);
  healNetCovers();                       // 补齐老数据里缺失的网易云封面（后台跑，不挡启动）

  idnInit();
  registerGlobalKeys();
  /* 设置页的版本号取自打包元数据（package.json 的 version），不再手写常量 */
  if (window.api && window.api.appVersion) {
    window.api.appVersion().then(v => { const el = document.getElementById('verNum'); if (el) el.textContent = 'v' + v; }).catch(() => {});
  }
  if (S.settings.autoCheckUpdate !== false) {
    setTimeout(() => { updCheck({ silent: true }).catch(() => {}); }, 3500);
  }
  const op = new URLSearchParams(location.search).get('open');
  if (op === 'lib') openDrawer($('#dLib'));
  else if (op === 'set') openDrawer($('#dSet'));
  setInterval(() => { if (S.settings.theme === 'auto') applyTheme(); }, 60000);
})().catch(e => {
  // 任何初始化异常都别留一块白屏：至少给一句人话
  try { toast('初始化失败：' + ((e && e.message) || e), 6000); } catch {}
  console.error('init failed', e);
});
