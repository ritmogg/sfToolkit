// Data import (İstisna 4): CSV/pasted rows -> insert / update / upsert / delete.
// Parsing, field mapping and value conversion are pure; runRest/runBulk write through
// toolingWrite.dataWrite (sObject Collections or Bulk API 2.0).
import { dataWrite } from './toolingWrite.js';
import { API_VERSION } from './sfApi.js';
import { t, tk } from '../i18n/index.js';

export const OPERATIONS = {
  insert: { label: tk('Ekle'), verb: tk('eklenecek'), describeFlag: 'createable' },
  update: { label: tk('Güncelle'), verb: tk('güncellenecek'), describeFlag: 'updateable' },
  upsert: { label: 'Upsert', verb: tk('eklenecek/güncellenecek'), describeFlag: 'updateable' },
  delete: { label: tk('Sil'), verb: tk('silinecek'), describeFlag: 'deletable' },
};

export const REST_CHUNK = 200;
export const BULK_THRESHOLD = 2000;
const BULK_NULL = '#N/A';

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ı/g, 'i').replace(/[\s_-]+/g, ''); // i18n-ignore

// --- Parsing ------------------------------------------------------------------

/** Tab (Excel paste) wins; otherwise whichever of ; and , appears more outside quotes. */
export function detectSeparator(text) {
  const line = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  if (line.includes('\t')) return '\t';
  const count = (c) => line.split(c).length - 1;
  return count(';') > count(',') ? ';' : ',';
}

/** RFC 4180 parsing (quoted fields may hold separators, quotes and newlines). */
export function parseDelimited(text, sep = detectSeparator(text)) {
  const src = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') field += '"', i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === sep) row.push(field), field = '';
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field), rows.push(row), row = [], field = '';
    } else field += c;
  }
  if (field !== '' || row.length) row.push(field), rows.push(row);
  const nonEmpty = rows.filter((r) => r.some((v) => v.trim() !== ''));
  const [header = [], ...data] = nonEmpty;
  const columns = header.map((c) => c.trim());
  return { sep, columns, rows: data.map((r) => columns.map((_, i) => r[i] ?? '')) };
}

// --- Fields & mapping -----------------------------------------------------------

/** Objects the operation can run on, from describeGlobal. */
export function objectsFor(sobjects, op) {
  return sobjects.filter((o) => (op === 'upsert' ? o.createable && o.updateable : o[OPERATIONS[op].describeFlag]));
}

/** Fields a column can be mapped to for this operation (from describe().fields). */
export function eligibleFields(fields, op) {
  if (op === 'delete') return fields.filter((f) => f.name === 'Id');
  return fields.filter((f) => f.name === 'Id'
    ? op === 'update'
    : op === 'insert' ? f.createable : op === 'update' ? f.updateable : f.createable || f.updateable || f.externalId);
}

/** External id candidates for upsert. */
export const externalIdFields = (fields) => fields.filter((f) => f.externalId && f.name !== 'Id');

/** Column header -> field name, matching API name first, then label. Each field used once. */
export function autoMapping(columns, fields) {
  const byName = new Map(fields.map((f) => [fold(f.name), f.name]));
  const byLabel = new Map(fields.map((f) => [fold(f.label), f.name]));
  const used = new Set();
  return columns.map((col) => {
    const k = fold(col);
    const name = byName.get(k) ?? byName.get(`${k}__c`) ?? byLabel.get(k) ?? '';
    if (!name || used.has(name)) return '';
    used.add(name);
    return name;
  });
}

// --- Value conversion -----------------------------------------------------------

const TRUE = new Set(['true', '1', 'yes', 'y', 'evet', 'e', 'doğru', 'dogru', 'x']); // i18n-ignore (input values)
const FALSE = new Set(['false', '0', 'no', 'n', 'hayır', 'hayir', 'h', 'yanlış', 'yanlis']); // i18n-ignore (input values)
const pad = (n) => String(n).padStart(2, '0');

function toNumber(s) {
  let t = s.replace(/\s/g, '');
  const lastDot = t.lastIndexOf('.');
  const lastComma = t.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // The later one is the decimal separator: 1.234,56 or 1,234.56
    t = lastComma > lastDot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  } else if (lastComma >= 0) {
    t = (t.match(/,/g).length > 1 ? t.replace(/,/g, '') : t.replace(',', '.'));
  } else if (/^[-+]?\d{1,3}(\.\d{3}){2,}$/.test(t)) {
    t = t.replace(/\./g, ''); // 1.234.567
  }
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : NaN;
}

function toDate(s) {
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T ])/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:$|\s)/);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return null;
}

function validDate(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso);
}

/** Turkish day-first dates/times are read in the browser's time zone; ISO strings pass through. */
function toDateTime(s) {
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
    ?? s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return null;
  const [y, mo, d] = m[1].length === 4 ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
  return date.getDate() === Number(d) ? date.toISOString() : null;
}

/**
 * Raw cell -> API value for a describe field. Blank cells return {blank: true}.
 * @returns {{value?: any, blank?: true, error?: string}}
 */
export function convertValue(raw, field) {
  const s = String(raw ?? '').trim();
  if (s === '') return { blank: true };
  switch (field.type) {
    case 'boolean': {
      const k = s.toLocaleLowerCase('tr');
      if (TRUE.has(k)) return { value: true };
      if (FALSE.has(k)) return { value: false };
      return { error: t('"{s}" doğru/yanlış değil', { s }) };
    }
    case 'int': case 'double': case 'currency': case 'percent': {
      // Integers never have decimals, so 1.234 is the Turkish thousands separator there.
      const n = field.type === 'int' && /^[-+]?\d{1,3}(\.\d{3})+$/.test(s.replace(/\s/g, '')) ? Number(s.replace(/[\s.]/g, '')) : toNumber(s);
      if (Number.isNaN(n)) return { error: t('"{s}" sayı değil', { s }) };
      if (field.type === 'int' && !Number.isInteger(n)) return { error: t('"{s}" tam sayı değil', { s }) };
      return { value: n };
    }
    case 'date': {
      const d = toDate(s);
      return d && validDate(d) ? { value: d } : { error: t('"{s}" tarih değil (YYYY-AA-GG veya GG.AA.YYYY)', { s }) };
    }
    case 'datetime': {
      const d = toDateTime(s);
      return d ? { value: d } : { error: t('"{s}" tarih/saat değil', { s }) };
    }
    case 'time': {
      const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      return m && Number(m[1]) < 24 ? { value: `${pad(m[1])}:${m[2]}:${pad(m[3] ?? 0)}.000Z` } : { error: t('"{s}" saat değil (SS:DD)', { s }) };
    }
    case 'multipicklist':
      return { value: s.split(/\s*[;,]\s*/).filter(Boolean).join(';') };
    case 'id': case 'reference':
      return /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(s) ? { value: s } : { error: t('"{s}" geçerli bir Salesforce ID değil', { s }) };
    default:
      if (field.length && s.length > field.length) return { error: t('{n} karakter; en fazla {max}', { n: s.length, max: field.length }) };
      return { value: s };
  }
}

/**
 * Builds API records from parsed rows.
 * @param {{rows: string[][], mapping: string[], fields: object[], op: string, extIdField?: string, blankToNull?: boolean}} p
 * @returns {{items: {row: number, record: object}[], errors: {row: number, message: string}[], fieldNames: string[]}}
 */
export function buildRecords({ rows, mapping, fields, op, extIdField, blankToNull = false }) {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const mapped = mapping.map((name, col) => ({ col, field: byName.get(name) })).filter((m) => m.field);
  const fieldNames = mapped.map((m) => m.field.name);
  const keyField = op === 'upsert' ? extIdField : op === 'insert' ? null : 'Id';
  const missing = [];
  if (keyField && !fieldNames.includes(keyField)) missing.push(t('"{field}" alanına eşlenmiş bir sütun gerekli.', { field: keyField }));
  if (!mapped.length) missing.push(t('En az bir sütunu bir alana eşleyin.'));
  if (new Set(fieldNames).size !== fieldNames.length) missing.push(t('Aynı alana birden fazla sütun eşlenmiş.'));
  if (missing.length) return { items: [], errors: missing.map((message) => ({ row: -1, message })), fieldNames };

  const items = [];
  const errors = [];
  rows.forEach((cells, row) => {
    const record = {};
    const problems = [];
    for (const { col, field } of mapped) {
      if (op === 'delete' && field.name !== 'Id') continue;
      const r = convertValue(cells[col], field);
      if (r.error) problems.push(`${field.name}: ${r.error}`);
      else if (r.blank) {
        if (field.name === keyField) problems.push(t('{field} boş', { field: field.name }));
        else if (blankToNull && op !== 'insert') record[field.name] = null;
      } else record[field.name] = r.value;
    }
    if (problems.length) errors.push({ row, message: problems.join('; ') });
    else items.push({ row, record });
  });
  return { items, errors, fieldNames: op === 'delete' ? ['Id'] : fieldNames };
}

export const chooseApi = (count, pref = 'auto') => (pref === 'auto' ? (count > BULK_THRESHOLD ? 'bulk' : 'rest') : pref);

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// --- Results ---------------------------------------------------------------------

/** Original rows + outcome columns, for download. `results[row] = {status, id?, message?}`. */
export function resultsCsv(columns, rows, results, { onlyFailed = false } = {}) {
  const esc = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [[t('Sonuç'), t('Kayıt Id'), t('Hata'), ...columns].map(esc).join(',')];
  rows.forEach((cells, i) => {
    const r = results[i] ?? { status: 'skipped' };
    if (onlyFailed && r.status === 'ok') return;
    const label = { ok: t('Başarılı'), error: t('Hatalı'), skipped: t('İşlenmedi') }[r.status];
    lines.push([label, r.id ?? '', r.message ?? '', ...cells].map((v) => esc(String(v ?? ''))).join(','));
  });
  return lines.join('\r\n');
}

export function summarize(results, total) {
  const s = { ok: 0, error: 0, skipped: 0, created: 0 };
  for (let i = 0; i < total; i++) {
    const r = results[i];
    s[r?.status ?? 'skipped']++;
    if (r?.created) s.created++;
  }
  return s;
}

// --- REST (sObject Collections, 200 per call) -------------------------------------

const errText = (errors) => (errors ?? []).map((e) => `${e.statusCode ? `${e.statusCode}: ` : ''}${e.message}${e.fields?.length ? ` (${e.fields.join(', ')})` : ''}`).join('; ');

/**
 * @param {object} client
 * @param {{op: string, sobject: string, extIdField?: string, items: {row: number, record: object}[]}} plan
 * @param {{onProgress?: (done: number) => void, signal?: {stopped: boolean}}} opts
 * @returns {Promise<Record<number, {status: string, id?: string, message?: string, created?: boolean}>>}
 */
export async function runRest(client, { op, sobject, extIdField, items }, { onProgress, signal } = {}) {
  const results = {};
  let done = 0;
  for (const part of chunk(items, REST_CHUNK)) {
    if (signal?.stopped) break;
    let res;
    try {
      if (op === 'delete') {
        res = await dataWrite(client, 'DELETE', `composite/sobjects?ids=${part.map((i) => i.record.Id).join(',')}&allOrNone=false`);
      } else {
        const records = part.map((i) => ({ attributes: { type: sobject }, ...i.record }));
        const path = op === 'upsert' ? `composite/sobjects/${sobject}/${extIdField}` : 'composite/sobjects';
        res = await dataWrite(client, op === 'insert' ? 'POST' : 'PATCH', path, { allOrNone: false, records });
      }
    } catch (err) {
      // The whole call failed (limit, session…): mark this chunk and stop.
      part.forEach((i) => (results[i.row] = { status: 'error', message: err.message }));
      onProgress?.(done += part.length);
      break;
    }
    part.forEach((i, k) => {
      const r = res?.[k];
      results[i.row] = r?.success
        ? { status: 'ok', id: r.id ?? i.record.Id, created: Boolean(r.created ?? op === 'insert') }
        : { status: 'error', id: r?.id ?? i.record.Id, message: errText(r?.errors) || t('Bilinmeyen hata') };
    });
    onProgress?.(done += part.length);
  }
  return results;
}

// --- Bulk API 2.0 -------------------------------------------------------------------

const csvCell = (v) => {
  const s = v === null ? BULK_NULL : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV body for an ingest job; returns the key each result row is matched back with. */
export function toBulkCsv(items, fieldNames) {
  const lines = [fieldNames.join(',')];
  for (const { record } of items) lines.push(fieldNames.map((f) => csvCell(f in record ? record[f] : '')).join(','));
  return `${lines.join('\n')}\n`;
}

/** Columns used to match Bulk result rows back to input rows. */
export const bulkKeyFields = (op, extIdField, fieldNames) => (op === 'insert' ? fieldNames : [op === 'upsert' ? extIdField : 'Id']);

const keyOf = (values) => values.map((v) => (v === null || v === undefined ? '' : String(v))).join('\u0001');

/**
 * Maps Bulk result CSVs back to input rows.
 * Records whose results cannot be matched stay unset (shown as "İşlenmedi").
 */
export function matchBulkResults(items, keyFields, { successCsv = '', failedCsv = '', unprocessedCsv = '' }, op) {
  const queue = new Map();
  for (const item of items) {
    const k = keyOf(keyFields.map((f) => (item.record[f] === null ? BULK_NULL : item.record[f])));
    if (!queue.has(k)) queue.set(k, []);
    queue.get(k).push(item.row);
  }
  const results = {};
  const take = (cols, cells) => {
    const k = keyOf(keyFields.map((f) => cells[cols.indexOf(f)]));
    return queue.get(k)?.shift();
  };
  const each = (csv, fn) => {
    if (!csv.trim()) return;
    const { columns, rows } = parseDelimited(csv, ',');
    rows.forEach((cells) => fn(columns, cells));
  };
  each(successCsv, (cols, cells) => {
    const row = take(cols, cells);
    if (row !== undefined) results[row] = { status: 'ok', id: cells[cols.indexOf('sf__Id')], created: op === 'insert' || cells[cols.indexOf('sf__Created')] === 'true' };
  });
  each(failedCsv, (cols, cells) => {
    const row = take(cols, cells);
    if (row !== undefined) results[row] = { status: 'error', id: cells[cols.indexOf('sf__Id')] || undefined, message: cells[cols.indexOf('sf__Error')] };
  });
  each(unprocessedCsv, (cols, cells) => {
    const row = take(cols, cells);
    if (row !== undefined) results[row] = { status: 'skipped', message: t('İş durdu; kayıt işlenmedi') };
  });
  return results;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Creates an ingest job, uploads the CSV, polls until done and maps results back.
 * @param {{onStatus?: (job: object) => void, signal?: {stopped: boolean}, pollMs?: number}} opts
 */
export async function runBulk(client, { op, sobject, extIdField, items, fieldNames }, { onStatus, signal, pollMs = 2000 } = {}) {
  const columns = op === 'delete' ? ['Id'] : fieldNames;
  const job = await dataWrite(client, 'POST', 'jobs/ingest', {
    object: sobject, operation: op, contentType: 'CSV', lineEnding: 'LF', columnDelimiter: 'COMMA',
    ...(op === 'upsert' ? { externalIdFieldName: extIdField } : {}),
  });
  onStatus?.(job);
  try {
    await dataWrite(client, 'PUT', `jobs/ingest/${job.id}/batches`, toBulkCsv(items, columns), 'text/csv');
    await dataWrite(client, 'PATCH', `jobs/ingest/${job.id}`, { state: 'UploadComplete' });
  } catch (err) {
    await dataWrite(client, 'PATCH', `jobs/ingest/${job.id}`, { state: 'Aborted' }).catch(() => {});
    throw err;
  }
  const base = `/services/data/${API_VERSION}/jobs/ingest/${job.id}`;
  let info;
  for (;;) {
    info = await client.request(base);
    onStatus?.(info);
    if (['JobComplete', 'Failed', 'Aborted'].includes(info.state)) break;
    if (signal?.stopped) {
      await dataWrite(client, 'PATCH', `jobs/ingest/${job.id}`, { state: 'Aborted' }).catch(() => {});
      signal.stopped = false; // keep polling until Salesforce reports the abort
    }
    await wait(pollMs);
  }
  const [successCsv, failedCsv, unprocessedCsv] = await Promise.all(
    ['successfulResults', 'failedResults', 'unprocessedrecords'].map((r) => client.requestText(`${base}/${r}/`).catch(() => '')),
  );
  const results = matchBulkResults(items, bulkKeyFields(op, extIdField, columns), { successCsv, failedCsv, unprocessedCsv }, op);
  return { job: info, results };
}
