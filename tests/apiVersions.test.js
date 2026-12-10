import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseVersion, latestVersion, releaseName, levelOf, versionsBehind, toRow, flowRows, loadSource, SOURCES, sortRows,
  filterRows, scopeRows, summarize, csvRows, csvColumns, rowPath, statusLabel, formatVersion,
  RETIRED_MAX, OLD_RELEASES_BEHIND, FALLBACK_VERSION, FLOW_DEF_QUERY, FLOW_ACTIVE_QUERY, flowVersionQueries,
} from '../src/lib/apiVersions.js';
import { toDelimited } from '../src/lib/records.js';

test('parseVersion / latestVersion / releaseName', () => {
  assert.equal(parseVersion('v62.0'), 62);
  assert.equal(parseVersion('45.0'), 45);
  assert.equal(parseVersion(30), 30);
  assert.equal(parseVersion(null), null);
  assert.equal(parseVersion('abc'), null);
  assert.equal(parseVersion(0), null);
  assert.equal(FALLBACK_VERSION, 62);
  assert.equal(latestVersion([{ version: '20.0' }, { version: '66.0' }, { version: '65.0' }]), 66);
  assert.equal(latestVersion(null), FALLBACK_VERSION);
  assert.equal(latestVersion([], 60), 60);
  assert.equal(releaseName(62), "Winter '25");
  assert.equal(releaseName(64), "Summer '25");
  assert.equal(releaseName(30), "Spring '14");
  assert.equal(releaseName(20), "Winter '11");
  assert.equal(releaseName(null), '');
  assert.equal(formatVersion(45), '45.0');
  assert.equal(formatVersion(null), '—');
});

test('levelOf: retired ≤ 30, old > 9 releases behind, else current', () => {
  assert.equal(RETIRED_MAX, 30);
  assert.equal(OLD_RELEASES_BEHIND, 9);
  assert.equal(levelOf(15, 66), 'retired');
  assert.equal(levelOf(30, 66), 'retired');
  assert.equal(levelOf(31, 66), 'old');
  assert.equal(levelOf(56, 66), 'old');
  assert.equal(levelOf(57, 66), 'current');
  assert.equal(levelOf(66, 66), 'current');
  assert.equal(levelOf(null, 66), 'unknown');
  assert.equal(levelOf(30, 35), 'retired', 'retired wins over "behind"');
  assert.equal(versionsBehind(50, 66), 16);
  assert.equal(versionsBehind(67, 66), 0);
  assert.equal(versionsBehind(null, 66), null);
});

test('toRow: name, detail, namespace, level and Setup path', () => {
  const cls = toRow('ApexClass', { Id: '01p000000000001AAA', Name: 'OldUtil', NamespacePrefix: null, ApiVersion: 28, Status: 'Active', LengthWithoutComments: 120, LastModifiedDate: '2014-03-01T00:00:00.000+0000', LastModifiedBy: { Name: 'Ayşe' } }, 66);
  assert.equal(cls.name, 'OldUtil');
  assert.equal(cls.version, 28);
  assert.equal(cls.behind, 38);
  assert.equal(cls.level, 'retired');
  assert.equal(cls.namespace, '');
  assert.equal(cls.lastModifiedBy, 'Ayşe');
  assert.match(cls.path, /^\/lightning\/setup\/ApexClasses\/page\?address=%2F01p/);
  const trg = toRow('ApexTrigger', { Id: '01q000000000001AAA', Name: 'AccTrg', ApiVersion: 50, TableEnumOrId: 'Account' }, 66);
  assert.equal(trg.detail, 'Account');
  assert.equal(trg.level, 'old');
  const lwc = toRow('LightningComponentBundle', { Id: '0Rb000000000001AAA', DeveloperName: 'myCmp', MasterLabel: 'My Cmp', NamespacePrefix: 'pkg', ApiVersion: 64 }, 66);
  assert.equal(lwc.name, 'myCmp');
  assert.equal(lwc.detail, 'My Cmp');
  assert.equal(lwc.namespace, 'pkg');
  assert.match(lwc.path, /LightningComponentBundles/);
  const page = toRow('ApexPage', { Id: '066000000000001AAA', Name: 'X', MasterLabel: 'X', ApiVersion: '40.0' }, 66);
  assert.equal(page.detail, '', 'label equal to the name is not repeated');
  assert.equal(page.version, 40);
  assert.equal(rowPath('Unknown', '000000000000001AAA'), null);
  assert.equal(rowPath('ApexClass', null), null);
});

const DEFS = [
  { Id: '300000000000001AAA', DeveloperName: 'Active_Only', NamespacePrefix: null, ActiveVersionId: '301000000000001AAA', LatestVersionId: '301000000000001AAA' },
  { Id: '300000000000002AAA', DeveloperName: 'Active_And_Draft', NamespacePrefix: null, ActiveVersionId: '301000000000002AAA', LatestVersionId: '301000000000003AAA' },
  { Id: '300000000000003AAA', DeveloperName: 'Never_Active', NamespacePrefix: 'pkg', ActiveVersionId: null, LatestVersionId: '301000000000004AAA' },
];
const VERSIONS = [
  { Id: '301000000000001AAA', DefinitionId: '300000000000001AAA', MasterLabel: 'Active Only', VersionNumber: 3, Status: 'Active', ApiVersion: 45, ProcessType: 'AutoLaunchedFlow', LastModifiedBy: { Name: 'Ali' } },
  { Id: '301000000000002AAA', DefinitionId: '300000000000002AAA', MasterLabel: 'A&D', VersionNumber: 1, Status: 'Active', ApiVersion: 60, ProcessType: 'Flow' },
  { Id: '301000000000003AAA', DefinitionId: '300000000000002AAA', MasterLabel: 'A&D', VersionNumber: 2, Status: 'Draft', ApiVersion: 66, ProcessType: 'Flow' },
  { Id: '301000000000004AAA', DefinitionId: '300000000000003AAA', MasterLabel: 'NA', VersionNumber: 1, Status: 'Draft', ApiVersion: null, ProcessType: 'Workflow' },
];

test('flowRows: active version + latest when it differs; null version = unknown', () => {
  const rows = flowRows(DEFS, VERSIONS, 66);
  assert.deepEqual(rows.map((r) => [r.name, r.status, r.flowVersion, r.level]), [
    ['Active_Only', 'active', 3, 'old'],
    ['Active_And_Draft', 'active', 1, 'current'],
    ['Active_And_Draft', 'latest', 2, 'current'],
    ['Never_Active', 'latest', 1, 'unknown'],
  ]);
  assert.equal(rows[0].lastModifiedBy, 'Ali');
  assert.equal(rows[3].namespace, 'pkg');
  assert.equal(rows[3].processType, 'Process Builder', 'ProcessType Workflow = Process Builder');
  assert.match(rows[0].path, /flowBuilder\.app\?flowId=301000000000001AAA/);
  assert.equal(statusLabel(rows[0]), 'Aktif sürüm 3');
  assert.equal(statusLabel(rows[2]), 'En yeni sürüm 2 (pasif)');
  assert.deepEqual(flowRows(DEFS, [], 66), [], 'missing versions are skipped');
});

test('loadSource: flow loader queries definitions, active and missing latest versions', async () => {
  const calls = [];
  const run = async (soql, opts) => {
    calls.push([soql, opts]);
    if (soql === FLOW_DEF_QUERY) return DEFS;
    if (soql === FLOW_ACTIVE_QUERY) return VERSIONS.filter((v) => v.Status === 'Active');
    if (soql.includes('WHERE Id IN')) return VERSIONS.filter((v) => soql.includes(v.Id));
    throw new Error(`unexpected ${soql}`);
  };
  const rows = await loadSource(SOURCES.find((s) => s.type === 'Flow'), run, 66);
  assert.equal(rows.length, 4);
  assert.ok(calls.every(([, o]) => o.tooling));
  const inQuery = calls.find(([q]) => q.includes('WHERE Id IN'))[0];
  assert.ok(inQuery.includes('301000000000003AAA') && inQuery.includes('301000000000004AAA'));
  assert.ok(!inQuery.includes('301000000000001AAA'), 'active versions are not re-queried');
  assert.equal(flowVersionQueries([]).length, 0);
  assert.equal(flowVersionQueries(Array.from({ length: 151 }, (_, i) => `301${String(i).padStart(15, '0')}`)).length, 2);
});

test('loadSource: simple sources map rows; email templates via standard SOQL', async () => {
  const seen = [];
  const run = async (soql, opts) => { seen.push(opts.tooling); return [{ Id: '00X000000000001AAA', Name: 'VF', DeveloperName: 'VF_Tpl', ApiVersion: 25 }]; };
  const rows = await loadSource(SOURCES.find((s) => s.type === 'EmailTemplate'), run, 66);
  assert.equal(rows[0].type, 'EmailTemplate');
  assert.equal(rows[0].detail, 'VF_Tpl');
  assert.equal(rows[0].level, 'retired');
  assert.deepEqual(seen, [false]);
  assert.ok(SOURCES.find((s) => s.type === 'EmailTemplate').query.includes('ApiVersion != null'));
  assert.ok(SOURCES.filter((s) => s.query).every((s) => /\bApiVersion\b/.test(s.query) && /LastModifiedBy\.Name/.test(s.query)));
});

const ROWS = sortRows([
  toRow('ApexClass', { Id: '01p000000000001AAA', Name: 'Zeta', ApiVersion: 66 }, 66),
  toRow('ApexClass', { Id: '01p000000000002AAA', Name: 'Alpha', ApiVersion: 28 }, 66),
  toRow('ApexClass', { Id: '01p000000000003AAA', Name: 'PkgCls', NamespacePrefix: 'pkg', ApiVersion: 20 }, 66),
  toRow('ApexTrigger', { Id: '01q000000000001AAA', Name: 'Iyilestir', ApiVersion: 50, TableEnumOrId: 'Account' }, 66),
  ...flowRows(DEFS, VERSIONS, 66),
]);

test('sortRows: oldest first, unknown versions last', () => {
  assert.deepEqual(ROWS.map((r) => r.version), [20, 28, 45, 50, 60, 66, 66, null]);
  assert.deepEqual(ROWS.filter((r) => r.version === 66).map((r) => r.type), ['ApexClass', 'Flow']);
});

test('filterRows / scopeRows: managed toggle, type, level, Turkish fold search', () => {
  assert.equal(scopeRows(ROWS).length, 6);
  assert.equal(scopeRows(ROWS, { managed: true }).length, 8);
  assert.deepEqual(filterRows(ROWS, { level: 'retired' }).map((r) => r.name), ['Alpha']);
  assert.deepEqual(filterRows(ROWS, { level: 'retired', managed: true }).map((r) => r.name), ['PkgCls', 'Alpha']);
  assert.deepEqual(filterRows(ROWS, { type: 'Flow' }).map((r) => r.name), ['Active_Only', 'Active_And_Draft', 'Active_And_Draft']);
  assert.deepEqual(filterRows(ROWS, { q: 'IYILESTIR' }).map((r) => r.name), ['Iyilestir']);
  assert.deepEqual(filterRows(ROWS, { q: '45.0' }).map((r) => r.name), ['Active_Only']);
  assert.deepEqual(filterRows(ROWS, { q: 'account' }).map((r) => r.name), ['Iyilestir']);
});

test('summarize: totals, per type (with oldest version) and per version', () => {
  const s = summarize(scopeRows(ROWS, { managed: true }));
  assert.deepEqual(s.totals, { total: 8, retired: 2, old: 2, current: 3, unknown: 1 });
  assert.deepEqual(s.byType.map((x) => [x.type, x.total, x.retired, x.old, x.min]), [
    ['ApexClass', 3, 2, 0, 20], ['ApexTrigger', 1, 0, 1, 50], ['Flow', 4, 0, 1, 45],
  ]);
  assert.deepEqual(s.byVersion.map((v) => [v.version, v.count, v.level]), [[20, 1, 'retired'], [28, 1, 'retired'], [45, 1, 'old'], [50, 1, 'old'], [60, 1, 'current'], [66, 2, 'current']]);
  assert.deepEqual(summarize([]).totals, { total: 0, retired: 0, old: 0, current: 0, unknown: 0 });
});

test('csvRows: one line per row with translated headers', () => {
  const rows = csvRows(ROWS.slice(0, 2));
  const cols = csvColumns();
  assert.equal(cols.length, 11);
  assert.equal(rows[0][cols[1]], 'PkgCls');
  assert.equal(rows[0][cols[4]], '20.0');
  assert.equal(rows[0][cols[5]], '46');
  assert.equal(rows[0][cols[7]], 'Emekli aralığı');
  const text = toDelimited(cols, rows);
  assert.equal(text.split('\r\n').length, 3);
});
