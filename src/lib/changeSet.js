// Change set helper: API name / last modified info for change set components and
// their state in another org. Components are identified by their record id prefix,
// so it works on any change set page regardless of UI language. Read-only.
import { escapeSoql } from './sfApi.js';
import { diffFlows, diffValues, normalize } from './flowDiff.js';
import { normalizeCode } from './orgCompare.js';
import { t, tk } from '../i18n/index.js';

/**
 * Id prefix → how to query the component.
 *   name: API name field · parent: field holding the owning object (name or 01I id)
 *   ns: has NamespacePrefix · body: source field compared as code
 *   compare: content comparison kind · orgCompare: COMPARE_TYPES key for the full diff
 *   changedWhere: extra filter for the "changed in range" scan
 */
export const CS_TYPES = {
  '01p': { label: tk('Apex Sınıfı'), sobject: 'ApexClass', name: 'Name', body: 'Body', orgCompare: 'apexClass' },
  '01q': { label: tk('Apex Trigger'), sobject: 'ApexTrigger', name: 'Name', body: 'Body', orgCompare: 'apexTrigger' },
  '066': { label: tk('Visualforce Sayfası'), sobject: 'ApexPage', name: 'Name', body: 'Markup' },
  '099': { label: tk('Visualforce Bileşeni'), sobject: 'ApexComponent', name: 'Name', body: 'Markup' },
  '081': { label: tk('Static Resource'), sobject: 'StaticResource', name: 'Name' },
  // FlowDefinition's own date can lag behind a newly saved version; latest: also read the latest version's date.
  '300': { label: tk('Flow'), sobject: 'FlowDefinition', tooling: true, name: 'DeveloperName', latest: 'LatestVersion', compare: 'flow', orgCompare: 'flow' },
  '01W': { label: tk('Email Alert'), sobject: 'WorkflowAlert', tooling: true, name: 'DeveloperName', parent: 'EntityDefinition.QualifiedApiName' },
  '03d': { label: tk('Validation Rule'), sobject: 'ValidationRule', tooling: true, name: 'ValidationName', parent: 'EntityDefinition.QualifiedApiName', compare: 'metadata', orgCompare: 'validationRule' },
  // Profiles own a hidden PermissionSet each; only real permission sets belong in the changed list.
  '0PS': { label: tk('Permission Set'), sobject: 'PermissionSet', name: 'Name', orgCompare: 'permissionSet', changedWhere: 'IsOwnedByProfile = false' },
  '00X': { label: tk('E-posta Şablonu'), sobject: 'EmailTemplate', name: 'DeveloperName' },
  '00O': { label: tk('Rapor'), sobject: 'Report', name: 'DeveloperName' },
  '01Z': { label: tk('Dashboard'), sobject: 'Dashboard', name: 'DeveloperName' },
  '101': { label: tk('Custom Label'), sobject: 'ExternalString', tooling: true, name: 'Name' },
  '0Rb': { label: tk('LWC'), sobject: 'LightningComponentBundle', tooling: true, name: 'DeveloperName' },
  '0Ad': { label: tk('Aura Bileşeni'), sobject: 'AuraDefinitionBundle', tooling: true, name: 'DeveloperName' },
  // Tooling FlexiPage has neither LastModifiedBy nor LastModifiedById.
  '0M0': { label: tk('Lightning Sayfası'), sobject: 'FlexiPage', tooling: true, name: 'DeveloperName', noBy: true },
  '01I': { label: tk('Nesne'), sobject: 'CustomObject', tooling: true, name: 'DeveloperName', entity: true },
  '00N': { label: tk('Alan'), sobject: 'CustomField', tooling: true, name: 'DeveloperName', parent: 'TableEnumOrId', suffix: '__c' },
  '00h': { label: tk('Sayfa Düzeni'), sobject: 'Layout', tooling: true, name: 'Name', parent: 'TableEnumOrId' },
  '012': { label: tk('Kayıt Tipi'), sobject: 'RecordType', name: 'DeveloperName', parent: 'SobjectType' },
  '00G': { label: tk('Grup / Kuyruk'), sobject: 'Group', name: 'DeveloperName', ns: false },
  '0PG': { label: tk('Permission Set Group'), sobject: 'PermissionSetGroup', name: 'DeveloperName' },
  '0CP': { label: tk('Custom Permission'), sobject: 'CustomPermission', name: 'DeveloperName' },
  '02u': { label: tk('Uygulama'), sobject: 'CustomApplication', tooling: true, name: 'DeveloperName' },
  '0Nt': { label: tk('Global Value Set'), sobject: 'GlobalValueSet', tooling: true, name: 'DeveloperName' },
  '01r': { label: tk('Sekme'), sobject: 'CustomTab', tooling: true, name: 'DeveloperName' },
};

const CHUNK = 100;

// --- Custom metadata records ------------------------------------------------------------------
// Each custom metadata type (X__mdt) has its own key prefix (m00, m01…), so its records can't be in
// the fixed table above: the types come from describeGlobal. Records have no LastModifiedDate /
// LastModifiedBy (only SystemModstamp), and package.xml names them CustomMetadata "Type.Record".

export const CMDT_LABEL = tk('Custom Metadata Kaydı');

/** prefix → type descriptor for every custom metadata type in a describeGlobal answer. */
export function cmdtTypes(sobjects) {
  const out = {};
  for (const s of sobjects ?? []) {
    if (!/__mdt$/i.test(s?.name ?? '') || !/^[a-zA-Z0-9]{3}$/.test(s.keyPrefix ?? '')) continue;
    const base = s.name.replace(/__mdt$/i, '');
    out[s.keyPrefix] = {
      label: CMDT_LABEL, sobject: s.name, name: 'DeveloperName', date: 'SystemModstamp', noBy: true, noCreated: true,
      cmdt: true, cmdtType: base, packageType: 'CustomMetadata',
      entityNames: [...new Set([s.name, base, s.label, s.labelPlural].filter(Boolean))],
    };
  }
  return out;
}

/** Custom metadata types of an org (none when the client can't describe). */
export async function dynamicTypes(client) {
  if (typeof client?.describeGlobal !== 'function') return {};
  return cmdtTypes(await client.describeGlobal());
}

/** Field holding a type's last change date. */
export const dateField = (ty) => ty.date ?? 'LastModifiedDate';

export const typeOfId = (id) => CS_TYPES[String(id).slice(0, 3)] ?? null;

export function chunk(list, size = CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const pick = (rec, path) => path.split('.').reduce((v, k) => v?.[k], rec);
const quoted = (values) => values.map((v) => `'${escapeSoql(v)}'`).join(',');

function selectFor(ty) {
  const fields = ['Id', ty.name, dateField(ty), ...(ty.noBy ? [] : ['LastModifiedBy.Name'])];
  if (ty.ns !== false) fields.push('NamespacePrefix');
  if (ty.parent) fields.push(ty.parent);
  if (ty.latest) fields.push(`${ty.latest}.LastModifiedDate`, `${ty.latest}.LastModifiedBy.Name`);
  return fields.join(', ');
}

/** Last change of a record; for types with a `latest` relation, whichever of the two is newer. */
export function lastModified(ty, rec) {
  const own = { modified: rec[dateField(ty)] ?? null, by: rec.LastModifiedBy?.Name ?? null };
  const latest = ty.latest ? rec[ty.latest] : null;
  if (!latest?.LastModifiedDate) return own;
  if (own.modified && Date.parse(own.modified) >= Date.parse(latest.LastModifiedDate)) return own;
  return { modified: latest.LastModifiedDate, by: latest.LastModifiedBy?.Name ?? null };
}

function run(client, ty, soql) {
  return ty.tooling ? client.toolingQuery(soql) : client.query(soql);
}

/** QualifiedApiName for CustomObject ids (01I…); other values (standard objects) pass through. */
async function entityNames(client, values) {
  const ids = [...new Set(values.filter((v) => /^01I/.test(v ?? '')))];
  const names = new Map();
  for (const part of chunk(ids)) {
    const recs = await client.toolingQuery(`SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE DurableId IN (${quoted(part)})`);
    recs.forEach((r) => names.set(r.DurableId, r.QualifiedApiName));
    // EntityDefinition.DurableId is the 15-char id; accept 18-char input too.
    part.forEach((id) => { if (!names.has(id) && names.has(id.slice(0, 15))) names.set(id, names.get(id.slice(0, 15))); });
  }
  return names;
}

/** API name shown in the table and the key matched across orgs (parent-qualified, with namespace). */
export function describeRecord(ty, rec, entities = new Map()) {
  const ns = rec.NamespacePrefix ? `${rec.NamespacePrefix}__` : '';
  const local = `${ns}${pick(rec, ty.name)}${ty.suffix ?? ''}`;
  if (ty.cmdt) {
    const name = `${ty.cmdtType}.${local}`;
    return { name, key: name };
  }
  if (ty.entity) {
    const id = rec.Id;
    const name = entities.get(id) ?? entities.get(id.slice(0, 15)) ?? `${local}__c`;
    return { name, key: name };
  }
  const parentRaw = ty.parent ? pick(rec, ty.parent) : null;
  const parent = parentRaw ? entities.get(parentRaw) ?? parentRaw : null;
  const name = parent ? `${parent}.${local}` : local;
  return { name, key: name };
}

async function loadRecords(client, ty, where) {
  const recs = await run(client, ty, `SELECT ${selectFor(ty)} FROM ${ty.sobject} WHERE ${where}`);
  const parentIds = ty.parent ? recs.map((r) => pick(r, ty.parent)) : [];
  const entities = await entityNames(client, ty.entity ? recs.map((r) => r.Id) : parentIds);
  return recs.map((r) => ({ rec: r, ...describeRecord(ty, r, entities) }));
}

/** Groups ids by component type; ids of unknown types are returned separately. */
export function groupIds(ids) {
  const groups = new Map();
  const unknown = [];
  for (const id of new Set(ids)) {
    const prefix = String(id).slice(0, 3);
    if (!CS_TYPES[prefix]) { unknown.push(id); continue; }
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(id);
  }
  return { groups, unknown };
}

function toItem(prefix, ty, { rec, name, key }) {
  const { modified, by } = lastModified(ty, rec);
  return {
    id: rec.Id, prefix, type: ty.label, name, key, localName: pick(rec, ty.name), orgCompare: ty.orgCompare ?? null, modified, by,
    ...(ty.entityNames ? { entityNames: ty.entityNames } : {}),
  };
}

/** Runs async jobs with at most `size` in flight. */
async function pool(jobs, size = 6) {
  const queue = [...jobs];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await queue.shift()();
  }));
}

const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

/**
 * Every supported component changed in [from, to) (UTC ISO datetimes), managed package
 * components left out. Flows count as changed when any version changed in the range.
 * @returns {Promise<{items: object[], errors: {type: string, message: string}[], truncated: string[]}>}
 */
export async function changedBetween(client, { from, to, limit = 500 }) {
  if (!DATETIME.test(from ?? '') || !DATETIME.test(to ?? '')) throw new Error(t('Geçersiz tarih aralığı'));
  const rangeOf = (ty) => `${dateField(ty)} >= ${from} AND ${dateField(ty)} < ${to}`;
  const range = rangeOf({});
  const items = [];
  const errors = [];
  const truncated = [];
  const dynamic = await dynamicTypes(client).catch((err) => { errors.push({ type: CMDT_LABEL, message: err.message }); return {}; });
  await pool([...Object.entries(CS_TYPES), ...Object.entries(dynamic)].map(([prefix, ty]) => async () => {
    const own = ty.ns === false ? '' : ' AND NamespacePrefix = null';
    const extra = ty.changedWhere ? ` AND ${ty.changedWhere}` : '';
    try {
      let rows = await loadRecords(client, ty, `${rangeOf(ty)}${own}${extra} ORDER BY ${dateField(ty)} DESC LIMIT ${limit + 1}`);
      if (ty.latest) {
        // A new flow version doesn't always touch the FlowDefinition; add definitions of changed versions.
        const versions = await client.toolingQuery(`SELECT DefinitionId FROM Flow WHERE ${range} LIMIT 2000`);
        const have = new Set(rows.map((r) => r.rec.Id));
        const more = [...new Set(versions.map((v) => v.DefinitionId).filter((id) => id && !have.has(id)))];
        for (const part of chunk(more)) rows.push(...await loadRecords(client, ty, `Id IN (${quoted(part)})${own}`));
      }
      if (rows.length > limit) { truncated.push(ty.cmdt ? ty.sobject : ty.label); rows = rows.slice(0, limit); }
      rows.forEach((r) => items.push(toItem(prefix, ty, r)));
    } catch (err) {
      errors.push({ type: ty.cmdt ? ty.sobject : ty.label, message: err.message });
    }
  }));
  items.sort((a, b) => (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0));
  return { items, errors, truncated };
}

/**
 * Info for components on a change set page.
 * @returns {Promise<{items: object[], errors: {type: string, message: string}[], unsupported: string[]}>} unsupported: id prefixes we can't query
 */
export async function componentInfo(client, ids) {
  const { groups, unknown: rest } = groupIds(ids);
  const items = [];
  const errors = [];
  // Unknown prefixes may be custom metadata records: their prefixes come from describeGlobal.
  let unknown = rest;
  const types = { ...CS_TYPES };
  if (rest.length) {
    const dynamic = await dynamicTypes(client).catch(() => ({}));
    unknown = [];
    for (const id of rest) {
      const prefix = String(id).slice(0, 3);
      if (!dynamic[prefix]) { unknown.push(id); continue; }
      types[prefix] = dynamic[prefix];
      if (!groups.has(prefix)) groups.set(prefix, []);
      groups.get(prefix).push(id);
    }
  }
  await Promise.all([...groups].map(async ([prefix, list]) => {
    const ty = types[prefix];
    try {
      for (const part of chunk(list)) {
        const rows = await loadRecords(client, ty, `Id IN (${quoted(part)})`);
        for (const { rec, name, key } of rows) {
          items.push(toItem(prefix, ty, { rec, name, key }));
        }
      }
    } catch (err) {
      errors.push({ type: ty.label, message: err.message });
    }
  }));
  return { items, errors, unsupported: [...new Set(unknown.map((id) => String(id).slice(0, 3)))] };
}

/** Same / different for the types whose content we can compare cheaply. */
async function sameContent(ty, source, target, a, b) {
  if (ty.body) {
    const body = async (client, id) => (await run(client, ty, `SELECT ${ty.body} FROM ${ty.sobject} WHERE Id = '${escapeSoql(id)}'`))[0]?.[ty.body];
    const [x, y] = await Promise.all([body(source, a.Id), body(target, b.Id)]);
    return normalizeCode(x) === normalizeCode(y);
  }
  if (ty.compare === 'flow') {
    const version = async (client, id) => {
      const [def] = await client.toolingQuery(`SELECT ActiveVersionId, LatestVersionId FROM FlowDefinition WHERE Id = '${escapeSoql(id)}'`);
      const vid = def?.ActiveVersionId ?? def?.LatestVersionId;
      return vid ? client.getFlowMetadata(vid) : null;
    };
    const [x, y] = await Promise.all([version(source, a.Id), version(target, b.Id)]);
    if (!x || !y) return x === y;
    const { summary } = diffFlows(x, y, { ignoreLayout: true });
    return summary.added + summary.removed + summary.modified === 0;
  }
  if (ty.compare === 'metadata') {
    const meta = (client, id) => client.toolingRecord(ty.sobject, id).then((r) => r.Metadata);
    const [x, y] = await Promise.all([meta(source, a.Id), meta(target, b.Id)]);
    return diffValues(normalize(x), normalize(y)).length === 0;
  }
  return null;
}

export const canCompareContent = (ty) => Boolean(ty.body || ty.compare);

/**
 * State of each component in the target org.
 * status: missing | same | different | exists (present, content not compared) | error
 */
export async function compareComponents(source, target, items) {
  const byPrefix = new Map();
  for (const it of items) {
    if (!CS_TYPES[it.prefix]) continue;
    if (!byPrefix.has(it.prefix)) byPrefix.set(it.prefix, []);
    byPrefix.get(it.prefix).push(it);
  }
  const out = [];
  await Promise.all([...byPrefix].map(async ([prefix, list]) => {
    const ty = CS_TYPES[prefix];
    try {
      // Query the target by local name (without namespace/parent), then match on the full key.
      const localNames = [...new Set(list.map((it) => it.localName).filter(Boolean))];
      const found = new Map();
      for (const part of chunk(localNames)) {
        const rows = await loadRecords(target, ty, `${ty.name} IN (${quoted(part)})`);
        rows.forEach((r) => found.set(r.key.toLowerCase(), r.rec));
      }
      const srcRecs = canCompareContent(ty)
        ? new Map((await loadRecords(source, ty, `Id IN (${quoted(list.map((it) => it.id))})`)).map((r) => [r.rec.Id, r.rec]))
        : new Map();
      for (const it of list) {
        const b = found.get(it.key.toLowerCase());
        if (!b) { out.push({ id: it.id, status: 'missing' }); continue; }
        const last = lastModified(ty, b);
        const base = { id: it.id, targetId: b.Id, targetModified: last.modified, targetBy: last.by };
        try {
          const same = canCompareContent(ty) ? await sameContent(ty, source, target, srcRecs.get(it.id) ?? { Id: it.id }, b) : null;
          out.push({ ...base, status: same === null ? 'exists' : same ? 'same' : 'different' });
        } catch (err) {
          out.push({ ...base, status: 'error', message: err.message });
        }
      }
    } catch (err) {
      list.forEach((it) => out.push({ id: it.id, status: 'error', message: err.message }));
    }
  }));
  return out;
}
