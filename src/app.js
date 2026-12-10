import { SalesforceClient, listSessions, getSession } from './lib/sfApi.js';
import { h } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { envBadge, envOf, emptyState, errorBox } from './ui/components.js';
import { createPalette } from './ui/commandPalette.js';
import { loadSource, setupUrl } from './lib/quickSearch.js';
import { detectPlatform, shortcutFor, isTypingTarget, deepActiveElement, SHORTCUT_SETTINGS_URL } from './lib/shortcuts.js';
import { t, tk, getLang, LANGUAGES } from './i18n/index.js';
import { saveLang } from './i18n/store.js';

import home from './modules/home.js';
import query from './modules/query.js';
import record from './modules/record.js';
import flows from './modules/flows.js';
import flowDiff from './modules/flowDiff.js';
import perms from './modules/perms.js';
import orgCompare from './modules/orgCompare.js';
import limits from './modules/limits.js';
import api from './modules/api.js';
import users from './modules/users.js';
import formulas from './modules/formulas.js';
import logs from './modules/logs.js';
import dataImport from './modules/dataImport.js';
import flowCleanup from './modules/flowCleanup.js';
import flowErrors from './modules/flowErrors.js';
import whereUsed from './modules/whereUsed.js';
import unused from './modules/unused.js';
import auditTrail from './modules/auditTrail.js';
import automation from './modules/automation.js';
import access from './modules/access.js';
import health from './modules/health.js';
import jobs from './modules/jobs.js';
import permAssign from './modules/permAssign.js';
import labels from './modules/labels.js';
import seed from './modules/seed.js';
import sharing from './modules/sharing.js';
import changes from './modules/changes.js';
import deployCheck from './modules/deployCheck.js';
import recordCompare from './modules/recordCompare.js';
import picklists from './modules/picklists.js';
import errorFinder from './modules/errorFinder.js';
import coverage from './modules/coverage.js';
import snapshots from './modules/snapshots.js';
import refreshCheck from './modules/refreshCheck.js';
import emailPreview from './modules/emailPreview.js';
import similar from './modules/similar.js';
import permRisk from './modules/permRisk.js';
import userImpact from './modules/userImpact.js';
import hardcodedIds from './modules/hardcodedIds.js';
import apiVersions from './modules/apiVersions.js';
import fieldFill from './modules/fieldFill.js';

const MODULES = Object.fromEntries([home, query, record, recordCompare, similar, emailPreview, dataImport, seed, flows, flowDiff, flowCleanup, flowErrors, formulas, picklists, labels, automation, whereUsed, unused, access, permRisk, sharing, perms, orgCompare, changes, deployCheck, snapshots, limits, users, permAssign, auditTrail, health, refreshCheck, jobs, logs, coverage, errorFinder, api, userImpact, hardcodedIds, apiVersions, fieldFill].map((m) => [m.id, m]));
const NAV = [
  { title: null, items: ['home'] },
  { title: tk('Veri'), items: ['query', 'record', 'recordCompare', 'similar', 'dataImport', 'seed'] },
  { title: tk('Metadata'), items: ['flows', 'flowCleanup', 'flowErrors', 'formulas', 'picklists', 'labels', 'emailPreview', 'automation', 'whereUsed', 'unused', 'fieldFill'] },
  { title: tk('Karşılaştırma'), items: ['perms', 'orgCompare', 'changes', 'deployCheck', 'hardcodedIds', 'snapshots'] },
  { title: tk('Geliştirici'), items: ['logs', 'coverage', 'apiVersions', 'errorFinder', 'api'] },
  { title: tk('Org'), items: ['users', 'userImpact', 'permAssign', 'access', 'permRisk', 'sharing', 'auditTrail', 'health', 'refreshCheck', 'jobs', 'limits'] },
];

const search = new URLSearchParams(location.search);
const state = { sessions: [], current: null, cleanup: null, orgsLoaded: null };

boot().catch((err) => document.getElementById('view').replaceChildren(errorBox(err)));

async function boot() {
  renderLangSwitcher();
  const raw = search.has('dev') ? await (await fetch('/dev/sessions.json')).json() : await listSessions();
  state.sessions = raw.map((s) => ({ ...s, client: new SalesforceClient(s), org: null, error: null }));

  if (!state.sessions.length) {
    document.getElementById('view').replaceChildren(emptyState('cloud', t('Açık Salesforce oturumu yok'),
      t('Bu tarayıcıda bir Salesforce org\'una giriş yapın, ardından bu sayfayı yenileyin.')));
    return;
  }

  let apiHost = search.get('org');
  if (!apiHost && search.get('host') && !search.has('dev')) {
    apiHost = (await getSession(search.get('host')).catch(() => null))?.apiHost;
  }
  state.current = state.sessions.find((s) => s.apiHost === apiHost) ?? state.sessions[0];

  state.orgsLoaded = Promise.all(state.sessions.map(async (s) => {
    try {
      s.org = await s.client.orgInfo();
    } catch (err) {
      s.error = err;
    }
    renderSwitcher();
  })).then(() => state.sessions);

  renderNav();
  renderSwitcher();
  window.addEventListener('hashchange', route);
  route();
  setupPalette();
}

// --- Quick search (Mod+K) and keyboard shortcuts --------------------------------------------
function setupPalette() {
  const platform = detectPlatform();
  const ext = typeof chrome !== 'undefined' && chrome.storage?.local;
  const storage = ext
    ? { get: (k) => chrome.storage.local.get(k).then((r) => r[k]), set: (k, v) => chrome.storage.local.set({ [k]: v }) }
    : {
      get: async (k) => { try { return JSON.parse(localStorage.getItem(k) ?? 'null'); } catch { return null; } },
      set: async (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
    };
  const orgUrl = (path) => state.current.client.orgUrl(path);
  const palette = createPalette({
    mount: document.body,
    platform,
    scope: 'app',
    load: (name, arg) => loadSource(state.current.client, name, arg),
    storage,
    orgKey: () => state.current.apiHost,
    modules: NAV.flatMap((g) => g.items).filter((id) => id !== 'home').map((id) => MODULES[id]),
    context: () => ({ object: parseHash().params.get('obj') }),
    // Salesforce pages always open in a new tab: same-tab would leave the app.
    open: (t, { newTab }) => {
      if (t.url) return window.open(orgUrl(t.url), '_blank', 'noopener');
      if (newTab) return window.open(`${location.pathname}${location.search}${hashFor(t.route, t.params)}`, '_blank', 'noopener');
      location.hash = hashFor(t.route, t.params);
    },
    getCommands: ext && chrome.commands?.getAll ? () => chrome.commands.getAll() : null,
    openShortcutSettings: ext && chrome.tabs?.create ? () => chrome.tabs.create({ url: SHORTCUT_SETTINGS_URL }) : null,
  });
  const run = (id) => {
    if (id === 'palette') palette.toggle();
    else if (id === 'help') palette.help();
    else if (id === 'setup') window.open(orgUrl(setupUrl('SetupOneHome')), '_blank', 'noopener');
  };
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.repeat) return;
    if (palette.isOpen() && e.composedPath().includes(palette.element)) return; // the palette handles its own keys
    const typing = isTypingTarget(deepActiveElement());
    const s = shortcutFor(e, { platform, scope: 'app', typing });
    if (!s) return;
    e.preventDefault();
    e.stopPropagation();
    run(s.id);
  }, true);
  // Chrome commands (manifest "commands") arrive through the background worker.
  if (ext && chrome.runtime?.onMessage && chrome.tabs?.getCurrent) {
    chrome.tabs.getCurrent().then((tab) => chrome.runtime.onMessage.addListener((msg, sender, reply) => {
      if (msg?.type !== 'sf-toolkit:command' || msg.tabId !== tab?.id) return;
      // Panel toggle / open-app have nothing to do here; still answer so no new tab opens.
      run({ 'open-palette': 'palette', 'show-shortcuts': 'help' }[msg.command] ?? '');
      reply(true);
    })).catch(() => {});
  }
  if (search.has('palette')) palette.open();
  else if (search.has('help')) palette.help();
}

function parseHash() {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  return { id: MODULES[path] ? path : 'home', params: new URLSearchParams(qs ?? '') };
}

function hashFor(id, params = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return `#/${id}${qs ? `?${qs}` : ''}`;
}

function context(params) {
  return {
    session: state.current,
    client: state.current.client,
    params,
    modules: NAV.flatMap((g) => g.items).filter((id) => id !== 'home').map((id) => MODULES[id]),
    get orgs() { return state.sessions.filter((s) => !s.error); },
    loadOrgs: () => state.orgsLoaded.then((all) => all.filter((s) => !s.error)),
    clientFor: (apiHost) => state.sessions.find((s) => s.apiHost === apiHost)?.client ?? null,
    navigate: (id, p) => { location.hash = hashFor(id, p); },
    setParams: (p) => history.replaceState(null, '', hashFor(parseHash().id, p)),
  };
}

async function route() {
  const { id, params } = parseHash();
  const mod = MODULES[id];
  state.cleanup?.();
  state.cleanup = null;
  // A drawer belongs to the page that opened it (e.g. an import confirmation); never carry it over.
  document.querySelector('.drawer-backdrop')?.remove();
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('active', a.dataset.id === (mod.navParent ?? id));
  document.getElementById('pageTitle').textContent = t(mod.title);
  document.title = `${t(mod.title)} · SF Toolkit`;
  const view = document.getElementById('view');
  view.replaceChildren();
  view.scrollTop = 0;
  try {
    state.cleanup = (await mod.mount(view, context(params))) ?? null;
  } catch (err) {
    view.replaceChildren(errorBox(err, route));
  }
}

function renderNav() {
  const nav = document.getElementById('nav');
  nav.replaceChildren(...NAV.map((group) => h('div', { class: 'nav-group' },
    group.title ? h('div', { class: 'nav-title' }, t(group.title)) : null,
    group.items.map((id) => {
      const m = MODULES[id];
      return h('a', { href: hashFor(id), 'data-id': id }, icon(m.icon, 18), h('span', {}, t(m.title)));
    }))));
}

/** UI language picker in the app bar; the page reloads so every module is rebuilt in the new language. */
function renderLangSwitcher() {
  const select = h('select', {
    class: 'lang-select',
    'aria-label': 'Dil / Language',
    title: 'Dil / Language',
    onchange: (e) => saveLang(e.target.value).then(() => location.reload()),
  }, LANGUAGES.map((l) => h('option', { value: l.code, selected: l.code === getLang() }, l.label)));
  document.getElementById('langSwitcher').replaceChildren(icon('globe', 16), select);
}

function orgLine(s) {
  return h('span', { class: 'org-line' },
    s.org ? envBadge(s.org) : h('span', { class: 'env' }, s.error ? '!' : '…'),
    h('span', { class: 'org-name' }, s.org?.Name ?? (s.error ? t('Oturum kapalı') : t('Yükleniyor…'))),
    h('span', { class: 'org-host' }, s.apiHost.split('.')[0]));
}

function renderSwitcher() {
  const root = document.getElementById('orgSwitcher');
  const cur = state.current;
  document.getElementById('shell').dataset.env = cur.org ? envOf(cur.org) : '';
  const menu = h('div', { class: 'org-menu', hidden: true, role: 'menu' },
    h('div', { class: 'org-menu-title' }, t('Giriş yapılmış org\'lar ({n})', { n: state.sessions.length })),
    state.sessions.map((s) => h('button', {
      type: 'button',
      role: 'menuitemradio',
      'aria-checked': String(s === cur),
      class: s === cur ? 'current' : '',
      disabled: Boolean(s.error),
      title: s.error?.message ?? s.apiHost,
      onclick: () => switchOrg(s),
    }, orgLine(s), s === cur ? icon('check', 16) : null)));
  const trigger = h('button', {
    type: 'button',
    class: 'org-trigger',
    'aria-haspopup': 'menu',
    onclick: (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
    },
  }, orgLine(cur), icon('chevron', 14));
  root.replaceChildren(trigger, menu);
}

document.addEventListener('click', () => {
  const menu = document.querySelector('.org-menu');
  if (menu) menu.hidden = true;
});

function switchOrg(s) {
  state.current = s;
  const url = new URL(location.href);
  url.searchParams.set('org', s.apiHost);
  url.searchParams.delete('host');
  history.replaceState(null, '', url);
  renderSwitcher();
  route();
}
