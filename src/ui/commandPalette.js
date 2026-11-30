// Command palette (Quick Setup search) + shortcut help overlay. Works in the app document and in
// the in-page panel's shadow root: the host passes where to mount, how to load sources and how to
// open a result. Styles: commandPalette.css (linked in app.html, injected into the shadow root).
import { h } from './dom.js';
import { icon } from './icons.js';
import * as qs from '../lib/quickSearch.js';
import { t, tk } from '../i18n/index.js';
import { SHORTCUTS, PALETTE_KEYS, CHROME_COMMANDS, SHORTCUT_SETTINGS_URL, comboParts, chromeShortcutLabel, isMac } from '../lib/shortcuts.js';

// Labels are Turkish source keys, translated where shown (the panel switches language without reload).
const SOURCE_LABEL = { setup: 'Setup', toolkit: 'SF Toolkit', objects: tk('Nesne'), objectPage: 'Object Manager', objectTool: 'SF Toolkit', fields: tk('Alan'), flows: 'Flow', code: 'Apex', security: tk('Yetki'), users: tk('Kullanıcı'), labels: tk('Etiket/CMDT') };
const LOAD_LABEL = { objects: tk('nesneler'), flows: tk('flow\'lar'), code: 'Apex', security: tk('profil ve yetkiler'), labels: tk('etiketler'), fields: tk('alanlar'), users: tk('kullanıcılar') };
const BULK_SOURCES = ['objects', 'flows', 'code', 'security', 'labels'];
const POPULAR = ['setup:ManageUsers', 'setup:EnhancedProfiles', 'setup:PermSets', 'setup:ObjectManager', 'setup:Flows', 'setup:ApexClasses', 'setup:DeployStatus', 'setup:ApexDebugLogs'];

/**
 * @param {object} o
 * @param {Node} o.mount            element or shadow root to append to
 * @param {string} o.platform       'mac' | 'win' | 'linux' | 'other'
 * @param {'app'|'page'} o.scope    where it runs (help overlay lists the matching shortcuts)
 * @param {(name:string, arg?:string) => Promise<any>} o.load   raw source data (quickSearch.loadSource)
 * @param {(target:object, opts:{newTab:boolean}) => void} o.open   target: { url } or { route, params }
 * @param {{get:(k)=>Promise<any>, set:(k,v)=>Promise<void>}} o.storage
 * @param {() => string} o.orgKey   per-org key for recents and caches
 * @param {Array} [o.modules]       the app's live module list (titles)
 * @param {() => {object?:string, recordId?:string}} [o.context]  current page context for suggestions
 * @param {() => Promise<Array<{name,shortcut}>>} [o.getCommands]  current chrome.commands keys
 * @param {() => void} [o.openShortcutSettings]
 */
export function createPalette(o) {
  const mac = isMac(o.platform);
  const modLabel = mac ? '⌘' : 'Ctrl';
  const st = {
    open: false, q: '', filter: 'all', sel: 0, results: [], helpOpen: false,
    orgKey: null, data: new Map(), status: new Map(), fieldCache: new Map(), userCache: new Map(), recent: [], seq: 0,
  };

  const input = h('input', { class: 'cp-input', type: 'text', spellcheck: 'false', autocomplete: 'off',
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'cp-list' });
  const chips = h('div', { class: 'cp-filters', role: 'tablist' });
  const list = h('div', { class: 'cp-list', id: 'cp-list', role: 'listbox' });
  const status = h('div', { class: 'cp-status' });
  const hint = h('div', { class: 'cp-hints' });
  const helpBtn = h('button', { class: 'cp-iconbtn', type: 'button', onclick: () => showHelp(true) }, icon('keyboard', 16));
  const dialog = h('div', { class: 'cp', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'cp-head' }, icon('search', 18), input,
      helpBtn,
      h('kbd', { class: 'cp-kbd' }, mac ? 'esc' : 'Esc')),
    chips, list, h('div', { class: 'cp-foot' }, status, hint));
  const help = h('div', { class: 'cp cp-help', role: 'dialog', 'aria-modal': 'true', hidden: true });
  // Static texts are (re)applied on every open: the language can change while the palette exists.
  function applyTexts() {
    input.setAttribute('aria-label', t('Hızlı arama'));
    input.placeholder = t('Setup sayfası, nesne, alan (Account.), flow, Apex, profil, kullanıcı…');
    dialog.setAttribute('aria-label', t('Hızlı arama'));
    helpBtn.title = t('Kısayollar (?)');
    helpBtn.setAttribute('aria-label', t('Kısayol listesi'));
    help.setAttribute('aria-label', t('Klavye kısayolları'));
  }
  applyTexts();
  const backdrop = h('div', { class: 'cp-backdrop', hidden: true, onmousedown: (e) => { if (e.target === backdrop) close(); } }, dialog, help);
  const toastEl = h('div', { class: 'cp-toast', role: 'status' });
  const layer = h('div', { class: `cp-layer ${mac ? 'mac' : 'pc'}` }, backdrop, toastEl);
  o.mount.append(layer);

  // Keys typed in the palette must not reach the page (Lightning single-key shortcuts like "e").
  for (const type of ['keydown', 'keyup', 'keypress']) layer.addEventListener(type, (e) => e.stopPropagation());
  layer.addEventListener('keydown', onKey);
  input.addEventListener('input', () => { st.q = input.value; st.sel = 0; refresh(); });

  // --- Data ----------------------------------------------------------------------------
  function resetForOrg() {
    const key = o.orgKey();
    if (key === st.orgKey) return;
    st.orgKey = key;
    st.data = new Map();
    st.status = new Map();
    st.fieldCache = new Map();
    st.userCache = new Map();
    st.recent = [];
    Promise.resolve(o.storage.get(qs.recentKey(key))).then((r) => { if (st.orgKey === key && Array.isArray(r)) { st.recent = r; refresh(); } }).catch(() => {});
  }

  function ensure(name) {
    if (st.status.has(name)) return;
    st.status.set(name, 'loading');
    const key = st.orgKey;
    o.load(name).then((raw) => {
      if (key !== st.orgKey) return;
      st.data.set(name, { raw, items: qs.itemsFor(name, raw) });
      st.status.set(name, 'ok');
      refresh();
    }, (err) => {
      if (key !== st.orgKey) return;
      st.status.set(name, err?.message ?? t('hata'));
      refresh();
    });
  }

  function objects() { return st.data.get('objects')?.raw ?? []; }

  function fieldsFor(obj) {
    if (!st.fieldCache.has(obj.name)) {
      const entry = { status: 'loading', items: [] };
      st.fieldCache.set(obj.name, entry);
      const key = st.orgKey;
      o.load('fields', obj.name).then((raw) => { entry.status = 'ok'; entry.items = qs.fieldItems(obj, raw); if (key === st.orgKey) refresh(); },
        (err) => { entry.status = err?.message ?? t('hata'); if (key === st.orgKey) refresh(); });
    }
    return st.fieldCache.get(obj.name);
  }

  let userTimer;
  let userPending = null;
  function usersFor(term) {
    const t = term.trim().toLowerCase();
    if (t.length < 2) return null;
    if (!st.userCache.has(t)) {
      // Only the latest term is fetched; a superseded one is forgotten so it can be asked again.
      clearTimeout(userTimer);
      if (userPending && st.userCache.get(userPending)?.status === 'waiting') st.userCache.delete(userPending);
      const entry = { status: 'waiting', items: [] };
      st.userCache.set(t, entry);
      userPending = t;
      const key = st.orgKey;
      userTimer = setTimeout(() => {
        entry.status = 'loading';
        o.load('users', t).then((raw) => { entry.status = 'ok'; entry.items = qs.userItems(raw); if (key === st.orgKey && st.q.trim().toLowerCase() === t) refresh(); },
          () => { st.userCache.delete(t); });
      }, 280);
    }
    return st.userCache.get(t);
  }

  const baseItems = () => [...qs.setupItems(), ...qs.moduleItems(o.modules)];

  // --- Results ------------------------------------------------------------------------
  function compute() {
    const recentIds = st.recent.map((r) => r.id);
    const { object, rest } = qs.parseQuery(st.q);
    const obj = object && qs.findObject(objects(), object);
    if (obj) {
      const sub = qs.objectSubItems(obj);
      const f = fieldsFor(obj);
      const pool = [...sub, ...f.items];
      const filtered = st.filter === 'all' || st.filter === 'objects' ? pool : [];
      const results = rest ? qs.rank(filtered, rest, { recent: recentIds, limit: 80 }) : filtered.slice(0, 120);
      return { groups: [{ title: `${obj.label} · ${obj.name}`, items: results }], loading: f.status === 'loading' ? [t('alanlar')] : [] };
    }
    if (object && st.status.get('objects') !== 'ok') ensure('objects');

    const q = st.q.trim();
    if (!q) {
      const groups = [];
      const recent = st.recent.filter((r) => st.filter === 'all' || r.filter === st.filter).slice(0, 8);
      if (recent.length) groups.push({ title: t('Son kullanılanlar'), items: recent });
      const ctx = o.context?.() ?? {};
      const ctxObj = ctx.object && qs.findObject(objects(), ctx.object);
      if (ctxObj && (st.filter === 'all' || st.filter === 'objects')) {
        groups.push({ title: `${t('Bu sayfa')} · ${ctxObj.label}`, items: qs.objectSubItems(ctxObj).filter((it) => /:(Details|FieldsAndRelationships|ValidationRules|LightningPages|query)$/.test(it.id)) });
      }
      const all = itemsForFilter();
      const popular = st.filter === 'all' ? POPULAR.map((id) => all.find((it) => it.id === id)).filter(Boolean) : all.slice(0, 30);
      groups.push({ title: st.filter === 'all' ? t('Sık kullanılan Setup sayfaları') : filterLabel(st.filter), items: popular.filter((it) => !recent.some((r) => r.id === it.id)) });
      return { groups, loading: loadingNames() };
    }

    const pool = itemsForFilter();
    // Object sub-pages join only when the query names an object ("account val", "fatura alan").
    const objs = objects();
    if (objs.length && /\s/.test(q) && (st.filter === 'all' || st.filter === 'objects')) {
      const first = qs.norm(q.split(/\s+/)[0]);
      const hits = objs.filter((x) => qs.norm(x.name).startsWith(first) || qs.norm(x.label).startsWith(first)).slice(0, 6);
      for (const x of hits) pool.push(...qs.objectSubItems(x));
    }
    if (st.filter === 'all' || st.filter === 'users') {
      const u = usersFor(q);
      if (u) pool.push(...u.items);
    }
    const items = qs.rank(pool, q, { recent: st.recent.map((r) => r.id), limit: 60 });
    const loading = loadingNames();
    const u = usersFor(q);
    if (u && u.status !== 'ok' && (st.filter === 'all' || st.filter === 'users')) loading.push(t('kullanıcılar'));
    return { groups: [{ title: null, items }], loading };
  }

  function itemsForFilter() {
    const all = [...baseItems(), ...[...st.data.values()].flatMap((d) => d.items)];
    // Recents carry their own copy so they still match before sources finish loading.
    for (const r of st.recent) if (!all.some((it) => it.id === r.id)) all.push({ ...r, keys: r.keys ?? [r.title] });
    return st.filter === 'all' ? all : all.filter((it) => it.filter === st.filter);
  }

  const loadingNames = () => [...st.status].filter(([, v]) => v === 'loading').map(([k]) => (LOAD_LABEL[k] ? t(LOAD_LABEL[k]) : k));
  const errors = () => [...st.status].filter(([, v]) => v !== 'loading' && v !== 'ok').map(([k, v]) => `${LOAD_LABEL[k] ? t(LOAD_LABEL[k]) : k}: ${v}`);
  const filterLabel = (id) => { const label = qs.FILTERS.find(([f]) => f === id)?.[1]; return label ? t(label) : id; };

  function refresh() {
    if (!st.open) return;
    const { groups, loading } = compute();
    st.results = groups.flatMap((g) => g.items);
    if (st.sel >= st.results.length) st.sel = Math.max(0, st.results.length - 1);
    renderChips();
    let n = 0;
    const tokens = qs.norm(qs.parseQuery(st.q).rest).split(/\s+/).filter(Boolean);
    const nodes = groups.flatMap((g) => (g.items.length ? [
      g.title ? h('div', { class: 'cp-group' }, g.title) : '',
      ...g.items.map((it) => row(it, n++, tokens)),
    ] : []));
    if (!st.results.length) {
      nodes.push(h('div', { class: 'cp-empty' }, loading.length ? t('Aranıyor…') : st.q.trim() ? t('Eşleşen sonuç yok.') : ''));
    }
    list.replaceChildren(...nodes);
    const errs = errors();
    status.replaceChildren(
      loading.length ? h('span', { class: 'cp-loading' }, h('span', { class: 'cp-spin' }), t('Yükleniyor: {list}', { list: loading.join(', ') })) : '',
      errs.length ? h('span', { class: 'cp-err', title: errs.join('\n') }, icon('alert', 13), t('{n} kaynak alınamadı', { n: errs.length })) : '');
    renderHints();
    list.querySelector('.cp-row.sel')?.scrollIntoView({ block: 'nearest' });
  }

  function highlight(text, tokens) {
    const t = String(text ?? '');
    if (!tokens.length) return [t];
    const n = qs.norm(t);
    const marks = new Array(t.length).fill(false);
    if (n.length === t.length) {
      for (const tok of tokens) for (let i = n.indexOf(tok); i !== -1; i = n.indexOf(tok, i + tok.length)) marks.fill(true, i, i + tok.length);
    }
    const out = [];
    let i = 0;
    while (i < t.length) {
      let j = i;
      while (j < t.length && marks[j] === marks[i]) j++;
      out.push(marks[i] ? h('mark', {}, t.slice(i, j)) : t.slice(i, j));
      i = j;
    }
    return out;
  }

  function row(it, idx, tokens) {
    const sel = idx === st.sel;
    return h('div', {
      class: `cp-row${sel ? ' sel' : ''}`, role: 'option', 'aria-selected': String(sel), 'data-idx': String(idx),
      onmousemove: () => { if (st.sel !== idx) { st.sel = idx; markSel(); } },
      onmousedown: (e) => e.preventDefault(), // keep focus in the input
      onclick: (e) => choose(it, { newTab: mac ? e.metaKey : e.ctrlKey, alt: e.shiftKey }),
      onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); choose(it, { newTab: true }); } },
    },
      h('span', { class: 'cp-ico' }, icon(it.icon ?? 'search', 16)),
      h('span', { class: 'cp-text' }, h('span', { class: 'cp-title' }, highlight(it.title, tokens)), h('small', {}, it.subtitle ?? '')),
      it.drill ? h('button', { class: 'cp-drill', type: 'button', title: t('Alanlar ve Object Manager sayfaları (→)'), tabindex: '-1',
        onmousedown: (e) => e.preventDefault(), onclick: (e) => { e.stopPropagation(); drill(it.drill); } }, icon('chevron', 14)) : '',
      h('span', { class: `cp-tag ${it.source}` }, SOURCE_LABEL[it.source] ? t(SOURCE_LABEL[it.source]) : it.source));
  }

  function markSel() {
    for (const el of list.querySelectorAll('.cp-row')) {
      const on = Number(el.dataset.idx) === st.sel;
      el.classList.toggle('sel', on);
      el.setAttribute('aria-selected', String(on));
    }
    list.querySelector('.cp-row.sel')?.scrollIntoView({ block: 'nearest' });
    renderHints();
  }

  function renderChips() {
    chips.replaceChildren(...qs.FILTERS.map(([id, label]) => h('button', {
      type: 'button', role: 'tab', class: `cp-chip${st.filter === id ? ' on' : ''}`, 'aria-selected': String(st.filter === id), tabindex: '-1',
      onmousedown: (e) => e.preventDefault(), onclick: () => setFilter(id),
    }, t(label))));
  }

  const kbd = (combo) => h('kbd', {}, comboParts(combo, o.platform).join(mac ? '' : '+'));
  function renderHints() {
    const it = st.results[st.sel];
    hint.replaceChildren(
      h('span', {}, kbd({ key: 'Enter' }), it?.route ? t('SF Toolkit\'te aç') : t('Aç')),
      h('span', {}, kbd({ mod: true, key: 'Enter' }), t('Yeni sekme')),
      it?.alt ? h('span', {}, kbd({ shift: true, key: 'Enter' }), it.alt.label) : '',
      it?.drill ? h('span', {}, kbd({ key: 'ArrowRight' }), t('Alanlar')) : '',
      h('span', {}, kbd({ key: 'Tab' }), t('Filtre')),
      h('span', {}, h('kbd', {}, '?'), t('Kısayollar')));
  }

  // --- Actions ------------------------------------------------------------------------
  function setFilter(id) {
    st.filter = id;
    st.sel = 0;
    refresh();
    input.focus();
  }

  function drill(objName) {
    input.value = `${objName}.`;
    st.q = input.value;
    st.sel = 0;
    st.filter = 'all';
    refresh();
    input.focus();
  }

  function choose(it, { newTab = false, alt = false } = {}) {
    if (!it) return;
    const target = alt && it.alt ? it.alt : it;
    st.recent = qs.pushRecent(st.recent, it);
    Promise.resolve(o.storage.set(qs.recentKey(st.orgKey), st.recent)).catch(() => {});
    close();
    o.open(target.route ? { route: target.route, params: target.params ?? {} } : { url: target.url }, { newTab });
  }

  function onKey(e) {
    if (st.helpOpen) {
      if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); showHelp(false); }
      return;
    }
    const modDown = mac ? e.metaKey : e.ctrlKey;
    switch (e.key) {
      case 'Escape': e.preventDefault(); close(); return;
      case 'ArrowDown': e.preventDefault(); st.sel = Math.min(st.results.length - 1, st.sel + 1); markSel(); return;
      case 'ArrowUp': e.preventDefault(); st.sel = Math.max(0, st.sel - 1); markSel(); return;
      case 'PageDown': e.preventDefault(); st.sel = Math.min(st.results.length - 1, st.sel + 8); markSel(); return;
      case 'PageUp': e.preventDefault(); st.sel = Math.max(0, st.sel - 8); markSel(); return;
      case 'Enter': e.preventDefault(); choose(st.results[st.sel], { newTab: modDown, alt: e.shiftKey }); return;
      case 'Tab': {
        e.preventDefault();
        const i = qs.FILTERS.findIndex(([f]) => f === st.filter);
        setFilter(qs.FILTERS[(i + (e.shiftKey ? -1 : 1) + qs.FILTERS.length) % qs.FILTERS.length][0]);
        return;
      }
      case 'ArrowRight': {
        const it = st.results[st.sel];
        if (it?.drill && input.selectionStart === input.value.length) { e.preventDefault(); drill(it.drill); }
        return;
      }
      case 'Backspace':
        // "Account." + Backspace leaves drill-in mode entirely.
        if (/^\w+\.$/.test(input.value) && input.selectionStart === input.value.length) { e.preventDefault(); input.value = ''; st.q = ''; refresh(); }
        return;
      case '?':
        if (!input.value) { e.preventDefault(); showHelp(true); }
        return;
      default:
        if (modDown && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K' || e.code === 'KeyK')) { e.preventDefault(); close(); }
    }
  }

  function open(initial) {
    resetForOrg();
    applyTexts();
    st.open = true;
    st.helpOpen = false;
    help.hidden = true;
    dialog.hidden = false;
    backdrop.hidden = false;
    if (typeof initial === 'string') { input.value = initial; st.q = initial; }
    input.select();
    st.sel = 0;
    for (const s of BULK_SOURCES) ensure(s);
    refresh();
    requestAnimationFrame(() => input.focus());
  }

  function close() {
    st.open = false;
    st.helpOpen = false;
    backdrop.hidden = true;
  }

  // --- Help overlay ---------------------------------------------------------------------
  async function showHelp(on) {
    st.helpOpen = on;
    if (!on) {
      help.hidden = true;
      if (st.open) { dialog.hidden = false; input.focus(); } else backdrop.hidden = true;
      return;
    }
    backdrop.hidden = false;
    dialog.hidden = true;
    help.hidden = false;
    const commands = await Promise.resolve(o.getCommands?.()).catch(() => null);
    const keyOfCommand = (name) => {
      const live = commands?.find((c) => c.name === name);
      if (live) return live.shortcut ? chromeShortcutLabel(live.shortcut, o.platform) : null;
      const def = CHROME_COMMANDS[name];
      return chromeShortcutLabel(mac ? def.mac : def.default, o.platform) || null;
    };
    const keys = (parts) => h('span', { class: 'cp-keys' }, parts.map((p) => h('kbd', {}, p)));
    const line = (title, k, note) => h('div', { class: 'cp-hrow' }, h('span', {}, title, note ? h('small', {}, note) : ''), k);
    const mine = SHORTCUTS.filter((s) => s.scope === 'all' || s.scope === o.scope);
    const other = SHORTCUTS.filter((s) => s.scope !== 'all' && s.scope !== o.scope);
    help.replaceChildren(
      h('div', { class: 'cp-hhead' }, icon('keyboard', 18), h('strong', {}, t('Klavye kısayolları')),
        h('span', { class: 'cp-platform' }, mac ? 'macOS' : o.platform === 'win' ? 'Windows' : o.platform === 'linux' ? 'Linux' : 'PC'),
        h('button', { class: 'cp-iconbtn', type: 'button', title: t('Kapat (Esc)'), 'aria-label': t('Kapat'), onclick: () => showHelp(false) }, icon('close', 16))),
      h('div', { class: 'cp-hbody' },
        h('div', { class: 'cp-hsec' }, h('div', { class: 'cp-group' }, o.scope === 'page' ? t('Salesforce sayfalarında') : t('SF Toolkit uygulamasında')),
          mine.map((s) => line(t(s.title), keys(comboParts(s.combo, o.platform)), s.typing ? null : t('Metin yazarken çalışmaz')))),
        other.length ? h('div', { class: 'cp-hsec' }, h('div', { class: 'cp-group' }, o.scope === 'page' ? t('Yalnızca SF Toolkit uygulamasında') : t('Yalnızca Salesforce sayfalarında')),
          other.map((s) => line(t(s.title), keys(comboParts(s.combo, o.platform))))) : '',
        h('div', { class: 'cp-hsec' }, h('div', { class: 'cp-group' }, t('Hızlı arama penceresinde')),
          PALETTE_KEYS.map((p) => line(t(p.title), keys([...comboParts(p.combo, o.platform), ...(p.alt ? comboParts(p.alt, o.platform) : [])])))),
        h('div', { class: 'cp-hsec' }, h('div', { class: 'cp-group' }, t('Chrome kısayolları (her sekmede, değiştirilebilir)')),
          Object.entries(CHROME_COMMANDS).map(([name, c]) => {
            const label = keyOfCommand(name);
            return line(t(c.title), label ? h('span', { class: 'cp-keys' }, h('kbd', {}, label)) : h('small', { class: 'cp-unset' }, t('atanmamış')));
          }),
          h('div', { class: 'cp-settings' },
            h('span', {}, ...settingsHint()),
            o.openShortcutSettings ? h('button', { class: 'cp-btn', type: 'button', onclick: () => o.openShortcutSettings() }, icon('external', 14), t('Kısayol ayarlarını aç')) : '')),
        h('p', { class: 'cp-note' }, mac
          ? t('⌥ (Option) tuşu harfleri değiştirdiği için kısayollar fiziksel tuşa göre algılanır. Salesforce\'un kendi kısayolları (⌘/ listesi, /, e, ⌘S) ile çakışmaz.')
          : t('AltGr (Ctrl+Alt) Türkçe klavyede @ # { [ yazdığı için hiçbir kısayol Ctrl+Alt kullanmaz. Salesforce\'un kendi kısayolları (Ctrl+/ listesi, /, e, Ctrl+S) ile çakışmaz.'))));
    help.querySelector('button')?.focus();
  }

  // "Type {url} in the address bar": the URL goes in a <code> element wherever the sentence puts it.
  function settingsHint() {
    const [before, after = ''] = t('Değiştirmek için adres çubuğuna {url} yazın.').split('{url}');
    return [before, h('code', {}, SHORTCUT_SETTINGS_URL), after];
  }

  let toastTimer;
  function toast(text, tone = 'ok') {
    toastEl.textContent = text;
    toastEl.className = `cp-toast show ${tone}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2000);
  }

  return {
    open,
    close,
    toggle: (initial) => (st.open ? close() : open(initial)),
    isOpen: () => st.open || st.helpOpen,
    help: () => showHelp(!st.helpOpen),
    toast,
    /** Drops cached sources (e.g. after switching org in the app). */
    reset: () => { st.orgKey = null; },
    element: layer,
  };
}
