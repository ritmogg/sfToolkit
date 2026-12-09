import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toTemplate } from '../src/lib/emailTemplates.js';
import { componentInfo, compareComponents, groupIds, describeRecord, lastModified, CS_TYPES, chunk } from '../src/lib/changeSet.js';
import { changeSetPage, componentIdFrom, listTotal, pagerFrom, pageAt, dateColumnKeys, searchTemplates, rangeFromInputs, scanRows, scanText, templateLinks, newerSide, filterRows, sortRows, statusCounts, orgLabel } from '../src/content/changeSetData.js';

/** Answers SOQL by FROM object + IN list against an in-memory table. */
function fakeOrg(tables) {
  const calls = [];
  const answer = (soql) => {
    calls.push(soql);
    const from = soql.match(/FROM (\w+)/)[1];
    const where = soql.match(/WHERE (\S+) (?:IN \((.*)\)|= '([^']*)')/);
    const values = where[2] ? where[2].split(',').map((v) => v.trim().slice(1, -1)) : [where[3]];
    const field = where[1];
    return (tables[from] ?? []).filter((r) => values.includes(String(field.split('.').reduce((v, k) => v?.[k], r))));
  };
  return {
    calls,
    query: async (soql) => answer(soql),
    toolingQuery: async (soql) => answer(soql),
    toolingRecord: async (sobject, id) => tables[sobject].find((r) => r.Id === id),
    getFlowMetadata: async (id) => tables.FlowVersion.find((r) => r.Id === id).Metadata,
  };
}

const by = (Name) => ({ Name });
const SOURCE = fakeOrg({
  ApexClass: [
    { Id: '01pA00000000001', Name: 'AccountService', NamespacePrefix: null, LastModifiedDate: '2026-10-20T10:00:00.000+0000', LastModifiedBy: by('Ayşe'), Body: 'class A {\n  x;  \n}' },
    { Id: '01pA00000000002', Name: 'NewThing', NamespacePrefix: null, LastModifiedDate: '2026-10-21T10:00:00.000+0000', LastModifiedBy: by('Can'), Body: 'class N {}' },
    { Id: '01pA00000000003', Name: 'Changed', NamespacePrefix: null, LastModifiedDate: '2026-10-21T10:00:00.000+0000', LastModifiedBy: by('Can'), Body: 'class C { v2 }' },
  ],
  CustomField: [
    { Id: '00NA00000000001', DeveloperName: 'Score', NamespacePrefix: null, TableEnumOrId: '01IA00000000001', LastModifiedDate: '2026-10-01T00:00:00.000+0000', LastModifiedBy: by('Ayşe') },
    { Id: '00NA00000000002', DeveloperName: 'Tier', NamespacePrefix: 'acme', TableEnumOrId: 'Account', LastModifiedDate: '2026-10-02T00:00:00.000+0000', LastModifiedBy: by('Ayşe') },
  ],
  EntityDefinition: [{ DurableId: '01IA00000000001', QualifiedApiName: 'Invoice__c' }],
  CustomObject: [{ Id: '01IA00000000001', DeveloperName: 'Invoice', NamespacePrefix: null, LastModifiedDate: '2026-09-01T00:00:00.000+0000', LastModifiedBy: by('Ayşe') }],
});
const TARGET = fakeOrg({
  ApexClass: [
    { Id: '01pB00000000001', Name: 'AccountService', NamespacePrefix: null, LastModifiedDate: '2026-09-20T10:00:00.000+0000', LastModifiedBy: by('Deploy'), Body: 'class A {\n  x;\n}' },
    { Id: '01pB00000000003', Name: 'Changed', NamespacePrefix: null, LastModifiedDate: '2026-09-21T10:00:00.000+0000', LastModifiedBy: by('Deploy'), Body: 'class C { v1 }' },
  ],
  // Same object, different id in the target org.
  CustomField: [{ Id: '00NB00000000001', DeveloperName: 'Score', NamespacePrefix: null, TableEnumOrId: '01IB00000000009', LastModifiedDate: '2026-08-01T00:00:00.000+0000', LastModifiedBy: by('Deploy') }],
  EntityDefinition: [{ DurableId: '01IB00000000009', QualifiedApiName: 'Invoice__c' }],
});

test('groupIds buckets by prefix and keeps unknown ids apart', () => {
  const { groups, unknown } = groupIds(['01pA00000000001', '01pA00000000002', '00NA00000000001', 'a01A00000000001', '01pA00000000001']);
  assert.deepEqual([...groups.keys()], ['01p', '00N']);
  assert.equal(groups.get('01p').length, 2);
  assert.deepEqual(unknown, ['a01A00000000001']);
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test('describeRecord builds parent-qualified, namespaced API names', () => {
  const field = CS_TYPES['00N'];
  assert.equal(describeRecord(field, { DeveloperName: 'Tier', NamespacePrefix: 'acme', TableEnumOrId: 'Account' }).name, 'Account.acme__Tier__c');
  assert.equal(describeRecord(field, { DeveloperName: 'Score', TableEnumOrId: '01IX' }, new Map([['01IX', 'Invoice__c']])).name, 'Invoice__c.Score__c');
  const vr = CS_TYPES['03d'];
  assert.equal(describeRecord(vr, { ValidationName: 'Need_Phone', EntityDefinition: { QualifiedApiName: 'Account' } }).name, 'Account.Need_Phone');
  assert.equal(describeRecord(CS_TYPES['01I'], { Id: '01IX00000000000AAA', DeveloperName: 'Thing' }, new Map([['01IX00000000000', 'Thing__mdt']])).name, 'Thing__mdt');
});

test('componentInfo returns API names, modifier and date per id', async () => {
  const { items, errors } = await componentInfo(SOURCE, ['01pA00000000001', '00NA00000000001', '00NA00000000002', '01IA00000000001', 'a01A00000000001']);
  assert.deepEqual(errors, []);
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId['01pA00000000001'].name, 'AccountService');
  assert.equal(byId['01pA00000000001'].by, 'Ayşe');
  assert.equal(byId['00NA00000000001'].name, 'Invoice__c.Score__c');
  assert.equal(byId['00NA00000000002'].name, 'Account.acme__Tier__c');
  assert.equal(byId['01IA00000000001'].name, 'Invoice__c');
  assert.equal(items.length, 4);
});

test('componentInfo reports unsupported id prefixes', async () => {
  const { unsupported } = await componentInfo(SOURCE, ['01pA00000000001', 'a01A00000000001', 'a01A00000000002', '0XAA00000000001']);
  assert.deepEqual(unsupported, ['a01', '0XA']);
});

test('componentInfo reports a failing type without losing the others', async () => {
  const broken = { ...SOURCE, toolingQuery: async () => { throw new Error('No such column'); } };
  const { items, errors } = await componentInfo(broken, ['01pA00000000001', '00NA00000000001']);
  assert.equal(items.length, 1);
  assert.deepEqual(errors, [{ type: 'Alan', message: 'No such column' }]);
});

test('compareComponents: missing, same (whitespace-insensitive), different, exists', async () => {
  const { items } = await componentInfo(SOURCE, ['01pA00000000001', '01pA00000000002', '01pA00000000003', '00NA00000000001']);
  const result = Object.fromEntries((await compareComponents(SOURCE, TARGET, items)).map((r) => [r.id, r]));
  assert.equal(result['01pA00000000001'].status, 'same');
  assert.equal(result['01pA00000000002'].status, 'missing');
  assert.equal(result['01pA00000000003'].status, 'different');
  assert.equal(result['01pA00000000003'].targetBy, 'Deploy');
  // Fields: matched through the object name, not the org-specific object id.
  assert.equal(result['00NA00000000001'].status, 'exists');
  assert.equal(result['00NA00000000001'].targetId, '00NB00000000001');
});

test('changeSetPage recognises the add and detail pages', () => {
  assert.equal(changeSetPage('https://x.my.salesforce.com/p/mfpkg/AddToPackageFromChangeMgmtUi?id=0A2A0&entityType=ApexClass'), 'add');
  assert.equal(changeSetPage('https://x.my.salesforce-setup.com/changemgmt/outboundChangeSetDetailPage.apexp?id=0A2A0'), 'outbound');
  assert.equal(changeSetPage('https://x.my.salesforce.com/changemgmt/inboundChangeSetDetailPage.apexp?id=0A3A0'), 'inbound');
  assert.equal(changeSetPage('https://x.lightning.force.com/lightning/setup/OutboundChangeSet/home'), null);
  assert.equal(changeSetPage('https://x.my.salesforce-setup.com/00X?setupid=CommunicationTemplatesEmail&isdtp=p1'), 'emailTemplates');
  assert.equal(changeSetPage('https://x.my.salesforce.com/00XgK00000Uo9bb?setupid=CommunicationTemplatesEmail'), null);
  assert.equal(changeSetPage('https://x.my.salesforce-setup.com/01W?setupid=WorkflowEmails&isdtp=p1'), 'emailAlerts');
  assert.equal(changeSetPage('https://x.my.salesforce.com/01WgK000000yKK1?setupid=WorkflowEmails'), null);
});

test('email alert list (/01W): row ids from the edit link and its pager', () => {
  assert.equal(componentIdFrom({ hrefs: ['/01WgK000000yKK1/e?retURL=%2F01W%3Fsetupid%3DWorkflowEmails', '/setup/own/deleteredirect.jsp?delID=01WgK000000yKK1'] }), '01WgK000000yKK1');
  const p = pagerFrom(['/01W?setupid=WorkflowEmails&lsc=0', '/01W?setupid=WorkflowEmails&lsr=25&rowsperpage=25'], 'https://x.my.salesforce-setup.com/01W?setupid=WorkflowEmails&isdtp=p1');
  assert.equal(p.rowsPerPage, 25);
  assert.match(p.base, /\/01W\?.*lsr=25/);
});

test('componentIdFrom prefers the checkbox and skips change set ids', () => {
  assert.equal(componentIdFrom({ checkbox: '01pA00000000001AAA' }), '01pA00000000001AAA');
  assert.equal(componentIdFrom({ checkbox: 'on', hrefs: ['/changemgmt/x?id=0A2A00000000001', '/01pA00000000002'] }), '01pA00000000002');
  assert.equal(componentIdFrom({ hrefs: ['/lightning/setup/ApexClasses/page?address=%2F01pA00000000003'] }), null);
  assert.equal(componentIdFrom({ hrefs: ['/setup/own/entity.jsp?id=00NA00000000004&retURL=x'] }), '00NA00000000004');
  assert.equal(componentIdFrom({ hrefs: ['javascript:void(0)', '#'] }), null);
  // Classic email templates: javascript:srcUp('…') links, edit link ends in /e, author links are users.
  assert.equal(componentIdFrom({ hrefs: ["javascript:srcUp(%27%2F00XgK00000Uo9bb%2Fe%3Fsetupid%3DCommunicationTemplatesEmail%26isdtp%3Dp1%27);"] }), '00XgK00000Uo9bb');
  assert.equal(componentIdFrom({ hrefs: ["javascript:srcUp('/005gK00008G7T4D?isdtp=p1');", "javascript:srcUp('/00XgK00000Uo9bb?isdtp=p1');"] }), '00XgK00000Uo9bb');
});

test('listTotal reads "1-25 of 120" style counts', () => {
  assert.equal(listTotal('Records 1-25 of 120  Previous Page | Next Page'), 120);
  assert.equal(listTotal('1-250 of 1,234'), 1234);
  assert.equal(listTotal('1 - 25 / 87 kayıt'), 87);
  assert.equal(listTotal('A | B | C | Diğer | Tümü'), null);
  assert.equal(listTotal('30-10 of 5'), null);
});

test('pagerFrom finds the list pager link, keeping its parameters (component type)', () => {
  const page = 'https://x.sandbox.my.salesforce-setup.com/p/mfpkg/AddToPackageFromChangeMgmtUi?isdtp=p1&id=0A2A0';
  const p = pagerFrom(['javascript:void(0)', '/00NA0000000001', '/p/mfpkg/AddToPackageFromChangeMgmtUi?id=0A2A0&entityType=CustomField&lsr=250&rowsperpage=250&isdtp=p1'], page);
  assert.equal(p.rowsPerPage, 250);
  assert.equal(new URL(p.base).searchParams.get('entityType'), 'CustomField');
  assert.equal(new URL(pageAt(p.base, 500)).searchParams.get('lsr'), '500');
  // Wrapped in a javascript: navigation call, URL-encoded.
  const js = pagerFrom(["javascript:srcUp(%27%2Fp%2Fmfpkg%2FAddToPackageFromChangeMgmtUi%3Fid%3D0A2A0%26lsr%3D25%27);"], page);
  assert.equal(new URL(js.base).searchParams.get('lsr'), '25');
  assert.equal(js.rowsPerPage, null);
  assert.equal(pagerFrom(['/p/mfpkg/AddToPackageFromChangeMgmtUi?id=0A2A0', '/home?lsr=25'], page), null);
  // Email templates: the pager link leaves out the folder; it comes from the page URL or the folder picker.
  const et = 'https://x.my.salesforce-setup.com/00X?isdtp=p1&setupid=CommunicationTemplatesEmail&fcf=00lA0&lsr=25';
  const next = "javascript:srcSelf(%27%2F00X%3Fsetupid%3DCommunicationTemplatesEmail%26isdtp%3Dp1%26lsr%3D50%27);";
  const q = new URL(pagerFrom([next], et).base).searchParams;
  assert.equal(q.get('fcf'), '00lA0');
  assert.equal(q.get('lsr'), '50');
  assert.equal(new URL(pagerFrom([next], et, { fcf: '005B0' }).base).searchParams.get('fcf'), '005B0');
});

test('newerSide', () => {
  assert.equal(newerSide('2026-10-02T00:00:00Z', '2026-10-01T00:00:00Z'), 'source');
  assert.equal(newerSide('2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z'), 'target');
  assert.equal(newerSide('2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'), null);
  assert.equal(newerSide(null, '2026-10-01T00:00:00Z'), null);
});

const ROWS = [
  { index: 0, id: '01p1', text: 'AccountService Apex Class', cells: ['', 'AccountService'], info: { name: 'AccountService', by: 'Ayşe Işık', modified: '2026-10-01', type: 'Apex Sınıfı' }, compare: { status: 'same' } },
  { index: 1, id: '01p2', text: 'InvoiceBatch Apex Class', cells: ['', 'InvoiceBatch'], info: { name: 'InvoiceBatch', by: 'Can', modified: '2026-10-03', type: 'Apex Sınıfı' }, compare: { status: 'missing' } },
  { index: 2, id: 'xx', text: 'Mystery', cells: ['', 'Mystery'], info: null },
];

test('filterRows searches text, API name and modifier (Turkish-insensitive) and status', () => {
  assert.deepEqual(filterRows(ROWS, 'IŞIK').map((r) => r.index), [0]);
  assert.deepEqual(filterRows(ROWS, 'INVOICE batch').map((r) => r.index), [1]);
  assert.deepEqual(filterRows(ROWS, '', 'missing').map((r) => r.index), [1]);
  assert.equal(filterRows(ROWS, '').length, 3);
});

test('sortRows keeps empty values last in both directions', () => {
  assert.deepEqual(sortRows(ROWS, 'modified', 'desc').map((r) => r.index), [1, 0, 2]);
  assert.deepEqual(sortRows(ROWS, 'modified', 'asc').map((r) => r.index), [0, 1, 2]);
  assert.deepEqual(sortRows(ROWS, 1, 'asc').map((r) => r.index), [0, 1, 2]);
  assert.deepEqual(sortRows(ROWS, 'status', 'asc').map((r) => r.index), [1, 0, 2]);
});

test('dateColumnKeys turns Salesforce date cells into sortable keys', () => {
  assert.deepEqual(dateColumnKeys(['16.11.2026 14:05', '02.12.2025 09:00', '']), ['2026-11-16T14:05:00', '2025-12-02T09:00:00', '']);
  assert.deepEqual(dateColumnKeys(['11/16/2026, 2:05 PM', '12/2/2025 12:10 AM']), ['2026-11-16T14:05:00', '2025-12-02T00:10:00']);
  assert.deepEqual(dateColumnKeys(['16/11/2026', '02/12/2025']), ['2026-11-16T00:00:00', '2025-12-02T00:00:00']);
  assert.deepEqual(dateColumnKeys(['2026-11-16', '2025-12-02']), ['2026-11-16T00:00:00', '2025-12-02T00:00:00']);
  assert.equal(dateColumnKeys(['AccountService', '16.11.2026']), null);
  assert.equal(dateColumnKeys(['', '']), null);
});

test('sortRows orders a Salesforce date column by date, not text', () => {
  const rows = ['02.12.2025 09:00', '16.11.2026 14:05', '15.01.2026 10:00'].map((d, index) => ({ index, cells: ['', d] }));
  assert.deepEqual(sortRows(rows, 1, 'desc').map((r) => r.index), [1, 2, 0]);
  assert.deepEqual(sortRows(rows, 1, 'asc').map((r) => r.index), [0, 2, 1]);
});

test('statusCounts and orgLabel', () => {
  assert.deepEqual(statusCounts(ROWS), { all: 3, same: 1, missing: 1 });
  const orgs = [{ apiHost: 'acme.my.salesforce.com', name: 'Acme' }, { apiHost: 'acme--uat.sandbox.my.salesforce.com', name: 'Acme', isSandbox: true }, { apiHost: 'dev.my.salesforce.com', name: 'Dev' }];
  assert.equal(orgLabel(orgs[1], orgs), 'Acme (acme--uat) · sandbox');
  assert.equal(orgLabel(orgs[2], orgs), 'Dev');
});

test('toTemplate and searchTemplates find templates in every folder, newest first', () => {
  const t = (Id, Name, FolderName, LastModifiedDate, extra = {}) => toTemplate({ Id, Name, DeveloperName: Name.replace(/\W/g, ''), NamespacePrefix: null, FolderId: '00lA0000000001A', FolderName, TemplateType: 'html', Subject: null, IsActive: true, LastModifiedDate, LastModifiedBy: { Name: 'Ayşe' }, ...extra });
  const list = [
    t('00XA00000000001', 'Sipariş Onayı', 'Satış', '2026-10-01T00:00:00.000+0000'),
    t('00XA00000000002', 'Invoice Reminder', 'Finans', '2026-11-01T00:00:00.000+0000', { Subject: 'Fatura hatırlatma' }),
    t('00XA00000000003', 'Sipariş İptali', 'Satış', '2026-11-05T00:00:00.000+0000', { IsActive: false }),
  ];
  assert.equal(list[2].active, false);
  assert.equal(list[0].apiName, 'SiparişOnayı'.replace(/\W/g, ''));
  assert.deepEqual(searchTemplates(list, 'SİPARİŞ').items.map((x) => x.id), ['00XA00000000003', '00XA00000000001']);
  assert.deepEqual(searchTemplates(list, 'fatura').items.map((x) => x.id), ['00XA00000000002']);
  assert.deepEqual(searchTemplates(list, 'satış iptal').items.map((x) => x.id), ['00XA00000000003']);
  assert.equal(searchTemplates(list, 'sipariş', { exclude: new Set(['00XA00000000001']) }).total, 1);
  assert.equal(searchTemplates(list, '  ').total, 0);
  assert.equal(searchTemplates(list, 'a', { limit: 1 }).items.length, 1);
});

test('templateLinks only builds Setup links from real ids', () => {
  assert.deepEqual(templateLinks({ id: '00XA00000000001', folderId: '00lA00000000001' }), {
    template: '/00XA00000000001?setupid=CommunicationTemplatesEmail&isdtp=p1',
    folder: '/00X?setupid=CommunicationTemplatesEmail&isdtp=p1&fcf=00lA00000000001',
  });
  assert.deepEqual(templateLinks({ id: 'javascript:alert(1)', folderId: null }), { template: null, folder: null });
});

test('changedBetween queries every type in the range, skips managed components and reports failures', async () => {
  const { changedBetween } = await import('../src/lib/changeSet.js');
  const soql = [];
  const rec = (Id, extra) => ({ Id, LastModifiedDate: '2026-11-10T10:00:00.000+0000', LastModifiedBy: { Name: 'Ayşe' }, NamespacePrefix: null, ...extra });
  const answer = async (q) => {
    soql.push(q);
    if (/FROM ApexClass/.test(q)) return [rec('01pA00000000001', { Name: 'Old', LastModifiedDate: '2026-11-02T10:00:00.000+0000' }), rec('01pA00000000002', { Name: 'New' })];
    if (/FROM Flow WHERE/.test(q)) return [{ DefinitionId: '300A00000000001' }];
    if (/FROM FlowDefinition WHERE Id IN/.test(q)) return [rec('300A00000000001', { DeveloperName: 'My_Flow', LatestVersion: { LastModifiedDate: '2026-11-12T00:00:00.000+0000', LastModifiedBy: { Name: 'Can' } } })];
    if (/FROM CustomTab/.test(q)) throw new Error('boom');
    return [];
  };
  const client = { query: answer, toolingQuery: answer };
  const r = await changedBetween(client, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-15T00:00:00.000Z' });
  assert.deepEqual(r.items.map((i) => i.name), ['My_Flow', 'New', 'Old']);
  assert.equal(r.items[0].by, 'Can');
  assert.deepEqual(r.errors, [{ type: 'Sekme', message: 'boom' }]);
  const apex = soql.find((q) => /FROM ApexClass/.test(q));
  assert.match(apex, /LastModifiedDate >= 2026-11-01T00:00:00.000Z AND LastModifiedDate < 2026-11-15T00:00:00.000Z AND NamespacePrefix = null/);
  assert.doesNotMatch(soql.find((q) => /FROM Group/.test(q)), /NamespacePrefix/);
  assert.match(soql.find((q) => /FROM PermissionSet/.test(q)), /AND IsOwnedByProfile = false ORDER BY/);
  assert.doesNotMatch(soql.find((q) => /FROM FlexiPage/.test(q)), /LastModifiedBy/);
  await assert.rejects(changedBetween(client, { from: "2026-11-01' OR", to: 'x' }), /Geçersiz/);
});

test('rangeFromInputs makes an inclusive local-day range and filterRows applies it', () => {
  const r = rangeFromInputs('2026-10-01', '2026-10-02');
  assert.equal(r.from, new Date(2026, 9, 1).toISOString());
  assert.equal(r.to, new Date(2026, 9, 3).toISOString());
  assert.equal(rangeFromInputs('', ''), null);
  assert.equal(rangeFromInputs('2026-10-05', '2026-10-01'), null);
  assert.deepEqual(rangeFromInputs('', '2026-10-01'), { from: null, to: new Date(2026, 9, 2).toISOString() });
  const rows = [
    { index: 0, text: 'a', info: { modified: new Date(2026, 9, 1, 12).toISOString(), by: 'Ayşe Işık' } },
    { index: 1, text: 'b', info: { modified: new Date(2026, 9, 3, 0, 30).toISOString(), by: 'Can' } },
    { index: 2, text: 'c', info: null },
  ];
  assert.deepEqual(filterRows(rows, '', 'all', r).map((x) => x.index), [0]);
  assert.deepEqual(filterRows(rows, '', 'all', { ...rangeFromInputs('2026-10-01', ''), by: '' }).map((x) => x.index), [0, 1]);
  assert.deepEqual(filterRows(rows, '', 'all', { by: 'IŞIK' }).map((x) => x.index), [0]);
  assert.equal(filterRows(rows, '', 'all', null).length, 3);
});

test('scanRows marks components already in the list and filters by modifier', () => {
  const items = [
    { id: '01pA00000000001AAA', type: 'Apex Sınıfı', name: 'A', by: 'Ayşe Işık', modified: '2026-11-10' },
    { id: '01pA00000000002AAA', type: 'Apex Sınıfı', name: 'B', by: 'Can', modified: '2026-11-09' },
    { id: '00NA00000000003AAA', type: 'Alan', name: 'Account.C__c', by: 'Ayşe Işık', modified: '2026-11-08' },
  ];
  const r = scanRows(items, { listed: ['01pA00000000001'] });
  assert.equal(r.total, 3);
  assert.equal(r.missing, 2);
  assert.deepEqual(r.rows.map((x) => x.listed), [true, false, false]);
  // Components already in the change set are left out (detail page: its list; add page: remembered ids).
  const inSet = scanRows(items, { inSet: ['01pA00000000001AAA'], listed: ['01pA00000000002'] });
  assert.deepEqual(inSet.rows.map((x) => x.name), ['B', 'Account.C__c']);
  assert.equal(inSet.total, 3);
  assert.equal(inSet.inSetCount, 1);
  assert.equal(inSet.missing, 1);
  assert.equal(scanRows(items, { inSet: ['01pA00000000001'], by: 'ışık' }).inSetCount, 1);
  assert.deepEqual(scanRows(items, { by: 'ışık' }).rows.map((x) => x.name), ['A', 'Account.C__c']);
  const text = scanText(r.rows.slice(0, 2), 'Change set\'te');
  assert.equal(text.split('\n')[1], "Apex Sınıfı\tA\tAyşe Işık\t2026-11-10\tChange set'te");
  assert.equal(text.split('\n')[2].split('\t')[4], 'Yok');
});

test('entityOptionFor / prefixOfOption map id prefixes to the add page type picker', async () => {
  const { entityOptionFor, prefixOfOption } = await import('../src/content/changeSetData.js');
  const options = [
    { value: 'ApexClass', text: 'Apex Class' }, { value: 'FlowDefinition', text: 'Flow Definition' },
    { value: 'CustomField', text: 'Custom Field' }, { value: 'x1', text: 'Permission Set' },
  ];
  assert.equal(entityOptionFor(options, '01p'), 'ApexClass');
  assert.equal(entityOptionFor(options, '300'), 'FlowDefinition');
  assert.equal(entityOptionFor(options, '0PS'), 'x1');
  assert.equal(entityOptionFor(options, '0CP'), null);
  assert.equal(entityOptionFor(options, 'zzz'), null);
  assert.equal(prefixOfOption({ value: 'CustomField', text: 'Özel Alan' }), '00N');
  assert.equal(prefixOfOption({ value: 'x1', text: 'permission set' }), '0PS');
  assert.equal(prefixOfOption({ value: '', text: '--None--' }), null);
});

test('add queue: change set id, grouping and reconciling with the change set', async () => {
  const { changeSetIdOf, makeQueue, queueGroups, reconcileQueue } = await import('../src/content/changeSetData.js');
  assert.equal(changeSetIdOf('https://x/p/mfpkg/AddToPackageFromChangeMgmtUi?id=0A2A00000000001AAA&isdtp=p1'), '0A2A00000000001');
  assert.equal(changeSetIdOf('https://x/00X?id=00XA00000000001'), null);
  assert.equal(changeSetIdOf('nope'), null);
  const q = makeQueue('0A2A00000000001', [
    { id: '01pA00000000001AAA', type: 'Apex Sınıfı', name: 'A' },
    { id: '300A00000000001AAA', type: 'Flow', name: 'F' },
    { id: '01pA00000000002', type: 'Apex Sınıfı', name: 'B' },
    { id: '01pA00000000001', type: 'Apex Sınıfı', name: 'A again' },
    { id: 'bad', name: 'x' },
  ]);
  assert.deepEqual(q.items.map((i) => i.id), ['01pA00000000001', '300A00000000001', '01pA00000000002']);
  assert.deepEqual(queueGroups(q).map((g) => [g.prefix, g.items.length]), [['01p', 2], ['300', 1]]);
  const r = reconcileQueue(q, ['01pA00000000001AAA', null]);
  assert.equal(r.done, 1);
  assert.deepEqual(r.queue.items.map((i) => i.name), ['F', 'B']);
  assert.equal(r.queue.cs, '0A2A00000000001');
});

test('changeSetIdFrom falls back to form actions, hidden inputs and links', async () => {
  const { changeSetIdFrom } = await import('../src/content/changeSetData.js');
  const page = 'https://x/p/mfpkg/AddToPackageFromChangeMgmtUi';
  assert.equal(changeSetIdFrom(`${page}?id=0A2A00000000001AAA`, []), '0A2A00000000001');
  assert.equal(changeSetIdFrom(page, ['/p/mfpkg/AddToPackageFromChangeMgmtUi?id=0A2A00000000002', 'x']), '0A2A00000000002');
  assert.equal(changeSetIdFrom(page, [null, '0A2A00000000003AAA']), '0A2A00000000003');
  assert.equal(changeSetIdFrom(page, ['javascript:srcUp(%27%2Fchangemgmt%2FoutboundChangeSetDetailPage.apexp%3Fid%3D0A2A00000000004%27)']), '0A2A00000000004');
  assert.equal(changeSetIdFrom(page, ['/01pA00000000001', 'X0A2A00000000005']), null);
});

test('auto add: stalled submits, skipped items and the add button', async () => {
  const { makeQueue, reconcileQueue, skipQueued, addButtonIndex } = await import('../src/content/changeSetData.js');
  let q = makeQueue('*', [{ id: '01pA00000000001', type: 'Apex', name: 'A' }, { id: '01pA00000000002', type: 'Apex', name: 'B' }, { id: '0CPA00000000001', type: 'CP', name: 'C' }]);
  q = { ...q, lastSubmit: { prefix: '01p', ids: ['01pA00000000001'] } };
  let r = reconcileQueue(q, ['01pA00000000001AAA']);
  assert.equal(r.stalled, false);
  assert.equal(r.queue.added, 1);
  assert.equal(r.queue.lastSubmit, null);
  r = reconcileQueue({ ...r.queue, lastSubmit: { prefix: '01p', ids: ['01pA00000000002'] } }, ['01pA00000000001']);
  assert.equal(r.stalled, true);
  assert.equal(r.done, 0);
  const s = skipQueued(r.queue, ['0CPA00000000001'], 'tür listede yok');
  assert.deepEqual(s.items.map((i) => i.name), ['B']);
  assert.deepEqual(s.skipped, [{ type: 'CP', name: 'C', reason: 'tür listede yok' }]);
  assert.equal(addButtonIndex(['Cancel', ' Add To Change Set ']), 1);
  assert.equal(addButtonIndex(['İptal', "Change Set'e Ekle"]), 1);
  assert.equal(addButtonIndex(['Cancel', 'Add']), 1);
  assert.equal(addButtonIndex(['Cancel', 'Remove']), -1);
});

// --- Custom metadata records (per-type key prefixes m00, m01…) ----------------------------------
import { cmdtTypes, dynamicTypes } from '../src/lib/changeSet.js';

const GLOBALS = [
  { name: 'Account', keyPrefix: '001', label: 'Account', labelPlural: 'Accounts' },
  { name: 'RecordWriteTarget__mdt', keyPrefix: 'm00', label: 'Record Write Target', labelPlural: 'Record Write Targets' },
  { name: 'acme__Setting__mdt', keyPrefix: 'm01', label: 'Setting', labelPlural: 'Settings' },
  { name: 'NoPrefix__mdt', keyPrefix: null, label: 'x' },
];

test('cmdtTypes: describeGlobal\'daki __mdt nesneleri, önekleri ve package.xml adları', () => {
  const types = cmdtTypes(GLOBALS);
  assert.deepEqual(Object.keys(types), ['m00', 'm01']);
  const ty = types.m00;
  assert.equal(ty.sobject, 'RecordWriteTarget__mdt');
  assert.equal(ty.date, 'SystemModstamp');
  assert.equal(ty.packageType, 'CustomMetadata');
  assert.deepEqual(ty.entityNames, ['RecordWriteTarget__mdt', 'RecordWriteTarget', 'Record Write Target', 'Record Write Targets']);
  assert.equal(describeRecord(ty, { DeveloperName: 'Contact', NamespacePrefix: null }).name, 'RecordWriteTarget.Contact');
  assert.equal(describeRecord(types.m01, { DeveloperName: 'Main', NamespacePrefix: null }).name, 'acme__Setting.Main');
  assert.equal(describeRecord(types.m01, { DeveloperName: 'Main', NamespacePrefix: 'acme' }).name, 'acme__Setting.acme__Main');
  assert.deepEqual(lastModified(ty, { SystemModstamp: '2026-11-19T09:38:32.000+0000' }), { modified: '2026-11-19T09:38:32.000+0000', by: null });
});

test('dynamicTypes: describeGlobal yoksa boş', async () => {
  assert.deepEqual(await dynamicTypes({}), {});
  assert.deepEqual(Object.keys(await dynamicTypes({ describeGlobal: async () => GLOBALS })), ['m00', 'm01']);
});

test('changedBetween: custom metadata kayıtları SystemModstamp ile taranır', async () => {
  const { changedBetween } = await import('../src/lib/changeSet.js');
  const soql = [];
  const answer = async (q) => {
    soql.push(q);
    if (/FROM RecordWriteTarget__mdt/.test(q)) return [{ Id: 'm00A00000000001AAA', DeveloperName: 'Contact', NamespacePrefix: null, SystemModstamp: '2026-11-10T09:00:00.000+0000' }];
    return [];
  };
  const client = { query: answer, toolingQuery: answer, describeGlobal: async () => GLOBALS };
  const r = await changedBetween(client, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-15T00:00:00.000Z' });
  const item = r.items.find((i) => i.prefix === 'm00');
  assert.equal(item.name, 'RecordWriteTarget.Contact');
  assert.equal(item.type, 'Custom Metadata Kaydı');
  assert.equal(item.by, null);
  assert.deepEqual(item.entityNames, ['RecordWriteTarget__mdt', 'RecordWriteTarget', 'Record Write Target', 'Record Write Targets']);
  const q = soql.find((x) => /FROM RecordWriteTarget__mdt/.test(x));
  assert.match(q, /SELECT Id, DeveloperName, SystemModstamp, NamespacePrefix FROM RecordWriteTarget__mdt WHERE SystemModstamp >= 2026-11-01T00:00:00.000Z AND SystemModstamp < 2026-11-15T00:00:00.000Z AND NamespacePrefix = null ORDER BY SystemModstamp DESC/);
  assert.doesNotMatch(q, /LastModified/);
  assert.ok(soql.some((x) => /FROM acme__Setting__mdt/.test(x)));
  assert.deepEqual(r.errors, []);
});

test('componentInfo: custom metadata kayıt Id\'leri describeGlobal öneklerinden çözülür', async () => {
  const answer = async (q) => (/FROM RecordWriteTarget__mdt WHERE Id IN/.test(q)
    ? [{ Id: 'm00A00000000001AAA', DeveloperName: 'Contact', NamespacePrefix: null, SystemModstamp: '2026-11-10T09:00:00.000+0000' }] : []);
  const client = { query: answer, toolingQuery: answer, describeGlobal: async () => GLOBALS };
  const r = await componentInfo(client, ['m00A00000000001AAA', 'a01A00000000001']);
  assert.deepEqual(r.items.map((i) => i.name), ['RecordWriteTarget.Contact']);
  assert.deepEqual(r.unsupported, ['a01']);
});

test('custom metadata türü: Add sayfası tür seçicisi kayıtlı adlarla eşleşir, sıra adları taşır', async () => {
  const { entityOptionFor, prefixOfOption, registerEntityNames, makeQueue, queueGroups } = await import('../src/content/changeSetData.js');
  const options = [{ value: 'ApexClass', text: 'Apex Class' }, { value: 'RecordWriteTarget__mdt', text: 'Record Write Target' }];
  assert.equal(entityOptionFor(options, 'm00'), null);
  const q = makeQueue('0A2A00000000001', [{ id: 'm00A00000000001AAA', type: 'Custom Metadata Kaydı', name: 'RecordWriteTarget.Contact', entityNames: ['RecordWriteTarget__mdt', 'Record Write Target'] }]);
  assert.deepEqual(q.items[0].entityNames, ['RecordWriteTarget__mdt', 'Record Write Target']);
  for (const g of queueGroups(q)) registerEntityNames(g.prefix, g.items[0].entityNames);
  assert.equal(entityOptionFor(options, 'm00'), 'RecordWriteTarget__mdt');
  assert.equal(entityOptionFor([{ value: 'x9', text: 'Record Write Target' }], 'm00'), 'x9');
  assert.equal(prefixOfOption({ value: 'RecordWriteTarget__mdt', text: '' }), 'm00');
  assert.equal(entityOptionFor(options, '01p'), 'ApexClass');
});

test('auto add loop guards: type switch attempts and returning to the add page after a submit', async () => {
  const { makeQueue, noteSwitch, switchExhausted, resolveSubmitOnAddPage, MAX_TYPE_SWITCHES } = await import('../src/content/changeSetData.js');
  let q = makeQueue('*', [{ id: '01pA00000000001', type: 'Apex', name: 'A' }, { id: '01pA00000000002', type: 'Apex', name: 'B' }, { id: '0CPA00000000001', type: 'CP', name: 'C' }]);
  assert.equal(switchExhausted(q, '0CP'), false);
  for (let i = 0; i < MAX_TYPE_SWITCHES; i++) q = noteSwitch(q, '0CP');
  assert.equal(switchExhausted(q, '0CP'), true);
  assert.equal(switchExhausted(q, '01p'), false);
  assert.equal(q.steps, MAX_TYPE_SWITCHES); // switches count toward the run's step limit
  // Survives a save/load round trip (localStorage JSON).
  assert.equal(switchExhausted(JSON.parse(JSON.stringify(q)), '0CP'), true);

  const sent = { ...q, lastSubmit: { prefix: '01p', ids: ['01pA00000000001'] } };
  // Submitted row still offered: stop instead of pressing again.
  let r = resolveSubmitOnAddPage(sent, '01p', ['01pA00000000001AAA', '01pA00000000002AAA']);
  assert.equal(r.stop, true);
  assert.deepEqual(r.still, ['01pA00000000001']);
  assert.equal(r.queue.lastSubmit, null);
  // Submitted row left the list: counted as added.
  r = resolveSubmitOnAddPage(sent, '01p', ['01pA00000000002AAA', null]);
  assert.equal(r.stop, false);
  assert.equal(r.added, 1);
  assert.equal(r.queue.added, 1);
  assert.deepEqual(r.queue.items.map((i) => i.name), ['B', 'C']);
  // Another type listed: nothing to check, items stay.
  r = resolveSubmitOnAddPage(sent, '0CP', []);
  assert.equal(r.stop, false);
  assert.equal(r.queue.items.length, 3);
  assert.equal(r.queue.lastSubmit, null);
  // No submit pending.
  assert.equal(resolveSubmitOnAddPage(q, '01p', []).queue, q);
});

test('email alerts (WorkflowAlert, 01W): scanned, named Object.Alert, opened on the add page, in package.xml and deps', async () => {
  const { entityOptionFor, prefixOfOption } = await import('../src/content/changeSetData.js');
  const { PACKAGE_TYPES } = await import('../src/lib/changes.js');
  const { depPrefix, MANUAL_TYPES } = await import('../src/lib/csDependencies.js');
  const ty = CS_TYPES['01W'];
  assert.equal(ty.sobject, 'WorkflowAlert');
  assert.equal(ty.tooling, true);
  assert.equal(describeRecord(ty, { DeveloperName: 'Welcome', EntityDefinition: { QualifiedApiName: 'Account' } }).name, 'Account.Welcome');
  assert.equal(entityOptionFor([{ value: 'ApexClass', text: 'Apex Class' }, { value: 'WorkflowAlert', text: 'Email Alert' }], '01W'), 'WorkflowAlert');
  assert.equal(entityOptionFor([{ value: 'x9', text: 'Email Alert' }], '01W'), 'x9');
  assert.equal(prefixOfOption({ value: 'x9', text: 'Email Alert' }), '01W');
  assert.equal(PACKAGE_TYPES['01W'], 'WorkflowAlert');
  assert.equal(depPrefix('WorkflowAlert', '01WA00000000001AAA'), '01W');
  assert.equal(MANUAL_TYPES.has('WorkflowAlert'), false);
});

test('changedBetween scans email alerts with their object', async () => {
  const { changedBetween } = await import('../src/lib/changeSet.js');
  const seen = [];
  const client = {
    query: async () => [],
    toolingQuery: async (soql) => {
      seen.push(soql);
      return /FROM WorkflowAlert/.test(soql)
        ? [{ Id: '01WA00000000001AAA', DeveloperName: 'Welcome', LastModifiedDate: '2026-12-01T10:00:00.000Z', LastModifiedBy: { Name: 'Ayşe' }, EntityDefinition: { QualifiedApiName: 'Account' } }]
        : [];
    },
    describeGlobal: async () => ({ sobjects: [] }),
  };
  const res = await changedBetween(client, { from: '2026-11-01T00:00:00.000Z', to: '2026-12-31T00:00:00.000Z' });
  const soql = seen.find((q) => /FROM WorkflowAlert/.test(q));
  assert.match(soql, /EntityDefinition\.QualifiedApiName/);
  assert.match(soql, /LastModifiedDate >= /);
  const alert = res.items.find((i) => i.id.startsWith('01W'));
  assert.equal(alert.name, 'Account.Welcome');
  assert.equal(alert.by, 'Ayşe');
});
