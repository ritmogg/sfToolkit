import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { minutesLeft, flagFor, startLogging, deleteLogs } from '../src/lib/traceFlags.js';
import { toolingWrite } from '../src/lib/toolingWrite.js';
import { parseLog, groupQueries, querySignature, selfTime, formatNs, categoryOf } from '../src/lib/apexLog.js';

const LOG = readFileSync(new URL('./fixtures/sample.log', import.meta.url), 'utf8');

test('header levels and events, with multi-line continuations', () => {
  const log = parseLog(LOG);
  assert.equal(log.header.apiVersion, '62.0');
  assert.equal(log.header.levels.APEX_CODE, 'FINEST');
  assert.equal(log.events[0].type, 'USER_INFO');
  assert.equal(log.duration, 18000000);
  const dbg = log.events.find((e) => e.type === 'USER_DEBUG');
  assert.equal(dbg.line, 10);
  assert.match(dbg.text, /Industry=Tech/);
});

test('call tree nests units, methods, SOQL and DML with timings and counts', () => {
  const { tree } = parseLog(LOG);
  const exec = tree.children[0];
  assert.equal(exec.kind, 'execution');
  const unit = exec.children[0];
  assert.equal(unit.kind, 'unit');
  assert.equal(unit.name, '__sfdc_trigger/AccountTrigger');
  assert.equal(unit.end - unit.start, 16700000);
  const method = unit.children[0];
  assert.equal(method.name, 'AccountService.enrich(List<Account>)');
  assert.deepEqual(method.children.map((c) => c.kind), ['soql', 'soql', 'dml']);
  assert.equal(method.soql, 2);
  assert.equal(method.dml, 1);
  assert.equal(exec.soql, 2);
  assert.equal(selfTime(method), 13000000 - (2000000 + 3000000 + 4000000));
});

test('SOQL rows/durations, repeated query grouping, DML names', () => {
  const log = parseLog(LOG);
  assert.deepEqual(log.soql.map((q) => [q.rows, q.duration, q.src]), [[2, 2000000, '12'], [0, 3000000, '12']]);
  const groups = groupQueries(log.soql);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].rows, 2);
  assert.equal(log.dml[0].name, 'Update Contact (2 satır)');
});

test('debug lines, errors with stack continuation, limits', () => {
  const log = parseLog(LOG);
  assert.deepEqual(log.debug.map((d) => [d.level, d.src, d.message]), [['DEBUG', '15', 'enriched: {Name=Acme,\nIndustry=Tech}']]);
  assert.deepEqual(log.errors.map((e) => e.type), ['EXCEPTION_THROWN', 'FATAL_ERROR']);
  assert.match(log.errors[1].message, /Class\.AccountService\.enrich: line 25/);
  assert.deepEqual(log.limits[0].items.find((i) => i.name === 'Number of SOQL queries'), { name: 'Number of SOQL queries', used: 2, max: 100 });
  assert.equal(log.limits[0].ns, '(default)');
});

test('tolerates truncated logs with unclosed blocks', () => {
  const cut = LOG.split('\n').slice(0, 8).join('\n');
  const log = parseLog(cut);
  const unit = log.tree.children[0].children[0];
  assert.equal(unit.end, log.tree.end);
});

test('helpers', () => {
  assert.equal(querySignature("SELECT Id FROM A WHERE Name = 'x' AND N = 5 AND Id IN :ids"), 'SELECT Id FROM A WHERE Name = ? AND N = ? AND Id IN :?');
  assert.equal(formatNs(1500000), '1.5 ms');
  assert.equal(formatNs(2500000000), '2.50 sn');
  assert.equal(categoryOf('FATAL_ERROR'), 'error');
  assert.equal(categoryOf('SOQL_EXECUTE_BEGIN'), 'soql');
});


test('minutesLeft and flagFor', () => {
  const now = Date.parse('2026-10-22T10:00:00Z');
  const flag = { TracedEntityId: '005a', StartDate: '2026-10-22T09:50:00Z', ExpirationDate: '2026-10-22T10:29:30Z' };
  assert.equal(minutesLeft(flag, now), 30);
  assert.equal(minutesLeft({ ...flag, ExpirationDate: '2026-10-22T09:59:00Z' }, now), 0);
  assert.equal(minutesLeft(null, now), 0);
  assert.equal(flagFor([flag], '005a'), flag);
  assert.equal(flagFor([flag], '005b'), null);
});

test('toolingWrite refuses anything outside the allowlist', async () => {
  await assert.rejects(toolingWrite({}, 'DELETE', 'ApexClass', '1'), /izinli değil/);
  await assert.rejects(toolingWrite({}, 'POST', 'ValidationRule'), /izinli değil/);
});

test('startLogging reuses an existing flag, otherwise creates debug level + flag', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push([opts.method, url.replace(/^.*\/sobjects\//, ''), JSON.parse(opts.body ?? 'null')]);
    return new Response(JSON.stringify({ id: url.includes('DebugLevel') ? '7dl' : '7tf' }), { status: 201 });
  };
  try {
    const client = { base: 'https://x', sid: 's', cache: new Map(), toolingQuery: async () => [] };
    await startLogging(client, '005a', 30, [{ Id: '7tfOld', TracedEntityId: '005a' }]);
    assert.equal(calls[0][0], 'PATCH');
    assert.equal(calls[0][1], 'TraceFlag/7tfOld');
    calls.length = 0;
    await startLogging(client, '005b', 60, []);
    assert.deepEqual(calls.map((c) => [c[0], c[1]]), [['POST', 'DebugLevel/'], ['POST', 'TraceFlag/']]);
    assert.equal(calls[1][2].DebugLevelId, '7dl');
    assert.equal(calls[1][2].LogType, 'USER_DEBUG');
    assert.equal(Date.parse(calls[1][2].ExpirationDate) - Date.parse(calls[1][2].StartDate), 3600000);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('deleteLogs deletes each ApexLog via Tooling DELETE and reports failures', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push([opts.method, url.replace(/^.*\/tooling\/sobjects\//, '')]);
    if (url.endsWith('07Lbad')) return new Response(JSON.stringify([{ message: 'entity is deleted' }]), { status: 404 });
    return new Response(null, { status: 204 });
  };
  try {
    const client = { base: 'https://x', sid: 's', cache: new Map() };
    const { deleted, failed } = await deleteLogs(client, ['07La', '07Lb', '07Lbad', '07La'], 2);
    assert.deepEqual(calls.map((c) => c[0]), ['DELETE', 'DELETE', 'DELETE']);
    assert.deepEqual(calls.map((c) => c[1]).sort(), ['ApexLog/07La', 'ApexLog/07Lb', 'ApexLog/07Lbad']);
    assert.deepEqual(deleted.sort(), ['07La', '07Lb']);
    assert.deepEqual(failed, [{ id: '07Lbad', message: 'entity is deleted' }]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
