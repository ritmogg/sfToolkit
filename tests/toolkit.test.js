import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toTable, toDelimited, cellText, looksLikeId, limitRows } from '../src/lib/records.js';
import { comparePermissions } from '../src/lib/permissions.js';
import { mergeInventory, countStatuses, normalizeCode } from '../src/lib/orgCompare.js';
import { diffLines, withContext } from '../src/lib/textDiff.js';
import { extractRecordId } from '../src/lib/sfApi.js';

test('toTable flattens relationships and summarises subqueries', () => {
  const { columns, rows } = toTable([
    { attributes: {}, Id: '001A', Owner: { attributes: {}, Name: 'Ayşe', Manager: { attributes: {}, Name: 'Can' } }, Contacts: { totalSize: 2, records: [{}, {}] } },
    { attributes: {}, Id: '001B', Owner: null, Industry: 'Tech' },
  ]);
  assert.deepEqual(columns, ['Id', 'Owner.Name', 'Owner.Manager.Name', 'Contacts', 'Owner', 'Industry']);
  assert.equal(cellText(rows[0].Contacts), '[2 kayıt]');
  assert.equal(rows[0]['Owner.Manager.Name'], 'Can');
});

test('toDelimited quotes separators, quotes and newlines', () => {
  const csv = toDelimited(['A', 'B'], [{ A: 'x,y', B: 'say "hi"\nok' }, { A: null, B: 3 }]);
  assert.equal(csv, 'A,B\r\n"x,y","say ""hi""\nok"\r\n,3');
  assert.equal(toDelimited(['A'], [{ A: 'x,y' }], '\t'), 'A\r\nx,y');
});

test('looksLikeId accepts ids but not plain words', () => {
  assert.ok(looksLikeId('001gK00001ZSe2fQAD'));
  assert.ok(!looksLikeId('AccountNumber12'.slice(0, 15).replace(/\d/g, 'x')));
  assert.ok(!looksLikeId('hello'));
});

test('limitRows sorts by usage', () => {
  const rows = limitRows({ A: { Max: 100, Remaining: 90 }, B: { Max: 10, Remaining: 1 }, C: { Max: 0, Remaining: 0 } });
  assert.deepEqual(rows.map((r) => [r.name, r.used]), [['B', 9], ['A', 10], ['C', 0]]);
});

const col = (o) => ({
  userPermLabels: new Map([['PermissionsApiEnabled', 'API Enabled'], ['PermissionsViewSetup', 'View Setup']]),
  user: new Map(Object.entries(o.user ?? {})),
  objects: new Map(Object.entries(o.objects ?? {})),
  fields: new Map(Object.entries(o.fields ?? {})),
  setup: new Map(Object.entries(o.setup ?? {}).map(([k, v]) => [k, new Set(v)])),
  tabs: new Map(),
});

test('comparePermissions marks only differing rows', () => {
  const sections = comparePermissions([
    col({ user: { PermissionsApiEnabled: true, PermissionsViewSetup: false }, objects: { Account: 'R C E' }, fields: { 'Account.Industry': 'Okuma' }, setup: { ApexClass: ['A', 'B'] } }),
    col({ user: { PermissionsApiEnabled: true, PermissionsViewSetup: true }, objects: { Account: 'R C E', Lead: 'R' }, setup: { ApexClass: ['A'] } }),
  ]);
  const byId = Object.fromEntries(sections.map((s) => [s.id, s]));
  assert.deepEqual(byId.user.rows.map((r) => [r.label, r.values, r.differs]), [
    ['API Enabled', ['✓', '✓'], false],
    ['View Setup', ['', '✓'], true],
  ]);
  assert.equal(byId.objects.diffCount, 1);
  assert.deepEqual(byId.fields.rows[0].values, ['Okuma', '']);
  assert.deepEqual(byId['setup:ApexClass'].rows.find((r) => r.key === 'B').values, ['✓', '']);
  assert.equal(byId['setup:ApexClass'].title, 'Apex Sınıfları');
  assert.equal(byId.tabs, undefined, 'empty sections are dropped');
});

test('mergeInventory matches by key and settles one-sided rows', () => {
  const rows = mergeInventory([{ key: 'A', label: 'A' }, { key: 'B', label: 'B' }], [{ key: 'B', label: 'B2' }, { key: 'C', label: 'C' }]);
  assert.deepEqual(rows.map((r) => [r.key, r.status, r.label]), [['A', 'onlyA', 'A'], ['B', 'pending', 'B2'], ['C', 'onlyB', 'C']]);
  assert.deepEqual(countStatuses(rows), { same: 0, different: 0, onlyA: 1, onlyB: 1, pending: 1, error: 0 });
});

test('normalizeCode ignores line endings and trailing whitespace', () => {
  assert.equal(normalizeCode('a  \r\nb\t\r\n'), normalizeCode('a\nb'));
});

test('diffLines reports line numbers on both sides', () => {
  const lines = diffLines('a\nb\nc\nd', 'a\nB\nc\nd\ne');
  assert.deepEqual(lines.map((l) => [l.op, l.text, l.a, l.b]), [
    ['eq', 'a', 1, 1], ['del', 'b', 2, undefined], ['add', 'B', undefined, 2],
    ['eq', 'c', 3, 3], ['eq', 'd', 4, 4], ['add', 'e', undefined, 5],
  ]);
});

test('withContext collapses unchanged runs', () => {
  const src = Array.from({ length: 20 }, (_, i) => `l${i}`);
  const changed = [...src];
  changed[10] = 'X';
  const out = withContext(diffLines(src.join('\n'), changed.join('\n')), 2);
  assert.deepEqual(out.map((l) => l.op), ['skip', 'eq', 'eq', 'del', 'add', 'eq', 'eq', 'skip']);
  assert.equal(out[0].count, 8);
});

test('extractRecordId reads Lightning and Classic record URLs', () => {
  assert.equal(extractRecordId('https://acme.lightning.force.com/lightning/r/Account/001gK00001ZSe2fQAD/view'), '001gK00001ZSe2fQAD');
  assert.equal(extractRecordId('https://acme.my.salesforce.com/001gK00001ZSe2f'), '001gK00001ZSe2f');
  assert.equal(extractRecordId('https://acme.lightning.force.com/lightning/o/Account/list'), null);
});
