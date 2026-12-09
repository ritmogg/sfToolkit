// Change set "missing dependencies": what the components of an outbound change set reference
// (Tooling MetadataComponentDependency, beta) that is not in the set. Read-only: SELECTs only.
// The mapping and filtering are pure (tested in Node); missingDependencies takes a client.
import { CS_TYPES, componentInfo } from './changeSet.js';
import { MCD_FIELDS, MCD_ROW_CAP, chunkIds, inList, id15, isRecordId, typeLabel } from './dependencies.js';
import { tk } from '../i18n/index.js';

/** RefMetadataComponentType → change set id prefix (a CS_TYPES key: the add queue can add these). */
export const DEP_TYPE_PREFIX = {
  ApexClass: '01p',
  ApexTrigger: '01q',
  ApexPage: '066',
  ApexComponent: '099',
  StaticResource: '081',
  Flow: '300',
  ValidationRule: '03d',
  WorkflowAlert: '01W',
  PermissionSet: '0PS',
  EmailTemplate: '00X',
  Report: '00O',
  Dashboard: '01Z',
  CustomLabel: '101',
  LightningComponentBundle: '0Rb',
  AuraDefinitionBundle: '0Ad',
  FlexiPage: '0M0',
  CustomObject: '01I',
  CustomField: '00N',
  Layout: '00h',
  RecordType: '012',
  Group: '00G',
  Queue: '00G',
  PermissionSetGroup: '0PG',
  CustomPermission: '0CP',
  CustomApplication: '02u',
  GlobalValueSet: '0Nt',
  CustomTab: '01r',
};

/**
 * Types a change set can carry but the add queue can't open (no CS_TYPES entry):
 * listed so the user adds them by hand.
 */
export const MANUAL_TYPES = new Set([
  'WebLink', 'QuickAction', 'WorkflowFieldUpdate', 'WorkflowRule', 'WorkflowOutboundMessage',
  'WorkflowTask', 'CompactLayout', 'FieldSet', 'ListView', 'CustomNotificationType', 'CustomMetadata',
  'SharingReason', 'PlatformEventChannel', 'ExternalDataSource', 'NamedCredential', 'RemoteSiteSetting',
  'ContentAsset', 'Document', 'LightningMessageChannel', 'CustomSite', 'Letterhead', 'BrandingSet',
]);

// Flow versions (301) are reported instead of their definition (300), which is what a change set holds.
const FLOW_VERSION = '301';

/**
 * Change set prefix of a referenced component, or null when it can't go in the add queue.
 * The id must really be of that type: standard objects/fields come with names or other prefixes.
 * Flow versions (301…) return '301'; the caller resolves them to their definition (300…).
 */
export function depPrefix(type, id) {
  if (!isRecordId(id)) return null;
  const want = DEP_TYPE_PREFIX[type];
  if (!want) return null;
  const own = String(id).slice(0, 3);
  if (type === 'Flow' && own === FLOW_VERSION) return FLOW_VERSION;
  return own === want ? want : null;
}

/**
 * Sorts dependency records of the change set's components into what is missing from the set.
 * @param {object[]} records MetadataComponentDependency rows
 * @param {{inSet: string[], flowDefinition?: Map<string,string>}} opts
 *   inSet: ids in the change set (15/18) · flowDefinition: flow version id15 → definition id
 * @returns {{missing: object[], manual: object[], skipped: {standard: number, managed: number, other: number}}}
 *   missing: {id, prefix, depType, name, refs[]} (queueable) · manual: {id, type, label, name, refs[]}
 */
export function missingFromDependencies(records, { inSet = [], flowDefinition = new Map() } = {}) {
  const here = new Set(inSet.filter(Boolean).map(id15));
  const missing = new Map();
  const manual = new Map();
  const skipped = { standard: new Set(), managed: new Set(), other: new Set() };
  const refOf = (r) => ({ id: r.MetadataComponentId, type: r.MetadataComponentType, label: typeLabel(r.MetadataComponentType), name: r.MetadataComponentName });
  const addRef = (entry, r) => {
    const ref = refOf(r);
    if (!entry.refs.some((x) => x.type === ref.type && x.name === ref.name)) entry.refs.push(ref);
  };
  for (const r of records) {
    const type = r.RefMetadataComponentType;
    let id = r.RefMetadataComponentId;
    const key = `${type}|${id}`;
    if (r.RefMetadataComponentNamespace) { skipped.managed.add(key); continue; }
    let prefix = depPrefix(type, id);
    if (prefix === FLOW_VERSION) {
      const def = flowDefinition.get(id15(id));
      if (!def) { skipped.other.add(key); continue; }
      id = def;
      prefix = '300';
    }
    if (prefix) {
      if (here.has(id15(id))) continue;
      const k = id15(id);
      if (!missing.has(k)) missing.set(k, { id, prefix, depType: type, name: r.RefMetadataComponentName, refs: [] });
      addRef(missing.get(k), r);
      continue;
    }
    if (MANUAL_TYPES.has(type) && isRecordId(id)) {
      if (here.has(id15(id))) continue;
      const k = `${type}|${id15(id)}`;
      if (!manual.has(k)) manual.set(k, { id, type, label: typeLabel(type), name: r.RefMetadataComponentName, refs: [] });
      addRef(manual.get(k), r);
      continue;
    }
    // Standard objects/fields (names instead of ids), users, profiles, licenses…
    (isRecordId(id) ? skipped.other : skipped.standard).add(key);
  }
  return {
    missing: [...missing.values()],
    manual: [...manual.values()],
    skipped: { standard: skipped.standard.size, managed: skipped.managed.size, other: skipped.other.size },
  };
}

const DEP_CHUNK = 150;

/**
 * What the given change set components reference that is not in the change set.
 * Flow definitions (300) are queried through their active and latest versions (301), which is
 * how the dependency API reports flows. Always filtered by MetadataComponentId (unfiltered
 * queries return incomplete results), 150 ids per query.
 * @returns {Promise<{items: object[], manual: object[], skipped: object, truncated: boolean, errors: object[], queried: number}>}
 *   items: componentInfo items (id, prefix, type, name, key, localName, modified, by) + refs
 */
export async function missingDependencies(client, ids) {
  const inSet = [...new Set(ids.filter(isRecordId))];
  const errors = [];
  // Flow definitions in the set → their versions.
  const flowDefs = inSet.filter((id) => id.startsWith('300'));
  const sources = [...inSet];
  for (const part of chunkIds(flowDefs, { maxItems: DEP_CHUNK })) {
    try {
      const defs = await client.toolingQuery(`SELECT Id, ActiveVersionId, LatestVersionId FROM FlowDefinition WHERE Id IN (${inList(part)})`);
      for (const d of defs) sources.push(...[d.ActiveVersionId, d.LatestVersionId].filter(Boolean));
    } catch (err) {
      errors.push({ type: 'Flow', message: err.message });
    }
  }
  const records = [];
  let truncated = false;
  for (const part of chunkIds(sources, { maxItems: DEP_CHUNK })) {
    try {
      const recs = await client.toolingQuery(`SELECT ${MCD_FIELDS} FROM MetadataComponentDependency WHERE MetadataComponentId IN (${inList(part)})`);
      if (recs.length >= MCD_ROW_CAP) truncated = true;
      records.push(...recs);
    } catch (err) {
      errors.push({ type: 'MetadataComponentDependency', message: err.message });
    }
  }
  // Referenced flow versions → their definitions.
  const versionIds = [...new Set(records.filter((r) => depPrefix(r.RefMetadataComponentType, r.RefMetadataComponentId) === FLOW_VERSION).map((r) => r.RefMetadataComponentId))];
  const flowDefinition = new Map();
  for (const part of chunkIds(versionIds, { maxItems: DEP_CHUNK })) {
    try {
      const versions = await client.toolingQuery(`SELECT Id, DefinitionId FROM Flow WHERE Id IN (${inList(part)})`);
      versions.forEach((v) => flowDefinition.set(id15(v.Id), v.DefinitionId));
    } catch (err) {
      errors.push({ type: 'Flow', message: err.message });
    }
  }
  const { missing, manual, skipped } = missingFromDependencies(records, { inSet, flowDefinition });
  // API names, dates and namespace from the same queries as the change set table.
  let info = { items: [], errors: [] };
  if (missing.length) {
    try {
      info = await componentInfo(client, missing.map((m) => m.id));
    } catch (err) {
      errors.push({ type: tk('Bilgi'), message: err.message });
    }
  }
  errors.push(...info.errors);
  const byId = new Map(info.items.map((i) => [id15(i.id), i]));
  const items = [];
  for (const m of missing) {
    const i = byId.get(id15(m.id));
    items.push(i
      ? { ...i, refs: m.refs }
      : { id: m.id, prefix: m.prefix, type: CS_TYPES[m.prefix].label, name: m.name, key: m.name, localName: m.name, refs: m.refs, noInfo: true });
  }
  return { items, manual, skipped, truncated, errors, queried: sources.length };
}
