// 仅供安卓 JVM 互操作测试使用。在回环地址上创建一次性服务，不读取真实曲库或凭据。
const { createLanStreamServer } = require('../main/lan-stream');
const { openTrust } = require('../main/lan-trust');
const fs = require('node:fs');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nckik-interop-'));
const audio = path.join(dir, 'sample.wav');
fs.writeFileSync(audio, Buffer.alloc(8192, 42));
let collection = {
  favorites: [{ id: 'ne:15', title: '同步测试', artist: '本地' }],
  playlists: [{ id: 'desktop', name: '电脑歌单', tracks: [{ id: 'ne:15', title: '同步测试' }] }],
  offsets: { 'ne:15': 0.5 }, bindings: { 'ne:15': { key: 'ne:25', title: '测试配词', saveTr: true } },
  played: ['ne:999'], disliked: ['ne:888']
};
const collectionSession = require('../main/collection-session').createCollectionSession({
  directory: dir, read: async () => collection, write: async (_, value) => { collection = value; }
});
const server = createLanStreamServer({
  collectionSession,
  getPlayerState: () => ({ revision: 'v1', playing: true, track: { id: 'ne:15' } }),
  runRemoteCommand: cmd => cmd.revision === 'v1' && cmd.command === 'pauseHandoff',
  exportHandoff: () => ({
    revision: 'v1', offset: 0, total: 4, currentIndex: 2, positionSec: 2.5, playing: true,
    items: [{ private: true }, { id: audio }, { id: 'ne:15' }, { id: 'ne:15' }]
  }),
  applyHandoff: data => ({ applied: data.revision === 'v1', started: data.playing }),
  allowLoopback: true, appVersion: '2.9.4',
  getLibrary: async () => [{ path: audio, title: '本地', album: '测试', artist: '甲' }],
  getPlaylists: async () => [{ id: 'a', name: '离线测试', tracks: ['ne:1', audio] }],
  getTrackMedia: async () => ({ lrc: '[00:00]测试原文', tr: '[00:00]测试译文' }),
  openTrust: () => openTrust(dir, {
    isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString()
  })
});
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
process.stdin.resume();
process.stdin.on('end', () => server.stop());
setTimeout(() => process.exit(1), 30000).unref();
server.start({ host: '127.0.0.1', secure: true, allowOffline: true, sharePlaylists: true, allowCollection: true })
  .then(status => process.stdout.write(status.pairUrl + '\n'));
