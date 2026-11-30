// Custom labels (Tooling ExternalString / ExternalStringLocalization): pure helpers for the
// labels module and the in-page label finder. No chrome.* and no writes here — the panel
// imports this file (web_accessible_resources), so it may only import sfApi.js / panelData.js.
import { API_VERSION, escapeSoql } from './sfApi.js';
import { fold } from '../content/panelData.js';
import { t, tk } from '../i18n/index.js';

export const MAX_VALUE = 1000;
export const MAX_NAME = 80;
export const MAX_MASTER_LABEL = 80;
export const MAX_CATEGORY = 255;
export const NEAR_LIMIT = 900;

// --- Queries ---------------------------------------------------------------------

export const LABELS_QUERY = `SELECT Id, Name, NamespacePrefix, MasterLabel, Value, Category, Language, IsProtected, ManageableState,
  CreatedDate, CreatedBy.Name, LastModifiedDate, LastModifiedBy.Name FROM ExternalString ORDER BY Name`;
/** Lighter variant for the in-page finder. */
export const FINDER_LABELS_QUERY = 'SELECT Id, Name, NamespacePrefix, Value, Language FROM ExternalString';
export const LOCALIZATIONS_QUERY = 'SELECT Id, ExternalStringId, Language, Value, LastModifiedDate, LastModifiedBy.Name FROM ExternalStringLocalization';
export const FINDER_LOCALIZATIONS_QUERY = 'SELECT ExternalStringId, Language, Value FROM ExternalStringLocalization';
/** Standard (non-Tooling) SOQL: Translation Workbench languages; IsActive = shown to users. */
export const TRANSLATIONS_QUERY = 'SELECT Language, IsActive FROM Translation';
export const ORG_LANGUAGE_QUERY = 'SELECT LanguageLocaleKey FROM Organization';

const MCD_FIELDS = 'MetadataComponentId, MetadataComponentName, MetadataComponentType, MetadataComponentNamespace, RefMetadataComponentId, RefMetadataComponentName';

/** Splits ids into short IN-lists (long GET URLs fail with 431). */
export function chunkList(items, { maxItems = 150, maxChars = 3500 } = {}) {
  const out = [];
  let cur = [];
  let len = 0;
  for (const it of [...new Set(items.filter(Boolean))]) {
    const piece = escapeSoql(it).length + 3;
    if (cur.length && (cur.length >= maxItems || len + piece > maxChars)) out.push(cur), cur = [], len = 0;
    cur.push(it);
    len += piece;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** "Where used" queries for label ids (Tooling MetadataComponentDependency, chunked). */
export function usageQueries(ids) {
  return chunkList(ids).map((chunk) => `SELECT ${MCD_FIELDS} FROM MetadataComponentDependency
    WHERE RefMetadataComponentType = 'CustomLabel' AND RefMetadataComponentId IN (${chunk.map((id) => `'${escapeSoql(id)}'`).join(', ')})`);
}

/** Map id15 → [{id, name, type, namespace}] (deduplicated). */
export function usageMap(records) {
  const map = new Map();
  for (const r of records) {
    const key = String(r.RefMetadataComponentId).slice(0, 15);
    if (!map.has(key)) map.set(key, new Map());
    const k = `${r.MetadataComponentType}|${r.MetadataComponentId}`;
    map.get(key).set(k, { id: r.MetadataComponentId, name: r.MetadataComponentName, type: r.MetadataComponentType, namespace: r.MetadataComponentNamespace ?? null });
  }
  return new Map([...map].map(([k, v]) => [k, [...v.values()]]));
}

// --- Names & snippets ----------------------------------------------------------------

export const qualifiedName = (label) => (label.NamespacePrefix ? `${label.NamespacePrefix}__${label.Name}` : label.Name);
export const isManaged = (label) => Boolean(label.NamespacePrefix) && label.ManageableState !== 'unmanaged';

/** "ns__Name" → {ns, name}; plain names have ns = null. */
export function splitName(full, ns = null) {
  const m = /^([A-Za-z][A-Za-z0-9]*)__([A-Za-z].*)$/.exec(String(full ?? ''));
  if (!ns && m && !/__c$/.test(full)) return { ns: m[1], name: m[2] };
  return { ns: ns || null, name: String(full ?? '') };
}

/** Copy helpers for each place a label can be referenced. */
export function snippets(name, ns = null) {
  const s = splitName(name, ns);
  const n = s.name;
  const q = s.ns ? `${s.ns}__${n}` : n;
  const dot = s.ns ? `${s.ns}.${n}` : n;
  const lwcNs = s.ns ?? 'c';
  return [
    { id: 'apex', label: 'Apex', text: `System.Label.${dot}` },
    { id: 'apexShort', label: t('Apex (kısa)'), text: `Label.${dot}` },
    { id: 'vf', label: t('Visualforce / formül / flow'), text: `{!$Label.${q}}` },
    { id: 'lwc', label: 'LWC', text: `import ${n} from '@salesforce/label/${lwcNs}.${n}';` },
    { id: 'aura', label: 'Aura', text: `$A.get("$Label.${lwcNs}.${n}")` },
    { id: 'auraMarkup', label: t('Aura işaretleme'), text: `{!$Label.${lwcNs}.${n}}` },
  ];
}

/** API name rules from the Tooling API error message. */
export function nameError(name) {
  if (!name) return t('API adı boş.');
  if (name.length > MAX_NAME) return t('API adı {max} karakteri aşıyor.', { max: MAX_NAME });
  if (!/^[A-Za-z]/.test(name)) return t('API adı harfle başlamalı.');
  if (/[^A-Za-z0-9_]/.test(name)) return t('API adında yalnızca harf, rakam ve alt çizgi olabilir.');
  if (/__/.test(name)) return t('API adında art arda iki alt çizgi olamaz.');
  if (/_$/.test(name)) return t('API adı alt çizgiyle bitemez.');
  return '';
}

// --- Text helpers --------------------------------------------------------------------

/** Comparison form: Turkish-safe fold, collapsed whitespace, trimmed. */
export const normalizeText = (s) => fold(s).replace(/\s+/g, ' ').trim();
/** Looser form for matching visible UI text ("Ad:", "Ad *", "Kaydet…"). */
export const looseText = (s) => normalizeText(s).replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(/[\s:*…]+$/u, '').replace(/\.{3}$/, '').trim();

/** Sorted placeholder list ("{0}", "{1}", …) with multiplicity. */
export const placeholders = (s) => (String(s ?? '').match(/\{\d+\}/g) ?? []).sort();

/** Placeholders missing / extra in the translation, or null when they match. */
export function placeholderMismatch(master, translation) {
  const a = new Set(placeholders(master));
  const b = new Set(placeholders(translation));
  const missing = [...a].filter((p) => !b.has(p));
  const extra = [...b].filter((p) => !a.has(p));
  return missing.length || extra.length ? { missing, extra } : null;
}

export const spacingIssue = (s) => {
  const v = String(s ?? '');
  const out = [];
  if (/^\s/.test(v)) out.push(t('başta boşluk'));
  if (/\s$/.test(v)) out.push(t('sonda boşluk'));
  if (/\S {2,}\S/.test(v)) out.push(t('çift boşluk'));
  return out;
};

// --- Search ----------------------------------------------------------------------------

/** Localizations grouped by label id15: Map → [{Language, Value, Id}]. */
export function locsByLabel(locs) {
  const map = new Map();
  for (const l of locs) {
    const k = String(l.ExternalStringId).slice(0, 15);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(l);
  }
  return map;
}

/** Labels matching every word of the query in name/short description/value/category/language/translations. */
export function searchLabels(labels, query, byLabel = new Map()) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return labels;
  return labels.filter((l) => {
    const tr = (byLabel.get(String(l.Id).slice(0, 15)) ?? []).map((x) => `${x.Language} ${x.Value}`).join(' ');
    const hay = fold(`${qualifiedName(l)} ${l.MasterLabel ?? ''} ${l.Value ?? ''} ${l.Category ?? ''} ${l.Language ?? ''} ${tr}`);
    return words.every((w) => hay.includes(w));
  });
}

// --- Languages & translation matrix -----------------------------------------------------

/**
 * Languages to show in the matrix: active Translation Workbench languages, plus any language that
 * already has a translation, plus user-added ones; the org default language is the master.
 */
export function orgLanguages({ translations = [], locs = [], extra = [], defaultLanguage = 'en_US' } = {}) {
  const set = new Set();
  for (const tr of translations) if (tr.IsActive) set.add(tr.Language);
  for (const l of locs) set.add(l.Language);
  for (const x of extra) if (x) set.add(x);
  set.delete(defaultLanguage);
  return [...set].sort();
}

/**
 * Translation status of each label in each language:
 * master (label's own language), filled, same (equal to master text = untranslated), missing.
 */
export function translationMatrix(labels, locs, languages) {
  const byLabel = locsByLabel(locs);
  const rows = labels.map((l) => {
    const mine = byLabel.get(String(l.Id).slice(0, 15)) ?? [];
    const cells = {};
    for (const lang of languages) {
      const loc = mine.find((x) => x.Language === lang);
      let status;
      if (lang === l.Language) status = 'master';
      else if (!loc || !String(loc.Value ?? '').trim()) status = 'missing';
      else if (loc.Value.trim() === String(l.Value ?? '').trim()) status = 'same';
      else status = 'filled';
      cells[lang] = { status, value: loc?.Value ?? '', id: loc?.Id ?? null };
    }
    return { label: l, name: qualifiedName(l), cells };
  });
  const stats = Object.fromEntries(languages.map((lang) => {
    const s = { filled: 0, same: 0, missing: 0, total: 0 };
    for (const r of rows) {
      const st = r.cells[lang].status;
      if (st === 'master') continue;
      s.total++;
      s[st]++;
    }
    s.pct = s.total ? s.filled / s.total : 1;
    return [lang, s];
  }));
  return { rows, stats };
}

/** Rows for the translator file: missing (and optionally same-as-master) cells. */
export function missingTranslations(matrix, languages, { includeSame = true } = {}) {
  const out = [];
  for (const lang of languages) {
    for (const r of matrix.rows) {
      const st = r.cells[lang]?.status;
      if (st === 'missing' || (includeSame && st === 'same')) {
        out.push({ Name: r.name, 'Master Value': r.label.Value ?? '', Category: r.label.Category ?? '', Language: lang, Translation: '' });
      }
    }
  }
  return out;
}

// --- CSV / package.xml ---------------------------------------------------------------------

/** Delimited text with RFC 4180 quoting; columns are taken from the first row unless given. */
export function toDelimited(rows, { sep = ',', columns = rows[0] ? Object.keys(rows[0]) : [] } = {}) {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /["\r\n]/.test(s) || s.includes(sep) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(cell).join(sep), ...rows.map((r) => columns.map((c) => cell(r[c])).join(sep))].join('\r\n');
}

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** package.xml with CustomLabel members (and Translations members when languages are given). */
export function packageXml(names, { languages = [], version = API_VERSION.replace(/^v/, '') } = {}) {
  const block = (members, type) => (members.length
    ? `    <types>\n${[...new Set(members)].sort().map((m) => `        <members>${xmlEscape(m)}</members>\n`).join('')}        <name>${type}</name>\n    </types>\n`
    : '');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${block(names, 'CustomLabel')}${block(languages, 'Translations')}    <version>${version}</version>\n</Package>\n`;
}

// --- Quality -----------------------------------------------------------------------------------

/** Labels whose normalised values are identical (non-empty), biggest groups first. */
export function duplicateGroups(labels) {
  const groups = new Map();
  for (const l of labels) {
    const k = normalizeText(l.Value);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  return [...groups.values()].filter((g) => g.length > 1).sort((a, b) => b.length - a.length);
}

export const QUALITY_KINDS = {
  duplicate: { label: tk('Aynı değer'), tone: 'warn' },
  spaces: { label: tk('Boşluk'), tone: 'warn' },
  length: { label: tk('Uzunluk sınırına yakın'), tone: 'warn' },
  placeholder: { label: tk('Yer tutucu uyumsuz'), tone: 'danger' },
  category: { label: tk('Kategori yok'), tone: '' },
  protected: { label: tk('Korumalı'), tone: 'info' },
  naming: { label: tk('Ad kuralı'), tone: '' },
};

/**
 * Quality findings: [{kind, label, lang?, message}].
 * namingPattern: optional RegExp (or source string) the API name must match.
 */
export function qualityIssues(labels, locs = [], { namingPattern = null } = {}) {
  const out = [];
  const push = (kind, label, message, lang = null) => out.push({ kind, label, name: qualifiedName(label), lang, message });
  for (const g of duplicateGroups(labels)) {
    for (const l of g) push('duplicate', l, t('{n} label aynı metni kullanıyor: {names}', { n: g.length, names: g.filter((x) => x !== l).map(qualifiedName).join(', ') }));
  }
  let re = null;
  if (namingPattern) {
    try { re = namingPattern instanceof RegExp ? namingPattern : new RegExp(namingPattern); } catch { re = null; }
  }
  const byId = new Map(labels.map((l) => [String(l.Id).slice(0, 15), l]));
  for (const l of labels) {
    const sp = spacingIssue(l.Value);
    if (sp.length) push('spaces', l, t('Değerde {issues}', { issues: sp.join(', ') }));
    const len = String(l.Value ?? '').length;
    if (len >= NEAR_LIMIT) push('length', l, t('{len}/{max} karakter', { len, max: MAX_VALUE }));
    if (!String(l.Category ?? '').trim()) push('category', l, t('Kategori boş'));
    if (l.IsProtected && !isManaged(l)) push('protected', l, t('Korumalı: abone org\'larda paket dışından erişilemez'));
    if (re && !re.test(l.Name)) push('naming', l, t('Ad kurala uymuyor ({pattern})', { pattern: re.source }));
  }
  for (const loc of locs) {
    const l = byId.get(String(loc.ExternalStringId).slice(0, 15));
    if (!l) continue;
    const mm = placeholderMismatch(l.Value, loc.Value);
    if (mm) {
      push('placeholder', l, [mm.missing.length ? t('eksik {list}', { list: mm.missing.join(' ') }) : '', mm.extra.length ? t('fazla {list}', { list: mm.extra.join(' ') }) : ''].filter(Boolean).join(', '), loc.Language);
    }
    const sp = spacingIssue(loc.Value);
    if (sp.length) push('spaces', l, t('Çeviride {issues}', { issues: sp.join(', ') }), loc.Language);
    if (String(loc.Value ?? '').length >= NEAR_LIMIT) push('length', l, t('Çeviri {len}/{max} karakter', { len: loc.Value.length, max: MAX_VALUE }), loc.Language);
  }
  return out;
}

// --- Compare -------------------------------------------------------------------------------------

/**
 * Compares two orgs' labels by qualified name.
 * Returns rows {name, status: onlyA|onlyB|value|translation|same, a, b, diffs: [{field, a, b}], langs: [lang]}.
 */
export function compareLabels(labelsA, labelsB, locsA = [], locsB = []) {
  const mapA = new Map(labelsA.map((l) => [qualifiedName(l), l]));
  const mapB = new Map(labelsB.map((l) => [qualifiedName(l), l]));
  const la = locsByLabel(locsA);
  const lb = locsByLabel(locsB);
  const names = [...new Set([...mapA.keys(), ...mapB.keys()])].sort((x, y) => x.localeCompare(y));
  return names.map((name) => {
    const a = mapA.get(name);
    const b = mapB.get(name);
    if (!b) return { name, status: 'onlyA', a, b: null, diffs: [], langs: [] };
    if (!a) return { name, status: 'onlyB', a: null, b, diffs: [], langs: [] };
    const diffs = [];
    for (const f of ['Value', 'MasterLabel', 'Category', 'IsProtected', 'Language']) {
      const x = a[f] ?? (f === 'IsProtected' ? false : '');
      const y = b[f] ?? (f === 'IsProtected' ? false : '');
      if (x !== y) diffs.push({ field: f, a: x, b: y });
    }
    const ta = new Map((la.get(String(a.Id).slice(0, 15)) ?? []).map((x) => [x.Language, x.Value ?? '']));
    const tb = new Map((lb.get(String(b.Id).slice(0, 15)) ?? []).map((x) => [x.Language, x.Value ?? '']));
    const langs = [...new Set([...ta.keys(), ...tb.keys()])].filter((lang) => (ta.get(lang) ?? '') !== (tb.get(lang) ?? '')).sort();
    for (const lang of langs) diffs.push({ field: t('Çeviri ({lang})', { lang }), lang, a: ta.get(lang) ?? '', b: tb.get(lang) ?? '' });
    const valueDiff = diffs.some((d) => !d.lang);
    return { name, status: valueDiff ? 'value' : langs.length ? 'translation' : 'same', a, b, diffs, langs };
  });
}

// --- Import plans ---------------------------------------------------------------------------------

const headerKey = (s) => fold(s).replace(/[\s_\-().]/g, '');
const COLUMN_ALIASES = {
  name: ['name', 'fullname', 'apiname', 'apiadi', 'ad', 'label', 'labelname', 'developername'],
  value: ['value', 'deger', 'değer', 'text', 'metin', 'mastervalue'], // i18n-ignore (header aliases, data)
  masterLabel: ['shortdescription', 'masterlabel', 'description', 'kisaaciklama', 'kısaaçıklama', 'aciklama', 'açıklama'], // i18n-ignore
  category: ['category', 'categories', 'kategori'],
  language: ['language', 'lang', 'dil'],
  isProtected: ['isprotected', 'protected', 'korumali', 'korumalı'], // i18n-ignore
  translation: ['translation', 'translatedvalue', 'ceviri', 'çeviri', 'translationvalue'], // i18n-ignore
};

/** Column index per known field (−1 when absent). */
export function mapColumns(columns, fields = Object.keys(COLUMN_ALIASES)) {
  const keys = columns.map(headerKey);
  return Object.fromEntries(fields.map((f) => [f, keys.findIndex((k) => COLUMN_ALIASES[f].map(headerKey).includes(k))]));
}

const BOOL = { true: true, false: false, '1': true, '0': false, yes: true, no: false, evet: true, hayir: false, 'hayır': false, x: true, '': null }; // i18n-ignore
export function parseBool(raw) {
  const k = fold(String(raw ?? '').trim());
  return k in BOOL ? BOOL[k] : undefined;
}

/** Accepts a language code (de, pt_BR) or its English name (German) from the Language picklist. */
export function resolveLanguage(raw, languageOptions) {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  const hit = languageOptions.find((o) => o.value.toLowerCase() === v.toLowerCase().replace('-', '_'))
    ?? languageOptions.find((o) => fold(o.label) === fold(v));
  return hit?.value ?? undefined;
}

/**
 * Bulk create/update plan for ExternalString.
 * Returns {rows: [{row, name, action: create|update|same|error, body?, id?, changes, message}], errors: [] (blocking)}.
 */
export function buildLabelPlan(parsed, labels, { languageOptions = [], defaultLanguage = 'en_US' } = {}) {
  const col = mapColumns(parsed.columns);
  const errors = [];
  if (col.name < 0) errors.push(t('"Name" (API adı) sütunu bulunamadı.'));
  if (col.value < 0 && col.masterLabel < 0 && col.category < 0 && col.isProtected < 0) errors.push(t('Değiştirilecek sütun yok (Value, ShortDescription, Category, IsProtected).'));
  if (errors.length) return { rows: [], errors, columns: col };
  const byName = new Map(labels.map((l) => [qualifiedName(l).toLowerCase(), l]));
  const seen = new Set();
  const get = (r, f) => (col[f] >= 0 ? r[col[f]] ?? '' : '');
  const rows = parsed.rows.map((r, row) => {
    const name = get(r, 'name').trim();
    const base = { row, name, changes: [], message: '' };
    const fail = (message) => ({ ...base, action: 'error', message });
    const existing = byName.get(name.toLowerCase());
    if (!name) return fail(t('API adı boş.'));
    if (seen.has(name.toLowerCase())) return fail(t('Bu API adı dosyada birden fazla kez geçiyor.'));
    seen.add(name.toLowerCase());
    if (existing && isManaged(existing)) return fail(t('Yönetilen paket label\'ı; değiştirilemez.'));
    if (!existing) {
      const err = nameError(name);
      if (err) return fail(/__/.test(name) ? t('{err} (Paket label\'ı bu org\'da yok.)', { err }) : err);
    }
    const value = get(r, 'value');
    const masterLabel = get(r, 'masterLabel').trim();
    const category = get(r, 'category').trim();
    const protRaw = get(r, 'isProtected');
    const prot = parseBool(protRaw);
    if (prot === undefined) return fail(t('IsProtected anlaşılmadı: "{raw}" (true/false).', { raw: protRaw }));
    if (value.length > MAX_VALUE) return fail(t('Değer {len} karakter; sınır {max}.', { len: value.length, max: MAX_VALUE }));
    if (masterLabel.length > MAX_MASTER_LABEL) return fail(t('Kısa açıklama {len} karakter; sınır {max}.', { len: masterLabel.length, max: MAX_MASTER_LABEL }));
    if (category.length > MAX_CATEGORY) return fail(t('Kategori {len} karakter; sınır {max}.', { len: category.length, max: MAX_CATEGORY }));
    const langRaw = get(r, 'language');
    const lang = languageOptions.length ? resolveLanguage(langRaw, languageOptions) : (langRaw.trim() || null);
    if (lang === undefined) return fail(t('Geçersiz dil: "{lang}".', { lang: langRaw }));
    if (!existing) {
      if (!value.trim()) return fail(t('Değer boş.'));
      const body = { Name: name, Value: value, MasterLabel: masterLabel || name.slice(0, MAX_MASTER_LABEL), Language: lang || defaultLanguage };
      if (category) body.Category = category;
      if (prot !== null) body.IsProtected = prot;
      return { ...base, action: 'create', body, message: masterLabel ? '' : t('Kısa açıklama boş; API adı kullanılacak.') };
    }
    // Update: blank cells keep the current value; Language cannot change after creation.
    const body = {};
    const change = (field, next, cur) => {
      if (next === cur) return;
      body[field] = next;
      base.changes.push({ field, old: cur, new: next });
    };
    if (value.trim()) change('Value', value, existing.Value ?? '');
    if (masterLabel) change('MasterLabel', masterLabel, existing.MasterLabel ?? '');
    if (category) change('Category', category, existing.Category ?? '');
    if (prot !== null) change('IsProtected', prot, Boolean(existing.IsProtected));
    const notes = [];
    if (lang && lang !== existing.Language) notes.push(t('Dil değiştirilemez ({lang}); yok sayıldı.', { lang: existing.Language }));
    if (!Object.keys(body).length) return { ...base, id: existing.Id, action: 'same', message: notes.join(' ') };
    return { ...base, id: existing.Id, action: 'update', body, message: notes.join(' ') };
  });
  return { rows, errors, columns: col };
}

/**
 * Translation import plan for ExternalStringLocalization from the translator file (Name, Language, Translation).
 * Rows: [{row, name, lang, action: create|update|same|skip|error, body?, id?, old?, value, message, warning?}].
 */
export function buildTranslationPlan(parsed, labels, locs, { languageOptions = [] } = {}) {
  const col = mapColumns(parsed.columns);
  const valueCol = col.translation >= 0 ? col.translation : col.value;
  const errors = [];
  if (col.name < 0) errors.push(t('"Name" (label API adı) sütunu bulunamadı.'));
  if (col.language < 0) errors.push(t('"Language" sütunu bulunamadı.'));
  if (valueCol < 0) errors.push(t('"Translation" sütunu bulunamadı.'));
  if (errors.length) return { rows: [], errors };
  const byName = new Map(labels.map((l) => [qualifiedName(l).toLowerCase(), l]));
  const byLabel = locsByLabel(locs);
  const seen = new Set();
  const rows = parsed.rows.map((r, row) => {
    const name = String(r[col.name] ?? '').trim();
    const langRaw = String(r[col.language] ?? '').trim();
    const value = String(r[valueCol] ?? '');
    const base = { row, name, lang: langRaw, value, message: '' };
    const fail = (message) => ({ ...base, action: 'error', message });
    if (!name) return fail(t('Label API adı boş.'));
    const label = byName.get(name.toLowerCase());
    if (!label) return fail(t('Bu org\'da böyle bir label yok.'));
    const lang = languageOptions.length ? resolveLanguage(langRaw, languageOptions) : (langRaw || null);
    if (!lang) return fail(langRaw ? t('Geçersiz dil: "{lang}".', { lang: langRaw }) : t('Dil boş.'));
    base.lang = lang;
    if (lang === label.Language) return fail(t('Bu, label\'ın ana dili; çeviri değil.'));
    const key = `${name.toLowerCase()}|${lang}`;
    if (seen.has(key)) return fail(t('Bu label/dil dosyada birden fazla kez geçiyor.'));
    seen.add(key);
    if (!value.trim()) return { ...base, action: 'skip', message: t('Çeviri boş; atlandı.') };
    if (value.length > MAX_VALUE) return fail(t('Çeviri {len} karakter; sınır {max}.', { len: value.length, max: MAX_VALUE }));
    const mm = placeholderMismatch(label.Value, value);
    const warning = mm ? t('Yer tutucular ana metinle uyuşmuyor ({list}).', { list: [...mm.missing.map((p) => t('eksik {list}', { list: p })), ...mm.extra.map((p) => t('fazla {list}', { list: p }))].join(', ') }) : '';
    const existing = (byLabel.get(String(label.Id).slice(0, 15)) ?? []).find((x) => x.Language === lang);
    if (existing && existing.Value === value) return { ...base, action: 'same', id: existing.Id, old: existing.Value, warning };
    if (existing) return { ...base, action: 'update', id: existing.Id, old: existing.Value, body: { Value: value }, warning };
    return { ...base, action: 'create', labelId: label.Id, body: { ExternalStringId: label.Id, Language: lang, Value: value }, warning };
  });
  return { rows, errors };
}

/** Write operations for a plan (create → POST, update → PATCH). */
export function planOps(planRows, sobject) {
  return planRows.filter((r) => r.action === 'create' || r.action === 'update').map((r) => ({
    row: r.row, method: r.action === 'create' ? 'POST' : 'PATCH', sobject, id: r.action === 'update' ? r.id : null, body: r.body,
  }));
}

export function planCounts(rows) {
  const c = { create: 0, update: 0, same: 0, skip: 0, error: 0 };
  for (const r of rows) c[r.action] = (c[r.action] ?? 0) + 1;
  return c;
}

// --- In-page finder -------------------------------------------------------------------------------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Index of every label value and translation for text → label lookups. */
export function buildFinderIndex(labels, locs = []) {
  const byId = new Map(labels.map((l) => [String(l.Id).slice(0, 15), l]));
  const entries = [];
  const add = (label, lang, value, master) => {
    const text = String(value ?? '');
    if (!text.trim()) return;
    const loose = looseText(text);
    let re = null;
    if (/\{\d+\}/.test(text)) {
      const parts = loose.split(/\{\d+\}/).map(escapeRe);
      re = new RegExp(`^${parts.join('.+?')}$`, 's');
    }
    entries.push({ id: label.Id, name: qualifiedName(label), lang, master, value: text, exact: text.trim(), loose, re });
  };
  for (const l of labels) add(l, l.Language, l.Value, true);
  for (const loc of locs) {
    const l = byId.get(String(loc.ExternalStringId).slice(0, 15));
    if (l) add(l, loc.Language, loc.Value, false);
  }
  const exact = new Map();
  const loose = new Map();
  for (const e of entries) {
    if (!exact.has(e.exact)) exact.set(e.exact, []);
    exact.get(e.exact).push(e);
    if (!loose.has(e.loose)) loose.set(e.loose, []);
    loose.get(e.loose).push(e);
  }
  return { entries, exact, loose, withPlaceholders: entries.filter((e) => e.re) };
}

/**
 * Labels whose value (or a translation) matches the visible text.
 * match: exact | normalized | placeholder. Best matches first, one row per label+language.
 */
export function findLabels(index, text, { limit = 20 } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const loose = looseText(raw);
  const out = new Map();
  const add = (e, match) => {
    const k = `${e.name}|${e.lang}`;
    if (!out.has(k)) out.set(k, { id: e.id, name: e.name, language: e.lang, master: e.master, value: e.value, match, snippets: snippets(e.name) });
  };
  for (const e of index.exact.get(raw) ?? []) add(e, 'exact');
  for (const e of index.loose.get(loose) ?? []) add(e, 'normalized');
  if (loose.length <= 2000) for (const e of index.withPlaceholders) if (e.re.test(loose)) add(e, 'placeholder');
  return [...out.values()].slice(0, limit);
}
