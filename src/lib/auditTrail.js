// Setup Audit Trail: SOQL builders, date ranges, stats. Pure functions (tested in Node).

import { escapeSoql } from './sfApi.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';

export const AUDIT_FIELDS = 'Id, Action, Section, Display, CreatedDate, CreatedById, CreatedBy.Name, DelegateUser, ResponsibleNamespacePrefix';
export const AUDIT_PAGE = 2000;

/** Date presets shared (labels are i18n keys: display them with t(r.label)) by the audit trail and flow errors modules. Salesforce keeps audit rows 180 days. */
export const RANGES = [
  { value: '1d', label: tk('Son 24 saat'), days: 1 },
  { value: '7d', label: tk('7 gün'), days: 7 },
  { value: '30d', label: tk('30 gün'), days: 30 },
  { value: '180d', label: tk('180 gün'), days: 180 },
];

const DAY = 86400000;
const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

/** 'YYYY-MM-DD' (date input) → local midnight, or null. */
export function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '');
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

/**
 * Resolves a preset or a custom from/to (date inputs, inclusive days) into [from, to) Dates.
 * Unknown/empty range → no bounds ('all').
 */
export function rangeBounds(range, { from, to, now = new Date() } = {}) {
  const preset = RANGES.find((r) => r.value === range);
  if (preset) return { from: new Date(now.getTime() - preset.days * DAY), to: null };
  if (range === 'custom') {
    const f = parseDay(from);
    const end = parseDay(to);
    return { from: f, to: end ? new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1) : null };
  }
  return { from: null, to: null };
}

/** SOQL datetime literal (UTC, no millis, unquoted). */
export function soqlDateTime(d) {
  return new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function dateWhere(field, { from, to, before } = {}) {
  const out = [];
  if (from) out.push(`${field} >= ${soqlDateTime(from)}`);
  if (to) out.push(`${field} < ${soqlDateTime(to)}`);
  if (before) out.push(`${field} <= ${soqlDateTime(before)}`);
  return out;
}

/** WHERE clause for SetupAuditTrail. Section/Display are not filterable in SOQL, so they stay client-side. */
export function auditWhere({ from, to, before, userId, hideManaged } = {}) {
  const parts = dateWhere('CreatedDate', { from, to, before });
  if (userId) {
    if (!ID_RE.test(userId)) throw new Error(t('Geçersiz kullanıcı Id'));
    parts.push(`CreatedById = '${escapeSoql(userId)}'`);
  }
  if (hideManaged) parts.push('ResponsibleNamespacePrefix = null');
  return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
}

/** `before` = CreatedDate of the oldest row already loaded (keyset paging; duplicates are removed by Id). */
export function auditQuery(opts = {}) {
  const limit = Math.max(1, Math.min(Number(opts.limit) || AUDIT_PAGE, 2000));
  return `SELECT ${AUDIT_FIELDS} FROM SetupAuditTrail${auditWhere(opts)} ORDER BY CreatedDate DESC, Id DESC LIMIT ${limit}`;
}

export function auditCountQuery(opts = {}) {
  return `SELECT COUNT() FROM SetupAuditTrail${auditWhere({ ...opts, before: undefined })}`;
}

/** Appends a page, dropping rows already present (keyset pages overlap on the boundary second). */
export function mergeRows(existing, page) {
  const seen = new Set(existing.map((r) => r.Id));
  return [...existing, ...page.filter((r) => !seen.has(r.Id))];
}

// "Login as" entries: suOrgAdminLogin / suOrgAdminLogout, suNetworkAdminLogin… (Salesforce support / admin login-as).
const LOGIN_AS_RE = /^su[a-z]*log(in|out)$|loginas/i;

/** 'login' for login-as entries, 'delegate' for changes made while logged in as someone else, else ''. */
export function auditKind(row) {
  if (LOGIN_AS_RE.test(row.Action ?? '')) return 'login';
  if (row.DelegateUser) return 'delegate';
  return '';
}

/** Internal system users are not queryable, so CreatedBy comes back null for them. */
export function userName(row) {
  return row.CreatedBy?.Name ?? (row.CreatedById ? t('Sistem kullanıcısı ({id})', { id: row.CreatedById.slice(0, 15) }) : '');
}

/** Client-side filters: section (exact, '-' = no section), login-as only, free text over Display/Action/Section/user. */
export function filterAudit(rows, { section = '', q = '', loginOnly = false } = {}) {
  const needle = fold(q.trim());
  return rows.filter((r) => (!section || (section === '-' ? !r.Section : r.Section === section))
    && (!loginOnly || auditKind(r))
    && (!needle || fold(`${r.Display ?? ''} ${r.Action ?? ''} ${r.Section ?? ''} ${userName(r)} ${r.DelegateUser ?? ''}`).includes(needle)));
}

function countBy(rows, keyOf, labelOf) {
  const map = new Map();
  for (const r of rows) {
    const key = keyOf(r);
    const cur = map.get(key) ?? { key, label: labelOf(r), count: 0 };
    cur.count++;
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label), locale()));
}

export function auditStats(rows, top = 5) {
  const byUser = countBy(rows, (r) => r.CreatedById ?? '', userName);
  const bySection = countBy(rows, (r) => r.Section || '-', (r) => r.Section || t('(bölümsüz)'));
  return {
    total: rows.length,
    loginAs: rows.filter((r) => auditKind(r)).length,
    users: byUser.length,
    byUser: byUser.slice(0, top),
    bySection: bySection.slice(0, top),
    allUsers: byUser,
    allSections: bySection,
  };
}

// CSV columns: rows are keyed by the Turkish names; localizedCsv() translates the header row.
export const AUDIT_CSV_COLUMNS = [tk('Tarih'), tk('Kullanıcı'), tk('Bölüm'), tk('İşlem'), tk('Açıklama'), tk('Temsilci Kullanıcı'), tk('Paket')];

/** Columns and rows with translated header names, for toDelimited(). */
export function localizedCsv(columns, rows) {
  return {
    columns: columns.map((c) => t(c)),
    rows: rows.map((r) => Object.fromEntries(columns.map((c) => [t(c), r[c]]))),
  };
}

export function auditCsvRows(rows) {
  return rows.map((r) => ({
    Tarih: r.CreatedDate,
    Kullanıcı: userName(r), // i18n-ignore: CSV row keys (headers via localizedCsv)
    Bölüm: r.Section ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
    İşlem: r.Action ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
    Açıklama: r.Display ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
    'Temsilci Kullanıcı': r.DelegateUser ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
    Paket: r.ResponsibleNamespacePrefix ?? '',
  }));
}
