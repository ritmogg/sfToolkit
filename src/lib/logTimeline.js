// Debug log timeline (flame chart) layout and problem finder, on top of apexLog.parseLog.
// Pure functions (no DOM, no chrome.*), tested in Node.

import { querySignature, selfTime } from './apexLog.js';
import { tk } from '../i18n/index.js';

export const KIND_LABELS = {
  execution: 'Execution', unit: 'Code unit', method: tk('Metot'), soql: 'SOQL', dml: 'DML',
  callout: 'Callout', flow: 'Flow', 'flow-element': tk('Flow öğesi'), validation: 'Validation rule',
};

/** Repeated SOQL/DML of the same shape inside one code unit at or above this count = loop suspect. */
export const LOOP_THRESHOLD = 5;

// Synchronous defaults (Apex Developer Guide); the log's own "out of" value wins when present.
export const LIMIT_DEFAULTS = [
  { key: 'soql', label: tk('SOQL sorgusu'), match: /^Number of SOQL queries/i, max: 100 },
  { key: 'dml', label: tk('DML ifadesi'), match: /^Number of DML statements/i, max: 150 },
  { key: 'cpu', label: tk('CPU süresi (ms)'), match: /^Maximum CPU time/i, max: 10000 },
  { key: 'heap', label: tk('Heap (bayt)'), match: /^Maximum heap size/i, max: 6000000 },
  { key: 'rows', label: tk('Sorgu satırı'), match: /^Number of query rows/i, max: 50000 },
  { key: 'dmlRows', label: tk('DML satırı'), match: /^Number of DML rows/i, max: 10000 },
  { key: 'callouts', label: 'Callout', match: /^Number of callouts/i, max: 100 },
];

const dur = (n) => Math.max(0, (n.end ?? n.start) - n.start);

/** Every timed node with its depth (root excluded), in start order. */
export function flattenTree(tree) {
  const out = [];
  const walk = (node, depth, parent) => {
    for (const c of node.children) {
      out.push({ node: c, depth, parent });
      walk(c, depth + 1, c);
    }
  };
  walk(tree, 0, null);
  return out;
}

/**
 * Bars for a flame chart over the window [from, to] (absolute ns). x/w are fractions of the
 * window (0..1). Bars outside the window or narrower than minFraction are dropped (counted in
 * `hidden`), children of a dropped bar too. Depth is capped at maxDepth.
 */
export function flameLayout(tree, { from = tree.start, to = tree.end, minFraction = 0.0015, maxDepth = 60 } = {}) {
  const span = Math.max(1, to - from);
  const bars = [];
  let hidden = 0;
  let depthUsed = 0;
  const walk = (node, depth) => {
    for (const c of node.children) {
      const start = c.start;
      const end = c.end ?? c.start;
      if (end < from || start > to) continue;
      const x0 = Math.max(0, (start - from) / span);
      const x1 = Math.min(1, (end - from) / span);
      const w = x1 - x0;
      // Zero-length events (validation rules) still show as a thin mark.
      if (w < minFraction && !(end === start && c.kind === 'validation')) { hidden++; continue; }
      if (depth >= maxDepth) { hidden++; continue; }
      bars.push({ node: c, depth, x: x0, w: Math.max(w, minFraction), kind: c.kind, name: c.name, duration: dur(c), unclosed: Boolean(c.unclosed) });
      depthUsed = Math.max(depthUsed, depth + 1);
      walk(c, depth + 1);
    }
  };
  walk(tree, 0);
  return { bars, depth: depthUsed, hidden, from, to };
}

/** Round axis ticks for a window of `span` ns: [{ at (absolute ns), x (0..1) }]. */
export function timeTicks(from, to, target = 6) {
  const span = to - from;
  if (!(span > 0)) return [];
  const raw = span / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const ticks = [];
  for (let t = Math.ceil(from / step) * step; t <= to; t += step) ticks.push({ at: t, x: (t - from) / span });
  return ticks;
}

/** Nearest enclosing code unit for each SOQL/DML node; units nested in units count separately. */
function byUnit(tree) {
  const units = new Map(); // unit node (or tree) -> { soql: [], dml: [] }
  const walk = (node, unit) => {
    for (const c of node.children) {
      const owner = c.kind === 'unit' ? c : unit;
      if (c.kind === 'soql' || c.kind === 'dml') {
        if (!units.has(unit)) units.set(unit, { soql: [], dml: [] });
        units.get(unit)[c.kind].push(c);
      }
      walk(c, owner);
    }
  };
  walk(tree, tree);
  return units;
}

const dmlSignature = (name) => String(name).replace(/\(\d+ satır\)|\(\? satır\)/, '').trim(); // i18n-ignore: matches apexLog node names

/**
 * SOQL / DML executed LOOP_THRESHOLD+ times with the same shape inside one code unit.
 * @param {ReturnType<import('./apexLog.js').parseLog>} log
 */
export function findLoops(log, threshold = LOOP_THRESHOLD) {
  const soqlText = new Map(log.soql.map((q) => [q.node, q.query]));
  const out = [];
  for (const [unit, { soql, dml }] of byUnit(log.tree)) {
    const unitName = unit === log.tree ? tk('(code unit dışında)') : unit.name;
    const group = (nodes, kind, sig) => {
      const groups = new Map();
      for (const n of nodes) {
        const key = sig(n);
        const g = groups.get(key) ?? { kind, unit: unitName, unitLine: unit.line, signature: key, count: 0, duration: 0, lines: [], srcLines: new Set() };
        g.count++;
        g.duration += dur(n);
        g.lines.push(n.line);
        if (n.src) g.srcLines.add(n.src);
        groups.set(key, g);
      }
      for (const g of groups.values()) if (g.count >= threshold) out.push({ ...g, srcLines: [...g.srcLines] });
    };
    group(soql, 'soql', (n) => querySignature(soqlText.get(n) ?? n.name));
    group(dml, 'dml', (n) => dmlSignature(n.name));
  }
  return out.sort((a, b) => b.count - a.count || b.duration - a.duration);
}

/** Slowest nodes by self time (time not spent in children), execution wrappers excluded. */
export function slowestNodes(log, limit = 10) {
  return flattenTree(log.tree)
    .filter(({ node }) => node.kind !== 'execution')
    .map(({ node, depth }) => ({ node, depth, kind: node.kind, name: node.name, line: node.line, src: node.src, duration: dur(node), self: Math.max(0, selfTime(node)) }))
    .sort((a, b) => b.self - a.self || b.duration - a.duration)
    .slice(0, limit);
}

/**
 * Governor limit usage per namespace with percentages; the main synchronous limits first.
 * Lines the log reports with their own max keep it (async limits differ).
 */
export function limitUsage(log) {
  return log.limits.map(({ ns, items }) => {
    const rows = items.map((i) => {
      const def = LIMIT_DEFAULTS.find((d) => d.match.test(i.name));
      const max = i.max > 0 ? i.max : def?.max ?? 0;
      const pct = max ? i.used / max : 0;
      return { key: def?.key ?? i.name, label: def?.label ?? i.name, name: i.name, used: i.used, max, pct, tone: toneFor(pct), main: Boolean(def) };
    });
    const order = (r) => { const i = LIMIT_DEFAULTS.findIndex((d) => d.key === r.key); return i < 0 ? 99 : i; };
    return {
      ns,
      rows: rows.filter((r) => r.main || r.used > 0).sort((a, b) => order(a) - order(b) || b.pct - a.pct),
    };
  });
}

export const toneFor = (pct) => (pct >= 0.9 ? 'danger' : pct >= 0.7 ? 'warn' : 'ok');

/** Everything the "Sorunlar" view shows, plus a count of things worth attention. */
export function analyzeLog(log) {
  const loops = findLoops(log);
  const slowest = slowestNodes(log);
  const limits = limitUsage(log);
  const hotLimits = limits.flatMap((l) => l.rows.filter((r) => r.pct >= 0.7).map((r) => ({ ...r, ns: l.ns })));
  const unclosed = flattenTree(log.tree).filter(({ node }) => node.unclosed).length;
  return {
    loops,
    slowest,
    limits,
    hotLimits,
    truncated: Boolean(log.truncated),
    unclosed,
    orphanEnds: log.orphanEnds ?? 0,
    count: loops.length + hotLimits.length + (log.errors?.length ?? 0) + (log.truncated ? 1 : 0),
  };
}
