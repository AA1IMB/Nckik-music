'use strict';

const { createNeteaseApi } = require('../netease');
const { createDefaultDeps } = require('./contract');
const { createProvider, trackOf, playlistOf, requestedQuality, streamOf, sessionApi } = require('./provider');
const { yrcToLrc } = require('../core/lyrics');

function createNeteaseSource(overrides = {}) {
  const id = 'netease';
  const deps = createDefaultDeps(overrides);
  const api = sessionApi(id, overrides, deps, createNeteaseApi, 'setCookie');
  const tracks = rows => rows.map(row => trackOf(id, row));

  return createProvider(id, {}, {
    async search(query, { limit, purpose, offset } = {}) {
      const client = api();
      const raw = await (purpose === 'lyrics' ? client.searchSongs(query, limit, { withDetail: false }) : offset ? client.searchSongs(query, limit, { offset }) : client.searchSongs(query, limit));
      return { items: tracks(raw), raw };
    },
    async getPlaylists({ recommended = false, limit } = {}) {
      const raw = await (recommended ? api().pickedPlaylists(limit) : api().myPlaylists());
      return { items: raw.list.map(row => playlistOf(id, row)), raw };
    },
    addTrackToPlaylist: (playlist, songId) => api().addTrackToPlaylist(playlist, songId),
    async getPlaylistTracks(playlistId) {
      const raw = await api().playlistDetail(playlistId);
      return { items: tracks(raw.tracks), total: raw.count, raw };
    },
    async resolveStream(songId, opts = {}) {
      const quality = requestedQuality(opts);
      const raw = await api().songUrl(Number(songId), quality);
      const codec = String(raw.codec || raw.type || 'MP3').toUpperCase();
      return streamOf(raw, opts, {
        codec, level: raw.level || quality || 'exhigh', bitrate: raw.br || raw.bitrate || 0,
        lossless: !!raw.lossless || /flac|alac|ape|wav/i.test(codec),
        expiresAt: (raw.at ?? deps.now()) + (raw.expi || 1200) * 1000
      });
    },
    async getLyric(songId) {
      const raw = await api().lyric(Number(songId));
      return { ...raw, text: raw.text || yrcToLrc(raw.yrc), tr: raw.tr || '', source: raw.source || '网易云', raw };
    },
    async getCover(songId, { coverUrl, size } = {}) {
      const client = api();
      const url = coverUrl ?? (songId ? (await client.songDetail([Number(songId)]))[0]?.coverUrl : undefined);
      const cover = await client.coverData(url, size);
      return { dataUrl: cover.dataUrl, bytes: cover.bytes };
    }
  });
}

module.exports = { createNeteaseSource };
