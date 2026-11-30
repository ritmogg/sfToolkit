// Email template preview: merge-field parsing, field planning and client-side filling.
// Pure functions (no DOM, no chrome.*), unit tested in Node. Read-only: nothing is sent.
//
// Classic ('Aloha') templates use {!Object.Field} / {!Object.Lookup.Field}; Lightning ('SFX')
// templates use {{{Recipient.X}}} / {{{RelatedTo.X}}} / {{{Sender.X}}} / {{{Organization.X}}}.
// Visualforce templates are rendered by the server and are never filled here.

import { t, tk, locale } from '../i18n/index.js';

export const TEMPLATE_LIST_SOQL = `SELECT Id, Name, DeveloperName, NamespacePrefix, TemplateType, UiType, Subject, RelatedEntityType,
FolderName, IsActive, LastModifiedDate FROM EmailTemplate ORDER BY Name LIMIT 2000`;

/** Plain object for pickers. */
export function toTemplateItem(rec) {
  return {
    id: rec.Id,
    name: rec.Name,
    apiName: `${rec.NamespacePrefix ? `${rec.NamespacePrefix}__` : ''}${rec.DeveloperName ?? ''}`,
    type: rec.TemplateType ?? null,
    lightning: rec.UiType === 'SFX',
    subject: rec.Subject ?? null,
    relatedEntityType: rec.RelatedEntityType ?? null,
    folder: rec.FolderName ?? null,
    active: rec.IsActive !== false,
  };
}

export const TYPE_LABEL = { text: tk('Metin'), html: tk('HTML (antetli)'), custom: tk('Özel HTML'), visualforce: 'Visualforce' };

export function templateKind(tpl) {
  if (!tpl) return '';
  const type = tpl.TemplateType ?? tpl.type;
  return `${tpl.UiType === 'SFX' || tpl.lightning ? 'Lightning' : 'Classic'} · ${TYPE_LABEL[type] ? t(TYPE_LABEL[type]) : (type ?? '')}`;
}

const TOKEN_RE = /\{\{\{\s*([^{}]*?)\s*\}\}\}|\{!\s*([^{}]*?)\s*\}/g;
const PATH_RE = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*$/;
const IDENT_RE = /\$?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+/g;

/**
 * Every merge field in a text, in order (duplicates kept).
 * kind: 'field' (plain dotted path) | 'formula' (function/operator) | 'global' ($Label…) | 'invalid'
 */
export function parseMergeFields(text) {
  const out = [];
  const s = String(text ?? '');
  for (const m of s.matchAll(TOKEN_RE)) {
    const lightning = m[1] !== undefined;
    const expr = (lightning ? m[1] : m[2]).trim();
    const token = { raw: m[0], expr, syntax: lightning ? 'lightning' : 'classic', index: m.index, key: `${lightning ? 'L' : 'C'}:${expr}` };
    if (!expr) token.kind = 'invalid';
    else if (expr.startsWith('$')) token.kind = 'global';
    else if (PATH_RE.test(expr)) {
      token.kind = 'field';
      const parts = expr.split('.');
      token.root = parts[0];
      token.path = parts.slice(1);
      if (!token.path.length) token.kind = 'invalid';
    } else {
      token.kind = 'formula';
      token.refs = [...new Set((expr.match(IDENT_RE) ?? []).filter((r) => !r.startsWith('$')))];
    }
    out.push(token);
  }
  return out;
}

/** Unique tokens (by syntax + expression) across several texts. */
export function uniqueTokens(...texts) {
  const map = new Map();
  for (const txt of texts) for (const tok of parseMergeFields(txt)) if (!map.has(tok.key)) map.set(tok.key, tok);
  return [...map.values()];
}

const lc = (s) => String(s ?? '').toLowerCase();

/** Reference field on `describe` that points to `target` (prefers the standard <Target>Id field). */
export function relationTo(describe, target) {
  const refs = (describe?.fields ?? []).filter((f) => f.type === 'reference' && f.relationshipName && (f.referenceTo ?? []).some((ref) => lc(ref) === lc(target)));
  if (!refs.length) return null;
  const pick = refs.find((f) => lc(f.name) === `${lc(target)}id`) ?? refs.find((f) => (f.referenceTo ?? []).length === 1) ?? refs[0];
  return pick.relationshipName;
}

const SENDER_ROOTS = new Set(['user', 'sender']);
const RECIPIENT_ROOTS = new Set(['recipient', 'receiving_user']);
// When a template names the recipient object but there is no separate recipient record.
const RECIPIENT_OBJECTS = new Set(['contact', 'lead', 'user']);

/**
 * Which record a merge field reads from, and the field path relative to that record.
 * @param {object} token parsed token (kind 'field')
 * @param {{sobject?: string, describe?: object, recipientType?: string}} c
 * @returns {{ctx: 'record'|'recipient'|'sender'|'org'|null, path: string[], via?: string, reason?: string}}
 */
export function contextFor(token, { sobject, describe, recipientType } = {}) {
  if (token.kind !== 'field') return { ctx: null, path: [], reason: token.kind };
  const root = lc(token.root);
  const path = token.path;
  if (token.syntax === 'lightning') {
    if (root === 'relatedto') return sobject ? { ctx: 'record', path } : { ctx: null, path, reason: 'norecord' };
    if (root === 'recipient') {
      if (recipientType) return { ctx: 'recipient', path };
      if (sobject && RECIPIENT_OBJECTS.has(lc(sobject))) return { ctx: 'record', path, via: 'self' };
      const rel = describe && (relationTo(describe, 'Contact') ?? relationTo(describe, 'Lead'));
      return rel ? { ctx: 'record', path: [rel, ...path], via: rel } : { ctx: null, path, reason: 'norecipient' };
    }
    if (root === 'sender') return { ctx: 'sender', path };
    if (root === 'organization') return { ctx: 'org', path };
    return { ctx: null, path, reason: 'unknownroot' };
  }
  if (SENDER_ROOTS.has(root)) return { ctx: 'sender', path };
  if (root === 'organization') return { ctx: 'org', path };
  if (RECIPIENT_ROOTS.has(root)) {
    if (recipientType) return { ctx: 'recipient', path };
    return { ctx: null, path, reason: 'norecipient' };
  }
  if (sobject && root === lc(sobject)) return { ctx: 'record', path };
  if (recipientType && root === lc(recipientType)) return { ctx: 'recipient', path };
  const rel = describe && relationTo(describe, token.root);
  if (rel) return { ctx: 'record', path: [rel, ...path], via: rel };
  return { ctx: null, path, reason: sobject ? 'unrelated' : 'norecord' };
}

// Classic flattened merge-field names for lookups (Account.OwnerFullName…).
const CLASSIC_ALIASES = {
  ownerfullname: ['Owner', 'Name'],
  ownerfirstname: ['Owner', 'FirstName'],
  ownerlastname: ['Owner', 'LastName'],
  owneremail: ['Owner', 'Email'],
  ownerphone: ['Owner', 'Phone'],
  ownertitle: ['Owner', 'Title'],
  createdby: ['CreatedBy', 'Name'],
  lastmodifiedby: ['LastModifiedBy', 'Name'],
  createdbyfullname: ['CreatedBy', 'Name'],
  lastmodifiedbyfullname: ['LastModifiedBy', 'Name'],
};

/** Standard objects whose name field is not Name (a Rel.Name hop would fail the query). */
const NO_NAME = new Set(['case', 'contract', 'order', 'solution', 'task', 'event', 'workorder', 'quote', 'orderitem', 'opportunitylineitem', 'servicecontract']);

/**
 * Resolves a field path against describes, following lookups.
 * @param {string} sobject starting object
 * @param {string[]} path segments relative to the object
 * @param {(name: string) => object|undefined} getDescribe undefined = not loaded yet
 * @returns {{ok: true, soql: string, type: string, special?: 'link'} | {ok: false, need: string} | {ok: false, reason: string}}
 */
export function resolvePath(sobject, path, getDescribe) {
  let segs = [...path];
  const last = lc(segs[segs.length - 1]);
  if (CLASSIC_ALIASES[last]) segs = [...segs.slice(0, -1), ...CLASSIC_ALIASES[last]];
  if (segs.length === 1 && last === 'link') return { ok: true, soql: 'Id', type: 'id', special: 'link' };
  let obj = sobject;
  const soql = [];
  for (let i = 0; i < segs.length; i++) {
    const d = getDescribe(obj);
    if (d === undefined) return { ok: false, need: obj };
    if (!d) return { ok: false, reason: 'noobject' };
    const seg = lc(segs[i]);
    const isLast = i === segs.length - 1;
    const field = d.fields.find((f) => lc(f.name) === seg);
    const rel = d.fields.find((f) => f.type === 'reference' && lc(f.relationshipName) === seg);
    if (isLast && field) {
      soql.push(field.name);
      return { ok: true, soql: soql.join('.'), type: field.type };
    }
    if (!rel) return { ok: false, reason: 'nofield' };
    soql.push(rel.relationshipName);
    const targets = rel.referenceTo ?? [];
    if (isLast) {
      // {!Case.Account} → the related record's name
      const tgt = targets.length === 1 ? lc(targets[0]) : '';
      if (targets.length === 1 && NO_NAME.has(tgt)) {
        soql.pop();
        soql.push(rel.name);
        return { ok: true, soql: soql.join('.'), type: 'reference' };
      }
      soql.push('Name');
      return { ok: true, soql: soql.join('.'), type: 'string' };
    }
    if (targets.length !== 1) {
      // Polymorphic lookup (WhoId, OwnerId on some objects): only the common Name fields are safe.
      const rest = segs.slice(i + 1).map(lc);
      if (rest.length === 1 && ['name', 'id', 'firstname', 'lastname', 'email', 'type'].includes(rest[0])) {
        const pretty = { name: 'Name', id: 'Id', firstname: 'FirstName', lastname: 'LastName', email: 'Email', type: 'Type' }[rest[0]];
        if (['firstname', 'lastname', 'email'].includes(rest[0]) && !targets.every((x) => ['user', 'contact', 'lead'].includes(lc(x)))) return { ok: false, reason: 'polymorphic' };
        soql.push(pretty);
        return { ok: true, soql: soql.join('.'), type: 'string' };
      }
      return { ok: false, reason: 'polymorphic' };
    }
    obj = targets[0];
    if (soql.length > 5) return { ok: false, reason: 'toodeep' };
  }
  return { ok: false, reason: 'nofield' };
}

export const REASON_LABEL = {
  formula: tk('Formül ifadesi; önizlemede hesaplanmaz'),
  global: tk('Global değişken ($…); önizlemede desteklenmez'),
  invalid: tk('Geçersiz birleştirme alanı'),
  norecord: tk('Kayıt seçilmedi'),
  norecipient: tk('Alıcı yok (alıcı Id\'si girin ya da Contact/Lead kaydı seçin)'),
  unknownroot: tk('Bilinmeyen kaynak'),
  unrelated: tk('Seçilen kayıtla ilişkisi yok'),
  noobject: tk('Nesne bulunamadı ya da erişim yok'),
  nofield: tk('Alan bulunamadı'),
  polymorphic: tk('Çok tipli lookup; yalnızca Name/Id okunabilir'),
  toodeep: tk('İlişki zinciri çok derin'),
  noaccess: tk('Kayıt okunamadı'),
  empty: tk('Kayıtta boş'),
};
/** Display text for an unresolved/empty reason in the current language. */
export const reasonLabel = (reason) => (REASON_LABEL[reason] ? t(REASON_LABEL[reason]) : reason ?? '');

/** SOQL statements (chunked) reading `fields` of one record. */
export function recordQueries(sobject, id, fields, chunk = 80) {
  const uniq = [...new Set(['Id', ...fields])];
  const safeId = String(id).replace(/[^a-zA-Z0-9]/g, '');
  const out = [];
  for (let i = 0; i < uniq.length; i += chunk) {
    const part = uniq.slice(i, i + chunk);
    if (!part.includes('Id')) part.unshift('Id');
    out.push(`SELECT ${part.join(', ')} FROM ${sobject} WHERE Id = '${safeId}'`);
  }
  return out;
}

/** Value at a dotted SOQL path of a query row ('Account.Owner.Name'). */
export function getPath(row, soqlPath) {
  let v = row;
  for (const seg of String(soqlPath).split('.')) {
    if (v === null || v === undefined || typeof v !== 'object') return null;
    const key = Object.keys(v).find((k) => lc(k) === lc(seg));
    v = key === undefined ? null : v[key];
  }
  return v === undefined ? null : v;
}

/** Display text for a merged value (UI language locale for numbers/dates). */
export function formatMergeValue(v, type) {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'boolean') return v ? 'true' : 'false';
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale(), { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  if (type === 'datetime') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? new Date(ms).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) : String(v);
  }
  if (['currency', 'double', 'percent', 'int', 'long'].includes(type) && typeof v === 'number') return v.toLocaleString(locale());
  if (typeof v === 'object') {
    if ('street' in v || 'city' in v) return [v.street, [v.postalCode, v.city].filter(Boolean).join(' '), v.state, v.country].filter(Boolean).join(', ');
    return JSON.stringify(v);
  }
  return String(v);
}

/**
 * Final value map: key → {status: 'ok'|'empty'|'unresolved', value, reason?, source?}
 * @param {object[]} tokens unique tokens
 * @param {Map<string, {ctx, soql?, type?, special?, reason?}>} plan per token key
 * @param {{record?, recipient?, sender?, org?}} rows query rows per context (merged chunks)
 * @param {{orgUrl?: (path: string) => string}} [opts]
 */
export function mergeValues(tokens, plan, rows, { orgUrl } = {}) {
  const out = new Map();
  for (const t of tokens) {
    const p = plan.get(t.key);
    if (!p || !p.ctx || !p.soql) {
      out.set(t.key, { status: 'unresolved', value: '', reason: p?.reason ?? t.kind });
      continue;
    }
    const row = rows[p.ctx];
    if (!row) {
      out.set(t.key, { status: 'unresolved', value: '', reason: p.ctx === 'recipient' ? 'norecipient' : p.ctx === 'record' ? 'norecord' : 'noaccess', source: p.ctx });
      continue;
    }
    const raw = getPath(row, p.soql);
    let value = formatMergeValue(raw, p.type);
    if (p.special === 'link' && value) value = orgUrl ? orgUrl(`/${raw}`) : `/${raw}`;
    out.set(t.key, value ? { status: 'ok', value, source: p.ctx } : { status: 'empty', value: '', reason: 'empty', source: p.ctx });
  }
  return out;
}

/**
 * Text split into literal parts and merge fields, for safe DOM rendering.
 * @returns {({text: string} | {token: object, value: string, status: string})[]}
 */
export function fillSegments(text, values) {
  const s = String(text ?? '');
  const out = [];
  let pos = 0;
  for (const tok of parseMergeFields(s)) {
    if (tok.index > pos) out.push({ text: s.slice(pos, tok.index) });
    const v = values.get(tok.key) ?? { status: 'unresolved', value: '', reason: tok.kind };
    out.push({ token: tok, value: v.value, status: v.status, reason: v.reason });
    pos = tok.index + tok.raw.length;
  }
  if (pos < s.length) out.push({ text: s.slice(pos) });
  return out;
}

/** Plain string with merge fields filled (unresolved ones left empty). */
export function fillText(text, values) {
  return fillSegments(text, values).map((p) => ('text' in p ? p.text : p.value)).join('');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * HTML with merge fields filled. Values are escaped. With highlight, empty/unresolved fields
 * become <mark class="sft-miss"> (or sft-empty) showing the merge field.
 * Merge fields inside tag attributes (href="{!X}") are filled without markup.
 */
export function fillHtml(html, values, { highlight = true } = {}) {
  const s = String(html ?? '');
  let out = '';
  let pos = 0;
  for (const tok of parseMergeFields(s)) {
    out += s.slice(pos, tok.index);
    pos = tok.index + tok.raw.length;
    const v = values.get(tok.key) ?? { status: 'unresolved', value: '' };
    const inTag = isInsideTag(s, tok.index);
    if (v.status === 'ok') {
      out += inTag ? escapeHtml(v.value) : escapeHtml(v.value).replace(/\r?\n/g, '<br>');
    } else if (highlight && !inTag) {
      out += `<mark class="${v.status === 'empty' ? 'sft-empty' : 'sft-miss'}" title="${escapeHtml(v.reason ? reasonLabel(v.reason) : '')}">${escapeHtml(tok.raw)}</mark>`;
    }
  }
  return out + s.slice(pos);
}

function isInsideTag(s, index) {
  const lt = s.lastIndexOf('<', index);
  const gt = s.lastIndexOf('>', index);
  return lt > gt && /^<\/?[a-zA-Z!]/.test(s.slice(lt, lt + 2));
}

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

/** Rough plain-text version of an HTML email (Salesforce's own text part is used when it exists). */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|tr|h[1-6]|li|table|ul|ol|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*|#39);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** srcdoc for a sandboxed iframe: scripts, forms and network (except images/fonts) blocked. */
export function previewDocument(filledHtml) {
  const csp = "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">`
    + '<style>html{background:#fff;color:#111;font-family:system-ui,sans-serif;font-size:14px}'
    + 'mark.sft-miss{background:#fde2e1;color:#a4161a;outline:1px dashed #d1495b;border-radius:2px}'
    + 'mark.sft-empty{background:#fff3c4;color:#7a5200;outline:1px dashed #d9a400;border-radius:2px}</style>'
    + filledHtml;
}

/**
 * Bodies to preview for a full EmailTemplate record.
 * @returns {{html: string|null, text: string|null, textDerived: boolean, markup: string|null, visualforce: boolean}}
 */
export function templateBodies(t) {
  const type = t?.TemplateType;
  if (type === 'visualforce') return { html: null, text: null, textDerived: false, markup: t.Markup ?? '', visualforce: true };
  const html = type === 'text' && t.UiType !== 'SFX' ? null : (t.HtmlValue || null);
  const text = t.Body || (html ? htmlToText(html) : '');
  return { html, text, textDerived: !t.Body && !!html, markup: null, visualforce: false };
}

/** Deep-merges query rows of the same record read in several chunks (relationship objects included). */
export function mergeRows(...rows) {
  const out = {};
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    for (const [k, v] of Object.entries(r)) {
      if (k === 'attributes') continue;
      if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = mergeRows(out[k] && typeof out[k] === 'object' ? out[k] : null, v);
      else if (!(k in out) || out[k] === null) out[k] = v;
    }
  }
  return out;
}

/** Objects worth offering as "related record" for a template: its RelatedEntityType, then merge-field roots. */
export function candidateObjects(template, tokens) {
  const out = [];
  if (template?.RelatedEntityType) out.push(template.RelatedEntityType);
  for (const t of tokens) {
    if (t.kind !== 'field' || t.syntax !== 'classic') continue;
    const r = lc(t.root);
    if (SENDER_ROOTS.has(r) || RECIPIENT_ROOTS.has(r) || r === 'organization') continue;
    if (!out.some((o) => lc(o) === r)) out.push(t.root);
  }
  return out;
}

/** Name-search SOQL for picking a record of `sobject`. */
export function recordSearchQuery(sobject, describe, term, limit = 20) {
  const nameField = describe?.fields?.find((f) => f.nameField)?.name ?? 'Name';
  const extra = lc(sobject) === 'case' ? ['Subject'] : [];
  const select = [...new Set(['Id', nameField, ...extra.filter((f) => describe?.fields?.some((x) => x.name === f))])];
  const t = String(term ?? '').trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, '\\$&');
  const searchable = [nameField, ...extra].filter((f) => describe?.fields?.some((x) => x.name === f && x.filterable !== false && ['string', 'email', 'phone', 'textarea', 'url'].includes(x.type)) || (f === nameField && !describe));
  const where = t && searchable.length ? ` WHERE ${searchable.map((f) => `${f} LIKE '%${t}%'`).join(' OR ')}` : '';
  return { soql: `SELECT ${select.join(', ')} FROM ${sobject}${where} ORDER BY LastModifiedDate DESC LIMIT ${limit}`, nameField, extra };
}
