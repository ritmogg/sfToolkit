// "Sandbox Refresh Kontrolü": after a sandbox is created / refreshed, things that can still reach
// production or real people (integration endpoints, scheduled jobs, real user e-mails, unmasked
// personal data). Queries and classification are pure; the module runs the queries (GET only).

import { t, tk, locale } from '../i18n/index.js';

/** Row / check levels, worst first. */
export const LEVELS = {
  fail: { rank: 0, label: tk('Sorun'), tone: 'danger' },
  warn: { rank: 1, label: tk('Dikkat'), tone: 'warn' },
  manual: { rank: 2, label: tk('Elle kontrol'), tone: 'info' },
  ok: { rank: 3, label: tk('Tamam'), tone: 'ok' },
};

export const worst = (levels) => levels.filter((l) => LEVELS[l]).sort((a, b) => LEVELS[a].rank - LEVELS[b].rank)[0] ?? 'ok';

export const SETUP_PATHS = {
  deliverability: '/lightning/setup/OrgEmailSettings/home',
  namedCredentials: '/lightning/setup/NamedCredential/home',
  remoteSites: '/lightning/setup/SecurityRemoteProxy/home',
  outboundMessages: '/lightning/setup/WorkflowOutboundMessaging/home',
  scheduledJobs: '/lightning/setup/ScheduledJobs/home',
  users: '/lightning/setup/ManageUsers/home',
  sandboxes: '/lightning/setup/DataManagementCreateTestInstance/home',
  company: '/lightning/setup/CompanyProfileInfo/home',
};

// --- Org / host --------------------------------------------------------------------------------

/**
 * My Domain parts of a Salesforce host:
 *   acme--uat.sandbox.my.salesforce.com → {myDomain: 'acme', sandbox: 'uat', prodHost: 'acme.my.salesforce.com'}
 *   acme--uat.my.salesforce.com (older sandboxes) → same; acme.my.salesforce.com → {myDomain: 'acme', sandbox: null}
 */
export function parseSfHost(host) {
  const h = String(host ?? '').toLowerCase();
  const m = h.match(/^([a-z0-9-]+?)(?:--([a-z0-9]+))?(?:\.(sandbox|develop|scratch))?\.my\.salesforce\.com$/);
  if (!m) return { myDomain: null, sandbox: null, prodHost: null, kind: null };
  return { myDomain: m[1], sandbox: m[2] ?? null, prodHost: `${m[1]}.my.salesforce.com`, kind: m[3] ?? null };
}

/** Sandbox name from a sandbox username ("ali@acme.com.uat" → "uat"), null when it can't tell. */
export function sandboxFromUsername(username) {
  const m = String(username ?? '').match(/@[^@]+\.[a-z0-9-]+\.([a-z0-9]+)$/i);
  return m ? m[1] : null;
}

/** Org info check: the module is for sandboxes, so production / developer orgs are flagged. */
export function orgCheck(org, { host = '', username = '' } = {}) {
  if (!org) return { level: 'manual', summary: t('Org bilgisi alınamadı.'), facts: [] };
  const parsed = parseSfHost(host);
  const sandbox = parsed.sandbox ?? (org.IsSandbox ? sandboxFromUsername(username) : null);
  const facts = [
    ['Org', org.Name ?? ''],
    [t('Tür'), org.IsSandbox ? 'Sandbox' : org.OrganizationType ?? ''],
    ['Instance', org.InstanceName ?? ''],
    [t('Sandbox adı'), sandbox ?? '—'],
    ['Prod My Domain', org.IsSandbox && parsed.prodHost ? parsed.prodHost : '—'],
  ];
  if (org.IsSandbox) return { level: 'ok', summary: sandbox
    ? t('Sandbox "{name}" ({instance}).', { name: sandbox, instance: org.InstanceName ?? '' })
    : t('Sandbox ({instance}).', { instance: org.InstanceName ?? '' }), facts, sandbox };
  if (/Developer/i.test(org.OrganizationType ?? '')) {
    return { level: 'warn', summary: t('Bu bir Developer Edition org; kontroller sandbox\'lar içindir, sonuçlar bilgi amaçlı.'), facts, sandbox: null };
  }
  return { level: 'fail', summary: t('Bu org PRODUCTION. Bu kontroller sandbox içindir; buradaki entegrasyonlar ve kullanıcılar gerçektir.'), facts, sandbox: null, production: true };
}

// --- Endpoints -----------------------------------------------------------------------------------

/** Host labels that suggest a non-production endpoint. */
export const NON_PROD_RE = /(^|[.\-_])(sandbox|sbx|test|tst|testing|dev|develop|development|uat|qa|stag|staging|stg|preprod|pre-prod|preprd|sit|demo|mock|sim|fake|int|nonprod|non-prod|lab)(\d*)($|[.\-_])/i;
const LOCAL_RE = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.(local|internal|example|test|invalid)$/i;

export function hostOf(url) {
  const s = String(url ?? '').trim();
  if (!s) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * Classifies one endpoint URL.
 * prodHosts: hosts known to be production (e.g. the prod My Domain of this sandbox).
 * @returns {{level: 'fail'|'warn'|'ok'|'manual', reason: string, host: string|null}}
 */
export function classifyEndpoint(url, { prodHosts = [] } = {}) {
  const host = hostOf(url);
  if (!host) return { level: 'manual', reason: t('Adres okunamadı'), host: null };
  const prods = prodHosts.map((p) => String(p).toLowerCase());
  if (prods.some((p) => host === p || host.endsWith(`.${p}`))) return { level: 'fail', reason: t('Production org\'u gösteriyor'), host };
  if (LOCAL_RE.test(host)) return { level: 'ok', reason: t('Yerel / test adresi'), host };
  const sf = parseSfHost(host);
  if (sf.myDomain) {
    if (sf.sandbox || sf.kind) return { level: 'ok', reason: t('Salesforce sandbox / geliştirici org'), host };
    return { level: 'fail', reason: t('Bir Salesforce production org\'u gösteriyor'), host };
  }
  if (/(^|\.)(salesforce|force|visualforce|lightning\.force)\.com$/.test(host)) return { level: 'ok', reason: t('Salesforce platform adresi'), host };
  if (NON_PROD_RE.test(host)) return { level: 'ok', reason: t('Adres test ortamına benziyor'), host };
  return { level: 'warn', reason: t('Adreste test/sandbox işareti yok; production olabilir'), host };
}

/** Rows for named credentials, remote sites and outbound messages. Inactive remote sites are "ok". */
export function endpointRows({ namedCredentials = [], remoteSites = [], outbound = [] } = {}, opts = {}) {
  const rows = [];
  for (const n of namedCredentials) {
    const c = classifyEndpoint(n.Endpoint, opts);
    rows.push({ kind: 'Named Credential', name: n.DeveloperName ?? n.MasterLabel, url: n.Endpoint ?? '', active: true, ...c });
  }
  for (const r of remoteSites) {
    const c = classifyEndpoint(r.EndpointUrl, opts);
    const active = r.IsActive !== false;
    rows.push({ kind: 'Remote Site', name: r.SiteName, url: r.EndpointUrl ?? '', active, ...c, ...(active ? {} : { level: 'ok', reason: t('Pasif · {reason}', { reason: c.reason }) }) });
  }
  for (const o of outbound) {
    const c = classifyEndpoint(o.endpointUrl, opts);
    rows.push({ kind: 'Outbound Message', name: o.name, url: o.endpointUrl ?? '', active: true, ...c });
  }
  return rows.sort((a, b) => LEVELS[a.level].rank - LEVELS[b.level].rank || a.kind.localeCompare(b.kind) || String(a.name).localeCompare(String(b.name)));
}

export function endpointCheck(rows) {
  if (!rows.length) return { level: 'ok', summary: t('Named credential, remote site ya da outbound message yok.') };
  const fail = rows.filter((r) => r.level === 'fail').length;
  const warn = rows.filter((r) => r.level === 'warn').length;
  const level = worst(rows.map((r) => r.level));
  const p = { n: rows.length, fail, warn };
  let summary;
  if (fail && warn) summary = t("{n} adres, {fail} production'ı gösteriyor, {warn} test adresine benzemiyor.", p);
  else if (fail) summary = t("{n} adres, {fail} production'ı gösteriyor.", p);
  else if (warn) summary = t('{n} adres, {warn} test adresine benzemiyor.', p);
  else summary = t('{n} adres.', p);
  return { level, summary };
}

// --- Scheduled jobs --------------------------------------------------------------------------------

export const CRON_WAITING_QUERY = 'SELECT Id, CronJobDetail.Name, CronJobDetail.JobType, State, CronExpression, NextFireTime, PreviousFireTime, CreatedBy.Name '
  + "FROM CronTrigger WHERE State IN ('WAITING', 'ACQUIRED', 'EXECUTING') ORDER BY NextFireTime ASC NULLS LAST LIMIT 500";

/** Job names that suggest an integration / outbound effect. */
export const CALLOUT_RE = /(callout|sync|integrat|entegr|export|import|api|http|rest|soap|webhook|send|mail|email|sms|notif|bildirim|gönder|gonder|push|erp|sap|oracle|netsuite|stripe|payment|ödeme|odeme|batch.*out|outbound|upload|ftp|queue)/i;

export function jobRows(crons = []) {
  return crons.map((c) => {
    const name = c.CronJobDetail?.Name ?? c.Id;
    const callout = CALLOUT_RE.test(name);
    return { id: c.Id, name, type: c.CronJobDetail?.JobType ?? '', next: c.NextFireTime ?? null, cron: c.CronExpression ?? '', by: c.CreatedBy?.Name ?? '',
      state: c.State, callout, level: callout ? 'fail' : 'warn' };
  }).sort((a, b) => Number(b.callout) - Number(a.callout) || (Date.parse(a.next) || Infinity) - (Date.parse(b.next) || Infinity));
}

export function jobsCheck(rows) {
  if (!rows.length) return { level: 'ok', summary: t('Bekleyen zamanlanmış iş yok.') };
  const callouts = rows.filter((r) => r.callout).length;
  return {
    level: callouts ? 'fail' : 'warn',
    summary: callouts
      ? t("{n} zamanlanmış iş bu sandbox'ta çalışacak; {callouts} tanesinin adı entegrasyon / gönderim çağrıştırıyor.", { n: rows.length, callouts })
      : t("{n} zamanlanmış iş bu sandbox'ta çalışacak.", { n: rows.length }),
  };
}

// --- Users / personal data -------------------------------------------------------------------------

const REAL_EMAIL = "Email != null AND (NOT Email LIKE '%.invalid')";
export const REAL_USER_WHERE = `IsActive = true AND UserType = 'Standard' AND ${REAL_EMAIL}`;
export const REAL_USER_COUNT_QUERY = `SELECT COUNT() FROM User WHERE ${REAL_USER_WHERE}`;
export const REAL_USER_SAMPLE_QUERY = `SELECT Id, Name, Username, Email, Profile.Name, LastLoginDate FROM User WHERE ${REAL_USER_WHERE} ORDER BY LastLoginDate DESC NULLS LAST LIMIT 10`;

/** Users excluding the current one: the user who creates / refreshes a sandbox keeps a real address. */
export function usersCheck(count, { currentUserId = '' } = {}, sample = []) {
  const id15 = (id) => String(id ?? '').slice(0, 15);
  const meIncluded = sample.some((u) => currentUserId && id15(u.Id) === id15(currentUserId));
  const others = Math.max(0, count - (meIncluded ? 1 : 0));
  if (!count) return { level: 'ok', summary: t('Aktif kullanıcıların e-postaları .invalid ile bitiyor.') };
  if (!others) return { level: 'ok', summary: t('Gerçek e-postası olan tek kullanıcı sizsiniz (sandbox\'ı oluşturan kullanıcının adresi değişmez).') };
  return {
    level: others > 2 ? 'fail' : 'warn',
    summary: meIncluded
      ? t("{n} aktif kullanıcının e-postası gerçek (.invalid değil), siz dahil. Bu kişilere sandbox'tan e-posta gidebilir.", { n: count })
      : t("{n} aktif kullanıcının e-postası gerçek (.invalid değil). Bu kişilere sandbox'tan e-posta gidebilir.", { n: count }),
  };
}

/** COUNT() queries for unmasked personal data on Contact and Lead. */
export function personalDataQueries() {
  const out = [];
  for (const obj of ['Contact', 'Lead']) {
    out.push({ obj, field: 'Email', label: t('{obj} e-posta', { obj }), soql: `SELECT COUNT() FROM ${obj} WHERE ${REAL_EMAIL}` });
    out.push({ obj, field: 'Phone', label: t('{obj} telefon', { obj }), soql: `SELECT COUNT() FROM ${obj} WHERE Phone != null` });
  }
  return out;
}

/** results: [{obj, field, label, count|null, error?}] */
export function personalDataCheck(results) {
  const ok = results.filter((r) => Number.isFinite(r.count));
  if (!ok.length) return { level: 'manual', summary: t('Sayımlar alınamadı.') };
  const emails = ok.filter((r) => r.field === 'Email').reduce((s, r) => s + r.count, 0);
  const phones = ok.filter((r) => r.field === 'Phone').reduce((s, r) => s + r.count, 0);
  if (!emails && !phones) return { level: 'ok', summary: t('Contact/Lead kayıtlarında gerçek e-posta ya da telefon yok.') };
  const p = { emails: emails.toLocaleString(locale()), phones: phones.toLocaleString(locale()) };
  let summary;
  if (emails && phones) summary = t('{emails} kayıtta .invalid olmayan e-posta, {phones} kayıtta telefon var; veriler maskelenmemiş görünüyor.', p);
  else if (emails) summary = t('{emails} kayıtta .invalid olmayan e-posta var; veriler maskelenmemiş görünüyor.', p);
  else summary = t('{phones} kayıtta telefon var; veriler maskelenmemiş görünüyor.', p);
  return { level: emails ? 'fail' : 'warn', summary };
}

/** E-mail deliverability is not exposed by the REST / Tooling API: always a manual check. */
export function deliverabilityCheck() {
  return {
    level: 'manual',
    summary: t('E-posta teslim ayarı (Access level) API ile okunamıyor. Yeni sandbox\'larda varsayılan "System email only"dir; gerçek kullanıcılara e-posta gitmemesi için "No access" ya da "System email only" olduğunu Setup\'ta kontrol edin.'),
  };
}

// --- Outbound messages -------------------------------------------------------------------------------

export const OUTBOUND_LIST_QUERY = 'SELECT Id, Name, EntityDefinitionId, NamespacePrefix FROM WorkflowOutboundMessage ORDER BY Name LIMIT 200';
export const OUTBOUND_DETAIL_MAX = 25;

/** Outbound message endpoint from its Tooling Metadata. */
export function outboundFromMetadata(rec, meta) {
  return { id: rec.Id, name: rec.Name, endpointUrl: meta?.endpointUrl ?? '' };
}

/** Summary counts per level over checks: {fail, warn, manual, ok}. */
export function levelCounts(checks) {
  const out = { fail: 0, warn: 0, manual: 0, ok: 0 };
  for (const c of checks) if (out[c.level] !== undefined) out[c.level]++;
  return out;
}
