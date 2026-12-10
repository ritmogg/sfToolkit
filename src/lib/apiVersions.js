// API version audit: components saved on old API versions (Apex, Visualforce, Lightning
// bundles, flows, Visualforce email templates). Pure functions (tested in Node); queries run
// through an injected `run(soql, { tooling })` so the module and tests share the same code.
// Read-only.

import { fold } from '../content/panelData.js';
import { API_VERSION } from './sfApi.js';
import { setupPath, chunkIds, inList } from './dependencies.js';
import { t, tk } from '../i18n/index.js';

/**
 * Salesforce retired API versions 7.0–20.0 (Summer '22) and 21.0–30.0 (Summer '25): calls made
 * with those versions fail. Components *saved* on them are flagged as being on a retired version.
 */
export const RETIRED_MAX = 30;
/** Three releases a year; more than this many releases behind the org's version ≈ 3+ years old. */
export const RELEASES_PER_YEAR = 3;
export const OLD_RELEASES_BEHIND = 9;
/** Version used when GET /services/data/ cannot be read. */
export const FALLBACK_VERSION = parseVersion(API_VERSION);

export const LEVELS = {
  retired: { label: tk('Emekli aralığı'), tone: 'danger' },
  old: { label: tk('@apv:Eski'), tone: 'warn' },
  current: { label: tk('Güncel'), tone: 'ok' },
  unknown: { label: tk('Sürüm yok'), tone: '' },
};
export const LEVEL_ORDER = ['retired', 'old', 'current', 'unknown'];

/** "v62.0", "62.0", 62 → 62; anything else → null. */
export function parseVersion(v) {
  if (v == null || v === '') return null;
  const m = String(v).trim().match(/^v?(\d+)(?:\.(\d+))?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

export const formatVersion = (v) => (v == null ? '—' : `${Number(v).toFixed(1)}`);

/** Highest version in the GET /services/data/ answer ([{ version: '62.0', … }]). */
export function latestVersion(list, fallback = FALLBACK_VERSION) {
  const all = (Array.isArray(list) ? list : []).map((x) => parseVersion(x?.version)).filter((x) => x != null);
  return all.length ? Math.max(...all) : fallback;
}

/** Release name for an API version: 62 = Winter '25, 63 = Spring '25, 64 = Summer '25… */
export function releaseName(v) {
  if (v == null) return '';
  const k = v - 62;
  const year = 25 + Math.floor(k / 3);
  const season = ['Winter', 'Spring', 'Summer'][((k % 3) + 3) % 3];
  return `${season} '${String(((year % 100) + 100) % 100).padStart(2, '0')}`;
}

export const versionsBehind = (v, current) => (v == null || current == null ? null : Math.max(0, current - v));

export function levelOf(v, current) {
  if (v == null) return 'unknown';
  if (v <= RETIRED_MAX) return 'retired';
  if (current != null && current - v > OLD_RELEASES_BEHIND) return 'old';
  return 'current';
}

const FROM = 'LastModifiedDate, LastModifiedBy.Name';

/** Each source loads independently; `kind: 'flow'` has its own loader. */
export const SOURCES = [
  { type: 'ApexClass', label: tk('Apex sınıfı'), tooling: true,
    query: `SELECT Id, Name, NamespacePrefix, ApiVersion, Status, LengthWithoutComments, ${FROM} FROM ApexClass ORDER BY Name` },
  { type: 'ApexTrigger', label: 'Apex trigger', tooling: true,
    query: `SELECT Id, Name, NamespacePrefix, ApiVersion, Status, TableEnumOrId, LengthWithoutComments, ${FROM} FROM ApexTrigger ORDER BY Name` },
  { type: 'ApexPage', label: tk('Visualforce sayfası'), tooling: true,
    query: `SELECT Id, Name, MasterLabel, NamespacePrefix, ApiVersion, ${FROM} FROM ApexPage ORDER BY Name` },
  { type: 'ApexComponent', label: tk('Visualforce bileşeni'), tooling: true,
    query: `SELECT Id, Name, MasterLabel, NamespacePrefix, ApiVersion, ${FROM} FROM ApexComponent ORDER BY Name` },
  { type: 'AuraDefinitionBundle', label: tk('Aura bileşeni'), tooling: true,
    query: `SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, ApiVersion, ${FROM} FROM AuraDefinitionBundle ORDER BY DeveloperName` },
  { type: 'LightningComponentBundle', label: tk('Lightning web bileşeni'), tooling: true,
    query: `SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, ApiVersion, ${FROM} FROM LightningComponentBundle ORDER BY DeveloperName` },
  { type: 'Flow', label: 'Flow', kind: 'flow' },
  // Only Visualforce email templates carry an API version.
  { type: 'EmailTemplate', label: tk('Visualforce e-posta şablonu'), tooling: false,
    query: `SELECT Id, Name, DeveloperName, NamespacePrefix, ApiVersion, TemplateType, ${FROM} FROM EmailTemplate WHERE ApiVersion != null ORDER BY Name` },
];
export const typeLabel = (type) => SOURCES.find((s) => s.type === type)?.label ?? type;

// Tooling FlowDefinition.ApiVersion is not the version's run-time API version (it follows the
// org's latest); Flow.ApiVersion is. Active versions + the latest version when it isn't active.
export const FLOW_DEF_QUERY = 'SELECT Id, DeveloperName, NamespacePrefix, ActiveVersionId, LatestVersionId FROM FlowDefinition';
const FLOW_FIELDS = `Id, DefinitionId, MasterLabel, VersionNumber, Status, ApiVersion, ProcessType, ${FROM}`;
export const FLOW_ACTIVE_QUERY = `SELECT ${FLOW_FIELDS} FROM Flow WHERE Status = 'Active'`;
export const flowVersionQueries = (ids) => chunkIds(ids).map((c) => `SELECT ${FLOW_FIELDS} FROM Flow WHERE Id IN (${inList(c)})`);

/** Setup / builder path for a row (null when there is no reliable page). */
export function rowPath(type, id) {
  if (!id) return null;
  if (type === 'AuraDefinitionBundle' || type === 'LightningComponentBundle') {
    return `/lightning/setup/LightningComponentBundles/page?address=${encodeURIComponent(`/${id}`)}`;
  }
  return setupPath(type, id);
}

/** One row per component of a simple source. */
export function toRow(type, r, current) {
  const version = parseVersion(r.ApiVersion);
  const detail = type === 'ApexTrigger' ? r.TableEnumOrId
    : type === 'EmailTemplate' ? r.DeveloperName
      : (r.MasterLabel && r.MasterLabel !== (r.Name ?? r.DeveloperName) ? r.MasterLabel : '');
  return {
    key: `${type}:${r.Id}`, type, id: r.Id, name: r.Name ?? r.DeveloperName ?? r.Id, detail: detail ?? '',
    namespace: r.NamespacePrefix || '', version, behind: versionsBehind(version, current), level: levelOf(version, current),
    status: r.Status ?? '', length: r.LengthWithoutComments ?? null,
    lastModified: r.LastModifiedDate ?? null, lastModifiedBy: r.LastModifiedBy?.Name ?? '', path: rowPath(type, r.Id),
  };
}

/** Flow rows: the active version and, when different, the latest version of each definition. */
export function flowRows(defs, versions, current) {
  const byId = new Map((versions ?? []).map((v) => [v.Id, v]));
  const rows = [];
  for (const d of defs ?? []) {
    const add = (vid, which) => {
      const v = byId.get(vid);
      if (!v) return;
      const version = parseVersion(v.ApiVersion);
      rows.push({
        key: `Flow:${v.Id}`, type: 'Flow', id: v.Id, name: d.DeveloperName, detail: v.MasterLabel ?? '', namespace: d.NamespacePrefix || '',
        version, behind: versionsBehind(version, current), level: levelOf(version, current),
        status: which, flowVersion: v.VersionNumber ?? null, processType: v.ProcessType === 'Workflow' ? 'Process Builder' : v.ProcessType ?? '', length: null,
        lastModified: v.LastModifiedDate ?? null, lastModifiedBy: v.LastModifiedBy?.Name ?? '', path: rowPath('Flow', v.Id),
      });
    };
    if (d.ActiveVersionId) add(d.ActiveVersionId, 'active');
    if (d.LatestVersionId && d.LatestVersionId !== d.ActiveVersionId) add(d.LatestVersionId, 'latest');
  }
  return rows;
}

/** Loads one source: `run(soql, { tooling })` → records. */
export async function loadSource(source, run, current) {
  if (source.kind === 'flow') {
    const [defs, active] = await Promise.all([run(FLOW_DEF_QUERY, { tooling: true }), run(FLOW_ACTIVE_QUERY, { tooling: true })]);
    const have = new Set(active.map((v) => v.Id));
    const missing = [...new Set(defs.map((d) => d.LatestVersionId).filter((id) => id && !have.has(id)))];
    const latest = (await Promise.all(flowVersionQueries(missing).map((q) => run(q, { tooling: true })))).flat();
    return flowRows(defs, [...active, ...latest], current);
  }
  const recs = await run(source.query, { tooling: source.tooling });
  return recs.map((r) => toRow(source.type, r, current));
}

/** Oldest first; same version by type order, then name. */
export function sortRows(rows) {
  const order = new Map(SOURCES.map((s, i) => [s.type, i]));
  return [...rows].sort((a, b) => (a.version ?? Infinity) - (b.version ?? Infinity)
    || (order.get(a.type) ?? 99) - (order.get(b.type) ?? 99)
    || String(a.name).localeCompare(String(b.name)));
}

/** Managed-package components are hidden unless `managed` is on. */
export const scopeRows = (rows, { managed = false } = {}) => (managed ? rows : rows.filter((r) => !r.namespace));

export function filterRows(rows, { type = '', level = '', q = '', managed = false } = {}) {
  const needle = fold(q.trim());
  return scopeRows(rows, { managed }).filter((r) => (!type || r.type === type) && (!level || r.level === level)
    && (!needle || fold([r.name, r.detail, r.namespace, r.lastModifiedBy, formatVersion(r.version)].join(' ')).includes(needle)));
}

/** Totals per level, per type and per version (for tiles, breakdown and the chart). */
export function summarize(rows) {
  const zero = () => ({ total: 0, retired: 0, old: 0, current: 0, unknown: 0 });
  const totals = zero();
  const types = new Map();
  const versions = new Map();
  for (const r of rows) {
    totals.total++; totals[r.level]++;
    const ty = types.get(r.type) ?? { type: r.type, ...zero(), min: null };
    ty.total++; ty[r.level]++;
    if (r.version != null && (ty.min == null || r.version < ty.min)) ty.min = r.version;
    types.set(r.type, ty);
    if (r.version != null) {
      const v = versions.get(r.version) ?? { version: r.version, count: 0, level: r.level };
      v.count++;
      versions.set(r.version, v);
    }
  }
  const order = SOURCES.map((s) => s.type);
  return {
    totals,
    byType: [...types.values()].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)),
    byVersion: [...versions.values()].sort((a, b) => a.version - b.version),
  };
}

export const statusLabel = (r) => (r.type === 'Flow'
  ? (r.status === 'active' ? t('Aktif sürüm {n}', { n: r.flowVersion ?? '?' }) : t('En yeni sürüm {n} (pasif)', { n: r.flowVersion ?? '?' }))
  : r.status === 'Active' ? t('Aktif') : r.status === 'Inactive' ? t('Pasif') : r.status === 'Deleted' ? t('Silinmiş') : r.status);

export const CSV_COLUMNS = [tk('Tür'), tk('Ad'), tk('Açıklama'), 'Namespace', tk('API sürümü'), tk('Kaç sürüm geride'), tk('Durum'), tk('Seviye'), tk('Son değişiklik'), tk('Değiştiren'), 'Id'];
export const csvColumns = () => CSV_COLUMNS.map((c) => t(c));

export function csvRows(rows) {
  const cols = csvColumns();
  return rows.map((r) => Object.fromEntries([
    t(typeLabel(r.type)), r.name, r.detail, r.namespace, formatVersion(r.version), r.behind ?? '', statusLabel(r),
    t(LEVELS[r.level].label), r.lastModified ?? '', r.lastModifiedBy, r.id,
  ].map((v, i) => [cols[i], v == null ? '' : String(v)])));
}
