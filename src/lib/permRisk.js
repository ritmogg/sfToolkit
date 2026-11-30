// Yetki Riski: who holds powerful system permissions and where each one comes from.
// Pure logic (SOQL builders, user × permission × source resolution, scoring, findings, CSV); no chrome.*.

import { id15, chunk, inQueries } from './access.js';
import { profileSetupUrl } from './users.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';

export { id15 };

const DAY = 24 * 3600000;

/** Severity levels; weight feeds the per-user risk score. */
export const RISK_LEVELS = {
  critical: { rank: 0, label: tk('Kritik'), tone: 'danger', weight: 10 },
  high: { rank: 1, label: tk('Yüksek'), tone: 'warn', weight: 5 },
  medium: { rank: 2, label: tk('Orta'), tone: 'info', weight: 2 },
  info: { rank: 3, label: tk('Bilgi'), tone: '', weight: 0 },
};

/**
 * Powerful system permissions (PermissionSet field, label, severity, why it matters).
 * Fields missing from the org's PermissionSet describe are skipped (availablePerms).
 */
export const RISKY_PERMS = [
  { field: 'PermissionsModifyAllData', label: 'Modify All Data', severity: 'critical', why: tk('Tüm kayıtları paylaşımdan bağımsız okur, düzenler ve siler; Setup\'ın çoğunu da açar.') },
  { field: 'PermissionsViewAllData', label: 'View All Data', severity: 'critical', why: tk('Paylaşım kurallarından bağımsız olarak org\'daki tüm verileri okur.') },
  { field: 'PermissionsModifyMetadata', label: 'Modify Metadata Through Metadata API Functions', severity: 'critical', why: tk('Metadata API ile org yapılandırmasını değiştirebilir (deploy).') },
  { field: 'PermissionsManageEncryptionKeys', label: 'Manage Encryption Keys', severity: 'critical', why: tk('Shield şifreleme anahtarlarını yönetir; yanlış kullanımda veri okunamaz hale gelir.') },
  { field: 'PermissionsViewEncryptedData', label: 'View Encrypted Data', severity: 'critical', why: tk('Şifreli (Classic encrypted) alanların açık değerlerini görür.') },
  { field: 'PermissionsManageProfilesPermissionsets', label: 'Manage Profiles and Permission Sets', severity: 'critical', why: tk('Profil ve permission set\'leri düzenleyerek kendine her yetkiyi verebilir.') },
  { field: 'PermissionsAuthorApex', label: 'Author Apex', severity: 'critical', why: tk('Apex yazıp çalıştırabilir; Apex sistem modunda çalışır ve paylaşımı aşabilir.') },
  { field: 'PermissionsCustomizeApplication', label: 'Customize Application', severity: 'high', why: tk('Nesne, alan, flow ve sayfa yapılandırmasını değiştirir.') },
  { field: 'PermissionsManageUsers', label: 'Manage Users', severity: 'high', why: tk('Kullanıcı oluşturur/düzenler, profil ve rol atar, şifre sıfırlar.') },
  { field: 'PermissionsManageInternalUsers', label: 'Manage Internal Users', severity: 'high', why: tk('İç kullanıcıları oluşturur ve düzenler.') },
  { field: 'PermissionsAssignPermissionSets', label: 'Assign Permission Sets', severity: 'high', why: tk('Permission set atayarak kendine ya da başkasına yetki verebilir.') },
  { field: 'PermissionsResetPasswords', label: 'Reset User Passwords and Unlock Users', severity: 'high', why: tk('Başka kullanıcıların şifresini sıfırlayabilir, kilidini açabilir.') },
  { field: 'PermissionsManageSharing', label: 'Manage Sharing', severity: 'high', why: tk('OWD ve paylaşım kurallarını değiştirir.') },
  { field: 'PermissionsBulkApiHardDelete', label: 'Bulk API Hard Delete', severity: 'high', why: tk('Kayıtları geri dönüşüm kutusuna uğramadan kalıcı olarak siler.') },
  { field: 'PermissionsManageDataIntegrations', label: 'Manage Data Integrations', severity: 'medium', why: tk('Veri entegrasyonlarını (bağlantılar, senkronizasyon) yönetir.') },
  { field: 'PermissionsExportReport', label: 'Export Reports', severity: 'medium', why: tk('Rapor verisini dışarı aktarabilir (veri sızıntısı yolu).') },
  { field: 'PermissionsViewSetup', label: 'View Setup and Configuration', severity: 'medium', why: tk('Setup\'taki tüm yapılandırmayı görür.') },
  { field: 'PermissionsLoginAsAnyUser', label: 'Login As Any User', severity: 'high', why: tk('Herhangi bir kullanıcı olarak oturum açabilir.') },
  { field: 'PermissionsApiEnabled', label: 'API Enabled', severity: 'info', why: tk('API ile erişebilir; diğer yetkilerin toplu kullanımını mümkün kılar.') },
];

export const MODIFY_ALL = 'PermissionsModifyAllData';
export const STALE_DAYS = 90;
export const BROAD_ASSIGNMENT = 5; // a Modify All Data permission set assigned to more users than this is flagged

/** Risky permissions that exist on this org's PermissionSet (describe field names). */
export function availablePerms(fieldNames, list = RISKY_PERMS) {
  const names = new Set(fieldNames ?? []);
  return list.filter((p) => names.has(p.field));
}

const PS_HEAD = 'Id, Name, Label, Type, IsOwnedByProfile, ProfileId, Profile.Name, PermissionSetGroupId, NamespacePrefix';

/**
 * Permission sets (profiles, permission sets, group aggregates, muting sets) granting any of the fields.
 * The field list is split so the GET URL stays short; mergeById joins the chunks.
 */
export function permSetQueries(perms, size = 12) {
  return chunk(perms.map((p) => p.field), size).map((fields) =>
    `SELECT ${PS_HEAD}, ${fields.join(', ')} FROM PermissionSet WHERE ${fields.map((f) => `${f} = true`).join(' OR ')}`);
}

/** Muting permission sets inside groups (PermissionSetGroupComponent → muting PermissionSet). */
export function mutingQueries(perms, size = 12) {
  return chunk(perms.map((p) => p.field), size).map((fields) =>
    `SELECT Id, PermissionSetGroupId, PermissionSetId, ${fields.map((f) => `PermissionSet.${f}`).join(', ')} FROM PermissionSetGroupComponent WHERE PermissionSet.Type = 'Muting'`);
}

export const GROUP_QUERY = 'SELECT Id, DeveloperName, MasterLabel, Status FROM PermissionSetGroup';

const USER_FIELDS = 'Id, Name, Username, IsActive, UserType, LastLoginDate, ProfileId, Profile.Name';
const ASSIGNEE_FIELDS = USER_FIELDS.split(', ').map((f) => `Assignee.${f}`).join(', ');

/** Users of the profiles that grant something risky. */
export const profileUserQueries = (profileIds) => inQueries(`SELECT ${USER_FIELDS} FROM User WHERE`, 'ProfileId', profileIds);

/** Assignments of the (non-profile) permission sets that grant something risky. */
export const assignmentQueries = (psIds) =>
  inQueries(`SELECT Id, AssigneeId, PermissionSetId, PermissionSetGroupId, ${ASSIGNEE_FIELDS} FROM PermissionSetAssignment WHERE`, 'PermissionSetId', psIds);

/** Joins rows of the same record coming from several field chunks. */
export function mergeById(chunks) {
  const out = new Map();
  for (const rows of chunks) for (const r of rows ?? []) out.set(r.Id, { ...out.get(r.Id), ...r });
  return [...out.values()];
}

// --- Sources -------------------------------------------------------------------------------------

export const SOURCE_KIND = {
  profile: tk('Profil'),
  permset: 'Permission set',
  session: tk('Oturum permission set'),
  group: tk('Grup'),
};
/** Translated source kind label. */
export const sourceKindLabel = (kind) => (SOURCE_KIND[kind] ? t(SOURCE_KIND[kind]) : kind ?? '');
/** Translated severity label. */
export const riskLevelLabel = (sev) => t(RISK_LEVELS[sev]?.label ?? sev);

/** Muted fields per group (id15) from PermissionSetGroupComponent rows. */
export function mutedByGroup(components, perms) {
  const out = new Map();
  for (const c of components ?? []) {
    const k = id15(c.PermissionSetGroupId);
    if (!out.has(k)) out.set(k, new Set());
    for (const p of perms) if (c.PermissionSet?.[p.field] === true) out.get(k).add(p.field);
  }
  return out;
}

/**
 * Turns PermissionSet rows into grant sources.
 * Group aggregates (Type 'Group') keep the group's name/Id; muted fields are removed (muting wins).
 * @returns {Map<string, object>} key (PermissionSet id15) → {key, kind, name, setupId, fields, muted, status, namespace}
 */
export function buildSources(permSets, perms, { groups = [], muting = new Map() } = {}) {
  const groupById = new Map(groups.map((g) => [id15(g.Id), g]));
  const out = new Map();
  for (const ps of permSets ?? []) {
    if (ps.Type === 'Muting') continue;
    const isGroup = ps.Type === 'Group' || (!!ps.PermissionSetGroupId && !ps.IsOwnedByProfile);
    const kind = ps.IsOwnedByProfile ? 'profile' : isGroup ? 'group' : ps.Type === 'Session' ? 'session' : 'permset';
    const g = isGroup ? groupById.get(id15(ps.PermissionSetGroupId)) : null;
    const mutedSet = isGroup ? muting.get(id15(ps.PermissionSetGroupId)) ?? new Set() : new Set();
    const granted = perms.filter((p) => ps[p.field] === true).map((p) => p.field);
    const fields = granted.filter((f) => !mutedSet.has(f));
    const muted = granted.filter((f) => mutedSet.has(f));
    out.set(id15(ps.Id), {
      key: id15(ps.Id),
      psId: ps.Id,
      kind,
      name: kind === 'profile' ? ps.Profile?.Name ?? ps.Label ?? ps.Name : isGroup ? g?.MasterLabel ?? ps.Label ?? ps.Name : ps.Label || ps.Name,
      setupId: kind === 'profile' ? ps.ProfileId : isGroup ? ps.PermissionSetGroupId ?? ps.Id : ps.Id,
      profileId: ps.IsOwnedByProfile ? ps.ProfileId : null,
      fields,
      muted,
      status: g?.Status ?? null,
      namespace: ps.NamespacePrefix ?? null,
    });
  }
  return out;
}

/** Setup page (relative to the org host) for a source. */
export function sourceSetupUrl(s) {
  if (!s?.setupId) return null;
  if (s.kind === 'profile') return profileSetupUrl(s.setupId);
  const page = s.kind === 'group' ? 'PermSetGroups' : 'PermSets';
  return `/lightning/setup/${page}/page?address=${encodeURIComponent(`/${s.setupId}`)}`;
}

export const userSetupUrl = (id) => `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1`)}`;

export const sourceLabel = (s) => `${sourceKindLabel(s.kind)}: ${s.name}`;

// --- Resolution ----------------------------------------------------------------------------------

function userFrom(row) {
  return {
    id: row.Id,
    key: id15(row.Id),
    name: row.Name ?? row.Username ?? row.Id,
    username: row.Username ?? '',
    isActive: row.IsActive !== false,
    userType: row.UserType ?? null,
    lastLogin: row.LastLoginDate ?? null,
    profileId: row.ProfileId ?? null,
    profileName: row.Profile?.Name ?? '',
    grants: new Map(), // field → Set(source key)
  };
}

/**
 * Users × risky permissions × sources.
 * Profile-owned sources apply to every user of that profile (users list); other sources through
 * assignments. Assignment rows of profile permission sets are accepted too (duplicates are merged).
 * @returns {{users: object[], sources: Map}}
 */
export function resolveRisk({ perms, sources, users = [], assignments = [] }) {
  const byUser = new Map();
  const ensure = (row) => {
    const k = id15(row?.Id);
    if (!row?.Id) return null;
    if (!byUser.has(k)) byUser.set(k, userFrom(row));
    return byUser.get(k);
  };
  const grant = (u, src) => {
    for (const f of src.fields) {
      if (!u.grants.has(f)) u.grants.set(f, new Set());
      u.grants.get(f).add(src.key);
    }
  };
  const profileSources = new Map();
  for (const s of sources.values()) if (s.kind === 'profile' && s.profileId) profileSources.set(id15(s.profileId), s);

  for (const row of users) {
    const s = profileSources.get(id15(row.ProfileId));
    if (!s) continue;
    const u = ensure(row);
    if (u) grant(u, s);
  }
  for (const a of assignments) {
    const s = sources.get(id15(a.PermissionSetId));
    if (!s) continue;
    const u = ensure(a.Assignee ? { Id: a.AssigneeId, ...a.Assignee } : { Id: a.AssigneeId });
    if (u) grant(u, s);
  }

  const order = new Map(perms.map((p, i) => [p.field, i]));
  const permOf = new Map(perms.map((p) => [p.field, p]));
  const out = [];
  for (const u of byUser.values()) {
    if (!u.grants.size) continue;
    const list = [...u.grants.entries()]
      .sort((a, b) => order.get(a[0]) - order.get(b[0]))
      .map(([field, keys]) => ({ field, perm: permOf.get(field), sources: [...keys].map((k) => sources.get(k)) }));
    out.push({ ...u, perms: list, score: riskScore(list.map((x) => x.perm)), top: topSeverity(list.map((x) => x.perm)) });
  }
  return { users: sortUsers(out), sources };
}

export const riskScore = (perms) => perms.reduce((s, p) => s + (RISK_LEVELS[p?.severity]?.weight ?? 0), 0);

export function topSeverity(perms) {
  let best = null;
  for (const p of perms) if (p && (!best || RISK_LEVELS[p.severity].rank < RISK_LEVELS[best].rank)) best = p.severity;
  return best;
}

export const sortUsers = (users) => [...users].sort((a, b) => b.score - a.score || b.perms.length - a.perms.length || a.name.localeCompare(b.name, locale()));

// --- Filters -------------------------------------------------------------------------------------

const SYSTEM_TYPES = new Set(['AutomatedProcess', 'CloudIntegrationUser', 'Guest', 'CsnOnly', 'LicenseManager', 'SelfService']);
// Name/username hints; the profile only counts for integration/API-only profiles ("System Administrator" is not a system user).
const SYSTEM_RE = /integration|entegrasyon|\bapi\b|api[ _-]?only|\bsystem\b|\bsistem\b|automated|autoproc|chatter expert|security user|insights|noreply|no-reply|service account|servis hesab/;
const SYSTEM_PROFILE_RE = /integration|entegrasyon|api[ _-]?only|automated/;

/** Heuristic: integration/system/automation users (by user type, name, username or profile). */
export function isSystemUser(u) {
  if (SYSTEM_TYPES.has(u.userType)) return true;
  return SYSTEM_RE.test(fold(`${u.name} ${u.username}`)) || SYSTEM_PROFILE_RE.test(fold(u.profileName ?? ''));
}

/** @param {{includeInactive?: boolean, excludeSystem?: boolean, search?: string}} opts */
export function filterUsers(users, { includeInactive = false, excludeSystem = false, search = '' } = {}) {
  const q = fold(search);
  return users.filter((u) => (includeInactive || u.isActive)
    && (!excludeSystem || !isSystemUser(u))
    && (!q || fold(`${u.name} ${u.username} ${u.profileName} ${u.perms.map((p) => `${p.perm.label} ${p.sources.map((s) => s.name).join(' ')}`).join(' ')}`).includes(q)));
}

// --- Views ---------------------------------------------------------------------------------------

/** "Yetkiye göre": each permission → users holding it (with that permission's sources). */
export function byPermission(users, perms) {
  return perms.map((perm) => {
    const holders = [];
    for (const u of users) {
      const g = u.perms.find((p) => p.field === perm.field);
      if (g) holders.push({ user: u, sources: g.sources });
    }
    return { perm, users: holders };
  });
}

/** "Kaynaklar": sources granting risky permissions, with the (filtered) users they reach. */
export function bySource(users, sources) {
  const out = new Map();
  for (const u of users) {
    for (const g of u.perms) {
      for (const s of g.sources) {
        if (!out.has(s.key)) out.set(s.key, { source: s, users: new Set() });
        out.get(s.key).users.add(u.key);
      }
    }
  }
  const order = new Map([...sources.keys()].map((k, i) => [k, i]));
  return [...out.values()]
    .map((r) => ({ ...r, userCount: r.users.size, score: riskScore(r.source.fields.map((f) => RISKY_PERMS.find((p) => p.field === f))) }))
    .sort((a, b) => b.score * b.userCount - a.score * a.userCount || b.userCount - a.userCount || order.get(a.source.key) - order.get(b.source.key));
}

/** Sources that grant risky permissions but reach none of the listed users (kept for completeness). */
export function unusedSources(sources, rows) {
  const used = new Set(rows.map((r) => r.source.key));
  return [...sources.values()].filter((s) => s.fields.length && !used.has(s.key));
}

// --- Findings ------------------------------------------------------------------------------------

export function daysSince(date, now = new Date()) {
  if (!date) return null;
  const t = Date.parse(date);
  return Number.isNaN(t) ? null : Math.floor((now.getTime() - t) / DAY);
}

/**
 * Flags: active Modify All Data holders without a login for STALE_DAYS+ days, Modify All Data
 * permission sets/groups assigned to more than BROAD_ASSIGNMENT active users, groups needing
 * recalculation. Each finding: {severity: 'critical'|'warning'|'info', title, detail, userId?, sourceKey?}
 */
export function riskFindings(users, sources, now = new Date()) {
  const out = [];
  const active = users.filter((u) => u.isActive);
  for (const u of active) {
    if (!u.perms.some((p) => p.field === MODIFY_ALL)) continue;
    const d = daysSince(u.lastLogin, now);
    if (d == null) out.push({ severity: 'warning', kind: 'stale', title: t('{name}: Modify All Data var, hiç giriş yapmamış', { name: u.name }), detail: u.username, userId: u.id });
    else if (d >= STALE_DAYS) out.push({ severity: 'warning', kind: 'stale', title: t('{name}: Modify All Data var, {days} gündür giriş yok', { name: u.name, days: d }), detail: u.username, userId: u.id });
  }
  const reach = new Map();
  for (const u of active) {
    const g = u.perms.find((p) => p.field === MODIFY_ALL);
    for (const s of g?.sources ?? []) if (s.kind !== 'profile') reach.set(s.key, (reach.get(s.key) ?? 0) + 1);
  }
  for (const [key, count] of reach) {
    if (count <= BROAD_ASSIGNMENT) continue;
    const s = sources.get(key);
    out.push({ severity: 'critical', kind: 'broad', title: t('{source} Modify All Data veriyor ve {n} aktif kullanıcıya atanmış', { source: sourceLabel(s), n: count }), detail: t('{max} kullanıcı üstü; yetkiyi daha dar bir set\'e taşıyın.', { max: BROAD_ASSIGNMENT }), sourceKey: key });
  }
  for (const s of sources.values()) {
    if (s.kind === 'group' && s.status && s.status !== 'Updated') {
      out.push({ severity: 'info', kind: 'group', title: t('Grup yeniden hesaplanıyor/güncel değil: {name}', { name: s.name }), detail: t('Durum: {status}. Yetkileri güncel olmayabilir.', { status: s.status }), sourceKey: s.key });
    }
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.title.localeCompare(b.title, locale()));
}

// --- Export --------------------------------------------------------------------------------------

export const CSV_COLUMNS = [tk('Kullanıcı'), tk('Kullanıcı adı'), tk('Aktif'), tk('Profil'), tk('Son giriş'), tk('Risk puanı'), tk('Yetki'), tk('Önem'), tk('Kaynaklar')];
/** CSV header in the current language (csvRows keys match it). */
export const csvColumns = () => CSV_COLUMNS.map((c) => t(c));

/** One row per user × permission, keyed by the translated column names. */
export function csvRows(users) {
  const [user, username, active, profile, lastLogin, score, perm, severity, sources] = csvColumns();
  return users.flatMap((u) => u.perms.map((p) => ({
    [user]: u.name,
    [username]: u.username,
    [active]: u.isActive ? t('Evet') : t('Hayır'),
    [profile]: u.profileName,
    [lastLogin]: u.lastLogin ?? '',
    [score]: u.score,
    [perm]: p.perm.label,
    [severity]: riskLevelLabel(p.perm.severity),
    [sources]: p.sources.map(sourceLabel).join('; '),
  })));
}
