'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setImmediate: yieldTurn } = require('node:timers/promises');
const { LoudnessAnalyzer, computeAlbumLoudness, formatReplayGainTags } = require('../core/loudness');
const { isCueTrackPath } = require('../core/cue');
const { writeTrackTags, canWrite } = require('./tag-writer');

const virtual = t => !!t.cueFile || isCueTrackPath(t.path);
const fileOf = t => virtual(t) ? t.audioFile : t.path;

// 分块读取 RIFF，跳过封面和标签，避免把整轨 PCM 留在主进程。
async function scanWav(t, signal) {
  const file = await fs.open(fileOf(t), 'r');
  try {
    const read = async (pos, n) => {
      signal.throwIfAborted();
      const b = Buffer.alloc(n);
      if ((await file.read(b, 0, n, pos)).bytesRead !== n) throw Error('WAV 已截断');
      return b;
    };
    const header = await read(0, 12);
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8) !== 'WAVE') throw Error('非 WAV');
    let fmt, offset, size;
    for (let pos = 12; !fmt || !offset;) {
      const h = await read(pos, 8), len = h.readUInt32LE(4);
      pos += 8;
      if (h.toString('ascii', 0, 4) === 'fmt ') fmt = await read(pos, Math.min(len, 40));
      if (h.toString('ascii', 0, 4) === 'data') { offset = pos; size = len; }
      pos += len + (len & 1);
    }
    let type = fmt.readUInt16LE();
    if (type === 65534) type = fmt.readUInt16LE(24);
    const ch = fmt.readUInt16LE(2), rate = fmt.readUInt32LE(4), bytes = fmt.readUInt16LE(14) / 8;
    const stride = bytes * ch;
    if (ch > 32 || stride !== fmt.readUInt16LE(12) ||
        !(type === 1 && [1,2,3,4].includes(bytes) || type === 3 && bytes === 4)) throw Error('不支持的 PCM');
    const analyzer = new LoudnessAnalyzer(rate, ch);
    const pcm = new Float32Array(ch * 8192);
    const end = Math.min(Math.floor(size / stride), Math.round((t.endSec ?? Infinity) * rate));
    for (let i = Math.round((t.startSec || 0) * rate); i < end; i += 8192) {
      const n = Math.min(8192, end - i), b = await read(offset + i * stride, n * stride);
      for (let j = 0; j < n * ch; j++) pcm[j] = type === 3 ? b.readFloatLE(j * bytes)
        : bytes === 1 ? (b[j] - 128) / 128 : b.readIntLE(j * bytes, bytes) / 2 ** (bytes * 8 - 1);
      analyzer.processInterleaved(pcm, n);
    }
    return analyzer.finish();
  } finally { await file.close(); }
}

let oldBinary = false;
function nativeScan(exe, track, signal) {
  return new Promise((resolve, reject) => {
    const args = ['--scan-loudness', fileOf(track)];
    if (virtual(track)) args.push(String(track.startSec), String(track.endSec));
    const child = execFile(exe, args, { signal, windowsHide: true, maxBuffer: 32 << 20 }, (err, out) => {
      if (out.includes('"ev":"ready"') || err?.code === 'ENOENT') oldBinary = true;
      if (err) return reject(err);
      try {
        const result = JSON.parse(out);
        if (!result.ok) throw Error(result.error);
        resolve(result);
      } catch (e) { reject(e); }
    });
    child.stdin?.end();
  });
}

function createScanner({ exe, fallback, retryLocked, progress = () => {}, update = () => {}, timeout = 180000 } = {}) {
  let active;
  async function decode(track, parent) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)]);
    if (exe && !oldBinary) {
      try { return await nativeScan(exe, track, signal); } catch { signal.throwIfAborted(); }
    }
    if (/\.wav$/i.test(fileOf(track))) {
      try { return await scanWav(track, signal); } catch (e) {
        signal.throwIfAborted();
        if (!fallback) throw e;
      }
    }
    if (!fallback) throw Error('无可用解码器');
    return fallback(track, signal);
  }
  async function scan(tracks, { mode = 'missing', target = -18, paths = [] } = {}) {
    if (active) throw Error('已有扫描任务');
    if (!['all','missing','tracks','album'].includes(mode)) throw Error('扫描模式无效');
    target = target === -14 ? -14 : -18;
    const selected = new Set(paths);
    const groups = new Map();
    for (const t of tracks) {
      if (!t?.path || !path.isAbsolute(fileOf(t) || '') || !canWrite(fileOf(t)) && !virtual(t)) continue;
      if (mode === 'album' && !selected.has(t.path)) continue;
      const key = mode === 'album' ? 'album' : t.album?.trim()
        ? JSON.stringify([t.album.trim(), t.albumArtist || t.artist]) : t.path;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    const wanted = t => mode === 'all' || (mode === 'missing'
      ? !Number.isFinite(t.rg?.tg ?? t.rg?.trackGainDb) || !Number.isFinite(t.rg?.tp ?? t.rg?.trackPeak)
        || !Number.isFinite(t.rg?.ag ?? t.rg?.albumGainDb) || !Number.isFinite(t.rg?.ap ?? t.rg?.albumPeak)
      : selected.has(t.path));
    const jobs = [];
    for (const group of groups.values()) {
      if (!group.some(wanted)) continue;
      const pool = { left: group.length, rows: [] };
      for (const t of group) jobs.push({ t, pool });
    }
    const state = { jobId: randomUUID(), status: 'running', done: 0, total: jobs.length,
      currentTitle: '', written: 0, skipped: 0, failed: 0 };
    const controller = new AbortController(), { signal } = controller;
    active = { controller, state };
    const report = () => progress({ ...state });
    let cursor = 0;
    async function worker() {
      while (!signal.aborted && cursor < jobs.length) {
        const { t, pool } = jobs[cursor++];
        state.currentTitle = t.title || path.basename(t.path);
        report();
        try {
          signal.throwIfAborted();
          const result = await decode(t, signal);
          signal.throwIfAborted();
          const { albumGainDb: trackGainDb } = computeAlbumLoudness([result.blockEnergies], [], target);
          if (!Number.isFinite(trackGainDb) || !(result.truePeak > 0)) throw Error('无有效响度');
          pool.rows.push({ t, result, trackGainDb });
        } catch {
          if (signal.aborted) return;
          state.failed++;
        }
        state.done++;
        report();
        if (--pool.left || signal.aborted) continue;
        const album = computeAlbumLoudness(pool.rows.map(r => r.result.blockEnergies),
          pool.rows.map(r => r.result.truePeak), target);
        for (const { t: track, result, trackGainDb } of pool.rows) {
          if (signal.aborted) return;
          if (!wanted(track)) { state.skipped++; continue; }
          state.currentTitle = track.title || path.basename(track.path);
          const tags = formatReplayGainTags({ ...album, trackGainDb, truePeak: result.truePeak });
          try {
            if (virtual(track)) state.skipped++;
            else {
              try { await writeTrackTags(track.path, tags); }
              catch (error) {
                if (!retryLocked || !['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
                signal.throwIfAborted();
                await retryLocked(track.path, tags, signal);
              }
              state.written++;
            }
            const rg = { tg: parseFloat(tags.replaygainTrackGain), tp: Number(tags.replaygainTrackPeak),
              ag: parseFloat(tags.replaygainAlbumGain), ap: Number(tags.replaygainAlbumPeak) };
            const patch = { path: track.path, rg };
            if (!virtual(track)) {
              const st = await fs.stat(track.path);
              Object.assign(patch, { size: st.size, mtimeMs: Math.round(st.mtimeMs) });
            }
            Object.assign(track, patch);
            update(patch);
          } catch { state.failed++; }
          report();
        }
        pool.rows.length = 0;
      }
    }
    try {
      report();
      await yieldTurn();
      await Promise.all([worker(), worker()]);
      state.status = signal.aborted ? 'cancelled' : 'completed';
      report();
      return state;
    } finally { active = null; }
  }
  return { scan, cancel(id) {
    if (!active || id !== active.state.jobId) return false;
    active.controller.abort();
    return true;
  } };
}

module.exports = { createScanner };
