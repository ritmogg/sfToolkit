import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fillFields, normalizeWhere, totalQuery, boolQuery, chunkNames, aggregateQuery, parseAggregate, blamedField, isTimeout,
  shortError, runFull, sampleOrder, sampleQueries, isFilled, sampleCounts, runSample, pct, inBucket, buildRows, sortRows,
  summary, pctText, ageDays, csvRows, BOOL_CAP,
} from '../src/lib/fieldFill.js';

const F = (name, type, extra = {}) => ({ name, label: name, type, aggregatable: true, filterable: true, nillable: true, custom: name.endsWith('__c'), ...extra });
const DESCRIBE = [
  F('Id', 'id', { nillable: false }),
  F('Name', 'string', { nillable: false }),
  F('Description', 'textarea', { aggregatable: false, filterable: false }),
  F('Comments', 'textarea', { filterable: false }),
  F('IsDeleted', 'boolean', { aggregatable: false, nillable: false }),
  F('Flag__c', 'boolean', { aggregatable: false, nillable: false }),
  F('Weird', 'boolean', { aggregatable: false, filterable: false, nillable: false }),
  F('BillingAddress', 'address', { aggregatable: false }),
  F('BillingCity', 'string'),
  F('Geo__c', 'location', { aggregatable: false }),
  F('Geo__Latitude__s', 'double'),
  F('Body', 'base64', { aggregatable: false }),
  F('Tags__c', 'multipicklist', { aggregatable: false }),
  F('CreatedDate', 'datetime', { nillable: false }),
];

test('fillFields classifies count strategy, skips compound parents, marks system/required', () => {
  const rows = fillFields(DESCRIBE);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.ok(!by.BillingAddress && !by.Geo__c);
  assert.ok(by.BillingCity && by.Geo__Latitude__s);
  assert.equal(by.Name.full, 'agg');
  assert.equal(by.Name.required, true);
  assert.equal(by.Comments.full, 'agg', 'aggregatable but not filterable still counts');
  assert.equal(by.Description.full, null);
  assert.equal(by.Description.reason, 'longText');
  assert.equal(by.Flag__c.full, 'bool');
  assert.equal(by.Flag__c.required, false, 'checkboxes are never "required"');
  assert.equal(by.Weird.reason, 'boolNotFilterable');
  assert.equal(by.Tags__c.reason, 'notAggregatable');
  assert.equal(by.Body.reason, 'base64');
  assert.equal(by.Body.sample, false);
  assert.equal(by.Description.sample, true);
  assert.equal(by.IsDeleted.system, true);
  assert.equal(by.CreatedDate.system, true);
  assert.equal(by.Name.system, false);
  assert.equal(by.Flag__c.custom, true);
});

test('normalizeWhere strips WHERE and rejects dangerous or broken clauses', () => {
  assert.deepEqual(normalizeWhere(''), { where: '' });
  assert.deepEqual(normalizeWhere('  WHERE  CreatedDate = LAST_N_DAYS:365 '), { where: 'CreatedDate = LAST_N_DAYS:365' });
  assert.deepEqual(normalizeWhere("Name = 'a; LIMIT 5 (x'"), { where: "Name = 'a; LIMIT 5 (x'" }, 'keywords inside quotes are fine');
  assert.equal(normalizeWhere("Name = 'it\\'s'").where, "Name = 'it\\'s'");
  assert.equal(normalizeWhere('Id != null LIMIT 5').error, 'clause');
  assert.equal(normalizeWhere('Id != null ORDER BY Name').error, 'clause');
  assert.equal(normalizeWhere('Id IN (SELECT AccountId FROM Contact)').error, 'clause');
  assert.equal(normalizeWhere('Id != null;').error, 'semicolon');
  assert.equal(normalizeWhere("Name = 'x").error, 'quotes');
  assert.equal(normalizeWhere('(A = 1').error, 'parens');
  assert.equal(normalizeWhere('A = 1)').error, 'parens');
});

test('queries wrap the filter in parentheses', () => {
  assert.equal(totalQuery('Account', ''), 'SELECT COUNT() FROM Account');
  assert.equal(totalQuery('Account', 'A = 1 OR B = 2'), 'SELECT COUNT() FROM Account WHERE (A = 1 OR B = 2)');
  assert.equal(boolQuery('Account', 'Flag__c', 'A = 1 OR B = 2'), 'SELECT COUNT() FROM Account WHERE (A = 1 OR B = 2) AND Flag__c = true');
  assert.equal(boolQuery('Account', 'Flag__c', ''), 'SELECT COUNT() FROM Account WHERE Flag__c = true');
  assert.equal(aggregateQuery('Account', ['Name', 'Phone'], ''), 'SELECT COUNT(Name) c0, COUNT(Phone) c1 FROM Account');
});

test('chunkNames respects item and length caps', () => {
  const names = Array.from({ length: 250 }, (_, i) => `Field_${i}__c`);
  assert.deepEqual(chunkNames(names).map((c) => c.length), [100, 100, 50]);
  const byLen = chunkNames(names, { maxItems: 1000, maxChars: 300 });
  assert.ok(byLen.length > 3);
  assert.ok(byLen.every((c) => c.reduce((s, n) => s + n.length + 14, 0) <= 300));
  assert.deepEqual(byLen.flat(), names);
  assert.deepEqual(chunkNames([]), []);
});

test('parseAggregate maps aliases back to field names', () => {
  const m = parseAggregate({ attributes: {}, c0: 5, c1: 0 }, ['Name', 'Phone', 'Fax']);
  assert.deepEqual([...m], [['Name', 5], ['Phone', 0]]);
});

test('blamedField finds the field named in real Salesforce errors', () => {
  const msg = '\nSELECT COUNT(Name), COUNT(Description)\n ^\nERROR at Row:1:Column:27\nfield Description does not support aggregate operator COUNT';
  assert.equal(blamedField(msg, ['Name', 'Description']), 'Description');
  assert.equal(blamedField("No such column 'secret__c' on entity 'Account'.", ['Name', 'Secret__c']), 'Secret__c');
  assert.equal(blamedField('Something else', ['Name']), null);
  assert.equal(blamedField('field Other does not support aggregate operator COUNT', ['Name']), null);
  assert.equal(shortError({ message: msg }), 'field Description does not support aggregate operator COUNT');
  assert.ok(isTimeout({ code: 'QUERY_TIMEOUT', message: 'x' }));
  assert.ok(isTimeout({ message: 'Your query request was running for too long. QUERY_TIMEOUT' }));
  assert.ok(!isTimeout({ message: 'MALFORMED_QUERY' }));
});

function fakeOrg({ bad = [], anonymous = [], timeout = false, counts = {} } = {}) {
  const calls = [];
  const run = async (soql) => {
    calls.push(soql);
    if (timeout) throw Object.assign(new Error('Your query request was running for too long.'), { code: 'QUERY_TIMEOUT' });
    const names = [...soql.matchAll(/COUNT\((\w+)\) c\d+/g)].map((m) => m[1]);
    const named = names.find((n) => bad.includes(n));
    if (named) throw new Error(`field ${named} does not support aggregate operator COUNT`);
    if (names.some((n) => anonymous.includes(n))) throw new Error('Unknown error');
    return [Object.fromEntries(names.map((n, i) => [`c${i}`, counts[n] ?? 1]))];
  };
  const count = async (soql) => { calls.push(soql); if (timeout) throw Object.assign(new Error('t'), { code: 'QUERY_TIMEOUT' }); return 3; };
  return { run, count, calls };
}

const fieldsOf = (names, full = 'agg') => names.map((name) => ({ name, full }));

test('runFull counts chunks and checkboxes', async () => {
  const org = fakeOrg({ counts: { A: 7, B: 0 } });
  const progress = [];
  const { results, timedOut } = await runFull({ obj: 'X', fields: [...fieldsOf(['A', 'B']), ...fieldsOf(['Flag__c'], 'bool'), { name: 'D', full: null }],
    where: 'Y = 1', total: 10, run: org.run, count: org.count, onProgress: (d, n) => progress.push(`${d}/${n}`) });
  assert.equal(timedOut, false);
  assert.deepEqual(results.get('A'), { filled: 7, total: 10, status: 'ok' });
  assert.deepEqual(results.get('B'), { filled: 0, total: 10, status: 'ok' });
  assert.deepEqual(results.get('Flag__c'), { filled: 3, total: 10, status: 'ok' });
  assert.ok(!results.has('D'));
  assert.deepEqual(progress, ['1/2', '2/2']);
  assert.ok(org.calls.includes('SELECT COUNT() FROM X WHERE (Y = 1) AND Flag__c = true'));
});

test('runFull drops a named bad field and retries the rest', async () => {
  const org = fakeOrg({ bad: ['B'] });
  const { results } = await runFull({ obj: 'X', fields: fieldsOf(['A', 'B', 'C']), where: '', total: 5, run: org.run, count: org.count });
  assert.equal(results.get('B').status, 'error');
  assert.match(results.get('B').error, /does not support/);
  assert.equal(results.get('A').status, 'ok');
  assert.equal(results.get('C').status, 'ok');
  assert.equal(org.calls.length, 2);
});

test('runFull splits chunks binary when the error names no field', async () => {
  const names = Array.from({ length: 8 }, (_, i) => `F${i}`);
  const org = fakeOrg({ anonymous: ['F5'] });
  const { results } = await runFull({ obj: 'X', fields: fieldsOf(names), where: '', total: 5, run: org.run, count: org.count });
  assert.equal(results.get('F5').status, 'error');
  assert.ok(names.filter((n) => n !== 'F5').every((n) => results.get(n).status === 'ok'));
  assert.ok(org.calls.length <= 7);
});

test('runFull stops on timeout and respects the query budget and checkbox cap', async () => {
  const org = fakeOrg({ timeout: true });
  const fields = [...fieldsOf(Array.from({ length: 150 }, (_, i) => `F${i}`)), ...fieldsOf(['B1', 'B2'], 'bool')];
  const res = await runFull({ obj: 'X', fields, where: '', total: 5, run: org.run, count: org.count, concurrency: 1 });
  assert.equal(res.timedOut, true);
  assert.equal(org.calls.length, 1, 'no more queries after the first timeout');
  assert.ok([...res.results.values()].every((r) => r.status === 'timeout'));

  const all = fakeOrg({ anonymous: Array.from({ length: 16 }, (_, i) => `F${i}`) });
  const budgeted = await runFull({ obj: 'X', fields: fieldsOf(Array.from({ length: 16 }, (_, i) => `F${i}`)), where: '', total: 5, run: all.run, count: all.count, budget: 5 });
  assert.equal(all.calls.length, 5);
  assert.ok([...budgeted.results.values()].every((r) => r.status === 'error'));

  const many = fakeOrg();
  const bools = fieldsOf(Array.from({ length: BOOL_CAP + 3 }, (_, i) => `B${i}`), 'bool');
  const capped = await runFull({ obj: 'X', fields: bools, where: '', total: 5, run: many.run, count: many.count });
  assert.equal(many.calls.length, BOOL_CAP);
  assert.equal(capped.results.get(`B${BOOL_CAP}`).status, 'skipped');
});

test('sample queries share WHERE/ORDER/LIMIT and stay short', () => {
  assert.equal(sampleOrder([{ name: 'CreatedDate' }]), 'CreatedDate DESC, Id DESC');
  assert.equal(sampleOrder([{ name: 'Name' }]), 'Id DESC');
  const names = ['Id', ...Array.from({ length: 400 }, (_, i) => `Some_Long_Field_Name_${i}__c`)];
  const qs = sampleQueries('Obj__c', names, { where: 'A = 1', size: 500 });
  assert.ok(qs.length > 1);
  assert.ok(qs.every((q) => q.soql.length < 3200));
  assert.ok(qs.every((q) => q.soql.startsWith('SELECT Id, ') && q.soql.endsWith(' FROM Obj__c WHERE (A = 1) ORDER BY CreatedDate DESC, Id DESC LIMIT 500')));
  assert.deepEqual(qs.flatMap((q) => q.names), names.slice(1));
});

test('isFilled / sampleCounts treat blanks and false as empty', () => {
  assert.ok(!isFilled(null, 'string'));
  assert.ok(!isFilled('  ', 'textarea'));
  assert.ok(isFilled(0, 'double'));
  assert.ok(!isFilled(false, 'boolean'));
  assert.ok(isFilled(true, 'boolean'));
  const recs = [{ A: 'x', B: false, C: null }, { A: '', B: true, C: 0 }];
  const m = sampleCounts(recs, [{ name: 'A', type: 'string' }, { name: 'B', type: 'boolean' }, { name: 'C', type: 'double' }]);
  assert.deepEqual(m.get('A'), { filled: 1, total: 2, status: 'ok' });
  assert.deepEqual(m.get('B'), { filled: 1, total: 2, status: 'ok' });
  assert.deepEqual(m.get('C'), { filled: 1, total: 2, status: 'ok' });
});

test('runSample merges chunks, reports chunk errors and counts Id', async () => {
  const fields = fillFields(DESCRIBE);
  const run = async (soql) => {
    if (soql.includes('Comments')) throw new Error('boom');
    return [{ Id: '1', Name: 'a', Description: 'long', Flag__c: true }, { Id: '2', Name: 'b', Description: null, Flag__c: false }];
  };
  const { results, sampled } = await runSample({ obj: 'X', fields: fields.filter((f) => f.name !== 'Comments'), where: '', size: 200, order: 'Id DESC', run });
  assert.equal(sampled, 2);
  assert.deepEqual(results.get('Description'), { filled: 1, total: 2, status: 'ok' });
  assert.deepEqual(results.get('Flag__c'), { filled: 1, total: 2, status: 'ok' });
  assert.deepEqual(results.get('Id'), { filled: 2, total: 2, status: 'ok' });
  assert.ok(!results.has('Body'), 'base64 is never selected');
  const failing = await runSample({ obj: 'X', fields, where: '', size: 200, order: 'Id DESC', run });
  assert.equal(failing.results.get('Comments').status, 'error');
});

test('buildRows, buckets, summary, sort and CSV', () => {
  const fields = fillFields(DESCRIBE);
  const results = new Map([
    ['Name', { filled: 10, total: 10, status: 'ok' }],
    ['BillingCity', { filled: 0, total: 10, status: 'ok' }],
    ['Flag__c', { filled: 0, total: 10, status: 'ok' }],
    ['Comments', { filled: 2, total: 10, status: 'ok' }],
    ['Geo__Latitude__s', { filled: null, total: 10, status: 'error', error: 'x' }],
  ]);
  const meta = new Map([['flag__c', { id: '00N1', created: '2026-12-01T00:00:00.000+0000', refCount: 0, refs: [] }]]);
  const rows = buildRows(fields, results, meta);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(by.Name.pct, 1);
  assert.equal(by.BillingCity.pct, 0);
  assert.equal(by.Geo__Latitude__s.status, 'error');
  assert.equal(by.Geo__Latitude__s.pct, null);
  assert.equal(by.Body.status, 'uncountable');
  assert.equal(by.Description.status, 'uncountable', 'long text cannot be counted in full mode');
  assert.equal(by.CreatedDate.status, 'pending');
  assert.equal(buildRows(fields, results, meta, 'sample').find((r) => r.name === 'Description').status, 'pending');
  assert.equal(buildRows(fields, results, meta, 'sample').find((r) => r.name === 'Body').status, 'uncountable');
  assert.equal(by.Flag__c.refCount, 0);
  assert.equal(by.Flag__c.id, '00N1');
  assert.equal(by.Name.refCount, null);
  assert.ok(inBucket(by.BillingCity, 'empty'));
  assert.ok(!inBucket(by.Comments, 'empty'));
  assert.ok(!inBucket(by.Comments, 'lt5'));
  assert.ok(inBucket(by.Comments, 'lt25'));
  assert.ok(!inBucket(by.Geo__Latitude__s, 'lt25'));
  assert.ok(inBucket(by.Geo__Latitude__s, 'all'));
  const s = summary(rows);
  assert.equal(s.counted, 4);
  assert.equal(s.empty, 2);
  assert.equal(s.lt5, 2);
  assert.equal(s.lt25, 3);
  assert.equal(s.noRefs, 1);
  assert.equal(s.uncounted, rows.length - 4);
  const sorted = sortRows(rows);
  assert.deepEqual(sorted.slice(0, 2).map((r) => r.name).sort(), ['BillingCity', 'Flag__c']);
  assert.equal(sorted[3].name, 'Name');
  const csv = csvRows([by.Comments, by.Flag__c, by.Body]);
  assert.equal(csv[0].pct, 20);
  assert.equal(csv[1].created, '2026-12-01');
  assert.equal(csv[1].custom, 'Y');
  assert.equal(csv[2].error, 'base64');
  assert.equal(pct({ filled: 1, total: 0 }), null);
});

test('pctText and ageDays', () => {
  assert.equal(pctText(0.5), '50');
  assert.equal(pctText(0.0123), '1,2');
  assert.equal(pctText(0.0123, 'en-US'), '1.2');
  assert.equal(pctText(0.00001), '0,01');
  assert.equal(pctText(0), '0');
  assert.equal(pctText(null), '');
  assert.equal(ageDays('2026-12-01T00:00:00Z', Date.parse('2026-12-11T00:00:00Z')), 10);
  assert.equal(ageDays(null), null);
});
