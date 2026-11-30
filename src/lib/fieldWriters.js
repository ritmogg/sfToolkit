// "Bu alanı ne değiştiriyor?": what writes one field of an object — the record's own field
// history, flows (and Process Builder) that assign it, workflow field updates and Apex
// triggers whose body mentions it, plus the Apex classes those triggers call (handler → helper →
// utility, a few levels deep) and, for custom fields, classes the dependency API says use it.
//
// Pure parsing + one read-only loader (SELECTs and Tooling GETs only). No chrome.* here:
// the in-page panel imports this file. The loader takes a runner like lib/automation.js:
//   { query, tooling, toolingRecord, describe, describeGlobal }
import { escapeSoql, mapLimit } from './sfApi.js';
import { resolveHistoryObject, historyParentField, isFieldHistoryDescribe, trackedFieldsQuery, normalizeHistory, fieldLabelMap } from './fieldHistory.js';
import { apiRunner, isFlowVersionId, flowBuilderPath } from './automation.js';
import { tk } from '../i18n/index.js';

export const HISTORY_SHOWN = 10;
export const FLOW_SCAN_LIMIT = 120;
const PARALLEL = 6;

const lower = (s) => String(s ?? '').toLowerCase();
const same = (a, b) => lower(a) === lower(b);

/** Runner for the panel's background bridge (all read-only methods in READ_METHODS). */
export function panelRunner(api) {
  return {
    ...apiRunner(api, { tooling: true }),
    describe: (sobject) => api('describe', sobject),
    describeGlobal: () => api('describeGlobal'),
  };
}

// --- Field history ----------------------------------------------------------------------

/** Values History.Field can hold for a field: standard lookups are stored as Owner, Account… */
export function historyFieldNames(field) {
  const names = [field.name];
  if (field.type === 'reference' && field.relationshipName && !field.custom) names.push(field.relationshipName);
  return names;
}

export function fieldHistoryQuery({ historyObject, parentField, recordId, names, withDataType = true, limit = HISTORY_SHOWN * 2 }) {
  const list = names.map((n) => `'${escapeSoql(n)}'`).join(', ');
  return `SELECT Id, Field, ${withDataType ? 'DataType, ' : ''}OldValue, NewValue, CreatedDate, CreatedById, CreatedBy.Name
    FROM ${historyObject} WHERE ${parentField} = '${escapeSoql(recordId)}' AND Field IN (${list}) ORDER BY CreatedDate DESC, Id DESC LIMIT ${Number(limit)}`;
}

// --- Flows ------------------------------------------------------------------------------

/** Short text for a flow value ({stringValue}, {elementReference}…). */
export function flowValueText(v) {
  if (!v) return '';
  if (v.stringValue != null) return `'${v.stringValue}'`;
  if (v.numberValue != null) return String(v.numberValue);
  if (v.booleanValue != null) return String(v.booleanValue).toUpperCase();
  if (v.dateValue != null) return v.dateValue;
  if (v.dateTimeValue != null) return v.dateTimeValue;
  if (v.elementReference != null) return `{!${v.elementReference}}`;
  if (v.formulaExpression != null) return v.formulaExpression;
  return '';
}

/**
 * Elements of one flow version that write `field` of `sobject`.
 * @param {object} meta     Flow Metadata (Tooling)
 * @param {object} opts     { sobject, field, recordTriggered: flow is triggered by this object }
 * @returns {{element: string, label: string, kind: 'assignment'|'update'|'create', target: string, value: string}[]}
 */
export function flowFieldWrites(meta, { sobject, field, recordTriggered = false }) {
  if (!meta) return [];
  // References that hold a record of this object: $Record, sObject variables, Get Records outputs.
  const refs = new Set();
  if (recordTriggered) refs.add('$record');
  for (const v of meta.variables ?? []) if (v.dataType === 'SObject' && same(v.objectType, sobject)) refs.add(lower(v.name));
  for (const l of meta.recordLookups ?? []) {
    if (!same(l.object, sobject)) continue;
    refs.add(lower(l.name));
    if (l.outputReference) refs.add(lower(l.outputReference));
  }
  const out = [];
  const assigned = new Set(); // refs whose `field` an assignment sets
  for (const a of meta.assignments ?? []) {
    for (const item of a.assignmentItems ?? []) {
      const ref = String(item.assignToReference ?? '');
      const dot = ref.lastIndexOf('.');
      if (dot < 0 || !same(ref.slice(dot + 1), field)) continue;
      const base = lower(ref.slice(0, dot));
      if (!refs.has(base)) continue;
      assigned.add(base);
      out.push({ element: a.name, label: a.label ?? a.name, kind: 'assignment', target: ref.slice(0, dot), value: flowValueText(item.value) });
    }
  }
  const scan = (list, kind) => {
    for (const r of list ?? []) {
      const ref = lower(r.inputReference);
      // Object + field values, or "update the triggering record ($Record)" with field values.
      const ours = same(r.object, sobject) || (ref && refs.has(ref));
      const direct = ours ? (r.inputAssignments ?? []).find((i) => same(i.field, field)) : null;
      if (direct) {
        out.push({ element: r.name, label: r.label ?? r.name, kind, target: r.object || r.inputReference, value: flowValueText(direct.value) });
        continue;
      }
      if (ref && refs.has(ref) && assigned.has(ref)) out.push({ element: r.name, label: r.label ?? r.name, kind, target: r.inputReference, value: '' });
    }
  };
  scan(meta.recordUpdates, 'update');
  scan(meta.recordCreates, 'create');
  return out;
}

export const WRITE_KIND_LABELS = { assignment: tk('Atama'), update: tk('Kayıt güncelleme'), create: tk('Kayıt oluşturma') };
export const FLOW_KIND_LABELS = { RecordBeforeSave: tk('Before-save'), RecordAfterSave: tk('After-save'), RecordBeforeDelete: tk('Silmeden önce') };

/** Flow rows worth scanning: active, readable version ids; triggered by this object first, then processes. */
export function flowsToScan(rows, objectNames, limit = FLOW_SCAN_LIMIT) {
  const names = new Set(objectNames.map(lower));
  const usable = rows.filter((r) => isFlowVersionId(r.ActiveVersionId));
  const rank = (r) => (names.has(lower(r.TriggerObjectOrEventId)) ? 0 : r.ProcessType === 'Workflow' ? 1 : 2);
  const sorted = usable.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
  return { rows: sorted.slice(0, limit), total: usable.length, skipped: rows.length - usable.length };
}

// --- Apex triggers ------------------------------------------------------------------------

/**
 * Lines of an Apex body that mention `field` (case-insensitive, whole word; comments included).
 * `assigns`: some line looks like `x.Field = …` (not `==`).
 */
export function apexFieldMentions(body, field, maxLines = 3) {
  const name = String(field).replace(/[^\w]/g, '');
  if (!name) return { count: 0, lines: [], assigns: false };
  const word = new RegExp(`(?<![\\w$])${name}(?![\\w])`, 'i');
  const assign = new RegExp(`(?:\\.\\s*|[(,]\\s*)${name}\\s*(?:=(?!=)|\\+=|-=)|['"]${name}['"]\\s*,`, 'i');
  const original = String(body ?? '').split(/\r?\n/);
  // Match on code without comments (line numbers are kept), show the original line.
  const hits = [];
  stripApexComments(body).split(/\r?\n/).forEach((text, i) => {
    if (word.test(text)) hits.push({ n: i + 1, text: (original[i] ?? text).trim().slice(0, 160), assigns: assign.test(text) });
  });
  const shown = [...hits.filter((x) => x.assigns), ...hits.filter((x) => !x.assigns)].slice(0, maxLines).sort((a, b) => a.n - b.n);
  return { count: hits.length, lines: shown.map(({ n, text }) => ({ n, text })), assigns: hits.some((x) => x.assigns) };
}

// --- Apex classes called from the triggers ------------------------------------------------

export const APEX_CLASS_LIMIT = 150;
export const APEX_DEPTH = 4;
const CHUNK = 100;

// Apex system namespaces/types: never org classes, so not worth asking for.
const APEX_BUILTINS = new Set(('system database trigger string list map set schema math date datetime time json jsonparser '
  + 'jsongenerator limits userinfo test integer decimal double long boolean id object sobject blob crypto encodingutil type '
  + 'exception dmlexception queryexception label apexpages messaging http httprequest httpresponse url pattern matcher '
  + 'approval search eventbus logginglevel auth site network connectapi flow invocable process callable queueable '
  + 'schedulable database.batchable iterable iterator comparable void this super null true false').split(' '));

/** Apex code without comments (string literals kept, so '//' inside a URL survives). */
export function stripApexComments(body) {
  const src = String(body ?? '');
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'") {
      const start = i;
      for (i++; i < src.length && src[i] !== "'" && src[i] !== '\n'; i++) if (src[i] === '\\') i++;
      out += src.slice(start, i + 1);
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, '');
      i = stop - 1;
    } else out += c;
  }
  return out;
}

/**
 * Class names an Apex body probably uses: `new X(`, `X.method(`, `X var` declarations, `List<X>`,
 * `Type.forName('X')`. Heuristic (text, not a parser): uppercase names only for calls and
 * declarations so variables (`acc.put(`) don't count; unknown names simply match no class.
 */
export function apexClassRefs(body, selfName = '') {
  const code = stripApexComments(body);
  const bare = code.replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
  const names = new Set();
  const add = (n) => {
    if (!n || APEX_BUILTINS.has(n.toLowerCase()) || same(n, selfName)) return;
    names.add(n);
  };
  for (const m of bare.matchAll(/\bnew\s+([A-Za-z]\w*)\s*[(<[]/g)) add(m[1]);
  for (const m of bare.matchAll(/\b([A-Z]\w*)\s*\.\s*[A-Za-z_]\w*\s*\(/g)) add(m[1]);
  for (const m of bare.matchAll(/\b([A-Z]\w*)(?:\s*<[^<>;=]*>)?\s+[A-Za-z_]\w*\s*(?:=(?!=)|;|,|\)|:)/g)) add(m[1]);
  for (const m of bare.matchAll(/<\s*([A-Z]\w*)\s*(?:,\s*([A-Z]\w*)\s*)?>/g)) { add(m[1]); add(m[2]); }
  for (const m of code.matchAll(/\bType\s*\.\s*forName\s*\(\s*(?:'[^']*'\s*,\s*)?'(\w+)'/gi)) add(m[1]);
  return [...names];
}

/** Test class: never runs in a real save. */
export const isApexTest = (body) => /@\s*isTest\b/i.test(stripApexComments(body));

const unmanagedFirst = (rows) => [...rows].sort((a, b) => Number(Boolean(a.NamespacePrefix)) - Number(Boolean(b.NamespacePrefix)));
const inList = (values) => values.map((v) => `'${escapeSoql(v)}'`).join(', ');
const apexClassSetup = (id) => `/lightning/setup/ApexClasses/page?address=${encodeURIComponent(`/${id}`)}`;

/** Custom field DeveloperName: no namespace prefix, no __c. */
export function customFieldDeveloperName(name) {
  const base = String(name ?? '').replace(/__c$/i, '');
  const parts = base.split('__');
  return parts[parts.length - 1];
}

/**
 * Apex classes that mention the field: those reached from the object's triggers (breadth-first,
 * APEX_DEPTH levels, at most APEX_CLASS_LIMIT classes), and for custom fields the classes the
 * dependency API lists as using it (batch, queueable, invocable… not called from a trigger).
 */
async function loadApexClasses(runner, triggerRows, field, objectNames) {
  const seen = new Map(); // lower name → { row, path }
  let frontier = triggerRows.filter((r) => r.Body && r.Body !== '(hidden)').map((r) => ({ name: r.Name, body: r.Body, path: [r.Name] }));
  let truncated = false;
  let depthLimited = false;
  for (let depth = 1; frontier.length && !truncated; depth++) {
    if (depth > APEX_DEPTH) { depthLimited = true; break; }
    const wanted = new Map();
    for (const f of frontier) {
      for (const n of apexClassRefs(f.body, f.name)) {
        const k = lower(n);
        if (!seen.has(k) && !wanted.has(k)) wanted.set(k, { name: n, path: f.path });
      }
    }
    if (!wanted.size) break;
    const names = [...wanted.values()].map((w) => w.name);
    const rows = [];
    for (let i = 0; i < names.length; i += CHUNK) {
      rows.push(...await runner.query(`SELECT Id, Name, NamespacePrefix, Body FROM ApexClass WHERE Name IN (${inList(names.slice(i, i + CHUNK))})`));
    }
    frontier = [];
    for (const r of unmanagedFirst(rows)) {
      const k = lower(r.Name);
      if (seen.has(k)) continue;
      if (seen.size >= APEX_CLASS_LIMIT) { truncated = true; break; }
      const path = [...(wanted.get(k)?.path ?? []), r.Name];
      seen.set(k, { row: r, path, viaTrigger: true });
      if (r.Body && r.Body !== '(hidden)') frontier.push({ name: r.Name, body: r.Body, path });
    }
  }

  let refError = null;
  if (field.custom || /__c$/i.test(field.name)) {
    try {
      const [cf] = await runner.tooling(`SELECT Id FROM CustomField WHERE TableEnumOrId IN (${inList(objectNames)})
        AND DeveloperName = '${escapeSoql(customFieldDeveloperName(field.name))}'`);
      if (cf?.Id) {
        const deps = await runner.tooling(`SELECT MetadataComponentId, MetadataComponentName FROM MetadataComponentDependency
          WHERE RefMetadataComponentId = '${escapeSoql(cf.Id)}' AND MetadataComponentType = 'ApexClass'`);
        const known = new Set([...seen.values()].map((v) => v.row.Id));
        const ids = [...new Set(deps.map((d) => d.MetadataComponentId))].filter((id) => !known.has(id));
        for (let i = 0; i < ids.length; i += CHUNK) {
          const rows = await runner.query(`SELECT Id, Name, NamespacePrefix, Body FROM ApexClass WHERE Id IN (${inList(ids.slice(i, i + CHUNK))})`);
          for (const r of rows) if (!seen.has(lower(r.Name))) seen.set(lower(r.Name), { row: r, path: [r.Name], viaTrigger: false });
        }
      }
    } catch (err) {
      refError = err?.message ?? String(err);
    }
  }

  let hidden = 0;
  let tests = 0;
  let readers = 0;
  const classes = [];
  for (const { row, path, viaTrigger } of seen.values()) {
    if (row.Body === '(hidden)' || !row.Body) { hidden++; continue; }
    if (isApexTest(row.Body)) { tests++; continue; }
    const m = apexFieldMentions(row.Body, field.name);
    if (!m.count) continue;
    // A class outside the trigger chain that only reads the field doesn't change it: count it only.
    if (!viaTrigger && !m.assigns) { readers++; continue; }
    classes.push({ id: row.Id, name: row.Name, path, viaTrigger, managed: Boolean(row.NamespacePrefix), ...m, setup: apexClassSetup(row.Id) });
  }
  classes.sort((a, b) => Number(b.assigns) - Number(a.assigns) || Number(b.viaTrigger) - Number(a.viaTrigger) || a.path.length - b.path.length || a.name.localeCompare(b.name));
  return { classes, scanned: seen.size, truncated, depthLimited, hidden, tests, readers, refError };
}

// --- Workflow field updates ---------------------------------------------------------------

const WF_OPERATION = { Literal: tk('Sabit değer'), Formula: tk('Formül'), Null: tk('Boşaltır'), LookupValue: tk('Kayıt seçer'), NextValue: tk('Sonraki değer'), PreviousValue: tk('Önceki değer') };

export function normalizeFieldUpdates(rows, metaById = {}) {
  return rows.map((r) => {
    const m = metaById[r.Id];
    const op = m?.operation ?? (r.LiteralValue != null ? 'Literal' : r.LookupValueId ? 'LookupValue' : null);
    const value = op === 'Formula' ? m?.formula : op === 'Literal' ? (m?.literalValue ?? r.LiteralValue) : op === 'LookupValue' ? (m?.lookupValue ?? r.LookupValueId) : '';
    return {
      id: r.Id, name: r.Name, managed: Boolean(r.NamespacePrefix), operation: op ? WF_OPERATION[op] ?? op : null, value: value ?? '',
      reevaluate: m?.reevaluateOnChange === true,
      setup: `/lightning/setup/WorkflowFieldUpdates/page?address=${encodeURIComponent(`/${r.Id}`)}`,
    };
  });
}

/** Total of "writers" found (history excluded). */
export function writerCount(result) {
  return (result.flows?.items.length ?? 0) + (result.fieldUpdates?.length ?? 0) + (result.triggers?.filter((t) => t.assigns).length ?? 0)
    + (result.apex?.classes.filter((c) => c.assigns).length ?? 0);
}

// --- Loader -------------------------------------------------------------------------------

const flowMetaCache = new Map(); // active version id → Promise<Metadata> (an activated version never changes)

/**
 * Everything that writes `field.name` of `sobject` (and its recent history on `recordId`).
 * Each source fails on its own → warnings [{source, message}].
 * @param {object} field  describe field ({name, label, type, relationshipName, custom})
 */
export async function loadFieldWriters(runner, { sobject, field, recordId, describe = null }) {
  const warnings = [];
  const result = { field: field.name, history: null, flows: null, fieldUpdates: null, triggers: null, apex: null, warnings };
  const guard = async (source, fn) => {
    try { await fn(); } catch (err) { warnings.push({ source, message: err?.message ?? String(err) }); }
  };
  const obj = escapeSoql(sobject);
  const entity = await runner.query(`SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = '${obj}'`).then((r) => r[0]?.DurableId).catch(() => null);
  const objectNames = [...new Set([sobject, entity].filter(Boolean))];
  const inNames = objectNames.map((n) => `'${escapeSoql(n)}'`).join(', ');

  await Promise.all([
    guard('history', async () => {
      if (!recordId) return;
      const globals = await runner.describeGlobal();
      const historyObject = resolveHistoryObject(sobject, globals);
      if (!historyObject) { result.history = { status: 'noHistory', entries: [] }; return; }
      const tracked = (await runner.query(trackedFieldsQuery(sobject))).map((r) => r.QualifiedApiName);
      if (!tracked.some((n) => same(n, field.name))) { result.history = { status: 'untracked', entries: [], historyObject }; return; }
      const hd = await runner.describe(historyObject);
      const parentField = historyParentField(hd, sobject);
      if (!parentField || !isFieldHistoryDescribe(hd)) { result.history = { status: 'noHistory', entries: [] }; return; }
      const rows = await runner.query(fieldHistoryQuery({
        historyObject, parentField, recordId, names: historyFieldNames(field), withDataType: hd.fields.some((f) => f.name === 'DataType'),
      }));
      const entries = normalizeHistory(rows, fieldLabelMap(describe, hd)).slice(0, HISTORY_SHOWN);
      result.history = { status: entries.length ? 'ok' : 'empty', entries, historyObject };
    }),
    guard('flows', async () => {
      const rows = await runner.query(`SELECT DurableId, ApiName, Label, ProcessType, TriggerType, RecordTriggerType, TriggerObjectOrEventId,
        ActiveVersionId, NamespacePrefix FROM FlowDefinitionView WHERE IsActive = true`);
      const scan = flowsToScan(rows, objectNames);
      const triggeredHere = new Set(objectNames.map(lower));
      let failed = 0;
      const found = await mapLimit(scan.rows, PARALLEL, async (r) => {
        const vid = r.ActiveVersionId;
        if (!flowMetaCache.has(vid)) {
          const p = runner.toolingRecord('Flow', vid).then((rec) => rec.Metadata);
          p.catch(() => flowMetaCache.delete(vid));
          flowMetaCache.set(vid, p);
        }
        const meta = await flowMetaCache.get(vid).catch(() => { failed++; return null; });
        const recordTriggered = triggeredHere.has(lower(r.TriggerObjectOrEventId)) && Boolean(FLOW_KIND_LABELS[r.TriggerType]);
        const writes = flowFieldWrites(meta, { sobject, field: field.name, recordTriggered });
        if (!writes.length) return null;
        return {
          id: r.DurableId, name: r.Label ?? r.ApiName, apiName: r.ApiName, versionId: vid, process: r.ProcessType === 'Workflow',
          trigger: recordTriggered ? FLOW_KIND_LABELS[r.TriggerType] : null, events: r.RecordTriggerType ?? null, writes,
          setup: flowBuilderPath(vid),
        };
      });
      result.flows = { items: found.filter(Boolean), scanned: scan.rows.length, total: scan.total, skipped: scan.skipped, failed };
    }),
    guard('fieldUpdates', async () => {
      const [def] = await runner.query(`SELECT DurableId FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = '${obj}'
        AND QualifiedApiName = '${escapeSoql(field.name)}'`);
      if (!def?.DurableId) { result.fieldUpdates = []; return; }
      const rows = await runner.tooling(`SELECT Id, Name, LiteralValue, LookupValueId, NamespacePrefix FROM WorkflowFieldUpdate
        WHERE FieldDefinitionId = '${escapeSoql(def.DurableId)}'`);
      const meta = {};
      await mapLimit(rows.slice(0, 20), PARALLEL, async (r) => {
        meta[r.Id] = await runner.toolingRecord('WorkflowFieldUpdate', r.Id).then((x) => x.Metadata).catch(() => null);
      });
      result.fieldUpdates = normalizeFieldUpdates(rows, meta);
    }),
    guard('triggers', async () => {
      const rows = await runner.query(`SELECT Id, Name, Status, NamespacePrefix, Body FROM ApexTrigger WHERE TableEnumOrId IN (${inNames})`);
      result.triggers = rows.map((t) => {
        const m = apexFieldMentions(t.Body, field.name);
        return m.count ? {
          id: t.Id, name: t.Name, active: t.Status === 'Active', managed: Boolean(t.NamespacePrefix), hidden: t.Body === '(hidden)', ...m,
          setup: `/lightning/setup/ApexTriggers/page?address=${encodeURIComponent(`/${t.Id}`)}`,
        } : null;
      }).filter(Boolean);
      await guard('apex', async () => { result.apex = await loadApexClasses(runner, rows, field, objectNames); });
    }),
  ]);
  return result;
}

export const SOURCE_LABELS = { history: tk('Alan geçmişi'), flows: tk('Flow\'lar'), fieldUpdates: tk('Workflow alan güncellemeleri'), triggers: tk('Apex trigger\'lar'), apex: tk('Apex sınıfları') };
