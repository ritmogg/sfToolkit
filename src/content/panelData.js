// Pure helpers for the in-page panel (no DOM, no chrome.*) — unit tested in Node.
import { tk, t, locale } from '../i18n/index.js';

export const SETUP_SHORTCUTS = [
  [tk('Kullanıcılar'), '/lightning/setup/ManageUsers/home'],
  [tk('Profiller'), '/lightning/setup/EnhancedProfiles/home'],
  ['Permission Set', '/lightning/setup/PermSets/home'],
  ['Object Manager', '/lightning/setup/ObjectManager/home'],
  [tk('Flow\'lar'), '/lightning/setup/Flows/home'],
  ['Apex Class', '/lightning/setup/ApexClasses/home'],
  ['Custom Metadata', '/lightning/setup/CustomMetadata/home'],
  ['Debug Log', '/lightning/setup/ApexDebugLogs/home'],
  ['Audit Trail', '/lightning/setup/SecurityEvents/home'],
  ['Deployment', '/lightning/setup/DeployStatus/home'],
  ['Scheduled Jobs', '/lightning/setup/ScheduledJobs/home'],
  ['Company Info', '/lightning/setup/CompanyProfileInfo/home'],
];

export const objectUrls = (name) => ({
  setup: `/lightning/setup/ObjectManager/${name}/Details/view`,
  fields: `/lightning/setup/ObjectManager/${name}/FieldsAndRelationships/view`,
  list: `/lightning/o/${name}/list`,
});

export const userSetupUrl = (id) => `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1`)}`;

export function looksLikeId(s) {
  return /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(s) && /\d/.test(s);
}

export function envOf(org) {
  if (!org) return 'unknown';
  if (org.IsSandbox) return 'sandbox';
  if (/Developer/i.test(org.OrganizationType ?? '')) return 'dev';
  return 'prod';
}

export const ENV_LABELS = { prod: 'PROD', sandbox: 'SANDBOX', dev: 'DEV', unknown: '…' };

/** Objects matching the query, best matches first: exact API name, prefix, substring. */
export function filterObjects(sobjects, query, limit = 80) {
  const q = query.trim().toLowerCase();
  const usable = sobjects.filter((o) => o.queryable);
  if (!q) return usable.filter((o) => o.layoutable).slice(0, limit);
  const score = (o) => {
    const name = o.name.toLowerCase();
    const label = o.label.toLowerCase();
    if (name === q || label === q || o.keyPrefix === query.trim()) return 0;
    if (name.startsWith(q) || label.startsWith(q)) return 1;
    if (name.includes(q) || label.includes(q)) return 2;
    return -1;
  };
  return usable
    .map((o) => [score(o), o])
    .filter(([s]) => s >= 0)
    .sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length || a[1].label.localeCompare(b[1].label, locale()))
    .slice(0, limit)
    .map(([, o]) => o);
}

export function formatValue(value, type) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? t('Evet') : t('Hayır');
  if (type === 'datetime') return new Date(value).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
  if (type === 'address' && typeof value === 'object') {
    return [value.street, value.postalCode, value.city, value.state, value.country].filter(Boolean).join(', ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Case-insensitive fold for Turkish UIs: "I" must still match "i" (AccountId ↔ accountid). */
export const fold = (s) => String(s ?? '').toLocaleLowerCase('tr').replace(/ı/g, 'i'); // i18n-ignore (search matching)

/** Splits text into [plain, match, plain, …] segments for highlighting. */
export function highlightParts(text, query) {
  const t = String(text ?? '');
  const q = fold(query.trim());
  if (!q) return [t];
  const hay = fold(t);
  const out = [];
  let at = 0;
  for (let i = hay.indexOf(q); i !== -1; i = hay.indexOf(q, i + q.length)) {
    out.push(t.slice(at, i), { match: t.slice(i, i + q.length) });
    at = i + q.length;
  }
  out.push(t.slice(at));
  return out.filter((p) => p !== '');
}

/**
 * Field rows for the "all fields" list, sorted by label.
 * @param {'all'|'filled'|'custom'} mode
 */
export function fieldRows(fields, record, query = '', mode = 'all') {
  const q = fold(query.trim());
  return fields
    .map((f) => {
      const raw = record?.[f.name];
      return {
        label: f.label,
        name: f.name,
        type: f.type,
        custom: Boolean(f.custom),
        value: formatValue(raw, f.type),
        ref: f.type === 'reference' && typeof raw === 'string' ? raw : null,
        refTo: f.referenceTo ?? [],
      };
    })
    .filter((r) => mode !== 'filled' || r.value !== '')
    .filter((r) => mode !== 'custom' || r.custom)
    .filter((r) => !q || [r.label, r.name, r.value].some((s) => fold(s).includes(q)))
    .sort((a, b) => a.label.localeCompare(b.label, locale()));
}

export function fieldCounts(fields, record) {
  return {
    all: fields.length,
    filled: fields.filter((f) => formatValue(record?.[f.name], f.type) !== '').length,
    custom: fields.filter((f) => f.custom).length,
  };
}

export function recordTitle(describe, record) {
  const nameField = describe.fields.find((f) => f.nameField)?.name;
  return (nameField && record?.[nameField]) || record?.Id || '';
}

export function initials(name) {
  return String(name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toLocaleUpperCase('tr')).join('') || '?';
}

const KEY_LIMITS = [
  ['DailyApiRequests', tk('Günlük API')],
  ['DataStorageMB', tk('Veri depolama')],
  ['FileStorageMB', tk('Dosya depolama')],
];

export function keyLimits(limits) {
  return KEY_LIMITS.filter(([k]) => limits?.[k]?.Max).map(([k, label]) => {
    const { Max: max, Remaining: remaining } = limits[k];
    const used = max - remaining;
    return { key: k, label, used, max, pct: used / max };
  });
}
