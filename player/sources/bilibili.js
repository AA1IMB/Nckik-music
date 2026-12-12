'use strict';

const { createBilibiliApi } = require('../bilibili');
const { createDefaultDeps } = require('./contract');
const { createProvider, trackOf, playlistOf, requestedQuality, streamOf, sessionApi } = require('./provider');

function createBilibiliSource(overrides = {}) {
  const id = 'bilibili';
  const deps = createDefaultDeps(overrides);
  const api = sessionApi(id, overrides, deps, createBilibiliApi, 'applyAuth');
  const tracks = rows => rows.map(row => trackOf(id, row));

  return createProvider(id, { quality: false, lyrics: false }, {
    async search(query, { page = 1, limit, purpose } = {}) {
      const raw = await api().searchVideos(query, { page });
      let items = limit == null ? raw.items : raw.items.slice(0, limit);
      if (purpose === 'fallback') items = items.filter(row => row.duration > 15 && row.duration < 900);
      return { ...raw, items: tracks(items), raw };
    },
    async getPlaylists() {
      const raw = await api().favFolders();
      return { items: raw.items.map(row => playlistOf(id, row)), raw };
    },
    addTrackToPlaylist: (playlist, bvid) => api().addTrackToPlaylist(playlist, bvid),
    async getPlaylistTracks(playlistId, { page = 1, size } = {}) {
      const raw = await api().favList(playlistId, { page, size });
      return { ...raw, items: tracks(raw.items), raw };
    },
    async resolveStream(bvid, opts = {}) {
      const client = api();
      let cid = Number(opts.cid) || 0;
      if (!cid) {
        const view = await client.viewInfo(bvid);
        cid = view.pages?.[0]?.cid || 0;
        if (!cid) throw Object.assign(new Error('这个视频没有可用分 P'), { code: 'BIL_NO_PAGE' });
      }
      const raw = await client.playUrl(bvid, cid, requestedQuality(opts));
      const duration = Number(raw.duration) || 0;
      const stream = streamOf(raw, opts, {
        cid, urls: raw.urls, codec: raw.codec || 'AAC', level: raw.level || 'exhigh', bitrate: Number(raw.br) * 1000 || 0,
        duration, expiresAt: (raw.at ?? deps.now()) + 100 * 60_000
      });
      stream.trial = {
        freeTrial: raw.trial?.freeTrial === true || raw.freeTrial === true,
        durationMs: stream.trial.durationMs || duration * 1000
      };
      return stream;
    },
    async getCover(bvid, { coverUrl, size } = {}) {
      const client = api();
      const url = coverUrl ?? (bvid ? (await client.viewInfo(bvid)).pic : undefined);
      return { dataUrl: await client.coverData(url, size) };
    }
  });
}

module.exports = { createBilibiliSource };
