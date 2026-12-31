(function (root, factory) {
  const commonJS = typeof module === 'object' && module.exports;
  const api = factory(commonJS ? require('./theme.js') : root.NckikCore.theme,
    commonJS ? require('./cue.js') : root.NckikCore.cue,
    commonJS ? require('./peq.js') : root.NckikCore.peq,
    commonJS ? require('./stats.js') : root.NckikCore?.stats,
    commonJS ? require('./device-profiles.js') : root.NckikCore.deviceProfiles);
  if (commonJS) module.exports = api;
  if (root) {
    root.NckikCore = root.NckikCore || {};
    root.NckikCore.playlistCodec = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (theme, cue, peq, stats, deviceProfiles) {
  'use strict';

  const PLAYLIST_JSON_EXT = '.nckik-pl.json';
  const PLAYLIST_ONLINE_ID = /^(?:ne:\d+|bil:BV[0-9A-Za-z]{10}(?::\d+)?|qq:[0-9A-Za-z]{8,24}|kg:[0-9A-Fa-f]{32})$/;
  const textField = value => typeof value === 'string' ? value : '';
  const durationSeconds = value => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  // 默认沿用歌单路径的分隔符，宿主可按自身规则解析文件地址和相对路径。
  const isWindowsPath = value => /^(?:[a-z]:|\\\\)/i.test(value) || (!value.startsWith('/') && value.includes('\\'));

  function resolvePlaylistPath(filePath, id) {
    const windows = isWindowsPath(filePath);
    const separator = windows ? '\\' : '/';
    const base = windows ? filePath.replaceAll('/', '\\') : filePath;
    const entry = windows ? id.replaceAll('/', '\\') : id;
    const prefix = windows ? (/^(?:[a-z]:|\\\\[^\\]+\\[^\\]+)/i.exec(base)?.[0] || '') : '';
    const dir = base.slice(prefix.length, base.lastIndexOf(separator) + 1);
    const joined = entry.startsWith(separator) ? entry : dir + entry;
    const rooted = joined.startsWith(separator) || prefix.startsWith('\\\\');
    const parts = [];
    for (const part of joined.split(separator)) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (parts.length && parts.at(-1) !== '..') parts.pop();
        else if (!rooted) parts.push(part);
      } else {
        parts.push(part);
      }
    }
    return prefix + (rooted ? separator : '') + (parts.join(separator) || (!prefix && !rooted ? '.' : ''));
  }

  function playlistFileURLToPath(value, filePath) {
    const url = new URL(value);
    const windows = isWindowsPath(filePath);
    if (/%2f/i.test(url.pathname) || (windows && /%5c/i.test(url.pathname))) {
      throw new Error('无效的文件地址');
    }
    const pathname = decodeURIComponent(url.pathname);
    if (windows) {
      const id = pathname.replaceAll('/', '\\');
      if (url.hostname) return '\\\\' + url.hostname + id;
      if (/^\\[a-z]:\\/i.test(id)) return id.slice(1);
    } else if (!url.hostname) {
      return pathname;
    }
    throw new Error('无效的本地文件地址');
  }

  function playlistBasename(id) {
    const name = id.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1);
    const dot = name.lastIndexOf('.');
    return dot > 0 && name !== '..' ? name.slice(0, dot) : name;
  }

  function normalizePlaylistFileItems(list) {
    const seen = new Set();
    const items = [];
    for (const row of list) {
      const id = textField(row?.id);
      if (!id || /[\0\r\n]/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const item = {
        id, title: textField(row.title) || '未知曲目', artist: textField(row.artist),
        album: textField(row.album), albumMid: textField(row.albumMid), duration: durationSeconds(row.duration)
      };
      if (/^(?:https?:)?\/\//i.test(textField(row.coverUrl))) item.coverUrl = row.coverUrl;
      items.push(item);
    }
    return items;
  }

  function encodePlaylist(items, format, exportedAt) {
    if (format === 'json') {
      return JSON.stringify({ version: 1, exportedAt: exportedAt ?? new Date().toISOString(), items }, null, 2) + '\n';
    }
    const oneLine = value => value.replace(/[\r\n]+/g, ' ');
    const lines = ['#EXTM3U'];
    for (const { id, title, artist, duration } of items) {
      lines.push('#EXTINF:' + duration + ',' + oneLine(artist) + ' - ' + oneLine(title), id);
    }
    return lines.join('\n') + '\n';
  }

  function decodePlaylist(text, format, filePath = '', {
    fileURLToPath = playlistFileURLToPath,
    resolveRelative = resolvePlaylistPath,
    basename = playlistBasename
  } = {}) {
    const body = text.replace(/^\uFEFF/, '');
    if (format === 'json') {
      const data = JSON.parse(body);
      if (data?.version !== 1 || !Array.isArray(data.items)) throw new Error('无效的 Nckik 歌单');
      return normalizePlaylistFileItems(data.items);
    }
    const rows = [];
    let info = null;
    for (const raw of body.split(/\r\n|[\r\n]/)) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#')) {
        const match = /^#EXTINF\s*:\s*(-?\d+(?:\.\d+)?)\s*,(.*)$/i.exec(line);
        if (match) {
          const label = match[2];
          const cut = label.indexOf(' - ');
          info = {
            title: (cut < 0 ? label : label.slice(cut + 3)).trim(),
            artist: cut < 0 ? '' : label.slice(0, cut).trim(),
            duration: durationSeconds(match[1])
          };
        }
        continue;
      }
      const meta = info;
      info = null;
      if (line.includes('\0')) continue;
      let id = line;
      if (!PLAYLIST_ONLINE_ID.test(id)) {
        try {
          if (/^file:\/\//i.test(id)) {
            const { hash } = new URL(id);
            id = fileURLToPath(id, filePath);
            if (hash && cue.isCueTrackPath(id + hash)) id += hash;
          }
          else if (/^[a-z][a-z\d+.-]*:\/\//i.test(id) && !/^[a-z]:/i.test(id)) continue;
          else if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(id)) id = resolveRelative(filePath, id);
        } catch { continue; }
      }
      rows.push({
        ...meta, id,
        title: meta?.title || (PLAYLIST_ONLINE_ID.test(id) ? id : basename(id))
      });
    }
    return normalizePlaylistFileItems(rows);
  }

  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const cleanNumber = value => Number.isFinite(value) && value >= 0 ? value : 0;
  const dataImageRef = /data(?::|%3a)image(?:\/|%2f)/i;
  const cleanText = (value, limit) => typeof value === 'string' && !/^\s*data:/i.test(value) && !dataImageRef.test(value)
    ? value.slice(0, limit) : '';
  const bilTrackId = /^bil:BV[0-9A-Za-z]{10}(?::\d+)?$/;
  const bilLyricId = /^(?:ne:[1-9]\d*|qq:[0-9A-Za-z]{8,24})$/;

  function normalizeBilLyricBinding(row) {
    if (!isRecord(row)) return null;
    const updatedAt = cleanNumber(row.updatedAt);
    if (row.disabled === true) return { disabled: true, updatedAt };
    if (!bilLyricId.test(textField(row.key))) return null;
    return {
      key: row.key, saveTr: row.saveTr !== false, title: cleanText(row.title, 120),
      artist: cleanText(row.artist, 80), sourceLabel: cleanText(row.sourceLabel, 40), updatedAt
    };
  }

  function normalizeBilLyricBindings(value) {
    const entries = [];
    for (const [key, row] of Object.entries(isRecord(value) ? value : {})) {
      if (!bilTrackId.test(key)) continue;
      const binding = normalizeBilLyricBinding(row);
      if (binding) entries.push([key, binding]);
    }
    return Object.fromEntries(entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 500));
  }

  function bilLyricBindingFor(bindings, key) {
    if (!bilTrackId.test(textField(key))) return;
    const base = key.replace(/:\d+$/, '');
    return bindings?.[key] || bindings?.[base + ':0'] || bindings?.[base];
  }

  // 全来源统一配词绑定（兼容网易云 / QQ / 哔哩哔哩 / 酷狗及可移植本地指纹 local:<sha256>）
  const normalizeLyricBinding = normalizeBilLyricBinding;

  function normalizeLyricBindings(value, { allowLocalPath = false } = {}) {
    const entries = [];
    for (const [key, row] of Object.entries(isRecord(value) ? value : {})) {
      const validKey = onlineTrackId.test(key) || portableLocalId.test(key)
        || (allowLocalPath && validListId(key) && pathLikeId.test(key));
      if (!validKey) continue;
      const binding = normalizeLyricBinding(row);
      if (binding) entries.push([key, binding]);
    }
    return Object.fromEntries(entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 500));
  }

  function lyricBindingFor(bindings, key) {
    const id = textField(key);
    if (!id || !isRecord(bindings)) return;
    if (Object.hasOwn(bindings, id)) return bindings[id];
    if (bilTrackId.test(id)) return bilLyricBindingFor(bindings, id);
  }

  function portableLyricBindings(value, library, hashFn) {
    const raw = isRecord(value) ? value : {};
    const localIds = new Map();
    if (typeof hashFn === 'function') {
      for (const track of Array.isArray(library) ? library : []) {
        if (isRecord(track) && pathLikeId.test(track.path || '')) localIds.set(track.path, localBackupId(track, hashFn));
      }
    }
    const mapped = {};
    for (const [key, row] of Object.entries(raw)) {
      const targetKey = pathLikeId.test(key) ? localIds.get(key) : key;
      if (!targetKey) continue;
      const binding = normalizeLyricBinding(row);
      if (!binding) continue;
      if (!mapped[targetKey] || binding.updatedAt >= mapped[targetKey].updatedAt) mapped[targetKey] = binding;
    }
    return normalizeLyricBindings(mapped);
  }

  function bindBackupLyricBindings(bindings, library, hashFn) {
    const cleaned = normalizeLyricBindings(bindings, { allowLocalPath: true });
    if (!Array.isArray(library) || typeof hashFn !== 'function') return cleaned;
    const known = new Map();
    for (const track of library) {
      if (!isRecord(track) || !pathLikeId.test(track.path || '')) continue;
      const id = localBackupId(track, hashFn);
      if (!known.has(id)) known.set(id, track.path);
      else if (known.get(id) !== track.path) known.set(id, '');
    }
    const rebound = {};
    for (const [key, row] of Object.entries(cleaned)) {
      const targetKey = portableLocalId.test(key) ? (known.get(key) || key) : key;
      if (!rebound[targetKey] || row.updatedAt >= rebound[targetKey].updatedAt) rebound[targetKey] = row;
    }
    return normalizeLyricBindings(rebound, { allowLocalPath: true });
  }
  const validListId = id => typeof id === 'string' && !!id.trim() && !/[\x00-\x1f]|^\s*data:/i.test(id);
  const listSources = new Map([['ne', 'netease'], ['bil', 'bilibili'], ['qq', 'qqapp'], ['kg', 'kugou']]);

  const sourceOfTrackId = id => listSources.get(id.split(':', 1)[0]);

  function cleanTrackRef(row, id) {
    const source = id.includes(':') ? sourceOfTrackId(id) : undefined;
    const item = {
      id,
      title: cleanText(row.title, 120) || '未知曲目',
      artist: cleanText(row.artist, 80),
      duration: cleanNumber(row.duration),
      source: source || (['netease', 'bilibili', 'qqapp', 'kugou'].includes(row.source) ? row.source : 'local')
    };
    for (const [field, max] of [['album', 120], ['albumMid', 40]]) {
      const value = cleanText(row[field], max);
      if (value) item[field] = value;
    }
    if (typeof row.coverUrl === 'string' && /^(?:https?:)?\/\//i.test(row.coverUrl) && !dataImageRef.test(row.coverUrl)) {
      try {
        const url = new URL(row.coverUrl.startsWith('//') ? 'https:' + row.coverUrl : row.coverUrl);
        if (!url.username && !url.password && url.href.length <= 2048) item.coverUrl = url.href;
      } catch {}
    }
    return item;
  }

  function* normalizeFallbackCandidates(candidates) {
    for (const row of candidates) {
      const id = row?.targetId || row?.path || row?.id;
      if (typeof id !== 'string') continue;
      yield { ...cleanTrackRef(row, id), fee: row.fee, vip: row.vip };
    }
  }

  function excludedFallbackSources(orig) {
    const excluded = new Set(Array.isArray(orig.excludeSources) ? orig.excludeSources : []);
    excluded.add(orig.source);
    excluded.add(sourceOfTrackId(String(orig.id || '')));
    return excluded;
  }

  const USER_LISTS_VERSION = 2;

  function cleanList(list, timestamp, limit, allowRepeats = false) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const items = [];
    for (const row of list) {
      if (!isRecord(row) || !validListId(row.id) || (!allowRepeats && seen.has(row.id))) continue;
      seen.add(row.id);
      const item = cleanTrackRef(row, row.id);
      if (Number.isFinite(row[timestamp]) && row[timestamp] >= 0) item[timestamp] = row[timestamp];
      items.push(item);
      if (items.length >= limit) break;
    }
    return items;
  }

  function cleanPlaylists(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const playlists = [];
    for (const row of list) {
      if (!isRecord(row) || !validListId(row.id)) continue;
      const id = row.id.trim();
      const name = typeof row.name === 'string' ? cleanText(row.name.trim(), 60).trimEnd() : '';
      if (!name || seen.has(id)) continue;
      seen.add(id);
      playlists.push({
        id, name, createdAt: cleanNumber(row.createdAt), updatedAt: cleanNumber(row.updatedAt),
        ...(row.allowRepeats === true ? { allowRepeats: true } : {}),
        tracks: cleanList(row.tracks, 'addedAt', 2000, row.allowRepeats === true)
      });
      if (playlists.length >= 100) break;
    }
    return playlists;
  }

  function cleanSourceFallbacks(value) {
    const mappings = new Map();
    for (const [id, row] of Object.entries(isRecord(value) ? value : {})) {
      if (!validListId(id) || !isRecord(row) || !validListId(row.targetId)) continue;
      const { id: targetId, ...track } = cleanTrackRef(row, row.targetId.trim());
      mappings.set(id.trim(), { targetId, ...track, updatedAt: cleanNumber(row.updatedAt) });
      if (mappings.size >= 500) break;
    }
    return Object.fromEntries(mappings);
  }

  function normalizeUserLists(raw) {
    const data = isRecord(raw) ? raw : {};
    return {
      version: USER_LISTS_VERSION,
      updatedAt: cleanNumber(data.updatedAt),
      favorites: cleanList(data.favorites, 'addedAt', Infinity),
      history: cleanList(data.history, 'playedAt', 200),
      playlists: cleanPlaylists(data.playlists),
      sourceFallbacks: cleanSourceFallbacks(data.sourceFallbacks)
    };
  }

  const BACKUP_SETTINGS_ALLOWLIST = Object.freeze([
    'theme', 'glassStyle', 'customTheme', 'volume', 'shuffle', 'repeat', 'muted', 'lat', 'lon', 'city', 'globalKeys',
    'flowingLight', 'flowStrength', 'flowSpeed', 'flowBlur', 'lyricSpeed',
    'quality', 'lyricTrans', 'lyricOffsets', 'closeAction', 'taskbarProgress', 'lowMotion',
    'dlyrLocked', 'dlyrStyle', 'keyMap', 'usbExclusive', 'gapless', 'replayGain', 'rgPreamp',
    'rgBypassBitPerfect', 'peq', 'rgTargetLufs', 'crossfadeSec', 'fadeOnPause', 'crossfadeSameAlbumGapless',
    'deviceProfilesEnabled', 'deviceSafeVolumeCap', 'deviceSafeVolumeMax', 'deviceProfiles',
    'autoSyncDirs', 'autoSourceFallback', 'unplayableAction', 'bilAutoLyric', 'bilLyricBindings', 'lyricBindings'
  ]);

  const onlineTrackId = /^(?:ne|bil|qq|kg):[a-z0-9_-]+(?::[a-z0-9_-]+)*$/i;
  const pathLikeId = /[\\/]|^(?:[a-z]:|file:)/i;
  const portableLocalId = /^local:[a-f0-9]{64}$/;
  const backupSettingEnums = {
    theme: ['auto', 'dark', 'light'], glassStyle: ['frosted', 'liquid'], repeat: ['off', 'one', 'all'],
    quality: ['standard', 'higher', 'exhigh', 'lossless', 'hires'], closeAction: ['exit', 'tray'],
    unplayableAction: ['fallback', 'skip'],
    replayGain: ['off', 'track', 'album']
  };
  const backupSettingRanges = { volume: [0, 1], lat: [-89.9, 89.9], lon: [-180, 180], rgPreamp: [-6, 6],
    rgTargetLufs: [-24, -10], deviceSafeVolumeMax: [0, 1] };
  const shortcutModifiers = /^(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)$/i;
  const shortcutKey = /^(?:[!-~]|F(?:[1-9]|1\d|2[0-4])|Left|Right|Up|Down|Space|Plus|Backspace|Delete|Insert|Enter|Return|Tab|Escape|Esc|Home|End|PageUp|PageDown|Capslock|Numlock|Scrolllock|PrintScreen|Pause|VolumeUp|VolumeDown|VolumeMute|MediaPlayPause|MediaStop|MediaNextTrack|MediaPreviousTrack|num(?:\d|dec|add|sub|mult|div))$/i;

  function isBackupAccelerator(value) {
    if (typeof value !== 'string' || value.length > 80) return false;
    const text = value.trim();
    if (!text) return true;
    const parts = text.split('+');
    return shortcutKey.test(parts.pop()) && parts.every(part => shortcutModifiers.test(part));
  }

  function backupSettings(raw, { defaultSettings, normalizeDlyrStyle, normalizeKeyMap }) {
    const settings = {};
    for (const key of BACKUP_SETTINGS_ALLOWLIST) {
      if (!Object.hasOwn(raw, key)) continue;
      const value = raw[key];
      if (Object.hasOwn(backupSettingEnums, key)) {
        if (backupSettingEnums[key].includes(value)) settings[key] = value;
      } else if (Object.hasOwn(backupSettingRanges, key)) {
        const [min, max] = backupSettingRanges[key];
        if (Number.isFinite(value)) settings[key] = Math.max(min, Math.min(max, value));
      } else if (key === 'crossfadeSec') {
        if (Number.isFinite(value)) settings[key] = Math.round(Math.max(0, Math.min(12, value)) * 10) / 10;
      } else if (key === 'deviceProfiles') {
        if (isRecord(value)) settings[key] = deviceProfiles.normalizeDeviceProfiles(value, settings.peq?.devicePresets);
      } else if (key === 'city') {
        if (typeof value === 'string' && /^[\p{L}\p{M}\p{N} .,'’·()\-]*$/u.test(value)) settings.city = value.slice(0, 80);
      } else if (key === 'lyricOffsets' && isRecord(value)) {
        settings.lyricOffsets = Object.fromEntries(Object.entries(value)
          .filter(([id, offset]) => onlineTrackId.test(id) && Number.isFinite(offset))
          .map(([id, offset]) => [id, Math.max(-15, Math.min(15, offset))]));
      } else if (key === 'bilLyricBindings' && isRecord(value)) {
        settings.bilLyricBindings = normalizeBilLyricBindings(value);
      } else if (key === 'lyricBindings' && isRecord(value)) {
        settings.lyricBindings = normalizeLyricBindings(value);
      } else if (key === 'peq' && isRecord(value)) {
        settings.peq = peq.normalizePeqConfig(value);
        if (!Object.hasOwn(raw, 'deviceProfiles') && Object.keys(settings.peq.devicePresets).length) {
          settings.deviceProfiles = deviceProfiles.normalizeDeviceProfiles({}, settings.peq.devicePresets);
        }
      } else if (key === 'customTheme' && isRecord(value)) {
        const cleaned = theme.normalizeCustomTheme(value, { stripLocal: true });
        delete cleaned.bgImage;
        delete cleaned.fontFile;
        settings.customTheme = cleaned;
      } else if (key === 'dlyrStyle' && isRecord(value)) {
        settings.dlyrStyle = normalizeDlyrStyle(value);
      } else if (key === 'keyMap' && isRecord(value)) {
        settings.keyMap = normalizeKeyMap(Object.fromEntries(Object.entries(value).filter(([, accel]) => isBackupAccelerator(accel))));
      } else if (typeof value === 'boolean' && (['bilAutoLyric', 'fadeOnPause',
        'crossfadeSameAlbumGapless', 'deviceProfilesEnabled', 'deviceSafeVolumeCap'].includes(key) || typeof defaultSettings[key] === 'boolean')) {
        settings[key] = value;
      }
    }
    return settings;
  }

  /* 备份保留本地曲目的元数据和顺序。目标设备有唯一匹配时，才换回实际文件路径。 */
  function localBackupId(track, hashFn) {
    const { title, artist, album, duration } = cleanTrackRef(track, 'local:');
    const fields = [title, artist, album || ''].map(text => text.trim().normalize('NFC').toLowerCase());
    fields.push(Math.round(duration));
    const cueRef = cue.parseCueTrackPath(track.path || track.id);
    if (cueRef) fields.push(cueRef.trackNo);
    return 'local:' + hashFn(JSON.stringify(fields));
  }

  function portableUserLists(raw, library, hashFn) {
    const lists = normalizeUserLists(raw);
    const localIds = new Map();
    for (const track of Array.isArray(library) ? library : []) {
      if (isRecord(track) && pathLikeId.test(track.path || '')) localIds.set(track.path, localBackupId(track, hashFn));
    }
    const portableTrack = track => {
      const item = { ...track };
      if (pathLikeId.test(item.id)) {
        item.id = localIds.get(item.id) || localBackupId(item, hashFn);
        item.source = 'local';
        localIds.set(track.id, item.id);
      }
      // 封面地址中的查询参数可能携带签名或凭据。
      if (item.coverUrl) item.coverUrl = item.coverUrl.split(/[?#]/, 1)[0];
      if (item.albumMid && pathLikeId.test(item.albumMid)) delete item.albumMid;
      return item;
    };
    lists.favorites = lists.favorites.map(portableTrack);
    lists.history = lists.history.map(portableTrack);
    lists.playlists = lists.playlists.map(row => ({
      ...row, id: pathLikeId.test(row.id) ? 'pl_' + hashFn(row.id) : row.id,
      tracks: row.tracks.map(portableTrack)
    }));
    const mappings = new Map();
    for (const [id, row] of Object.entries(lists.sourceFallbacks)) {
      const origId = pathLikeId.test(id) ? localIds.get(id) : id;
      if (!origId) continue;
      const { id: targetId, ...track } = portableTrack({ ...row, id: row.targetId });
      mappings.set(origId, { ...track, targetId });
    }
    lists.sourceFallbacks = Object.fromEntries(mappings);
    return normalizeUserLists(lists);
  }

  function bindBackupLocalTracks(lists, library, hashFn) {
    if (!Array.isArray(library)) return lists;
    const known = new Map();
    for (const track of library) {
      if (!isRecord(track) || !pathLikeId.test(track.path || '')) continue;
      const id = localBackupId(track, hashFn);
      if (!known.has(id)) known.set(id, track.path);
      else if (known.get(id) !== track.path) known.set(id, '');
    }
    const resolve = id => portableLocalId.test(id) ? known.get(id) || id : id;
    const bindTrack = row => ({ ...row, id: resolve(row.id) });
    return normalizeUserLists({
      ...lists,
      favorites: lists.favorites.map(bindTrack),
      history: lists.history.map(bindTrack),
      playlists: lists.playlists.map(row => ({ ...row, tracks: row.tracks.map(bindTrack) })),
      sourceFallbacks: Object.fromEntries(Object.entries(lists.sourceFallbacks)
        .map(([id, row]) => [resolve(id), { ...row, targetId: resolve(row.targetId) }]))
    });
  }

  function backupSummary(data) {
    const { appVersion, exportedAt, settings, userLists: lists, listeningStats } = data;
    const summary = {
      appVersion, exportedAt, favorites: lists.favorites.length, history: lists.history.length,
      playlists: lists.playlists.length, playlistTracks: lists.playlists.reduce((n, row) => n + row.tracks.length, 0),
      fallbacks: Object.keys(lists.sourceFallbacks).length, settingsKeys: Object.keys(settings).length
    };
    if (isRecord(listeningStats) && Array.isArray(listeningStats.events) && listeningStats.events.length > 0) {
      summary.statsEvents = listeningStats.events.length;
    }
    return summary;
  }

  function decodeBackup(text, options) {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!isRecord(data) || data.schema !== 'nckik-backup' || data.version !== 1) {
      throw new Error('备份格式或版本不受支持');
    }
    const { appVersion, exportedAt, settings, userLists: lists, listeningStats } = data;
    const validTime = (row, key) => !Object.hasOwn(row, key) || (Number.isFinite(row[key]) && row[key] >= 0);
    const trackList = (list, timestamp) => Array.isArray(list)
      && list.every(row => isRecord(row) && validListId(row.id) && validTime(row, timestamp));
    const hasStats = Object.hasOwn(data, 'listeningStats') && listeningStats !== undefined && listeningStats !== null;
    if (typeof appVersion !== 'string' || !appVersion.trim() || !Number.isFinite(exportedAt)
      || exportedAt < 0 || exportedAt > 8.64e15
      || !isRecord(settings) || !isRecord(lists) || lists.version !== USER_LISTS_VERSION
      || !validTime(lists, 'updatedAt') || !trackList(lists.favorites, 'addedAt')
      || !trackList(lists.history, 'playedAt') || !Array.isArray(lists.playlists)
      || !lists.playlists.every(row => isRecord(row) && validListId(row.id) && typeof row.name === 'string'
        && row.name.trim() && validTime(row, 'createdAt') && validTime(row, 'updatedAt') && trackList(row.tracks, 'addedAt'))
      || !isRecord(lists.sourceFallbacks) || !Object.entries(lists.sourceFallbacks)
        .every(([id, row]) => validListId(id) && isRecord(row) && validListId(row.targetId) && validTime(row, 'updatedAt'))
      || (hasStats && (!isRecord(listeningStats) || listeningStats.version !== 1 || !Array.isArray(listeningStats.events)))) {
      throw new Error('备份数据结构不完整或无效');
    }
    const safeSettings = backupSettings(settings, options);
    if (BACKUP_SETTINGS_ALLOWLIST.some(key => Object.hasOwn(settings, key) && !Object.hasOwn(safeSettings, key))) {
      throw new Error('备份中的设置值无效');
    }
    const decoded = { appVersion, exportedAt, settings: safeSettings, userLists: portableUserLists(lists, [], options.hashFn) };
    if (hasStats && stats) {
      const cleanedStats = stats.prepareBackupStats(listeningStats);
      if (cleanedStats) decoded.listeningStats = cleanedStats;
    }
    return decoded;
  }

  // 同步只允许公开平台标识与显示字段，禁止本机路径、封面链接、历史和凭据进入传输包。
  function syncCollection(raw) {
    const valid = id => typeof id === 'string' && id.length <= 120 &&
      /^(?:ne:\d+|bil:BV[a-zA-Z0-9]{10}(?::\d+)?|qq:[a-zA-Z0-9]{8,24}|kg:[a-fA-F0-9]{32})$/.test(id);
    const lists = normalizeUserLists({ favorites: raw?.favorites, playlists: raw?.playlists });
    const tracks = rows => rows.filter(t => valid(t.id)).map(({id,title,artist,album,duration,addedAt}) =>
      ({id,title,artist,album: album || '',duration,addedAt}));
    const playlists = lists.playlists.filter(p => /^[a-zA-Z0-9_-]{1,100}$/.test(p.id))
      .map(p => ({...p, tracks: tracks(p.tracks)})).filter(p => p.tracks.length);
    const played = Array.isArray(raw?.played) ? [...new Set(raw.played.filter(valid))].slice(-50000) : [];
    const offsets = Object.fromEntries(Object.entries(raw?.offsets || {}).filter(([id, v]) =>
      valid(id) && Number.isFinite(v) && Math.abs(v) <= 30 && v !== 0).slice(-200));
    return { version: 1, favorites: tracks(lists.favorites), playlists, played, offsets };
  }

  function mergeUserLists(current, incoming, now = Date.now) {
    const mergeTracks = (local, imported, timestamp, limit = Infinity) => {
      const byId = new Map(local.map(row => [row.id, row]));
      for (const row of imported) {
        const old = byId.get(row.id);
        if (!old || (row[timestamp] || 0) > (old[timestamp] || 0)) byId.set(row.id, row);
      }
      return [...byId.values()].sort((a, b) => (b[timestamp] || 0) - (a[timestamp] || 0)).slice(0, limit);
    };
    const playlists = current.playlists.slice();
    const ids = new Map(playlists.map((row, i) => [row.id, i]));
    const names = new Map();
    playlists.forEach((row, i) => { if (!names.has(row.name)) names.set(row.name, i); });
    for (const row of incoming.playlists) {
      const index = ids.get(row.id) ?? names.get(row.name);
      if (index === undefined) {
        if (playlists.length >= 100) continue;
        ids.set(row.id, playlists.push(row) - 1);
        continue;
      }
      const old = playlists[index];
      const known = new Set(old.tracks.map(track => track.id));
      const tracks = [...old.tracks, ...row.tracks.filter(track => !known.has(track.id))].slice(0, 2000);
      playlists[index] = {
        ...old, name: old.id === row.id && row.updatedAt > old.updatedAt ? row.name : old.name,
        tracks, updatedAt: Math.max(old.updatedAt, row.updatedAt, tracks.length > old.tracks.length ? now() : 0)
      };
    }
    const fallbacks = new Map(Object.entries(current.sourceFallbacks));
    for (const [id, row] of Object.entries(incoming.sourceFallbacks)) {
      if (!fallbacks.has(id) || row.updatedAt > fallbacks.get(id).updatedAt) fallbacks.set(id, row);
    }
    return normalizeUserLists({
      updatedAt: Math.max(now(), current.updatedAt, incoming.updatedAt),
      favorites: mergeTracks(current.favorites, incoming.favorites, 'addedAt'),
      history: mergeTracks(current.history, incoming.history, 'playedAt', 200),
      playlists, sourceFallbacks: Object.fromEntries(fallbacks)
    });
  }

  function createBackup({ appVersion, exportedAt, settings, userLists, library, listeningStats }, options) {
    const current = { ...settings };
    if (['seq', 'one', 'shuffle'].includes(current.playMode)) {
      current.shuffle = current.playMode === 'shuffle';
      current.repeat = current.playMode === 'one' ? 'one' : 'off';
    }
    if (isRecord(current.lyricBindings)) {
      current.lyricBindings = portableLyricBindings(current.lyricBindings, library, options?.hashFn);
    }
    const backup = {
      schema: 'nckik-backup', version: 1, appVersion, exportedAt,
      settings: backupSettings(current, options),
      userLists: portableUserLists(userLists, library, options.hashFn)
    };
    if (listeningStats && stats) {
      const safeStats = stats.prepareBackupStats(listeningStats);
      if (safeStats) backup.listeningStats = safeStats;
    }
    return backup;
  }

  function mergeBackupSettings(current, incoming, mode, defaultSettings) {
    const settings = { ...current };
    if (mode === 'overwrite') {
      for (const key of BACKUP_SETTINGS_ALLOWLIST) settings[key] = defaultSettings[key];
    }
    // 旧备份只带布尔开关，不能让本机或覆盖模式的默认枚举遮蔽它。
    if (Object.hasOwn(incoming, 'autoSourceFallback') && !Object.hasOwn(incoming, 'unplayableAction')) {
      delete settings.unplayableAction;
    }
    Object.assign(settings, incoming);
    if (mode === 'merge' && Object.hasOwn(incoming, 'deviceProfiles')) {
      settings.deviceProfiles = deviceProfiles.mergeDeviceProfiles(current.deviceProfiles, incoming.deviceProfiles);
    }
    if (mode === 'merge' && Object.hasOwn(incoming, 'customTheme')) {
      const { bgImage, fontFile } = theme.normalizeCustomTheme(current.customTheme);
      settings.customTheme = {
        ...incoming.customTheme,
        ...(bgImage && { bgImage }),
        ...(fontFile && { fontFile })
      };
    }
    if (mode === 'merge' && Object.hasOwn(incoming, 'lyricOffsets')) {
      settings.lyricOffsets = { ...current.lyricOffsets, ...incoming.lyricOffsets };
    }
    if (mode === 'merge' && Object.hasOwn(incoming, 'bilLyricBindings')) {
      const bindings = normalizeBilLyricBindings(current.bilLyricBindings);
      for (const [key, row] of Object.entries(normalizeBilLyricBindings(incoming.bilLyricBindings))) {
        if (!bindings[key] || row.updatedAt >= bindings[key].updatedAt) bindings[key] = row;
      }
      settings.bilLyricBindings = normalizeBilLyricBindings(bindings);
    }
    if (mode === 'merge' && (Object.hasOwn(incoming, 'lyricBindings') || Object.hasOwn(current, 'lyricBindings'))) {
      const bindings = normalizeLyricBindings(current.lyricBindings, { allowLocalPath: true });
      const incomingAll = Object.hasOwn(incoming, 'lyricBindings')
        ? normalizeLyricBindings(incoming.lyricBindings, { allowLocalPath: true })
        : {};
      const incomingBil = Object.hasOwn(incoming, 'bilLyricBindings')
        ? normalizeBilLyricBindings(incoming.bilLyricBindings)
        : {};
      for (const [key, row] of [...Object.entries(incomingBil), ...Object.entries(incomingAll)]) {
        if (!bindings[key] || row.updatedAt >= bindings[key].updatedAt) bindings[key] = row;
      }
      settings.lyricBindings = normalizeLyricBindings(bindings, { allowLocalPath: true });
    }
    if (mode === 'overwrite' || Object.hasOwn(incoming, 'shuffle') || Object.hasOwn(incoming, 'repeat')) {
      const shuffle = incoming.shuffle ?? (mode === 'merge' && current.playMode
        ? current.playMode === 'shuffle' : settings.shuffle);
      const repeat = incoming.repeat ?? (mode === 'merge' && current.playMode
        ? (current.playMode === 'one' ? 'one' : 'off') : settings.repeat);
      settings.playMode = shuffle ? 'shuffle' : repeat === 'one' ? 'one' : 'seq';
      Object.assign(settings, { shuffle, repeat });
    }
    return settings;
  }

  return {
    PLAYLIST_JSON_EXT, USER_LISTS_VERSION, BACKUP_SETTINGS_ALLOWLIST,
    textField, durationSeconds, isRecord, normalizePlaylistFileItems, encodePlaylist, decodePlaylist,
    normalizeUserLists, syncCollection, normalizeFallbackCandidates, excludedFallbackSources,
    normalizeBilLyricBinding, normalizeBilLyricBindings, bilLyricBindingFor,
    normalizeLyricBinding, normalizeLyricBindings, lyricBindingFor, portableLyricBindings, bindBackupLyricBindings,
    localBackupId, backupSettings, createBackup, decodeBackup, backupSummary, bindBackupLocalTracks, mergeUserLists, mergeBackupSettings
  };
});
