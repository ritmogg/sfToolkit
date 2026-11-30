// Builds a merged node/edge graph of two flow versions and lays it out top-to-bottom,
// similar to Flow Builder's auto-layout. Pure functions — no DOM or chrome.* APIs.

import { normalize, isConnectorKey, isElementArray, ELEMENT_TYPES } from './flowDiff.js';
import { t, tk } from '../i18n/index.js';

export const NODE_W = 220;
export const NODE_H = 60;
export const GAP_X = 48;
export const GAP_Y = 84;
const LANE_W = 24;

const KINDS = {
  start: 'start',
  decisions: 'logic', assignments: 'logic', loops: 'logic', collectionProcessors: 'logic',
  transforms: 'logic', waits: 'logic',
  recordLookups: 'data', recordCreates: 'data', recordUpdates: 'data', recordDeletes: 'data',
  recordRollbacks: 'data',
  screens: 'interaction', actionCalls: 'interaction', subflows: 'interaction',
  apexPluginCalls: 'interaction', customErrors: 'interaction', orchestratedStages: 'interaction',
  steps: 'interaction',
};

const CONNECTOR_LABELS = {
  faultConnector: tk('Hata'),
  nextValueConnector: tk('Her öğe için'),
  noMoreValuesConnector: tk('Döngü bitince'),
};

// Sort order of outgoing edges, left to right: outcomes, then default, then fault.
const CONNECTOR_RANK = { noMoreValuesConnector: 900, defaultConnector: 800, faultConnector: 1000 };

function graphTypes(meta) {
  return Object.keys(meta).filter((k) =>
    k !== 'start' && (ELEMENT_TYPES[k] ? ELEMENT_TYPES[k].category === 'element' : isElementArray(meta[k]) && k !== 'processMetadataValues'),
  );
}

const TRIGGER_LABELS = {
  RecordAfterSave: tk('kayıt sonrası'),
  RecordBeforeSave: tk('kayıt öncesi'),
  RecordBeforeDelete: tk('silme öncesi'),
  Scheduled: tk('zamanlanmış'),
  PlatformEvent: tk('platform olayı'),
};

function startLabel(el) {
  if (el.object) return [el.object, (TRIGGER_LABELS[el.triggerType] ? t(TRIGGER_LABELS[el.triggerType]) : el.triggerType)].filter(Boolean).join(' · ');
  return TRIGGER_LABELS[el.triggerType] ? t(TRIGGER_LABELS[el.triggerType]) : t('Başlangıç');
}

function nodesOf(meta) {
  const nodes = new Map();
  if (meta.start || meta.startElementReference) {
    const el = meta.start ?? {};
    const withRef = !el.connector && meta.startElementReference
      ? { ...el, connector: { targetReference: meta.startElementReference } }
      : el;
    nodes.set('Start', { id: 'Start', type: 'start', label: startLabel(el), el: withRef });
  }
  for (const type of graphTypes(meta)) {
    for (const el of meta[type]) nodes.set(el.name, { id: el.name, type, label: el.label ?? el.name, el });
  }
  return nodes;
}

function collectEdges(from, value, ctx, out) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectEdges(from, item, { label: item?.label ?? item?.name ?? ctx.label, rank: i + 1 }, out));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    if (isConnectorKey(k) && v?.targetReference) {
      const label = k === 'connector' ? ctx.label
        : k === 'defaultConnector' ? (value.defaultConnectorLabel ?? t('Varsayılan'))
        : CONNECTOR_LABELS[k] ? t(CONNECTOR_LABELS[k]) : k;
      out.push({ from, to: v.targetReference, label: label ?? null, fault: k === 'faultConnector', rank: CONNECTOR_RANK[k] ?? ctx.rank });
    } else if (v && typeof v === 'object') {
      collectEdges(from, v, ctx, out);
    }
  }
}

function edgesOf(nodes) {
  const out = [];
  for (const node of nodes.values()) collectEdges(node.id, node.el, { label: null, rank: 0 }, out);
  return out;
}

const edgeKey = (e) => `${e.from}\u0000${e.to}\u0000${e.label ?? ''}`;

/**
 * Union of both versions' elements and connectors, each tagged with a diff status.
 * @param {object} diff result of diffFlows(metaA, metaB)
 */
export function buildGraph(metaA, metaB, diff) {
  const na = nodesOf(normalize(metaA) ?? {});
  const nb = nodesOf(normalize(metaB) ?? {});

  const statusByName = new Map();
  for (const g of diff?.groups ?? []) {
    if (g.category === 'element') for (const item of g.items) statusByName.set(item.name, item.status);
  }

  const nodes = [];
  for (const [id, n] of nb) {
    nodes.push({ id, type: n.type, label: n.label, kind: KINDS[n.type] ?? 'interaction', status: na.has(id) ? (statusByName.get(id) ?? 'unchanged') : 'added' });
  }
  for (const [id, n] of na) {
    if (!nb.has(id)) nodes.push({ id, type: n.type, label: n.label, kind: KINDS[n.type] ?? 'interaction', status: 'removed' });
  }

  const ids = new Set(nodes.map((n) => n.id));
  const ea = new Map(edgesOf(na).map((e) => [edgeKey(e), e]));
  const eb = new Map(edgesOf(nb).map((e) => [edgeKey(e), e]));
  const edges = [];
  for (const [k, e] of eb) edges.push({ ...e, status: ea.has(k) ? 'unchanged' : 'added' });
  for (const [k, e] of ea) if (!eb.has(k)) edges.push({ ...e, status: 'removed' });

  return { nodes, edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
}

/**
 * Layered top-to-bottom layout. Returns node centres (x) and tops (y), plus which edges
 * point backwards (loop returns), which are drawn on the side instead of downwards.
 */
export function layoutGraph({ nodes, edges }) {
  const out = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) out.get(e.from).push(e);
  for (const list of out.values()) list.sort((x, y) => x.rank - y.rank);

  const visitState = new Map();
  const pre = new Map();
  const post = [];
  const back = new Set();
  const visit = (id) => {
    visitState.set(id, 1);
    pre.set(id, pre.size);
    for (const e of out.get(id)) {
      const s = visitState.get(e.to);
      if (s === 1) back.add(e);
      else if (!s) visit(e.to);
    }
    visitState.set(id, 2);
    post.push(id);
  };
  const hasIncoming = new Set(edges.map((e) => e.to));
  const roots = [
    ...nodes.filter((n) => n.id === 'Start'),
    ...nodes.filter((n) => n.id !== 'Start' && !hasIncoming.has(n.id)),
    ...nodes,
  ];
  for (const n of roots) if (!visitState.has(n.id)) visit(n.id);

  const layer = new Map(nodes.map((n) => [n.id, 0]));
  for (const id of post.reverse()) {
    for (const e of out.get(id)) {
      if (!back.has(e)) layer.set(e.to, Math.max(layer.get(e.to), layer.get(id) + 1));
    }
  }

  // Edges spanning several layers get a chain of narrow placeholder nodes, so they
  // reserve their own lane instead of running behind the elements in between.
  const width = new Map(nodes.map((n) => [n.id, NODE_W]));
  const parents = new Map(nodes.map((n) => [n.id, []]));
  const layers = [];
  const place = (id, l) => (layers[l] ??= []).push(id);
  for (const n of nodes) place(n.id, layer.get(n.id));
  const lanes = new Map();
  edges.forEach((e, i) => {
    if (back.has(e)) return;
    let prev = e.from;
    const chain = [];
    for (let l = layer.get(e.from) + 1; l < layer.get(e.to); l++) {
      const d = `\u0000lane${i}:${l}`;
      width.set(d, LANE_W);
      parents.set(d, [{ id: prev, rank: e.rank }]);
      pre.set(d, pre.get(e.from));
      layer.set(d, l);
      place(d, l);
      chain.push(d);
      prev = d;
    }
    parents.get(e.to).push({ id: prev, rank: e.rank });
    lanes.set(e, chain);
  });

  const x = new Map();
  for (const ids of layers) {
    if (!ids) continue;
    const want = new Map(ids.map((id) => {
      const ps = parents.get(id).filter((p) => x.has(p.id));
      return [id, {
        x: ps.length ? ps.reduce((s, p) => s + x.get(p.id), 0) / ps.length : 0,
        rank: ps.length ? Math.min(...ps.map((p) => p.rank)) : 0,
      }];
    }));
    // Siblings that want the same spot keep connector order: outcomes, default, fault.
    ids.sort((p, q) => want.get(p).x - want.get(q).x || want.get(p).rank - want.get(q).rank || pre.get(p) - pre.get(q));
    const pos = [];
    ids.forEach((id, i) => {
      const min = i ? pos[i - 1] + (width.get(ids[i - 1]) + width.get(id)) / 2 + GAP_X : -Infinity;
      pos.push(Math.max(want.get(id).x, min));
    });
    const shift = ids.reduce((s, id, i) => s + want.get(id).x - pos[i], 0) / ids.length;
    ids.forEach((id, i) => x.set(id, pos[i] + shift));
  }

  const top = (id) => layer.get(id) * (NODE_H + GAP_Y);
  const positions = new Map(nodes.map((n) => [n.id, { x: x.get(n.id), y: top(n.id) }]));
  const routes = new Map([...lanes].map(([e, chain]) => [e, chain.map((d) => ({ x: x.get(d), y: top(d) }))]));

  // Loop returns run up a channel left of everything in the layers they span;
  // shorter spans get the inner channels so nested loops don't cross.
  const span = (e) => layer.get(e.from) - layer.get(e.to);
  const loopX = new Map();
  [...back].sort((p, q) => span(p) - span(q)).forEach((e, k) => {
    let left = Infinity;
    for (let l = layer.get(e.to); l <= layer.get(e.from); l++) {
      for (const id of layers[l] ?? []) left = Math.min(left, x.get(id) - width.get(id) / 2);
    }
    loopX.set(e, left - 32 - k * 14);
  });

  return { positions, back, routes, loopX };
}
