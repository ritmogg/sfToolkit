// Scheduled jobs (CronTrigger) and async Apex (AsyncApexJob): SOQL builders, Turkish cron
// descriptions, labels, filters and stats. Pure functions (tested in Node).

import { fold } from '../content/panelData.js';
import { soqlDateTime } from './auditTrail.js';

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
  { value: '1d', label: 'Son 24 saat', ms: DAY },
  { value: '7d', label: '7 gün', ms: 7 * DAY },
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
  0: 'Veri dışa aktarma',
  1: 'Veri dışa aktarma',
  3: 'Dashboard yenileme',
  4: 'Rapor anlık görüntüsü',
  6: 'Zamanlanmış flow',
  7: 'Zamanlanmış Apex',
  8: 'Rapor çalıştırma',
  9: 'Batch işi',
  A: 'Rapor bildirimi',
};

export function cronJobTypeLabel(code) {
  if (code == null || code === '') return 'Bilinmiyor';
  return CRON_JOB_TYPES[code] ?? `Sistem / diğer (${code})`;
}

export const CRON_STATES = {
  WAITING: { label: 'Bekliyor', tone: 'ok' },
  ACQUIRED: { label: 'Alındı', tone: 'info' },
  EXECUTING: { label: 'Çalışıyor', tone: 'info' },
  COMPLETE: { label: 'Tamamlandı', tone: '' },
  ERROR: { label: 'Hata', tone: 'danger' },
  DELETED: { label: 'Silindi', tone: '' },
  PAUSED: { label: 'Duraklatıldı', tone: 'warn' },
  BLOCKED: { label: 'Engellendi', tone: 'warn' },
  PAUSED_BLOCKED: { label: 'Duraklatıldı (engelli)', tone: 'warn' },
};

export const cronStateInfo = (s) => CRON_STATES[s] ?? { label: s ?? '—', tone: '' };

export const ASYNC_TYPES = {
  Future: 'Future',
  Queueable: 'Queueable',
  BatchApex: 'Batch Apex',
  BatchApexWorker: 'Batch parçası',
  ScheduledApex: 'Zamanlanmış Apex',
  SharingRecalculation: 'Paylaşım hesaplama',
  TestRequest: 'Test isteği',
  TestWorker: 'Test çalıştırıcı',
  ApexToken: 'Apex token',
};

export const asyncTypeLabel = (t) => ASYNC_TYPES[t] ?? t ?? '—';

export const ASYNC_STATUS = {
  Queued: { label: 'Kuyrukta', tone: 'info' },
  Preparing: { label: 'Hazırlanıyor', tone: 'info' },
  Processing: { label: 'Çalışıyor', tone: 'info' },
  Holding: { label: 'Beklemede', tone: 'warn' },
  Completed: { label: 'Tamamlandı', tone: 'ok' },
  Failed: { label: 'Başarısız', tone: 'danger' },
  Aborted: { label: 'İptal edildi', tone: 'warn' },
};

export const asyncStatusInfo = (s) => ASYNC_STATUS[s] ?? { label: s ?? '—', tone: '' };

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
  if (ms < 1000) return '<1 sn';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} sn`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} dk${s % 60 ? ` ${s % 60} sn` : ''}`;
  const hr = Math.floor(m / 60);
  if (hr < 24) return `${hr} sa${m % 60 ? ` ${m % 60} dk` : ''}`;
  return `${Math.floor(hr / 24)} g ${hr % 24} sa`;
}

/** Relative time to a future/past instant: "3 sa 5 dk sonra" / "12 dk önce". */
export function relativeTime(iso, now = new Date()) {
  if (!iso) return '';
  const diff = Date.parse(iso) - now.getTime();
  if (Number.isNaN(diff)) return '';
  if (Math.abs(diff) < 60000) return 'şimdi';
  const text = formatDuration(Math.abs(diff)).replace(/ \d+ sn$/, '');
  return diff > 0 ? `${text} sonra` : `${text} önce`;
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
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'tr'));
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
    byClass: [...byClass.values()].sort((a, b) => b.problems - a.problems || b.count - a.count || a.label.localeCompare(b.label, 'tr')).slice(0, top),
  };
}

export const JOB_CSV_COLUMNS = ['Id', 'Tür', 'Sınıf', 'Metot', 'Durum', 'Hata sayısı', 'Ayrıntı', 'İşlenen', 'Toplam', 'Başlangıç', 'Bitiş', 'Süre (sn)', 'Başlatan'];

export function jobCsvRows(rows) {
  return rows.map((r) => {
    const d = jobDuration(r);
    return {
      Id: r.Id, Tür: asyncTypeLabel(r.JobType), Sınıf: className(r), Metot: r.MethodName ?? '', Durum: asyncStatusInfo(r.Status).label,
      'Hata sayısı': r.NumberOfErrors ?? 0, Ayrıntı: r.ExtendedStatus ?? '', İşlenen: r.JobItemsProcessed ?? '', Toplam: r.TotalJobItems ?? '',
      Başlangıç: r.CreatedDate ?? '', Bitiş: r.CompletedDate ?? '', 'Süre (sn)': d == null ? '' : Math.round(d / 1000), Başlatan: r.CreatedBy?.Name ?? '',
    };
  });
}

export const CRON_CSV_COLUMNS = ['Id', 'Ad', 'Tür', 'Durum', 'Cron', 'Açıklama', 'Saat dilimi', 'Sonraki çalışma', 'Önceki çalışma', 'Başlangıç', 'Bitiş', 'Çalışma sayısı', 'Oluşturan'];

export function cronCsvRows(rows) {
  return rows.map((r) => ({
    Id: r.Id, Ad: r.CronJobDetail?.Name ?? '', Tür: cronJobTypeLabel(r.CronJobDetail?.JobType), Durum: cronStateInfo(r.State).label,
    Cron: r.CronExpression ?? '', Açıklama: describeCron(r.CronExpression) ?? '', 'Saat dilimi': r.TimeZoneSidKey ?? '',
    'Sonraki çalışma': r.NextFireTime ?? '', 'Önceki çalışma': r.PreviousFireTime ?? '', Başlangıç: r.StartTime ?? '', Bitiş: r.EndTime ?? '',
    'Çalışma sayısı': r.TimesTriggered ?? '', Oluşturan: r.CreatedBy?.Name ?? '',
  }));
}

/** Scheduled jobs sorted by next run (no next run → last), then name. */
export function sortCron(rows) {
  return [...rows].sort((a, b) => {
    const x = a.NextFireTime ? Date.parse(a.NextFireTime) : Infinity;
    const y = b.NextFireTime ? Date.parse(b.NextFireTime) : Infinity;
    return x - y || (a.CronJobDetail?.Name ?? '').localeCompare(b.CronJobDetail?.Name ?? '', 'tr');
  });
}

// --- Cron description ------------------------------------------------------------------
// Salesforce cron: Seconds Minutes Hours Day_of_month Month Day_of_week [Year]
// Day_of_week: 1 = Sunday … 7 = Saturday (or SUN–SAT). Month: 1–12 or JAN–DEC.

const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Turkish possessive suffix after a number: 1'i, 2'si, 3'ü, 6'sı, 9'u, 10'u, 20'si. */
export function possessive(n) {
  const last = n % 10;
  const tens = n % 100;
  const byDigit = { 1: "'i", 2: "'si", 3: "'ü", 4: "'ü", 5: "'i", 6: "'sı", 7: "'si", 8: "'i", 9: "'u" };
  if (last) return `${n}${byDigit[last]}`;
  const byTens = { 10: "'u", 20: "'si", 30: "'u", 40: "'ı", 50: "'si", 60: "'ı", 70: "'i", 80: "'i", 90: "'ı", 0: "'ı" };
  return `${n}${byTens[tens] ?? "'ı"}`;
}

const joinTr = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ve ${items.at(-1)}`);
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

function describeTime(sec, min, hour) {
  const mins = expand(min, 0, 59);
  const hours = expand(hour, 0, 23);
  const s = /^\d+$/.test(sec) && Number(sec) ? `:${pad(sec)}` : '';
  const minStep = stepOf(min);
  const hourStep = stepOf(hour);

  // Fixed minute(s) at fixed hour(s): "02:00", "06:59, 11:59 ve 23:59"
  if (mins && hours && mins.length * hours.length <= 6) {
    return joinTr(hours.flatMap((hh) => mins.map((mm) => `${pad(hh)}:${pad(mm)}${s}`)));
  }
  const minuteText = mins && mins.length === 1
    ? (mins[0] === 0 ? 'her saat başı' : `her saat ${pad(mins[0])}. dakikada`)
    : minStep ? `${minStep.step} dakikada bir` : min === '*' ? 'her dakika' : null;
  if (!minuteText) return null;
  if (hour === '*') return minuteText;
  if (hourStep) {
    const base = mins && mins.length === 1 ? `${hourStep.step} saatte bir (:${pad(mins[0])})` : `${hourStep.step} saatte bir, ${minuteText}`;
    return hourStep.start ? `${pad(hourStep.start)}:00'dan itibaren ${base}` : base;
  }
  if (!hours) return null;
  const contiguous = hours.length > 1 && hours.at(-1) - hours[0] === hours.length - 1;
  if (contiguous) return `${pad(hours[0])}:00–${pad(hours.at(-1))}:59 arası ${minuteText}`;
  return `${joinTr(hours.map((hh) => `${pad(hh)}:00`))} saatlerinde ${minuteText}`;
}

function describeDays(dom, month, dow) {
  const months = month === '*' || month === '?' ? null : expand(month, 1, 12, MONTH_NAMES, 1);
  if (!months && !isAny(month)) return null;
  const monthText = months ? joinTr(months.map((m) => MONTHS[m - 1])) : '';
  const allDom = isAny(dom);
  const allDow = isAny(dow);
  let text;

  if (allDom && allDow) {
    text = months ? `${monthText} ayında her gün` : 'Her gün';
  } else if (!allDow) {
    let m;
    if ((m = /^([1-7]|[A-Z]{3})L$/i.exec(dow))) {
      const d = expand(m[1], 1, 7, DAY_NAMES, 1);
      if (!d) return null;
      text = `${months ? `${monthText} ayının` : 'Her ayın'} son ${DAYS[d[0] - 1]} günü`;
    } else if ((m = /^([1-7]|[A-Z]{3})#([1-5])$/i.exec(dow))) {
      const d = expand(m[1], 1, 7, DAY_NAMES, 1);
      if (!d) return null;
      text = `${months ? `${monthText} ayının` : 'Her ayın'} ${m[2]}. ${DAYS[d[0] - 1]} günü`;
    } else {
      const days = expand(dow, 1, 7, DAY_NAMES, 1);
      if (!days) return null;
      const key = days.join(',');
      if (key === '1,2,3,4,5,6,7') text = 'Her gün';
      else if (key === '2,3,4,5,6') text = 'Hafta içi';
      else if (key === '1,7') text = 'Hafta sonu';
      else text = `Her ${joinTr(days.map((d) => DAYS[d - 1]))}`;
      if (months) text = `${monthText} ayında ${text.charAt(0).toLocaleLowerCase('tr') + text.slice(1)}`;
    }
  } else {
    let m;
    const prefix = months ? `${monthText} ayının` : 'Her ayın';
    if (dom === 'L') text = `${prefix} son günü`;
    else if (dom === 'LW') text = `${prefix} son iş günü`;
    else if ((m = /^(\d{1,2})W$/.exec(dom)) && Number(m[1]) >= 1 && Number(m[1]) <= 31) text = `${prefix} ${m[1]}. gününe en yakın iş günü`;
    else {
      const days = expand(dom, 1, 31);
      if (!days) return null;
      if (months && months.length === 1 && days.length === 1) text = `Her yıl ${days[0]} ${MONTHS[months[0] - 1]}`;
      else text = `${prefix} ${joinTr(days.map(possessive))}`;
    }
  }
  return text;
}

/**
 * Human-readable Turkish description of a Salesforce cron expression, e.g.
 * "0 0 2 * * ?" → "Her gün 02:00", "0 0 * ? * MON-FRI" → "Hafta içi her saat başı".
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
  let out = days === 'Her gün' && (hour === '*' || stepOf(hour))
    ? time.charAt(0).toLocaleUpperCase('tr') + time.slice(1)
    : `${days} ${time}`;
  if (year && year !== '*') {
    if (!/^\d{4}(?:[-,]\d{4})*$/.test(year)) return null;
    out += ` (yalnızca ${year.replace(/,/g, ', ')})`;
  }
  return out;
}
