import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  to18, sameId, parseRecordRef, parseSlotParam, slotParam, normalizeValue, displayValue, classify, buildRows,
  countRows, filterRows, toCsv, matchFields, counterpartQuery, nameLookupQuery, refNamesFrom, isLongText,
} from '../src/lib/recordCompare.js';
import { fold } from '../src/content/panelData.js';

test('to18 / sameId', () => {
  assert.equal(to18('001000000000001'), '001000000000001AAA');
  assert.equal(to18('001A0000006Vm9r'), '001A0000006Vm9rIAC');
  assert.equal(to18('001A0000006Vm9rIAC'), '001A0000006Vm9rIAC');
  assert.ok(sameId('001A0000006Vm9r', '001A0000006Vm9rIAC'));
  assert.ok(sameId('001A0000006Vm9riac', '001A0000006Vm9r'));
  assert.ok(!sameId('001A0000006Vm9R', '001A0000006Vm9r'));
  assert.ok(!sameId(null, '001A0000006Vm9r'));
});

test('parseRecordRef: ids and URLs', () => {
  assert.deepEqual(parseRecordRef(' 001A0000006Vm9rIAC '), { id: '001A0000006Vm9rIAC' });
  assert.deepEqual(parseRecordRef('https://acme.lightning.force.com/lightning/r/Account/001A0000006Vm9rIAC/view'),
    { id: '001A0000006Vm9rIAC', sobject: 'Account', host: 'acme.my.salesforce.com' });
  assert.deepEqual(parseRecordRef('https://acme--uat.sandbox.lightning.force.com/lightning/r/001A0000006Vm9rIAC/view'),
    { id: '001A0000006Vm9rIAC', sobject: undefined, host: 'acme--uat.sandbox.my.salesforce.com' });
  assert.deepEqual(parseRecordRef('https://acme.my.salesforce.com/001A0000006Vm9r'), { id: '001A0000006Vm9r', host: 'acme.my.salesforce.com' });
  assert.equal(parseRecordRef('https://acme.my.salesforce.com/apex/Page?id=a01A0000006Vm9rIAC').id, 'a01A0000006Vm9rIAC');
  assert.equal(parseRecordRef('chrome-extension://x/src/app.html#/record?id=003A0000006Vm9rIAC').id, '003A0000006Vm9rIAC');
  assert.equal(parseRecordRef('acme.lightning.force.com/lightning/r/Contact/003A0000006Vm9rIAC/view').host, 'acme.my.salesforce.com');
  assert.equal(parseRecordRef('AccountNumberXYZ'), null);
  assert.equal(parseRecordRef('abcdefghijklmno'), null); // no digit: a word, not an id
  assert.equal(parseRecordRef(''), null);
  assert.equal(parseRecordRef('https://acme.lightning.force.com/lightning/o/Account/list'), null);
});

test('slot params round-trip', () => {
  assert.deepEqual(parseSlotParam('acme.my.salesforce.com|001A0000006Vm9r'), { host: 'acme.my.salesforce.com', id: '001A0000006Vm9r' });
  assert.deepEqual(parseSlotParam('001A0000006Vm9r'), { host: '', id: '001A0000006Vm9r' });
  assert.equal(parseSlotParam(''), null);
  assert.equal(slotParam('h', '001'), 'h|001');
  assert.equal(slotParam('h', ''), '');
});

test('normalizeValue per type', () => {
  assert.equal(normalizeValue('', { type: 'string' }), null);
  assert.equal(normalizeValue(undefined, { type: 'string' }), null);
  assert.equal(normalizeValue(5, { type: 'double' }), normalizeValue(5.0, { type: 'currency' }));
  assert.equal(normalizeValue('5.00', { type: 'double' }), '5');
  assert.equal(normalizeValue(false, { type: 'boolean' }), 'false');
  assert.equal(normalizeValue('2024-01-02T10:00:00.000+0000', { type: 'datetime' }), normalizeValue('2024-01-02T10:00:00Z', { type: 'datetime' }));
  assert.equal(normalizeValue('2024-01-02', { type: 'date' }), '2024-01-02');
  assert.equal(normalizeValue('001A0000006Vm9r', { type: 'reference' }), normalizeValue('001A0000006Vm9rIAC', { type: 'reference' }));
  assert.equal(normalizeValue('005A0000006Vm9r', { type: 'reference' }, { ignoreIds: true }), 'id:*');
  assert.equal(normalizeValue('005A0000006Vm9r', { type: 'reference' }, { ignoreIds: true, refName: 'Ayşe' }), 'name:Ayşe');
  assert.equal(normalizeValue(null, { type: 'reference' }, { ignoreIds: true }), null);
  assert.equal(normalizeValue('/services/images/photo/001gK00001ZSUrKQAX', { type: 'url' }, { ignoreIds: true }),
    normalizeValue('/services/images/photo/001aj000040molGAAQ', { type: 'url' }, { ignoreIds: true }));
  assert.notEqual(normalizeValue('/photo/001gK00001ZSUrKQAX', { type: 'url' }), normalizeValue('/photo/001aj000040molGAAQ', { type: 'url' }));
  assert.equal(normalizeValue('B;A', { type: 'multipicklist' }), normalizeValue('A;B', { type: 'multipicklist' }));
  assert.equal(normalizeValue('a\r\nb', { type: 'textarea' }), 'a\nb');
  assert.equal(normalizeValue({ city: 'X', street: null }, { type: 'address' }), normalizeValue({ street: '', city: 'X' }, { type: 'address' }));
});

test('displayValue and classify', () => {
  assert.equal(displayValue(true, { type: 'boolean' }), 'Evet');
  assert.equal(displayValue('005A', { type: 'reference' }, 'Ayşe'), 'Ayşe (005A)');
  assert.equal(displayValue({ street: 'S', city: 'C', postalCode: '1' }, { type: 'address' }), 'S, 1 C');
  assert.equal(displayValue(null, {}), '');
  assert.equal(classify([null, null], [true, true]), 'empty');
  assert.equal(classify(['a', 'a'], [true, true]), 'same');
  assert.equal(classify(['a', null], [true, true]), 'different');
  assert.equal(classify(['a', null], [true, false]), 'missing');
});

const desc = (fields) => ({ fields: fields.map(([name, type, extra]) => ({ name, label: name, type, custom: name.endsWith('__c'), ...extra })) });

test('buildRows: union, statuses, ignoreIds with names', () => {
  const dA = desc([['Id', 'id'], ['Name', 'string'], ['OwnerId', 'reference', { referenceTo: ['User'], relationshipName: 'Owner' }], ['Amount__c', 'currency'], ['Only_A__c', 'string'], ['Notes__c', 'textarea']]);
  const dB = desc([['Id', 'id'], ['Name', 'string'], ['OwnerId', 'reference', { referenceTo: ['User'], relationshipName: 'Owner' }], ['Amount__c', 'currency'], ['Notes__c', 'textarea']]);
  const cols = [
    { describe: dA, record: { Id: '001A0000006Vm9rIAC', Name: 'Acme', OwnerId: '005A00000000001AAA', Amount__c: 10, Only_A__c: 'x', Notes__c: null }, refNames: { OwnerId: 'Ayşe' } },
    { describe: dB, record: { Id: '001B0000006Vm9rIAC', Name: 'Acme', OwnerId: '005B00000000001AAA', Amount__c: 10.0, Notes__c: '' }, refNames: { OwnerId: 'Ayşe' } },
  ];
  const rows = buildRows(cols);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(by.Name.status, 'same');
  assert.equal(by.Amount__c.status, 'same');
  assert.equal(by.OwnerId.status, 'different');
  assert.equal(by.Id.system, true);
  assert.equal(by.Only_A__c.status, 'missing');
  assert.equal(by.Notes__c.status, 'empty');
  assert.equal(by.Notes__c.long, true);
  assert.equal(by.OwnerId.type, '→ User');
  const ignored = Object.fromEntries(buildRows(cols, { ignoreIds: true }).map((r) => [r.name, r]));
  assert.equal(ignored.OwnerId.status, 'same');
  assert.equal(ignored.Id.status, 'same');
  assert.deepEqual(countRows(rows), { same: 2, different: 2, empty: 1, missing: 1 });
  // Unloaded column (null) does not count.
  const partial = buildRows([cols[0], null]);
  assert.equal(partial.find((r) => r.name === 'Only_A__c').status, 'same');
});

test('filterRows uses fold for Turkish-insensitive search', () => {
  const rows = buildRows([
    { describe: desc([['Industry', 'picklist'], ['Name', 'string'], ['Description', 'textarea']]), record: { Industry: 'IT', Name: 'X', Description: null } },
    { describe: desc([['Industry', 'picklist'], ['Name', 'string'], ['Description', 'textarea']]), record: { Industry: 'Tech', Name: 'X', Description: null } },
  ]);
  assert.deepEqual(filterRows(rows, { onlyDiff: true }).map((r) => r.name), ['Industry']);
  assert.deepEqual(filterRows(rows, { hideEmpty: true }).map((r) => r.name), ['Industry', 'Name']);
  assert.deepEqual(filterRows(rows, { q: fold('INDUSTRY'), fold }).map((r) => r.name), ['Industry']);
  assert.deepEqual(filterRows(rows, { q: fold('tech'), fold }).map((r) => r.name), ['Industry']);
  assert.deepEqual(filterRows(rows, { onlyCustom: true }), []);
});

test('toCsv escapes and marks missing fields', () => {
  const rows = buildRows([
    { describe: desc([['Name', 'string'], ['X__c', 'string']]), record: { Name: 'A, "B"', X__c: 'x' } },
    { describe: desc([['Name', 'string']]), record: { Name: 'line1\nline2' } },
  ]);
  const csv = toCsv(rows, ['A', 'B']);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'Etiket,API adı,Tip,Durum,A,B');
  assert.equal(lines[1], 'Name,Name,string,Farklı,"A, ""B""","line1\nline2"');
  assert.equal(lines[2], 'X__c,X__c,string,Alan yok,x,(alan yok)');
});

test('isLongText', () => {
  assert.ok(isLongText({ type: 'textarea' }, [null]));
  assert.ok(isLongText({ type: 'string' }, ['a\nb']));
  assert.ok(!isLongText({ type: 'string' }, ['short']));
});

test('matchFields and counterpartQuery', () => {
  const d = desc([['Id', 'id'], ['Name', 'string', { nameField: true }], ['Ext__c', 'string', { externalId: true }], ['Amount__c', 'currency'], ['Code__c', 'string', { unique: true }]]);
  assert.deepEqual(matchFields(d).map((f) => f.name), ['Ext__c', 'Code__c', 'Name']);
  const q = counterpartQuery('Account', { name: 'Name', type: 'string' }, "O'Brien \\ Co", 'Name');
  assert.equal(q, "SELECT Id, Name, LastModifiedDate FROM Account WHERE Name = 'O\\'Brien \\\\ Co' ORDER BY LastModifiedDate DESC LIMIT 10");
  assert.match(counterpartQuery('X__c', { name: 'Num__c', type: 'double' }, 5, 'Name'), /WHERE Num__c = 5 /);
});

test('name lookups: polymorphic and custom included, non-Name standard targets excluded', () => {
  const d = desc([
    ['OwnerId', 'reference', { referenceTo: ['User', 'Group'], relationshipName: 'Owner' }],
    ['ParentId', 'reference', { referenceTo: ['Account'], relationshipName: 'Parent' }],
    ['Case__c', 'reference', { referenceTo: ['Case'], relationshipName: 'Case__r' }],
    ['Thing__c', 'reference', { referenceTo: ['Thing__c'], relationshipName: 'Thing__r' }],
    ['NoRel', 'reference', { referenceTo: ['User'] }],
  ]);
  assert.equal(nameLookupQuery('Account', "001A'x", d), "SELECT Id, Owner.Name, Parent.Name, Thing__r.Name FROM Account WHERE Id = '001Ax'");
  assert.deepEqual(refNamesFrom({ Owner: { Name: 'Ayşe' }, Parent: null, Thing__r: { Name: 'T' } }, d), { OwnerId: 'Ayşe', Thing__c: 'T' });
  assert.equal(nameLookupQuery('X', '1', desc([['Name', 'string']])), null);
});
