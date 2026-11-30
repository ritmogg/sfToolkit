import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPlans, planSummary, planNotes, costVerdict } from '../src/lib/queryPlan.js';
import { SalesforceClient, API_VERSION } from '../src/lib/sfApi.js';

const RESPONSE = {
  plans: [
    { cardinality: 2, fields: ['Name'], leadingOperationType: 'Index', notes: [], relativeCost: 0.0123, sObjectCardinality: 1500, sobjectType: 'Account' },
    {
      cardinality: 2, fields: [], leadingOperationType: 'TableScan',
      notes: [{ description: 'Not considering filter for optimization because unindexed', fields: ['Industry'], tableEnumOrId: 'Account' }],
      relativeCost: 2.4, sObjectCardinality: 1500, sobjectType: 'Account',
    },
  ],
  sourceQuery: "SELECT Id FROM Account WHERE Name = 'Acme' AND Industry = 'Tech'",
};

test('cost verdicts', () => {
  assert.equal(costVerdict(0.5).tone, 'ok');
  assert.equal(costVerdict(0.5).label, 'Seçici');
  assert.equal(costVerdict(1).tone, 'warn');
  assert.equal(costVerdict(1.7).tone, 'danger');
  assert.match(costVerdict(3).text, /tablo taraması/);
  assert.equal(costVerdict(NaN).label, 'Bilinmiyor');
});

test('formatPlans keeps order, labels operations and notes', () => {
  const rows = formatPlans(RESPONSE);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].chosen, true);
  assert.equal(rows[1].chosen, false);
  assert.equal(rows[0].operationLabel, 'Index');
  assert.equal(rows[1].operationLabel, 'Tablo taraması');
  assert.equal(rows[0].costText, '0,012');
  assert.equal(rows[0].cardinalityText, '2 / 1.500');
  assert.ok(Math.abs(rows[0].ratio - 2 / 1500) < 1e-12);
  assert.deepEqual(rows[1].notes, [{ description: 'Not considering filter for optimization because unindexed', fields: ['Industry'], table: 'Account' }]);
  assert.equal(rows[1].verdict.tone, 'danger');
  assert.deepEqual(formatPlans(null), []);
  assert.deepEqual(formatPlans({ plans: [{ leadingOperationType: 'Mystery' }] })[0].operationLabel, 'Mystery');
});

test('planSummary describes the chosen plan', () => {
  const s = planSummary(formatPlans(RESPONSE));
  assert.equal(s.tone, 'ok');
  assert.match(s.title, /^Seçici · maliyet 0,012/);
  assert.match(s.text, /Index kullanılıyor \(Name\)/);
  assert.match(s.text, /Tahmini 2 kayıt; nesnedeki 1\.500 kaydın yüzde 0,1/);
  const scan = planSummary(formatPlans({ plans: [RESPONSE.plans[1]] }));
  assert.equal(scan.tone, 'danger');
  assert.match(scan.text, /tüm tablo taranıyor/);
  assert.equal(planSummary([]).title, 'Plan dönmedi');
});

test('real REST shape (sobjectCardinality) and a cheap table scan on a small object', () => {
  // As devOrg1 returned it for: SELECT Id, Name FROM Account WHERE Industry = 'Energy'
  const rows = formatPlans({ plans: [{ cardinality: 2, fields: [], leadingOperationType: 'TableScan', notes: [], relativeCost: 0.775, sobjectCardinality: 13, sobjectType: 'Account' }] });
  assert.equal(rows[0].sObjectCardinality, 13);
  assert.equal(rows[0].cardinalityText, '2 / 13');
  const s = planSummary(rows);
  assert.equal(s.tone, 'ok');
  assert.match(s.text, /tüm tablo taranıyor/);
  assert.match(s.text, /kayıt az olduğu için tarama şimdilik ucuz/);
  assert.doesNotMatch(s.text, /index kullanılır/);
});

test('planNotes de-duplicates notes repeated across plans', () => {
  const twice = { plans: [RESPONSE.plans[1], { ...RESPONSE.plans[1], relativeCost: 3 }] };
  assert.equal(planNotes(formatPlans(twice)).length, 1);
});

test('client.explain is a GET with the SOQL url-encoded', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, json: async () => RESPONSE }; };
  try {
    const c = new SalesforceClient({ apiHost: 'x.my.salesforce.com', sid: 's' });
    const res = await c.explain("SELECT Id FROM Account WHERE Name = 'A&B'");
    assert.equal(res, RESPONSE);
    assert.equal(calls[0].url, `https://x.my.salesforce.com/services/data/${API_VERSION}/query/?explain=SELECT%20Id%20FROM%20Account%20WHERE%20Name%20%3D%20'A%26B'`);
    assert.equal(calls[0].opts.method, undefined);
  } finally {
    globalThis.fetch = orig;
  }
});

test('costVerdict and planSummary in English', async () => {
  const { setLang } = await import('../src/i18n/index.js');
  setLang('en');
  try {
    assert.equal(costVerdict(0.5).label, 'Selective');
    const rows = formatPlans({ plans: [{ leadingOperationType: 'TableScan', relativeCost: 2, cardinality: 10, sobjectCardinality: 100, fields: [], notes: [] }] });
    assert.equal(rows[0].operationLabel, 'Table scan');
    assert.match(planSummary(rows).title, /^Not selective · cost 2$/);
  } finally {
    setLang('tr');
  }
});
