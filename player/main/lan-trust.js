'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const { isLanAddress } = require('./lan-transfer');

const digest = data => crypto.createHash('sha256').update(data).digest('hex');

// 系统密钥库保护服务私钥，手机凭据只存摘要。文件损坏时保留原件，不自动重置身份。
async function openTrust(directory, storage) {
  if (!storage.isEncryptionAvailable()) throw Error('系统安全存储不可用，无法开启加密配对');
  const file = path.join(directory, 'lan-trust.bin');
  function save(value) {
    const temp = file + '.tmp';
    fs.writeFileSync(temp, storage.encryptString(JSON.stringify(value)), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  if (!fs.existsSync(file)) {
    const forge = require('node-forge');
    const keys = await new Promise((resolve, reject) => crypto.generateKeyPair('rsa', {
      modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    }, (err, pub, key) => err ? reject(err) : resolve({ pub, key })));
    const cert = forge.pki.createCertificate();
    cert.publicKey = forge.pki.publicKeyFromPem(keys.pub);
    cert.serialNumber = '01' + crypto.randomBytes(16).toString('hex');
    cert.validity.notBefore = new Date(Date.now() - 86400000);
    cert.validity.notAfter = new Date(Date.now() + 3650 * 86400000);
    const name = [{ name: 'commonName', value: 'Nckik LAN' }];
    cert.setSubject(name);
    cert.setIssuer(name);
    cert.setExtensions([{ name: 'basicConstraints', cA: false }, { name: 'extKeyUsage', serverAuth: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true }]);
    cert.sign(forge.pki.privateKeyFromPem(keys.key), forge.md.sha256.create());
    if (!fs.existsSync(file)) save({ key: keys.key, cert: forge.pki.certificateToPem(cert), devices: [] });
  }
  const data = JSON.parse(storage.decryptString(fs.readFileSync(file)));
  const pin = digest(new crypto.X509Certificate(data.cert).raw);
  function replace(devices) {
    save({ ...data, devices });
    data.devices = devices;
  }
  return {
    pin, tls: { key: data.key, cert: data.cert, minVersion: 'TLSv1.2' },
    list: () => data.devices.map(({ id, name, savedAt, offline, collection }) => ({ id, name, savedAt, offline, collection: collection === true })),
    identify(token) {
      if (!token || token.length !== 43) return;
      const hash = digest(token);
      return data.devices.find(d => d.hash === hash);
    },
    issue(name, offline, collection) {
      if (data.devices.length >= 32) throw Error('已达设备上限');
      const token = crypto.randomBytes(32).toString('base64url');
      replace([...data.devices, { id: crypto.randomUUID(), name: name.slice(0, 48) || '安卓设备',
        hash: digest(token), collection: collection === true, offline: offline === true, savedAt: Date.now() }]);
      return token;
    },
    allow(id, enabled) {
      replace(data.devices.map(d => d.id === id ? { ...d, offline: enabled === true } : d));
    },
    allowCollection(id, enabled) {
      replace(data.devices.map(d => d.id === id ? { ...d, collection: enabled === true } : d));
    },
    revoke(id) { replace(data.devices.filter(d => d.id !== id)); }
  };
}

// 只响应固定的发现请求。地址仅是候选，手机仍须验证配对时保存的证书。
function advertise(host, port, pin) {
  const socket = dgram.createSocket('udp4');
  const reply = Buffer.from('NCKIK/1 ' + port + ' ' + pin);
  const close = () => { try { socket.close(); } catch {} };
  socket.on('error', close);
  socket.on('message', (msg, peer) => {
    if (msg.length !== 16 || msg.toString() !== 'NCKIK/DISCOVER/1' || !isLanAddress(peer.address)) return;
    const nic = Object.values(require('node:os').networkInterfaces()).flat().find(n => n.address === host);
    if (!nic) return;
    const network = ip => ip.split('.').map((octet, i) => octet & nic.netmask.split('.')[i]).join('.');
    if (network(peer.address) === network(host)) socket.send(reply, peer.port, peer.address);
  });
  socket.bind(39392, '0.0.0.0');
  return close;
}

module.exports = { openTrust, advertise };
