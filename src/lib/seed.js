// Sandbox Seed (İstisna 8): copies records in a given state from a source org (read only)
// into a non-production target with their parents/children. Pure logic only: field
// filtering, graph ordering, Id rewrite, masking, user / record type mapping, plan summary.
// I/O lives in seedRun.js.

import { t, tk } from '../i18n/index.js';

export const DEFAULT_LIMIT = 50;
export const MAX_ROOTS = 500;
export const MAX_DEPTH = 3;
export const DEFAULT_CAP = 200;
export const MAX_CAP = 2000;
export const PARENT_DEPTH = 3;

/** Fields never copied even if the describe says createable. */
export const SYSTEM_FIELDS = new Set([
  'Id', 'IsDeleted', 'CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById', 'SystemModstamp',
  'LastActivityDate', 'LastViewedDate', 'LastReferencedDate', 'MasterRecordId', 'IsPersonAccount', 'PhotoUrl',
  'Jigsaw', 'JigsawContactId', 'JigsawCompanyId', 'CleanStatus', 'ConnectionReceivedId', 'ConnectionSentId',
]);

const SKIP_CHILD_RE = /(History|Share|Feed|ChangeEvent|__hd|__e|__mdt|__x|__b|__kav|__ka|__ViewStat|__VoteStat|__DataCategorySelection)$/;
const SKIP_CHILDREN = new Set([
  'ActivityHistory', 'OpenActivity', 'AttachedContentDocument', 'CombinedAttachment', 'ProcessInstance', 'ProcessInstanceHistory',
  'NoteAndAttachment', 'EmailStatus', 'ContentDocumentLink', 'ContentVersion', 'TopicAssignment', 'EntitySubscription',
  'RecordAction', 'FlowRecordRelation', 'Attachment', 'Note', 'FeedItem', 'FeedComment', 'EmailMessage', 'DuplicateRecordItem',
  'CollaborationGroupRecord', 'RecordActionHistory', 'ContactRequest', 'OutgoingEmail', 'AccountCleanInfo', 'ContactCleanInfo',
  'LeadCleanInfo', 'UserEmailPreferredPerson', 'EventRelation', 'TaskRelation', 'AccountUserTerritory2View', 'ObjectTerritory2Association',
  'CampaignMember', 'Task', 'Event',
]);

/** Objects matched in the target instead of copied ("eşle"), with their default key. */
export const DEFAULT_MODES = {
  Pricebook2: { mode: 'map', key: ['Name'] },
  Product2: { mode: 'map', key: ['Name'] },
  PricebookEntry: { mode: 'map', key: ['Pricebook2Id', 'Product2Id'] },
};

// Special lookups resolved by mapping, never copied.
export const SPECIAL = { '005': 'User', '00G': 'Group', '012': 'RecordType' };
export const isSpecialObject = (o) => o === 'User' || o === 'Group' || o === 'RecordType';

// --- Target guard -------------------------------------------------------------------

/** Same rule as ui/components envOf (kept here so lib stays DOM-free). */
export function orgEnv(org) {
  if (!org) return 'unknown';
  if (org.IsSandbox) return 'sandbox';
  if (/Developer/i.test(org.OrganizationType ?? '')) return 'dev';
  return 'prod';
}

export const isSafeTarget = (org) => ['sandbox', 'dev'].includes(orgEnv(org));

export function assertSafeTargetOrg(org) {
  const env = orgEnv(org);
  if (env === 'sandbox' || env === 'dev') return env;
  throw new Error(env === 'prod'
    ? t('Hedef org production ({name}). Sandbox Seed yalnızca sandbox veya Developer Edition org\'a yazar.', { name: org?.Name ?? '?' })
    : t('Hedef org\'un türü doğrulanamadı; yazma yapılmadı.'));
}

// --- Describe helpers ----------------------------------------------------------------

const isCompound = (f) => f.type === 'address' || f.type === 'location';
export const canOmit = (f) => Boolean(f.nillable || f.defaultedOnCreate || f.type === 'boolean');
export const isMasterDetail = (f) => f.type === 'reference' && (f.relationshipOrder != null || (f.cascadeDelete && !f.nillable));

/** Fields that can be copied from the source describe, minus what the target lacks. */
export function fieldPlan(srcDescribe, tgtDescribe) {
  const tgt = tgtDescribe ? new Map(tgtDescribe.fields.map((f) => [f.name, f])) : null;
  const fields = [];
  const dropped = [];
  for (const f of srcDescribe.fields) {
    if (!f.createable || f.calculated || f.autoNumber || isCompound(f) || SYSTEM_FIELDS.has(f.name)) continue;
    if (tgt) {
      const tf = tgt.get(f.name);
      if (!tf) { dropped.push({ name: f.name, reason: t('Hedefte yok') }); continue; }
      if (!tf.createable || tf.calculated || tf.autoNumber) { dropped.push({ name: f.name, reason: t('Hedefte oluşturulamaz') }); continue; }
    }
    fields.push(f);
  }
  // State/country picklists: copy the ISO codes only; sending both text and code fails
  // with "Mismatched integration value" when labels differ.
  const codes = new Set(fields.map((f) => f.name).filter((n) => /(State|Country)Code$/.test(n)));
  const kept = fields.filter((f) => !codes.has(`${f.name}Code`));
  fields.length = 0;
  fields.push(...kept);
  const names = new Set(fields.map((f) => f.name));
  const required = tgt ? [...tgt.values()].filter((t) => t.createable && !canOmit(t) && !names.has(t.name) && !SYSTEM_FIELDS.has(t.name) && !isCompound(t)).map((t) => t.name) : [];
  return { fields, dropped, required };
}

/** Child relationships worth offering (createable, not history/share/feed/system). */
export function childRelationships(describe, globalByName) {
  return (describe.childRelationships ?? [])
    .filter((r) => r.relationshipName && r.field && !r.deprecatedAndHidden)
    .filter((r) => !SKIP_CHILD_RE.test(r.childSObject) && !SKIP_CHILDREN.has(r.childSObject) && !isSpecialObject(r.childSObject))
    .filter((r) => { const g = globalByName?.get(r.childSObject); return !globalByName || (g && g.createable && g.queryable); })
    .map((r) => ({ sobject: r.childSObject, field: r.field, relationshipName: r.relationshipName, cascadeDelete: Boolean(r.cascadeDelete) }))
    .sort((a, b) => a.relationshipName.localeCompare(b.relationshipName));
}

/** Reference fields of a describe, with default parent-inclusion policy. */
export function parentFields(describe) {
  return fieldPlan(describe).fields.filter((f) => f.type === 'reference' && f.referenceTo?.length)
    .map((f) => ({
      sobject: describe.name, field: f.name, referenceTo: f.referenceTo, label: f.label,
      masterDetail: isMasterDetail(f), required: !canOmit(f),
      special: f.referenceTo.every(isSpecialObject),
      defaultInclude: !f.referenceTo.every(isSpecialObject) && (isMasterDetail(f) || !canOmit(f)),
    }));
}

/** Does the run fetch referenced parents through `sobject.field`? */
export function includeParent(config, sobject, f) {
  const v = config.parents?.[`${sobject}.${f.name}`];
  if (typeof v === 'boolean') return v;
  return !f.referenceTo?.every(isSpecialObject) && (isMasterDetail(f) || !canOmit(f));
}

/** Objects in the root/children tree are always copied. */
export function treeObjects(config) {
  const out = new Set([config.root?.sobject].filter(Boolean));
  const walk = (nodes) => (nodes ?? []).forEach((n) => { out.add(n.sobject); walk(n.children); });
  walk(config.children);
  return out;
}

export function modeOf(config, sobject, global) {
  if (isSpecialObject(sobject)) return 'special';
  if (treeObjects(config).has(sobject)) return 'copy';
  const m = config.modes?.[sobject]?.mode ?? DEFAULT_MODES[sobject]?.mode;
  if (m) return m;
  const g = global?.get?.(sobject);
  return g && !g.createable ? 'map' : 'copy';
}

export function mapKeyOf(config, sobject, describe) {
  const k = config.modes?.[sobject]?.key ?? DEFAULT_MODES[sobject]?.key;
  if (k?.length) return k;
  const names = new Set((describe?.fields ?? []).map((f) => f.name));
  return [names.has('DeveloperName') ? 'DeveloperName' : 'Name'];
}

/** Flattens the children tree into nodes with depth and a path key. */
export function flattenTree(config) {
  const out = [];
  const walk = (nodes, parentKey, depth) => (nodes ?? []).forEach((n) => {
    if (depth > MAX_DEPTH) return;
    const key = `${parentKey}/${n.relationshipName ?? n.sobject}`;
    out.push({ ...n, key, parentKey, depth, cap: clampCap(n.cap) });
    walk(n.children, key, depth + 1);
  });
  walk(config.children, 'root', 1);
  return out;
}

export const clampCap = (n) => Math.max(1, Math.min(MAX_CAP, Number(n) || DEFAULT_CAP));
export const clampLimit = (n) => Math.max(1, Math.min(MAX_ROOTS, Number(n) || DEFAULT_LIMIT));

// --- Query building --------------------------------------------------------------------

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Splits a field list into groups whose joined length stays under `maxChars` (URL 431). */
export function fieldGroups(fields, maxChars = 3500) {
  const groups = [];
  let cur = [];
  let len = 0;
  for (const f of fields) {
    if (cur.length && len + f.length + 1 > maxChars) groups.push(cur), cur = [], len = 0;
    cur.push(f);
    len += f.length + 1;
  }
  if (cur.length) groups.push(cur);
  return groups.length ? groups : [[]];
}

export const idList = (ids) => ids.map((id) => `'${String(id).replace(/[^A-Za-z0-9]/g, '')}'`).join(',');

/** Very small guard for the user's WHERE / ORDER BY text (it goes into a read query). */
export function checkClause(text, kind = 'WHERE') {
  const s = String(text ?? '').trim();
  if (!s) return '';
  if (/;/.test(s)) throw new Error(t('{kind}: ";" kullanılamaz.', { kind }));
  if (/\b(LIMIT|OFFSET|FOR\s+UPDATE)\b/i.test(s.replace(/'(?:[^'\\]|\\.)*'/g, "''"))) throw new Error(t('{kind}: LIMIT/OFFSET ayrı alandan verilir.', { kind }));
  return s;
}

export function rootQuery({ sobject, where, orderBy, limit }, select = 'Id') {
  const w = checkClause(where);
  const o = checkClause(orderBy, 'ORDER BY');
  return `SELECT ${select} FROM ${sobject}${w ? ` WHERE ${w}` : ''}${o && select !== 'COUNT()' ? ` ORDER BY ${o}` : ''}${select === 'COUNT()' ? '' : ` LIMIT ${clampLimit(limit)}`}`;
}

// --- Masking ----------------------------------------------------------------------------

/** FNV-1a 32-bit, base36 — deterministic per value. */
export function hash(s, len = 6) {
  let x = 0x811c9dc5;
  for (const ch of String(s)) {
    x ^= ch.codePointAt(0);
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x.toString(36).padStart(7, '0').slice(-len);
}

function digitStream(seed) {
  let x = parseInt(hash(seed, 6), 36) || 7;
  return () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x >>> 16) % 10; };
}

const PERSON_OBJECTS = new Set(['Contact', 'Lead', 'User']);
const NAME_FIELDS = new Set(['FirstName', 'LastName', 'MiddleName', 'Suffix', 'PersonFirstName', 'PersonLastName']);
const SENSITIVE_RE = /(tckn|tc_?kimlik|kimlik_?no|identity|ssn|iban|passport|pasaport|vergi_?no|tax_?id|birth|dogum)/i;

export const MASK_LABELS = { email: tk('E-posta'), phone: tk('Telefon'), name: tk('Ad'), street: tk('Adres'), date: tk('Tarih'), text: tk('Serbest metin') };

/** Mask kind for a field and whether it is on by default; null = never masked. */
export function detectMask(sobject, f) {
  const n = f.name;
  if (f.type === 'reference' || f.type === 'id') return null;
  if (f.type === 'email') return { kind: 'email', on: true };
  if (f.type === 'phone') return { kind: 'phone', on: true };
  if (f.type === 'date' && /birth/i.test(n)) return { kind: 'date', on: true };
  if (!['string', 'textarea', 'encryptedstring'].includes(f.type)) return null;
  if (NAME_FIELDS.has(n) && (PERSON_OBJECTS.has(sobject) || n.startsWith('Person'))) return { kind: 'name', on: true };
  if (n === 'Name' && sobject === 'Account') return { kind: 'name', on: false }; // business name; on for person accounts / deep clones
  if (/Street$/.test(n)) return { kind: 'street', on: PERSON_OBJECTS.has(sobject) || n.startsWith('Person') };
  if (SENSITIVE_RE.test(n)) return { kind: 'text', on: true };
  if (f.type === 'textarea') return { kind: 'text', on: false };
  return null;
}

/** Masks of one object: [{field, kind, on, label}] (config.masks overrides the default). */
export function maskPlan(config, sobject, fields) {
  return fields.map((f) => ({ f, d: detectMask(sobject, f) })).filter((x) => x.d)
    .map(({ f, d }) => {
      const o = config.masks?.[`${sobject}.${f.name}`];
      return { field: f.name, label: f.label ?? f.name, kind: d.kind, on: typeof o === 'boolean' ? o : d.on, length: f.length };
    });
}

export function maskValue(kind, value, length) {
  if (value == null || value === '') return value;
  const s = String(value);
  const hx = hash(`${kind}:${s}`);
  let out;
  switch (kind) {
    case 'email': out = `seed.${hx}@example.invalid`; break;
    case 'phone': {
      const next = digitStream(s);
      let kept = 0;
      const keep = s.startsWith('+') ? 2 : 0; // country code stays
      out = s.replace(/\d/g, (d) => (kept++ < keep ? d : String(next())));
      break;
    }
    case 'name': out = `Test ${hx}`; break;
    case 'street': out = `Test Sokak No ${parseInt(hx, 36) % 200 + 1}`; break;
    case 'date': {
      const y = 1960 + (parseInt(hx, 36) % 40);
      out = `${y}${s.slice(4)}`;
      break;
    }
    default: out = `Maskelendi ${hx}`;
  }
  return length && out.length > length ? out.slice(0, length) : out;
}

// --- User / reference mapping -------------------------------------------------------------

/**
 * Sandbox username suffix: "user@x.com.uat" → "uat". Uses a source username that the
 * running target user extends, else the last label of a sandbox username.
 */
export function detectSandboxSuffix(targetUsername, { isSandbox = false, sourceUsernames = [] } = {}) {
  const t = String(targetUsername ?? '').toLowerCase();
  if (!t) return '';
  const base = sourceUsernames.map((u) => String(u).toLowerCase()).find((u) => t.startsWith(`${u}.`));
  if (base) return t.slice(base.length + 1);
  if (!isSandbox) return '';
  const domain = t.split('@')[1] ?? '';
  const labels = domain.split('.');
  return labels.length > 2 ? labels[labels.length - 1] : '';
}

const stripInvalid = (e) => String(e ?? '').toLowerCase().replace(/\.invalid$/, '');

/** Candidate target usernames / emails for a set of source users. */
export function userCandidates(sourceUsers, suffix) {
  const usernames = new Set();
  const emails = new Set();
  for (const u of sourceUsers) {
    const n = String(u.Username ?? '').toLowerCase();
    if (n) { usernames.add(n); if (suffix) usernames.add(`${n}.${suffix}`); }
    const e = stripInvalid(u.Email);
    if (e) { emails.add(e); emails.add(`${e}.invalid`); }
  }
  return { usernames: [...usernames], emails: [...emails] };
}

/**
 * Maps source users to active target users: username(+suffix) → email (ignoring .invalid)
 * → fallback (running user). Returns Map(srcId → {id, via}).
 */
export function mapUsers(sourceUsers, targetUsers, { suffix = '', fallbackId } = {}) {
  const byName = new Map();
  const byEmail = new Map();
  for (const t of targetUsers) {
    if (t.IsActive === false) continue;
    byName.set(String(t.Username).toLowerCase(), t.Id);
    const e = stripInvalid(t.Email);
    if (e && !byEmail.has(e)) byEmail.set(e, t.Id);
  }
  const map = new Map();
  for (const u of sourceUsers) {
    const n = String(u.Username ?? '').toLowerCase();
    let id = (suffix && byName.get(`${n}.${suffix}`)) || byName.get(n);
    let via = 'username';
    if (!id) { id = byEmail.get(stripInvalid(u.Email)); via = 'email'; }
    if (!id) { id = fallbackId; via = 'fallback'; }
    if (id) map.set(u.Id, { id, via, username: u.Username, name: u.Name });
  }
  return map;
}

/** Generic key match: rows → Map(srcId → targetId). keyFn returns a string or null. */
export function mapByKey(sourceRows, targetRows, keyFn, tgtKeyFn = keyFn) {
  const idx = new Map();
  for (const t of targetRows) { const k = tgtKeyFn(t); if (k != null && !idx.has(k)) idx.set(k, t.Id); }
  const out = new Map();
  for (const s of sourceRows) { const k = keyFn(s); if (k != null && idx.has(k)) out.set(s.Id, idx.get(k)); }
  return out;
}

export const rtKey = (r) => `${r.SobjectType}\u0001${r.DeveloperName}`;
export const groupKey = (g) => `${g.Type}\u0001${g.DeveloperName}`;

/** Key of a reference-data row; reference parts are translated to target Ids (null if unmatched). */
export function recordKey(sobject, keyFields, row, translate = (v) => v) {
  if (sobject === 'Pricebook2' && row.IsStandard) return '\u0000standard';
  const parts = [];
  for (const k of keyFields) {
    let v = row[k];
    if (v == null || v === '') return null;
    if (/Id$/.test(k) && /^[a-zA-Z0-9]{18}$/.test(v)) { v = translate(v); if (v == null) return null; }
    parts.push(String(v).toLowerCase());
  }
  return parts.join('\u0001');
}

// --- Ordering ------------------------------------------------------------------------------

/**
 * Topological order of objects (parents first). edges: [{from, to, field, canOmit}] meaning
 * `from.field` references `to`. Self references and the edges that break cycles are
 * deferred to a second (update) pass; non-omittable ones in a cycle are blocking.
 */
export function orderObjects(objects, edges) {
  const deferred = [];
  const blocking = [];
  const live = [];
  for (const e of edges) {
    if (!objects.includes(e.from) || !objects.includes(e.to)) continue;
    if (e.from === e.to) {
      deferred.push({ ...e, reason: t('Kendine referans') });
      if (!e.canOmit) blocking.push({ ...e, reason: t('Zorunlu kendine referans') });
    } else live.push(e);
  }
  const placed = [];
  const done = new Set();
  let remaining = [...live];
  while (placed.length < objects.length) {
    const ready = objects.filter((o) => !done.has(o) && !remaining.some((e) => e.from === o && !done.has(e.to)));
    if (ready.length) {
      ready.forEach((o) => { placed.push(o); done.add(o); });
      continue;
    }
    // Cycle: defer one omittable edge among unplaced objects (or block on a required one).
    const inCycle = remaining.filter((e) => !done.has(e.from) && !done.has(e.to));
    const pick = inCycle.find((e) => e.canOmit) ?? inCycle[0];
    if (!pick) break;
    if (!pick.canOmit) blocking.push({ ...pick, reason: t('Zorunlu alanlarla döngü') });
    deferred.push({ ...pick, reason: t('Döngü') });
    remaining = remaining.filter((e) => e !== pick);
  }
  return { order: placed, deferred, blocking };
}

/** Edges actually used by the collected data (value points at a record in the set). */
export function dataEdges(records, fieldsBy, objectOf) {
  const seen = new Map();
  for (const { sobject, rec } of records.values()) {
    for (const f of fieldsBy[sobject] ?? []) {
      if (f.type !== 'reference') continue;
      const v = rec[f.name];
      if (!v || !records.has(v)) continue;
      const to = records.get(v).sobject ?? objectOf(v);
      const k = `${sobject}.${f.name}>${to}`;
      if (!seen.has(k)) seen.set(k, { from: sobject, to, field: f.name, canOmit: canOmit(f) });
    }
  }
  return [...seen.values()];
}

// --- Record transform ------------------------------------------------------------------------

/**
 * Builds the insert body of one source record.
 * ctx: { fields, deferred:Set, masks:Map(field→kind), idMap:Map, inSet:Set|Map, failed:Map|Set, simulate }
 * Returns { record, skip?, second:[{field, ref}], nulled:[field] }.
 */
export function transformRecord(entry, ctx) {
  const { rec, via } = entry;
  const record = {};
  const second = [];
  const nulled = [];
  let skip = null;
  for (const f of ctx.fields) {
    const v = rec[f.name];
    if (v === undefined || v === null) continue;
    if (f.type === 'reference') {
      const has = ctx.inSet.has(v);
      if (ctx.deferred?.has(f.name) && has) { second.push({ field: f.name, ref: v }); continue; }
      if (ctx.idMap.has(v)) { record[f.name] = ctx.idMap.get(v); continue; }
      if (has && ctx.failed?.has(v)) {
        if (f.name === via || !canOmit(f)) { skip = t('Üst kayıt aktarılamadı ({field})', { field: f.name }); break; }
        nulled.push(f.name);
        continue;
      }
      if (has) {
        if (ctx.simulate) { record[f.name] = `→${v}`; continue; }
        if (canOmit(f)) { second.push({ field: f.name, ref: v }); continue; }
        skip = t('{field}: üst kayıt henüz yok', { field: f.name });
        break;
      }
      if (ctx.sameOrg) { record[f.name] = v; continue; } // deep clone: the original still exists
      if (canOmit(f)) { nulled.push(f.name); continue; }
      skip = t('{field}: hedefte karşılığı yok ({value})', { field: f.name, value: v });
      break;
    }
    const kind = ctx.masks?.get(f.name);
    record[f.name] = kind ? maskValue(kind, v, f.length) : v;
  }
  return skip ? { record: null, skip, second: [], nulled } : { record, second, nulled };
}

// --- Plan -------------------------------------------------------------------------------------

/**
 * Dry-run plan from collected data + target mapping.
 * data: { records: Map(id → {sobject, rec, via}), describes, nodes }
 * mapping: { idMap: Map, targetDescribes, users: Map, unmatchedMap: {obj: n}, missingObjects: [] }
 */
export function buildPlan(config, data, mapping) {
  const bySobject = new Map();
  for (const [id, e] of data.records) {
    if (!bySobject.has(e.sobject)) bySobject.set(e.sobject, []);
    bySobject.get(e.sobject).push(id);
  }
  const objects = [...bySobject.keys()];
  const fieldsBy = {};
  const perObject = {};
  const issues = [];
  for (const o of objects) {
    const tgt = mapping.targetDescribes?.[o];
    if (!tgt) issues.push({ level: 'block', sobject: o, message: t('{object} hedef org\'da yok veya oluşturulamıyor.', { object: o }) });
    const fp = fieldPlan(data.describes[o], tgt);
    fieldsBy[o] = fp.fields;
    const masks = maskPlan(config, o, fp.fields);
    perObject[o] = { sobject: o, count: bySobject.get(o).length, ids: bySobject.get(o), fields: fp.fields, dropped: fp.dropped, required: fp.required, masks, deferred: [], nulled: {}, blocked: 0, missingTarget: !tgt };
    fp.required.forEach((r) => issues.push({ level: 'warn', sobject: o, message: t('{field} hedefte zorunlu ama kaynakta yok; ekleme başarısız olabilir.', { field: `${o}.${r}` }) }));
  }
  const edges = dataEdges(data.records, fieldsBy, () => null);
  const ord = orderObjects(objects, edges);
  ord.deferred.forEach((d) => perObject[d.from].deferred.push(d.field));
  ord.blocking.forEach((b) => issues.push({ level: 'block', sobject: b.from, message: t('{field} → {to}: {reason}; zorunlu alan sonradan doldurulamaz.', { field: `${b.from}.${b.field}`, to: b.to, reason: b.reason }) }));

  // Simulate transforms (all in-set records assumed to succeed).
  for (const o of ord.order) {
    const p = perObject[o];
    const ctx = { fields: p.fields, deferred: new Set(p.deferred), masks: new Map(p.masks.filter((m) => m.on).map((m) => [m.field, m.kind])), idMap: mapping.idMap, inSet: data.records, simulate: true, sameOrg: mapping.sameOrg };
    for (const id of p.ids) {
      const tr = transformRecord(data.records.get(id), ctx);
      tr.nulled.forEach((n) => (p.nulled[n] = (p.nulled[n] ?? 0) + 1));
      if (tr.skip) {
        p.blocked++;
        if (p.blocked <= 3) issues.push({ level: 'block', sobject: o, message: `${o} ${id}: ${tr.skip}` });
      }
    }
    if (p.blocked > 3) issues.push({ level: 'block', sobject: o, message: t('{object}: toplam {n} kayıt eklenemeyecek.', { object: o, n: p.blocked }) });
    for (const [field, n] of Object.entries(p.nulled)) issues.push({ level: 'info', sobject: o, message: t('{field}: {n} kayıtta hedefte karşılığı yok, boş bırakılacak.', { field: `${o}.${field}`, n }) });
  }
  return { objects: ord.order.map((o) => perObject[o]), order: ord.order, deferred: ord.deferred, issues, total: data.records.size };
}

/** Short masking summary: {field labels per object}. */
export const maskSummary = (plan) => plan.objects.map((o) => ({ sobject: o.sobject, fields: o.masks.filter((m) => m.on).map((m) => m.field) })).filter((x) => x.fields.length);

/** Rollback order: reverse of insert order. */
export const rollbackOrder = (run) => [...run.objects].reverse();

/** Rows for the results CSV. */
export function resultsCsv(rows) {
  const esc = (s) => { const str = String(s ?? ''); return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str; };
  return [[t('Nesne'), t('Kaynak Id'), t('Hedef Id'), t('Sonuç'), t('Mesaj')].join(','),
    ...rows.map((r) => [r.sobject, r.sourceId, r.targetId ?? '', { ok: t('Başarılı'), error: t('Hatalı'), skipped: t('Atlandı') }[r.status] ?? r.status, r.message ?? ''].map(esc).join(','))].join('\r\n');
}
