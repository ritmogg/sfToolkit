// "Sabit Id Taraması": record Ids hardcoded in metadata (Apex, Visualforce, LWC/Aura, flows,
// validation rules, formula fields, custom labels, custom metadata / settings) — the classic
// sandbox → prod deploy bug. Pure logic (no chrome.*, no I/O), tested in Node; the module runs
// the queries (GET only).

import { tk } from '../i18n/index.js';
import { escapeSoql } from './sfApi.js';
import { chunkIds, inList } from './dependencies.js';
import { LEVELS, levelCounts } from './refreshCheck.js';

export { LEVELS, levelCounts };

// --- Sources ---------------------------------------------------------------------------------

/** Scanned metadata kinds (deep link `types=apex,flow,…`). */
export const SOURCES = [
  { id: 'apex', label: tk('Apex sınıfları'), short: tk('Apex sınıfı') },
  { id: 'trigger', label: tk("Apex trigger'lar"), short: 'Trigger' },
  { id: 'vf', label: 'Visualforce', short: 'Visualforce' },
  { id: 'lwc', label: 'LWC', short: 'LWC' },
  { id: 'aura', label: 'Aura', short: 'Aura' },
  { id: 'flow', label: tk("Flow'lar"), short: 'Flow' },
  { id: 'vr', label: tk("Validation rule'lar"), short: 'Validation rule' },
  { id: 'formula', label: tk('Formül alanları'), short: tk('Formül alanı') },
  { id: 'label', label: tk("Custom label'lar"), short: 'Custom label' },
  { id: 'cmdt', label: 'Custom metadata', short: 'Custom metadata' },
  { id: 'setting', label: tk("Custom setting'ler"), short: 'Custom setting' },
];
export const SOURCE_IDS = SOURCES.map((s) => s.id);
export const sourceDef = (id) => SOURCES.find((s) => s.id === id) ?? null;

/** `types` URL parameter → known source ids (all when empty / nothing valid). */
export function parseTypes(param) {
  const ids = String(param ?? '').split(',').map((s) => s.trim()).filter((s) => SOURCE_IDS.includes(s));
  return ids.length ? [...new Set(ids)] : [...SOURCE_IDS];
}

// Caps: per-record GETs are expensive, everything else is a bulk query.
export const FLOW_CAP = 300;
export const VR_CAP = 300;
export const FORMULA_OBJECT_CAP = 200;
export const CMDT_TYPE_CAP = 100;
export const SETTING_TYPE_CAP = 100;
export const RECORD_LIMIT = 2000;
export const PARALLEL = 6;

// --- Queries ---------------------------------------------------------------------------------

export const APEX_CLASS_QUERY = 'SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null';
export const APEX_TRIGGER_QUERY = 'SELECT Id, Name, Body, TableEnumOrId FROM ApexTrigger WHERE NamespacePrefix = null';
export const VF_PAGE_QUERY = 'SELECT Id, Name, Markup FROM ApexPage WHERE NamespacePrefix = null';
export const VF_COMPONENT_QUERY = 'SELECT Id, Name, Markup FROM ApexComponent WHERE NamespacePrefix = null';
/** Tooling; Source is returned in bulk (verified). */
export const LWC_QUERY = `SELECT Id, FilePath, Source, LightningComponentBundleId, LightningComponentBundle.DeveloperName
  FROM LightningComponentResource WHERE LightningComponentBundle.NamespacePrefix = null`;
/** Tooling. */
export const AURA_QUERY = `SELECT Id, DefType, Source, AuraDefinitionBundleId, AuraDefinitionBundle.DeveloperName
  FROM AuraDefinition WHERE AuraDefinitionBundle.NamespacePrefix = null`;
/** Tooling; metadata is read per active version. */
export const FLOW_DEFS_QUERY = `SELECT Id, DeveloperName, MasterLabel, ActiveVersionId FROM FlowDefinition
  WHERE ActiveVersionId != null AND NamespacePrefix = null ORDER BY DeveloperName`;
/** Tooling; the formula (`Metadata.errorConditionFormula`) is single-row only → one GET per rule. */
export const VR_LIST_QUERY = `SELECT Id, ValidationName, Active, EntityDefinition.QualifiedApiName FROM ValidationRule
  WHERE NamespacePrefix = null ORDER BY ValidationName`;
/** Tooling; standard objects with custom fields (TableEnumOrId is a name for them, 01I… for custom objects). */
export const CUSTOM_FIELD_OBJECTS_QUERY = 'SELECT TableEnumOrId FROM CustomField WHERE NamespacePrefix = null';
/** Tooling. */
export const LABEL_QUERY = 'SELECT Id, Name, Value, Language FROM ExternalString WHERE NamespacePrefix = null';

/** Custom metadata / settings: own (not namespaced) object names from describeGlobal. */
const isOwn = (name) => String(name ?? '').split('__').length === 2;
export const cmdtTypes = (sobjects) => (sobjects ?? []).filter((s) => /__mdt$/.test(s.name) && isOwn(s.name) && s.queryable !== false).map((s) => s.name).sort();
export const settingTypes = (sobjects) => (sobjects ?? []).filter((s) => s.customSetting && isOwn(s.name) && s.queryable !== false).map((s) => s.name).sort();

/** Objects whose formula fields are read from describe: own custom objects + standard objects with custom fields. */
export function formulaObjects(sobjects, customFieldRows = []) {
  const names = new Set((sobjects ?? []).map((s) => s.name));
  const out = new Set();
  for (const s of sobjects ?? []) if (s.custom && /__c$/.test(s.name) && isOwn(s.name) && !s.customSetting) out.add(s.name);
  for (const r of customFieldRows) {
    const t = r.TableEnumOrId;
    if (t && !/^[a-zA-Z0-9]{3}[0-9]/.test(t) && !t.includes('__') && names.has(t)) out.add(t);
  }
  return [...out].sort();
}

/** Formula / default-value formulas of custom fields in a describe result. */
export function describeFormulas(describe) {
  const out = [];
  for (const f of describe?.fields ?? []) {
    if (!f.custom || !isOwn(f.name)) continue;
    if (f.calculatedFormula) out.push({ field: f.name, label: f.label, formula: f.calculatedFormula, kind: 'formula' });
    if (f.defaultValueFormula) out.push({ field: f.name, label: f.label, formula: f.defaultValueFormula, kind: 'default' });
  }
  return out;
}

const TEXT_TYPES = new Set(['string', 'textarea', 'url', 'email', 'phone', 'encryptedstring', 'picklist', 'multipicklist']);

/** SOQL for the text fields of a custom metadata type / custom setting (null when it has none). */
export function textFieldsQuery(describe, kind) {
  const fields = (describe?.fields ?? []).filter((f) => f.custom && TEXT_TYPES.has(f.type)).map((f) => f.name);
  if (!fields.length) return null;
  const nameField = kind === 'cmdt' ? 'DeveloperName' : 'Name';
  return { fields, soql: `SELECT Id, ${nameField}, ${fields.join(', ')} FROM ${describe.name} LIMIT ${RECORD_LIMIT}` };
}

// --- Id format -------------------------------------------------------------------------------

const CHECKSUM_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';

/** The 3-char case checksum that turns a 15-char Id into the 18-char form. */
export function idChecksum(id15) {
  let out = '';
  for (let chunk = 0; chunk < 3; chunk++) {
    let bits = 0;
    for (let i = 0; i < 5; i++) {
      const c = id15[chunk * 5 + i];
      if (c >= 'A' && c <= 'Z') bits |= 1 << i;
    }
    out += CHECKSUM_CHARS[bits];
  }
  return out;
}

export const to18 = (id) => (String(id).length === 15 ? id + idChecksum(id) : String(id));
/** 18-char Id whose suffix matches the case checksum (suffix compared case-insensitively). */
export const isValid18 = (id) => /^[a-zA-Z0-9]{18}$/.test(id ?? '') && idChecksum(id.slice(0, 15)) === id.slice(15).toUpperCase();

export const MASTER_RECORD_TYPE = '012000000000000';

/** Synthetic Ids used in tests / docs: all zeros but the last 1–2 chars, or the "xx" pod placeholder (005xx000001Sv6L). */
export const isPlaceholderId = (id) => /^0+[0-9A-Za-z]{0,2}$/.test(String(id).slice(3, 15)) || String(id).slice(3, 5) === 'xx';

/** Well-known key prefixes (same in every org), used on top of describeGlobal. */
export const WELL_KNOWN_PREFIXES = {
  '001': 'Account', '003': 'Contact', '005': 'User', '006': 'Opportunity', '00Q': 'Lead', '500': 'Case',
  '00D': 'Organization', '00E': 'UserRole', '00G': 'Group', '00e': 'Profile', '012': 'RecordType',
  '0PS': 'PermissionSet', '0PG': 'PermissionSetGroup', '00X': 'EmailTemplate', '00l': 'Folder', '00O': 'Report',
  '01Z': 'Dashboard', '015': 'Document', '01m': 'BusinessHours', '01s': 'Pricebook2', '01t': 'Product2',
  '01u': 'PricebookEntry', '0D2': 'OrgWideEmailAddress', '081': 'StaticResource', '01p': 'ApexClass',
  '01q': 'ApexTrigger', '066': 'ApexPage', '300': 'FlowDefinition', '301': 'Flow', '00N': 'CustomField',
  '01I': 'CustomEntityDefinition', '01W': 'WorkflowAlert', '0DB': 'Network', '069': 'ContentDocument',
  '068': 'ContentVersion', '00T': 'Task', '00U': 'Event', '701': 'Campaign', '02s': 'EmailMessage',
  '0Lm': 'NamedCredential', '0XA': 'ExternalCredential', '04t': 'Package2Version', '0Ql': 'SlaProcess',
  '552': 'EntitlementProcess', '550': 'Entitlement', '0F9': 'CollaborationGroup', '0FB': 'Queue',
};

/**
 * Prefix → { object, tooling } from describeGlobal (standard API first, then Tooling-only objects,
 * then the well-known list).
 */
export function prefixMap(sobjects = [], toolingSobjects = []) {
  const map = new Map();
  for (const s of sobjects) if (s.keyPrefix && !map.has(s.keyPrefix)) map.set(s.keyPrefix, { object: s.name, tooling: false });
  for (const s of toolingSobjects) if (s.keyPrefix && !map.has(s.keyPrefix)) map.set(s.keyPrefix, { object: s.name, tooling: true });
  for (const [p, object] of Object.entries(WELL_KNOWN_PREFIXES)) if (!map.has(p)) map.set(p, { object, tooling: false, guessed: true });
  return map;
}

/**
 * Is this 15/18-char token a record Id? Returns { id, id15, prefix, harmless } or null.
 * 18-char: case checksum must match. 15-char: key prefix must be known. Both: digit at the reserved
 * position (index 5), at least one letter, and not an all-zero constant (Master record type
 * 012000000000000 is kept but marked harmless).
 */
export function checkCandidate(token, prefixes) {
  const tok = String(token ?? '');
  if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(tok)) return null;
  const id15 = tok.slice(0, 15);
  if (tok.length === 18 && !isValid18(tok)) return null;
  const prefix = id15.slice(0, 3);
  if (/^.{3}0{12}$/.test(id15)) return prefix === '012' ? { id: tok, id15, prefix, harmless: true } : null;
  if (!/[0-9]/.test(id15[5]) || !/[a-zA-Z]/.test(id15)) return null;
  const digits = id15.replace(/[^0-9]/g, '').length;
  if (digits < 3) return null;
  const known = prefixes ? (prefixes.has ? prefixes.has(prefix) : prefix in prefixes) : false;
  if (tok.length === 15 && !known) return null;
  return { id: tok, id15, prefix, harmless: false };
}

const ID_TOKEN_RE = /(?<![A-Za-z0-9_])[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9_])/g;

/** Ids in a text: [{ id, id15, prefix, harmless, index }]. */
export function findIds(text, prefixes) {
  const out = [];
  const src = String(text ?? '');
  for (const m of src.matchAll(ID_TOKEN_RE)) {
    const c = checkCandidate(m[0], prefixes);
    if (c) out.push({ ...c, index: m.index });
  }
  return out;
}

// --- Comments --------------------------------------------------------------------------------

/**
 * Replaces comments with spaces (newlines kept, so offsets and line numbers stay valid).
 * lang: 'apex' ('…' strings, // and block comments), 'js' (' " ` strings too), 'css' / 'formula'
 * (block comments only, quotes respected), 'markup' (<!-- --> only).
 */
export function stripComments(src, lang = 'apex') {
  const s = String(src ?? '');
  const out = s.split('');
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' '; };
  if (lang === 'markup') {
    let i = 0;
    while ((i = s.indexOf('<!--', i)) >= 0) {
      const end = s.indexOf('-->', i + 4);
      const stop = end < 0 ? s.length : end + 3;
      blank(i, stop);
      i = stop;
    }
    return out.join('');
  }
  const quotes = lang === 'js' ? "'\"`" : lang === 'apex' ? "'" : "'\"";
  const lineComments = lang === 'apex' || lang === 'js';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quotes.includes(c)) {
      i++;
      while (i < s.length && s[i] !== c) {
        if (s[i] === '\\') i++;
        else if (s[i] === '\n' && c !== '`' && lang !== 'formula') break;
        i++;
      }
      continue;
    }
    if (c === '/' && s[i + 1] === '/' && lineComments) {
      const end = s.indexOf('\n', i);
      const stop = end < 0 ? s.length : end;
      blank(i, stop);
      i = stop - 1;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      const stop = end < 0 ? s.length : end + 2;
      blank(i, stop);
      i = stop - 1;
    }
  }
  return out.join('');
}

/** Comment syntax of an LWC file / Aura definition. */
export function langOf({ filePath, defType } = {}) {
  if (filePath) {
    const ext = String(filePath).split('.').pop().toLowerCase();
    return ext === 'js' || ext === 'ts' ? 'js' : ext === 'css' ? 'css' : 'markup';
  }
  const t = String(defType ?? '').toUpperCase();
  return ['CONTROLLER', 'HELPER', 'RENDERER'].includes(t) ? 'js' : ['STYLE', 'TOKENS'].includes(t) ? 'css' : 'markup';
}

export const isTestClass = (body) => /@\s*isTest\b/i.test(stripComments(body, 'apex'));

// --- Scanning --------------------------------------------------------------------------------

const SNIPPET_MAX = 160;

/** The line around `index` (trimmed, at most SNIPPET_MAX chars, centred on the match). */
export function snippetAt(text, index, length = 18) {
  const src = String(text ?? '');
  const start = src.lastIndexOf('\n', index - 1) + 1;
  const endNl = src.indexOf('\n', index);
  const end = endNl < 0 ? src.length : endNl;
  let line = src.slice(start, end);
  let pos = index - start;
  const lead = line.length - line.trimStart().length;
  line = line.trim();
  pos -= lead;
  if (line.length <= SNIPPET_MAX) return line;
  const from = Math.max(0, Math.min(pos - Math.floor((SNIPPET_MAX - length) / 2), line.length - SNIPPET_MAX));
  return `${from > 0 ? '…' : ''}${line.slice(from, from + SNIPPET_MAX)}${from + SNIPPET_MAX < line.length ? '…' : ''}`;
}

const lineNumber = (text, index) => {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};

/** Ids in source code outside comments: [{ id, …, line, snippet }] (snippet from the original text). */
export function scanCode(body, prefixes, lang = 'apex') {
  const src = String(body ?? '');
  return findIds(stripComments(src, lang), prefixes).map((m) => ({ ...m, line: lineNumber(src, m.index), snippet: snippetAt(src, m.index, m.id.length) }));
}

/** Ids in a short text (label value, formula, field value): [{ id, …, snippet }]. */
export function scanText(text, prefixes, lang = null) {
  const src = String(text ?? '');
  const clean = lang ? stripComments(src, lang) : src;
  return findIds(clean, prefixes).map((m) => ({ ...m, snippet: snippetAt(src.replace(/\r?\n/g, ' '), m.index, m.id.length) }));
}

/**
 * Ids in flow metadata: walks every string value and reports the element (top-level collection +
 * element name) and the property path inside it, e.g. "decisions › Is_VIP" / "rules › conditions › rightValue › stringValue".
 */
export function scanFlow(meta, prefixes) {
  const out = [];
  const walk = (node, path, element) => {
    if (typeof node === 'string') {
      for (const m of findIds(node, prefixes)) out.push({ ...m, element: element ?? '', path: path.join(' › '), snippet: snippetAt(node.replace(/\r?\n/g, ' '), m.index, m.id.length) });
      return;
    }
    if (Array.isArray(node)) { node.forEach((x) => walk(x, path, element)); return; }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (v == null || k === 'attributes') continue;
      if (!element && path.length === 0 && v && typeof v === 'object') {
        // Top-level collection: each item is an element with its own name.
        const items = Array.isArray(v) ? v : [v];
        for (const item of items) walk(item, [], item && typeof item === 'object' && item.name ? `${k} › ${item.name}` : k);
        continue;
      }
      walk(v, [...path, k], element ?? k);
    }
  };
  walk(meta, [], null);
  return out;
}

/** Ids in the text fields of a record (custom metadata / custom setting). */
export function scanRecord(record, fields, prefixes) {
  const out = [];
  for (const f of fields) {
    const v = record?.[f];
    if (typeof v !== 'string') continue;
    for (const m of scanText(v, prefixes)) out.push({ ...m, field: f });
  }
  return out;
}

/**
 * Findings, one per (source component, Id): { key, source, component: {id, name, object?, test?, url?},
 * id, id15, prefix, harmless, count, location, snippet, locations[] }.
 */
export function makeFindings(source, component, matches, locationOf) {
  const byId = new Map();
  for (const m of matches) {
    const loc = locationOf(m);
    const cur = byId.get(m.id15);
    if (cur) {
      cur.count++;
      if (cur.locations.length < 5 && !cur.locations.includes(loc)) cur.locations.push(loc);
      continue;
    }
    byId.set(m.id15, {
      key: `${source}|${component.id ?? component.name}|${m.id15}`,
      source, component, id: m.id, id15: m.id15, prefix: m.prefix, harmless: m.harmless,
      count: 1, location: loc, snippet: m.snippet, locations: [loc],
    });
  }
  return [...byId.values()];
}

// --- Resolution (what does an Id point to?) --------------------------------------------------

/**
 * Natural keys used to find the counterpart of an Id in another org. The first field is the
 * query filter; all fields must match.
 */
export const NATURAL_KEYS = {
  RecordType: ['DeveloperName', 'SobjectType'],
  Group: ['DeveloperName', 'Type'],
  Profile: ['Name'],
  UserRole: ['DeveloperName'],
  User: ['Username'],
  PermissionSet: ['Name'],
  PermissionSetGroup: ['DeveloperName'],
  EmailTemplate: ['DeveloperName'],
  Folder: ['DeveloperName', 'Type'],
  Report: ['DeveloperName'],
  Dashboard: ['DeveloperName'],
  Document: ['DeveloperName'],
  BusinessHours: ['Name'],
  Pricebook2: ['Name'],
  OrgWideEmailAddress: ['Address'],
  StaticResource: ['Name'],
  ApexClass: ['Name'],
  ApexPage: ['Name'],
  Network: ['Name'],
  CollaborationGroup: ['Name'],
};

/** Display fields per object (beyond the describe name field). */
const DISPLAY_FIELDS = {
  RecordType: ['DeveloperName', 'SobjectType', 'Name'],
  Group: ['DeveloperName', 'Type', 'Name'],
  UserRole: ['DeveloperName', 'Name'],
  User: ['Username', 'Name', 'IsActive'],
  OrgWideEmailAddress: ['Address', 'DisplayName'],
  Organization: ['Name'],
};

/** Fields to select for an object: natural key + display fields + describe name field. */
export function resolveFields(object, nameField) {
  const set = new Set(['Id', ...(NATURAL_KEYS[object] ?? []), ...(DISPLAY_FIELDS[object] ?? [])]);
  if (nameField) set.add(nameField);
  return [...set];
}

/** Human-readable name of a resolved row. */
export function displayName(object, row, nameField) {
  if (!row) return '';
  switch (object) {
    case 'RecordType': return `${row.SobjectType}.${row.DeveloperName}`;
    case 'Group': return `${row.DeveloperName ?? row.Name ?? ''}${row.Type ? ` (${row.Type})` : ''}`;
    case 'UserRole': return row.DeveloperName ?? row.Name ?? '';
    case 'User': return row.Username ? `${row.Name ?? ''} <${row.Username}>${row.IsActive === false ? ' ✕' : ''}`.trim() : row.Name ?? '';
    case 'OrgWideEmailAddress': return row.Address ?? '';
    default: return String(row[nameField] ?? row.Name ?? row.DeveloperName ?? '');
  }
}

/** `SELECT … WHERE Id IN (…)` queries for a group of Ids. */
export function idQueries(object, ids, fields = ['Id']) {
  return chunkIds(ids, { maxItems: 150, maxChars: 3000 }).map((chunk) => `SELECT ${fields.join(', ')} FROM ${object} WHERE Id IN (${inList(chunk)})`);
}

/** Groups unique Ids by object: Map object → { tooling, ids[] }; unknown prefixes under ''. */
export function groupByObject(ids, prefixes) {
  const out = new Map();
  for (const id of new Set(ids)) {
    const p = prefixes.get(id.slice(0, 3));
    const key = p?.object ?? '';
    if (!out.has(key)) out.set(key, { object: key, tooling: !!p?.tooling, ids: [] });
    out.get(key).ids.push(id);
  }
  return out;
}

/** Map id15 → row for query results. */
export const rowsById = (rows) => new Map((rows ?? []).map((r) => [String(r.Id).slice(0, 15), r]));

// --- Target org counterpart ------------------------------------------------------------------

/** Removes the sandbox suffix (".uat") from a username; unchanged when there is none. */
export function usernameBase(username, sandbox) {
  const u = String(username ?? '');
  if (sandbox && u.toLowerCase().endsWith(`.${String(sandbox).toLowerCase()}`)) return u.slice(0, -(sandbox.length + 1));
  return u;
}

/** Candidate usernames in the target org for a source username. */
export function usernameCandidates(username, { sourceSandbox, targetSandbox } = {}) {
  const base = usernameBase(username, sourceSandbox);
  return [...new Set([base, targetSandbox ? `${base}.${targetSandbox}` : null, username].filter(Boolean))];
}

/**
 * Queries that look up counterparts by natural key in the target org.
 * rows: source rows (with the key fields). Returns [soql].
 */
export function counterpartQueries(object, rows, { sourceSandbox, targetSandbox } = {}) {
  const keys = NATURAL_KEYS[object];
  if (!keys || !rows.length) return [];
  const first = keys[0];
  let values = rows.map((r) => r[first]).filter((v) => v != null && v !== '');
  if (object === 'User') values = values.flatMap((u) => usernameCandidates(u, { sourceSandbox, targetSandbox }));
  values = [...new Set(values.map(String))];
  if (!values.length) return [];
  const fields = [...new Set(['Id', ...keys, ...(DISPLAY_FIELDS[object] ?? [])])];
  return chunkIds(values, { maxItems: 100, maxChars: 3000 }).map((chunk) => `SELECT ${fields.join(', ')} FROM ${object} WHERE ${first} IN (${chunk.map((v) => `'${escapeSoql(v)}'`).join(', ')})`);
}

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/** Target row that matches a source row by natural key (null when none). */
export function matchCounterpart(object, sourceRow, targetRows, opts = {}) {
  const keys = NATURAL_KEYS[object];
  if (!keys || !sourceRow) return null;
  if (object === 'User') {
    const cands = usernameCandidates(sourceRow.Username, opts).map((u) => u.toLowerCase());
    for (const c of cands) {
      const hit = targetRows.find((r) => same(r.Username, c));
      if (hit) return hit;
    }
    return null;
  }
  return targetRows.find((r) => keys.every((k) => same(r[k], sourceRow[k]))) ?? null;
}

// --- Assessment ------------------------------------------------------------------------------

/**
 * Level + reason for one Id.
 * info: { harmless, placeholder, test, object, source: { status: 'found'|'missing'|'error'|'unknown', error? },
 *         target: null | { status: 'same'|'different'|'missing'|'error', targetId?, error? } }
 * Returns { level, reason, params }.
 */
export function assess(info) {
  if (info.harmless) return { level: 'ok', reason: tk("Master record type: her org'da aynı Id") };
  const s = info.source ?? {};
  if (s.status === 'unknown') return { level: 'manual', reason: tk("Nesnesi bilinmiyor (bu org'da olmayan önek)") };
  if (s.status === 'error') return { level: 'manual', reason: tk('Çözülemedi: {error}'), params: { error: s.error ?? '' } };
  if (s.status === 'missing') {
    if (info.placeholder) return { level: 'ok', reason: tk('Yer tutucu / sahte Id (gerçek kayıt değil)') };
    if (info.test) return { level: 'warn', reason: tk("Test sınıfında, bu org'da yok: sahte Id olabilir") };
    return { level: 'fail', reason: tk("Kırık referans: bu org'da da yok") };
  }
  const tg = info.target;
  if (!tg) return { level: 'warn', reason: tk("Sabit Id: başka bir org'da büyük olasılıkla farklı") };
  if (tg.status === 'same') return { level: 'warn', reason: tk('Hedefte aynı Id var (yine de kırılgan)') };
  if (tg.status === 'different') return { level: 'fail', reason: tk('Hedefte farklı Id: {id}'), params: { id: tg.targetId } };
  if (tg.status === 'missing') return { level: 'fail', reason: tk('Hedefte yok') };
  return { level: 'manual', reason: tk('Hedef kontrol edilemedi: {error}'), params: { error: tg.error ?? '' } };
}

/**
 * Target status for one Id: found by Id → same; else counterpart by natural key → different;
 * Organization → always the target org's own Id.
 */
export function targetStatus({ object, id15, sourceRow, targetById, counterparts, targetOrgId, error, opts }) {
  if (error) return { status: 'error', error };
  if (object === 'Organization') return targetOrgId && targetOrgId.slice(0, 15) !== id15 ? { status: 'different', targetId: targetOrgId } : { status: 'same' };
  if (targetById?.has(id15)) return { status: 'same' };
  const hit = counterparts ? matchCounterpart(object, sourceRow, counterparts, opts) : null;
  if (hit) return { status: 'different', targetId: hit.Id, targetName: displayName(object, hit) };
  return { status: 'missing' };
}

// --- Rows / summary / CSV --------------------------------------------------------------------

/** Joins findings with Id info: [{ …finding, object, name, level, reason, params, target }]. */
export function buildRows(findings, infoById) {
  return findings.map((f) => {
    const info = infoById.get(f.id15) ?? { source: { status: 'pending' } };
    const a = info.source?.status === 'pending' ? { level: 'manual', reason: tk('Çözülüyor…') } : assess({ ...info, harmless: f.harmless, test: !!f.component.test, placeholder: isPlaceholderId(f.id15) });
    return { ...f, object: info.object ?? '', name: info.name ?? '', target: info.target ?? null, ...a };
  });
}

export function summarize(rows) {
  const counts = levelCounts(rows);
  return {
    ...counts,
    ids: new Set(rows.map((r) => r.id15)).size,
    components: new Set(rows.map((r) => `${r.source}|${r.component.id ?? r.component.name}`)).size,
    bySource: Object.fromEntries(SOURCE_IDS.map((s) => [s, rows.filter((r) => r.source === s).length])),
  };
}

/** Rows sorted worst first, then source, component, Id. */
export function sortRows(rows) {
  return [...rows].sort((a, b) => (LEVELS[a.level]?.rank ?? 9) - (LEVELS[b.level]?.rank ?? 9)
    || SOURCE_IDS.indexOf(a.source) - SOURCE_IDS.indexOf(b.source)
    || String(a.component.name).localeCompare(String(b.component.name))
    || a.id.localeCompare(b.id));
}

export const CSV_COLUMNS = ['level', 'id', 'object', 'name', 'target', 'targetId', 'source', 'component', 'location', 'count', 'snippet', 'reason'];

/** Flat CSV rows; `tr` translates labels / reasons (t). */
export function csvRows(rows, tr = (s) => s) {
  return rows.map((r) => ({
    level: tr(LEVELS[r.level]?.label ?? r.level),
    id: r.id,
    object: r.object,
    name: r.name,
    target: r.target?.status ?? '',
    targetId: r.target?.targetId ?? '',
    source: tr(sourceDef(r.source)?.short ?? r.source),
    component: r.component.name,
    location: r.locations.join(' | '),
    count: r.count,
    snippet: r.snippet,
    reason: tr(r.reason, r.params),
  }));
}
