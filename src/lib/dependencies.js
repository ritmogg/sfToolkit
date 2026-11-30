// Metadata dependency helpers (Tooling MetadataComponentDependency) — pure logic, tested in Node.
// Used by the "Nerede Kullanılıyor" and "Kullanılmayan Metadata" modules. Read-only: queries only.

import { escapeSoql } from './sfApi.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';

/** Tooling caps MetadataComponentDependency results (no queryMore); hitting it means rows were dropped. */
export const MCD_ROW_CAP = 2000;

export const MCD_FIELDS = [
  'MetadataComponentId', 'MetadataComponentName', 'MetadataComponentType', 'MetadataComponentNamespace',
  'RefMetadataComponentId', 'RefMetadataComponentName', 'RefMetadataComponentType', 'RefMetadataComponentNamespace',
].join(', ');

/** Turkish labels for the metadata types the dependency API reports. */
export const TYPE_LABELS = {
  ApexClass: tk('Apex sınıfı'),
  ApexTrigger: tk('Apex trigger'),
  ApexPage: tk('Visualforce sayfası'),
  ApexComponent: tk('Visualforce bileşeni'),
  AuraDefinitionBundle: tk('Aura bileşeni'),
  LightningComponentBundle: tk('LWC'),
  CustomField: tk('Özel alan'),
  CustomObject: tk('Özel nesne'),
  CustomLabel: tk('Custom label'),
  CustomTab: tk('Sekme'),
  EmailTemplate: tk('E-posta şablonu'),
  FlexiPage: tk('Lightning sayfası'),
  Flow: tk('Flow'),
  GlobalValueSet: tk('Global değer kümesi'),
  Layout: tk('Sayfa düzeni'),
  PermissionSet: tk('Permission set'),
  PermissionSetGroup: tk('Permission set grubu'),
  Profile: tk('Profil'),
  QuickAction: tk('Hızlı eylem'),
  Report: tk('Rapor'),
  Role: tk('Rol'),
  SharingReason: tk('Paylaşım nedeni'),
  StandardEntity: tk('Standart nesne'),
  StaticResource: tk('Statik kaynak'),
  User: tk('Kullanıcı'),
  UserLicense: tk('Kullanıcı lisansı'),
  ValidationRule: tk('Validation rule'),
  WebLink: tk('Buton / link'),
  WorkflowAlert: tk('Email alert'),
  WorkflowFieldUpdate: tk('Alan güncelleme'),
  WorkflowRule: tk('Workflow kuralı'),
};

export const typeLabel = (type) => (TYPE_LABELS[type] ? t(TYPE_LABELS[type]) : type ?? '—');

/** Component types the user can pick in "Nerede Kullanılıyor". `query` lists them via Tooling. */
export const PICKER_TYPES = [
  { id: 'CustomField', label: tk('Özel alan'), byObject: true },
  { id: 'ApexClass', label: tk('Apex sınıfı'),
    query: 'SELECT Id, Name, NamespacePrefix FROM ApexClass ORDER BY Name',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.Name), label: r.Name, ns: r.NamespacePrefix }) },
  { id: 'ApexTrigger', label: tk('Apex trigger'),
    query: 'SELECT Id, Name, NamespacePrefix, TableEnumOrId FROM ApexTrigger ORDER BY Name',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.Name), label: r.Name, sub: r.TableEnumOrId, ns: r.NamespacePrefix }) },
  { id: 'Flow', label: tk('Flow'),
    query: `SELECT Id, DeveloperName, NamespacePrefix, ActiveVersionId, LatestVersionId, LatestVersion.MasterLabel
            FROM FlowDefinition ORDER BY DeveloperName`,
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.DeveloperName), label: r.LatestVersion?.MasterLabel || r.DeveloperName,
      sub: r.DeveloperName, ns: r.NamespacePrefix, activeVersionId: r.ActiveVersionId, latestVersionId: r.LatestVersionId }) },
  { id: 'CustomObject', label: tk('Özel nesne'),
    query: 'SELECT Id, DeveloperName, NamespacePrefix FROM CustomObject ORDER BY DeveloperName',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.DeveloperName), label: r.DeveloperName, ns: r.NamespacePrefix }) },
  { id: 'CustomLabel', label: tk('Custom label'),
    query: 'SELECT Id, Name, NamespacePrefix, MasterLabel FROM ExternalString ORDER BY Name',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.Name), label: r.Name, sub: r.MasterLabel, ns: r.NamespacePrefix }) },
  { id: 'ApexPage', label: tk('Visualforce sayfası'),
    query: 'SELECT Id, Name, NamespacePrefix, MasterLabel FROM ApexPage ORDER BY Name',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.Name), label: r.MasterLabel || r.Name, sub: r.Name, ns: r.NamespacePrefix }) },
  { id: 'LightningComponentBundle', label: tk('LWC'),
    query: 'SELECT Id, DeveloperName, NamespacePrefix, MasterLabel FROM LightningComponentBundle ORDER BY DeveloperName',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.DeveloperName), label: r.DeveloperName, sub: r.MasterLabel !== r.DeveloperName ? r.MasterLabel : '', ns: r.NamespacePrefix }) },
  { id: 'AuraDefinitionBundle', label: tk('Aura bileşeni'),
    query: 'SELECT Id, DeveloperName, NamespacePrefix, MasterLabel FROM AuraDefinitionBundle ORDER BY DeveloperName',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.DeveloperName), label: r.DeveloperName, sub: r.MasterLabel !== r.DeveloperName ? r.MasterLabel : '', ns: r.NamespacePrefix }) },
  { id: 'ValidationRule', label: tk('Validation rule'),
    query: 'SELECT Id, ValidationName, NamespacePrefix, EntityDefinition.QualifiedApiName, Active FROM ValidationRule ORDER BY ValidationName',
    item: (r) => ({ id: r.Id, name: qualify(r.NamespacePrefix, r.ValidationName), label: r.ValidationName,
      sub: r.EntityDefinition?.QualifiedApiName ?? '', object: r.EntityDefinition?.QualifiedApiName, ns: r.NamespacePrefix }) },
];

/** Picker items matching every word of the query (Turkish-safe fold: "I" still matches "i"). */
export function filterItems(items, query, limit = 200) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const out = [];
  for (const it of items) {
    const hay = fold(`${it.label} ${it.name ?? ''} ${it.sub ?? ''}`);
    if (words.every((w) => hay.includes(w))) out.push(it);
    if (out.length >= limit) break;
  }
  return out;
}

export const pickerType = (id) => PICKER_TYPES.find((t) => t.id === id) ?? null;

const qualify = (ns, name) => (ns ? `${ns}__${name}` : name);

/** Salesforce ids compare case-sensitively on their first 15 chars (18-char ids add a checksum). */
export const id15 = (id) => String(id ?? '').slice(0, 15);

/** Splits ids into IN-lists short enough for a GET URL (431 otherwise). */
export function chunkIds(ids, { maxItems = 150, maxChars = 3500 } = {}) {
  const unique = [...new Set(ids.filter(Boolean))];
  const chunks = [];
  let cur = [];
  let len = 0;
  for (const id of unique) {
    const piece = escapeSoql(id).length + 3;
    if (cur.length && (cur.length >= maxItems || len + piece > maxChars)) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(id);
    len += piece;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export const inList = (ids) => ids.map((id) => `'${escapeSoql(id)}'`).join(', ');

/**
 * SOQL for one direction:
 *  usedBy — components that reference the given ids ("Bunu kullananlar")
 *  uses   — components the given ids reference ("Bunun kullandıkları")
 */
export function dependencyQuery(direction, ids) {
  const field = direction === 'uses' ? 'MetadataComponentId' : 'RefMetadataComponentId';
  return `SELECT ${MCD_FIELDS} FROM MetadataComponentDependency WHERE ${field} IN (${inList(ids)})`;
}

/** All dependency queries for a set of ids (chunked). */
export function dependencyQueries(direction, ids) {
  return chunkIds(ids).map((chunk) => dependencyQuery(direction, chunk));
}

/**
 * Normalises dependency records to the "other side" of each edge, deduplicated.
 * Returns {id, name, type, namespace}.
 */
export function dependencyRows(records, direction) {
  const p = direction === 'uses' ? 'RefMetadataComponent' : 'MetadataComponent';
  const seen = new Map();
  for (const r of records) {
    const id = r[`${p}Id`];
    const type = r[`${p}Type`];
    const key = `${type}|${id15(id)}|${r[`${p}Name`]}`;
    if (seen.has(key)) continue;
    seen.set(key, { id, name: r[`${p}Name`], type, namespace: r[`${p}Namespace`] ?? null });
  }
  return [...seen.values()];
}

/** Groups rows by type, biggest groups first. */
export function groupByType(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.type)) groups.set(r.type, { type: r.type, label: typeLabel(r.type), rows: [] });
    groups.get(r.type).rows.push(r);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, count: g.rows.length, rows: g.rows.sort((a, b) => String(a.name).localeCompare(String(b.name), locale())) }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, locale()));
}

/** True when a single query likely hit the API's row cap. */
export const isTruncated = (records) => records.length >= MCD_ROW_CAP;

/** A real record id (the dependency API reports some types — User, Profile… — by name only). */
export const isRecordId = (id) => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(id ?? '') && /\d/.test(id) && !/^0{15}/.test(id);

const setupPage = (section, id) => `/lightning/setup/${section}/page?address=${encodeURIComponent(`/${id}`)}`;

/**
 * Setup path for a component, or null when there's no reliable page.
 * extra.object: owning object API name / durable id (fields, layouts, validation rules).
 */
export function setupPath(type, id, extra = {}) {
  if (!isRecordId(id)) return null;
  const obj = extra.object ? encodeURIComponent(extra.object) : null;
  switch (type) {
    case 'ApexClass': return setupPage('ApexClasses', id);
    case 'ApexTrigger': return setupPage('ApexTriggers', id);
    case 'ApexPage': return setupPage('ApexPages', id);
    case 'ApexComponent': return setupPage('ApexComponents', id);
    case 'CustomLabel': return setupPage('ExternalStrings', id);
    case 'CustomTab': return setupPage('CustomTabs', id);
    case 'StaticResource': return setupPage('StaticResources', id);
    case 'PermissionSet': return setupPage('PermSets', id);
    case 'PermissionSetGroup': return setupPage('PermSetGroups', id);
    case 'Profile': return setupPage('EnhancedProfiles', id);
    case 'EmailTemplate': return setupPage('CommunicationTemplatesEmail', id);
    case 'WebLink': return `/${id}`;
    case 'CustomObject': return `/lightning/setup/ObjectManager/${encodeURIComponent(id)}/Details/view`;
    case 'CustomField': return obj ? `/lightning/setup/ObjectManager/${obj}/FieldsAndRelationships/${id}/view` : null;
    case 'Layout': return obj ? `/lightning/setup/ObjectManager/${obj}/PageLayouts/${id}/view` : null;
    case 'ValidationRule': return obj ? `/lightning/setup/ObjectManager/${obj}/ValidationRules/${id}/view` : null;
    case 'FlexiPage': return `/visualEditor/appBuilder.app?id=${id}`;
    case 'Flow':
      if (id.startsWith('301')) return `/builder_platform_interaction/flowBuilder.app?flowId=${id}`;
      if (extra.versionId) return `/builder_platform_interaction/flowBuilder.app?flowId=${extra.versionId}`;
      return null;
    default: return null;
  }
}

/** Follow-up Tooling lookups that tell which object a field/layout/rule belongs to. */
export const OWNER_LOOKUPS = {
  CustomField: { sobject: 'CustomField', fields: 'Id, DeveloperName, NamespacePrefix, TableEnumOrId', owner: (r) => r.TableEnumOrId },
  Layout: { sobject: 'Layout', fields: 'Id, TableEnumOrId', owner: (r) => r.TableEnumOrId },
  ValidationRule: { sobject: 'ValidationRule', fields: 'Id, EntityDefinitionId', owner: (r) => r.EntityDefinitionId },
};

export function ownerQueries(type, ids) {
  const l = OWNER_LOOKUPS[type];
  if (!l) return [];
  return chunkIds(ids.filter(isRecordId)).map((chunk) => `SELECT ${l.fields} FROM ${l.sobject} WHERE Id IN (${inList(chunk)})`);
}

/**
 * Resolves an owner (TableEnumOrId / EntityDefinitionId) to an object API name.
 * Standard objects come as names; custom ones as 01I ids — looked up in customObjects
 * ([{Id, DeveloperName, NamespacePrefix}]) and matched against describeGlobal names.
 */
export function ownerName(owner, customObjects = [], globalNames = []) {
  if (!owner) return null;
  if (!/^01I/.test(owner)) return owner;
  const co = customObjects.find((o) => id15(o.Id) === id15(owner));
  if (!co) return null;
  return customObjectApiName(co, globalNames);
}

const OBJECT_SUFFIXES = ['__c', '__mdt', '__e', '__b', '__x', '__kav', '__xo', '__chn'];

/** CustomObject DeveloperName has no suffix; pick the one describeGlobal knows (default __c). */
export function customObjectApiName({ DeveloperName, NamespacePrefix }, globalNames = []) {
  const base = qualify(NamespacePrefix, DeveloperName);
  const known = new Set(globalNames);
  return OBJECT_SUFFIXES.map((s) => base + s).find((n) => known.has(n)) ?? `${base}__c`;
}

/** API name of a custom field from its Tooling DeveloperName. */
export const fieldApiName = (developerName, ns) => `${qualify(ns, developerName)}__c`;

/** Owning object's durable id or name, as CustomField.TableEnumOrId expects. */
export const entityDefinitionQuery = (sobject) =>
  `SELECT QualifiedApiName, DurableId FROM EntityDefinition WHERE QualifiedApiName = '${escapeSoql(sobject)}'`;

export const customFieldsQuery = (tableEnumOrId) =>
  `SELECT Id, DeveloperName, NamespacePrefix, ManageableState, CreatedDate, CreatedBy.Name, LastModifiedDate, LastModifiedBy.Name
   FROM CustomField WHERE TableEnumOrId = '${escapeSoql(tableEnumOrId)}'`;

const INSTALLED_STATES = new Set(['installed', 'installedEditable', 'deprecated', 'deprecatedEditable']);

/**
 * Joins describe fields with Tooling CustomField rows (ids + dates).
 * Returns custom fields only: {id, name, label, type, filterable, calculated, ns, managed, created, modified, modifiedBy, describe}.
 */
export function joinCustomFields(describeFields, toolingRows) {
  const byName = new Map(toolingRows.map((r) => [fieldApiName(r.DeveloperName, r.NamespacePrefix).toLowerCase(), r]));
  return describeFields.filter((f) => f.custom).map((f) => {
    const row = byName.get(f.name.toLowerCase());
    return {
      id: row?.Id ?? null,
      name: f.name,
      label: f.label,
      type: f.calculated ? t('{type} (formül)', { type: f.type }) : f.type,
      rawType: f.type,
      filterable: Boolean(f.filterable),
      ns: row?.NamespacePrefix ?? null,
      managed: Boolean(row?.NamespacePrefix) || INSTALLED_STATES.has(row?.ManageableState),
      created: row?.CreatedDate ?? null,
      createdBy: row?.CreatedBy?.Name ?? null,
      modified: row?.LastModifiedDate ?? null,
      modifiedBy: row?.LastModifiedBy?.Name ?? null,
    };
  });
}

/** Reference counts per target id (by 15-char id) from "usedBy" dependency records. */
export function referenceCounts(records) {
  const counts = new Map();
  for (const r of records) {
    const k = id15(r.RefMetadataComponentId);
    if (!counts.has(k)) counts.set(k, new Map());
    counts.get(k).set(`${r.MetadataComponentType}|${id15(r.MetadataComponentId)}`, { type: r.MetadataComponentType, name: r.MetadataComponentName });
  }
  return new Map([...counts].map(([k, m]) => [k, [...m.values()]]));
}

/** Adds refs/refCount to fields and returns them; unused = refCount 0. */
export function withReferences(fields, records) {
  const counts = referenceCounts(records);
  return fields.map((f) => {
    const refs = f.id ? counts.get(id15(f.id)) ?? [] : [];
    return { ...f, refs, refCount: refs.length };
  });
}

/** COUNT() query for "how many records have a value"; null when the field can't be filtered. */
export function filledCountQuery(sobject, field) {
  if (!field.filterable) return null;
  const cond = field.rawType === 'boolean' ? `${field.name} = true` : `${field.name} != null`;
  return `SELECT COUNT() FROM ${sobject} WHERE ${cond}`;
}

// --- Inactive flows ------------------------------------------------------------

export const FLOW_DEFINITIONS_QUERY = `SELECT Id, DeveloperName, NamespacePrefix, ActiveVersionId, LatestVersionId,
  LatestVersion.MasterLabel, LatestVersion.VersionNumber, LatestVersion.ProcessType, LatestVersion.Status,
  LastModifiedDate, LastModifiedBy.Name FROM FlowDefinition ORDER BY LastModifiedDate DESC`;

/** Non-managed flow definitions without an active version. */
export function inactiveFlows(definitions) {
  return definitions
    .filter((d) => !d.ActiveVersionId && !d.NamespacePrefix)
    .map((d) => ({
      id: d.Id,
      name: d.DeveloperName,
      label: d.LatestVersion?.MasterLabel || d.DeveloperName,
      latestVersionId: d.LatestVersionId,
      version: d.LatestVersion?.VersionNumber ?? null,
      processType: d.LatestVersion?.ProcessType ?? null,
      status: d.LatestVersion?.Status ?? null,
      modified: d.LastModifiedDate ?? null,
      modifiedBy: d.LastModifiedBy?.Name ?? null,
    }));
}

// --- Unassigned permission sets ------------------------------------------------

export const PERMSETS_QUERY = `SELECT Id, Name, Label, Type, Description, PermissionSetGroupId, CreatedDate, LastModifiedDate, LastModifiedBy.Name
  FROM PermissionSet WHERE IsOwnedByProfile = false AND NamespacePrefix = null ORDER BY Label`;

export const PERMSET_GROUPS_QUERY = 'SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Status FROM PermissionSetGroup';

/** Aggregate assignment counts for a chunk of permission set ids (all and active users). */
export function assignmentCountQueries(ids) {
  return chunkIds(ids, { maxItems: 150 }).map((chunk) => ({
    all: `SELECT PermissionSetId, COUNT(Id) c FROM PermissionSetAssignment WHERE PermissionSetId IN (${inList(chunk)}) GROUP BY PermissionSetId`,
    active: `SELECT PermissionSetId, COUNT(Id) c FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND PermissionSetId IN (${inList(chunk)}) GROUP BY PermissionSetId`,
  }));
}

export function countMap(aggregateRows) {
  const m = new Map();
  for (const r of aggregateRows) m.set(id15(r.PermissionSetId), (m.get(id15(r.PermissionSetId)) ?? 0) + Number(r.c ?? r.expr0 ?? 0));
  return m;
}

/** Drops group-owned permission sets whose group is missing or comes from a namespace. */
export function ownPermissionSets(permsets, groups) {
  const groupById = new Map(groups.map((g) => [id15(g.Id), g]));
  return permsets.filter((ps) => {
    if (ps.Type !== 'Group' && !ps.PermissionSetGroupId) return true;
    const group = groupById.get(id15(ps.PermissionSetGroupId));
    return Boolean(group && !group.NamespacePrefix);
  });
}

/**
 * Permission sets / groups with no active-user assignment.
 * Groups are represented by their group-owned permission set (Type = 'Group');
 * groups from a namespace (e.g. Salesforce's own "force") are skipped.
 */
export function unassignedPermissionSets(permsets, groups, allCounts, activeCounts) {
  const groupById = new Map(groups.map((g) => [id15(g.Id), g]));
  const out = [];
  for (const ps of ownPermissionSets(permsets, groups)) {
    const isGroup = ps.Type === 'Group' || Boolean(ps.PermissionSetGroupId);
    const group = isGroup ? groupById.get(id15(ps.PermissionSetGroupId)) : null;
    const all = allCounts.get(id15(ps.Id)) ?? 0;
    const active = activeCounts.get(id15(ps.Id)) ?? 0;
    if (active > 0) continue;
    out.push({
      id: isGroup ? group.Id : ps.Id,
      permissionSetId: ps.Id,
      kind: isGroup ? 'group' : ps.Type === 'Session' ? 'session' : 'permset',
      name: isGroup ? group.DeveloperName : ps.Name,
      label: isGroup ? group.MasterLabel : ps.Label,
      description: ps.Description ?? '',
      assignments: all,
      created: ps.CreatedDate ?? null,
      modified: ps.LastModifiedDate ?? null,
      modifiedBy: ps.LastModifiedBy?.Name ?? null,
    });
  }
  return out;
}
