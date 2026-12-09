// "Değişiklik Özeti": what changed in the org in a date range. Metadata components (by
// LastModifiedDate, reusing the change set type table) + Setup Audit Trail rows, merged
// into one report; CSV / Markdown / package.xml builders. Pure except the two loaders,
// which only run GET queries through the client.

import { CS_TYPES, describeRecord, chunk, dynamicTypes, dateField, CMDT_LABEL } from './changeSet.js';
import { escapeSoql, API_VERSION, mapLimit } from './sfApi.js';
import { parseDay, auditQuery, auditKind, userName, mergeRows, AUDIT_PAGE } from './auditTrail.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';

const DAY = 86400000;
export const PRESET_DAYS = [1, 7, 14, 30];
/** Salesforce keeps Setup Audit Trail rows for 180 days. */
export const AUDIT_RETENTION_DAYS = 180;
export const AUDIT_MAX_ROWS = 10000;

// --- Range ---------------------------------------------------------------------------------

/**
 * {days} preset (last N×24h up to now) or custom {from, to} date inputs (inclusive days, local time).
 * @returns {{from: Date, to: Date, days: number|null, custom: boolean} | null}
 */
export function changeRange({ days, from, to, now = new Date() } = {}) {
  if (from || to) {
    const f = parseDay(from);
    const ty = parseDay(to);
    if (!f && !ty) return null;
    const start = f ?? new Date(now.getTime() - 30 * DAY);
    const end = ty ? new Date(ty.getFullYear(), ty.getMonth(), ty.getDate() + 1) : now;
    if (end <= start) return null;
    return { from: start, to: end > now ? now : end, days: null, custom: true };
  }
  const n = Number(days);
  const d = Number.isInteger(n) && n > 0 && n <= 365 ? n : 7;
  return { from: new Date(now.getTime() - d * DAY), to: now, days: d, custom: false };
}

const pad = (n) => String(n).padStart(2, '0');
/** dd.MM.yyyy (local). */
export const fmtDay = (d) => { const x = new Date(d); return `${pad(x.getDate())}.${pad(x.getMonth() + 1)}.${x.getFullYear()}`; };
/** dd.MM.yyyy HH:mm (local). */
export const fmtDateTime = (d) => { const x = new Date(d); return `${fmtDay(x)} ${pad(x.getHours())}:${pad(x.getMinutes())}`; };

/** "16.11.2026 – 23.11.2026 (son 7 gün)" — the end of a custom range is exclusive, so show the day before. */
export function rangeLabel(range) {
  if (!range) return '';
  const lastDay = range.custom ? new Date(range.to.getTime() - 1) : range.to;
  const span = `${fmtDay(range.from)} – ${fmtDay(lastDay)}`;
  return range.days ? t('{span} (son {n} gün)', { span, n: range.days }) : span;
}

// --- Metadata types --------------------------------------------------------------------------

/** Profiles are not change set components by id prefix, but they matter in a change report. */
export const EXTRA_TYPES = {
  '00e': { label: tk('Profil'), sobject: 'Profile', name: 'Name', ns: false },
};
export const SCAN_TYPES = { ...CS_TYPES, ...EXTRA_TYPES };

/** Extra WHERE per prefix: profile-owned permission sets are profiles, reported as such. */
const EXTRA_WHERE = { '0PS': 'IsOwnedByProfile = false' };
/** Extra fields needed for package.xml member names. */
const EXTRA_FIELDS = { '00G': ['Type'], '00X': ['FolderId'], '00O': ['OwnerId'], '01Z': ['FolderId'] };

/** Metadata API type per id prefix (Group depends on Group.Type, see packageTypeOf). */
export const PACKAGE_TYPES = {
  '01p': 'ApexClass', '01q': 'ApexTrigger', '066': 'ApexPage', '099': 'ApexComponent', '081': 'StaticResource',
  300: 'Flow', '03d': 'ValidationRule', '01W': 'WorkflowAlert', '0PS': 'PermissionSet', '00X': 'EmailTemplate', '00O': 'Report', '01Z': 'Dashboard',
  101: 'CustomLabel', '0Rb': 'LightningComponentBundle', '0Ad': 'AuraDefinitionBundle', '0M0': 'FlexiPage',
  '01I': 'CustomObject', '00N': 'CustomField', '00h': 'Layout', '012': 'RecordType', '00G': 'Group',
  '0PG': 'PermissionSetGroup', '0CP': 'CustomPermission', '02u': 'CustomApplication', '0Nt': 'GlobalValueSet',
  '01r': 'CustomTab', '00e': 'Profile',
};

/** Standard profile labels → Metadata API full names (the rest use their name). */
export const STANDARD_PROFILES = {
  'System Administrator': 'Admin', 'Standard User': 'Standard', 'Read Only': 'ReadOnly', 'Solution Manager': 'SolutionManager',
  'Marketing User': 'MarketingProfile', 'Contract Manager': 'ContractManager', 'Standard Platform User': 'StandardAul',
  'Customer Community User': 'Customer Community User', 'Partner Community User': 'Partner Community User',
};

/** whereUsed module type per sobject (its PICKER_TYPES ids). */
const WHERE_USED = {
  ApexClass: 'ApexClass', ApexTrigger: 'ApexTrigger', FlowDefinition: 'Flow', CustomObject: 'CustomObject', ExternalString: 'CustomLabel',
  ApexPage: 'ApexPage', LightningComponentBundle: 'LightningComponentBundle', AuraDefinitionBundle: 'AuraDefinitionBundle',
  ValidationRule: 'ValidationRule', CustomField: 'CustomField',
};

const pick = (rec, path) => path.split('.').reduce((v, k) => v?.[k], rec);
const quoted = (values) => values.map((v) => `'${escapeSoql(v)}'`).join(',');
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const soqlDt = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function scanSelect(prefix, ty) {
  const fields = ['Id', ty.name, ...(ty.noCreated ? [] : ['CreatedDate']), dateField(ty)];
  if (!ty.noBy) fields.push('LastModifiedById', 'LastModifiedBy.Name');
  if (ty.ns !== false) fields.push('NamespacePrefix');
  if (ty.parent) fields.push(ty.parent);
  if (ty.latest) fields.push(`${ty.latest}.LastModifiedDate`, `${ty.latest}.LastModifiedById`, `${ty.latest}.LastModifiedBy.Name`);
  fields.push(...(EXTRA_FIELDS[prefix] ?? []));
  return fields.join(', ');
}

/** WHERE for one type: changed in [from, to), optionally only unmanaged. */
export function scanWhere(prefix, ty, { from, to, hideManaged = true } = {}) {
  const f = soqlDt(from);
  const e = soqlDt(to);
  if (!DATETIME.test(f) || !DATETIME.test(e)) throw new Error(t('Geçersiz tarih aralığı'));
  const parts = [`${dateField(ty)} >= ${f}`, `${dateField(ty)} < ${e}`];
  if (hideManaged && ty.ns !== false) parts.push('NamespacePrefix = null');
  if (EXTRA_WHERE[prefix]) parts.push(EXTRA_WHERE[prefix]);
  return parts.join(' AND ');
}

export function scanQuery(prefix, ty, opts, limit = 500) {
  return `SELECT ${scanSelect(prefix, ty)} FROM ${ty.sobject} WHERE ${scanWhere(prefix, ty, opts)} ORDER BY ${dateField(ty)} DESC LIMIT ${limit + 1}`;
}

/** Last change (date, user name, user id) — for flows the newer of the definition and its latest version. */
export function lastChange(ty, rec) {
  const own = { modified: rec[dateField(ty)] ?? null, by: rec.LastModifiedBy?.Name ?? null, byId: rec.LastModifiedById ?? null };
  const latest = ty.latest ? rec[ty.latest] : null;
  if (!latest?.LastModifiedDate) return own;
  if (own.modified && Date.parse(own.modified) >= Date.parse(latest.LastModifiedDate)) return own;
  return { modified: latest.LastModifiedDate, by: latest.LastModifiedBy?.Name ?? null, byId: latest.LastModifiedById ?? null };
}

/** Folder developer name for folder-based types, null when not deployable (private folders). */
export function folderOf(prefix, rec, folders = new Map()) {
  const id = prefix === '00O' ? rec.OwnerId : rec.FolderId;
  if (!id) return null;
  if (/^00D/.test(id)) return 'unfiled$public'; // email templates in "Unfiled Public"
  if (/^005/.test(id)) return null; // personal folder
  return folders.get(id) ?? folders.get(id.slice(0, 15)) ?? null;
}

export function packageTypeOf(prefix, rec = {}) {
  if (prefix === '00G') return rec.Type === 'Queue' ? 'Queue' : rec.Type === 'Regular' ? 'Group' : null;
  return PACKAGE_TYPES[prefix] ?? null;
}

/** package.xml member for a component (null when it can't be deployed by name). */
export function packageMember(prefix, { name, parent, local, rec = {}, folder = null }) {
  switch (prefix) {
    case '00h': return parent ? `${parent}-${local}` : null;
    case '00X': case '00O': case '01Z': return folder ? `${folder}/${local}` : null;
    case '00e': return STANDARD_PROFILES[rec.Name] ?? name;
    case '00G': return packageTypeOf(prefix, rec) ? name : null;
    default: return name;
  }
}

/** Normalized report item from a scanned record. */
export function toChangeItem(prefix, ty, rec, { entities = new Map(), folders = new Map(), from } = {}) {
  const { name } = describeRecord(ty, rec, entities);
  const parentRaw = ty.parent ? pick(rec, ty.parent) : null;
  const parent = parentRaw ? entities.get(parentRaw) ?? parentRaw : null;
  const ns = rec.NamespacePrefix ? `${rec.NamespacePrefix}__` : '';
  const local = `${ns}${pick(rec, ty.name)}${ty.suffix ?? ''}`;
  const last = lastChange(ty, rec);
  const created = rec.CreatedDate ?? null;
  const folder = folderOf(prefix, rec, folders);
  return {
    source: 'metadata', id: rec.Id, prefix, type: ty.label, sobject: ty.sobject, name, parent, local,
    namespace: rec.NamespacePrefix ?? null,
    created, modified: last.modified, by: last.by, byId: last.byId,
    isNew: Boolean(created && from && Date.parse(created) >= new Date(from).getTime()),
    packageType: ty.packageType ?? packageTypeOf(prefix, rec),
    member: packageMember(prefix, { name, parent, local, rec, folder }),
    devName: pick(rec, ty.name),
  };
}

async function entityNames(client, values) {
  const ids = [...new Set(values.filter((v) => /^01I/.test(v ?? '')))];
  const names = new Map();
  for (const part of chunk(ids)) {
    const recs = await client.toolingQuery(`SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE DurableId IN (${quoted(part)})`);
    recs.forEach((r) => names.set(r.DurableId, r.QualifiedApiName));
    part.forEach((id) => { if (!names.has(id) && names.has(id.slice(0, 15))) names.set(id, names.get(id.slice(0, 15))); });
  }
  return names;
}

async function folderNames(client, prefix, recs) {
  if (!['00X', '00O', '01Z'].includes(prefix)) return new Map();
  const ids = [...new Set(recs.map((r) => (prefix === '00O' ? r.OwnerId : r.FolderId)).filter((id) => /^00l/.test(id ?? '')))];
  const out = new Map();
  for (const part of chunk(ids)) {
    (await client.query(`SELECT Id, DeveloperName, NamespacePrefix FROM Folder WHERE Id IN (${quoted(part)})`))
      .forEach((f) => out.set(f.Id, `${f.NamespacePrefix ? `${f.NamespacePrefix}__` : ''}${f.DeveloperName}`));
  }
  return out;
}

const runQuery = (client, ty, soql) => (ty.tooling ? client.toolingQuery(soql) : client.query(soql));

/**
 * Every supported metadata component changed in [from, to).
 * Flows count as changed when any version changed in the range (FlowDefinition's own date can lag).
 * @returns {Promise<{items: object[], errors: {type, message}[], truncated: string[]}>}
 */
export async function scanMetadata(client, { from, to, hideManaged = true, limit = 500, concurrency = 6 } = {}) {
  const opts = { from, to, hideManaged };
  const items = [];
  const errors = [];
  const truncated = [];
  const dynamic = await dynamicTypes(client).catch((err) => { errors.push({ type: CMDT_LABEL, message: err.message }); return {}; });
  await mapLimit([...Object.entries(SCAN_TYPES), ...Object.entries(dynamic)], concurrency, async ([prefix, ty]) => {
    try {
      let recs = await runQuery(client, ty, scanQuery(prefix, ty, opts, limit));
      if (ty.latest) {
        const f = soqlDt(from);
        const e = soqlDt(to);
        const versions = await client.toolingQuery(`SELECT DefinitionId FROM Flow WHERE LastModifiedDate >= ${f} AND LastModifiedDate < ${e} LIMIT 2000`);
        const have = new Set(recs.map((r) => r.Id));
        const more = [...new Set(versions.map((v) => v.DefinitionId).filter((id) => id && !have.has(id)))];
        const own = hideManaged ? ' AND NamespacePrefix = null' : '';
        for (const part of chunk(more)) recs.push(...await runQuery(client, ty, `SELECT ${scanSelect(prefix, ty)} FROM ${ty.sobject} WHERE Id IN (${quoted(part)})${own}`));
      }
      if (recs.length > limit) { truncated.push(ty.cmdt ? ty.sobject : ty.label); recs = recs.slice(0, limit); }
      const parentIds = ty.parent ? recs.map((r) => pick(r, ty.parent)) : [];
      const [entities, folders] = await Promise.all([
        entityNames(client, ty.entity ? recs.map((r) => r.Id) : parentIds),
        folderNames(client, prefix, recs).catch(() => new Map()),
      ]);
      recs.forEach((r) => items.push(toChangeItem(prefix, ty, r, { entities, folders, from })));
    } catch (err) {
      errors.push({ type: ty.cmdt ? ty.sobject : ty.label, message: err.message });
    }
  });
  items.sort((a, b) => (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0));
  return { items, errors, truncated };
}

/**
 * Setup Audit Trail rows in [from, to), newest first, keyset-paged up to `max` rows.
 * @returns {Promise<{rows: object[], truncated: boolean}>}
 */
export async function loadAudit(client, { from, to, userId, hideManaged = true, max = AUDIT_MAX_ROWS } = {}) {
  let rows = [];
  let before;
  for (;;) {
    const page = await client.query(auditQuery({ from, to, userId, hideManaged, before }));
    const n = rows.length;
    rows = mergeRows(rows, page);
    if (page.length < AUDIT_PAGE || rows.length === n) return { rows, truncated: false };
    if (rows.length >= max) return { rows: rows.slice(0, max), truncated: true };
    before = rows.at(-1).CreatedDate;
  }
}

// --- Filtering & grouping --------------------------------------------------------------------

export const id15 = (id) => String(id ?? '').slice(0, 15);

export function auditItem(row) {
  return {
    source: 'audit', id: row.Id, section: row.Section || '', action: row.Action ?? '', display: row.Display ?? '',
    modified: row.CreatedDate, by: userName(row), byId: row.CreatedById ?? null, delegate: row.DelegateUser ?? '',
    kind: auditKind(row), namespace: row.ResponsibleNamespacePrefix ?? null,
  };
}

/** Metadata items filtered by user (id), type prefix and free text. */
export function filterMeta(items, { userId = '', type = '', q = '' } = {}) {
  const needle = fold(q.trim());
  return items.filter((it) => (!userId || id15(it.byId) === id15(userId))
    && (!type || it.prefix === type)
    && (!needle || fold(`${it.name} ${it.type} ${t(it.type)} ${it.by ?? ''}`).includes(needle)));
}

export function filterAuditItems(items, { userId = '', section = '', q = '' } = {}) {
  const needle = fold(q.trim());
  return items.filter((it) => (!userId || id15(it.byId) === id15(userId))
    && (!section || (section === '-' ? !it.section : it.section === section))
    && (!needle || fold(`${it.display} ${it.action} ${it.section} ${it.by} ${it.delegate}`).includes(needle)));
}

/** [{key: prefix, label, items, created, modified}] sorted by count, then label. */
export function groupByType(items) {
  const map = new Map();
  for (const it of items) {
    if (!map.has(it.prefix)) map.set(it.prefix, { key: it.prefix, label: t(it.type), items: [], created: 0 });
    const g = map.get(it.prefix);
    g.items.push(it);
    if (it.isNew) g.created++;
  }
  return [...map.values()].map((g) => ({ ...g, count: g.items.length, modified: g.items.length - g.created }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, locale()));
}

/** [{key: section or '-', label, items, loginAs}] sorted by count. */
export function groupBySection(items) {
  const map = new Map();
  for (const it of items) {
    const key = it.section || '-';
    if (!map.has(key)) map.set(key, { key, label: it.section || t('(bölümsüz)'), items: [], loginAs: 0 });
    const g = map.get(key);
    g.items.push(it);
    if (it.kind) g.loginAs++;
  }
  return [...map.values()].map((g) => ({ ...g, count: g.items.length }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, locale()));
}

/** Per user (15-char id; name for FlexiPages without a user): metadata and audit counts. */
export function groupByUser(metaItems, auditItems) {
  const map = new Map();
  const add = (it, field) => {
    const key = it.byId ? id15(it.byId) : '';
    const label = it.by || (key ? key : t('(değiştiren bilinmiyor)'));
    if (!map.has(key)) map.set(key, { key, id: it.byId ?? '', label, metadata: 0, audit: 0 });
    const u = map.get(key);
    if (!u.id && it.byId) u.id = it.byId;
    u[field]++;
  };
  metaItems.forEach((it) => add(it, 'metadata'));
  auditItems.forEach((it) => add(it, 'audit'));
  return [...map.values()].map((u) => ({ ...u, count: u.metadata + u.audit }))
    .sort((a, b) => Number(!a.key) - Number(!b.key) || b.count - a.count || a.label.localeCompare(b.label, locale()));
}

export function summarize(metaItems, auditItems) {
  return {
    metadata: metaItems.length,
    created: metaItems.filter((i) => i.isNew).length,
    modified: metaItems.filter((i) => !i.isNew).length,
    audit: auditItems.length,
    loginAs: auditItems.filter((i) => i.kind).length,
    users: groupByUser(metaItems, auditItems).filter((u) => u.key).length,
    types: groupByType(metaItems).length,
  };
}

// --- Links -------------------------------------------------------------------------------------

/** Setup path for a component (opened with client.orgUrl). */
export function setupPath(item) {
  if (item.prefix === '0Rb') return `/lightning/setup/LightningComponentBundles/page?address=${encodeURIComponent(`/${item.id}`)}`;
  if (item.prefix === '0M0') return `/visualEditor/appBuilder.app?id=${encodeURIComponent(item.id)}`;
  return `/${item.id}`;
}

/** Toolkit deep links: [{label, hash}]. */
export function toolkitLinks(item) {
  const out = [];
  if (item.prefix === '300') out.push({ label: t('Flow\'lar'), icon: 'flow', hash: `#/flows?q=${encodeURIComponent(item.devName ?? item.name)}` });
  const wu = WHERE_USED[item.sobject];
  if (wu) out.push({ label: t('Nerede kullanılıyor'), icon: 'link', hash: `#/whereUsed?type=${wu}&id=${encodeURIComponent(item.id)}` });
  return out;
}

// --- Exports -------------------------------------------------------------------------------------

/** CSV column keys (Turkish source text); csvColumns() / csvRows() use them translated. */
export const CSV_COLUMNS = [tk('Kaynak'), tk('Tür / Bölüm'), tk('Ad / Değişiklik'), tk('Durum'), tk('Değiştiren'), tk('Tarih'), tk('İşlem'), tk('Paket')];

/** CSV header in the current language (the keys of csvRows' rows). */
export const csvColumns = () => CSV_COLUMNS.map((c) => t(c));

export function csvRows(metaItems, auditItems) {
  const row = (values) => Object.fromEntries(CSV_COLUMNS.map((c, i) => [t(c), values[i]]));
  return [
    ...metaItems.map((it) => row([
      'Metadata', t(it.type), it.name, it.isNew ? t('Yeni') : t('Değişti'), it.by ?? '', it.modified ?? '', '', it.namespace ?? '',
    ])),
    ...auditItems.map((it) => row([
      'Setup Audit Trail', it.section, it.display,
      it.kind === 'login' ? 'Login-as' : it.kind === 'delegate' ? t('Başkası adına') : '',
      it.delegate ? t('{by} (temsilci: {delegate})', { by: it.by, delegate: it.delegate }) : it.by, it.modified ?? '', it.action, it.namespace ?? '',
    ])),
  ];
}

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/**
 * package.xml for the metadata items (types and members sorted, duplicates removed).
 * @returns {{xml: string, count: number, skipped: object[]}} skipped: items without a deployable name
 */
export function buildPackageXml(items, version = API_VERSION) {
  const types = new Map();
  const skipped = [];
  for (const it of items) {
    if (!it.packageType || !it.member) { skipped.push(it); continue; }
    if (!types.has(it.packageType)) types.set(it.packageType, new Set());
    types.get(it.packageType).add(it.member);
  }
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<Package xmlns="http://soap.sforce.com/2006/04/metadata">'];
  let count = 0;
  for (const name of [...types.keys()].sort()) {
    lines.push('    <types>');
    for (const m of [...types.get(name)].sort((a, b) => a.localeCompare(b, 'en'))) { lines.push(`        <members>${xmlEscape(m)}</members>`); count++; }
    lines.push(`        <name>${name}</name>`, '    </types>');
  }
  lines.push(`    <version>${String(version).replace(/^v/, '')}</version>`, '</Package>', '');
  return { xml: lines.join('\n'), count, skipped };
}

/** Markdown table cell: no pipes or line breaks. */
export const mdCell = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();

/**
 * Readable Markdown report (Turkish), grouped by type and audit section.
 * @param {{orgName?: string, host?: string, range, userLabel?: string, meta: object[], audit: object[],
 *   generatedAt?: Date, auditPerSection?: number, notes?: string[]}} opts
 */
export function buildMarkdown({ orgName = '', host = '', range, userLabel = '', meta = [], audit = [], generatedAt = new Date(), auditPerSection = 50, notes = [] }) {
  const s = summarize(meta, audit);
  const out = [];
  out.push(orgName ? t('# Değişiklik Özeti: {org}', { org: orgName }) : t('# Değişiklik Özeti'), '');
  if (orgName || host) out.push(`- **Org:** ${[orgName, host ? `(${host})` : ''].filter(Boolean).join(' ')}`);
  out.push(t('- **Tarih aralığı:** {range}', { range: rangeLabel(range) }));
  if (userLabel) out.push(t('- **Kullanıcı:** {user}', { user: userLabel }));
  out.push(t('- **Hazırlanma:** {date}', { date: fmtDateTime(generatedAt) }), '');

  out.push(t('## Özet'), '', t('| Kaynak | Adet |'), '|---|---:|',
    t('| Metadata bileşeni | {total} ({created} yeni, {modified} değişen) |', { total: s.metadata, created: s.created, modified: s.modified }),
    s.loginAs
      ? t('| Setup Audit Trail kaydı | {n} ({loginAs} login-as / başkası adına) |', { n: s.audit, loginAs: s.loginAs })
      : t('| Setup Audit Trail kaydı | {n} |', { n: s.audit }), '');

  const types = groupByType(meta);
  if (types.length) {
    out.push(t('### Türe göre'), '');
    types.forEach((g) => out.push(g.created
      ? t('- {type}: {count} ({created} yeni)', { type: g.label, count: g.count, created: g.created })
      : `- ${g.label}: ${g.count}`));
    out.push('');
  }
  const users = groupByUser(meta, audit);
  if (users.length) {
    out.push(t('### Kullanıcıya göre'), '', t('| Kullanıcı | Metadata | Audit Trail |'), '|---|---:|---:|');
    users.forEach((u) => out.push(`| ${mdCell(u.label)} | ${u.metadata} | ${u.audit} |`));
    out.push('');
  }

  out.push(t('## Metadata değişiklikleri'), '');
  if (!types.length) out.push(t('_Bu aralıkta değişen metadata bileşeni yok._'), '');
  for (const g of types) {
    out.push(`### ${g.label} (${g.count})`, '', t('| Ad | Durum | Son değiştiren | Tarih |'), '|---|---|---|---|');
    [...g.items].sort((a, b) => a.name.localeCompare(b.name, 'en'))
      .forEach((it) => out.push(`| \`${mdCell(it.name)}\` | ${it.isNew ? t('Yeni') : t('Değişti')} | ${mdCell(it.by ?? '—')} | ${it.modified ? fmtDateTime(it.modified) : ''} |`));
    out.push('');
  }

  out.push('## Setup Audit Trail', '');
  const sections = groupBySection(audit);
  if (!sections.length) out.push(t('_Bu aralıkta Audit Trail kaydı yok._'), '');
  for (const g of sections) {
    out.push(`### ${mdCell(g.label)} (${g.count})`, '', t('| Tarih | Kullanıcı | Değişiklik |'), '|---|---|---|');
    g.items.slice(0, auditPerSection).forEach((it) => out.push(
      `| ${fmtDateTime(it.modified)} | ${mdCell(it.by)}${it.delegate ? ` ${t('(temsilci: {delegate})', { delegate: mdCell(it.delegate) })}` : ''} | ${it.kind === 'login' ? '**Login-as:** ' : ''}${mdCell(it.display)} |`));
    if (g.count > auditPerSection) out.push('', t('_… ve {n} kayıt daha (tamamı CSV\'de)._', { n: g.count - auditPerSection }));
    out.push('');
  }

  out.push('---', '', t('_Notlar: Metadata listesi her bileşenin aralıktaki son değişikliğini ve son değiştireni gösterir; "Yeni" = bileşen bu aralıkta oluşturuldu. Audit Trail kayıtları Salesforce\'ta 180 gün saklanır._'));
  notes.filter(Boolean).forEach((n) => out.push('', `_${n}_`));
  return `${out.join('\n')}\n`;
}
