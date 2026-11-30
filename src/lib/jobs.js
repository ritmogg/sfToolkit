// Scheduled jobs (CronTrigger) and async Apex (AsyncApexJob): SOQL builders, Turkish cron
// descriptions, labels, filters and stats. Pure functions (tested in Node).

import { fold } from '../content/panelData.js';
import { soqlDateTime, localizedCsv } from './auditTrail.js';

export { localizedCsv };
import { t, tk, getLang, locale } from '../i18n/index.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;

// --- SOQL ------------------------------------------------------------------------

export const CRON_FIELDS = 'Id, CronJobDetail.Name, CronJobDetail.JobType, State, CronExpression, NextFireTime, PreviousFireTime, '
  + 'StartTime, EndTime, TimesTriggered, TimeZoneSidKey, OwnerId, CreatedBy.Name, CreatedDate';

export function cronQuery() {
  return `SELECT ${CRON_FIELDS} FROM CronTrigger ORDER BY NextFireTime ASC NULLS LAST LIMIT 2000`;
}

export const ASYNC_FIELDS = 'Id, JobType, ApexClassId, ApexClass.Name, ApexClass.NamespacePrefix, MethodName, Status, NumberOfErrors, '
  + 'ExtendedStatus, JobItemsProcessed, TotalJobItems, CreatedDate, CompletedDate, CreatedById, CreatedBy.Name, ParentJobId, CronTriggerId';
export const ASYNC_LIMIT = 5000;

export const JOB_RANGES = [
  { value: '1d', label: tk('Son 24 saat'), ms: DAY },
  { value: '7d', label: tk('7 gün'), ms: 7 * DAY },
];

/** AsyncApexJob query for the last range; batch worker rows (one per chunk) are noise unless asked for. */
export function asyncQuery({ range = '1d', includeWorkers = false, includeTests = false, now = new Date() } = {}) {
  const r = JOB_RANGES.find((x) => x.value === range) ?? JOB_RANGES[0];
  const where = [`CreatedDate >= ${soqlDateTime(now.getTime() - r.ms)}`];
  const hidden = [];
  if (!includeWorkers) hidden.push("'BatchApexWorker'");
  if (!includeTests) hidden.push("'TestRequest'", "'TestWorker'");
  if (hidden.length) where.push(`JobType NOT IN (${hidden.join(', ')})`);
  return `SELECT ${ASYNC_FIELDS} FROM AsyncApexJob WHERE ${where.join(' AND ')} ORDER BY CreatedDate DESC LIMIT ${ASYNC_LIMIT}`;
}

// --- Labels ----------------------------------------------------------------------

// CronJobDetail.JobType codes (Salesforce docs); unknown codes are internal/system jobs.
export const CRON_JOB_TYPES = {
  0: tk('Veri dışa aktarma'),
  1: tk('Veri dışa aktarma'),
  3: tk('Dashboard yenileme'),
  4: tk('Rapor anlık görüntüsü'),
  6: tk('Zamanlanmış flow'),
  7: tk('Zamanlanmış Apex'),
  8: tk('Rapor çalıştırma'),
  9: tk('Batch işi'),
  A: tk('Rapor bildirimi'),
};

export function cronJobTypeLabel(code) {
  if (code == null || code === '') return t('Bilinmiyor');
  return CRON_JOB_TYPES[code] ? t(CRON_JOB_TYPES[code]) : t('Sistem / diğer ({code})', { code });
}

export const CRON_STATES = {
  WAITING: { label: tk('Bekliyor'), tone: 'ok' },
  ACQUIRED: { label: tk('Alındı'), tone: 'info' },
  EXECUTING: { label: tk('Çalışıyor'), tone: 'info' },
  COMPLETE: { label: tk('Tamamlandı'), tone: '' },
  ERROR: { label: tk('Hata'), tone: 'danger' },
  DELETED: { label: tk('Silindi'), tone: '' },
  PAUSED: { label: tk('Duraklatıldı'), tone: 'warn' },
  BLOCKED: { label: tk('Engellendi'), tone: 'warn' },
  PAUSED_BLOCKED: { label: tk('Duraklatıldı (engelli)'), tone: 'warn' },
};

/** { label (translated), tone } for a CronTrigger.State. */
export const cronStateInfo = (s) => (CRON_STATES[s] ? { ...CRON_STATES[s], label: t(CRON_STATES[s].label) } : { label: s ?? '—', tone: '' });

export const ASYNC_TYPES = {
  Future: 'Future',
  Queueable: 'Queueable',
  BatchApex: 'Batch Apex',
  BatchApexWorker: tk('Batch parçası'),
  ScheduledApex: tk('Zamanlanmış Apex'),
  SharingRecalculation: tk('Paylaşım hesaplama'),
  TestRequest: tk('Test isteği'),
  TestWorker: tk('Test çalıştırıcı'),
  ApexToken: 'Apex token',
};

export const asyncTypeLabel = (type) => (ASYNC_TYPES[type] ? t(ASYNC_TYPES[type]) : type ?? '—');

export const ASYNC_STATUS = {
  Queued: { label: tk('Kuyrukta'), tone: 'info' },
  Preparing: { label: tk('Hazırlanıyor'), tone: 'info' },
  Processing: { label: tk('Çalışıyor'), tone: 'info' },
  Holding: { label: tk('Beklemede'), tone: 'warn' },
  Completed: { label: tk('Tamamlandı'), tone: 'ok' },
  Failed: { label: tk('Başarısız'), tone: 'danger' },
  Aborted: { label: tk('İptal edildi'), tone: 'warn' },
};

/** { label (translated), tone } for an AsyncApexJob.Status. */
export const asyncStatusInfo = (s) => (ASYNC_STATUS[s] ? { ...ASYNC_STATUS[s], label: t(ASYNC_STATUS[s].label) } : { label: s ?? '—', tone: '' });

/** 'failed' | 'aborted' | 'errors' (completed with item errors / extended status) | '' */
export function jobProblem(job) {
  if (job.Status === 'Failed') return 'failed';
  if (job.Status === 'Aborted') return 'aborted';
  if ((job.NumberOfErrors ?? 0) > 0 || (job.Status === 'Completed' && job.ExtendedStatus)) return 'errors';
  return '';
}

export const className = (job) => {
  const n = job.ApexClass?.Name;
  if (!n) return '';
  return job.ApexClass.NamespacePrefix ? `${job.ApexClass.NamespacePrefix}__${n}` : n;
};

// --- Duration ----------------------------------------------------------------------

/** Milliseconds from CreatedDate to CompletedDate (or now if still running), null without a start. */
export function jobDuration(job, now = new Date()) {
  if (!job.CreatedDate) return null;
  const start = Date.parse(job.CreatedDate);
  const running = !job.CompletedDate && ['Queued', 'Preparing', 'Processing', 'Holding'].includes(job.Status);
  const end = job.CompletedDate ? Date.parse(job.CompletedDate) : running ? now.getTime() : null;
  if (end == null || Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, end - start);
}

/** 950 → "<1 sn", 65000 → "1 dk 5 sn", 3720000 → "1 sa 2 dk", 2 days → "2 g 0 sa". */
export function formatDuration(ms) {
  if (ms == null || Number.isNaN(ms)) return '';
  if (ms < 1000) return t('<1 sn');
  const s = Math.floor(ms / 1000);
  if (s < 60) return t('{s} sn', { s });
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? t('{m} dk {s} sn', { m, s: s % 60 }) : t('{m} dk', { m });
  const hr = Math.floor(m / 60);
  if (hr < 24) return m % 60 ? t('{h} sa {m} dk', { h: hr, m: m % 60 }) : t('{h} sa', { h: hr });
  return t('{d} g {h} sa', { d: Math.floor(hr / 24), h: hr % 24 });
}

/** Relative time to a future/past instant: "3 sa 5 dk sonra" / "12 dk önce". */
export function relativeTime(iso, now = new Date()) {
  if (!iso) return '';
  const diff = Date.parse(iso) - now.getTime();
  if (Number.isNaN(diff)) return '';
  if (Math.abs(diff) < 60000) return t('şimdi');
  const ms = Math.abs(diff);
  // Drop the seconds part when minutes are shown ("3 sa 5 dk", not "3 sa 5 dk 10 sn").
  const text = formatDuration(ms >= 3600000 ? ms : Math.floor(ms / 60000) * 60000);
  return diff > 0 ? t('{time} sonra', { time: text }) : t('{time} önce', { time: text });
}

// --- Filters / stats ----------------------------------------------------------------

export function filterJobs(rows, { type = '', status = '', q = '', problemsOnly = false } = {}) {
  const needle = fold(q.trim());
  return rows.filter((r) => {
    if (type && r.JobType !== type) return false;
    if (status && r.Status !== status) return false;
    if (problemsOnly && !jobProblem(r)) return false;
    if (needle && !fold(`${className(r)} ${r.MethodName ?? ''} ${r.ExtendedStatus ?? ''} ${r.CreatedBy?.Name ?? ''}`).includes(needle)) return false;
    return true;
  });
}

const countBy = (rows, keyFn, labelFn = (k) => k) => {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!k) continue;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].map(([key, count]) => ({ key, label: labelFn(key), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, locale()));
};

/** Totals, per-status and per-class counts (class rows also carry their failure count). */
export function jobStats(rows, top = 8) {
  const byClass = new Map();
  for (const r of rows) {
    const k = className(r) || `(${asyncTypeLabel(r.JobType)})`;
    const e = byClass.get(k) ?? { key: k, label: k, count: 0, problems: 0 };
    e.count++;
    if (jobProblem(r)) e.problems++;
    byClass.set(k, e);
  }
  return {
    total: rows.length,
    problems: rows.filter((r) => jobProblem(r)).length,
    failed: rows.filter((r) => r.Status === 'Failed').length,
    running: rows.filter((r) => ['Queued', 'Preparing', 'Processing', 'Holding'].includes(r.Status)).length,
    itemErrors: rows.reduce((s, r) => s + (r.NumberOfErrors ?? 0), 0),
    byStatus: countBy(rows, (r) => r.Status, (k) => asyncStatusInfo(k).label),
    byType: countBy(rows, (r) => r.JobType, asyncTypeLabel),
    byClass: [...byClass.values()].sort((a, b) => b.problems - a.problems || b.count - a.count || a.label.localeCompare(b.label, locale())).slice(0, top),
  };
}

// CSV columns: rows are keyed by the Turkish names; localizedCsv() translates the header row.
export const JOB_CSV_COLUMNS = ['Id', tk('Tür'), tk('Sınıf'), tk('Metot'), tk('Durum'), tk('Hata sayısı'), tk('Ayrıntı'), tk('İşlenen'), tk('Toplam'),
  tk('Başlangıç'), tk('Bitiş'), tk('Süre (sn)'), tk('Başlatan')];


export function jobCsvRows(rows) {
  return rows.map((r) => {
    const d = jobDuration(r);
    return {
      Id: r.Id, Tür: asyncTypeLabel(r.JobType), Sınıf: className(r), Metot: r.MethodName ?? '', Durum: asyncStatusInfo(r.Status).label, // i18n-ignore: CSV row keys (headers via localizedCsv)
      'Hata sayısı': r.NumberOfErrors ?? 0, Ayrıntı: r.ExtendedStatus ?? '', İşlenen: r.JobItemsProcessed ?? '', Toplam: r.TotalJobItems ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
      Başlangıç: r.CreatedDate ?? '', Bitiş: r.CompletedDate ?? '', 'Süre (sn)': d == null ? '' : Math.round(d / 1000), Başlatan: r.CreatedBy?.Name ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
    };
  });
}

export const CRON_CSV_COLUMNS = ['Id', tk('Ad'), tk('Tür'), tk('Durum'), 'Cron', tk('Açıklama'), tk('Saat dilimi'), tk('Sonraki çalışma'), tk('Önceki çalışma'),
  tk('Başlangıç'), tk('Bitiş'), tk('Çalışma sayısı'), tk('Oluşturan')];

export function cronCsvRows(rows) {
  return rows.map((r) => ({
    Id: r.Id, Ad: r.CronJobDetail?.Name ?? '', Tür: cronJobTypeLabel(r.CronJobDetail?.JobType), Durum: cronStateInfo(r.State).label, // i18n-ignore: CSV row keys (headers via localizedCsv)
    Cron: r.CronExpression ?? '', Açıklama: describeCron(r.CronExpression) ?? '', 'Saat dilimi': r.TimeZoneSidKey ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
    'Sonraki çalışma': r.NextFireTime ?? '', 'Önceki çalışma': r.PreviousFireTime ?? '', Başlangıç: r.StartTime ?? '', Bitiş: r.EndTime ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
    'Çalışma sayısı': r.TimesTriggered ?? '', Oluşturan: r.CreatedBy?.Name ?? '', // i18n-ignore: CSV row keys (headers via localizedCsv)
  }));
}

/** Scheduled jobs sorted by next run (no next run → last), then name. */
export function sortCron(rows) {
  return [...rows].sort((a, b) => {
    const x = a.NextFireTime ? Date.parse(a.NextFireTime) : Infinity;
    const y = b.NextFireTime ? Date.parse(b.NextFireTime) : Infinity;
    return x - y || (a.CronJobDetail?.Name ?? '').localeCompare(b.CronJobDetail?.Name ?? '', locale());
  });
}

// --- Cron description ------------------------------------------------------------------
// Salesforce cron: Seconds Minutes Hours Day_of_month Month Day_of_week [Year]
// Day_of_week: 1 = Sunday … 7 = Saturday (or SUN–SAT). Month: 1–12 or JAN–DEC.
// Phrases are whole-sentence i18n keys; English ordinals/plurals come from function values.

const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Weekday name, 1 = Sunday … 7 = Saturday ("Pazar", "Sunday"). */
const dayName = (d) => new Intl.DateTimeFormat(locale(), { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2023, 0, d));
/** Month name, 1 = January ("Ocak", "January"). */
const monthName = (m) => new Intl.DateTimeFormat(locale(), { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2023, m - 1, 1));

/** Turkish possessive suffix after a number: 1'i, 2'si, 3'ü, 6'sı, 9'u, 10'u, 20'si. */
export function possessive(n) {
  const last = n % 10;
  const tens = n % 100;
  const byDigit = { 1: "'i", 2: "'si", 3: "'ü", 4: "'ü", 5: "'i", 6: "'sı", 7: "'si", 8: "'i", 9: "'u" }; // i18n-ignore: Turkish grammar
  if (last) return `${n}${byDigit[last]}`;
  const byTens = { 10: "'u", 20: "'si", 30: "'u", 40: "'ı", 50: "'si", 60: "'ı", 70: "'i", 80: "'i", 90: "'ı", 0: "'ı" }; // i18n-ignore: Turkish grammar
  return `${n}${byTens[tens] ?? "'ı"}`; // i18n-ignore: Turkish grammar
}

/** English ordinal: 1st, 2nd, 3rd, 11th, 22nd. */
export function ordinal(n) {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
}

/** Day of month as used in a list: "1'i" in Turkish, "1st" in English. */
const dayOfMonth = (n) => (getLang() === 'tr' ? possessive(n) : ordinal(n));

/** "a, b ve c" / "a, b and c". */
const joinList = (items) => (items.length <= 1 ? items.join('')
  : t('{cronListHead} ve {cronListLast}', { cronListHead: items.slice(0, -1).join(', '), cronListLast: items.at(-1) }));
const pad = (n) => String(n).padStart(2, '0');

/** Expands a cron field into sorted numbers; null for anything not a plain number/list/range. */
function expand(field, min, max, names, offset = 0) {
  const nums = [];
  for (const part of field.split(',')) {
    const m = /^([A-Z0-9]+)(?:-([A-Z0-9]+))?$/i.exec(part);
    if (!m) return null;
    const val = (s) => {
      if (/^\d+$/.test(s)) return Number(s);
      const i = names ? names.indexOf(s.toUpperCase()) : -1;
      return i < 0 ? NaN : i + offset;
    };
    const a = val(m[1]);
    const b = m[2] ? val(m[2]) : a;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
    for (let i = a; i <= b; i++) nums.push(i);
  }
  return [...new Set(nums)].sort((x, y) => x - y);
}

const isAny = (f) => f === '*' || f === '?';

/** "*\/15" or "0/15" → { start, step }; null otherwise. */
function stepOf(f) {
  const m = /^(\*|\d+)\/(\d+)$/.exec(f);
  return m ? { start: m[1] === '*' ? 0 : Number(m[1]), step: Number(m[2]) } : null;
}

/** { text, fixed } — fixed: a list of clock times ("02:00"), otherwise a repeating phrase. */
function describeTime(sec, min, hour) {
  const mins = expand(min, 0, 59);
  const hours = expand(hour, 0, 23);
  const s = /^\d+$/.test(sec) && Number(sec) ? `:${pad(sec)}` : '';
  const minStep = stepOf(min);
  const hourStep = stepOf(hour);

  // Fixed minute(s) at fixed hour(s): "02:00", "06:59, 11:59 ve 23:59"
  if (mins && hours && mins.length * hours.length <= 6) {
    return { text: joinList(hours.flatMap((hh) => mins.map((mm) => `${pad(hh)}:${pad(mm)}${s}`))), fixed: true };
  }
  const minuteText = mins && mins.length === 1
    ? (mins[0] === 0 ? t('her saat başı') : t('her saat {minute}. dakikada', { minute: pad(mins[0]) }))
    : minStep ? t('{n} dakikada bir', { n: minStep.step }) : min === '*' ? t('her dakika') : null;
  if (!minuteText) return null;
  if (hour === '*') return { text: minuteText };
  if (hourStep) {
    const base = mins && mins.length === 1
      ? t('{n} saatte bir (:{minute})', { n: hourStep.step, minute: pad(mins[0]) })
      : t('{n} saatte bir, {cronMinutes}', { n: hourStep.step, cronMinutes: minuteText });
    return { text: hourStep.start ? t("{cronStart}'dan itibaren {cronBase}", { cronStart: `${pad(hourStep.start)}:00`, cronBase: base }) : base };
  }
  if (!hours) return null;
  const contiguous = hours.length > 1 && hours.at(-1) - hours[0] === hours.length - 1;
  if (contiguous) {
    return { text: t('{cronFrom}–{cronTo} arası {cronMinutes}', { cronFrom: `${pad(hours[0])}:00`, cronTo: `${pad(hours.at(-1))}:59`, cronMinutes: minuteText }) };
  }
  return { text: t('{cronHours} saatlerinde {cronMinutes}', { cronHours: joinList(hours.map((hh) => `${pad(hh)}:00`)), cronMinutes: minuteText }) };
}

/** { text, everyDay } for the day/month part. */
function describeDays(dom, month, dow) {
  const months = month === '*' || month === '?' ? null : expand(month, 1, 12, MONTH_NAMES, 1);
  if (!months && !isAny(month)) return null;
  const monthText = months ? joinList(months.map(monthName)) : '';
  const allDom = isAny(dom);
  const allDow = isAny(dow);
  const tr = getLang() === 'tr';

  if (allDom && allDow) {
    return months ? { text: t('{cronMonths} ayında her gün', { cronMonths: monthText }) } : { text: t('Her gün'), everyDay: true };
  }
  if (!allDow) {
    let m;
    if ((m = /^([1-7]|[A-Z]{3})L$/i.exec(dow))) {
      const d = expand(m[1], 1, 7, DAY_NAMES, 1);
      if (!d) return null;
      return { text: months
        ? t('{cronMonths} ayının son {cronDay} günü', { cronMonths: monthText, cronDay: dayName(d[0]) })
        : t('Her ayın son {cronDay} günü', { cronDay: dayName(d[0]) }) };
    }
    if ((m = /^([1-7]|[A-Z]{3})#([1-5])$/i.exec(dow))) {
      const d = expand(m[1], 1, 7, DAY_NAMES, 1);
      if (!d) return null;
      const n = Number(m[2]);
      return { text: months
        ? t('{cronMonths} ayının {n}. {cronDay} günü', { cronMonths: monthText, n, cronDay: dayName(d[0]) })
        : t('Her ayın {n}. {cronDay} günü', { n, cronDay: dayName(d[0]) }) };
    }
    const days = expand(dow, 1, 7, DAY_NAMES, 1);
    if (!days) return null;
    const key = days.join(',');
    let text;
    if (key === '1,2,3,4,5,6,7') text = t('Her gün');
    else if (key === '2,3,4,5,6') text = t('Hafta içi');
    else if (key === '1,7') text = t('Hafta sonu');
    else text = t('Her {cronDays}', { cronDays: joinList(days.map(dayName)) });
    if (!months) return { text, everyDay: key === '1,2,3,4,5,6,7' };
    // Turkish puts the month first and lowercases the day phrase ("Ocak ayında her Pazartesi").
    return { text: t('{cronMonths} ayında {cronDays}', { cronMonths: monthText, cronDays: tr ? text.charAt(0).toLocaleLowerCase('tr') + text.slice(1) : text }) };
  }
  let m;
  const p = { cronMonths: monthText };
  if (dom === 'L') return { text: months ? t('{cronMonths} ayının son günü', p) : t('Her ayın son günü') };
  if (dom === 'LW') return { text: months ? t('{cronMonths} ayının son iş günü', p) : t('Her ayın son iş günü') };
  if ((m = /^(\d{1,2})W$/.exec(dom)) && Number(m[1]) >= 1 && Number(m[1]) <= 31) {
    const n = Number(m[1]);
    return { text: months ? t('{cronMonths} ayının {n}. gününe en yakın iş günü', { ...p, n }) : t('Her ayın {n}. gününe en yakın iş günü', { n }) };
  }
  const days = expand(dom, 1, 31);
  if (!days) return null;
  if (months && months.length === 1 && days.length === 1) return { text: t('Her yıl {n} {cronMonth}', { n: days[0], cronMonth: monthName(months[0]) }) };
  const list = joinList(days.map(dayOfMonth));
  return { text: months ? t('{cronMonths} ayının {cronDates}', { ...p, cronDates: list }) : t('Her ayın {cronDates}', { cronDates: list }) };
}

/**
 * Human-readable description of a Salesforce cron expression in the UI language, e.g.
 * "0 0 2 * * ?" → "Her gün 02:00" / "Every day at 02:00",
 * "0 0 * ? * MON-FRI" → "Hafta içi her saat başı" / "Weekdays, every hour on the hour".
 * Returns null when the expression uses syntax we do not describe (the raw expression is shown instead).
 */
export function describeCron(expr) {
  if (!expr || typeof expr !== 'string') return null;
  const f = expr.trim().split(/\s+/);
  if (f.length < 6 || f.length > 7) return null;
  const [sec, min, hour, dom, month, dow, year] = f;
  if (!/^\d+$/.test(sec)) return null;
  const days = describeDays(dom, month, dow);
  const time = describeTime(sec, min, hour);
  if (!days || !time) return null;
  // "Her gün her saat başı" reads better as just "Her saat başı".
  let out = days.everyDay && (hour === '*' || stepOf(hour))
    ? time.text.charAt(0).toLocaleUpperCase(locale()) + time.text.slice(1)
    : t('{cronDays} {cronTime}', { cronDays: days.text, cronTime: time.text, cronAt: time.fixed ? 1 : 0 });
  if (year && year !== '*') {
    if (!/^\d{4}(?:[-,]\d{4})*$/.test(year)) return null;
    out = t('{cronText} (yalnızca {cronYears})', { cronText: out, cronYears: year.replace(/,/g, ', ') });
  }
  return out;
}
