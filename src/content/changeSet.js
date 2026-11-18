// Change set pages (Classic, shown in an iframe in Lightning Setup): adds API name,
// last modified by/date and target-org state columns to the component table, plus
// search, sorting, status filters and "select visible". Read-only — components are
// still added or removed with Salesforce's own buttons.
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import * as cs from './changeSetData.js';

const STORE_TARGET = 'sf-toolkit:csTarget';
// Last date range / modifier, shared by the change set pages so the add page opens with the same range.
const STORE_RANGE = 'sf-toolkit:csRange';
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
    pagerLinks: pagerLinks(doc),
    forms: [...doc.forms].slice(0, 3).map((f) => `${f.method} ${(f.getAttribute('action') ?? '').replace(/([?&](id|cid)=)[^&]+/g, '$1…')}`),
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
  // An empty email template folder has only a header row; keep the helper (search all folders) there too.
  const table = await waitFor(() => findTable(doc) ?? (kind === 'emailTemplates' ? doc.querySelector('table.list') : null), 10000);
  if (!table) {
    log('tablo bulunamadı');
    diagnosticBar(doc, url, 'Bileşen tablosu bulunamadı. Bu sayfanın yapısı beklenenden farklı.');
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
    onlyMissing: kind === 'outbound',
  };

  // --- Table columns ---------------------------------------------------------
  // The detail page already has Salesforce's own Type column; the add page lists one type but doesn't say which.
  const hasTypeColumn = [...(headerRow?.cells ?? [])].some((th) => /^(type|tür|tip|bileşen türü|component type)$/i.test(th.textContent.trim()));
  const COLS = [...(hasTypeColumn || kind === 'emailTemplates' ? [] : [['type', 'Tür']]), ['name', 'API Adı'], ['by', 'Son Değiştiren'], ['modified', 'Son Değişiklik'], ['status', 'Hedef Org']];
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
  log('tablo bulundu', `${table.rows.length} satır · sütunlar: ${[...(headerRow?.cells ?? [])].slice(0, origCols).map((c) => c.textContent.trim()).join(' | ')} · sayfalama: ${paging.pager ? 'var' : 'yok'}${paging.next ? ` (${paging.next.base.replace(/([?&](id|cid)=)[^&]+/g, '$1…')})` : ''}, toplam ${paging.total ?? '?'}`);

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
    type: 'search', placeholder: kind === 'emailTemplates' ? 'Şablon ara — bu klasörde ve tüm klasörlerde (ad, API adı, konu)…' : 'Ad, API adı, tür veya değiştiren ile ara…', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Bileşen ara',
    oninput: () => { state.q = search.value; apply(); searchAllFolders(); },
    onkeydown: (e) => { if (e.key === 'Enter') e.preventDefault(); },
  });
  const countEl = h('span', { class: 'count' });
  const chipsEl = h('div', { class: 'chips' });
  const compareEl = h('div', { class: 'compare' });
  const msgEl = h('div', { class: 'msg' });
  const allEl = h('div', { class: 'all-folders' });
  const scanEl = h('div', { class: 'all-folders scan' });

  // --- Date range: table filter + org scan ---------------------------------------
  let saved = null;
  try { saved = JSON.parse(store.get(STORE_RANGE) ?? 'null'); } catch { /* ignore */ }
  const stop = (e) => { if (e.key === 'Enter') e.preventDefault(); };
  const fromIn = h('input', { type: 'date', class: 'date', 'aria-label': 'Başlangıç tarihi', value: saved?.from ?? '', onchange: rangeChanged });
  const toIn = h('input', { type: 'date', class: 'date', 'aria-label': 'Bitiş tarihi', value: saved?.to ?? '', onchange: rangeChanged });
  const byIn = h('input', { type: 'search', class: 'by', placeholder: 'Değiştiren', 'aria-label': 'Değiştiren', spellcheck: 'false', value: saved?.by ?? '', oninput: rangeChanged, onkeydown: stop });
  // The org scan answers "what changed in this range"; on the outbound page it shows what's missing from the set.
  const canScan = kind === 'outbound' || kind === 'add';
  const scanBtn = canScan ? h('button', { class: 'btn', type: 'button', title: 'Desteklenen tüm türlerde bu aralıkta değişen bileşenleri org\'dan listeler (salt-okunur)', onclick: scan }, icon('search', 14), 'Org\'da değişenleri listele') : '';
  const rangeRow = h('div', { class: 'row range' },
    h('span', { class: 'label' }, icon('history', 14), 'Değişiklik aralığı'),
    fromIn, h('span', { class: 'dash' }, '–'), toIn, byIn,
    h('button', { class: 'btn ghost', type: 'button', onclick: clearRange }, 'Temizle'),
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
    if (bad) note('Başlangıç tarihi bitişten sonra olamaz.', 'danger');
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
    if (!days) { note('Önce bir başlangıç ve/veya bitiş tarihi seçin.', 'danger'); return; }
    const from = days.from ?? '2000-01-01T00:00:00.000Z';
    const to = days.to ?? new Date(Date.now() + 86400000).toISOString();
    scanBtn.disabled = true;
    scanEl.replaceChildren(h('div', { class: 'hint' }, 'Org taranıyor… (tüm desteklenen türler)'));
    try {
      state.scan = await send({ type: 'changeSet', action: 'changed', from, to });
      log('org taraması', `${state.scan.items.length} bileşen${state.scan.errors.length ? `, hatalar: ${state.scan.errors.map((e) => e.type).join(',')}` : ''}`);
      renderScan();
    } catch (err) {
      scanEl.replaceChildren(h('div', { class: 'msg danger' }, `Org taranamadı: ${err.message}`));
    } finally {
      scanBtn.disabled = false;
    }
  }

  function renderScan() {
    const res = state.scan;
    const listedLabel = kind === 'outbound' ? 'Change set\'te' : 'Bu listede';
    const { rows: list, total, missing } = cs.scanRows(res.items, { by: byIn.value, listed: rows.map((r) => r.id), onlyMissing: state.onlyMissing });
    const shown = list.slice(0, 300);
    const head = kind === 'outbound'
      ? `Org'da bu aralıkta ${total} bileşen değişmiş · ${missing} tanesi change set'te yok`
      : `Org'da bu aralıkta ${total} bileşen değişmiş`;
    scanEl.replaceChildren(
      h('div', { class: 'all-head' }, icon('history', 13), head,
        h('span', { class: 'spacer' }),
        kind === 'outbound' ? h('button', {
          class: `chip warn${state.onlyMissing ? ' active' : ''}`, type: 'button',
          onclick: () => { state.onlyMissing = !state.onlyMissing; renderScan(); },
        }, 'Yalnızca eksikler', h('b', {}, String(missing))) : '',
        h('button', { class: 'btn ghost', type: 'button', onclick: () => navigator.clipboard.writeText(cs.scanText(list, listedLabel)).then(() => note(`${list.length} satır kopyalandı (tablo olarak yapıştırılabilir).`)) }, icon('copy', 13), 'Kopyala'),
        h('button', { class: 'btn ghost', type: 'button', title: 'Kapat', onclick: () => { state.scan = null; scanEl.replaceChildren(); } }, icon('close', 13))),
      res.errors.length || res.truncated.length
        ? h('div', { class: 'msg warn' }, [
          res.errors.length ? `Okunamayan türler: ${res.errors.map((e) => `${e.type} (${e.message})`).join(', ')}` : '',
          res.truncated.length ? `İlk 500 kayıtla sınırlandı: ${res.truncated.join(', ')}` : '',
        ].filter(Boolean).join(' · '))
        : '',
      shown.length
        ? h('ul', { class: 'all-list' }, shown.map((i) => h('li', {},
          h('div', { class: 'all-main' },
            h('span', { class: 'sftk-type-tag' }, i.type),
            h('span', { class: 'all-name mono', title: 'Kopyalamak için tıkla', onclick: () => navigator.clipboard.writeText(i.name).then(() => note(`Kopyalandı: ${i.name}`)) }, i.name),
            h('span', { class: 'spacer' }),
            i.listed ? h('span', { class: 'tag ok' }, listedLabel) : kind === 'outbound' ? h('span', { class: 'tag' }, 'Eksik') : ''),
          h('div', { class: 'all-sub' }, `${fmtDate(i.modified)} · ${relative(i.modified)}${i.by ? ` · ${i.by}` : ''}`))))
        : h('div', { class: 'hint' }, state.onlyMissing && total ? 'Bu aralıkta değişen her şey change set\'te.' : 'Bu aralıkta değişen bileşen yok.'),
      list.length > shown.length ? h('div', { class: 'hint' }, `İlk ${shown.length} satır gösteriliyor; tamamı için "Kopyala".`) : '',
      kind === 'outbound' && missing ? h('div', { class: 'hint' }, 'Eksikleri eklemek için "Add" sayfasında türü seçin: aynı tarih aralığı orada da tabloyu filtreler, "Görünenleri seç" ile hepsini seçebilirsiniz.') : '',
    );
  }
  const actionsEl = h('div', { class: 'actions' });

  const noun = kind === 'emailTemplates' ? 'şablon' : 'bileşen';
  const title = { add: 'Change set\'e bileşen ekle', outbound: 'Giden change set', inbound: 'Gelen change set', emailTemplates: 'E-posta şablonları' }[kind];
  bar.append(
    h('div', { class: 'top' },
      h('img', { class: 'logo', src: chrome.runtime.getURL('icons/icon48.png'), alt: '', width: 22, height: 22 }),
      h('div', { class: 'title' }, h('strong', {}, 'SF Toolkit'), h('span', {}, title)),
      h('button', {
        class: 'btn ghost', type: 'button', title: 'Sorun bildirmek için sayfa yapısını ve yardımcının kaydını kopyalar',
        onclick: () => navigator.clipboard.writeText(diagnostics(doc, url)).then(() => note('Tanı bilgisi kopyalandı. Sohbete yapıştırabilirsiniz.')),
      }, 'Tanı'),
    ),
    h('div', { class: 'row' }, h('label', { class: 'search' }, icon('search', 15), search), countEl, actionsEl),
    rangeRow,
    h('div', { class: 'row' }, compareEl, chipsEl),
    msgEl,
    allEl,
    scanEl,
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
    const p = state.pages;
    const partial = p?.loading
      ? `Diğer sayfalar yükleniyor… (${rows.length} ${noun})`
      : p?.stopped || (paging.pager && !p) || (paging.total ?? 0) > rows.length
        ? `Liste sayfalı ve tüm sayfalar yüklenemedi${p?.stopped ? ` (${p.stopped})` : ''}: ${paging.total ? `${paging.total} bileşenin ` : ''}${rows.length} tanesi görünüyor; sıralama, arama ve karşılaştırma yalnızca bunları kapsar. "Tanı"ya basıp sonucu iletin.`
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
      allEl.replaceChildren(h('div', { class: 'hint' }, 'Tüm klasörlerdeki şablonlar yükleniyor…'));
      templates = send({ type: 'changeSet', action: 'emailTemplates' });
      templates.catch((err) => log('şablon listesi hatası', err.message));
    }
    let list;
    try {
      list = await templates;
    } catch (err) {
      templates = null;
      allEl.replaceChildren(h('div', { class: 'msg danger' }, `Şablonlar okunamadı: ${err.message}`));
      return;
    }
    if (state.q.trim() !== q) return; // a newer search is on its way
    const here = new Set(rows.map((r) => r.id).filter(Boolean));
    const { items, total } = cs.searchTemplates(list, q, { exclude: here });
    if (!total) {
      allEl.replaceChildren(h('div', { class: 'hint' }, `Diğer klasörlerde eşleşen şablon yok (${list.length} şablon arandı).`));
      return;
    }
    allEl.replaceChildren(
      h('div', { class: 'all-head' }, icon('search', 13), `Diğer klasörlerde ${total} şablon`, total > items.length ? h('span', { class: 'hint' }, ` · en yeni ${items.length} tanesi gösteriliyor`) : ''),
      h('ul', { class: 'all-list' }, items.map((t) => {
        const links = cs.templateLinks(t);
        return h('li', {},
          h('div', { class: 'all-main' },
            links.template ? h('a', { href: links.template, target: '_self', class: 'all-name', title: 'Şablonu aç' }, t.name) : h('span', { class: 'all-name' }, t.name),
            t.active ? '' : h('span', { class: 'tag' }, 'pasif'),
            h('span', { class: 'all-api' }, t.apiName)),
          h('div', { class: 'all-sub' },
            links.folder ? h('a', { href: links.folder, target: '_self', title: 'Klasöre git' }, t.folder ?? 'Klasör') : (t.folder ?? ''),
            t.type ? ` · ${t.type}` : '',
            t.subject ? ` · Konu: ${t.subject}` : '',
            t.modified ? ` · ${fmtDate(t.modified)}${t.by ? ` · ${t.by}` : ''}` : ''));
      })),
    );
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
    countEl.textContent = visible.size === rows.length ? `${rows.length} ${noun}` : `${visible.size} / ${rows.length} ${noun}`;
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
  {
    const { days, by } = readRange();
    state.range = days || by ? { ...(days ?? {}), by } : null;
    rangeRow.classList.toggle('on', Boolean(state.range));
  }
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
  /** API name / last modified for the given rows (from Salesforce, read-only). */
  async function loadInfo(list) {
    const want = list.map((r) => r.id).filter(Boolean);
    if (want.length) {
      try {
        const value = await send({ type: 'changeSet', action: 'info', ids: want });
        const byId = new Map(value.items.map((i) => [i.id, i]));
        // Ids from the page may be 15 or 18 characters.
        for (const r of list) r.info = r.id ? byId.get(r.id) ?? byId.get([...byId.keys()].find((k) => k.startsWith(r.id))) ?? null : null;
        state.errors.push(...value.errors);
        state.unsupported = [...new Set([...state.unsupported, ...(value.unsupported ?? [])])];
        log('bilgi', `${value.items.length}/${want.length} bileşen${value.unsupported?.length ? `, desteklenmeyen önek: ${value.unsupported.join(',')}` : ''}${value.errors.length ? `, hatalar: ${value.errors.map((e) => `${e.type}: ${e.message}`).join(' | ')}` : ''}`);
      } catch (err) {
        state.errors.push({ type: 'Tümü', message: err.message });
        log('bilgi hatası', err.message);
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
        const res = await fetch(cs.pageAt(paging.next.base, offset), { credentials: 'include' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const page = new DOMParser().parseFromString(await res.text(), 'text/html');
        const pageTable = findTable(page);
        const pageRows = pageTable ? [...pageTable.rows].filter(isDataRow) : [];
        const fresh = pageRows.filter((tr) => { const id = rowId(tr); return id && !seen.has(id); });
        // Rows of another component type mean the pager URL doesn't carry the type: stop.
        if (fresh.some((tr) => !prefixes.has(rowId(tr).slice(0, 3)))) throw new Error('başka bileşen türü döndü');
        for (const tr of fresh) {
          const el = doc.importNode(tr, true);
          const r = makeRow(el, rows.length);
          seen.add(r.id);
          addCells(r);
          body.insertBefore(el, anchor?.parentNode === body ? anchor : null);
          rows.push(r);
          added.push(r);
        }
        log('sayfa', `lsr=${offset}: ${pageRows.length} satır, ${fresh.length} yeni`);
        if (pageRows.length < step) break;
        countEl.textContent = `${rows.length} ${noun}…`;
      }
      state.pages = { loaded: added.length };
    } catch (err) {
      state.pages = { stopped: err.message };
      log('sayfa yükleme durdu', err.message);
    }
    await loadInfo(added);
    if (rows.some((r) => r.compare)) {
      for (const r of added) { r.td.status.classList.remove('sftk-hidden'); renderCompare(r); }
    }
    renderMessage();
    apply();
  }

  const [, orgs] = await Promise.allSettled([loadInfo(rows), send({ type: 'orgs' })]);
  state.loading = false;
  if (!ids.length && rows.length) state.errors.push({ type: 'Satırlar', message: 'bileşen ID\'si okunamadı; arama ve sıralama çalışır, API adı ve karşılaştırma çalışmaz' });
  state.orgs = orgs.status === 'fulfilled' ? orgs.value : [];
  renderCompareControls();
  renderMessage();
  apply();
  if (paging.next) await loadOtherPages();
  return { rows, state };
}

const NEXT_PAGE = /^(next|sonraki|ileri)( page| sayfa)?\b/i;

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
    .filter((a) => !a.closest('#sftk-cs-root') && (/lsr|rowsperpage|lsi|lso/i.test(a.getAttribute('href') ?? '') || NEXT_PAGE.test(a.textContent.trim()) || /previous|önceki|more|fewer|daha/i.test(a.textContent)))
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
