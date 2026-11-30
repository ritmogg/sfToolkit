import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  coverageRows, sortCoverage, coverageTotals, orgWidePercent, filterCoverage, formatPct, csvRows, CSV_COLUMNS, csvColumns,
  annotateLines, uncoveredRanges, coverageDetailQuery, bodyQuery, typeOfId, setupUrlFor,
} from '../src/lib/coverage.js';
import { toDelimited } from '../src/lib/records.js';

const AGG = [
  { ApexClassOrTriggerId: '01p000000000001AAA', ApexClassOrTrigger: { Name: 'AccountService' }, NumLinesCovered: 90, NumLinesUncovered: 10 },
  { ApexClassOrTriggerId: '01p000000000002AAA', ApexClassOrTrigger: { Name: 'InvoiceBatch' }, NumLinesCovered: 30, NumLinesUncovered: 70 },
  { ApexClassOrTriggerId: '01p000000000003AAA', ApexClassOrTrigger: { Name: 'LegacyUtil' }, NumLinesCovered: 0, NumLinesUncovered: 40 },
  { ApexClassOrTriggerId: '01q000000000001AAA', ApexClassOrTrigger: { Name: 'AccountTrigger' }, NumLinesCovered: 0, NumLinesUncovered: 5 },
  { ApexClassOrTriggerId: '01q000000000002AAA', ApexClassOrTrigger: { Name: 'CaseTrigger' }, NumLinesCovered: 4, NumLinesUncovered: 0 },
  { ApexClassOrTriggerId: '01p000000000004AAA', ApexClassOrTrigger: { Name: 'Constants' }, NumLinesCovered: 0, NumLinesUncovered: 0 },
];
const TRIGGERS = [
  { Id: '01q000000000001AAA', Name: 'AccountTrigger', TableEnumOrId: 'Account', Status: 'Active' },
  { Id: '01q000000000003AAA', Name: 'LeadTrigger', TableEnumOrId: 'Lead', Status: 'Active' },
  { Id: '01q000000000004AAA', Name: 'OldTrigger', TableEnumOrId: 'Lead', Status: 'Inactive' },
];

test('rows: type from id prefix, percent, status, blockers, untested triggers added', () => {
  const rows = coverageRows(AGG, TRIGGERS);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(rows.length, 7);
  assert.equal(by.AccountService.type, 'class');
  assert.equal(by.AccountService.pct, 0.9);
  assert.equal(by.AccountService.status, 'ok');
  assert.equal(by.InvoiceBatch.status, 'low');
  assert.equal(by.LegacyUtil.status, 'zero');
  assert.equal(by.LegacyUtil.blocker, false);
  assert.equal(by.AccountTrigger.type, 'trigger');
  assert.equal(by.AccountTrigger.blocker, true);
  assert.equal(by.AccountTrigger.object, 'Account');
  assert.equal(by.CaseTrigger.blocker, false);
  assert.equal(by.LeadTrigger.status, 'nodata');
  assert.equal(by.LeadTrigger.blocker, true);
  assert.equal(by.LeadTrigger.pct, 0);
  assert.ok(!by.OldTrigger, 'inactive triggers need no coverage');
  assert.equal(by.Constants.pct, null);
  assert.equal(by.Constants.status, 'empty');
});

test('duplicate aggregate rows keep the larger line count', () => {
  const rows = coverageRows([
    { ApexClassOrTriggerId: '01pX', ApexClassOrTrigger: { Name: 'A' }, NumLinesCovered: 1, NumLinesUncovered: 1 },
    { ApexClassOrTriggerId: '01pX', ApexClassOrTrigger: { Name: 'A' }, NumLinesCovered: 5, NumLinesUncovered: 5 },
    { ApexClassOrTriggerId: '01pX', ApexClassOrTrigger: { Name: 'A' }, NumLinesCovered: 2, NumLinesUncovered: 0 },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].total, 10);
});

test('sort: lowest coverage first, no-line rows last', () => {
  const names = sortCoverage(coverageRows(AGG, TRIGGERS)).map((r) => r.name);
  assert.deepEqual(names, ['LegacyUtil', 'AccountTrigger', 'LeadTrigger', 'InvoiceBatch', 'AccountService', 'CaseTrigger', 'Constants']);
});

test('totals and org-wide percent', () => {
  const t = coverageTotals(coverageRows(AGG, TRIGGERS));
  assert.equal(t.count, 7);
  assert.equal(t.triggers, 3);
  assert.equal(t.covered, 124);
  assert.equal(t.total, 249);
  assert.ok(Math.abs(t.pct - 124 / 249) < 1e-12);
  assert.equal(t.low, 1);
  assert.equal(t.zero, 3);
  assert.equal(t.blockers, 2);
  assert.equal(coverageTotals([]).pct, null);
  assert.equal(orgWidePercent([{ PercentCovered: 78 }]), 78);
  assert.equal(orgWidePercent([]), null);
});

test('filters: search (Turkish-safe fold), type, problems, zero, blockers', () => {
  const rows = coverageRows(AGG, TRIGGERS);
  assert.deepEqual(filterCoverage(rows, { q: 'INVOICE' }).map((r) => r.name), ['InvoiceBatch']);
  assert.deepEqual(filterCoverage(rows, { q: 'lead' }).map((r) => r.name), ['LeadTrigger']);
  assert.equal(filterCoverage(rows, { type: 'trigger' }).length, 3);
  assert.equal(filterCoverage(rows, { filter: 'problems' }).length, 4);
  assert.equal(filterCoverage(rows, { filter: 'zero' }).length, 3);
  assert.deepEqual(filterCoverage(rows, { filter: 'blockers' }).map((r) => r.name).sort(), ['AccountTrigger', 'LeadTrigger']);
});

test('formatting and CSV', () => {
  assert.equal(formatPct(0.756), '%75,6');
  assert.equal(formatPct(null), '—');
  const csv = toDelimited(CSV_COLUMNS, csvRows(sortCoverage(coverageRows(AGG, TRIGGERS))));
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'Ad,Tür,Kapsam %,Kapsanan satır,Kapsanmayan satır,Toplam satır,Durum,Deploy engeli,Id');
  assert.equal(lines[1], 'LegacyUtil,Sınıf,0.0,0,40,40,%0,,01p000000000003AAA');
  assert.match(lines[3], /^LeadTrigger,Trigger,0\.0,0,0,0,Test edilmemiş,Evet,/);
  assert.match(lines.at(-1), /^Constants,Sınıf,,0,0,0,Satır yok,,/);
});

test('line annotation and uncovered ranges', () => {
  const body = 'public class A {\r\n  public void x() {\n    a();\n    b();\n    c();\n  }\n}';
  const lines = annotateLines(body, { coveredLines: [2, 3], uncoveredLines: [4, 5] });
  assert.equal(lines.length, 7);
  assert.deepEqual(lines.map((l) => l.state), [null, 'covered', 'covered', 'uncovered', 'uncovered', null, null]);
  assert.equal(lines[1].text, '  public void x() {');
  assert.deepEqual(uncoveredRanges(annotateLines('1\n2\n3\n4\n5\n6', { uncoveredLines: [1, 2, 4, 6] })), [[1, 2], [4, 4], [6, 6]]);
  assert.deepEqual(annotateLines('', null).map((l) => l.state), [null]);
});

test('queries and links', () => {
  assert.equal(typeOfId('01q000000000001'), 'trigger');
  assert.equal(typeOfId('01p000000000001'), 'class');
  assert.match(coverageDetailQuery("01p'x"), /WHERE ApexClassOrTriggerId = '01p\\'x'$/);
  assert.match(bodyQuery('01q000000000001AAA'), /FROM ApexTrigger WHERE Id = '01q000000000001AAA'/);
  assert.match(bodyQuery('01p000000000001AAA'), /FROM ApexClass /);
  assert.equal(setupUrlFor({ id: '01p000000000001AAA', type: 'class' }), '/lightning/setup/ApexClasses/page?address=%2F01p000000000001AAA');
});

test('English: percent format and CSV headers', async () => {
  const { setLang } = await import('../src/i18n/index.js');
  setLang('en');
  try {
    assert.equal(formatPct(0.756), '75.6%');
    const csv = toDelimited(csvColumns(), csvRows(sortCoverage(coverageRows(AGG, TRIGGERS))));
    assert.match(csv.split('\n')[0], /^Name,Type,Coverage %,Covered lines/);
    assert.match(csv, /LegacyUtil,Class,0\.0,0,40,40,0%,,/);
  } finally {
    setLang('tr');
  }
});
