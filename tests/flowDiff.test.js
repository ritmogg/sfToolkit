import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffFlows, normalize, flatten } from '../src/lib/flowDiff.js';
import { diffWords } from '../src/lib/textDiff.js';
import { extractFlowId, toApiHost } from '../src/lib/sfApi.js';
import { v1, v2 } from '../src/demo/sampleFlow.js';

const find = (result, type, name) => result.groups.find((g) => g.type === type)?.items.find((i) => i.name === name);

test('normalize drops nulls, empty strings and empty collections', () => {
  assert.deepEqual(normalize({ a: null, b: [], c: {}, d: '', e: { f: null }, g: 0, h: false }), { g: 0, h: false });
  assert.equal(normalize({ a: null }), undefined);
});

test('normalize strips canvas positions only when ignoreLayout is set', () => {
  assert.deepEqual(normalize({ locationX: 1, name: 'x' }, { ignoreLayout: true }), { name: 'x' });
  assert.deepEqual(normalize({ locationX: 1, name: 'x' }), { locationX: 1, name: 'x' });
});

test('flatten collapses values, references and connectors into readable leaves', () => {
  const flat = flatten(normalize({
    rightValue: { stringValue: null, elementReference: 'myVar' },
    connector: { isGoTo: null, targetReference: 'Next' },
    rules: [{ name: 'R1', label: 'Rule 1' }],
  }));
  assert.equal(flat.get('rightValue').value, '{!myVar}');
  assert.equal(flat.get('connector').value, 'Next');
  assert.equal(flat.get('connector').connector, true);
  assert.equal(flat.get('rules[R1].label').label, 'Sonuçlar › R1 › Etiket');
});

test('identical versions produce no changes', () => {
  const r = diffFlows(v1, structuredClone(v1), { ignoreLayout: true });
  assert.deepEqual(r.groups, []);
  assert.equal(r.summary.modified + r.summary.added + r.summary.removed, 0);
});

test('status-only differences are ignored', () => {
  const r = diffFlows(v1, { ...structuredClone(v1), status: 'Active' }, { ignoreLayout: true });
  assert.deepEqual(r.groups, []);
});

test('detects added, removed and modified elements', () => {
  const r = diffFlows(v1, v2, { ignoreLayout: true });
  assert.equal(find(r, 'assignments', 'Set_Warm').status, 'added');
  assert.equal(find(r, 'assignments', 'Set_Cold').status, 'removed');
  assert.equal(find(r, 'decisions', 'Check_Revenue').status, 'modified');
  assert.equal(find(r, 'formulas', 'RevenueLabel').status, 'modified');
  assert.equal(find(r, 'assignments', 'Set_Hot'), undefined, 'layout-only change must be hidden');
  assert.deepEqual(r.summary, { added: 1, removed: 1, modified: 3, unchanged: 3 });
});

test('reports property-level changes with before/after values', () => {
  const r = diffFlows(v1, v2, { ignoreLayout: true });
  const decision = find(r, 'decisions', 'Check_Revenue');
  const threshold = decision.changes.find((c) => c.path === 'rules[High_Revenue].conditions[1].rightValue');
  assert.equal(threshold.before, 1000000);
  assert.equal(threshold.after, 5000000);
  const newOutcome = decision.changes.find((c) => c.path === 'rules[Medium_Revenue].connector');
  assert.equal(newOutcome.before, undefined);
  assert.equal(newOutcome.after, 'Set_Warm');
  assert.equal(newOutcome.connector, true);

  const settings = find(r, 'settings', 'Flow');
  assert.deepEqual(settings.changes.map((c) => [c.path, c.before, c.after]), [['description', undefined, 'Adds a Warm tier']]);
});

test('layout changes are reported when ignoreLayout is off', () => {
  const r = diffFlows(v1, v2, { ignoreLayout: false });
  const hot = find(r, 'assignments', 'Set_Hot');
  assert.deepEqual(hot.changes.map((c) => [c.path, c.before, c.after]), [['locationX', 50, 10]]);
});

test('unknown element arrays are still compared', () => {
  const r = diffFlows({ futureThings: [{ name: 'A', x: 1 }] }, { futureThings: [{ name: 'A', x: 2 }] });
  assert.equal(find(r, 'futureThings', 'A').changes[0].after, 2);
});

test('diffWords marks only the changed tokens', () => {
  const ops = diffWords('IF(x > 1000000, "Big")', 'IF(x > 5000000, "Big")');
  assert.deepEqual(ops, [
    { op: 'eq', text: 'IF(x > ' },
    { op: 'del', text: '1000000' },
    { op: 'add', text: '5000000' },
    { op: 'eq', text: ', "Big")' },
  ]);
});

test('extractFlowId reads Flow Builder and Setup URLs', () => {
  assert.equal(
    extractFlowId('https://acme.lightning.force.com/builder_platform_interaction/flowBuilder.app?flowId=301gK00001ZSe2fQAD'),
    '301gK00001ZSe2fQAD',
  );
  assert.equal(
    extractFlowId('https://acme.lightning.force.com/lightning/setup/Flows/page?address=%2F300gK00001NuQcVQAV'),
    '300gK00001NuQcVQAV',
  );
  assert.equal(extractFlowId('https://acme.lightning.force.com/lightning/page/home'), null);
});

test('toApiHost maps Lightning and setup domains to My Domain', () => {
  assert.equal(toApiHost('acme.lightning.force.com'), 'acme.my.salesforce.com');
  assert.equal(toApiHost('acme--uat.sandbox.lightning.force.com'), 'acme--uat.sandbox.my.salesforce.com');
  assert.equal(toApiHost('acme.my.salesforce-setup.com'), 'acme.my.salesforce.com');
});
