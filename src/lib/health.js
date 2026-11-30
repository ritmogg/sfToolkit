// Org health: SOQL builders, severity rules, aggregation and API-usage snapshots. Pure functions (tested in Node).

import { soqlDateTime } from './auditTrail.js';
import { t, tk, locale } from '../i18n/index.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;

export const SEVERITY = {
  critical: { rank: 0, label: tk('Kritik'), tone: 'danger' },
  warning: { rank: 1, label: tk('Uyarı'), tone: 'warn' },
  info: { rank: 2, label: tk('Bilgi'), tone: 'info' },
};

export const LIMIT_WARN = 0.8;
export const LIMIT_CRITICAL = 0.95;
export const EXPIRY_WARN_DAYS = 90;
export const EXPIRY_CRITICAL_DAYS = 30;
export const FAILED_LOGIN_WARN = 5; // failed logins per user in 24h

export const pctTone = (pct) => (pct >= LIMIT_CRITICAL ? 'danger' : pct >= LIMIT_WARN ? 'warn' : 'ok');

/** Severity of a usage ratio, or null below the warning threshold. */
export function usageSeverity(pct) {
  if (!(pct >= LIMIT_WARN)) return null;
  return pct >= LIMIT_CRITICAL ? 'critical' : 'warning';
}

/** Whole days from now until `date` (negative when past); null for empty/invalid dates. */
export function daysUntil(date, now = new Date()) {
  if (!date) return null;
  const ts = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00:00Z` : date);
  if (Number.isNaN(ts)) return null;
  return Math.floor((ts - now.getTime()) / DAY);
}

/** Severity of an expiry, or null when further away than the warning window. */
export function expirySeverity(days) {
  if (days == null || days > EXPIRY_WARN_DAYS) return null;
  return days <= EXPIRY_CRITICAL_DAYS ? 'critical' : 'warning';
}

export function expiryText(days) {
  if (days == null) return '';
  if (days < 0) return t('{n} gün önce doldu', { n: -days });
  if (days === 0) return t('bugün doluyor');
  return t('{n} gün kaldı', { n: days });
}

const fmt = (n) => Number(n).toLocaleString(locale());
const pctText = (p) => t('%{p}', { p: Math.round(p * 100) });

/** Sorts findings by severity, then area, then title. */
export function sortFindings(findings) {
  return [...findings].sort((a, b) => SEVERITY[a.severity].rank - SEVERITY[b.severity].rank
    || (b.pct ?? 0) - (a.pct ?? 0)
    || a.area.localeCompare(b.area, locale()) || a.title.localeCompare(b.title, locale()));
}

export function severityCounts(findings) {
  const out = { critical: 0, warning: 0, info: 0 };
  for (const f of findings) out[f.severity]++;
  return out;
}

// --- Limits / storage ----------------------------------------------------------------

export const STORAGE_LIMITS = [
  ['DataStorageMB', tk('Veri depolama')],
  ['FileStorageMB', tk('Dosya depolama')],
];

const limitTitle = (name) => {
  const storage = STORAGE_LIMITS.find(([k]) => k === name);
  if (storage) return t(storage[1]);
  return name === 'DailyApiRequests' ? t('Günlük API çağrısı') : name;
};

/** Rows from `limitRows()` at or above the warning threshold → findings (link to the limits module). */
export function limitFindings(rows) {
  return rows.filter((r) => r.max > 0 && usageSeverity(r.pct)).map((r) => ({
    severity: usageSeverity(r.pct),
    area: STORAGE_LIMITS.some(([k]) => k === r.name) ? t('Depolama') : r.name === 'DailyApiRequests' ? 'API' : 'Limit',
    title: limitTitle(r.name),
    detail: t('{pct} kullanıldı ({used} / {max})', { pct: pctText(r.pct), used: fmt(r.used), max: fmt(r.max) }),
    pct: r.pct,
    href: `#/limits?q=${encodeURIComponent(r.name)}`,
  }));
}

/** REST /limits/recordCount → [{name, count}] sorted by count desc. */
export function recordCountRows(resp) {
  return (resp?.sObjects ?? [])
    .filter((o) => o && o.name && Number.isFinite(o.count))
    .map((o) => ({ name: o.name, count: o.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// --- Licenses ----------------------------------------------------------------------------

/** UserLicense / PermissionSetLicense rows → normalised rows with pct. */
export function licenseRows(userLicenses = [], psLicenses = []) {
  const row = (kind, r, label) => {
    const total = r.TotalLicenses ?? 0;
    const used = r.UsedLicenses ?? 0;
    return { kind, id: r.Id, label, key: r.LicenseDefinitionKey ?? r.DeveloperName ?? '', status: r.Status ?? '', total, used,
      free: total - used, pct: total > 0 ? used / total : 0, expires: r.ExpirationDate ?? null };
  };
  return [
    ...userLicenses.map((r) => row('user', r, r.Name)),
    ...psLicenses.map((r) => row('psl', r, r.MasterLabel ?? r.DeveloperName)),
  ].sort((a, b) => b.pct - a.pct || b.used - a.used || a.label.localeCompare(b.label, locale()));
}

/** Licenses at ≥80 % (only ones actually in use and not disabled) and PSLs expiring soon. */
export function licenseFindings(rows, now = new Date()) {
  const out = [];
  for (const r of rows) {
    if (r.status && r.status !== 'Active') continue;
    const title = r.kind === 'user' ? t('Kullanıcı lisansı: {name}', { name: r.label }) : t('İzin seti lisansı: {name}', { name: r.label });
    const sev = r.total > 0 && r.used > 0 ? usageSeverity(r.pct) : null;
    if (sev) {
      out.push({ severity: sev, area: t('Lisans'), title, pct: r.pct,
        detail: r.free <= 0
          ? t('Boş lisans yok ({used} / {total})', { used: fmt(r.used), total: fmt(r.total) })
          : t('{pct} dolu, {free} boş ({used} / {total})', { pct: pctText(r.pct), free: fmt(r.free), used: fmt(r.used), total: fmt(r.total) }) });
    }
    const days = daysUntil(r.expires, now);
    const esev = expirySeverity(days);
    if (esev) out.push({ severity: esev, area: t('Süre'), title, detail: t('Bitiş {date} ({left})', { date: r.expires, left: expiryText(days) }) });
  }
  return out;
}

// --- Certificates / expiring items --------------------------------------------------------

export const CERT_QUERY = 'SELECT Id, DeveloperName, MasterLabel, ExpirationDate, KeySize, OptionsIsCaSigned FROM Certificate ORDER BY ExpirationDate';

export function certRows(certs = [], now = new Date()) {
  return certs.map((c) => {
    const days = daysUntil(c.ExpirationDate, now);
    return { id: c.Id, label: c.MasterLabel ?? c.DeveloperName, name: c.DeveloperName, expires: c.ExpirationDate, days,
      severity: expirySeverity(days), caSigned: !!c.OptionsIsCaSigned, keySize: c.KeySize };
  }).sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity));
}

export function certFindings(rows) {
  return rows.filter((r) => r.severity).map((r) => ({
    severity: r.severity, area: t('Sertifika'), title: r.label,
    detail: r.days < 0
      ? t('Süresi doldu: {date} ({left})', { date: String(r.expires).slice(0, 10), left: expiryText(r.days) })
      : t('Süresi doluyor: {date} ({left})', { date: String(r.expires).slice(0, 10), left: expiryText(r.days) }),
  }));
}

export function trialFinding(org, now = new Date()) {
  const days = daysUntil(org?.TrialExpirationDate, now);
  const sev = expirySeverity(days);
  return sev ? [{ severity: sev, area: t('Süre'), title: t('Deneme süresi'),
    detail: t('Org deneme süresi: {date} ({left})', { date: String(org.TrialExpirationDate).slice(0, 10), left: expiryText(days) }) }] : [];
}

// --- Security -------------------------------------------------------------------------------

/** LoginHistory.Status is not filterable, so failures are grouped server-side and filtered here. */
export function loginAggQuery(since) {
  return `SELECT UserId, Status, COUNT(Id) n, MAX(LoginTime) lastAt FROM LoginHistory WHERE LoginTime >= ${soqlDateTime(since)} GROUP BY UserId, Status`;
}

export const loginWindows = (now = new Date()) => ({ day: new Date(now.getTime() - DAY), week: new Date(now.getTime() - 7 * DAY) });

/** Merges 24h and 7d aggregate rows into per-user/status failure rows (successes dropped). */
export function failedLoginRows(dayRows = [], weekRows = []) {
  const m = new Map();
  const add = (rows, field) => {
    for (const r of rows) {
      if (!r.Status || r.Status === 'Success') continue;
      const key = `${r.UserId}|${r.Status}`;
      const e = m.get(key) ?? { userId: r.UserId, status: r.Status, day: 0, week: 0, lastAt: null };
      e[field] += r.n ?? r.expr0 ?? 0;
      if (r.lastAt && (!e.lastAt || r.lastAt > e.lastAt)) e.lastAt = r.lastAt;
      m.set(key, e);
    }
  };
  add(dayRows, 'day');
  add(weekRows, 'week');
  for (const e of m.values()) e.week = Math.max(e.week, e.day);
  return [...m.values()].sort((a, b) => b.day - a.day || b.week - a.week || String(a.lastAt ?? '').localeCompare(String(b.lastAt ?? '')) * -1);
}

export function failedLoginTotals(rows) {
  return {
    day: rows.reduce((s, r) => s + r.day, 0),
    week: rows.reduce((s, r) => s + r.week, 0),
    users: new Set(rows.filter((r) => r.week > 0).map((r) => r.userId)).size,
  };
}

export function loginFindings(rows, names = new Map()) {
  const perUser = new Map();
  for (const r of rows) perUser.set(r.userId, (perUser.get(r.userId) ?? 0) + r.day);
  return [...perUser.entries()].filter(([, n]) => n >= FAILED_LOGIN_WARN).map(([id, n]) => ({
    severity: n >= FAILED_LOGIN_WARN * 4 ? 'critical' : 'warning', area: t('Güvenlik'),
    title: t('Başarısız giriş: {name}', { name: names.get(id) ?? id }), detail: t('Son 24 saatte {n} başarısız giriş', { n: fmt(n), count: n }),
  }));
}

// User types that never log in interactively; leaving them out of "never logged in".
export const SYSTEM_USER_TYPES = ['AutomatedProcess', 'CloudIntegrationUser', 'CsnOnly', 'Guest', 'LicenseManager', 'SelfService'];

export const NEVER_LOGGED_IN_QUERY = `SELECT Id, Name, Username, CreatedDate, Profile.Name, UserType FROM User
  WHERE IsActive = true AND LastLoginDate = null AND UserType NOT IN (${SYSTEM_USER_TYPES.map((x) => `'${x}'`).join(', ')}) ORDER BY CreatedDate`;

export const FROZEN_QUERY = `SELECT Id, Name, Username, Profile.Name, LastLoginDate FROM User
  WHERE IsActive = true AND Id IN (SELECT UserId FROM UserLogin WHERE IsFrozen = true) ORDER BY Name`;

export function userFindings({ neverLoggedIn = [], frozen = [] } = {}, now = new Date()) {
  const out = [];
  // Accounts created more than a week ago and still never used are a licence/security smell.
  const stale = neverLoggedIn.filter((u) => -daysUntil(u.CreatedDate, now) > 7);
  if (stale.length) {
    out.push({ severity: 'info', area: t('Kullanıcı'), title: t('{n} aktif kullanıcı hiç giriş yapmadı', { n: stale.length }),
      detail: t('7 günden eski hesaplar; lisans boşa kullanılıyor olabilir.') });
  }
  if (frozen.length) {
    out.push({ severity: 'info', area: t('Kullanıcı'), title: t('{n} aktif kullanıcı donduruldu', { n: frozen.length }),
      detail: t('Dondurulmuş ama pasifleştirilmemiş hesaplar lisans tüketir.') });
  }
  return out;
}

// --- API usage snapshots (per org, per day; browser localStorage) --------------------------

export const API_STORE_KEY = 'sf-toolkit:apiUsage';
export const API_KEEP_DAYS = 60;

export const dayKey = (d = new Date()) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

/**
 * Records today's DailyApiRequests reading for an org. DailyApiRequests is a rolling 24h counter,
 * so we keep the highest value seen each day. Returns a new store; old days are trimmed.
 */
export function recordApiSnapshot(store, orgId, { used, max }, now = new Date()) {
  const next = { ...(store && typeof store === 'object' ? store : {}) };
  const org = { ...(next[orgId] ?? {}) };
  const k = dayKey(now);
  const prev = org[k];
  org[k] = { used: Math.max(used, prev?.used ?? 0), max, at: now.toISOString() };
  const cutoff = dayKey(new Date(now.getTime() - API_KEEP_DAYS * DAY));
  for (const d of Object.keys(org)) if (d < cutoff) delete org[d];
  next[orgId] = org;
  return next;
}

/** Last `days` calendar days for an org (oldest first); days without a snapshot have used=null. */
export function apiTrend(store, orgId, days = 14, now = new Date()) {
  const org = store?.[orgId] ?? {};
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const k = dayKey(new Date(now.getTime() - i * DAY));
    const s = org[k];
    out.push({ day: k, used: s?.used ?? null, max: s?.max ?? null, pct: s?.max ? s.used / s.max : null });
  }
  return out;
}
