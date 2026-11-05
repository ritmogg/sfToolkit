import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, segmented, toggle, searchInput, errorBox, emptyState, loading, pill, copyText, downloadText, iconButton } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toTable, toDelimited, cellText, looksLikeId } from '../lib/records.js';

const HISTORY_KEY = 'sft.queryHistory';
const DEFAULT_SOQL = 'SELECT Id, Name, Owner.Name, LastModifiedDate\nFROM Account\nORDER BY LastModifiedDate DESC\nLIMIT 50';

function readHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY)) ?? [];
  } catch {
    return [];
  }
}

function saveHistory(entry) {
  const list = [entry, ...readHistory().filter((e) => e.soql !== entry.soql)].slice(0, 50);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch { /* convenience only */ }
}

const fromObject = (soql) => soql.match(/\bFROM\s+([A-Za-z0-9_]+)/i)?.[1] ?? null;

export default {
  id: 'query',
  title: 'Veri Sorgula',
  icon: 'query',
  description: 'SOQL ve Tooling sorguları, sonuçları CSV/Excel olarak dışa aktarma.',
  mount(el, ctx) {
    const state = { tooling: ctx.params.get('tooling') === '1', all: false, table: null, filter: '', object: null };
    const textarea = h('textarea', { class: 'code soql', spellcheck: false, 'aria-label': 'SOQL sorgusu' });
    textarea.value = ctx.params.get('q') ?? readHistory()[0]?.soql ?? DEFAULT_SOQL;

    const results = h('div', { class: 'results-body compact-cells' }, emptyState('query', 'Sorgu çalıştırın', 'Çalıştırmak için ⌘/Ctrl + Enter.'));
    const meta = h('div', { class: 'row' });
    const exportBar = h('div', { class: 'row nowrap export-bar', hidden: true },
      searchInput('Sonuçlarda ara…', (v) => { state.filter = v.toLowerCase(); renderTable(); }),
      button('CSV kopyala', { iconName: 'copy', onClick: () => exportAs('csv') }),
      button('Excel\'e kopyala', { iconName: 'copy', onClick: () => exportAs('tsv'), title: 'Sekmeyle ayrılmış; Excel\'e doğrudan yapıştırılır' }),
      iconButton('download', 'CSV indir', () => exportAs('file')));

    const historyMenu = h('div', { class: 'popover', hidden: true });
    const historyBtn = button('Geçmiş', {
      iconName: 'history',
      onClick: (e) => {
        e.stopPropagation();
        const list = readHistory();
        historyMenu.replaceChildren(list.length
          ? h('div', {}, list.map((item) => h('button', {
            type: 'button', class: 'history-item',
            onclick: () => { textarea.value = item.soql; state.tooling = item.tooling; modeCtl.replaceWith(modeCtl = mode()); historyMenu.hidden = true; run(); },
          }, h('span', { class: 'mono' }, item.soql.replace(/\s+/g, ' ')), item.tooling ? pill('Tooling', 'info') : null)))
          : h('div', { class: 'muted pad' }, 'Henüz sorgu yok.'));
        historyMenu.hidden = !historyMenu.hidden;
      },
    });
    const closeMenu = () => (historyMenu.hidden = true);
    document.addEventListener('click', closeMenu);

    const mode = () => segmented([{ value: false, label: 'SOQL' }, { value: true, label: 'Tooling API' }], state.tooling, (v) => {
      state.tooling = v;
      loadObjects();
    });
    let modeCtl = mode();
    const runBtn = button('Çalıştır', { kind: 'primary', iconName: 'play', onClick: () => run() });

    // Schema helper
    const objSearch = h('input', { class: 'input', type: 'search', placeholder: 'Nesne ara…', 'aria-label': 'Nesne ara' });
    const objList = h('div', { class: 'schema-list' }, loading());
    const fieldSearch = h('input', { class: 'input', type: 'search', placeholder: 'Alan ara…', 'aria-label': 'Alan ara', hidden: true });
    const schemaTitle = h('div', { class: 'schema-title' }, 'Nesneler');
    const backBtn = iconButton('back', 'Nesne listesine dön', () => showObjects());
    backBtn.hidden = true;
    const panel = h('aside', { class: 'card schema-panel' },
      h('div', { class: 'card-head' }, h('div', { class: 'row' }, backBtn, schemaTitle)),
      h('div', { class: 'schema-search' }, objSearch, fieldSearch),
      objList);

    el.append(h('div', { class: 'query-layout' },
      h('section', { class: 'stack query-main' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, modeCtl, toggle('Silinmiş kayıtları dahil et', state.all, (v) => (state.all = v)))),
          textarea,
          h('div', { class: 'card-foot row' },
            h('span', { class: 'muted kbd-hint' }, h('kbd', {}, '⌘'), h('kbd', {}, '↵'), ' çalıştırır'),
            h('span', { class: 'spacer' }),
            h('div', { class: 'popover-anchor' }, historyBtn, historyMenu), runBtn)),
        h('div', { class: 'card results-card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, 'Sonuçlar'), meta), exportBar),
          results)),
      panel));

    textarea.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        run();
      }
    });
    let detectTimer;
    textarea.addEventListener('input', () => {
      clearTimeout(detectTimer);
      detectTimer = setTimeout(() => {
        const obj = fromObject(textarea.value);
        if (obj && obj.toLowerCase() !== state.object?.toLowerCase()) showFields(obj);
      }, 500);
    });

    function insert(text) {
      const { selectionStart: s, selectionEnd: e, value } = textarea;
      const before = value.slice(0, s);
      const sep = /[\s,(]$/.test(before) || !before ? '' : ', ';
      textarea.value = before + sep + text + value.slice(e);
      textarea.focus();
      textarea.selectionStart = textarea.selectionEnd = s + sep.length + text.length;
    }

    let objects = [];
    async function loadObjects() {
      objList.replaceChildren(loading());
      try {
        objects = (await ctx.client.describeGlobal(state.tooling)).filter((o) => o.queryable);
        showObjects();
        const obj = fromObject(textarea.value);
        if (obj) showFields(obj);
      } catch (err) {
        objList.replaceChildren(errorBox(err));
      }
    }

    function showObjects() {
      state.object = null;
      backBtn.hidden = true;
      objSearch.hidden = false;
      fieldSearch.hidden = true;
      schemaTitle.textContent = `Nesneler (${objects.length})`;
      const q = objSearch.value.trim().toLowerCase();
      const shown = objects.filter((o) => !q || o.name.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)).slice(0, 300);
      objList.replaceChildren(...shown.map((o) => h('button', { type: 'button', class: 'schema-item', onclick: () => showFields(o.name) },
        h('span', {}, o.label), h('small', { class: 'mono muted' }, o.name))));
    }
    objSearch.addEventListener('input', showObjects);

    let fields = [];
    async function showFields(name) {
      const obj = objects.find((o) => o.name.toLowerCase() === name.toLowerCase());
      if (!obj) return;
      state.object = obj.name;
      backBtn.hidden = false;
      objSearch.hidden = true;
      fieldSearch.hidden = false;
      fieldSearch.value = '';
      schemaTitle.textContent = obj.label;
      objList.replaceChildren(loading());
      try {
        fields = (await ctx.client.describe(obj.name, state.tooling)).fields;
        renderFields();
      } catch (err) {
        objList.replaceChildren(errorBox(err));
      }
    }
    function renderFields() {
      const q = fieldSearch.value.trim().toLowerCase();
      const shown = fields.filter((f) => !q || f.name.toLowerCase().includes(q) || f.label.toLowerCase().includes(q));
      objList.replaceChildren(
        h('button', { type: 'button', class: 'btn2 schema-build', onclick: () => {
          const pick = ['Id', 'Name', 'CreatedDate', 'LastModifiedDate'].filter((n) => fields.some((f) => f.name === n));
          textarea.value = `SELECT ${pick.join(', ')}\nFROM ${state.object}\nORDER BY ${pick.includes('LastModifiedDate') ? 'LastModifiedDate DESC' : 'Id'}\nLIMIT 100`;
          textarea.focus();
        } }, icon('plus', 14), 'Bu nesne için sorgu oluştur'),
        ...shown.map((f) => h('button', {
          type: 'button', class: 'schema-item', title: 'Sorguya ekle',
          onclick: () => insert(f.relationshipName && f.type === 'reference' ? `${f.relationshipName}.Name` : f.name),
        },
        h('span', { class: 'row-between' }, h('span', {}, f.label), pill(f.type === 'reference' ? `→ ${f.referenceTo?.[0] ?? ''}` : f.type)),
        h('small', { class: 'mono muted' }, f.name))));
    }
    fieldSearch.addEventListener('input', renderFields);

    async function run() {
      const soql = textarea.value.trim();
      if (!soql) return;
      ctx.setParams({ q: soql, tooling: state.tooling ? '1' : '' });
      runBtn.disabled = true;
      exportBar.hidden = true;
      meta.replaceChildren();
      const progress = h('span', {}, 'Çalışıyor…');
      results.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), progress));
      const t0 = performance.now();
      try {
        const records = await ctx.client.query(soql, {
          tooling: state.tooling,
          all: state.all,
          onPage: (n, total) => { progress.textContent = `${n.toLocaleString('tr-TR')} / ${total.toLocaleString('tr-TR')} kayıt alındı…`; },
        });
        saveHistory({ soql, tooling: state.tooling });
        state.table = toTable(records);
        meta.replaceChildren(pill(`${records.length.toLocaleString('tr-TR')} kayıt`, 'info'), h('span', { class: 'muted' }, `${Math.round(performance.now() - t0)} ms`));
        exportBar.hidden = !records.length;
        renderTable();
      } catch (err) {
        state.table = null;
        results.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err)));
      } finally {
        runBtn.disabled = false;
      }
    }

    function filteredRows() {
      const { rows, columns } = state.table;
      if (!state.filter) return rows;
      return rows.filter((r) => columns.some((c) => cellText(r[c]).toLowerCase().includes(state.filter)));
    }

    function renderTable() {
      if (!state.table) return;
      const { columns } = state.table;
      const rows = filteredRows();
      if (!rows.length) {
        results.replaceChildren(emptyState('search', state.filter ? 'Eşleşen satır yok' : 'Kayıt bulunamadı', state.filter ? 'Arama terimini değiştirin.' : 'Sorgu boş sonuç döndürdü.'));
        return;
      }
      results.replaceChildren(dataTable({
        rowNumbers: true,
        rows,
        columns: columns.map((c) => ({
          key: c,
          label: c,
          value: (r) => r[c],
          render: (r) => {
            const v = r[c];
            if (v && typeof v === 'object' && v.subquery) return pill(`${v.totalSize} kayıt`);
            if (looksLikeId(v) && !state.tooling) return h('a', { class: 'idlink', href: `#/record?id=${v}` }, v);
            if (typeof v === 'boolean') return v ? '✓' : '✗';
            return cellText(v);
          },
        })),
      }));
    }

    async function exportAs(kind) {
      const { columns } = state.table;
      const rows = filteredRows();
      if (kind === 'tsv') return copyText(toDelimited(columns, rows, '\t'), 'Excel için kopyalandı');
      const csv = toDelimited(columns, rows, ',');
      if (kind === 'csv') return copyText(csv, 'CSV kopyalandı');
      downloadText(`${fromObject(textarea.value) ?? 'sorgu'}.csv`, csv);
    }

    loadObjects();
    if (ctx.params.get('q')) run();
    return () => document.removeEventListener('click', closeMenu);
  },
};
