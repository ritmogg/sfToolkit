// Salesforce REST/Tooling API access using the browser's existing Salesforce sessions.
// Read-only by design: the client only issues GET requests.

import { t } from '../i18n/index.js';

export const API_VERSION = 'v62.0';

/** Cached responses are re-fetched after this long (Setup edits must show up). */
export const CACHE_TTL_MS = 60 * 1000;
/** Keys whose data cannot change: debug log bodies by Id, the org, the session user. */
const PERMANENT_KEY = /^(log:.+|org|user)$/;

const API_HOST_RE = /\.(my\.salesforce\.com|my\.salesforce\.mil|cloudforce\.com|salesforce\.com)$/;
const NON_API_HOST_RE = /(\.(lightning\.force\.com|visualforce\.com|salesforce-setup\.com))$|^(login|test)\.salesforce\.com$/;

export function isSalesforceHost(host) {
  return /\.(force\.com|salesforce\.com|salesforce-setup\.com|cloudforce\.com|salesforce\.mil)$/.test(host);
}

// acme.lightning.force.com / acme.my.salesforce-setup.com -> acme.my.salesforce.com
export function toApiHost(host) {
  return host
    .replace(/\.lightning\.force\.com$/, '.my.salesforce.com')
    .replace(/\.my\.salesforce-setup\.com$/, '.my.salesforce.com');
}

// Flow version (301) and FlowDefinition (300) ids embedded anywhere in a URL.
export function extractFlowId(url) {
  const decoded = decodeURIComponent(decodeURIComponent(url));
  const m = decoded.match(/(?:flowId=|\/)(30[01][A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)\b/);
  return m ? m[1] : null;
}

// Record id from Lightning (/lightning/r/Account/001.../view) or Classic (/001...) URLs.
export function extractRecordId(url) {
  const u = new URL(url);
  const m = u.pathname.match(/\/lightning\/r\/(?:\w+\/)?([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/)
    ?? u.pathname.match(/^\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)$/);
  return m ? m[1] : null;
}

const cleanDomain = (d) => d.replace(/^\./, '');

/** Every org the browser is logged in to, one API-capable session per org. */
export async function listSessions() {
  const all = await chrome.cookies.getAll({ name: 'sid', secure: true });
  const byOrg = new Map();
  for (const c of all) {
    const host = cleanDomain(c.domain);
    if (!API_HOST_RE.test(host) || NON_API_HOST_RE.test(host)) continue;
    const orgId = c.value.split('!')[0];
    const prev = byOrg.get(orgId);
    // Prefer My Domain hosts over legacy instance hosts.
    if (!prev || (/\.my\./.test(host) && !/\.my\./.test(prev.apiHost))) byOrg.set(orgId, { orgId, apiHost: host, sid: c.value });
  }
  return [...byOrg.values()];
}

/** Finds an API-capable session for the org the given page host belongs to. */
export async function getSession(host) {
  const pageCookie = await chrome.cookies.get({ url: `https://${host}`, name: 'sid' });
  if (pageCookie && API_HOST_RE.test(host) && !NON_API_HOST_RE.test(host)) {
    return { orgId: pageCookie.value.split('!')[0], apiHost: host, sid: pageCookie.value };
  }
  const orgId = pageCookie?.value.split('!')[0];
  const sessions = await listSessions();
  const mapped = toApiHost(host);
  const match = sessions.find((s) => s.apiHost === mapped) ?? (orgId && sessions.find((s) => s.orgId === orgId));
  if (!match) throw new Error(t('Salesforce oturumu bulunamadı. Org\'a giriş yapıp sayfayı yenileyin.'));
  return match;
}

export class SalesforceClient {
  /** @param {{apiHost: string, sid: string, base?: string}} session */
  constructor({ apiHost, sid, base }) {
    this.apiHost = apiHost;
    this.base = base ?? `https://${apiHost}`;
    this.sid = sid;
    this.cache = new Map();
  }

  static async forHost(host) {
    return new SalesforceClient(await getSession(host));
  }

  /** Link that opens a record or setup page in this org (My Domain redirects to Lightning). */
  orgUrl(path) {
    return `https://${this.apiHost}${path}`;
  }

  async request(path) {
    const url = /^https?:/.test(path) ? path : this.base + path;
    // Salesforce answers browser requests with `Cache-Control: private`, so Chrome's HTTP cache
    // would serve stale records/metadata after an edit; caching is done by `cached()` instead.
    const res = await fetch(url, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${this.sid}`, Accept: 'application/json' },
    });
    if (res.status === 401) throw new Error(t('Oturum süresi dolmuş. Bu org\'un Salesforce sekmesini yenileyip tekrar deneyin.'));
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const err = new Error(body?.[0]?.message ?? t('Salesforce API hatası ({status})', { status: res.status }));
      err.status = res.status;
      err.code = body?.[0]?.errorCode;
      throw err;
    }
    return res.json();
  }

  /** GET returning text (e.g. ApexLog bodies). */
  async requestText(path) {
    const res = await fetch(this.base + path, { cache: 'no-store', headers: { Authorization: `Bearer ${this.sid}` } });
    if (res.status === 401) throw new Error(t('Oturum süresi dolmuş. Bu org\'un Salesforce sekmesini yenileyip tekrar deneyin.'));
    if (!res.ok) throw new Error(t('Salesforce API hatası ({status})', { status: res.status }));
    return res.text();
  }

  /** Page layout (via UI API), record type and record FlexiPages of an object. */
  async pageStructure(sobject, recordTypeId) {
    const rt = recordTypeId || '012000000000000AAA';
    const [layout, pages, recordType] = await Promise.all([
      this.rest(`/ui-api/layout/${encodeURIComponent(sobject)}?layoutType=Full&mode=View&recordTypeId=${rt}`).catch(() => null),
      this.toolingQuery(`SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, LastModifiedDate FROM FlexiPage
        WHERE EntityDefinition.QualifiedApiName = '${escapeSoql(sobject)}' AND Type = 'RecordPage' ORDER BY MasterLabel`).catch(() => []),
      rt === '012000000000000AAA' ? null : this.query(`SELECT Id, Name, DeveloperName FROM RecordType WHERE Id = '${escapeSoql(rt)}'`).then((r) => r[0] ?? null).catch(() => null),
    ]);
    let layoutInfo = null;
    if (layout?.id) {
      const [row] = await this.toolingQuery(`SELECT Id, Name, LastModifiedDate FROM Layout WHERE Id = '${escapeSoql(layout.id)}'`).catch(() => []);
      layoutInfo = row ?? { Id: layout.id, Name: null };
    }
    return { layout: layoutInfo, recordTypeId: rt, recordType, pages };
  }

  /** The page layout this record is shown with (record type and profile already applied). */
  async recordLayout(recordId) {
    const ui = await this.rest(`/ui-api/record-ui/${encodeURIComponent(recordId)}?layoutTypes=Full&modes=View`);
    const byType = Object.values(ui.layouts ?? {})[0] ?? {};
    return Object.values(byType)[0]?.Full?.View ?? null;
  }

  flexiPageMetadata(id) {
    return this.cached(`flexipage:${id}`, () => this.toolingRecord('FlexiPage', id).then((r) => r.Metadata));
  }

  listLogs(limit = 100) {
    return this.query(`SELECT Id, LogUserId, LogUser.Name, Operation, Request, Status, LogLength, StartTime, DurationMilliseconds, Application, Location
      FROM ApexLog ORDER BY StartTime DESC LIMIT ${Number(limit)}`);
  }

  logBody(id) {
    return this.cached(`log:${id}`, () => this.requestText(`/services/data/${API_VERSION}/sobjects/ApexLog/${id}/Body`));
  }

  /**
   * Memoised GET. Entries expire after CACHE_TTL_MS so changes made in Setup (fields,
   * picklists, flows…) show up without reloading; immutable data (PERMANENT_KEY) stays.
   */
  cached(key, fn, now = Date.now()) {
    const hit = this.cache.get(key);
    if (hit && (PERMANENT_KEY.test(key) || now - hit.at < CACHE_TTL_MS)) return hit.p;
    const p = fn();
    const entry = { p, at: now };
    p.catch(() => { if (this.cache.get(key) === entry) this.cache.delete(key); });
    this.cache.set(key, entry);
    return p;
  }

  /** Drops every cached response (panel "Yenile"). Does not touch the org. */
  clearCache() {
    this.cache.clear();
    return true;
  }

  async rest(path) {
    return this.request(`/services/data/${API_VERSION}${path}`);
  }

  /** Runs a SOQL query, following nextRecordsUrl. */
  async query(soql, { tooling = false, all = false, onPage } = {}) {
    const endpoint = tooling ? 'tooling/query' : all ? 'queryAll' : 'query';
    let page = await this.rest(`/${endpoint}/?q=${encodeURIComponent(soql)}`);
    const records = [...page.records];
    onPage?.(records.length, page.totalSize);
    while (page.nextRecordsUrl) {
      page = await this.request(page.nextRecordsUrl);
      records.push(...page.records);
      onPage?.(records.length, page.totalSize);
    }
    return records;
  }

  toolingQuery(soql) {
    return this.query(soql, { tooling: true });
  }

  /** Query plan (GET ?explain=): how Salesforce would run the SOQL; nothing is executed. */
  explain(soql) {
    return this.rest(`/query/?explain=${encodeURIComponent(soql)}`);
  }

  orgInfo() {
    return this.cached('org', async () => {
      const [org] = await this.query('SELECT Id, Name, IsSandbox, OrganizationType, InstanceName FROM Organization');
      return org;
    });
  }

  currentUser() {
    return this.cached('user', () => this.request('/services/oauth2/userinfo').catch(() => null));
  }

  describeGlobal(tooling = false) {
    const base = tooling ? '/tooling/sobjects/' : '/sobjects/';
    return this.cached(`describeGlobal:${tooling}`, () => this.rest(base).then((r) => r.sobjects));
  }

  describe(sobject, tooling = false) {
    const base = tooling ? '/tooling/sobjects/' : '/sobjects/';
    return this.cached(`describe:${tooling}:${sobject}`, () => this.rest(`${base}${sobject}/describe/`));
  }

  async sobjectForId(id) {
    const prefix = id.slice(0, 3);
    const objects = await this.describeGlobal();
    return objects.find((o) => o.keyPrefix === prefix)?.name ?? null;
  }

  getRecord(sobject, id) {
    return this.rest(`/sobjects/${sobject}/${id}`);
  }

  /** Picklist values (with dependencies) for one record type, as Lightning shows them. */
  picklistValues(sobject, recordTypeId) {
    if (!/^\w+$/.test(sobject) || !/^012[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/.test(recordTypeId)) return Promise.reject(new Error(t('Geçersiz nesne ya da kayıt tipi.')));
    return this.cached(`picklists:${sobject}:${recordTypeId}`, () => this.rest(`/ui-api/object-info/${sobject}/picklist-values/${recordTypeId}`));
  }

  limits() {
    return this.rest('/limits/');
  }

  // --- Flows -------------------------------------------------------------

  async resolveDefinitionId(id) {
    if (id.startsWith('300')) return id;
    const [flow] = await this.toolingQuery(`SELECT DefinitionId FROM Flow WHERE Id = '${escapeSoql(id)}'`);
    if (!flow) throw new Error(t('Flow versiyonu bulunamadı.'));
    return flow.DefinitionId;
  }

  async getDefinition(definitionId) {
    const [def] = await this.toolingQuery(
      `SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, ActiveVersionId, LatestVersionId
       FROM FlowDefinition WHERE Id = '${escapeSoql(definitionId)}'`,
    );
    if (!def) throw new Error(t('Flow tanımı bulunamadı.'));
    return def;
  }

  async findDefinitionByName(developerName) {
    const [def] = await this.toolingQuery(
      `SELECT Id FROM FlowDefinition WHERE DeveloperName = '${escapeSoql(developerName)}'`,
    );
    return def?.Id ?? null;
  }

  listVersions(definitionId) {
    return this.toolingQuery(
      `SELECT Id, VersionNumber, Status, Description, MasterLabel, ProcessType,
              LastModifiedDate, LastModifiedBy.Name, CreatedDate, CreatedBy.Name
       FROM Flow WHERE DefinitionId = '${escapeSoql(definitionId)}' ORDER BY VersionNumber DESC`,
    );
  }

  getFlowMetadata(versionId) {
    return this.cached(`flow:${versionId}`, () => this.toolingRecord('Flow', versionId).then((r) => r.Metadata));
  }

  toolingRecord(sobject, id) {
    return this.request(`/services/data/${API_VERSION}/tooling/sobjects/${sobject}/${id}`);
  }

  searchFlows(term) {
    const where = term
      ? `WHERE DeveloperName LIKE '%${escapeSoql(term).replace(/[%_]/g, '\\$&')}%'`
      : '';
    return this.toolingQuery(
      `SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, LatestVersion.VersionNumber, LatestVersion.MasterLabel,
              LatestVersion.ProcessType, ActiveVersion.VersionNumber, LastModifiedDate
       FROM FlowDefinition ${where} ORDER BY LastModifiedDate DESC LIMIT 200`,
    );
  }
}

export function escapeSoql(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** Runs async tasks with limited concurrency, preserving input order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
