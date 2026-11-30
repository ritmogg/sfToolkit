// Sandbox Seed I/O: reads the source (GET only), maps references in the target, writes
// through dataImport.runRest (toolingWrite.dataWrite) and rolls back. The target is
// re-checked (sandbox / Developer Edition only) right before every write.
import { runRest } from './dataImport.js';
import { t } from '../i18n/index.js';
import { escapeSoql, mapLimit } from './sfApi.js';
import { loadAutomation, clientRunner, buildPlan as automationPlan } from './automation.js';
import {
  assertSafeTargetOrg, fieldPlan, flattenTree, chunk, fieldGroups, idList, checkClause, rootQuery, clampLimit,
  modeOf, mapKeyOf, includeParent, isSpecialObject, PARENT_DEPTH, transformRecord, detectSandboxSuffix, userCandidates,
  mapUsers, mapByKey, rtKey, groupKey, recordKey,
} from './seed.js';

const ID_CHUNK = 100;
const VALUE_CHUNK = 50;

/** Re-reads the target org (no cache) and refuses production / unknown. */
export async function targetGuard(client) {
  const [org] = await client.query('SELECT Id, Name, IsSandbox, OrganizationType FROM Organization');
  assertSafeTargetOrg(org);
  return org;
}

async function fetchByIds(client, sobject, fieldNames, ids) {
  const out = new Map();
  const groups = fieldGroups(fieldNames.filter((f) => f !== 'Id'));
  const parts = chunk(ids, ID_CHUNK).flatMap((part) => groups.map((g) => ({ part, g })));
  await mapLimit(parts, 4, async ({ part, g }) => {
    const rows = await client.query(`SELECT Id${g.length ? `, ${g.join(', ')}` : ''} FROM ${sobject} WHERE Id IN (${idList(part)})`);
    for (const r of rows) {
      delete r.attributes;
      out.set(r.Id, Object.assign(out.get(r.Id) ?? {}, r));
    }
  });
  return out;
}

export async function countRoots(source, root) {
  const res = await source.rest(`/query/?q=${encodeURIComponent(rootQuery(root, 'COUNT()'))}`);
  return res.totalSize;
}

/**
 * Reads the record graph from the source.
 * Returns { records: Map(id → {sobject, rec, via, node}), describes, nodes, refRows, global, objectOf, parentCounts }.
 */
export async function collect(source, config, { onProgress } = {}) {
  const globalList = await source.describeGlobal();
  const global = new Map(globalList.map((g) => [g.name, g]));
  const byPrefix = new Map(globalList.filter((g) => g.keyPrefix).map((g) => [g.keyPrefix, g.name]));
  const objectOf = (id) => byPrefix.get(String(id).slice(0, 3)) ?? null;
  const describes = {};
  const fieldsOf = {};
  const describe = async (o) => {
    if (!describes[o]) {
      describes[o] = await source.describe(o);
      fieldsOf[o] = fieldPlan(describes[o]).fields;
    }
    return describes[o];
  };
  const records = new Map();
  const add = async (sobject, ids, via, node) => {
    const fresh = [...new Set(ids)].filter((id) => !records.has(id));
    if (!fresh.length) return;
    await describe(sobject);
    const rows = await fetchByIds(source, sobject, fieldsOf[sobject].map((f) => f.name), fresh);
    for (const id of fresh) if (rows.has(id)) records.set(id, { sobject, rec: rows.get(id), via, node });
  };

  const root = config.root;
  onProgress?.(t('{object} kayıtları okunuyor…', { object: root.sobject }));
  const rootIds = (await source.query(rootQuery(root))).map((r) => r.Id);
  await add(root.sobject, rootIds, null, 'root');
  const nodes = [{ key: 'root', label: root.sobject, sobject: root.sobject, depth: 0, count: rootIds.length, capped: rootIds.length >= clampLimit(root.limit) }];
  const idsAt = new Map([['root', rootIds]]);
  for (const n of flattenTree(config)) {
    onProgress?.(t('{name} okunuyor…', { name: n.relationshipName }));
    const where = checkClause(n.where);
    const found = [];
    for (const part of chunk(idsAt.get(n.parentKey) ?? [], ID_CHUNK)) {
      if (found.length >= n.cap) break;
      const rows = await source.query(`SELECT Id FROM ${n.sobject} WHERE ${n.field} IN (${idList(part)})${where ? ` AND (${where})` : ''} ORDER BY CreatedDate LIMIT ${n.cap - found.length}`);
      found.push(...rows.map((r) => r.Id));
    }
    idsAt.set(n.key, found);
    await add(n.sobject, found, n.field, n.key);
    nodes.push({ key: n.key, label: n.relationshipName, sobject: n.sobject, field: n.field, depth: n.depth, count: found.length, capped: found.length >= n.cap });
  }

  // Parents referenced by the collected records (only relationships set to "include").
  const parentCounts = {};
  for (let depth = 0; depth < PARENT_DEPTH; depth++) {
    const need = new Map();
    for (const { sobject, rec } of records.values()) {
      for (const f of fieldsOf[sobject]) {
        const v = f.type === 'reference' ? rec[f.name] : null;
        if (!v || records.has(v)) continue;
        const obj = objectOf(v);
        if (!obj || modeOf(config, obj, global) !== 'copy' || !global.get(obj)?.createable || !includeParent(config, sobject, f)) continue;
        if (!need.has(obj)) need.set(obj, new Set());
        need.get(obj).add(v);
        const k = `${sobject}.${f.name}`;
        parentCounts[k] = (parentCounts[k] ?? 0) + 1;
      }
    }
    if (!need.size) break;
    for (const [obj, set] of need) {
      onProgress?.(t('Üst kayıtlar: {object}…', { object: obj }));
      await add(obj, [...set], null, 'parent');
    }
  }
  const parentNodes = {};
  for (const e of records.values()) if (e.node === 'parent') parentNodes[e.sobject] = (parentNodes[e.sobject] ?? 0) + 1;
  for (const [sobject, count] of Object.entries(parentNodes)) nodes.push({ key: `parent/${sobject}`, label: t('Üst kayıt: {object}', { object: sobject }), sobject, depth: 0, count, parent: true });

  // References resolved by mapping in the target (users, groups, record types, reference data).
  const refs = new Map();
  const addRef = (v) => {
    const o = objectOf(v);
    if (!o || records.has(v)) return false;
    const mode = modeOf(config, o, global);
    if (mode !== 'special' && mode !== 'map') return false;
    if (!refs.has(o)) refs.set(o, new Set());
    if (refs.get(o).has(v)) return false;
    refs.get(o).add(v);
    return true;
  };
  for (const { sobject, rec } of records.values()) for (const f of fieldsOf[sobject]) if (f.type === 'reference' && rec[f.name]) addRef(rec[f.name]);

  const refRows = {};
  const SPECIAL_FIELDS = { User: 'Username, Email, Name, IsActive', Group: 'DeveloperName, Type, Name', RecordType: 'DeveloperName, SobjectType, Name' };
  const fetched = new Map();
  for (let guard = 0; guard < 4; guard++) {
    let added = false;
    for (const [o, set] of refs) {
      const todo = [...set].filter((id) => !fetched.get(o)?.has(id));
      if (!todo.length) continue;
      onProgress?.(t('Eşlenecek kayıtlar: {object}…', { object: o }));
      if (!fetched.has(o)) fetched.set(o, new Set());
      todo.forEach((id) => fetched.get(o).add(id));
      let fields;
      if (SPECIAL_FIELDS[o]) fields = SPECIAL_FIELDS[o].split(', ');
      else {
        const d = await source.describe(o).catch(() => null);
        describes[o] ??= d;
        const names = new Set((d?.fields ?? []).map((f) => f.name));
        fields = [...new Set([...mapKeyOf(config, o, d), 'Name', o === 'Pricebook2' ? 'IsStandard' : null])].filter((f) => f && names.has(f));
      }
      const rows = [...(await fetchByIds(source, o, fields, todo)).values()];
      refRows[o] = [...(refRows[o] ?? []), ...rows];
      for (const r of rows) for (const [k, v] of Object.entries(r)) if (k !== 'Id' && /Id$/.test(k) && typeof v === 'string' && addRef(v)) added = true;
    }
    if (!added) break;
  }
  const sourceOrgId = (await source.orgInfo().catch(() => null))?.Id ?? null;
  return { records, describes, nodes, refRows, global, objectOf, parentCounts, fieldsOf, sourceOrgId };
}

/** Maps users, groups, record types and reference data into the target. */
export async function resolveTarget(target, data, config, { onProgress } = {}) {
  const tGlobal = new Map((await target.describeGlobal()).map((g) => [g.name, g]));
  const objects = [...new Set([...data.records.values()].map((e) => e.sobject))];
  const targetDescribes = {};
  await mapLimit(objects, 4, async (o) => {
    if (tGlobal.get(o)?.createable) targetDescribes[o] = await target.describe(o);
  });
  const idMap = new Map();
  const q = (soql) => target.query(soql);

  onProgress?.(t('Kullanıcılar eşleniyor…'));
  const org = await target.orgInfo().catch(() => null);
  const me = await target.currentUser().catch(() => null);
  const [meRow] = me?.user_id ? await q(`SELECT Id, Username, Email, Name FROM User WHERE Id = '${escapeSoql(me.user_id)}'`) : [];
  const srcUsers = data.refRows.User ?? [];
  const suffix = detectSandboxSuffix(meRow?.Username, { isSandbox: Boolean(org?.IsSandbox), sourceUsernames: srcUsers.map((u) => u.Username) });
  const cands = userCandidates(srcUsers, suffix);
  const tUsers = [];
  for (const part of chunk(cands.usernames, VALUE_CHUNK)) tUsers.push(...await q(`SELECT Id, Username, Email, IsActive FROM User WHERE IsActive = true AND Username IN (${part.map((v) => `'${escapeSoql(v)}'`).join(',')})`));
  for (const part of chunk(cands.emails, VALUE_CHUNK)) tUsers.push(...await q(`SELECT Id, Username, Email, IsActive FROM User WHERE IsActive = true AND Email IN (${part.map((v) => `'${escapeSoql(v)}'`).join(',')})`));
  const users = mapUsers(srcUsers, tUsers, { suffix, fallbackId: meRow?.Id });
  users.forEach((m, id) => idMap.set(id, m.id));

  const byKey = async (o, rows, keyFn, where) => {
    if (!rows?.length) return;
    const tRows = [];
    for (const part of chunk([...new Set(rows.map((r) => r.DeveloperName).filter(Boolean))], VALUE_CHUNK)) {
      tRows.push(...await q(`SELECT Id, DeveloperName, ${where} FROM ${o} WHERE DeveloperName IN (${part.map((v) => `'${escapeSoql(v)}'`).join(',')})`));
    }
    mapByKey(rows, tRows, keyFn).forEach((t, s) => idMap.set(s, t));
  };
  onProgress?.(t('Kayıt tipleri ve kuyruklar eşleniyor…'));
  await byKey('Group', data.refRows.Group, groupKey, 'Type');
  await byKey('RecordType', data.refRows.RecordType, rtKey, 'SobjectType');

  // Reference data ("eşle"): resolve objects whose key references are already mapped first.
  const pending = Object.keys(data.refRows).filter((o) => !isSpecialObject(o));
  const translate = (v) => idMap.get(v) ?? null;
  for (let pass = 0; pass < 4 && pending.length; pass++) {
    for (const o of [...pending]) {
      const keys = mapKeyOf(config, o, data.describes[o]);
      const rows = data.refRows[o];
      const refKeys = keys.filter((k) => /Id$/.test(k));
      const blocked = rows.some((r) => refKeys.some((k) => r[k] && data.objectOf(r[k]) && pending.includes(data.objectOf(r[k])) && data.objectOf(r[k]) !== o));
      if (blocked && pass < 3) continue;
      pending.splice(pending.indexOf(o), 1);
      onProgress?.(t('{object} eşleniyor…', { object: o }));
      const tRows = [];
      if (o === 'Pricebook2' && rows.some((r) => r.IsStandard)) tRows.push(...await q('SELECT Id, Name, IsStandard FROM Pricebook2 WHERE IsStandard = true'));
      const first = keys[0];
      const vals = [...new Set(rows.map((r) => (refKeys.includes(first) ? translate(r[first]) : r[first])).filter((v) => typeof v === 'string' && v))];
      const select = [...new Set(['Id', ...keys, o === 'Pricebook2' ? 'IsStandard' : null].filter(Boolean))].join(', ');
      // A second key narrows composite matches (PricebookEntry: pricebook + product).
      const k2 = keys[1];
      const vals2 = k2 ? [...new Set(rows.map((r) => (refKeys.includes(k2) ? translate(r[k2]) : r[k2])).filter((v) => typeof v === 'string' && v))] : [];
      const and2 = vals2.length && vals2.length <= 100 ? ` AND ${k2} IN (${vals2.map((v) => `'${escapeSoql(v)}'`).join(',')})` : '';
      for (const part of chunk(vals, VALUE_CHUNK)) {
        tRows.push(...await q(`SELECT ${select} FROM ${o} WHERE ${first} IN (${part.map((v) => `'${escapeSoql(v)}'`).join(',')})${and2}`).catch(() => []));
      }
      mapByKey(rows, tRows, (r) => recordKey(o, keys, r, translate), (r) => recordKey(o, keys, r)).forEach((t, s) => idMap.set(s, t));
    }
  }
  const unmatched = {};
  for (const [o, rows] of Object.entries(data.refRows)) {
    const n = rows.filter((r) => !idMap.has(r.Id)).length;
    if (n) unmatched[o] = n;
  }
  const userStats = { username: 0, email: 0, fallback: 0 };
  const fallbacks = [];
  users.forEach((m) => { userStats[m.via]++; if (m.via === 'fallback') fallbacks.push(m); });
  // Deep clone inside one org: unmapped lookups keep pointing at the original records.
  const sameOrg = Boolean(data.sourceOrgId && org?.Id === data.sourceOrgId);
  return { sameOrg, idMap, users, userStats, fallbacks, suffix, runningUser: meRow ?? null, targetDescribes, unmatched, targetOrg: org };
}

/** "Neler çalışır?" for inserts on each target object. */
export async function automationSummary(target, objects) {
  const runner = clientRunner(target);
  return mapLimit(objects, 3, async (sobject) => {
    try {
      const { sources, warnings } = await loadAutomation(runner, sobject);
      const plan = automationPlan(sobject, 'insert', sources);
      const items = plan.steps.flatMap((s) => s.items.filter((i) => i.type !== 'escalation' && i.type !== 'path').map((i) => ({ step: s.title, name: i.name, type: i.type })));
      return { sobject, items, warnings: warnings.filter((w) => !w.toolingOnly).map((w) => w.message) };
    } catch (err) {
      return { sobject, items: [], warnings: [err.message] };
    }
  });
}

const masksOf = (o) => new Map(o.masks.filter((m) => m.on).map((m) => [m.field, m.kind]));

/**
 * Inserts the plan in order, then patches deferred fields. Continues past record failures;
 * children of failed parents are skipped. `onCreated(log)` fires after each object so the
 * caller can persist rollback data even if the run is interrupted.
 */
export async function executeSeed(target, plan, data, mapping, { onProgress, onCreated, signal, meta = {} } = {}) {
  const org = await targetGuard(target);
  const idMap = new Map(mapping.idMap);
  const failed = new Map();
  const log = { id: `seed-${Date.now().toString(36)}`, at: new Date().toISOString(), ...meta, targetOrgId: org.Id, targetName: org.Name, objects: [], results: [], second: { ok: 0, error: 0 }, stopped: false };
  const second = [];
  let done = 0;
  const total = plan.total;
  for (const o of plan.objects) {
    if (signal?.stopped) { log.stopped = true; break; }
    const ctx = { fields: o.fields, deferred: new Set(o.deferred), masks: masksOf(o), idMap, inSet: data.records, failed, sameOrg: mapping.sameOrg };
    const items = [];
    o.ids.forEach((id, row) => {
      const tr = transformRecord(data.records.get(id), ctx);
      if (tr.skip) {
        failed.set(id, tr.skip);
        log.results.push({ sobject: o.sobject, sourceId: id, status: 'skipped', message: tr.skip });
      } else {
        items.push({ row, id, record: tr.record });
        tr.second.forEach((s) => second.push({ sobject: o.sobject, sourceId: id, ...s }));
      }
    });
    onProgress?.({ sobject: o.sobject, done, total });
    const res = items.length ? await runRest(target, { op: 'insert', sobject: o.sobject, items }, { signal, onProgress: (d) => onProgress?.({ sobject: o.sobject, done: done + d, total }) }) : {};
    const ids = [];
    for (const it of items) {
      const r = res[it.row];
      if (r?.status === 'ok') {
        idMap.set(it.id, r.id);
        ids.push(r.id);
        log.results.push({ sobject: o.sobject, sourceId: it.id, targetId: r.id, status: 'ok' });
      } else {
        const message = r?.message ?? t('İşlenmedi');
        failed.set(it.id, message);
        log.results.push({ sobject: o.sobject, sourceId: it.id, status: r ? 'error' : 'skipped', message });
      }
    }
    if (ids.length) log.objects.push({ sobject: o.sobject, ids });
    done += o.ids.length;
    onCreated?.(log);
  }

  // Second pass: self references and cycle-breaking fields.
  const updates = new Map();
  for (const s of second) {
    const id = idMap.get(s.sourceId);
    const ref = idMap.get(s.ref);
    if (!id || !ref) continue;
    if (!updates.has(s.sobject)) updates.set(s.sobject, new Map());
    const byId = updates.get(s.sobject);
    byId.set(id, { ...(byId.get(id) ?? { Id: id }), [s.field]: ref });
  }
  for (const [sobject, byId] of updates) {
    if (log.stopped) break;
    onProgress?.({ sobject: t('{object} (2. geçiş)', { object: sobject }), done, total });
    const items = [...byId.values()].map((record, row) => ({ row, record }));
    const res = await runRest(target, { op: 'update', sobject, items });
    for (const it of items) {
      if (res[it.row]?.status === 'ok') log.second.ok++;
      else {
        log.second.error++;
        log.results.push({ sobject, sourceId: '', targetId: it.record.Id, status: 'error', message: t('2. geçiş: {message}', { message: res[it.row]?.message ?? t('İşlenmedi') }) });
      }
    }
  }
  log.idMap = Object.fromEntries([...idMap].filter(([s]) => data.records.has(s)));
  return log;
}

/** Deletes what a run created, children first. Refuses another org or production. */
export async function rollbackRun(target, run, { onProgress } = {}) {
  const org = await targetGuard(target);
  if (run.targetOrgId && org.Id !== run.targetOrgId) throw new Error(t('Bu çalıştırma başka bir org\'a ait; geri alma yapılmadı.'));
  const out = { deleted: 0, failed: [] };
  for (const o of [...run.objects].reverse()) {
    onProgress?.(o.sobject);
    const items = o.ids.map((Id, row) => ({ row, record: { Id } }));
    const res = await runRest(target, { op: 'delete', sobject: o.sobject, items });
    for (const it of items) {
      const r = res[it.row];
      // Master-detail children vanish with their parent: already deleted counts as done.
      if (r?.status === 'ok' || /ENTITY_IS_DELETED|INVALID_CROSS_REFERENCE_KEY/.test(r?.message ?? '')) out.deleted++;
      else out.failed.push({ sobject: o.sobject, id: it.record.Id, message: r?.message ?? t('İşlenmedi') });
    }
  }
  return out;
}

// --- Persistence (rollback data per target org, recipes per user) --------------------------

const runsKey = (orgId) => `sf-toolkit:seedRuns:${String(orgId).slice(0, 15)}`;
const RECIPES_KEY = 'sf-toolkit:seedRecipes';
const store = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const readJson = (s, key, fallback) => { try { return JSON.parse(s?.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; } };
const writeJson = (s, key, value) => { try { s?.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

/** Stored runs keep only what rollback needs (objects + ids). */
export const loadRuns = (orgId, s = store()) => readJson(s, runsKey(orgId), []);
export function saveRun(orgId, run, s = store()) {
  const slim = { id: run.id, at: run.at, source: run.source, target: run.target, targetOrgId: run.targetOrgId, targetName: run.targetName, root: run.root, objects: run.objects, rolledBack: run.rolledBack ?? null };
  const list = loadRuns(orgId, s).filter((r) => r.id !== run.id);
  return writeJson(s, runsKey(orgId), [slim, ...list].slice(0, 20));
}
export const removeRun = (orgId, id, s = store()) => writeJson(s, runsKey(orgId), loadRuns(orgId, s).filter((r) => r.id !== id));

export const loadRecipes = (s = store()) => readJson(s, RECIPES_KEY, {});
export function saveRecipe(name, config, s = store()) { const all = loadRecipes(s); all[name] = config; return writeJson(s, RECIPES_KEY, all); }
export function deleteRecipe(name, s = store()) { const all = loadRecipes(s); delete all[name]; return writeJson(s, RECIPES_KEY, all); }
