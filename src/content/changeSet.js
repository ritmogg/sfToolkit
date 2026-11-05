// Change set pages (Classic, shown in an iframe in Lightning Setup): adds API name,
// last modified by/date and target-org state columns to the component table, plus
// search, sorting, status filters and "select visible". Read-only — components are
// still added or removed with Salesforce's own buttons.
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import * as cs from './changeSetData.js';

const STORE_TARGET = 'sf-toolkit:csTarget';
const COMPARE_BATCH = 150;

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

async function chromeSend(msg) {
  let res;
  try {
    res = await chrome.runtime.sendMessage(msg);
  } catch {
    throw new Error('Eklenti güncellendi; sayfayı yenileyin.');
  }
  if (res?.error) throw new Error(res.error);
  return res?.result;
}

// Injected into the page itself (the table lives outside our shadow root).
const PAGE_CSS = `
.sftk-hidden { display: none !important; }
.sftk-th { white-space: nowrap; cursor: pointer; user-select: none; }
th.sftk-sortable { cursor: pointer; user-select: none; }
th.sftk-sortable:hover { text-decoration: underline; }
th[data-sftk-sort]::after { content: ' ▾'; color: #0176d3; }
th[data-sftk-sort="asc"]::after { content: ' ▴'; }
.sftk-api { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: #16181b; cursor: copy; word-break: break-all; }
.sftk-api:hover { color: #0176d3; }
.sftk-muted { color: #8a9099; }
.sftk-type { display: inline-block; padding: 1px 7px; border-radius: 4px; background: #eef1f5; color: #3e444b; font-size: 11px; white-space: nowrap; }
.sftk-date { white-space: nowrap; }
.sftk-pill { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; white-space: nowrap; background: #eef1f5; color: #3e444b; }
.sftk-pill.new { background: #e8f2fd; color: #014486; }
.sftk-pill.warn { background: #fef6e6; color: #8c4b02; }
.sftk-pill.ok { background: #ebf7ee; color: #22683e; }
.sftk-pill.info { background: #f3f0fd; color: #5a1ba9; }
.sftk-pill.danger { background: #fef1ee; color: #ba0517; }
.sftk-sub { display: block; font-size: 11px; color: #646b73; margin-top: 2px; white-space: nowrap; }
.sftk-sub.newer { color: #8c4b02; font-weight: 600; }
.sftk-diff { margin-left: 6px; font-size: 11px; color: #0176d3; cursor: pointer; }
tr.sftk-flash td { animation: sftk-flash 1.2s ease; }
@keyframes sftk-flash { from { background: #e8f2fd; } }
`;

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '');
function relative(iso) {
  if (!iso) return '';
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  if (days <= 0) return 'bugün';
  if (days === 1) return 'dün';
  if (days < 30) return `${days} gün önce`;
  if (days < 365) return `${Math.floor(days / 30)} ay önce`;
  return `${Math.floor(days / 365)} yıl önce`;
}

/** The component table: the list table with the most rows that carry a component id. */
function findTable(doc) {
  let best = null;
  for (const table of doc.querySelectorAll('table')) {
    // Classic pages lay themselves out with tables; only leaf tables can be the component list.
    if (table.closest('#sftk-cs-root') || table.querySelector('table')) continue;
    const rows = [...table.rows].filter(isDataRow);
    const withId = rows.filter((tr) => rowId(tr));
    if (withId.length && (!best || withId.length > best.count)) best = { table, count: withId.length };
  }
  if (best) return best.table;
  // No component ids found: still enhance the biggest Salesforce list table (search/sort work without ids).
  const lists = [...doc.querySelectorAll('table.list')].filter((t) => !t.querySelector('table')).map((table) => ({ table, n: [...table.rows].filter(isDataRow).length })).filter((x) => x.n);
  return lists.sort((a, b) => b.n - a.n)[0]?.table ?? null;
}

// What happened on this page (and the previous one, if it reloaded), for the "Tanı" button.
const TRACE_KEY = 'sf-toolkit:csTrace';
const trace = [];
let previousTrace = null;
try { previousTrace = JSON.parse(sessionStorage.getItem(TRACE_KEY) ?? 'null'); sessionStorage.removeItem(TRACE_KEY); } catch { /* storage blocked */ }
function log(event, detail) {
  trace.push(`${new Date().toISOString().slice(11, 23)} ${event}${detail ? ` · ${detail}` : ''}`);
  if (trace.length > 80) trace.shift();
  console.info('[SF Toolkit] change set:', event, detail ?? '');
}
function watchPage(doc) {
  doc.addEventListener('submit', (e) => log('form gönderildi', e.target?.getAttribute?.('action') ?? ''), true);
  window.addEventListener('pagehide', () => {
    log('sayfadan çıkılıyor');
    try { sessionStorage.setItem(TRACE_KEY, JSON.stringify(trace)); } catch { /* storage blocked */ }
  });
  window.addEventListener('error', (e) => { if (String(e.filename).includes('chrome-extension')) log('hata', e.message); });
  window.addEventListener('unhandledrejection', (e) => log('hata', e.reason?.message ?? String(e.reason)));
}

/** Short description of the page's tables and the helper's log, copied with the "Tanı" buttons. */
function diagnostics(doc, url) {
  return JSON.stringify({
    url: url.replace(/([?&](id|cid)=)[^&]+/g, '$1…'),
    frame: window.top === window ? 'top' : 'iframe',
    log: trace,
    previousPageLog: previousTrace,
    tables: [...doc.querySelectorAll('table')].filter((t) => t.rows.length > 1).slice(0, 12).map((t) => ({
      class: t.className,
      id: t.id,
      rows: t.rows.length,
      header: t.rows[0]?.textContent.replace(/\s+/g, ' ').trim().slice(0, 160),
      sample: t.rows[1]?.outerHTML.replace(/\s+/g, ' ').slice(0, 900),
    })),
  }, null, 1);
}

function diagnosticBar(doc, url, text) {
  const hostEl = h('div', { id: 'sftk-cs-root', style: 'display:block;margin:8px 0 10px' });
  const root = hostEl.attachShadow({ mode: 'open' });
  fetch(chrome.runtime.getURL('src/content/changeSet.css')).then((r) => r.text()).catch(() => '').then((css) => root.prepend(h('style', {}, css)));
  const msg = h('div', { class: 'msg danger' }, text);
  root.append(h('div', { class: 'bar' },
    h('div', { class: 'top' },
      h('img', { class: 'logo', src: chrome.runtime.getURL('icons/icon48.png'), alt: '', width: 22, height: 22 }),
      h('div', { class: 'title' }, h('strong', {}, 'SF Toolkit'), h('span', {}, 'Change set yardımcısı')),
      h('button', {
        class: 'btn', type: 'button',
        onclick: () => navigator.clipboard.writeText(diagnostics(doc, url)).then(() => { msg.textContent = 'Tanı bilgisi kopyalandı. Sohbete yapıştırabilirsiniz.'; }),
      }, 'Tanı bilgisini kopyala')),
    msg));
  (doc.querySelector('.bPageBlock, form, #bodyCell') ?? doc.body).prepend(hostEl);
}

// Salesforce renders each row's Name cell as <th scope="row">, so a header row is one made only of th cells.
const isHeaderRow = (tr) => tr.classList.contains('headerRow') || (tr.cells.length > 0 && [...tr.cells].every((c) => c.tagName === 'TH'));
const isDataRow = (tr) => tr.cells.length > 1 && !isHeaderRow(tr) && [...tr.cells].some((c) => c.tagName === 'TD');

function rowId(tr) {
  const box = tr.querySelector('input[type="checkbox"]');
  const hrefs = [...tr.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'));
  return cs.componentIdFrom({ checkbox: box?.value ?? null, hrefs });
}

export async function start({ send = chromeSend, url = location.href, doc = document } = {}) {
  const kind = cs.changeSetPage(url);
  if (!kind || doc.getElementById('sftk-cs-root')) return null;
  if (!trace.length) watchPage(doc);
  log('başladı', kind);
  const table = await waitFor(() => findTable(doc), 10000);
  if (!table) {
    log('tablo bulunamadı');
    diagnosticBar(doc, url, 'Bileşen tablosu bulunamadı. Bu sayfanın yapısı beklenenden farklı.');
    return null;
  }

  if (!doc.getElementById('sftk-cs-style')) doc.head.append(h('style', { id: 'sftk-cs-style' }, PAGE_CSS));
  const headerRow = [...table.rows].find(isHeaderRow);
  const dataRows = [...table.rows].filter(isDataRow);
  const body = dataRows[0]?.parentElement ?? table.tBodies[0];
  const origCols = headerRow ? headerRow.cells.length : dataRows[0].cells.length;

  const rows = dataRows.map((el, index) => ({
    index,
    el,
    id: rowId(el),
    box: kind === 'add' ? el.querySelector('input[type="checkbox"]') : null,
    cells: [...el.cells].map((c) => c.textContent.trim()),
    text: el.textContent.replace(/\s+/g, ' ').trim(),
    info: null,
    compare: null,
  }));

  const state = {
    q: '',
    status: 'all',
    sort: { key: 'modified', dir: 'desc' },
    orgs: [],
    target: null,
    comparing: null, // { done, total }
    loading: true,
    errors: [],
    compareError: null,
    unsupported: [],
  };

  // --- Table columns ---------------------------------------------------------
  // The detail page already has Salesforce's own Type column; the add page lists one type but doesn't say which.
  const hasTypeColumn = [...(headerRow?.cells ?? [])].some((th) => /^(type|tür|tip|bileşen türü|component type)$/i.test(th.textContent.trim()));
  const COLS = [...(hasTypeColumn ? [] : [['type', 'Tür']]), ['name', 'API Adı'], ['by', 'Son Değiştiren'], ['modified', 'Son Değişiklik'], ['status', 'Hedef Org']];
  const ths = Object.fromEntries(COLS.map(([key, label]) => [key, h('th', { class: 'sftk-th sftk-sortable', scope: 'col', title: 'Sırala', onclick: () => sortBy(key) }, label)]));
  ths.status.classList.add('sftk-hidden');
  if (headerRow) {
    headerRow.append(...COLS.map(([key]) => ths[key]));
    [...headerRow.cells].slice(0, origCols).forEach((th, i) => {
      if (!th.textContent.trim() || th.querySelector('input')) return;
      th.classList.add('sftk-sortable');
      th.title = 'Sırala';
      th.addEventListener('click', (e) => {
        // Salesforce's own sort links reload the page; sort in place instead.
        e.preventDefault();
        sortBy(i);
      }, true);
    });
  }
  for (const r of rows) {
    r.td = Object.fromEntries(COLS.map(([key]) => [key, h('td', { class: `dataCell sftk-td-${key}${key === 'status' ? ' sftk-hidden' : ''}` })]));
    r.el.append(...COLS.map(([key]) => r.td[key]));
    if (r.id) r.td.name.append(h('span', { class: 'sftk-muted' }, '…'));
  }

  // --- Toolbar (shadow root) -----------------------------------------------
  const hostEl = h('div', { id: 'sftk-cs-root', style: 'display:block;margin:8px 0 10px' });
  const root = hostEl.attachShadow({ mode: 'open' });
  const css = await fetch(chrome.runtime.getURL('src/content/changeSet.css')).then((r) => r.text()).catch(() => '');
  root.append(h('style', {}, css));
  const bar = h('div', { class: 'bar' });
  root.append(bar);
  table.before(hostEl);
  log('tablo bulundu', `${table.rows.length} satır`);

  // Visualforce re-renders parts of the page with AJAX, which drops our toolbar and columns.
  // Put the toolbar back if only it went away; start over if the table was replaced.
  let restarting = false;
  const keeper = new MutationObserver(() => {
    if (hostEl.isConnected || restarting) return;
    if (table.isConnected) {
      log('çubuk silindi, geri eklendi');
      table.before(hostEl);
      if (!doc.getElementById('sftk-cs-style')) doc.head.append(h('style', { id: 'sftk-cs-style' }, PAGE_CSS));
      return;
    }
    restarting = true;
    keeper.disconnect();
    log('tablo yeniden çizildi, yeniden kuruluyor');
    setTimeout(() => start({ send, url, doc }), 300);
  });
  keeper.observe(doc.body, { childList: true, subtree: true });

  const search = h('input', {
    type: 'search', placeholder: 'Ad, API adı, tür veya değiştiren ile ara…', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Bileşen ara',
    oninput: () => { state.q = search.value; apply(); },
    onkeydown: (e) => { if (e.key === 'Enter') e.preventDefault(); },
  });
  const countEl = h('span', { class: 'count' });
  const chipsEl = h('div', { class: 'chips' });
  const compareEl = h('div', { class: 'compare' });
  const msgEl = h('div', { class: 'msg' });
  const actionsEl = h('div', { class: 'actions' });

  const pager = [...doc.querySelectorAll('a[href]')].some((a) => /[?&](lsr|rowsperpage)=/.test(a.getAttribute('href')));
  const title = { add: 'Change set\'e bileşen ekle', outbound: 'Giden change set', inbound: 'Gelen change set' }[kind];
  bar.append(
    h('div', { class: 'top' },
      h('img', { class: 'logo', src: chrome.runtime.getURL('icons/icon48.png'), alt: '', width: 22, height: 22 }),
      h('div', { class: 'title' }, h('strong', {}, 'SF Toolkit'), h('span', {}, title)),
      pager ? h('a', { class: 'btn ghost', href: cs.allRowsUrl(url), target: '_self', title: 'Tüm satırları tek sayfada göster' }, icon('columns', 14), 'Tümünü tek sayfada göster') : '',
      h('button', {
        class: 'btn ghost', type: 'button', title: 'Sorun bildirmek için sayfa yapısını ve yardımcının kaydını kopyalar',
        onclick: () => navigator.clipboard.writeText(diagnostics(doc, url)).then(() => note('Tanı bilgisi kopyalandı. Sohbete yapıştırabilirsiniz.')),
      }, 'Tanı'),
    ),
    h('div', { class: 'row' }, h('label', { class: 'search' }, icon('search', 15), search), countEl, actionsEl),
    h('div', { class: 'row' }, compareEl, chipsEl),
    msgEl,
  );

  if (kind === 'add') {
    actionsEl.append(
      h('button', { class: 'btn', type: 'button', onclick: () => select(true) }, icon('check', 14), 'Görünenleri seç'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => select(false) }, 'Seçimi temizle'),
    );
  }

  function select(on) {
    let n = 0;
    for (const r of rows) {
      if (!r.box || r.box.disabled || r.el.classList.contains('sftk-hidden')) continue;
      if (r.box.checked !== on) {
        r.box.checked = on;
        r.box.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (on) n++;
    }
    note(on ? `${n} bileşen seçildi. Eklemek için Salesforce'un "Add To Change Set" butonunu kullanın.` : 'Seçim temizlendi.');
  }

  let noteTimer;
  function note(text, tone = '') {
    clearTimeout(noteTimer);
    msgEl.className = `msg ${tone}`;
    msgEl.textContent = text;
    if (!tone) noteTimer = setTimeout(renderMessage, 4000);
  }

  function renderMessage() {
    const parts = [];
    if (state.errors.length) parts.push(`Bazı türler okunamadı: ${state.errors.map((e) => `${e.type} (${e.message})`).join(', ')}`);
    if (state.compareError) parts.push(state.compareError);
    msgEl.className = parts.length ? 'msg danger' : 'msg';
    msgEl.textContent = parts.join(' · ');
  }

  // --- Filter, sort -----------------------------------------------------------
  function sortBy(key) {
    const same = state.sort.key === key;
    state.sort = { key, dir: same ? (state.sort.dir === 'asc' ? 'desc' : 'asc') : key === 'modified' ? 'desc' : 'asc' };
    apply();
  }

  function apply() {
    const visible = new Set(cs.filterRows(rows, state.q, state.status));
    const sorted = cs.sortRows(rows, state.sort.key, state.sort.dir);
    const frag = doc.createDocumentFragment();
    for (const r of sorted) {
      r.el.classList.toggle('sftk-hidden', !visible.has(r));
      frag.append(r.el);
    }
    body.append(frag);
    if (headerRow) {
      [...headerRow.cells].forEach((th) => th.removeAttribute('data-sftk-sort'));
      const th = typeof state.sort.key === 'number' ? headerRow.cells[state.sort.key] : ths[state.sort.key];
      th?.setAttribute('data-sftk-sort', state.sort.dir);
    }
    countEl.textContent = visible.size === rows.length ? `${rows.length} bileşen` : `${visible.size} / ${rows.length} bileşen`;
    renderChips();
  }

  function renderChips() {
    if (!rows.some((r) => r.compare)) { chipsEl.replaceChildren(); return; }
    const counts = cs.statusCounts(rows);
    const chip = (key, label, tone = '') => h('button', {
      class: `chip ${tone}${state.status === key ? ' active' : ''}`, type: 'button',
      onclick: () => { state.status = state.status === key && key !== 'all' ? 'all' : key; apply(); },
    }, label, h('b', {}, String(counts[key] ?? 0)));
    chipsEl.replaceChildren(
      chip('all', 'Tümü'),
      ...['missing', 'different', 'same', 'exists', 'error'].filter((k) => counts[k]).map((k) => chip(k, cs.STATUS[k].label, cs.STATUS[k].tone)),
    );
  }

  // --- Cells ------------------------------------------------------------------
  function renderInfo(r) {
    const i = r.info;
    if (!i) {
      r.td.name.replaceChildren(r.id ? h('span', { class: 'sftk-muted', title: 'Bu bileşen türü için ek bilgi yok' }, '—') : '');
      r.td.by.replaceChildren();
      r.td.type?.replaceChildren();
      r.td.modified.replaceChildren();
      return;
    }
    r.td.type?.replaceChildren(h('span', { class: 'sftk-type' }, i.type));
    r.td.name.replaceChildren(h('span', {
      class: 'sftk-api', title: `${i.type} · kopyalamak için tıkla`,
      onclick: () => navigator.clipboard.writeText(i.name).then(() => note(`Kopyalandı: ${i.name}`)),
    }, i.name));
    r.td.by.replaceChildren(i.by ?? '');
    r.td.modified.replaceChildren(h('span', { class: 'sftk-date', title: fmtDate(i.modified) }, fmtDate(i.modified)), h('span', { class: 'sftk-sub' }, relative(i.modified)));
  }

  function renderCompare(r) {
    const c = r.compare;
    if (!c) { r.td.status.replaceChildren(r.id ? h('span', { class: 'sftk-muted' }, '—') : ''); return; }
    const s = cs.STATUS[c.status];
    const pill = h('span', { class: `sftk-pill ${s.tone}`, title: c.message ?? '' }, s.label);
    const parts = [pill];
    if (c.status === 'different' && r.info?.orgCompare) {
      parts.push(h('a', { class: 'sftk-diff', title: 'Farkı tam ekran Org Karşılaştırma\'da aç', onclick: () => openDiff(r) }, 'Farkı gör ↗'));
    }
    if (c.targetModified) {
      // A later change in the target only matters when the content differs (or wasn't compared).
      const newer = c.status === 'same' ? null : cs.newerSide(r.info?.modified, c.targetModified);
      parts.push(h('span', { class: `sftk-sub${newer === 'target' ? ' newer' : ''}`, title: `Hedefte son değişiklik: ${fmtDate(c.targetModified)}${c.targetBy ? ` · ${c.targetBy}` : ''}` },
        newer === 'target' ? `Hedef daha yeni · ${c.targetBy ?? ''}` : `Hedef: ${relative(c.targetModified)}${c.targetBy ? ` · ${c.targetBy}` : ''}`));
    }
    r.td.status.replaceChildren(...parts);
  }

  function openDiff(r) {
    send({ type: 'open', route: 'orgCompare', params: { b: state.target, type: r.info.orgCompare, q: r.info.key, run: '1' } }).catch((err) => note(err.message, 'danger'));
  }

  // --- Compare ------------------------------------------------------------------
  function renderCompareControls() {
    const others = state.orgs.filter((o) => !o.current);
    if (!others.length) {
      compareEl.replaceChildren(h('span', { class: 'hint' }, icon('compare', 14), 'Başka bir org\'la karşılaştırmak için o org\'a da bu tarayıcıda giriş yapın.'));
      return;
    }
    if (!others.some((o) => o.apiHost === state.target)) state.target = others[0].apiHost;
    const sel = h('select', { 'aria-label': 'Hedef org', onchange: () => { state.target = sel.value; store.set(STORE_TARGET, sel.value); } },
      others.map((o) => h('option', { value: o.apiHost, selected: o.apiHost === state.target }, cs.orgLabel(o, state.orgs))));
    const busy = Boolean(state.comparing);
    compareEl.replaceChildren(
      h('span', { class: 'label' }, icon('compare', 14), 'Hedef org'),
      sel,
      h('button', { class: 'btn primary', type: 'button', disabled: busy || state.loading, onclick: compare },
        busy ? `Karşılaştırılıyor ${state.comparing.done}/${state.comparing.total}` : 'Karşılaştır'),
    );
  }

  async function compare() {
    const items = rows.filter((r) => r.info).map((r) => ({ id: r.info.id, prefix: r.info.prefix, key: r.info.key, localName: r.info.localName }));
    if (!items.length) { note(whyNoInfo(), 'danger'); return; }
    const target = state.target;
    log('karşılaştırma başladı', `${items.length} bileşen → ${target}`);
    const byId = new Map(rows.filter((r) => r.info).map((r) => [r.info.id, r]));
    state.compareError = null;
    state.comparing = { done: 0, total: items.length };
    ths.status.classList.remove('sftk-hidden');
    for (const r of rows) {
      r.td.status.classList.remove('sftk-hidden');
      r.compare = r.info ? { status: 'pending' } : null;
      renderCompare(r);
    }
    renderCompareControls();
    apply();
    for (let i = 0; i < items.length; i += COMPARE_BATCH) {
      const part = items.slice(i, i + COMPARE_BATCH);
      try {
        const result = await send({ type: 'changeSet', action: 'compare', target, items: part });
        log('karşılaştırma yanıtı', `${result?.length ?? 0} sonuç`);
        for (const c of result) {
          const r = byId.get(c.id);
          if (r) { r.compare = c; renderCompare(r); }
        }
      } catch (err) {
        state.compareError = `Karşılaştırma hatası: ${err.message}`;
        log('karşılaştırma hatası', err.message);
        part.forEach((it) => { const r = byId.get(it.id); r.compare = { status: 'error', message: err.message }; renderCompare(r); });
      }
      state.comparing.done = Math.min(items.length, i + COMPARE_BATCH);
      renderCompareControls();
    }
    state.comparing = null;
    renderCompareControls();
    renderMessage();
    apply();
  }

  // --- Load ---------------------------------------------------------------------
  apply();
  compareEl.append(h('span', { class: 'hint' }, 'Org\'lar yükleniyor…'));
  state.target = store.get(STORE_TARGET);

  const ids = rows.map((r) => r.id).filter(Boolean);
  log('satırlar', `${rows.length} satır, ${ids.length} ID${ids.length ? ` (örnek: ${ids.slice(0, 3).join(', ')})` : ''}`);
  if (!ids.length) log('ilk satır', rows[0]?.el.outerHTML.replace(/\s+/g, ' ').slice(0, 600));

  /** Why no row has component info, in words the user can act on. */
  function whyNoInfo() {
    if (!ids.length) return `Satırlarda bileşen ID'si bulunamadı (${rows.length} satır). "Tanı"ya basıp sonucu iletin.`;
    if (state.errors.length) return `Bileşen bilgisi alınamadı: ${state.errors.map((e) => `${e.type}: ${e.message}`).join(' · ')}`;
    if (state.unsupported.length) return `Bu bileşen türü henüz desteklenmiyor (ID öneki: ${state.unsupported.join(', ')}). "Tanı"ya basıp sonucu iletin.`;
    return `Satırlardaki ${ids.length} ID için Salesforce kayıt döndürmedi (örnek: ${ids[0]}). "Tanı"ya basıp sonucu iletin.`;
  }
  const [info, orgs] = await Promise.allSettled([
    send({ type: 'changeSet', action: 'info', ids }),
    send({ type: 'orgs' }),
  ]);
  state.loading = false;
  if (info.status === 'fulfilled') {
    const byId = new Map(info.value.items.map((i) => [i.id, i]));
    // Ids from the page may be 15 or 18 characters.
    for (const r of rows) r.info = r.id ? byId.get(r.id) ?? byId.get([...byId.keys()].find((k) => k.startsWith(r.id))) ?? null : null;
    state.errors = info.value.errors;
    state.unsupported = info.value.unsupported ?? [];
    log('bilgi', `${info.value.items.length}/${ids.length} bileşen${state.unsupported.length ? `, desteklenmeyen önek: ${state.unsupported.join(',')}` : ''}${info.value.errors.length ? `, hatalar: ${info.value.errors.map((e) => `${e.type}: ${e.message}`).join(' | ')}` : ''}`);
  } else {
    state.errors = [{ type: 'Tümü', message: info.reason.message }];
    log('bilgi hatası', info.reason.message);
  }
  rows.forEach(renderInfo);
  if (!ids.length) state.errors.push({ type: 'Satırlar', message: 'bileşen ID\'si okunamadı; arama ve sıralama çalışır, API adı ve karşılaştırma çalışmaz' });
  state.orgs = orgs.status === 'fulfilled' ? orgs.value : [];
  renderCompareControls();
  renderMessage();
  apply();
  return { rows, state };
}

async function waitFor(fn, timeout) {
  const found = fn();
  if (found || timeout <= 0) return found;
  return new Promise((resolve) => {
    const obs = new MutationObserver(() => {
      const el = fn();
      if (el) { obs.disconnect(); clearTimeout(timer); resolve(el); }
    });
    const timer = setTimeout(() => { obs.disconnect(); resolve(null); }, timeout);
    obs.observe(document.body, { childList: true, subtree: true });
  });
}
