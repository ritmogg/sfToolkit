// In-page side panel: the Inspector-style companion that lives on every Salesforce page.
// Loaded by content.js via dynamic import, rendered in a shadow root. All Salesforce
// calls go through the background worker (read-only allowlist) — except login-as,
// which is confirmed in the panel first.
import { flowAlertBox } from './flowAlerts.js';
import { automationView } from './automationView.js';
import { createLabelFinder } from './labelFinder.js';
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import * as data from './panelData.js';
import * as apiNames from './apiNames.js';
import * as pageInfo from './pageInfo.js';
import { ruleView } from './ruleView.js';
import { fieldWritersView } from './fieldWritersView.js';
import { pageWeightCard } from './pageWeightView.js';
import { userLensView } from './userLensView.js';
import * as fav from './faviconData.js';
import { drawIcon, getSetting, saveSetting } from './favicon.js';
import { userQuery, canLoginAs, profileSetupUrl, roleSetupUrl } from '../lib/users.js';
import { toApiHost } from '../lib/sfApi.js';
import * as edit from '../lib/recordEdit.js';
import { createPalette } from '../ui/commandPalette.js';
import { objectPageUrl, setupUrl } from '../lib/quickSearch.js';
import { detectPlatform, shortcutFor, comboLabel, isTypingTarget, deepActiveElement, SHORTCUTS } from '../lib/shortcuts.js';
import { t, tk, fmtNumber, getLang, LANGUAGES } from '../i18n/index.js';
import { loadLang, saveLang, watchLang } from '../i18n/store.js';

const TABS = [
  ['page', tk('Sayfa'), 'record'],
  ['objects', tk('Nesneler'), 'columns'],
  ['users', tk('Kullanıcılar'), 'user'],
  ['org', tk('Org'), 'cloud'],
];
const PLACEHOLDERS = {
  page: tk('Etiket, API adı veya değerle ara · ID yapıştır'),
  objects: tk('Nesne adı, etiket, prefix veya ID…'),
  users: tk('Ad, kullanıcı adı, e-posta, profil…'),
  org: tk('Kayıt ID yapıştır…'),
};
const TOOLS = [
  ['query', 'query', tk('Sorgu')],
  ['flows', 'flow', tk('Flow\'lar')],
  ['logs', 'bug', tk('Loglar')],
  ['perms', 'shield', tk('Yetkiler')],
  ['orgCompare', 'compare', tk('Org karş.')],
  ['limits', 'gauge', tk('Limitler')],
  ['api', 'code', 'REST'],
];
const STORE = { tab: 'sf-toolkit:tab', apiNames: 'sf-toolkit:apiNames', fieldMode: 'sf-toolkit:fieldMode', pageView: 'sf-toolkit:pageView', components: 'sf-toolkit:components' };

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

async function send(msg) {
  let res;
  try {
    res = await chrome.runtime.sendMessage(msg);
  } catch {
    throw new Error(t('Eklenti güncellendi; sayfayı yenileyin.'));
  }
  if (res?.error) throw new Error(res.error);
  return res?.result;
}
const api = (method, ...args) => send({ type: 'api', method, args });
const openApp = (route, params = {}) => send({ type: 'open', route, params });

// --- URL context (mirrors sfApi.extractFlowId / extractRecordId) ---------------
function decoded(url) {
  try { return decodeURIComponent(decodeURIComponent(url)); } catch { return url; }
}
const flowIdOf = (url) => decoded(url).match(/(?:flowId=|\/)(30[01][A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)\b/)?.[1] ?? null;
function recordIdOf(url) {
  const path = new URL(url).pathname;
  return (path.match(/\/lightning\/r\/(?:\w+\/)?([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/)
    ?? path.match(/^\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)$/))?.[1] ?? null;
}
const objectOf = (url) => new URL(url).pathname.match(/\/lightning\/(?:r|o)\/(\w+)\//)?.[1] ?? null;
/** Object of a record/list page or of an Object Manager page (/lightning/setup/ObjectManager/Account/…). */
const pageObjectOf = (url) => objectOf(url) ?? new URL(url).pathname.match(/\/lightning\/setup\/ObjectManager\/(?!home\b)(\w+)\//)?.[1] ?? null;
const PLATFORM = detectPlatform();
const comboOf = (id) => comboLabel(SHORTCUTS.find((s) => s.id === id).combo, PLATFORM);

export async function start() {
  await loadLang();
  const [css, paletteCss] = await Promise.all(['src/content/panel.css', 'src/ui/commandPalette.css']
    .map(async (path) => (await fetch(chrome.runtime.getURL(path))).text()));
  const host = h('div', { id: 'sf-toolkit-root' });
  const hostEl = host;
  const root = host.attachShadow({ mode: 'open' });
  root.append(h('style', {}, css), h('style', {}, paletteCss));
  document.documentElement.append(host);

  const state = {
    open: false,
    tab: TABS.some(([id]) => id === store.get(STORE.tab)) ? store.get(STORE.tab) : 'page',
    q: '',
    org: null,
    me: null,
    sobjects: null,
    records: new Map(), // recordId -> Promise<{describe, record}>
    edit: null, // {recordId, inputs, open:Set, stamp} while fields are being edited
    savedHint: null,
    picklistUi: new Map(), // `${sobject}:${recordTypeId}` → UI API picklistFieldValues (or null) // record Id just saved from the panel (offer a page reload)
    expanded: null,
    automation: null,
    confirm: null,
    inspect: [], // record ids opened from the panel (pasted id, lookup drill-down); last one is shown
    fieldMode: ['all', 'filled', 'custom'].includes(store.get(STORE.fieldMode)) ? store.get(STORE.fieldMode) : 'all',
    pageView: ['structure', 'user'].includes(store.get(STORE.pageView)) ? store.get(STORE.pageView) : 'fields',
    seq: 0,
    selection: '', // last text the user selected on the page (for the label finder)
    labelText: '',
  };
  const labelFinder = createLabelFinder(api);
  // Remember page selections; clicking into the panel must not lose them.
  document.addEventListener('selectionchange', () => {
    const text = String(document.getSelection() ?? '').replace(/\s+/g, ' ').trim();
    if (text && text.length <= 1000) state.selection = text;
  });

  // --- Shell ---------------------------------------------------------------
  const handle = h('button', { class: 'handle', onclick: () => toggle() },
    h('img', { src: chrome.runtime.getURL('icons/icon48.png'), alt: '', width: 20, height: 20 }));
  const orgName = h('strong', { class: 'org-name' }, 'SF Toolkit');
  const envPill = h('span', { class: 'env' }, '…');
  const hostLine = h('small', { class: 'host' }, location.host.replace(/\.(lightning\.force|my\.salesforce(-setup)?)\.com$/, ''));
  const input = h('input', { type: 'search', spellcheck: 'false', autocomplete: 'off' });
  const tabBar = h('nav', { class: 'tabs', role: 'tablist' });
  const goto = h('div', { class: 'goto-host' });
  const body = h('section', { class: 'body' });
  const toastEl = h('div', { class: 'toast', role: 'status' });

  const helpBtn = iconBtn('keyboard', '', () => palette.help());
  const appBtn = iconBtn('external', '', () => openApp('home'));
  const closeBtn = iconBtn('close', '', () => toggle(false));
  const paletteBtn = h('button', { class: 'palette-btn', type: 'button', onclick: () => palette.open() }, h('kbd', {}, comboOf('palette')));
  const footer = h('footer', {});
  const panel = h('aside', { class: 'panel', 'aria-label': 'SF Toolkit', 'aria-hidden': 'true' },
    h('header', {},
      h('img', { class: 'logo', src: chrome.runtime.getURL('icons/icon48.png'), alt: '', width: 30, height: 30 }),
      h('div', { class: 'org' }, h('div', { class: 'org-line' }, orgName, envPill), hostLine),
      helpBtn, appBtn, closeBtn),
    h('div', { class: 'search' }, icon('search', 16), input, paletteBtn),
    tabBar, goto, body,
    footer,
    toastEl);
  root.append(handle, panel);
  relabel();

  function iconBtn(ic, title, onclick) {
    return h('button', { class: 'icon-btn', title, 'aria-label': title, onclick }, icon(ic, 16));
  }

  /** Text of elements built once here; re-applied when the language changes (no page reload). */
  function relabel() {
    handle.title = t('SF Toolkit ({panel}) · Hızlı arama: {palette}', { panel: comboOf('panel'), palette: comboOf('palette') });
    handle.setAttribute('aria-label', t('SF Toolkit panelini aç'));
    input.setAttribute('aria-label', t('Ara'));
    input.placeholder = t(PLACEHOLDERS[state.tab]);
    const titled = (el, title) => { el.title = title; el.setAttribute('aria-label', title); };
    titled(helpBtn, t('Klavye kısayolları (?)'));
    titled(appBtn, t('Tam ekran uygulamada aç'));
    titled(closeBtn, t('Kapat (Esc · {key})', { key: comboOf('panel') }));
    paletteBtn.title = t('Hızlı arama: Setup sayfaları, nesneler, alanlar, flow\'lar, Apex, kullanıcılar');
    footer.replaceChildren(...TOOLS.map(([route, ic, label]) =>
      h('button', { class: 'tool', title: t('{label} — tam ekran', { label: t(label) }), onclick: () => openApp(route) }, icon(ic, 18), h('span', {}, t(label)))));
  }

  let toastTimer;
  function toast(text, tone = 'ok') {
    toastEl.textContent = text;
    toastEl.className = `toast show ${tone}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1800);
  }
  const copy = (text, label = text) => navigator.clipboard.writeText(text).then(() => toast(t('Kopyalandı: {label}', { label })));
  const go = (path, newTab) => (newTab ? window.open(path, '_blank') : location.assign(path));

  function toggle(force) {
    state.open = force ?? !state.open;
    panel.classList.toggle('open', state.open);
    panel.setAttribute('aria-hidden', String(!state.open));
    handle.classList.toggle('hidden', state.open);
    fieldsBtn?.classList.toggle('hidden', state.open);
    if (state.open) {
      // Lightning never reloads the page: re-read records so edits made meanwhile show up.
      state.records.clear();
      state.sobjects = null;
      state.savedHint = null;
      loadOrg();
      render();
      setTimeout(() => input.focus(), 180);
    }
  }

  function renderTabs() {
    tabBar.replaceChildren(...TABS.map(([id, label, ic]) => h('button', {
      role: 'tab', 'aria-selected': String(state.tab === id), class: state.tab === id ? 'active' : '',
      onclick: () => { state.tab = id; state.q = ''; input.value = ''; state.expanded = null; state.confirm = null; store.set(STORE.tab, id); render(); input.focus(); },
    }, icon(ic, 15), t(label))));
    input.placeholder = t(PLACEHOLDERS[state.tab]);
  }

  // --- Org header ------------------------------------------------------------
  let orgPromise = null;
  function loadOrg() {
    orgPromise ??= Promise.all([api('orgInfo'), api('currentUser').catch(() => null)]).then(([org, me]) => {
      state.org = org;
      state.me = me;
      const env = data.envOf(org);
      orgName.textContent = org?.Name ?? 'Salesforce';
      envPill.textContent = data.ENV_LABELS[env];
      envPill.className = `env ${env}`;
      panel.dataset.env = env;
    }).catch((err) => {
      orgPromise = null;
      envPill.textContent = '!';
      envPill.title = err.message;
    });
    return orgPromise;
  }

  // --- Go to record by id (any tab) -----------------------------------------
  async function renderGoto() {
    const id = state.q.trim();
    if (!data.looksLikeId(id)) return goto.replaceChildren();
    const mine = state.seq;
    const card = (objectName) => h('div', { class: 'goto' },
      h('span', { class: 'goto-icon' }, icon('record', 16)),
      h('span', { class: 'goto-text' }, h('strong', {}, objectName ?? t('Nesne aranıyor…')), h('small', {}, h('code', {}, id))),
      h('button', { class: 'btn small-auto', title: 'Shift+Enter', onclick: () => inspect(id, true) }, icon('columns', 15), t('Alanlar')),
      h('button', { class: 'btn primary small-auto', title: t('Enter: git · ⌘/Ctrl+Enter: yeni sekme'), onclick: (e) => go(`/${id}`, e.metaKey || e.ctrlKey) }, t('Git'), h('kbd', {}, '↵')));
    goto.replaceChildren(card(null));
    const name = await api('sobjectForId', id).catch(() => null);
    if (mine === state.seq) goto.replaceChildren(card(name ?? t('Bilinmeyen prefix')));
  }

  /** Shows a record's fields in the page tab without leaving the page. */
  function inspect(id, fresh = false) {
    state.inspect = fresh ? [id] : [...state.inspect, id];
    state.tab = 'page';
    store.set(STORE.tab, 'page');
    state.q = '';
    input.value = '';
    render();
    body.scrollTop = 0;
  }

  // --- Tabs ------------------------------------------------------------------
  function render() {
    state.seq++;
    renderTabs();
    renderGoto();
    // A pasted id is a "go to record" request; only the page tab keeps filtering by it.
    if (state.tab !== 'page' && data.looksLikeId(state.q.trim())) return body.replaceChildren();
    ({ page: renderPage, objects: renderObjects, users: renderUsers, org: renderOrg })[state.tab]();
  }

  const loading = (text = t('Yükleniyor…')) => h('div', { class: 'loading' }, h('span', { class: 'spinner' }), text);
  const errorBox = (err) => h('div', { class: 'error' }, icon('alert', 16), h('span', {}, err.message));
  const section = (title, ...kids) => h('div', { class: 'section' }, h('div', { class: 'section-title' }, title), kids);
  const chip = (label, onclick, ic) => h('button', { class: 'chip', onclick }, ic ? icon(ic, 14) : '', label);
  const shortcuts = () => section(t('Setup kısayolları'), h('div', { class: 'chips' },
    data.SETUP_SHORTCUTS.map(([label, path]) => chip(t(label), (e) => go(path, e.metaKey || e.ctrlKey)))));

  /** Runs an async render step, dropping the result if the user moved on. */
  async function step(fn) {
    const mine = state.seq;
    try {
      const nodes = await fn();
      if (mine === state.seq) body.replaceChildren(...[nodes].flat());
    } catch (err) {
      if (mine === state.seq) body.replaceChildren(errorBox(err));
    }
  }

  function renderPage() {
    const url = location.href;
    const inspected = state.inspect.at(-1);
    const flowId = !inspected && flowIdOf(url);
    const recordId = inspected ?? (!flowId && recordIdOf(url));
    if (flowId) {
      return body.replaceChildren(h('div', { class: 'hero' },
        h('div', { class: 'hero-kicker' }, 'Flow'),
        h('div', { class: 'hero-title' }, t('Açık flow')),
        h('code', { class: 'id', onclick: () => copy(flowId) }, flowId),
        h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => openApp('flowDiff', { id: flowId }) }, icon('compare', 16), t('Versiyonları karşılaştır')))),
      shortcuts());
    }
    if (!recordId) {
      return body.replaceChildren(h('div', { class: 'empty' }, icon('record', 22),
        h('strong', {}, t('Bu sayfada kayıt yok')),
        h('span', {}, t('Bir kayıt sayfasına git veya yukarıya bir ID yapıştır.'))), shortcuts());
    }
    if (!state.records.has(recordId)) {
      state.records.set(recordId, (async () => {
        const sobject = (!inspected && objectOf(url)) || await api('sobjectForId', recordId);
        if (!sobject) throw new Error(t('Bu ID\'nin nesnesi bulunamadı.'));
        const [describe, record] = await Promise.all([api('describe', sobject), api('getRecord', sobject, recordId)]);
        return { sobject, describe, record };
      })().catch((err) => { state.records.delete(recordId); throw err; }));
    }
    const nav = inspected ? h('div', { class: 'crumbs' },
      h('button', { class: 'chip', onclick: () => { state.inspect.pop(); render(); } }, icon('back', 14), state.inspect.length > 1 ? t('Geri') : t('Bu sayfaya dön')),
      state.inspect.length > 1 ? h('button', { class: 'chip ghost', onclick: () => { state.inspect = []; render(); } }, t('Bu sayfa')) : '') : '';
    body.replaceChildren(nav, loading(t('Kayıt alınıyor…')));
    step(async () => {
      const { sobject, describe, record } = await state.records.get(recordId);
      const rows = data.fieldRows(describe.fields, record, state.q, state.fieldMode);
      const counts = data.fieldCounts(describe.fields, record);
      const urls = data.objectUrls(sobject);
      const apiOn = store.get(STORE.apiNames) === '1';
      const onThisPage = !inspected;
      if (state.edit && state.edit.recordId !== record.Id) state.edit = null;
      const ec = editContext(sobject, describe, record);
      const setMode = (m) => { state.fieldMode = m; store.set(STORE.fieldMode, m); render(); };
      return [
        nav,
        onThisPage && state.savedHint === record.Id ? reloadHint() : '',
        h('div', { class: 'hero' },
          h('div', { class: 'hero-kicker' }, describe.label, ' · ', h('code', { onclick: () => copy(sobject) }, sobject)),
          h('div', { class: 'hero-title' }, data.recordTitle(describe, record)),
          h('code', { class: 'id', title: t('Kopyala'), onclick: () => copy(record.Id) }, record.Id, icon('copy', 13)),
          h('div', { class: 'actions' },
            onThisPage ? '' : h('button', { class: 'btn primary', onclick: (e) => go(`/${record.Id}`, e.metaKey || e.ctrlKey) }, icon('external', 16), t('Git')),
            h('button', { class: `btn${onThisPage ? ' primary' : ''}`, title: t('Tam ekran: düzenlenebilir tablo, dışa aktarma'), onclick: () => openApp('record', { id: record.Id }) }, icon('record', 16), t('Tam ekran')),
            h('button', { class: 'btn', onclick: () => openApp('query', { q: `SELECT Id, ${describe.fields.find((f) => f.nameField)?.name ?? 'Id'} FROM ${sobject} ORDER BY LastModifiedDate DESC LIMIT 50` }) }, icon('query', 16), t('Sorgula')),
            h('button', { class: 'btn', title: t('Validation rule ve formül alanları'), onclick: () => openApp('formulas', { obj: sobject }) }, icon('fx', 16), t('Formüller')),
            h('button', { class: 'btn', title: t('Kaydı ve alan tanımlarını org\'dan yeniden al'), onclick: async () => {
              state.records.delete(recordId);
              await api('clearCache').catch(() => null);
              render();
            } }, icon('history', 16), t('Yenile')),
            h('button', { class: 'btn icon-only corner', title: t('Object Manager\'da alanlar'), onclick: (e) => go(urls.fields, e.metaKey || e.ctrlKey) }, icon('external', 16)))),
        onThisPage ? h('div', { class: 'switch-card' },
          switchRow(t('Alan API adları'), t('Etiketlerin yanında rozet; tıklayınca kopyalanır'), apiOn, () => { store.set(STORE.apiNames, apiOn ? '0' : '1'); syncApiNames(); render(); }),
          switchRow(t('Bileşenleri işaretle'), t('Sayfadaki her Lightning bileşenini çerçeve ve adıyla göster'), overlayState.marking, () => { setMarking(!overlayState.marking); render(); })) : '',
        h('div', { class: 'view-switch' }, [['fields', t('Alanlar · {n}', { n: counts.all })], ['structure', t('Sayfa yapısı')], ['user', t('Kullanıcı gözüyle')]].map(([v, label]) =>
          h('button', { class: state.pageView === v ? 'active' : '', onclick: () => { state.pageView = v; store.set(STORE.pageView, v); render(); } }, label))),
        state.pageView === 'structure' ? structureView(sobject, record, onThisPage)
          : state.pageView === 'user' ? userLensView({ api, openApp, sobject, describe, record, root, go }) : h('div', { class: 'section' },
          h('div', { class: 'fields-bar' },
            h('div', { class: 'seg' }, [['all', t('Tümü')], ['filled', t('Dolu')], ['custom', t('Custom')]].map(([m, label]) =>
              h('button', { class: state.fieldMode === m ? 'active' : '', onclick: () => setMode(m) }, label, h('span', {}, counts[m])))),
            state.q.trim() && !data.looksLikeId(state.q.trim()) ? h('span', { class: 'match-count' }, t('{n} eşleşme', { n: rows.length })) : '',
            h('button', { class: 'icon-btn', title: t('Tüm alanları JSON olarak kopyala'), onclick: () => copy(JSON.stringify(record, null, 2), t('kaydın JSON\'u')) }, icon('copy', 15))),
          h('div', { class: 'fields' }, rows.length ? rows.map((r) => fieldRow(r, ec)) : h('div', { class: 'muted pad' }, t('Eşleşen alan yok.'))),
          ec.bar),
      ];
    });
  }

  /** Text with the current search term wrapped in <mark>. */
  const hl = (text) => data.highlightParts(text, state.q).map((p) => (typeof p === 'string' ? p : h('mark', {}, p.match)));

  function switchRow(title, sub, on, onclick) {
    return h('button', { class: 'switch-row', role: 'switch', 'aria-checked': String(on), onclick },
      h('span', {}, h('strong', {}, title), h('small', {}, sub)), h('i', { class: 'switch' }));
  }

  // --- Page structure: FlexiPage, page layout, components ---------------------------
  function structureView(sobject, record, onThisPage) {
    const host = h('div', { class: 'section' }, loading(t('Sayfa yapısı alınıyor…')));
    const mine = state.seq;
    (async () => {
      const scan = onThisPage ? scanPage() : null;
      const info = await api('pageStructure', sobject, record.RecordTypeId ?? null);
      const key = scan && pageInfo.flexipageKeyFromTag(scan.flexipageTag ?? '', sobject);
      const page = pageInfo.matchFlexiPage(info.pages, key);
      const meta = page ? await api('flexiPageMetadata', page.Id) : null;
      if (mine !== state.seq) return;
      const tree = meta ? pageInfo.componentTree(meta) : [];
      const nodes = pageInfo.flattenTree(tree);
      overlayState.labels = new Map(nodes.filter((n) => n.identifier).map((n) => [n.identifier, n.title ? `${n.label} · ${n.title}` : n.label]));
      const onScreen = new Set(scan?.components.map((el) => el.dataset.componentId) ?? []);
      const rt = info.recordType ? t('{name} kayıt tipi', { name: info.recordType.Name }) : t('Master kayıt tipi');

      const pageCard = h('div', { class: 'info-card' },
        h('div', { class: 'info-kicker' }, icon('columns', 14), t('Lightning sayfası')),
        page ? [
          h('strong', {}, page.MasterLabel),
          h('code', { class: 'muted-code', onclick: () => copy(page.DeveloperName) }, page.DeveloperName),
          meta?.template?.name ? h('small', {}, t('Şablon: {name}', { name: pageInfo.prettyComponent(meta.template.name) })) : '',
          h('div', { class: 'actions' }, h('button', { class: 'btn small-auto', onclick: (e) => go(pageInfo.appBuilderUrl(page.Id), e.metaKey || e.ctrlKey) }, icon('external', 14), t('App Builder\'da aç'))),
        ] : [
          h('strong', {}, onThisPage ? (scan?.flexipageTag ? t('Eşleşen FlexiPage bulunamadı') : t('Sistem varsayılan sayfası')) : t('Bu kayıt sayfada açık değil')),
          h('small', {}, onThisPage ? t('Bu kayıt için özel bir Lightning sayfası atanmamış olabilir.') : t('Hangi sayfanın kullanıldığını görmek için kayda gidin.')),
          info.pages.length ? h('small', {}, t('{object} için {n} kayıt sayfası var: {list}', { object: sobject, n: info.pages.length, list: info.pages.map((p) => p.MasterLabel).join(', ') })) : '',
        ]);
      const layoutCard = h('div', { class: 'info-card' },
        h('div', { class: 'info-kicker' }, icon('record', 14), t('Page layout')),
        info.layout ? [
          h('strong', {}, info.layout.Name ?? info.layout.Id),
          h('small', {}, t('{recordType} · kullanıcı profiline göre', { recordType: rt })),
          h('div', { class: 'actions' }, h('button', { class: 'btn small-auto', onclick: (e) => go(pageInfo.layoutUrl(sobject, info.layout.Id), e.metaKey || e.ctrlKey) }, icon('external', 14), t('Layout\'u aç'))),
        ] : [h('strong', {}, t('Alınamadı')), h('small', {}, t('UI API bu nesne için layout döndürmedi.'))]);

      const rows = [];
      const q = data.fold(state.q.trim());
      const hit = (n) => !q || [n.label, n.name, n.title, n.identifier].some((x) => data.fold(x).includes(q)) || n.children.some((g) => g.items.some(hit));
      const walk = (items, depth) => items.filter(hit).forEach((n) => {
        const visibleNow = n.identifier && onScreen.has(n.identifier);
        const ruleBox = n.hasRule ? ruleView(n.rule, record, depth, copy) : null;
        rows.push(h('div', {
          class: `comp-row${n.kind === 'field' ? ' field' : ''}${visibleNow ? ' live' : ''}`, style: `--d:${depth}`,
          onmouseenter: () => visibleNow && highlight(n.identifier), onmouseleave: () => highlight(null),
          onclick: () => visibleNow && reveal(n.identifier),
          title: visibleNow ? t('Sayfada göstermek için tıklayın') : n.kind === 'component' ? t('Şu an ekranda değil (başka sekmede ya da görünürlük kuralıyla gizli)') : '',
        },
          h('span', { class: `comp-dot${visibleNow ? ' on' : ''}` }),
          h('span', { class: 'comp-text' },
            h('strong', {}, hl(n.title && n.kind === 'component' && n.name === 'flexipage:tab' ? n.title : n.label),
              n.title && n.name !== 'flexipage:tab' ? h('em', {}, ' · ', hl(n.title)) : ''),
            h('code', {}, n.kind === 'field' ? [t('alan · '), hl(n.name)] : hl(n.name))),
          n.custom ? h('span', { class: 'tag custom' }, t('Özel')) : '',
          ruleBox ? h('button', {
            class: 'tag rule', type: 'button', title: t('Görünürlük kuralını göster'), 'aria-expanded': 'false',
            onclick: (e) => {
              e.stopPropagation();
              const open = ruleBox.hidden;
              ruleBox.hidden = !open;
              e.currentTarget.setAttribute('aria-expanded', String(open));
            },
          }, t('Kural'), icon('chevron', 10)) : ''));
        if (ruleBox) rows.push(ruleBox);
        n.children.forEach((g) => walk(g.items, depth + 1));
      });
      tree.forEach((region) => {
        if (tree.length > 1) rows.push(h('div', { class: 'comp-region' }, region.name));
        walk(region.items, 0);
      });
      const extra = scan ? scan.components.filter((el) => !overlayState.labels.has(el.dataset.componentId)) : [];
      extra.forEach((el) => rows.push(h('div', { class: 'comp-row live', style: '--d:0', onmouseenter: () => highlight(el.dataset.componentId), onmouseleave: () => highlight(null), onclick: () => reveal(el.dataset.componentId) },
        h('span', { class: 'comp-dot on' }), h('span', { class: 'comp-text' }, h('strong', {}, el.dataset.componentId), h('code', {}, t('sayfada (metadata dışı)'))))));

      host.replaceChildren(
        h('div', { class: 'info-grid' }, pageCard, layoutCard),
        pageWeightCard({ api, tree, layoutId: info.layout?.Id ?? null, recordId: record.Id, onThisPage, root }),
        h('div', { class: 'section-title' }, t('Bileşenler · {n}', { n: nodes.length || extra.length }), onScreen.size ? t(' · {n} ekranda', { n: onScreen.size }) : ''),
        rows.length ? h('div', { class: 'comps' }, rows) : h('div', { class: 'muted pad' }, t('Bileşen bulunamadı.')),
        onThisPage ? h('small', { class: 'muted hint' }, t('Yeşil nokta: şu an ekranda. Üzerine gelince sayfada vurgulanır.')) : '');
    })().catch((err) => { if (mine === state.seq) host.replaceChildren(errorBox(err)); });
    return host;
  }

  /** Visible Lightning DOM, including open shadow roots (content scripts see past synthetic shadow). */
  function scanPage() {
    const all = [];
    const walk = (r) => { for (const el of r.querySelectorAll('*')) { all.push(el); if (el.shadowRoot && el !== hostEl) walk(el.shadowRoot); } };
    walk(document.body);
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const fp = all.find((el) => el.localName.startsWith('forcegenerated-flexipage_') && shown(el));
    return {
      flexipageTag: fp?.localName ?? null,
      components: all.filter((el) => el.localName === 'flexipage-component2' && el.dataset.componentId && shown(el)),
    };
  }

  // --- Component overlay on the page -------------------------------------------------
  const overlay = h('div', { class: 'overlay', 'aria-hidden': 'true' });
  root.insertBefore(overlay, root.firstChild.nextSibling);
  const overlayState = { marking: store.get(STORE.components) === '1', hover: null, labels: new Map(), els: [], scanned: 0, timer: null };

  function paintOverlay() {
    if (!overlayState.marking && !overlayState.hover) return overlay.replaceChildren();
    if (Date.now() - overlayState.scanned > 1500) {
      overlayState.els = scanPage().components;
      overlayState.scanned = Date.now();
    }
    overlay.replaceChildren(...overlayState.els
      .filter((el) => overlayState.marking || el.dataset.componentId === overlayState.hover)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const id = el.dataset.componentId;
        return h('div', { class: `ov-box${id === overlayState.hover ? ' hover' : ''}`, style: `top:${r.top}px;left:${r.left}px;width:${r.width}px;height:${r.height}px` },
          h('span', { class: 'ov-label' }, overlayState.labels.get(id) ?? pageInfo.labelFromComponentId(id)));
      }));
  }
  let rafPending = false;
  const schedulePaint = () => { if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; paintOverlay(); }); } };
  window.addEventListener('scroll', schedulePaint, { capture: true, passive: true });
  window.addEventListener('resize', schedulePaint, { passive: true });

  function setMarking(on) {
    overlayState.marking = on;
    store.set(STORE.components, on ? '1' : '0');
    overlayState.scanned = 0;
    clearInterval(overlayState.timer);
    if (on) overlayState.timer = setInterval(schedulePaint, 700);
    schedulePaint();
  }
  function highlight(id) {
    overlayState.hover = id;
    overlayState.scanned = 0;
    schedulePaint();
  }
  function reveal(id) {
    const el = scanPage().components.find((c) => c.dataset.componentId === id);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    highlight(id);
    setTimeout(schedulePaint, 400);
  }
  if (overlayState.marking) setMarking(true);

  function fieldRow(r, ec) {
    const field = ec?.fields.get(r.name);
    if (field && ec.editing(r.name)) return editRow(r, field, ec);
    let value;
    if (r.ref) {
      value = h('div', { class: 'field-value ref' },
        h('button', { class: 'ref-link', title: t('{object} kaydının alanlarını göster', { object: r.refTo.join(', ') }), onclick: () => inspect(r.ref) },
          r.refTo.length === 1 ? h('span', { class: 'ref-type' }, r.refTo[0]) : '', h('code', {}, hl(r.ref)), icon('chevron', 13)),
        h('button', { class: 'icon-btn tiny', title: t('Kayda git'), onclick: (e) => go(`/${r.ref}`, e.metaKey || e.ctrlKey) }, icon('external', 13)),
        h('button', { class: 'icon-btn tiny', title: t('ID kopyala'), onclick: () => copy(r.ref) }, icon('copy', 13)));
    } else {
      value = h('div', { class: `field-value${r.value ? ' copyable' : ' none'}`, title: r.value ? `${r.value}\n\n${t('Kopyalamak için tıklayın')}` : '',
        onclick: () => r.value && copy(r.value, r.label) }, r.value ? hl(r.value) : '—');
    }
    const why = field ? edit.notEditableReason(field) : 'x';
    // "Bu alanı ne değiştiriyor?": flows, workflow, triggers and this record's history of the field.
    const writers = h('div', { class: 'fw-host', hidden: true });
    const writersBtn = field && !field.calculated && !field.autoNumber ? h('button', { class: 'icon-btn tiny edit-btn', title: t('Bu alanı ne değiştiriyor?'), 'aria-label': t('{label} alanını ne değiştiriyor?', { label: r.label }), 'aria-expanded': 'false',
      onclick: () => {
        writers.hidden = !writers.hidden;
        writersBtn.setAttribute('aria-expanded', String(!writers.hidden));
        writersBtn.classList.toggle('on', !writers.hidden);
        if (!writers.hidden && !writers.firstChild) fieldWritersView(writers, { api, sobject: ec.sobject, field, recordId: ec.record.Id, describe: ec.describe });
      } }, icon('bolt', 13)) : '';
    const row = h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label', title: r.type }, hl(r.label), r.custom ? h('span', { class: 'dot', title: t('Custom alan') }) : ''),
        h('span', { class: 'field-tools' },
          writersBtn,
          why ? '' : h('button', { class: 'icon-btn tiny edit-btn', title: t('Bu alanı düzenle'), 'aria-label': t('{label} alanını düzenle', { label: r.label }),
            onclick: async () => {
              if (edit.isPicklist(field)) await ec.loadPicklists();
              ec.start(r.name);
              const next = fieldRow(r, ec);
              row.replaceWith(next);
              next.querySelector('input:not([type=checkbox]), textarea, select, input')?.focus();
            } }, icon('edit', 13)),
          h('code', { class: 'api', title: t('{type} · API adını kopyala', { type: r.type }), onclick: () => copy(r.name) }, hl(r.name)))),
      value, writers);
    return row;
  }

  // --- Record edit (İstisna 10): pencil → input, changes collect in a save bar, confirm, one PATCH.
  function editContext(sobject, describe, record) {
    const uiKey = `${sobject}:${record.RecordTypeId || ''}`;
    const fields = new Map(describe.fields.map((f) => [f.name, f]));
    const ed = () => (state.edit ??= { recordId: record.Id, inputs: {}, open: new Set(), stamp: edit.recordStamp(record) });
    const bar = h('div', { class: 'edit-bar hidden' });
    const ec = {
      sobject, describe, fields, record, bar,
      editing: (name) => Boolean(state.edit?.open.has(name)),
      input: (name) => state.edit?.inputs[name],
      start(name) { const e = ed(); e.open.add(name); if (!(name in e.inputs)) e.inputs[name] = edit.toInput(fields.get(name), record[name]); updateBar(); },
      set(name, value) { ed().inputs[name] = value; updateBar(); refreshDependents(name); },
      cancel(name) { if (!state.edit) return; state.edit.open.delete(name); delete state.edit.inputs[name]; if (!state.edit.open.size) state.edit = null; updateBar(); refreshDependents(name); },
      changes: () => edit.buildChanges(describe.fields, record, state.edit?.inputs, allowed()),
      refresh: () => updateBar(),
      rows: new Map(), // field name → { r, el } of open edit rows (to redraw dependent picklists)
      /** UI API picklist values for this record's record type (null = use describe). */
      ui: state.picklistUi.get(uiKey) ?? null,
      async loadPicklists() {
        if (!state.picklistUi.has(uiKey)) {
          const res = await api('picklistValues', sobject, record.RecordTypeId || edit.MASTER_RECORD_TYPE).catch(() => null);
          state.picklistUi.set(uiKey, res?.picklistFieldValues ?? null);
        }
        ec.ui = state.picklistUi.get(uiKey);
      },
      /** Current value of a field: the edited input if open, else the record's. */
      valueOf(name) {
        const f = fields.get(name);
        if (!f || !(name in (state.edit?.inputs ?? {}))) return record[name] ?? null;
        const parsed = edit.parseInput(f, state.edit.inputs[name]);
        return parsed.error ? null : parsed.value;
      },
      optionsFor: (f) => edit.picklistOptions(f, ec.ui?.[f.name], f.controllerName ? ec.valueOf(f.controllerName) : null),
    };
    function allowed() {
      const out = {};
      const edited = state.edit?.inputs ?? {};
      for (const f of describe.fields) {
        // Open picklists, and dependents of a field being edited (their value may stop fitting).
        if (!edit.isPicklist(f) || !(f.name in edited || (f.controllerName && f.controllerName in edited))) continue;
        out[f.name] = ec.optionsFor(f).options.map((o) => o.value);
      }
      return out;
    }
    function refreshDependents(name) {
      for (const [dep, { r, el }] of ec.rows) {
        if (fields.get(dep)?.controllerName !== name || !el.isConnected) continue;
        const next = fieldRow(r, ec);
        el.replaceWith(next);
      }
    }
    function updateBar() {
      if (!state.edit?.open.size) { bar.classList.add('hidden'); return bar.replaceChildren(); }
      const { changes, errors } = ec.changes();
      bar.classList.remove('hidden');
      bar.replaceChildren(
        h('span', { class: 'edit-count' }, changes.length ? t('{n} değişiklik', { n: changes.length }) : t('Değişiklik yok'), errors.length ? h('span', { class: 'edit-err' }, t(' · {n} hatalı', { n: errors.length })) : ''),
        h('button', { class: 'btn ghost', onclick: () => { state.edit = null; render(); } }, t('Vazgeç')),
        h('button', { class: 'btn primary', disabled: !changes.length || errors.length > 0, onclick: () => confirmSave(sobject, record, ec) }, icon('check', 15), t('Kaydet')),
        // Errors of fields that aren't open (e.g. a dependent picklist) have no row to show them.
        ...errors.filter((e) => !state.edit.open.has(e.name)).map((e) => h('div', { class: 'edit-msg edit-bar-err' }, `${e.label}: ${e.error}`)));
    }
    updateBar();
    return ec;
  }

  function editRow(r, field, ec) {
    const err = h('div', { class: 'edit-msg' });
    const check = (value) => {
      const changed = value !== edit.toInput(field, ec.record[r.name]);
      const res = { error: ec.changes().errors.find((e) => e.name === r.name)?.error };
      err.textContent = res.error ?? '';
      row.classList.toggle('changed', changed && !res.error);
      row.classList.toggle('invalid', Boolean(res.error));
    };
    const onValue = (value) => { ec.set(r.name, value); check(value); };
    const keys = (e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } };
    const current = ec.input(r.name);
    const kind = edit.EDIT_TYPES[field.type];
    let control;
    if (kind === 'checkbox') {
      control = h('label', { class: 'edit-check' }, h('input', { type: 'checkbox', checked: current === true, onchange: (e) => onValue(e.target.checked), onkeydown: keys }), current === true ? t('Evet') : t('Hayır'));
      control.querySelector('input').addEventListener('change', (e) => { control.lastChild.textContent = e.target.checked ? t('Evet') : t('Hayır'); });
    } else if (edit.isPicklist(field)) {
      const { options, waitingFor } = ec.optionsFor(field);
      const optText = (v) => (v.label && v.label !== v.value ? `${v.label} (${v.value})` : v.value);
      const ctrl = field.controllerName ? ec.fields.get(field.controllerName) : null;
      const note = waitingFor ? t('Önce "{field}" alanına değer verin.', { field: ctrl?.label ?? waitingFor })
        : ctrl ? t('"{field}" değerine göre süzüldü.', { field: ctrl.label }) : '';
      if (field.type === 'picklist') {
        const known = options.some((v) => v.value === current);
        control = h('select', { class: 'edit-input', disabled: Boolean(waitingFor) && !current, onchange: (e) => onValue(e.target.value), onkeydown: keys },
          h('option', { value: '' }, t('— boş —')),
          current && !known ? h('option', { value: current }, t('{value} (geçerli değil)', { value: current })) : '',
          options.map((v) => h('option', { value: v.value }, optText(v))));
        control.value = current ?? '';
      } else {
        const picked = new Set(String(current ?? '').split(';').filter(Boolean));
        const extra = [...picked].filter((v) => !options.some((o) => o.value === v)).map((v) => ({ value: v, label: t('{value} (geçerli değil)', { value: v }) }));
        const all = [...options, ...extra];
        const sync = () => onValue(all.filter((o) => picked.has(o.value)).map((o) => o.value).join(';'));
        control = h('div', { class: 'edit-multi', onkeydown: keys }, all.length ? all.map((o) => h('label', {},
          h('input', { type: 'checkbox', checked: picked.has(o.value), onchange: (e) => { e.target.checked ? picked.add(o.value) : picked.delete(o.value); sync(); } }),
          h('span', {}, optText(o)))) : h('span', { class: 'muted' }, t('Seçilebilecek değer yok.')));
      }
      if (note) control = h('div', {}, control, h('div', { class: 'muted edit-note' }, note));
    } else if (kind === 'textarea') {
      control = h('textarea', { class: 'edit-input', rows: 3, oninput: (e) => onValue(e.target.value), onkeydown: keys });
      control.value = current ?? '';
    } else {
      const type = kind === 'date' || kind === 'datetime-local' ? kind : 'text';
      const hint = { number: field.type === 'int' ? t('Tam sayı') : t('Sayı (1234,56)'), reference: t('15/18 karakter ID') }[kind === 'number' ? 'number' : field.type]
        ?? '';
      control = h('input', { class: 'edit-input', type, placeholder: hint, inputmode: kind === 'number' ? 'decimal' : undefined, oninput: (e) => onValue(e.target.value), onkeydown: keys });
      control.value = current ?? '';
    }
    const cancel = () => { ec.cancel(r.name); row.replaceWith(fieldRow(r, ec)); };
    const row = h('div', { class: 'field editing' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label', title: r.type }, r.label, field.nillable === false && field.type !== 'boolean' ? h('span', { class: 'req', title: t('Zorunlu') }, ' *') : ''),
        h('span', { class: 'field-tools' },
          h('button', { class: 'icon-btn tiny', title: t('Bu alandaki değişikliği geri al (Esc)'), onclick: cancel }, icon('close', 13)),
          h('code', { class: 'api' }, r.name))),
      control, err);
    check(current);
    ec.rows.set(r.name, { r, el: row });
    return row;
  }

  async function confirmSave(sobject, record, ec) {
    const { changes, errors, values } = ec.changes();
    if (errors.length || !changes.length) return;
    await loadOrg();
    const env = data.envOf(state.org);
    const orgLabel = state.org?.Name ?? location.hostname;
    const strict = env === 'prod' || env === 'unknown';
    const shown = (c, v) => (v === null || v === '' ? '—' : data.formatValue(v, ec.fields.get(c.name)?.type));
    const msg = h('div', { class: 'edit-msg' });
    const typed = strict ? h('input', { class: 'edit-input', placeholder: orgLabel, oninput: () => { saveBtn.disabled = typed.value.trim() !== orgLabel; } }) : '';
    const saveBtn = h('button', { class: `btn ${strict ? 'danger' : 'primary'}`, disabled: strict, onclick: async () => {
      saveBtn.disabled = true;
      msg.textContent = t('Kaydediliyor…');
      try {
        await send({ type: 'recordUpdate', sobject, id: record.Id, values, loadedStamp: state.edit?.stamp });
        state.edit = null;
        state.records.delete(record.Id);
        toast(t('Kaydedildi: {n} alan', { n: changes.length }));
        state.savedHint = record.Id;
        render();
      } catch (err) {
        msg.textContent = err.message;
        saveBtn.disabled = strict && typed.value.trim() !== orgLabel;
      }
    } }, icon('check', 15), t('{n} alanı kaydet', { n: changes.length }));
    ec.bar.replaceChildren(h('div', { class: 'edit-confirm' },
      h('div', { class: 'edit-org' }, h('span', { class: `env ${env}` }, data.ENV_LABELS[env]), h('strong', {}, orgLabel), ' · ', h('code', {}, record.Id)),
      strict ? h('div', { class: 'edit-warn' }, icon('alert', 14), env === 'prod' ? t('PRODUCTION org: kayıt gerçekten değişecek. Onaylamak için org adını yazın.') : t('Org türü bilinmiyor. Onaylamak için org adını yazın.')) : '',
      h('ul', { class: 'edit-diff' }, changes.map((c) => h('li', {},
        h('span', { class: 'field-label' }, c.label),
        h('span', { class: 'edit-change' }, h('span', { class: 'from' }, shown(c, c.from)), h('span', { class: 'arrow' }, '→'), h('span', { class: 'to' }, shown(c, c.to)))))),
      h('div', { class: 'muted edit-note' }, t('Validation rule, trigger ve flow\'lar normal kayıttaki gibi çalışır.')),
      typed,
      msg,
      h('div', { class: 'edit-actions' }, h('button', { class: 'btn ghost', onclick: () => ec.refresh() }, t('Geri dön')), saveBtn)));
    typed && typed.focus();
  }

  /** Lightning keeps showing the old values until the record page reloads. */
  const reloadHint = () => h('div', { class: 'edit-reload' }, h('span', {}, t('Kaydedildi. Sayfa eski değerleri gösteriyor olabilir.')),
    h('button', { class: 'btn', onclick: () => location.reload() }, icon('history', 15), t('Sayfayı yenile')));

  function renderObjects() {
    body.replaceChildren(loading(t('Nesneler alınıyor…')));
    step(async () => {
      state.sobjects ??= await api('describeGlobal');
      const list = data.filterObjects(state.sobjects, state.q);
      if (!list.length) return h('div', { class: 'muted pad' }, t('Eşleşen nesne yok.'));
      return h('div', { class: 'list' }, list.map((o) => {
        const open = state.expanded === o.name;
        const urls = data.objectUrls(o.name);
        return h('div', { class: `row${open ? ' open' : ''}` },
          h('button', { class: 'row-main', onclick: () => { state.expanded = open ? null : o.name; render(); } },
            h('span', { class: 'row-text' }, h('strong', {}, o.label), h('code', {}, o.name)),
            o.custom ? h('span', { class: 'tag' }, t('Custom')) : '',
            o.keyPrefix ? h('span', { class: 'prefix' }, o.keyPrefix) : '',
            icon('chevron', 14)),
          open ? h('div', { class: 'chips row-actions' },
            chip(t('Kayıtlar'), (e) => go(urls.list, e.metaKey || e.ctrlKey), 'columns'),
            chip('Object Manager', (e) => go(urls.setup, e.metaKey || e.ctrlKey), 'external'),
            chip(t('Alanlar'), (e) => go(urls.fields, e.metaKey || e.ctrlKey), 'record'),
            chip(t('Sorgula'), () => openApp('query', { q: `SELECT Id FROM ${o.name} ORDER BY LastModifiedDate DESC LIMIT 50` }), 'query'),
            chip(t('Formüller'), () => openApp('formulas', { obj: o.name }), 'fx'),
            chip(t('Doluluk'), () => openApp('fieldFill', { obj: o.name }), 'gauge'),
            chip(t('Veri yükle'), () => openApp('dataImport', { obj: o.name }), 'upload'),
            chip(state.automation === o.name ? `${t('Neler çalışır?')} ▴` : t('Neler çalışır?'), () => { state.automation = state.automation === o.name ? null : o.name; render(); }, 'bolt'),
            chip(t('API adını kopyala'), () => copy(o.name), 'copy')) : '',
          open && state.automation === o.name ? automationHost(o.name) : '');
      }));
    });
  }

  // "Neler çalışır?" list for an object; rendered once the host is in the shadow root (it injects its style there).
  function automationHost(sobject) {
    const host = h('div', { class: 'automation-host' }, loading(t('Otomasyonlar alınıyor…')));
    requestAnimationFrame(() => host.isConnected && automationView(host, { api, openApp, sobject }));
    return host;
  }

  function renderUsers() {
    body.replaceChildren(loading(t('Kullanıcılar alınıyor…')));
    step(async () => {
      await loadOrg();
      const term = state.q.trim();
      const users = await api('query', userQuery(term, 'active', { orderBy: term ? 'Name' : 'LastLoginDate DESC NULLS LAST', limit: 30 }));
      const myId = state.me?.user_id;
      if (!users.length) return h('div', { class: 'muted pad' }, t('Eşleşen aktif kullanıcı yok.'));
      return [
        term ? '' : h('div', { class: 'section-title' }, t('Son giriş yapanlar')),
        h('div', { class: 'list' }, users.map((u) => userRow(u, myId))),
      ];
    });
  }

  // Profile · role under the name; each opens its Setup page (Cmd/Ctrl-click: new tab).
  function userMeta(u) {
    const link = (name, id, toUrl, what) => (id
      ? h('a', { class: 'meta-link', href: toUrl(id), title: what,
        onclick: (e) => { e.preventDefault(); go(toUrl(id), e.metaKey || e.ctrlKey); } }, name)
      : name);
    const parts = [u.Profile?.Name ? link(u.Profile.Name, u.ProfileId, profileSetupUrl, t('Profili Setup\'ta aç')) : u.UserType];
    if (u.UserRole?.Name) parts.push(' · ', link(u.UserRole.Name, u.UserRoleId, roleSetupUrl, t('Rolü Setup\'ta aç')));
    return h('small', {}, ...parts);
  }

  function userRow(u, myId) {
    const confirming = state.confirm === u.Id;
    const env = data.envOf(state.org);
    return h('div', { class: `row user${confirming ? ' open' : ''}` },
      h('div', { class: 'row-main static' },
        h('span', { class: 'avatar' }, data.initials(u.Name)),
        h('span', { class: 'row-text' }, h('strong', {}, u.Name, u.Id === myId ? h('span', { class: 'tag' }, t('Sen')) : ''), userMeta(u)),
        iconBtn('copy', t('ID kopyala'), () => copy(u.Id)),
        iconBtn('external', t('Kullanıcı detayı (Setup)'), (e) => go(data.userSetupUrl(u.Id), e.metaKey || e.ctrlKey)),
        canLoginAs(u, myId)
          ? h('button', { class: 'btn small', title: t('Bu kullanıcı olarak giriş yap'), onclick: () => { state.confirm = confirming ? null : u.Id; render(); } }, icon('login', 14), t('Giriş'))
          : h('span', { class: 'btn-placeholder' })),
      confirming ? h('div', { class: `confirm ${env}` },
        h('p', {}, t('{user} olarak {org} org\'una giriş yapılacak.', { user: u.Name, org: state.org?.Name ?? location.host })),
        env === 'prod' ? h('p', { class: 'warn' }, icon('alert', 14), t('Production org. Bu oturumdaki her değişiklik gerçek veriyi etkiler.')) : '',
        h('p', { class: 'muted' }, t('Setup Audit Trail\'e kaydedilir. Gizli pencerede kendi oturumun açık kalır.')),
        h('div', { class: 'actions' },
          h('button', { class: `btn ${env === 'prod' ? 'danger' : 'primary'}`, onclick: () => loginAs(u, true) }, icon('login', 15), t('Gizli pencerede')),
          h('button', { class: 'btn', onclick: () => loginAs(u, false) }, t('Yeni sekmede')),
          h('button', { class: 'btn ghost', onclick: () => { state.confirm = null; render(); } }, t('Vazgeç')))) : '');
  }

  async function loginAs(user, incognito) {
    try {
      await send({ type: 'loginAs', userId: user.Id, incognito });
      state.confirm = null;
      render();
      toast(t('{name} olarak açıldı', { name: user.Name }));
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function renderOrg() {
    body.replaceChildren(loading(t('Org bilgisi alınıyor…')));
    step(async () => {
      await loadOrg();
      const limits = await api('limits').catch(() => null);
      const org = state.org;
      const kv = (k, v, copyable) => h('div', { class: 'kv' }, h('span', {}, k), copyable
        ? h('code', { onclick: () => copy(v) }, v) : h('strong', {}, v ?? '—'));
      return [
        h('div', { class: 'hero' },
          h('div', { class: 'hero-kicker' }, org?.OrganizationType ?? 'Org'),
          h('div', { class: 'hero-title' }, org?.Name ?? location.host),
          kv('Org ID', org?.Id, true),
          kv('Instance', org?.InstanceName),
          state.me ? kv(t('Ben'), state.me.preferred_username) : ''),
        section(t('Custom label bul'), labelFinderCard(org)),
        section(t('Hata mesajı'), h('div', { class: 'actions' }, h('button', { class: 'btn', title: t('Sayfada seçili metni Hata Çözücü\'de ara (validation rule, label, flow, Apex)'), onclick: () => openApp('errorFinder', state.selection ? { q: state.selection } : {}) }, icon('search', 16), t('Hata mesajı çöz')))),
        org?.Id ? section(t('Sekme ikonu'), faviconCard(org)) : '',
        section('Dil / Language', languagePicker()),
        limits ? section(t('Limitler'), h('div', { class: 'limits' }, data.keyLimits(limits).map((l) => h('div', { class: 'limit' },
          h('div', { class: 'limit-head' }, h('span', {}, t(l.label)), h('strong', {}, t('%{p}', { p: Math.round(l.pct * 100) }))),
          h('div', { class: `bar ${l.pct >= 0.9 ? 'danger' : l.pct >= 0.7 ? 'warn' : ''}` }, h('i', { style: `width:${Math.min(100, l.pct * 100)}%` })),
          h('small', {}, `${fmtNumber(l.used)} / ${fmtNumber(l.max)}`))))) : '',
        shortcuts(),
      ];
    });
  }

  /** UI language of the whole toolkit (panel, app, popup); saved in chrome.storage.sync. */
  function languagePicker() {
    return h('div', { class: 'lang-picker', role: 'radiogroup', 'aria-label': 'Dil / Language' },
      LANGUAGES.map((l) => h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(l.code === getLang()),
        class: `btn${l.code === getLang() ? ' primary' : ''}`,
        onclick: () => saveLang(l.code).then(() => { relabel(); relabelFloating(); render(); }),
      }, l.label)));
  }

  /** Which custom label produces a visible text? Searches label values and translations (read-only). */
  function labelFinderCard(org) {
    const orgKey = org?.Id ?? location.host;
    const status = h('small', { class: 'lf-status' });
    const results = h('div', { class: 'lf-results' });
    let timer;
    let seq = 0;
    const field = h('input', {
      class: 'lf-input', type: 'search', value: state.labelText || state.selection,
      placeholder: t('Ekranda gördüğünüz metin…'), 'aria-label': t('Aranacak metin'), spellcheck: 'false', autocomplete: 'off',
      oninput: () => { clearTimeout(timer); timer = setTimeout(run, 250); },
      onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') run(); },
    });
    const useSelection = h('button', { class: 'chip', title: t('Sayfada en son seçtiğiniz metni kullan'), onclick: () => {
      if (!state.selection) return toast(t('Önce sayfada bir metin seçin'), 'error');
      field.value = state.selection;
      run();
    } }, icon('search', 14), t('Seçili metin'));
    const refresh = h('button', { class: 'chip ghost', title: t('Label listesini org\'dan yeniden al'), onclick: () => { labelFinder.clear(orgKey); run(); } }, icon('history', 14), t('Yenile'));
    const MATCH = { exact: t('birebir'), normalized: t('benzer'), placeholder: t('parametreli') };
    async function run() {
      const text = field.value.trim();
      state.labelText = field.value;
      const mine = ++seq;
      if (!text) { results.replaceChildren(); status.textContent = ''; return; }
      status.textContent = t('Label\'lar alınıyor…');
      try {
        const [{ count }, matches] = await Promise.all([labelFinder.load(orgKey), labelFinder.find(text, orgKey, { limit: 20 })]);
        if (mine !== seq) return;
        status.textContent = matches.length
          ? t('{count} label içinde {n} eşleşme', { count: fmtNumber(count), n: matches.length })
          : t('{count} label içinde eşleşme yok', { count: fmtNumber(count) });
        results.replaceChildren(...matches.map((m) => h('div', { class: 'lf-row' },
          h('div', { class: 'lf-head' },
            h('code', { title: t('API adını kopyala'), onclick: () => copy(m.name) }, m.name),
            h('span', { class: `lf-tag ${m.match}` }, MATCH[m.match] ?? m.match),
            m.language ? h('span', { class: 'lf-tag', title: m.master ? t('Label\'ın ana değeri') : t('Çeviri değeri') }, m.master ? m.language : t('{language} çevirisi', { language: m.language })) : ''),
          h('div', { class: 'lf-value' }, m.value),
          h('div', { class: 'chips' },
            (m.snippets ?? []).map((sn) => h('button', { class: 'chip', title: sn.text, onclick: () => copy(sn.text, sn.label) }, icon('copy', 14), sn.label)),
            h('button', { class: 'chip ghost', onclick: () => openApp('labels', { q: m.name }) }, icon('external', 14), t('Detay'))))));
      } catch (err) {
        if (mine === seq) { status.textContent = ''; results.replaceChildren(errorBox(err)); }
      }
    }
    if (field.value.trim()) run();
    return h('div', { class: 'lf-card' },
      h('div', { class: 'lf-bar' }, field, useSelection, refresh),
      status, results);
  }

  /** Per-org tab icon: color swatches, "varsayılan" reset, optional 1–2 letter label. */
  function faviconCard(org) {
    const card = h('div', { class: 'fav-card' }, loading(t('İkon ayarı alınıyor…')));
    const env = fav.envFor(org, location.host);
    const def = fav.resolveIcon({ env, host: location.host, setting: null });
    let setting = null;
    const save = async (next) => {
      setting = fav.cleanSetting(next);
      paint();
      await saveSetting(org.Id, setting);
      toast(setting ? t('Sekme ikonu güncellendi') : t('Varsayılan ikona dönüldü'));
    };
    function paint() {
      const cur = fav.resolveIcon({ env, host: location.host, setting });
      const label = h('input', {
        class: 'fav-label', maxlength: 2, value: setting?.label ?? '', placeholder: def.label || '–',
        'aria-label': t('İkon etiketi'), spellcheck: 'false', autocomplete: 'off',
        onchange: (e) => save({ ...setting, label: e.target.value }),
        onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') e.target.blur(); },
      });
      card.replaceChildren(
        h('div', { class: 'fav-head' },
          h('img', { class: 'fav-big', src: drawIcon(cur, 64), alt: '', width: 40, height: 40 }),
          h('img', { class: 'fav-small', src: drawIcon(cur, 32), alt: '', width: 16, height: 16, title: t('Sekmede bu boyutta görünür') }),
          h('span', { class: 'fav-text' },
            h('strong', {}, setting ? t('Özel ikon') : t('Varsayılan · {env}', { env: data.ENV_LABELS[env] })),
            h('small', {}, t('Bu org\'un tüm sekmelerinde hemen uygulanır.'))),
          setting ? h('button', { class: 'chip', onclick: () => save(null) }, icon('back', 14), t('Varsayılan')) : ''),
        h('div', { class: 'fav-swatches', role: 'radiogroup', 'aria-label': t('İkon rengi') },
          fav.PALETTE.map(([color, name]) => h('button', {
            class: 'swatch', role: 'radio', title: t(name), 'aria-label': t(name), style: `--c:${color}`,
            'aria-checked': String(cur.color === color),
            onclick: () => save({ ...setting, color }),
          }))),
        h('label', { class: 'fav-label-row' },
          h('span', {}, h('strong', {}, t('Etiket')), h('small', {}, def.label ? t('Boş bırakılırsa "{label}" (sandbox adından)', { label: def.label }) : t('İsteğe bağlı 1–2 harf; boşsa bulut simgesi'))),
          label));
    }
    getSetting(org.Id).then((s) => { setting = s; paint(); }, () => paint());
    return card;
  }

  // --- Search ----------------------------------------------------------------
  let searchTimer;
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = input.value;
      state.expanded = null;
      state.confirm = null;
      render();
    }, state.tab === 'users' ? 300 : 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const id = input.value.trim();
    if (!data.looksLikeId(id)) return;
    if (e.shiftKey) inspect(id, true);
    else go(`/${id}`, e.metaKey || e.ctrlKey);
  });

  // --- API name badges on the page --------------------------------------------
  let badges = null; // { sobject, observer }
  async function syncApiNames() {
    const sobject = store.get(STORE.apiNames) === '1' ? objectOf(location.href) : null;
    const recordId = sobject ? recordIdOf(location.href) : null;
    const key = sobject ? `${sobject}:${recordId ?? ''}` : null;
    if (badges?.key === key) return;
    badges?.observer?.disconnect();
    apiNames.clear(document);
    badges = key ? { key } : null;
    if (!key) return;
    const mine = badges;
    try {
      const [describe, layout] = await Promise.all([
        api('describe', sobject),
        recordId ? api('recordLayout', recordId).catch(() => null) : null,
      ]);
      if (badges !== mine) return;
      const index = apiNames.buildLabelIndex(describe.fields, describe.label, layout);
      let pending = false;
      const run = () => { pending = false; apiNames.annotate(document, index); };
      mine.observer = new MutationObserver(() => { if (!pending) { pending = true; setTimeout(run, 250); } });
      mine.observer.observe(document.body, { childList: true, subtree: true });
      run();
    } catch (err) {
      if (badges === mine) badges = null;
      toast(t('API adları: {error}', { error: err.message }), 'error');
    }
  }

  // --- Flow Builder button ----------------------------------------------------
  let flowBtn = null;
  function syncFlowButton() {
    const fid = /builder_platform_interaction/.test(location.pathname) && flowIdOf(location.href);
    syncAlertButton(fid);
    if (!fid) return flowBtn?.remove(), (flowBtn = null);
    flowBtn ??= root.appendChild(h('button', { class: 'flowbtn', title: t('Bu flow\'un versiyonları arasındaki farkları göster'),
      onclick: () => openApp('flowDiff', { id: flowIdOf(location.href) }) }, icon('compare', 16), t('Versiyonları karşılaştır')));
  }

  // --- Flow Builder: email alerts → their templates ----------------------------
  // Shown only when the open flow version has email alert actions; lists each alert with
  // links to the alert and the template it sends. Read-only.
  let alertBox = null;
  let alertFlow = null;
  async function syncAlertButton(fid) {
    if (fid === alertFlow) return;
    alertFlow = fid;
    alertBox?.remove();
    alertBox = null;
    if (!fid) return;
    let alerts;
    try {
      alerts = await send({ type: 'flowEmailAlerts', flowId: fid });
    } catch (err) {
      console.warn('[SF Toolkit] email alert\'ler okunamadı:', err.message); // i18n-ignore
      return;
    }
    if (alertFlow !== fid || !alerts?.length) return;
    alertBox = root.appendChild(flowAlertBox(alerts));
  }

  // --- "Tüm alanlar" button on record pages -------------------------------------
  let fieldsBtn = null;
  function syncFieldsButton() {
    const id = recordIdOf(location.href);
    if (!id) return fieldsBtn?.remove(), (fieldsBtn = null);
    fieldsBtn ??= root.appendChild(h('div', { class: `fieldsbtn${state.open ? ' hidden' : ''}` },
      h('button', { class: 'fb-main', title: t('Kaydın tüm alanlarını panelde göster'), onclick: openFields }, icon('columns', 15), h('span', {}, t('Tüm alanlar'))),
      h('button', { class: 'fb-ext', title: t('Tüm alanları tam ekranda aç'), 'aria-label': t('Tam ekranda aç'), onclick: () => openApp('record', { id: recordIdOf(location.href) }) }, icon('external', 13))));
  }

  /** Opens the panel straight at this record's field list. */
  function openFields() {
    Object.assign(state, { tab: 'page', pageView: 'fields', inspect: [], q: '', expanded: null, confirm: null });
    store.set(STORE.tab, 'page');
    store.set(STORE.pageView, 'fields');
    input.value = '';
    toggle(true);
    // The record loads asynchronously; scroll past the record card once the list is there.
    const started = Date.now();
    const scroll = () => {
      const sw = body.querySelector('.view-switch');
      if (sw && body.querySelector('.fields')) body.scrollTo({ top: sw.offsetTop - body.offsetTop - 8, behavior: 'smooth' });
      else if (Date.now() - started < 4000) setTimeout(scroll, 100);
    };
    scroll();
  }

  // --- Quick search palette & keyboard shortcuts --------------------------------
  const palette = createPalette({
    mount: root,
    platform: PLATFORM,
    scope: 'page',
    load: (source, arg) => send({ type: 'quickSearch', source, arg }),
    open: (target, { newTab }) => (target.url ? go(target.url, newTab) : openApp(target.route, target.params)),
    storage: {
      get: async (k) => { try { return (await chrome.storage.local.get(k))[k]; } catch { return null; } },
      set: async (k, v) => { try { await chrome.storage.local.set({ [k]: v }); } catch { /* extension reloaded */ } },
    },
    orgKey: () => toApiHost(location.host),
    context: () => ({ object: pageObjectOf(location.href), recordId: recordIdOf(location.href) }),
    getCommands: () => send({ type: 'commands' }),
    openShortcutSettings: () => send({ type: 'openShortcutSettings' }).catch((err) => palette.toast(err.message, 'error')),
  });
  const note = (text, tone) => palette.toast(text, tone);
  // A remapped Chrome command and the in-page key can both fire for one press; toggle once.
  let lastToggle = 0;
  const toggleOnce = () => { if (Date.now() - lastToggle > 300) { lastToggle = Date.now(); toggle(); } };

  function runShortcut(id) {
    const url = location.href;
    const obj = pageObjectOf(url);
    const recordId = recordIdOf(url);
    switch (id) {
      case 'palette': return palette.toggle();
      case 'help': return palette.help();
      case 'panel': return toggleOnce();
      case 'setup': return go(setupUrl('SetupOneHome'), false);
      case 'objectManager': return go(obj ? objectPageUrl(obj) : setupUrl('ObjectManager'), false);
      case 'query': {
        if (!obj) return openApp('query').catch((err) => note(err.message, 'error'));
        const q = recordId ? `SELECT FIELDS(STANDARD) FROM ${obj} WHERE Id = '${recordId}'` : `SELECT Id FROM ${obj} ORDER BY LastModifiedDate DESC LIMIT 50`;
        return openApp('query', { q }).catch((err) => note(err.message, 'error'));
      }
      case 'record':
        if (!recordId) return note(t('Bu sayfada kayıt yok'), 'error');
        return openApp('record', { id: recordId }).catch((err) => note(err.message, 'error'));
      case 'copyId': {
        const id = recordId ?? flowIdOf(url);
        if (!id) return note(t('Bu sayfada kayıt veya flow ID\'si yok'), 'error');
        return navigator.clipboard.writeText(id).then(() => note(t('Kopyalandı: {label}', { label: id })), () => note(t('Panoya kopyalanamadı'), 'error'));
      }
      default: return null;
    }
  }

  // Capture phase on window: runs before Lightning's own handlers, and preventDefault stops
  // Chrome's Ctrl+K (search) on Windows/Linux.
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.repeat) return;
    if (palette.isOpen() && e.composedPath().includes(palette.element)) return; // palette handles its keys
    const s = shortcutFor(e, { platform: PLATFORM, scope: 'page', typing: isTypingTarget(deepActiveElement()) });
    if (!s) return;
    // Rich text editors use Mod+K for "insert link"; leave it to them.
    if (s.id === 'palette' && deepActiveElement()?.isContentEditable) return;
    e.preventDefault();
    e.stopPropagation();
    runShortcut(s.id);
  }, true);

  // Chrome commands (background) and shortcuts pressed inside Setup iframes (content.js relays them).
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'sf-toolkit:command') return;
    const id = msg.command === 'shortcut' ? msg.id
      : { 'open-palette': 'palette', 'toggle-panel': 'panel', 'show-shortcuts': 'help' }[msg.command];
    if (msg.command === 'open-app') openApp('home').catch(() => {});
    else runShortcut(id);
    reply(true);
  });

  // Language chosen here, in the app or the popup: re-render without reloading the page.
  watchLang(() => {
    relabel();
    relabelFloating();
    if (state.open) render();
  });

  /** Rebuilds the page-level buttons (Flow Builder, email alerts, "Tüm alanlar", API name badges) in the new language. */
  function relabelFloating() {
    flowBtn?.remove();
    flowBtn = null;
    fieldsBtn?.remove();
    fieldsBtn = null;
    alertFlow = null;
    syncFlowButton();
    syncFieldsButton();
    if (badges) {
      badges.observer?.disconnect();
      badges = null;
      apiNames.clear(document);
      syncApiNames();
    }
  }

  // --- Keyboard & navigation ---------------------------------------------------
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); input.value && e.composedPath()[0] === input ? (input.value = '', input.dispatchEvent(new Event('input'))) : toggle(false); }
    if (e.key === '/' && e.composedPath()[0] !== input) { e.preventDefault(); input.focus(); }
  });

  syncFlowButton();
  syncFieldsButton();
  syncApiNames();
  // Lightning is a SPA: follow URL changes (record → record, Flow Builder save-as).
  let last = location.href;
  setInterval(() => {
    if (location.href === last) return;
    last = location.href;
    syncFlowButton();
    syncFieldsButton();
    syncApiNames();
    state.inspect = [];
    overlayState.labels = new Map();
    overlayState.scanned = 0;
    schedulePaint();
    if (state.open && state.tab === 'page') render();
  }, 800);
}
