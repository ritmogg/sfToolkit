import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginAsPath, frontdoorUrl } from '../src/lib/loginAs.js';
import { buildLabelIndex, lookup, normalizeLabel } from '../src/content/apiNames.js';

test('loginAsPath targets the login-as servlet with a 15-char org id', () => {
  const path = loginAsPath({ orgId: '00DgK00000bh57BUAQ', userId: '005gK00000abcdeQAA' });
  const url = new URL(path, 'https://x');
  assert.equal(url.pathname, '/servlet/servlet.su');
  assert.equal(url.searchParams.get('oid'), '00DgK00000bh57B');
  assert.equal(url.searchParams.get('suorgadminid'), '005gK00000abcdeQAA');
  assert.equal(url.searchParams.get('targetURL'), '/lightning/page/home');
});

test('frontdoorUrl carries the session and an encoded relative retURL', () => {
  const url = new URL(frontdoorUrl('acme.my.salesforce.com', '00D!abc', '/servlet/servlet.su?oid=1&x=2'));
  assert.equal(url.host, 'acme.my.salesforce.com');
  assert.equal(url.pathname, '/secur/frontdoor.jsp');
  assert.equal(url.searchParams.get('sid'), '00D!abc');
  assert.equal(url.searchParams.get('retURL'), '/servlet/servlet.su?oid=1&x=2');
});

test('normalizeLabel strips required markers and whitespace', () => {
  assert.equal(normalizeLabel('*  Account   Name '), 'account name');
});

test('label index maps labels, duplicates and reference fields without " ID"', () => {
  const index = buildLabelIndex([
    { label: 'Account Name', name: 'Name', type: 'string' },
    { label: 'Created By ID', name: 'CreatedById', type: 'reference' },
    { label: 'Owner ID', name: 'OwnerId', type: 'reference' },
    { label: 'Account Owner', name: 'Owner__c', type: 'string' },
    { label: 'Region', name: 'Region__c', type: 'picklist' },
    { label: 'Region', name: 'Region2__c', type: 'string' },
  ]);
  assert.deepEqual(lookup(index, 'Account Name'), ['Name']);
  assert.deepEqual(lookup(index, 'Created By'), ['CreatedById']);
  assert.deepEqual(lookup(index, 'Region'), ['Region__c', 'Region2__c']);
  assert.deepEqual(lookup(index, 'Owner'), ['OwnerId']);
  assert.equal(lookup(index, 'Nope'), null);
  // Layouts label OwnerId as "<Object> Owner" — but an existing field with that label wins.
  const acc = buildLabelIndex([{ label: 'Owner ID', name: 'OwnerId', type: 'reference' }, { label: 'Created By ID', name: 'CreatedById', type: 'reference' }], 'Account');
  assert.deepEqual(lookup(acc, 'Account Owner'), ['OwnerId']);
  assert.deepEqual(lookup(index, 'Account Owner'), ['Owner__c']);
});

test('layout labels win over describe labels (Case "Web Name" is SuppliedName, not a custom field)', () => {
  const fields = [
    { label: 'Name', name: 'SuppliedName', type: 'string' },
    { label: 'Created Date', name: 'CreatedDate', type: 'datetime' },
    { label: 'Web Name', name: 'Web_Name__c', type: 'string' },
    { label: 'Web Birth Date', name: 'Web_Birth_Date__c', type: 'date' },
  ];
  const layout = { sections: [{ layoutRows: [
    { layoutItems: [{ label: 'Date/Time Opened', layoutComponents: [{ componentType: 'Field', apiName: 'CreatedDate' }] }, { label: '', layoutComponents: [{ componentType: 'EmptySpace' }] }] },
    { layoutItems: [{ label: 'Web Name', layoutComponents: [{ componentType: 'Field', apiName: 'SuppliedName' }] }] },
  ] }] };
  const index = buildLabelIndex(fields, 'Case', layout);
  assert.deepEqual(lookup(index, 'Date/Time Opened'), ['CreatedDate']);
  assert.deepEqual(lookup(index, 'Web Name'), ['SuppliedName']);
  assert.deepEqual(lookup(index, 'Web Birth Date'), ['Web_Birth_Date__c']);
  assert.deepEqual(lookup(index, 'Created Date'), ['CreatedDate']);
});
