// Bulk permission set / permission set group assignment (İstisna 6).
// Pure logic: pasted user list parsing and matching, the users × targets plan, result rows.
// The only writes are PermissionSetAssignment insert / delete, sent through runRest
// (lib/dataImport.js → toolingWrite.dataWrite, sObject Collections, 200 per call).
import { escapeSoql } from './sfApi.js';
import { runRest, chunk } from './dataImport.js';
import { t, tk, locale } from '../i18n/index.js';

export const PSA = 'PermissionSetAssignment';
const ID_RE = /^005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;
const lower = (s) => String(s ?? '').trim().toLowerCase();
export const id15 = (id) => String(id ?? '').slice(0, 15);

// --- Queries ---------------------------------------------------------------------

export const USER_FIELDS = 'Id, Name, Username, Email, IsActive, UserType, Profile.Name, Profile.UserLicenseId, Profile.UserLicense.Name';

/** Active users matching a search term (name, username, e-mail, profile). */
export function userSearchQuery(term, { limit = 100 } = {}) {
  const where = ['IsActive = true'];
  if (term) {
    const v = escapeSoql(term).replace(/[%_]/g, '\\$&');
    where.push(`(Name LIKE '%${v}%' OR Username LIKE '%${v}%' OR Email LIKE '%${v}%' OR Profile.Name LIKE '%${v}%')`);
  }
  return `SELECT ${USER_FIELDS} FROM User WHERE ${where.join(' AND ')} ORDER BY Name LIMIT ${limit}`;
}

const inList = (values) => values.map((v) => `'${escapeSoql(v)}'`).join(',');

// --- All users -------------------------------------------------------------------------

const allUsersWhere = ({ standardOnly = true } = {}) => ['IsActive = true', ...(standardOnly ? ["UserType = 'Standard'"] : [])];

/** Active users per profile, for the "all users" mode (profiles can be excluded). */
export const profileCountQuery = (opts) => `SELECT ProfileId, Profile.Name, COUNT(Id) n FROM User WHERE ${allUsersWhere(opts).join(' AND ')} GROUP BY ProfileId, Profile.Name`;

/** Aggregate rows → [{ id, name, count }], sorted by name. Grouped Profile.Name comes back as "Name". */
export function profileCounts(rows) {
  return rows.map((r) => ({ id: r.ProfileId, name: r.Name ?? r.Profile?.Name ?? r.ProfileId ?? '', count: Number(r.n ?? r.expr0 ?? 0) }))
    .sort((a, b) => a.name.localeCompare(b.name, locale()));
}

/**
 * Every active user (internal ones only by default), optionally only some profiles
 * (profileIds) or all but some (excludeProfileIds). Empty lists mean no profile filter.
 */
export function allUsersQuery({ standardOnly = true, profileIds = [], excludeProfileIds = [] } = {}) {
  const where = allUsersWhere({ standardOnly });
  if (profileIds.length) where.push(`ProfileId IN (${inList(profileIds)})`);
  if (excludeProfileIds.length) where.push(`ProfileId NOT IN (${inList(excludeProfileIds)})`);
  return `SELECT ${USER_FIELDS} FROM User WHERE ${where.join(' AND ')} ORDER BY Name`;
}

/**
 * SOQL that finds the users behind pasted tokens (Ids, usernames, e-mails), chunked so
 * the GET URL stays short. Inactive users are included and flagged by the UI.
 */
export function userLookupQueries(tokens, size = 80) {
  const ids = tokens.filter((x) => ID_RE.test(x));
  const names = tokens.filter((x) => !ID_RE.test(x));
  const out = [];
  for (const part of chunk(ids, size)) out.push(`SELECT ${USER_FIELDS} FROM User WHERE Id IN (${inList(part)})`);
  for (const part of chunk(names, size)) {
    out.push(`SELECT ${USER_FIELDS} FROM User WHERE Username IN (${inList(part)}) OR Email IN (${inList(part)})`);
  }
  return out;
}

export const PERMSET_QUERY = `SELECT Id, Name, Label, Type, NamespacePrefix, Description, PermissionSetGroupId, LicenseId, License.Name
  FROM PermissionSet WHERE IsOwnedByProfile = false ORDER BY Label`;
export const PERMSET_QUERY_FALLBACK = `SELECT Id, Name, Label, NamespacePrefix, Description, PermissionSetGroupId, LicenseId
  FROM PermissionSet WHERE IsOwnedByProfile = false ORDER BY Label`;
export const GROUP_QUERY = 'SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Description, Status FROM PermissionSetGroup ORDER BY MasterLabel';

/** Current non-profile assignments of the given users, chunked by user. */
export function assignmentQueries(userIds, size = 150) {
  return chunk(userIds, size).map((part) => `SELECT Id, AssigneeId, PermissionSetId, PermissionSetGroupId, ExpirationDate
    FROM ${PSA} WHERE AssigneeId IN (${inList(part)}) AND PermissionSet.IsOwnedByProfile = false`);
}

// --- Pasted user list ----------------------------------------------------------------

/** One entry per line, or comma / semicolon / whitespace separated; de-duplicated. */
export function parseUserList(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text ?? '').split(/[\s,;]+/)) {
    const tok = raw.trim().replace(/^["'<]+|["'>]+$/g, '');
    if (!tok) continue;
    const k = ID_RE.test(tok) ? id15(tok) : tok.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(tok);
  }
  return out;
}

/**
 * Matches tokens to users by Id (15/18), username or e-mail (case-insensitive).
 * An e-mail shared by several users is ambiguous and matches nobody.
 * @returns {{matched: {token: string, user: object, by: string}[], unmatched: string[], ambiguous: {token: string, users: object[]}[]}}
 */
export function matchUsers(tokens, users) {
  const byId = new Map(users.map((u) => [id15(u.Id), u]));
  const byUsername = new Map(users.map((u) => [lower(u.Username), u]));
  const byEmail = new Map();
  for (const u of users) {
    const k = lower(u.Email);
    if (!k) continue;
    if (!byEmail.has(k)) byEmail.set(k, []);
    byEmail.get(k).push(u);
  }
  const matched = [];
  const unmatched = [];
  const ambiguous = [];
  const taken = new Set();
  const add = (token, user, by) => {
    if (taken.has(user.Id)) return;
    taken.add(user.Id);
    matched.push({ token, user, by });
  };
  for (const token of tokens) {
    if (ID_RE.test(token)) {
      const u = byId.get(id15(token));
      if (u) add(token, u, 'Id');
      else unmatched.push(token);
      continue;
    }
    const k = lower(token);
    const u = byUsername.get(k);
    if (u) { add(token, u, tk('Kullanıcı adı')); continue; }
    const list = byEmail.get(k) ?? [];
    if (list.length === 1) add(token, list[0], tk('E-posta'));
    else if (list.length > 1) ambiguous.push({ token, users: list });
    else unmatched.push(token);
  }
  return { matched, unmatched, ambiguous };
}

// --- Targets (permission sets + groups) ------------------------------------------------

export const targetKeyOf = (a) => (a.PermissionSetGroupId ? `psg:${id15(a.PermissionSetGroupId)}` : `ps:${id15(a.PermissionSetId)}`);

/**
 * Normalises PermissionSet + PermissionSetGroup rows into assignable targets.
 * Profile-owned sets are excluded by the query; group aggregate sets (Type = Group)
 * are not targets themselves, they belong to their group.
 */
export function buildTargets(permsets, groups) {
  const out = [];
  for (const ps of permsets) {
    if (ps.IsOwnedByProfile || ps.Type === 'Group' || ps.PermissionSetGroupId) continue;
    out.push({
      key: `ps:${id15(ps.Id)}`, kind: 'permset', id: ps.Id,
      label: ps.Label || ps.Name, apiName: ps.NamespacePrefix ? `${ps.NamespacePrefix}__${ps.Name}` : ps.Name,
      namespace: ps.NamespacePrefix ?? '', license: ps.License?.Name ?? '', licenseId: ps.LicenseId ?? '', session: ps.Type === 'Session',
      description: ps.Description ?? '',
    });
  }
  for (const g of groups) {
    out.push({
      key: `psg:${id15(g.Id)}`, kind: 'group', id: g.Id,
      label: g.MasterLabel || g.DeveloperName, apiName: g.NamespacePrefix ? `${g.NamespacePrefix}__${g.DeveloperName}` : g.DeveloperName,
      namespace: g.NamespacePrefix ?? '', license: '', session: false, status: g.Status ?? '',
      description: g.Description ?? '',
    });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, locale()));
}

// --- Plan ---------------------------------------------------------------------------------

export const CELL = {
  has: { label: tk('Zaten var'), tone: '' },
  add: { label: tk('Atanacak'), tone: 'info' },
  remove: { label: tk('Kaldırılacak'), tone: 'danger' },
  none: { label: tk('Yok'), tone: '' },
  license: { label: tk('Lisans uyumsuz'), tone: 'warn' },
};

/**
 * True when the permission set is tied to a user license (Id prefix 100) other than the
 * user's: Salesforce rejects that assignment. Permission set licenses (0PL) are not checked,
 * they are assigned to users separately. Unknown licenses never count as a mismatch.
 */
export function licenseMismatch(user, target) {
  const lic = target?.kind === 'permset' ? String(target.licenseId ?? '') : '';
  const userLic = user?.Profile?.UserLicenseId;
  return lic.startsWith('100') && Boolean(userLic) && id15(lic) !== id15(userLic);
}

/**
 * users × targets matrix and the write items it implies.
 * Assign skips existing assignments; remove only deletes existing assignment records.
 * @param {{users: object[], targets: object[], assignments: object[], action: 'assign'|'remove'}} p
 */
export function buildPlan({ users, targets, assignments, action }) {
  const existing = new Map(); // `${user15}|${targetKey}` -> assignment
  for (const a of assignments) existing.set(`${id15(a.AssigneeId)}|${targetKeyOf(a)}`, a);
  const items = [];
  const counts = { has: 0, add: 0, remove: 0, none: 0, license: 0 };
  const rows = users.map((user) => ({
    user,
    cells: targets.map((target) => {
      const a = existing.get(`${id15(user.Id)}|${target.key}`);
      let state;
      if (action === 'assign') state = a ? 'has' : licenseMismatch(user, target) ? 'license' : 'add';
      else state = a ? 'remove' : 'none';
      counts[state]++;
      if (state === 'add' || state === 'remove') {
        const record = state === 'add'
          ? { AssigneeId: user.Id, ...(target.kind === 'group' ? { PermissionSetGroupId: target.id } : { PermissionSetId: target.id }) }
          : { Id: a.Id };
        items.push({ row: items.length, record, user, target });
      }
      return { target, state, assignmentId: a?.Id ?? null };
    }),
  }));
  return { action, rows, items, counts, op: action === 'assign' ? 'insert' : 'delete', sobject: PSA };
}

/** A delete plan straight from chosen assignment rows (single-user quick view). */
export function removalPlan(user, picks) {
  const items = picks.map(({ assignment, target }, row) => ({ row, record: { Id: assignment.Id }, user, target }));
  return { action: 'remove', rows: [], items, counts: { has: 0, add: 0, remove: items.length, none: 0, license: 0 }, op: 'delete', sobject: PSA };
}

/** Sends the plan (insert or delete PermissionSetAssignment) via sObject Collections. */
export function runPlan(client, plan, opts) {
  return runRest(client, { op: plan.op, sobject: PSA, items: plan.items.map(({ row, record }) => ({ row, record })) }, opts);
}

// --- Results ------------------------------------------------------------------------------

const ERROR_HINTS = [
  [/license/i, tk('Kullanıcının lisansı bu permission set\'in lisansıyla uyumlu değil.')],
  [/DUPLICATE_VALUE|duplicate/i, tk('Kullanıcıda bu atama zaten var.')],
  [/ENTITY_IS_DELETED/i, tk('Kayıt artık yok (başka biri silmiş olabilir).')],
  [/INVALID_CROSS_REFERENCE_KEY/i, tk('Kullanıcı ya da permission set bulunamadı veya erişilemiyor.')],
];

export const errorHint = (message) => { const hint = ERROR_HINTS.find(([re]) => re.test(message ?? ''))?.[1]; return hint ? t(hint) : ''; };

/** Flat rows for the results table / CSV. */
export function resultRows(plan, results) {
  return plan.items.map((item) => {
    const r = results[item.row];
    return {
      user: item.user.Name, username: item.user.Username, userId: item.user.Id,
      target: item.target?.label ?? '', targetApi: item.target?.apiName ?? '', kind: item.target?.kind === 'group' ? t('Grup') : 'Permission set',
      action: plan.action === 'assign' ? t('Ata') : t('Kaldır'),
      status: r?.status ?? 'skipped', id: r?.id ?? '', message: r?.message ?? '', hint: r?.status === 'error' ? errorHint(r.message) : '',
    };
  });
}

export function resultCsv(rows) {
  const esc = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const label = { ok: t('Başarılı'), error: t('Hatalı'), skipped: t('İşlenmedi') };
  const head = [t('Sonuç'), t('Kullanıcı'), t('Kullanıcı adı'), t('Kullanıcı Id'), t('İşlem'), t('Tür'), t('Permission set / grup'), t('API adı'), t('Atama Id'), t('Hata')];
  const lines = [head, ...rows.map((r) => [label[r.status], r.user, r.username, r.userId, r.action, r.kind, r.target, r.targetApi, r.id, [r.message, r.hint].filter(Boolean).join(' · ')])];
  return lines.map((l) => l.map((v) => esc(String(v ?? ''))).join(',')).join('\r\n');
}
