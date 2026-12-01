import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  changeRange, rangeLabel, scanQuery, scanWhere, SCAN_TYPES, toChangeItem, packageMember, buildPackageXml, buildMarkdown,
  groupByType, groupBySection, groupByUser, filterMeta, filterAuditItems, auditItem, summarize, csvRows, toolkitLinks, setupPath,
  folderOf, lastChange, mdCell, loadAudit, fmtDay,
} from '../src/lib/changes.js';

const NOW = new Date('2026-11-23T12:00:00Z');
const FROM = new Date('2026-11-16T12:00:00Z');
const T = SCAN_TYPES;

test('changeRange: presets, custom inclusive days, invalid input', () => {
  const r = changeRange({ days: '7', now: NOW });
  assert.equal(r.from.toISOString(), '2026-11-16T12:00:00.000Z');
  assert.equal(r.to, NOW);
  assert.equal(r.days, 7);
  assert.equal(changeRange({ days: 'x', now: NOW }).days, 7);
  const c = changeRange({ from: '2026-11-01', to: '2026-11-03', now: NOW });
  assert.equal(c.custom, true);
  assert.equal(c.from.getDate(), 1);
  assert.equal(c.to.getDate(), 4);
  assert.equal(rangeLabel(c), '01.11.2026 – 03.11.2026');
  assert.match(rangeLabel(r), /\(son 7 gün\)$/);
  assert.equal(changeRange({ from: 'bad', to: "2026-01-01' OR" }), null);
  assert.equal(changeRange({ from: '2026-11-05', to: '2026-11-01', now: NOW }), null);
  // future end is capped at now
  assert.equal(changeRange({ from: '2026-11-20', to: '2026-12-31', now: NOW }).to, NOW);
});

test('scanQuery: date range, managed filter, profile-owned permission sets, flow latest version', () => {
  const opts = { from: FROM, to: NOW, hideManaged: true };
  const apex = scanQuery('01p', T['01p'], opts, 500);
  assert.match(apex, /^SELECT Id, Name, CreatedDate, LastModifiedDate, LastModifiedById, LastModifiedBy.Name, NamespacePrefix FROM ApexClass/);
  assert.match(apex, /LastModifiedDate >= 2026-11-16T12:00:00Z AND LastModifiedDate < 2026-11-23T12:00:00Z AND NamespacePrefix = null/);
  assert.match(apex, /LIMIT 501$/);
  assert.doesNotMatch(scanWhere('01p', T['01p'], { ...opts, hideManaged: false }), /NamespacePrefix/);
  assert.match(scanWhere('0PS', T['0PS'], opts), /IsOwnedByProfile = false/);
  assert.doesNotMatch(scanWhere('00e', T['00e'], opts), /NamespacePrefix/); // Profile has no namespace
  assert.match(scanQuery('300', T['300'], opts), /LatestVersion.LastModifiedById/);
  const fp = scanQuery('0M0', T['0M0'], opts);
  assert.doesNotMatch(fp, /LastModifiedBy/); // Tooling FlexiPage has no LastModifiedBy(Id)
  assert.match(scanQuery('00G', T['00G'], opts), /, Type FROM Group/);
  assert.match(scanQuery('00O', T['00O'], opts), /OwnerId/);
  assert.throws(() => scanWhere('01p', T['01p'], { from: 'x', to: NOW }));
});

test('lastChange prefers the newer flow version and carries the user id', () => {
  const rec = { LastModifiedDate: '2026-11-17T00:00:00.000+0000', LastModifiedById: '005A', LastModifiedBy: { Name: 'A' },
    LatestVersion: { LastModifiedDate: '2026-11-20T00:00:00.000+0000', LastModifiedById: '005B', LastModifiedBy: { Name: 'B' } } };
  assert.deepEqual(lastChange(T['300'], rec), { modified: '2026-11-20T00:00:00.000+0000', by: 'B', byId: '005B' });
});

const item = (prefix, rec, extra = {}) => toChangeItem(prefix, T[prefix], { CreatedDate: '2026-01-01T00:00:00.000+0000', LastModifiedDate: '2026-11-20T10:00:00.000+0000', ...rec }, { from: FROM, ...extra });

test('package.xml member naming per type', () => {
  const entities = new Map([['01IA0000000001', 'Invoice__c']]);
  assert.equal(item('00N', { Id: '00N1', DeveloperName: 'Amount', TableEnumOrId: 'Account' }).member, 'Account.Amount__c');
  assert.equal(item('00N', { Id: '00N2', DeveloperName: 'Total', NamespacePrefix: 'pkg', TableEnumOrId: '01IA0000000001' }, { entities }).member, 'Invoice__c.pkg__Total__c');
  const layout = item('00h', { Id: '00h1', Name: 'Account Layout', TableEnumOrId: 'Account' });
  assert.equal(layout.member, 'Account-Account Layout');
  assert.equal(layout.packageType, 'Layout');
  assert.equal(item('03d', { Id: '03d1', ValidationName: 'Must_Have', EntityDefinition: { QualifiedApiName: 'Case' } }).member, 'Case.Must_Have');
  assert.equal(item('012', { Id: '0121', DeveloperName: 'Partner', SobjectType: 'Account' }).member, 'Account.Partner');
  const flow = item('300', { Id: '3001', DeveloperName: 'My_Flow' });
  assert.equal(flow.member, 'My_Flow');
  assert.equal(flow.packageType, 'Flow');
  assert.equal(item('01I', { Id: '01IA0000000001', DeveloperName: 'Invoice' }, { entities }).member, 'Invoice__c');
  assert.equal(item('101', { Id: '1011', Name: 'Greeting' }).packageType, 'CustomLabel');
  assert.equal(item('00e', { Id: '00e1', Name: 'System Administrator' }).member, 'Admin');
  assert.equal(item('00e', { Id: '00e2', Name: 'Sales Rep' }).member, 'Sales Rep');
  assert.equal(item('00G', { Id: '00G1', DeveloperName: 'Support', Type: 'Queue' }).packageType, 'Queue');
  assert.equal(item('00G', { Id: '00G2', DeveloperName: 'Team', Type: 'Regular' }).packageType, 'Group');
  assert.equal(item('00G', { Id: '00G3', DeveloperName: 'R', Type: 'Role' }).member, null);
  // folder-based types
  const folders = new Map([['00lF', 'Sales_Reports']]);
  assert.equal(item('00O', { Id: '00O1', DeveloperName: 'Pipeline', OwnerId: '00lF' }, { folders }).member, 'Sales_Reports/Pipeline');
  assert.equal(item('00O', { Id: '00O2', DeveloperName: 'Mine', OwnerId: '005X' }, { folders }).member, null);
  assert.equal(item('00X', { Id: '00X1', DeveloperName: 'Welcome', FolderId: '00DgK00000bh57B' }).member, 'unfiled$public/Welcome');
  assert.equal(folderOf('01Z', { FolderId: '00lF' }, folders), 'Sales_Reports');
});

test('toChangeItem: created vs modified badge, user id, links', () => {
  const created = item('01p', { Id: '01p1', Name: 'Foo', CreatedDate: '2026-11-18T00:00:00.000+0000', LastModifiedById: '005AAA', LastModifiedBy: { Name: 'Ayşe' } });
  assert.equal(created.isNew, true);
  assert.equal(created.by, 'Ayşe');
  assert.equal(created.byId, '005AAA');
  assert.equal(item('01p', { Id: '01p2', Name: 'Bar' }).isNew, false);
  assert.deepEqual(toolkitLinks(created).map((l) => l.hash), ['#/whereUsed?type=ApexClass&id=01p1']);
  const flow = item('300', { Id: '3001', DeveloperName: 'My Flow' });
  assert.deepEqual(toolkitLinks(flow).map((l) => l.hash), ['#/flows?q=My%20Flow', '#/whereUsed?type=Flow&id=3001']);
  assert.deepEqual(toolkitLinks(item('00h', { Id: '00h1', Name: 'L', TableEnumOrId: 'Account' })), []);
  assert.equal(setupPath(created), '/01p1');
  assert.match(setupPath(item('0Rb', { Id: '0Rb1', DeveloperName: 'x' })), /LightningComponentBundles/);
});

test('buildPackageXml: sorted types and members, duplicates dropped, version, escaping, skipped', () => {
  const items = [
    item('01p', { Id: '01p1', Name: 'Zeta' }), item('01p', { Id: '01p2', Name: 'Alpha' }), item('01p', { Id: '01p3', Name: 'Alpha' }),
    item('00h', { Id: '00h1', Name: 'R&D Layout', TableEnumOrId: 'Account' }),
    item('00O', { Id: '00O2', DeveloperName: 'Mine', OwnerId: '005X' }),
  ];
  const { xml, count, skipped } = buildPackageXml(items, 'v62.0');
  assert.equal(count, 3);
  assert.equal(skipped.length, 1);
  assert.equal(xml, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
    '    <types>', '        <members>Alpha</members>', '        <members>Zeta</members>', '        <name>ApexClass</name>', '    </types>',
    '    <types>', '        <members>Account-R&amp;D Layout</members>', '        <name>Layout</name>', '    </types>',
    '    <version>62.0</version>', '</Package>', ''].join('\n'));
});

const audit = [
  { Id: 'a1', Section: 'Manage Users', Action: 'changedprofileforuser', Display: 'Changed profile | for Ali', CreatedDate: '2026-11-21T09:00:00.000+0000', CreatedById: '005AAAAAAAAAAAAXXX', CreatedBy: { Name: 'Ayşe' } },
  { Id: 'a2', Section: 'Manage Users', Action: 'suOrgAdminLogin', Display: 'Logged in as Ali', CreatedDate: '2026-11-20T09:00:00.000+0000', CreatedById: '005BBBBBBBBBBBB', CreatedBy: { Name: 'Burak' } },
  { Id: 'a3', Section: '', Action: 'x', Display: 'Something', CreatedDate: '2026-11-19T09:00:00.000+0000', CreatedById: '005AAAAAAAAAAAA', CreatedBy: { Name: 'Ayşe' } },
].map(auditItem);

test('grouping by type, section and user (15/18-char ids merged)', () => {
  const meta = [
    item('01p', { Id: '01p1', Name: 'Foo', CreatedDate: '2026-11-18T00:00:00.000+0000', LastModifiedById: '005AAAAAAAAAAAA', LastModifiedBy: { Name: 'Ayşe' } }),
    item('01p', { Id: '01p2', Name: 'Bar', LastModifiedById: '005AAAAAAAAAAAAXXX', LastModifiedBy: { Name: 'Ayşe' } }),
    item('0M0', { Id: '0M01', DeveloperName: 'Home' }),
  ];
  const types = groupByType(meta);
  assert.deepEqual(types.map((g) => [g.label, g.count, g.created, g.modified]), [['Apex Sınıfı', 2, 1, 1], ['Lightning Sayfası', 1, 0, 1]]);
  const sections = groupBySection(audit);
  assert.deepEqual(sections.map((g) => [g.key, g.count, g.loginAs]), [['Manage Users', 2, 1], ['-', 1, 0]]);
  const users = groupByUser(meta, audit);
  assert.deepEqual(users.map((u) => [u.label, u.metadata, u.audit]), [['Ayşe', 2, 2], ['Burak', 0, 1], ['(değiştiren bilinmiyor)', 1, 0]]);
  const s = summarize(meta, audit);
  assert.deepEqual([s.metadata, s.created, s.modified, s.audit, s.loginAs, s.users], [3, 1, 2, 3, 1, 2]);
  assert.equal(filterMeta(meta, { userId: '005AAAAAAAAAAAAZZZ' }).length, 2);
  assert.equal(filterMeta(meta, { q: 'SINIF' }).length, 2); // Turkish-safe fold
  assert.equal(filterMeta(meta, { type: '0M0' }).length, 1);
  assert.equal(filterAuditItems(audit, { section: '-' }).length, 1);
  assert.equal(filterAuditItems(audit, { q: 'logged' }).length, 1);
  assert.equal(csvRows(meta, audit).length, 6);
  assert.equal(csvRows(meta, audit)[4].Durum, 'Login-as');
});

test('buildMarkdown: headings, range, grouped tables, escaping, audit cap', () => {
  const meta = [
    item('01p', { Id: '01p1', Name: 'Foo', CreatedDate: '2026-11-18T00:00:00.000+0000', LastModifiedById: '005A', LastModifiedBy: { Name: 'Ayşe' } }),
    item('00N', { Id: '00N1', DeveloperName: 'Amount', TableEnumOrId: 'Account', LastModifiedBy: { Name: 'Burak' } }),
  ];
  const md = buildMarkdown({ orgName: 'Acme', host: 'acme.my.salesforce.com', range: changeRange({ days: 7, now: NOW }), meta, audit, generatedAt: NOW, auditPerSection: 1, userLabel: 'Ayşe' });
  assert.match(md, /^# Değişiklik Özeti: Acme\n/);
  assert.match(md, /- \*\*Org:\*\* Acme \(acme\.my\.salesforce\.com\)/);
  assert.match(md, new RegExp(`- \\*\\*Tarih aralığı:\\*\\* ${fmtDay(FROM)} – ${fmtDay(NOW)} \\(son 7 gün\\)`));
  assert.match(md, /- \*\*Kullanıcı:\*\* Ayşe/);
  assert.match(md, /\| Metadata bileşeni \| 2 \(1 yeni, 1 değişen\) \|/);
  assert.match(md, /## Metadata değişiklikleri\n\n### Alan \(1\)|### Apex Sınıfı \(1\)/);
  assert.match(md, /\| `Foo` \| Yeni \| Ayşe \|/);
  assert.match(md, /\| `Account.Amount__c` \| Değişti \| Burak \|/);
  assert.match(md, /### Manage Users \(2\)/);
  assert.match(md, /Changed profile \\\| for Ali/); // pipe escaped
  assert.match(md, /_… ve 1 kayıt daha \(tamamı CSV'de\)\._/);
  assert.match(md, /### \(bölümsüz\) \(1\)/);
  const empty = buildMarkdown({ range: changeRange({ days: 1, now: NOW }), generatedAt: NOW });
  assert.match(empty, /_Bu aralıkta değişen metadata bileşeni yok\._/);
  assert.match(empty, /_Bu aralıkta Audit Trail kaydı yok\._/);
  assert.equal(mdCell('a|b\nc'), 'a\\|b c');
});

test('loadAudit pages with keyset until a short page, dedupes, caps', async () => {
  const mk = (n, start) => Array.from({ length: n }, (_, i) => ({ Id: `r${start + i}`, CreatedDate: `2026-11-20T00:00:${String(59 - ((start + i) % 60)).padStart(2, '0')}.000+0000` }));
  const pages = [mk(2000, 0), [...mk(1, 1999), ...mk(10, 2000)]];
  const seen = [];
  const client = { query: async (soql) => { seen.push(soql); return pages.shift() ?? []; } };
  const { rows, truncated } = await loadAudit(client, { from: FROM, to: NOW });
  assert.equal(rows.length, 2010);
  assert.equal(truncated, false);
  assert.match(seen[1], /CreatedDate <= /);
  const big = { query: async () => mk(2000, Math.floor(Math.random() * 1e9)) };
  const capped = await loadAudit(big, { from: FROM, to: NOW, max: 4000 });
  assert.equal(capped.rows.length, 4000);
  assert.equal(capped.truncated, true);
});

test('buildMarkdown and CSV in English', async () => {
  const { setLang } = await import('../src/i18n/index.js');
  const { csvColumns } = await import('../src/lib/changes.js');
  setLang('en');
  try {
    const meta = [item('01p', { Id: '01p1', Name: 'Foo', CreatedDate: '2026-11-18T00:00:00.000+0000', LastModifiedById: '005A', LastModifiedBy: { Name: 'Ayşe' } })];
    const md = buildMarkdown({ orgName: 'Acme', range: changeRange({ days: 7, now: NOW }), meta, audit, generatedAt: NOW, auditPerSection: 1 });
    assert.match(md, /^# Change summary: Acme\n/);
    assert.match(md, /\(last 7 days\)/);
    assert.match(md, /### Apex class \(1\)/);
    assert.match(md, /\| `Foo` \| New \| Ayşe \|/);
    assert.match(md, /_… and 1 more entry \(all of them in the CSV\)\._/);
    assert.equal(csvColumns()[1], 'Type / section');
    assert.equal(csvRows(meta, [])[0]['Type / section'], 'Apex class');
  } finally {
    setLang('tr');
  }
});

test('scanMetadata: custom metadata kayıtları CustomMetadata türüyle package.xml\'e girer', async () => {
  const { scanMetadata } = await import('../src/lib/changes.js');
  const soql = [];
  const answer = async (q) => {
    soql.push(q);
    return /FROM RecordWriteTarget__mdt/.test(q) ? [{ Id: 'm00A00000000001AAA', DeveloperName: 'Contact', NamespacePrefix: null, SystemModstamp: '2026-11-10T09:00:00.000+0000' }] : [];
  };
  const client = {
    query: answer, toolingQuery: answer,
    describeGlobal: async () => [{ name: 'RecordWriteTarget__mdt', keyPrefix: 'm00', label: 'Record Write Target', labelPlural: 'Record Write Targets' }],
  };
  const r = await scanMetadata(client, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-15T00:00:00.000Z' });
  const item = r.items.find((i) => i.prefix === 'm00');
  assert.equal(item.packageType, 'CustomMetadata');
  assert.equal(item.member, 'RecordWriteTarget.Contact');
  assert.equal(item.modified, '2026-11-10T09:00:00.000+0000');
  assert.equal(item.by, null);
  assert.equal(item.isNew, false);
  assert.match(soql.find((x) => /RecordWriteTarget__mdt/.test(x)), /WHERE SystemModstamp >= 2026-11-01T00:00:00Z AND SystemModstamp < 2026-11-15T00:00:00Z AND NamespacePrefix = null ORDER BY SystemModstamp DESC/);
  assert.deepEqual(r.errors, []);
});
