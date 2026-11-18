// Opens SF Toolkit pages for the in-page panel and answers its API calls
// (content scripts can't call the Salesforce API with the session themselves).
import { SalesforceClient, getSession, listSessions } from './lib/sfApi.js';
import { openLoginAs } from './lib/loginAs.js';
import { componentInfo, compareComponents, changedBetween } from './lib/changeSet.js';
import { classicTemplates } from './lib/emailTemplates.js';
import { flowEmailAlerts } from './lib/flowEmailAlerts.js';

// Read-only client methods the panel may call.
const READ_METHODS = new Set(['query', 'describeGlobal', 'describe', 'orgInfo', 'currentUser', 'limits', 'getRecord', 'sobjectForId', 'pageStructure', 'flexiPageMetadata', 'recordLayout']);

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
      if (!READ_METHODS.has(msg.method)) throw new Error(`İzin verilmeyen işlem: ${msg.method}`);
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
      if (msg.action === 'compare') {
        const target = (await listSessions()).find((s) => s.apiHost === msg.target);
        if (!target) throw new Error('Hedef org oturumu bulunamadı. O org\'a bu tarayıcıda giriş yapın.');
        return compareComponents(source, await clientFor(target.apiHost), msg.items);
      }
      throw new Error('Bilinmeyen işlem');
    }
    case 'flowEmailAlerts':
      // Read-only: the open flow's email alert actions and their templates (Flow Builder button).
      return flowEmailAlerts(await clientFor(host), String(msg.flowId ?? ''));
    case 'loginAs':
      // Confirmed in the panel (org, user, prod warning) before this message is sent.
      await openLoginAs(await getSession(host), msg.userId, { incognito: msg.incognito });
      return null;
    default:
      throw new Error('Bilinmeyen mesaj');
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!sender.tab?.url) return;
  handle(msg, new URL(sender.tab.url).host, sender.tab).then((result) => reply({ result }), (err) => reply({ error: err.message }));
  return true;
});
