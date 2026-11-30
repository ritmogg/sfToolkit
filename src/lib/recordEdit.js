// Pure logic for editing one record's field values from the in-page panel (İstisna 10).
// No chrome.* here: the panel uses it to build inputs and the diff, the background uses
// it to re-check the request before the single PATCH. Only changed fields are sent.

import { t, locale } from '../i18n/index.js';

/** Field types the panel can edit, and the input each one gets. */
export const EDIT_TYPES = {
  string: 'text', email: 'text', phone: 'text', url: 'text', textarea: 'textarea',
  picklist: 'select', multipicklist: 'multi', boolean: 'checkbox', reference: 'text',
  int: 'number', double: 'number', currency: 'number', percent: 'number',
  date: 'date', datetime: 'datetime-local',
};

const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
export const SOBJECT_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
export const isRecordId = (id) => ID_RE.test(String(id ?? ''));

/** Why a field can't be edited here ('' = editable). */
export function notEditableReason(field) {
  if (!field?.updateable) return t('Bu alan güncellenemez (salt-okunur, sistem alanı ya da yetkiniz yok).');
  if (field.calculated || field.autoNumber) return t('Formül / otomatik numara alanı.');
  if (field.type === 'encryptedstring') return t('Şifreli alan maskeli okunur; buradan düzenlenmez.');
  if (!EDIT_TYPES[field.type]) return t('{type} türü panelden düzenlenmez.', { type: field.type });
  return '';
}
export const isEditable = (field) => notEditableReason(field) === '';
export const isPicklist = (field) => field?.type === 'picklist' || field?.type === 'multipicklist';

const pad = (n) => String(n).padStart(2, '0');

/** Initial text (or boolean for checkboxes) of the input for a record value. */
export function toInput(field, raw) {
  if (field.type === 'boolean') return raw === true;
  if (raw === null || raw === undefined) return '';
  if (field.type === 'datetime') {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return String(raw);
}

/** Number typed the Turkish way ("1.234,5") or the API way ("1234.5"). */
export function parseNumber(text) {
  let s = String(text).trim().replace(/\s/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
  return Number(s);
}

const activeValues = (field) => (field.picklistValues ?? []).filter((v) => v.active !== false).map((v) => v.value);

/** Record type used for picklist values when the record has none (the "Master" record type). */
export const MASTER_RECORD_TYPE = '012000000000000AAA';

/**
 * Values a picklist offers for this record, like Lightning: from the UI API answer for the
 * record's record type when there is one (else the describe), and for a dependent picklist only
 * those valid for the controlling field's current value.
 * @param field describe field
 * @param ui    UI API picklistFieldValues[field.name] (or null)
 * @param controllerValue current (possibly edited) value of field.controllerName
 * @returns {{ options: {value,label}[], waitingFor: string|null }} waitingFor = controller has no value
 */
export function picklistOptions(field, ui, controllerValue) {
  const base = ui?.values
    ? ui.values.map((v) => ({ value: v.value, label: v.label ?? v.value, validFor: v.validFor ?? [] }))
    : (field.picklistValues ?? []).filter((v) => v.active !== false).map((v) => ({ value: v.value, label: v.label ?? v.value, validFor: null }));
  const controllers = ui?.controllerValues ?? {};
  if (!field.dependentPicklist || !field.controllerName || !ui?.values || !Object.keys(controllers).length) {
    return { options: base.map(({ value, label }) => ({ value, label })), waitingFor: null };
  }
  const key = typeof controllerValue === 'boolean' ? String(controllerValue) : (controllerValue ?? '');
  if (key === '' || key === null) return { options: [], waitingFor: field.controllerName };
  const index = controllers[key];
  return {
    options: index === undefined ? [] : base.filter((v) => v.validFor.includes(index)).map(({ value, label }) => ({ value, label })),
    waitingFor: null,
  };
}

const multiSet = (v) => [...new Set(String(v ?? '').split(';').map((s) => s.trim()).filter(Boolean))].sort().join(';');
/** Whether a parsed value equals the record's value (so nothing needs sending). */
export function sameValue(field, value, raw) {
  if ((value ?? null) === null || value === '') return raw === null || raw === undefined || raw === '';
  if (field.type === 'multipicklist') return multiSet(value) === multiSet(raw);
  if (field.type === 'datetime') return raw != null && new Date(value).getTime() === new Date(raw).getTime();
  return value === raw;
}

/** Input → API value. Returns { value } or { error }. */
export function parseInput(field, input) {
  if (field.type === 'boolean') return { value: input === true };
  const text = String(input ?? '').trim();
  if (text === '') {
    if (field.nillable === false && field.defaultedOnCreate !== true) return { error: t('Zorunlu alan, boş bırakılamaz.') };
    return { value: null };
  }
  switch (field.type) {
    case 'int': case 'double': case 'currency': case 'percent': {
      const n = parseNumber(text);
      if (!Number.isFinite(n)) return { error: t('Geçerli bir sayı girin.') };
      if (field.type === 'int' && !Number.isInteger(n)) return { error: t('Tam sayı girin.') };
      if (field.scale != null && field.type !== 'int') {
        const decimals = (String(n).split('.')[1] ?? '').length;
        if (decimals > field.scale) return { error: t('En fazla {n} ondalık basamak.', { n: field.scale }) };
      }
      return { value: n };
    }
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(new Date(`${text}T00:00:00Z`).getTime())) return { error: t('Tarih YYYY-AA-GG olmalı.') };
      return { value: text };
    case 'datetime': {
      const d = new Date(text);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) || Number.isNaN(d.getTime())) return { error: t('Geçerli bir tarih/saat girin.') };
      return { value: d.toISOString() };
    }
    case 'reference':
      if (!isRecordId(text)) return { error: t('15 ya da 18 karakterlik bir kayıt ID\'si girin.') };
      return { value: text };
    case 'picklist':
      if (field.restrictedPicklist && !activeValues(field).includes(text)) return { error: t('Listede olmayan değer.') };
      return { value: text };
    case 'multipicklist': {
      const parts = [...new Set(text.split(';').map((s) => s.trim()).filter(Boolean))];
      const allowed = activeValues(field);
      const bad = field.restrictedPicklist ? parts.filter((p) => !allowed.includes(p)) : [];
      if (bad.length) return { error: t('Listede olmayan değer: {values}', { values: bad.join(', ') }) };
      return { value: parts.join(';') };
    }
    default:
      if (field.length && text.length > field.length) return { error: t('En fazla {max} karakter ({n}).', { max: field.length, n: text.length }) };
      if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return { error: t('Geçerli bir e-posta girin.') };
      return { value: field.type === 'textarea' ? String(input) : text };
  }
}

/**
/** Error when a picklist value isn't offered for this record type / controlling value. */
export function invalidChoice(field, value, allowed) {
  if (!Array.isArray(allowed) || value === null || value === undefined || value === '') return '';
  const picked = field.type === 'multipicklist' ? String(value).split(';') : field.type === 'picklist' ? [value] : [];
  const bad = picked.filter((v) => !allowed.includes(v));
  return bad.length ? t('Bu kayıt tipi / kontrol alanı için geçerli değil: {values}', { values: bad.join(', ') }) : '';
}

/**
 * Changed fields from the panel's inputs: an input counts as changed only if it differs from
 * the text the record's value produced, so unedited datetimes etc. are never re-sent.
 * `allowed`: field name → values offered for this record (record type, dependent picklist).
 * @returns {{ changes: {name,label,from,to,value}[], errors: {name,label,error}[], values: object }}
 */
export function buildChanges(fields, record, edits, allowed = {}) {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const changes = [];
  const errors = [];
  for (const [name, input] of Object.entries(edits ?? {})) {
    const field = byName.get(name);
    if (!field) continue;
    if (input === toInput(field, record?.[name])) continue;
    const reason = notEditableReason(field);
    if (reason) { errors.push({ name, label: field.label, error: reason }); continue; }
    const parsed = parseInput(field, input);
    if (parsed.error) { errors.push({ name, label: field.label, error: parsed.error }); continue; }
    const bad = invalidChoice(field, parsed.value, allowed[name]);
    if (bad) { errors.push({ name, label: field.label, error: bad }); continue; }
    if (sameValue(field, parsed.value, record?.[name])) continue;
    changes.push({ name, label: field.label, from: record?.[name] ?? null, to: parsed.value, value: parsed.value });
  }
  // A changed controlling field can leave a dependent picklist (edited or not) with a value it
  // no longer allows; Salesforce would reject the save, so say which field to fix.
  const changed = new Set(changes.map((c) => c.name));
  const flagged = new Set(errors.map((e) => e.name));
  for (const field of fields) {
    if (!field.controllerName || !changed.has(field.controllerName) || changed.has(field.name) || flagged.has(field.name)) continue;
    const bad = invalidChoice(field, record?.[field.name] ?? null, allowed[field.name]);
    const ctrl = byName.get(field.controllerName)?.label ?? field.controllerName;
    if (bad) errors.push({ name: field.name, label: field.label, error: t('"{field}" değişti; bu değer artık geçerli değil, yeni bir değer seçin.', { field: ctrl }) });
  }
  changes.sort((a, b) => a.label.localeCompare(b.label, locale()));
  return { changes, errors, values: Object.fromEntries(changes.map((c) => [c.name, c.value])) };
}

/**
 * Background re-check before writing: valid names, every field editable per a fresh
 * describe, and the record unchanged since the panel loaded it.
 * @returns {string} error message, '' when the update may proceed
 */
export function checkUpdate({ sobject, id, values, loadedStamp }, describe, current) {
  if (!SOBJECT_RE.test(String(sobject ?? '')) || !isRecordId(id)) return t('Geçersiz nesne ya da kayıt ID\'si.');
  if (describe?.name !== sobject) return t('Nesne bilgisi alınamadı.');
  const names = Object.keys(values ?? {});
  if (!names.length) return t('Değişiklik yok.');
  if (names.length > 200) return t('Tek seferde en fazla 200 alan.');
  const byName = new Map(describe.fields.map((f) => [f.name, f]));
  for (const name of names) {
    const field = byName.get(name);
    if (!field) return t('{name} bu nesnede yok.', { name });
    const reason = notEditableReason(field);
    if (reason) return `${field.label}: ${reason}`;
  }
  const stamp = recordStamp(current);
  if (!loadedStamp || !stamp || stamp !== loadedStamp) {
    return t('Kayıt siz düzenlerken başka biri tarafından (ya da bir otomasyonla) değiştirildi. Yenileyip tekrar deneyin.');
  }
  return '';
}

/** Version marker of a record: SystemModstamp, else LastModifiedDate. */
export const recordStamp = (record) => record?.SystemModstamp ?? record?.LastModifiedDate ?? null;

/** sObject Collections body for the single update (all or nothing). */
export const updateBody = (sobject, id, values) => ({
  allOrNone: true,
  records: [{ attributes: { type: sobject }, Id: id, ...values }],
});

/** Error text from a sObject Collections response ('' on success). */
export function resultError(res) {
  const r = Array.isArray(res) ? res[0] : null;
  if (!r) return t('Salesforce yanıtı anlaşılamadı.');
  if (r.success) return '';
  return (r.errors ?? []).map((e) => `${e.fields?.length ? `${e.fields.join(', ')}: ` : ''}${e.message} (${e.statusCode})`).join('\n') || t('Kaydedilemedi.');
}
