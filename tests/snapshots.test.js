import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_TYPES, SNAPSHOT_ATTRS, snapshotQuery, snapshotSelect, toSnapshotItem, takeSnapshot, buildSnapshot, snapshotMeta, hashText,
  attrValue, showValue, isHashed, diffSnapshots, filterDiff, changeText, statusLabel, diffCsvRows, diffMarkdown, pruneIds, latestFor,
  isStale, ageText, typeCounts, formatBytes, approxSize, itemKey, HASH_OVER,
} from '../src/lib/snapshots.js';
import { CS_TYPES } from '../src/lib/changeSet.js';

const T = SNAPSHOT_TYPES;
const NOW = new Date('2026-11-30T12:00:00Z');

test('every change set type is snapshotted; attributes only for known prefixes', () => {
  for (const p of Object.keys(CS_TYPES)) assert.ok(T[p], p);
  for (const p of Object.keys(SNAPSHOT_ATTRS)) assert.ok(T[p], `attrs for unknown prefix ${p}`);
  assert.equal(T['0rp'].sobject, 'RemoteProxy');
  assert.equal(T['0XA'].sobject, 'NamedCredential');
});

test('snapshotQuery: fields, managed filter, profile-owned permission sets, limit', () => {
  const apex = snapshotQuery('01p', T['01p']);
  assert.match(apex, /^SELECT Id, Name, LastModifiedDate, LastModifiedBy.Name, NamespacePrefix, BodyCrc, LengthWithoutComments, ApiVersion, Status FROM ApexClass WHERE NamespacePrefix = null ORDER BY Id LIMIT 5001$/);
  assert.doesNotMatch(snapshotQuery('01p', T['01p'], { hideManaged: false }), /WHERE/);
  assert.match(snapshotQuery('0PS', T['0PS'], { hideManaged: false }), /WHERE IsOwnedByProfile = false/);
  assert.match(snapshotQuery('0PS', T['0PS']), /WHERE NamespacePrefix = null AND IsOwnedByProfile = false/);
  assert.doesNotMatch(snapshotQuery('00e', T['00e']), /NamespacePrefix/); // Profile has no namespace
  assert.doesNotMatch(snapshotSelect('0M0', T['0M0']), /LastModifiedBy/); // Tooling FlexiPage
  const flow = snapshotSelect('300', T['300']);
  assert.match(flow, /LatestVersion.LastModifiedDate/);
  assert.match(flow, /ActiveVersion.VersionNumber/);
  assert.equal(flow.split(', ').length, new Set(flow.split(', ')).size, 'no duplicate fields');
  assert.match(snapshotQuery('00N', T['00N'], { limit: 10 }), /TableEnumOrId.*LIMIT 11$/);
});

test('hashText / attrValue / showValue', () => {
  assert.equal(hashText('abc'), hashText('abc'));
  assert.notEqual(hashText('abc'), hashText('abd'));
  assert.match(hashText(''), /^[0-9a-f]{8}$/);
  assert.equal(attrValue(''), null);
  assert.equal(attrValue(undefined), null);
  assert.equal(attrValue(0), 0);
  assert.equal(attrValue(false), false);
  assert.equal(attrValue('kısa'), 'kısa');
  const long = attrValue('x'.repeat(HASH_OVER + 1));
  assert.ok(isHashed(long));
  assert.match(long, new RegExp(`·${HASH_OVER + 1}$`));
  assert.equal(showValue(long), `(uzun metin, ${HASH_OVER + 1} karakter)`);
  assert.equal(showValue(null), '—');
  assert.equal(showValue(true), 'Evet');
  assert.equal(showValue(62), '62');
});

test('toSnapshotItem: parent-qualified names, flow latest version, attributes', () => {
  const entities = new Map([['01IA00000000001', 'Invoice__c']]);
  const f = toSnapshotItem('00N', T['00N'], { Id: '00N1', DeveloperName: 'Amount', TableEnumOrId: '01IA00000000001', LastModifiedDate: 'd1', LastModifiedBy: { Name: 'A' } }, entities);
  assert.deepEqual(f, { prefix: '00N', name: 'Invoice__c.Amount__c', id: '00N1', modified: 'd1', by: 'A', attrs: {} });
  const flow = toSnapshotItem('300', T['300'], {
    Id: '3001', DeveloperName: 'My_Flow', LastModifiedDate: '2026-11-01T00:00:00.000+0000', LastModifiedBy: { Name: 'A' },
    ActiveVersion: null, LatestVersion: { VersionNumber: 4, LastModifiedDate: '2026-11-20T00:00:00.000+0000', LastModifiedBy: { Name: 'B' } },
  });
  assert.equal(flow.modified, '2026-11-20T00:00:00.000+0000');
  assert.equal(flow.by, 'B');
  assert.deepEqual(flow.attrs, { 'ActiveVersion.VersionNumber': null, 'LatestVersion.VersionNumber': 4 });
  const cls = toSnapshotItem('01p', T['01p'], { Id: '01p1', Name: 'Svc', NamespacePrefix: 'pkg', BodyCrc: 123, LengthWithoutComments: 50, ApiVersion: 62, Status: 'Active' });
  assert.equal(cls.name, 'pkg__Svc');
  assert.deepEqual(cls.attrs, { BodyCrc: 123, LengthWithoutComments: 50, ApiVersion: 62, Status: 'Active' });
  assert.equal(itemKey(cls), '01p|pkg__svc');
});

function fakeClient(handlers) {
  const calls = [];
  const run = async (soql) => {
    calls.push(soql);
    for (const [re, fn] of handlers) if (re.test(soql)) return typeof fn === 'function' ? fn(soql) : fn;
    return [];
  };
  return { calls, query: run, toolingQuery: run };
}

test('takeSnapshot: each type fails on its own, truncation, entity names, progress, concurrency', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const slow = (value) => async () => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise((r) => setTimeout(r, 2)); inFlight--; return value; };
  const client = fakeClient([
    [/FROM ApexClass/, slow([{ Id: '01p1', Name: 'A' }, { Id: '01p2', Name: 'B' }, { Id: '01p3', Name: 'C' }])],
    [/FROM ApexTrigger/, () => { throw new Error('yetki yok'); }],
    [/FROM CustomField/, slow([{ Id: '00N1', DeveloperName: 'X', TableEnumOrId: '01IA00000000001' }])],
    [/FROM EntityDefinition/, [{ DurableId: '01IA00000000001', QualifiedApiName: 'Inv__c' }]],
  ]);
  const progress = [];
  const types = { '01p': T['01p'], '01q': T['01q'], '00N': T['00N'], '081': T['081'] };
  const res = await takeSnapshot(client, { types, limit: 2, concurrency: 2, onProgress: (d, n) => progress.push(`${d}/${n}`) });
  assert.deepEqual(res.errors.map((e) => [e.prefix, e.message]), [['01q', 'yetki yok']]);
  assert.deepEqual(res.truncated, ['01p']);
  assert.equal(res.items.filter((i) => i.prefix === '01p').length, 2);
  assert.equal(res.items.find((i) => i.prefix === '00N').name, 'Inv__c.X__c');
  assert.deepEqual(res.types, ['00N', '01p', '081']);
  assert.equal(progress[0], '0/4');
  assert.equal(progress.at(-1), '4/4');
  assert.ok(maxInFlight <= 2);
});

const snap = (orgId, items, extra = {}) => ({ id: `${orgId}-${extra.t ?? 1}`, orgId, takenAt: extra.takenAt ?? NOW.toISOString(), types: extra.types ?? ['01p', '01q', '00N', '0rp', '300'], items, options: { hideManaged: true }, truncated: extra.truncated ?? [] });
const it = (prefix, name, extra = {}) => ({ prefix, name, id: extra.id ?? `${prefix}-${name}`, modified: extra.modified ?? 'd1', by: extra.by ?? 'U', attrs: extra.attrs ?? {} });

test('diffSnapshots (same org): added, removed, changed attrs, date-only change, recreated id, same', () => {
  const a = snap('00DA', [
    it('01p', 'Svc', { attrs: { BodyCrc: 1, ApiVersion: 61 } }),
    it('01p', 'Gone'),
    it('00N', 'Account.X__c'),
    it('00N', 'Account.Y__c'),
    it('0rp', 'Api', { id: 'old' }),
  ]);
  const b = snap('00DA', [
    it('01p', 'SVC', { id: '01p-Svc', attrs: { BodyCrc: 2, ApiVersion: 61 }, modified: 'd2', by: 'V' }),
    it('00N', 'Account.X__c', { modified: 'd2' }),
    it('00N', 'Account.Y__c'),
    it('0rp', 'Api', { id: 'new' }),
    it('300', 'New_Flow'),
  ]);
  const d = diffSnapshots(a, b);
  assert.equal(d.crossOrg, false);
  assert.deepEqual(d.summary, { added: 1, removed: 1, changed: 3, same: 1, exists: 0 });
  const svc = d.rows.find((r) => r.name === 'SVC');
  assert.equal(svc.status, 'changed');
  assert.deepEqual(svc.changes.map((c) => c.field), ['BodyCrc', 'modified', 'by']);
  assert.deepEqual(d.rows.find((r) => r.name === 'Account.X__c').changes.map((c) => c.field), ['modified']);
  assert.deepEqual(d.rows.find((r) => r.name === 'Api').changes.map((c) => c.field), ['id']);
  assert.equal(d.rows[0].status, 'added');
  assert.equal(d.rows[1].status, 'removed');
  assert.equal(d.rows.at(-1).status, 'same');
});

test('diffSnapshots: types missing on one side are skipped, not reported as removed', () => {
  const a = snap('00DA', [it('01p', 'Svc'), it('01q', 'Trg')], { types: ['01p', '01q'] });
  const b = snap('00DA', [it('01p', 'Svc')], { types: ['01p'], truncated: ['01p'] });
  const d = diffSnapshots(a, b);
  assert.deepEqual(d.skipped, ['01q']);
  assert.equal(d.summary.removed, 0);
  assert.deepEqual(d.truncated, ['01p']);
  // attributes added in a later version of the tool are not compared against older snapshots
  const d2 = diffSnapshots(snap('00DA', [it('01p', 'S', { attrs: {} })]), snap('00DA', [it('01p', 'S', { attrs: { BodyCrc: 5 } })]));
  assert.equal(d2.summary.same, 1);
});

test('diffSnapshots (cross org): only content attributes; flows by "has active version"; no-attribute types → exists', () => {
  const a = snap('00DA00000000001', [
    it('01p', 'Svc', { attrs: { BodyCrc: 1 }, id: 'x1', modified: 'd1' }),
    it('300', 'F', { attrs: { 'ActiveVersion.VersionNumber': 3, 'LatestVersion.VersionNumber': 5 } }),
    it('300', 'G', { attrs: { 'ActiveVersion.VersionNumber': 2, 'LatestVersion.VersionNumber': 2 } }),
    it('00N', 'Account.X__c', { id: 'f1' }),
    it('01p', 'OnlyA'),
  ]);
  const b = snap('00DB00000000001', [
    it('01p', 'Svc', { attrs: { BodyCrc: 1 }, id: 'y1', modified: 'd9' }),
    it('300', 'F', { attrs: { 'ActiveVersion.VersionNumber': 1, 'LatestVersion.VersionNumber': 1 } }),
    it('300', 'G', { attrs: { 'ActiveVersion.VersionNumber': null, 'LatestVersion.VersionNumber': 4 } }),
    it('00N', 'Account.X__c', { id: 'f2' }),
    it('01p', 'OnlyB'),
  ]);
  const d = diffSnapshots(a, b);
  assert.equal(d.crossOrg, true);
  assert.equal(d.rows.find((r) => r.name === 'Svc').status, 'same');
  assert.equal(d.rows.find((r) => r.name === 'F').status, 'same');
  const g = d.rows.find((r) => r.name === 'G');
  assert.equal(g.status, 'changed');
  assert.deepEqual(g.changes, [{ field: 'flowActive', label: 'Aktif sürümü var', before: true, after: false }]);
  assert.equal(d.rows.find((r) => r.name === 'Account.X__c').status, 'exists');
  assert.deepEqual(d.summary, { added: 1, removed: 1, changed: 1, same: 2, exists: 1 });
  assert.equal(statusLabel('added', { crossOrg: true, left: 'Prod', right: 'UAT' }), 'Yalnızca UAT');
  assert.equal(statusLabel('removed', { crossOrg: true, left: 'Prod', right: 'UAT' }), 'Yalnızca Prod');
  assert.equal(statusLabel('removed'), 'Silindi');
  // 15 vs 18 char org id of the same org is not cross-org
  assert.equal(diffSnapshots(snap('00DA00000000001', []), snap('00DA00000000001AAA', [])).crossOrg, false);
  assert.equal(diffSnapshots(snap('00DA', []), snap('00DB', []), { crossOrg: false }).crossOrg, false);
});

test('filterDiff, changeText, CSV and Markdown exports', () => {
  const a = snap('00DA', [it('01p', 'Svc', { attrs: { Status: 'Active', ErrorMessage: null } }), it('01p', 'Old'), it('00N', 'A.B__c')]);
  const b = snap('00DA', [it('01p', 'Svc', { attrs: { Status: 'Deleted', ErrorMessage: 'x|y' } }), it('01p', 'New', { by: 'Ayşe' }), it('00N', 'A.B__c')]);
  const d = diffSnapshots(a, b);
  assert.equal(filterDiff(d.rows).length, 3);
  assert.equal(filterDiff(d.rows, { status: 'all' }).length, 4);
  assert.equal(filterDiff(d.rows, { status: 'added' })[0].name, 'New');
  assert.equal(filterDiff(d.rows, { q: 'AYŞE' })[0].name, 'New'); // case-insensitive search (Turkish)
  assert.equal(filterDiff(d.rows, { prefix: '00N', status: 'all' }).length, 1);
  const svc = d.rows.find((r) => r.name === 'Svc');
  assert.equal(changeText(svc.changes), 'Durum: Active → Deleted; Hata mesajı: — → x|y');
  const csv = diffCsvRows(d.rows);
  assert.equal(csv[0].Durum, 'Eklendi');
  assert.equal(csv.find((r) => r.Ad === 'Svc').Değişenler, 'Durum: Active → Deleted; Hata mesajı: — → x|y');
  const md = diffMarkdown(d, { left: 'Dün', right: 'Bugün', generatedAt: NOW });
  assert.match(md, /^# Org fotoğrafı farkı/);
  assert.match(md, /\| Eklendi \| 1 \|/);
  assert.match(md, /## Değişti \(1\)/);
  assert.match(md, /x\\\|y/); // pipes escaped
  assert.doesNotMatch(md, /A\.B__c/); // unchanged rows are not listed
  const cross = diffMarkdown(diffSnapshots(snap('00DA', [it('01p', 'X')]), snap('00DB', [])), { left: 'Prod', right: 'UAT' });
  assert.match(cross, /^# Org sapması/);
  assert.match(cross, /## Yalnızca Prod \(1\)/);
  assert.match(diffMarkdown(diffSnapshots(snap('00DA', []), snap('00DA', []))), /_Fark yok._/);
});

test('retention, staleness, sizes and counts', () => {
  const metas = [];
  for (let i = 0; i < 33; i++) metas.push({ id: `a${i}`, orgId: 'A', takenAt: new Date(NOW.getTime() - i * 3600000).toISOString() });
  metas.push({ id: 'b0', orgId: 'B', takenAt: NOW.toISOString() });
  assert.deepEqual(pruneIds(metas, 30).sort(), ['a30', 'a31', 'a32']);
  assert.equal(latestFor(metas, 'A').id, 'a0');
  assert.equal(latestFor(metas, 'C'), null);
  assert.equal(latestFor([{ id: 'x', orgId: '00DA00000000001', takenAt: NOW.toISOString() }], '00DA00000000001AAA').id, 'x');
  assert.equal(isStale(null, NOW), true);
  assert.equal(isStale({ takenAt: new Date(NOW.getTime() - 23 * 3600000).toISOString() }, NOW), false);
  assert.equal(isStale({ takenAt: new Date(NOW.getTime() - 25 * 3600000).toISOString() }, NOW), true);
  assert.equal(ageText(new Date(NOW.getTime() - 30000).toISOString(), NOW), 'az önce');
  assert.equal(ageText(new Date(NOW.getTime() - 5 * 60000).toISOString(), NOW), '5 dakika önce');
  assert.equal(ageText(new Date(NOW.getTime() - 3 * 3600000).toISOString(), NOW), '3 saat önce');
  assert.equal(ageText(new Date(NOW.getTime() - 50 * 3600000).toISOString(), NOW), '2 gün önce');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3 MB');
  assert.equal(approxSize('ğ'), 4); // quotes + 2-byte char
  assert.deepEqual(typeCounts([it('01p', 'a'), it('01p', 'b'), it('00N', 'c')]).map((c) => [c.prefix, c.count]), [['01p', 2], ['00N', 1]]);
});

test('buildSnapshot / snapshotMeta', () => {
  const s = buildSnapshot({ org: { Id: '00DA', Name: 'Acme' }, apiHost: 'acme.my.salesforce.com', env: 'prod', takenAt: NOW,
    result: { items: [it('01p', 'X')], errors: [], truncated: [], types: ['01p'] } });
  assert.equal(s.id, `00DA-${NOW.getTime()}`);
  assert.equal(s.count, 1);
  assert.equal(s.takenAt, NOW.toISOString());
  const m = snapshotMeta(s);
  assert.equal(m.items, undefined);
  assert.ok(m.size > 50);
  assert.equal(m.orgName, 'Acme');
});

test('unnamed records and same-named components', () => {
  const tab = toSnapshotItem('01r', T['01r'], { Id: '01rX', DeveloperName: null, LastModifiedDate: 'd' });
  assert.equal(tab.unnamed, true);
  assert.equal(tab.name, '(adsız) 01rX');
  const types = ['00e', '01r'];
  const profiles = (ids) => ids.map((id) => it('00e', 'Authenticated Website', { id }));
  // same org: both duplicates are matched (by id order), nothing reported
  const same = diffSnapshots(snap('00DA', profiles(['00e1', '00e2']), { types }), snap('00DA', profiles(['00e1', '00e2']), { types }));
  assert.deepEqual(same.summary, { added: 0, removed: 0, changed: 0, same: 2, exists: 0 });
  assert.equal(diffSnapshots(snap('00DA', profiles(['00e1', '00e2']), { types }), snap('00DA', profiles(['00e1']), { types })).summary.removed, 1);
  // cross org: unnamed items are skipped and counted; same org: matched by id
  const u = { ...it('01r', '(adsız) 01rA', { id: '01rA' }), unnamed: true };
  const cross = diffSnapshots(snap('00DA', [u], { types }), snap('00DB', [], { types }));
  assert.equal(cross.summary.removed, 0);
  assert.equal(cross.unnamed, 1);
  assert.equal(diffSnapshots(snap('00DA', [u], { types }), snap('00DA', [], { types })).summary.removed, 1);
});

test('diff labels and Markdown in English', async () => {
  const { setLang } = await import('../src/i18n/index.js');
  setLang('en');
  try {
    assert.equal(statusLabel('added', { crossOrg: true, left: 'Prod', right: 'UAT' }), 'Only UAT');
    assert.equal(showValue(true), 'Yes');
    assert.equal(ageText(new Date(NOW.getTime() - 3 * 3600000).toISOString(), NOW), '3 hours ago');
    assert.match(diffMarkdown(diffSnapshots(snap('00DA', []), snap('00DA', []))), /^# Org snapshot diff[\s\S]*_No differences._/);
  } finally {
    setLang('tr');
  }
});
