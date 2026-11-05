import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffFlows } from '../src/lib/flowDiff.js';
import { buildGraph, layoutGraph, NODE_W } from '../src/lib/flowGraph.js';
import { v1, v2 } from '../src/demo/sampleFlow.js';

const graph = () => buildGraph(v1, v2, diffFlows(v1, v2, { ignoreLayout: true }));
const node = (g, id) => g.nodes.find((n) => n.id === id);
const edge = (g, from, to) => g.edges.find((e) => e.from === from && e.to === to);

test('nodes carry their diff status; resources are not drawn', () => {
  const g = graph();
  assert.equal(node(g, 'Start').status, 'unchanged');
  assert.equal(node(g, 'Check_Revenue').status, 'modified');
  assert.equal(node(g, 'Set_Hot').status, 'unchanged');
  assert.equal(node(g, 'Set_Warm').status, 'added');
  assert.equal(node(g, 'Set_Cold').status, 'removed');
  assert.equal(node(g, 'RevenueLabel'), undefined);
  assert.equal(node(g, 'Check_Revenue').kind, 'logic');
});

test('edges come from every connector kind and are labelled', () => {
  const g = graph();
  assert.equal(edge(g, 'Start', 'Check_Revenue').status, 'unchanged');
  assert.equal(edge(g, 'Check_Revenue', 'Set_Hot').label, 'High Revenue');
  assert.deepEqual(
    [edge(g, 'Check_Revenue', 'Set_Warm').label, edge(g, 'Check_Revenue', 'Set_Warm').status],
    ['Medium Revenue', 'added'],
  );
  assert.deepEqual(
    [edge(g, 'Check_Revenue', 'Set_Cold').label, edge(g, 'Check_Revenue', 'Set_Cold').status],
    ['Default Outcome', 'removed'],
  );
  assert.equal(edge(g, 'Check_Revenue', 'Update_Account').status, 'added');
  assert.equal(edge(g, 'Set_Cold', 'Update_Account').status, 'removed');
  assert.equal(node(g, 'Start').label, 'Account · kayıt sonrası');
});

test('layout places elements in connector order without overlaps', () => {
  const g = graph();
  const { positions, back } = layoutGraph(g);
  const y = (id) => positions.get(id).y;
  assert.ok(y('Start') < y('Check_Revenue'));
  assert.ok(y('Check_Revenue') < y('Set_Hot'));
  assert.equal(y('Set_Hot'), y('Set_Warm'));
  assert.ok(y('Set_Hot') < y('Update_Account'));
  assert.equal(back.size, 0);

  const row = ['Set_Hot', 'Set_Warm', 'Set_Cold'].map((id) => positions.get(id).x);
  assert.ok(row[0] < row[1] && row[1] < row[2], 'outcomes left to right, default last');
  assert.ok(row[1] - row[0] >= NODE_W && row[2] - row[1] >= NODE_W);
});

test('edges skipping layers get their own lane instead of crossing elements', () => {
  const g = graph();
  const { positions, routes } = layoutGraph(g);
  const longEdge = edge(g, 'Check_Revenue', 'Update_Account');
  const [lane] = routes.get(longEdge);
  assert.equal(routes.get(longEdge).length, 1);
  assert.equal(lane.y, positions.get('Set_Warm').y);
  for (const id of ['Set_Hot', 'Set_Warm', 'Set_Cold']) {
    assert.ok(Math.abs(lane.x - positions.get(id).x) >= NODE_W / 2, `lane must not cross ${id}`);
  }
  assert.equal(routes.get(edge(g, 'Start', 'Check_Revenue')).length, 0);
});

test('loop return edges are detected as back edges', () => {
  const meta = {
    start: { connector: { targetReference: 'Each' } },
    loops: [{ name: 'Each', nextValueConnector: { targetReference: 'Body' }, noMoreValuesConnector: { targetReference: 'After' } }],
    assignments: [
      { name: 'Body', connector: { targetReference: 'Each' } },
      { name: 'After' },
    ],
  };
  const g = buildGraph(meta, meta, diffFlows(meta, meta));
  const { positions, back, loopX } = layoutGraph(g);
  assert.deepEqual([...back].map((e) => [e.from, e.to]), [['Body', 'Each']]);
  const channel = loopX.get([...back][0]);
  for (const id of ['Each', 'Body', 'After']) {
    assert.ok(channel < positions.get(id).x - NODE_W / 2, `loop return must pass left of ${id}`);
  }
  assert.equal(edge(g, 'Each', 'After').label, 'Döngü bitince');
  assert.ok(positions.get('Body').y > positions.get('Each').y);
  assert.ok(positions.get('Body').x < positions.get('After').x, 'loop body before exit path');
});

test('legacy flows without a start element use startElementReference', () => {
  const meta = { startElementReference: 'A', assignments: [{ name: 'A' }] };
  const g = buildGraph(meta, meta, diffFlows(meta, meta));
  assert.equal(edge(g, 'Start', 'A').status, 'unchanged');
});
