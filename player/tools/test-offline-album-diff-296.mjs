import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import core from '../core/offline-album-diff.js';

const read = name => readFileSync(new URL('../core/' + name, import.meta.url), 'utf8');
const data = JSON.parse(read('fixtures/offline-album-diff-296.json'));
const browser = {};
runInNewContext(read('offline-album-diff.js'), browser);
const ids = s => [...s].map(c => c === '!' ? c : 'lan:' + c.repeat(24));
const samples = (s, dict) => [...s].map(c => dict[c]);
assert.equal(globalThis.NckikCore.offlineAlbumDiff, core);
for (const api of [core, browser.NckikCore.offlineAlbumDiff]) {
  for (const c of data.cases) {
    const args = [samples(c.pc, data.pc), samples(c.phone, data.phone)];
    const diff = api.classifyOfflineAlbumDiff(...args);
    assert.deepEqual(structuredClone(diff), core.classifyOfflineAlbumDiff(...args), c.name);
    for (const key of ['missing', 'added', 'changed', 'phoneOnly', 'unchanged']) {
      assert.deepEqual(Array.from(diff[key], row => row.pcTrackId), ids(c[key]), c.name);
      if (['missing', 'added', 'changed'].includes(key)) {
        assert.equal(diff[key + 'Bytes'], samples(c[key], data.pc).reduce((sum, pc) => sum + pc.size, 0));
      }
    }
    const count = c.missing.length + c.added.length + c.changed.length;
    assert.equal(diff.totalDiffCount, count + c.phoneOnly.length);
    assert.equal(diff.hasTransferableChanges, count > 0);
    assert.equal(diff.hasChanges, diff.totalDiffCount > 0);
    assert.deepEqual([...diff.defaultSelectedIds], ids(c.missing));
    assert.deepEqual([...api.defaultSelection(diff)], ids(c.missing));
    const selectedIds = ids(c.selected);
    const subset = key => ids(c[key]).filter(id => selectedIds.includes(id));
    assert.deepEqual(structuredClone(api.summarizeSelection(diff, ids(c.select))), {
      selectedIds, missingIds: subset('missing'), addedIds: subset('added'), changedIds: subset('changed'),
      estimatedBytes: c.estimatedBytes, needsOverwriteConfirm: subset('changed').length > 0
    }, c.name);
  }
  for (const { input, expected } of data.checks) {
    assert.deepEqual(structuredClone(api.checkDiffPreconditions(input)), expected);
  }
}
console.log('离线专辑差异双环境验证通过，分类 ' + data.cases.length + ' 组，前置条件 ' + data.checks.length + ' 组');
