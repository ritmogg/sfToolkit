// "Deploy Öncesi Kontrol": what happens if these components are moved to the target org.
// Input parsing (ids, package.xml), per-check classification and report builders are pure
// (tested in Node). The run* loaders only issue SELECT queries through the given clients
// (GET); nothing is deployed, validated or written.

import { CS_TYPES, componentInfo, compareComponents, chunk } from './changeSet.js';
import { missingDependencies } from './csDependencies.js';
import { PACKAGE_TYPES, setupPath, fmtDateTime, mdCell } from './changes.js';
import { coverageRows, COVERAGE_TARGET, formatPct, orgWidePercent, ORG_WIDE_QUERY } from './coverage.js';
import { escapeSoql } from './sfApi.js';

export const id15 = (id) => String(id ?? '').slice(0, 15);
const quoted = (values) => values.map((v) => `'${escapeSoql(v)}'`).join(',');

// --- Levels --------------------------------------------------------------------------------

export const LEVELS = {
  sorun: { label: 'Sorun', tone: 'danger', rank: 4 },
  hata: { label: 'Hata', tone: 'danger', rank: 3 },
  dikkat: { label: 'Dikkat', tone: 'warn', rank: 2 },
  tamam: { label: 'Tamam', tone: 'ok', rank: 1 },
  atlandi: { label: 'Uygulanamaz', tone: '', rank: 0 },
};

/** Worst level of the rows (sorun > hata > dikkat > tamam); `empty` when there are none. */
export function worstLevel(rows, empty = 'tamam') {
  let best = null;
  for (const r of rows) if (LEVELS[r.level] && (!best || LEVELS[r.level].rank > LEVELS[best].rank)) best = r.level;
  return best ?? empty;
}

// --- Input -----------------------------------------------------------------------------------

/** Profiles: not a change set id prefix, but they decide whether FLS travels with the set. */
export const PROFILE_PREFIX = '00e';

const ID_RE = /(?<![A-Za-z0-9])([A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?)(?![A-Za-z0-9])/g;

/**
 * Component ids from free text (comma/space/newline separated, URLs allowed).
 * Only ids with a known component prefix count; other id-like tokens are reported.
 * @returns {{ids: string[], profiles: string[], unknown: string[]}}
 */
export function parseIdList(text) {
  const ids = [];
  const profiles = [];
  const unknown = [];
  const seen = new Set();
  for (const m of String(text ?? '').matchAll(ID_RE)) {
    const id = m[1];
    if (!/\d/.test(id) || /^0{15}/.test(id)) continue;
    const key = id15(id);
    if (seen.has(key)) continue;
    seen.add(key);
    const prefix = id.slice(0, 3);
    if (CS_TYPES[prefix]) ids.push(id);
    else if (prefix === PROFILE_PREFIX) profiles.push(id);
    else if (/^[a-zA-Z0-9]{2}[0-9A-Za-z]$/.test(prefix) && /^0/.test(prefix)) unknown.push(id);
  }
  return { ids, profiles, unknown };
}

const xmlText = (s) => String(s ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();

/**
 * package.xml → [{type, members[]}] (comments ignored, members de-duplicated).
 * @returns {{types: {type: string, members: string[]}[], version: string|null}}
 */
export function parsePackageXml(xml) {
  const src = String(xml ?? '').replace(/<!--[\s\S]*?-->/g, '');
  if (!/<types>/i.test(src)) throw new Error('package.xml içinde <types> bulunamadı');
  const types = [];
  for (const block of src.matchAll(/<types>([\s\S]*?)<\/types>/gi)) {
    const name = xmlText(block[1].match(/<name>([\s\S]*?)<\/name>/i)?.[1]);
    if (!name) continue;
    const members = [...new Set([...block[1].matchAll(/<members>([\s\S]*?)<\/members>/gi)].map((m) => xmlText(m[1])).filter(Boolean))];
    const existing = types.find((t) => t.type === name);
    if (existing) existing.members.push(...members.filter((m) => !existing.members.includes(m)));
    else types.push({ type: name, members });
  }
  const version = xmlText(src.match(/<version>([\s\S]*?)<\/version>/i)?.[1]) || null;
  return { types, version };
}

/** Metadata API type → change set id prefix (inverse of changes.PACKAGE_TYPES; Queue is a Group). */
export const TYPE_PREFIX = Object.fromEntries([
  ...Object.entries(PACKAGE_TYPES).filter(([p]) => CS_TYPES[p]).map(([p, type]) => [type, p]),
  ['Queue', '00G'],
]);

/** Drops a namespace prefix (`ns__Name` → `Name`); API names can't contain `__` otherwise. */
const stripNs = (s) => (/^[A-Za-z0-9]+__./.test(s) ? s.slice(s.indexOf('__') + 2) : s);
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * How to find a package.xml member in the source org.
 * @returns {{type, member, prefix?, local?, key?, folder?: boolean, profile?: boolean, error?: string}}
 *   local: value of the type's name field · key: componentInfo key it must match (case-insensitive)
 */
export function memberSpec(type, member) {
  const base = { type, member };
  if (type === 'Profile') return { ...base, profile: true };
  const prefix = TYPE_PREFIX[type];
  if (!prefix) return { ...base, error: 'Bu tür desteklenmiyor' };
  if (member.includes('*')) return { ...base, prefix, error: 'Joker (*) desteklenmiyor; bileşenleri tek tek yazın' };
  const dot = member.indexOf('.');
  switch (prefix) {
    case '00N': {
      if (dot < 1) return { ...base, prefix, error: 'Alan Nesne.Alan__c biçiminde olmalı' };
      const field = member.slice(dot + 1);
      if (!/__c$/i.test(field)) return { ...base, prefix, error: 'Standart alan; change set\'le taşınmaz' };
      return { ...base, prefix, local: stripNs(field.replace(/__c$/i, '')), key: member };
    }
    case '01I':
      if (!/__c$/i.test(member)) return { ...base, prefix, error: 'Standart nesne; yalnızca özel nesneler aranır' };
      return { ...base, prefix, local: stripNs(member.replace(/__c$/i, '')), key: member };
    case '03d': case '012':
      if (dot < 1) return { ...base, prefix, error: 'Nesne.Ad biçiminde olmalı' };
      return { ...base, prefix, local: stripNs(member.slice(dot + 1)), key: member };
    case '00h': {
      const dash = member.indexOf('-');
      if (dash < 1) return { ...base, prefix, error: 'Sayfa düzeni Nesne-Ad biçiminde olmalı' };
      const obj = member.slice(0, dash);
      const name = decode(member.slice(dash + 1));
      return { ...base, prefix, local: name, key: `${obj}.${name}` };
    }
    case '00X': case '00O': case '01Z': {
      const local = member.split('/').pop();
      if (!local || !member.includes('/')) return { ...base, prefix, error: 'Klasör/Ad biçiminde olmalı' };
      return { ...base, prefix, local, key: local, folder: true };
    }
    default:
      return { ...base, prefix, local: stripNs(member), key: member };
  }
}

/** All specs of a parsed package.xml. */
export function packageSpecs(parsed) {
  return parsed.types.flatMap((t) => t.members.map((m) => memberSpec(t.type, m)));
}

/**
 * Matches specs to componentInfo items by key (case-insensitive).
 * @returns {{resolved: {spec, item}[], notFound: object[]}}
 */
export function matchSpecs(specs, items) {
  const byKey = new Map();
  for (const it of items) byKey.set(`${it.prefix}|${String(it.key).toLowerCase()}`, it);
  const resolved = [];
  const notFound = [];
  for (const spec of specs) {
    const item = byKey.get(`${spec.prefix}|${String(spec.key).toLowerCase()}`);
    if (item) resolved.push({ spec, item });
    else notFound.push(spec);
  }
  return { resolved, notFound };
}

const runQuery = (client, t, soql) => (t.tooling ? client.toolingQuery(soql) : client.query(soql));

/**
 * package.xml members → ids in the source org (SELECT by name, then componentInfo for keys).
 * @returns {Promise<{ids: string[], profiles: string[], notFound: object[], unsupported: object[], errors: object[]}>}
 */
export async function resolvePackage(client, specs) {
  const profiles = specs.filter((s) => s.profile).map((s) => s.member);
  const unsupported = specs.filter((s) => s.error);
  const wanted = specs.filter((s) => !s.error && !s.profile);
  const byPrefix = new Map();
  for (const s of wanted) {
    if (!byPrefix.has(s.prefix)) byPrefix.set(s.prefix, []);
    byPrefix.get(s.prefix).push(s);
  }
  const errors = [];
  const found = [];
  await Promise.all([...byPrefix].map(async ([prefix, list]) => {
    const t = CS_TYPES[prefix];
    try {
      const names = [...new Set(list.map((s) => s.local))];
      for (const part of chunk(names)) {
        const rows = await runQuery(client, t, `SELECT Id FROM ${t.sobject} WHERE ${t.name} IN (${quoted(part)})`);
        found.push(...rows.map((r) => r.Id));
      }
    } catch (err) {
      errors.push({ type: t.label, message: err.message });
    }
  }));
  const info = found.length ? await componentInfo(client, found) : { items: [], errors: [] };
  errors.push(...info.errors);
  const { resolved, notFound } = matchSpecs(wanted, info.items);
  return { ids: [...new Set(resolved.map((r) => r.item.id))], profiles, notFound, unsupported, errors };
}

// --- Check 1: missing dependencies -------------------------------------------------------------

const refNames = (refs = []) => refs.map((r) => r.name).filter(Boolean).slice(0, 5).join(', ') + (refs.length > 5 ? ` +${refs.length - 5}` : '');

/**
 * @param {object} deps missingDependencies() result
 * @param {object[]|null} compared compareComponents(source, target, deps.items) or null without a target
 */
export function classifyDependencies(deps, compared) {
  const state = new Map((compared ?? []).map((c) => [id15(c.id), c]));
  const rows = deps.items.map((it) => {
    const c = state.get(id15(it.id));
    const base = { type: it.type, name: it.name, id: it.id, prefix: it.prefix, extra: refNames(it.refs), targetId: c?.targetId ?? null };
    if (!compared) return { ...base, level: 'dikkat', detail: 'Set\'te yok; hedef org seçilmediği için hedefte olup olmadığı bilinmiyor.' };
    if (!c || c.status === 'error') return { ...base, level: 'hata', detail: `Hedefte aranamadı${c?.message ? `: ${c.message}` : ''}.` };
    if (c.status === 'missing') return { ...base, level: 'sorun', detail: 'Set\'te yok ve hedefte de yok — deploy bu bileşen olmadan başarısız olur. Set\'e ekleyin.' };
    const diff = c.status === 'different' ? ' İçeriği kaynaktan farklı.' : c.status === 'same' ? ' İçeriği aynı.' : '';
    return { ...base, level: 'dikkat', detail: `Set\'te yok ama hedefte var — hedefteki sürümle çalışacak.${diff}` };
  });
  for (const m of deps.manual ?? []) {
    rows.push({ type: m.label, name: m.name, id: m.id, extra: refNames(m.refs), level: 'dikkat',
      detail: 'Bu tür otomatik aranamıyor; hedefte olup olmadığını elle kontrol edin ya da set\'e ekleyin.' });
  }
  const notes = [];
  const sk = deps.skipped ?? {};
  if (sk.standard || sk.managed) notes.push(`Standart (${sk.standard ?? 0}) ve yönetilen paket (${sk.managed ?? 0}) referansları sayılmadı; bunlar hedefte de olmalı.`);
  if (deps.truncated) notes.push('Bağımlılık sorgusu 2000 satır sınırına ulaştı; liste eksik olabilir.');
  (deps.errors ?? []).forEach((e) => notes.push(`${e.type} okunamadı: ${e.message}`));
  notes.push('Kaynak: Tooling MetadataComponentDependency (beta) — Apex içindeki dinamik referanslar görünmez.');
  const sorun = rows.filter((r) => r.level === 'sorun').length;
  return {
    level: worstLevel(rows),
    summary: rows.length
      ? `${rows.length} bağımlılık set'te yok${sorun ? `; ${sorun} tanesi hedefte de yok` : ''}.`
      : 'Set\'teki bileşenlerin kullandığı tüm özel bileşenler set\'te.',
    rows, notes,
  };
}

// --- Check 2: overwrite in target ----------------------------------------------------------------

const newer = (a, b) => Boolean(a && b && Date.parse(a) > Date.parse(b));
const when = (iso, by) => [iso ? fmtDateTime(iso) : '', by ?? ''].filter(Boolean).join(', ');

/**
 * @param {object[]} items componentInfo items of the set
 * @param {object[]} compared compareComponents(source, target, items)
 */
export function classifyOverwrite(items, compared) {
  const state = new Map(compared.map((c) => [id15(c.id), c]));
  const rows = items.map((it) => {
    const c = state.get(id15(it.id));
    const base = { type: it.type, name: it.name, id: it.id, prefix: it.prefix, targetId: c?.targetId ?? null,
      extra: c?.targetModified ? `hedef: ${when(c.targetModified, c.targetBy)} · kaynak: ${when(it.modified, it.by)}` : '' };
    if (!c || c.status === 'error') return { ...base, level: 'hata', detail: `Karşılaştırılamadı${c?.message ? `: ${c.message}` : ''}.` };
    const targetNewer = newer(c.targetModified, it.modified);
    switch (c.status) {
      case 'missing': return { ...base, level: 'tamam', state: 'Yeni', detail: 'Hedefte yok — yeni bileşen olarak eklenecek.' };
      case 'same': return { ...base, level: 'tamam', state: 'Aynı', detail: 'İçerik aynı — deploy bir şey değiştirmez.' };
      case 'different': return targetNewer
        ? { ...base, level: 'sorun', state: 'Farklı', detail: 'Hedefte kaynaktan daha yeni bir değişiklik var — üzerine yazılır, hedefteki değişiklik kaybolur.' }
        : { ...base, level: 'dikkat', state: 'Farklı', detail: 'İçerik farklı — hedefteki sürümün üzerine yazılacak.' };
      default: return targetNewer
        ? { ...base, level: 'dikkat', state: 'Var', detail: 'Hedefte var ve kaynaktan daha yeni değiştirilmiş; bu tür için içerik karşılaştırılamadı.' }
        : { ...base, level: 'tamam', state: 'Var', detail: 'Hedefte var; bu tür için içerik karşılaştırılamadı, üzerine yazılır.' };
    }
  });
  const count = (s) => rows.filter((r) => r.state === s).length;
  const sorun = rows.filter((r) => r.level === 'sorun').length;
  return {
    level: worstLevel(rows),
    summary: `${count('Yeni')} yeni, ${count('Farklı')} farklı${sorun ? ` (${sorun} tanesi hedefte daha yeni)` : ''}, ${count('Aynı')} aynı, ${count('Var')} karşılaştırılamayan.`,
    rows,
    notes: ['İçerik karşılaştırması: Apex/Visualforce kodu, flow (aktif ya da en yeni versiyon) ve validation rule metadata\'sı. Diğer türlerde yalnızca varlık ve tarih bakılır.'],
  };
}

// --- Check 3: test coverage -----------------------------------------------------------------------

const stripComments = (s) => String(s ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
/** Test class: @isTest in the source; without a readable body, by name. */
export function isTestClass(body, name = '') {
  if (body && body !== '(hidden)') return /@istest\b/i.test(stripComments(body));
  return /test/i.test(name);
}

/**
 * @param {{items: object[], aggregates: object[], bodies: Map<string,string>, orgWide?: number|null,
 *   targetOrgWide?: number|null, targetEnv?: string|null}} input  bodies: id15 → Body
 */
export function classifyCoverage({ items, aggregates = [], bodies = new Map(), orgWide = null, targetOrgWide = null, targetEnv = null }) {
  const apex = items.filter((it) => it.prefix === '01p' || it.prefix === '01q');
  const notes = ['Kapsam kaynak org\'un son test çalıştırmasından gelir (ApexCodeCoverageAggregate); testler burada çalıştırılmaz ve hedefteki sonuç farklı olabilir.',
    'Production\'a deploy\'da testler çalışır: org geneli en az %75 kapsam ve her trigger\'da en az bir kapsanan satır gerekir.'];
  if (!apex.length) return { level: 'atlandi', summary: 'Set\'te Apex sınıfı ya da trigger yok.', rows: [], notes: [] };
  const cov = new Map(coverageRows(aggregates).map((r) => [id15(r.id), r]));
  const rows = [];
  let tests = 0;
  for (const it of apex) {
    const base = { type: it.type, name: it.name, id: it.id, prefix: it.prefix };
    const isTrigger = it.prefix === '01q';
    if (!isTrigger && isTestClass(bodies.get(id15(it.id)), it.name)) {
      tests++;
      rows.push({ ...base, level: 'tamam', extra: 'test sınıfı', detail: 'Test sınıfı (@isTest).' });
      continue;
    }
    const c = cov.get(id15(it.id));
    if (!c) {
      rows.push({ ...base, level: 'sorun', extra: '%0', detail: isTrigger ? 'Hiç test edilmemiş — production deploy engeli.' : 'Kapsam verisi yok (hiçbir test çalıştırmamış).' });
      continue;
    }
    const pct = formatPct(c.pct);
    if (!c.total) rows.push({ ...base, level: 'tamam', extra: '—', detail: 'Çalıştırılabilir satır yok.' });
    else if (!c.covered) rows.push({ ...base, level: 'sorun', extra: pct, detail: isTrigger ? 'Trigger %0 kapsanıyor — production deploy engeli.' : 'Hiç kapsanmıyor (%75 altı).' });
    else if (c.pct < COVERAGE_TARGET) rows.push({ ...base, level: isTrigger ? 'dikkat' : 'sorun', extra: pct, detail: `%75 altı (${c.covered}/${c.total} satır).` });
    else rows.push({ ...base, level: 'tamam', extra: pct, detail: `Yeterli (${c.covered}/${c.total} satır).` });
  }
  const code = apex.length - tests;
  if (code && !tests) {
    rows.push({ type: 'Not', name: 'Test sınıfı yok', level: 'dikkat', extra: '',
      detail: 'Set\'te test sınıfı yok. Hedefte "belirtilen testleri çalıştır" seçilecekse bu kodu kapsayan test sınıflarını da set\'e ekleyin.' });
  }
  if (orgWide != null) notes.push(`Kaynak org geneli kapsam: %${orgWide}.`);
  if (targetOrgWide != null) {
    notes.push(`Hedef org geneli kapsam: %${targetOrgWide}.`);
    if (targetEnv === 'prod' && targetOrgWide < COVERAGE_TARGET * 100) {
      rows.push({ type: 'Org', name: 'Hedef org geneli kapsam', level: 'sorun', extra: `%${targetOrgWide}`, detail: 'Production\'da org geneli kapsam %75\'in altında; deploy testleri geçemez.' });
    }
  }
  const low = rows.filter((r) => r.level === 'sorun').length;
  return {
    level: worstLevel(rows),
    summary: `${code} kod bileşeni, ${tests} test sınıfı${low ? `; ${low} sorunlu` : ''}.`,
    rows, notes,
  };
}

// --- Check 4: flows -------------------------------------------------------------------------------

const ver = (def, rel) => def?.[rel]?.VersionNumber ?? null;

/**
 * @param {object[]} items componentInfo items (flows are filtered here)
 * @param {Map<string,object>} sourceDefs id15 → FlowDefinition (ActiveVersion/LatestVersion.VersionNumber)
 * @param {Map<string,object>|null} targetDefs lower-case DeveloperName → FlowDefinition, null without a target
 */
export function classifyFlows(items, sourceDefs, targetDefs) {
  const flows = items.filter((it) => it.prefix === '300');
  if (!flows.length) return { level: 'atlandi', summary: 'Set\'te flow yok.', rows: [], notes: [] };
  const rows = flows.map((it) => {
    const s = sourceDefs.get(id15(it.id));
    const t = targetDefs ? targetDefs.get(String(it.localName ?? s?.DeveloperName ?? '').toLowerCase()) : undefined;
    const sa = ver(s, 'ActiveVersion');
    const sl = ver(s, 'LatestVersion');
    const ta = ver(t, 'ActiveVersion');
    const parts = [`kaynak: ${sa ? `aktif v${sa}` : 'aktif yok'}${sl && sl !== sa ? ` · en yeni v${sl}` : ''}`];
    if (targetDefs) parts.push(`hedef: ${!t ? 'yok' : ta ? `aktif v${ta}` : 'aktif yok'}`);
    const base = { type: it.type, name: it.name, id: it.id, prefix: it.prefix, targetId: t?.Id ?? null, extra: parts.join(' → ') };
    if (!s) return { ...base, level: 'hata', detail: 'Kaynakta flow tanımı okunamadı.' };
    if (!sa) return { ...base, level: 'dikkat', detail: `Kaynakta aktif versiyon yok; en yeni versiyon (v${sl ?? '?'}) taşınır ve hedefte pasif kalır.` };
    if (sl && sl > sa) return { ...base, level: 'dikkat', detail: `Kaynakta aktif v${sa}'den yeni bir taslak (v${sl}) var; change set aktif versiyonu taşır, taslak gitmez.` };
    if (!targetDefs) return { ...base, level: 'tamam', detail: `Aktif v${sa} taşınır.` };
    if (!t) return { ...base, level: 'tamam', detail: 'Hedefte yok; yeni flow olarak gelir. Deploy sonrası etkinleştirmeyi kontrol edin.' };
    if (ta) return { ...base, level: 'tamam', detail: `Hedefte v${ta} aktif; gelen sürüm yeni bir versiyon olarak eklenir. Etkinleştirmeyi kontrol edin.` };
    return { ...base, level: 'dikkat', detail: 'Hedefte bu flow\'un aktif versiyonu yok; gelen versiyon da pasif gelebilir.' };
  });
  return {
    level: worstLevel(rows),
    summary: `${flows.length} flow; ${rows.filter((r) => r.level !== 'tamam').length} tanesi dikkat istiyor.`,
    rows,
    notes: [
      'Change set flow\'un aktif versiyonunu, aktif versiyon yoksa en yeni versiyonunu taşır; hedefte yeni bir versiyon olarak eklenir.',
      'Production\'da flow\'lar varsayılan olarak pasif gelir. Process Automation Settings\'te "Deploy processes and flows as active" açıksa aktif gelir; bu durumda flow test kapsamı da istenir.',
    ],
  };
}

// --- Check 5: FLS / profiles ------------------------------------------------------------------

/**
 * @param {object[]} items componentInfo items
 * @param {{profiles?: string[]}} extra profiles in the input (ids or package.xml names)
 */
export function classifyFls(items, { profiles = [] } = {}) {
  const needs = items.filter((it) => it.prefix === '00N' || it.prefix === '01I');
  const permSets = items.filter((it) => it.prefix === '0PS' || it.prefix === '0PG');
  if (!needs.length) return { level: 'atlandi', summary: 'Set\'te özel alan ya da nesne yok.', rows: [], notes: [] };
  const holders = [...permSets.map((p) => p.name), ...profiles];
  const covered = holders.length > 0;
  const rows = needs.map((it) => ({
    type: it.type, name: it.name, id: it.id, prefix: it.prefix, extra: '',
    level: covered ? 'tamam' : 'dikkat',
    detail: covered ? 'Set\'teki profil/permission set bu bileşenin yetkisini taşıyabilir.' : 'FLS / nesne yetkisi taşınmaz; hedefte kimse göremeyebilir.',
  }));
  return {
    level: covered ? 'tamam' : 'dikkat',
    summary: covered
      ? `${needs.length} alan/nesne; yetki için set'te: ${holders.slice(0, 5).join(', ')}${holders.length > 5 ? '…' : ''}.`
      : `${needs.length} alan/nesne var ama set'te profil ya da permission set yok — FLS taşınmaz.`,
    rows,
    notes: ['Change set\'teki profil/permission set yalnızca set\'teki bileşenlere ait yetkileri (FLS, nesne, Apex sınıfı, sekme) taşır.'],
  };
}

// --- Check 6: target org --------------------------------------------------------------------------

/** prod | sandbox | dev | unknown (same rule as the env badge). */
export function orgEnv(org) {
  if (!org) return 'unknown';
  if (org.IsSandbox) return 'sandbox';
  if (/Developer/i.test(org.OrganizationType ?? '')) return 'dev';
  return 'prod';
}

export const ENV_LABELS = { prod: 'Production', sandbox: 'Sandbox', dev: 'Developer Edition', unknown: 'Bilinmiyor' };

export function classifyTarget(org, { error = null, selected = true } = {}) {
  if (!selected) return { level: 'atlandi', summary: 'Hedef org seçilmedi; hedefe bağlı kontroller atlandı.', rows: [], notes: [], env: null };
  if (error || !org) return { level: 'hata', summary: `Hedef org okunamadı${error ? `: ${error.message ?? error}` : ''}.`, rows: [], notes: [], env: 'unknown' };
  const env = orgEnv(org);
  const row = { type: 'Org', name: org.Name ?? '', id: '', targetId: org.Id ?? null, extra: `${ENV_LABELS[env]} · ${org.OrganizationType ?? ''}${org.InstanceName ? ` · ${org.InstanceName}` : ''}` };
  if (env === 'prod') {
    return {
      env, level: 'dikkat',
      summary: 'Hedef production. Önce "Validate" ile doğrulayın; testler çalışır.',
      rows: [{ ...row, level: 'dikkat', detail: 'Production: deploy öncesi Validate çalıştırın (RunLocalTests ya da belirtilen testler), başarılı doğrulamadan sonra Quick Deploy kullanılabilir.' }],
      notes: ['Production deploy\'unda Apex testleri çalışır; org geneli %75 kapsam ve her trigger için kapsam gerekir.', 'Kullanıcıların az olduğu bir saatte deploy edin; flow\'lar ve Apex anında devreye girer.'],
    };
  }
  return { env, level: 'tamam', summary: `Hedef ${ENV_LABELS[env].toLowerCase()} org.`, rows: [{ ...row, level: 'tamam', detail: 'Production değil; testler yalnızca istenirse çalışır.' }], notes: [] };
}

// --- Report -------------------------------------------------------------------------------------

export const CHECKS = [
  { id: 'target', title: 'Hedef org türü' },
  { id: 'deps', title: 'Eksik bağımlılıklar' },
  { id: 'overwrite', title: 'Hedefte üzerine yazma' },
  { id: 'coverage', title: 'Test kapsamı' },
  { id: 'flows', title: 'Flow\'lar' },
  { id: 'fls', title: 'Profil / permission set (FLS)' },
];

/** Check-level and row-level counts. */
export function summarizeChecks(checks) {
  const out = { checks: { sorun: 0, dikkat: 0, tamam: 0, hata: 0, atlandi: 0 }, rows: { sorun: 0, dikkat: 0, tamam: 0, hata: 0 } };
  for (const c of checks) {
    if (!c?.level) continue;
    out.checks[c.level] = (out.checks[c.level] ?? 0) + 1;
    for (const r of c.rows ?? []) if (r.level in out.rows) out.rows[r.level]++;
  }
  return out;
}

/** Overall verdict for the banner. */
export function verdict(checks) {
  const s = summarizeChecks(checks);
  if (s.checks.sorun) return { level: 'sorun', text: `${s.rows.sorun} sorun var — deploy başarısız olabilir ya da hedefteki değişiklikler kaybolabilir.` };
  if (s.checks.hata) return { level: 'hata', text: 'Bazı kontroller çalışmadı; sonuç eksik.' };
  if (s.checks.dikkat) return { level: 'dikkat', text: `Engelleyici sorun yok; ${s.rows.dikkat} madde dikkat istiyor.` };
  return { level: 'tamam', text: 'Engelleyici bir şey bulunmadı.' };
}

export const CSV_COLUMNS = ['Kontrol', 'Kontrol durumu', 'Durum', 'Tür', 'Ad', 'Ayrıntı', 'Açıklama', 'Id', 'Hedef Id'];

export function csvRows(checks) {
  const out = [];
  for (const c of checks) {
    if (!c?.level) continue;
    const head = { Kontrol: c.title, 'Kontrol durumu': LEVELS[c.level].label };
    if (!c.rows?.length) out.push({ ...head, Durum: '', Tür: '', Ad: '', Ayrıntı: '', Açıklama: c.summary, Id: '', 'Hedef Id': '' });
    for (const r of c.rows ?? []) {
      out.push({ ...head, Durum: LEVELS[r.level]?.label ?? '', Tür: r.type ?? '', Ad: r.name ?? '', Ayrıntı: r.extra ?? '', Açıklama: r.detail ?? '', Id: r.id ?? '', 'Hedef Id': r.targetId ?? '' });
    }
  }
  return out;
}

const box = (level) => (level === 'tamam' || level === 'atlandi' ? '[x]' : '[ ]');

/**
 * Markdown deploy checklist for a ticket.
 * @param {{source: {name, host}, target: {name, host, env}|null, items: object[], checks: object[], generatedAt?: Date, notes?: string[]}} r
 */
export function buildMarkdown({ source, target, items, checks, generatedAt = new Date(), notes = [] }) {
  const v = verdict(checks);
  const out = ['# Deploy Öncesi Kontrol', ''];
  out.push(`- **Kaynak:** ${[source?.name, source?.host ? `(${source.host})` : ''].filter(Boolean).join(' ')}`);
  out.push(`- **Hedef:** ${target ? `${[target.name, target.host ? `(${target.host})` : ''].filter(Boolean).join(' ')}${target.env ? ` — ${ENV_LABELS[target.env] ?? target.env}` : ''}` : '_seçilmedi_'}`);
  out.push(`- **Bileşen:** ${items.length}`, `- **Hazırlanma:** ${fmtDateTime(generatedAt)}`, `- **Sonuç:** ${LEVELS[v.level].label} — ${v.text}`, '');
  out.push('## Kontrol listesi', '');
  for (const c of checks) if (c?.level) out.push(`- ${box(c.level)} **${c.title}** — ${LEVELS[c.level].label}: ${mdCell(c.summary)}`);
  out.push('');
  for (const c of checks) {
    if (!c?.level || !c.rows?.length) continue;
    out.push(`## ${c.title} (${LEVELS[c.level].label})`, '', '| Durum | Tür | Ad | Ayrıntı | Açıklama |', '|---|---|---|---|---|');
    const sorted = [...c.rows].sort((a, b) => (LEVELS[b.level]?.rank ?? 0) - (LEVELS[a.level]?.rank ?? 0));
    sorted.forEach((r) => out.push(`| ${LEVELS[r.level]?.label ?? ''} | ${mdCell(r.type)} | \`${mdCell(r.name)}\` | ${mdCell(r.extra)} | ${mdCell(r.detail)} |`));
    (c.notes ?? []).forEach((n) => out.push('', `_${mdCell(n)}_`));
    out.push('');
  }
  out.push('## Bileşenler', '', '| Tür | Ad | Son değiştiren | Tarih |', '|---|---|---|---|');
  [...items].sort((a, b) => a.type.localeCompare(b.type, 'tr') || a.name.localeCompare(b.name, 'en'))
    .forEach((it) => out.push(`| ${mdCell(it.type)} | \`${mdCell(it.name)}\` | ${mdCell(it.by ?? '—')} | ${it.modified ? fmtDateTime(it.modified) : ''} |`));
  out.push('');
  notes.filter(Boolean).forEach((n) => out.push(`_${mdCell(n)}_`, ''));
  out.push('_SF Toolkit — salt-okunur kontrol; hiçbir şey deploy edilmedi ya da doğrulanmadı._');
  return `${out.join('\n')}\n`;
}

/** Setup path of a row in the org it belongs to (source id, or target id when `target`). */
export function rowSetupPath(row, { target = false } = {}) {
  const id = target ? row.targetId : row.id;
  if (!id || !/^[a-zA-Z0-9]{15,18}$/.test(id)) return null;
  return setupPath({ id, prefix: String(id).slice(0, 3) });
}

// --- Loaders (SELECT only) -------------------------------------------------------------------

export async function runDependencyCheck(source, target, ids) {
  const deps = await missingDependencies(source, ids);
  const compared = target && deps.items.length ? await compareComponents(source, target, deps.items) : target ? [] : null;
  return classifyDependencies(deps, compared);
}

export async function runOverwriteCheck(source, target, items) {
  return classifyOverwrite(items, await compareComponents(source, target, items));
}

const BODY_CHUNK = 25;

export async function runCoverageCheck(source, items, { target = null, targetEnv = null } = {}) {
  const apex = items.filter((it) => it.prefix === '01p' || it.prefix === '01q');
  if (!apex.length) return classifyCoverage({ items });
  const ids = apex.map((it) => it.id);
  const aggregates = [];
  for (const part of chunk(ids)) {
    aggregates.push(...await source.toolingQuery(`SELECT ApexClassOrTriggerId, ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId IN (${quoted(part)})`));
  }
  const bodies = new Map();
  const classIds = apex.filter((it) => it.prefix === '01p').map((it) => it.id);
  for (const part of chunk(classIds, BODY_CHUNK)) {
    (await source.toolingQuery(`SELECT Id, Body FROM ApexClass WHERE Id IN (${quoted(part)})`)).forEach((r) => bodies.set(id15(r.Id), r.Body));
  }
  const [orgWide, targetOrgWide] = await Promise.all([
    source.toolingQuery(ORG_WIDE_QUERY).then(orgWidePercent, () => null),
    target ? target.toolingQuery(ORG_WIDE_QUERY).then(orgWidePercent, () => null) : null,
  ]);
  return classifyCoverage({ items, aggregates, bodies, orgWide, targetOrgWide, targetEnv });
}

const FLOW_DEF_FIELDS = 'Id, DeveloperName, NamespacePrefix, ActiveVersionId, LatestVersionId, ActiveVersion.VersionNumber, LatestVersion.VersionNumber';

export async function runFlowCheck(source, target, items) {
  const flows = items.filter((it) => it.prefix === '300');
  if (!flows.length) return classifyFlows(items, new Map(), null);
  const sourceDefs = new Map();
  for (const part of chunk(flows.map((f) => f.id))) {
    (await source.toolingQuery(`SELECT ${FLOW_DEF_FIELDS} FROM FlowDefinition WHERE Id IN (${quoted(part)})`)).forEach((d) => sourceDefs.set(id15(d.Id), d));
  }
  let targetDefs = null;
  if (target) {
    targetDefs = new Map();
    const names = [...new Set(flows.map((f) => f.localName).filter(Boolean))];
    for (const part of chunk(names)) {
      (await target.toolingQuery(`SELECT ${FLOW_DEF_FIELDS} FROM FlowDefinition WHERE DeveloperName IN (${quoted(part)}) AND NamespacePrefix = null`))
        .forEach((d) => targetDefs.set(d.DeveloperName.toLowerCase(), d));
    }
  }
  return classifyFlows(items, sourceDefs, targetDefs);
}

export async function runTargetCheck(target) {
  if (!target) return classifyTarget(null, { selected: false });
  try {
    return classifyTarget(await target.orgInfo());
  } catch (err) {
    return classifyTarget(null, { error: err });
  }
}
