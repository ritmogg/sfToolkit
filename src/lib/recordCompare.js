// Record comparison: id/URL parsing, field union, per-type value normalisation, diff classification, CSV.
// Pure functions (no DOM, no chrome.*), unit tested in Node.

import { toApiHost } from './sfApi.js';
import { t, tk, locale } from '../i18n/index.js';

export const MAX_SLOTS = 4;
export const SLOT_KEYS = ['a', 'b', 'c', 'd'];

const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const ID_ANY_RE = /(?:^|[^a-zA-Z0-9])([a-zA-Z0-9]{3}[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?)(?![a-zA-Z0-9])/;

/** Ids need a digit somewhere; avoids treating plain 15/18-letter words as ids. */
const isId = (s) => ID_RE.test(s) && /\d/.test(s);

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';

/** 15-char (case-sensitive) id → 18-char form. 18-char ids are returned unchanged. */
export function to18(id) {
  if (typeof id !== 'string' || !isId(id)) return id;
  if (id.length === 18) return id;
  let suffix = '';
  for (let i = 0; i < 3; i++) {
    let flags = 0;
    for (let j = 0; j < 5; j++) {
      const c = id[i * 5 + j];
      if (c >= 'A' && c <= 'Z') flags |= 1 << j;
    }
    suffix += ID_CHARS[flags];
  }
  return id + suffix;
}

/** 15 vs 18-char forms of the same record are equal; 18-char suffix is case-insensitive. */
export function sameId(a, b) {
  if (!a || !b) return false;
  const x = to18(a);
  const y = to18(b);
  return x.slice(0, 15) === y.slice(0, 15) && x.slice(15).toUpperCase() === y.slice(15).toUpperCase();
}

/**
 * A record reference typed or pasted by the user: a bare id or any Salesforce URL
 * (Lightning /lightning/r/Obj/ID/view, Classic /ID, ?id=ID, Setup pages with an id inside).
 * @returns {{id: string, sobject?: string, host?: string} | null}
 */
export function parseRecordRef(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (isId(s)) return { id: s };
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    url = null;
  }
  if (url && url.hostname.includes('.')) {
    const host = toApiHost(url.hostname.toLowerCase());
    const path = decodeURIComponent(url.pathname);
    const lightning = path.match(/\/lightning\/r\/(?:(\w+)\/)?([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/);
    if (lightning && isId(lightning[2])) return { id: lightning[2], sobject: lightning[1], host };
    const classic = path.match(/^\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/);
    if (classic && isId(classic[1])) return { id: classic[1], host };
    for (const key of ['id', 'recordId', 'Id']) {
      const v = url.searchParams.get(key);
      if (v && isId(v)) return { id: v, host };
    }
    const any = decodeURIComponent(url.pathname + url.search + url.hash).match(ID_ANY_RE);
    if (any && isId(any[1])) return { id: any[1], host };
    return null;
  }
  const any = s.match(ID_ANY_RE);
  return any && isId(any[1]) ? { id: any[1] } : null;
}

/** "host|id" hash parameter ↔ slot. */
export function parseSlotParam(v) {
  if (!v) return null;
  const i = v.lastIndexOf('|');
  const host = i >= 0 ? v.slice(0, i).trim() : '';
  const id = (i >= 0 ? v.slice(i + 1) : v).trim();
  return { host, id };
}

export function slotParam(host, id) {
  return id ? `${host ?? ''}|${id}` : '';
}

export const SYSTEM_FIELDS = new Set([
  'Id', 'IsDeleted', 'CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById', 'SystemModstamp',
  'LastActivityDate', 'LastViewedDate', 'LastReferencedDate', 'MasterRecordId',
]);

const NUMBER_TYPES = new Set(['double', 'currency', 'percent', 'int', 'long']);
const LONG_TYPES = new Set(['textarea']);
export const LONG_TEXT_MIN = 120;

export function isEmpty(v) {
  return v === null || v === undefined || v === '';
}

function stableJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => !isEmpty(v[k])).map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
}

/**
 * Canonical comparison key for a value of a given field type. null means "empty".
 * opts.ignoreIds: references compare by resolved name when known, otherwise only filled vs empty.
 */
export function normalizeValue(v, field = {}, { ignoreIds = false, refName } = {}) {
  if (isEmpty(v)) return null;
  const type = field.type ?? '';
  if (type === 'boolean') return v === true || v === 'true' ? 'true' : 'false';
  if (NUMBER_TYPES.has(type)) {
    const n = Number(v);
    return Number.isFinite(n) ? String(n) : String(v);
  }
  if (type === 'date') return String(v).slice(0, 10);
  if (type === 'datetime') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : String(v);
  }
  if (type === 'time') return String(v).replace(/Z$/, '').replace(/\.000$/, '');
  if (type === 'id' || type === 'reference') {
    if (ignoreIds) return refName ? `name:${refName}` : 'id:*';
    return typeof v === 'string' && isId(v) ? to18(v).slice(0, 15) : String(v);
  }
  // Same record in another org: ids inside links (PhotoUrl, /lightning/r/…) differ by nature.
  if (ignoreIds && type === 'url' && typeof v === 'string') return v.replace(/(?<![a-zA-Z0-9])[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?(?![a-zA-Z0-9])/g, (m) => (isId(m) ? '<id>' : m));
  if (type === 'multipicklist') return String(v).split(';').map((s) => s.trim()).filter(Boolean).sort().join(';');
  if (typeof v === 'object') return stableJson(v);
  if (typeof v === 'string') return v.replace(/\r\n?/g, '\n');
  return String(v);
}

/** Human-readable value (CSV and search); references show "Name (Id)" when the name is known. */
export function displayValue(v, field = {}, refName) {
  if (isEmpty(v)) return '';
  if (field.type === 'boolean') return v ? t('Evet') : t('Hayır');
  if ((field.type === 'reference' || field.type === 'id') && refName) return `${refName} (${v})`;
  if (field.type === 'address' && typeof v === 'object') {
    return [v.street, [v.postalCode, v.city].filter(Boolean).join(' '), v.state, v.country].filter(Boolean).join(', ');
  }
  if (typeof v === 'object') return stableJson(v);
  return String(v);
}

export function typeLabel(f) {
  if (!f) return '';
  if (f.type === 'reference') return `→ ${(f.referenceTo ?? []).join(', ')}`;
  if (f.calculated) return t('{type} · formül', { type: f.type });
  if (['string', 'textarea'].includes(f.type) && f.length) return `${f.type}(${f.length})`;
  return f.type;
}

export function isLongText(field, values) {
  if (LONG_TYPES.has(field?.type) || field?.extraTypeInfo === 'richtextarea' || field?.htmlFormatted) return true;
  return values.some((v) => typeof v === 'string' && (v.length > LONG_TEXT_MIN || v.includes('\n')));
}

/**
 * Status of one row across N columns.
 * 'missing' — the field does not exist on some (loaded) column's object;
 * 'empty' — empty everywhere; 'same' / 'different' by normalised value.
 */
export function classify(keys, present) {
  if (present.some((p) => !p)) return 'missing';
  if (keys.every((k) => k === null)) return 'empty';
  return keys.every((k) => k === keys[0]) ? 'same' : 'different';
}

/**
 * Standard objects whose name field is not "Name"; a Rel.Name lookup on them fails the whole query.
 * Polymorphic lookups and custom objects always have Name.
 */
const NO_NAME = new Set(['Case', 'Contract', 'Order', 'Solution', 'Idea', 'WorkOrder', 'WorkOrderLineItem', 'ServiceAppointment',
  'Entitlement', 'Quote', 'QuoteLineItem', 'OrderItem', 'OpportunityLineItem', 'CaseComment', 'Task', 'Event', 'Note',
  'Attachment', 'ContentVersion', 'ContentDocument', 'AssetRelationship', 'Invoice', 'ContractLineItem', 'Shipment']);
export const MAX_NAME_LOOKUPS = 40;

/** Reference fields whose target name can be read in one SOQL as Rel.Name. */
export function nameLookupFields(describe) {
  return (describe?.fields ?? []).filter((f) => f.type === 'reference' && f.relationshipName
    && (f.referenceTo?.length > 1 || (f.referenceTo ?? []).every((t) => t.endsWith('__c') || !NO_NAME.has(t))))
    .slice(0, MAX_NAME_LOOKUPS);
}

/** SOQL returning the names of a record's lookups, or null when there are none. */
export function nameLookupQuery(sobject, id, describe) {
  const fields = nameLookupFields(describe);
  if (!fields.length) return null;
  return `SELECT Id, ${fields.map((f) => `${f.relationshipName}.Name`).join(', ')} FROM ${sobject} WHERE Id = '${String(id).replace(/[^a-zA-Z0-9]/g, '')}'`;
}

/** Query result → { FieldApiName: 'Referenced name' }. */
export function refNamesFrom(row, describe) {
  const out = {};
  if (!row) return out;
  for (const f of nameLookupFields(describe)) {
    const rel = row[f.relationshipName];
    if (rel && typeof rel === 'object' && !isEmpty(rel.Name)) out[f.name] = String(rel.Name);
  }
  return out;
}

/**
 * Union of fields across loaded columns.
 * @param {{describe: object, record: object, refNames?: object}[]} cols — null entries are skipped (not loaded)
 * @returns rows: {name, label, field, type, custom, system, long, present[], values[], names[], keys[], status}
 */
export function buildRows(cols, { ignoreIds = false } = {}) {
  const loaded = cols.map((c) => (c && c.describe && c.record ? c : null));
  const byKey = new Map();
  loaded.forEach((c, i) => {
    if (!c) return;
    for (const f of c.describe.fields ?? []) {
      const k = f.name.toLowerCase();
      if (!byKey.has(k)) byKey.set(k, { name: f.name, fields: new Array(cols.length).fill(null), order: byKey.size });
      byKey.get(k).fields[i] = f;
    }
  });
  const rows = [];
  for (const entry of byKey.values()) {
    const field = entry.fields.find(Boolean);
    const present = loaded.map((c, i) => !c || !!entry.fields[i]);
    const values = loaded.map((c, i) => (c && entry.fields[i] ? c.record[entry.fields[i].name] ?? null : null));
    const names = loaded.map((c, i) => (c && entry.fields[i] ? c.refNames?.[entry.fields[i].name] ?? null : null));
    const keys = loaded.map((c, i) => (c && entry.fields[i] ? normalizeValue(values[i], entry.fields[i], { ignoreIds, refName: names[i] }) : null));
    const usedKeys = keys.filter((k, i) => loaded[i]);
    const usedPresent = present.filter((p, i) => loaded[i]);
    rows.push({
      name: entry.name,
      label: field.label ?? entry.name,
      field,
      type: typeLabel(field),
      custom: !!field.custom,
      system: SYSTEM_FIELDS.has(field.name),
      long: isLongText(field, values),
      present,
      values,
      names,
      keys,
      status: classify(usedKeys, usedPresent),
      order: entry.order,
    });
  }
  return rows;
}

export function countRows(rows) {
  const c = { same: 0, different: 0, empty: 0, missing: 0 };
  for (const r of rows) c[r.status]++;
  return c;
}

/**
 * Filters for the table. q must already be folded by the caller (panelData.fold).
 * @param {{onlyDiff?: boolean, hideEmpty?: boolean, onlyCustom?: boolean, q?: string, fold?: Function}} f
 */
export function filterRows(rows, { onlyDiff = false, hideEmpty = false, onlyCustom = false, q = '', fold = (s) => String(s).toLowerCase() } = {}) {
  return rows.filter((r) => {
    if (onlyDiff && !['different', 'missing'].includes(r.status)) return false;
    if (hideEmpty && r.status === 'empty') return false;
    if (onlyCustom && !r.custom) return false;
    if (!q) return true;
    const hay = [r.label, r.name, ...r.values.map((v, i) => displayValue(v, r.field, r.names[i]))].join(' ');
    return fold(hay).includes(q);
  });
}

export const STATUS_LABEL = { same: tk('Aynı'), different: tk('Farklı'), empty: tk('Boş'), missing: tk('Alan yok') };

function csvCell(s) {
  const str = String(s ?? '');
  return /[",\n\r;]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/** CSV of the comparison: one row per field, one column per record. */
export function toCsv(rows, headers) {
  const head = [t('Etiket'), t('API adı'), t('Tip'), t('Durum'), ...headers];
  const lines = [head, ...rows.map((r) => [
    r.label, r.name, r.type, STATUS_LABEL[r.status] ? t(STATUS_LABEL[r.status]) : r.status,
    ...headers.map((_, i) => (r.present[i] ? displayValue(r.values[i], r.field, r.names[i]) : t('(alan yok)'))),
  ])];
  return lines.map((l) => l.map(csvCell).join(',')).join('\r\n');
}

/** Fields that can identify "the same" record in another org: external ids, then unique, then the name field. */
export function matchFields(describe) {
  const fields = (describe?.fields ?? []).filter((f) => f.filterable !== false);
  const score = (f) => (f.externalId ? 0 : f.unique ? 1 : f.nameField ? 2 : 3);
  return fields
    .filter((f) => f.externalId || f.unique || f.nameField || (['string', 'email', 'phone', 'url', 'picklist'].includes(f.type) && f.name !== 'Id'))
    .sort((a, b) => score(a) - score(b) || a.label.localeCompare(b.label, locale()));
}

function soqlLiteral(v, field) {
  if (field.type === 'boolean') return v ? 'true' : 'false';
  if (NUMBER_TYPES.has(field.type) && Number.isFinite(Number(v))) return String(Number(v));
  if (field.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (field.type === 'datetime' && Number.isFinite(Date.parse(v))) return new Date(Date.parse(v)).toISOString().replace('.000Z', 'Z');
  return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** SOQL that finds a record's counterpart in another org by one field's value. */
export function counterpartQuery(sobject, field, value, nameField = 'Name', limit = 10) {
  const select = ['Id', nameField, field.name].filter((x, i, a) => x && a.indexOf(x) === i);
  return `SELECT ${select.join(', ')}, LastModifiedDate FROM ${sobject} WHERE ${field.name} = ${soqlLiteral(value, field)} ORDER BY LastModifiedDate DESC LIMIT ${limit}`;
}
