import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkIds, inList, dependencyQuery, dependencyQueries, dependencyRows, groupByType, isTruncated, MCD_ROW_CAP,
  setupPath, isRecordId, ownerQueries, ownerName, customObjectApiName, fieldApiName, joinCustomFields,
  withReferences, filledCountQuery, inactiveFlows, assignmentCountQueries, countMap, unassignedPermissionSets, ownPermissionSets,
  filterItems, pickerType, typeLabel, id15,
} from '../src/lib/dependencies.js';

const dep = (from, fromType, to, toType, extra = {}) => ({
  MetadataComponentId: from, MetadataComponentName: `${fromType}:${from}`, MetadataComponentType: fromType, MetadataComponentNamespace: null,
  RefMetadataComponentId: to, RefMetadataComponentName: `${toType}:${to}`, RefMetadataComponentType: toType, RefMetadataComponentNamespace: null,
  ...extra,
});

test('chunkIds dedupes and respects item and length caps', () => {
  const ids = Array.from({ length: 400 }, (_, i) => `00N${String(i).padStart(15, '0')}`);
  const chunks = chunkIds([...ids, ids[0], null], { maxItems: 150 });
  assert.deepEqual(chunks.map((c) => c.length), [150, 150, 100]);
  const byLen = chunkIds(ids, { maxItems: 1000, maxChars: 230 });
  assert.ok(byLen.every((c) => inList(c).length <= 230 + 2));
  assert.equal(byLen.flat().length, 400);
  assert.deepEqual(chunkIds([]), []);
});

test('dependencyQuery escapes ids and picks the direction field', () => {
  assert.match(dependencyQuery('usedBy', ["00N'x"]), /WHERE RefMetadataComponentId IN \('00N\\'x'\)$/);
  assert.match(dependencyQuery('uses', ['01p1']), /WHERE MetadataComponentId IN \('01p1'\)$/);
  assert.equal(dependencyQueries('usedBy', Array.from({ length: 301 }, (_, i) => `id${i}`)).length, 3);
});

test('dependencyRows returns the other side, deduplicated by 15-char id', () => {
  const recs = [
    dep('01pAAAAAAAAAAAAAAA', 'ApexClass', '00NBBBBBBBBBBBBBBB', 'CustomField'),
    dep('01pAAAAAAAAAAAA', 'ApexClass', '00NBBBBBBBBBBBBBBB', 'CustomField', { MetadataComponentName: 'ApexClass:01pAAAAAAAAAAAAAAA' }),
    dep('00hCCCCCCCCCCCCCCC', 'Layout', '00NBBBBBBBBBBBBBBB', 'CustomField'),
  ];
  const usedBy = dependencyRows(recs, 'usedBy');
  assert.equal(usedBy.length, 2);
  assert.deepEqual(usedBy.map((r) => r.type).sort(), ['ApexClass', 'Layout']);
  const uses = dependencyRows(recs, 'uses');
  assert.equal(uses.length, 1);
  assert.equal(uses[0].type, 'CustomField');
});

test('groupByType sorts groups by count and rows by name', () => {
  const groups = groupByType([
    { id: '1', name: 'b', type: 'ApexClass' }, { id: '2', name: 'a', type: 'ApexClass' }, { id: '3', name: 'L', type: 'Layout' },
  ]);
  assert.equal(groups[0].type, 'ApexClass');
  assert.equal(groups[0].count, 2);
  assert.deepEqual(groups[0].rows.map((r) => r.name), ['a', 'b']);
  assert.equal(groups[0].label, 'Apex sınıfı');
  assert.equal(typeLabel('SomethingNew'), 'SomethingNew');
});

test('isTruncated flags the row cap', () => {
  assert.equal(isTruncated(new Array(MCD_ROW_CAP)), true);
  assert.equal(isTruncated(new Array(10)), false);
});

test('setupPath builds links only where reliable', () => {
  assert.equal(setupPath('ApexClass', '01pgK00000I20WDQAZ'), '/lightning/setup/ApexClasses/page?address=%2F01pgK00000I20WDQAZ');
  assert.equal(setupPath('CustomField', '00NgK00004vVlPZUA0'), null);
  assert.equal(setupPath('CustomField', '00NgK00004vVlPZUA0', { object: 'Account' }),
    '/lightning/setup/ObjectManager/Account/FieldsAndRelationships/00NgK00004vVlPZUA0/view');
  assert.equal(setupPath('Flow', '301gK00001qUTm6QAG'), '/builder_platform_interaction/flowBuilder.app?flowId=301gK00001qUTm6QAG');
  assert.equal(setupPath('Flow', '300gK00001XG7JnQAL'), null);
  assert.equal(setupPath('Flow', '300gK00001XG7JnQAL', { versionId: '301gK00001qUTm6QAG' }), '/builder_platform_interaction/flowBuilder.app?flowId=301gK00001qUTm6QAG');
  assert.equal(setupPath('StandardEntity', 'Account'), null);
  assert.equal(setupPath('User', 'User'), null);
  assert.equal(setupPath('ApexClass', '000000000000000AAA'), null);
  assert.equal(setupPath('Mystery', '01pgK00000I20WDQAZ'), null);
  assert.equal(isRecordId('Account'), false);
});

test('owner lookups resolve custom object ids to API names', () => {
  assert.equal(ownerQueries('CustomField', ['00NgK00004vVlPZUA0', 'Account']).length, 1);
  assert.match(ownerQueries('Layout', ['00hgK00000KdlK3QAJ'])[0], /FROM Layout WHERE Id IN \('00hgK00000KdlK3QAJ'\)/);
  assert.deepEqual(ownerQueries('ApexClass', ['01p']), []);
  const cos = [{ Id: '01IgK000007mgqXUAQ', DeveloperName: 'Book', NamespacePrefix: null }, { Id: '01IgK000007mgqYUAQ', DeveloperName: 'Cfg', NamespacePrefix: 'ns' }];
  assert.equal(ownerName('Account', cos), 'Account');
  assert.equal(ownerName('01IgK000007mgqX', cos), 'Book__c');
  assert.equal(ownerName('01IgK000007mgqYUAQ', cos, ['ns__Cfg__mdt']), 'ns__Cfg__mdt');
  assert.equal(ownerName('01IgK00000ZZZZZ', cos), null);
  assert.equal(customObjectApiName({ DeveloperName: 'Evt', NamespacePrefix: null }, ['Evt__e']), 'Evt__e');
  assert.equal(fieldApiName('Score', 'ns'), 'ns__Score__c');
  assert.equal(id15('00NgK00004vVlPZUA0'), '00NgK00004vVlPZ');
});

test('joinCustomFields + withReferences find unreferenced fields', () => {
  const describe = [
    { name: 'Name', label: 'Ad', type: 'string', custom: false, filterable: true },
    { name: 'Active__c', label: 'Aktif', type: 'picklist', custom: true, filterable: true },
    { name: 'Notes__c', label: 'Notlar', type: 'textarea', custom: true, filterable: false },
    { name: 'pkg__Score__c', label: 'Skor', type: 'double', custom: true, filterable: true, calculated: true },
  ];
  const tooling = [
    { Id: '00NgK00004vVlPZUA0', DeveloperName: 'Active', NamespacePrefix: null, ManageableState: 'unmanaged', CreatedDate: '2026-01-01', LastModifiedBy: { Name: 'A' } },
    { Id: '00NgK00004vVlPaUAK', DeveloperName: 'Notes', NamespacePrefix: null, ManageableState: 'unmanaged' },
    { Id: '00NgK00004vVlPbUAK', DeveloperName: 'Score', NamespacePrefix: 'pkg', ManageableState: 'installed' },
  ];
  const fields = joinCustomFields(describe, tooling);
  assert.deepEqual(fields.map((f) => f.name), ['Active__c', 'Notes__c', 'pkg__Score__c']);
  assert.equal(fields[0].id, '00NgK00004vVlPZUA0');
  assert.equal(fields[0].modifiedBy, 'A');
  assert.equal(fields[2].managed, true);
  assert.equal(fields[2].type, 'double (formül)');
  const refs = withReferences(fields, [
    dep('00hgK00000KdlK3QAJ', 'Layout', '00NgK00004vVlPZ', 'CustomField'),
    dep('00hgK00000KdlK4QAJ', 'Layout', '00NgK00004vVlPZUA0', 'CustomField'),
    dep('00hgK00000KdlK4QAJ', 'Layout', '00NgK00004vVlPZUA0', 'CustomField'),
  ]);
  assert.equal(refs[0].refCount, 2);
  assert.equal(refs[1].refCount, 0);
});

test('filledCountQuery handles checkboxes and unfilterable fields', () => {
  assert.equal(filledCountQuery('Account', { name: 'Active__c', rawType: 'picklist', filterable: true }), 'SELECT COUNT() FROM Account WHERE Active__c != null');
  assert.equal(filledCountQuery('Account', { name: 'Flag__c', rawType: 'boolean', filterable: true }), 'SELECT COUNT() FROM Account WHERE Flag__c = true');
  assert.equal(filledCountQuery('Account', { name: 'Notes__c', rawType: 'textarea', filterable: false }), null);
});

test('inactiveFlows skips active and managed definitions', () => {
  const rows = inactiveFlows([
    { Id: '300A', DeveloperName: 'Old', ActiveVersionId: null, NamespacePrefix: null, LatestVersionId: '301A', LatestVersion: { MasterLabel: 'Eski', VersionNumber: 3 }, LastModifiedBy: { Name: 'X' } },
    { Id: '300B', DeveloperName: 'Live', ActiveVersionId: '301B', NamespacePrefix: null },
    { Id: '300C', DeveloperName: 'Pkg', ActiveVersionId: null, NamespacePrefix: 'pkg' },
  ]);
  assert.deepEqual(rows.map((r) => r.name), ['Old']);
  assert.equal(rows[0].label, 'Eski');
  assert.equal(rows[0].version, 3);
  assert.equal(rows[0].modifiedBy, 'X');
});

test('unassignedPermissionSets uses active counts and handles groups', () => {
  const ps = [
    { Id: '0PS000000000001AAA', Name: 'Used', Label: 'Used', Type: 'Regular' },
    { Id: '0PS000000000002AAA', Name: 'Idle', Label: 'Idle', Type: 'Regular' },
    { Id: '0PS000000000003AAA', Name: 'OnlyInactive', Label: 'Only Inactive', Type: 'Regular' },
    { Id: '0PS000000000004AAA', Name: 'G', Label: 'G', Type: 'Group', PermissionSetGroupId: '0PG000000000001AAA' },
    { Id: '0PS000000000005AAA', Name: 'F', Label: 'F', Type: 'Group', PermissionSetGroupId: '0PG000000000002AAA' },
  ];
  const groups = [
    { Id: '0PG000000000001AAA', DeveloperName: 'MyGroup', MasterLabel: 'My Group', NamespacePrefix: null },
    { Id: '0PG000000000002AAA', DeveloperName: 'ForceGroup', MasterLabel: 'Force', NamespacePrefix: 'force' },
  ];
  const all = countMap([{ PermissionSetId: '0PS000000000001AAA', c: 4 }, { PermissionSetId: '0PS000000000003AAA', c: 2 }]);
  const active = countMap([{ PermissionSetId: '0PS000000000001AAA', c: 3 }]);
  const out = unassignedPermissionSets(ps, groups, all, active);
  assert.deepEqual(out.map((r) => r.name), ['Idle', 'OnlyInactive', 'MyGroup']);
  assert.equal(out[1].assignments, 2);
  assert.equal(out[2].kind, 'group');
  assert.equal(out[2].id, '0PG000000000001AAA');
  assert.equal(ownPermissionSets(ps, groups).length, 4);
  const qs = assignmentCountQueries(Array.from({ length: 160 }, (_, i) => `0PS${i}`));
  assert.equal(qs.length, 2);
  assert.match(qs[0].active, /Assignee\.IsActive = true/);
});

test('filterItems matches every word, Turkish-safe', () => {
  const items = [{ label: 'AccountIdHelper', name: 'AccountIdHelper' }, { label: 'İndirim', name: 'Discount__c' }, { label: 'Other', sub: 'x' }];
  assert.deepEqual(filterItems(items, 'accountid').map((i) => i.label), ['AccountIdHelper']);
  assert.deepEqual(filterItems(items, 'ACCOUNT helper').map((i) => i.label), ['AccountIdHelper']);
  assert.deepEqual(filterItems(items, 'indirim').map((i) => i.label), ['İndirim']);
  assert.equal(filterItems(items, '').length, 3);
  assert.equal(filterItems(items, '', 2).length, 2);
});

test('picker types map tooling rows', () => {
  const flow = pickerType('Flow').item({ Id: '300A', DeveloperName: 'F', NamespacePrefix: 'ns', ActiveVersionId: '301A', LatestVersionId: '301B', LatestVersion: { MasterLabel: 'Akış' } });
  assert.equal(flow.name, 'ns__F');
  assert.equal(flow.label, 'Akış');
  assert.equal(flow.activeVersionId, '301A');
  assert.equal(pickerType('Nope'), null);
  assert.equal(pickerType('ValidationRule').item({ Id: '03d', ValidationName: 'V', EntityDefinition: { QualifiedApiName: 'Account' } }).object, 'Account');
});
