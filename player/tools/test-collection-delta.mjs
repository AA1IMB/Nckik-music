import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import delta from '../main/collection-delta.js';
import session from '../main/collection-session.js';

const fixtures = JSON.parse(fs.readFileSync(new URL('../core/fixtures/collection-v2.json', import.meta.url)));
const empty = () => ({ favorites: [], playlists: [], offsets: {}, bindings: {}, played: [], disliked: [] });
const context = { paths: new Map(), lists: false, valid: () => true };
const song = { id: 'ne:1', title: '第一首' };
const key = 'f|ne:1';
for (const c of fixtures) test('双端同步样例 ' + c.key + ' · ' + c.kind, () => {
  const value = v => v == null ? {} : { [c.key]: delta.sanitize(c.key, v) };
  const { rows } = delta.preview({ base: value(c.base), phone: value(c.phone), pc: value(c.pc),
    scope: delta.scopes, deleted: new Set(c.deleted ? [c.key] : []) });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].kind, rows[0].pick], [c.kind, c.pick]);
});

function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-v2-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const obj = { data: empty(), fail: false, directory };
  obj.restart = () => {
    obj.server = session.createCollectionSession({ directory, read: async () => structuredClone(obj.data),
      write: async (old, next) => {
        assert.deepEqual(old, obj.data);
        if (obj.fail) throw Error('磁盘已满');
        obj.data = next;
      } });
  };
  obj.restart();
  obj.call = (op, extra = {}, id = 'one', ctx = context) => obj.server.exchange(id, { version: 2, op, ...extra }, ctx);
  obj.plan = (changes, revision = '', id = 'one', opts = {}) =>
    obj.call('preview', { scope: delta.scopes, revision, changes, blocked: [], deleted: [], ...opts }, id);
  obj.apply = async (plan, choices = {}, id = 'one') => {
    const { ticket } = plan;
    const receipt = await obj.call('commit', { ticket, choices }, id);
    assert.equal((await obj.call('ack', { ticket }, id)).revision, ticket);
    return receipt;
  };
  return obj;
}
test('共同进度在双方确认后推进，重启和重复同步不复制记录', async t => {
  const s = setup(t);
  const first = await s.plan({ [key]: song });
  assert.equal(first.first, true);
  await assert.rejects(s.call('commit', { ticket: first.ticket, choices: {}, auto: true }));
  const tx = await s.call('commit', { ticket: first.ticket, choices: {} });
  assert.equal(s.data.favorites.length, 1);
  s.restart();
  assert.equal((await s.call('hello')).revision, '');
  assert.deepEqual(await s.call('resume', { ticket: tx.ticket }), tx);
  for (let i = 0; i < 2; i++) assert.equal((await s.call('ack', { ticket: tx.ticket })).revision, tx.ticket);
  const second = await s.plan({}, tx.ticket);
  assert.deepEqual(second.rows, []);
  assert.deepEqual(second.common, {});
  await assert.rejects(s.server.legacy(() => assert.fail('旧合并不能带回记录')), /legacy/);
});
test('删除默认跳过，确认后拦截第三台设备回流，用户可重新收藏', async t => {
  const s = setup(t);
  const first = await s.apply(await s.plan({ [key]: song }));
  const removal = await s.plan({ [key]: null }, first.ticket);
  const skipped = await s.apply(removal);
  assert.equal(s.data.favorites.length, 1);
  const tx = await s.apply(await s.plan({ [key]: null }, skipped.ticket), { [key]: 'phone' });
  assert.equal(s.data.favorites.length, 0);
  assert.equal((await s.plan({ [key]: song }, '', 'two')).rows[0].kind, 'conflict');
  const readd = await s.plan({ [key]: song }, tx.ticket);
  await s.apply(readd, { [key]: 'phone' });
  assert.equal(s.data.favorites.length, 1);
});
test('新增只能选同步或跳过，拒绝反向删除和预览外的选择', async t => {
  const s = setup(t);
  const { ticket } = await s.plan({ [key]: song });
  for (const choices of [{ [key]: 'pc' }, { 'f|ne:404': 'phone' }, { [key]: null }, { [key]: 'copy' }]) {
    await assert.rejects(s.server.review('one', 'send', ticket, choices), /invalid/);
    await assert.rejects(s.call('commit', { ticket, choices }), /invalid/);
  }
  await s.apply({ ticket }, { [key]: 'phone' });
  assert.equal(s.data.favorites.length, 1);
});
test('确认重新收藏后新手机不会因过期删除记录再次冲突', async t => {
  const s = setup(t);
  const { ticket } = await s.apply(await s.plan({ [key]: song }));
  const drop = await s.apply(await s.plan({ [key]: null }, ticket), { [key]: 'phone' });
  await s.apply(await s.plan({ [key]: song }, drop.ticket), { [key]: 'phone' });
  assert.equal((await s.plan({}, '', 'two')).rows[0].kind, 'add');
});
test('同名不同标识分开保留，双方编辑同一张可保留副本，曲序及重复项不变', async t => {
  const s = setup(t);
  s.data.playlists = [{ id: 'a', name: '夜晚', tracks: [song] }];
  const list = { name: '夜晚', tracks: [song, song] };
  const plan = await s.plan({ 'p|a': list, 'p|b': list });
  await s.apply(plan, { 'p|a': 'copy' });
  assert.deepEqual(s.data.playlists.map(p => [p.name, p.tracks.length]), [['夜晚', 1], ['夜晚', 2], ['夜晚（副本）', 2]]);
});
test('预览后修改或撤权不能写入；恢复仅处理未再次修改的条目', async t => {
  const s = setup(t);
  const { ticket } = await s.plan({ [key]: song });
  s.data.offsets['ne:8'] = 1;
  await assert.rejects(s.call('commit', { ticket, choices: {} }), /stale/);
  await assert.rejects(s.call('commit', { ticket, choices: {} }, 'one', { ...context, valid: () => false }), /denied/);
  await s.apply(await s.plan({ [key]: song, 'o|ne:2': 0.5 }));
  s.data.offsets['ne:2'] = 0.9;
  const { rows, excluded } = await s.server.restore('one', new Map(), false);
  assert.equal(excluded, 1);
  assert.equal(rows.length, 1);
  await s.server.restore('one', new Map(), false, rows);
  assert.deepEqual(s.data.offsets, { 'ne:8': 1, 'ne:2': 0.9 });
  assert.equal(s.data.favorites.length, 0);
});
test('磁盘失败后重启续做，拒绝不在预览中的写入', async t => {
  const s = setup(t);
  s.fail = true;
  const { ticket } = await s.plan({ [key]: song });
  await assert.rejects(s.call('commit', { ticket, choices: {} }), /磁盘已满/);
  s.fail = false;
  s.restart();
  await s.call('resume', { ticket });
  assert.equal(s.data.favorites[0].id, song.id);
  await s.call('ack', { ticket });
  for (const name of ['p|../', 'o|C:/private', 'f|private', '__proto__']) {
    await assert.rejects(s.plan({ [name]: song }, ticket), /invalid/);
  }
});
test('私有来源、封面和路径不出端，缺少映射时整张歌单跳过', async t => {
  const s = setup(t);
  const local = { id: 'D:/私人/1.wav', title: '本地' };
  s.data.favorites = [{ ...song, coverUrl: 'https://private', token: 'secret' }, local];
  s.data.playlists = [{ id: 'x', name: '本地', tracks: [local, song] }];
  const plan = await s.plan({ 'p|x': { name: '同名', tracks: [] } });
  assert.equal(plan.excluded, 1);
  assert.doesNotMatch(JSON.stringify(plan), /私人|private|secret|D:\//);
  const paths = new Map([[local.id, 'lan:' + 'a'.repeat(24)]]);
  const { values } = delta.project(s.data, paths, true);
  assert.equal(values['p|x'].tracks[0].id, paths.get(local.id));
  assert.doesNotMatch(JSON.stringify(values), /私人|private|secret|D:\//);
});

test('手机上未映射的列表不会让同批红心确认失效', async t => {
  const s = setup(t);
  const pc = { id: 'shared', name: '只在电脑上', tracks: [song] };
  s.data.playlists = [pc];
  const plan = await s.plan({ [key]: song }, '', 'one', { blocked: ['p|shared', 'p|deviceOnly'] });
  assert.equal(plan.excluded, 2);
  assert.deepEqual(plan.rows.map(r => r.key), [key]);
  await s.apply(plan);
  assert.equal(s.data.favorites[0].id, song.id);
  assert.deepEqual(s.data.playlists[0].tracks.map(t => t.id), [song.id]);
});

test('解除最后一台手机后保留删除保护，不能用旧版静默合并', async t => {
  const s = setup(t);
  await s.server.legacy(async () => true);
  await s.apply(await s.plan({ [key]: song }));
  await s.server.forget('one');
  s.data.favorites = [];
  s.restart();
  await assert.rejects(s.server.legacy(() => assert.fail('旧版不得写入')), /legacy/);
  const fresh = await s.plan({ [key]: song }, '', 'two');
  assert.equal(fresh.rows[0].kind, 'conflict');
  assert.equal(fresh.rows[0].pick, 'skip');
  await s.apply(fresh, {}, 'two');
  assert.equal(s.data.favorites.length, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(s.directory, 'collection-v2.json'), 'utf8'), /第一首/);
});

test('恢复过程中撤权，保留恢复点并拒绝本机写入', async t => {
  const s = setup(t);
  await s.apply(await s.plan({ [key]: song }));
  const { rows } = await s.server.restore('one', new Map(), false);
  let allowed = true;
  const valid = () => {
    const result = allowed;
    allowed = false;
    return result;
  };
  await assert.rejects(s.server.restore('one', new Map(), false, rows, valid), /denied/);
  await assert.rejects(s.server.review('one', 'request', '', null, () => false), /denied/);
  assert.equal(s.data.favorites.length, 1);
  assert.equal(s.server.status('one').undo, true);
  assert.equal(s.server.status('one').requested, false);
});

test('另一设备确认了删除后，较早的新增预览不能继续写入', async t => {
  const s = setup(t);
  const old = await s.plan({ [key]: song }, '', 'old');
  const first = await s.apply(await s.plan({ [key]: song }));
  await s.apply(await s.plan({ [key]: null }, first.ticket), { [key]: 'phone' });
  await assert.rejects(s.apply(old, {}, 'old'), /stale/);
  assert.equal(s.data.favorites.length, 0);
});

test('损坏的同步记录不会被当成首次同步或触发旧合并', async t => {
  const s = setup(t);
  const file = path.join(s.directory, 'collection-v2.json');
  const bad = JSON.stringify({ version: 2, peers: { one: { base: null } }, deleted: [] });
  fs.writeFileSync(file, bad);
  await assert.rejects(s.call('hello'), /storage/);
  await assert.rejects(s.server.legacy(() => assert.fail('损坏时不回退')), /storage/);
  assert.equal(fs.readFileSync(file, 'utf8'), bad);
});

test('只预览红心时保留随后新增的电台记录和歌词偏移，范围内的改动仍须重新核对', async t => {
  const s = setup(t);
  const scope = ['favorites'];
  const plan = await s.plan({ [key]: song }, '', 'one', { scope });
  s.data.played = ['ne:8'];
  s.data.offsets = { 'ne:8': -0.4 };
  const first = await s.apply(plan);
  assert.equal(s.data.favorites[0].id, song.id);
  assert.deepEqual(s.data.played, ['ne:8']);
  assert.deepEqual(s.data.offsets, { 'ne:8': -0.4 });
  const next = await s.plan({}, first.ticket, 'one', { scope });
  s.data.favorites.push({ id: 'ne:3', title: '后添加' });
  await assert.rejects(s.apply(next), e => e.syncCode === 'stale');
});

test('明确跳过的普通新增在重启和自动同步后仍待确认，只对本设备生效', async t => {
  const s = setup(t);
  s.data.favorites = [song];
  const a = await s.plan({});
  const first = await s.apply(a, { [key]: 'skip' });
  s.restart();
  s.data.favorites.push({ id: 'ne:2', title: '后加入' });
  const b = await s.plan({}, first.ticket);
  const row = b.rows.find(row => row.key === key);
  assert.equal(row.pick, 'skip');
  assert.equal(row.suggested, 'pc');
  const receipt = await s.call('commit', { ticket: b.ticket, auto: true, choices: {} });
  assert.deepEqual(Object.keys(receipt.patch), ['f|ne:2']);
  await s.call('ack', { ticket: b.ticket });
  const other = await s.plan({}, '', 'second');
  assert.equal(other.rows.find(row => row.key === key).pick, 'pc');
  const c = await s.plan({}, b.ticket);
  assert.equal(c.rows[0].pick, 'skip');
  const accepted = await s.apply(c, { [key]: 'pc' });
  assert.equal(accepted.patch[key].id, song.id);
  assert.equal((await s.plan({}, c.ticket)).rows.length, 0);
});

test('重启拒绝不成对的恢复记录、错误范围或未完成的事务，不覆盖原文件', async t => {
  const s = setup(t);
  const first = await s.apply(await s.plan({ [key]: song }));
  const plan = await s.plan({ 'o|ne:1': 1.5 }, first.ticket);
  await s.call('commit', { ticket: plan.ticket, choices: {} });
  const file = path.join(s.directory, 'collection-v2.json');
  const source = fs.readFileSync(file, 'utf8');
  for (const corrupt of [
    p => { p.at = -1; }, p => { p.revision = '异常'; }, p => { p.scope = []; },
    p => { p.base[key].id = 'ne:2'; }, p => { p.undo.before = {}; },
    p => { p.undo.after[key] = {}; }, p => { p.pending.patch = null; },
    p => { p.pending.scope = ['favorites']; }, p => { p.pending.before = {}; },
    p => { p.pending.written = 'false'; }, p => { p.pending.ticket = p.revision; },
    p => { p.deferred = ['r|lan:' + 'a'.repeat(24)]; }
  ]) {
    const db = JSON.parse(source);
    corrupt(db.peers.one);
    const bad = JSON.stringify(db);
    fs.writeFileSync(file, bad);
    s.restart();
    await assert.rejects(s.call('hello'), e => e.syncCode === 'storage');
    await assert.rejects(s.call('resume', { ticket: plan.ticket }), e => e.syncCode === 'storage');
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
  }
  fs.writeFileSync(file, source);
  s.restart();
  assert.equal((await s.call('resume', { ticket: plan.ticket })).ticket, plan.ticket);
  await s.call('ack', { ticket: plan.ticket });
  assert.equal((await s.plan({}, plan.ticket)).rows.length, 0);
});

test('大曲库首次合并、重启无变更和单条增量，保留两千首循环歌单的原顺序', async t => {
  const s = setup(t);
  const tracks = Array.from({ length: 2500 }, (_, i) => ({ id: 'ne:' + (i + 1), title: '样例 ' + i }));
  const repeated = Array.from({ length: 2000 }, (_, i) => tracks[i % 977]);
  const changes = Object.fromEntries(tracks.map(track => ['f|' + track.id, track]));
  changes['p|mixed'] = { name: '循环队列', tracks: repeated };
  s.data.played = Array.from({ length: 10000 }, (_, i) => 'ne:' + (i + 1));
  const first = await s.plan(changes);
  assert.equal(first.rows.length, 12501);
  const receipt = await s.apply(first);
  assert.equal(Object.keys(receipt.patch).length, 12501);
  assert.equal(s.data.favorites.length, 2500);
  assert.deepEqual(s.data.playlists[0].tracks.map(t => t.id), repeated.map(t => t.id));
  s.restart();
  const unchanged = await s.plan({}, receipt.ticket);
  assert.deepEqual(unchanged.rows, []);
  assert.deepEqual(unchanged.common, {});
  const one = await s.plan({ 'o|ne:12': -0.7 }, receipt.ticket);
  assert.equal(one.rows.length, 1);
  const tx = await s.apply(one);
  assert.deepEqual(tx.patch, { 'o|ne:12': -0.7 });
  assert.equal(s.data.played.length, 10000);
  assert.equal((await s.plan({}, tx.ticket)).rows.length, 0);
});

test('超过歌单容量或预览体积时无半写，缩小范围后可继续', async t => {
  const s = setup(t);
  const lists = Object.fromEntries(Array.from({ length: 101 }, (_, i) =>
    ['p|list' + i, { name: '歌单 ' + i, tracks: [song] }]));
  const plan = await s.plan({ [key]: song, ...lists });
  await assert.rejects(s.apply(plan), e => e.syncCode === 'limit');
  assert.deepEqual(s.data, empty());
  assert.equal((await s.call('hello')).pending, '');
  const full = { ...song, title: '样'.repeat(120), artist: '合'.repeat(80), album: '测'.repeat(120) };
  s.data.playlists = Array.from({ length: 5 }, (_, i) =>
    ({ id: 'big' + i, name: '合辑 ' + i, tracks: Array(2000).fill(full), allowRepeats: true }));
  await assert.rejects(s.plan({}), e => e.syncCode === 'limit');
  assert.equal((await s.call('hello')).pending, '');
  assert.equal((await s.plan({}, '', 'one', { scope: ['favorites'] })).rows.length, 0);
});

test('旧版与空曲库正常读取，清洗会损失数据时暂停同步', () => {
  assert.ok(delta.listsIntact({ version: 1, favorites: [song] }));
  assert.ok(delta.listsIntact({ version: 2, favorites: [], playlists: [] }));
  assert.ok(delta.settingsIntact({}));
  assert.ok(delta.settingsIntact({ lyricOffsets: { 'ne:2': -1.2 }, lyricBindings: { 'ne:2': { key: 'ne:3' } } }));
  for (const bad of [null, {}, { favorites: [{}], playlists: [] },
    { favorites: [], playlists: [{ id: 'p', name: '收藏', tracks: [{}] }] }]) assert.equal(delta.listsIntact(bad), false);
  for (const bad of [null, [], { lyricOffsets: { 'ne:2': 'abc' } }, { lyricBindings: { 'ne:2': {} } }])
    assert.equal(delta.settingsIntact(bad), false);
});
