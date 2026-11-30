// Opens SF Toolkit pages for the in-page panel and answers its API calls
// (content scripts can't call the Salesforce API with the session themselves).
import { SalesforceClient, getSession, listSessions } from './lib/sfApi.js';
import { openLoginAs } from './lib/loginAs.js';
import { dataWrite } from './lib/toolingWrite.js';
import { checkUpdate, updateBody, resultError } from './lib/recordEdit.js';
import { componentInfo, compareComponents, changedBetween } from './lib/changeSet.js';
import { missingDependencies } from './lib/csDependencies.js';
import { classicTemplates } from './lib/emailTemplates.js';
import { flowEmailAlerts } from './lib/flowEmailAlerts.js';
import { loadSource, SOURCE_NAMES } from './lib/quickSearch.js';
import { SHORTCUT_SETTINGS_URL, SHORTCUTS } from './lib/shortcuts.js';
import { loadLang, watchLang } from './i18n/store.js';
import { t } from './i18n/index.js';

// Messages built here (errors, checks) follow the UI language chosen by the user.
const langReady = loadLang().catch(() => null);
watchLang();

// Read-only client methods the panel may call.
const READ_METHODS = new Set(['query', 'describeGlobal', 'describe', 'orgInfo', 'currentUser', 'limits', 'getRecord', 'sobjectForId', 'pageStructure', 'flexiPageMetadata', 'recordLayout', 'toolingQuery', 'toolingRecord', 'clearCache', 'picklistValues']);

const clients = new Map();
async function clientFor(host) {
  if (!clients.has(host)) clients.set(host, getSession(host).then((s) => new SalesforceClient(s)));
  return clients.get(host).catch((err) => { clients.delete(host); throw err; });
}

/** Logged-in orgs with names, for the change set target picker. */
async function orgList(host) {
  const [current, sessions] = await Promise.all([getSession(host).catch(() => null), listSessions()]);
  return Promise.all(sessions.map(async (s) => {
    const org = await (await clientFor(s.apiHost)).orgInfo().catch(() => null);
    return { apiHost: s.apiHost, orgId: s.orgId, name: org?.Name ?? null, isSandbox: Boolean(org?.IsSandbox), current: s.orgId === current?.orgId };
  }));
}

async function handle(msg, host, tab) {
  switch (msg?.type) {
    case 'open': {
      const qs = new URLSearchParams(msg.params ?? {}).toString();
      const url = chrome.runtime.getURL(`src/app.html?host=${encodeURIComponent(host)}#/${msg.route}${qs ? `?${qs}` : ''}`);
      await chrome.tabs.create({ url, index: tab.index + 1 });
      return null;
    }
    case 'api': {
      if (!READ_METHODS.has(msg.method)) throw new Error(t('İzin verilmeyen işlem: {method}', { method: msg.method }));
      const client = await clientFor(host);
      // Only the first argument for query (no tooling/all options from the page).
      const args = msg.method === 'query' ? msg.args.slice(0, 1) : msg.args;
      return client[msg.method](...args).catch((err) => { clients.delete(host); throw err; });
    }
    case 'orgs':
      return orgList(host);
    case 'changeSet': {
      // Read-only: queries the page's org and, for compare, another logged-in org.
      const source = await clientFor(host);
      if (msg.action === 'info') return componentInfo(source, msg.ids);
      if (msg.action === 'emailTemplates') return classicTemplates(source);
      if (msg.action === 'changed') return changedBetween(source, { from: msg.from, to: msg.to });
      if (msg.action === 'dependencies') return missingDependencies(source, (msg.ids ?? []).map(String));
      if (msg.action === 'compare') {
        const target = (await listSessions()).find((s) => s.apiHost === msg.target);
        if (!target) throw new Error(t('Hedef org oturumu bulunamadı. O org\'a bu tarayıcıda giriş yapın.'));
        return compareComponents(source, await clientFor(target.apiHost), msg.items);
      }
      throw new Error(t('Bilinmeyen işlem'));
    }
    case 'quickSearch':
      // Read-only: the in-page palette's sources (describeGlobal + SOQL/Tooling SELECTs, GET only).
      if (!SOURCE_NAMES.includes(msg.source)) throw new Error('Bilinmeyen kaynak');
      return loadSource(await clientFor(host), msg.source, msg.arg == null ? undefined : String(msg.arg));
    case 'commands':
      return chrome.commands.getAll();
    case 'openShortcutSettings':
      await chrome.tabs.create({ url: SHORTCUT_SETTINGS_URL, index: tab.index + 1 });
      return null;
    case 'relayShortcut':
      // A shortcut pressed inside a Setup iframe: hand it to the top frame's panel.
      if (!SHORTCUTS.some((s) => s.id === msg.id)) throw new Error(t('Bilinmeyen kısayol'));
      await chrome.tabs.sendMessage(tab.id, { type: 'sf-toolkit:command', command: 'shortcut', id: msg.id }, { frameId: 0 });
      return null;
    case 'flowEmailAlerts':
      // Read-only: the open flow's email alert actions and their templates (Flow Builder button).
      return flowEmailAlerts(await clientFor(host), String(msg.flowId ?? ''));
    case 'recordUpdate': {
      // İstisna 10: one record's changed fields, confirmed in the panel (diff + org). Re-checked
      // here against a fresh describe and the record's current SystemModstamp before the PATCH.
      const client = await clientFor(host);
      client.clearCache();
      const req = { sobject: String(msg.sobject ?? ''), id: String(msg.id ?? ''), values: msg.values ?? {}, loadedStamp: msg.loadedStamp };
      const [describe, current] = await Promise.all([
        client.describe(req.sobject).catch(() => null),
        client.getRecord(req.sobject, req.id).catch(() => null),
      ]);
      const problem = checkUpdate(req, describe, current);
      if (problem) throw new Error(problem);
      const err = resultError(await dataWrite(client, 'PATCH', 'composite/sobjects', updateBody(req.sobject, req.id, req.values)));
      if (err) throw new Error(err);
      return true;
    }
    case 'loginAs':
      // Confirmed in the panel (org, user, prod warning) before this message is sent.
      await openLoginAs(await getSession(host), msg.userId, { incognito: msg.incognito });
      return null;
    default:
      throw new Error(t('Bilinmeyen mesaj'));
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!sender.tab?.url) return;
  langReady.then(() => handle(msg, new URL(sender.tab.url).host, sender.tab)).then((result) => reply({ result }), (err) => reply({ error: err.message }));
  return true;
});

// --- Keyboard commands (manifest "commands", remappable at chrome://extensions/shortcuts) ------
// Salesforce tab → its content script (panel, palette); SF Toolkit app tab → the app page;
// anything else (or a Salesforce tab still loading) → open the app, with the palette if asked.
const SF_PAGE = /^https:\/\/[^/]+\.(lightning\.force\.com|my\.salesforce\.com|my\.salesforce-setup\.com)\//;

chrome.commands.onCommand.addListener(async (command, tab) => {
  tab ??= (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab?.id) return;
  const msg = { type: 'sf-toolkit:command', command };
  if (SF_PAGE.test(tab.url ?? '')) {
    try {
      if (await chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 })) return;
    } catch { /* no content script yet (page loading, or extension just reloaded) */ }
  }
  const handled = await chrome.runtime.sendMessage({ ...msg, tabId: tab.id }).catch(() => false);
  if (handled) return;
  const qs = new URLSearchParams();
  if (SF_PAGE.test(tab.url ?? '')) qs.set('host', new URL(tab.url).host);
  if (command === 'open-palette') qs.set('palette', '1');
  if (command === 'show-shortcuts') qs.set('help', '1');
  await chrome.tabs.create({ url: chrome.runtime.getURL(`src/app.html${qs.size ? `?${qs}` : ''}`), index: tab.index + 1 });
});
