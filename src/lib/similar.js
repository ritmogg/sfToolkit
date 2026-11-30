// Similar (likely duplicate) records: normalisation, candidate queries, scoring and clustering.
// Pure functions (no DOM, no chrome.*), unit tested in Node. Read-only (SOQL/SOSL GET only).

import { t, tk } from '../i18n/index.js';

const lc = (s) => String(s ?? '').toLowerCase();

/** Turkish-aware fold: lower case (tr), diacritics removed (ş→s, ı→i, ö→o …). */
export function foldText(s) {
  return String(s ?? '')
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i') // i18n-ignore
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss');
}

// Legal-form words and fillers that say nothing about which company it is.
const COMPANY_STOP = new Set([
  'as', 'a', 's', 'ao', 'ltd', 'sti', 'limited', 'sirketi', 'sirket', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company',
  'llc', 'llp', 'lp', 'plc', 'gmbh', 'ag', 'kg', 'bv', 'nv', 'sa', 'sas', 'sarl', 'srl', 'spa', 'oy', 'ab', 'pty', 'pvt', 'kft',
  'san', 'sanayi', 'tic', 'ticaret', 've', 'and', 'the', 'of', 'group', 'grup', 'holding', 'dis', 'ith', 'ihr', 'paz', 'pazarlama',
]);

/**
 * Name → significant tokens. "ABC Gıda San. ve Tic. A.Ş." → ['abc', 'gida'].
 * Dotted legal forms (A.Ş., Ltd.Şti.) are joined first so their letters do not become tokens.
 */
export function nameTokens(name, { company = true } = {}) {
  let s = foldText(name).replace(/&/g, ' and ');
  s = s.replace(/\b([a-z])\.\s?([a-z])\.?(?=\s|$)/g, '$1$2'); // a.s. → as, a. s. → as
  const tokens = s.split(/[^a-z0-9]+/).filter(Boolean);
  if (!company) return tokens;
  const kept = tokens.filter((t) => !COMPANY_STOP.has(t));
  return kept.length ? kept : tokens;
}

export function normalizeName(name, opts) {
  return nameTokens(name, opts).join(' ');
}

/** Digits only; the last 10 digits so +90 / 0 prefixes compare equal. Too short → ''. */
export function normalizePhone(p) {
  const d = String(p ?? '').replace(/\D/g, '');
  if (d.length < 7) return '';
  return d.length > 10 ? d.slice(-10) : d.replace(/^0(?=\d{10}$)/, '');
}

export function normalizeEmail(e) {
  const s = String(e ?? '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : '';
}

export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.com.tr', 'outlook.com', 'live.com', 'msn.com', 'yahoo.com',
  'yahoo.com.tr', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'yandex.com', 'yandex.com.tr', 'yandex.ru', 'mynet.com', 'protonmail.com', 'proton.me',
  'gmx.com', 'gmx.de', 'mail.com', 'example.com', 'test.com']);

/** Website or email → bare domain ("https://www.Acme.com.tr/x" → "acme.com.tr"). Free-mail domains → ''. */
export function normalizeDomain(v) {
  let s = String(v ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('@')) s = s.split('@').pop();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\d?\./, '').replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return '';
  return FREE_MAIL.has(s) ? '' : s;
}

/** Jaro-Winkler similarity 0..1. */
export function jaroWinkler(a, b) {
  a = String(a ?? '');
  b = String(b ?? '');
  if (!a.length || !b.length) return 0;
  if (a === b) return 1;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array(a.length).fill(false);
  const bm = new Array(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(i + range + 1, b.length);
    for (let j = lo; j < hi; j++) {
      if (bm[j] || a[i] !== b[j]) continue;
      am[i] = bm[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Name similarity 0..1: the better of whole-string Jaro-Winkler and a token match where each
 * token pairs with its most similar counterpart (handles word order and one typo).
 */
export function nameSimilarity(a, b, opts) {
  const ta = nameTokens(a, opts);
  const tb = nameTokens(b, opts);
  if (!ta.length || !tb.length) return 0;
  const sa = ta.join(' ');
  const sb = tb.join(' ');
  if (sa === sb) return 1;
  const whole = jaroWinkler(sa, sb);
  const best = (xs, ys) => xs.reduce((sum, x) => sum + Math.max(...ys.map((y) => (x === y ? 1 : jaroWinkler(x, y) >= 0.9 ? 0.9 : 0))), 0);
  const tok = (best(ta, tb) + best(tb, ta)) / (ta.length + tb.length);
  const sim = Math.min(1, Math.max(whole * (ta.length === 1 && tb.length === 1 ? 1 : 0.95), tok));
  // "Şube 01" vs "Şube 02": differing numbers usually mean different records.
  const na = ta.filter((t) => /^\d+$/.test(t)).map(Number).sort().join(',');
  const nb = tb.filter((t) => /^\d+$/.test(t)).map(Number).sort().join(',');
  return na && nb && na !== nb ? sim * 0.7 : sim;
}

// --- Object profile -------------------------------------------------------------------------

const has = (d, name) => (d?.fields ?? []).find((f) => lc(f.name) === lc(name));
const filterable = (f) => f && f.filterable !== false;

/**
 * Which fields identify a record of this object.
 * @returns {{sobject, nameField, nameKind: 'company'|'person'|'text', fields: string[], emails: string[], phones: string[], urls: string[], company?: string, accountField?: string, signals: object[]}}
 */
export function profileFor(sobject, describe) {
  const obj = lc(sobject);
  const fields = describe?.fields ?? [];
  const nameF = fields.find((f) => f.nameField);
  let nameField = nameF && !nameF.autoNumber ? nameF.name : null;
  if (!nameField && has(describe, 'Subject')) nameField = 'Subject';
  const pick = (type, max, prefer = []) => {
    const list = fields.filter((f) => f.type === type && filterable(f) && !/photo|image|logo/i.test(f.name));
    const ordered = [...prefer.map((p) => list.find((f) => f.name === p)).filter(Boolean), ...list.filter((f) => !prefer.includes(f.name))];
    return ordered.slice(0, max).map((f) => f.name);
  };
  const emails = pick('email', 2, ['Email', 'SuppliedEmail']);
  const phones = pick('phone', 3, ['Phone', 'MobilePhone', 'SuppliedPhone']);
  const urls = pick('url', 1, ['Website']);
  const nameKind = obj === 'account' ? 'company'
    : obj === 'contact' || obj === 'lead' || obj === 'user' || fields.some((f) => f.name === 'FirstName') ? 'person' : 'text';
  const company = obj === 'lead' && has(describe, 'Company') ? 'Company' : null;
  const accountField = obj !== 'account' && has(describe, 'AccountId') ? 'AccountId' : null;
  const signals = [];
  if (nameField) signals.push({ key: 'name', label: nameKind === 'person' ? t('Ad soyad') : t('Ad'), weight: nameKind === 'company' ? 0.5 : 0.35 });
  if (emails.length) signals.push({ key: 'email', label: t('E-posta'), weight: 0.35 });
  if (urls.length || emails.length) signals.push({ key: 'domain', label: t('Alan adı'), weight: nameKind === 'company' ? 0.25 : 0.05 });
  if (phones.length) signals.push({ key: 'phone', label: t('Telefon'), weight: 0.2 });
  if (company) signals.push({ key: 'company', label: t('Şirket'), weight: 0.15 });
  if (accountField) signals.push({ key: 'account', label: t('Hesap'), weight: 0.15 });
  const select = ['Id', nameField, ...emails, ...phones, ...urls, company, accountField,
    accountField && has(describe, 'AccountId')?.relationshipName ? `${has(describe, 'AccountId').relationshipName}.Name` : null,
    has(describe, 'LastModifiedDate') ? 'LastModifiedDate' : null, has(describe, 'CreatedDate') ? 'CreatedDate' : null,
    has(describe, 'OwnerId') && (has(describe, 'OwnerId').referenceTo ?? []).length ? 'Owner.Name' : null,
    obj === 'account' && has(describe, 'BillingCity') ? 'BillingCity' : null,
    obj === 'lead' && has(describe, 'IsConverted') ? 'IsConverted' : null,
  ].filter(Boolean);
  return { sobject, nameField, nameKind, emails, phones, urls, company, accountField, signals, fields: [...new Set(select)] };
}

/** Legal-form words are dropped only from company names. */
export const nameOpts = (profile) => ({ company: profile.nameKind === 'company' });

const value = (rec, path) => String(path).split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : null), rec) ?? null;

/** Normalised comparison keys of one record. */
export function keysOf(rec, profile) {
  const emails = profile.emails.map((f) => normalizeEmail(value(rec, f))).filter(Boolean);
  const phones = profile.phones.map((f) => normalizePhone(value(rec, f))).filter(Boolean);
  const domains = [...profile.urls.map((f) => normalizeDomain(value(rec, f))), ...emails.map(normalizeDomain)].filter(Boolean);
  const name = profile.nameField ? String(value(rec, profile.nameField) ?? '') : '';
  return {
    id: rec.Id,
    name,
    nameNorm: normalizeName(name, nameOpts(profile)),
    emails: [...new Set(emails)],
    phones: [...new Set(phones)],
    domains: [...new Set(domains)],
    company: profile.company ? String(value(rec, profile.company) ?? '') : '',
    accountId: profile.accountField ? String(value(rec, profile.accountField) ?? '').slice(0, 15) : '',
    accountName: profile.accountField ? String(value(rec, 'Account.Name') ?? '') : '',
  };
}

const anyEqual = (a, b) => a.some((x) => b.includes(x));

/**
 * Compares two records. Signals missing on the source are left out of the weighting;
 * missing on the candidate count as no match.
 * @returns {{score: number (0..100), matches: {key, label, level: 'exact'|'similar'|'weak'|'none'|'blank'|'missing', sim: number, a?: string, b?: string}[]}}
 */
export function scorePair(ka, kb, profile) {
  const matches = [];
  let num = 0;
  let den = 0;
  let floor = 0;
  for (const s of profile.signals) {
    let sim = null;
    let a = '';
    let b = '';
    if (s.key === 'name') {
      a = ka.name; b = kb.name;
      if (ka.nameNorm) sim = kb.nameNorm ? nameSimilarity(ka.name, kb.name, nameOpts(profile)) : 0;
    } else if (s.key === 'email') {
      a = ka.emails[0] ?? ''; b = kb.emails[0] ?? '';
      if (ka.emails.length) sim = anyEqual(ka.emails, kb.emails) ? 1 : 0;
    } else if (s.key === 'domain') {
      a = ka.domains[0] ?? ''; b = kb.domains[0] ?? '';
      if (ka.domains.length) sim = anyEqual(ka.domains, kb.domains) ? 1 : 0;
    } else if (s.key === 'phone') {
      a = ka.phones[0] ?? ''; b = kb.phones[0] ?? '';
      if (ka.phones.length) sim = anyEqual(ka.phones, kb.phones) ? 1 : 0;
    } else if (s.key === 'company') {
      a = ka.company; b = kb.company;
      if (ka.company) sim = kb.company ? nameSimilarity(ka.company, kb.company) : 0;
    } else if (s.key === 'account') {
      a = ka.accountName || ka.accountId; b = kb.accountName || kb.accountId;
      if (ka.accountId) sim = kb.accountId ? (ka.accountId === kb.accountId ? 1 : (ka.accountName && kb.accountName ? nameSimilarity(ka.accountName, kb.accountName) * 0.8 : 0)) : 0;
    }
    if (sim === null) {
      matches.push({ key: s.key, label: s.label, level: 'missing', sim: 0, a, b });
      continue;
    }
    num += s.weight * sim;
    den += s.weight;
    const level = sim >= 0.999 ? 'exact' : sim >= 0.85 ? 'similar' : sim >= 0.7 ? 'weak' : !b ? 'blank' : 'none';
    matches.push({ key: s.key, label: s.label, level, sim, a, b });
  }
  const m = Object.fromEntries(matches.map((x) => [x.key, x]));
  // Strong single signals: the same e-mail, or the same company domain/phone with a close name.
  if (m.email?.level === 'exact') floor = Math.max(floor, 0.9);
  if (m.name && m.name.sim >= 0.85 && (m.domain?.level === 'exact' || m.phone?.level === 'exact')) floor = Math.max(floor, 0.9);
  if (m.phone?.level === 'exact' && m.domain?.level === 'exact') floor = Math.max(floor, 0.85);
  let score = Math.max(den ? num / den : 0, floor);
  // Colleagues share the company phone, domain and account: for people a different name
  // (without the same e-mail) means a different person.
  if (profile.nameKind === 'person' && m.name && m.name.level !== 'missing' && m.name.sim < 0.7 && m.email?.level !== 'exact') score = Math.min(score, 0.5);
  return { score: Math.round(score * 100), matches };
}

/** Ranks candidates against a source record (the source itself is skipped). */
export function rankCandidates(source, candidates, profile, { min = 0 } = {}) {
  const ka = keysOf(source, profile);
  const seen = new Set([String(source.Id).slice(0, 15)]);
  const out = [];
  for (const c of candidates) {
    const id15 = String(c.Id).slice(0, 15);
    if (seen.has(id15)) continue;
    seen.add(id15);
    const r = scorePair(ka, keysOf(c, profile), profile);
    if (r.score >= min) out.push({ record: c, ...r });
  }
  return out.sort((a, b) => b.score - a.score || String(b.record.LastModifiedDate ?? '').localeCompare(String(a.record.LastModifiedDate ?? '')));
}

// --- Candidate queries ----------------------------------------------------------------------

export function soqlString(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}
const likeString = (s) => soqlString(s).replace(/[%_]/g, '\\$&');

/** Name tokens worth searching for: longest first, at least 3 characters. */
export function searchTokens(name, max = 3, opts) {
  return [...new Set(nameTokens(name, opts).filter((t) => t.length >= 3 && !/^\d+$/.test(t)))]
    .sort((a, b) => b.length - a.length).slice(0, max);
}

/**
 * One SOQL with OR'd conditions that finds plausible duplicates of `rec`.
 * Name tokens use the original (unfolded) word too, since SOQL LIKE is case- but not accent-insensitive.
 * @returns {string|null}
 */
export function candidateQuery(rec, profile, limit = 200) {
  const conds = [];
  const k = keysOf(rec, profile);
  if (profile.nameField && k.name) {
    const originals = String(k.name).split(/[\s,.;:()\-/&]+/).filter((w) => w.length >= 3);
    const toks = searchTokens(k.name, 3, nameOpts(profile));
    const words = new Set();
    for (const t of toks) {
      const orig = originals.find((w) => foldText(w) === t);
      words.add(orig ?? t);
    }
    for (const w of words) conds.push(`${profile.nameField} LIKE '%${likeString(w)}%'`);
  }
  for (const f of profile.emails) for (const e of k.emails) conds.push(`${f} = '${soqlString(e)}'`);
  const companyDomains = k.domains;
  for (const d of companyDomains.slice(0, 2)) {
    for (const f of profile.urls) conds.push(`${f} LIKE '%${likeString(d)}%'`);
    for (const f of profile.emails) conds.push(`${f} LIKE '%@${likeString(d)}'`);
  }
  if (profile.company && k.company) {
    for (const t of searchTokens(k.company, 2)) conds.push(`${profile.company} LIKE '%${likeString(t)}%'`);
  }
  if (!conds.length) return null;
  const id = String(rec.Id).replace(/[^a-zA-Z0-9]/g, '');
  const order = profile.fields.includes('LastModifiedDate') ? ' ORDER BY LastModifiedDate DESC' : '';
  return `SELECT ${profile.fields.join(', ')} FROM ${profile.sobject} WHERE Id != '${id}' AND (${conds.join(' OR ')})${order} LIMIT ${limit}`;
}

/** SOSL reserved characters are escaped with a backslash. */
export function soslEscape(s) {
  return String(s).replace(/[?&|!{}[\]()^~*:\\"'+-]/g, '\\$&');
}

/**
 * SOSL (GET /search/?q=…) for phone numbers — SOSL ignores phone formatting, SOQL cannot.
 * @returns {string|null}
 */
export function phoneSearch(rec, profile, limit = 200) {
  const k = keysOf(rec, profile);
  if (!k.phones.length) return null;
  const terms = k.phones.slice(0, 3).map((p) => `"${p}"`).join(' OR ');
  return `FIND {${terms}} IN PHONE FIELDS RETURNING ${profile.sobject}(${profile.fields.join(', ')}) LIMIT ${limit}`;
}

/** Records from candidate query results, deduplicated by Id. */
export function mergeCandidates(...lists) {
  const map = new Map();
  for (const l of lists) for (const r of l ?? []) if (r?.Id && !map.has(r.Id)) map.set(r.Id, r);
  return [...map.values()];
}

/** SOQL for the object-wide scan: the most recently modified records. */
export function scanQuery(profile, limit = 2000) {
  const order = profile.fields.includes('LastModifiedDate') ? ' ORDER BY LastModifiedDate DESC' : '';
  return `SELECT ${profile.fields.join(', ')} FROM ${profile.sobject}${order} LIMIT ${limit}`;
}

// --- Object-wide clusters -------------------------------------------------------------------

const BUCKET_MAX = 60;

/** Blocking keys: records sharing any key are compared. */
export function blockKeys(k) {
  const keys = [];
  for (const e of k.emails) keys.push(`e:${e}`);
  for (const p of k.phones) keys.push(`p:${p}`);
  for (const d of k.domains) keys.push(`d:${d}`);
  const toks = k.nameNorm ? k.nameNorm.split(' ') : [];
  if (toks.length) {
    keys.push(`n:${toks.join(' ')}`);
    const first = toks.find((t) => t.length >= 3);
    if (first) keys.push(`t:${first.slice(0, 4)}`);
    const sorted = [...toks].sort().join(' ');
    if (sorted !== toks.join(' ')) keys.push(`n:${sorted}`);
  }
  return [...new Set(keys)];
}

/**
 * Groups likely duplicates among `records`.
 * @returns {{clusters: {records: object[], score: number, pairs: object[]}[], compared: number, skippedBuckets: number}}
 */
export function findClusters(records, profile, { threshold = 75 } = {}) {
  const keys = records.map((r) => keysOf(r, profile));
  const buckets = new Map();
  keys.forEach((k, i) => {
    for (const b of blockKeys(k)) {
      if (!buckets.has(b)) buckets.set(b, []);
      buckets.get(b).push(i);
    }
  });
  const parent = records.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const pairs = [];
  const done = new Set();
  let compared = 0;
  let skippedBuckets = 0;
  for (const [key, idx] of buckets) {
    if (idx.length < 2) continue;
    if (idx.length > BUCKET_MAX && key.startsWith('t:')) { skippedBuckets++; continue; }
    const list = idx.length > BUCKET_MAX * 4 ? idx.slice(0, BUCKET_MAX * 4) : idx;
    for (let x = 0; x < list.length; x++) {
      for (let y = x + 1; y < list.length; y++) {
        const i = list[x];
        const j = list[y];
        const pk = i < j ? `${i}:${j}` : `${j}:${i}`;
        if (done.has(pk)) continue;
        done.add(pk);
        compared++;
        const r = scorePair(keys[i], keys[j], profile);
        const r2 = scorePair(keys[j], keys[i], profile);
        const score = Math.max(r.score, r2.score);
        if (score >= threshold) {
          pairs.push({ i, j, score, matches: r.score >= r2.score ? r.matches : r2.matches });
          parent[find(i)] = find(j);
        }
      }
    }
  }
  const groups = new Map();
  for (const p of pairs) {
    const root = find(p.i);
    if (!groups.has(root)) groups.set(root, { members: new Set(), pairs: [] });
    const g = groups.get(root);
    g.members.add(p.i).add(p.j);
    g.pairs.push(p);
  }
  const clusters = [...groups.values()].map((g) => ({
    records: [...g.members].sort((a, b) => a - b).map((i) => records[i]),
    score: Math.max(...g.pairs.map((p) => p.score)),
    pairs: g.pairs.map((p) => ({ a: records[p.i], b: records[p.j], score: p.score, matches: p.matches })),
  }));
  clusters.sort((a, b) => b.score - a.score || b.records.length - a.records.length);
  return { clusters, compared, skippedBuckets };
}

export function scoreTone(score) {
  return score >= 85 ? 'danger' : score >= 65 ? 'warn' : '';
}

export const LEVEL_LABEL = { exact: tk('Aynı'), similar: tk('Benzer'), weak: tk('Zayıf'), none: tk('Farklı'), blank: tk('Adayda boş'), missing: '—' };
