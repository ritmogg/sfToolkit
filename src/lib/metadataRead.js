// Read-only Metadata API (SOAP) gate. The SOAP endpoint only takes POST, so it lives outside the
// GET-only SalesforceClient: this module sends exactly one operation, `readMetadata`, and only for
// the types in METADATA_READ_ALLOWLIST. Nothing here can create, update or delete metadata.
import { API_VERSION } from './sfApi.js';

export const METADATA_READ_ALLOWLIST = new Set(['SharingRules']);
export const SOAP_PATH = `/services/Soap/m/${API_VERSION.replace(/^v/, '')}`;

const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

export function readMetadataEnvelope(sid, type, fullNames) {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://soap.sforce.com/2006/04/metadata">'
    + `<env:Header><m:SessionHeader><m:sessionId>${esc(sid)}</m:sessionId></m:SessionHeader></env:Header>`
    + `<env:Body><m:readMetadata><m:type>${esc(type)}</m:type>${fullNames.map((n) => `<m:fullNames>${esc(n)}</m:fullNames>`).join('')}</m:readMetadata></env:Body>`
    + '</env:Envelope>';
}

// --- Minimal XML parser (enough for SOAP responses; namespace prefixes are dropped) -------------
const ENT = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  : ENT[e] ?? m));
const local = (n) => n.slice(n.indexOf(':') + 1);

/** @returns {{ name, attrs, children, text }} the root element */
export function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\w[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1 && local(top.name) === local(m[2])) stack.pop();
    } else if (m[3]) {
      const attrs = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[local(a[1])] = decode(a[3] ?? a[4]);
      const el = { name: local(m[3]), attrs, children: [], text: '' };
      top.children.push(el);
      if (!m[5]) stack.push(el);
    } else if (m[6] !== undefined) top.text += decode(m[6]);
  }
  return root.children[0] ?? root;
}

const kids = (el, name) => el?.children.filter((c) => c.name === name) ?? [];
const kid = (el, name) => kids(el, name)[0];
const txt = (el, name) => { const k = kid(el, name); return k ? k.text.trim() : ''; };
function find(el, name) {
  if (!el) return null;
  if (el.name === name) return el;
  for (const c of el.children) { const f = find(c, name); if (f) return f; }
  return null;
}

/** Extracts `records` from a readMetadata response, or throws the SOAP fault / per-record error. */
export function parseReadResponse(xml) {
  const doc = parseXml(xml);
  const fault = find(doc, 'Fault');
  if (fault) throw new Error(txt(fault, 'faultstring') || 'Metadata API hatası');
  const result = find(doc, 'result');
  if (!result) throw new Error('Metadata API yanıtı okunamadı.');
  return kids(result, 'records').filter((r) => r.attrs.nil !== 'true' && r.children.length);
}

export async function readMetadata(client, type, fullNames) {
  if (!METADATA_READ_ALLOWLIST.has(type)) throw new Error(`${type} için readMetadata izinli değil.`);
  if (!fullNames.length) return [];
  const records = [];
  for (let i = 0; i < fullNames.length; i += 10) { // API limit: 10 names per call
    const res = await fetch(client.base + SOAP_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=UTF-8', SOAPAction: '""' },
      body: readMetadataEnvelope(client.sid, type, fullNames.slice(i, i + 10)),
    });
    const text = await res.text();
    if (res.status === 401) throw new Error('Oturum süresi dolmuş. Salesforce sekmesini yenileyip tekrar deneyin.');
    if (!res.ok && !/Fault/.test(text)) throw new Error(`Metadata API isteği başarısız (${res.status})`);
    records.push(...parseReadResponse(text));
  }
  return records;
}

// --- SharingRules ----------------------------------------------------------------------------
const RULE_KINDS = [
  ['sharingCriteriaRules', 'criteria', 'Kriter'],
  ['sharingOwnerRules', 'owner', 'Sahip'],
  ['sharingGuestRules', 'guest', 'Misafir kullanıcı'],
  ['sharingTerritoryRules', 'territory', 'Bölge'],
];

export const SHARED_TO_LABELS = {
  allCustomerPortalUsers: 'Tüm müşteri portalı kullanıcıları',
  allInternalUsers: 'Tüm dahili kullanıcılar',
  allPartnerUsers: 'Tüm partner kullanıcıları',
  channelProgramGroup: 'Kanal programı grubu',
  channelProgramGroups: 'Kanal programı grubu',
  group: 'Grup',
  guestUser: 'Misafir kullanıcı',
  managerSubordinates: 'Yönetici ve astları',
  managers: 'Yöneticiler',
  portalRole: 'Portal rolü',
  portalRoleAndSubordinates: 'Portal rolü ve astları',
  queue: 'Kuyruk',
  role: 'Rol',
  roleAndInternalSubordinates: 'Rol ve dahili astları',
  roleAndSubordinates: 'Rol ve astları',
  roleAndSubordinatesInternal: 'Rol ve dahili astları',
  territory: 'Bölge',
  territoryAndSubordinates: 'Bölge ve alt bölgeleri',
};

export const OPERATION_LABELS = {
  equals: 'eşittir',
  notEqual: 'eşit değil',
  lessThan: '<',
  greaterThan: '>',
  lessOrEqual: '≤',
  greaterOrEqual: '≥',
  contains: 'içerir',
  notContain: 'içermez',
  startsWith: 'ile başlar',
  includes: 'şunları içerir',
  excludes: 'şunları içermez',
  within: 'içinde',
};

/** `<sharedTo><group>Sales</group></sharedTo>` → [{ kind: 'group', label: 'Grup', name: 'Sales' }] */
export function principals(el) {
  return (el?.children ?? []).map((c) => ({ kind: c.name, label: SHARED_TO_LABELS[c.name] ?? c.name, name: c.text.trim() }));
}
export const principalText = (list) => list.map((p) => (p.name && !/^all|^guestUser$/.test(p.kind) ? `${p.label}: ${p.name}` : p.label)).join(', ');

export function criteriaText(items, booleanFilter) {
  const parts = items.map((c, i) => `${booleanFilter ? `${i + 1}. ` : ''}${c.field} ${OPERATION_LABELS[c.operation] ?? c.operation} ${c.value === '' ? '(boş)' : `"${c.value}"`}`);
  if (!parts.length) return '';
  return booleanFilter ? `${parts.join(' · ')} — Mantık: ${booleanFilter}` : parts.join(' VE ');
}

/** One `records` element of type SharingRules → plain rules. */
export function normalizeSharingRules(record) {
  const object = txt(record, 'fullName');
  return RULE_KINDS.flatMap(([tag, type, typeLabel]) => kids(record, tag).map((r) => {
    const settings = kid(r, 'accountSettings');
    const criteria = kids(r, 'criteriaItems').map((c) => ({ field: txt(c, 'field'), operation: txt(c, 'operation'), value: txt(c, 'value') }));
    const booleanFilter = txt(r, 'booleanFilter');
    const sharedTo = principals(kid(r, 'sharedTo'));
    const sharedFrom = principals(kid(r, 'sharedFrom'));
    return {
      object,
      type,
      typeLabel,
      name: txt(r, 'fullName'),
      label: txt(r, 'label') || txt(r, 'fullName'),
      description: txt(r, 'description'),
      accessLevel: txt(r, 'accessLevel'),
      extra: settings ? [['contactAccessLevel', 'Contact'], ['opportunityAccessLevel', 'Opportunity'], ['caseAccessLevel', 'Case']]
        .map(([k, label]) => ({ label, value: txt(settings, k) })).filter((e) => e.value) : [],
      sharedTo,
      sharedFrom,
      criteria,
      booleanFilter,
      includeAll: txt(r, 'includeRecordsOwnedByAll') === 'true',
      source: type === 'owner' ? principalText(sharedFrom) : criteriaText(criteria, booleanFilter),
      target: principalText(sharedTo),
    };
  }));
}

export async function readSharingRules(client, objects) {
  const records = await readMetadata(client, 'SharingRules', objects);
  return records.flatMap(normalizeSharingRules);
}

export function sharingRulesCsv(rules) {
  return [['Nesne', 'Tür', 'Ad', 'Etiket', 'Kaynak / Kriter', 'Paylaşılan', 'Erişim', 'Ek erişim', 'Açıklama'],
    ...rules.map((r) => [r.object, r.typeLabel, r.name, r.label, r.source, r.target, r.accessLevel, r.extra.map((e) => `${e.label}: ${e.value}`).join('; '), r.description])];
}
