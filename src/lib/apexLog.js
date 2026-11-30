// Apex debug log parser: events, call tree with timings, SOQL/DML, debug lines,
// errors and governor limit usage.

import { t } from '../i18n/index.js';

const EVENT_RE = /^(\d{1,2}:\d{2}:\d{2}\.\d+) \((\d+)\)\|([A-Z_]+)(?:\|(.*))?$/;

// begin event -> [end event, kind]
const PAIRS = {
  EXECUTION_STARTED: ['EXECUTION_FINISHED', 'execution'],
  CODE_UNIT_STARTED: ['CODE_UNIT_FINISHED', 'unit'],
  METHOD_ENTRY: ['METHOD_EXIT', 'method'],
  CONSTRUCTOR_ENTRY: ['CONSTRUCTOR_EXIT', 'method'],
  SOQL_EXECUTE_BEGIN: ['SOQL_EXECUTE_END', 'soql'],
  SOSL_EXECUTE_BEGIN: ['SOSL_EXECUTE_END', 'soql'],
  DML_BEGIN: ['DML_END', 'dml'],
  CALLOUT_REQUEST: ['CALLOUT_RESPONSE', 'callout'],
  FLOW_START_INTERVIEW_BEGIN: ['FLOW_START_INTERVIEW_END', 'flow'],
  FLOW_ELEMENT_BEGIN: ['FLOW_ELEMENT_END', 'flow-element'],
  VALIDATION_RULE: [null, 'validation'],
};
const END_TO_BEGIN = Object.fromEntries(Object.entries(PAIRS).filter(([, [end]]) => end).map(([begin, [end]]) => [end, begin]));

const ERROR_TYPES = new Set(['EXCEPTION_THROWN', 'FATAL_ERROR', 'FLOW_ELEMENT_ERROR', 'VALIDATION_FAIL', 'FLOW_CREATE_INTERVIEW_ERROR']);

/** Event category for colouring and filtering. */
export function categoryOf(type) {
  if (ERROR_TYPES.has(type)) return 'error';
  if (type === 'USER_DEBUG') return 'debug';
  if (type.startsWith('SOQL') || type.startsWith('SOSL')) return 'soql';
  if (type.startsWith('DML')) return 'dml';
  if (type.startsWith('CODE_UNIT') || type.startsWith('EXECUTION')) return 'unit';
  if (type.startsWith('METHOD') || type.startsWith('CONSTRUCTOR')) return 'method';
  if (type.startsWith('FLOW') || type.startsWith('WF_') || type.startsWith('VALIDATION')) return 'automation';
  if (type.startsWith('CALLOUT') || type.startsWith('NAMED_CREDENTIAL')) return 'callout';
  if (type.includes('LIMIT')) return 'limit';
  if (type.startsWith('SYSTEM') || type.startsWith('STATEMENT') || type.startsWith('VARIABLE') || type.startsWith('HEAP')) return 'system';
  return 'other';
}

function nodeName(type, parts) {
  switch (type) {
    case 'CODE_UNIT_STARTED': return parts.at(-1);
    case 'METHOD_ENTRY': case 'CONSTRUCTOR_ENTRY': return parts.at(-1);
    case 'SOQL_EXECUTE_BEGIN': case 'SOSL_EXECUTE_BEGIN': return parts.at(-1);
    case 'DML_BEGIN': {
      const kv = Object.fromEntries(parts.slice(1).map((p) => p.split(':')).map(([k, ...v]) => [k, v.join(':')]));
      return `${kv.Op ?? 'DML'} ${kv.Type ?? ''} (${kv.Rows ?? '?'} satır)`; // i18n-ignore: node name (logTimeline groups by it); logs view translates it
    }
    case 'FLOW_START_INTERVIEW_BEGIN': return `Flow: ${parts.at(-1)}`;
    case 'FLOW_ELEMENT_BEGIN': return `${parts.at(-2) ?? ''} ${parts.at(-1)}`.trim();
    case 'CALLOUT_REQUEST': return parts.at(-1)?.slice(0, 200);
    case 'VALIDATION_RULE': return `Validation: ${parts.at(-1)}`;
    case 'EXECUTION_STARTED': return 'Execution';
    default: return parts.at(-1) ?? type;
  }
}

const srcLine = (parts) => parts[0]?.match(/^\[(\d+)\]$/)?.[1] ?? null;

/** Literal-free shape of a query, so repeated queries in loops group together. */
export function querySignature(q) {
  return String(q)
    .replace(/'(?:[^'\\]|\\.)*'/g, '?')
    .replace(/:\s*[\w.]+/g, ':?')
    .replace(/\b\d+(\.\d+)?\b/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} text raw log body
 */
export function parseLog(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const header = { apiVersion: null, levels: {} };
  const headerMatch = lines[0]?.match(/^(\d+\.\d+)\s+(.*)$/);
  if (headerMatch) {
    header.apiVersion = headerMatch[1];
    for (const pair of headerMatch[2].split(';')) {
      const [k, v] = pair.split(',');
      if (k && v) header.levels[k.trim()] = v.trim();
    }
  }

  const events = [];
  lines.forEach((raw, i) => {
    const m = raw.match(EVENT_RE);
    if (m) {
      const rest = m[4] ?? '';
      events.push({ line: i + 1, clock: m[1], ns: Number(m[2]), type: m[3], parts: rest ? rest.split('|') : [], text: rest });
    } else if (events.length && raw !== '') {
      const last = events.at(-1);
      last.text += `\n${raw}`;
      last.extra = (last.extra ?? []).concat(raw);
    }
  });

  const root = { kind: 'root', name: 'Log', start: events[0]?.ns ?? 0, end: events.at(-1)?.ns ?? 0, children: [], line: 1 };
  const stack = [root];
  const soql = [];
  const dml = [];
  const debug = [];
  const errors = [];
  const limits = new Map();
  let depth = 0;
  let orphanEnds = 0; // END events whose BEGIN is not in the log (cut off at the start)

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    ev.category = categoryOf(ev.type);

    if (PAIRS[ev.type]) {
      const [end, kind] = PAIRS[ev.type];
      const node = { kind, type: ev.type, name: nodeName(ev.type, ev.parts), start: ev.ns, end: null, line: ev.line, src: srcLine(ev.parts), children: [], soql: 0, dml: 0 };
      stack.at(-1).children.push(node);
      if (end) stack.push(node);
      else node.end = ev.ns;
      if (kind === 'soql') soql.push({ node, query: ev.parts.at(-1), rows: null, line: ev.line, src: srcLine(ev.parts) });
      if (kind === 'dml') dml.push({ node, name: node.name, line: ev.line, src: srcLine(ev.parts) });
    } else if (END_TO_BEGIN[ev.type]) {
      const begin = END_TO_BEGIN[ev.type];
      const at = stack.findLastIndex((n) => n.type === begin);
      if (at > 0) {
        while (stack.length > at + 1) { // close anything left open inside
          const open = stack.pop();
          if (open.end == null) { open.end = ev.ns; open.unclosed = true; }
        }
        const node = stack.pop();
        node.end = ev.ns;
        if (node.kind === 'soql') {
          const q = soql.findLast((s) => s.node === node);
          q.rows = Number(ev.parts.find((p) => p.startsWith('Rows:'))?.slice(5) ?? NaN);
        }
      } else {
        orphanEnds++;
      }
    }
    ev.depth = stack.length - 1;
    depth = Math.max(depth, ev.depth);

    if (ev.type === 'USER_DEBUG') {
      debug.push({ line: ev.line, src: srcLine(ev.parts), level: ev.parts[1] ?? 'DEBUG', message: [ev.parts.slice(2).join('|'), ...(ev.extra ?? [])].join('\n'), ns: ev.ns });
    }
    if (ERROR_TYPES.has(ev.type)) {
      const msg = [ev.parts.filter((p) => !/^\[\d+\]$/.test(p)).join(' | '), ...(ev.extra ?? [])].join('\n');
      errors.push({ line: ev.line, type: ev.type, message: msg });
    }
    if (ev.type === 'LIMIT_USAGE_FOR_NS') {
      const items = (ev.extra ?? []).map((l) => l.trim().match(/^(.+?):\s*(\d+)\s+out of\s+(\d+)/)).filter(Boolean)
        .map(([, name, used, max]) => ({ name: name.trim(), used: Number(used), max: Number(max) }));
      limits.set(ev.parts[0] || '(default)', items);
    }
  }
  // Unclosed nodes end with the log.
  const closeAll = (n) => {
    if (n.end == null) { n.end = root.end; n.unclosed = true; }
    n.children.forEach(closeAll);
  };
  closeAll(root);
  const countUp = (n) => {
    for (const c of n.children) {
      countUp(c);
      n.soql += (c.kind === 'soql' ? 1 : 0) + c.soql;
      n.dml += (c.kind === 'dml' ? 1 : 0) + c.dml;
    }
  };
  root.soql = 0;
  root.dml = 0;
  countUp(root);

  for (const q of soql) q.duration = q.node.end - q.node.start;
  for (const d of dml) d.duration = d.node.end - d.node.start;

  return {
    header,
    events,
    tree: root,
    soql,
    dml,
    debug,
    errors,
    limits: [...limits].map(([ns, items]) => ({ ns, items })),
    duration: root.end - root.start,
    maxDepth: depth,
    orphanEnds,
    // Salesforce cuts logs over the size limit; unclosed units are the other tell-tale.
    truncated: /MAXIMUM DEBUG LOG SIZE REACHED|\*\*\* Skipped \d+ bytes of detailed log/.test(text ?? '') || stack.length > 1,
  };
}

/** Repeated queries (same shape), most frequent first — the usual N+1 suspects. */
export function groupQueries(soql) {
  const groups = new Map();
  for (const q of soql) {
    const key = querySignature(q.query);
    const g = groups.get(key) ?? { signature: key, count: 0, rows: 0, duration: 0, lines: [] };
    g.count++;
    g.rows += Number.isFinite(q.rows) ? q.rows : 0;
    g.duration += q.duration;
    g.lines.push(q.line);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.duration - a.duration);
}

/** Self time of a node (its duration minus its children's). */
export function selfTime(node) {
  return (node.end - node.start) - node.children.reduce((sum, c) => sum + (c.end - c.start), 0);
}

export function formatNs(ns) {
  if (!Number.isFinite(ns)) return '—';
  if (ns >= 1e9) return t('{n} sn', { n: (ns / 1e9).toFixed(2) });
  if (ns >= 1e6) return `${(ns / 1e6).toFixed(ns >= 1e8 ? 0 : 1)} ms`;
  return `${Math.round(ns / 1e3)} µs`;
}

export function formatBytes(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
