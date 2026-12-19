import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';

const require = createRequire(import.meta.url);
for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain', 'peq']) require('../core/' + name);

class AudioNode {
  outputs = new Set();
  gain = { setTargetAtTime(value) { this.value = value; } };
  frequency = {};
  Q = {};
  connect(node) { this.outputs.add(node); }
  disconnect(node) {
    if (node) assert.ok(this.outputs.delete(node));
    else this.outputs.clear();
  }
}
class AudioContext {
  destination = new AudioNode();
  sampleRate = 48000;
  createMediaElementSource() { return new AudioNode(); }
  createAnalyser() { return new AudioNode(); }
  createGain() { return new AudioNode(); }
  createBiquadFilter() { return new AudioNode(); }
  async suspend() {}
  async resume() {}
}

const elements = new Map();
const document = {
  querySelectorAll() { return []; },
  querySelector(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, classList: { toggle() {}, contains: () => false },
      replaceChildren() {}, setAttribute() {}, select() {}
    });
    return elements.get(id);
  }
};
let native;
const api = { async exclPeq(cfg) { native = structuredClone(cfg); return { ok: true }; } };
const ctx = createContext({
  window: { api, NckikCore: globalThis.NckikCore, AudioContext },
  AudioContext, Audio: class { getAttribute() { return ''; } }, crypto, document, fadeRaf: 0,
  Option: class {}, ResizeObserver: class { observe() {} }, saveSettings() {}
});
const run = code => runInContext(code, ctx);
for (const name of ['state', 'theme-rhythm', 'settings-tools']) {
  run(readFileSync(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8'));
}

const click = id => document.querySelector('#' + id).onclick();
const rhythm = run('rhythm');
run('S.settings = { volume: 1, peq: peqCore.normalizePeqConfig() }; bindPeqSettings(); syncPeq()');
assert.equal(rhythm.context, null);
click('swPeq');
run("$('#selPeqPreset').onchange({ target: { value: 'harman_bass' } })");
const { source, analyser, context } = rhythm;
const [gain, shelf, peak] = rhythm.peqNodes;
assert.equal(gain.gain.value, 10 ** (-2.2 / 20));
assert.equal(shelf.type, 'lowshelf');
assert.equal(peak.type, 'peaking');
assert.ok(source.outputs.has(gain) && gain.outputs.has(shelf) && shelf.outputs.has(peak) && peak.outputs.has(context.destination));
run('setSharedAnalysis(true)');
click('btnPeqAb');
assert.deepEqual(source.outputs, new Set([context.destination, analyser]));
assert.ok([gain, shelf, peak].every(node => !node.outputs.size));
click('btnPeqAb');
run('setSharedAnalysis(false)');
assert.equal(source.outputs.size, 1);
click('btnPeqAdd');
run("$('#rngPeqPreamp').oninput({ target: { value: '5' } })");
assert.equal(run('peqView.analysis.hasClippingRisk'), true);
click('btnPeqAutoPreamp');
assert.equal(run('peqView.analysis.hasClippingRisk'), false);
assert.equal(run('S.settings.peq.presets.length'), 1);
click('btnPeqBindDev');
run("$('#selPeqPreset').onchange({ target: { value: 'vocal_clear' } })");
assert.equal(run('peqView.preset.id'), 'vocal_clear');
run("S.devices = [{deviceId:'default', label:'另一台设备'}]; syncPeq()");
assert.equal(run('peqView.preset.bands.length'), 3);
run('S.devices = []; syncPeq()');
assert.equal(run('peqView.preset.id'), 'vocal_clear');
click('btnPeqUnbindDev');
run('S.excl.active=true; S.excl.info={srcRate:48000,hwRate:48000,srcBits:16,hwBits:24}; syncPeq()');
assert.deepEqual(native, { enabled: false, preamp: 0, bands: [] });
assert.deepEqual(source.outputs, new Set([context.destination]));
run('S.settings.volume=0.5; applyPlaybackGain()');
assert.ok(native.enabled && native.bands.length === 3);
run('S.settings.volume=1; S.settings.muted=true; applyPlaybackGain()');
assert.ok(native.enabled);
run('S.settings.muted=false; S.excl.info.srcLossy=true; syncPeq()');
assert.ok(native.enabled);
run('S.excl.info.srcLossy=false; syncPeq()');
assert.equal(native.enabled, false);
run('S.excl.active=false; syncPeq()');
click('swPeq');
assert.deepEqual(source.outputs, new Set([context.destination]));
console.log('PEQ 懒加载、滤波链、旁路、设备记忆、自动前级和独占直通检查通过');
