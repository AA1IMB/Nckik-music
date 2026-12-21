'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseReplayGain } = require('../core/replaygain');
const { parseCueTrackPath } = require('../core/cue');
const { buildExportLrc } = require('../core/library-index');
const { getMM, resolveCueTrackInfo, AUDIO_EXT } = require('./local-library');

const B = Buffer.from, zero = Buffer.alloc, join = parts => Buffer.concat(parts);
const cat = (...parts) => join(parts);
const be = n => { const b = zero(4); b.writeUInt32BE(n); return b; };
const le = n => be(n).reverse();
const fields = ['title', 'artist', 'album', 'year', 'trackNumber', 'lyrics', 'cover'];
const unsupportedCue = 'CUE 整轨分轨暂不支持直接改写音频标签，请使用导出 .lrc';
function check(ok, message = '文件结构损坏或不支持安全改写') {
  if (!ok) throw new Error(message);
}
function slice(b, start, end) {
  check(start >= 0 && end >= start && end <= b.length);
  return b.subarray(start, end);
}
const code = (b, i, n = 4) => slice(b, i, i + n).toString('latin1');

function normalize(patch) {
  check(patch && typeof patch === 'object' && !Array.isArray(patch), '标签参数无效');
  const p = {};
  for (const k of fields.slice(0, 6)) {
    const v = patch[k];
    if (v === undefined) continue;
    check(['number', 'string'].includes(typeof v) && !String(v).includes('\0') && String(v).length <= 2000000, '标签内容无效');
    p[k] = String(v);
  }
  const rg = new Map();
  for (const suffix of ['TrackGain', 'TrackPeak', 'AlbumGain', 'AlbumPeak']) {
    const v = patch['replaygain' + suffix];
    if (v === undefined) continue;
    const gain = suffix.endsWith('Gain');
    const pattern = gain ? /^[+-]?(?:\d+\.?\d*|\.\d+) *dB$/i : /^(?:\d+\.?\d*|\.\d+)$/;
    check(typeof v === 'string' && (v === '' || (v.length <= 64 && pattern.test(v) &&
      (gain || Number(v) > 0))), 'ReplayGain 格式无效');
    const name = 'replaygain' + suffix.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
    rg.set(name, gain && v ? v.replace(/ *db$/i, ' dB') : v);
  }
  if (rg.size) p.rg = rg;
  if (p.year) check(/^\d{4}$/.test(p.year), '年份应为四位数字');
  if (p.trackNumber) check(/^\d+$/.test(p.trackNumber) && +p.trackNumber > 0 && +p.trackNumber <= 65535, '曲目号应为 1–65535');
  if (patch.removeCover === true) p.cover = null;
  else if (patch.cover !== undefined) {
    let data = patch.cover;
    if (typeof data === 'string') {
      check(data.length < 5600000 && /^data:image\/(jpeg|png);base64,/i.test(data), '封面格式或大小不正确');
      data = B(data.split(',')[1], 'base64');
    }
    check(data instanceof Uint8Array && data.length <= 4194304, '封面不能超过 4 MB');
    data = B(data);
    const png = data.subarray(0, 8).equals(B('89504e470d0a1a0a', 'hex'));
    check(png ? data.length >= 45 && code(data, 12) === 'IHDR' && data.includes('IEND')
      : data.length >= 16 && data.readUIntBE(0, 3) === 0xffd8ff && data.includes(B([255, 217])), '请使用有效的 JPEG 或 PNG 封面');
    const mime = png ? 'image/png' : 'image/jpeg';
    p.cover = { data, mime, picture: cat(be(3), be(mime.length), B(mime), zero(20), be(data.length), data) };
  }
  check(Object.keys(p).length, '没有要写入的字段');
  return p;
}

function changes(p, names) {
  return new Map(names.split(' ').flatMap((name, i) => p[fields[i]] === undefined ? [] : [[name, p[fields[i]]]]));
}

function comment(b, p, ogg) {
  let i = 0;
  const read = () => {
    const size = b.readUInt32LE(i);
    i += 4;
    const raw = slice(b, i, i + size);
    i += size;
    return raw;
  };
  const vendor = read(), count = b.readUInt32LE(i);
  i += 4;
  const edits = changes(p, 'TITLE ARTIST ALBUM DATE TRACKNUMBER LYRICS');
  for (const [name, v] of p.rg || []) edits.set(name.toUpperCase(), v);
  const tags = [];
  for (let k = 0; k < count; k++) {
    const raw = read();
    const sep = raw.indexOf(61);
    if (sep < 0) { tags.push(raw); continue; }
    const key = raw.subarray(0, sep).toString().toUpperCase();
    if (p.cover !== undefined && ['COVERART', 'COVERARTMIME'].includes(key)) continue;
    if (p.cover !== undefined && key === 'METADATA_BLOCK_PICTURE' &&
      B(raw.subarray(raw.indexOf(61) + 1).toString(), 'base64').readUInt32BE() === 3) continue;
    if (!edits.has(key)) tags.push(raw);
  }
  for (const [key, v] of edits) if (v) tags.push(B(key + '=' + v));
  if (ogg && p.cover) tags.push(B('METADATA_BLOCK_PICTURE=' + p.cover.picture.toString('base64')));
  return cat(le(vendor.length), vendor, le(tags.length), join(tags.flatMap(t => [le(t.length), t])), b.subarray(i));
}

function flac(b, p) {
  check(code(b, 0) === 'fLaC' && (b[4] & 127) === 0 && b.readUIntBE(5, 3) === 34);
  const blocks = [];
  let i = 4, last = false, seen = false;
  while (!last) {
    const type = b[i] & 127, len = b.readUIntBE(i + 1, 3);
    last = !!(b[i] & 128);
    i += 4;
    const raw = slice(b, i, i + len);
    i += len;
    if (type === 6 && p.cover !== undefined && raw.readUInt32BE() === 3) continue;
    if (type === 4) { check(!seen); seen = true; }
    blocks.push([type, type === 4 ? comment(raw, p, false) : raw]);
  }
  check((b.readUInt16BE(i) & 0xfffe) === 0xfff8);
  if (!seen) blocks.push([4, comment(cat(le(6), B('Nckiks'), le(0)), p, false)]);
  if (p.cover) blocks.splice(1, 0, [6, p.cover.picture]);
  return cat(b.subarray(0, 4), join(blocks.map(([type, data], k) => {
    check(data.length < 0x1000000);
    return cat(B([type | (k === blocks.length - 1 ? 128 : 0)]), be(data.length).subarray(1), data);
  })), b.subarray(i));
}

function syncSize(b, i) {
  return slice(b, i, i + 4).reduce((n, v) => { check(v < 128); return n * 128 + v; }, 0);
}
function userTextKey(data) {
  const enc = data[0], text = data.subarray(1);
  if (enc === 0 || enc === 3) return text.toString('utf8').split('\0', 1)[0].toLowerCase();
  check((enc === 1 || enc === 2) && text.length % 2 === 0);
  const big = enc === 2 || text[0] === 0xfe;
  return (big ? B(text).swap16() : text).toString('utf16le').replace(/^\ufeff/, '').split('\0', 1)[0].toLowerCase();
}
function id3(b, p, wave = false) {
  const edits = changes(p, 'TIT2 TPE1 TALB TYER TRCK USLT APIC');
  const frames = [];
  const add = (name, data, flags = zero(2)) => frames.push(cat(B(name), be(data.length), flags, data));
  const utf = s => B('\ufeff' + s, 'utf16le');
  let end = 0;
  if (b.length && code(b, 0, 3) === 'ID3') {
    const ver = b[3];
    check([3, 4].includes(ver) && !(b[5] & 0xbf), '暂不支持此 ID3 版本或特殊标志');
    end = 10 + syncSize(b, 6);
    const tag = slice(b, 10, end);
    // 扩展头中的校验码随标签更新失效，输出时移除扩展头。
    let i = b[5] & 64 ? (ver === 3 ? 4 + tag.readUInt32BE() : syncSize(tag, 0)) : 0;
    check(i <= tag.length);
    while (i < tag.length && tag[i]) {
      const name = code(tag, i);
      check(/^[A-Z0-9]{4}$/.test(name));
      const len = ver === 3 ? tag.readUInt32BE(i + 4) : syncSize(tag, i + 4);
      const flags = slice(tag, i + 8, i + 10);
      i += 10;
      let data = slice(tag, i, i + len);
      i += len;
      if (name === 'TXXX' && p.rg) {
        check(!flags[1], '暂不支持压缩或特殊 ID3 帧');
        if (p.rg.has(userTextKey(data))) continue;
      }
      if (name === 'TDRC' && edits.has('TYER')) continue;
      if (edits.has(name) && (name !== 'APIC' || data[data.indexOf(0, 1) + 1] === 3)) continue;
      if (ver === 4) {
        check(!flags[1], '暂不支持压缩或特殊 ID3 帧');
        if ((name.startsWith('T') || ['USLT', 'COMM'].includes(name)) && data[0] === 3) {
          const start = name.startsWith('T') ? 1 : 4;
          data = cat(B([1]), data.subarray(1, start), utf(data.subarray(start).toString()));
        }
      }
      add(name, data, ver === 4 ? B([flags[0] << 1, 0]) : flags);
    }
    check(tag.subarray(i).every(x => !x));
  } else check(!wave || !b.length);
  for (const [name, v] of edits) if (v) {
    if (name === 'APIC') add(name, cat(B([0]), B(v.mime), B([0, 3, 0]), v.data));
    else if (name === 'USLT') add(name, cat(B('\x01eng'), utf('\0'), utf(v)));
    else add(name, cat(B([1]), utf(v)));
  }
  for (const [key, v] of p.rg || []) if (v) add('TXXX', B('\0' + key + '\0' + v));
  if (!wave) check((b.readUInt16BE(end) & 0xffe0) === 0xffe0);
  const body = join(frames), n = body.length;
  check(n < 0x10000000);
  return cat(B('ID3\x03\0\0'), B([n >> 21, n >> 14 & 127, n >> 7 & 127, n & 127]), body, b.subarray(end));
}

function wav(b, p) {
  check(code(b, 0) === 'RIFF' && code(b, 8) === 'WAVE' && b.readUInt32LE(4) === b.length - 8);
  const chunk = (name, data) => cat(B(name), le(data.length), data, zero(data.length % 2));
  const edits = changes(p, 'INAM IART IPRD ICRD ITRK');
  const parts = [], info = [];
  let tag, audio = false, fmt = false;
  function walk(buf, start, visit) {
    for (let i = start; i < buf.length;) {
      const n = buf.readUInt32LE(i + 4), end = i + 8 + n;
      visit(code(buf, i), slice(buf, i + 8, end), slice(buf, i, end + n % 2));
      i = end + n % 2;
    }
  }
  walk(b, 12, (name, data, raw) => {
    if (name.toLowerCase() === 'id3 ') { check(!tag); tag = data; }
    else if (name === 'LIST' && code(data, 0) === 'INFO') {
      walk(data, 4, (key, _, item) => { if (!edits.has(key)) info.push(item); });
    } else {
      if (name === 'data' && data.length) audio = true;
      if (name === 'fmt ') fmt = true;
      parts.push(raw);
    }
  });
  check(audio && fmt);
  for (const [key, v] of edits) if (v) info.push(chunk(key, B(v + '\0')));
  if (info.length) parts.push(chunk('LIST', cat(B('INFO'), join(info))));
  parts.push(chunk('id3 ', id3(tag || zero(0), p, true)));
  const body = cat(B('WAVE'), join(parts));
  return cat(B('RIFF'), le(body.length), body);
}

function atoms(buf) {
  const out = [];
  for (let i = 0; i < buf.length;) {
    const size = buf.readUInt32BE(i), name = code(buf, i + 4);
    const header = size === 1 ? 16 : 8;
    const len = size === 1 ? Number(buf.readBigUInt64BE(i + 8)) : size || buf.length - i;
    check(len >= header);
    const raw = slice(buf, i, i + len);
    out.push({ name, raw, data: raw.subarray(header), start: i });
    i += len;
  }
  return out;
}
const atom = (name, data) => cat(be(data.length + 8), B(name, 'latin1'), data);

function mp4(b, p) {
  const top = atoms(b), moov = top.find(a => a.name === 'moov');
  const media = top.filter(a => a.name === 'mdat');
  check(moov && media.length && !top.some(a => a.name === 'moof') && top.filter(a => a.name === 'moov').length === 1);
  const edits = changes(p, '©nam ©ART ©alb ©day trkn ©lyr covr');
  function update(buf, level = 0) {
    if (level === 3) {
      const old = atoms(buf);
      const items = old.filter(a => {
        if (a.name !== '----' || !p.rg) return !edits.has(a.name);
        const children = atoms(a.data);
        const text = key => children.find(c => c.name === key)?.data.subarray(4).toString();
        return text('mean') !== 'com.apple.iTunes' || !p.rg.has(text('name')?.toLowerCase());
      }).map(a => a.raw);
      for (const [key, v] of p.rg || []) if (v) {
        items.push(atom('----', cat(atom('mean', cat(zero(4), B('com.apple.iTunes'))),
          atom('name', cat(zero(4), B(key))), atom('data', cat(be(1), zero(4), B(v))))));
      }
      for (const [name, v] of edits) if (v) {
        let kind = 1, data;
        if (name === 'covr') { kind = v.mime === 'image/png' ? 14 : 13; data = v.data; }
        else if (name === 'trkn') {
          kind = 0;
          const prev = old.find(a => a.name === name)?.data;
          data = zero(8);
          if (prev?.length >= 22) prev.copy(data, 4, 20, 22);
          data.writeUInt16BE(+v, 2);
        } else data = B(v);
        items.push(atom(name, atom('data', cat(be(kind), zero(4), data))));
      }
      return join(items);
    }
    const key = ['udta', 'meta', 'ilst'][level], list = atoms(buf);
    check(list.filter(a => a.name === key).length <= 1);
    const old = list.find(a => a.name === key);
    let prefix = zero(0), nested = old?.data || zero(0);
    if (key === 'meta') {
      prefix = old ? slice(nested, 0, 4) : zero(4);
      nested = old ? nested.subarray(4) : atom('hdlr', cat(zero(8), B('mdirappl'), zero(9)));
    }
    const next = atom(key, cat(prefix, update(nested, level + 1)));
    if (!old) return cat(buf, next);
    return join(list.map(a => a === old ? next : a.raw));
  }
  const next = atom('moov', update(moov.data));
  const delta = next.length - moov.raw.length;
  // 只移动位于旧 moov 尾部之后的数据，兼容多个媒体块及混合偏移表。
  let tables = 0;
  function fix(buf, depth = 0) {
    check(depth < 10);
    for (const { name, data } of atoms(buf)) {
      if (['trak', 'mdia', 'minf', 'stbl'].includes(name)) fix(data, depth + 1);
      if (name !== 'stco' && name !== 'co64') continue;
      const stride = name === 'stco' ? 4 : 8;
      check(data.length === 8 + stride * data.readUInt32BE(4));
      for (let i = 8; i < data.length; i += stride) {
        const offset = stride === 4 ? data.readUInt32BE(i) : Number(data.readBigUInt64BE(i));
        check(media.some(a => offset >= a.start + a.raw.length - a.data.length && offset < a.start + a.raw.length));
        tables++;
        if (offset < moov.start + moov.raw.length) continue;
        if (stride === 4) data.writeUInt32BE(offset + delta, i);
        else data.writeBigUInt64BE(BigInt(offset + delta), i);
      }
    }
  }
  fix(next.subarray(8));
  check(tables);
  return join(top.map(a => a === moov ? next : a.raw));
}

const crcTable = Array.from({ length: 256 }, (_, i) => {
  let v = i << 24;
  for (let k = 0; k < 8; k++) v = (v << 1) ^ ((v >>> 31) * 0x04c11db7);
  return v;
});
function crc(page) {
  let v = 0;
  for (let i = 0; i < page.length; i++) v = (v << 8) ^ crcTable[(v >>> 24) ^ ((i >= 22 && i < 26) ? 0 : page[i])];
  return v >>> 0;
}

function ogg(b, p) {
  const pages = [], chunks = [];
  let packet = 0, first, last, serial;
  for (let i = 0; i < b.length;) {
    check(code(b, i) === 'OggS' && b[i + 4] === 0);
    serial ??= b.readUInt32LE(i + 14);
    check(b.readUInt32LE(i + 14) === serial && b.readUInt32LE(i + 18) === pages.length, '暂不支持复用或断序 Ogg');
    const lace = slice(b, i + 27, i + 27 + b[i + 26]);
    const begin = i + 27 + lace.length;
    const end = begin + lace.reduce((a, v) => a + v, 0);
    const raw = slice(b, i, end);
    check(crc(raw) === raw.readUInt32LE(22), 'Ogg 校验失败');
    const page = { raw, lace, data: b.subarray(begin, end), index: pages.length };
    pages.push(page);
    let pos = 0;
    for (let j = 0; j < lace.length && packet < 2; j++) {
      const n = lace[j];
      if (packet === 1) {
        first ??= { page, j, pos };
        chunks.push(page.data.subarray(pos, pos + n));
        if (n < 255) last = { page, j: j + 1, pos: pos + n };
      }
      pos += n;
      if (n < 255) packet++;
    }
    i = end;
  }
  check(last && (pages.at(-1).raw[5] & 4));
  const old = join(chunks), opus = code(old, 0, 8) === 'OpusTags';
  check(opus || (code(old, 0, 7) === '\x03vorbis' && old.at(-1) === 1));
  const head = opus ? 8 : 7;
  const data = cat(old.subarray(0, head), comment(old.subarray(head), p, true));
  const a = first.page, z = last.page;
  const payload = cat(a.data.subarray(0, first.pos), data, z.data.subarray(last.pos));
  const lace = cat(a.lace.subarray(0, first.j), zero(Math.floor(data.length / 255), 255), B([data.length % 255]), z.lace.subarray(last.j));
  const out = pages.slice(0, a.index).map(x => x.raw);
  function emit(raw) {
    raw.writeUInt32LE(out.length, 18);
    raw.writeUInt32LE(crc(raw), 22);
    out.push(raw);
  }
  // 保留末页后续包的粒度位置；没有结束包的续页使用 -1。
  let pos = 0;
  for (let i = 0; i < lace.length;) {
    const remaining = lace.length - i;
    const size = remaining <= 255 ? remaining : Math.min(255, remaining - (z.lace.length - last.j) - 1);
    check(size > 0);
    const seg = lace.subarray(i, i + size), n = seg.reduce((s, v) => s + v, 0);
    const header = B(a.raw.subarray(0, 27));
    header[5] = (i ? (lace[i - 1] === 255 ? 1 : 0) : a.raw[5] & 3) | (size === remaining ? z.raw[5] & 4 : 0);
    if (size === remaining) z.raw.copy(header, 6, 6, 14);
    else header.fill(seg.some(v => v < 255) ? 0 : 255, 6, 14);
    header[26] = size;
    emit(cat(header, seg, payload.subarray(pos, pos + n)));
    pos += n;
    i += size;
  }
  for (const page of pages.slice(z.index + 1)) {
    if (page.index === out.length) out.push(page.raw);
    else emit(B(page.raw));
  }
  return join(out);
}

const writers = { '.flac': flac, '.mp3': id3, '.m4a': mp4, '.mp4': mp4, '.ogg': ogg, '.opus': ogg, '.wav': wav };
async function validate(file, cue = false) {
  check(typeof file === 'string' && path.isAbsolute(file) && !/[\0\r\n]|(^|[\\/])\.\.([\\/]|$)|^[\\/]{2}/.test(file)
    && (process.platform !== 'win32' || /^[a-z]:[\\/][^:]+$/i.test(file))
    && (cue ? /\.cue$/i.test(file) : AUDIO_EXT.has(path.extname(file).toLowerCase())), '必须指定本地音频绝对路径');
  const stat = await fs.lstat(file);
  check(stat.isFile(), '音频路径无效');
  return stat;
}
async function renameWithRetry(src, dest) {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(src, dest);
      return;
    } catch (e) {
      const transient = process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES'].includes(e?.code);
      if (!transient || attempt >= 5) throw e;
      await new Promise(resolve => setTimeout(resolve, 35 * (attempt + 1)));
    }
  }
}
async function atomic(file, data, verify, mode) {
  const tmp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp' + path.extname(file));
  const handle = await fs.open(tmp, 'wx', mode);
  try {
    try { await handle.writeFile(data); await handle.sync(); }
    finally { await handle.close(); }
    if (verify) await verify(tmp);
    await renameWithRetry(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}
const busy = new Set();
async function writeTrackTags(file, patch) {
  check(!parseCueTrackPath(file), unsupportedCue);
  const stat = await validate(file);
  const writer = writers[path.extname(file).toLowerCase()];
  check(writer, '此格式暂不支持标签写回');
  const key = path.resolve(file).toLowerCase();
  check(!busy.has(key), '文件正在写入');
  busy.add(key);
  try {
    const p = normalize(patch);
    const mm = await getMM();
    const parse = f => mm.parseFile(f, { duration: true, skipCovers: true });
    const { format: before } = await parse(file);
    check(before.hasAudio !== false && before.duration > 0 && Number.isFinite(before.duration) && before.sampleRate && before.codec, '音频损坏或无法确认时长');
    check(!before.hasVideo, '暂不支持改写带视频轨的文件');
    const data = writer(await fs.readFile(file), p);
    await atomic(file, data, async tmp => {
      const meta = await parse(tmp);
      const after = meta.format;
      if (p.rg) {
        const gain = parseReplayGain(meta);
        for (const [name, value] of p.rg) {
          const key = name.split('_').slice(1).map(word => word[0]).join('');
          check((gain?.[key] ?? null) === (value ? parseFloat(value) : null), 'ReplayGain 复读校验失败，原文件已保留');
        }
      }
      check(['container', 'codec', 'sampleRate', 'bitsPerSample', 'numberOfChannels'].every(k => before[k] === after[k])
        && Math.abs(before.duration - after.duration) < 0.001, '写回校验未通过，原文件已保留');
      const now = await fs.lstat(file);
      check(['ino', 'mtimeMs', 'size', 'ctimeMs'].every(k => now[k] === stat[k]), '文件已被其他程序修改');
    }, stat.mode);
    return { ok: true, path: file };
  } finally { busy.delete(key); }
}

async function exportLrcFile(file, payload) {
  const cue = parseCueTrackPath(file), source = cue?.cuePath || file;
  await validate(source, !!cue);
  let name = path.parse(source).name;
  if (cue) {
    const track = await resolveCueTrackInfo(file).catch(() => null);
    name = String(track?.title || payload.title || name + '-' + cue.trackNo).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 64).trim().replace(/[. ]+$/, '') || '音轨' + cue.trackNo;
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = '_' + name;
  }
  const dest = path.join(path.dirname(source), name + '.lrc');
  const text = buildExportLrc(payload);
  check(text.trim(), '没有可导出的时间轴歌词');
  await atomic(dest, B(text));
  return { ok: true, path: dest };
}

module.exports = { writeTrackTags, exportLrcFile, validate, canWrite: file => !!writers[path.extname(file).toLowerCase()], unsupportedCue };
