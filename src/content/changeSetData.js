// Pure helpers for the change set page enhancer (unit tested in Node).
import { fold } from './panelData.js';

/** 'add' (Add To Change Set list), 'outbound' / 'inbound' (change set detail), or null. */
export function changeSetPage(url) {
  let path;
  try { path = new URL(url).pathname; } catch { return null; }
  if (/\/p\/mfpkg\/AddToPackageFromChangeMgmtUi/i.test(path)) return 'add';
  const m = path.match(/\/changemgmt\/(outbound|inbound)ChangeSetDetailPage/i);
  return m ? m[1].toLowerCase() : null;
}

const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
// Change set records themselves (outbound 0A2, inbound 0A3) are never components.
const NOT_COMPONENT = /^0A[23]/;

/**
 * Component id of a table row from its checkbox value and link hrefs, in that order.
 * @param {{checkbox?: string|null, hrefs?: string[]}} row
 */
export function componentIdFrom({ checkbox, hrefs = [] }) {
  if (checkbox && ID_RE.test(checkbox) && !NOT_COMPONENT.test(checkbox)) return checkbox;
  for (const href of hrefs) {
    let u;
    try { u = new URL(href, 'https://x.invalid'); } catch { continue; }
    const candidates = [u.pathname.split('/').filter(Boolean).pop(), u.searchParams.get('id')];
    const id = candidates.find((c) => c && ID_RE.test(c) && !NOT_COMPONENT.test(c) && /\d/.test(c));
    if (id) return id;
  }
  return null;
}

/** Same URL with every row on one page (the list's own rowsperpage parameter). */
export function allRowsUrl(url, rows = 1000) {
  const u = new URL(url);
  u.searchParams.set('rowsperpage', String(rows));
  u.searchParams.delete('lsr');
  return u.toString();
}

export const STATUS = {
  missing: { label: 'Hedefte yok', tone: 'new' },
  different: { label: 'Farklı', tone: 'warn' },
  same: { label: 'Aynı', tone: 'ok' },
  exists: { label: 'Hedefte var', tone: 'info' },
  error: { label: 'Hata', tone: 'danger' },
  pending: { label: 'Kontrol ediliyor…', tone: 'muted' },
};

/** Which side was changed later, for "exists"/"different" rows. */
export function newerSide(sourceDate, targetDate) {
  if (!sourceDate || !targetDate) return null;
  const a = Date.parse(sourceDate);
  const b = Date.parse(targetDate);
  if (a === b) return null;
  return a > b ? 'source' : 'target';
}

/** Rows whose text, API name or modifier contains every search word. */
export function filterRows(rows, q, status = 'all') {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (status !== 'all' && (r.compare?.status ?? 'none') !== status) return false;
    if (!words.length) return true;
    const hay = fold([r.text, r.info?.name, r.info?.by, r.info?.type, r.id].filter(Boolean).join(' '));
    return words.every((w) => hay.includes(w));
  });
}

const COLLATOR = new Intl.Collator('tr', { numeric: true, sensitivity: 'base' });

/**
 * Sorted copy. key: 'modified' | 'name' | 'by' | 'type' | 'status' | number (original column index).
 * Rows without a value always go last.
 */
export function sortRows(rows, key, dir = 'desc') {
  const order = Object.keys(STATUS);
  const value = (r) => {
    if (typeof key === 'number') return r.cells?.[key] ?? '';
    if (key === 'modified') return r.info?.modified ?? '';
    if (key === 'status') return r.compare ? String(order.indexOf(r.compare.status)).padStart(2, '0') : '';
    return r.info?.[key] ?? '';
  };
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((x, y) => {
    const a = value(x);
    const b = value(y);
    if (!a !== !b) return a ? -1 : 1;
    return sign * COLLATOR.compare(a, b) || x.index - y.index;
  });
}

/** Counts per compare status, for the filter chips. */
export function statusCounts(rows) {
  const out = { all: rows.length };
  for (const r of rows) {
    const s = r.compare?.status;
    if (s) out[s] = (out[s] ?? 0) + 1;
  }
  return out;
}

/** Org dropdown label; sandboxes share the prod name, so add the My Domain prefix when names repeat. */
export function orgLabel(org, orgs) {
  const name = org.name ?? org.apiHost;
  const twins = orgs.filter((o) => (o.name ?? o.apiHost) === name).length > 1;
  const prefix = org.apiHost.split('.')[0];
  return `${name}${twins ? ` (${prefix})` : ''}${org.isSandbox ? ' · sandbox' : ''}`;
}
