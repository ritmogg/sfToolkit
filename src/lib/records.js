// Turns SOQL results into flat tables and exports them. Pure functions.

import { t } from '../i18n/index.js';

/** Flattens relationship fields (Owner.Name) and summarises child subqueries. */
export function flattenRecord(rec, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'attributes') continue;
    const key = prefix + k;
    if (v && typeof v === 'object' && Array.isArray(v.records)) {
      out[key] = { subquery: true, totalSize: v.totalSize, records: v.records };
    } else if (v && typeof v === 'object' && 'attributes' in v) {
      flattenRecord(v, `${key}.`, out);
    } else {
      out[key] = v;
    }
  }
  return out;
}

/** Column order follows first appearance across all rows. */
export function toTable(records) {
  const columns = [];
  const seen = new Set();
  const rows = records.map((r) => {
    const flat = flattenRecord(r);
    for (const k of Object.keys(flat)) {
      if (!seen.has(k)) seen.add(k), columns.push(k);
    }
    return flat;
  });
  return { columns, rows };
}

export function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && v.subquery) return t('[{n} kayıt]', { n: v.totalSize });
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function toDelimited(columns, rows, sep = ',') {
  const esc = (s) => (/["\n\r]/.test(s) || s.includes(sep) ? `"${s.replace(/"/g, '""')}"` : s);
  return [columns.map(esc).join(sep), ...rows.map((r) => columns.map((c) => esc(cellText(r[c]))).join(sep))].join('\r\n');
}

export const SF_ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

/** Salesforce ids have a 3-char key prefix and a 15/18-char body; avoid matching plain words. */
export function looksLikeId(v) {
  return typeof v === 'string' && SF_ID_RE.test(v) && /\d/.test(v) && /^[a-zA-Z0-9]{3}/.test(v);
}

/** Rows for the org limits view, most used first. */
export function limitRows(limits) {
  return Object.entries(limits)
    .map(([name, l]) => {
      const used = l.Max - l.Remaining;
      return { name, max: l.Max, remaining: l.Remaining, used, pct: l.Max ? used / l.Max : 0 };
    })
    .sort((a, b) => b.pct - a.pct || a.name.localeCompare(b.name));
}
