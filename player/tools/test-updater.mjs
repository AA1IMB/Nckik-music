import assert from 'node:assert/strict';
import { test } from 'node:test';
import updaterModule from '../updater.js';

const { createUpdater } = updaterModule;
const repo = 'test/nckiks-music';
const web = 'https://github.test';
const api = 'https://api.github.test';
const apiUrl = `${api}/repos/${repo}/releases?per_page=30`;
const atomUrl = `${web}/${repo}/releases.atom`;
const assetsUrl = tag => `${web}/${repo}/releases/expanded_assets/${tag}`;
const downloadUrl = (tag, name) => `${web}/${repo}/releases/download/${tag}/${name}`;
const release = (tag, name, extra = {}) => ({
  tag_name: tag,
  assets: [{ name, browser_download_url: downloadUrl(tag, name), size: 1024 }],
  ...extra
});
const android = release('android-v1.9.0-beta.1', 'NckiksMusic-1.9.0-beta.1.apk', { prerelease: true });
const desktop = release('v1.7.4', 'NckiksMusic-Setup-1.7.4.exe');
const atomEntry = tag => `<entry><title>${tag}</title><link href="${web}/${repo}/releases/tag/${tag}"/></entry>`;
const atomFeed = entries => new Response(`<feed>${entries.join('')}</feed>`);
const assetPage = rel => new Response(rel.assets.map(asset =>
  `<li><a href="${asset.browser_download_url}">${asset.name}</a> 1 KB</li>`).join(''));

function mockUpdater(t, routes) {
  const env = { NCKIK_UPDATE_REPO: repo, NCKIK_UPDATE_API: api, NCKIK_UPDATE_WEB: web };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const requests = [];
  const updater = createUpdater({
    app: { isPackaged: true, getVersion: () => '1.7.3' },
    net: {
      async fetch(url) {
        requests.push(url);
        assert.ok(routes.has(url), `意外的更新请求：${url}`);
        return routes.get(url)();
      }
    }
  });
  return { updater, requests };
}

function assertDesktopUpdate(result, source) {
  const asset = desktop.assets[0];
  assert.equal(result.ok, true);
  assert.equal(result.currentVersion, '1.7.3');
  assert.equal(result.latestVersion, '1.7.4');
  assert.equal(result.hasUpdate, true);
  assert.equal(result.tag, desktop.tag_name);
  assert.equal(result.source, source);
  assert.deepEqual(result.asset, { name: asset.name, url: asset.browser_download_url, size: asset.size });
}

test('API 跳过仅含 APK 的 Android 发布和含 EXE 的草稿', async t => {
  const draft = release('v2.0.0', 'NckiksMusic-Setup-2.0.0.exe', { draft: true });
  const { updater, requests } = mockUpdater(t, new Map([
    [apiUrl, () => Response.json([android, desktop, draft])]
  ]));
  assertDesktopUpdate(await updater.check(), 'api');
  assert.deepEqual(requests, [apiUrl]);
});

test('API 限流后，Atom 跳过 Android 并从可下载的桌面端发布中选最高版本', async t => {
  const older = release('v1.7.2', 'NckiksMusic-Setup-1.7.2.exe');
  const releases = [android, desktop, older];
  const { updater, requests } = mockUpdater(t, new Map([
    [apiUrl, () => new Response(null, { status: 403 })],
    [atomUrl, () => atomFeed(releases.map(rel => atomEntry(rel.tag_name)))],
    ...releases.map(rel => [assetsUrl(rel.tag_name), () => assetPage(rel)])
  ]));
  assertDesktopUpdate(await updater.check(), 'atom');
  assert.deepEqual(requests, [apiUrl, atomUrl, ...releases.map(rel => assetsUrl(rel.tag_name))]);
});

test('API 仅有 APK 时回退到 Atom，最多查询 12 个发布的资产', async t => {
  const tags = Array.from({ length: 12 }, (_, i) => `android-v1.9.${i}`);
  const { updater, requests } = mockUpdater(t, new Map([
    [apiUrl, () => Response.json([android])],
    [atomUrl, () => atomFeed([...tags, desktop.tag_name].map(atomEntry))],
    ...tags.map(tag => [assetsUrl(tag), () => assetPage(android)])
  ]));
  const result = await updater.check();
  assert.equal(result.ok, true);
  assert.equal(result.hasUpdate, false);
  assert.equal(result.latestVersion, '1.7.3');
  assert.equal(result.asset, null);
  assert.deepEqual(requests, [apiUrl, atomUrl, ...tags.map(assetsUrl)]);
});

test('Atom 在前 20 条内按版本排序，跳过无标签条目', async t => {
  const older = release('v1.7.2', 'NckiksMusic-Setup-1.7.2.exe');
  const { updater, requests } = mockUpdater(t, new Map([
    [apiUrl, () => Response.json([])],
    [atomUrl, () => atomFeed([...Array(18).fill('<entry><title>无标签</title></entry>'),
      ...[older.tag_name, desktop.tag_name, 'v2.0.0'].map(atomEntry)])],
    [assetsUrl(older.tag_name), () => assetPage(older)],
    [assetsUrl(desktop.tag_name), () => assetPage(desktop)]
  ]));
  assertDesktopUpdate(await updater.check(), 'atom');
  assert.deepEqual(requests, [apiUrl, atomUrl, assetsUrl(older.tag_name), assetsUrl(desktop.tag_name)]);
});
