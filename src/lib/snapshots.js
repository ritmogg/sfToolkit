// "Org Fotoğrafı": metadata snapshots of an org (type, name, id, last change and a few cheap
// content attributes per component) and diffs between two snapshots — of the same org over
// time, or of two orgs matched by type + name ("sandbox sapması"). Pure except takeSnapshot,
// which only runs GET queries through the client. Storage lives in snapshotStore.js.

import { CS_TYPES, describeRecord, chunk, lastModified } from './changeSet.js';
import { escapeSoql, mapLimit } from './sfApi.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';

export const KEEP_PER_ORG = 30;
export const STALE_HOURS = 24;
export const TYPE_LIMIT = 5000;
export const CONCURRENCY = 6;
/** Strings longer than this are stored as a hash (labels, e-mail subjects, error messages…). */
export const HASH_OVER = 80;

/**
 * Cheap content attributes per id prefix: fields read in the same list query.
 * Paths with a dot are relationship fields (stored under the full path).
 * Formulas, field types and permissions need one call per component, so they are left out.
 */
export const SNAPSHOT_ATTRS = {
  '01p': ['BodyCrc', 'LengthWithoutComments', 'ApiVersion', 'Status'],
  '01q': ['BodyCrc', 'LengthWithoutComments', 'ApiVersion', 'Status'],
  '066': ['ApiVersion'],
  '099': ['ApiVersion'],
  '081': ['ContentType', 'BodyLength', 'CacheControl'],
  300: ['ActiveVersion.VersionNumber', 'LatestVersion.VersionNumber'],
  '03d': ['Active', 'ErrorMessage', 'ErrorDisplayField'],
  '00X': ['TemplateType', 'IsActive', 'Subject'],
  101: ['Value', 'Category', 'IsProtected'],
  '0Rb': ['ApiVersion', 'IsExposed'],
  '0M0': ['Type'],
  '01I': ['SharingModel'],
  '012': ['IsActive'],
  '00G': ['Type'],
  '0PG': ['Status'],
  '0rp': ['EndpointUrl', 'IsActive'],
  '0XA': ['Endpoint', 'NamedCredentialType'],
  '0pt': ['AuthenticationProtocol'],
};

/** Types beyond the change set table that are cheap to list. */
export const EXTRA_SNAPSHOT_TYPES = {
  '00e': { label: tk('Profil'), sobject: 'Profile', name: 'Name', ns: false },
  '01Q': { label: tk('Workflow Kuralı'), sobject: 'WorkflowRule', tooling: true, name: 'Name', parent: 'TableEnumOrId' },
  '0rp': { label: tk('Remote Site'), sobject: 'RemoteProxy', tooling: true, name: 'SiteName' },
  '0XA': { label: tk('Named Credential'), sobject: 'NamedCredential', tooling: true, name: 'DeveloperName' },
  '0pt': { label: tk('External Credential'), sobject: 'ExternalCredential', tooling: true, name: 'DeveloperName' },
};

export const SNAPSHOT_TYPES = { ...CS_TYPES, ...EXTRA_SNAPSHOT_TYPES };

/** Same filters as the change report: profile-owned permission sets are profiles. */
const EXTRA_WHERE = { '0PS': 'IsOwnedByProfile = false' };

export const ATTR_LABELS = {
  BodyCrc: tk('Kod (CRC)'), LengthWithoutComments: tk('Kod uzunluğu'), ApiVersion: tk('API sürümü'), Status: tk('Durum'),
  ContentType: tk('İçerik türü'), BodyLength: tk('Boyut'), CacheControl: tk('Önbellek'),
  'ActiveVersion.VersionNumber': tk('Aktif sürüm'), 'LatestVersion.VersionNumber': tk('Son sürüm'),
  Active: tk('Aktif'), ErrorMessage: tk('Hata mesajı'), ErrorDisplayField: tk('Hata alanı'),
  TemplateType: tk('Şablon türü'), IsActive: tk('Aktif'), Subject: tk('Konu'), Value: tk('Değer'), Category: tk('Kategori'), IsProtected: tk('Korumalı'),
  IsExposed: tk('Dışa açık'), Type: tk('Tür'), SharingModel: tk('Paylaşım modeli'), EndpointUrl: tk('Adres'), Endpoint: tk('Adres'),
  NamedCredentialType: tk('Tür'), AuthenticationProtocol: tk('Kimlik doğrulama'),
  modified: tk('Son değişiklik'), by: tk('Değiştiren'), id: tk('Kayıt Id (yeniden oluşturulmuş)'),
};
export const attrLabel = (k) => (ATTR_LABELS[k] ? t(ATTR_LABELS[k]) : k);
/** Translated label of a snapshot type prefix. */
export const typeLabelOf = (prefix, types = SNAPSHOT_TYPES) => (types[prefix]?.label ? t(types[prefix].label) : prefix);

const pick = (rec, path) => path.split('.').reduce((v, k) => v?.[k], rec);
const quoted = (values) => values.map((v) => `'${escapeSoql(v)}'`).join(',');

// --- Hashing / values ------------------------------------------------------------------------

/** FNV-1a 32-bit, hex. Enough to tell "changed" apart; not a security hash. */
export function hashText(s) {
  let h = 0x811c9dc5;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Stored attribute value: null for empty, long strings as "#hash·length". */
export function attrValue(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string' && v.length > HASH_OVER) return `#${hashText(v)}·${v.length}`;
  return v;
}

export const isHashed = (v) => typeof v === 'string' && /^#[0-9a-f]{8}·\d+$/.test(v);

/** Display text for a stored attribute value. */
export function showValue(v) {
  if (v === null || v === undefined) return '—';
  if (isHashed(v)) return t('(uzun metin, {n} karakter)', { n: v.split('·')[1] });
  if (v === true) return t('Evet');
  if (v === false) return t('Hayır');
  return String(v);
}

// --- Queries ------------------------------------------------------------------------------

export function snapshotSelect(prefix, ty) {
  const fields = ['Id', ty.name, 'LastModifiedDate'];
  if (!ty.noBy) fields.push('LastModifiedBy.Name');
  if (ty.ns !== false) fields.push('NamespacePrefix');
  if (ty.parent) fields.push(ty.parent);
  if (ty.latest) fields.push(`${ty.latest}.LastModifiedDate`, `${ty.latest}.LastModifiedBy.Name`);
  for (const a of SNAPSHOT_ATTRS[prefix] ?? []) if (!fields.includes(a)) fields.push(a);
  return fields.join(', ');
}

export function snapshotQuery(prefix, ty, { hideManaged = true, limit = TYPE_LIMIT } = {}) {
  const where = [];
  if (hideManaged && ty.ns !== false) where.push('NamespacePrefix = null');
  if (EXTRA_WHERE[prefix]) where.push(EXTRA_WHERE[prefix]);
  return `SELECT ${snapshotSelect(prefix, ty)} FROM ${ty.sobject}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY Id LIMIT ${limit + 1}`;
}

/** Compact snapshot item from a queried record. */
export function toSnapshotItem(prefix, ty, rec, entities = new Map()) {
  const attrs = {};
  for (const a of SNAPSHOT_ATTRS[prefix] ?? []) attrs[a] = attrValue(pick(rec, a));
  const last = lastModified(ty, rec);
  const base = { prefix, id: rec.Id, modified: last.modified ?? null, by: last.by ?? null, attrs };
  // Tooling returns no name for some records (e.g. custom object tabs): keep them, keyed by id.
  if (!ty.entity && (pick(rec, ty.name) === null || pick(rec, ty.name) === undefined || pick(rec, ty.name) === '')) {
    return { ...base, name: `(adsız) ${rec.Id}`, unnamed: true }; // i18n-ignore: stored snapshot data (matched by name)
  }
  return { ...base, name: describeRecord(ty, rec, entities).name };
}

/** Item match key: type + case-insensitive name. */
export const itemKey = (it) => `${it.prefix}|${String(it.name).toLowerCase()}`;

/** QualifiedApiName for 01I ids, cached across types of one snapshot run. */
async function resolveEntities(client, values, cache) {
  const ids = [...new Set(values.filter((v) => /^01I/.test(v ?? '') && !cache.has(v)))];
  for (const part of chunk(ids)) {
    const recs = await client.toolingQuery(`SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE DurableId IN (${quoted(part)})`);
    recs.forEach((r) => cache.set(r.DurableId, r.QualifiedApiName));
    part.forEach((id) => { if (!cache.has(id) && cache.has(id.slice(0, 15))) cache.set(id, cache.get(id.slice(0, 15))); });
  }
  return cache;
}

/**
 * Lists every supported type (each one fails on its own, at most `concurrency` queries in flight).
 * @returns {Promise<{items: object[], errors: {prefix, type, message}[], truncated: string[], types: string[]}>}
 */
export async function takeSnapshot(client, { hideManaged = true, concurrency = CONCURRENCY, limit = TYPE_LIMIT, onProgress, types = SNAPSHOT_TYPES } = {}) {
  const entries = Object.entries(types);
  const items = [];
  const errors = [];
  const truncated = [];
  const ok = [];
  const cache = new Map();
  let done = 0;
  onProgress?.(0, entries.length, '');
  await mapLimit(entries, concurrency, async ([prefix, ty]) => {
    try {
      const soql = snapshotQuery(prefix, ty, { hideManaged, limit });
      let recs = ty.tooling ? await client.toolingQuery(soql) : await client.query(soql);
      if (recs.length > limit) { truncated.push(prefix); recs = recs.slice(0, limit); }
      const parents = ty.entity ? recs.map((r) => r.Id) : ty.parent ? recs.map((r) => pick(r, ty.parent)) : [];
      if (parents.length) await resolveEntities(client, parents, cache);
      recs.forEach((r) => items.push(toSnapshotItem(prefix, ty, r, cache)));
      ok.push(prefix);
    } catch (err) {
      errors.push({ prefix, type: ty.label, message: err.message });
    } finally {
      onProgress?.(++done, entries.length, ty.label);
    }
  });
  items.sort((a, b) => a.prefix.localeCompare(b.prefix) || a.name.localeCompare(b.name, 'en'));
  return { items, errors, truncated, types: ok.sort() };
}

/** Snapshot record (meta + items) ready to store. */
export function buildSnapshot({ org = {}, apiHost = '', env = '', takenAt = new Date(), hideManaged = true, result, id } = {}) {
  const at = new Date(takenAt).toISOString();
  return {
    id: id ?? `${org.Id ?? 'org'}-${Date.parse(at)}`,
    orgId: org.Id ?? '',
    orgName: org.Name ?? '',
    apiHost,
    env,
    takenAt: at,
    options: { hideManaged },
    types: result.types,
    errors: result.errors,
    truncated: result.truncated,
    count: result.items.length,
    items: result.items,
  };
}

/** Meta part of a snapshot (everything except items) plus its serialized size. */
export function snapshotMeta(snap) {
  const { items, ...meta } = snap;
  return { ...meta, size: approxSize(snap) };
}

/** UTF-8 byte length of the JSON form. */
export function approxSize(value) {
  const s = JSON.stringify(value);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c < 0xdc00 ? (i++, 4) : 3;
  }
  return n;
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toLocaleString(locale(), { maximumFractionDigits: 1 })} KB`;
  return `${(n / 1024 / 1024).toLocaleString(locale(), { maximumFractionDigits: 1 })} MB`;
}

/** Ids of snapshots to drop so that each org keeps its newest `keep`. */
export function pruneIds(metas, keep = KEEP_PER_ORG) {
  const byOrg = new Map();
  for (const m of metas) {
    if (!byOrg.has(m.orgId)) byOrg.set(m.orgId, []);
    byOrg.get(m.orgId).push(m);
  }
  const out = [];
  for (const list of byOrg.values()) {
    list.sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt));
    out.push(...list.slice(keep).map((m) => m.id));
  }
  return out;
}

/** Newest snapshot meta of an org (15/18-char id insensitive), or null. */
export function latestFor(metas, orgId) {
  const id = String(orgId ?? '').slice(0, 15);
  return metas.filter((m) => String(m.orgId).slice(0, 15) === id)
    .sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt))[0] ?? null;
}

/** True when the org has no snapshot or the newest one is older than `hours`. */
export function isStale(meta, now = new Date(), hours = STALE_HOURS) {
  if (!meta) return true;
  return now.getTime() - Date.parse(meta.takenAt) > hours * 3600000;
}

/** "3 saat önce", "2 gün önce"… */
export function ageText(iso, now = new Date()) {
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return t('az önce');
  if (min < 60) return t('{n} dakika önce', { n: min });
  const hr = Math.round(min / 60);
  if (hr < 24) return t('{n} saat önce', { n: hr });
  return t('{n} gün önce', { n: Math.round(hr / 24) });
}

/** [{prefix, label, count}] sorted by count. */
export function typeCounts(items, types = SNAPSHOT_TYPES) {
  const map = new Map();
  for (const it of items) map.set(it.prefix, (map.get(it.prefix) ?? 0) + 1);
  return [...map].map(([prefix, count]) => ({ prefix, label: typeLabelOf(prefix, types), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, locale()));
}

// --- Diff ------------------------------------------------------------------------------------

const same = (x, y) => (x ?? null) === (y ?? null);

/**
 * Between two orgs some attributes mean something else: flow version numbers grow independently,
 * so only "has an active version" is compared; null = not compared across orgs.
 */
export const CROSS_ORG_ATTRS = {
  'ActiveVersion.VersionNumber': { field: 'flowActive', label: tk('Aktif sürümü var'), map: (v) => v !== null && v !== undefined },
  'LatestVersion.VersionNumber': null,
};

function comparableAttrs(it, cross) {
  const out = {};
  for (const [k, v] of Object.entries(it.attrs ?? {})) {
    if (!cross || !(k in CROSS_ORG_ATTRS)) { out[k] = { label: attrLabel(k), value: v }; continue; }
    const m = CROSS_ORG_ATTRS[k];
    if (m) out[m.field] = { label: t(m.label), value: m.map(v) };
  }
  return out;
}

/**
 * Differences from snapshot `a` (before / left) to `b` (after / right).
 * crossOrg (default: different org ids): ids, dates and users always differ between orgs, so only
 * content attributes are compared and components without such attributes count as "exists".
 * Types that failed or were not listed in either snapshot are skipped (else all would look removed).
 * @returns {{rows: object[], summary: {added, removed, changed, same, exists}, skipped: string[], truncated: string[], crossOrg: boolean, optionsDiffer: boolean}}
 */
export function diffSnapshots(a, b, { crossOrg, types = SNAPSHOT_TYPES } = {}) {
  const cross = crossOrg ?? String(a.orgId ?? '').slice(0, 15) !== String(b.orgId ?? '').slice(0, 15);
  const listed = (s) => new Set(s.types ?? [...new Set((s.items ?? []).map((i) => i.prefix))]);
  const la = listed(a);
  const lb = listed(b);
  const both = new Set([...la].filter((p) => lb.has(p)));
  const skipped = [...new Set([...la, ...lb])].filter((p) => !both.has(p)).sort();
  const truncated = [...new Set([...(a.truncated ?? []), ...(b.truncated ?? [])])].filter((p) => both.has(p)).sort();

  // Same-named components (e.g. license-specific profiles) get "#2", "#3"… in id order.
  // Unnamed ones only match by id, which means nothing across orgs: left out there.
  let unnamed = 0;
  const index = (s) => {
    const m = new Map();
    const items = [...(s.items ?? [])].filter((it) => both.has(it.prefix)).sort((p, q) => String(p.id).localeCompare(String(q.id)));
    for (const it of items) {
      if (cross && it.unnamed) { unnamed++; continue; }
      let key = itemKey(it);
      for (let i = 2; m.has(key); i++) key = `${itemKey(it)}#${i}`;
      m.set(key, it);
    }
    return m;
  };
  const ia = index(a);
  const ib = index(b);
  const rows = [];
  const summary = { added: 0, removed: 0, changed: 0, same: 0, exists: 0 };
  const base = (it) => ({ key: itemKey(it), prefix: it.prefix, type: typeLabelOf(it.prefix, types), name: it.name });

  for (const [key, x] of ia) {
    const y = ib.get(key);
    if (!y) {
      rows.push({ ...base(x), status: 'removed', before: x, after: null, changes: [] });
      summary.removed++;
      continue;
    }
    const changes = [];
    const ca = comparableAttrs(x, cross);
    const cb = comparableAttrs(y, cross);
    const attrKeys = Object.keys(ca).filter((k) => k in cb);
    for (const k of attrKeys) if (!same(ca[k].value, cb[k].value)) changes.push({ field: k, label: ca[k].label, before: ca[k].value, after: cb[k].value });
    if (!cross) {
      if (!same(x.id, y.id)) changes.push({ field: 'id', label: attrLabel('id'), before: x.id, after: y.id });
      if (!same(x.modified, y.modified)) changes.push({ field: 'modified', label: attrLabel('modified'), before: x.modified, after: y.modified });
      if (!same(x.by, y.by) && !same(x.modified, y.modified)) changes.push({ field: 'by', label: attrLabel('by'), before: x.by, after: y.by });
    }
    let status = changes.length ? 'changed' : 'same';
    if (cross && !attrKeys.length) status = 'exists';
    summary[status]++;
    rows.push({ ...base(y), status, before: x, after: y, changes });
  }
  for (const [key, y] of ib) {
    if (ia.has(key)) continue;
    rows.push({ ...base(y), status: 'added', before: null, after: y, changes: [] });
    summary.added++;
  }
  const order = { added: 0, removed: 1, changed: 2, exists: 3, same: 4 };
  rows.sort((p, q) => order[p.status] - order[q.status] || p.type.localeCompare(q.type, locale()) || p.name.localeCompare(q.name, 'en'));
  const optionsDiffer = Boolean(a.options && b.options && a.options.hideManaged !== b.options.hideManaged);
  return { rows, summary, skipped, truncated, crossOrg: cross, optionsDiffer, unnamed };
}

/** Rows with a difference (added / removed / changed). */
export const isDifference = (r) => r.status === 'added' || r.status === 'removed' || r.status === 'changed';

/** Filters diff rows by status ('' = differences only, 'all' = everything), type prefix and text. */
export function filterDiff(rows, { status = '', prefix = '', q = '' } = {}) {
  const needle = fold(q.trim());
  return rows.filter((r) => (status === 'all' ? true : status ? r.status === status : isDifference(r))
    && (!prefix || r.prefix === prefix)
    && (!needle || fold(`${r.name} ${r.type} ${r.after?.by ?? r.before?.by ?? ''}`).includes(needle)));
}

/** "Konu: A → B; Aktif: Evet → Hayır" */
export function changeText(changes) {
  return changes.map((c) => `${c.label}: ${showValue(c.before)} → ${showValue(c.after)}`).join('; ');
}

/** Status labels; cross-org labels name the side the component exists on. */
export function statusLabel(status, { crossOrg = false, left = 'A', right = 'B' } = {}) {
  if (crossOrg) {
    return {
      added: () => t('Yalnızca {org}', { org: right }), removed: () => t('Yalnızca {org}', { org: left }),
      changed: () => t('Farklı'), same: () => t('Aynı'), exists: () => t('İkisinde de var'),
    }[status]?.() ?? status;
  }
  return { added: () => t('Eklendi'), removed: () => t('Silindi'), changed: () => t('Değişti'), same: () => t('Aynı'), exists: () => t('Var') }[status]?.() ?? status;
}

export const STATUS_TONE = { added: 'ok', removed: 'danger', changed: 'warn', same: '', exists: 'info' };

// --- Exports --------------------------------------------------------------------------------

export const DIFF_CSV_COLUMNS = [tk('Durum'), tk('Tür'), tk('Ad'), tk('Değişenler'), tk('Önce: son değişiklik'), tk('Önce: değiştiren'), tk('Sonra: son değişiklik'), tk('Sonra: değiştiren')];

/** CSV header in the current language (the keys of diffCsvRows' rows). */
export const diffCsvColumns = () => DIFF_CSV_COLUMNS.map((c) => t(c));

export function diffCsvRows(rows, opts = {}) {
  return rows.map((r) => Object.fromEntries(DIFF_CSV_COLUMNS.map((c, i) => [t(c), [
    statusLabel(r.status, opts), r.type, r.name, changeText(r.changes),
    r.before?.modified ?? '', r.before?.by ?? '', r.after?.modified ?? '', r.after?.by ?? '',
  ][i]])));
}

const mdCell = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');
export const fmtDateTime = (d) => { const x = new Date(d); return `${pad(x.getDate())}.${pad(x.getMonth() + 1)}.${x.getFullYear()} ${pad(x.getHours())}:${pad(x.getMinutes())}`; };

/** Readable Markdown report of a diff (differences only). */
export function diffMarkdown(diff, { left = 'A', right = 'B', generatedAt = new Date(), types = SNAPSHOT_TYPES } = {}) {
  const opts = { crossOrg: diff.crossOrg, left, right };
  const s = diff.summary;
  const out = [`# ${diff.crossOrg ? t('Org sapması') : t('Org fotoğrafı farkı')}`, ''];
  out.push(t('- **Önce / sol:** {name}', { name: left }), t('- **Sonra / sağ:** {name}', { name: right }), t('- **Hazırlanma:** {date}', { date: fmtDateTime(generatedAt) }), '');
  out.push(t('| Durum | Adet |'), '|---|---:|',
    `| ${statusLabel('added', opts)} | ${s.added} |`,
    `| ${statusLabel('removed', opts)} | ${s.removed} |`,
    `| ${statusLabel('changed', opts)} | ${s.changed} |`,
    `| ${statusLabel('same', opts)} | ${s.same} |`);
  if (diff.crossOrg) out.push(`| ${t('{status} (içerik karşılaştırılamadı)', { status: statusLabel('exists', opts) })} | ${s.exists} |`);
  out.push('');
  for (const status of ['added', 'removed', 'changed']) {
    const list = diff.rows.filter((r) => r.status === status);
    if (!list.length) continue;
    out.push(`## ${statusLabel(status, opts)} (${list.length})`, '');
    if (status === 'changed') {
      out.push(t('| Tür | Ad | Değişenler |'), '|---|---|---|');
      list.forEach((r) => out.push(`| ${mdCell(r.type)} | \`${mdCell(r.name)}\` | ${mdCell(changeText(r.changes))} |`));
    } else {
      out.push(t('| Tür | Ad | Son değişiklik |'), '|---|---|---|');
      list.forEach((r) => {
        const it = r.after ?? r.before;
        out.push(`| ${mdCell(r.type)} | \`${mdCell(r.name)}\` | ${it.modified ? `${fmtDateTime(it.modified)}${it.by ? ` · ${mdCell(it.by)}` : ''}` : ''} |`);
      });
    }
    out.push('');
  }
  if (!s.added && !s.removed && !s.changed) out.push(t('_Fark yok._'), '');
  const label = (p) => typeLabelOf(p, types);
  if (diff.skipped.length) out.push(t('_Karşılaştırılmayan türler (bir tarafta alınamadı): {types}._', { types: diff.skipped.map(label).join(', ') }), '');
  if (diff.truncated.length) out.push(t('_Kesilmiş türler ({limit} kayıt üstü, eklenen/silinen eksik olabilir): {types}._', { limit: TYPE_LIMIT, types: diff.truncated.map(label).join(', ') }), '');
  out.push(t('_İçerik karşılaştırması ucuz alanlarla yapılır (Apex CRC/uzunluk, flow sürüm numaraları, validation rule mesajı…); formül ve yetki içerikleri karşılaştırılmaz._'));
  return `${out.join('\n')}\n`;
}
