import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupFlows, isDeletable, filterFlows, versionsToDelete, guardSelection, deletionPlan, activationPlan, activationBody,
  deleteVersions, setActiveVersions, backupVersions, summarize, resultsCsv, DEFINITIONS_SOQL, VERSIONS_SOQL,
} from '../src/lib/flowCleanup.js';

const DEFS = [
  { Id: '300A', DeveloperName: 'Account_Sync', MasterLabel: null, ActiveVersionId: '301A3', LatestVersionId: '301A6' },
  { Id: '300B', DeveloperName: 'Inactive_Flow', MasterLabel: null, ActiveVersionId: null, LatestVersionId: '301B2' },
  { Id: '300C', DeveloperName: 'Işık_Akışı', MasterLabel: 'Işık', ActiveVersionId: '301C1', LatestVersionId: '301C1' },
];
const V = (def, n, status, extra = {}) => ({ Id: `301${def}${n}`, DefinitionId: `300${def}`, VersionNumber: n, Status: status, MasterLabel: `${def} label`, ProcessType: 'AutoLaunchedFlow', LastModifiedBy: { Name: 'Ali' }, ...extra });
const VERSIONS = [
  V('A', 1, 'Obsolete'), V('A', 2, 'Obsolete'), V('A', 3, 'Active'), V('A', 4, 'Draft'), V('A', 5, 'InvalidDraft'), V('A', 6, 'Draft'),
  V('B', 1, 'Obsolete'), V('B', 2, 'Draft'),
  V('C', 1, 'Active'),
];
const flows = () => groupFlows(DEFS, VERSIONS);

test('queries exclude managed flows', () => {
  assert.match(DEFINITIONS_SOQL, /NamespacePrefix = null/);
  assert.match(VERSIONS_SOQL, /Definition\.NamespacePrefix = null/);
});

test('groupFlows: counts, active/latest, newest first', () => {
  const [a, b, c] = flows();
  assert.equal(a.label, 'A label');
  assert.equal(c.label, 'Işık');
  assert.deepEqual(a.versions.map((v) => v.number), [6, 5, 4, 3, 2, 1]);
  assert.equal(a.activeNumber, 3);
  assert.equal(a.latestNumber, 6);
  assert.equal(a.total, 6);
  assert.equal(a.deletable, 5);
  assert.equal(a.versions[0].lastModifiedBy, 'Ali');
  assert.equal(b.activeNumber, null);
  assert.equal(b.deletable, 1);
  assert.equal(c.deletable, 0);
  assert.deepEqual(groupFlows([{ Id: '300Z', DeveloperName: 'Empty' }], [])[0].versions, []);
});

test('isDeletable never allows the active version', () => {
  const [a] = flows();
  const active = a.versions.find((v) => v.number === 3);
  assert.equal(isDeletable(a, active), false);
  // Even if the status is stale, the active id wins.
  assert.equal(isDeletable(a, { ...active, status: 'Obsolete' }), false);
  assert.equal(isDeletable(a, a.versions[0]), true);
  assert.equal(isDeletable(a, null), false);
});

test('filterFlows: Turkish-folded search, min versions, only deletable', () => {
  const all = flows();
  assert.deepEqual(filterFlows(all, { q: 'IŞIK' }).map((f) => f.id), ['300C']);
  assert.deepEqual(filterFlows(all, { q: 'account_sync' }).map((f) => f.id), ['300A']);
  assert.deepEqual(filterFlows(all, { minVersions: 2 }).map((f) => f.id), ['300A', '300B']);
  assert.deepEqual(filterFlows(all, { onlyDeletable: true }).map((f) => f.id), ['300A', '300B']);
});

test('versionsToDelete keeps active + newest K inactive', () => {
  const [a, b, c] = flows();
  assert.deepEqual(versionsToDelete(a, 2).map((v) => v.number), [4, 2, 1]);
  assert.deepEqual(versionsToDelete(a, 0).map((v) => v.number), [6, 5, 4, 2, 1]);
  assert.deepEqual(versionsToDelete(a, 10), []);
  assert.deepEqual(versionsToDelete(a, '1').map((v) => v.number), [5, 4, 2, 1]);
  assert.deepEqual(versionsToDelete(c, 0), []);
  // Inactive flow with K=0: the newest version stays so the flow is not removed.
  assert.deepEqual(versionsToDelete(b, 0).map((v) => v.number), [1]);
});

test('guardSelection drops active and never empties a flow', () => {
  const [a, b] = flows();
  assert.deepEqual(guardSelection(a, a.versions).map((v) => v.number), [6, 5, 4, 2, 1]);
  assert.deepEqual(guardSelection(b, b.versions).map((v) => v.number), [1]);
  assert.deepEqual(guardSelection(b, [b.versions[1]]).map((v) => v.number), [1]);
});

test('deletionPlan flattens flows', () => {
  const plan = deletionPlan(flows(), 1);
  assert.deepEqual(plan.map((p) => `${p.flow.developerName}:${p.version.number}`), ['Account_Sync:5', 'Account_Sync:4', 'Account_Sync:2', 'Account_Sync:1', 'Inactive_Flow:1']);
});

test('activationPlan', () => {
  const all = flows();
  const act = activationPlan(all, 'activate');
  assert.deepEqual(act.items.map((i) => [i.flow.id, i.from, i.to]), [['300A', 3, 6], ['300B', null, 2]]);
  assert.deepEqual(act.skipped.map((s) => s.flow.id), ['300C']);
  const off = activationPlan(all, 'deactivate');
  assert.deepEqual(off.items.map((i) => [i.flow.id, i.from, i.to]), [['300A', 3, 0], ['300C', 1, 0]]);
  assert.deepEqual(off.skipped.map((s) => s.reason), ['Zaten pasif']);
  assert.throws(() => activationPlan(all, 'x'));
  assert.deepEqual(activationBody(0), { Metadata: { activeVersionNumber: 0 } });
});

// --- write paths with a stubbed fetch ------------------------------------------------------
function fakeClient(liveStatus) {
  return {
    base: 'https://x.my.salesforce.com', sid: 'S', cache: new Map(),
    async toolingQuery(soql) {
      const ids = [...soql.matchAll(/'(\w+)'/g)].map((m) => m[1]);
      return ids.filter((id) => liveStatus[id]).map((id) => ({ Id: id, Status: liveStatus[id], Definition: { ActiveVersionId: liveStatus[id] === 'Active' ? id : null } }));
    },
    async toolingRecord(type, id) {
      if (id === '301A2') throw new Error('boom');
      return { Id: id, FullName: `F-${id}`, Metadata: { label: id } };
    },
  };
}

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body });
    return handler(url, init);
  };
  return calls;
}
const json = (status, body) => ({ status, ok: status < 300, json: async () => body });

test('deleteVersions: deletes, continues past failures, refuses active and newly active', async () => {
  const all = flows();
  const [a] = all;
  const byNum = (n) => a.versions.find((v) => v.number === n);
  const calls = stubFetch((url) => (url.endsWith('301A2')
    ? json(400, [{ message: 'Bu versiyonda duraklatılmış görüşmeler var', errorCode: 'DELETE_FAILED' }])
    : json(204, null)));
  const items = [1, 2, 3, 4, 5, 6].map((n) => ({ flow: a, version: byNum(n) }));
  const live = { '301A1': 'Obsolete', '301A2': 'Obsolete', '301A3': 'Active', '301A4': 'Draft', '301A5': 'Active', '301A6': 'Draft' };
  const progress = [];
  const res = await deleteVersions(fakeClient(live), items, { onProgress: (d) => progress.push(d), blocked: new Map([['301A6', 'Yedek alınamadı']]) });
  assert.deepEqual(res.map((r) => [r.versionNumber, r.status]), [[1, 'ok'], [2, 'error'], [3, 'skipped'], [4, 'ok'], [5, 'skipped'], [6, 'skipped']]);
  assert.match(res[1].message, /duraklatılmış/);
  assert.equal(res[2].message, 'Aktif versiyon silinemez');
  assert.match(res[4].message, /şu an aktif/);
  assert.equal(res[5].message, 'Yedek alınamadı');
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url.split('/tooling/')[1]}`).sort(),
    ['DELETE sobjects/Flow/301A1', 'DELETE sobjects/Flow/301A2', 'DELETE sobjects/Flow/301A4']);
  assert.equal(progress.length, 6);
  assert.deepEqual(summarize(res), { ok: 2, error: 1, skipped: 3, total: 6 });
});

test('deleteVersions skips versions that no longer exist and honours stop', async () => {
  const [a] = flows();
  stubFetch(() => json(204, null));
  const res = await deleteVersions(fakeClient({}), [{ flow: a, version: a.versions[0] }]);
  assert.equal(res[0].status, 'skipped');
  const res2 = await deleteVersions(fakeClient({ '301A6': 'Draft' }), [{ flow: a, version: a.versions[0] }], { signal: { stopped: true } });
  assert.equal(res2[0].message, 'Durduruldu');
});

test('setActiveVersions PATCHes FlowDefinition with activeVersionNumber', async () => {
  const all = flows();
  const calls = stubFetch((url) => (url.endsWith('300C') ? json(400, [{ message: 'Invalid version number: 9' }]) : json(204, null)));
  const plan = activationPlan(all, 'deactivate').items.concat(activationPlan(all, 'activate').items.slice(1));
  const res = await setActiveVersions(fakeClient({}), plan);
  assert.deepEqual(res.map((r) => [r.flow, r.to, r.status]), [['Account_Sync', 0, 'ok'], ['Işık_Akışı', 0, 'error'], ['Inactive_Flow', 2, 'ok']]);
  assert.ok(calls.every((c) => c.method === 'PATCH' && /tooling\/sobjects\/FlowDefinition\/300[ABC]$/.test(c.url)));
  assert.deepEqual(JSON.parse(calls[0].body), { Metadata: { activeVersionNumber: 0 } });
  assert.deepEqual(JSON.parse(calls[2].body), { Metadata: { activeVersionNumber: 2 } });
});

test('backupVersions collects metadata and reports failures', async () => {
  const [a] = flows();
  const items = deletionPlan([a], 2);
  const { versions, failed } = await backupVersions(fakeClient({}), items);
  assert.deepEqual(versions.map((v) => v.versionNumber), [1, 4]);
  assert.equal(versions[0].fullName, 'F-301A1');
  assert.deepEqual(versions[0].metadata, { label: '301A1' });
  assert.equal(failed.get('301A2'), 'boom');
});

test('resultsCsv for deletions and activations', () => {
  const del = resultsCsv([{ flow: 'F', label: 'L, x', versionId: '301', versionNumber: 2, versionStatus: 'Draft', status: 'error', message: 'a "b"' }]);
  assert.equal(del, 'Flow,Etiket,Versiyon,Versiyon Id,Önceki durum,Sonuç,Mesaj\r\nF,"L, x",2,301,Draft,Hata,"a ""b"""');
  const act = resultsCsv([{ flow: 'F', label: 'L', from: 3, to: 0, status: 'ok', message: '' }]);
  assert.equal(act.split('\r\n')[1], 'F,L,3,(pasif),Başarılı,');
});
