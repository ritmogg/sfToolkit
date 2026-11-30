// "Neler Çalışır?": everything that runs when a record of one object is saved,
// grouped and ordered per Salesforce's Order of Execution.
//
// Pure logic + read-only queries. No chrome.* here: the in-page panel imports this
// file too. Queries go through a small "runner" so the same loader works with the
// app's SalesforceClient and with the panel's background bridge:
//   { query(soql) -> records, tooling?(soql) -> records, toolingRecord?(sobject, id) -> record }
import { escapeSoql, mapLimit } from './sfApi.js';
import { t, tk, locale } from '../i18n/index.js';

export const EVENTS = ['insert', 'update', 'delete', 'undelete'];
export const EVENT_LABELS = { insert: tk('Oluşturma'), update: tk('Güncelleme'), delete: tk('Silme'), undelete: tk('Geri yükleme') };

// Steps in execution order. `objects` limits a step to the objects it exists for.
export const STEPS = [
  { id: 'load', system: true, events: ['insert', 'update'], title: tk('Kayıt yüklenir, yeni değerler atanır'),
    note: tk('UI\'dan kaydedilirse sistem doğrulaması da çalışır: sayfa düzeni zorunlu alanları, alan biçimleri ve uzunlukları.') },
  { id: 'beforeDeleteFlow', events: ['delete'], title: tk('Silmeden önce çalışan flow\'lar'), note: tk('Record-triggered, "kayıt silinmeden önce".') },
  { id: 'beforeSaveFlow', events: ['insert', 'update'], title: tk('Kaydetmeden önce çalışan flow\'lar (before-save)'), note: tk('Hızlı alan güncellemeleri. Trigger Order sırasıyla.') },
  { id: 'beforeTrigger', events: ['insert', 'update', 'delete'], title: tk('Before trigger\'lar'), note: tk('Aynı olaydaki trigger\'ların sırası garanti edilmez.') },
  { id: 'validation', events: ['insert', 'update'], title: tk('Sistem doğrulaması + custom validation rule\'lar'),
    note: tk('Zorunlu alanlar ve alan biçimleri tekrar kontrol edilir, ardından validation rule\'lar çalışır.') },
  { id: 'duplicate', events: ['insert', 'update'], title: tk('Duplicate rule\'lar'), note: tk('Engelleme ayarlı kural eşleşirse kayıt kaydedilmez.') },
  { id: 'save', system: true, events: EVENTS, title: tk('Kayıt veritabanına yazılır (henüz commit yok)') },
  { id: 'afterTrigger', events: EVENTS, title: tk('After trigger\'lar'), note: tk('Aynı olaydaki trigger\'ların sırası garanti edilmez.') },
  { id: 'assignment', events: ['insert', 'update'], objects: ['Case', 'Lead'], title: tk('Atama kuralları (assignment rules)'),
    note: tk('Güncellemede yalnızca "aktif atama kuralını kullan" seçilirse çalışır.') },
  { id: 'autoResponse', events: ['insert'], objects: ['Case', 'Lead'], title: tk('Otomatik yanıt kuralları (auto-response rules)') },
  { id: 'workflow', events: ['insert', 'update'], title: tk('Workflow rule\'lar'),
    note: tk('Alan güncellemesi yaparsa before/after update trigger\'lar bir kez daha çalışır (validation ve duplicate rule tekrar çalışmaz).') },
  { id: 'escalation', events: ['insert', 'update'], objects: ['Case'], title: tk('Eskalasyon kuralları (escalation rules)') },
  { id: 'process', events: ['insert', 'update'], title: tk('Process Builder süreçleri'), note: tk('Süreçler ve onların başlattığı flow\'lar; aralarındaki sıra garanti edilmez.') },
  { id: 'afterSaveFlow', events: ['insert', 'update'], title: tk('Kaydettikten sonra çalışan flow\'lar (after-save)'), note: tk('Trigger Order sırasıyla.') },
  { id: 'entitlement', system: true, events: ['insert', 'update'], objects: ['Case', 'WorkOrder'], title: tk('Entitlement kuralları') },
  { id: 'rollup', system: true, events: EVENTS, title: tk('Roll-up summary hesaplanır'),
    note: tk('Nesne master-detail ilişkinin alt nesnesiyse üst (ve üstün üstü) kayıt da bu kaydetme sürecinden geçer.') },
  { id: 'sharing', system: true, events: ['insert', 'update'], title: tk('Kriter tabanlı paylaşım yeniden hesaplanır') },
  { id: 'commit', system: true, events: EVENTS, title: tk('Commit') },
  { id: 'async', events: EVENTS, title: tk('Commit sonrası (async)'),
    note: tk('E-posta gönderimi, async Apex (future, queueable), flow\'ların async ve zamanlanmış path\'leri.') },
];

export const TYPE_LABELS = {
  trigger: 'Apex Trigger', flow: 'Flow', validation: 'Validation Rule', duplicate: 'Duplicate Rule', workflow: 'Workflow Rule',
  assignment: tk('Atama Kuralı'), autoResponse: tk('Otomatik Yanıt'), escalation: tk('Eskalasyon'), process: 'Process Builder', path: 'Flow path',
};

// --- Links ------------------------------------------------------------------

const setupPage = (section, id) => `/lightning/setup/${section}/page?address=${encodeURIComponent(`/${id}`)}`;
export const isFlowVersionId = (id) => /^301[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(String(id ?? ''));
export const flowBuilderPath = (versionId) => `/builder_platform_interaction/flowBuilder.app?flowId=${versionId}`;

// --- Runners ----------------------------------------------------------------

/** Runner for the app's SalesforceClient (all sources). */
export function clientRunner(client) {
  return {
    query: (soql) => client.query(soql),
    tooling: (soql) => client.toolingQuery(soql),
    toolingRecord: (sobject, id) => client.toolingRecord(sobject, id),
  };
}

/**
 * Runner for the panel's background bridge. With `tooling`, also uses the read-only
 * `toolingQuery` / `toolingRecord` methods (background READ_METHODS).
 */
export function apiRunner(api, { tooling = false } = {}) {
  const runner = { query: (soql) => api('query', soql) };
  if (tooling) {
    runner.tooling = (soql) => api('toolingQuery', soql);
    runner.toolingRecord = (sobject, id) => api('toolingRecord', sobject, id);
  }
  return runner;
}

// --- Source normalisation ---------------------------------------------------

const TRIGGER_USAGE = {
  insert: ['UsageBeforeInsert', 'UsageAfterInsert'],
  update: ['UsageBeforeUpdate', 'UsageAfterUpdate'],
  delete: ['UsageBeforeDelete', 'UsageAfterDelete'],
  undelete: [null, 'UsageAfterUndelete'],
};

export function normalizeTriggers(records) {
  return records.map((t) => ({
    type: 'trigger', id: t.Id, name: t.Name, active: t.Status === 'Active', managed: Boolean(t.NamespacePrefix),
    usage: Object.fromEntries(EVENTS.map((ev) => [ev, { before: Boolean(t[TRIGGER_USAGE[ev][0]]), after: Boolean(t[TRIGGER_USAGE[ev][1]]) }])),
    links: [{ label: 'Setup', setup: setupPage('ApexTriggers', t.Id) }],
  }));
}

const FLOW_EVENTS = { Create: ['insert'], Update: ['update'], CreateAndUpdate: ['insert', 'update'], Delete: ['delete'] };
const FLOW_STEP = { RecordBeforeSave: 'beforeSaveFlow', RecordAfterSave: 'afterSaveFlow', RecordBeforeDelete: 'beforeDeleteFlow' };

/** Record-triggered flows from FlowDefinitionView (+ optional active-version metadata by flow id). */
export function normalizeFlows(records, metaById = {}) {
  return records.filter((f) => FLOW_STEP[f.TriggerType]).map((f) => {
    const versionId = [f.ActiveVersionId, f.LatestVersionId].find(isFlowVersionId) ?? null;
    const meta = metaById[f.DurableId ?? f.Id];
    const start = meta?.start ?? {};
    const scheduled = (start.scheduledPaths ?? []).map((p) => ({
      label: p.label ?? p.name ?? '',
      async: p.pathType === 'AsyncAfterCommit',
      when: p.pathType === 'AsyncAfterCommit' ? t('Commit sonrası hemen') : scheduleText(p),
    }));
    if (f.HasAsyncAfterCommitPath && !scheduled.some((p) => p.async)) scheduled.unshift({ label: 'Async path', async: true, when: t('Commit sonrası hemen') });
    return {
      type: 'flow', id: f.DurableId ?? f.Id, name: f.Label ?? f.ApiName, apiName: f.ApiName, active: Boolean(f.IsActive),
      managed: Boolean(f.NamespacePrefix), step: FLOW_STEP[f.TriggerType], events: FLOW_EVENTS[f.RecordTriggerType] ?? [],
      order: f.TriggerOrder ?? null, versionId, scheduled,
      criteria: meta ? flowCriteria(start) : null,
      onlyWhenChanged: start.doesRequireRecordChangedToMeetCriteria === true,
      links: [
        versionId ? { label: 'Flow Builder', setup: flowBuilderPath(versionId) } : null,
        { label: t('Flow\'lar'), route: 'flows', params: { q: f.ApiName } },
      ].filter(Boolean),
    };
  });
}

function scheduleText(p) {
  const n = Number(p.offsetNumber ?? 0);
  const unit = { Minutes: t('dakika'), Hours: t('saat'), Days: t('gün'), Months: t('ay') }[p.offsetUnit] ?? p.offsetUnit ?? '';
  const src = p.timeSource === 'RecordField' ? (p.recordField ?? t('alan')) : t('tetiklenme');
  if (!n) return t('{src} zamanında', { src });
  return n < 0 ? t('{src} {n} {unit} öncesi', { src, n: -n, unit }) : t('{src} {n} {unit} sonrası', { src, n, unit });
}

const OPS = {
  EqualTo: '=', NotEqualTo: '≠', GreaterThan: '>', LessThan: '<', GreaterThanOrEqualTo: '≥', LessThanOrEqualTo: '≤',
  StartsWith: tk('ile başlar'), EndsWith: tk('ile biter'), Contains: tk('içerir'), IsNull: tk('boş mu'), IsChanged: tk('değişti mi'), WasSet: tk('atandı mı'), WasSelected: tk('seçildi mi'),
  equals: '=', notEqual: '≠', greaterThan: '>', lessThan: '<', greaterOrEqual: '≥', lessOrEqual: '≤',
  contains: tk('içerir'), notContain: tk('içermez'), startsWith: tk('ile başlar'), includes: tk('içerir'), excludes: tk('içermez'), within: tk('içinde'),
};

const opText = (op) => (OPS[op] ? t(OPS[op]) : op);

function flowValue(v) {
  if (!v) return '';
  if ('stringValue' in v) return `'${v.stringValue}'`;
  if ('numberValue' in v) return String(v.numberValue);
  if ('booleanValue' in v) return String(v.booleanValue).toUpperCase();
  if ('dateValue' in v) return v.dateValue;
  if ('dateTimeValue' in v) return v.dateTimeValue;
  if ('elementReference' in v) return `{!${v.elementReference}}`;
  return '';
}

/** Readable entry criteria of a record-triggered flow's start element ('' when none). */
export function flowCriteria(start = {}) {
  if (start.filterFormula) return start.filterFormula;
  const parts = (start.filters ?? []).map((f) => `${f.field} ${opText(f.operator)} ${flowValue(f.value)}`.trim());
  return joinCriteria(parts, start.filterLogic);
}

function joinCriteria(parts, logic) {
  if (!parts.length) return '';
  const l = String(logic ?? 'and').trim();
  const and = t('VE');
  const or = t('VEYA');
  if (/^and$/i.test(l)) return parts.join(` ${and} `);
  if (/^or$/i.test(l)) return parts.join(` ${or} `);
  return l.replace(/\d+/g, (n) => (parts[n - 1] ? `(${parts[n - 1]})` : n)).replace(/\bAND\b/gi, and).replace(/\bOR\b/gi, or);
}

const WF_EVENTS = { onCreateOnly: ['insert'], onCreateOrTriggeringUpdate: ['insert', 'update'], onAllChanges: ['insert', 'update'] };
const WF_LABELS = { onCreateOnly: tk('Yalnızca oluşturulunca'), onCreateOrTriggeringUpdate: tk('Oluşturulunca ve kriter yeni sağlanınca'), onAllChanges: tk('Her oluşturma ve düzenlemede') };

/** Workflow rules (Tooling) with optional Metadata (active, trigger type, criteria) by id. */
export function normalizeWorkflow(records, metaById = {}) {
  return records.map((r) => {
    const m = metaById[r.Id];
    const criteria = m ? (m.formula ?? joinCriteria((m.criteriaItems ?? []).map((c) => `${c.field} ${opText(c.operation)} ${c.value ?? c.valueField ?? ''}`.trim()), m.booleanFilter)) : null;
    return {
      type: 'workflow', id: r.Id, name: r.Name, managed: Boolean(r.NamespacePrefix),
      active: m ? m.active === true : null, // null: unknown (metadata not loaded)
      events: m ? (WF_EVENTS[m.triggerType] ?? ['insert', 'update']) : ['insert', 'update'],
      detail: m ? (WF_LABELS[m.triggerType] ? t(WF_LABELS[m.triggerType]) : m.triggerType) : null,
      onlyWhenChanged: m?.triggerType === 'onCreateOrTriggeringUpdate',
      criteria,
      links: [{ label: 'Setup', setup: setupPage('WorkflowRules', r.Id) }],
    };
  });
}

/** Process Builder processes whose ObjectType is `sobject` (metadata of each process's version). */
export function normalizeProcesses(records, metaById, sobject) {
  const out = [];
  for (const f of records) {
    const m = metaById[f.DurableId ?? f.Id];
    if (!m) continue;
    const pmv = Object.fromEntries((m.processMetadataValues ?? []).map((v) => [v.name, v.value?.stringValue]));
    if (fold(pmv.ObjectType) !== fold(sobject)) continue;
    out.push({
      type: 'process', id: f.DurableId ?? f.Id, name: f.Label ?? f.ApiName, apiName: f.ApiName, active: Boolean(f.IsActive),
      managed: Boolean(f.NamespacePrefix),
      events: pmv.TriggerType === 'onCreateOnly' ? ['insert'] : ['insert', 'update'],
      detail: pmv.TriggerType === 'onCreateOnly' ? t('Yalnızca oluşturulunca') : t('Oluşturma ve düzenlemede'),
      links: [
        { label: 'Setup', setup: '/lightning/setup/ProcessAutomation/home' },
        { label: t('Flow\'lar'), route: 'flows', params: { q: f.ApiName } },
      ],
    });
  }
  return out;
}

export function normalizeValidation(records, sobject) {
  return records.map((r) => ({
    type: 'validation', id: r.Id, name: r.ValidationName, active: Boolean(r.Active), managed: Boolean(r.NamespacePrefix),
    detail: r.ErrorMessage ? t('Hata: {message}', { message: r.ErrorMessage }) : null,
    links: [{ label: t('Formüller'), route: 'formulas', params: { obj: sobject, item: `rule:${r.Id}` } }],
  }));
}

export function normalizeDuplicate(records) {
  return records.map((r) => ({
    type: 'duplicate', id: r.Id, name: r.MasterLabel ?? r.DeveloperName, active: Boolean(r.IsActive), managed: Boolean(r.NamespacePrefix),
    links: [{ label: 'Setup', setup: setupPage('DuplicateRules', r.Id) }],
  }));
}

const RULE_SETUP = {
  assignment: { Lead: 'LeadRules', Case: 'CaseRules' },
  autoResponse: { Lead: 'LeadResponses', Case: 'CaseResponses' },
};

export function normalizeRules(kind, records, sobject) {
  return records.map((r) => ({
    type: kind, id: r.Id, name: r.Name, active: Boolean(r.Active),
    links: RULE_SETUP[kind]?.[sobject] ? [{ label: 'Setup', setup: setupPage(RULE_SETUP[kind][sobject], r.Id) }] : [],
  }));
}

// Turkish-safe case folding (same as panelData.fold, kept local so this file has no content/ imports).
const fold = (s) => String(s ?? '').toLocaleLowerCase('tr').replace(/ı/g, 'i'); // i18n-ignore

// --- Ordering ---------------------------------------------------------------

/**
 * Record-triggered flows run by Trigger Order: 1–1000 first, then flows without an
 * order, then 1001–2000; ties by API name.
 */
export function compareFlowOrder(a, b) {
  const band = (o) => (o == null ? 1 : o <= 1000 ? 0 : 2);
  return band(a.order) - band(b.order) || (a.order ?? 0) - (b.order ?? 0) || String(a.apiName ?? a.name).localeCompare(String(b.apiName ?? b.name), 'en');
}

const byName = (a, b) => String(a.name).localeCompare(String(b.name), locale());

/**
 * Builds the ordered plan for one event.
 * sources: { triggers, flows, validation, duplicate, workflow, process, assignment, autoResponse } (normalized arrays; missing = not loaded)
 * Returns { steps: [{ id, title, note, system, items, hidden, unavailable }] }.
 */
export function buildPlan(sobject, event, sources = {}, { showInactive = false, showSystem = true } = {}) {
  const pick = (items, keep) => {
    const all = (items ?? []).filter(keep);
    const shown = showInactive ? all : all.filter((i) => i.active !== false);
    return { items: shown, hidden: all.length - shown.length };
  };
  const flows = (step) => pick(sources.flows, (f) => f.step === step && f.events.includes(event));
  const forEvent = (list) => pick(list, (i) => !i.events || i.events.includes(event));

  const steps = [];
  for (const step of STEPS) {
    if (!step.events.includes(event)) continue;
    if (step.objects && !step.objects.includes(sobject)) continue;
    if (step.system && !showSystem) continue;
    let res = { items: [], hidden: 0 };
    let unavailable = false;
    switch (step.id) {
      case 'beforeSaveFlow': case 'afterSaveFlow': case 'beforeDeleteFlow':
        res = flows(step.id);
        res.items.sort(compareFlowOrder);
        unavailable = !sources.flows;
        break;
      case 'beforeTrigger': case 'afterTrigger': {
        const when = step.id === 'beforeTrigger' ? 'before' : 'after';
        res = pick(sources.triggers, (t) => t.usage[event]?.[when]);
        res.items.sort(byName);
        unavailable = !sources.triggers;
        break;
      }
      case 'validation': case 'duplicate': case 'workflow': case 'process': case 'assignment': case 'autoResponse': {
        const key = step.id;
        res = forEvent(sources[key]);
        res.items.sort(byName);
        unavailable = !sources[key];
        break;
      }
      case 'escalation':
        res.items = [{ type: 'escalation', name: t('Eskalasyon kuralları'), active: null, detail: t('API ile sorgulanamıyor; Setup\'tan kontrol edin.'),
          links: [{ label: 'Setup', setup: '/lightning/setup/CaseEscalation/home' }] }];
        break;
      case 'async':
        res.items = (sources.flows ?? [])
          .filter((f) => f.step === 'afterSaveFlow' && f.events.includes(event) && (showInactive || f.active) && f.scheduled.length)
          .sort(compareFlowOrder)
          .flatMap((f) => f.scheduled.map((p) => ({
            type: 'path', id: `${f.id}:${p.label}`, name: `${f.name} → ${p.label}`, active: f.active, managed: f.managed,
            detail: p.when, links: f.links,
          })));
        break;
      default:
        break;
    }
    steps.push({ id: step.id, title: t(step.title), note: step.note ? t(step.note) : '', system: Boolean(step.system), items: res.items, hidden: res.hidden, unavailable });
  }
  return { steps };
}

/** Source key that feeds a plan step (for per-step warnings). */
export const STEP_SOURCE = { beforeSaveFlow: 'flows', afterSaveFlow: 'flows', beforeDeleteFlow: 'flows', beforeTrigger: 'triggers', afterTrigger: 'triggers',
  validation: 'validation', duplicate: 'duplicate', workflow: 'workflow', process: 'process', assignment: 'assignment', autoResponse: 'autoResponse' };

/** Number of automation items in a plan (async paths repeat their flow; escalation is a placeholder). */
export const planCount = (plan) => plan.steps.reduce((n, s) => n + s.items.filter((i) => i.type !== 'escalation' && i.type !== 'path').length, 0);

// --- Loading ----------------------------------------------------------------

const RECORD_TRIGGER_TYPES = "('RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete')";
const FLOW_FIELDS = 'Id, DurableId, ApiName, Label, ProcessType, TriggerType, RecordTriggerType, TriggerObjectOrEventId, IsActive, TriggerOrder, HasAsyncAfterCommitPath, ActiveVersionId, LatestVersionId, NamespacePrefix';
const META_LIMIT = 60;

export const SOURCE_LABELS = {
  triggers: tk('Apex trigger\'lar'), flows: tk('Record-triggered flow\'lar'), validation: tk('Validation rule\'lar'), duplicate: tk('Duplicate rule\'lar'),
  workflow: tk('Workflow rule\'lar'), process: 'Process Builder', assignment: tk('Atama kuralları'), autoResponse: tk('Otomatik yanıt kuralları'),
  flowMeta: tk('Flow giriş kriterleri'), workflowMeta: tk('Workflow rule ayrıntıları'),
};

/**
 * Loads every automation source of `sobject`. Each source fails on its own:
 * returns { sources, warnings: [{ source, message }] }.
 */
export async function loadAutomation(runner, sobject, { onProgress } = {}) {
  const obj = escapeSoql(sobject);
  const warnings = [];
  const sources = {};
  const tooling = typeof runner.tooling === 'function';
  const withMeta = typeof runner.toolingRecord === 'function';
  const toolingOnly = (key) => warnings.push({ source: key, toolingOnly: true, message: t('Panelde okunamaz; tam ekran uygulamada (Tooling API) görülebilir.') });
  const guard = async (key, fn) => {
    try {
      const value = await fn();
      if (value !== undefined) sources[key] = value;
    } catch (err) {
      warnings.push({ source: key, message: err?.message ?? String(err) });
    } finally {
      onProgress?.(key);
    }
  };

  // Custom objects may be referenced by their 01I id in some Tooling columns.
  const entity = await runner.query(`SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = '${obj}'`).then((r) => r[0]?.DurableId).catch(() => null);
  const names = [...new Set([sobject, entity].filter(Boolean))].map((n) => `'${escapeSoql(n)}'`).join(', ');

  // Metadata (criteria, active state, PB object) of up to META_LIMIT rows, 6 in parallel.
  const metaOf = async (sobjectName, rows, targetOf) => {
    const out = {};
    if (!withMeta) return out;
    await mapLimit(rows.slice(0, META_LIMIT), 6, async (r) => {
      const target = targetOf(r);
      if (!target) return;
      try {
        out[r.DurableId ?? r.Id] = (await runner.toolingRecord(sobjectName, target)).Metadata;
      } catch { /* criteria are optional */ }
    });
    return out;
  };
  // Managed/standard flows report pseudo version ids (ns__Name-1) with no readable metadata.
  const flowVersion = (r) => [r.ActiveVersionId, r.LatestVersionId].find(isFlowVersionId) ?? null;

  await Promise.all([
    guard('triggers', async () => normalizeTriggers(await runner.query(
      `SELECT Id, Name, TableEnumOrId, Status, NamespacePrefix, UsageBeforeInsert, UsageAfterInsert, UsageBeforeUpdate, UsageAfterUpdate,
              UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete FROM ApexTrigger WHERE TableEnumOrId IN (${names})`))),
    guard('flows', async () => {
      const rows = await runner.query(`SELECT ${FLOW_FIELDS} FROM FlowDefinitionView
        WHERE TriggerObjectOrEventId IN (${names}) AND TriggerType IN ${RECORD_TRIGGER_TYPES}`);
      let meta = {};
      if (withMeta) {
        meta = await metaOf('Flow', rows, flowVersion);
        if (rows.some(flowVersion) && !Object.keys(meta).length) warnings.push({ source: 'flowMeta', message: t('Giriş kriterleri alınamadı.') });
      }
      return normalizeFlows(rows, meta);
    }),
    guard('duplicate', async () => normalizeDuplicate(await runner.query(
      `SELECT Id, DeveloperName, MasterLabel, IsActive, NamespacePrefix FROM DuplicateRule WHERE SobjectType = '${obj}'`))),
    ['Case', 'Lead'].includes(sobject) && guard('assignment', async () => normalizeRules('assignment', await runner.query(
      `SELECT Id, Name, Active FROM AssignmentRule WHERE SobjectType = '${obj}'`), sobject)),
    ['Case', 'Lead'].includes(sobject) && (tooling
      ? guard('autoResponse', async () => normalizeRules('autoResponse', await runner.tooling(
        `SELECT Id, Name, Active FROM AutoResponseRule WHERE EntityDefinitionId = '${obj}'`), sobject))
      : toolingOnly('autoResponse')),
    tooling
      ? guard('validation', async () => normalizeValidation(await runner.tooling(
        `SELECT Id, ValidationName, Active, ErrorMessage, NamespacePrefix FROM ValidationRule
         WHERE EntityDefinition.QualifiedApiName = '${obj}'`), sobject))
      : toolingOnly('validation'),
    tooling
      ? guard('workflow', async () => {
        const rows = await runner.tooling(`SELECT Id, Name, TableEnumOrId, NamespacePrefix FROM WorkflowRule WHERE TableEnumOrId IN (${names})`);
        const meta = await metaOf('WorkflowRule', rows, (r) => r.Id);
        if (rows.length && !Object.keys(meta).length) warnings.push({ source: 'workflowMeta', message: t('Aktif/pasif durumu alınamadı.') });
        return normalizeWorkflow(rows, meta);
      })
      : toolingOnly('workflow'),
    guard('process', async () => {
      // Process Builder keeps its object only in the version metadata.
      const rows = await runner.query(`SELECT ${FLOW_FIELDS} FROM FlowDefinitionView WHERE ProcessType = 'Workflow'`);
      if (!rows.length) return [];
      if (!withMeta) {
        warnings.push({ source: 'process', toolingOnly: true, message: t('Org\'da {n} süreç var; hangi nesnede çalıştıkları yalnızca tam ekran uygulamada belirlenebilir.', { n: rows.length }) });
        return undefined;
      }
      if (rows.length > META_LIMIT) warnings.push({ source: 'process', message: t('İlk {limit} süreç incelendi (toplam {n}).', { limit: META_LIMIT, n: rows.length }) });
      return normalizeProcesses(rows, await metaOf('Flow', rows, flowVersion), sobject);
    }),
  ].filter(Boolean));

  return { sources, warnings, entity };
}
