// Paylaşım Kuralları: pure helpers (no chrome.*, no DOM) for OWD, rule-based shares,
// role hierarchy and groups/queues. Every query here is a read-only SOQL GET.
//
// Sharing rule *definitions* (criteria, "shared from") are only in the Metadata API
// (SharingRules → SharingCriteriaRule / SharingOwnerRule, SOAP readMetadata = POST). REST and
// Tooling expose no such object, so the module shows what the GET-only API can prove:
// rows on <Object>Share with RowCause Rule/CriteriaBasedRule/GuestRule, grouped by
// recipient and access level.
import { escapeSoql } from './sfApi.js';
import { pickOwd, shareObjectName, id15, groupTypeLabel, groupLabel } from './access.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';

const lit = (v) => `'${escapeSoql(v)}'`;

// --- OWD ------------------------------------------------------------------------------------------

export const OWD_QUERY = `SELECT QualifiedApiName, Label, NamespacePrefix, InternalSharingModel, ExternalSharingModel
  FROM EntityDefinition WHERE IsCustomizable = true ORDER BY QualifiedApiName`;

const SHORT = {
  Private: tk('@owd:Özel'), Read: tk('Salt okunur'), ReadWrite: tk('Okuma/Yazma'), ReadWriteTransfer: tk('Okuma/Yazma/Devretme'),
  FullAccess: tk('Tam erişim'), ControlledByParent: tk('Üst kayıt belirler'), ControlledByCampaign: tk('Kampanya belirler'),
  ControlledByLeadOrContact: tk('Lead/Contact belirler'),
};
// "Özel" alone is "Custom" elsewhere; the @owd context gives the OWD meaning ("Private") its own key.
export const owdShort = (o) => (o ? (SHORT[o.key] ? t(SHORT[o.key]) : o.label ?? o.key) : '');
/** OWD filter options with translated labels. */
export const owdFilters = () => OWD_FILTERS.map((f) => ({ ...f, label: t(f.label) }));

/** Filter bucket of a normalised OWD: Private / Read / ReadWrite / ControlledByParent / Other. */
export function owdBucket(o) {
  if (!o) return 'Other';
  if (o.parent) return 'ControlledByParent';
  if (o.key === 'Private') return 'Private';
  if (o.key === 'Read') return 'Read';
  if (['ReadWrite', 'ReadWriteTransfer', 'FullAccess'].includes(o.key)) return 'ReadWrite';
  return 'Other';
}
export const OWD_FILTERS = [
  { value: 'all', label: tk('Tümü') }, { value: 'Private', label: tk('@owd:Özel') }, { value: 'Read', label: tk('Salt okunur') },
  { value: 'ReadWrite', label: tk('Okuma/Yazma') }, { value: 'ControlledByParent', label: tk('Üst kayıt') },
];

/**
 * "Grant Access Using Hierarchies": always on for standard objects; for custom objects the
 * setting is not exposed by REST/Tooling (EntityDefinition/CustomObject have no such field).
 */
export function hierarchyInfo(name, internal) {
  if (internal?.parent) return { key: 'parent', label: t('Üst kayıttan') };
  if (!/__c$/.test(name)) return { key: 'always', label: t('Her zaman açık') };
  return { key: 'unknown', label: t('Bilinmiyor') };
}

/** Sharing rules can only exist where a share object exists and some default is below Read/Write. */
export function canHaveRules(row) {
  if (!row.hasShare) return false;
  const restricted = (o) => o && !o.parent && o.rank < 2;
  return restricted(row.internal) || restricted(row.external);
}

/**
 * One row per customizable object with a sharing model.
 * @param {object[]} entityDefs EntityDefinition rows (OWD_QUERY)
 * @param {object} orgDefaults Organization Default*Access row (authoritative for standard objects)
 * @param {Set<string>} sobjectNames describeGlobal names (to know which <X>Share objects exist)
 */
export function owdRows(entityDefs, orgDefaults, sobjectNames = new Set()) {
  return entityDefs
    .filter((d) => d.InternalSharingModel && d.InternalSharingModel !== 'None')
    .map((d) => {
      const name = d.QualifiedApiName;
      const { internal, external, source } = pickOwd(name, d, orgDefaults);
      const row = {
        name, label: d.Label || name, namespace: d.NamespacePrefix || '', custom: /__c$/.test(name),
        internal, external, source, hierarchy: hierarchyInfo(name, internal),
        shareObject: shareObjectName(name), hasShare: sobjectNames.has(shareObjectName(name)),
      };
      row.rulesPossible = canHaveRules(row);
      return row;
    })
    .sort((a, b) => a.label.localeCompare(b.label, locale()));
}

export function filterOwd(rows, { query = '', bucket = 'all' } = {}) {
  const q = fold(query);
  return rows.filter((r) => (bucket === 'all' || owdBucket(r.internal) === bucket || owdBucket(r.external) === bucket)
    && (!q || fold(r.name).includes(q) || fold(r.label).includes(q)));
}

export function owdCsv(rows, ruleCounts = new Map()) {
  const head = [t('Nesne'), t('API adı'), t('Dahili varsayılan'), t('Harici varsayılan'), t('Hiyerarşi ile erişim'), t('Kural paylaşımı hedefleri'), t('Kaynak')];
  return [head, ...rows.map((r) => [r.label, r.name, owdShort(r.internal), owdShort(r.external), r.hierarchy.label,
    ruleCounts.has(r.name) ? ruleCounts.get(r.name) : '', r.source])];
}

// --- Rule-based shares ------------------------------------------------------------------------------

export const RULE_CAUSES = ['Rule', 'CriteriaBasedRule', 'GuestRule'];
const CAUSE_LABEL = { Rule: tk('Paylaşım kuralı'), CriteriaBasedRule: tk('Kriter tabanlı kural'), GuestRule: tk('Misafir kullanıcı kuralı') };
export const causeLabel = (c) => (CAUSE_LABEL[c] ? t(CAUSE_LABEL[c]) : c ?? '');

const ACCESS_LABEL = { None: tk('Yok'), Read: tk('Okuma'), Edit: tk('Okuma/Yazma'), All: tk('Tam erişim'), ControlledByParent: tk('Üst kayıt') };
export const accessLabel = (v) => (v ? (ACCESS_LABEL[v] ? t(ACCESS_LABEL[v]) : v) : '');

/** AccountShare carries contact/opportunity/case access too; labels for each access column. */
const EXTRA_ACCESS = { ContactAccessLevel: 'Contact', OpportunityAccessLevel: 'Opportunity', CaseAccessLevel: 'Case' };

/** Access-level fields of a share object, main field first (from its describe). */
export function shareAccessFields(sobject, describe) {
  const names = (describe?.fields ?? []).map((f) => f.name);
  if (!names.includes('UserOrGroupId') || !names.includes('RowCause')) return null;
  const base = sobject.replace(/__c$/, '');
  const main = [`${sobject}AccessLevel`, `${base}AccessLevel`, 'AccessLevel'].find((n) => names.includes(n));
  if (!main) return null;
  return [main, ...Object.keys(EXTRA_ACCESS).filter((n) => n !== main && names.includes(n))];
}

/** Aggregate of rule-created share rows: one row per recipient × cause × access combination. */
export function ruleShareQuery(shareObject, accessFields) {
  const group = ['UserOrGroupId', 'RowCause', ...accessFields].join(', ');
  return `SELECT ${group}, COUNT(Id) n FROM ${shareObject} WHERE RowCause IN (${RULE_CAUSES.map(lit).join(',')}) GROUP BY ${group} LIMIT 2000`;
}

/** Normalises aggregate rows → [{targetId, cause, access, extra:[{label, value}], records}] sorted by records desc. */
export function normalizeRuleShares(rows, accessFields) {
  const [main, ...extras] = accessFields;
  return rows.map((r) => ({
    targetId: r.UserOrGroupId,
    cause: r.RowCause,
    access: r[main],
    extra: extras.map((f) => ({ label: EXTRA_ACCESS[f], value: r[f] })),
    records: Number(r.n ?? r.expr0 ?? 0),
  })).sort((a, b) => b.records - a.records);
}

/** Recipient description of a UserOrGroupId (group of any type, or a user). */
export function describeTarget(id, { groupsById = new Map(), rolesById = new Map(), usersById = new Map() } = {}) {
  const key = id15(id);
  if (/^005/.test(key)) {
    const u = usersById.get(key);
    return { kind: 'user', type: t('Kullanıcı'), name: u?.Name ?? id, id };
  }
  const g = groupsById.get(key);
  if (!g) return { kind: 'unknown', type: /^00G/.test(key) ? t('Grup') : t('Bilinmiyor'), name: id, id };
  const role = g.RelatedId ? rolesById.get(id15(g.RelatedId)) : null;
  const roleBased = /^Role|^Manager|^Territory/.test(g.Type ?? '');
  const name = roleBased && role ? role.Name : groupLabel(g);
  return { kind: g.Type, type: groupTypeLabel(g.Type), name, id: g.Id, groupId: g.Id, roleId: role?.Id ?? null };
}

/** groupId(15) → [{obj, cause, access, records}] from the scanned rule shares of every object. */
export function ruleSharesByTarget(sharesByObject) {
  const out = new Map();
  for (const [obj, list] of sharesByObject) {
    for (const s of list ?? []) {
      const key = id15(s.targetId);
      if (!out.has(key)) out.set(key, []);
      out.get(key).push({ obj, cause: s.cause, access: s.access, records: s.records });
    }
  }
  return out;
}

/** Distinct recipients per object (what the OWD table shows as "kural paylaşımı"). */
export const distinctTargets = (list) => new Set((list ?? []).map((s) => id15(s.targetId))).size;

export function ruleSharesCsv(rows) {
  const head = [t('Nesne'), t('Kaynak'), t('Paylaşılan'), t('Tür'), t('Erişim'), t('Ek erişim'), t('Kayıt sayısı')];
  return [head, ...rows.map((r) => [r.obj, causeLabel(r.cause), r.target.name, r.target.type, accessLabel(r.access),
    r.extra.map((e) => `${e.label}: ${accessLabel(e.value)}`).join('; '), r.records])];
}

// --- Roles ------------------------------------------------------------------------------------------

export const ROLES_QUERY = 'SELECT Id, Name, DeveloperName, ParentRoleId, PortalType FROM UserRole ORDER BY Name LIMIT 10000';
/** Fallback for orgs where UserRole has no PortalType (no portals/communities ever enabled). */
export const ROLES_QUERY_BASIC = 'SELECT Id, Name, DeveloperName, ParentRoleId FROM UserRole ORDER BY Name LIMIT 10000';
export const ROLE_USER_COUNT_QUERY = 'SELECT UserRoleId, COUNT(Id) n FROM User WHERE IsActive = true AND UserRoleId != null GROUP BY UserRoleId';
export const roleUsersQuery = (roleId) => `SELECT Id, Name, Username, IsActive, UserType, Profile.Name FROM User
  WHERE UserRoleId = ${lit(roleId)} ORDER BY IsActive DESC, Name LIMIT 500`;
export const isPortalRole = (r) => Boolean(r.PortalType && r.PortalType !== 'None');

export const countsMap = (rows, key) => new Map(rows.filter((r) => r[key]).map((r) => [id15(r[key]), Number(r.n ?? r.expr0 ?? 0)]));

/**
 * Role tree. Nodes: {role, children, users (direct, active), total (subtree), depth}.
 * Roles whose parent is missing (other partition, deleted) become roots.
 */
export function buildRoleTree(roles, userCounts = new Map()) {
  const nodes = new Map(roles.map((r) => [id15(r.Id), { role: r, children: [], users: userCounts.get(id15(r.Id)) ?? 0, total: 0, depth: 0 }]));
  const roots = [];
  for (const n of nodes.values()) {
    const parent = n.role.ParentRoleId ? nodes.get(id15(n.role.ParentRoleId)) : null;
    if (parent && parent !== n) parent.children.push(n); else roots.push(n);
  }
  const byName = (a, b) => a.role.Name.localeCompare(b.role.Name, locale());
  const seen = new Set();
  const walk = (n, depth) => {
    if (seen.has(n)) return 0; // guard against cycles in bad data
    seen.add(n);
    n.depth = depth;
    n.children.sort(byName);
    n.total = n.users + n.children.reduce((s, c) => s + walk(c, depth + 1), 0);
    return n.total;
  };
  roots.sort(byName).forEach((r) => walk(r, 0));
  return roots;
}

/** Keeps matching nodes, their ancestors and (when a node matches) its whole subtree. */
export function filterTree(roots, query) {
  const q = fold(query);
  if (!q) return roots;
  const match = (n) => fold(n.role.Name).includes(q) || fold(n.role.DeveloperName).includes(q);
  const visit = (n) => {
    if (match(n)) return { ...n, matched: true };
    const kids = n.children.map(visit).filter(Boolean);
    return kids.length ? { ...n, children: kids } : null;
  };
  return roots.map(visit).filter(Boolean);
}

/** Flattened tree for rendering, skipping children of collapsed nodes (Set of role id15). */
export function flattenTree(roots, collapsed = new Set(), { expandAll = false } = {}) {
  const out = [];
  const walk = (n) => {
    out.push(n);
    if (expandAll || !collapsed.has(id15(n.role.Id))) n.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}

// --- Groups and queues ------------------------------------------------------------------------------------

export const GROUPS_QUERY = `SELECT Id, Name, DeveloperName, Type, Email, DoesIncludeBosses, DoesSendEmailToMembers, CreatedDate
  FROM Group WHERE Type IN ('Regular', 'Queue') ORDER BY Name LIMIT 5000`;
export const GROUP_MEMBER_COUNT_QUERY = 'SELECT GroupId, COUNT(Id) n FROM GroupMember GROUP BY GroupId LIMIT 2000';
export const QUEUE_SOBJECT_QUERY = 'SELECT QueueId, SobjectType FROM QueueSobject LIMIT 5000';
export const groupMembersQuery = (groupId) => `SELECT Id, UserOrGroupId FROM GroupMember WHERE GroupId = ${lit(groupId)} LIMIT 2000`;
export const GROUP_LOOKUP_HEAD = 'SELECT Id, Name, DeveloperName, Type, RelatedId FROM Group WHERE';
export const USER_LOOKUP_HEAD = 'SELECT Id, Name, Username, IsActive, Profile.Name FROM User WHERE';

/** queueId(15) → [SobjectType] */
export function queueObjects(rows) {
  const out = new Map();
  for (const r of rows) {
    const k = id15(r.QueueId);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(r.SobjectType);
  }
  for (const list of out.values()) list.sort();
  return out;
}

const MEMBER_ORDER = { user: 0, Role: 1, RoleAndSubordinates: 2, RoleAndSubordinatesInternal: 3, Regular: 4 };
/** Group members → [{id, kind, type, name, sub, inactive}], users first then roles then groups. */
export function memberRows(members, lookups) {
  return members.map((m) => {
    const target = describeTarget(m.UserOrGroupId, lookups);
    const u = target.kind === 'user' ? lookups.usersById?.get(id15(m.UserOrGroupId)) : null;
    return { ...target, sub: u ? `${u.Username ?? ''}${u.Profile?.Name ? ` · ${u.Profile.Name}` : ''}` : '', inactive: u ? u.IsActive === false : false };
  }).sort((a, b) => (MEMBER_ORDER[a.kind] ?? 9) - (MEMBER_ORDER[b.kind] ?? 9) || String(a.name).localeCompare(String(b.name), locale()));
}

export function filterGroups(groups, { query = '', type = 'all' } = {}) {
  const q = fold(query);
  return groups.filter((g) => (type === 'all' || g.Type === type)
    && (!q || fold(g.Name).includes(q) || fold(g.DeveloperName).includes(q)));
}

// --- Setup links --------------------------------------------------------------------------------------------

export const SETUP = {
  sharing: '/lightning/setup/SecuritySharing/home',
  roles: '/lightning/setup/Roles/home',
  role: (id) => `/lightning/setup/Roles/page?address=${encodeURIComponent(`/${id}`)}`,
  groups: '/lightning/setup/PublicGroups/home',
  group: (id) => `/lightning/setup/PublicGroups/page?address=${encodeURIComponent(`/setup/own/groupdetail.jsp?id=${id}`)}`,
  queues: '/lightning/setup/Queues/home',
  queue: (id) => `/lightning/setup/Queues/page?address=${encodeURIComponent(`/p/own/Queue/d?id=${id}`)}`,
  user: (id) => `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1`)}`,
};
