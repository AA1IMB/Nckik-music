import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';

const require = createRequire(import.meta.url);
const appVersion = require('../package.json').version;
const lyrics = require('../core/lyrics.js');
const replaygain = require('../core/replaygain.js');
const peq = require('../core/peq.js');
const stats = require('../core/stats.js');
const libraryIndex = require('../core/library-index.js');
const playlist = require('../core/playlist-codec.js');
const queue = require('../core/queue.js');
const solar = require('../core/solar.js');
const palette = require('../core/palette.js');
const theme = require('../core/theme.js');
const cue = require('../core/cue.js');
const { normalizeKeyMap, normalizeDlyrStyle } = require('../renderer/settings-m7.js');

let passed = 0;
let failed = 0;
function check(name, assertion) {
  try {
    assertion();
    passed++;
  } catch (error) {
    failed++;
    console.error('  ✗ ' + name + '\n' + (error.stack || error));
  }
}
const eq = (name, actual, expected) => check(name, () => assert.deepEqual(actual, expected));
const near = (name, actual, expected) => check(name, () => {
  assert.ok(Math.abs(actual - expected) < 1e-9, '预期 ' + expected + '，实际 ' + actual);
});
const throws = (name, action, message) => check(name, () => assert.throws(action, message));

function group(name, run) {
  const startPass = passed;
  const startFail = failed;
  run();
  console.log(name + ' · ' + (passed - startPass) + ' 通过 / ' + (failed - startFail) + ' 失败');
}

group('哔哩哔哩歌词匹配', () => {
  const { decodeHtmlEntities, cleanBilibiliLyricQuery: clean, scoreBilibiliLyricCandidate: score,
    isBilibiliDurationAutoEligible: eligible } = lyrics;
  eq('解码命名、十进制和十六进制实体', decodeHtmlEntities('&quot;&amp;&lt;&gt;&#39;&apos;&nbsp;&#20013;&#x1F3B5;'),
    '"&<>\'\'\u00a0中🎵');
  eq('未知实体及无效码点保留原文', decodeHtmlEntities('&unknown;&#x110000;&#xD800;'), '&unknown;&#x110000;&#xD800;');

  for (const [raw, title, artist, liveOrMv] of [
    ['【𝐇𝐢-𝐑𝐞𝐬无损音质】｜《晴天》- 周杰伦 -‘故事的小黄花’', '晴天', '周杰伦', false],
    ['在百万豪装录音棚大声听陈奕迅《富士山下》【Hi-res】', '富士山下', '陈奕迅', false],
    ['告五人《爱人错过》愿有情人永不错过｜动态歌词', '爱人错过', '告五人', false],
    ['YOASOBI アイドル(Idol) Official Music Video', 'アイドル', 'YOASOBI', true],
    ['【4K修复】周杰伦 - 晴天MV 2160P修复版', '晴天', '周杰伦', true],
    ['周杰伦 - 晴天 Live', '晴天', '周杰伦', true],
    ['[中字] 如何唱出Lemon的精髓', '如何唱出Lemon的精髓', '', false],
    ['《某某》演唱会 | 周杰伦「晴天」', '晴天', '周杰伦', true],
    ['【周杰伦 - 晴天】', '晴天', '周杰伦', false]
  ]) {
    const parsed = clean(raw, '频道&amp;音乐');
    eq('清洗标题 ' + raw, [parsed.title, parsed.artist, parsed.query, parsed.upHint, parsed.liveOrMv],
      [title, artist, [title, artist].filter(Boolean).join(' '), '频道&音乐', liveOrMv]);
  }
  eq('只有标签时跳过搜索', clean('【4K】[𝐇𝐢-𝐑𝐞𝐬无损音质]').query, '');
  const versions = clean('晴天【翻唱/伴奏/粤语/DJ 混音】');
  eq('原标题标签记录请求的特殊版本', [versions.wantCover, versions.wantInstrumental, versions.wantCantonese, versions.wantRemix],
    [true, true, true, true]);

  const studio = clean('周杰伦 - 晴天');
  const mv = clean('周杰伦 - 晴天 MV');
  const original = { title: '晴天', artist: '周杰伦', duration: 240 };
  const sameTitle = score(original, studio, 243);
  eq('原唱同名同艺人且时长接近', [sameTitle.confident, sameTitle.titleMatched, sameTitle.artistMatched, sameTitle.diff],
    [true, true, true, 3]);
  eq('归一化标点与括号副标题', score({ ...original, title: '晴 天！（原声带）' }, studio, 245).titleMatched, true);
  eq('从标题两端识别候选艺人', score(original, clean('周杰伦 晴天 MV'), 260).confident, true);
  for (const title of ['晴天 (原唱 周杰伦)', '晴天 (翻唱)', '晴天 (Cover)', '晴天 (伴奏)', '晴天 (纯音乐)',
    '晴天 (DJ Remix)', '晴天 (粤语版)', '晴天 (铃声)', '晴天 (吉他弹唱)']) {
    const candidate = score({ ...original, title }, studio, 240);
    eq('排除未请求的版本 ' + title, [candidate.titleMatched, candidate.confident, candidate.score < sameTitle.score],
      [true, false, true]);
  }
  eq('显式请求翻唱可匹配翻唱版本', score({ ...original, title: '晴天（翻唱）' }, clean('周杰伦 - 晴天【翻唱】'), 240).confident, true);
  eq('显式请求混音可匹配带版本后缀的曲目', score({ ...original, title: '晴天 DJ Remix' }, clean('周杰伦 - 晴天 DJ版'), 240).confident, true);
  eq('拒绝同名异艺人', score({ ...original, artist: 'RyaVocal' }, studio, 240).confident, false);
  const upMatch = score(original, clean('晴天', '周杰伦音乐频道'), 245);
  eq('UP 主提示给弱加分', [upMatch.artistMatched, upMatch.score > score(original, clean('晴天'), 245).score,
    upMatch.score < score(original, studio, 245).score], [true, true, true]);
  eq('非 MV 时长边界', [255, 265, 266].map(seconds => score(original, studio, seconds).confident), [true, true, false]);
  eq('MV 时长放宽须强命中艺人', [290, 291, 306].map(seconds => score(original, mv, seconds).confident), [true, false, false]);
  eq('MV 的 UP 主提示不替代强命中', score(original, clean('晴天 MV', '周杰伦音乐频道'), 280).confident, false);
  eq('拒绝仅命中教程标题的一部分', score({ title: 'Lemon', artist: '米津玄师', duration: 240 }, clean('[中字] 如何唱出Lemon的精髓'), 240).confident, false);
  eq('允许未知时长和有效区间，过滤片段与长视频', [0, 44, 45, 900, 901].map(eligible), [true, false, true, true, false]);
});

group('歌词', () => {
  const {
    parseLRC, parseYRC, buildLyrics, mergeTranslation, findActiveLyricIndex,
    findActiveLyricChar, computeLineProgress, findLyricGap, computeGapProgress, yrcToLrc
  } = lyrics;
  eq('无歌词', parseLRC(''), []);
  eq('无时间戳、元信息、空行均跳过', parseLRC('[ti:歌名]\n[ar:歌手]\n[by:作者]\n[00:02]\n纯文本'), []);
  eq('标准 LRC 及分钟换算', parseLRC('[01:02.50]  春天  '), [{ t: 62.5, text: '春天', words: null }]);
  eq('多时间戳按时间排序', parseLRC('[00:02][00:01:50]Echo').map(l => [l.t, l.text]), [[1.5, 'Echo'], [2, 'Echo']]);
  eq('保留 offset 的方向', parseLRC('[00:01.20]词\r\n[offset:200]')[0].t, 1);
  eq('负 offset 跨秒', parseLRC('[offset:-250]\n[00:00]词')[0].t, 0.25);
  const bilingual = parseLRC('[00:00]Hello\n[00:00]Hello\n[00:00]你好\n[00:00]备用');
  eq('相同时间戳的双语保留原词和首条译文', bilingual, [{ t: 0, text: 'Hello', words: null, tr: '你好' }]);
  const enhanced = buildLyrics({ text: '[00:01]<00:01>逐<00:02>字\n[00:06]末句' });
  eq('增强 LRC 正文剥离标签', enhanced[0].text, '逐字');
  eq('增强 LRC 保留词段', enhanced[0].words, [{ t: 1, text: '逐' }, { t: 2, text: '字' }]);
  eq('词段分配使用原始时间', enhanced[0].chars[0], { c: '逐', t0: 1, t1: 2 });
  eq('混合歌词只标记没有逐字时间的行', enhanced.map(l => !!l.estimatedTiming), [false, true]);
  near('单字时长上限', enhanced[0].chars[1].t1 - 2, 1.4);
  eq('后一行起点和最近有字行', enhanced.map(l => [l.nextT, l.prevTimed]), [[6, 0], [Infinity, 1]]);
  eq('纯 LRC 以 Unicode 字符分配', buildLyrics({ text: '[00:01]你😀A' })[0].chars.map(c => c.c), ['你', '😀', 'A']);

  const yrc = '[3000,500](3000,500,0)末\n[1000,900](1000,400,0)你(1400,500,-1)好\n[1000,20](1000,20,0)重复';
  const parsed = parseYRC(yrc);
  eq('YRC 按行排序并去重', parsed.map(l => [l.t, l.text]), [[1, '你好'], [3, '末']]);
  eq('YRC 保留每字真实起止', parsed[0].chars, [{ c: '你', t0: 1, t1: 1.4 }, { c: '好', t0: 1.4, t1: 1.9 }]);
  const weighted = parseYRC('[1000,2000](1000,2000,0) 你A ')[0];
  eq('YRC 同步剪掉首尾空白节点', [weighted.text, weighted.chars.map(c => c.c)], ['你A', ['你', 'A']]);
  near('YRC 同一时间片内的字首尾相接', weighted.chars[0].t1, weighted.chars[1].t0);
  eq('YRC 汉字时长大于拉丁字母', weighted.chars[0].t1 - weighted.chars[0].t0 > weighted.chars[1].t1 - weighted.chars[1].t0, true);
  eq('YRC 无有效字符时回落到 LRC', buildLyrics({ text: '[00:00]兜底', yrc: '[0,1](0,1,0) ' })[0].text, '兜底');
  eq('YRC 转普通歌词保留输入顺序', yrcToLrc(yrc), '[00:03.00]末\n[00:01.00]你好\n[00:01.00]重复');

  const lines = [{ t: 4, text: 'Later' }, { t: 0, text: 'First' }, { t: 2, text: 'Second' }];
  const trs = [{ t: 4.11, text: '末句' }, { t: 2.1, text: '第二句' }, { t: 0.4, text: '首句' }];
  eq('翻译合并保留原数组引用', mergeTranslation(lines, trs) === lines, true);
  eq('乱序对齐与 0.4 秒容差边界', lines.map(l => [l.t, l.tr]), [[4, '末句'], [0, '首句'], [2, '第二句']]);
  eq('翻译列表顺序保持', trs.map(l => l.t), [4.11, 2.1, 0.4]);
  eq('超出容差跳过', mergeTranslation([{ t: 0, text: 'First' }], [{ t: 0.401, text: '首句' }])[0].tr, undefined);
  eq('同距选择后一个时间戳', mergeTranslation([{ t: 1, text: 'A' }], [{ t: 0.75, text: '早' }, { t: 1.25, text: '晚' }])[0].tr, '晚');
  eq('行内翻译优先', mergeTranslation(bilingual, [{ t: 0, text: '您好' }])[0].tr, '你好');
  eq('过滤占位与相同正文', mergeTranslation([{ t: 0, text: 'Hi!' }, { t: 1, text: '你' }], [
    { t: 0, text: 'Hi 。' }, { t: 1, text: '//♪' }
  ]).map(l => l.tr), [undefined, undefined]);
  const transferred = buildLyrics({ text: '[00:00]Hello\n[00:02]好', tr: '[00:00]你好\n[00:02]Fine', yrc: '[900,500](900,500,0)Hello\n[2700,300](2700,300,0)好' });
  eq('逐字起点偏移时按正文转移译文', transferred.map(l => [l.t, l.tr, l.chars.length]), [[0.9, '你好', 5], [2.7, 'Fine', 1]]);
  eq('逐字译文保持时间记录', transferred[1].chars, [{ c: '好', t0: 2.7, t1: 3 }]);

  const clock = [1, 3, 10].map(t => ({ t }));
  eq('定位空时间轴', findActiveLyricIndex([], 10), -1);
  eq('定位首行前、预提前、精确边界和尾后', [0.95, 0.96, 1, 2.95, 2.96, 50].map(t => findActiveLyricIndex(clock, t)), [-1, 0, 0, 0, 1, 2]);
  eq('连续命中及向后跳转', [findActiveLyricIndex(clock, 1, 0), findActiveLyricIndex(clock, 3, 0), findActiveLyricIndex(clock, 1, 2)], [0, 1, 0]);
  const chars = [{ c: '一', t0: 1, t1: 2 }, { c: ' ', t0: 2, t1: 2 }, { c: '二', t0: 3, t1: 4 }];
  eq('逐字未开始与空行', [findActiveLyricChar(chars, 0.99), findActiveLyricChar([], 0)], [{ chIdx: -2, frac: 0 }, { chIdx: -2, frac: 0 }]);
  eq('逐字填充一半', findActiveLyricChar(chars, 1.5), { chIdx: 0, frac: 0.5 });
  eq('零时长或字间停顿提前推进但填充归零', findActiveLyricChar(chars, 2.5), { chIdx: 2, frac: 0 });
  eq('整行结束', findActiveLyricChar(chars, 4), { chIdx: 3, frac: 0 });
  eq('悬浮歌词开始、零时长消耗和结束', [computeLineProgress(chars, 1), computeLineProgress(chars, 2), computeLineProgress(chars, 4)], [0, (2 / 3) * 100, 100]);
  near('悬浮歌词按字累积整行进度', computeLineProgress(chars, 3.5), (2.5 / 3) * 100);
  const gapped = buildLyrics({ text: '[00:00]一\n[00:10]二' });
  eq('仅在有效间奏范围内显示省略号', findLyricGap(gapped, 0, 5), { index: 0, from: 1.4, to: 10, charCount: 1 });
  eq('短空档、末行及下一句开口时均无省略号', [
    findLyricGap(enhanced, 0, 4), findLyricGap(gapped, 1, 30), findLyricGap(gapped, 0, 10)
  ], [null, null, null]);
  eq('省略号填充、渐入和渐出', [1, 1.125, 9.5, 9.75, 10].map(t => computeGapProgress(t, 1, 10)), [
    { percent: 0, opacity: 0 }, { percent: 1.5, opacity: 0.5 }, { percent: 100, opacity: 1 },
    { percent: 100, opacity: 0.5 }, { percent: 100, opacity: 0 }
  ]);
});

group('ReplayGain', () => {
  const { parseReplayGain, computeRgGain } = replaygain;
  eq('无标签', parseReplayGain({}), null);
  eq('标准元数据支持 dB、数字、ratio 和科学记数法', parseReplayGain({ common: {
    replaygain_track_gain: ' +2.5 dB ', replaygain_album_gain: { dB: -7 },
    replaygain_track_peak: { ratio: 0.875 }, replaygain_album_peak: '1.25e0'
  } }), { tg: 2.5, ag: -7, tp: 0.875, ap: 1.25 });
  eq('原生标签大小写和 TXXX 分隔符兼容，优先使用 common', parseReplayGain({
    common: { replaygain_track_gain: -1, replaygain_track_peak: '1 dB' },
    native: { ID3: [
      { id: 'TXXX:replaygain_track_gain', value: 8 }, { id: 'TXXX/REPLAYGAIN_TRACK_PEAK', value: '.5' },
      { id: 'replaygain_album_gain', value: '-4 DB' }, { id: 'replaygain_album_peak', value: 0 }
    ] }
  }), { tg: -1, tp: 0.5, ag: -4, ap: null });
  eq('非法数字、单位与非正 peak 被忽略', parseReplayGain({ common: {
    replaygain_track_gain: '-3 LUFS', replaygain_album_gain: Infinity,
    replaygain_track_peak: -0.1, replaygain_album_peak: '4 dB'
  } }), null);
  eq('大于 1 的有限峰值用于削波限制', parseReplayGain({ common: { replaygain_album_peak: 2 } }), { tg: null, tp: null, ag: null, ap: 2 });
  eq('缺省峰值及零 dB 保留', parseReplayGain({ common: { replaygain_track_gain: 0 } }), { tg: 0, tp: null, ag: null, ap: null });
  const track = { rg: { tg: -6, ag: 12, tp: 0.8, ap: 1.25 } };
  const shared = { isExclusive: false, vol: 1, muted: false };
  const exclusive = { ...shared, isExclusive: true };
  const off = { active: false, gain: 1, db: 0, mode: 'off', bypassed: false };
  eq('关闭或缺少增益只返回单位倍率', [
    computeRgGain(track, { replayGain: 'off' }, shared), computeRgGain({}, { replayGain: 'album' }, shared)
  ], [off, off]);
  const trackGain = computeRgGain(track, { replayGain: 'track', rgPreamp: '2' }, shared);
  eq('曲目模式有效', [trackGain.active, trackGain.mode], [true, 'track']);
  near('曲目模式叠加前级', trackGain.db, -4);
  near('专辑模式以专辑 peak 防削波', computeRgGain(track, { replayGain: 'album' }, exclusive).gain, 0.8);
  near('专辑 gain 与 peak 可分别回落到曲目标签', computeRgGain({
    rg: { tg: 10, tp: 2, ap: 0 }
  }, { replayGain: 'album' }, exclusive).gain, 0.5);
  near('曲目 gain 回落到专辑标签', computeRgGain({ rg: { ag: -3 } }, { replayGain: 'track' }, shared).db, -3);
  eq('前级和输出倍率限幅', [
    computeRgGain({ rg: { tg: -200 } }, { replayGain: 'track', rgPreamp: -99 }, shared).gain,
    computeRgGain({ rg: { tg: -200 } }, { replayGain: 'track' }, exclusive).gain,
    computeRgGain({ rg: { tg: 200 } }, { replayGain: 'track' }, shared).gain,
    computeRgGain({ rg: { tg: 200 } }, { replayGain: 'track' }, exclusive).gain
  ], [0.1, 0.05, 1, 4]);
  near('前级上限加 6 dB', computeRgGain({ rg: { tg: -9 } }, { replayGain: 'track', rgPreamp: 8 }, exclusive).db, -3);
  near('前级下限减 6 dB', computeRgGain({ rg: { tg: 0 } }, { replayGain: 'track', rgPreamp: -8 }, exclusive).db, -6);
  const bitPerfect = { replayGain: 'track', rgBypassBitPerfect: true };
  eq('独占满音量旁路含 0.999 边界', computeRgGain(track, bitPerfect, { ...exclusive, vol: 0.999 }), { ...off, bypassed: true });
  eq('独占静音、低于阈值和共享模式均保持增益', [
    computeRgGain(track, bitPerfect, { ...exclusive, muted: true }),
    computeRgGain(track, bitPerfect, { ...exclusive, vol: 0.998 }),
    computeRgGain(track, bitPerfect, shared)
  ].map(gain => [gain.active, gain.bypassed]), [[true, false], [true, false], [true, false]]);
});

group('歌单编解码与备份', () => {
  const {
    normalizePlaylistFileItems, encodePlaylist, decodePlaylist, normalizeUserLists,
    createBackup, decodeBackup, bindBackupLocalTracks, backupSummary, mergeUserLists, mergeBackupSettings,
    BACKUP_SETTINGS_ALLOWLIST, USER_LISTS_VERSION
  } = playlist;
  const localPath = 'C:\\音乐\\一 #1.flac';
  const stamp = '2026-01-02T03:04:05.000Z';
  const items = normalizePlaylistFileItems([
    { id: localPath, title: '一,「A」 - B', artist: '张 & 李', duration: '180.5', coverUrl: 'https://img.example/封面?x=1' },
    { id: 'ne:12', title: '远方\n下句', artist: '甲\r\n乙', album: '精选', duration: -1 },
    { id: 'ne:12', title: '重复' }, { id: 'bad\0path' }, null
  ]);
  eq('歌单文件过滤重复和空 ID', items.map(row => row.id), [localPath, 'ne:12']);
  eq('Nckik 歌单文件往返含 BOM 及 Unicode', decodePlaylist('\uFEFF' + encodePlaylist(items, 'json', stamp), 'json'), items);
  eq('导出保留歌单版本和时间', [JSON.parse(encodePlaylist(items, 'json', stamp)).version, JSON.parse(encodePlaylist(items, 'json', stamp)).exportedAt], [1, stamp]);
  throws('拒绝未知 Nckik 歌单版本', () => decodePlaylist('{"version":2,"items":[]}', 'json'), /无效的 Nckik 歌单/);
  const m3u = encodePlaylist(items, 'm3u8');
  eq('M3U8 文件头', m3u.startsWith('#EXTM3U\n'), true);
  eq('M3U 与 M3U8 往返、保留标签中的逗号和分隔符', ['m3u', 'm3u8'].map(format => (
    decodePlaylist('\uFEFF' + m3u, format, 'C:\\歌单\\播放.m3u8').map(({ id, title, artist, duration }) => [id, title, artist, duration])
  )), [[
    [localPath, '一,「A」 - B', '张 & 李', 180.5], ['ne:12', '远方 下句', '甲 乙', 0]
  ], [
    [localPath, '一,「A」 - B', '张 & 李', 180.5], ['ne:12', '远方 下句', '甲 乙', 0]
  ]]);
  const windows = decodePlaylist([
    '#EXTM3U', '#EXTINF:42,甲 - 相对路径', '# comment', '',
    '..\\音乐\\春天.flac', 'file:///C:/Music/%E6%AD%8C%20%23.flac',
    'https://example.test/skip.mp3', 'file:///C:/encoded%2fskip', '\\\\server\\share\\夜.mp3', 'qq:abcdefgh'
  ].join('\r\n'), 'm3u', 'C:\\用户\\歌单\\播放.m3u');
  eq('Windows 相对路径、文件 URL、UNC 和在线 ID', windows.map(row => row.id), [
    'C:\\用户\\音乐\\春天.flac', 'C:\\Music\\歌 #.flac', '\\\\server\\share\\夜.mp3', 'qq:abcdefgh'
  ]);
  eq('注释与空行保留 EXTINF，缺省标题取文件名或线上 ID', windows.map(row => row.title), ['相对路径', '歌 #', '夜', 'qq:abcdefgh']);
  eq('POSIX 路径解析、重复项过滤和目录回退', decodePlaylist('../音频/甲.ogg\n/file.ogg\nfile:///file.ogg\n../../../../root.flac',
    'm3u', '/sdcard/歌单/list.m3u').map(row => row.id), ['/sdcard/音频/甲.ogg', '/file.ogg', '/root.flac']);
  eq('导入允许宿主提供路径解析规则', decodePlaylist('local.flac\nfile:///virtual.flac', 'm3u', '/lists/one.m3u', {
    resolveRelative: (file, id) => file + '/' + id,
    fileURLToPath: (id, file) => file + '/virtual.flac',
    basename: () => '宿主标题'
  }).map(({ id, title }) => [id, title]), [['/lists/one.m3u/local.flac', '宿主标题'], ['/lists/one.m3u/virtual.flac', '宿主标题']]);

  const track = { id: 'ne:12', title: '网易云', addedAt: 42 };
  const bil = { id: 'bil:BV1234567890', title: '哔哩哔哩' };
  const dataImage = 'data:image/png;base64,AA==';
  const coverUrl = 'https://img.example/a.png?token=test#frag';
  const migrated = normalizeUserLists({
    version: 1, updatedAt: 99, favorites: [track, { ...track, title: '后来的重复项' }, bil],
    history: Array.from({ length: 201 }, (_, i) => ({ id: 'ne:' + i, playedAt: i })),
    playlists: [
      { id: '  旧歌单  ', name: ' 自选 ', tracks: [track, bil, track] },
      { id: '旧歌单', name: '重复歌单' },
      { id: 'bad', name: dataImage }
    ]
  });
  eq('v1 迁移补齐 v2 字段', [migrated.version, migrated.updatedAt, migrated.sourceFallbacks], [USER_LISTS_VERSION, 99, {}]);
  eq('跨源曲目按 ID 去重并保留第一条', migrated.favorites.map(row => [row.id, row.title, row.source]), [
    [track.id, '网易云', 'netease'], [bil.id, '哔哩哔哩', 'bilibili']
  ]);
  eq('历史仅保留前 200 首', [migrated.history.length, migrated.history.at(-1).playedAt], [200, 199]);
  eq('歌单 ID 去空格去重并保留曲目顺序', migrated.playlists.map(row => [row.id, row.name, row.tracks.map(t => t.id)]), [['旧歌单', '自选', [track.id, bil.id]]]);
  const capped = normalizeUserLists({
    playlists: Array.from({ length: 101 }, (_, i) => ({ id: 'p' + i, name: '歌单' + i,
      tracks: i > 0 ? [] : Array.from({ length: 2001 }, (_, j) => ({ id: 'ne:' + j }))
    })),
    sourceFallbacks: Object.fromEntries(Array.from({ length: 501 }, (_, i) => ['ne:' + i, { targetId: bil.id }]))
  });
  eq('自定义歌单、单个歌单曲目和换源映射上限', [capped.playlists.length, capped.playlists[0].tracks.length, Object.keys(capped.sourceFallbacks).length], [100, 2000, 500]);
  const normalized = normalizeUserLists({ favorites: [{ ...track, coverUrl: dataImage, artist: '前缀data%3aimage%2fpng' }],
    sourceFallbacks: { '  ne:12  ': { targetId: '  ' + bil.id + '  ', coverUrl, duration: -2, updatedAt: -9, privateKey: 'x' },
      ['n\0e']: { targetId: bil.id }, ignored: { targetId: dataImage } }
  });
  eq('拒绝 base64 封面与编码后的内嵌图片', [normalized.favorites[0].coverUrl, normalized.favorites[0].artist], [undefined, '']);
  eq('换源映射保留规范字段及运行时封面地址', normalized.sourceFallbacks, {
    'ne:12': { targetId: bil.id, title: '未知曲目', artist: '', source: 'bilibili', duration: 0, coverUrl, updatedAt: 0 }
  });
  eq('拒绝含凭据的封面地址', normalizeUserLists({ favorites: [{ ...track, coverUrl: 'https://a:b@img.example/cover.jpg' }] }).favorites[0].coverUrl, undefined);

  const defaultSettings = { muted: false, autoSourceFallback: false, shuffle: false, repeat: 'off', theme: 'auto', lyricOffsets: {},
    customTheme: theme.DEFAULT_CUSTOM_THEME };
  const options = { defaultSettings, normalizeKeyMap, normalizeDlyrStyle, hashFn: value => createHash('sha256').update(value).digest('hex') };
  const local = { path: localPath, title: '本地', artist: '歌手', duration: 80 };
  const source = {
    appVersion: '1.5.0', exportedAt: 1000,
    settings: {
      playMode: 'one', muted: true, volume: 4, sinkId: 'device01', cookie: 'private_sample', watchDirs: ['C:\\私有'],
      lyricOffsets: { [localPath]: 2, [track.id]: 30 }, dlyrStyle: { fontSize: 100 }, keyMap: { next: 'invalid/key', prev: 'Alt+Left' },
      customTheme: { preset: 'mist', bgImage: 'C:\\私有\\背景.webp', fontFile: 'C:\\私有\\字体.woff2', fontFamily: 'Segoe UI', cover3d: true, rhythm: {
        enabled: true, effects: { ambient: false, bars: true, ring: true }, barsMode: 'backdrop',
        barScale: 1.8, barOpacity: .65, intensity: 1.24, smoothing: .85
      } }
    },
    library: [local],
    userLists: {
      favorites: [{ id: localPath, title: local.title, coverUrl, albumMid: 'C:\\私有\\专辑' }, { ...track, coverUrl: dataImage }],
      playlists: [{ id: 'C:\\私密歌单', name: '跨源', tracks: [track, bil] }],
      sourceFallbacks: { [localPath]: { targetId: bil.id, coverUrl }, 'C:\\不在库中.flac': { targetId: bil.id } }
    }
  };
  const backup = createBackup(source, options);
  for (const action of ['fallback', 'skip']) {
    const settings = { unplayableAction: action, autoSourceFallback: action === 'fallback' };
    const encoded = createBackup({ ...source, settings }, options);
    const restored = decodeBackup(JSON.stringify(encoded), options).settings;
    eq('不可播放策略往返：' + action, [restored.unplayableAction, restored.autoSourceFallback], [action, settings.autoSourceFallback]);
  }
  for (const mode of ['merge', 'overwrite']) {
    const previous = { ...defaultSettings, unplayableAction: 'skip' };
    const legacy = mergeBackupSettings(previous, { autoSourceFallback: true }, mode, previous);
    eq('旧备份布尔开关优先于本机策略：' + mode, [legacy.unplayableAction, legacy.autoSourceFallback], [undefined, true]);
  }
  for (const invalid of ['repeat', true, null]) {
    const settings = { unplayableAction: invalid };
    eq('导出过滤无效策略：' + invalid, Object.hasOwn(createBackup({ ...source, settings }, options).settings, 'unplayableAction'), false);
    throws('导入拒绝无效策略：' + invalid, () => decodeBackup(JSON.stringify({ ...backup, settings }), options), /设置值无效/);
  }
  const portable = backup.userLists.favorites[0];
  eq('旧设置不添加 PEQ', Object.hasOwn(backup.settings, 'peq'), false);
  const dirty = {
    enabled: true, bypassBitPerfect: 'false', activePresetId: ' test ', secret: 'private',
    presets: [{ id: 'test', name: ' A\x00 ', preamp: 99, path: 'private',
      bands: [{ type: 'HS', freq: 99999, gain: -40, q: 50, extra: true }, { type: 'LP' }] }],
    devicePresets: { '  USB  DAC ': 'test', bad: 'missing' }
  };
  const safe = {
    enabled: true, bypassBitPerfect: true, activePresetId: 'test',
    presets: [{ id: 'test', name: 'A', preamp: 12,
      bands: [{ enabled: true, type: 'HSQ', freq: 20000, gain: -24, q: 20 }] }],
    devicePresets: { 'usb dac': 'test' }
  };
  const peqBackup = createBackup({ ...source, settings: { peq: dirty } }, options);
  eq('导出只保留规范化 PEQ', peqBackup.settings.peq, safe);
  eq('旧 PEQ 备份自动迁移设备', peqBackup.settings.deviceProfiles, { 'usb dac': { peqPresetId: 'test', updatedAt: 0 } });
  eq('PEQ 备份往返', decodeBackup(JSON.stringify(peqBackup), options).settings.peq, safe);
  eq('导入也清洗 PEQ', decodeBackup(JSON.stringify({ ...backup, settings: { peq: dirty } }), options).settings.peq, safe);
  throws('拒绝非对象 PEQ', () => decodeBackup(JSON.stringify({ ...backup, settings: { peq: [] } }), options), /设置值无效/);
  const cappedPeq = peq.normalizePeqConfig({
    presets: Array.from({ length: 25 }, (_, i) => ({ id: 'p' + i, name: '长'.repeat(61) })),
    devicePresets: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [i + '长'.repeat(81), 'flat']))
  });
  eq('预设和设备的数量及长度上限', [cappedPeq.presets.length, cappedPeq.presets[0].name.length,
    Object.keys(cappedPeq.devicePresets).length, Object.keys(cappedPeq.devicePresets)[0].length], [24, 60, 64, 80]);
  eq('可移植备份 schema、版本与导出时间', [backup.schema, backup.version, backup.exportedAt], ['nckik-backup', 1, 1000]);
  eq('备份使用允许键并拒绝设备、凭据及监视目录', Object.keys(backup.settings).every(k => BACKUP_SETTINGS_ALLOWLIST.includes(k)) &&
    ['sinkId', 'cookie', 'watchDirs'].every(k => !Object.hasOwn(backup.settings, k)), true);
  eq('备份保留可移植模式并约束音量', [backup.settings.shuffle, backup.settings.repeat, backup.settings.muted, backup.settings.volume], [false, 'one', true, 1]);
  eq('歌词偏移去掉本地路径并约束数值', backup.settings.lyricOffsets, { [track.id]: 15 });
  eq('备份调用桌面歌词样式与快捷键规范化', [backup.settings.dlyrStyle.fontSize, backup.settings.keyMap.prev, backup.settings.keyMap.next],
    [42, 'Alt+Left', 'Control+Alt+Right']);
  eq('移除封面地址 query、fragment 和路径型专辑 ID', [portable.coverUrl, portable.albumMid, backup.userLists.favorites[1].coverUrl], ['https://img.example/a.png', undefined, undefined]);
  eq('通过注入的哈希隐藏本地曲目和歌单路径', [
    portable.id, backup.userLists.playlists[0].id
  ], ['local:' + options.hashFn('["本地","歌手","",80]'), 'pl_' + options.hashFn('C:\\私密歌单')]);
  eq('换源映射同步脱敏且舍弃无可移植 ID 的原路径', Object.keys(backup.userLists.sourceFallbacks), [portable.id]);
  eq('备份摘要保持曲目数量', backupSummary(backup), {
    appVersion: '1.5.0', exportedAt: 1000, favorites: 2, history: 0, playlists: 1, playlistTracks: 2, fallbacks: 1, settingsKeys: 8
  });
  const decoded = decodeBackup('\uFEFF' + JSON.stringify(backup), options);
  eq('备份校验往返保持数据', decoded, { appVersion: backup.appVersion, exportedAt: backup.exportedAt, settings: backup.settings, userLists: backup.userLists });
  const { bgImage, fontFile, ...portableTheme } = theme.normalizeCustomTheme(source.settings.customTheme);
  eq('备份保留可移植主题与律动，剥离本机图片和字体字段', decoded.settings.customTheme, portableTheme);
  const legacyBackup = { ...backup, appVersion: '1.6.0', settings: { customTheme: { rhythm: { enabled: true, style: 'ring' } } } };
  eq('旧备份导入迁移原律动样式', decodeBackup(JSON.stringify(legacyBackup), options).settings.customTheme.rhythm, {
    ...theme.DEFAULT_CUSTOM_THEME.rhythm, enabled: true, effects: { ambient: false, bars: false, ring: true }
  });
  for (const localFile of [bgImage, fontFile]) {
    eq('备份文本剥离本机路径 ' + localFile.split('\\').at(-1),
      JSON.stringify(backup).includes(JSON.stringify(localFile).slice(1, -1)), false);
  }
  const unsafeTheme = {
    ...portableTheme, bgImage, fontFile, fontFamily: 'Arial; color: red', customBase: 'url(file:///私有)', cssText: 'body{}',
    fontBytes: [0, 1, 0, 0], cover3d: 'true', rhythm: {
      ...portableTheme.rhythm, effects: { ambient: 'var(--bad)', bars: true, ring: false, extra: true },
      barsMode: 'var(--bad)', barOpacity: 2, smoothing: 9, barScale: .1, style: 'var(--bad)', payload: 'url(test)'
    }
  };
  const sanitizedTheme = decodeBackup(JSON.stringify({ ...backup, settings: { customTheme: unsafeTheme } }), options).settings.customTheme;
  eq('手工修改的备份仍清洗 CSS、自定义字段、本机路径与字体二进制', [
    sanitizedTheme.fontFamily, sanitizedTheme.customBase, sanitizedTheme.bgImage,
    sanitizedTheme.fontFile, sanitizedTheme.fontBytes, sanitizedTheme.cssText, sanitizedTheme.cover3d, sanitizedTheme.rhythm
  ], ['', '', undefined, undefined, undefined, undefined, false, {
    enabled: true, effects: { ambient: true, bars: true, ring: false }, barsMode: 'compact',
    barScale: .5, barOpacity: 1, intensity: 1.24, smoothing: 1
  }]);
  for (const localTheme of [{ bgImage, fontFile }, { fontFile }, { bgImage }, {}]) {
    eq('合并备份保留本机素材：' + Object.keys(localTheme).join('、'), mergeBackupSettings(
      { customTheme: localTheme }, decoded.settings, 'merge', defaultSettings
    ).customTheme, { ...portableTheme, ...localTheme });
  }
  eq('覆盖备份使用可移植主题并清空本机素材', theme.normalizeCustomTheme(mergeBackupSettings(
    { customTheme: { bgImage, fontFile } }, decoded.settings, 'overwrite', defaultSettings
  ).customTheme), { ...portableTheme, bgImage: '', fontFile: '' });
  eq('覆盖旧备份缺失主题时也重置本机素材', mergeBackupSettings(
    { customTheme: { bgImage, fontFile } }, {}, 'overwrite', defaultSettings
  ).customTheme, theme.DEFAULT_CUSTOM_THEME);
  eq('唯一库内匹配可恢复本地路径', bindBackupLocalTracks(decoded.userLists, [local], options.hashFn).favorites[0].id, localPath);
  eq('多个元数据匹配时保留可移植 ID', bindBackupLocalTracks(decoded.userLists, [local, { ...local, path: '/other.flac' }], options.hashFn).favorites[0].id, portable.id);
  throws('拒绝未知备份版本', () => decodeBackup(JSON.stringify({ ...backup, version: 2 }), options), /版本不受支持/);
  throws('拒绝不完整的歌单数据', () => decodeBackup(JSON.stringify({ ...backup, userLists: { version: 2 } }), options), /结构不完整/);
  throws('拒绝类型非法的设置', () => decodeBackup(JSON.stringify({ ...backup, settings: { muted: 'yes' } }), options), /设置值无效/);
  const current = normalizeUserLists({ favorites: [track], playlists: [{ id: 'p', name: '混合', tracks: [track] }],
    sourceFallbacks: { [track.id]: { targetId: bil.id, updatedAt: 1 } } });
  const incoming = normalizeUserLists({ favorites: [{ ...track, title: '更新', addedAt: 43 }, bil],
    playlists: [{ id: 'another', name: '混合', tracks: [track, bil] }],
    sourceFallbacks: { [track.id]: { targetId: 'qq:abcdefgh', updatedAt: 2 } } });
  const merged = mergeUserLists(current, incoming, () => 500);
  eq('按时间合并收藏和换源映射', [merged.favorites[0].title, merged.sourceFallbacks[track.id].targetId], ['更新', 'qq:abcdefgh']);
  eq('同名歌单按原顺序追加跨源曲目并更新时间', merged.playlists.map(row => [row.id, row.updatedAt, row.tracks.map(t => t.id)]), [['p', 500, [track.id, bil.id]]]);
  eq('合并设置保留现有偏移并按旧版播放模式还原', mergeBackupSettings(
    { playMode: 'seq', lyricOffsets: { 'ne:1': 1 } }, { repeat: 'one', lyricOffsets: { 'ne:2': 2 } }, 'merge', defaultSettings
  ), { playMode: 'one', shuffle: false, repeat: 'one', lyricOffsets: { 'ne:1': 1, 'ne:2': 2 } });
  const overwritten = mergeBackupSettings({ theme: 'dark', sinkId: 'device01' }, { shuffle: true }, 'overwrite', defaultSettings);
  eq('覆盖模式重置备份设置项并保留设备设置', [overwritten.theme, overwritten.playMode, overwritten.sinkId], ['auto', 'shuffle', 'device01']);
});

group('哔哩哔哩歌词设置备份', () => {
  const { createBackup, decodeBackup, mergeBackupSettings, normalizeBilLyricBindings, bilLyricBindingFor } = playlist;
  const defaultSettings = { bilAutoLyric: true, bilLyricBindings: {} };
  const options = { defaultSettings, normalizeDlyrStyle, normalizeKeyMap };
  const base = 'bil:BV1234567890';
  const first = base + ':0';
  const second = base + ':12';
  const bound = { key: 'ne:123', saveTr: false, title: '晴天', artist: '周杰伦', sourceLabel: '网易云', updatedAt: 5 };
  const disabled = { disabled: true, updatedAt: 10 };
  const bindings = {
    [first]: { ...bound, text: '[00:01]缓存不写入备份' }, [second]: disabled,
    [base + ':99']: { key: 'qq:short', updatedAt: 90 }, 'bil:invalid': bound, 'C:\\音乐.flac': disabled
  };
  const expected = { [first]: bound, [second]: disabled };
  const backup = createBackup({ appVersion: '1.5.0', exportedAt: 1000, settings: { bilAutoLyric: false, bilLyricBindings: bindings } }, options);
  eq('导出开关、绑定与关闭标记并过滤非法字段', backup.settings, { bilAutoLyric: false, bilLyricBindings: expected });
  const imported = decodeBackup(JSON.stringify(backup), options);
  eq('导入保留歌词设置', imported.settings, backup.settings);
  eq('已知 cid 优先使用自身绑定并兼容旧零值键', [bilLyricBindingFor(expected, second), bilLyricBindingFor(expected, base + ':24')],
    [disabled, bound]);
  const current = { bilAutoLyric: true, bilLyricBindings: { [first]: { ...bound, key: 'qq:abcdefgh', updatedAt: 7 },
    [second]: { ...bound, updatedAt: 8 }, [base + ':15']: bound } };
  eq('合并按时间取更新的绑定与关闭标记', mergeBackupSettings(current, imported.settings, 'merge', defaultSettings), {
    bilAutoLyric: false, bilLyricBindings: { [first]: current.bilLyricBindings[first], [second]: disabled, [base + ':15']: bound }
  });
  const overwritten = mergeBackupSettings(current, {}, 'overwrite', defaultSettings);
  eq('覆盖旧备份恢复自动配词默认值并清空绑定', [overwritten.bilAutoLyric, overwritten.bilLyricBindings], [true, {}]);
  const many = Object.fromEntries(Array.from({ length: 502 }, (_, i) => [base + ':' + i, { ...disabled, updatedAt: i }]));
  const trimmed = normalizeBilLyricBindings(many);
  eq('上限保留最近 500 条', [Object.keys(trimmed).length, trimmed[first], trimmed[base + ':1'], trimmed[base + ':501']],
    [500, undefined, undefined, { disabled: true, updatedAt: 501 }]);
});

group('跨端玻璃材质、Hi-Res 与全来源配词记忆互通', () => {
  const { createBackup, decodeBackup, mergeBackupSettings, bindBackupLyricBindings, lyricBindingFor } = playlist;
  const hashFn = text => createHash('sha256').update(text).digest('hex');
  const defaultSettings = { glassStyle: 'frosted', quality: 'exhigh', lyricBindings: {}, bilAutoLyric: true, bilLyricBindings: {} };
  const options = { defaultSettings, normalizeDlyrStyle, normalizeKeyMap, hashFn };
  const localPath = 'C:\\音乐\\落日回声.flac';
  const localTrack = { path: localPath, title: '落日回声', artist: 'Nckik', album: 'Afterglow', duration: 218 };
  const bound = { key: 'ne:12345', saveTr: true, title: '落日回声', artist: 'Nckik', sourceLabel: '网易云', updatedAt: 20 };
  const disabled = { disabled: true, updatedAt: 30 };

  // 主题文件支持携带液态玻璃材质并在默认毛玻璃时保持向后兼容
  const liquidJson = theme.encodeThemeFile({ preset: 'oled' }, appVersion, 'liquid');
  eq('导出液态玻璃主题携带 glassStyle', JSON.parse(liquidJson).glassStyle, 'liquid');
  eq('解包主题文件同时读取材质', theme.decodeThemePackage(liquidJson).glassStyle, 'liquid');
  eq('默认毛玻璃导出不冗余写出 glassStyle', Object.hasOwn(JSON.parse(theme.encodeThemeFile({ preset: 'oled' }, appVersion, 'frosted')), 'glassStyle'), false);
  throws('拒绝非法主题材质', () => theme.decodeThemePackage('{"schema":"nckik-theme","version":1,"theme":{},"glassStyle":"crystal"}'), /glassStyle/);

  // 备份支持 glassStyle、quality=hires 与全来源 lyricBindings（含本地路径指纹脱敏与回绑）
  const backup = createBackup({
    appVersion, exportedAt: 2000,
    settings: {
      glassStyle: 'liquid', quality: 'hires',
      lyricBindings: { [localPath]: bound, 'ne:998': disabled, 'qq:00112233': bound, 'C:\\未入库.flac': bound }
    },
    library: [localTrack], userLists: {}
  }, options);
  eq('备份保留液态玻璃与 Hi-Res 音质', [backup.settings.glassStyle, backup.settings.quality], ['liquid', 'hires']);
  eq('本地配词路径脱敏为可移植指纹并丢弃未入库路径', JSON.stringify(backup).includes('落日回声.flac'), false);
  const decoded = decodeBackup(JSON.stringify(backup), options);
  eq('备份往返保留三项跨端配词绑定', Object.keys(decoded.settings.lyricBindings).length, 3);
  const rebound = bindBackupLyricBindings(decoded.settings.lyricBindings, [{ ...localTrack, path: 'content://media/external/audio/media/9' }], hashFn);
  eq('目标端按元数据指纹回绑本地配词', lyricBindingFor(rebound, 'content://media/external/audio/media/9')?.key, 'ne:12345');
  eq('在线曲目保留清除状态', lyricBindingFor(rebound, 'ne:998')?.disabled, true);
  const merged = mergeBackupSettings(
    { lyricBindings: { 'ne:998': { ...bound, updatedAt: 10 }, 'qq:00112233': { ...bound, key: 'qq:87654321', updatedAt: 50 } } },
    { lyricBindings: decoded.settings.lyricBindings }, 'merge', defaultSettings
  );
  eq('合并全来源配词按时间戳择新', [merged.lyricBindings['ne:998'].disabled, merged.lyricBindings['qq:00112233'].key], [true, 'qq:87654321']);
});

group('播放队列', () => {
  const {
    isTrialPlayback, trialInfo, rankFallbackCandidates, buildShufflePool, pickShuffleId,
    findShuffleHistoryPosition, computeNextIndex, computePrevIndex, migratePlayMode
  } = queue;
  const full = { duration: 180 };
  const trial = (duration, durationMs) => isTrialPlayback({ duration }, { ok: true, durationMs });
  eq('失败响应优先于显式试听标记', isTrialPlayback(full, { ok: false, freeTrial: true }), false);
  eq('显式试听标记支持无时长输入', isTrialPlayback(null, { ok: true, freeTrial: true }), true);
  eq('普通歌曲、45 秒内试听及数字字符串', [trial(180, 180_000), trial(180, 30_000), trial('180', '45000')], [false, true, true]);
  eq('试听时长及最短原曲阈值', [trial(180, 45_001), trial(59.999, 30_000), trial(60, 30_000), trial(180, 0)], [false, false, true, false]);
  eq('试听严格小于原时长的 55%', [trial(80, 44_000), trial(80, 43_999)], [false, true]);
  eq('统一来源的试听标志与毫秒值', [trialInfo({ freeTrial: 1, durationMs: '1234' }), trialInfo({ freeTrial: true, durationMs: -1 })],
    [{ freeTrial: false, durationMs: 1234 }, { freeTrial: true, durationMs: 0 }]);

  const orig = { id: 'qq:abcdefgh', title: 'Ａ song', artist: '歌手甲 / 歌手乙', duration: 180 };
  const exact = { title: 'A Song【完整版】', artist: ' 歌手乙 ', duration: 183 };
  const candidates = [null, { path: orig.id, ...exact }, { id: 'not-a-track', ...exact },
    { path: 'ne:1', ...exact, fee: 4 }, { path: 'ne:2', ...exact, duration: 190 },
    { targetId: 'bil:BV1234567890:7', ...exact, duration: 300 }, { targetId: 'bil:BV1234567890:7', ...exact, album: '现场' },
    { id: 'ne:3', ...exact, title: 'A Song Live' }, { id: 'ne:4', ...exact, artist: '不同歌手', duration: 100 },
    { id: 'kg:' + 'a'.repeat(32), ...exact, duration: 191, vip: true }
  ];
  const rank = rows => rankFallbackCandidates(playlist.normalizeFallbackCandidates(rows), orig);
  const ranked = rank(candidates);
  eq('排除原曲 ID、无效项并择优去重', ranked.map(row => row.targetId), [
    'bil:BV1234567890:7', 'ne:2', 'ne:1', 'kg:' + 'a'.repeat(32), 'ne:3', 'ne:4'
  ]);
  eq('标题、艺人、时长和付费匹配分数', ranked.map(row => row.score), [80, 72, 62, 62, 34, -3]);
  eq('保留付费、VIP 标记和最优候选元数据', [ranked[0].album, ranked[2].vip, ranked[3].vip], ['现场', true, true]);
  const top = rank(Array.from({ length: 12 }, (_, i) => ({ id: 'ne:' + (i + 10), ...exact })));
  eq('Top 8 且同分保持原顺序', [top.length, top[0].targetId, top.at(-1).targetId], [8, 'ne:10', 'ne:17']);
  const excluded = playlist.excludedFallbackSources({ ...orig, source: 'local', excludeSources: ['kugou', 'ne'] });
  eq('搜索排除原 ID 的来源、显式来源和指定来源', [...excluded], ['kugou', 'ne', 'local', 'qqapp']);
  eq('搜索排除来源后可用提供方', [['ne', 'netease'], ['bil', 'bilibili'], ['qq', 'qqapp'], ['kg', 'kugou']]
    .filter(([prefix, source]) => !excluded.has(prefix) && !excluded.has(source)).map(([, source]) => source), ['bilibili']);

  const pool = buildShufflePool(['a', 'b', 'c', 'd', 'e', 'e'], new Set(['a']), 'b');
  eq('洗牌池排除已播及当前曲并去重', [...pool], ['c', 'd', 'e']);
  eq('优先抽取可播并在失败阈值之下的曲目', pickShuffleId(pool, new Map([['c', 2], ['e', 1]]), id => id !== 'd', () => 0), 'e');
  eq('无可播候选时保留随机兜底', pickShuffleId(pool, new Map(), () => false, () => 0.99), 'e');
  eq('随机纯计算不消费原候选池', [...pool], ['c', 'd', 'e']);
  eq('空池返回空、单首当前曲也不重抽', pickShuffleId(buildShufflePool(['x'], new Set(), 'x'), new Map(), () => true), undefined);
  eq('上一首跳过无效历史记录', findShuffleHistoryPosition([0, 2, -1, 9], 4), 1);
  eq('无有效历史返回 -1', findShuffleHistoryPosition([4, -1], 4), -1);
  eq('顺序模式到两端停止', [computeNextIndex(3, 2, 'seq'), computePrevIndex(3, 0, 'order')], [-1, -1]);
  eq('开始播放前下一首取队首，上一首取队尾', [computeNextIndex(3, -1, 'order'), computePrevIndex(3, -1, 'seq')], [0, 2]);
  eq('单曲循环的手动切歌与自动续播', [computeNextIndex(3, 1, 'one'), computePrevIndex(3, 1, 'single'), computeNextIndex(3, 1, 'one', { automatic: true })], [2, 0, 1]);
  eq('列表循环模式跨端回绕', [computeNextIndex(3, 2, 'loop'), computePrevIndex(3, 0, 'loop')], [0, 2]);
  eq('随机模式按抽取或历史结果推进', [computeNextIndex(3, 1, 'shuffle', { shuffleIndex: 2 }), computePrevIndex(3, 1, 'shuffle'), computePrevIndex(3, 1, 'shuffle', { shuffleIndex: 0 })], [2, -1, 0]);
  eq('所有模式的空队列返回 -1', ['order', 'loop', 'single', 'shuffle'].map(mode => computeNextIndex(0, -1, mode, { shuffleIndex: 1 })), [-1, -1, -1, -1]);
  eq('旧版设置迁移保持桌面三态语义', [{ repeat: 'all' }, { repeat: 'one' }, { shuffle: true, repeat: 'one' }, { playMode: 'seq', shuffle: true }].map(migratePlayMode),
    ['seq', 'one', 'shuffle', 'seq']);
});

group('PEQ 数字频响', () => {
  for (const rate of [44100, 48000, 96000]) {
    check(rate + ' Hz 频响与复数传递函数一致', () => {
      for (const type of ['PK', 'LSQ', 'HSQ']) {
        const band = { type, freq: 1000, gain: 6, q: 1.2 };
        const coeffs = peq.computeBiquadCoeffs(band, rate);
        const { b0, b1, b2, a1, a2 } = coeffs;
        for (const freq of [0, ...peq.DEFAULT_RESPONSE_FREQS, 1000, rate / 2]) {
          const w = 2 * Math.PI * freq / rate;
          const magnitude = (x, y, z) => Math.hypot(x + y * Math.cos(w) + z * Math.cos(2 * w),
            y * Math.sin(w) + z * Math.sin(2 * w));
          const expected = 20 * Math.log10(magnitude(b0, b1, b2) / magnitude(1, a1, a2));
          assert.ok(Math.abs(peq.biquadMagnitudeDb(coeffs, freq, rate) - expected) <= 1e-4);
        }
        const center = type === 'PK' ? 1000 : type === 'LSQ' ? 0 : rate / 2;
        assert.ok(Math.abs(peq.biquadMagnitudeDb(coeffs, center, rate) - band.gain) <= 1e-4);
      }
    });
  }
});

const modules = [
  ['offline-album-diff', 'offlineAlbumDiff', require('../core/offline-album-diff.js')],
  ['search-catalog', 'searchCatalog', require('../core/search-catalog.js')],
  ['radio', 'radio', require('../core/radio.js')],
  ['library-index', 'libraryIndex', libraryIndex],
  ['favorite-albums', 'favoriteAlbums', require('../core/favorite-albums.js')],
  ['loudness', 'loudness', require('../core/loudness.js')],
  ['playback-fade', 'playbackFade', require('../core/playback-fade.js')],
  ['device-profiles', 'deviceProfiles', require('../core/device-profiles.js')],
  ['stats', 'stats', stats],
  ['lyrics', 'lyrics', lyrics], ['replaygain', 'replaygain', replaygain], ['peq', 'peq', peq],
  ['queue', 'queue', queue], ['solar', 'solar', solar], ['palette', 'palette', palette],
  ['theme', 'theme', theme], ['cue', 'cue', cue], ['playlist-codec', 'playlistCodec', playlist]
];
const browser = createContext({ URL });
group('核心模块边界', () => {
  const coreDir = new URL('../core/', import.meta.url);
  eq('覆盖全部核心 JS 文件', readdirSync(coreDir).filter(file => file.endsWith('.js')).sort(),
    modules.map(([file]) => file + '.js').sort());
  for (const [file, key, api] of modules) {
    const script = readFileSync(new URL('../core/' + file + '.js', import.meta.url), 'utf8');
    if (key === 'libraryIndex') {
      check('曲库索引不引用外部模块或宿主 API', () => {
        assert.doesNotMatch(script, /\brequire\s*\(|\b(?:process|Buffer|window|document|navigator)\b/);
        assert.deepEqual(api.INDEX_LETTERS, [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ#']);
        assert.deepEqual(api.VIEW_MODES, ['songs', 'albums', 'artists', 'folders', 'hires']);
      });
    }
    if (key === 'stats') {
      check('听歌统计核心不引用外部模块或宿主 API', () => {
        assert.doesNotMatch(script, /\brequire\s*\(|\b(?:process|Buffer|window|document|navigator)\b/);
        assert.deepEqual(api.RANGES, ['7d', 'month', 'year', 'all']);
        assert.equal(api.STATS_VERSION, 1);
      });
    }
    eq(key + ' 的 CommonJS 对象同步挂到全局', globalThis.NckikCore[key] === api, true);
    check(key + ' 可在无 Node 或 DOM 的脚本环境加载', () => {
      runInContext(script, browser, { filename: file + '.js' });
      assert.deepEqual(Object.keys(browser.NckikCore[key]), Object.keys(api));
    });
    check(key + ' 的 CommonJS 边界只允许声明的同目录核心模块', () => {
      const declared = { favoriteAlbums: [['./library-index', 'libraryIndex']], theme: [['./palette.js', 'palette']],
        playlistCodec: [['./theme.js', 'theme'], ['./cue.js', 'cue'], ['./peq.js', 'peq'], ['./stats.js', 'stats'], ['./device-profiles.js', 'deviceProfiles']] }[key] || [];
      const dependencies = [];
      const commonJS = createContext({ URL, module: { exports: {} }, require(specifier) {
        dependencies.push(specifier);
        const dependency = declared.find(([file]) => file === specifier);
        assert.ok(dependency);
        return browser.NckikCore[dependency[1]];
      } });
      runInContext(script, commonJS, { filename: file + '.js' });
      assert.deepEqual(dependencies, declared.map(([file]) => file));
      assert.equal(commonJS.module.exports, commonJS.NckikCore[key]);
      assert.deepEqual(Object.keys(commonJS.module.exports), Object.keys(api));
    });
  }
});

function audioVector(core, operation, args) {
  if (operation === 'analyze') {
    const [{ rate, channels, hz, amplitudes, phase, target }] = args;
    const analyzer = new core.loudness.LoudnessAnalyzer(rate, channels);
    const hop = Math.round(rate / 10);
    for (let i = 0; i < hop * amplitudes.length; i += 997) {
      const frames = Math.min(997, hop * amplitudes.length - i);
      const samples = Float64Array.from({ length: frames * channels }, (_, j) => {
        const n = i + Math.floor(j / channels);
        return amplitudes[Math.floor(n / hop)] * Math.sin(2 * Math.PI * hz * n / rate + phase);
      });
      analyzer.processInterleaved(samples, frames);
    }
    return analyzer.finish(target);
  }
  if (operation === 'backup') {
    const options = { defaultSettings: {} };
    const backup = core.playlistCodec.createBackup({ appVersion: 'test', exportedAt: 1, settings: args[0] }, options);
    return core.playlistCodec.decodeBackup(JSON.stringify(backup), options).settings;
  }
  for (const api of [core.loudness, core.playbackFade, core.deviceProfiles]) {
    if (Object.hasOwn(api, operation)) return api[operation](...args);
  }
  throw Error('未知音频向量操作 ' + operation);
}

// 向量只使用 JSON 数据。日期用 ISO 时间戳，数值误差按向量的绝对容差判断。
function assertGolden(actual, expected, tolerance, path = '结果') {
  if (tolerance && typeof expected === 'number') {
    assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance,
      path + ' 预期 ' + expected + '，实际 ' + actual);
  } else if (tolerance && expected !== null && typeof expected === 'object') {
    assert.ok(actual !== null && typeof actual === 'object', path);
    assert.equal(Array.isArray(actual), Array.isArray(expected), path);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path);
    for (const key of Object.keys(expected)) assertGolden(actual[key], expected[key], tolerance, path + '.' + key);
  } else {
    assert.deepEqual(actual, expected, path);
  }
}

for (const [file, key, api] of modules.filter(([file]) => !['playlist-codec', 'playback-fade', 'device-profiles', 'favorite-albums', 'offline-album-diff'].includes(file))) {
  group(file + ' 黄金向量', () => {
    const fixture = JSON.parse(readFileSync(new URL('../core/fixtures/' + (key === 'searchCatalog' ? 'search-296' : file) + '.json', import.meta.url), 'utf8'));
    eq('向量格式版本', fixture.version, 1);
    for (const vector of fixture.cases) {
      const { name, operation, args, expected, tolerance, error } = vector;
      for (const [runtime, implementation] of [['CommonJS', api], ['浏览器 VM', browser.NckikCore[key]]]) {
        check(runtime + ' · ' + name, () => {
          if (key === 'loudness') {
            const core = runtime === 'CommonJS' ? globalThis.NckikCore : browser.NckikCore;
            const actual = audioVector(core, operation, structuredClone(args));
            assertGolden(structuredClone(actual), expected, tolerance);
            return;
          }
          if (key === 'searchCatalog' && operation === 'requests') {
            const s = implementation.session(), [sources, errors] = args;
            s.reset('春', sources);
            sources.forEach((source, i) => s.finish(s.begin(source), [], false, errors[i]));
            const retry = s.begin(sources[2], 'songs', 'retry');
            const result = [!!retry, !!s.begin(sources[0]), !!s.page(sources[1]).error, !!s.begin('bilibili')];
            s.reset();
            assert.deepEqual([...result, s.finish(retry)], expected);
            return;
          }
          assert.ok(Object.hasOwn(implementation, operation) && typeof implementation[operation] === 'function');
          const input = structuredClone(args);
          if (key === 'radio') {
            const values = input[4];
            input[4] = () => values.shift();
          }
          if (key === 'solar' && operation !== 'formatSunHour') input[2] = new Date(input[2]);
          const run = () => implementation[operation](...input);
          if (error) assert.throws(run, err => err.message.includes(error));
          else {
            const actual = run();
            assertGolden(operation === 'encodeThemeFile' ? JSON.parse(actual) : structuredClone(actual),
              expected, tolerance);
            if (operation === 'exportAutoEqText') {
              assert.deepEqual(structuredClone(implementation.parseAutoEqText(actual).preset), args[0]);
            }
          }
        });
      }
      if (key === 'palette' && operation === 'inkFor') {
        check(name + ' · 双边对比度', () => {
          const mode = args[1] ? 'dark' : 'light';
          const ink = palette.inkFor(...args);
          assert.ok(palette.contrast(ink, palette.FG[mode]) >= palette.INK_MIN_FG);
          assert.ok(palette.contrast(ink, palette.BG[mode]) >= palette.INK_MIN_BG);
        });
      }
    }
  });
}

group('音频边界', () => {
  for (const core of [globalThis.NckikCore, browser.NckikCore]) {
    check('低频声道只参与峰值', () => {
      const a = new core.loudness.LoudnessAnalyzer(48000, 6);
      a.processInterleaved([0, 0, 0, 1, 0, 0], 1);
      assert.equal(a.finish().integratedLufs, null);
      assert.equal(a.finish().samplePeak, 1);
    });
    check('合并备份保留最近 48 台设备', () => {
      const devices = Object.fromEntries(Array.from({ length: 50 }, (_, i) => ['设备' + i, { updatedAt: i }]));
      const merged = core.playlistCodec.mergeBackupSettings({ deviceProfiles: devices },
        { deviceProfiles: { 设备49: { updatedAt: 1 } } }, 'merge');
      assert.equal(Object.keys(merged.deviceProfiles).length, 48);
      assert.equal(merged.deviceProfiles.设备49.updatedAt, 49);
      assert.equal(merged.deviceProfiles.设备1, undefined);
    });
  }
});

group('日夜计算', () => {
  const date = new Date('2026-03-20T04:00:00Z');
  eq('省略偏移时采用 Date 的时区', solar.sunTimes(31.2304, 121.4737, date),
    solar.sunTimes(31.2304, 121.4737, date, date.getTimezoneOffset()));
  eq('无效时间返回缺省事件', solar.sunTimes(31.2304, 121.4737, new Date(NaN)), { rise: null, set: null });
});

group('主题与对比度', () => {
  eq('主题预设齐全', Object.keys(theme.THEME_PRESETS), ['default', 'oled', 'warm-paper', 'mist']);
  const allEffects = { ambient: true, bars: true, ring: true };
  const portable = { fontFamily: 'Noto Sans SC', radius: 9, cover3d: true,
    rhythm: { effects: allEffects, barsMode: 'backdrop', barScale: 1.75, barOpacity: .65 } };
  eq('导出导入保留可移植设置', theme.decodeThemeFile(theme.encodeThemeFile({
    ...portable, bgImage: 'C:\\图片\\封面.png', fontFile: 'C:\\字体\\本机.ttf'
  }, '1.6.1')), theme.normalizeCustomTheme(portable));
  const decodeRhythm = rhythm => theme.decodeThemeFile(JSON.stringify({
    schema: 'nckik-theme', version: 1, appVersion: '1.6.0', theme: { rhythm }
  })).rhythm;
  for (const style of ['off', 'ambient', 'bars', 'ring']) {
    const oldRhythm = { enabled: true, style };
    const expected = { ...theme.DEFAULT_CUSTOM_THEME.rhythm, enabled: true,
      effects: { ambient: style === 'ambient', bars: style === 'bars', ring: style === 'ring' } };
    eq('本机配置迁移旧律动样式 ' + style, theme.normalizeCustomTheme({ rhythm: oldRhythm }).rhythm, expected);
    eq('主题文件迁移旧律动样式 ' + style, decodeRhythm(oldRhythm), expected);
  }
  const noEffects = { ambient: false, bars: false, ring: false };
  eq('显式全关优先于合法旧样式', decodeRhythm({ enabled: true, style: 'ambient', effects: noEffects }), {
    ...theme.DEFAULT_CUSTOM_THEME.rhythm, enabled: true, effects: noEffects
  });
  eq('新旧字段并存时输出三项新开关，剔除旧样式', decodeRhythm({ style: 'off', effects: allEffects }), {
    ...theme.DEFAULT_CUSTOM_THEME.rhythm, effects: allEffects
  });
  for (const fields of [
    { barsMode: 'compact', barScale: .5, barOpacity: .1, intensity: 0, smoothing: 0 },
    { barsMode: 'backdrop', barScale: 2, barOpacity: 1, intensity: 1.5, smoothing: 1 }
  ]) {
    eq('严格校验接受律动边界 ' + fields.barsMode, decodeRhythm(fields), { ...theme.DEFAULT_CUSTOM_THEME.rhythm, ...fields });
  }
  for (const [fields, error] of [
    [{ effects: null }, /effects/], [{ effects: [] }, /effects/], [{ effects: { ambient: true } }, /effects/],
    [{ effects: { ...allEffects, extra: true } }, /未知字段/], [{ effects: { ...allEffects, ring: 'true' } }, /ring/],
    [{ style: 'invalid', effects: allEffects }, /style/], [{ barsMode: 'cover' }, /barsMode/],
    [{ barOpacity: .099 }, /barOpacity/], [{ barOpacity: 1.001 }, /barOpacity/], [{ barOpacity: '0.5' }, /barOpacity/],
    [{ intensity: -1 }, /intensity/], [{ smoothing: 1.01 }, /smoothing/]
  ]) {
    check('严格拒绝非法律动字段 ' + JSON.stringify(fields), () => assert.throws(() => decodeRhythm(fields), error));
  }
  eq('有效本地路径可在配置内保留', theme.normalizeCustomTheme({ bgImage: 'C:\\图片\\封面.png' }).bgImage, 'C:\\图片\\封面.png');
  eq('有效字体路径可在配置内保留', theme.normalizeCustomTheme({ fontFile: 'C:\\字体\\本机.ttf' }).fontFile, 'C:\\字体\\本机.ttf');
  for (const fontFile of ['本机.ttf', 'C:字体.ttf', 'https://example.invalid/字体.ttf', '/字体/坏\n路径.ttf', 'url(本机.ttf)', 42]) {
    eq('拒绝非本机路径及含控制字符的字体路径 ' + JSON.stringify(fontFile), theme.normalizeCustomTheme({ fontFile }).fontFile, '');
  }
  eq('严格主题文件接受显式空字体路径', theme.decodeThemeFile('{"schema":"nckik-theme","version":1,"theme":{"fontFile":""}}').fontFile, '');
  eq('不允许的字体回退到系统默认', theme.normalizeCustomTheme({ fontFamily: '未知字体' }).fontFamily, '');
  for (const mode of ['light', 'dark']) {
    check(mode + ' · 全部预设、相反面板色及 256 级自定义灰阶满足对比度阈值', () => {
      const samples = Object.keys(theme.THEME_PRESETS).map(preset => ({ preset }));
      for (let grey = 0; grey < 256; grey++) {
        samples.push({
          preset: 'custom', customBase: palette.rgb2hex(grey, grey, grey),
          customPanel: grey < 128 ? '#ffffff' : '#000000'
        });
      }
      for (const sample of samples) {
        const tokens = theme.resolveThemeTokens(sample, { resolvedMode: mode, coverAccent: '#ff3b30' });
        const { fg, base, panel, acInk } = tokens;
        assert.ok(palette.contrast(fg, base) >= 4.5 && palette.contrast(fg, panel) >= 4.5, JSON.stringify(tokens));
        assert.ok(palette.contrast(acInk, fg) >= palette.INK_MIN_FG
          && palette.contrast(acInk, base) >= palette.INK_MIN_BG, JSON.stringify(tokens));
      }
    });
  }
});

group('听歌统计与备份往返', () => {
  const hashFn = value => createHash('sha256').update(value).digest('hex');
  const options = { defaultSettings: { theme: 'auto' }, normalizeDlyrStyle, normalizeKeyMap, hashFn };
  const sample = stats.normalizeStatsStore({
    version: 1, updatedAt: 1_734_700_000_000,
    events: [{
      id: 'w1', trackKey: 'ne:186016', title: '晴天', artist: '周杰伦', album: '叶惠美',
      source: 'netease', playedAt: 1_734_700_000_000, listenedSec: 269, durationSec: 269,
      hiRes: false, lossless: true, codec: 'FLAC', device: 'windows'
    }]
  });
  const backup = playlist.createBackup({
    appVersion: '2.4.0', exportedAt: 2000, settings: {}, userLists: null, library: [], listeningStats: sample
  }, options);
  const decoded = playlist.decodeBackup(JSON.stringify(backup), options);
  eq('含统计的备份保留事件并记录摘要', playlist.backupSummary(decoded).statsEvents, 1);
  eq('重复合并幂等', stats.mergeStats(sample, decoded.listeningStats), sample);
  const legacy = playlist.createBackup({
    appVersion: '2.3.0', exportedAt: 2000, settings: {}, userLists: null, library: []
  }, options);
  eq('无统计备份不写 listeningStats', Object.hasOwn(legacy, 'listeningStats'), false);
  eq('无统计备份摘要不含 statsEvents', Object.hasOwn(playlist.backupSummary(playlist.decodeBackup(JSON.stringify(legacy), options)), 'statsEvents'), false);
  throws('拒绝非法的 listeningStats 结构', () => playlist.decodeBackup(JSON.stringify({ ...legacy, listeningStats: { version: 99, events: [] } }), options), /结构不完整/);
});

console.log('\n结果 · ' + passed + ' 通过 / ' + failed + ' 失败');
if (failed) process.exitCode = 1;
