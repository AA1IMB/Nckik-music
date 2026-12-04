(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.NckikCore = root.NckikCore || {};
    root.NckikCore.cue = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function parseCueTime(str) {
    const match = typeof str === 'string' && /^(\d{2,}):([0-5]\d):([0-7]\d)$/.exec(str.trim());
    if (!match) return null;
    const [minutes, seconds, frames] = match.slice(1).map(Number);
    return frames < 75 && Number.isSafeInteger((minutes * 60 + seconds) * 75 + frames)
      ? minutes * 60 + seconds + frames / 75 : null;
  }

  const validTrackNo = n => Number.isSafeInteger(n) && n > 0;
  const cueFileSuffix = /\.cue$/i;
  function cueTrackPath(cueFilePath, trackNo) {
    return typeof cueFilePath === 'string' && !/[\0\r\n]/.test(cueFilePath)
      && cueFileSuffix.test(cueFilePath) && validTrackNo(trackNo)
      ? cueFilePath + '#t' + String(trackNo).padStart(2, '0') : null;
  }

  function parseCueTrackPath(p) {
    const match = typeof p === 'string' && !/[\0\r\n]/.test(p) && /^(.*\.cue)#t(\d{2,})$/i.exec(p);
    if (!match) return null;
    const [, cuePath, digits] = match;
    const trackNo = Number(digits);
    return validTrackNo(trackNo) && digits === String(trackNo).padStart(2, '0') ? { cuePath, trackNo } : null;
  }

  const isCueTrackPath = p => parseCueTrackPath(p) !== null;
  const unquote = value => value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  const rgFields = {
    REPLAYGAIN_TRACK_GAIN: 'trackGainDb', REPLAYGAIN_TRACK_PEAK: 'trackPeak',
    REPLAYGAIN_ALBUM_GAIN: 'albumGainDb', REPLAYGAIN_ALBUM_PEAK: 'albumPeak'
  };
  const validDuration = n => Number.isFinite(n) && n > 0;

  function parseCueSheet(text, opts = {}) {
    const tags = { TITLE: '', PERFORMER: '', DATE: '', GENRE: '' };
    const albumRg = {};
    const groups = [];
    const usedTrackNos = new Set();
    let group = null;
    let track = null;
    let seenTrack = false;
    for (const line of (typeof text === 'string' ? text : '').split(/\r\n|[\r\n]/)) {
      const command = /^(\S+)\s+(.+)$/.exec(line.trim());
      if (!command) continue;
      const key = command[1].toUpperCase();
      const value = command[2];
      if (key === 'FILE') {
        const file = /^("[^"]+"|[^"\0]+?)\s+\S+$/.exec(value);
        group = file && !value.includes('\0') ? { file: unquote(file[1].trim()), tracks: [] } : null;
        if (group) groups.push(group);
        track = null;
      } else if (key === 'TRACK') {
        const audio = /^(\d+)\s+AUDIO$/i.exec(value);
        const trackNo = audio && Number(audio[1]);
        track = group && validTrackNo(trackNo) && !usedTrackNos.has(trackNo)
          ? { trackNo, title: '', artist: '', index00: null, index01: null, rg: {} } : null;
        if (track) {
          group.tracks.push(track);
          usedTrackNos.add(trackNo);
        }
        seenTrack = true;
      } else if (key === 'TITLE' || key === 'PERFORMER') {
        if (track) track[key === 'TITLE' ? 'title' : 'artist'] = unquote(value);
        else if (!seenTrack) tags[key] = unquote(value);
      } else if (key === 'INDEX' && track) {
        const index = /^(00|01)\s+(\S+)$/.exec(value);
        if (index) {
          const seconds = parseCueTime(index[2]);
          if (seconds !== null) track[`index${index[1]}`] = seconds;
        }
      } else if (key === 'REM') {
        const rem = /^(\S+)\s+(.+)$/.exec(value);
        if (!rem) continue;
        const tag = rem[1].toUpperCase();
        if (!seenTrack && (tag === 'DATE' || tag === 'GENRE')) tags[tag] = unquote(rem[2]);
        if (!Object.hasOwn(rgFields, tag)) continue;
        const field = rgFields[tag];
        const target = field.startsWith('album') ? (!seenTrack && albumRg) : track?.rg;
        if (!target) continue;
        const number = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(dB)?$/i.exec(unquote(rem[2]).trim());
        const n = number ? Number(number[1]) : NaN;
        if (Number.isFinite(n) && (!field.endsWith('Peak') || (n > 0 && !number[2]))) target[field] = n;
      }
    }

    const { TITLE: album, PERFORMER: artist, DATE: date, GENRE: genre } = tags;
    const startOf = t => t.index01 ?? t.index00 ?? 0;
    const tracks = groups.flatMap(({ file, tracks }) => tracks.map((t, i) => {
      const startSec = startOf(t);
      const durations = opts?.fileDurations;
      const fileDuration = durations && Object.hasOwn(durations, file) ? durations[file] : null;
      const endSec = i + 1 < tracks.length ? startOf(tracks[i + 1])
        : validDuration(fileDuration) ? fileDuration : validDuration(opts?.fileDurationSec) ? opts.fileDurationSec : null;
      const rg = { ...albumRg, ...t.rg };
      return {
        file, trackNo: t.trackNo, title: t.title, artist: t.artist || artist, album, date, genre,
        startSec, pregapSec: t.index00 !== null && t.index00 < startSec ? t.index00 : null, endSec,
        duration: endSec === null ? 0 : Math.max(0, endSec - startSec),
        rg: Object.keys(rg).length ? rg : null
      };
    }));
    return { album, artist, date, genre, files: groups.map(group => group.file), tracks };
  }

  return { parseCueTime, cueTrackPath, isCueTrackPath, parseCueTrackPath, parseCueSheet };
});
