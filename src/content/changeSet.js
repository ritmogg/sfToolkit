// Change set pages (Classic, shown in an iframe in Lightning Setup): adds API name,
// last modified by/date and target-org state columns to the component table, plus
// search, sorting, status filters and "select visible". Read-only, except the add queue's
// auto mode (CLAUDE.md exception 9): after one confirmation it presses Salesforce's own
// "Add To Change Set" / "Add" buttons for the picked components. Nothing is removed.
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import * as cs from './changeSetData.js';
import { t, tk, locale } from '../i18n/index.js';
import { loadLang } from '../i18n/store.js';

const STORE_TARGET = 'sf-toolkit:csTarget';
// Last date range / modifier, shared by the change set pages so the add page opens with the same range.
const STORE_RANGE = 'sf-toolkit:csRange';
const COMPARE_BATCH = 150;
// Components picked in the org scan, added type by type on the add page.
const STORE_QUEUE = 'sf-toolkit:csQueue';
// Components in a change set (15-char ids), saved by its detail page: the add page's org scan
// leaves them out. Key + change set id.
const STORE_MEMBERS = 'sf-toolkit:csMembers:';
// Last automatic type switch on the add page (loop guard).
const SWITCH_KEY = 'sf-toolkit:csQueueSwitch';

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

async function chromeSend(msg) {
  let res;
  try {
    res = await chrome.runtime.sendMessage(msg);
  } catch {
    throw new Error(t('Eklenti güncellendi; sayfayı yenileyin.'));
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

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) : '');
function relative(iso) {
  if (!iso) return '';
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  if (days <= 0) return t('bugün');
  if (days === 1) return t('dün');
  if (days < 30) return t('{n} gün önce', { n: days });
  if (days < 365) return t('{n} ay önce', { n: Math.floor(days / 30) });
  return t('{n} yıl önce', { n: Math.floor(days / 365) });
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
  const lists = [...doc.querySelectorAll('table.list')].filter((tb) => !tb.querySelector('table')).map((table) => ({ table, n: [...table.rows].filter(isDataRow).length })).filter((x) => x.n);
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
  doc.addEventListener('submit', (e) => log('form gönderildi', /* i18n-ignore */ e.target?.getAttribute?.('action') ?? ''), true);
  window.addEventListener('pagehide', () => {
    log('sayfadan çıkılıyor'); // i18n-ignore: diagnostics log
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
    pagerLinks: pagerLinks(doc),
    forms: [...doc.forms].slice(0, 3).map((f) => `${f.method} ${(f.getAttribute('action') ?? '').replace(/([?&](id|cid)=)[^&]+/g, '$1…')}`),
    tables: [...doc.querySelectorAll('table')].filter((tb) => tb.rows.length > 1).slice(0, 12).map((tb) => ({
      class: tb.className,
      id: tb.id,
      rows: tb.rows.length,
      header: tb.rows[0]?.textContent.replace(/\s+/g, ' ').trim().slice(0, 160),
      sample: tb.rows[1]?.outerHTML.replace(/\s+/g, ' ').slice(0, 900),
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
      h('div', { class: 'title' }, h('strong', {}, 'SF Toolkit'), h('span', {}, t('Change set yardımcısı'))),
      h('button', {
        class: 'btn', type: 'button',
        onclick: () => navigator.clipboard.writeText(diagnostics(doc, url)).then(() => { msg.textContent = t('Tanı bilgisi kopyalandı. Sohbete yapıştırabilirsiniz.'); }),
      }, t('Tanı bilgisini kopyala'))),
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
  await loadLang().catch(() => {});
  if (!trace.length) watchPage(doc);
  log('başladı', kind); // i18n-ignore: diagnostics log
  // An empty email template folder has only a header row; keep the helper (search all folders) there too.
  const table = await waitFor(() => findTable(doc) ?? (kind === 'emailTemplates' || kind === 'emailAlerts' ? doc.querySelector('table.list') : null), 10000);
  if (!table) {
    log('tablo bulunamadı'); // i18n-ignore: diagnostics log
    diagnosticBar(doc, url, t('Bileşen tablosu bulunamadı. Bu sayfanın yapısı beklenenden farklı.'));
    return null;
  }

  // Salesforce shows the list one page at a time; the other pages are fetched and merged below,
  // otherwise sorting (e.g. by last modified) would only cover this page.
  const paging = pagingOf(doc, url);

  if (!doc.getElementById('sftk-cs-style')) doc.head.append(h('style', { id: 'sftk-cs-style' }, PAGE_CSS));
  const headerRow = [...table.rows].find(isHeaderRow);
  const dataRows = [...table.rows].filter(isDataRow);
  const body = dataRows[0]?.parentElement ?? table.tBodies[0];
  // Sorted rows go back where the list was, above any trailing Salesforce rows (pager, totals).
  const anchor = dataRows.at(-1)?.nextSibling ?? null;
  const origCols = headerRow ? headerRow.cells.length : dataRows[0].cells.length;

  const makeRow = (el, index) => ({
    index,
    el,
    id: rowId(el),
    box: kind === 'add' ? el.querySelector('input[type="checkbox"]') : null,
    cells: [...el.cells].map((c) => c.textContent.trim()),
    text: el.textContent.replace(/\s+/g, ' ').trim(),
    info: null,
    compare: null,
  });
  const rows = dataRows.map(makeRow);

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
    pages: null, // { loading } | { loaded } | { stopped } for the list's other pages
    range: null, // { from, to, by } table filter
    scan: null, // org scan result for the range
    pick: new Set(), // scan rows picked for the add queue (ids)
    deps: null, // missing dependencies of the outbound change set's components
    depPick: new Set(), // missing dependencies picked for the add queue (ids)
    depCompare: new Map(), // id15 → compare status of a missing dependency in the target org
    depChecking: false,
  };
  // The add page's type picker is a POST form, so the URL may not carry the change set id any more.
  const csId = cs.changeSetIdFrom(url, [
    ...[...doc.forms].map((f) => f.getAttribute('action')),
    ...[...doc.querySelectorAll('input[type="hidden"]')].map((i) => i.value),
    ...[...doc.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
  ]);
  log('change set', csId ?? 'Id bulunamadı'); // i18n-ignore: diagnostics log
  /** Ids already in the change set: this page's list on the detail page, the remembered list on the add page. */
  const setMembers = () => {
    if (kind === 'outbound') return rows.map((r) => r.id).filter(Boolean);
    if (!csId) return null;
    try { return JSON.parse(store.get(STORE_MEMBERS + csId) ?? 'null'); } catch { return null; }
  };
  const saveMembers = () => {
    if (kind === 'outbound' && csId) store.set(STORE_MEMBERS + csId, JSON.stringify(rows.map((r) => r.id?.slice(0, 15)).filter(Boolean)));
  };

  // --- Table columns ---------------------------------------------------------
  // The detail page already has Salesforce's own Type column; the add page lists one type but doesn't say which.
  const hasTypeColumn = [...(headerRow?.cells ?? [])].some((th) => /^(type|tür|tip|bileşen türü|component type)$/i.test(th.textContent.trim())); // i18n-ignore: Salesforce header text
  const COLS = [...(hasTypeColumn || kind === 'emailTemplates' || kind === 'emailAlerts' ? [] : [['type', t('Tür')]]), ['name', t('API Adı')], ['by', t('Son Değiştiren')], ['modified', t('Son Değişiklik')], ['status', t('Hedef Org')]];
  const ths = Object.fromEntries(COLS.map(([key, label]) => [key, h('th', { class: 'sftk-th sftk-sortable', scope: 'col', title: t('Sırala'), onclick: () => sortBy(key) }, label)]));
  ths.status.classList.add('sftk-hidden');
  if (headerRow) {
    headerRow.append(...COLS.map(([key]) => ths[key]));
    [...headerRow.cells].slice(0, origCols).forEach((th, i) => {
      if (!th.textContent.trim() || th.querySelector('input')) return;
      th.classList.add('sftk-sortable');
      th.title = t('Sırala');
      th.addEventListener('click', (e) => {
        // Salesforce's own sort links reload the page; sort in place instead.
        e.preventDefault();
        sortBy(i);
      }, true);
    });
  }
  function addCells(r) {
    const hidden = (key) => key === 'status' && ths.status.classList.contains('sftk-hidden');
    r.td = Object.fromEntries(COLS.map(([key]) => [key, h('td', { class: `dataCell sftk-td-${key}${hidden(key) ? ' sftk-hidden' : ''}` })]));
    r.el.append(...COLS.map(([key]) => r.td[key]));
    if (r.id) r.td.name.append(h('span', { class: 'sftk-muted' }, '…'));
  }
  rows.forEach(addCells);

  // --- Toolbar (shadow root) -----------------------------------------------
  const hostEl = h('div', { id: 'sftk-cs-root', style: 'display:block;margin:8px 0 10px' });
  const root = hostEl.attachShadow({ mode: 'open' });
  const css = await fetch(chrome.runtime.getURL('src/content/changeSet.css')).then((r) => r.text()).catch(() => '');
  root.append(h('style', {}, css));
  const bar = h('div', { class: 'bar' });
  root.append(bar);
  table.before(hostEl);
  log('tablo bulundu', /* i18n-ignore */ `${table.rows.length} satır · sütunlar: ${[...(headerRow?.cells ?? [])].slice(0, origCols).map((c) => c.textContent.trim()).join(' | ')} · sayfalama: ${paging.pager ? 'var' : 'yok'}${paging.next ? ` (${paging.next.base.replace(/([?&](id|cid)=)[^&]+/g, '$1…')})` : ''}, toplam ${paging.total ?? '?'}`);

  // Visualforce re-renders parts of the page with AJAX, which drops our toolbar and columns.
  // Put the toolbar back if only it went away; start over if the table was replaced.
  let restarting = false;
  const keeper = new MutationObserver(() => {
    if (hostEl.isConnected || restarting) return;
    if (table.isConnected) {
      log('çubuk silindi, geri eklendi'); // i18n-ignore: diagnostics log
      table.before(hostEl);
      if (!doc.getElementById('sftk-cs-style')) doc.head.append(h('style', { id: 'sftk-cs-style' }, PAGE_CSS));
      return;
    }
    restarting = true;
    keeper.disconnect();
    log('tablo yeniden çizildi, yeniden kuruluyor'); // i18n-ignore: diagnostics log
    setTimeout(() => start({ send, url, doc }), 300);
  });
  keeper.observe(doc.body, { childList: true, subtree: true });

  const search = h('input', {
    type: 'search', placeholder: kind === 'emailTemplates' ? t('Şablon ara — bu klasörde ve tüm klasörlerde (ad, API adı, konu)…')
      : kind === 'emailAlerts' ? t('Alert ara (açıklama, API adı, şablon, nesne, değiştiren)…') : t('Ad, API adı, tür veya değiştiren ile ara…'), spellcheck: 'false', autocomplete: 'off', 'aria-label': t('Bileşen ara'),
    oninput: () => { state.q = search.value; apply(); searchAllFolders(); },
    onkeydown: (e) => { if (e.key === 'Enter') e.preventDefault(); },
  });
  const countEl = h('span', { class: 'count' });
  const chipsEl = h('div', { class: 'chips' });
  const compareEl = h('div', { class: 'compare' });
  const msgEl = h('div', { class: 'msg' });
  const allEl = h('div', { class: 'all-folders' });
  const scanEl = h('div', { class: 'all-folders scan' });
  const depsEl = h('div', { class: 'all-folders scan deps' });
  const queueEl = h('div', { class: 'queue' });

  // --- Date range: table filter + org scan ---------------------------------------
  let saved = null;
  try { saved = JSON.parse(store.get(STORE_RANGE) ?? 'null'); } catch { /* ignore */ }
  const stop = (e) => { if (e.key === 'Enter') e.preventDefault(); };
  const fromIn = h('input', { type: 'date', class: 'date', 'aria-label': t('Başlangıç tarihi'), value: saved?.from ?? '', onchange: rangeChanged });
  const toIn = h('input', { type: 'date', class: 'date', 'aria-label': t('Bitiş tarihi'), value: saved?.to ?? '', onchange: rangeChanged });
  const byIn = h('input', { type: 'search', class: 'by', placeholder: t('Değiştiren'), 'aria-label': t('Değiştiren'), spellcheck: 'false', value: saved?.by ?? '', oninput: rangeChanged, onkeydown: stop });
  // The org scan answers "what changed in this range"; on the outbound page it shows what's missing from the set.
  const canScan = kind === 'outbound' || kind === 'add';
  const scanBtn = canScan ? h('button', { class: 'btn', type: 'button', title: t('Desteklenen tüm türlerde bu aralıkta değişen bileşenleri org\'dan listeler (salt-okunur)'), onclick: scan }, icon('search', 14), t('Org\'da değişenleri listele')) : '';
  const rangeRow = h('div', { class: 'row range' },
    h('span', { class: 'label' }, icon('history', 14), t('Değişiklik aralığı')),
    fromIn, h('span', { class: 'dash' }, '–'), toIn, byIn,
    h('button', { class: 'btn ghost', type: 'button', onclick: clearRange }, t('Temizle')),
    scanBtn);

  function readRange() {
    const days = cs.rangeFromInputs(fromIn.value, toIn.value);
    const by = byIn.value.trim();
    return { days, by, bad: Boolean(fromIn.value && toIn.value && !days) };
  }

  function rangeChanged() {
    const { days, by, bad } = readRange();
    store.set(STORE_RANGE, JSON.stringify({ from: fromIn.value, to: toIn.value, by }));
    state.range = days || by ? { ...(days ?? {}), by } : null;
    rangeRow.classList.toggle('on', Boolean(state.range));
    if (bad) note(t('Başlangıç tarihi bitişten sonra olamaz.'), 'danger');
    apply();
    if (state.scan) renderScan();
  }

  function clearRange() {
    fromIn.value = '';
    toIn.value = '';
    byIn.value = '';
    state.scan = null;
    scanEl.replaceChildren();
    rangeChanged();
  }

  async function scan() {
    const { days } = readRange();
    if (!days) { note(t('Önce bir başlangıç ve/veya bitiş tarihi seçin.'), 'danger'); return; }
    const from = days.from ?? '2000-01-01T00:00:00.000Z';
    const to = days.to ?? new Date(Date.now() + 86400000).toISOString();
    scanBtn.disabled = true;
    scanEl.replaceChildren(h('div', { class: 'hint' }, t('Org taranıyor… (tüm desteklenen türler)')));
    try {
      state.scan = await send({ type: 'changeSet', action: 'changed', from, to });
      log('org taraması', /* i18n-ignore */ `${state.scan.items.length} bileşen${state.scan.errors.length ? `, hatalar: ${state.scan.errors.map((e) => e.type).join(',')}` : ''}`);
      renderScan();
    } catch (err) {
      scanEl.replaceChildren(h('div', { class: 'msg danger' }, t('Org taranamadı: {message}', { message: err.message })));
    } finally {
      scanBtn.disabled = false;
    }
  }

  function renderScan() {
    const res = state.scan;
    const listedLabel = kind === 'outbound' ? t('Change set\'te') : t('Bu listede');
    const members = setMembers();
    // Components already in the change set are never offered again.
    const { rows: list, total, missing, inSetCount } = cs.scanRows(res.items, { by: byIn.value, listed: kind === 'outbound' ? [] : rows.map((r) => r.id), inSet: members ?? [] });
    const shown = list.slice(0, 300);
    const canQueue = kind === 'outbound' || kind === 'add';
    const pickable = (i) => !(kind === 'outbound' && i.listed);
    for (const id of state.pick) if (!list.some((i) => i.id === id && pickable(i))) state.pick.delete(id);
    const picked = state.pick.size;
    const scrollTop = scanEl.querySelector('.all-list')?.scrollTop ?? 0;
    const allPicked = () => list.filter(pickable).every((i) => state.pick.has(i.id));
    // Ticking a row only updates these two buttons, so the list keeps its scroll position.
    const toggleBtn = canQueue ? h('button', {
      class: 'btn ghost', type: 'button', title: t('Listede görünen (eklenebilir) tüm bileşenleri seçer'),
      onclick: () => { const on = !allPicked(); list.filter(pickable).forEach((i) => (on ? state.pick.add(i.id) : state.pick.delete(i.id))); renderScan(); },
    }, allPicked() && picked ? t('Seçimi kaldır') : t('Tümünü seç')) : '';
    const addBtn = canQueue ? h('button', {
      class: 'btn primary', type: 'button', disabled: !picked,
      title: t('Seçilenleri türlerine göre sıraya alır; Add sayfasında tür açılır ve satırlar işaretlenir, eklemeyi siz onaylarsınız'),
      onclick: queuePicked,
    }) : '';
    const updatePick = () => {
      if (!canQueue) return;
      addBtn.disabled = !state.pick.size;
      addBtn.replaceChildren(icon('plus', 13), state.pick.size ? t('Seçilenleri change set\'e ekle ({n})', { n: state.pick.size }) : t('Seçilenleri change set\'e ekle'));
      toggleBtn.textContent = allPicked() && state.pick.size ? t('Seçimi kaldır') : t('Tümünü seç');
    };
    updatePick();
    const head = kind === 'outbound'
      ? t('Org\'da bu aralıkta {total} bileşen değişmiş · {missing} tanesi change set\'te yok', { total, missing })
      : t('Org\'da bu aralıkta {total} bileşen değişmiş', { total });
    scanEl.replaceChildren(
      h('div', { class: 'all-head' }, icon('history', 13), head,
        h('span', { class: 'spacer' }),
        toggleBtn,
        addBtn,
        h('button', { class: 'btn ghost', type: 'button', onclick: () => navigator.clipboard.writeText(cs.scanText(list, listedLabel)).then(() => note(t('{n} satır kopyalandı (tablo olarak yapıştırılabilir).', { n: list.length }))) }, icon('copy', 13), t('Kopyala')),
        h('button', { class: 'btn ghost', type: 'button', title: t('Kapat'), onclick: () => { state.scan = null; scanEl.replaceChildren(); } }, icon('close', 13))),
      res.errors.length || res.truncated.length
        ? h('div', { class: 'msg warn' }, [
          res.errors.length ? t('Okunamayan türler: {list}', { list: res.errors.map((e) => `${t(e.type)} (${e.message})`).join(', ') }) : '',
          res.truncated.length ? t('İlk 500 kayıtla sınırlandı: {types}', { types: res.truncated.map((x) => t(x)).join(', ') }) : '',
        ].filter(Boolean).join(' · '))
        : '',
      inSetCount ? h('div', { class: 'hint' }, t('{n} bileşen zaten change set\'te olduğu için listelenmiyor.', { n: inSetCount })) : '',
      kind === 'outbound' && state.pages?.loading ? h('div', { class: 'hint' }, t('Change set listesinin diğer sayfaları yükleniyor; yüklenince oradaki bileşenler de gizlenecek.')) : '',
      kind === 'outbound' && state.pages?.stopped ? h('div', { class: 'msg warn' }, t('Change set listesinin tamamı okunamadı ({message}); change set\'teki bazı bileşenler yine de listelenebilir.', { message: state.pages.stopped })) : '',
      kind === 'add' && !members ? h('div', { class: 'hint' }, t('Change set\'teki bileşenler henüz bilinmiyor; change set sayfasını bir kez açınca buradan da gizlenir.')) : '',
      shown.length
        ? h('ul', { class: 'all-list' }, shown.map((i) => h('li', {},
          h('div', { class: 'all-main' },
            canQueue ? h('input', {
              type: 'checkbox', class: 'pick', 'aria-label': t('{name} seç', { name: i.name }),
              checked: state.pick.has(i.id), disabled: !pickable(i),
              onchange: (e) => { if (e.target.checked) state.pick.add(i.id); else state.pick.delete(i.id); updatePick(); },
            }) : '',
            h('span', { class: 'sftk-type-tag' }, t(i.type)),
            h('span', { class: 'all-name mono', title: t('Kopyalamak için tıkla'), onclick: () => navigator.clipboard.writeText(i.name).then(() => note(t('Kopyalandı: {name}', { name: i.name }))) }, i.name),
            h('span', { class: 'spacer' }),
            i.listed ? h('span', { class: 'tag ok' }, listedLabel) : kind === 'outbound' ? h('span', { class: 'tag' }, t('Eksik')) : ''),
          h('div', { class: 'all-sub' }, `${fmtDate(i.modified)} · ${relative(i.modified)}${i.by ? ` · ${i.by}` : ''}`))))
        : h('div', { class: 'hint' }, inSetCount ? t('Bu aralıkta değişen her şey change set\'te.') : t('Bu aralıkta değişen bileşen yok.')),
      list.length > shown.length ? h('div', { class: 'hint' }, t('İlk {n} satır gösteriliyor; tamamı için "Kopyala".', { n: shown.length })) : '',
      canQueue ? h('div', { class: 'hint' }, t('Seçip "Seçilenleri change set\'e ekle" deyin: tek onayla tüm türler otomatik eklenir ya da adım adım (tür açılır, satırlar işaretlenir, butona siz basarsınız) ilerlersiniz.')) : '',
    );
    const listEl = scanEl.querySelector('.all-list');
    if (listEl) listEl.scrollTop = scrollTop;
  }

  // --- Missing dependencies (outbound) ---------------------------------------------
  // What the set's components reference (Tooling MetadataComponentDependency, read-only)
  // that is not in the set; picked items go to the add queue like the scan rows.
  const depsBtn = kind === 'outbound' ? h('button', {
    class: 'btn', type: 'button', onclick: findDeps,
    title: t('Change set\'teki bileşenlerin kullandığı ama change set\'te olmayan özel bileşenleri bulur (salt-okunur)'),
  }, icon('link', 14), t('Eksikleri bul')) : '';

  async function findDeps() {
    const ids = rows.map((r) => r.id).filter(Boolean);
    if (!ids.length) { note(whyNoInfo(), 'danger'); return; }
    depsBtn.disabled = true;
    depsEl.replaceChildren(h('div', { class: 'hint' }, t('Bağımlılıklar aranıyor… ({n} bileşen)', { n: ids.length })));
    try {
      state.deps = await send({ type: 'changeSet', action: 'dependencies', ids });
      state.depPick.clear();
      state.depCompare = new Map();
      log('eksik bağımlılıklar', /* i18n-ignore */ `${state.deps.items.length} eksik, ${state.deps.manual.length} elle${state.deps.errors.length ? `, hatalar: ${state.deps.errors.map((e) => e.type).join(',')}` : ''}`);
      renderDeps();
    } catch (err) {
      depsEl.replaceChildren(h('div', { class: 'msg danger' }, t('Bağımlılıklar okunamadı: {message}', { message: err.message })));
    } finally {
      depsBtn.disabled = false;
    }
  }

  /** Whether each missing dependency already exists in the target org (same compare as the table). */
  async function checkDepsInTarget() {
    const list = state.deps.items.filter((i) => i.key && i.localName);
    state.depChecking = true;
    list.forEach((i) => state.depCompare.set(i.id.slice(0, 15), 'pending'));
    renderDeps();
    try {
      for (let n = 0; n < list.length; n += COMPARE_BATCH) {
        const part = list.slice(n, n + COMPARE_BATCH).map((i) => ({ id: i.id, prefix: i.prefix, key: i.key, localName: i.localName }));
        const result = await send({ type: 'changeSet', action: 'compare', target: state.target, items: part });
        for (const c of result) state.depCompare.set(String(c.id).slice(0, 15), c.status);
      }
    } catch (err) {
      list.forEach((i) => { if (state.depCompare.get(i.id.slice(0, 15)) === 'pending') state.depCompare.set(i.id.slice(0, 15), 'error'); });
      note(t('Hedef org kontrol edilemedi: {message}', { message: err.message }), 'danger');
    }
    state.depChecking = false;
    renderDeps();
  }

  function renderDeps() {
    const res = state.deps;
    if (!res) { depsEl.replaceChildren(); return; }
    const scrollTop = depsEl.querySelector('.all-list')?.scrollTop ?? 0;
    const status = (i) => state.depCompare.get(i.id.slice(0, 15));
    const inTarget = (i) => ['same', 'different', 'exists'].includes(status(i));
    const groups = cs.dependencyGroups(res.items, state.depCompare);
    const allPicked = () => res.items.length > 0 && res.items.every((i) => state.depPick.has(i.id));
    const toggleBtn = h('button', {
      class: 'btn ghost', type: 'button',
      onclick: () => { const on = !allPicked(); res.items.forEach((i) => (on ? state.depPick.add(i.id) : state.depPick.delete(i.id))); renderDeps(); },
    });
    const addBtn = h('button', {
      class: 'btn primary', type: 'button',
      title: t('Seçilenleri türlerine göre ekleme sırasına alır; otomatik ya da adım adım eklenir'),
      onclick: () => {
        const items = res.items.filter((i) => state.depPick.has(i.id));
        state.depPick.clear();
        renderDeps();
        queueItems(items);
      },
    });
    const updatePick = () => {
      addBtn.disabled = !state.depPick.size;
      addBtn.replaceChildren(icon('plus', 13), state.depPick.size ? t('Seçilenleri change set\'e ekle ({n})', { n: state.depPick.size }) : t('Seçilenleri change set\'e ekle'));
      toggleBtn.textContent = allPicked() ? t('Seçimi kaldır') : t('Tümünü seç');
    };
    updatePick();
    const others = state.orgs.filter((o) => !o.current);
    const targetOrg = others.find((o) => o.apiHost === state.target);
    const checked = res.items.some((i) => status(i) && status(i) !== 'pending');
    const lowCount = res.items.filter(inTarget).length;
    const targetBtn = res.items.length && targetOrg ? h('button', {
      class: 'btn', type: 'button', disabled: state.depChecking,
      title: t('Eksiklerin seçili hedef org\'da olup olmadığına bakar (salt-okunur); hedefte olanlar düşük öncelikli olarak sona alınır'),
      onclick: checkDepsInTarget,
    }, icon('compare', 13), state.depChecking ? t('Kontrol ediliyor…') : t('Hedefte kontrol et ({org})', { org: cs.orgLabel(targetOrg, state.orgs) })) : '';
    const pickMissingBtn = checked && lowCount ? h('button', {
      class: 'btn ghost', type: 'button', title: t('Yalnızca hedef org\'da bulunmayanları seçer'),
      onclick: () => { state.depPick.clear(); res.items.filter((i) => status(i) === 'missing').forEach((i) => state.depPick.add(i.id)); renderDeps(); },
    }, t('Hedefte olmayanları seç')) : '';
    const skippedText = [
      res.skipped.standard ? t('{n} standart bileşen', { n: res.skipped.standard }) : '',
      res.skipped.managed ? t('{n} yönetilen paket bileşeni', { n: res.skipped.managed }) : '',
      res.skipped.other ? t('{n} change set dışı tür (profil, kullanıcı…)', { n: res.skipped.other }) : '',
    ].filter(Boolean).join(', ');
    const pill = (i) => {
      const s = status(i);
      if (!s) return '';
      if (s === 'pending') return h('span', { class: 'tag muted' }, t('kontrol ediliyor…'));
      if (s === 'missing') return h('span', { class: 'tag new', title: t('Hedef org\'da yok: change set\'e eklenmezse deploy hata verebilir') }, t('Hedefte yok'));
      if (s === 'error') return h('span', { class: 'tag', title: t('Hedef org kontrol edilemedi') }, t('Hata'));
      return h('span', { class: 'tag info', title: t('Hedef org\'da zaten var; eklemek gerekmeyebilir') }, t('Hedefte var · düşük öncelik'));
    };
    const itemLine = (i) => h('li', { class: inTarget(i) ? 'low' : '' },
      h('div', { class: 'all-main' },
        h('input', {
          type: 'checkbox', class: 'pick', 'aria-label': t('{name} seç', { name: i.name }), checked: state.depPick.has(i.id),
          onchange: (e) => { if (e.target.checked) state.depPick.add(i.id); else state.depPick.delete(i.id); updatePick(); },
        }),
        h('span', { class: 'all-name mono', title: t('Kopyalamak için tıkla'), onclick: () => navigator.clipboard.writeText(i.name).then(() => note(t('Kopyalandı: {name}', { name: i.name }))) }, i.name),
        h('span', { class: 'spacer' }),
        pill(i)),
      h('div', { class: 'all-sub', title: i.refs.map((r) => `${r.name} (${t(r.label)})`).join('\n') },
        i.refs.length === 1 ? t('{name} ({type}) bunu kullanıyor', { name: i.refs[0].name, type: t(i.refs[0].label) }) : t('Kullananlar: {list}', { list: cs.refsText(i.refs) }),
        i.modified ? ` · ${fmtDate(i.modified)}${i.by ? ` · ${i.by}` : ''}` : ''));
    const total = res.items.length + res.manual.length;
    depsEl.replaceChildren(
      h('div', { class: 'all-head' }, icon('link', 13),
        total ? t('Change set\'teki bileşenlerin kullandığı {n} bileşen change set\'te yok', { n: total }) : t('Eksik bağımlılık bulunamadı'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn ghost', type: 'button', title: t('Kapat'), onclick: () => { state.deps = null; depsEl.replaceChildren(); } }, icon('close', 13))),
      res.items.length ? h('div', { class: 'row dep-actions' }, addBtn, toggleBtn, pickMissingBtn, h('span', { class: 'spacer' }), targetBtn) : '',
      res.errors.length || res.truncated
        ? h('div', { class: 'msg warn' }, [
          res.errors.length ? t('Okunamayanlar: {list}', { list: res.errors.map((e) => `${t(e.type)} (${e.message})`).join(', ') }) : '',
          res.truncated ? t('Bir sorgu 2000 satır sınırına ulaştı; liste eksik olabilir.') : '',
        ].filter(Boolean).join(' · '))
        : '',
      groups.length
        ? h('ul', { class: 'all-list dep-list' }, groups.flatMap((g) => [
          h('li', { class: 'grp' }, h('span', { class: 'sftk-type-tag' }, t(g.type)), h('b', {}, String(g.items.length))),
          ...g.items.map(itemLine),
        ]))
        : '',
      res.manual.length
        ? h('div', { class: 'manual' },
          h('div', { class: 'all-sub' }, t('Yardımcının ekleyemediği türler — Salesforce listesinden elle ekleyin:')),
          h('ul', { class: 'all-list dep-list' }, res.manual.map((m) => h('li', {},
            h('div', { class: 'all-main' }, h('span', { class: 'sftk-type-tag' }, t(m.label)), h('span', { class: 'all-name mono' }, m.name)),
            h('div', { class: 'all-sub' }, t('Kullananlar: {list}', { list: cs.refsText(m.refs) }))))))
        : '',
      h('div', { class: 'msg warn' }, t('Referans bulunmaması tam güvence değildir: MetadataComponentDependency (beta) her bağımlılığı göstermez (ör. dinamik Apex referansları, sayfa düzenlerindeki bazı alanlar, rapor/e-posta şablonu içerikleri). Yalnızca doğrudan bağımlılıklar listelenir; eklediklerinizin bağımlılıkları için yeniden "Eksikleri bul" deyin.')),
      skippedText ? h('div', { class: 'hint' }, t('Atlananlar: {list}.', { list: skippedText })) : '',
    );
    const listEl = depsEl.querySelector('.all-list');
    if (listEl) listEl.scrollTop = scrollTop;
  }

  const actionsEl = h('div', { class: 'actions' });

  const isTemplates = kind === 'emailTemplates';
  /** "12 bileşen" / "12 şablon" in the current language. */
  const nounCount = (n) => (isTemplates ? t('{n} şablon', { n }) : kind === 'emailAlerts' ? t('{n} alert', { n }) : t('{n} bileşen', { n }));
  const title = { add: t('Change set\'e bileşen ekle'), outbound: t('Giden change set'), inbound: t('Gelen change set'), emailTemplates: t('E-posta şablonları'), emailAlerts: t('Email alert\'ler') }[kind];
  bar.append(
    h('div', { class: 'top' },
      h('img', { class: 'logo', src: chrome.runtime.getURL('icons/icon48.png'), alt: '', width: 22, height: 22 }),
      h('div', { class: 'title' }, h('strong', {}, 'SF Toolkit'), h('span', {}, title)),
      h('button', {
        class: 'btn ghost', type: 'button', title: t('Sorun bildirmek için sayfa yapısını ve yardımcının kaydını kopyalar'),
        onclick: () => navigator.clipboard.writeText(diagnostics(doc, url)).then(() => note(t('Tanı bilgisi kopyalandı. Sohbete yapıştırabilirsiniz.'))),
      }, t('Tanı')),
    ),
    h('div', { class: 'row' }, h('label', { class: 'search' }, icon('search', 15), search), countEl, actionsEl),
    rangeRow,
    h('div', { class: 'row' }, compareEl, chipsEl),
    msgEl,
    allEl,
    queueEl,
    depsEl,
    scanEl,
  );

  if (kind === 'outbound') {
    actionsEl.append(depsBtn, h('button', {
      class: 'btn', type: 'button', title: t('Deploy Öncesi Kontrol: bağımlılık, hedefte üzerine yazma, test kapsamı, flow ve FLS (salt-okunur, uygulamada açılır)'),
      onclick: () => {
        const ids = rows.map((r) => r.id).filter(Boolean);
        if (!ids.length) { note(whyNoInfo(), 'danger'); return; }
        send({ type: 'open', route: 'deployCheck', params: { ids: ids.join(','), ...(state.target ? { target: state.target } : {}) } }).catch((err) => note(err.message, 'danger'));
      },
    }, icon('shield', 14), t('Deploy kontrolü')));
  }
  if (kind === 'add') {
    actionsEl.append(
      h('button', { class: 'btn', type: 'button', onclick: () => select(true) }, icon('check', 14), t('Görünenleri seç')),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => select(false) }, t('Seçimi temizle')),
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
    note(on ? t('{n} bileşen seçildi. Eklemek için Salesforce\'un "Add To Change Set" butonunu kullanın.', { n }) : t('Seçim temizlendi.'));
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
    if (state.errors.length) parts.push(t('Bazı türler okunamadı: {list}', { list: state.errors.map((e) => `${t(e.type)} (${e.message})`).join(', ') }));
    if (state.compareError) parts.push(state.compareError);
    const p = state.pages;
    const partial = p?.loading
      ? t('Diğer sayfalar yükleniyor… ({count})', { count: nounCount(rows.length) })
      : p?.stopped || (paging.pager && !p) || (paging.total ?? 0) > rows.length
        ? t('Liste sayfalı ve tüm sayfalar yüklenemedi{reason}: {shown}; sıralama, arama ve karşılaştırma yalnızca bunları kapsar. "Tanı"ya basıp sonucu iletin.', {
          reason: p?.stopped ? ` (${p.stopped})` : '',
          shown: paging.total ? t('{total} bileşenin {n} tanesi görünüyor', { total: paging.total, n: rows.length }) : t('{n} tanesi görünüyor', { n: rows.length }),
        })
        : '';
    msgEl.className = parts.length ? 'msg danger' : partial && !p?.loading ? 'msg warn' : 'msg';
    msgEl.textContent = [...parts, partial].filter(Boolean).join(' · ');
  }

  // --- Email templates: search every folder -------------------------------------
  // The page lists one folder; all Classic templates are fetched once (read-only) on the first search.
  let templates = null; // Promise<object[]>
  let searchTimer;
  function searchAllFolders() {
    if (kind !== 'emailTemplates') return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderAllFolders, 150);
  }

  async function renderAllFolders() {
    const q = state.q.trim();
    if (!q) { allEl.replaceChildren(); return; }
    if (!templates) {
      allEl.replaceChildren(h('div', { class: 'hint' }, t('Tüm klasörlerdeki şablonlar yükleniyor…')));
      templates = send({ type: 'changeSet', action: 'emailTemplates' });
      templates.catch((err) => log('şablon listesi hatası', err.message)); // i18n-ignore: diagnostics log
    }
    let list;
    try {
      list = await templates;
    } catch (err) {
      templates = null;
      allEl.replaceChildren(h('div', { class: 'msg danger' }, t('Şablonlar okunamadı: {message}', { message: err.message })));
      return;
    }
    if (state.q.trim() !== q) return; // a newer search is on its way
    const here = new Set(rows.map((r) => r.id).filter(Boolean));
    const { items, total } = cs.searchTemplates(list, q, { exclude: here });
    if (!total) {
      allEl.replaceChildren(h('div', { class: 'hint' }, t('Diğer klasörlerde eşleşen şablon yok ({n} şablon arandı).', { n: list.length })));
      return;
    }
    allEl.replaceChildren(
      h('div', { class: 'all-head' }, icon('search', 13), t('Diğer klasörlerde {n} şablon', { n: total }), total > items.length ? h('span', { class: 'hint' }, ` · ${t('en yeni {n} tanesi gösteriliyor', { n: items.length })}`) : ''),
      h('ul', { class: 'all-list' }, items.map((tpl) => {
        const links = cs.templateLinks(tpl);
        return h('li', {},
          h('div', { class: 'all-main' },
            links.template ? h('a', { href: links.template, target: '_self', class: 'all-name', title: t('Şablonu aç') }, tpl.name) : h('span', { class: 'all-name' }, tpl.name),
            tpl.active ? '' : h('span', { class: 'tag' }, t('pasif')),
            h('span', { class: 'all-api' }, tpl.apiName)),
          h('div', { class: 'all-sub' },
            links.folder ? h('a', { href: links.folder, target: '_self', title: t('Klasöre git') }, tpl.folder ?? t('Klasör')) : (tpl.folder ?? ''),
            tpl.type ? ` · ${tpl.type}` : '',
            tpl.subject ? ` · ${t('Konu: {subject}', { subject: tpl.subject })}` : '',
            tpl.modified ? ` · ${fmtDate(tpl.modified)}${tpl.by ? ` · ${tpl.by}` : ''}` : ''));
      })),
    );
  }

  // --- Add queue ----------------------------------------------------------------
  // Picked scan rows wait in localStorage (per change set) and are added one type at a time:
  // the add page lists one type, chosen with Salesforce's own type picker (a POST form).
  // Step mode: the helper opens the type and ticks the rows, the user presses "Add To Change Set".
  // Auto mode (confirmed once, CLAUDE.md exception): the helper presses Salesforce's own buttons
  // (Add To Change Set, then Add on the detail page) until the queue is empty; it stops when a
  // submit added nothing, a button or type can't be found, or after MAX_STEPS.
  const MAX_STEPS = 60;
  const readQueue = () => {
    let q = null;
    try { q = JSON.parse(store.get(STORE_QUEUE) ?? 'null'); } catch { /* ignore */ }
    // A queue saved without a change set id ('*') is accepted anywhere; otherwise ids must match.
    if (!(q && q.items?.length && (q.cs === '*' || !csId || q.cs === csId))) return null;
    // Custom metadata types (per-org prefixes): teach the type picker their names.
    for (const i of q.items) if (i.entityNames) cs.registerEntityNames(i.prefix, i.entityNames);
    return q;
  };
  const saveQueue = (q) => store.set(STORE_QUEUE, q?.items.length ? JSON.stringify(q) : 'null');
  const session = {
    get: (k) => { try { return JSON.parse(sessionStorage.getItem(k) ?? 'null'); } catch { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
  };
  const clearBtn = () => h('button', { class: 'btn ghost', type: 'button', onclick: () => { saveQueue(null); queueEl.replaceChildren(); note(t('Ekleme sırası temizlendi.')); } }, t('Sırayı temizle'));
  const stopBtn = () => h('button', { class: 'btn danger', type: 'button', onclick: () => stopAuto(t('Otomatik ekleme durduruldu.')) }, t('Durdur'));
  const typesText = (q) => cs.queueGroups(q).map((g) => `${t(g.type)} ${g.items.length}`).join(' · ');

  function stopAuto(message, tone = 'warn') {
    const q = readQueue();
    if (q) saveQueue({ ...q, auto: false, lastSubmit: null });
    log('otomatik ekleme durdu', message); // i18n-ignore: diagnostics log
    if (kind === 'add') runQueue(); else renderQueueStatus();
    queueEl.prepend(h('div', { class: `msg ${tone}` }, message));
  }

  /** Final report once the queue is empty: what was added and what had to be skipped. */
  function renderSummary(q) {
    saveQueue(null);
    const skipped = q.skipped ?? [];
    queueEl.replaceChildren(
      h('div', { class: 'msg ok' }, q.added ? t('Ekleme tamamlandı: {n} bileşen change set\'e eklendi.', { n: q.added }) : t('Ekleme tamamlandı.')),
      skipped.length ? h('div', { class: 'msg warn' }, t('Eklenemeyen {n}: {list}', { n: skipped.length, list: skipped.map((s) => `${s.name} (${t(s.type)} — ${t(s.reason)})`).join(', ') })) : '',
    );
  }

  function queuePicked() {
    const items = state.scan.items.filter((i) => state.pick.has(i.id));
    state.pick.clear();
    renderScan();
    queueItems(items);
  }

  /** Asks once (auto or step mode) and starts adding the given components ({id, type, name}). */
  function queueItems(items) {
    let q = cs.makeQueue(csId ?? '*', items);
    if (kind === 'outbound') q = { ...cs.reconcileQueue(q, rows.map((r) => r.id)).queue, added: 0 };
    if (!q.items.length) { note(t('Seçilenlerin hepsi zaten change set\'te.')); return; }
    const start = (auto) => {
      saveQueue({ ...q, auto, steps: 0 });
      log('ekleme sırası', `${q.items.length} bileşen, ${auto ? 'otomatik' : 'adım adım'}`); // i18n-ignore: diagnostics log
      if (kind === 'outbound') goToAdd();
      else if (state.pages?.loading) queueEl.replaceChildren(h('div', { class: 'hint' }, t('Liste yükleniyor, ardından başlayacak…')));
      else runQueue();
    };
    // One confirmation for the whole run: it changes the change set in this org.
    queueEl.replaceChildren(
      h('div', { class: 'confirm' },
        h('div', { class: 'all-head' }, icon('plus', 13), t('{n} bileşen change set\'e eklenecek', { n: q.items.length })),
        h('div', { class: 'all-sub' }, `Org: ${location.hostname} · ${typesText(q)}`),
        h('div', { class: 'all-sub' }, t('"Otomatik ekle": her tür için Salesforce\'un "Add To Change Set" butonuna yardımcı basar (Salesforce\'un kendi formu; istediğiniz an "Durdur"). "Adım adım": tür açılır, satırlar işaretlenir, butona siz basarsınız.')),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', type: 'button', onclick: () => start(true) }, icon('check', 13), t('Otomatik ekle')),
          h('button', { class: 'btn', type: 'button', onclick: () => start(false) }, t('Adım adım')),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => queueEl.replaceChildren() }, t('Vazgeç')))),
    );
  }

  /** Opens the add page with Salesforce's own "Add" button (falls back to its URL). */
  function goToAdd() {
    const btn = [...doc.querySelectorAll('input[type="button"], input[type="submit"], button')]
      .find((b) => !b.closest('#sftk-cs-root') && /^(add|ekle)$/i.test((b.value || b.textContent || '').trim()));
    if (btn) { btn.click(); return; }
    if (!csId) { stopAuto(t('Change set sayfasındaki "Add" butonu bulunamadı; ona siz basın, sıra Add sayfasında devam eder.'), 'danger'); return; }
    location.assign(new URL(`/p/mfpkg/AddToPackageFromChangeMgmtUi?id=${csId}`, url).toString());
  }

  /** The add page's component type picker: the select whose options name the most known types. */
  function typePicker() {
    let best = null;
    for (const sel of doc.querySelectorAll('select')) {
      if (sel.closest('#sftk-cs-root')) continue;
      const n = [...sel.options].filter((o) => cs.prefixOfOption(o)).length;
      if (n >= 2 && (!best || n > best.n)) best = { sel, n };
    }
    return best?.sel ?? null;
  }

  /** Type the page lists: the rows' own id prefix first (the picker may already show the next type). */
  function currentPrefix(picker) {
    const counts = {};
    for (const r of rows) if (r.id) counts[r.id.slice(0, 3)] = (counts[r.id.slice(0, 3)] ?? 0) + 1;
    const fromRows = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
    return fromRows ?? (picker ? cs.prefixOfOption(picker.options[picker.selectedIndex]) : null);
  }

  // Set once a type switch was sent: the page is about to reload, so nothing else may run.
  let switching = false;

  function switchType(picker, prefix, { manual = false } = {}) {
    const value = cs.entityOptionFor([...picker.options], prefix);
    if (value == null) return false;
    // Loop guard: don't switch again to a type that was just tried and didn't open.
    const last = session.get(SWITCH_KEY);
    if (!manual && last?.prefix === prefix && Date.now() - last.at < 20000) return false;
    session.set(SWITCH_KEY, { prefix, at: Date.now() });
    // Automatic switches are counted in the queue (per type and toward MAX_STEPS): the time-based
    // guard above lapses when the list takes longer than 20 s to load, and the run would loop.
    if (!manual) { const q = readQueue(); if (q) saveQueue(cs.noteSwitch(q, prefix)); }
    switching = true;
    log('tür değiştiriliyor', prefix); // i18n-ignore: diagnostics log
    picker.value = value;
    // Salesforce submits the type form on change; submit it ourselves if nothing navigated.
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    setTimeout(() => picker.form?.submit(), 1200);
    queueEl.replaceChildren(h('div', { class: 'hint' }, t('Tür açılıyor…')));
    return true;
  }

  /** Salesforce's "Add To Change Set" button in the form of the ticked rows. */
  function addSubmitButton(form) {
    const buttons = [...(form ?? doc).querySelectorAll('input[type="submit"], input[type="button"], button')].filter((b) => !b.closest('#sftk-cs-root'));
    return buttons[cs.addButtonIndex(buttons.map((b) => b.value || b.textContent || ''))] ?? null;
  }

  /**
   * Add page: ticks the queued rows of the shown type, or opens the next queued type.
   * early: before the info and the other pages are loaded (only opens the next type / ticks).
   */
  function runQueue({ early = false } = {}) {
    if (switching) return;
    let q = readQueue();
    if (!q) { queueEl.replaceChildren(); return; }
    const picker = typePicker();
    const openable = (g) => picker && cs.entityOptionFor([...picker.options], g.prefix) != null;
    const auto = q.auto && !early;
    if (q.auto && !picker) { stopAuto(t('Bileşen türü listesi bulunamadı; türü elle seçin.'), 'danger'); return; }
    if (q.lastSubmit) {
      // Back on the add page right after an automatic submit (Salesforce didn't go to the change set
      // page): check the whole list first, pressing again would repeat the same submit.
      if (early) { queueEl.replaceChildren(h('div', { class: 'hint' }, t('Liste yükleniyor…'))); return; }
      const r = cs.resolveSubmitOnAddPage(q, currentPrefix(picker), rows.map((x) => x.id));
      saveQueue(r.queue);
      log('gönderim sonrası Add sayfası', r.stop ? `hâlâ listede: ${r.still.length}` : `eklendi: ${r.added}`); // i18n-ignore: diagnostics log
      if (r.stop) { stopAuto(t('Salesforce son "Add To Change Set" adımında {n} bileşeni eklemedi ve Add sayfasında kaldı; otomatik ekleme durduruldu. Sayfadaki hata mesajını kontrol edin.', { n: r.still.length }), 'danger'); return; }
      q = r.queue;
      if (!q.items.length) { renderSummary(q); return; }
    }
    if (auto) {
      // Types this page can't open are reported at the end instead of blocking the run.
      const closed = cs.queueGroups(q).filter((g) => !openable(g)).flatMap((g) => g.items.map((i) => i.id));
      if (closed.length) { q = cs.skipQueued(q, closed, tk('tür listesinde yok')); saveQueue(q); }
      if (!q.items.length) { renderSummary(q); return; }
    }
    const current = currentPrefix(picker);
    const groups = cs.queueGroups(q);
    const here = groups.find((g) => g.prefix === current);
    const next = groups.find((g) => g.prefix !== current && openable(g));

    let ticked = [];
    let notFound = [];
    if (here) {
      const want = new Set(here.items.map((i) => i.id));
      for (const r of rows) {
        const id = r.id?.slice(0, 15);
        if (!id || !want.has(id) || !r.box || r.box.disabled) continue;
        if (!r.box.checked) { r.box.checked = true; r.box.dispatchEvent(new Event('change', { bubbles: true })); }
        ticked.push({ id, r });
      }
      const found = new Set(ticked.map((x) => x.id));
      notFound = here.items.filter((i) => !found.has(i.id));
    }

    if (auto && here) {
      if (notFound.length) { q = cs.skipQueued(q, notFound.map((i) => i.id), tk('Add listesinde yok, zaten change set\'te olabilir')); saveQueue(q); }
      if (ticked.length) {
        const btn = addSubmitButton(ticked[0].r.box.form);
        if (!btn) { stopAuto(t('"Add To Change Set" butonu bulunamadı; işaretli satırlar için ona siz basın.'), 'danger'); return; }
        if ((q.steps ?? 0) >= MAX_STEPS) { stopAuto(t('Güvenlik sınırı ({n} adım) aşıldı.', { n: MAX_STEPS }), 'danger'); return; }
        saveQueue({ ...q, steps: (q.steps ?? 0) + 1, lastSubmit: { prefix: here.prefix, ids: ticked.map((x) => x.id) } });
        log('otomatik ekleme', `${here.type}: ${ticked.length}`);
        queueEl.replaceChildren(h('div', { class: 'all-head' }, icon('plus', 13),
          t('Otomatik ekleniyor: {n} {type} · kalan {left} bileşen', { n: ticked.length, type: t(here.type), left: q.items.length - ticked.length }), h('span', { class: 'spacer' }), stopBtn()));
        // A short pause so "Durdur" can still be pressed.
        setTimeout(() => { if (readQueue()?.auto) btn.click(); }, 800);
        return;
      }
      if (!q.items.length) { renderSummary(q); return; }
    }
    // Early (only the list's first page is loaded): when the shown type has queued components they
    // may be on the other pages, so wait for them instead of switching away. Switching here made
    // paged types (email templates ↔ custom fields) flip back and forth without end.
    if ((auto || (early && !here)) && !ticked.length) {
      const nextTarget = () => cs.queueGroups(q).find((g) => g.prefix !== current && openable(g));
      let target = nextTarget();
      // A type opened MAX_TYPE_SWITCHES times without its list showing up is skipped, not reopened.
      while (auto && target && cs.switchExhausted(q, target.prefix)) {
        q = cs.skipQueued(q, target.items.map((i) => i.id), tk('tür açıldı ama listesi gelmedi'));
        saveQueue(q);
        target = nextTarget();
      }
      if (auto && !q.items.length) { renderSummary(q); return; }
      if (auto && target && (q.steps ?? 0) >= MAX_STEPS) { stopAuto(t('Güvenlik sınırı ({n} adım) aşıldı.', { n: MAX_STEPS }), 'danger'); return; }
      if (target && !cs.switchExhausted(q, target.prefix) && switchType(picker, target.prefix)) return;
      if (auto && target) { stopAuto(t('{type} türü açılamadı; türü elle seçin.', { type: t(target.type) }), 'danger'); return; }
    }

    const groupLine = (g) => {
      const isHere = g.prefix === current;
      return h('li', { class: isHere ? 'here' : '' },
        h('span', { class: 'sftk-type-tag' }, t(g.type)), h('b', {}, String(g.items.length)),
        h('span', { class: 'names' }, g.items.slice(0, 4).map((i) => i.name).join(', ') + (g.items.length > 4 ? ` +${g.items.length - 4}` : '')),
        h('span', { class: 'spacer' }),
        isHere ? h('span', { class: 'tag ok' }, t('bu sayfada'))
          : openable(g) ? h('button', { class: 'btn ghost', type: 'button', onclick: () => switchType(picker, g.prefix, { manual: true }) }, t('Bu türü aç'))
            : h('span', { class: 'tag', title: t('Tür listesinde bu tür bulunamadı; türü listeden elle seçin') }, t('elle seçin')));
    };
    const autoOn = q.auto;
    queueEl.replaceChildren(
      h('div', { class: 'all-head' }, icon('plus', 13), autoOn
        ? t('Otomatik ekleme: {n} bileşen, {types} tür', { n: q.items.length, types: groups.length })
        : t('Ekleme sırası: {n} bileşen, {types} tür', { n: q.items.length, types: groups.length }),
        h('span', { class: 'spacer' }),
        autoOn ? stopBtn() : h('button', { class: 'btn', type: 'button', onclick: () => { saveQueue({ ...readQueue(), auto: true }); runQueue(); } }, t('Otomatik devam et')),
        clearBtn()),
      autoOn
        ? h('div', { class: 'hint' }, t('Liste yükleniyor…'))
        : here
          ? h('div', { class: `msg ${notFound.length ? 'warn' : 'ok'}` },
            t('{n} {type} işaretlendi. Şimdi Salesforce\'un "Add To Change Set" butonuna basın; change set sayfasından tekrar "Add"e geldiğinizde sıradaki tür açılır.', { n: ticked.length, type: t(here.type) }),
            notFound.length ? ` ${t('Bu listede bulunamayan {n}: {names} (zaten change set\'te olabilir).', { n: notFound.length, names: `${notFound.slice(0, 6).map((i) => i.name).join(', ')}${notFound.length > 6 ? '…' : ''}` })}` : '')
          : h('div', { class: 'msg warn' }, next ? t('Bu türde sırada bileşen yok. Aşağıdan sıradaki türü açın.') : t('Sıradaki türler bu sayfanın tür listesinde bulunamadı; türü Salesforce listesinden elle seçin.')),
      h('ul', { class: 'all-list queue-list' }, groups.map(groupLine)),
    );
  }

  /** Change set detail page: drops queued components that are now in the set and shows what is left. */
  function renderQueueStatus() {
    const q0 = readQueue();
    if (!q0) { queueEl.replaceChildren(); return; }
    let { queue, done, stalled } = cs.reconcileQueue(q0, rows.map((r) => r.id));
    if (!queue.items.length) { renderSummary(queue); return; }
    let warn = '';
    if (stalled && queue.auto) {
      queue = { ...queue, auto: false };
      warn = t('Salesforce son adımda ({n} bileşen) hiçbir şey eklemedi; otomatik ekleme durduruldu. Add sayfasındaki hata mesajını kontrol edin veya "Tanı"yı iletin.', { n: q0.lastSubmit.ids.length });
    }
    saveQueue(queue);
    queueEl.replaceChildren(
      warn ? h('div', { class: 'msg danger' }, warn) : '',
      h('div', { class: 'all-head' }, icon('plus', 13),
        `${queue.auto ? t('Otomatik ekleme sürüyor') : t('Ekleme sırası')}: ${queue.added ? t('{n} bileşen kaldı ({added} eklendi)', { n: queue.items.length, added: queue.added }) : t('{n} bileşen kaldı', { n: queue.items.length })} · ${typesText(queue)}`,
        h('span', { class: 'spacer' }),
        queue.auto ? stopBtn() : h('button', { class: 'btn primary', type: 'button', onclick: () => { saveQueue({ ...readQueue(), auto: true }); goToAdd(); } }, t('Otomatik devam et')),
        queue.auto ? '' : h('button', { class: 'btn', type: 'button', onclick: goToAdd }, t('Adım adım devam et')),
        clearBtn()),
    );
    if (queue.auto) setTimeout(() => { if (readQueue()?.auto) goToAdd(); }, 900);
    else if (done) log('ekleme sırası', `${done} eklendi`); // i18n-ignore: diagnostics log
  }

  // --- Filter, sort -----------------------------------------------------------
  function sortBy(key) {
    const same = state.sort.key === key;
    // Dates (ours or a Salesforce date column) start newest first, text columns A→Z.
    const isDate = key === 'modified' || (typeof key === 'number' && cs.dateColumnKeys(rows.map((r) => r.cells[key] ?? '')) !== null);
    state.sort = { key, dir: same ? (state.sort.dir === 'asc' ? 'desc' : 'asc') : isDate ? 'desc' : 'asc' };
    apply();
  }

  function apply() {
    const visible = new Set(cs.filterRows(rows, state.q, state.status, state.range));
    const sorted = cs.sortRows(rows, state.sort.key, state.sort.dir);
    const frag = doc.createDocumentFragment();
    for (const r of sorted) {
      r.el.classList.toggle('sftk-hidden', !visible.has(r));
      frag.append(r.el);
    }
    body.insertBefore(frag, anchor?.parentNode === body ? anchor : null);
    if (headerRow) {
      [...headerRow.cells].forEach((th) => th.removeAttribute('data-sftk-sort'));
      const th = typeof state.sort.key === 'number' ? headerRow.cells[state.sort.key] : ths[state.sort.key];
      th?.setAttribute('data-sftk-sort', state.sort.dir);
    }
    countEl.textContent = visible.size === rows.length ? nounCount(rows.length) : `${visible.size} / ${nounCount(rows.length)}`;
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
      chip('all', t('Tümü')),
      ...['missing', 'different', 'same', 'exists', 'error'].filter((k) => counts[k]).map((k) => chip(k, t(cs.STATUS[k].label), cs.STATUS[k].tone)),
    );
  }

  // --- Cells ------------------------------------------------------------------
  function renderInfo(r) {
    const i = r.info;
    if (!i) {
      r.td.name.replaceChildren(r.id ? h('span', { class: 'sftk-muted', title: t('Bu bileşen türü için ek bilgi yok') }, '—') : '');
      r.td.by.replaceChildren();
      r.td.type?.replaceChildren();
      r.td.modified.replaceChildren();
      return;
    }
    r.td.type?.replaceChildren(h('span', { class: 'sftk-type' }, t(i.type)));
    r.td.name.replaceChildren(h('span', {
      class: 'sftk-api', title: t('{type} · kopyalamak için tıkla', { type: t(i.type) }),
      onclick: () => navigator.clipboard.writeText(i.name).then(() => note(t('Kopyalandı: {name}', { name: i.name }))),
    }, i.name));
    r.td.by.replaceChildren(i.by ?? '');
    r.td.modified.replaceChildren(h('span', { class: 'sftk-date', title: fmtDate(i.modified) }, fmtDate(i.modified)), h('span', { class: 'sftk-sub' }, relative(i.modified)));
  }

  function renderCompare(r) {
    const c = r.compare;
    if (!c) { r.td.status.replaceChildren(r.id ? h('span', { class: 'sftk-muted' }, '—') : ''); return; }
    const s = cs.STATUS[c.status];
    const pill = h('span', { class: `sftk-pill ${s.tone}`, title: c.message ?? '' }, t(s.label));
    const parts = [pill];
    if (c.status === 'different' && r.info?.orgCompare) {
      parts.push(h('a', { class: 'sftk-diff', title: t('Farkı tam ekran Org Karşılaştırma\'da aç'), onclick: () => openDiff(r) }, t('Farkı gör ↗')));
    }
    if (c.targetModified) {
      // A later change in the target only matters when the content differs (or wasn't compared).
      const newer = c.status === 'same' ? null : cs.newerSide(r.info?.modified, c.targetModified);
      const by = c.targetBy ? ` · ${c.targetBy}` : '';
      parts.push(h('span', { class: `sftk-sub${newer === 'target' ? ' newer' : ''}`, title: `${t('Hedefte son değişiklik: {date}', { date: fmtDate(c.targetModified) })}${by}` },
        newer === 'target' ? t('Hedef daha yeni · {by}', { by: c.targetBy ?? '' }) : `${t('Hedef: {when}', { when: relative(c.targetModified) })}${by}`));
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
      compareEl.replaceChildren(h('span', { class: 'hint' }, icon('compare', 14), t('Başka bir org\'la karşılaştırmak için o org\'a da bu tarayıcıda giriş yapın.')));
      return;
    }
    if (!others.some((o) => o.apiHost === state.target)) state.target = others[0].apiHost;
    const sel = h('select', { 'aria-label': t('Hedef org'), onchange: () => { state.target = sel.value; store.set(STORE_TARGET, sel.value); if (state.deps) { state.depCompare = new Map(); renderDeps(); } } },
      others.map((o) => h('option', { value: o.apiHost, selected: o.apiHost === state.target }, cs.orgLabel(o, state.orgs))));
    const busy = Boolean(state.comparing);
    if (state.deps && !state.depChecking) renderDeps();
    compareEl.replaceChildren(
      h('span', { class: 'label' }, icon('compare', 14), t('Hedef org')),
      sel,
      h('button', { class: 'btn primary', type: 'button', disabled: busy || state.loading, onclick: compare },
        busy ? t('Karşılaştırılıyor {done}/{total}', { done: state.comparing.done, total: state.comparing.total }) : t('Karşılaştır')),
    );
  }

  async function compare() {
    const items = rows.filter((r) => r.info).map((r) => ({ id: r.info.id, prefix: r.info.prefix, key: r.info.key, localName: r.info.localName }));
    if (!items.length) { note(whyNoInfo(), 'danger'); return; }
    const target = state.target;
    log('karşılaştırma başladı', /* i18n-ignore */ `${items.length} bileşen → ${target}`);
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
        log('karşılaştırma yanıtı', /* i18n-ignore */ `${result?.length ?? 0} sonuç`);
        for (const c of result) {
          const r = byId.get(c.id);
          if (r) { r.compare = c; renderCompare(r); }
        }
      } catch (err) {
        state.compareError = t('Karşılaştırma hatası: {message}', { message: err.message });
        log('karşılaştırma hatası', err.message); // i18n-ignore: diagnostics log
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
  {
    const { days, by } = readRange();
    state.range = days || by ? { ...(days ?? {}), by } : null;
    rangeRow.classList.toggle('on', Boolean(state.range));
  }
  apply();
  compareEl.append(h('span', { class: 'hint' }, t('Org\'lar yükleniyor…')));
  state.target = store.get(STORE_TARGET);

  const ids = rows.map((r) => r.id).filter(Boolean);
  saveMembers(); // first page now, the whole list once the other pages are in
  log('satırlar', /* i18n-ignore */ `${rows.length} satır, ${ids.length} ID${ids.length ? ` (örnek: ${ids.slice(0, 3).join(', ')})` : ''}`);
  if (!ids.length) log('ilk satır', /* i18n-ignore */ rows[0]?.el.outerHTML.replace(/\s+/g, ' ').slice(0, 600));

  /** Why no row has component info, in words the user can act on. */
  function whyNoInfo() {
    if (!ids.length) return t('Satırlarda bileşen ID\'si bulunamadı ({n} satır). "Tanı"ya basıp sonucu iletin.', { n: rows.length });
    if (state.errors.length) return t('Bileşen bilgisi alınamadı: {list}', { list: state.errors.map((e) => `${t(e.type)}: ${e.message}`).join(' · ') });
    if (state.unsupported.length) return t('Bu bileşen türü henüz desteklenmiyor (ID öneki: {prefixes}). "Tanı"ya basıp sonucu iletin.', { prefixes: state.unsupported.join(', ') });
    return t('Satırlardaki {n} ID için Salesforce kayıt döndürmedi (örnek: {id}). "Tanı"ya basıp sonucu iletin.', { n: ids.length, id: ids[0] });
  }
  /** API name / last modified for the given rows (from Salesforce, read-only). */
  async function loadInfo(list) {
    const want = list.map((r) => r.id).filter(Boolean);
    if (want.length) {
      try {
        const value = await send({ type: 'changeSet', action: 'info', ids: want });
        const byId = new Map(value.items.map((i) => [i.id, i]));
        for (const i of value.items) if (i.entityNames) cs.registerEntityNames(i.prefix, i.entityNames);
        // Ids from the page may be 15 or 18 characters.
        for (const r of list) r.info = r.id ? byId.get(r.id) ?? byId.get([...byId.keys()].find((k) => k.startsWith(r.id))) ?? null : null;
        state.errors.push(...value.errors);
        state.unsupported = [...new Set([...state.unsupported, ...(value.unsupported ?? [])])];
        log('bilgi', /* i18n-ignore */ `${value.items.length}/${want.length} bileşen${value.unsupported?.length ? `, desteklenmeyen önek: ${value.unsupported.join(',')}` : ''}${value.errors.length ? `, hatalar: ${value.errors.map((e) => `${e.type}: ${e.message}`).join(' | ')}` : ''}`);
      } catch (err) {
        state.errors.push({ type: tk('Tümü'), message: err.message });
        log('bilgi hatası', err.message); // i18n-ignore: diagnostics log
      }
    }
    list.forEach(renderInfo);
  }

  /** Fetches the list's other pages with Salesforce's own pager URL (GET, read-only) and appends their rows. */
  async function loadOtherPages() {
    const step = paging.next.rowsPerPage ?? rows.length;
    const seen = new Set(rows.map((r) => r.id).filter(Boolean));
    const prefixes = new Set([...seen].map((id) => id.slice(0, 3)));
    state.pages = { loading: true };
    renderMessage();
    const added = [];
    try {
      for (let offset = 0, n = 0; n < 60; offset += step, n++) {
        const res = await fetch(cs.pageAt(paging.next.base, offset), { credentials: 'include', cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const page = new DOMParser().parseFromString(await res.text(), 'text/html');
        const pageTable = findTable(page);
        const pageRows = pageTable ? [...pageTable.rows].filter(isDataRow) : [];
        const fresh = pageRows.filter((tr) => { const id = rowId(tr); return id && !seen.has(id); });
        // Rows of another component type mean the pager URL doesn't carry the type: stop.
        if (kind === 'add' && fresh.some((tr) => !prefixes.has(rowId(tr).slice(0, 3)))) throw new Error(t('başka bileşen türü döndü'));
        for (const tr of fresh) {
          const el = doc.importNode(tr, true);
          const r = makeRow(el, rows.length);
          seen.add(r.id);
          addCells(r);
          body.insertBefore(el, anchor?.parentNode === body ? anchor : null);
          rows.push(r);
          added.push(r);
        }
        log('sayfa', `lsr=${offset}: ${pageRows.length} satır, ${fresh.length} yeni`); // i18n-ignore: diagnostics log
        if (pageRows.length < step) break;
        countEl.textContent = `${nounCount(rows.length)}…`;
      }
      state.pages = { loaded: added.length };
    } catch (err) {
      state.pages = { stopped: err.message };
      log('sayfa yükleme durdu', err.message); // i18n-ignore: diagnostics log
    }
    await loadInfo(added);
    if (rows.some((r) => r.compare)) {
      for (const r of added) { r.td.status.classList.remove('sftk-hidden'); renderCompare(r); }
    }
    renderMessage();
    apply();
    // The scan may have come back before these pages: hide their change set components too.
    if (state.scan) renderScan();
  }

  // Add queue: open the next queued type right away (no need to wait for the info and other pages).
  if (kind === 'add') runQueue({ early: true });
  const [, orgs] = await Promise.allSettled([loadInfo(rows), send({ type: 'orgs' })]);
  state.loading = false;
  if (!ids.length && rows.length) state.errors.push({ type: tk('Satırlar'), message: t('bileşen ID\'si okunamadı; arama ve sıralama çalışır, API adı ve karşılaştırma çalışmaz') });
  state.orgs = orgs.status === 'fulfilled' ? orgs.value : [];
  renderCompareControls();
  renderMessage();
  apply();
  if (paging.next) await loadOtherPages();
  if (kind === 'add') runQueue(); // tick rows from the other pages too
  if (kind === 'outbound') { saveMembers(); renderQueueStatus(); }
  return { rows, state };
}

const NEXT_PAGE = /^(next|sonraki|ileri)( page| sayfa)?\b/i; // i18n-ignore: matches Salesforce link text

/** Whether the list is paginated (pager links, a "next page" link or a "1-25 of 120" total) and its pager URL. */
function pagingOf(doc, url) {
  const links = [...doc.querySelectorAll('a')].filter((a) => !a.closest('#sftk-cs-root'));
  const hrefs = links.map((a) => a.getAttribute('href') ?? '');
  const pager = hrefs.some((href) => /[?&](lsr|rowsperpage)=|lsr%3D/i.test(href)) || links.some((a) => NEXT_PAGE.test(a.textContent.trim()));
  // Email templates: the folder picker is a GET form whose value the pager link leaves out.
  const folder = doc.querySelector('select#fcf')?.value;
  return { pager, next: cs.pagerFrom(hrefs, url, { fcf: folder }), total: cs.listTotal(doc.body.innerText ?? doc.body.textContent) };
}

/** Links that look like list paging, for the diagnostics. */
function pagerLinks(doc) {
  return [...doc.querySelectorAll('a')]
    .filter((a) => !a.closest('#sftk-cs-root') && (/lsr|rowsperpage|lsi|lso/i.test(a.getAttribute('href') ?? '') || NEXT_PAGE.test(a.textContent.trim()) || /previous|önceki|more|fewer|daha/i.test(a.textContent))) // i18n-ignore: Salesforce link text
    .slice(0, 12)
    .map((a) => `${a.textContent.trim().slice(0, 40)} → ${(a.getAttribute('href') ?? '').replace(/([?&](id|cid)=)[^&]+/g, '$1…').slice(0, 220)}`);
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
