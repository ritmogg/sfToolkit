// "Kullanıcı Pasifleştirme Etkisi": what may break when a user is deactivated. Query builders,
// matching the user's Id / username in Apex bodies and flow metadata, and per-check levels and
// summaries are pure (no chrome.*); the module runs the queries (GET only) and draws the cards.

import { t, tk } from '../i18n/index.js';
import { escapeSoql } from './sfApi.js';
import { stripApexComments } from './fieldWriters.js';
import { LEVELS, worst, levelCounts } from './refreshCheck.js';

export { LEVELS, worst, levelCounts };

export const USER_ID_RE = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
export const id15 = (id) => String(id ?? '').slice(0, 15);
const q = (s) => `'${escapeSoql(s)}'`;

/** Caps (reported in the UI when hit). */
export const OWNED_OBJECT_MAX = 150;
export const ALERT_DETAIL_MAX = 200;
export const FIELD_UPDATE_DETAIL_MAX = 200;
export const FLOW_MAX = 150;
export const PARALLEL = 6;

export const SETUP_PATHS = {
  user: (id) => `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1`)}`,
  scheduledJobs: '/lightning/setup/ScheduledJobs/home',
  emailAlerts: '/lightning/setup/WorkflowEmails/home',
  fieldUpdates: '/lightning/setup/WorkflowFieldUpdates/home',
  queues: '/lightning/setup/Queues/home',
  publicGroups: '/lightning/setup/PublicGroups/home',
  approvals: '/lightning/setup/ApprovalProcesses/home',
  flows: '/lightning/setup/Flows/home',
  apexClasses: '/lightning/setup/ApexClasses/home',
  apexClass: (id) => `/lightning/setup/ApexClasses/page?address=${encodeURIComponent(`/${id}`)}`,
  apexTrigger: (id) => `/lightning/setup/ApexTriggers/page?address=${encodeURIComponent(`/${id}`)}`,
  flowBuilder: (versionId) => `/builder_platform_interaction/flowBuilder.app?flowId=${versionId}`,
  dashboard: (id) => `/lightning/r/Dashboard/${id}/view`,
  record: (id) => `/lightning/r/${id}/view`,
};

// --- 1. User facts ---------------------------------------------------------------------------------

export const USER_FIELDS = 'Id, Name, Username, Email, IsActive, UserType, ProfileId, Profile.Name, Profile.UserLicense.Name, UserRoleId, UserRole.Name, ManagerId, Manager.Name, LastLoginDate, CreatedDate';

export const userFactsQuery = (userId) => `SELECT ${USER_FIELDS} FROM User WHERE Id = ${q(userId)}`;
export const frozenQuery = (userId) => `SELECT Id, IsFrozen FROM UserLogin WHERE UserId = ${q(userId)}`;

/** Remarks shown above the checks (already inactive, frozen, the session user, a system user). */
export function userNotes(user, { frozen = null, myUserId = '' } = {}) {
  const out = [];
  if (!user) return out;
  if (myUserId && id15(user.Id) === id15(myUserId)) out.push({ tone: 'danger', text: t('Bu, şu an oturum açmış olduğunuz kullanıcı. Salesforce kendi kullanıcınızı pasif yapmanıza izin vermez.') });
  if (user.IsActive === false) out.push({ tone: 'warn', text: t('Kullanıcı zaten pasif. Aşağıdakiler şu an bu yüzden çalışmıyor ya da sahipsiz kalmış olabilir.') });
  if (frozen) out.push({ tone: 'info', text: t('Kullanıcı dondurulmuş (frozen): giriş yapamaz, ama pasif değildir; adına çalışan işler sürer.') });
  if (user.UserType && user.UserType !== 'Standard') out.push({ tone: 'info', text: t('Bu bir sistem / özel kullanıcı ({type}); Setup\'tan pasif yapılamayabilir.', { type: user.UserType }) });
  return out;
}

// --- 2. Owned records --------------------------------------------------------------------------------

/** Standard objects with an OwnerId worth counting (missing ones are skipped). */
export const STANDARD_OWNED_OBJECTS = ['Account', 'Contact', 'Lead', 'Opportunity', 'Case', 'Campaign', 'Contract', 'Order', 'Quote', 'Asset',
  'Task', 'Event', 'WorkOrder', 'ServiceContract', 'Solution', 'ContentDocument'];

/** Objects that count OwnerId-less or need a special meaning are left out of the custom list. */
const SKIP_SUFFIX = /__(mdt|Share|History|Feed|ChangeEvent|e|b|x|xo|hd|dlm|chn|pc)$/;

/**
 * Objects to count, standard first, then queryable custom objects (not custom settings / custom
 * metadata), at most `max`. describeGlobal: [{name, label, custom, customSetting, queryable}].
 */
export function ownedObjectList(sobjects = [], { max = OWNED_OBJECT_MAX } = {}) {
  const byName = new Map(sobjects.map((o) => [o.name, o]));
  const standard = STANDARD_OWNED_OBJECTS.filter((n) => byName.get(n)?.queryable !== false && byName.has(n));
  const custom = sobjects
    .filter((o) => o.custom && o.queryable !== false && !o.customSetting && /__c$/.test(o.name) && !SKIP_SUFFIX.test(o.name))
    .map((o) => o.name)
    .sort((a, b) => a.localeCompare(b));
  const all = [...standard, ...custom];
  return { objects: all.slice(0, max), total: all.length, capped: all.length > max, labels: Object.fromEntries(sobjects.map((o) => [o.name, o.label])) };
}

export const ownedCountQuery = (object, userId) => `SELECT COUNT() FROM ${object} WHERE OwnerId = ${q(userId)}`;

/** Open work items, counted separately (the object may be missing: then that count is skipped). */
export function openItemQueries(userId) {
  return [
    { key: 'Case', label: tk('Açık Case'), soql: `SELECT COUNT() FROM Case WHERE OwnerId = ${q(userId)} AND IsClosed = false` },
    { key: 'Opportunity', label: tk('Açık Opportunity'), soql: `SELECT COUNT() FROM Opportunity WHERE OwnerId = ${q(userId)} AND IsClosed = false` },
    { key: 'Task', label: tk('Açık Task'), soql: `SELECT COUNT() FROM Task WHERE OwnerId = ${q(userId)} AND IsClosed = false` },
    { key: 'Lead', label: tk('Dönüştürülmemiş Lead'), soql: `SELECT COUNT() FROM Lead WHERE OwnerId = ${q(userId)} AND IsConverted = false` },
  ];
}

/** Errors that mean "this object can't be counted by owner" (no OwnerId, not supported…): skipped silently. */
export const isSkippableCountError = (err) => /INVALID_FIELD|INVALID_TYPE|NOT_SUPPORTED|MALFORMED_QUERY|No such column|not supported|EXTERNAL_OBJECT/i.test(`${err?.code ?? ''} ${err?.message ?? ''}`);

/**
 * counts: [{object, count}] (count > 0 only matters), open: [{key, label, count|null}].
 * Owned records stay owned by the inactive user; open work items need a new owner.
 */
export function ownedCheck(counts = [], open = [], { capped = false, total = 0, max = OWNED_OBJECT_MAX, failed = 0 } = {}) {
  const owned = counts.filter((c) => c.count > 0);
  const records = owned.reduce((s, c) => s + c.count, 0);
  const openTotal = open.filter((o) => o.count > 0).reduce((s, o) => s + o.count, 0);
  const notes = [];
  if (capped) notes.push(t('Yalnızca ilk {max} nesne sayıldı (toplam {total}).', { max, total }));
  if (failed) notes.push(t('{n} nesne sayılamadı.', { n: failed }));
  if (!records) return { level: failed ? 'manual' : 'ok', summary: t('Sayılan nesnelerde bu kullanıcıya ait kayıt yok.'), notes };
  const p = { records, objects: owned.length, open: openTotal };
  return {
    level: 'warn',
    summary: openTotal
      ? t('{objects} nesnede {records} kaydın sahibi; {open} açık iş (case, opportunity, task, lead) yeni sahibe devredilmeli.', p)
      : t('{objects} nesnede {records} kaydın sahibi. Kayıtlar pasif kullanıcıda kalır; devretmek gerekebilir.', p),
    notes,
  };
}

// --- 3. Scheduled jobs ----------------------------------------------------------------------------------

export const cronQuery = (userId) => 'SELECT Id, CronJobDetail.Name, CronJobDetail.JobType, State, CronExpression, NextFireTime, PreviousFireTime, OwnerId, CreatedById, CreatedBy.Name '
  + `FROM CronTrigger WHERE (OwnerId = ${q(userId)} OR CreatedById = ${q(userId)}) AND State NOT IN ('COMPLETE', 'DELETED') ORDER BY NextFireTime ASC NULLS LAST LIMIT 500`;

export function cronRows(crons = [], userId = '') {
  return crons.map((c) => {
    const owner = id15(c.OwnerId) === id15(userId);
    return { id: c.Id, name: c.CronJobDetail?.Name ?? c.Id, type: c.CronJobDetail?.JobType ?? '', state: c.State ?? '', cron: c.CronExpression ?? '',
      next: c.NextFireTime ?? null, owner, level: owner ? 'fail' : 'warn' };
  }).sort((a, b) => LEVELS[a.level].rank - LEVELS[b.level].rank || (Date.parse(a.next) || Infinity) - (Date.parse(b.next) || Infinity));
}

export function cronCheck(rows) {
  if (!rows.length) return { level: 'ok', summary: t('Bu kullanıcının sahibi olduğu ya da oluşturduğu bekleyen zamanlanmış iş yok.') };
  const owned = rows.filter((r) => r.owner).length;
  if (!owned) return { level: 'warn', summary: t('{n} zamanlanmış işi bu kullanıcı oluşturmuş, ama sahibi başka biri.', { n: rows.length }) };
  return { level: 'fail', summary: t('{n} zamanlanmış iş bu kullanıcı adına çalışıyor. Pasif yapıldığında Salesforce engelleyebilir ya da iş bu kullanıcı adına çalıştığı için durur; işi başka bir kullanıcıyla yeniden zamanlayın.', { n: owned }) };
}

// --- 4. Dashboards --------------------------------------------------------------------------------------

export const dashboardQuery = (userId) => `SELECT Id, Title, DeveloperName, Type, FolderName FROM Dashboard WHERE RunningUserId = ${q(userId)} ORDER BY Title LIMIT 500`;

/** SpecifiedUser dashboards show data as this user; dynamic ones only fall back to them. */
export function dashboardRows(rows = []) {
  return rows.map((d) => ({ id: d.Id, title: d.Title ?? d.DeveloperName, folder: d.FolderName ?? '', type: d.Type ?? '', level: d.Type === 'SpecifiedUser' ? 'fail' : 'warn' }))
    .sort((a, b) => LEVELS[a.level].rank - LEVELS[b.level].rank || String(a.title).localeCompare(String(b.title)));
}

export function dashboardCheck(rows) {
  if (!rows.length) return { level: 'ok', summary: t('Çalışan kullanıcısı (running user) bu kullanıcı olan dashboard yok.') };
  const fixed = rows.filter((r) => r.level === 'fail').length;
  if (!fixed) return { level: 'warn', summary: t('{n} dinamik dashboard\'da varsayılan çalışan kullanıcı bu kullanıcı; Salesforce pasif yapmayı engelleyebilir, dashboard ayarını değiştirin.', { n: rows.length }) };
  return { level: 'fail', summary: t('{n} dashboard bu kullanıcının gözüyle çalışıyor (running user). Salesforce pasif yapmayı engelleyebilir ya da dashboard yenilenemez; çalışan kullanıcıyı değiştirin.', { n: rows.length }) };
}

// --- 5. Email alerts / field updates ----------------------------------------------------------------------

export const ALERT_LIST_QUERY = 'SELECT Id, DeveloperName, EntityDefinitionId FROM WorkflowAlert WHERE NamespacePrefix = null ORDER BY EntityDefinitionId, DeveloperName LIMIT 2000';
export const FIELD_UPDATE_LIST_QUERY = 'SELECT Id, Name, FieldDefinitionId, EntityDefinitionId FROM WorkflowFieldUpdate WHERE NamespacePrefix = null ORDER BY EntityDefinitionId, Name LIMIT 2000';

const same = (a, b) => Boolean(a) && Boolean(b) && String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Where an email alert (Tooling Metadata) names the user: a "user" recipient (username) or the
 * user's address in ccEmails. → [{how, value, level}]
 */
export function alertMatches(meta, { username = '', email = '' } = {}) {
  const out = [];
  for (const r of meta?.recipients ?? []) {
    if (String(r?.type ?? '').toLowerCase() === 'user' && same(r.recipient, username)) out.push({ how: 'recipient', value: r.recipient, level: 'fail' });
  }
  for (const cc of meta?.ccEmails ?? []) if (same(cc, email)) out.push({ how: 'cc', value: cc, level: 'warn' });
  return out;
}

/** A field update that sets a lookup (usually OwnerId) to this user. → match or null */
export function fieldUpdateMatch(meta, { username = '' } = {}) {
  if (!meta || !same(meta.lookupValue, username)) return null;
  if (meta.lookupValueType && meta.lookupValueType !== 'User') return null;
  return { field: meta.field ?? '', value: meta.lookupValue, level: 'fail' };
}

export function alertsCheck(rows, { alertsTotal = 0, alertsRead = 0, updatesTotal = 0, updatesRead = 0, failed = 0 } = {}) {
  const notes = [];
  if (alertsTotal > alertsRead) notes.push(t("{total} email alert'in yalnızca ilk {n} tanesi okundu.", { total: alertsTotal, n: alertsRead }));
  if (updatesTotal > updatesRead) notes.push(t("{total} field update'in yalnızca ilk {n} tanesi okundu.", { total: updatesTotal, n: updatesRead }));
  if (failed) notes.push(t('{n} bileşenin ayrıntısı okunamadı.', { n: failed }));
  if (!rows.length) {
    return { level: failed || alertsTotal > alertsRead || updatesTotal > updatesRead ? 'manual' : 'ok',
      summary: t('Okunan {alerts} email alert ve {updates} field update bu kullanıcıyı anmıyor.', { alerts: alertsRead, updates: updatesRead }), notes };
  }
  const alerts = new Set(rows.filter((r) => r.kind === 'alert').map((r) => r.id)).size;
  const updates = rows.filter((r) => r.kind === 'fieldUpdate').length;
  return {
    level: worst(rows.map((r) => r.level)),
    summary: t('{alerts} email alert ve {updates} field update bu kullanıcıyı alıcı ya da atanan kişi olarak kullanıyor. Salesforce pasif yapmayı engelleyebilir; önce bunları değiştirin.', { alerts, updates }),
    notes,
  };
}

// --- 6. Queues / groups ------------------------------------------------------------------------------------

export const membershipQuery = (userId) => `SELECT Id, GroupId, Group.Name, Group.DeveloperName, Group.Type FROM GroupMember WHERE UserOrGroupId = ${q(userId)} ORDER BY Group.Type, Group.Name LIMIT 2000`;
export const groupSizeQuery = (groupIds) => `SELECT GroupId, COUNT(Id) n FROM GroupMember WHERE GroupId IN (${groupIds.map(q).join(', ')}) GROUP BY GroupId`;

/** rows: GroupMember rows; sizes: {groupId: memberCount}. Sole member of a queue = warn. */
export function membershipRows(rows = [], sizes = {}) {
  return rows.map((m) => {
    const type = m.Group?.Type ?? '';
    const members = sizes[m.GroupId] ?? null;
    const sole = members === 1;
    return { id: m.GroupId, name: m.Group?.Name ?? m.Group?.DeveloperName ?? m.GroupId, devName: m.Group?.DeveloperName ?? '', type, members, sole,
      level: type === 'Queue' ? 'warn' : 'ok' };
  }).sort((a, b) => Number(b.sole) - Number(a.sole) || (a.type === 'Queue' ? 0 : 1) - (b.type === 'Queue' ? 0 : 1) || String(a.name).localeCompare(String(b.name)));
}

export function membershipCheck(rows) {
  if (!rows.length) return { level: 'ok', summary: t('Kullanıcı doğrudan hiçbir kuyruğun ya da public group\'un üyesi değil.') };
  const queues = rows.filter((r) => r.type === 'Queue').length;
  const sole = rows.filter((r) => r.sole && r.type === 'Queue').length;
  const p = { n: rows.length, queues, sole };
  if (sole) return { level: 'warn', summary: t('{n} grup / kuyruk üyeliği; {sole} kuyruğun tek üyesi bu kullanıcı, kuyruğa düşen işlere bakan kalmaz.', p) };
  return { level: 'warn', summary: t('{n} grup / kuyruk üyeliği ({queues} kuyruk). Pasif kullanıcı kuyruk işlerini göremez; paylaşım ve bildirimleri kontrol edin.', p) };
}

// --- 7. Approvals / reports-to --------------------------------------------------------------------------------

export const pendingApprovalsQuery = (userId) => 'SELECT Id, CreatedDate, ProcessInstance.TargetObjectId, ProcessInstance.TargetObject.Name, ProcessInstance.TargetObject.Type, '
  + `ProcessInstance.ProcessDefinition.Name FROM ProcessInstanceWorkitem WHERE ActorId = ${q(userId)} ORDER BY CreatedDate LIMIT 500`;
export const reportsToQuery = (userId) => `SELECT Id, Name, Username, ManagerId, DelegatedApproverId FROM User WHERE IsActive = true AND (ManagerId = ${q(userId)} OR DelegatedApproverId = ${q(userId)}) ORDER BY Name LIMIT 500`;

export function reportsToRows(users = [], userId = '') {
  return users.map((u) => ({ id: u.Id, name: u.Name, username: u.Username,
    manager: id15(u.ManagerId) === id15(userId), delegate: id15(u.DelegatedApproverId) === id15(userId) }));
}

export function approvalsCheck(pending = [], reports = []) {
  const managers = reports.filter((r) => r.manager).length;
  const delegates = reports.filter((r) => r.delegate).length;
  if (!pending.length && !reports.length) return { level: 'ok', summary: t('Bekleyen onay yok; kimsenin yöneticisi ya da vekil onaylayıcısı değil.') };
  const parts = [];
  if (pending.length) parts.push(t('{n} onay bu kullanıcıyı bekliyor', { n: pending.length }));
  if (managers) parts.push(t('{n} aktif kullanıcının yöneticisi', { n: managers }));
  if (delegates) parts.push(t('{n} aktif kullanıcının vekil onaylayıcısı', { n: delegates }));
  return { level: 'warn', summary: t('{list}. Onaylar takılır ya da "yönetici" adımlı onay süreçleri hata verir; yeniden atayın.', { list: parts.join(', ') }) };
}

// --- 8. Flows / Apex mentioning the user ----------------------------------------------------------------------

export const FLOW_LIST_QUERY = 'SELECT DurableId, ApiName, Label, ProcessType, ActiveVersionId FROM FlowDefinitionView WHERE IsActive = true AND NamespacePrefix = null ORDER BY ApiName LIMIT 2000';
export const APEX_CLASS_QUERY = 'SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name';
export const APEX_TRIGGER_QUERY = 'SELECT Id, Name, Body, TableEnumOrId FROM ApexTrigger WHERE NamespacePrefix = null ORDER BY Name';

const reEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Finder for the user's Id (15 chars, case-sensitive, optionally followed by the 3-char suffix)
 * and username (case-insensitive, not part of a longer address). → (text) => [{kind, match}]
 */
export function userMatcher({ id = '', username = '' } = {}) {
  const parts = [];
  if (id && id.length >= 15) parts.push({ kind: 'id', re: new RegExp(`(?<![A-Za-z0-9])${reEscape(id15(id))}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9])`, 'g') });
  if (username) parts.push({ kind: 'username', re: new RegExp(`(?<![\\w.@+-])${reEscape(username)}(?![\\w@+-]|\\.[\\w])`, 'gi') });
  return (text) => {
    const s = String(text ?? '');
    const out = [];
    for (const p of parts) for (const m of s.matchAll(p.re)) out.push({ kind: p.kind, match: m[0], index: m.index });
    return out.sort((a, b) => a.index - b.index);
  };
}

/** Lines of an Apex body (comments ignored) naming the user. → [{line, text, kind}] */
export function apexMatches(body, matcher) {
  if (!body || body === '(hidden)') return [];
  const lines = stripApexComments(body).split('\n');
  const original = String(body).split('\n');
  const out = [];
  lines.forEach((l, i) => {
    const hits = matcher(l);
    if (hits.length) out.push({ line: i + 1, text: (original[i] ?? l).trim().slice(0, 200), kind: [...new Set(hits.map((x) => x.kind))].join('+') });
  });
  return out;
}

/**
 * Places in flow metadata naming the user: top-level element type (recordUpdates, decisions…),
 * element name and the path inside it. → [{elementType, element, path, value, kind}]
 */
export function flowMatches(meta, matcher) {
  const out = [];
  if (!meta || typeof meta !== 'object') return out;
  const walk = (node, path, top) => {
    if (typeof node === 'string') {
      const hits = matcher(node);
      if (hits.length) out.push({ ...top, path, value: node.length > 160 ? `${node.slice(0, 157)}…` : node, kind: [...new Set(hits.map((x) => x.kind))].join('+') });
      return;
    }
    if (Array.isArray(node)) node.forEach((x, i) => walk(x, `${path}[${i}]`, top));
    else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) if (v != null) walk(v, path ? `${path}.${k}` : k, top);
  };
  for (const [key, val] of Object.entries(meta)) {
    if (val == null) continue;
    if (Array.isArray(val)) {
      val.forEach((item, i) => walk(item, '', { elementType: key, element: item?.name ?? `${key}[${i}]` }));
    } else walk(val, '', { elementType: key, element: key });
  }
  return out;
}

export function automationCheck({ flows = [], apex = [] } = {}, { flowsTotal = 0, flowsRead = 0, flowsFailed = 0 } = {}) {
  const notes = [];
  if (flowsTotal > flowsRead) notes.push(t("{total} aktif flow'un yalnızca ilk {n} tanesi tarandı.", { total: flowsTotal, n: flowsRead }));
  if (flowsFailed) notes.push(t("{n} flow'un metadata'sı okunamadı.", { n: flowsFailed }));
  notes.push(t("Kullanıcının Id'si (15/18 karakter) ve kullanıcı adı aranır. Ada, e-postaya ya da sorguyla bulunan kullanıcıya göre çalışan mantık yakalanmaz; yönetilen paketler taranmaz."));
  const flowCount = new Set(flows.map((f) => f.flow)).size;
  const apexCount = new Set(apex.map((a) => a.name)).size;
  if (!flowCount && !apexCount) return { level: flowsFailed || flowsTotal > flowsRead ? 'manual' : 'ok', summary: t("Aktif flow'larda ve Apex kodunda bu kullanıcının Id'si ya da kullanıcı adı geçmiyor."), notes };
  return { level: 'fail', summary: t("{flows} flow ve {apex} Apex sınıfı / trigger bu kullanıcının Id'sini ya da kullanıcı adını sabit olarak kullanıyor; pasif kullanıcıya atama ya da bildirim hata verebilir.", { flows: flowCount, apex: apexCount }), notes };
}

// --- 9. Manual checks ---------------------------------------------------------------------------------------------

/** Places that can name a user but are not readable over REST/Tooling. [label, setup path] */
export const MANUAL_ITEMS = [
  { label: tk('Varsayılan lead sahibi (Lead Settings)'), links: [['/lightning/setup/LeadSettings/home', 'Lead Settings']] },
  { label: tk('Varsayılan case sahibi ve Automated Case User (Support Settings)'), links: [['/lightning/setup/CaseSettings/home', 'Support Settings']] },
  { label: tk('Web-to-Lead / Web-to-Case varsayılan oluşturanı'), links: [['/lightning/setup/LeadWebtoleads/home', 'Web-to-Lead'], ['/lightning/setup/CaseWebtocase/home', 'Web-to-Case']] },
  { label: tk('Lead / case atama kuralı satırları'), links: [['/lightning/setup/LeadRules/home', 'Lead Assignment Rules'], ['/lightning/setup/CaseRules/home', 'Case Assignment Rules']] },
  { label: tk('Case escalation kuralı hedefleri'), links: [['/lightning/setup/CaseEscRules/home', 'Escalation Rules']] },
  { label: tk('Onay süreci adımlarındaki onaylayıcılar'), links: [['/lightning/setup/ApprovalProcesses/home', 'Approval Processes']] },
  { label: tk('Varsayılan workflow kullanıcısı (Process Automation Settings)'), links: [['/lightning/setup/WorkflowSettings/home', 'Process Automation Settings']] },
  { label: tk('Territory atamaları'), links: [['/lightning/setup/Territory2Models/home', 'Territory Models']] },
  { label: tk("Connected app / entegrasyon kullanıcısı olarak kullanım (API oturumları, named credential'lar)"), links: [['/lightning/setup/ConnectedApplication/home', 'Connected Apps'], ['/lightning/setup/NamedCredential/home', 'Named Credentials']] },
  { label: tk('Rapor / dashboard abonelikleri'), links: [] },
  { label: tk('Email-to-Case, Omni-Channel ve kuyruk dışı yönlendirme ayarları'), links: [['/lightning/setup/EmailToCase/home', 'Email-to-Case']] },
];

export function manualCheck() {
  return { level: 'manual', summary: t('Aşağıdaki ayarlar kullanıcıyı adıyla gösterebilir ama API ile okunamıyor; Setup\'ta elle kontrol edin.') };
}
