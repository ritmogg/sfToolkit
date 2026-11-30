// SOQL autocomplete: context detection at the caret and suggestion ranking.
// Pure logic (no DOM, no API): the query module resolves describes and renders the popup.

import { t } from '../i18n/index.js';

// Turkish-safe case folding (same as content/panelData.fold).
export const fold = (s) => String(s ?? '').toLocaleLowerCase('tr').replace(/ı/g, 'i'); // i18n-ignore

export const CLAUSE_KEYWORDS = ['SELECT', 'FROM', 'WHERE', 'WITH', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'FOR', 'USING SCOPE'];
export const WHERE_KEYWORDS = ['AND', 'OR', 'NOT', 'IN', 'NOT IN', 'LIKE', 'INCLUDES', 'EXCLUDES', 'NULL', 'TRUE', 'FALSE'];
export const ORDER_KEYWORDS = ['ASC', 'DESC', 'NULLS FIRST', 'NULLS LAST'];
export const SELECT_FUNCTIONS = ['COUNT()', 'COUNT_DISTINCT(', 'MIN(', 'MAX(', 'SUM(', 'AVG(', 'FORMAT(', 'toLabel(', 'convertCurrency(', 'FIELDS(STANDARD)', 'FIELDS(CUSTOM)', 'FIELDS(ALL)', 'TYPEOF'];
export const DATE_LITERALS = ['TODAY', 'YESTERDAY', 'TOMORROW', 'LAST_WEEK', 'THIS_WEEK', 'NEXT_WEEK', 'LAST_MONTH', 'THIS_MONTH', 'NEXT_MONTH',
  'LAST_90_DAYS', 'NEXT_90_DAYS', 'THIS_QUARTER', 'LAST_QUARTER', 'THIS_YEAR', 'LAST_YEAR', 'LAST_N_DAYS:', 'NEXT_N_DAYS:', 'THIS_FISCAL_YEAR'];

const CLAUSE_RE = /\b(SELECT|FROM|WHERE|WITH|GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|OFFSET|FOR|USING\s+SCOPE)\b/gi;
const CLAUSE_IDS = { select: 'select', from: 'from', where: 'where', with: 'with', 'group by': 'groupby', having: 'having', 'order by': 'orderby', limit: 'limit', offset: 'offset', for: 'for', 'using scope': 'scope' };

/** Replaces string literal contents with spaces (same length) so offsets stay valid. Returns { text, open } */
export function maskStrings(text) {
  let out = '';
  let inStr = false;
  let openAt = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === '\\') { out += '  '; i++; continue; }
      if (ch === "'") { inStr = false; out += "'"; continue; }
      out += ' ';
    } else {
      if (ch === "'") { inStr = true; openAt = i; }
      out += ch;
    }
  }
  return { text: out.slice(0, text.length), open: inStr ? openAt : -1 };
}

/** Start index of the innermost unclosed '(' before `pos` in masked text (-1 = top level). */
function openParen(masked, pos) {
  const stack = [];
  for (let i = 0; i < pos; i++) {
    if (masked[i] === '(') stack.push(i);
    else if (masked[i] === ')') stack.pop();
  }
  return stack.length ? stack[stack.length - 1] : -1;
}

/** End of the query level that starts after `start` (matching ')' or end of text). */
function levelEnd(masked, start) {
  let depth = 0;
  for (let i = start; i < masked.length; i++) {
    if (masked[i] === '(') depth++;
    else if (masked[i] === ')') {
      if (!depth) return i;
      depth--;
    }
  }
  return masked.length;
}

/** Same text with nested parenthesised parts blanked out (so keywords of sub-queries are ignored). */
function flatten(segment) {
  let depth = 0;
  let out = '';
  for (const ch of segment) {
    if (ch === '(') { depth++; out += depth === 1 ? '(' : ' '; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); out += depth === 0 ? ')' : ' '; continue; }
    out += depth ? ' ' : ch;
  }
  return out;
}

const fromOf = (flat) => flat.match(/\bFROM\s+([A-Za-z_][\w]*)/i)?.[1] ?? null;

/**
 * Detects what can be completed at `caret`.
 * Returns {
 *   kind: 'object' | 'field' | 'value' | 'keyword' | 'none',
 *   clause, prefix, path (relationship chain before the prefix), start (replace from), end (replace to),
 *   object (FROM object of this query level), parentObject (for sub-queries), subquery,
 *   field (value context: field path), quoted (value context: inside quotes),
 * }
 */
export function soqlContext(text, caret = text.length) {
  const before = text.slice(0, caret);
  const { text: masked } = maskStrings(text);
  const { open } = maskStrings(before);
  const levelStart = openParen(masked, caret) + 1;
  const end = levelEnd(masked, caret);
  const flatLevel = flatten(masked.slice(levelStart, end));
  const object = fromOf(flatLevel);
  const isSub = levelStart > 0 && /^\s*SELECT\b/i.test(flatLevel);
  let parentObject = null;
  if (isSub) {
    const outerStart = openParen(masked, levelStart - 1) + 1;
    parentObject = fromOf(flatten(masked.slice(outerStart, levelEnd(masked, levelStart - 1))));
  }
  const base = { object, parentObject, subquery: isSub };

  // Inside a string literal: picklist value after `Field = '` / `Field IN ('a', '`.
  if (open >= 0 && open < caret) {
    const lead = masked.slice(0, open);
    const field = valueField(lead);
    const prefix = before.slice(open + 1);
    return { ...base, kind: field ? 'value' : 'none', clause: 'where', field, quoted: true, prefix, path: [], start: open + 1, end: tokenEnd(text, caret, /[^'\\]/) };
  }

  const relBefore = masked.slice(levelStart, caret);
  const flatBefore = flatten(relBefore);
  let clause = null;
  let clauseEnd = 0;
  for (const m of flatBefore.matchAll(CLAUSE_RE)) {
    clause = CLAUSE_IDS[m[1].toLowerCase().replace(/\s+/g, ' ')];
    clauseEnd = m.index + m[0].length;
  }
  const word = before.match(/[A-Za-z_][\w.]*$|$/)[0];
  const start = caret - word.length;
  const parts = word.split('.');
  const prefix = parts.pop();
  const path = parts;
  const ctx = { ...base, clause, prefix, path, start: start + word.length - prefix.length, end: tokenEnd(text, caret, /\w/) };
  const sinceClause = flatBefore.slice(clauseEnd, flatBefore.length - word.length);

  if (!clause) return { ...ctx, kind: 'keyword' };
  if (clause === 'from') {
    if (!sinceClause.trim()) return { ...ctx, kind: 'object' };
    return { ...ctx, kind: 'keyword' };
  }
  if (['limit', 'offset', 'for', 'scope', 'with'].includes(clause)) return { ...ctx, kind: 'keyword' };
  if (clause === 'where' || clause === 'having') {
    // `Field = ` (no quote yet): suggest values that will be quoted on insert.
    const field = valueField(masked.slice(0, start));
    if (field && !path.length) return { ...ctx, kind: 'value', field, quoted: false };
  }
  // After a complete field in ORDER BY / WHERE the next thing is usually a keyword, but
  // field names stay first in the list; the ranking mixes keywords in.
  return { ...ctx, kind: 'field' };
}

/** Field path immediately before an operator at the end of `lead` (or inside an IN list). */
function valueField(lead) {
  const m = lead.match(/([A-Za-z_][\w.]*)\s*(?:=|!=|<>|<=|>=|<|>|\bLIKE)\s*$/i)
    ?? lead.match(/([A-Za-z_][\w.]*)\s+(?:NOT\s+)?(?:IN|INCLUDES|EXCLUDES)\s*\(\s*(?:'[^']*'\s*,\s*|[\w.]+\s*,\s*)*$/i);
  if (!m) return null;
  if (/^(AND|OR|NOT|WHERE|HAVING)$/i.test(m[1])) return null;
  return m[1];
}

function tokenEnd(text, caret, re) {
  let i = caret;
  while (i < text.length && re.test(text[i])) i++;
  return i;
}

/**
 * Ranks candidates against `prefix` (Turkish-safe, case-insensitive).
 * candidates: [{ value, label?, ... }]. Score: exact > prefix of value > prefix of label >
 * word part (camel/underscore) prefix > substring of value > substring of label.
 */
export function rank(candidates, prefix, limit = 60) {
  const q = fold(prefix);
  if (!q) return candidates.slice(0, limit);
  const scored = [];
  for (const c of candidates) {
    const v = fold(c.value);
    const l = fold(c.label ?? '');
    let s;
    if (v === q) s = 0;
    else if (v.startsWith(q)) s = 1;
    else if (l.startsWith(q)) s = 2;
    else if (wordParts(c.value).some((p) => p.startsWith(q))) s = 3;
    else if (v.includes(q)) s = 4;
    else if (l.includes(q)) s = 5;
    else continue;
    scored.push([s, c]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].value.length - b[1].value.length || a[1].value.localeCompare(b[1].value, 'en'));
  return scored.slice(0, limit).map(([, c]) => c);
}

function wordParts(name) {
  return String(name).split(/_+|(?<=[a-z0-9])(?=[A-Z])/).filter(Boolean).map(fold);
}

/** Candidates for field context from a describe: fields + relationship names (→ traversal). */
export function fieldCandidates(describe, { clause = 'select', subquery = false } = {}) {
  const out = [];
  for (const f of describe?.fields ?? []) {
    out.push({ value: f.name, label: f.label, type: f.type, kind: 'field' });
    if (f.type === 'reference' && f.relationshipName) {
      out.push({ value: f.relationshipName, label: `${f.label} →`, type: (f.referenceTo ?? []).join(', '), kind: 'relation', insert: `${f.relationshipName}.` });
    }
  }
  if (clause === 'select' && !subquery) {
    for (const r of describe?.childRelationships ?? []) {
      if (r.relationshipName) out.push({ value: r.relationshipName, label: t('{name} (alt sorgu)', { name: r.childSObject }), type: t('alt sorgu'), kind: 'child', insert: `(SELECT Id FROM ${r.relationshipName})` });
    }
  }
  return out;
}

/** Keyword candidates for a context. */
export function keywordCandidates(ctx) {
  const k = (list) => list.map((value) => ({ value, kind: 'keyword' }));
  switch (ctx.clause) {
    case null: return k(['SELECT']);
    case 'select': return k([...SELECT_FUNCTIONS, 'FROM']);
    case 'from': return k(['WHERE', 'WITH SECURITY_ENFORCED', 'GROUP BY', 'ORDER BY', 'LIMIT', 'USING SCOPE']);
    case 'where': case 'having': return k([...WHERE_KEYWORDS, ...DATE_LITERALS, 'GROUP BY', 'ORDER BY', 'LIMIT']);
    case 'groupby': return k(['ROLLUP(', 'CUBE(', 'HAVING', 'ORDER BY', 'LIMIT']);
    case 'orderby': return k([...ORDER_KEYWORDS, 'LIMIT', 'OFFSET']);
    case 'limit': return k(['OFFSET', 'FOR VIEW', 'FOR REFERENCE', 'FOR UPDATE']);
    case 'scope': return k(['Everything', 'Mine', 'Team', 'Delegated', 'MineAndMyGroups']);
    default: return k(['LIMIT', 'OFFSET', 'ORDER BY']);
  }
}

/** Value candidates for a field describe (picklist values, booleans, date literals). */
export function valueCandidates(field, quoted) {
  if (!field) return [];
  const q = (v) => (quoted ? v : `'${v}'`);
  if (field.type === 'picklist' || field.type === 'multipicklist') {
    return (field.picklistValues ?? []).filter((p) => p.active !== false)
      .map((p) => ({ value: p.value, label: p.label !== p.value ? p.label : '', kind: 'value', insert: q(p.value) }));
  }
  if (quoted) return [];
  if (field.type === 'boolean') return ['TRUE', 'FALSE'].map((value) => ({ value, kind: 'keyword' }));
  if (field.type === 'date' || field.type === 'datetime') return DATE_LITERALS.map((value) => ({ value, kind: 'keyword' }));
  return [{ value: 'NULL', kind: 'keyword' }];
}

/** Resolves a relationship path (['Account', 'Owner']) from `object` using a describe loader. */
export async function resolvePath(describeOf, object, path) {
  let current = object;
  for (const rel of path) {
    const d = await describeOf(current);
    const f = d?.fields?.find((x) => x.relationshipName && fold(x.relationshipName) === fold(rel));
    if (!f?.referenceTo?.length) return null;
    current = f.referenceTo[0];
  }
  return current;
}

/** Object a sub-query's FROM refers to: the child relationship of the parent object. */
export function childObject(parentDescribe, relationshipName) {
  return parentDescribe?.childRelationships?.find((r) => r.relationshipName && fold(r.relationshipName) === fold(relationshipName))?.childSObject ?? null;
}
