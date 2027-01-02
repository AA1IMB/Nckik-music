'use strict';
(() => {
  const lan = /^lan:[a-f0-9]{24}$/;
  const copy = /^pcfile:([a-f0-9]{64}):([a-f0-9]{24})$/;
  const ext = value => (value || '').trim().toLowerCase().replace(/^\./, '');
  const number = (n, fallback) => Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : fallback;
  const sorted = rows => [...rows].sort((a, b) =>
    number(a.discNumber, 1) - number(b.discNumber, 1) ||
    number(a.trackNumber, 2147483647) - number(b.trackNumber, 2147483647));
  const ids = rows => rows.map(row => row.pcTrackId);
  const bytes = rows => rows.reduce((sum, row) => sum + row.pc.size, 0);
  const defaultSelection = diff => ids(diff.missing);

  // 同一曲目只列一次，完全一致的有效副本优先，其次选摘要一致的有效副本。
  function rank(pc, phone) {
    if (phone.fileExists !== true) return 0;
    if (phone.sha256 !== pc.sha256) return 1;
    return phone.fileSize === pc.size && ext(phone.ext) === ext(pc.ext) ? 3 : 2;
  }

  function classifyOfflineAlbumDiff(pcItems, phoneCopies) {
    const copies = new Map();
    for (const row of sorted(phoneCopies)) {
      const match = copy.exec(row.id);
      if (!match) continue;
      const pcTrackId = row.pcTrackId || 'lan:' + match[2];
      if (pcTrackId !== 'lan:' + match[2]) continue;
      if (!copies.has(pcTrackId)) copies.set(pcTrackId, []);
      copies.get(pcTrackId).push({ ...row, pcTrackId, sha256: row.sha256 || match[1] });
    }
    const diff = { missing: [], added: [], changed: [], phoneOnly: [], unchanged: [] };
    const seen = new Set();
    for (const pc of sorted(pcItems)) {
      const pcTrackId = pc.id;
      if (!lan.test(pcTrackId) || seen.has(pcTrackId)) continue;
      seen.add(pcTrackId);
      const rows = copies.get(pcTrackId);
      const phone = rows ? rows.reduce((a, b) => rank(pc, b) > rank(pc, a) ? b : a) : null;
      const kind = !phone ? 'added' : ['missing', 'changed', 'changed', 'unchanged'][rank(pc, phone)];
      diff[kind].push({ pcTrackId, pc, phone });
      copies.delete(pcTrackId);
    }
    for (const [pcTrackId, rows] of copies) {
      diff.phoneOnly.push({ pcTrackId, pc: null, phone: rows.find(p => p.fileExists === true) || rows[0] });
    }
    const count = diff.missing.length + diff.added.length + diff.changed.length;
    const totalDiffCount = count + diff.phoneOnly.length;
    return { ...diff, addedBytes: bytes(diff.added), changedBytes: bytes(diff.changed),
      missingBytes: bytes(diff.missing), totalDiffCount, hasChanges: totalDiffCount > 0,
      hasTransferableChanges: count > 0, defaultSelectedIds: defaultSelection(diff) };
  }

  function summarizeSelection(diff, selectedIds) {
    const wanted = new Set(selectedIds);
    const select = rows => rows.filter(row => wanted.has(row.pcTrackId));
    const missing = select(diff.missing), added = select(diff.added), changed = select(diff.changed);
    const all = [...missing, ...added, ...changed];
    return { selectedIds: ids(all), missingIds: ids(missing), addedIds: ids(added), changedIds: ids(changed),
      estimatedBytes: bytes(all), needsOverwriteConfirm: changed.length > 0 };
  }

  function checkDiffPreconditions({ albumId, phoneOwners, connectedOwner, pcSupported, pcOnline }) {
    if (!lan.test(albumId) || typeof connectedOwner !== 'string' || !connectedOwner.trim() ||
        !phoneOwners?.length || !phoneOwners.every(owner => owner === connectedOwner)) {
      return { ok: false, code: 'UNKNOWN_SOURCE', message: '来源不明或非当前已配对电脑，暂时无法核对' };
    }
    if (!pcOnline) return { ok: false, code: 'PC_OFFLINE', message: '电脑离线或暂不可连接，暂时无法核对' };
    if (!pcSupported) return { ok: false, code: 'LEGACY_PC', message: '当前电脑版本暂不支持差异检查，请使用原有保存入口' };
    return { ok: true };
  }

  const api = { classifyOfflineAlbumDiff, defaultSelection, summarizeSelection, checkDiffPreconditions };
  (globalThis.NckikCore ??= {}).offlineAlbumDiff = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
