import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIdList, parsePackageXml, memberSpec, packageSpecs, matchSpecs, resolvePackage, TYPE_PREFIX,
  classifyDependencies, classifyOverwrite, classifyCoverage, classifyFlows, classifyFls, classifyTarget,
  isTestClass, worstLevel, summarizeChecks, verdict, csvRows, CSV_COLUMNS, buildMarkdown, orgEnv, rowSetupPath,
  runFlowCheck, runCoverageCheck, runTargetCheck,
} from '../src/lib/deployCheck.js';

const item = (id, name, extra = {}) => ({ id, prefix: id.slice(0, 3), type: extra.type ?? 'Apex Sınıfı', name, key: name, localName: name, modified: '2026-11-20T10:00:00.000+0000', by: 'Ada', ...extra });

test('parseIdList: known prefixes, profiles, unknown, URLs, de-duplication by 15 chars', () => {
  const r = parseIdList('01pgK00000KvKZZQA3, 01pgK00000KvKZZ\nhttps://x.lightning.force.com/lightning/setup/Flows/300gK00001XG7JnQAL/view 00e000000000001AAA 001000000000001AAA hello-world');
  assert.deepEqual(r.ids, ['01pgK00000KvKZZQA3', '300gK00001XG7JnQAL']);
  assert.deepEqual(r.profiles, ['00e000000000001AAA']);
  assert.deepEqual(r.unknown, ['001000000000001AAA']);
  assert.deepEqual(parseIdList('').ids, []);
  assert.deepEqual(parseIdList('abcdefghijklmnop').ids, []); // no digits → not an id
});

test('parsePackageXml: types, members, comments, entities, duplicates, version', () => {
  const xml = `<?xml version="1.0"?><Package xmlns="http://soap.sforce.com/2006/04/metadata">
    <!-- <types><members>Hidden</members><name>ApexClass</name></types> -->
    <types><members>A</members><members>B</members><members>A</members><name>ApexClass</name></types>
    <types>
      <members>Account.X__c</members>
      <name>CustomField</name>
    </types>
    <types><members>Account-Account %28Sales%29 Layout</members><members>Q&amp;A</members><name>Layout</name></types>
    <types><members>C</members><name>ApexClass</name></types>
    <version>62.0</version></Package>`;
  const p = parsePackageXml(xml);
  assert.equal(p.version, '62.0');
  assert.deepEqual(p.types.map((t) => t.type), ['ApexClass', 'CustomField', 'Layout']);
  assert.deepEqual(p.types[0].members, ['A', 'B', 'C']);
  assert.deepEqual(p.types[2].members, ['Account-Account %28Sales%29 Layout', 'Q&A']);
  assert.throws(() => parsePackageXml('not xml'), /types/);
});

test('memberSpec: name field value and match key per type', () => {
  assert.deepEqual(memberSpec('ApexClass', 'Foo'), { type: 'ApexClass', member: 'Foo', prefix: '01p', local: 'Foo', key: 'Foo' });
  assert.equal(memberSpec('CustomField', 'Account.Score__c').local, 'Score');
  assert.equal(memberSpec('CustomField', 'Account.Score__c').key, 'Account.Score__c');
  assert.equal(memberSpec('CustomField', 'Account.ns__Score__c').local, 'Score');
  assert.match(memberSpec('CustomField', 'Account.Name').error, /Standart alan/);
  assert.match(memberSpec('CustomField', 'Score__c').error, /Nesne/);
  assert.equal(memberSpec('CustomObject', 'Invoice__c').local, 'Invoice');
  assert.match(memberSpec('CustomObject', 'Account').error, /Standart nesne/);
  assert.equal(memberSpec('ValidationRule', 'Account.Must_Have').local, 'Must_Have');
  assert.equal(memberSpec('RecordType', 'Case.Support').key, 'Case.Support');
  const layout = memberSpec('Layout', 'Account-Account %28Sales%29 Layout');
  assert.equal(layout.local, 'Account (Sales) Layout');
  assert.equal(layout.key, 'Account.Account (Sales) Layout');
  const tpl = memberSpec('EmailTemplate', 'Sales/Welcome');
  assert.equal(tpl.local, 'Welcome');
  assert.equal(tpl.folder, true);
  assert.match(memberSpec('Report', 'NoFolder').error, /Klasör/);
  assert.equal(memberSpec('Queue', 'Support').prefix, '00G');
  assert.equal(memberSpec('Profile', 'Admin').profile, true);
  assert.match(memberSpec('ApexClass', '*').error, /Joker/);
  assert.match(memberSpec('CustomMetadata', 'X.Y').error, /desteklenmiyor/);
  assert.equal(TYPE_PREFIX.Flow, '300');
  assert.equal(TYPE_PREFIX.Profile, undefined);
});

test('matchSpecs: case-insensitive key match within the same prefix', () => {
  const specs = packageSpecs({ types: [{ type: 'ApexClass', members: ['foo', 'Missing'] }, { type: 'CustomField', members: ['Account.X__c'] }] });
  const items = [item('01p000000000001AAA', 'Foo'), item('00N000000000001AAA', 'Account.X__c', { type: 'Alan' }), item('01p000000000002AAA', 'Account.X__c')];
  const { resolved, notFound } = matchSpecs(specs, items);
  assert.deepEqual(resolved.map((r) => r.item.id), ['01p000000000001AAA', '00N000000000001AAA']);
  assert.deepEqual(notFound.map((s) => s.member), ['Missing']);
});

test('resolvePackage: queries by name field, keeps profiles and unsupported apart', async () => {
  const soql = [];
  const client = {
    query: async (q) => {
      soql.push(q);
      if (/FROM ApexClass WHERE Name IN/.test(q)) return [{ Id: '01p000000000001AAA' }];
      if (/FROM ApexClass WHERE Id IN/.test(q)) return [{ Id: '01p000000000001AAA', Name: 'Foo', LastModifiedDate: '2026-01-01T00:00:00.000+0000', NamespacePrefix: null }];
      return [];
    },
    toolingQuery: async (q) => { soql.push(q); return []; },
  };
  const specs = packageSpecs(parsePackageXml('<types><members>Foo</members><members>Bar</members><name>ApexClass</name></types><types><members>Admin</members><name>Profile</name></types><types><members>*</members><name>Flow</name></types>'));
  const r = await resolvePackage(client, specs);
  assert.deepEqual(r.ids, ['01p000000000001AAA']);
  assert.deepEqual(r.profiles, ['Admin']);
  assert.deepEqual(r.notFound.map((s) => s.member), ['Bar']);
  assert.equal(r.unsupported.length, 1);
  assert.match(soql[0], /SELECT Id FROM ApexClass WHERE Name IN \('Foo','Bar'\)/);
});

test('classifyDependencies: missing in target = sorun, exists = dikkat, manual = dikkat, no target', () => {
  const deps = {
    items: [item('01p000000000001AAA', 'Helper', { refs: [{ name: 'Main' }] }), item('00N000000000001AAA', 'Account.X__c', { type: 'Alan', refs: [] })],
    manual: [{ id: '00b000000000001AAA', label: 'Özel buton', name: 'Btn', refs: [{ name: 'Layout' }] }],
    skipped: { standard: 3, managed: 1, other: 0 }, truncated: false, errors: [],
  };
  const r = classifyDependencies(deps, [{ id: '01p000000000001AAA', status: 'missing' }, { id: '00N000000000001', status: 'different', targetId: '00N000000000009AAA' }]);
  assert.equal(r.level, 'sorun');
  assert.deepEqual(r.rows.map((x) => x.level), ['sorun', 'dikkat', 'dikkat']);
  assert.equal(r.rows[0].extra, 'Main');
  assert.equal(r.rows[1].targetId, '00N000000000009AAA');
  assert.match(r.rows[1].detail, /farklı/);
  assert.match(r.summary, /1 tanesi hedefte de yok/);
  assert.ok(r.notes.some((n) => /Standart \(3\)/.test(n)));
  const noTarget = classifyDependencies(deps, null);
  assert.equal(noTarget.level, 'dikkat');
  assert.match(noTarget.rows[0].detail, /hedef org seçilmediği/);
  const err = classifyDependencies({ ...deps, manual: [] }, [{ id: '01p000000000001AAA', status: 'error', message: 'x' }]);
  assert.equal(err.rows[0].level, 'hata');
  assert.equal(classifyDependencies({ items: [], manual: [], skipped: {}, errors: [] }, []).level, 'tamam');
});

test('classifyOverwrite: target newer + different = sorun; same/new = tamam', () => {
  const items = [
    item('01p000000000001AAA', 'A'), item('01p000000000002AAA', 'B'), item('01p000000000003AAA', 'C'),
    item('01p000000000004AAA', 'D'), item('0M0000000000005AAA', 'E', { type: 'Lightning Sayfası' }), item('0M0000000000006AAA', 'F'), item('01p000000000007AAA', 'G'),
  ];
  const r = classifyOverwrite(items, [
    { id: '01p000000000001AAA', status: 'missing' },
    { id: '01p000000000002AAA', status: 'same', targetId: 't2', targetModified: '2026-11-25T00:00:00.000+0000' },
    { id: '01p000000000003AAA', status: 'different', targetId: 't3', targetModified: '2026-11-25T00:00:00.000+0000', targetBy: 'Bob' },
    { id: '01p000000000004AAA', status: 'different', targetId: 't4', targetModified: '2026-11-01T00:00:00.000+0000' },
    { id: '0M0000000000005AAA', status: 'exists', targetId: 't5', targetModified: '2026-11-25T00:00:00.000+0000' },
    { id: '0M0000000000006AAA', status: 'exists', targetId: 't6', targetModified: '2026-11-01T00:00:00.000+0000' },
    { id: '01p000000000007AAA', status: 'error', message: 'boom' },
  ]);
  assert.deepEqual(r.rows.map((x) => x.level), ['tamam', 'tamam', 'sorun', 'dikkat', 'dikkat', 'tamam', 'hata']);
  assert.match(r.rows[2].extra, /hedef: .*Bob/);
  assert.equal(r.level, 'sorun');
  assert.match(r.summary, /1 yeni, 2 farklı \(1 tanesi hedefte daha yeni\), 1 aynı, 2 karşılaştırılamayan/);
});

test('isTestClass: @isTest in code (not in comments), name fallback', () => {
  assert.equal(isTestClass('@IsTest\nprivate class FooTest {}', 'FooTest'), true);
  assert.equal(isTestClass('// @isTest\npublic class Foo {}', 'Foo'), false);
  assert.equal(isTestClass('/* @isTest */ public class Foo {}', 'Foo'), false);
  assert.equal(isTestClass('(hidden)', 'FooTest'), true);
  assert.equal(isTestClass(null, 'Foo'), false);
});

test('classifyCoverage: <75% class = sorun, trigger 0% = sorun, trigger low = dikkat, test classes', () => {
  const items = [
    item('01p000000000001AAA', 'Svc'), item('01p000000000002AAA', 'SvcTest'), item('01p000000000003AAA', 'Low'),
    item('01p000000000004AAA', 'Never'), item('01q000000000005AAA', 'Trg', { type: 'Apex Trigger' }), item('01q000000000006AAA', 'TrgLow', { type: 'Apex Trigger' }),
    item('01q000000000007AAA', 'TrgNone', { type: 'Apex Trigger' }), item('01p000000000008AAA', 'Iface'), item('300000000000009AAA', 'Flow', { type: 'Flow' }),
  ];
  const agg = (id, covered, uncovered) => ({ ApexClassOrTriggerId: id, NumLinesCovered: covered, NumLinesUncovered: uncovered });
  const r = classifyCoverage({
    items,
    aggregates: [agg('01p000000000001AAA', 90, 10), agg('01p000000000003AAA', 5, 5), agg('01q000000000005AAA', 0, 4), agg('01q000000000006AAA', 1, 3), agg('01p000000000008AAA', 0, 0)],
    bodies: new Map([['01p000000000002', '@isTest class SvcTest {}'], ['01p000000000001', 'public class Svc {}']]),
    orgWide: 81, targetOrgWide: 70, targetEnv: 'prod',
  });
  const by = Object.fromEntries(r.rows.map((x) => [x.name, x]));
  assert.equal(by.Svc.level, 'tamam');
  assert.equal(by.SvcTest.extra, 'test sınıfı');
  assert.equal(by.Low.level, 'sorun');
  assert.equal(by.Never.level, 'sorun');
  assert.equal(by.Trg.level, 'sorun');
  assert.match(by.Trg.detail, /deploy engeli/);
  assert.equal(by.TrgLow.level, 'dikkat');
  assert.equal(by.TrgNone.level, 'sorun');
  assert.equal(by.Iface.level, 'tamam');
  assert.equal(by['Hedef org geneli kapsam'].level, 'sorun');
  assert.equal(by.Flow, undefined);
  assert.equal(r.level, 'sorun');
  assert.ok(r.notes.some((n) => /%81/.test(n)));
  assert.match(r.summary, /1 test sınıfı/);
  // no test class in the set → a dikkat note row
  const noTests = classifyCoverage({ items: [items[0]], aggregates: [agg('01p000000000001AAA', 9, 1)] });
  assert.equal(noTests.level, 'dikkat');
  assert.equal(classifyCoverage({ items: [items[8]] }).level, 'atlandi');
  // sandbox target below 75%: only a note
  const sb = classifyCoverage({ items: [items[0], items[1]], aggregates: [agg('01p000000000001AAA', 9, 1)], bodies: new Map([['01p000000000002', '@isTest class X {}']]), targetOrgWide: 50, targetEnv: 'sandbox' });
  assert.equal(sb.level, 'tamam');
});

test('classifyFlows: no active version, newer draft, target state', () => {
  const items = [item('300000000000001AAA', 'NoActive', { type: 'Flow' }), item('300000000000002AAA', 'Draft', { type: 'Flow' }),
    item('300000000000003AAA', 'New', { type: 'Flow' }), item('300000000000004AAA', 'Both', { type: 'Flow' }), item('300000000000005AAA', 'TgtInactive', { type: 'Flow' }),
    item('300000000000006AAA', 'Gone', { type: 'Flow' })];
  const def = (id, name, active, latest) => ({ Id: id, DeveloperName: name, ActiveVersion: active ? { VersionNumber: active } : null, LatestVersion: { VersionNumber: latest } });
  const source = new Map([
    ['300000000000001', def('300000000000001AAA', 'NoActive', null, 3)], ['300000000000002', def('300000000000002AAA', 'Draft', 2, 4)],
    ['300000000000003', def('300000000000003AAA', 'New', 1, 1)], ['300000000000004', def('300000000000004AAA', 'Both', 5, 5)],
    ['300000000000005', def('300000000000005AAA', 'TgtInactive', 2, 2)],
  ]);
  const target = new Map([['both', def('300T00000000004AAA', 'Both', 3, 3)], ['tgtinactive', def('300T00000000005AAA', 'TgtInactive', null, 1)]]);
  const r = classifyFlows(items, source, target);
  assert.deepEqual(r.rows.map((x) => x.level), ['dikkat', 'dikkat', 'tamam', 'tamam', 'dikkat', 'hata']);
  assert.match(r.rows[0].detail, /v3/);
  assert.match(r.rows[1].detail, /taslak \(v4\)/);
  assert.equal(r.rows[3].extra, 'kaynak: aktif v5 → hedef: aktif v3');
  assert.equal(r.rows[3].targetId, '300T00000000004AAA');
  assert.equal(r.rows[2].extra, 'kaynak: aktif v1 → hedef: yok');
  const noTarget = classifyFlows(items.slice(2, 3), source, null);
  assert.equal(noTarget.rows[0].extra, 'kaynak: aktif v1');
  assert.equal(classifyFlows([item('01p000000000001AAA', 'X')], new Map(), null).level, 'atlandi');
});

test('classifyFls: fields without profile/permission set = dikkat', () => {
  const field = item('00N000000000001AAA', 'Account.X__c', { type: 'Alan' });
  assert.equal(classifyFls([field]).level, 'dikkat');
  assert.match(classifyFls([field]).summary, /FLS taşınmaz/);
  assert.equal(classifyFls([field, item('0PS000000000001AAA', 'Sales_Perms', { type: 'Permission Set' })]).level, 'tamam');
  assert.equal(classifyFls([field], { profiles: ['Admin'] }).level, 'tamam');
  assert.equal(classifyFls([item('01p000000000001AAA', 'X')]).level, 'atlandi');
});

test('classifyTarget / orgEnv: production warns, sandbox and DE are fine', () => {
  assert.equal(orgEnv({ IsSandbox: true }), 'sandbox');
  assert.equal(orgEnv({ IsSandbox: false, OrganizationType: 'Developer Edition' }), 'dev');
  assert.equal(orgEnv({ IsSandbox: false, OrganizationType: 'Enterprise Edition' }), 'prod');
  const prod = classifyTarget({ Name: 'Acme', IsSandbox: false, OrganizationType: 'Enterprise Edition' });
  assert.equal(prod.env, 'prod');
  assert.equal(prod.level, 'dikkat');
  assert.match(prod.rows[0].detail, /Validate/);
  assert.equal(classifyTarget({ Name: 'Dev', IsSandbox: false, OrganizationType: 'Developer Edition' }).level, 'tamam');
  assert.equal(classifyTarget(null, { selected: false }).level, 'atlandi');
  assert.equal(classifyTarget(null, { error: new Error('x') }).level, 'hata');
});

test('worstLevel / summarizeChecks / verdict', () => {
  assert.equal(worstLevel([{ level: 'tamam' }, { level: 'dikkat' }]), 'dikkat');
  assert.equal(worstLevel([{ level: 'hata' }, { level: 'dikkat' }]), 'hata');
  assert.equal(worstLevel([{ level: 'hata' }, { level: 'sorun' }]), 'sorun');
  assert.equal(worstLevel([]), 'tamam');
  assert.equal(worstLevel([], 'atlandi'), 'atlandi');
  const checks = [
    { title: 'A', level: 'sorun', summary: 's', rows: [{ level: 'sorun' }, { level: 'tamam' }] },
    { title: 'B', level: 'dikkat', summary: 'd', rows: [{ level: 'dikkat' }] },
    { title: 'C', level: 'atlandi', summary: 'yok', rows: [] },
    null,
  ];
  const s = summarizeChecks(checks);
  assert.deepEqual(s.checks, { sorun: 1, dikkat: 1, tamam: 0, hata: 0, atlandi: 1 });
  assert.deepEqual(s.rows, { sorun: 1, dikkat: 1, tamam: 1, hata: 0 });
  assert.equal(verdict(checks).level, 'sorun');
  assert.equal(verdict([checks[1]]).level, 'dikkat');
  assert.equal(verdict([{ level: 'tamam', rows: [] }]).level, 'tamam');
  assert.equal(verdict([{ level: 'hata', rows: [] }]).level, 'hata');
});

test('csvRows and buildMarkdown: checklist, tables, pipes escaped', () => {
  const checks = [
    { title: 'Eksik bağımlılıklar', level: 'sorun', summary: '1 eksik', rows: [{ level: 'sorun', type: 'Apex Sınıfı', name: 'A|B', extra: 'Main', detail: 'Set\'e ekleyin', id: '01p000000000001AAA' }], notes: ['beta'] },
    { title: 'Flow\'lar', level: 'atlandi', summary: 'Set\'te flow yok.', rows: [] },
  ];
  const csv = csvRows(checks);
  assert.equal(csv.length, 2);
  assert.deepEqual(Object.keys(csv[0]), CSV_COLUMNS);
  assert.equal(csv[0].Durum, 'Sorun');
  assert.equal(csv[1].Açıklama, 'Set\'te flow yok.');
  const md = buildMarkdown({
    source: { name: 'Dev', host: 'dev.my.salesforce.com' }, target: { name: 'Prod', host: 'p.my.salesforce.com', env: 'prod' },
    items: [item('01p000000000001AAA', 'A|B')], checks, generatedAt: new Date('2026-11-30T10:00:00Z'),
  });
  assert.match(md, /^# Deploy Öncesi Kontrol/);
  assert.match(md, /\*\*Hedef:\*\* Prod \(p\.my\.salesforce\.com\) — Production/);
  assert.match(md, /- \[ \] \*\*Eksik bağımlılıklar\*\* — Sorun: 1 eksik/);
  assert.match(md, /- \[x\] \*\*Flow'lar\*\* — Uygulanamaz/);
  assert.match(md, /\| Sorun \| Apex Sınıfı \| `A\\\|B` \| Main \|/);
  assert.match(md, /_beta_/);
  assert.match(buildMarkdown({ source: {}, target: null, items: [], checks: [] }), /\*\*Hedef:\*\* _seçilmedi_/);
});

test('rowSetupPath: source or target id', () => {
  assert.equal(rowSetupPath({ id: '01p000000000001AAA' }), '/01p000000000001AAA');
  assert.equal(rowSetupPath({ id: '0Rb000000000001AAA' }), '/lightning/setup/LightningComponentBundles/page?address=%2F0Rb000000000001AAA');
  assert.equal(rowSetupPath({ id: 'x', targetId: '01p000000000009AAA' }, { target: true }), '/01p000000000009AAA');
  assert.equal(rowSetupPath({ id: '' }), null);
});

test('loaders: flow and coverage queries are SELECTs filtered by id/name', async () => {
  const seen = [];
  const mk = (rows) => ({ toolingQuery: async (q) => { seen.push(q); return rows(q); }, query: async () => [] });
  const source = mk((q) => (/FlowDefinition/.test(q) ? [{ Id: '300000000000001AAA', DeveloperName: 'F', ActiveVersion: { VersionNumber: 1 }, LatestVersion: { VersionNumber: 1 } }] : []));
  const target = mk(() => []);
  const r = await runFlowCheck(source, target, [item('300000000000001AAA', 'F', { type: 'Flow' })]);
  assert.equal(r.rows[0].level, 'tamam');
  assert.ok(seen.some((q) => /FROM FlowDefinition WHERE DeveloperName IN \('F'\) AND NamespacePrefix = null/.test(q)));
  seen.length = 0;
  const cov = await runCoverageCheck(source, [item('01p000000000001AAA', 'X')]);
  assert.equal(cov.rows[0].level, 'sorun');
  assert.ok(seen.every((q) => /^SELECT /.test(q)));
  assert.ok(seen.some((q) => /ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId IN \('01p000000000001AAA'\)/.test(q)));
  assert.equal((await runTargetCheck(null)).level, 'atlandi');
  assert.equal((await runTargetCheck({ orgInfo: async () => { throw new Error('kapalı'); } })).level, 'hata');
});
