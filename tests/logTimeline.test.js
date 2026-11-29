import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLog } from '../src/lib/apexLog.js';
import { flattenTree, flameLayout, timeTicks, findLoops, slowestNodes, limitUsage, analyzeLog, toneFor } from '../src/lib/logTimeline.js';

const LOG = readFileSync(new URL('./fixtures/timeline.log', import.meta.url), 'utf8');
const MS = 1e6;

test('fixture parses into nested units, flow elements, validation and callout', () => {
  const log = parseLog(LOG);
  assert.equal(log.truncated, false);
  assert.equal(log.orphanEnds, 0);
  const exec = log.tree.children[0];
  assert.equal(exec.kind, 'execution');
  assert.deepEqual(exec.children.map((c) => c.kind), ['unit', 'unit', 'unit', 'unit']);
  const [before, validation, after, flow] = exec.children;
  assert.equal(before.soql, 6);
  assert.equal(validation.children[0].kind, 'validation');
  assert.equal(validation.children[0].name, 'Validation: Close_Date_Required');
  assert.equal(after.dml, 5);
  const callout = after.children[0].children.find((c) => c.kind === 'callout');
  assert.equal(callout.end - callout.start, 120 * MS);
  const interview = flow.children[0];
  assert.equal(interview.kind, 'flow');
  assert.equal(interview.name, 'Flow: Opportunity_After_Save');
  assert.deepEqual(interview.children.map((c) => [c.kind, c.name]), [['flow-element', 'FlowDecision Is_Big_Deal'], ['flow-element', 'FlowRecordUpdate Update_Account']]);
  assert.equal(interview.children[1].children[0].kind, 'dml');
  assert.equal(flattenTree(log.tree).length, 1 + 4 + 2 + 6 + 1 + 1 + 1 + 5 + 1 + 1 + 2 + 1);
});

test('flame layout: fractions of the window, depth, tiny bars hidden, zoom window', () => {
  const log = parseLog(LOG);
  const full = flameLayout(log.tree);
  const exec = full.bars.find((b) => b.kind === 'execution');
  assert.equal(exec.depth, 0);
  assert.ok(exec.x > 0 && exec.x < 0.01);
  assert.ok(Math.abs(exec.x + exec.w - 1) < 1e-9);
  const callout = full.bars.find((b) => b.kind === 'callout');
  assert.equal(callout.depth, 3);
  assert.equal(callout.duration, 120 * MS);
  // The constructor (0.2 ms of ~210 ms) is under the default minimum width.
  assert.ok(!full.bars.some((b) => b.name.includes('OpportunityTriggerHandler()')));
  assert.ok(full.hidden >= 1);
  // The 0.3 ms validation unit is under the minimum; with a finer minimum its zero-length rule shows.
  assert.ok(!full.bars.some((b) => b.kind === 'validation'));
  assert.ok(flameLayout(log.tree, { minFraction: 0.001 }).bars.some((b) => b.kind === 'validation' && b.w === 0.001));
  assert.equal(full.depth, 5);

  // Zoom into the before trigger: the constructor becomes visible, later units drop out.
  const before = log.tree.children[0].children[0];
  const zoom = flameLayout(log.tree, { from: before.start, to: before.end });
  assert.ok(zoom.bars.some((b) => b.name.includes('OpportunityTriggerHandler()')));
  assert.ok(!zoom.bars.some((b) => b.kind === 'callout'));
  const unit = zoom.bars.find((b) => b.node === before);
  assert.equal(unit.x, 0);
  assert.equal(unit.w, 1);
  for (const b of zoom.bars) assert.ok(b.x >= 0 && b.x + b.w <= 1 + 1e-9);

  assert.equal(flameLayout(log.tree, { maxDepth: 2 }).depth, 2);
});

test('time axis ticks are round steps inside the window', () => {
  const ticks = timeTicks(0, 210 * MS);
  assert.deepEqual(ticks.map((t) => t.at / MS), [0, 50, 100, 150, 200]);
  assert.ok(ticks.every((t) => t.x >= 0 && t.x <= 1));
  assert.deepEqual(timeTicks(5, 5), []);
  const zoom = timeTicks(3 * MS, 4 * MS, 4);
  assert.deepEqual(zoom.map((t) => Math.round(t.at / 1000)), [3000, 3500, 4000]);
});

test('loop detection: same SOQL / DML shape 5+ times in one code unit', () => {
  const log = parseLog(LOG);
  const loops = findLoops(log);
  assert.equal(loops.length, 2);
  const [soql, dml] = loops;
  assert.equal(soql.kind, 'soql');
  assert.equal(soql.count, 6);
  assert.equal(soql.unit, '__sfdc_trigger/OpportunityTrigger');
  assert.match(soql.signature, /FROM Account WHERE Id = :\? LIMIT \?/);
  assert.deepEqual(soql.srcLines, ['42']);
  assert.equal(soql.duration, 6 * 1.5 * MS);
  assert.equal(dml.kind, 'dml');
  assert.equal(dml.count, 5);
  assert.equal(dml.signature, 'Insert Task');
  // The single Account update in the flow is not a loop; a higher threshold drops the DML group.
  assert.equal(findLoops(log, 6).length, 1);
});

test('loop detection is per code unit: the same query split across two units is not flagged', () => {
  const q = (ns, i) => [
    `10:00:00.0 (${ns})|SOQL_EXECUTE_BEGIN|[3]|Aggregations:0|SELECT Id FROM Contact WHERE Id = '003${i}'`,
    `10:00:00.0 (${ns + 10})|SOQL_EXECUTE_END|[3]|Rows:1`,
  ];
  const unit = (start, name, body) => [`10:00:00.0 (${start})|CODE_UNIT_STARTED|[EXTERNAL]|${name}`, ...body, `10:00:00.0 (${start + 900})|CODE_UNIT_FINISHED|${name}`];
  const text = ['62.0 APEX_CODE,FINE',
    ...unit(100, 'A', [0, 1, 2].flatMap((i) => q(200 + i * 100, i))),
    ...unit(2000, 'B', [3, 4, 5].flatMap((i) => q(2100 + i * 100, i)))].join('\n');
  const log = parseLog(text);
  assert.equal(findLoops(log).length, 0);
  assert.equal(findLoops(log, 3).length, 2); // literals are normalised away
});

test('slowest nodes by self time, execution excluded', () => {
  const log = parseLog(LOG);
  const slow = slowestNodes(log);
  assert.equal(slow.length, 10);
  assert.equal(slow[0].kind, 'callout');
  assert.equal(slow[0].self, 120 * MS);
  assert.equal(slow[1].name, 'OpportunityTriggerHandler.recalculateScores(List<Opportunity>)');
  assert.equal(slow[1].self, 38 * MS);
  assert.ok(!slow.some((s) => s.kind === 'execution'));
  for (let i = 1; i < slow.length; i++) assert.ok(slow[i - 1].self >= slow[i].self);
  assert.equal(slowestNodes(log, 3).length, 3);
});

test('limit usage percentages, main limits first, unused minor limits dropped', () => {
  const log = parseLog(LOG);
  const [def] = limitUsage(log);
  assert.equal(def.ns, '(default)');
  assert.deepEqual(def.rows.slice(0, 4).map((r) => r.key), ['soql', 'dml', 'cpu', 'heap']);
  const cpu = def.rows.find((r) => r.key === 'cpu');
  assert.equal(cpu.pct, 0.92);
  assert.equal(cpu.tone, 'danger');
  assert.equal(def.rows.find((r) => r.key === 'heap').tone, 'warn');
  assert.equal(def.rows.find((r) => r.key === 'soql').pct, 0.06);
  assert.ok(!def.rows.some((r) => /Email Invocations/.test(r.name)));
  assert.equal(toneFor(0.69), 'ok');
});

test('a limit line without "out of" falls back to the default max', () => {
  const log = { limits: [{ ns: 'acme', items: [{ name: 'Number of SOQL queries', used: 50, max: 0 }] }] };
  assert.equal(limitUsage(log)[0].rows[0].pct, 0.5);
});

test('analyzeLog summarises problems', () => {
  const a = analyzeLog(parseLog(LOG));
  assert.equal(a.loops.length, 2);
  assert.deepEqual(a.hotLimits.map((r) => r.key), ['cpu', 'heap']);
  assert.equal(a.truncated, false);
  assert.equal(a.count, 4);
});

test('truncated log: unclosed nodes end with the log, limits missing, no crash', () => {
  const cut = LOG.split('\n').slice(0, 20).join('\n'); // stops inside the 5th query of the loop
  const log = parseLog(cut);
  assert.equal(log.truncated, true);
  const a = analyzeLog(log);
  assert.equal(a.unclosed, 4); // execution, code unit, method, the open query
  assert.equal(a.limits.length, 0);
  assert.equal(a.loops[0]?.count, 5); // 4 finished + the open one
  const layout = flameLayout(log.tree);
  assert.ok(layout.bars.every((b) => Number.isFinite(b.x) && Number.isFinite(b.w)));
  assert.ok(layout.bars.some((b) => b.unclosed));
});

test('size-limit marker and orphan END events are handled', () => {
  const text = ['62.0 APEX_CODE,FINE',
    '10:00:00.0 (100)|METHOD_EXIT|[9]|Foo.bar()',
    '10:00:00.0 (150)|DML_END|[9]',
    '10:00:00.0 (200)|CODE_UNIT_STARTED|[EXTERNAL]|X',
    '10:00:00.0 (900)|CODE_UNIT_FINISHED|X',
    '*** Skipped 2048 bytes of detailed log'].join('\n');
  const log = parseLog(text);
  assert.equal(log.orphanEnds, 2);
  assert.equal(log.truncated, true);
  assert.equal(log.tree.children.length, 1);
  assert.equal(analyzeLog(log).orphanEnds, 2);
  // An END closing an outer BEGIN closes (and flags) the inner node left open.
  const nested = parseLog(['62.0 APEX_CODE,FINE',
    '10:00:00.0 (100)|CODE_UNIT_STARTED|[EXTERNAL]|U',
    '10:00:00.0 (200)|METHOD_ENTRY|[1]|01p|A.b()',
    '10:00:00.0 (300)|CODE_UNIT_FINISHED|U'].join('\n'));
  const m = nested.tree.children[0].children[0];
  assert.equal(m.end, 300);
  assert.equal(m.unclosed, true);
  assert.equal(nested.truncated, false);
});

test('empty log', () => {
  const log = parseLog('');
  assert.deepEqual(flameLayout(log.tree).bars, []);
  assert.deepEqual(analyzeLog(log).slowest, []);
});
