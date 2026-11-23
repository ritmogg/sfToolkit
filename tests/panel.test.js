import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeId, filterObjects, fieldRows, fieldCounts, highlightParts, fold, formatValue, recordTitle, initials, keyLimits, userSetupUrl } from '../src/content/panelData.js';
import { userQuery, canLoginAs, profileSetupUrl, roleSetupUrl } from '../src/lib/users.js';

const SOBJECTS = [
  { name: 'Account', label: 'Account', keyPrefix: '001', queryable: true, layoutable: true },
  { name: 'AccountHistory', label: 'Account History', keyPrefix: null, queryable: true, layoutable: false },
  { name: 'Invoice__c', label: 'Fatura', keyPrefix: 'a01', queryable: true, layoutable: true },
  { name: 'Contact', label: 'Contact', keyPrefix: '003', queryable: true, layoutable: true },
  { name: 'Secret', label: 'Secret', keyPrefix: 'x01', queryable: false, layoutable: true },
];

test('looksLikeId accepts 15/18 char ids with a digit', () => {
  assert.ok(looksLikeId('001gK00000abcde'));
  assert.ok(looksLikeId('001gK00000abcdeQAA'));
  assert.ok(!looksLikeId('AccountHistoryy'));
  assert.ok(!looksLikeId('001'));
});

test('filterObjects ranks exact, prefix, substring; matches labels and key prefixes', () => {
  assert.deepEqual(filterObjects(SOBJECTS, 'account').map((o) => o.name), ['Account', 'AccountHistory']);
  assert.equal(filterObjects([{ name: 'AcceptedEventRelation', label: 'Accepted Event Relation', queryable: true }, ...SOBJECTS], 'acc')[0].name, 'Account');
  assert.deepEqual(filterObjects(SOBJECTS, 'fat').map((o) => o.name), ['Invoice__c']);
  assert.deepEqual(filterObjects(SOBJECTS, 'a01').map((o) => o.name), ['Invoice__c']);
  assert.deepEqual(filterObjects(SOBJECTS, '').map((o) => o.name), ['Account', 'Invoice__c', 'Contact']);
  assert.equal(filterObjects(SOBJECTS, 'secret').length, 0);
});

test('fieldRows formats values and filters by label, name or value', () => {
  const fields = [
    { label: 'Name', name: 'Name', type: 'string' },
    { label: 'Active', name: 'Active__c', type: 'boolean' },
    { label: 'Industry', name: 'Industry', type: 'picklist' },
  ];
  const record = { Name: 'Acme', Active__c: true, Industry: null };
  assert.deepEqual(fieldRows(fields, record).map((r) => [r.name, r.value]), [['Active__c', 'Evet'], ['Industry', ''], ['Name', 'Acme']]);
  assert.deepEqual(fieldRows(fields, record, 'acme').map((r) => r.name), ['Name']);
  assert.deepEqual(fieldRows(fields, record, 'active__').map((r) => r.name), ['Active__c']);
});

test('formatValue handles addresses and objects', () => {
  assert.equal(formatValue({ street: 'Bağdat Cd.', city: 'İstanbul', country: 'TR' }, 'address'), 'Bağdat Cd., İstanbul, TR');
  assert.equal(formatValue(false), 'Hayır');
  assert.equal(formatValue(null), '');
});

test('recordTitle uses the name field, falling back to Id', () => {
  assert.equal(recordTitle({ fields: [{ name: 'CaseNumber', nameField: true }] }, { Id: '500x', CaseNumber: '0001' }), '0001');
  assert.equal(recordTitle({ fields: [] }, { Id: '500x' }), '500x');
});

test('initials, keyLimits, userSetupUrl', () => {
  assert.equal(initials('gökay gök'), 'GG');
  assert.equal(initials(''), '?');
  assert.deepEqual(keyLimits({ DailyApiRequests: { Max: 100, Remaining: 75 }, DataStorageMB: { Max: 0, Remaining: 0 } }),
    [{ key: 'DailyApiRequests', label: 'Günlük API', used: 25, max: 100, pct: 0.25 }]);
  assert.equal(userSetupUrl('005x'), '/lightning/setup/ManageUsers/page?address=%2F005x%3Fnoredirect%3D1');
});

test('userQuery escapes the term and canLoginAs skips system users and self', () => {
  const q = userQuery("o'neil", 'active', { orderBy: 'LastLoginDate DESC NULLS LAST', limit: 20 });
  assert.match(q, /IsActive = true/);
  assert.match(q, /Name LIKE '%o\\'neil%'/);
  assert.match(q, /ORDER BY LastLoginDate DESC NULLS LAST LIMIT 20$/);
  assert.ok(canLoginAs({ Id: '1', IsActive: true, UserType: 'Standard' }, '2'));
  assert.ok(!canLoginAs({ Id: '1', IsActive: true, UserType: 'Standard' }, '1'));
  assert.ok(!canLoginAs({ Id: '1', IsActive: true, UserType: 'AutomatedProcess' }, '2'));
  assert.ok(!canLoginAs({ Id: '1', IsActive: false, UserType: 'Standard' }, '2'));
});

test('userQuery selects profile/role ids and setup urls point at them', () => {
  assert.match(userQuery(''), /ProfileId, Profile\.Name, UserRoleId, UserRole\.Name/);
  assert.equal(profileSetupUrl('00ex'), '/lightning/setup/EnhancedProfiles/page?address=%2F00ex');
  assert.equal(roleSetupUrl('00Ex'), '/lightning/setup/Roles/page?address=%2F00Ex');
});

test('fieldRows modes: filled, custom; lookups expose the referenced id', () => {
  const fields = [
    { label: 'Owner ID', name: 'OwnerId', type: 'reference', referenceTo: ['User'] },
    { label: 'Parent', name: 'ParentId', type: 'reference', referenceTo: ['Account'] },
    { label: 'Score', name: 'Score__c', type: 'double', custom: true },
    { label: 'Notes', name: 'Notes__c', type: 'textarea', custom: true },
  ];
  const record = { OwnerId: '005x', ParentId: null, Score__c: 0, Notes__c: null };
  assert.deepEqual(fieldRows(fields, record, '', 'filled').map((r) => r.name), ['OwnerId', 'Score__c']);
  assert.deepEqual(fieldRows(fields, record, '', 'custom').map((r) => r.name), ['Notes__c', 'Score__c']);
  const owner = fieldRows(fields, record).find((r) => r.name === 'OwnerId');
  assert.equal(owner.ref, '005x');
  assert.deepEqual(owner.refTo, ['User']);
  assert.equal(fieldRows(fields, record).find((r) => r.name === 'ParentId').ref, null);
  assert.deepEqual(fieldCounts(fields, record), { all: 4, filled: 2, custom: 2 });
});

test('search folds Turkish dotless i so API names match (AccountId ↔ accountid)', () => {
  const fields = [{ label: 'Account ID', name: 'AccountId', type: 'reference' }, { label: 'İl', name: 'City__c', type: 'string' }];
  assert.deepEqual(fieldRows(fields, {}, 'accountid').map((r) => r.name), ['AccountId']);
  assert.deepEqual(fieldRows(fields, {}, 'il').map((r) => r.name), ['City__c']);
  assert.equal(fold('INDUSTRY'), 'industry');
});

test('highlightParts marks every match, keeping original casing', () => {
  assert.deepEqual(highlightParts('AccountId', 'id'), ['Account', { match: 'Id' }]);
  assert.deepEqual(highlightParts('a-b-a', 'A'), [{ match: 'a' }, '-b-', { match: 'a' }]);
  assert.deepEqual(highlightParts('abc', ''), ['abc']);
});
