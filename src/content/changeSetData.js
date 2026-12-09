// Pure helpers for the change set page enhancer (unit tested in Node).
import { fold } from './panelData.js';
import { t, tk, locale } from '../i18n/index.js';

/**
 * 'add' (Add To Change Set list), 'outbound' / 'inbound' (change set detail),
 * 'emailTemplates' (Setup → Classic Email Templates list, /00X), 'emailAlerts' (Setup → Email Alerts, /01W), or null.
 */
export function changeSetPage(url) {
  let path;
  try { path = new URL(url).pathname; } catch { return null; }
  if (/\/p\/mfpkg\/AddToPackageFromChangeMgmtUi/i.test(path)) return 'add';
  if (/^\/00X\/?$/.test(path)) return 'emailTemplates';
  if (/^\/01W\/?$/.test(path)) return 'emailAlerts';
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

const LIST_PATH = /\/p\/mfpkg\/AddToPackageFromChangeMgmtUi|\/changemgmt\/\w+ChangeSetDetailPage|^\/(00X|01W)\/?$/i;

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
  missing: { label: tk('Hedefte yok'), tone: 'new' },
  different: { label: tk('Farklı'), tone: 'warn' },
  same: { label: tk('Aynı'), tone: 'ok' },
  exists: { label: tk('Hedefte var'), tone: 'info' },
  error: { label: tk('Hata'), tone: 'danger' },
  pending: { label: tk('Kontrol ediliyor…'), tone: 'muted' },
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
    const at = Date.parse(r.info?.modified ?? '');
    if (!at) return false;
    if (range.from && at < Date.parse(range.from)) return false;
    if (range.to && at >= Date.parse(range.to)) return false;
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
    const hay = fold([r.text, r.info?.name, r.info?.by, r.info?.type, r.info?.type ? t(r.info.type) : '', r.id].filter(Boolean).join(' '));
    return words.every((w) => hay.includes(w));
  });
}

const collators = new Map();
/** Collator for the UI language (created lazily: the language loads after this module). */
const collator = () => {
  const loc = locale();
  if (!collators.has(loc)) collators.set(loc, new Intl.Collator(loc, { numeric: true, sensitivity: 'base' }));
  return collators.get(loc);
};

const DATE_RE = /^(\d{1,4})([./-])(\d{1,2})\2(\d{2,4})(?:[\sT,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|ÖÖ|ÖS)?)?$/i;
const pad2 = (v) => String(v).padStart(2, '0');

/**
 * Sortable ISO-like keys for a column whose every non-empty cell is a date, else null.
 * Day/month order: year first (2026-11-16), dotted (16.11.2026) is day first,
 * slashed is month first (US) unless some first part is over 12.
 */
export function dateColumnKeys(values) {
  const texts = values.map((v) => String(v ?? '').trim());
  const parts = texts.map((s) => (s ? s.match(DATE_RE) : null));
  if (texts.some((s, i) => s && !parts[i])) return null;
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
    if ((ampm === 'PM' || ampm === 'ÖS') && hh < 12) hh += 12; // i18n-ignore: Turkish AM/PM in Salesforce dates
    if ((ampm === 'AM' || ampm === 'ÖÖ') && hh === 12) hh = 0; // i18n-ignore: Turkish AM/PM in Salesforce dates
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
    const cmp = collator();
    return sign * cmp.compare(a, b) || x.index - y.index;
  });
}

/**
 * Email templates (from every folder) matching every search word in name, API name,
 * subject, description or folder; newest change first.
 */
export function searchTemplates(list, q, { exclude = new Set(), limit = 50 } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return { items: [], total: 0 };
  const hits = list.filter((tp) => {
    if (exclude.has(tp.id) || exclude.has(tp.id.slice(0, 15))) return false;
    const hay = fold([tp.name, tp.apiName, tp.subject, tp.description, tp.folder].filter(Boolean).join(' '));
    return words.every((w) => hay.includes(w));
  });
  hits.sort((a, b) => (Date.parse(b.modified ?? 0) || 0) - (Date.parse(a.modified ?? 0) || 0));
  return { items: hits.slice(0, limit), total: hits.length };
}

/** Classic Setup URLs for a template and its folder (ids are checked, never pasted raw). */
export function templateLinks(tpl) {
  const ok = (id) => typeof id === 'string' && ID_RE.test(id);
  const base = 'setupid=CommunicationTemplatesEmail&isdtp=p1';
  return {
    template: ok(tpl.id) ? `/${tpl.id}?${base}` : null,
    folder: ok(tpl.folderId) ? `/00X?${base}&fcf=${tpl.folderId}` : null,
  };
}

/**
 * Org scan results for the date range: modifier filter, and whether each component is
 * already in this page's list (15/18-char ids). Components already in the change set (inSet:
 * the detail page's list, also remembered for the add page) are never shown; inSetCount says
 * how many were left out. missing: shown rows not in this page's list.
 */
export function scanRows(items, { by = '', listed = [], inSet = [] } = {}) {
  const id15 = (id) => String(id ?? '').slice(0, 15);
  const here = new Set(listed.filter(Boolean).map(id15));
  const member = new Set(inSet.filter(Boolean).map(id15));
  const who = fold(by.trim());
  const all = items.filter((i) => !who || fold(i.by ?? '').includes(who));
  const rows = all.filter((i) => !member.has(id15(i.id))).map((i) => ({ ...i, listed: here.has(id15(i.id)) }));
  return { rows, total: all.length, missing: rows.filter((i) => !i.listed).length, inSetCount: all.length - rows.length };
}

/** Tab-separated copy of scan rows (pastes into a spreadsheet). */
export function scanText(rows, listedLabel = t('Listede')) {
  const head = [t('Tür'), t('API Adı'), t('Son Değiştiren'), t('Son Değişiklik'), t('Durum')];
  const line = (r) => [t(r.type), r.name, r.by ?? '', r.modified ?? '', r.listed ? listedLabel : t('Yok')].map((v) => String(v).replace(/[\t\n]/g, ' ')).join('\t');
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

// --- Add queue: scan results picked on a change set page, added type by type on the add page ---

/**
 * Id prefix → names the add page's component type picker (entityType) may use for that type,
 * as option value or text. Matched after normalisation (case, spaces, accents ignored).
 */
export const ENTITY_TYPES = {
  '01p': ['ApexClass', 'Apex Class'],
  '01q': ['ApexTrigger', 'Apex Trigger'],
  '066': ['ApexPage', 'Visualforce Page'],
  '099': ['ApexComponent', 'Visualforce Component'],
  '081': ['StaticResource', 'Static Resource'],
  '300': ['FlowDefinition', 'Flow Definition', 'Flow'],
  '03d': ['ValidationRule', 'Validation Rule'],
  '01W': ['WorkflowAlert', 'Email Alert', 'EmailAlert', 'Workflow Alert'],
  '0PS': ['PermissionSet', 'Permission Set'],
  '00X': ['EmailTemplate', 'Email Template'],
  '00O': ['Report'],
  '01Z': ['Dashboard'],
  '101': ['ExternalString', 'CustomLabel', 'Custom Label'],
  '0Rb': ['LightningComponentBundle', 'Lightning Web Component Bundle', 'Lightning Web Component'],
  '0Ad': ['AuraDefinitionBundle', 'Aura Component Bundle', 'Lightning Component Bundle', 'Aura Component'],
  '0M0': ['FlexiPage', 'Lightning Page'],
  '01I': ['CustomObject', 'CustomEntityDefinition', 'Custom Object'],
  '00N': ['CustomField', 'Custom Field', 'CustomFieldDefinition'],
  '00h': ['Layout', 'Page Layout'],
  '012': ['RecordType', 'Record Type'],
  '00G': ['Group', 'Queue'],
  '0PG': ['PermissionSetGroup', 'Permission Set Group'],
  '0CP': ['CustomPermission', 'Custom Permission'],
  '02u': ['CustomApplication', 'TabSet', 'App', 'Application', 'Custom Application'],
  '0Nt': ['GlobalValueSet', 'GlobalPicklist', 'Global Value Set', 'Global Picklist'],
  '01r': ['CustomTab', 'Tab', 'Custom Tab'],
};

const norm = (s) => fold(s).normalize('NFD').replace(/[^a-z0-9]/g, '');

// Custom metadata types have per-org prefixes (m00…): their picker names arrive with the items
// (lib/changeSet cmdtTypes → entityNames) and are registered here, also from the stored queue.
const DYNAMIC_TYPES = {};
export function registerEntityNames(prefix, names) {
  if (!/^[a-zA-Z0-9]{3}$/.test(prefix ?? '') || ENTITY_TYPES[prefix] || !Array.isArray(names) || !names.length) return;
  DYNAMIC_TYPES[prefix] = names.map(String);
}
const namesOf = (prefix) => ENTITY_TYPES[prefix] ?? DYNAMIC_TYPES[prefix] ?? [];
const allTypes = () => [...Object.entries(ENTITY_TYPES), ...Object.entries(DYNAMIC_TYPES)];

/** Value of the type picker option for a prefix ({value, text}[]), or null when the list doesn't offer it. */
export function entityOptionFor(options, prefix) {
  const want = namesOf(prefix).map(norm);
  // Earlier candidates win (ApexClass before a loose "Flow"), value before text.
  for (const w of want) {
    const hit = options.find((o) => norm(o.value) === w) ?? options.find((o) => norm(o.text) === w);
    if (hit) return hit.value;
  }
  return null;
}

/** Prefix of the type a picker option stands for, or null. */
export function prefixOfOption(option) {
  if (!option) return null;
  const v = norm(option.value);
  const tx = norm(option.text);
  for (const [prefix, names] of allTypes()) {
    if (names.some((n) => norm(n) === v)) return prefix;
  }
  for (const [prefix, names] of allTypes()) {
    if (names.some((n) => norm(n) === tx)) return prefix;
  }
  return null;
}

/** 15-char change set id (0A2…) from a change set page URL, or null. */
export function changeSetIdOf(url) {
  let id = null;
  try { id = new URL(url).searchParams.get('id'); } catch { return null; }
  return id && /^0A2[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/.test(id) ? id.slice(0, 15) : null;
}

/**
 * Change set id from the page URL or, when the URL lost it (the add page's type picker is a
 * POST form), from form actions, hidden inputs and links on the page. Null when none is found.
 */
export function changeSetIdFrom(url, candidates = []) {
  const direct = changeSetIdOf(url);
  if (direct) return direct;
  for (const c of candidates) {
    const text = String(c ?? '');
    let decoded = text;
    try { decoded = decodeURIComponent(text); } catch { /* keep raw */ }
    const m = decoded.match(/(?:^|[^a-zA-Z0-9])(0A2[a-zA-Z0-9]{12})(?:[a-zA-Z0-9]{3})?(?![a-zA-Z0-9])/);
    if (m) return m[1];
  }
  return null;
}

/** Queue of picked components for one change set; only what the add page needs is kept. */
export function makeQueue(csId, items) {
  const seen = new Set();
  const list = [];
  for (const i of items) {
    const id = String(i.id ?? '').slice(0, 15);
    if (!ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    list.push({
      id, prefix: id.slice(0, 3), type: i.type ?? id.slice(0, 3), name: i.name ?? id,
      ...(Array.isArray(i.entityNames) && i.entityNames.length ? { entityNames: i.entityNames.map(String) } : {}),
    });
  }
  return { cs: csId, items: list };
}

/** Queue items grouped by type, in the order they were picked. */
export function queueGroups(queue) {
  const groups = new Map();
  for (const i of queue?.items ?? []) {
    if (!groups.has(i.prefix)) groups.set(i.prefix, { prefix: i.prefix, type: i.type, items: [] });
    groups.get(i.prefix).items.push(i);
  }
  return [...groups.values()];
}

/**
 * Drops queue items already in the change set (ids listed on its detail page) and counts them.
 * stalled: the last automatic "Add To Change Set" added none of the rows it submitted.
 */
export function reconcileQueue(queue, listedIds) {
  const here = new Set(listedIds.filter(Boolean).map((id) => String(id).slice(0, 15)));
  const items = (queue?.items ?? []).filter((i) => !here.has(i.id));
  const done = (queue?.items.length ?? 0) - items.length;
  const sent = queue?.lastSubmit?.ids ?? [];
  const stalled = sent.length > 0 && !sent.some((id) => here.has(id));
  return { queue: { ...queue, items, added: (queue?.added ?? 0) + done, lastSubmit: null }, done, stalled };
}

/** Moves queue items out of the way (not on the add page, type not offered) and remembers why. */
export function skipQueued(queue, ids, reason) {
  const out = new Set(ids);
  const skipped = (queue.items ?? []).filter((i) => out.has(i.id)).map((i) => ({ type: i.type, name: i.name, reason }));
  return { ...queue, items: queue.items.filter((i) => !out.has(i.id)), skipped: [...(queue.skipped ?? []), ...skipped] };
}

/** How many times the helper may open one type before its components are skipped (the type doesn't open). */
export const MAX_TYPE_SWITCHES = 2;

/**
 * Records an automatic type switch: per-type attempts (kept in the queue, so the guard survives
 * page reloads however long the list takes to load) and the run's step count.
 */
export function noteSwitch(queue, prefix) {
  const switches = { ...(queue.switches ?? {}), [prefix]: (queue.switches?.[prefix] ?? 0) + 1 };
  return { ...queue, switches, steps: (queue.steps ?? 0) + 1 };
}

/** Whether the helper already tried to open this type MAX_TYPE_SWITCHES times. */
export function switchExhausted(queue, prefix) {
  return (queue?.switches?.[prefix] ?? 0) >= MAX_TYPE_SWITCHES;
}

/**
 * Add page reached again right after an automatic "Add To Change Set" (Salesforce didn't go to the
 * change set page, e.g. it showed an error). current: the type the page lists; listedIds: its rows.
 * - stop: a submitted row is still offered here, so pressing again would repeat the same submit;
 * - otherwise the submitted rows left the list: counted as added and dropped from the queue
 *   (when the page lists another type nothing can be checked and they stay queued).
 */
export function resolveSubmitOnAddPage(queue, current, listedIds) {
  const sent = queue?.lastSubmit;
  if (!sent?.ids?.length) return { queue, stop: false, added: 0 };
  if (sent.prefix !== current) return { queue: { ...queue, lastSubmit: null }, stop: false, added: 0 };
  const listed = new Set(listedIds.filter(Boolean).map((id) => String(id).slice(0, 15)));
  const still = sent.ids.filter((id) => listed.has(id));
  if (still.length) return { queue: { ...queue, lastSubmit: null }, stop: true, added: 0, still };
  const gone = new Set(sent.ids);
  const items = queue.items.filter((i) => !gone.has(i.id));
  const added = queue.items.length - items.length;
  return { queue: { ...queue, items, added: (queue.added ?? 0) + added, lastSubmit: null }, stop: false, added };
}

/** The add page's own "Add To Change Set" submit button among the given {label} buttons (index), or -1. */
export function addButtonIndex(labels) {
  const norm2 = (s) => fold(s).replace(/\s+/g, ' ').trim();
  const list = labels.map(norm2);
  const exact = list.findIndex((l) => /add to (the )?change set|change set'?e ekle|değişiklik kümesine ekle/.test(l)); // i18n-ignore: Salesforce button text
  return exact >= 0 ? exact : list.findIndex((l) => /^(add|ekle)$/.test(l));
}

// --- Missing dependencies (outbound change set) ---

/** "Kullanan" line: who references a missing component. */
export function refsText(refs, max = 3) {
  const shown = refs.slice(0, max).map((r) => `${r.name} (${t(r.label)})`).join(', ');
  return refs.length > max ? `${shown} +${refs.length - max}` : shown;
}

/**
 * Missing items grouped by change set type, components already in the target org last.
 * compare: Map id15 → compare status (missing | same | different | exists | error).
 */
export function dependencyGroups(items, compare = new Map()) {
  const rank = (i) => {
    const s = compare.get(String(i.id).slice(0, 15));
    return s === 'missing' ? 0 : !s || s === 'error' || s === 'pending' ? 1 : 2;
  };
  const groups = new Map();
  for (const i of items) {
    if (!groups.has(i.prefix)) groups.set(i.prefix, { prefix: i.prefix, type: i.type, items: [] });
    groups.get(i.prefix).items.push(i);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, items: g.items.sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name), locale())) }))
    .sort((a, b) => b.items.length - a.items.length || t(String(a.type)).localeCompare(t(String(b.type)), locale()));
}
