import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSeparator, parseDelimited, objectsFor, eligibleFields, externalIdFields, autoMapping, convertValue, buildRecords,
  chooseApi, chunk, resultsCsv, summarize, runRest, runBulk, toBulkCsv, matchBulkResults, BULK_THRESHOLD,
} from '../src/lib/dataImport.js';
import { dataWrite, dataWriteAllowed } from '../src/lib/toolingWrite.js';

const FIELDS = [
  { name: 'Id', label: 'Account ID', type: 'id', createable: false, updateable: false },
  { name: 'Name', label: 'Account Name', type: 'string', length: 10, createable: true, updateable: true },
  { name: 'NumberOfEmployees', label: 'Employees', type: 'int', createable: true, updateable: true },
  { name: 'AnnualRevenue', label: 'Annual Revenue', type: 'currency', createable: true, updateable: true },
  { name: 'Active__c', label: 'Aktif mi', type: 'boolean', createable: true, updateable: true },
  { name: 'Kurulus__c', label: 'Kuruluş Tarihi', type: 'date', createable: true, updateable: true },
  { name: 'Ext__c', label: 'Ext', type: 'string', externalId: true, createable: true, updateable: true },
  { name: 'CreatedDate', label: 'Created Date', type: 'datetime', createable: false, updateable: false },
  { name: 'OwnerId', label: 'Owner ID', type: 'reference', createable: true, updateable: true },
];

test('separator detection and RFC 4180 parsing', () => {
  assert.equal(detectSeparator('a\tb\n1\t2'), '\t');
  assert.equal(detectSeparator('a;b;c\n1,5;2;3'), ';');
  assert.equal(detectSeparator('"x;y",b\n'), ',');
  const p = parseDelimited('﻿Name,Desc\r\n"Acme, Inc","line1\nline2 ""q"""\r\nSolo\r\n\r\n');
  assert.deepEqual(p.columns, ['Name', 'Desc']);
  assert.deepEqual(p.rows, [['Acme, Inc', 'line1\nline2 "q"'], ['Solo', '']]);
  assert.deepEqual(parseDelimited('').rows, []);
});

test('objects and fields per operation', () => {
  const objs = [{ name: 'A', createable: true, updateable: true, deletable: false }, { name: 'B', createable: false, updateable: true, deletable: true }];
  assert.deepEqual(objectsFor(objs, 'insert').map((o) => o.name), ['A']);
  assert.deepEqual(objectsFor(objs, 'upsert').map((o) => o.name), ['A']);
  assert.deepEqual(objectsFor(objs, 'delete').map((o) => o.name), ['B']);
  assert.ok(!eligibleFields(FIELDS, 'insert').some((f) => f.name === 'Id' || f.name === 'CreatedDate'));
  assert.ok(eligibleFields(FIELDS, 'update').some((f) => f.name === 'Id'));
  assert.deepEqual(eligibleFields(FIELDS, 'delete').map((f) => f.name), ['Id']);
  assert.deepEqual(externalIdFields(FIELDS).map((f) => f.name), ['Ext__c']);
});

test('autoMapping matches API names, labels (Turkish folding) and __c, once each', () => {
  assert.deepEqual(autoMapping(['name', 'AKTİF Mİ', 'kuruluş_tarihi', 'Ext', 'Name', 'Bilinmez'], FIELDS),
    ['Name', 'Active__c', 'Kurulus__c', 'Ext__c', '', '']);
});

test('convertValue handles Turkish formats and reports errors', () => {
  const f = (type, extra = {}) => ({ name: 'X', type, ...extra });
  assert.deepEqual(convertValue('  ', f('string')), { blank: true });
  assert.deepEqual(convertValue('Evet', f('boolean')), { value: true });
  assert.deepEqual(convertValue('HAYIR', f('boolean')), { value: false });
  assert.match(convertValue('belki', f('boolean')).error, /doğru\/yanlış/);
  assert.deepEqual(convertValue('1.234,56', f('currency')), { value: 1234.56 });
  assert.deepEqual(convertValue('1,234.56', f('currency')), { value: 1234.56 });
  assert.deepEqual(convertValue('12,5', f('percent')), { value: 12.5 });
  assert.match(convertValue('12,5', f('int')).error, /tam sayı/);
  assert.deepEqual(convertValue('1.234', f('int')), { value: 1234 });
  assert.deepEqual(convertValue('1.234', f('double')), { value: 1.234 });
  assert.deepEqual(convertValue('1.234.567', f('currency')), { value: 1234567 });
  assert.match(convertValue('abc', f('double')).error, /sayı/);
  assert.deepEqual(convertValue('05.03.2024', f('date')), { value: '2024-03-05' });
  assert.deepEqual(convertValue('2024-3-5', f('date')), { value: '2024-03-05' });
  assert.match(convertValue('31.02.2024', f('date')).error, /tarih/);
  assert.deepEqual(convertValue('2024-03-05T10:00:00Z', f('datetime')), { value: '2024-03-05T10:00:00.000Z' });
  assert.equal(convertValue('05.03.2024 14:30', f('datetime')).value, new Date(2024, 2, 5, 14, 30).toISOString());
  assert.deepEqual(convertValue('9:05', f('time')), { value: '09:05:00.000Z' });
  assert.deepEqual(convertValue('a, b;c', f('multipicklist')), { value: 'a;b;c' });
  assert.match(convertValue('nope', f('reference')).error, /ID/);
  assert.match(convertValue('12345678901', f('string', { length: 10 })).error, /en fazla 10/);
});

test('buildRecords: key checks, blanks, per-row errors', () => {
  const rows = [['001000000000001', 'Acme', '', 'evet'], ['001000000000002', 'Beta', '5', 'x?'], ['', 'NoId', '1', '1']];
  const mapping = ['Id', 'Name', 'NumberOfEmployees', 'Active__c'];
  const upd = buildRecords({ rows, mapping, fields: FIELDS, op: 'update', blankToNull: true });
  assert.deepEqual(upd.items, [{ row: 0, record: { Id: '001000000000001', Name: 'Acme', NumberOfEmployees: null, Active__c: true } }]);
  assert.deepEqual(upd.errors.map((e) => e.row), [1, 2]);
  assert.match(upd.errors[1].message, /Id boş/);

  const ins = buildRecords({ rows: [['Acme', '']], mapping: ['Name', 'NumberOfEmployees'], fields: FIELDS, op: 'insert', blankToNull: true });
  assert.deepEqual(ins.items[0].record, { Name: 'Acme' });

  assert.match(buildRecords({ rows, mapping: ['', 'Name', '', ''], fields: FIELDS, op: 'update' }).errors[0].message, /"Id"/);
  assert.match(buildRecords({ rows, mapping: ['', 'Name', '', ''], fields: FIELDS, op: 'upsert', extIdField: 'Ext__c' }).errors[0].message, /"Ext__c"/);
  assert.match(buildRecords({ rows, mapping: ['', 'Name', 'Name', ''], fields: FIELDS, op: 'insert' }).errors[0].message, /birden fazla/);

  const del = buildRecords({ rows, mapping, fields: FIELDS, op: 'delete' });
  assert.deepEqual(del.items.map((i) => i.record), [{ Id: '001000000000001' }, { Id: '001000000000002' }]);
  assert.deepEqual(del.fieldNames, ['Id']);
});

test('api choice, chunking, results csv and summary', () => {
  assert.equal(chooseApi(BULK_THRESHOLD), 'rest');
  assert.equal(chooseApi(BULK_THRESHOLD + 1), 'bulk');
  assert.equal(chooseApi(5, 'bulk'), 'bulk');
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  const results = { 0: { status: 'ok', id: '001a', created: true }, 1: { status: 'error', message: 'Bad, "x"' } };
  const csv = resultsCsv(['Name'], [['A'], ['B'], ['C']], results);
  assert.equal(csv, 'Sonuç,Kayıt Id,Hata,Name\r\nBaşarılı,001a,,A\r\nHatalı,,"Bad, ""x""",B\r\nİşlenmedi,,,C');
  assert.equal(resultsCsv(['Name'], [['A'], ['B']], results, { onlyFailed: true }).split('\r\n').length, 2);
  assert.deepEqual(summarize(results, 3), { ok: 1, error: 1, skipped: 1, created: 1 });
});

test('dataWrite only allows record collections and ingest jobs', async () => {
  assert.ok(dataWriteAllowed('POST', 'composite/sobjects'));
  assert.ok(dataWriteAllowed('PATCH', 'composite/sobjects/Account/Ext__c'));
  assert.ok(dataWriteAllowed('DELETE', 'composite/sobjects?ids=001a,001b&allOrNone=false'));
  assert.ok(dataWriteAllowed('PUT', 'jobs/ingest/750x/batches'));
  assert.ok(!dataWriteAllowed('DELETE', 'composite/sobjects?ids=001a&allOrNone=true'));
  assert.ok(!dataWriteAllowed('DELETE', 'sobjects/Account/001a'));
  assert.ok(!dataWriteAllowed('POST', 'tooling/sobjects/ApexClass'));
  assert.ok(!dataWriteAllowed('DELETE', 'jobs/ingest/750x'));
  await assert.rejects(dataWrite({}, 'POST', 'sobjects/Account', {}), /izinli değil/);
});

function mockFetch(handler) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const path = url.replace(/^https:\/\/x\/services\/data\/v[\d.]+\//, '');
    calls.push({ method: opts.method ?? 'GET', path, body: opts.body, type: opts.headers?.['Content-Type'] });
    const out = handler(opts.method ?? 'GET', path, opts.body);
    return typeof out === 'string' ? new Response(out) : new Response(JSON.stringify(out), { status: out?.status ?? 200 });
  };
  return { calls, restore: () => (globalThis.fetch = real) };
}

const client = () => ({
  base: 'https://x', sid: 's', cache: new Map(),
  request: async (p) => (await fetch(`https://x${p}`)).json(),
  requestText: async (p) => (await fetch(`https://x${p}`)).text(),
});

test('runRest sends 200-record collections and maps per-record results', async () => {
  const m = mockFetch((method, path, body) => {
    const { records } = JSON.parse(body);
    return records.map((r, i) => (r.Name === 'bad' ? { success: false, errors: [{ statusCode: 'REQUIRED', message: 'x', fields: ['F'] }] } : { success: true, id: `001${i}` }));
  });
  try {
    const items = Array.from({ length: 205 }, (_, i) => ({ row: i, record: { Name: i === 3 ? 'bad' : `n${i}` } }));
    const progress = [];
    const res = await runRest(client(), { op: 'insert', sobject: 'Account', items }, { onProgress: (d) => progress.push(d) });
    assert.deepEqual(m.calls.map((c) => [c.method, c.path]), [['POST', 'composite/sobjects'], ['POST', 'composite/sobjects']]);
    assert.equal(JSON.parse(m.calls[0].body).records.length, 200);
    assert.deepEqual(JSON.parse(m.calls[0].body).records[0], { attributes: { type: 'Account' }, Name: 'n0' });
    assert.equal(JSON.parse(m.calls[0].body).allOrNone, false);
    assert.deepEqual(progress, [200, 205]);
    assert.deepEqual(res[0], { status: 'ok', id: '0010', created: true });
    assert.deepEqual(res[3], { status: 'error', id: undefined, message: 'REQUIRED: x (F)' });
  } finally {
    m.restore();
  }
});

test('runRest upsert/delete paths; a failed call marks the chunk and stops', async () => {
  let n = 0;
  const m = mockFetch(() => (++n === 1 ? [{ success: true, id: '001a', created: false }] : { status: 400, ...[{ message: 'limit' }] }));
  try {
    const up = await runRest(client(), { op: 'upsert', sobject: 'Account', extIdField: 'Ext__c', items: [{ row: 0, record: { Ext__c: 'e1' } }] });
    assert.equal(m.calls[0].method, 'PATCH');
    assert.equal(m.calls[0].path, 'composite/sobjects/Account/Ext__c');
    assert.deepEqual(up[0], { status: 'ok', id: '001a', created: false });
  } finally {
    m.restore();
  }
  const m2 = mockFetch(() => ({ status: 500 }));
  try {
    const items = Array.from({ length: 250 }, (_, i) => ({ row: i, record: { Id: `001${i}` } }));
    const res = await runRest(client(), { op: 'delete', sobject: 'Account', items });
    assert.equal(m2.calls.length, 1);
    assert.match(m2.calls[0].path, /^composite\/sobjects\?ids=0010,0011,.*&allOrNone=false$/);
    assert.equal(res[0].status, 'error');
    assert.equal(res[249], undefined);
  } finally {
    m2.restore();
  }
});

test('Bulk csv uses #N/A for nulls; results map back by key', () => {
  const items = [{ row: 0, record: { Id: '001a', Name: 'A, "x"', Desc__c: null } }, { row: 1, record: { Id: '001b', Name: 'B' } }, { row: 2, record: { Id: '001c', Name: 'C' } }];
  assert.equal(toBulkCsv(items, ['Id', 'Name', 'Desc__c']), 'Id,Name,Desc__c\n001a,"A, ""x""",#N/A\n001b,B,\n001c,C,\n');
  const res = matchBulkResults(items, ['Id'], {
    successCsv: '"sf__Id","sf__Created",Id,Name\n001b,false,001b,B\n',
    failedCsv: '"sf__Id","sf__Error",Id,Name\n,"ENTITY_IS_DELETED:gone:--",001a,"A, ""x"""\n',
    unprocessedCsv: 'Id,Name\n001c,C\n',
  }, 'update');
  assert.deepEqual(res, {
    1: { status: 'ok', id: '001b', created: false },
    0: { status: 'error', id: undefined, message: 'ENTITY_IS_DELETED:gone:--' },
    2: { status: 'skipped', message: 'İş durdu; kayıt işlenmedi' },
  });
  // Inserts match on every submitted column; duplicates are consumed in order.
  const dup = [{ row: 0, record: { Name: 'A' } }, { row: 1, record: { Name: 'A' } }];
  const r2 = matchBulkResults(dup, ['Name'], { successCsv: 'sf__Id,sf__Created,Name\n001x,true,A\n001y,true,A\n' }, 'insert');
  assert.deepEqual([r2[0].id, r2[1].id], ['001x', '001y']);
});

test('runBulk: create job, upload csv, close, poll, fetch results', async () => {
  let polls = 0;
  const m = mockFetch((method, path) => {
    if (method === 'POST') return { id: '750J', state: 'Open' };
    if (method === 'PUT' || method === 'PATCH') return { id: '750J', state: 'UploadComplete' };
    if (path === 'jobs/ingest/750J') return { id: '750J', state: ++polls < 2 ? 'InProgress' : 'JobComplete', numberRecordsProcessed: 1 };
    if (path.endsWith('successfulResults/')) return 'sf__Id,sf__Created,Ext__c,Name\n001z,true,e1,Z\n';
    return '';
  });
  try {
    const items = [{ row: 0, record: { Ext__c: 'e1', Name: 'Z' } }];
    const { job, results } = await runBulk(client(), { op: 'upsert', sobject: 'Account', extIdField: 'Ext__c', items, fieldNames: ['Ext__c', 'Name'] }, { pollMs: 0 });
    const writes = m.calls.filter((c) => c.method !== 'GET');
    assert.deepEqual(writes.map((c) => [c.method, c.path]), [['POST', 'jobs/ingest'], ['PUT', 'jobs/ingest/750J/batches'], ['PATCH', 'jobs/ingest/750J']]);
    assert.deepEqual(JSON.parse(writes[0].body), { object: 'Account', operation: 'upsert', contentType: 'CSV', lineEnding: 'LF', columnDelimiter: 'COMMA', externalIdFieldName: 'Ext__c' });
    assert.equal(writes[1].type, 'text/csv');
    assert.equal(writes[1].body, 'Ext__c,Name\ne1,Z\n');
    assert.deepEqual(JSON.parse(writes[2].body), { state: 'UploadComplete' });
    assert.equal(job.state, 'JobComplete');
    assert.deepEqual(results, { 0: { status: 'ok', id: '001z', created: true } });
  } finally {
    m.restore();
  }
});
