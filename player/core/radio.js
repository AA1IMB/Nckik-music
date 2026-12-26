(function (root) {
'use strict';
// 与 Kotlin Radio 共用固定随机样例。候选只在本机评分。
function pickRadio(songs, recent, previous, count, random = Math.random, { mode, discovery = 30, artist = "", album = "" } = {}) {
  const pool = new Map(), seen = new Set(recent.slice(-20)), result = [];
  for (const song of songs) {
    const { id, artist, favorite, plays = 0, seconds = 0, artistPlays = 0, skipped } = song;
    if (!id?.trim() || pool.has(id)) continue;
    const weight = (1 + (favorite ? 8 : 0) + Math.min(6, Math.max(0, plays)) * 2 +
      Math.floor(Math.min(1800, Math.max(0, seconds)) / 300) + Math.min(5, Math.max(0, artistPlays))) * (skipped ? .1 : 1);
    pool.set(id, { id, artist, album: song.album || '', weight, skipped, familiar: !!favorite || plays > 0 });
  }
  let lastAlbum = '';
  const ratio = mode === 'explore' ? 85 : mode === 'revisit' ? 5 : Math.max(0, Math.min(100, discovery));
  while (pool.size && result.length < count) {
    let options = [...pool.values()];
    const prefer = predicate => {
      const subset = options.filter(predicate);
      if (subset.length) options = subset;
    };
    prefer(song => !song.skipped);
    if (mode === 'artist' && artist) prefer(song => song.artist === artist);
    if (mode === 'similar') prefer(song => (album && song.album === album) || (artist && song.artist === artist));
    prefer(song => !seen.has(song.id));
    prefer(song => !previous || song.artist !== previous);
    prefer(song => !lastAlbum || song.album !== lastAlbum);
    const familiar = random() < (100 - ratio) / 100;
    prefer(song => song.familiar === familiar);
    let value = random() * options.reduce((sum, song) => sum + song.weight, 0);
    const song = options.find(item => (value -= item.weight) < 0) || options.at(-1);
    pool.delete(song.id);
    previous = song.artist;
    lastAlbum = song.album;
    result.push(song.id);
  }
  return result;
}
const api = { pickRadio };
if (typeof module === 'object' && module.exports) module.exports = api;
root.NckikCore = root.NckikCore || {};
root.NckikCore.radio = api;
})(globalThis);
