// Erişim Analizi: "why can this user see this record?" and "who can see this field?".
// Pure logic (SOQL builders, group expansion, role hierarchy, explanation, field matrix)
// plus two read-only loaders that take a client (GET-only SalesforceClient or a fake in tests).
import { escapeSoql, mapLimit } from './sfApi.js';
import { t, tk, locale } from '../i18n/index.js';

export const id15 = (id) => String(id ?? '').slice(0, 15);
const lit = (v) => `'${escapeSoql(v)}'`;
const inList = (values) => values.map(lit).join(',');
export const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** One query per chunk of ids, so long IN lists never overflow the GET URL (431). */
export function inQueries(head, field, ids, tail = '', size = 100) {
  const uniq = [...new Set(ids.filter(Boolean))];
  return chunk(uniq, size).map((part) => `${head} ${field} IN (${inList(part)})${tail}`);
}

// --- Record input --------------------------------------------------------------------------

const ID_TOKEN = /(?:^|[^a-zA-Z0-9])([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?=$|[^a-zA-Z0-9])/g;

/**
 * Record id from a raw id or a pasted URL (Lightning /lightning/r/Obj/ID/view, Classic /ID,
 * ?id=ID). Tokens without a digit (e.g. "AccountContactRe") are not ids.
 */
export function parseRecordInput(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  let decoded = s;
  try { decoded = decodeURIComponent(decodeURIComponent(s)); } catch { /* keep raw */ }
  const lightning = decoded.match(/\/lightning\/r\/(?:[\w]+\/)?([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:[/?#]|$)/);
  if (lightning) return lightning[1];
  const param = decoded.match(/[?&](?:id|recordId)=([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:&|#|$)/i);
  if (param) return param[1];
  for (const m of decoded.matchAll(ID_TOKEN)) if (/\d/.test(m[1])) return m[1];
  return null;
}

// --- Access levels -----------------------------------------------------------------------------

export const LEVELS = ['None', 'Read', 'Edit', 'Delete', 'Transfer', 'All'];
export const LEVEL_LABEL = {
  None: tk('Erişim yok'), Read: tk('Okuma'), Edit: tk('Okuma/Düzenleme'), Delete: tk('Okuma/Düzenleme/Silme'), Transfer: tk('Devretme dahil'), All: tk('Tam erişim'),
};
/** Translated access level label (falls back to the raw value). */
export const levelLabel = (v) => (LEVEL_LABEL[v] ? t(LEVEL_LABEL[v]) : v);
const RANK_ALIASES = {
  None: 0, Private: 0, Read: 1, ReadSelect: 1, Edit: 2, ReadWrite: 2, Delete: 3,
  Transfer: 4, ReadWriteTransfer: 4, ReadEditTransfer: 4, All: 5, FullAccess: 5,
};
export const levelRank = (v) => RANK_ALIASES[v] ?? 0;
export const rankLevel = (r) => LEVELS[Math.max(0, Math.min(5, r))];

// --- Organization-wide defaults ------------------------------------------------------------------

// Organization.Default*Access is authoritative for these standard objects; EntityDefinition
// reports e.g. Contact as ReadWrite even when the org default is "Controlled by Parent".
export const ORG_DEFAULT_FIELDS = {
  Account: 'DefaultAccountAccess', Contact: 'DefaultContactAccess', Opportunity: 'DefaultOpportunityAccess',
  Case: 'DefaultCaseAccess', Lead: 'DefaultLeadAccess', Campaign: 'DefaultCampaignAccess', Pricebook2: 'DefaultPricebookAccess',
};
export const ORG_DEFAULTS_QUERY = `SELECT ${Object.values(ORG_DEFAULT_FIELDS).join(', ')} FROM Organization`;

const OWD = {
  Private: { label: tk('Özel (Private)'), rank: 0 },
  Read: { label: tk('Herkese açık, salt okunur (Public Read Only)'), rank: 1 },
  ReadWrite: { label: tk('Herkese açık okuma/yazma (Public Read/Write)'), rank: 2 },
  ReadWriteTransfer: { label: tk('Herkese açık okuma/yazma/devretme'), rank: 4 },
  FullAccess: { label: tk('Herkese açık tam erişim'), rank: 5 },
  ControlledByParent: { label: tk('Üst kayıt belirler (Controlled by Parent)'), rank: 0, parent: true },
  ControlledByCampaign: { label: tk('Kampanya belirler (Controlled by Campaign)'), rank: 0, parent: true },
  ControlledByLeadOrContact: { label: tk('Lead/Contact belirler'), rank: 0, parent: true },
};
const ORG_VALUE_TO_OWD = { None: 'Private', Read: 'Read', ReadSelect: 'Read', Edit: 'ReadWrite', ReadEditTransfer: 'ReadWriteTransfer', All: 'FullAccess', ControlledByParent: 'ControlledByParent' };

/** {key, label, rank, parent} for an EntityDefinition / Organization sharing value. */
export function normalizeOwd(value) {
  if (!value) return null;
  const key = OWD[value] ? value : ORG_VALUE_TO_OWD[value] ?? value;
  const def = OWD[key];
  return def ? { key, ...def, label: t(def.label), raw: value } : { key, label: value, rank: 0, raw: value };
}

/** Internal / external defaults for an object, preferring Organization fields for standard objects. */
export function pickOwd(sobject, entityDef, orgDefaults) {
  const orgField = ORG_DEFAULT_FIELDS[sobject];
  const internalRaw = (orgField && orgDefaults?.[orgField]) || entityDef?.InternalSharingModel;
  return {
    internal: normalizeOwd(internalRaw),
    external: normalizeOwd(entityDef?.ExternalSharingModel ?? null),
    source: orgField && orgDefaults?.[orgField] ? `Organization.${orgField}` : 'EntityDefinition',
  };
}

// --- Users ---------------------------------------------------------------------------------------

const EXTERNAL_TYPES = new Set(['PowerPartner', 'PowerCustomerSuccess', 'CustomerSuccess', 'CspLitePortal', 'SelfService', 'Guest']);
export const isExternalUser = (u) => EXTERNAL_TYPES.has(u?.UserType);
export const isUserId = (id) => /^005/.test(id ?? '');
export const isGroupId = (id) => /^00G/.test(id ?? '');

export const USER_FIELDS = 'Id, Name, Username, IsActive, UserType, ProfileId, Profile.Name, Profile.UserLicense.Name, UserRoleId, UserRole.Name';

export function userSearchQuery(term, { limit = 50, activeOnly = false } = {}) {
  const where = [];
  if (activeOnly) where.push('IsActive = true');
  if (term) {
    const v = escapeSoql(term).replace(/[%_]/g, '\\$&');
    where.push(`(Name LIKE '%${v}%' OR Username LIKE '%${v}%' OR Email LIKE '%${v}%' OR Profile.Name LIKE '%${v}%')`);
  }
  return `SELECT ${USER_FIELDS} FROM User${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY IsActive DESC, Name LIMIT ${limit}`;
}

// --- Role hierarchy --------------------------------------------------------------------------------

/** [roleId, parentId, grandParentId, …] — cycle safe. */
export function roleChain(roleId, rolesById) {
  const out = [];
  const seen = new Set();
  let cur = roleId;
  while (cur && !seen.has(id15(cur))) {
    seen.add(id15(cur));
    out.push(cur);
    cur = rolesById.get(id15(cur))?.ParentRoleId ?? null;
  }
  return out;
}

/** True when `upper` is a strict ancestor of `lower` in the role hierarchy. */
export function isRoleAbove(upper, lower, rolesById) {
  if (!upper || !lower || id15(upper) === id15(lower)) return false;
  return roleChain(lower, rolesById).slice(1).some((r) => id15(r) === id15(upper));
}

export const rolesMap = (roles) => new Map(roles.map((r) => [id15(r.Id), r]));
export const roleName = (id, rolesById) => rolesById.get(id15(id))?.Name ?? id;

// --- Group membership ------------------------------------------------------------------------------

const GROUP_TYPE_LABEL = {
  Regular: 'Public group', Queue: tk('Kuyruk'), Role: tk('Rol'), RoleAndSubordinates: tk('Rol ve astları'),
  RoleAndSubordinatesInternal: tk('Rol ve dahili astları'), Organization: tk('Tüm dahili kullanıcılar'), AllCustomerPortal: tk('Tüm portal kullanıcıları'),
  Manager: tk('Yönetici grubu'), ManagerAndSubordinatesInternal: tk('Yönetici ve astları'), Territory: 'Territory', TerritoryAndSubordinates: tk('Territory ve altı'),
  PRMOrganization: tk('Tüm partner kullanıcıları'),
};
export const groupTypeLabel = (type) => (GROUP_TYPE_LABEL[type] ? t(GROUP_TYPE_LABEL[type]) : type ?? '');
export const groupLabel = (g) => (g?.Type === 'Organization' ? t('Tüm dahili kullanıcılar') : g?.Name || g?.DeveloperName || g?.Id || '');

/**
 * Groups a user belongs to implicitly (not through GroupMember rows): their own role group,
 * the "role and subordinates" groups of their role and every ancestor role, and "all internal users".
 * @returns SOQL for those Group rows (null when nothing to ask).
 */
export function implicitGroupQuery(user, chain) {
  const parts = [];
  const external = isExternalUser(user);
  if (user.UserRoleId) parts.push(`(Type = 'Role' AND RelatedId = ${lit(user.UserRoleId)})`);
  if (chain.length) {
    const types = external ? "'RoleAndSubordinates'" : "'RoleAndSubordinates','RoleAndSubordinatesInternal'";
    parts.push(`(Type IN (${types}) AND RelatedId IN (${inList(chain.slice(0, 60))}))`);
  }
  if (!external && user.UserType === 'Standard') parts.push("Type = 'Organization'");
  if (!parts.length) return null;
  return `SELECT Id, Name, DeveloperName, Type, RelatedId FROM Group WHERE ${parts.join(' OR ')}`;
}

/** How the user got into an implicit group, for the explanation. */
export function implicitReason(group, user, rolesById) {
  if (group.Type === 'Organization') return t('Dahili kullanıcı');
  const r = roleName(group.RelatedId, rolesById);
  if (group.Type === 'Role') return t('Rolü: {role}', { role: r });
  if (id15(group.RelatedId) === id15(user.UserRoleId)) return t('Rolü: {role} (astlarıyla)', { role: r });
  return t('Rolü "{role}", "{parent}" rolünün altında', { role: roleName(user.UserRoleId, rolesById), parent: r });
}

export const GROUP_MEMBER_HEAD = 'SELECT GroupId, Group.Name, Group.DeveloperName, Group.Type, Group.RelatedId, UserOrGroupId FROM GroupMember WHERE';

/**
 * Transitive group membership. Starting from the user and the implicit groups, repeatedly asks
 * which groups contain any known member (GroupMember.UserOrGroupId IN …) until nothing new appears.
 * @param {{userId: string, implicit: object[], fetchParents: (memberIds: string[]) => Promise<object[]>, maxDepth?: number, maxGroups?: number}} p
 * @returns {Promise<{groups: Map<string, {Id, Name, Type, RelatedId, via: string|null, reason?: string, depth: number}>, truncated: boolean}>}
 *   `via` is the member (user or group id) that put the user into the group; null for implicit groups.
 */
export async function expandGroups({ userId, implicit = [], fetchParents, maxDepth = 8, maxGroups = 2000 }) {
  const groups = new Map();
  for (const g of implicit) groups.set(id15(g.Id), { ...g, via: null, depth: 0 });
  let frontier = [userId, ...implicit.map((g) => g.Id)];
  let depth = 0;
  let truncated = false;
  while (frontier.length && depth < maxDepth) {
    depth++;
    const rows = await fetchParents(frontier);
    const next = [];
    for (const row of rows) {
      const k = id15(row.GroupId);
      if (groups.has(k)) continue;
      if (groups.size >= maxGroups) { truncated = true; break; }
      groups.set(k, {
        Id: row.GroupId, Name: row.Group?.Name ?? null, DeveloperName: row.Group?.DeveloperName ?? null,
        Type: row.Group?.Type ?? null, RelatedId: row.Group?.RelatedId ?? null, via: row.UserOrGroupId, depth,
      });
      next.push(row.GroupId);
    }
    frontier = next;
  }
  if (frontier.length && depth >= maxDepth) truncated = true;
  return { groups, truncated };
}

/** Human chain "Grup A ← Grup B ← kullanıcı" for a group the user is in. */
export function groupPath(groupId, groups) {
  const out = [];
  const seen = new Set();
  let cur = groups.get(id15(groupId));
  while (cur && !seen.has(id15(cur.Id))) {
    seen.add(id15(cur.Id));
    out.push(groupLabel(cur) + (cur.Type && cur.Type !== 'Regular' ? ` (${groupTypeLabel(cur.Type)})` : ''));
    if (!cur.via) { if (cur.reason) out.push(cur.reason); break; }
    if (isUserId(cur.via)) break;
    cur = groups.get(id15(cur.via));
  }
  return out.join(' ← ');
}

// --- Share objects ---------------------------------------------------------------------------------

export function shareObjectName(sobject) {
  return /__c$/.test(sobject) ? sobject.replace(/__c$/, '__Share') : `${sobject}Share`;
}

/**
 * Parent id and access level fields of a share object, from its describe.
 * Standard: AccountShare.AccountId / AccountAccessLevel; custom: X__Share.ParentId / AccessLevel.
 */
export function shareFields(sobject, describe) {
  const names = new Set((describe?.fields ?? []).map((f) => f.name));
  const base = sobject.replace(/__c$/, '');
  const parentField = [`${sobject}Id`, `${base}Id`, 'ParentId'].find((n) => names.has(n)) ?? null;
  const accessField = [`${sobject}AccessLevel`, `${base}AccessLevel`, 'AccessLevel'].find((n) => names.has(n)) ?? null;
  if (!parentField || !accessField || !names.has('UserOrGroupId')) return null;
  return { parentField, accessField, hasRowCause: names.has('RowCause') };
}

export function shareQuery(shareObject, fields, recordId, limit = 500) {
  return `SELECT Id, UserOrGroupId, ${fields.accessField}${fields.hasRowCause ? ', RowCause' : ''} FROM ${shareObject}
    WHERE ${fields.parentField} = ${lit(recordId)} LIMIT ${limit}`;
}

const ROW_CAUSE = {
  Owner: tk('Kayıt sahibi'), Manual: tk('Manuel paylaşım'), Rule: tk('Paylaşım kuralı'), ImplicitChild: tk('Örtük (alt kayıt)'),
  ImplicitParent: tk('Örtük (üst kayıttan)'), ImplicitPerson: tk('Örtük (Person Account)'), Team: tk('Ekip'), Territory: 'Territory',
  TerritoryManual: tk('Territory (manuel)'), TerritoryRule: tk('Territory kuralı'), GuestRule: tk('Misafir kullanıcı kuralı'),
  CriteriaBasedRule: tk('Kriter tabanlı paylaşım kuralı'), ManualShare: tk('Manuel paylaşım'), LeadAssignmentRule: tk('Atama kuralı'),
};
export const rowCauseLabel = (c) => (ROW_CAUSE[c] ? t(ROW_CAUSE[c]) : (/__c$/.test(c ?? '') ? `Apex managed sharing (${c})` : c ?? t('Bilinmiyor')));

// --- Master-detail ------------------------------------------------------------------------------------

/** Master-detail fields of an object describe: [{field, sobject, label}] (in relationshipOrder). */
export function masterDetailFields(describe) {
  return (describe?.fields ?? [])
    .filter((f) => f.type === 'reference' && f.relationshipOrder != null && f.referenceTo?.length)
    .sort((a, b) => a.relationshipOrder - b.relationshipOrder)
    .map((f) => ({ field: f.name, sobject: f.referenceTo[0], label: f.label }));
}

/** Implicit parent for standard "controlled by parent" objects (Contact → Account, …). */
export const STANDARD_PARENTS = { Contact: 'AccountId', Order: 'AccountId', Contract: 'AccountId', Asset: 'AccountId' };

// --- Permission sets ---------------------------------------------------------------------------------

export const ASSIGNED_PS_QUERY = (userId) => `SELECT Id, Name, Label, IsOwnedByProfile, Profile.Name, Type, PermissionSetGroupId,
  PermissionsViewAllData, PermissionsModifyAllData FROM PermissionSet
  WHERE Id IN (SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = ${lit(userId)})`;

export const OBJECT_PERM_FIELDS = ['PermissionsRead', 'PermissionsCreate', 'PermissionsEdit', 'PermissionsDelete', 'PermissionsViewAllRecords', 'PermissionsModifyAllRecords'];
export const objectPermsQuery = (userId, sobject) => `SELECT ParentId, SobjectType, ${OBJECT_PERM_FIELDS.join(', ')} FROM ObjectPermissions
  WHERE SobjectType = ${lit(sobject)} AND ParentId IN (SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = ${lit(userId)})`;

export function permSetKind(ps) {
  if (ps?.IsOwnedByProfile) return 'profile';
  if (ps?.Type === 'Group' || ps?.PermissionSetGroupId) return 'group';
  return 'permset';
}
const KIND_LABEL = { profile: tk('Profil'), permset: 'Permission set', group: tk('Permission set grubu') };
export const permSetKindLabel = (ps) => t(KIND_LABEL[permSetKind(ps)]);

/** Profile name, group name (via the PermissionSetGroup map) or permission set label. */
export function permSetName(ps, groupNames = new Map()) {
  if (!ps) return '';
  if (ps.IsOwnedByProfile) return ps.Profile?.Name ?? ps.Label ?? ps.Name;
  if (permSetKind(ps) === 'group') return groupNames.get(id15(ps.PermissionSetGroupId)) ?? ps.Label ?? ps.Name;
  return ps.Label || ps.Name;
}
export const permSetSource = (ps, groupNames) => `${permSetKindLabel(ps)}: ${permSetName(ps, groupNames)}`;

// --- Explanation ---------------------------------------------------------------------------------------

/**
 * Builds the checklist explaining a user's access to one record.
 * Every input is already-fetched data; missing pieces (null) are reported as limitations.
 *
 * @param {object} d
 * @param {object} d.user               User row (USER_FIELDS)
 * @param {string} d.sobject            API name of the record's object
 * @param {object} d.record             {Id, name, OwnerId}
 * @param {object|null} d.owner         {kind:'user'|'group', Id, Name, UserRoleId?, Type?}
 * @param {object|null} d.access        UserRecordAccess row (ground truth)
 * @param {object[]} d.permSets         assigned PermissionSet rows
 * @param {Map} [d.groupNames]          PermissionSetGroupId(15) → label
 * @param {object[]} d.objectPerms      ObjectPermissions rows for the object
 * @param {object} d.owd                pickOwd() result
 * @param {Map} d.rolesById             rolesMap()
 * @param {Map|null} d.groups           expandGroups().groups (user's groups); null = not computed
 * @param {boolean} [d.groupsTruncated]
 * @param {object[]|null} d.shares      share rows {UserOrGroupId, level, RowCause}; null = no share object / failed
 * @param {string} [d.shareNote]        why shares are unavailable
 * @param {Map} [d.shareTargets]        id15 → {kind:'user'|'group', Name, UserRoleId?, Type?, RelatedId?}
 * @param {object|null} d.parent        {field, sobject, id, name, access} for controlled-by-parent / master-detail
 * @param {object[]} [d.teams]          [{label, level, role}] team memberships of the user on this record
 * @param {boolean} [d.customObject]
 */
export function explainRecordAccess(d) {
  const checks = [];
  const grants = []; // {rank, source}
  const user = d.user;
  const rolesById = d.rolesById ?? new Map();
  const groupNames = d.groupNames ?? new Map();
  const psById = new Map((d.permSets ?? []).map((p) => [id15(p.Id), p]));
  const src = (ps) => permSetSource(ps, groupNames);
  const external = isExternalUser(user);

  // 1. User
  checks.push({
    id: 'user', title: t('Kullanıcı'),
    status: user.IsActive ? 'info' : 'no',
    detail: [user.IsActive ? t('Aktif') : t('Pasif kullanıcı: oturum açamaz.'),
      user.Profile?.UserLicense?.Name ? t('Lisans: {name}', { name: user.Profile.UserLicense.Name }) : null,
      user.Profile?.Name ? t('Profil: {name}', { name: user.Profile.Name }) : null,
      user.UserRole?.Name ? t('Rol: {name}', { name: user.UserRole.Name }) : t('Rol yok'),
      external ? t('Harici (portal/community) kullanıcı: dış paylaşım varsayılanı geçerli') : null].filter(Boolean).join(' · '),
    sources: [],
  });

  // 2. Object permissions (CRUD), grouped per granting profile / permission set
  const crud = { read: [], edit: [], del: [], viewAll: [], modifyAll: [], create: [] };
  const crudBySource = new Map();
  const bypassBySource = new Map();
  const addTo = (map, key, what) => { if (!map.has(key)) map.set(key, []); map.get(key).push(what); };
  for (const op of d.objectPerms ?? []) {
    const ps = psById.get(id15(op.ParentId));
    const s = ps ? src(ps) : op.ParentId;
    if (op.PermissionsRead) { crud.read.push(s); addTo(crudBySource, s, t('Okuma')); }
    if (op.PermissionsCreate) { crud.create.push(s); addTo(crudBySource, s, t('Oluşturma')); }
    if (op.PermissionsEdit) { crud.edit.push(s); addTo(crudBySource, s, t('Düzenleme')); }
    if (op.PermissionsDelete) { crud.del.push(s); addTo(crudBySource, s, t('Silme')); }
    if (op.PermissionsViewAllRecords) { crud.viewAll.push(s); addTo(bypassBySource, s, 'View All Records'); }
    if (op.PermissionsModifyAllRecords) { crud.modifyAll.push(s); addTo(bypassBySource, s, 'Modify All Records'); }
  }
  const vad = [];
  const mad = [];
  for (const p of d.permSets ?? []) {
    if (p.PermissionsModifyAllData) { mad.push(src(p)); addTo(bypassBySource, src(p), 'Modify All Data'); }
    if (p.PermissionsViewAllData) { vad.push(src(p)); addTo(bypassBySource, src(p), 'View All Data'); }
  }
  const joinSources = (map) => [...map].map(([s, list]) => `${s} — ${list.join(', ')}`);
  // Modify All Data implies full object access even where no ObjectPermissions row exists.
  const can = {
    read: crud.read.length > 0 || mad.length > 0 || crud.modifyAll.length > 0 || crud.viewAll.length > 0,
    edit: crud.edit.length > 0 || mad.length > 0 || crud.modifyAll.length > 0,
    del: crud.del.length > 0 || mad.length > 0 || crud.modifyAll.length > 0,
  };
  const crudLetters = [can.read && t('Okuma'), crud.create.length && t('Oluşturma'), can.edit && t('Düzenleme'), can.del && t('Silme')].filter(Boolean);
  checks.push({
    id: 'crud', title: t('Nesne yetkisi ({object})', { object: d.sobject }),
    status: can.read ? 'ok' : 'no',
    detail: can.read ? t('Yetkiler: {list}', { list: crudLetters.join(', ') }) : t('Kullanıcının {object} nesnesinde okuma yetkisi yok; paylaşım ne olursa olsun kaydı göremez.', { object: d.sobject }),
    sources: joinSources(crudBySource),
  });

  // 3. View/Modify All ("View All Records" / "Modify All Records" on the object)
  if (mad.length) grants.push({ rank: 5, source: 'Modify All Data' });
  if (crud.modifyAll.length) grants.push({ rank: 5, source: 'Modify All Records' });
  if (vad.length) grants.push({ rank: 1, source: 'View All Data' });
  if (crud.viewAll.length) grants.push({ rank: 1, source: 'View All Records' });
  const bypass = bypassBySource.size > 0;
  checks.push({
    id: 'viewAll', title: 'View All / Modify All',
    status: bypass ? 'ok' : 'na',
    detail: bypass
      ? (mad.length || crud.modifyAll.length ? t('Paylaşımı atlar: tüm kayıtlarda tam erişim.') : t('Paylaşımı atlar: tüm kayıtları okuyabilir.'))
      : t('Yok (View All Data, Modify All Data, nesnede View All / Modify All Records verilmemiş).'),
    sources: joinSources(bypassBySource),
  });

  // 4. Organization-wide default
  const owd = external ? d.owd?.external ?? d.owd?.internal : d.owd?.internal;
  const controlled = Boolean(owd?.parent);
  if (owd) {
    const owdParams = { owd: owd.label, level: levelLabel(rankLevel(owd.rank)).toLocaleLowerCase(locale()) };
    if (owd.rank > 0) grants.push({ rank: owd.rank, source: `OWD: ${owd.label}` });
    checks.push({
      id: 'owd', title: external ? t('Kuruluş geneli varsayılan (harici)') : t('Kuruluş geneli varsayılan (dahili)'),
      status: owd.rank > 0 ? 'ok' : controlled ? 'info' : 'no',
      detail: owd.rank > 0
        ? (external ? t('{owd}: tüm harici kullanıcılar {level} erişimine sahip.', owdParams) : t('{owd}: tüm dahili kullanıcılar {level} erişimine sahip.', owdParams))
        : controlled ? t('{owd}: erişim üst kayda göre belirlenir.', { owd: owd.label }) : t('{owd}: erişim sahiplik, hiyerarşi veya paylaşımla verilmeli.', { owd: owd.label }),
      sources: d.owd?.source ? [t('Kaynak: {source}', { source: d.owd.source })] : [],
    });
  } else {
    checks.push({ id: 'owd', title: t('Kuruluş geneli varsayılan'), status: 'warn', detail: t('Paylaşım modeli okunamadı.'), sources: [] });
  }

  // 5. Ownership (user or queue / group)
  const owner = d.owner;
  const inGroup = (gid) => d.groups?.has(id15(gid));
  if (!d.record?.OwnerId) {
    checks.push({ id: 'owner', title: t('Kayıt sahipliği'), status: 'na', detail: controlled ? t('Bu nesnenin sahip alanı yok (üst kayda bağlı).') : t('Bu nesnenin sahip alanı yok.'), sources: [] });
  } else if (id15(d.record.OwnerId) === id15(user.Id)) {
    grants.push({ rank: 5, source: t('Kayıt sahibi') });
    checks.push({ id: 'owner', title: t('Kayıt sahipliği'), status: 'ok', detail: t('Kullanıcı kaydın sahibi: tam erişim.'), sources: [] });
  } else if (owner?.kind === 'group' && inGroup(owner.Id)) {
    grants.push({ rank: 5, source: t('Kuyruk/grup üyeliği: {name}', { name: owner.Name }) });
    checks.push({ id: 'owner', title: t('Kayıt sahipliği'), status: 'ok', detail: (owner.Type === 'Queue' ? t('Kayıt "{name}" kuyruğuna ait ve kullanıcı bu grubun üyesi.', { name: owner.Name }) : t('Kayıt "{name}" grubuna ait ve kullanıcı bu grubun üyesi.', { name: owner.Name })), sources: [groupPath(owner.Id, d.groups)] });
  } else {
    const who = owner ? (owner.kind === 'group' ? (owner.Type === 'Queue' ? t('{name} (kuyruk)', { name: owner.Name }) : t('{name} (grup)', { name: owner.Name })) : owner.Name) : d.record.OwnerId;
    checks.push({ id: 'owner', title: t('Kayıt sahipliği'), status: 'no', detail: (owner?.kind === 'group' ? t('Sahibi başka: {who}. Kullanıcı bu grubun üyesi değil.', { who }) : t('Sahibi başka: {who}.', { who })), sources: [] });
  }

  // 6. Role hierarchy
  const userRole = user.UserRoleId;
  const ownerRole = owner?.kind === 'user' ? owner.UserRoleId : null;
  const hierSources = [];
  let hierRank = 0;
  if (userRole && ownerRole && isRoleAbove(userRole, ownerRole, rolesById)) {
    hierRank = 5;
    hierSources.push(t('Sahibin rolü "{owner}", kullanıcının rolü "{user}" altında: {chain}', { owner: roleName(ownerRole, rolesById), user: roleName(userRole, rolesById), chain: roleChain(ownerRole, rolesById).map((r) => roleName(r, rolesById)).join(' → ') }));
  }
  // Managers also inherit what was shared with users / role groups below them.
  for (const s of d.shares ?? []) {
    const tg = d.shareTargets?.get(id15(s.UserOrGroupId));
    if (!tg || !userRole) continue;
    const below = tg.kind === 'user' ? tg.UserRoleId && isRoleAbove(userRole, tg.UserRoleId, rolesById)
      : /^(Role|RoleAndSubordinates|RoleAndSubordinatesInternal)$/.test(tg.Type ?? '') && tg.RelatedId && isRoleAbove(userRole, tg.RelatedId, rolesById);
    if (below && s.RowCause !== 'Owner' && levelRank(s.level) > 0) {
      hierRank = Math.max(hierRank, levelRank(s.level));
      hierSources.push(t('Astına yapılan paylaşım devralınır: {name} ({cause}, {level})', { name: tg.Name ?? s.UserOrGroupId, cause: rowCauseLabel(s.RowCause), level: s.level }));
    }
  }
  if (hierRank) {
    grants.push({ rank: hierRank, source: t('Rol hiyerarşisi') });
    checks.push({
      id: 'hierarchy', title: t('Rol hiyerarşisi'), status: 'ok',
      detail: d.customObject ? t('Hiyerarşide üstte olduğu için erişir. Özel nesnelerde "Grant Access Using Hierarchies" ayarı API\'den okunamıyor; açık varsayıldı.') : t('Hiyerarşide üstte olduğu için erişir.'),
      sources: hierSources,
    });
  } else {
    checks.push({
      id: 'hierarchy', title: t('Rol hiyerarşisi'), status: controlled ? 'na' : 'no',
      detail: !userRole ? t('Kullanıcının rolü yok; hiyerarşiden erişim alamaz.')
        : owner?.kind === 'user' && !ownerRole ? t('Kayıt sahibinin rolü yok.')
          : owner?.kind === 'group' ? t('Sahip bir kuyruk/grup; hiyerarşi sahip üzerinden işlemez.')
            : !d.record?.OwnerId ? t('Sahip yok.') : t('Sahibin rolü kullanıcının rolünün altında değil.'),
      sources: [],
    });
  }

  // 7. Share rows
  if (d.shares) {
    const mine = [];
    const others = [];
    for (const s of d.shares) {
      const direct = id15(s.UserOrGroupId) === id15(user.Id);
      const viaGroup = !direct && inGroup(s.UserOrGroupId);
      const tg = d.shareTargets?.get(id15(s.UserOrGroupId));
      const name = direct ? t('kullanıcının kendisi') : tg?.Name ?? d.groups?.get(id15(s.UserOrGroupId))?.Name ?? s.UserOrGroupId;
      const line = `${rowCauseLabel(s.RowCause)} · ${s.level} · ${direct ? name : viaGroup ? groupPath(s.UserOrGroupId, d.groups) : name}`;
      if (direct || viaGroup) {
        mine.push(line);
        if (s.RowCause !== 'Owner' || !direct) grants.push({ rank: levelRank(s.level), source: t('Paylaşım: {cause}', { cause: rowCauseLabel(s.RowCause) }) });
      } else others.push(line);
    }
    checks.push({
      id: 'shares', title: t('Paylaşım kayıtları'),
      status: mine.length ? 'ok' : 'no',
      detail: mine.length ? t('{n} paylaşım kullanıcıya veya üyesi olduğu gruba verilmiş.', { n: mine.length })
        : d.shares.length ? t('{n} paylaşım satırından hiçbiri bu kullanıcıyı veya gruplarını kapsamıyor.', { n: d.shares.length }) : t('Bu kayıtta paylaşım satırı yok (OWD herkese açıkken Salesforce sahip satırı da tutmaz).'),
      sources: mine,
      others,
    });
  } else {
    checks.push({ id: 'shares', title: t('Paylaşım kayıtları'), status: 'na', detail: d.shareNote ?? t('Bu nesnenin paylaşım tablosu yok.'), sources: [] });
  }

  // 8. Teams
  if (d.teams?.length) {
    for (const tm of d.teams) grants.push({ rank: levelRank(tm.level), source: t(tm.label) });
    checks.push({ id: 'teams', title: t('Ekip üyeliği'), status: 'ok', detail: t('Kullanıcı kaydın ekibinde.'), sources: d.teams.map((tm) => `${t(tm.label)}${tm.role ? ` (${tm.role})` : ''} · ${tm.level}`) });
  }

  // 9. Parent
  if (d.parent) {
    const pa = d.parent.access;
    const pRank = pa ? levelRank(pa.MaxAccessLevel) : 0;
    if (controlled && pRank > 0) grants.push({ rank: pRank, source: t('Üst kayıt: {object}', { object: d.parent.sobject }) });
    const pParams = { object: d.parent.sobject, name: d.parent.name ?? d.parent.id, field: d.parent.field, level: pa ? levelLabel(pa.MaxAccessLevel) : t('bilinmiyor') };
    checks.push({
      id: 'parent', title: controlled ? t('Üst kayıt (Controlled by Parent)') : t('Üst kayıt (master-detail)'),
      status: controlled ? (pRank > 0 ? 'ok' : 'no') : 'info',
      detail: controlled
        ? t('{object} "{name}" ({field}) — kullanıcının üst kayıttaki erişimi: {level}. Bu kaydın erişimi üst kayıttan gelir.', pParams)
        : t('{object} "{name}" ({field}) — kullanıcının üst kayıttaki erişimi: {level}.', pParams),
      sources: [],
      action: { sobject: d.parent.sobject, id: d.parent.id },
    });
  } else if (controlled) {
    checks.push({ id: 'parent', title: t('Üst kayıt'), status: 'warn', detail: t('Paylaşım üst kayda bağlı ama üst kayıt bulunamadı.'), sources: [] });
  }

  // Result
  const grantRank = grants.reduce((m, g) => Math.max(m, g.rank), 0);
  // Records without an owner (master-detail children) cannot be transferred: Delete is the ceiling.
  const cap = !can.read ? 0 : !can.edit ? 1 : !can.del ? 2 : d.record?.OwnerId ? 5 : 3;
  const computedRank = Math.min(grantRank, cap);
  const computed = { rank: computedRank, level: rankLevel(computedRank), read: computedRank >= 1, edit: computedRank >= 2, grants };
  const verdict = compareWithActual(computed, d.access, { cap });
  return { checks, computed, actual: d.access ?? null, verdict, crud: can };
}

const UNEXPLAINED_HINT = tk('Olası nedenler: territory yönetimi, örtük paylaşım (ör. alt kayıtların sahibi olmak Account\'u okuma verir), Apex managed sharing\'in grup üzerinden gelmesi, "Grant access using hierarchies" açık public group\'lar, yönetici grupları, portal paylaşım setleri.');
const UNEXPECTED_HINT = tk('Olası nedenler: restriction rules, lisans kısıtı, muting permission set, özel nesnede "Grant Access Using Hierarchies" kapalı, pasif kullanıcı.');

/** Compares the computed explanation with UserRecordAccess. */
export function compareWithActual(computed, access, { cap = 5 } = {}) {
  if (!access) return { agree: null, tone: 'warn', message: t('UserRecordAccess okunamadı; yalnızca hesaplanan açıklama gösteriliyor.') };
  const read = Boolean(access.HasReadAccess);
  const edit = Boolean(access.HasEditAccess);
  if (read && !computed.read) {
    return { agree: false, tone: 'warn', kind: 'unexplained', message: edit
      ? t('Açıklanamayan erişim: Salesforce kullanıcının kaydı düzenleyebildiğini söylüyor ama burada bulunan kaynaklar bunu açıklamıyor. {hint}', { hint: t(UNEXPLAINED_HINT) })
      : t('Açıklanamayan erişim: Salesforce kullanıcının kaydı okuyabildiğini söylüyor ama burada bulunan kaynaklar bunu açıklamıyor. {hint}', { hint: t(UNEXPLAINED_HINT) }) };
  }
  if (!read && computed.read) {
    return { agree: false, tone: 'warn', kind: 'unexpected', message: t('Beklenmeyen kısıt: hesaplanan kaynaklar {level} erişimi veriyor ama Salesforce erişim yok diyor. {hint}', { level: levelLabel(computed.level).toLocaleLowerCase(locale()), hint: t(UNEXPECTED_HINT) }) };
  }
  if (edit && !computed.edit) {
    const base = t('Açıklanamayan düzenleme erişimi: kullanıcı kaydı düzenleyebiliyor ama burada yalnızca okuma bulundu.');
    return { agree: false, tone: 'warn', kind: 'unexplained', message: cap < 2 ? base : `${base} ${t(UNEXPLAINED_HINT)}` };
  }
  if (!edit && computed.edit) {
    return { agree: false, tone: 'warn', kind: 'unexpected', message: t('Beklenmeyen kısıt: hesaplanan erişim düzenlemeye izin veriyor ama Salesforce yalnızca okumaya izin veriyor. {hint}', { hint: t(UNEXPECTED_HINT) }) };
  }
  return {
    agree: true, tone: read ? 'ok' : 'neutral', kind: 'agree',
    message: read ? t('Açıklama Salesforce ile uyumlu: {level}.', { level: levelLabel(access.MaxAccessLevel) }) : t('Açıklama Salesforce ile uyumlu: kullanıcı kayda erişemiyor.'),
  };
}

// --- Field access --------------------------------------------------------------------------------------

export const fieldPermsQuery = (sobject, field) => `SELECT Id, Field, PermissionsRead, PermissionsEdit, ParentId,
  Parent.Name, Parent.Label, Parent.IsOwnedByProfile, Parent.Profile.Name, Parent.Type, Parent.PermissionSetGroupId
  FROM FieldPermissions WHERE SobjectType = ${lit(sobject)} AND Field = ${lit(`${sobject}.${field}`)}`;

export const userFieldPermsQuery = (userId, sobject) => `SELECT Field, PermissionsRead, PermissionsEdit, ParentId FROM FieldPermissions
  WHERE SobjectType = ${lit(sobject)} AND ParentId IN (SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = ${lit(userId)})`;

export const entityParticleQuery = (sobject) => `SELECT QualifiedApiName, Label, DataType, IsPermissionable, IsCompound FROM EntityParticle
  WHERE EntityDefinition.QualifiedApiName = ${lit(sobject)}`;

export const ACCESS_LABEL = { edit: tk('Düzenleme'), read: tk('Okuma'), none: tk('Yok'), notPermissionable: tk('FLS dışı') };
/** Translated field access label. */
export const accessLabel = (a) => (ACCESS_LABEL[a] ? t(ACCESS_LABEL[a]) : a);
const accessOf = (r) => (r?.PermissionsEdit ? 'edit' : r?.PermissionsRead ? 'read' : 'none');

/**
 * Every profile / permission set (and group) with its access to one field.
 * Permission sets without a FieldPermissions row get "none".
 * @returns {{rows: object[], counts: {edit, read, none}}}
 */
export function fieldMatrix(permSets, fieldPerms, groupNames = new Map()) {
  const byParent = new Map(fieldPerms.map((r) => [id15(r.ParentId), r]));
  const rows = permSets.map((ps) => {
    const r = byParent.get(id15(ps.Id));
    return {
      id: ps.Id, kind: permSetKind(ps), kindLabel: permSetKindLabel(ps), name: permSetName(ps, groupNames),
      apiName: ps.IsOwnedByProfile ? '' : ps.NamespacePrefix ? `${ps.NamespacePrefix}__${ps.Name}` : ps.Name,
      access: accessOf(r),
    };
  });
  // Rows whose parent is not in the list (e.g. filtered out) still show up.
  const known = new Set(permSets.map((p) => id15(p.Id)));
  for (const r of fieldPerms) {
    if (known.has(id15(r.ParentId))) continue;
    const ps = { Id: r.ParentId, ...r.Parent };
    rows.push({ id: r.ParentId, kind: permSetKind(ps), kindLabel: permSetKindLabel(ps), name: permSetName(ps, groupNames), apiName: ps.IsOwnedByProfile ? '' : ps.Name ?? '', access: accessOf(r) });
  }
  const counts = { edit: 0, read: 0, none: 0 };
  rows.forEach((r) => counts[r.access]++);
  const kindOrder = { profile: 0, permset: 1, group: 2 };
  rows.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.name.localeCompare(b.name, locale()));
  return { rows, counts };
}

/**
 * Effective field access of one user: best of all assigned profile / permission sets, with sources.
 * @param {object[]} fields   EntityParticle rows (QualifiedApiName, Label, IsPermissionable, IsCompound)
 */
export function userFieldAccess(sobject, fields, permSets, fieldPerms, groupNames = new Map()) {
  const psById = new Map(permSets.map((p) => [id15(p.Id), p]));
  const byField = new Map();
  for (const r of fieldPerms) {
    const name = String(r.Field).slice(String(r.Field).indexOf('.') + 1);
    if (!byField.has(name)) byField.set(name, []);
    byField.get(name).push(r);
  }
  const mad = permSets.some((p) => p.PermissionsModifyAllData);
  return fields.filter((f) => !f.IsCompound).map((f) => {
    const rows = byField.get(f.QualifiedApiName) ?? [];
    const edit = rows.filter((r) => r.PermissionsEdit);
    const read = rows.filter((r) => r.PermissionsRead);
    const access = !f.IsPermissionable ? 'notPermissionable' : edit.length ? 'edit' : read.length ? 'read' : 'none';
    const sourcesOf = (list) => list.map((r) => { const ps = psById.get(id15(r.ParentId)); return ps ? permSetSource(ps, groupNames) : r.ParentId; });
    return {
      field: f.QualifiedApiName, label: f.Label, type: f.DataType, access,
      sources: access === 'edit' ? sourcesOf(edit) : access === 'read' ? sourcesOf(read) : [],
      readOnlySources: access === 'edit' ? sourcesOf(read.filter((r) => !r.PermissionsEdit)) : [],
      note: access === 'notPermissionable' ? t('FLS uygulanmaz (sistem / zorunlu alan)') : access === 'none' && mad ? t('Modify All Data alan yetkisi vermez') : '',
      sobject,
    };
  });
}

// --- CSV -------------------------------------------------------------------------------------------------

export function toCsv(head, rows) {
  const esc = (s) => { const v = String(s ?? ''); return /[",\n\r;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  return [head, ...rows].map((l) => l.map(esc).join(',')).join('\r\n');
}

// --- Loader (read-only, GET queries only) ------------------------------------------------------------------

const safe = (p, fallback) => p.catch(() => fallback);

/**
 * Fetches everything explainRecordAccess needs. Bounded: share rows ≤ 500, groups ≤ 2000
 * (depth 8), roles ≤ 5000, ≤ 6 parallel queries.
 * @param {{query: Function, describe: Function, describeGlobal: Function}} client
 * @param {(msg: string) => void} [onStep]
 */
export async function loadRecordAccess(client, { userId, recordId }, onStep = () => {}) {
  const q = (soql) => client.query(soql);
  onStep(t('Kullanıcı ve kayıt bulunuyor…'));
  const [[user], globals] = await Promise.all([
    q(`SELECT ${USER_FIELDS} FROM User WHERE Id = ${lit(userId)}`),
    client.describeGlobal(),
  ]);
  if (!user) throw new Error(t('Kullanıcı bulunamadı.'));
  const objInfo = globals.find((o) => o.keyPrefix === recordId.slice(0, 3));
  if (!objInfo) throw new Error(t('"{prefix}" önekli nesne bulunamadı.', { prefix: recordId.slice(0, 3) }));
  const sobject = objInfo.name;
  const describe = await client.describe(sobject);
  const fieldNames = new Set(describe.fields.map((f) => f.name));
  const nameField = describe.fields.find((f) => f.nameField)?.name ?? null;
  const md = masterDetailFields(describe);
  const stdParent = STANDARD_PARENTS[sobject] && fieldNames.has(STANDARD_PARENTS[sobject]) ? STANDARD_PARENTS[sobject] : null;
  const recFields = ['Id', nameField, fieldNames.has('OwnerId') ? 'OwnerId' : null, ...md.map((m) => m.field), stdParent].filter(Boolean);

  onStep(t('Erişim ve yetkiler alınıyor…'));
  const [[record], [access], permSets, objectPerms, [entityDef], [orgDefaults]] = await Promise.all([
    q(`SELECT ${[...new Set(recFields)].join(', ')} FROM ${sobject} WHERE Id = ${lit(recordId)}`),
    safe(q(`SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess, HasTransferAccess, HasAllAccess, MaxAccessLevel FROM UserRecordAccess WHERE UserId = ${lit(userId)} AND RecordId = ${lit(recordId)}`), []),
    q(ASSIGNED_PS_QUERY(userId)),
    safe(q(objectPermsQuery(userId, sobject)), []),
    safe(q(`SELECT QualifiedApiName, InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName = ${lit(sobject)}`), []),
    safe(q(ORG_DEFAULTS_QUERY), []),
  ]);
  if (!record) throw new Error(t('Kayıt bulunamadı (silinmiş olabilir).'));
  const groupIds = [...new Set(permSets.map((p) => p.PermissionSetGroupId).filter(Boolean))];
  const groupNames = new Map();
  for (const soql of inQueries('SELECT Id, MasterLabel, DeveloperName FROM PermissionSetGroup WHERE', 'Id', groupIds)) {
    for (const g of await safe(q(soql), [])) groupNames.set(id15(g.Id), g.MasterLabel || g.DeveloperName);
  }
  const owd = pickOwd(sobject, entityDef, orgDefaults);

  onStep(t('Rol hiyerarşisi ve gruplar çözülüyor…'));
  const ownerId = record.OwnerId ?? null;
  const [roles, ownerRow] = await Promise.all([
    safe(q('SELECT Id, Name, ParentRoleId FROM UserRole LIMIT 5000'), []),
    !ownerId ? null
      : isUserId(ownerId) ? q(`SELECT Id, Name, UserRoleId, IsActive FROM User WHERE Id = ${lit(ownerId)}`).then((r) => (r[0] ? { kind: 'user', ...r[0] } : null))
        : q(`SELECT Id, Name, DeveloperName, Type FROM Group WHERE Id = ${lit(ownerId)}`).then((r) => (r[0] ? { kind: 'group', ...r[0] } : null)),
  ]);
  const rolesById = rolesMap(roles);
  const chain = user.UserRoleId ? roleChain(user.UserRoleId, rolesById) : [];
  const implicitSoql = implicitGroupQuery(user, chain);
  const implicit = implicitSoql ? (await safe(q(implicitSoql), [])).map((g) => ({ ...g, Name: g.Name || (g.RelatedId ? roleName(g.RelatedId, rolesById) : null), reason: implicitReason(g, user, rolesById) })) : [];
  const { groups, truncated } = await expandGroups({
    userId,
    implicit,
    fetchParents: async (ids) => (await mapLimit(inQueries(GROUP_MEMBER_HEAD, 'UserOrGroupId', ids), 6, (s) => q(s))).flat(),
  });

  onStep(t('Paylaşım kayıtları alınıyor…'));
  let shares = null;
  let shareNote = null;
  const shareTargets = new Map();
  const shareObject = shareObjectName(sobject);
  if (globals.some((o) => o.name === shareObject)) {
    try {
      const fields = shareFields(sobject, await client.describe(shareObject));
      if (!fields) shareNote = t('{object} alanları tanınmadı.', { object: shareObject });
      else {
        const rows = await q(shareQuery(shareObject, fields, recordId));
        shares = rows.map((r) => ({ UserOrGroupId: r.UserOrGroupId, level: r[fields.accessField], RowCause: r.RowCause ?? null }));
        if (rows.length >= 500) shareNote = t('İlk 500 paylaşım satırı incelendi.');
        const uIds = shares.map((s) => s.UserOrGroupId).filter(isUserId);
        const gIds = shares.map((s) => s.UserOrGroupId).filter(isGroupId);
        const [us, gs] = await Promise.all([
          Promise.all(inQueries('SELECT Id, Name, UserRoleId FROM User WHERE', 'Id', uIds).map((s) => safe(q(s), []))),
          Promise.all(inQueries('SELECT Id, Name, DeveloperName, Type, RelatedId FROM Group WHERE', 'Id', gIds).map((s) => safe(q(s), []))),
        ]);
        us.flat().forEach((u) => shareTargets.set(id15(u.Id), { kind: 'user', ...u }));
        gs.flat().forEach((g) => shareTargets.set(id15(g.Id), { kind: 'group', ...g, Name: g.Name || (g.RelatedId ? roleName(g.RelatedId, rolesById) : groupLabel(g)) }));
      }
    } catch (err) {
      shareNote = t('{object} okunamadı: {error}', { object: shareObject, error: err.message });
    }
  } else {
    shareNote = owd.internal?.parent ? t('Paylaşım üst kayıttan geldiği için bu nesnenin kendi paylaşım tablosu yok.') : t('{object} bulunamadı (nesne paylaşımı desteklemiyor ya da OWD herkese açık).', { object: shareObject });
  }

  onStep(t('Üst kayıt ve ekipler kontrol ediliyor…'));
  let parent = null;
  const parentField = md[0]?.field ?? stdParent;
  const parentId = parentField ? record[parentField] : null;
  if (parentId) {
    const parentSobject = md[0]?.sobject ?? (globals.find((o) => o.keyPrefix === parentId.slice(0, 3))?.name ?? 'Account');
    const [[pAccess], pName] = await Promise.all([
      safe(q(`SELECT RecordId, HasReadAccess, HasEditAccess, MaxAccessLevel FROM UserRecordAccess WHERE UserId = ${lit(userId)} AND RecordId = ${lit(parentId)}`), []),
      safe(client.describe(parentSobject).then((pd) => {
        const nf = pd.fields.find((f) => f.nameField)?.name;
        return nf ? q(`SELECT ${nf} FROM ${parentSobject} WHERE Id = ${lit(parentId)}`).then((r) => r[0]?.[nf] ?? null) : null;
      }), null),
    ]);
    parent = { field: parentField, sobject: parentSobject, id: parentId, name: pName, access: pAccess ?? null };
  }
  const teams = await loadTeams(q, sobject, recordId, userId);

  return {
    user, sobject, objectLabel: objInfo.label, customObject: /__c$/.test(sobject),
    record: { Id: record.Id, name: nameField ? record[nameField] : null, OwnerId: ownerId },
    owner: ownerRow, access: access ?? null, permSets, groupNames, objectPerms, owd, rolesById,
    groups, groupsTruncated: truncated, shares, shareNote, shareTargets, parent, teams,
  };
}

const TEAMS = {
  Account: { soql: (r, u) => `SELECT AccountAccessLevel, TeamMemberRole FROM AccountTeamMember WHERE AccountId = ${lit(r)} AND UserId = ${lit(u)}`, map: (t) => ({ label: tk('Account ekibi'), level: t.AccountAccessLevel, role: t.TeamMemberRole }) },
  Opportunity: { soql: (r, u) => `SELECT OpportunityAccessLevel, TeamMemberRole FROM OpportunityTeamMember WHERE OpportunityId = ${lit(r)} AND UserId = ${lit(u)}`, map: (t) => ({ label: tk('Opportunity ekibi'), level: t.OpportunityAccessLevel, role: t.TeamMemberRole }) },
  Case: { soql: (r, u) => `SELECT TeamRole.Name, TeamRole.AccessLevel FROM CaseTeamMember WHERE ParentId = ${lit(r)} AND MemberId = ${lit(u)}`, map: (t) => ({ label: tk('Case ekibi'), level: t.TeamRole?.AccessLevel ?? 'Read', role: t.TeamRole?.Name }) },
};

async function loadTeams(q, sobject, recordId, userId) {
  const def = TEAMS[sobject];
  if (!def) return [];
  // Teams may be disabled in the org (INVALID_TYPE); that simply means no team access.
  return (await safe(q(def.soql(recordId, userId)), [])).map(def.map);
}
