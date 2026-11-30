// Pure picklist analysis helpers (no chrome.*, no DOM): validFor decoding, usage merge, matrices, SOQL builders.

import { escapeSoql } from './sfApi.js';
import { t, tk } from '../i18n/index.js';

export const MASTER_RT = '012000000000000AAA';

const b64 = (s) => (typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary'));

/**
 * Decodes a describe `validFor` bitmap (base64). Bit i (MSB first in each byte) set ⇒ the dependent value is
 * valid for controlling value index i. Returns the sorted controller indexes.
 */
export function decodeValidFor(validFor) {
  if (!validFor) return [];
  const bytes = b64(validFor);
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes.charCodeAt(i);
    for (let bit = 0; bit < 8; bit++) if (byte & (0x80 >> bit)) out.push(i * 8 + bit);
  }
  return out;
}

export const isPicklist = (f) => f.type === 'picklist' || f.type === 'multipicklist';

/** Picklist + multi-select fields of a describe result, with dependency info. */
export function picklistFields(describe) {
  const fields = describe.fields ?? [];
  const controllers = new Map();
  for (const f of fields) {
    if (f.dependentPicklist && f.controllerName) {
      if (!controllers.has(f.controllerName)) controllers.set(f.controllerName, []);
      controllers.get(f.controllerName).push(f.name);
    }
  }
  return fields.filter(isPicklist).map((f) => ({
    name: f.name,
    label: f.label,
    type: f.type,
    multi: f.type === 'multipicklist',
    custom: Boolean(f.custom),
    restricted: Boolean(f.restrictedPicklist),
    dependent: Boolean(f.dependentPicklist),
    controllerName: f.dependentPicklist ? f.controllerName ?? null : null,
    dependents: controllers.get(f.name) ?? [],
    groupable: Boolean(f.groupable),
    filterable: Boolean(f.filterable),
    valueCount: (f.picklistValues ?? []).length,
    activeCount: (f.picklistValues ?? []).filter((v) => v.active).length,
  }));
}

// --- Metadata (Tooling) ------------------------------------------------------------------------

/** Likely StandardValueSet names for a standard picklist field, most specific first. */
const SVS_SPECIAL = {
  'Opportunity.StageName': 'OpportunityStage',
  'Opportunity.ForecastCategoryName': 'OpportunityForecastCategory',
  'Contract.Status': 'ContractStatus',
  'Solution.Status': 'SolutionStatus',
  'Task.Status': 'TaskStatus',
  'Task.Priority': 'TaskPriority',
  'Lead.Industry': 'Industry',
  'Account.Industry': 'Industry',
  'Account.Rating': 'AccountRating',
  'Lead.Rating': 'AccountRating',
  'Contact.Salutation': 'Salutation',
  'Lead.Salutation': 'Salutation',
};
export function standardValueSetCandidates(sobject, field) {
  const list = [SVS_SPECIAL[`${sobject}.${field}`], `${sobject}${field}`, field].filter(Boolean);
  return [...new Set(list)].filter((n) => /^[A-Za-z0-9_]+$/.test(n));
}

export const standardValueSetQuery = (name) =>
  `SELECT Id, MasterLabel, Metadata FROM StandardValueSet WHERE MasterLabel = '${escapeSoql(name)}'`;
export const customFieldMetadataQuery = (id) => `SELECT Id, Metadata FROM CustomField WHERE Id = '${escapeSoql(id)}'`;
export const GLOBAL_VALUE_SETS_QUERY = 'SELECT Id, DeveloperName, MasterLabel, Description, NamespacePrefix, LastModifiedDate FROM GlobalValueSet ORDER BY MasterLabel';
export const GVS_USAGE_QUERY = `SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, RefMetadataComponentId, RefMetadataComponentName
  FROM MetadataComponentDependency WHERE RefMetadataComponentType = 'GlobalValueSet'`;

/**
 * Normalises value metadata from CustomField.Metadata (valueSet), StandardValueSet.Metadata or GlobalValueSet.Metadata
 * to [{value, label, color, active, isDefault}]. `active` is false only when metadata says isActive === false.
 */
export function metadataValues(meta) {
  if (!meta) return [];
  const list = meta.valueSet?.valueSetDefinition?.value ?? meta.standardValue ?? meta.customValue ?? [];
  return list.map((v) => ({
    value: v.valueName ?? v.fullName ?? v.label,
    label: v.label ?? v.valueName,
    color: v.color || null,
    active: v.isActive !== false,
    isDefault: Boolean(v.default),
  }));
}

/** Global value set name used by a custom field (CustomField.Metadata), or null. */
export const valueSetNameOf = (meta) => meta?.valueSet?.valueSetName ?? null;

/** GlobalValueSet usage rows (MetadataComponentDependency) grouped by GVS id (15 chars). */
export function gvsUsage(depRows) {
  const out = new Map();
  for (const r of depRows) {
    const k = String(r.RefMetadataComponentId).slice(0, 15);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push({ id: r.MetadataComponentId, name: r.MetadataComponentName, type: r.MetadataComponentType });
  }
  return out;
}

// --- Usage counts ------------------------------------------------------------------------------

const sobj = (s) => {
  if (!/^[A-Za-z0-9_]+$/.test(s)) throw new Error(t('Geçersiz API adı: {name}', { name: s }));
  return s;
};

export const groupByQuery = (sobject, field) =>
  `SELECT ${sobj(field)} v, COUNT(Id) c FROM ${sobj(sobject)} GROUP BY ${sobj(field)}`;
export const totalCountQuery = (sobject) => `SELECT COUNT() FROM ${sobj(sobject)}`;
export const nullCountQuery = (sobject, field) => `SELECT COUNT() FROM ${sobj(sobject)} WHERE ${sobj(field)} = null`;
export const valueCountQuery = (sobject, field, value, multi) =>
  `SELECT COUNT() FROM ${sobj(sobject)} WHERE ${sobj(field)} ${multi ? 'INCLUDES' : '='} ('${escapeSoql(value)}')`;
/** Records whose value is none of the defined ones (single-select only). */
export const outsideCountQuery = (sobject, field, values) =>
  `SELECT COUNT() FROM ${sobj(sobject)} WHERE ${sobj(field)} != null${values.length ? ` AND ${sobj(field)} NOT IN (${values.map((v) => `'${escapeSoql(v)}'`).join(', ')})` : ''}`;
/** Sample of non-null multi-select values (to find values outside the definition). */
export const multiSampleQuery = (sobject, field, limit = 2000) =>
  `SELECT ${sobj(field)} FROM ${sobj(sobject)} WHERE ${sobj(field)} != null LIMIT ${limit}`;
export const recordTypeCountQuery = (sobject) => `SELECT RecordTypeId r, COUNT(Id) c FROM ${sobj(sobject)} GROUP BY RecordTypeId`;

/** Aggregate rows ({v, c}) → {counts: Map(value → n), nulls}. */
export function countsFromAggregate(rows) {
  const counts = new Map();
  let nulls = 0;
  for (const r of rows) {
    const v = r.v ?? r.expr0 ?? null;
    const c = Number(r.c ?? r.expr1 ?? 0);
    if (v === null || v === '') nulls += c;
    else counts.set(v, (counts.get(v) ?? 0) + c);
  }
  return { counts, nulls };
}

/** Splits sampled multi-select values ("a;b") → Map(value → records containing it). */
export function multiSampleCounts(records, field) {
  const counts = new Map();
  for (const r of records) {
    const raw = r[field];
    if (!raw) continue;
    for (const v of new Set(String(raw).split(';').map((s) => s.trim()).filter(Boolean))) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return counts;
}

/**
 * Merges definition values with usage counts.
 * defined: describe picklistValues ({value, label, active, defaultValue}); meta: metadataValues() (may include inactive values
 * that describe omits, and colors); counts: Map(value → n) or null when not counted yet.
 * Returns rows {value, label, status: 'active'|'inactive'|'missing', isDefault, color, count, defined}.
 * 'missing' = present in data but in no definition (removed value or data loaded around a non-restricted picklist).
 * Matching of data values is case-insensitive like SOQL (GROUP BY merges case variants).
 */
export function mergeUsage(defined, counts, meta = []) {
  const metaBy = new Map(meta.map((m) => [m.value.toLowerCase(), m]));
  const rows = [];
  const seen = new Map();
  const add = (row) => { seen.set(row.value.toLowerCase(), row); rows.push(row); };
  for (const d of defined) {
    const m = metaBy.get(String(d.value).toLowerCase());
    add({
      value: d.value, label: d.label ?? d.value, status: d.active === false ? 'inactive' : 'active',
      isDefault: Boolean(d.defaultValue ?? m?.isDefault), color: m?.color ?? null, count: counts ? 0 : null, defined: true,
    });
  }
  for (const m of meta) {
    if (seen.has(m.value.toLowerCase())) continue;
    add({ value: m.value, label: m.label, status: m.active ? 'active' : 'inactive', isDefault: m.isDefault, color: m.color, count: counts ? 0 : null, defined: true });
  }
  if (counts) {
    for (const [value, n] of counts) {
      const row = seen.get(String(value).toLowerCase());
      if (row) row.count += n;
      else add({ value, label: value, status: 'missing', isDefault: false, color: null, count: n, defined: false });
    }
  }
  return rows;
}

/** Summary numbers for merged rows. */
export function usageSummary(rows) {
  const counted = rows.filter((r) => typeof r.count === 'number');
  return {
    defined: rows.filter((r) => r.defined).length,
    active: rows.filter((r) => r.status === 'active').length,
    inactive: rows.filter((r) => r.status === 'inactive').length,
    missing: rows.filter((r) => r.status === 'missing').length,
    unused: counted.filter((r) => r.defined && r.status === 'active' && r.count === 0).length,
    inactiveUsed: counted.filter((r) => r.status === 'inactive' && r.count > 0).length,
    records: counted.reduce((s, r) => s + r.count, 0),
  };
}

// --- Matrices ------------------------------------------------------------------------------------

/**
 * Dependency matrix from describe fields.
 * controller: describe field (picklist / multipicklist / boolean); dependent: describe field with validFor.
 * Returns {controllers: [{value, label}], rows: [{value, label, allowed: Set(index)}], byController: [{value, label, values: [...]}]}.
 */
export function dependencyMatrix(controller, dependent) {
  const controllers = controller.type === 'boolean'
    ? [{ value: 'false', label: t('İşaretsiz') }, { value: 'true', label: t('İşaretli') }]
    : (controller.picklistValues ?? []).map((v) => ({ value: v.value, label: v.label ?? v.value }));
  const rows = (dependent.picklistValues ?? []).map((v) => ({
    value: v.value, label: v.label ?? v.value, active: v.active !== false,
    allowed: new Set(decodeValidFor(v.validFor).filter((i) => i < controllers.length)),
  }));
  const byController = controllers.map((c, i) => ({ ...c, values: rows.filter((r) => r.allowed.has(i)).map((r) => ({ value: r.value, label: r.label })) }));
  return { controllers, rows, byController };
}

/**
 * Record type × value matrix.
 * values: [{value, label}] (definition order); perRt: [{id, name, values: [api value] | null, defaultValue, error?}].
 * Returns rows [{value, label, cells: [true|false|null], defaults: [bool], anywhere}].
 */
export function recordTypeMatrix(values, perRt) {
  const sets = perRt.map((rt) => (rt.values ? new Set(rt.values) : null));
  const rows = values.map((v) => {
    const cells = sets.map((s) => (s ? s.has(v.value) : null));
    return { value: v.value, label: v.label, cells, defaults: perRt.map((rt) => rt.defaultValue === v.value), anywhere: cells.some(Boolean) };
  });
  return rows;
}

/** UI API picklist-values response → {values: [api values], defaultValue}. */
export function uiApiValues(res) {
  return { values: (res?.values ?? []).map((v) => v.value), defaultValue: res?.defaultValue?.value ?? null };
}

/** Record types to show: active ones from describe.recordTypeInfos, master last unless it is the only one. */
export function recordTypesOf(describe) {
  const infos = (describe.recordTypeInfos ?? []).filter((r) => r.active !== false);
  const custom = infos.filter((r) => !r.master);
  const master = infos.find((r) => r.master);
  const list = custom.length ? custom : master ? [master] : [];
  return list.map((r) => ({ id: r.recordTypeId, name: r.name, developerName: r.developerName, master: Boolean(r.master), isDefault: Boolean(r.defaultRecordTypeMapping) }));
}

/** CSV rows for export, keyed by the translated column names (csvColumns()). */
export function csvRows(rows, total) {
  return rows.map((r) => ({
    [t('Etiket')]: r.label,
    [t('API değeri')]: r.value,
    [t('Durum')]: statusLabel(r.status),
    [t('Varsayılan')]: r.isDefault ? t('Evet') : '',
    [t('Renk')]: r.color ?? '',
    [t('Kayıt sayısı')]: r.count ?? '',
    [t('Yüzde')]: typeof r.count === 'number' && total ? (r.count / total * 100).toFixed(1) : '',
  }));
}
export const CSV_COLUMNS = [tk('Etiket'), tk('API değeri'), tk('Durum'), tk('Varsayılan'), tk('Renk'), tk('Kayıt sayısı'), tk('Yüzde')];
/** CSV header in the current language (matches csvRows keys). */
export const csvColumns = () => CSV_COLUMNS.map((c) => t(c));
export const STATUS_LABEL = { active: tk('Aktif'), inactive: tk('Pasif'), missing: tk('Tanımda yok') };
export const statusLabel = (s) => (STATUS_LABEL[s] ? t(STATUS_LABEL[s]) : s);
