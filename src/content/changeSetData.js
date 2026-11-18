// Pure helpers for the change set page enhancer (unit tested in Node).
import { fold } from './panelData.js';

/**
 * 'add' (Add To Change Set list), 'outbound' / 'inbound' (change set detail),
 * 'emailTemplates' (Setup → Classic Email Templates list, /00X), or null.
 */
export function changeSetPage(url) {
  let path;
  try { path = new URL(url).pathname; } catch { return null; }
  if (/\/p\/mfpkg\/AddToPackageFromChangeMgmtUi/i.test(path)) return 'add';
  if (/^\/00X\/?$/.test(path)) return 'emailTemplates';
  const m = path.match(/\/changemgmt\/(outbound|inbound)ChangeSetDetailPage/i);
  return m ? m[1].toLowerCase() : null;
}

const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
// Change set records themselves (outbound 0A2, inbound 0A3) and users (author links) are never components.
const NOT_COMPONENT = /^(0A[23]|005)/;

/**
 * Component id of a table row from its checkbox value and link hrefs, in that order.
 * @param {{checkbox?: string|null, hrefs?: string[]}} row
 */
export function componentIdFrom({ checkbox, hrefs = [] }) {
  if (checkbox && ID_RE.test(checkbox) && !NOT_COMPONENT.test(checkbox)) return checkbox;
  for (const href of hrefs) {
    for (const raw of hrefUrls(href)) {
      let u;
      try { u = new URL(raw, 'https://x.invalid'); } catch { continue; }
      // Edit links end in /e ("/00X…/e?…"), so look at every path segment, last first.
      const candidates = [...u.pathname.split('/').filter(Boolean).reverse(), u.searchParams.get('id')];
      const id = candidates.find((c) => c && ID_RE.test(c) && !NOT_COMPONENT.test(c) && /\d/.test(c));
      if (id) return id;
    }
  }
  return null;
}

/** Biggest "1-25 of 120" / "1-250 of 1,234" style total in the page text (English or Turkish), or null. */
export function listTotal(text) {
  const num = (v) => Number(v.replace(/[.,\s]/g, ''));
  let total = null;
  for (const m of String(text).matchAll(/\b(\d[\d.,]*)\s*[-–]\s*(\d[\d.,]*)\s*(?:of|\/|toplam|içinden)\s*(\d[\d.,]*\d|\d)\b/gi)) {
    const [from, to, n] = [num(m[1]), num(m[2]), num(m[3])];
    if (from <= to && to <= n) total = Math.max(total ?? 0, n);
  }
  return total;
}

const LIST_PATH = /\/p\/mfpkg\/AddToPackageFromChangeMgmtUi|\/changemgmt\/\w+ChangeSetDetailPage|^\/00X\/?$/i;

/** URLs inside an href, including ones wrapped in javascript: navigation calls (srcUp('…'), navigateToUrl('…')). */
function hrefUrls(href) {
  if (!href) return [];
  if (!/^javascript:/i.test(href)) return [href];
  let text = href;
  try { text = decodeURIComponent(href); } catch { /* keep raw */ }
  return [...text.matchAll(/['"](\/[^'"]+)['"]/g)].map((m) => m[1]);
}

/**
 * The list's own pager link, used to fetch the other pages with the same parameters
 * (component type etc. — the type picker is a POST form, so the page URL doesn't carry it).
 * Parameters of the current page (folder fcf, letter filter lsc, sort lsi…) that the pager link
 * leaves out are carried over, and `extra` (e.g. the folder picker's value) wins over both.
 * @returns {{base: string, rowsPerPage: number|null}|null}
 */
export function pagerFrom(hrefs, pageUrl, extra = {}) {
  for (const href of hrefs) {
    for (const raw of hrefUrls(href)) {
      let u;
      try { u = new URL(raw.replace(/&amp;/g, '&'), pageUrl); } catch { continue; }
      if (!LIST_PATH.test(u.pathname) || !u.searchParams.has('lsr')) continue;
      const page = new URL(pageUrl);
      for (const [k, v] of page.searchParams) if (k !== 'lsr' && !u.searchParams.has(k)) u.searchParams.set(k, v);
      for (const [k, v] of Object.entries(extra)) if (v) u.searchParams.set(k, v);
      const per = Number(u.searchParams.get('rowsperpage'));
      return { base: u.toString(), rowsPerPage: per > 0 ? per : null };
    }
  }
  return null;
}

/** Page of the list starting at row `offset`. */
export function pageAt(base, offset) {
  const u = new URL(base);
  u.searchParams.set('lsr', String(offset));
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

/**
 * Date inputs ("YYYY-MM-DD", local days, both inclusive) → UTC [from, to) for SOQL and filtering.
 * Either side may be empty; returns null when both are empty or the order is reversed.
 */
export function rangeFromInputs(fromDay, toDay) {
  const day = (v, add = 0) => {
    const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + add).toISOString() : null;
  };
  const from = day(fromDay);
  const to = day(toDay, 1);
  if (!from && !to) return null;
  if (from && to && from >= to) return null;
  return { from, to };
}

/** Whether a row's last change falls in the range and its modifier matches (case/Turkish-insensitive). */
function inRange(r, range) {
  if (!range) return true;
  if (range.from || range.to) {
    const t = Date.parse(r.info?.modified ?? '');
    if (!t) return false;
    if (range.from && t < Date.parse(range.from)) return false;
    if (range.to && t >= Date.parse(range.to)) return false;
  }
  if (range.by && !fold(r.info?.by ?? '').includes(fold(range.by))) return false;
  return true;
}

/** Rows whose text, API name or modifier contains every search word, within the date range. */
export function filterRows(rows, q, status = 'all', range = null) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (status !== 'all' && (r.compare?.status ?? 'none') !== status) return false;
    if (!inRange(r, range)) return false;
    if (!words.length) return true;
    const hay = fold([r.text, r.info?.name, r.info?.by, r.info?.type, r.id].filter(Boolean).join(' '));
    return words.every((w) => hay.includes(w));
  });
}

const COLLATOR = new Intl.Collator('tr', { numeric: true, sensitivity: 'base' });

const DATE_RE = /^(\d{1,4})([./-])(\d{1,2})\2(\d{2,4})(?:[\sT,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|ÖÖ|ÖS)?)?$/i;
const pad2 = (v) => String(v).padStart(2, '0');

/**
 * Sortable ISO-like keys for a column whose every non-empty cell is a date, else null.
 * Day/month order: year first (2026-11-16), dotted (16.11.2026) is day first,
 * slashed is month first (US) unless some first part is over 12.
 */
export function dateColumnKeys(values) {
  const texts = values.map((v) => String(v ?? '').trim());
  const parts = texts.map((t) => (t ? t.match(DATE_RE) : null));
  if (texts.some((t, i) => t && !parts[i])) return null;
  const found = parts.filter(Boolean);
  if (!found.length) return null;
  const yearFirst = found.every((m) => m[1].length === 4);
  const dayFirst = !yearFirst && (found.some((m) => m[2] === '.') || found.some((m) => Number(m[1]) > 12));
  return parts.map((m) => {
    if (!m) return '';
    const [a, b, c] = [m[1], m[3], m[4]];
    let [y, mo, d] = yearFirst ? [a, b, c] : dayFirst ? [c, b, a] : [c, a, b];
    if (y.length === 2) y = `20${y}`;
    let hh = Number(m[5] ?? 0);
    const ampm = m[8]?.toUpperCase();
    if ((ampm === 'PM' || ampm === 'ÖS') && hh < 12) hh += 12;
    if ((ampm === 'AM' || ampm === 'ÖÖ') && hh === 12) hh = 0;
    return `${y}-${pad2(mo)}-${pad2(d)}T${pad2(hh)}:${m[6] ?? '00'}:${m[7] ?? '00'}`;
  });
}

/**
 * Sorted copy. key: 'modified' | 'name' | 'by' | 'type' | 'status' | number (original column index).
 * Rows without a value always go last.
 */
export function sortRows(rows, key, dir = 'desc') {
  const order = Object.keys(STATUS);
  // Salesforce's own date columns ("16.11.2026 14:05", "11/16/2026 2:05 PM") must not sort as text.
  const dates = typeof key === 'number' ? dateColumnKeys(rows.map((r) => r.cells?.[key] ?? '')) : null;
  const dateOf = dates ? new Map(rows.map((r, i) => [r, dates[i]])) : null;
  const value = (r) => {
    if (dateOf) return dateOf.get(r);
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

/**
 * Email templates (from every folder) matching every search word in name, API name,
 * subject, description or folder; newest change first.
 */
export function searchTemplates(list, q, { exclude = new Set(), limit = 50 } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return { items: [], total: 0 };
  const hits = list.filter((t) => {
    if (exclude.has(t.id) || exclude.has(t.id.slice(0, 15))) return false;
    const hay = fold([t.name, t.apiName, t.subject, t.description, t.folder].filter(Boolean).join(' '));
    return words.every((w) => hay.includes(w));
  });
  hits.sort((a, b) => (Date.parse(b.modified ?? 0) || 0) - (Date.parse(a.modified ?? 0) || 0));
  return { items: hits.slice(0, limit), total: hits.length };
}

/** Classic Setup URLs for a template and its folder (ids are checked, never pasted raw). */
export function templateLinks(t) {
  const ok = (id) => typeof id === 'string' && ID_RE.test(id);
  const base = 'setupid=CommunicationTemplatesEmail&isdtp=p1';
  return {
    template: ok(t.id) ? `/${t.id}?${base}` : null,
    folder: ok(t.folderId) ? `/00X?${base}&fcf=${t.folderId}` : null,
  };
}

/**
 * Org scan results for the date range: modifier filter, and whether each component is
 * already in this page's list (15/18-char ids). onlyMissing keeps the ones not in it.
 */
export function scanRows(items, { by = '', listed = [], onlyMissing = false } = {}) {
  const here = new Set(listed.filter(Boolean).map((id) => String(id).slice(0, 15)));
  const who = fold(by.trim());
  const all = items
    .filter((i) => !who || fold(i.by ?? '').includes(who))
    .map((i) => ({ ...i, listed: here.has(String(i.id).slice(0, 15)) }));
  const missing = all.filter((i) => !i.listed).length;
  return { rows: onlyMissing ? all.filter((i) => !i.listed) : all, total: all.length, missing };
}

/** Tab-separated copy of scan rows (pastes into a spreadsheet). */
export function scanText(rows, listedLabel = 'Listede') {
  const head = ['Tür', 'API Adı', 'Son Değiştiren', 'Son Değişiklik', 'Durum'];
  const line = (r) => [r.type, r.name, r.by ?? '', r.modified ?? '', r.listed ? listedLabel : 'Yok'].map((v) => String(v).replace(/[\t\n]/g, ' ')).join('\t');
  return [head.join('\t'), ...rows.map(line)].join('\n');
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
