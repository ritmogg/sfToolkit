// Flow maintenance (İstisna 5): delete old inactive flow versions, bulk activate / deactivate.
// Pure helpers plus thin async writers; every write goes through toolingWrite.

import { escapeSoql, mapLimit } from './sfApi.js';
import { toolingWrite } from './toolingWrite.js';
import { t, tk } from '../i18n/index.js';

/** Version statuses that may be deleted. The active version is never deletable. */
export const DELETABLE_STATUSES = new Set(['Obsolete', 'Draft', 'InvalidDraft']);
export const DEFAULT_KEEP = 2;
export const WRITE_CONCURRENCY = 4;

const fold = (s) => String(s ?? '').toLocaleLowerCase('tr').replace(/ı/g, 'i'); // i18n-ignore (search fold)

// Managed-package flows are excluded: their versions cannot be deleted from the subscriber org.
export const DEFINITIONS_SOQL = `SELECT Id, DeveloperName, MasterLabel, ActiveVersionId, LatestVersionId, LastModifiedDate
  FROM FlowDefinition WHERE NamespacePrefix = null`;
export const VERSIONS_SOQL = `SELECT Id, DefinitionId, VersionNumber, Status, MasterLabel, ProcessType, LastModifiedDate, LastModifiedBy.Name
  FROM Flow WHERE Definition.NamespacePrefix = null`;

/** Loads every non-managed flow with its versions (query pages are followed by the client). */
export async function loadFlows(client) {
  const [defs, versions] = await Promise.all([client.toolingQuery(DEFINITIONS_SOQL), client.toolingQuery(VERSIONS_SOQL)]);
  return groupFlows(defs, versions);
}

/**
 * Joins FlowDefinition rows with their Flow versions.
 * @returns {object[]} flows with `versions` sorted newest first
 */
export function groupFlows(definitions, versions) {
  const byDef = new Map();
  for (const v of versions) {
    if (!byDef.has(v.DefinitionId)) byDef.set(v.DefinitionId, []);
    byDef.get(v.DefinitionId).push({
      id: v.Id,
      number: v.VersionNumber,
      status: v.Status,
      label: v.MasterLabel ?? '',
      processType: v.ProcessType ?? '',
      lastModified: v.LastModifiedDate ?? null,
      lastModifiedBy: v.LastModifiedBy?.Name ?? '',
    });
  }
  return definitions.map((d) => {
    const list = (byDef.get(d.Id) ?? []).sort((a, b) => b.number - a.number);
    const active = list.find((v) => v.id === d.ActiveVersionId) ?? null;
    const latest = list.find((v) => v.id === d.LatestVersionId) ?? list[0] ?? null;
    const flow = {
      id: d.Id,
      developerName: d.DeveloperName,
      label: d.MasterLabel || latest?.label || d.DeveloperName,
      processType: latest?.processType ?? '',
      activeVersionId: d.ActiveVersionId ?? null,
      activeNumber: active?.number ?? null,
      latestNumber: latest?.number ?? null,
      latestStatus: latest?.status ?? null,
      lastModified: d.LastModifiedDate ?? latest?.lastModified ?? null,
      versions: list,
    };
    flow.total = list.length;
    flow.deletable = guardSelection(flow, list).length; // the last remaining version never counts
    return flow;
  });
}

/** True for inactive versions (Obsolete / Draft / InvalidDraft) that are not the flow's active version. */
export function isDeletable(flow, version) {
  return Boolean(version) && DELETABLE_STATUSES.has(version.status) && version.id !== flow.activeVersionId;
}

export function filterFlows(flows, { q = '', minVersions = 0, onlyDeletable = false } = {}) {
  const term = fold(q.trim());
  return flows.filter((f) =>
    (!term || fold(`${f.label} ${f.developerName}`).includes(term))
    && f.total >= (Number(minVersions) || 0)
    && (!onlyDeletable || f.deletable > 0));
}

/**
 * Versions to delete under the rule "keep the active version and the newest `keep` inactive ones".
 * Never returns the active version, and never every version of a flow (the newest one always stays).
 */
export function versionsToDelete(flow, keep = DEFAULT_KEEP) {
  const k = Math.max(0, Math.floor(Number(keep) || 0));
  const inactive = flow.versions.filter((v) => isDeletable(flow, v)).sort((a, b) => b.number - a.number);
  return guardSelection(flow, inactive.slice(k));
}

/** Drops anything that must not be deleted from a hand-picked selection (single-flow drawer). */
export function guardSelection(flow, versions) {
  const ok = versions.filter((v) => isDeletable(flow, v));
  if (ok.length && ok.length >= flow.versions.length) {
    // Deleting every version would remove the flow itself; keep the newest.
    const newest = Math.max(...flow.versions.map((v) => v.number));
    return ok.filter((v) => v.number !== newest);
  }
  return ok;
}

/** Flat deletion plan [{flow, version}] for several flows. */
export function deletionPlan(flows, keep = DEFAULT_KEEP) {
  return flows.flatMap((flow) => versionsToDelete(flow, keep).map((version) => ({ flow, version })));
}

/**
 * Activation plan. mode 'activate' = latest version becomes active, 'deactivate' = activeVersionNumber 0.
 * @returns {{items: {flow, from: number|null, to: number}[], skipped: {flow, reason: string}[]}}
 */
export function activationPlan(flows, mode) {
  const items = [];
  const skipped = [];
  for (const flow of flows) {
    if (mode === 'deactivate') {
      if (flow.activeNumber == null) skipped.push({ flow, reason: t('Zaten pasif') });
      else items.push({ flow, from: flow.activeNumber, to: 0 });
    } else if (mode === 'activate') {
      if (flow.latestNumber == null) skipped.push({ flow, reason: t('Versiyon yok') });
      else if (flow.activeNumber === flow.latestNumber) skipped.push({ flow, reason: t('En son versiyon zaten aktif') });
      else items.push({ flow, from: flow.activeNumber, to: flow.latestNumber });
    } else {
      throw new Error(t('Bilinmeyen işlem: {mode}', { mode }));
    }
  }
  return { items, skipped };
}

/** Request body for PATCH FlowDefinition (verified on a real org: 0 deactivates). */
export const activationBody = (versionNumber) => ({ Metadata: { activeVersionNumber: versionNumber } });

/** Current Status of the given versions, re-read right before deleting. */
async function currentStatuses(client, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await client.toolingQuery(`SELECT Id, Status, Definition.ActiveVersionId FROM Flow WHERE Id IN ('${part.map(escapeSoql).join("','")}')`);
    for (const r of rows) out.set(r.Id, { status: r.Status, activeVersionId: r.Definition?.ActiveVersionId ?? null });
  }
  return out;
}

/** Fetches full metadata of each version for a JSON backup. */
export async function backupVersions(client, items, { concurrency = WRITE_CONCURRENCY, onProgress } = {}) {
  let done = 0;
  const versions = [];
  const failed = new Map();
  await mapLimit(items, concurrency, async ({ flow, version }) => {
    try {
      const rec = await client.toolingRecord('Flow', version.id);
      versions.push({
        flow: flow.developerName, definitionId: flow.id, versionId: version.id, versionNumber: version.number,
        status: version.status, fullName: rec.FullName ?? null, metadata: rec.Metadata,
      });
    } catch (err) {
      failed.set(version.id, err.message);
    }
    onProgress?.(++done, items.length);
  });
  versions.sort((a, b) => a.flow.localeCompare(b.flow) || a.versionNumber - b.versionNumber);
  return { versions, failed };
}

/**
 * Deletes flow versions a few at a time and keeps going past failures (e.g. paused interviews).
 * Active versions are refused here too, also when they became active after the list was loaded.
 * `blocked`: Map versionId → reason; those are reported as skipped (e.g. backup failed).
 */
export async function deleteVersions(client, items, { concurrency = WRITE_CONCURRENCY, onProgress, blocked = new Map(), signal } = {}) {
  const live = await currentStatuses(client, items.map((i) => i.version.id));
  let done = 0;
  return mapLimit(items, concurrency, async ({ flow, version }) => {
    const base = { flow: flow.developerName, label: flow.label, versionId: version.id, versionNumber: version.number, versionStatus: version.status };
    let result;
    const now = live.get(version.id);
    if (!isDeletable(flow, version)) result = { ...base, status: 'skipped', message: t('Aktif versiyon silinemez') };
    else if (!now) result = { ...base, status: 'skipped', message: t('Versiyon artık yok') };
    else if (now.status === 'Active' || now.activeVersionId === version.id || !DELETABLE_STATUSES.has(now.status)) {
      result = { ...base, status: 'skipped', message: t('Versiyon şu an aktif, silinmedi') };
    } else if (blocked.has(version.id)) result = { ...base, status: 'skipped', message: blocked.get(version.id) };
    else if (signal?.stopped) result = { ...base, status: 'skipped', message: t('Durduruldu') };
    else {
      try {
        await toolingWrite(client, 'DELETE', 'Flow', version.id);
        result = { ...base, status: 'ok', message: '' };
      } catch (err) {
        result = { ...base, status: 'error', message: err.message };
      }
    }
    onProgress?.(++done, items.length);
    return result;
  });
}

/** PATCH FlowDefinition for each plan item; per-flow results. */
export async function setActiveVersions(client, items, { concurrency = WRITE_CONCURRENCY, onProgress, signal } = {}) {
  let done = 0;
  return mapLimit(items, concurrency, async ({ flow, from, to }) => {
    const base = { flow: flow.developerName, label: flow.label, from, to };
    let result;
    if (signal?.stopped) result = { ...base, status: 'skipped', message: t('Durduruldu') };
    else {
      try {
        await toolingWrite(client, 'PATCH', 'FlowDefinition', flow.id, activationBody(to));
        result = { ...base, status: 'ok', message: '' };
      } catch (err) {
        result = { ...base, status: 'error', message: err.message };
      }
    }
    onProgress?.(++done, items.length);
    return result;
  });
}

export function summarize(results) {
  const s = { ok: 0, error: 0, skipped: 0, total: results.length };
  for (const r of results) s[r.status] = (s[r.status] ?? 0) + 1;
  return s;
}

const RESULT_LABEL = { ok: tk('Başarılı'), error: tk('Hata'), skipped: tk('Atlandı') };
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV for either result kind: deletions (versionNumber) or activations (from/to). */
export function resultsCsv(results) {
  const del = results.some((r) => 'versionId' in r);
  const head = del
    ? ['Flow', t('Etiket'), t('Versiyon'), t('Versiyon Id'), t('Önceki durum'), t('Sonuç'), t('Mesaj')]
    : ['Flow', t('Etiket'), t('Önceki aktif versiyon'), t('Yeni aktif versiyon'), t('Sonuç'), t('Mesaj')];
  const rows = results.map((r) => (del
    ? [r.flow, r.label, r.versionNumber, r.versionId, r.versionStatus, (RESULT_LABEL[r.status] ? t(RESULT_LABEL[r.status]) : r.status), r.message]
    : [r.flow, r.label, r.from ?? '', r.to === 0 ? t('(pasif)') : r.to, (RESULT_LABEL[r.status] ? t(RESULT_LABEL[r.status]) : r.status), r.message]));
  return [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}
