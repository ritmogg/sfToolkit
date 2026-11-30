// Paused / failed flow interviews and flow interview logs. Pure functions (tested in Node).
//
// FlowInterview: unfinished interviews (Paused, Error, …) with Error text; flow linkage is
// FlowVersionViewId (= Flow version Id 301…), resolved via Tooling Flow (FlowVersionView rejects
// some process types). FlowInterviewLog(+Entry): run history, only filled when flow interview
// logging is on; entries carry the element but no error message.

import { escapeSoql } from './sfApi.js';
import { fold } from '../content/panelData.js';
import { dateWhere } from './auditTrail.js';
import { t, tk, locale } from '../i18n/index.js';

export const FLOW_ROW_LIMIT = 2000;
const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const idList = (ids) => [...new Set(ids.filter((id) => ID_RE.test(id ?? '')))].map((id) => `'${escapeSoql(id)}'`).join(',');

export const STATUS_LABELS = {
  Error: tk('Hatalı'), Paused: tk('@flow:Bekliyor'), VersionPaused: tk('Bekliyor (versiyon)'), Running: tk('Çalışıyor'),
  Completed: tk('Tamamlandı'), Autosaved: tk('Otomatik kaydedildi'), Expired: tk('Süresi doldu'), Pending: tk('Sırada'),
};

/** 'failed' | 'paused' | 'other' */
export function kindOf(status) {
  if (status === 'Error') return 'failed';
  if (status === 'Paused' || status === 'VersionPaused' || status === 'Autosaved' || status === 'Pending') return 'paused';
  return 'other';
}

export function interviewQuery({ from, to } = {}) {
  const where = dateWhere('CreatedDate', { from, to });
  return `SELECT Id, Name, InterviewLabel, CurrentElement, InterviewStatus, PauseLabel, Error, WasPausedFromScreen, Guid,
    CreatedDate, CreatedById, CreatedBy.Name, LastModifiedDate, OwnerId, Owner.Name, FlowVersionViewId
    FROM FlowInterview${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY CreatedDate DESC LIMIT ${FLOW_ROW_LIMIT}`;
}

/** Tooling: flow version → definition (API name). Returns null when there is nothing to resolve. */
export function flowVersionQuery(versionIds) {
  const ids = idList(versionIds);
  return ids ? `SELECT Id, VersionNumber, MasterLabel, ProcessType, DefinitionId, Definition.DeveloperName, Definition.NamespacePrefix FROM Flow WHERE Id IN (${ids})` : null;
}

/** Failed runs from the interview log (status Error), newest first. */
export function logQuery({ from, to } = {}) {
  const where = ["InterviewStatus = 'Error'", ...dateWhere('InterviewStartTimestamp', { from, to })];
  return `SELECT Id, FlowDeveloperName, FlowNamespace, FlowLabel, FlowVersionNumber, FlowInterviewGuid, InterviewStatus,
    InterviewStartTimestamp, InterviewEndTimestamp, CreatedById, CreatedBy.Name
    FROM FlowInterviewLog WHERE ${where.join(' AND ')} ORDER BY InterviewStartTimestamp DESC LIMIT ${FLOW_ROW_LIMIT}`;
}

export const LOG_COUNT_QUERY = 'SELECT COUNT() FROM FlowInterviewLog';

export function logEntryQuery(logIds) {
  const ids = idList(logIds);
  return ids ? `SELECT Id, FlowInterviewLogId, LogEntryType, ElementApiName, ElementLabel, LogEntryTimestamp
    FROM FlowInterviewLogEntry WHERE FlowInterviewLogId IN (${ids}) AND LogEntryType = 'Error' ORDER BY LogEntryTimestamp` : null;
}

/** Splits ids into IN-list chunks so URLs stay short (431). */
export function chunk(items, size = 150) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const qualified = (ns, name) => (name ? [ns, name].filter(Boolean).join('__') : '');
const id15 = (id) => (id ? String(id).slice(0, 15) : '');

/**
 * Normalises interviews (+ resolved Tooling Flow versions) and failed log rows into one row shape.
 * Log rows whose interview still exists are merged into the interview row.
 */
export function normalizeRows(interviews = [], versions = [], logs = [], entries = []) {
  const byVersion = new Map(versions.map((v) => [id15(v.Id), v]));
  const errorEntry = new Map();
  for (const e of entries) if (!errorEntry.has(e.FlowInterviewLogId)) errorEntry.set(e.FlowInterviewLogId, e);

  const rows = interviews.map((i) => {
    const v = byVersion.get(id15(i.FlowVersionViewId));
    return {
      id: i.Id,
      source: 'interview',
      kind: kindOf(i.InterviewStatus),
      status: i.InterviewStatus ?? '',
      flowApi: qualified(v?.Definition?.NamespacePrefix, v?.Definition?.DeveloperName),
      flowLabel: v?.MasterLabel ?? '',
      definitionId: v?.DefinitionId ?? '',
      versionId: i.FlowVersionViewId ?? '',
      version: v?.VersionNumber ?? null,
      label: i.InterviewLabel || i.Name || '',
      element: i.CurrentElement ?? '',
      message: i.Error || (i.PauseLabel ? t('Bekleme: {label}', { label: i.PauseLabel }) : ''),
      user: i.CreatedBy?.Name ?? '',
      userId: i.CreatedById ?? '',
      owner: i.Owner?.Name ?? '',
      time: i.CreatedDate ?? '',
      guid: i.Guid ?? '',
    };
  });
  const byGuid = new Map(rows.filter((r) => r.guid).map((r) => [r.guid, r]));

  for (const l of logs) {
    const e = errorEntry.get(l.Id);
    const existing = l.FlowInterviewGuid && byGuid.get(l.FlowInterviewGuid);
    if (existing) {
      existing.element ||= e?.ElementApiName ?? '';
      existing.logId = l.Id;
      continue;
    }
    rows.push({
      id: l.Id,
      source: 'log',
      kind: kindOf(l.InterviewStatus),
      status: l.InterviewStatus ?? '',
      flowApi: qualified(l.FlowNamespace, l.FlowDeveloperName),
      flowLabel: l.FlowLabel ?? '',
      definitionId: '',
      versionId: '',
      version: l.FlowVersionNumber ?? null,
      label: '',
      element: e ? (e.ElementLabel && e.ElementLabel !== e.ElementApiName ? `${e.ElementApiName} (${e.ElementLabel})` : e.ElementApiName ?? '') : '',
      message: '',
      user: l.CreatedBy?.Name ?? '',
      userId: l.CreatedById ?? '',
      owner: '',
      time: (e?.LogEntryTimestamp ?? l.InterviewEndTimestamp ?? l.InterviewStartTimestamp) || '',
      guid: l.FlowInterviewGuid ?? '',
      logId: l.Id,
    });
  }
  return rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

export const flowKey = (r) => r.flowApi || r.flowLabel || t('(bilinmeyen flow)');

export function filterFlowRows(rows, { kind = 'all', flow = '', q = '' } = {}) {
  const needle = fold(q.trim());
  return rows.filter((r) => (kind === 'all' || r.kind === kind)
    && (!flow || flowKey(r) === flow)
    && (!needle || fold(`${r.flowApi} ${r.flowLabel} ${r.label} ${r.element} ${r.message} ${r.user} ${r.status}`).includes(needle)));
}

/** Per-flow counts, most problematic first. */
export function groupByFlow(rows) {
  const map = new Map();
  for (const r of rows) {
    const key = flowKey(r);
    const g = map.get(key) ?? { key, flowApi: r.flowApi, label: r.flowLabel || r.flowApi || key, definitionId: r.definitionId, total: 0, failed: 0, paused: 0, last: '' };
    g.total++;
    if (r.kind === 'failed') g.failed++;
    if (r.kind === 'paused') g.paused++;
    if (String(r.time) > g.last) g.last = r.time;
    g.definitionId ||= r.definitionId;
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => b.failed - a.failed || b.total - a.total || a.label.localeCompare(b.label, locale()));
}

export const FLOW_CSV_COLUMNS = [tk('Zaman'), tk('Durum'), 'Flow', tk('Flow API Adı'), tk('Versiyon'), tk('@flow:Çalışma'), tk('Öğe'), tk('Hata / Mesaj'), tk('Kullanıcı'), tk('Sahip'), tk('Kaynak')];

export function flowCsvRows(rows) {
  return rows.map((r) => ({
    Zaman: r.time,
    Durum: STATUS_LABELS[r.status] ? t(STATUS_LABELS[r.status]) : r.status,
    Flow: r.flowLabel,
    'Flow API Adı': r.flowApi, // i18n-ignore (CSV key)
    Versiyon: r.version ?? '',
    '@flow:Çalışma': r.label, // i18n-ignore (CSV key)
    Öğe: r.element,
    'Hata / Mesaj': r.message,
    Kullanıcı: r.user,
    Sahip: r.owner,
    Kaynak: r.source === 'log' ? 'FlowInterviewLog' : 'FlowInterview',
  }));
}

/** Lightning Setup pages. */
export const SETUP_PAUSED_URL = '/lightning/setup/Pausedflows/home';
export const SETUP_AUTOMATION_SETTINGS_URL = '/lightning/setup/WorkflowSettings/home';
export const flowBuilderUrl = (versionId) => `/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(versionId)}`;
