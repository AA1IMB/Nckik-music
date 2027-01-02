import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import core from '../core/favorite-albums.js';

const read = file => readFileSync(new URL('../core/' + file, import.meta.url), 'utf8');
const fixture = JSON.parse(read('fixtures/favorite-albums-296.json'));
const browser = vm.createContext({});
for (const file of ['library-index.js','favorite-albums.js']) vm.runInContext(read(file), browser);
for (const f of [core, browser.NckikCore.favoriteAlbums]) {
  const operations = {
    key:f.albumKey, cover:r => f.sanitizeRecord(r).coverUrl,
    query:(s,a,sortBy,sourceFilter) => f.queryFavorites(s,a,{sortBy,sourceFilter}).items.map(r => r.album + ':' + r.status),
    plan:t => f.buildAlbumPlaybackPlan(t).playable.map(r => r.id),
    resolve:(r,t) => {
      const x = f.resolveLocalAlbum(r,t);
      return [x.foundCount,x.playableCount,x.unplayableCount,x.candidates.length];
    }
  };
  for (const c of fixture.cases) assert.deepEqual(JSON.parse(JSON.stringify(operations[c.operation](...c.args))), c.expected, c.name);
  const a = { album:'甲',year:2020, tracks:[{id:'a'}] }, b = {...a,year:2022};
  let s = f.upsert(null,a,1);
  s = f.upsert(s,{album:'甲',year:2020,alias:'新'},2);
  assert.equal(s.items.length,1);
  assert.equal(s.items[0].updatedAt,2);
  assert.equal(s.items[0].trackRefs[0].id,'a');
  s = f.upsert(s,b,3);
  assert.equal(s.items.length,2);
  s = f.rebindRecord(s,s.items[0].key,b,4);
  assert.equal(s.items.length,1);
  assert.equal(s.items[0].favoritedAt,1);
  assert.equal(s.items[0].year,'2022');
  for (const url of ['data:image/png','privaudio://session','https://u:p@example.org/test.jpg',
    ...['sig','auth','key','ekey','cookie','token'].map(k => 'https://example.org/x.jpg?' + k + '=123')]) {
    const r = f.sanitizeRecord({album:'甲',coverUrl:url,alias:url,tracks:[{id:url}],streamUrl:url,playUrl:url});
    assert.ok(!JSON.stringify(r).includes(url));
  }
  assert.equal(f.sanitizeRecord({album:'甲',tracks:Array(350).fill({id:'x'})}).trackRefs.length,300);
  assert.equal(f.normalizeStore({items:[null,{},1,{album:{}}]}).items.length,0);
  const q = f.buildAlbumPlaybackPlan([{id:'a'},{id:'a'},{id:'b',disabled:true}]);
  assert.equal(q.skippedCount,1);
  assert.equal(q.playableCount,2);
  assert.equal(q.totalCount,3);
}
console.log('专辑收藏通过，共享样例 ' + fixture.cases.length + ' 组，已验证浏览器及 CommonJS');
