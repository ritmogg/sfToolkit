// Alan Doluluk Oranı: how filled each field of an object is. Pure logic (no chrome.*):
// field classification, query building/chunking, aggregate parsing, sample counting, buckets, CSV rows.
//
// Full mode: `SELECT COUNT(F1) c0, COUNT(F2) c1 … FROM Obj` counts non-null values. Only fields whose
// describe says `aggregatable` accept COUNT(field) (verified on devOrg1: long text/rich text and
// checkboxes are not aggregatable; Case.Comments is aggregatable but not filterable). Checkboxes are
// never null, so they get `COUNT() … WHERE F = true` per field (capped). Sample mode reads the last N
// records and counts client-side, which works for every selectable type.

import { mapLimit } from './sfApi.js';

/** Audit/system fields: always filled (or not user data), hidden by default. */
export const SYSTEM_FIELDS = new Set([
  'Id', 'IsDeleted', 'CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById', 'SystemModstamp',
  'LastViewedDate', 'LastReferencedDate', 'LastActivityDate', 'MasterRecordId',
]);

/** Compound parents: counted through their components (BillingCity, Geo__Latitude__s…). */
const COMPOUND_TYPES = new Set(['address', 'location']);

export const MAX_AGG_FIELDS = 100;
export const MAX_SELECT_CHARS = 3000;
export const BOOL_CAP = 40;
export const QUERY_BUDGET = 80;
export const SAMPLE_SIZES = [200, 500, 2000];
export const DEFAULT_SAMPLE = 2000;

/**
 * Describe fields → rows to count. Each row:
 * {name, label, type, extraType, custom, required, system, calculated, full: 'agg'|'bool'|null, reason, sample: bool}
 * `reason` (when full is null) is a code: longText | notAggregatable | boolNotFilterable | base64.
 */
export function fillFields(describeFields) {
  return describeFields.filter((f) => !COMPOUND_TYPES.has(f.type)).map((f) => {
    const isBool = f.type === 'boolean';
    let full = null;
    let reason = null;
    if (f.type === 'base64') reason = 'base64';
    else if (isBool) {
      if (f.filterable) full = 'bool';
      else reason = 'boolNotFilterable';
    } else if (f.aggregatable) full = 'agg';
    else reason = f.type === 'textarea' ? 'longText' : 'notAggregatable';
    return {
      name: f.name,
      label: f.label,
      type: f.type,
      extraType: f.extraTypeInfo ?? null,
      length: f.length ?? null,
      custom: Boolean(f.custom),
      calculated: Boolean(f.calculated),
      system: SYSTEM_FIELDS.has(f.name),
      // Checkboxes are never null; "required" here means the database always has a value.
      required: !f.nillable && !isBool,
      full,
      reason,
      sample: f.type !== 'base64',
    };
  });
}

const FORBIDDEN_WHERE = /\b(LIMIT|ORDER\s+BY|GROUP\s+BY|HAVING|OFFSET|FOR\s+(UPDATE|VIEW|REFERENCE)|SELECT)\b/i;

/** Strips quoted literals so keyword checks don't fire on values. */
const unquoted = (s) => s.replace(/'(?:\\.|[^'\\])*'/g, "''");

/**
 * Loose validation of the optional filter box. Returns {where} (without the WHERE keyword) or {error}.
 * error codes: semicolon | clause | quotes | parens
 */
export function normalizeWhere(input) {
  let w = String(input ?? '').trim().replace(/^where\s+/i, '').trim();
  if (!w) return { where: '' };
  const bare = unquoted(w);
  if ((bare.match(/'/g) ?? []).length % 2) return { error: 'quotes' };
  if (bare.includes(';')) return { error: 'semicolon' };
  if (FORBIDDEN_WHERE.test(bare)) return { error: 'clause' };
  let depth = 0;
  for (const ch of bare) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (depth < 0) return { error: 'parens' };
  }
  if (depth) return { error: 'parens' };
  w = w.replace(/\s+/g, ' ');
  return { where: w };
}

const whereClause = (where, extra) => {
  const parts = [where ? `(${where})` : '', extra ?? ''].filter(Boolean);
  return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
};

export const totalQuery = (obj, where) => `SELECT COUNT() FROM ${obj}${whereClause(where)}`;

export const boolQuery = (obj, field, where) => `SELECT COUNT() FROM ${obj}${whereClause(where, `${field} = true`)}`;

/** Splits names into groups by count and by select-list length (URL must stay short, 431 otherwise). */
export function chunkNames(names, { maxItems = MAX_AGG_FIELDS, maxChars = MAX_SELECT_CHARS, cost = (n) => n.length + 14 } = {}) {
  const chunks = [];
  let cur = [];
  let len = 0;
  for (const n of names) {
    const c = cost(n);
    if (cur.length && (cur.length >= maxItems || len + c > maxChars)) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(n);
    len += c;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/** `SELECT COUNT(A) c0, COUNT(B) c1 FROM Obj [WHERE …]` for one chunk of field names. */
export const aggregateQuery = (obj, names, where) =>
  `SELECT ${names.map((n, i) => `COUNT(${n}) c${i}`).join(', ')} FROM ${obj}${whereClause(where)}`;

/** Aggregate row (c0, c1…) → Map(name → count). */
export function parseAggregate(record, names) {
  const out = new Map();
  names.forEach((n, i) => {
    const v = record?.[`c${i}`];
    if (typeof v === 'number') out.set(n, v);
  });
  return out;
}

/** The field an aggregate error blames, if it names one of `names` (case-insensitive). */
export function blamedField(message, names) {
  const m = String(message ?? '');
  const patterns = [
    /field '?([\w.]+)'? does not support aggregate operator/i,
    /No such column '([\w.]+)'/i,
    /field '([\w.]+)' can not be/i,
    /Didn't understand relationship '([\w.]+)'/i,
  ];
  for (const re of patterns) {
    const hit = m.match(re)?.[1];
    if (!hit) continue;
    const found = names.find((n) => n.toLowerCase() === hit.toLowerCase());
    if (found) return found;
  }
  return null;
}

export const isTimeout = (err) => err?.code === 'QUERY_TIMEOUT' || /QUERY_TIMEOUT|timed? ?out/i.test(String(err?.message ?? ''));

/** Short single-line error text (Salesforce puts the query and a caret in MALFORMED_QUERY messages). */
export function shortError(err) {
  const lines = String(err?.message ?? err ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

/**
 * Full count. `run(soql)` returns query records, `count(soql)` the totalSize of a COUNT() query. Results: Map(name → {filled, total, status, error?}).
 * status: ok | error | timeout | skipped (bool cap).
 * Failing aggregate chunks: a named field is dropped and the rest retried; otherwise the chunk is
 * split in two until single fields fail on their own. A timeout stops all further aggregate queries.
 */
export async function runFull({ obj, fields, where, total, run, count, concurrency = 3, boolCap = BOOL_CAP, budget = QUERY_BUDGET, onProgress }) {
  const results = new Map();
  const aggNames = fields.filter((f) => f.full === 'agg').map((f) => f.name);
  const boolNames = fields.filter((f) => f.full === 'bool').map((f) => f.name);
  let used = 0;
  let timedOut = false;
  let done = 0;
  const chunks = chunkNames(aggNames);
  const planned = chunks.length + Math.min(boolNames.length, boolCap);
  const tick = () => onProgress?.(++done, planned);
  const mark = (names, status, error) => names.forEach((n) => results.set(n, { filled: null, total, status, error }));

  async function runChunk(names) {
    if (!names.length) return;
    if (timedOut) return mark(names, 'timeout');
    if (used >= budget) return mark(names, 'error', 'budget');
    used++;
    try {
      const [rec] = await run(aggregateQuery(obj, names, where));
      const counts = parseAggregate(rec, names);
      names.forEach((n) => results.set(n, counts.has(n)
        ? { filled: counts.get(n), total, status: 'ok' }
        : { filled: null, total, status: 'error', error: 'missing' }));
    } catch (err) {
      if (isTimeout(err)) {
        timedOut = true;
        return mark(names, 'timeout', shortError(err));
      }
      if (names.length === 1) return mark(names, 'error', shortError(err));
      const bad = blamedField(err?.message, names);
      if (bad) {
        mark([bad], 'error', shortError(err));
        return runChunk(names.filter((n) => n !== bad));
      }
      const mid = Math.ceil(names.length / 2);
      await runChunk(names.slice(0, mid));
      await runChunk(names.slice(mid));
    }
  }

  await mapLimit(chunks, concurrency, async (c) => { await runChunk(c); tick(); });
  const boolTodo = boolNames.slice(0, boolCap);
  mark(boolNames.slice(boolCap), 'skipped');
  await mapLimit(boolTodo, concurrency, async (n) => {
    if (timedOut) mark([n], 'timeout');
    else {
      try {
        results.set(n, { filled: await count(boolQuery(obj, n, where)), total, status: 'ok' });
      } catch (err) {
        if (isTimeout(err)) timedOut = true;
        mark([n], isTimeout(err) ? 'timeout' : 'error', shortError(err));
      }
    }
    tick();
  });
  return { results, timedOut };
}

/** ORDER BY for sample queries: newest first, Id as tie-breaker so every chunk reads the same rows. */
export function sampleOrder(describeFields) {
  const created = describeFields.find((f) => f.name === 'CreatedDate' && f.sortable !== false);
  return created ? 'CreatedDate DESC, Id DESC' : 'Id DESC';
}

/** Sample queries: same rows (same WHERE/ORDER/LIMIT), fields split so each URL stays short. */
export function sampleQueries(obj, names, { where = '', size = DEFAULT_SAMPLE, order = 'CreatedDate DESC, Id DESC' } = {}) {
  const fields = names.filter((n) => n !== 'Id');
  return chunkNames(fields, { maxItems: 150, maxChars: MAX_SELECT_CHARS, cost: (n) => n.length + 2 }).map((chunk) => ({
    names: chunk,
    soql: `SELECT Id, ${chunk.join(', ')} FROM ${obj}${whereClause(where)} ORDER BY ${order} LIMIT ${Number(size)}`,
  }));
}

/** Whether a value from a record counts as "filled" (checkbox: true). */
export function isFilled(value, type) {
  if (type === 'boolean') return value === true;
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

/** Counts filled values per field in one sample chunk. Returns Map(name → {filled, total, status}). */
export function sampleCounts(records, fields) {
  const out = new Map();
  for (const f of fields) {
    let filled = 0;
    for (const r of records) if (isFilled(r[f.name], f.type)) filled++;
    out.set(f.name, { filled, total: records.length, status: 'ok' });
  }
  return out;
}

/** Runs sample mode: `run(soql)` returns all records (pages followed). */
export async function runSample({ obj, fields, where, size, order, run, concurrency = 2, onProgress }) {
  const results = new Map();
  const usable = fields.filter((f) => f.sample);
  const byName = new Map(usable.map((f) => [f.name, f]));
  const queries = sampleQueries(obj, usable.map((f) => f.name), { where, size, order });
  let done = 0;
  let sampled = 0;
  await mapLimit(queries, concurrency, async (q) => {
    try {
      const records = await run(q.soql);
      sampled = Math.max(sampled, records.length);
      for (const [n, r] of sampleCounts(records, q.names.map((n) => byName.get(n)))) results.set(n, r);
    } catch (err) {
      q.names.forEach((n) => results.set(n, { filled: null, total: null, status: isTimeout(err) ? 'timeout' : 'error', error: shortError(err) }));
    }
    onProgress?.(++done, queries.length);
  });
  if (byName.has('Id')) results.set('Id', { filled: sampled, total: sampled, status: 'ok' });
  return { results, sampled };
}

/** Fill ratio 0..1, or null when not counted. */
export function pct(r) {
  if (!r || typeof r.filled !== 'number' || !r.total) return null;
  return r.filled / r.total;
}

export const BUCKETS = ['all', 'empty', 'lt5', 'lt25'];

export function inBucket(row, bucket) {
  if (bucket === 'all' || !bucket) return true;
  const p = row.pct;
  if (p === null || p === undefined) return false;
  if (bucket === 'empty') return row.filled === 0;
  if (bucket === 'lt5') return p < 0.05;
  if (bucket === 'lt25') return p < 0.25;
  return true;
}

/**
 * Merges field rows with counts and custom-field metadata.
 * meta: Map(lowercase name → {id, created, createdBy, managed, refCount, refs}). Fields the mode
 * cannot count and that have no result are 'uncountable'.
 */
export function buildRows(fields, results, meta = new Map(), mode = 'full') {
  return fields.map((f) => {
    const r = results.get(f.name) ?? null;
    const m = f.custom ? meta.get(f.name.toLowerCase()) ?? null : null;
    return {
      ...f,
      filled: r?.status === 'ok' ? r.filled : null,
      total: r?.total ?? null,
      status: r?.status ?? ((mode === 'sample' ? f.sample : f.full) ? 'pending' : 'uncountable'),
      error: r?.error ?? null,
      pct: r?.status === 'ok' ? pct(r) : null,
      id: m?.id ?? null,
      created: m?.created ?? null,
      createdBy: m?.createdBy ?? null,
      managed: Boolean(m?.managed),
      refCount: m && typeof m.refCount === 'number' ? m.refCount : null,
      refs: m?.refs ?? [],
    };
  });
}

/** Rows sorted for the table: least filled first, uncounted last, then by label. */
export function sortRows(rows) {
  return [...rows].sort((a, b) => {
    const x = a.pct ?? 2;
    const y = b.pct ?? 2;
    return x - y || String(a.label).localeCompare(String(b.label));
  });
}

export function summary(rows) {
  const counted = rows.filter((r) => r.pct !== null);
  return {
    fields: rows.length,
    counted: counted.length,
    empty: counted.filter((r) => r.filled === 0).length,
    lt5: counted.filter((r) => r.pct < 0.05).length,
    lt25: counted.filter((r) => r.pct < 0.25).length,
    uncounted: rows.length - counted.length,
    noRefs: rows.filter((r) => r.refCount === 0).length,
  };
}

/** Rounded percentage text (0.4 → "0,4"); tiny non-zero values never show as 0. */
export function pctText(p, loc = 'tr-TR') {
  if (p === null || p === undefined) return '';
  const v = p * 100;
  const digits = v > 0 && v < 1 ? 2 : v < 10 ? 1 : 0;
  const shown = v > 0 && v < 0.01 ? 0.01 : v;
  return shown.toLocaleString(loc, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

/** Days since an ISO date (for "new field" hints). */
export function ageDays(iso, now = Date.now()) {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.floor((now - t) / 86400000);
}

/** CSV rows with neutral keys; the module maps them to translated headers. */
export function csvRows(rows) {
  return rows.map((r) => ({
    label: r.label,
    name: r.name,
    type: r.type,
    custom: r.custom ? 'Y' : '',
    required: r.required ? 'Y' : '',
    system: r.system ? 'Y' : '',
    filled: typeof r.filled === 'number' ? r.filled : '',
    total: typeof r.total === 'number' ? r.total : '',
    pct: r.pct === null ? '' : Math.round(r.pct * 10000) / 100,
    status: r.status,
    refCount: r.refCount ?? '',
    created: r.created ? r.created.slice(0, 10) : '',
    error: r.error ?? r.reason ?? '',
  }));
}
