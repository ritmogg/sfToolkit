// "Hata Çözücü": which validation rule / custom label / flow / Apex string produced an error
// message the user saw. Pure logic (no chrome.*, no I/O), tested in Node. Read-only queries only.
import { fold } from '../content/panelData.js';
import { setupPath } from './dependencies.js';
import { tk } from '../i18n/index.js';

// --- Queries ---------------------------------------------------------------------------------

/** Tooling: ErrorMessage is queryable in bulk (Metadata is not). */
export const VR_QUERY = `SELECT Id, ValidationName, ErrorMessage, ErrorDisplayField, Active, NamespacePrefix,
  EntityDefinition.QualifiedApiName FROM ValidationRule`;
/** Tooling: own (unmanaged) flows that have an active version; metadata is read per version. */
export const FLOW_DEFS_QUERY = `SELECT Id, DeveloperName, MasterLabel, ActiveVersionId, NamespacePrefix
  FROM FlowDefinition WHERE ActiveVersionId != null AND NamespacePrefix = null`;
export const APEX_CLASS_QUERY = 'SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null';
export const APEX_TRIGGER_QUERY = 'SELECT Id, Name, Body, TableEnumOrId FROM ApexTrigger WHERE NamespacePrefix = null';
/** Standard SOQL: duplicate rule alert text lives only in the Metadata API; we list the active rules. */
export const DUPLICATE_RULES_QUERY = 'SELECT Id, MasterLabel, DeveloperName, SobjectType FROM DuplicateRule WHERE IsActive = true ORDER BY SobjectType';
export const FLOW_FETCH_PARALLEL = 6;

// --- Normalisation ---------------------------------------------------------------------------

const QUOTES = { '‘': "'", '’': "'", '‚': "'", '`': "'", '´': "'", '“': '"', '”': '"', '„': '"', '«': '"', '»': '"' };
const EDGE_STRIP = new Set(['.', '!', ':', ';', ',', '"', "'", '…', '?']);
const NO_SPACE_BEFORE = new Set(['.', ',', ':', ';', '!', '?', ')']);

/** Folds one character: Turkish-safe lower case, curly quotes, no diacritics (ş→s, ü→u…). */
function foldChar(ch) {
  return fold(QUOTES[ch] ?? ch).normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Comparison form plus a map back to the original string: map[i] = index in `s` of normalised char i.
 * Whitespace collapsed, no space before punctuation, leading/trailing punctuation and quotes dropped.
 */
export function normalizeWithMap(s) {
  const src = String(s ?? '');
  const out = [];
  const map = [];
  let space = -1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      if (out.length && space < 0) space = i;
      continue;
    }
    const f = foldChar(ch);
    if (space >= 0 && !NO_SPACE_BEFORE.has(f)) { out.push(' '); map.push(space); }
    space = -1;
    for (const c of f) { out.push(c); map.push(i); }
  }
  let start = 0;
  let end = out.length;
  while (start < end && (EDGE_STRIP.has(out[start]) || out[start] === ' ')) start++;
  while (end > start && (EDGE_STRIP.has(out[end - 1]) || out[end - 1] === ' ')) end--;
  return { text: out.slice(start, end).join(''), map: map.slice(start, end) };
}

export const normalize = (s) => normalizeWithMap(s).text;

const STOPWORDS = new Set(['ve', 'ile', 'bir', 'icin', 'bu', 'su', 'da', 'de', 'mi', 'the', 'and', 'for', 'this', 'that', 'with', 'you', 'your', 'are', 'not', 'olan', 'veya', 'ya', 'gibi', 'from', 'can', 'cannot', 'must', 'have', 'has']);

/** Meaningful words of a normalised text. */
export function tokens(norm) {
  return [...new Set(String(norm ?? '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOPWORDS.has(w)))];
}

/** Merge-field / parameter placeholders treated as wildcards: {0}, {!Account.Name}, {!$Label.X}, {*} (Apex concatenation). */
export const PLACEHOLDER_RE = /\{\d+\}|\{![^{}]*\}|\{\*\}/g;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Compiles a message template. Literal pieces are normalised separately and joined with `.*?`.
 * Returns { norm (whole template normalised, placeholders as-is), map, pieces[{text, ranges}], literalLength, wildcard, words }.
 */
export function compileTemplate(template) {
  const src = String(template ?? '');
  const whole = normalizeWithMap(src);
  const pieces = [];
  let last = 0;
  const pushPiece = (from, to) => {
    const n = normalizeWithMap(src.slice(from, to));
    pieces.push({ text: n.text, from, map: n.map.map((i) => i + from) });
  };
  let wildcard = false;
  for (const m of src.matchAll(PLACEHOLDER_RE)) {
    pushPiece(last, m.index);
    last = m.index + m[0].length;
    wildcard = true;
  }
  pushPiece(last, src.length);
  const lits = pieces.filter((p) => p.text);
  const literalLength = lits.reduce((n, p) => n + p.text.length, 0);
  const source = lits.map((p) => escapeRe(p.text)).join('.*?');
  return {
    raw: src,
    norm: whole.text,
    map: whole.map,
    pieces: lits,
    wildcard,
    literalLength,
    words: tokens(lits.map((p) => p.text).join(' ')),
    exact: lits.length ? new RegExp(`^${wildcard && !pieces[0].text ? '.*?' : ''}${source}${wildcard && !pieces[pieces.length - 1].text ? '.*?' : ''}$`, 'u') : null,
    inner: lits.length ? new RegExp(source, 'u') : null,
  };
}

/** [start, end) ranges in the original string covering the given normalised range. */
function origRange(map, start, end) {
  if (start >= end || !map.length) return [];
  return [[map[start], map[Math.min(end, map.length) - 1] + 1]];
}

const allPieceRanges = (t) => t.pieces.flatMap((p) => origRange(p.map, 0, p.text.length));

function mergeRanges(ranges) {
  const sorted = ranges.filter((r) => r[1] > r[0]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && r[0] <= prev[1]) prev[1] = Math.max(prev[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

const wordMatch = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

export const MATCH_KINDS = {
  exact: { label: tk('birebir'), tone: 'ok' },
  pattern: { label: tk('parametreli'), tone: 'ok' },
  inMessage: { label: tk('mesajın içinde'), tone: 'info' },
  partial: { label: tk('kısmi'), tone: 'info' },
  tokens: { label: tk('benzer kelimeler'), tone: '' },
  label: { label: tk('label üzerinden'), tone: 'info' },
};

export const MIN_SCORE = 35;

/**
 * Scores one template against one normalised query message.
 * exact 100 > pattern (wildcards) 96 > template inside the message 70–94 > message inside template 60–89 > word overlap ≤ 55.
 * Returns null below MIN_SCORE. `ranges` highlight the original template text.
 */
export function scoreTemplate(query, template) {
  const q = typeof query === 'string' ? query : query?.text ?? '';
  const t = typeof template === 'string' ? compileTemplate(template) : template;
  if (!q || !t.exact || t.literalLength < 2) return null;
  if (t.exact.test(q)) {
    return { score: t.wildcard ? 96 : 100, kind: t.wildcard ? 'pattern' : 'exact', ranges: mergeRanges(allPieceRanges(t)) };
  }
  // Template (e.g. the validation rule message) inside a longer pasted text.
  if ((t.words.length >= 2 && t.literalLength >= 8) || t.literalLength >= q.length * 0.5) {
    const m = t.inner.exec(q);
    if (m) {
      const score = Math.min(94, Math.round(70 + 24 * (t.literalLength / q.length)));
      return { score, kind: 'inMessage', ranges: mergeRanges(allPieceRanges(t)) };
    }
  }
  // Pasted text is a fragment of the template (only the visible part was copied).
  if (q.length >= 6 && tokens(q).length >= 1) {
    const at = t.norm.indexOf(q);
    if (at >= 0) {
      const score = Math.min(89, Math.round(60 + 29 * (q.length / Math.max(q.length, t.literalLength))));
      return { score, kind: 'partial', ranges: origRange(t.map, at, at + q.length) };
    }
  }
  // Word overlap (prefix-tolerant for Turkish suffixes).
  const qw = tokens(q);
  if (qw.length < 2 || !t.words.length) return null;
  const shared = qw.filter((w) => t.words.some((x) => wordMatch(w, x)));
  const coverage = shared.length / qw.length;
  const precision = t.words.filter((x) => qw.some((w) => wordMatch(w, x))).length / t.words.length;
  if (shared.length < 2 || coverage < 0.5) return null;
  const score = Math.round(20 + 35 * (coverage * 0.6 + precision * 0.4));
  if (score < MIN_SCORE) return null;
  const ranges = [];
  for (const p of t.pieces) {
    for (const m of p.text.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (m[0].length >= 3 && shared.some((w) => wordMatch(w, m[0]))) ranges.push(...origRange(p.map, m.index, m.index + m[0].length));
    }
  }
  return { score, kind: 'tokens', ranges: mergeRanges(ranges) };
}

/** Best score of a template against all candidate messages. */
export function bestMatch(queries, template) {
  const t = typeof template === 'string' ? compileTemplate(template) : template;
  let best = null;
  for (const q of queries) {
    const m = scoreTemplate(q, t);
    if (m && (!best || m.score > best.score)) best = m;
  }
  return best;
}

/** Splits text into [{text, hit}] for highlighting. */
export function highlightSegments(text, ranges = []) {
  const s = String(text ?? '');
  const out = [];
  let pos = 0;
  for (const [a, b] of mergeRanges(ranges)) {
    if (a > pos) out.push({ text: s.slice(pos, a), hit: false });
    out.push({ text: s.slice(Math.max(a, pos), b), hit: true });
    pos = Math.max(pos, b);
  }
  if (pos < s.length) out.push({ text: s.slice(pos), hit: false });
  return out.filter((x) => x.text);
}

// --- Parsing what the user pasted ----------------------------------------------------------------

/** Short explanations for common Salesforce error codes. */
export const CODE_HINTS = {
  FIELD_CUSTOM_VALIDATION_EXCEPTION: tk('Validation rule ya da Apex addError() / flow "Custom Error" mesajı.'),
  REQUIRED_FIELD_MISSING: tk('Zorunlu alan boş: alan tanımında "Required" ya da API ile zorunlu alan (sayfa düzeni zorunluluğu değil).'),
  DUPLICATES_DETECTED: tk('Duplicate rule engelledi. Uyarı metni yalnızca Metadata API\'de; aşağıda aktif duplicate rule\'lar listelenir.'),
  DUPLICATE_VALUE: tk('Benzersiz (Unique) alan ya da External ID tekrarı.'),
  CANNOT_EXECUTE_FLOW_TRIGGER: tk('Kayıt tetiklemeli bir flow / process hata verdi; flow adı mesajda geçer, Flow Hataları modülüne bakın.'),
  FIELD_FILTER_VALIDATION_EXCEPTION: tk('Lookup filtresi: mesaj lookup alanının filtre ayarındadır (burada aranmaz).'),
  INSUFFICIENT_ACCESS_OR_READONLY: tk('Kayda erişim yok ya da salt-okunur; Erişim Analizi modülüne bakın.'),
  INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: tk('İlişkili kayda (lookup / sahip) erişim yok; Erişim Analizi modülüne bakın.'),
  ENTITY_IS_LOCKED: tk('Kayıt kilitli (genelde onay süreci).'),
  UNABLE_TO_LOCK_ROW: tk('Kayıt kilidi alınamadı: aynı kayda eş zamanlı güncelleme (batch, entegrasyon).'),
  STRING_TOO_LONG: tk('Metin alan uzunluğunu aşıyor.'),
  INVALID_CROSS_REFERENCE_KEY: tk('Geçersiz Id (silinmiş ya da başka nesneye ait kayıt).'),
  FIELD_INTEGRITY_EXCEPTION: tk('Alan değeri geçersiz (ör. kısıtlı picklist, para birimi, ilişki).'),
  INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: tk('Kısıtlı picklist\'te olmayan değer; Picklist Yöneticisi\'ne bakın.'),
  CIRCULAR_DEPENDENCY: tk('Hiyerarşi alanında döngü (kayıt kendi üstünü gösteriyor).'),
  STORAGE_LIMIT_EXCEEDED: tk('Org veri depolama limiti doldu; Org Sağlığı modülüne bakın.'),
  LIMIT_EXCEEDED: tk('Bir platform limiti aşıldı.'),
};

const EXCEPTION_HINTS = [
  [/too many soql queries/i, tk('Governor limit: bir işlemde 100 SOQL sınırı (genelde döngü içinde sorgu).')],
  [/too many dml/i, tk('Governor limit: bir işlemde 150 DML sınırı.')],
  [/cpu time limit/i, tk('Governor limit: CPU süresi (10 sn / async 60 sn).')],
  [/de-reference a null object|null object/i, tk('NullPointerException: Apex boş bir değişkene erişti; yığın izindeki satıra bakın.')],
  [/list has no rows for assignment/i, tk('QueryException: tek kayıt beklenen sorgu boş döndü.')],
  [/maximum trigger depth exceeded/i, tk('Trigger kendini tekrar tetikliyor (özyineleme).')],
];

const UI_NOISE = [
  /^we hit a snag/, /^review the (errors|following)/, /^bir sorunla karsilastik/, /^bu sayfadaki hatalari/, /^asagidaki (alanlari|hatalari)/,
  /^(error|errors|hata|hatalar|close|kapat|ok|tamam)$/, /^you can look up exceptioncode/, /^an unhandled fault has occurred/,
  /^islenmemis bir hata olustu/, /^error element /, /^flow details$/, /^how the interview started/, /^flow api name/, /^akis api adi/,
];
const LEADING_NOISE = [
  /^(?:error|hata|errors?)\s*:\s*/i,
  /^(?:insert|update|upsert|delete|undelete|merge) failed\.\s*first exception on row \d+(?: with id \w+)?;\s*first error:\s*/i,
  /^first error:\s*/i,
  /^(?:System\.)?\w*Exception\s*:\s*/,
  /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\s*[,:]\s*/,
  /^(?:Class|Trigger)\.[\w.]+: line \d+, column \d+:?\s*/,
];
const AFTER_MARKERS = /(?:this error occurred|first error|şu hata oluştu|bu hata oluştu|hata oluştu)\s*:\s*/gi;
const FRAME_RE = /\b(Class|Trigger)\.([\w.]+?): line (\d+), column (\d+)/g;
const CODE_RE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

function cleanSegment(seg) {
  let s = seg.trim();
  const after = [...s.matchAll(AFTER_MARKERS)].pop();
  if (after) s = s.slice(after.index + after[0].length);
  s = s.replace(/\s*You can look up ExceptionCode.*$/i, '');
  let prev;
  do {
    prev = s;
    for (const re of LEADING_NOISE) s = s.replace(re, '');
    s = s.trim();
  } while (s !== prev);
  s = s.replace(/\s*:\s*\[[^\]]*\]\s*\.?$/, ''); // trailing ": [Field__c, Other__c]"
  s = s.replace(FRAME_RE, ' ').trim();
  // A bare error code ("DUPLICATES_DETECTED") is not a message.
  return /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+[.:]?$/.test(s) ? '' : s;
}

/**
 * What the user pasted: candidate messages (normalised), error codes, fields, Apex stack frames,
 * exception types, flow names, hints.
 */
export function parseError(text) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  const codes = [...new Set((raw.match(CODE_RE) ?? []).filter((c) => c.length >= 6 && /[A-Z]{3}/.test(c)))];
  const fields = [...new Set([...raw.matchAll(/:\s*\[([^\]]+)\]/g)].flatMap((m) => m[1].split(',').map((f) => f.trim()).filter((f) => /^[A-Za-z]\w*$/.test(f))))];
  const frames = [];
  for (const m of raw.matchAll(FRAME_RE)) {
    const parts = m[2].split('.');
    const f = { kind: m[1] === 'Trigger' ? 'ApexTrigger' : 'ApexClass', name: parts[0], method: parts.slice(1).join('.') || null, line: Number(m[3]), column: Number(m[4]) };
    if (!frames.some((x) => x.kind === f.kind && x.name === f.name && x.line === f.line)) frames.push(f);
  }
  const exceptions = [...new Set([...raw.matchAll(/\b((?:System\.)?[A-Z]\w*Exception)\b/g)].map((m) => m[1]))];
  const flowNames = [...new Set([
    ...[...raw.matchAll(/\bflow\s*["“']([^"”'\n]{2,80})["”']/gi)].map((m) => m[1].trim()),
    ...[...raw.matchAll(/["“]([^"”\n]{2,80})["”]\s*(?:akışı|akış)/gi)].map((m) => m[1].trim()), // i18n-ignore: parses Turkish flow e-mails
    ...[...raw.matchAll(/(?:Flow API Name|Akış API Adı)\s*:\s*([A-Za-z]\w*)/gi)].map((m) => m[1]),
  ])];

  const seen = new Set();
  const messages = [];
  const add = (s) => {
    const n = normalize(s);
    if (n.length < 3 || !/\p{L}{2}/u.test(n) || seen.has(n)) return;
    if (UI_NOISE.some((re) => re.test(n))) return;
    seen.add(n);
    messages.push(n);
  };
  const lines = raw.split(/\n+/).map(cleanSegment).filter(Boolean);
  for (const l of lines) add(l);
  // A message may itself contain line breaks: also try the joined text.
  if (lines.length > 1) add(lines.join(' '));
  if (!messages.length && raw) add(cleanSegment(raw.replace(/\n+/g, ' ')));

  const hints = [];
  for (const c of codes) if (CODE_HINTS[c]) hints.push({ code: c, text: CODE_HINTS[c] });
  for (const [re, t] of EXCEPTION_HINTS) if (re.test(raw)) hints.push({ code: null, text: t });
  const duplicate = codes.includes('DUPLICATES_DETECTED') || /\b(duplicate|yinelenen|mükerrer|mukerrer)\b/i.test(raw); // i18n-ignore: parses pasted text
  return { raw, messages, codes, fields, frames, exceptions, flowNames, hints, duplicate };
}

// --- Apex --------------------------------------------------------------------------------------

const APEX_ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', "'": "'", '"': '"', '\\': '\\' };

/** Apex string literals (comments skipped), with line numbers. */
export function apexLiterals(body) {
  const src = String(body ?? '');
  const out = [];
  let line = 1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\n') { line++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      i--;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      for (let k = i; k < stop; k++) if (src[k] === '\n') line++;
      i = stop - 1;
      continue;
    }
    if (c === "'") {
      const start = i;
      const startLine = line;
      let text = '';
      i++;
      while (i < src.length && src[i] !== "'") {
        if (src[i] === '\\' && i + 1 < src.length) {
          const e = src[i + 1];
          if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) { text += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16)); i += 6; continue; }
          text += APEX_ESCAPES[e] ?? e;
          i += 2;
          continue;
        }
        if (src[i] === '\n') line++;
        text += src[i++];
      }
      out.push({ text, start, end: i + 1, line: startLine });
    }
  }
  return out;
}

const CONTEXT_TAGS = [
  [/addError\s*\(\s*$/i, 'addError'],
  [/throw\s+new\s+[\w.]+\s*\(\s*$/i, 'throw'],
  [/new\s+[\w.]*Exception\s*\(\s*$/i, 'throw'],
  [/String\.format\s*\(\s*$/i, 'format'],
];

/**
 * Message templates found in Apex: adjacent literals joined by `+` are merged; an expression between
 * them becomes the {*} wildcard. SOQL strings and very short literals are skipped.
 * Returns [{ text, line, context, snippet }].
 */
export function apexMessages(body) {
  const src = String(body ?? '');
  const lits = apexLiterals(src);
  const lines = src.split('\n');
  const out = [];
  for (let i = 0; i < lits.length; i++) {
    const first = lits[i];
    let text = first.text;
    let j = i;
    while (j + 1 < lits.length) {
      const between = src.slice(lits[j].end, lits[j + 1].start);
      if (/^\s*\+\s*$/.test(between)) text += lits[j + 1].text;
      else if (/^\s*\+[^;'{}]{1,120}?\+\s*$/.test(between)) text += `{*}${lits[j + 1].text}`;
      else break;
      j++;
    }
    i = j;
    const letters = (text.replace(PLACEHOLDER_RE, '').match(/\p{L}/gu) ?? []).length;
    if (letters < 4 || /^\s*\[?\s*select\s/i.test(text) || /^[\w.]+$/.test(text.trim()) && !/\s/.test(text.trim()) && text.trim().length < 20) continue;
    const before = src.slice(Math.max(0, first.start - 80), first.start);
    const context = CONTEXT_TAGS.find(([re]) => re.test(before))?.[1] ?? null;
    const snippet = (lines[first.line - 1] ?? '').trim().slice(0, 240);
    out.push({ text, line: first.line, context, snippet });
  }
  return out;
}

/** Custom label references in Apex (Label.X / System.Label.X): Map lowerName → [line]. */
export function apexLabelRefs(body) {
  const src = String(body ?? '');
  const map = new Map();
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (idx) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
  for (const m of src.matchAll(/(?<![\w.])(?:System\.)?Label\.((?:[A-Za-z]\w*__)?[A-Za-z]\w*)\b/gi)) {
    const k = m[1].toLowerCase();
    if (!map.has(k)) map.set(k, []);
    const ln = lineOf(m.index);
    if (!map.get(k).includes(ln)) map.get(k).push(ln);
  }
  return map;
}

/** Pre-processes an ApexClass / ApexTrigger row once (the body is not kept). */
export function indexApex(row, kind) {
  return {
    id: row.Id, name: row.Name, kind, object: row.TableEnumOrId ?? null,
    messages: apexMessages(row.Body).map((m) => ({ ...m, compiled: compileTemplate(m.text) })),
    labelRefs: apexLabelRefs(row.Body),
  };
}

// --- Flows ---------------------------------------------------------------------------------------

/** Error texts in flow version metadata: Custom Error elements and screen component validation messages. */
export function flowMessages(meta) {
  const out = [];
  for (const ce of meta?.customErrors ?? []) {
    for (const m of ce.customErrorMessages ?? []) {
      if (m?.errorMessage) out.push({ kind: 'customError', element: ce.name, elementLabel: ce.label ?? ce.name, field: m.fieldSelection ?? null, text: m.errorMessage });
    }
  }
  const walk = (fields, screen) => {
    for (const f of fields ?? []) {
      if (f?.validationRule?.errorMessage) out.push({ kind: 'screenValidation', element: `${screen.name} › ${f.name}`, elementLabel: screen.label ?? screen.name, field: f.name, text: f.validationRule.errorMessage });
      walk(f?.fields, screen);
    }
  };
  for (const s of meta?.screens ?? []) walk(s.fields, s);
  return out;
}

/** Custom labels referenced anywhere in flow metadata ({!$Label.X}): lower-case names. */
export function flowLabelRefs(meta) {
  const json = JSON.stringify(meta ?? {});
  return [...new Set([...json.matchAll(/\$Label\.((?:[A-Za-z]\w*__)?[A-Za-z]\w*)/g)].map((m) => m[1].toLowerCase()))];
}

export function indexFlow(def, meta) {
  return {
    id: def.Id, name: def.DeveloperName, label: def.MasterLabel ?? def.DeveloperName, versionId: def.ActiveVersionId,
    messages: flowMessages(meta).map((m) => ({ ...m, compiled: compileTemplate(m.text) })),
    labelRefs: flowLabelRefs(meta),
  };
}

// --- Labels --------------------------------------------------------------------------------------

/** Labels with their translations: [{ id, name, ns, values: [{ language, text, master, compiled }] }]. */
export function indexLabels(labels, locs = []) {
  const byLabel = new Map();
  for (const l of locs) {
    const k = String(l.ExternalStringId).slice(0, 15);
    if (!byLabel.has(k)) byLabel.set(k, []);
    byLabel.get(k).push(l);
  }
  return labels.map((l) => ({
    id: l.Id,
    name: l.NamespacePrefix ? `${l.NamespacePrefix}__${l.Name}` : l.Name,
    ns: l.NamespacePrefix ?? null,
    values: [
      { language: l.Language ?? null, text: l.Value ?? '', master: true },
      ...(byLabel.get(String(l.Id).slice(0, 15)) ?? []).filter((x) => x.Value).map((x) => ({ language: x.Language, text: x.Value, master: false })),
    ].map((v) => ({ ...v, compiled: compileTemplate(v.text) })),
  }));
}

// --- Search ---------------------------------------------------------------------------------------

const byScore = (a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name));
export const RESULT_LIMIT = 50;

export function matchValidationRules(queries, rules) {
  const out = [];
  for (const r of rules ?? []) {
    if (!r.ErrorMessage) continue;
    const m = bestMatch(queries, r.ErrorMessage);
    if (!m) continue;
    const object = r.EntityDefinition?.QualifiedApiName ?? null;
    out.push({
      ...m, id: r.Id, name: r.ValidationName, object, active: Boolean(r.Active), ns: r.NamespacePrefix ?? null,
      field: r.ErrorDisplayField ?? null, text: r.ErrorMessage, url: setupPath('ValidationRule', r.Id, { object }),
    });
  }
  return out.sort(byScore).slice(0, RESULT_LIMIT);
}

export function matchLabels(queries, labels) {
  const out = [];
  for (const l of labels ?? []) {
    let best = null;
    for (const v of l.values) {
      const m = bestMatch(queries, v.compiled);
      if (m && (!best || m.score > best.score || (m.score === best.score && v.master && !best.value.master))) best = { ...m, value: v };
    }
    if (best) {
      out.push({
        score: best.score, kind: best.kind, ranges: best.ranges, id: l.id, name: l.name, text: best.value.text,
        language: best.value.language, master: best.value.master, url: setupPath('CustomLabel', l.id),
      });
    }
  }
  return out.sort(byScore).slice(0, RESULT_LIMIT);
}

/** Labels confident enough to look up where they are used. */
export const LABEL_REF_MIN_SCORE = 60;

export function matchFlows(queries, flows, labelHits = []) {
  const strong = labelHits.filter((l) => l.score >= LABEL_REF_MIN_SCORE);
  const out = [];
  for (const f of flows ?? []) {
    const hits = [];
    for (const msg of f.messages) {
      const m = bestMatch(queries, msg.compiled);
      if (m) hits.push({ ...m, element: msg.element, elementLabel: msg.elementLabel, field: msg.field, msgKind: msg.kind, text: msg.text });
    }
    for (const l of strong) {
      if (f.labelRefs.includes(l.name.toLowerCase())) hits.push({ score: l.score - 2, kind: 'label', ranges: [], text: `{!$Label.${l.name}}`, element: null, labelName: l.name });
    }
    if (!hits.length) continue;
    hits.sort((a, b) => b.score - a.score);
    out.push({ ...hits[0], hits, id: f.id, name: f.name, label: f.label, versionId: f.versionId, url: setupPath('Flow', f.versionId) });
  }
  return out.sort(byScore).slice(0, RESULT_LIMIT);
}

export function matchApex(queries, apex, labelHits = []) {
  const strong = labelHits.filter((l) => l.score >= LABEL_REF_MIN_SCORE);
  const out = [];
  for (const a of apex ?? []) {
    const hits = [];
    for (const msg of a.messages) {
      const m = bestMatch(queries, msg.compiled);
      if (m) hits.push({ ...m, score: Math.min(100, m.score + (msg.context === 'addError' || msg.context === 'throw' ? 2 : 0)), line: msg.line, context: msg.context, snippet: msg.snippet, text: msg.text });
    }
    for (const l of strong) {
      const lines = a.labelRefs.get(l.name.toLowerCase());
      if (lines) hits.push({ score: l.score - 2, kind: 'label', ranges: [], line: lines[0], lines, context: 'label', snippet: null, text: `Label.${l.name}`, labelName: l.name });
    }
    if (!hits.length) continue;
    hits.sort((x, y) => y.score - x.score || x.line - y.line);
    out.push({ ...hits[0], hits, id: a.id, name: a.name, type: a.kind, object: a.object, url: setupPath(a.kind, a.id) });
  }
  return out.sort(byScore).slice(0, RESULT_LIMIT);
}

/** Stack frames resolved to class / trigger Ids (when the Apex index is loaded). */
export function resolveFrames(frames, apex = []) {
  return frames.map((f) => {
    const hit = apex.find((a) => a.kind === f.kind && a.name.toLowerCase() === f.name.toLowerCase());
    return { ...f, id: hit?.id ?? null, url: hit ? setupPath(f.kind, hit.id) : null };
  });
}

/** Duplicate rule Setup page. */
export const duplicateRuleUrl = (id) => `/lightning/setup/DuplicateRules/page?address=${encodeURIComponent(`/${id}`)}`;

export const scoreTone = (score) => (score >= 90 ? 'ok' : score >= 60 ? 'info' : '');
