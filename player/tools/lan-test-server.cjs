// 仅供安卓 JVM 互操作测试使用。在回环地址上创建一次性服务，不读取真实曲库或凭据。
const { createLanStreamServer } = require('../main/lan-stream');
const { openTrust } = require('../main/lan-trust');
const fs = require('node:fs');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nckik-interop-'));
const audio = path.join(dir, 'sample.wav');
fs.writeFileSync(audio, Buffer.alloc(8192, 42));
const server = createLanStreamServer({
  allowLoopback: true, appVersion: '2.9.2',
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
server.start({ host: '127.0.0.1', secure: true, allowOffline: true, sharePlaylists: true })
  .then(status => process.stdout.write(status.pairUrl + '\n'));
