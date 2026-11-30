// Field history of one record (read-only). Pure helpers: which history object belongs to an
// sObject, how it points to its parent, the query, and row normalisation / grouping.
import { escapeSoql } from './sfApi.js';
import { t, tk, locale } from '../i18n/index.js';

export const HISTORY_LIMIT = 500;

// Special values Salesforce writes into History.Field instead of a field name.
export const SPECIAL_FIELDS = {
  created: tk('Kayıt oluşturuldu'),
  locked: tk('Kayıt kilitlendi'),
  unlocked: tk('Kaydın kilidi açıldı'),
  feedEvent: tk('Feed olayı'),
  ownerAccepted: tk('Sahip (kabul edildi)'),
  ownerAssignment: tk('Sahip (atandı)'),
  customPersonMerged: tk('Kişi birleştirildi'),
  individualMerged: tk('Birey birleştirildi'),
  contactMerged: tk('Kişi birleştirildi'),
  accountMerged: tk('Hesap birleştirildi'),
  leadMerged: tk('Lead birleştirildi'),
  leadConverted: tk('Lead dönüştürüldü'),
  personAccountUnconverted: tk('Kişi hesabı dönüştürmesi geri alındı'),
};

/**
 * History object for an sObject, from describeGlobal. Uses associateEntityType/ParentEntity
 * when the API provides it (Opportunity → OpportunityFieldHistory, not OpportunityHistory),
 * otherwise the naming conventions.
 */
export function resolveHistoryObject(sobject, globalSobjects) {
  const list = globalSobjects ?? [];
  const assoc = list.find((o) => o.associateEntityType === 'History' && o.associateParentEntity === sobject);
  if (assoc) return assoc.name;
  if (list.some((o) => 'associateEntityType' in o)) return null; // API knows associations: none for this object
  const names = new Set(list.map((o) => o.name));
  const candidates = /__c$/.test(sobject)
    ? [sobject.replace(/__c$/, '__History')]
    : [`${sobject}FieldHistory`, `${sobject}History`];
  return candidates.find((n) => names.has(n)) ?? null;
}

/** The field on the history object that references the record (AccountId, ParentId, …). */
export function historyParentField(historyDescribe, sobject) {
  const fields = historyDescribe?.fields ?? [];
  const ref = fields.find((f) => f.type === 'reference' && f.name !== 'CreatedById' && (f.referenceTo ?? []).includes(sobject));
  if (ref) return ref.name;
  return fields.some((f) => f.name === 'ParentId') ? 'ParentId' : null;
}

/** A history object is only usable if it has the Field / OldValue / NewValue columns. */
export const isFieldHistoryDescribe = (d) => ['Field', 'OldValue', 'NewValue'].every((n) => d?.fields?.some((f) => f.name === n));

export function historyQuery({ historyObject, parentField, recordId, withDataType = true, limit = HISTORY_LIMIT }) {
  return `SELECT Id, Field, ${withDataType ? 'DataType, ' : ''}OldValue, NewValue, CreatedDate, CreatedById, CreatedBy.Name
    FROM ${historyObject} WHERE ${parentField} = '${escapeSoql(recordId)}' ORDER BY CreatedDate DESC, Id DESC LIMIT ${Number(limit)}`;
}

/** Fields with history tracking switched on (FieldDefinition; works through the data API). */
export const trackedFieldsQuery = (sobject) =>
  `SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = '${escapeSoql(sobject)}' AND IsFieldHistoryTracked = true`;

/** Field name → label, from the record's describe plus the history object's Field picklist. */
export function fieldLabelMap(describe, historyDescribe) {
  const map = new Map();
  const pick = historyDescribe?.fields?.find((f) => f.name === 'Field')?.picklistValues ?? [];
  for (const p of pick) if (p.label) map.set(p.value, p.label);
  for (const f of describe?.fields ?? []) {
    map.set(f.name, f.label);
    // History stores lookups by relationship-less names: Owner for OwnerId, Account for AccountId.
    if (f.type === 'reference' && f.relationshipName && !map.has(f.relationshipName)) map.set(f.relationshipName, f.label.replace(/ ID$/, ''));
  }
  for (const [k, v] of Object.entries(SPECIAL_FIELDS)) map.set(k, t(v));
  return map;
}

const looksLikeId = (v) => typeof v === 'string' && /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(v) && /\d/.test(v);

/**
 * History rows → entries. A lookup change is written twice in the same transaction
 * (once with Ids, DataType EntityId, once with names); the pair becomes one entry
 * with names and the Ids kept as oldId / newId.
 */
export function normalizeHistory(rows, labels = new Map()) {
  const entries = rows.map((r) => ({
    id: r.Id, date: r.CreatedDate, userId: r.CreatedById ?? '', userName: r.CreatedBy?.Name ?? '',
    field: r.Field, label: labels.get(r.Field) ?? r.Field, dataType: r.DataType ?? '',
    oldValue: r.OldValue ?? null, newValue: r.NewValue ?? null, special: r.Field in SPECIAL_FIELDS,
  }));
  const isIdRow = (e) => e.dataType === 'EntityId'
    || (!e.dataType && Boolean(e.oldValue || e.newValue) && [e.oldValue, e.newValue].every((v) => v === null || looksLikeId(v)));
  const out = [];
  const used = new Set();
  entries.forEach((e, i) => {
    if (used.has(i)) return;
    const j = entries.findIndex((o, k) => k !== i && !used.has(k) && o.field === e.field && o.date === e.date && o.userId === e.userId && isIdRow(o) !== isIdRow(e));
    if (j < 0) return out.push(e);
    used.add(j);
    const [idRow, nameRow] = isIdRow(e) ? [e, entries[j]] : [entries[j], e];
    out.push({ ...nameRow, oldId: idRow.oldValue, newId: idRow.newValue });
  });
  return out;
}

/** Consecutive entries of the same moment and user form one transaction. */
export function groupTransactions(entries) {
  const groups = [];
  for (const e of entries) {
    const last = groups[groups.length - 1];
    if (last && last.date === e.date && last.userId === e.userId) last.entries.push(e);
    else groups.push({ date: e.date, userId: e.userId, userName: e.userName, entries: [e] });
  }
  return groups;
}

const pad = (n) => String(n).padStart(2, '0');

/** Display text for a history value; dates and numbers in Turkish format. */
export function formatHistoryValue(v, dataType = '') {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean' || dataType === 'Boolean') return v === true || v === 'true' ? t('Evet') : t('Hayır');
  if (typeof v === 'number') return v.toLocaleString(locale(), { maximumFractionDigits: 6 });
  const s = String(v);
  const d = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (d) return `${d[3]}.${d[2]}.${d[1]}`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) return `${pad(dt.getDate())}.${pad(dt.getMonth() + 1)}.${dt.getFullYear()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  }
  return s;
}
