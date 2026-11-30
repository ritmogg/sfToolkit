import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import {
  button, iconButton, segmented, toggle, searchInput, errorBox, emptyState, loading, pill, stat, drawer, toast, copyText,
  downloadText, envOf, envBadge, orgSelect,
} from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { fold } from '../content/panelData.js';
import { parseDelimited } from '../lib/dataImport.js';
import { typeLabel, setupPath } from '../lib/dependencies.js';
import { mapLimit } from '../lib/sfApi.js';
import {
  LABELS_QUERY, LOCALIZATIONS_QUERY, TRANSLATIONS_QUERY, ORG_LANGUAGE_QUERY, QUALITY_KINDS,
  qualifiedName, snippets, searchLabels, locsByLabel, orgLanguages, translationMatrix, missingTranslations,
  toDelimited, packageXml, qualityIssues, compareLabels, usageQueries, usageMap, buildLabelPlan, buildTranslationPlan,
  planOps, planCounts, placeholderMismatch,
} from '../lib/labels.js';
import { runLabelWrites, writeResultsCsv, WRITE_CONCURRENCY } from '../lib/labelWrite.js';
import { t, tk, locale } from '../i18n/index.js';

// Custom labels. Tabs 1–6 are read-only; "Toplu oluştur" and "Çeviri yükle" write ExternalString /
// ExternalStringLocalization through lib/labelWrite.js (İstisna 7) after a confirmation drawer.

const TABS = [
  { value: 'search', label: tk('Ara') },
  { value: 'translations', label: tk('Çeviriler') },
  { value: 'usage', label: tk('Kullanım') },
  { value: 'quality', label: tk('Kalite') },
  { value: 'compare', label: tk('Karşılaştır') },
  { value: 'import', label: tk('Toplu oluştur') },
  { value: 'translate', label: tk('Çeviri yükle') },
];
const LANG_STORE = 'sf-toolkit:labelLangs';
const fmt = (n) => Number(n ?? 0).toLocaleString(locale());
const pct = (p) => t('%{p}', { p: Math.round(p * 100) });
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const clip = (s, n = 140) => { const v = String(s ?? ''); return v.length > n ? `${v.slice(0, n)}…` : v; };
const showWs = (s) => String(s ?? '').replace(/^ +| +$/g, (m) => '·'.repeat(m.length)).replace(/ {2,}/g, (m) => '·'.repeat(m.length));

const ACTIONS = {
  create: { label: tk('Yeni'), tone: 'ok' },
  update: { label: tk('Güncellenecek'), tone: 'warn' },
  same: { label: tk('Değişiklik yok'), tone: '' },
  skip: { label: tk('Atlandı'), tone: '' },
  error: { label: tk('Hata'), tone: 'danger' },
};
const CELL = {
  filled: { text: '✓', tone: 'ok', title: tk('Çevrilmiş') },
  same: { text: '=', tone: 'warn', title: tk('Ana metinle aynı (çevrilmemiş)') },
  missing: { text: '—', tone: 'danger', title: tk('Eksik') },
  master: { text: tk('ana'), tone: '', title: tk('Label\'ın ana dili') },
};
const CMP = {
  onlyA: { label: tk('Yalnızca A'), tone: 'info' },
  onlyB: { label: tk('Yalnızca B'), tone: 'info' },
  value: { label: tk('Değer farklı'), tone: 'warn' },
  translation: { label: tk('Çeviri farklı'), tone: 'warn' },
  same: { label: tk('Aynı'), tone: '' },
};

function readLangs() {
  try { return JSON.parse(localStorage.getItem(LANG_STORE) ?? '[]') ?? []; } catch { return []; }
}
function writeLangs(list) {
  try { localStorage.setItem(LANG_STORE, JSON.stringify(list)); } catch { /* convenience only */ }
}

async function loadLabels(client) {
  const [labels, locs, translations, orgRows, esl] = await Promise.all([
    client.query(LABELS_QUERY, { tooling: true }),
    client.query(LOCALIZATIONS_QUERY, { tooling: true }).catch(() => []),
    client.query(TRANSLATIONS_QUERY).catch(() => []),
    client.query(ORG_LANGUAGE_QUERY).catch(() => []),
    client.describe('ExternalStringLocalization', true).catch(() => null),
  ]);
  const picklist = esl?.fields?.find((f) => f.name === 'Language')?.picklistValues ?? [];
  const languageOptions = picklist.map((p) => ({ value: p.value, label: p.label }));
  for (const code of new Set([...translations.map((x) => x.Language), ...locs.map((l) => l.Language)])) {
    if (!languageOptions.some((o) => o.value === code)) languageOptions.push({ value: code, label: code });
  }
  return { labels, locs, translations, defaultLanguage: orgRows[0]?.LanguageLocaleKey ?? 'en_US', languageOptions };
}

export default {
  id: 'labels',
  title: tk('Custom Label\'lar'),
  icon: 'fx',
  description: tk('Label ara, çeviri kapsamı, nerede kullanıldığı, kalite kontrolü, org karşılaştırma; toplu oluşturma ve çeviri yükleme.'),
  async mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const state = {
      tab: TABS.some((x) => x.value === p.get('tab')) ? p.get('tab') : 'search',
      q: p.get('q') ?? '',
      lang: p.get('lang') ?? '',
      onlyMissing: p.get('missing') === '1',
      includeSame: true,
      usageFilter: p.get('filter') ?? 'all',
      kind: p.get('kind') ?? '',
      pattern: p.get('pattern') ?? '',
      a: p.get('a') ?? '',
      b: p.get('b') ?? '',
      cmpFilter: '',
      data: null,
      usage: null,
      compare: null,
      text: { import: '', translate: '' },
      plan: { import: null, translate: null },
      actionFilter: { import: '', translate: '' },
      running: null,
      outcome: { import: null, translate: null },
      extraLangs: readLangs(),
    };
    let org = ctx.session?.org ?? null;
    const env = () => envOf(org);
    const strict = () => env() === 'prod' || env() === 'unknown';

    const tabsHost = h('div', {});
    const infoHost = h('span', { class: 'muted small' });
    const body = h('div', { class: 'stack' });
    el.append(h('div', { class: 'stack lb-page' },
      h('div', { class: 'row lb-top' }, tabsHost, h('span', { class: 'spacer' }), infoHost,
        button(t('Yenile'), { iconName: 'history', onClick: () => reload() })),
      body));

    const params = () => {
      const base = { tab: state.tab };
      if (state.tab === 'search') Object.assign(base, { q: state.q });
      if (state.tab === 'translations') Object.assign(base, { lang: state.lang, missing: state.onlyMissing ? '1' : '' });
      if (state.tab === 'usage') Object.assign(base, { filter: state.usageFilter === 'all' ? '' : state.usageFilter });
      if (state.tab === 'quality') Object.assign(base, { kind: state.kind, pattern: state.pattern });
      if (state.tab === 'compare') Object.assign(base, { a: state.a, b: state.b });
      ctx.setParams?.(base);
    };

    function renderTabs() {
      tabsHost.replaceChildren(segmented(TABS.map((x) => ({ ...x, label: t(x.label) })), state.tab, (v) => {
        if (state.running) { toast(t('Yazma işlemi sürüyor.'), 'error'); renderTabs(); return; }
        state.tab = v;
        params();
        render();
      }));
    }

    async function reload({ quiet = false } = {}) {
      if (!quiet) body.replaceChildren(h('div', { class: 'card' }, loading(t('Label\'lar alınıyor…'))));
      try {
        org = org ?? await client.orgInfo().catch(() => null);
        state.data = await loadLabels(client);
        state.usage = null;
        for (const k of ['import', 'translate']) if (state.text[k]) state.plan[k] = null;
      } catch (err) {
        body.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, () => reload())));
        return;
      }
      const d = state.data;
      infoHost.replaceChildren(envBadge(org), ` ${t('{labels} label · {locs} çeviri · ana dil {lang}', { labels: fmt(d.labels.length), locs: fmt(d.locs.length), lang: d.defaultLanguage })}`);
      if (!quiet) render();
    }

    function render() {
      if (!state.data) return;
      const view = {
        search: renderSearch, translations: renderTranslations, usage: renderUsage, quality: renderQuality,
        compare: renderCompare, import: () => renderImport('import'), translate: () => renderImport('translate'),
      }[state.tab];
      view();
    }

    const labelById = () => new Map(state.data.labels.map((l) => [String(l.Id).slice(0, 15), l]));
    const langName = (code) => state.data.languageOptions.find((o) => o.value === code)?.label ?? code;
    const whereUsedLink = (l) => h('a', { class: 'btn2 ghost', href: `#/whereUsed?type=CustomLabel&id=${encodeURIComponent(l.Id)}`, title: t('Nerede Kullanılıyor modülünde aç') }, icon('link', 16));
    const setupLink = (l, text = '') => h('a', { class: text ? 'setup-link' : 'btn2 ghost', href: client.orgUrl(setupPath('CustomLabel', l.Id) ?? '/lightning/setup/ExternalStrings/home'), target: '_blank', rel: 'noopener', title: t('Setup\'ta aç') }, text || icon('external', 16));
    const nameCell = (l) => h('div', { class: 'lb-name' },
      h('a', { class: 'linkish mono', href: '#', onclick: (e) => { e.preventDefault(); openLabel(l); } }, qualifiedName(l)),
      l.MasterLabel && l.MasterLabel !== l.Name ? h('small', { class: 'muted' }, l.MasterLabel) : '');
    const valueCell = (v, n = 140) => h('span', { class: 'lb-value', title: v ?? '' }, showWs(clip(v, n)));

    // --- 1. Search ---------------------------------------------------------------------------------
    function renderSearch() {
      const { labels, locs } = state.data;
      const byLabel = locsByLabel(locs);
      const tableHost = h('div', {});
      const draw = () => {
        const rows = searchLabels(labels, state.q, byLabel);
        countEl.textContent = `${fmt(rows.length)} / ${fmt(labels.length)}`;
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 200,
          columns: [
            { key: 'Name', label: 'Label', value: qualifiedName, render: nameCell },
            { key: 'Value', label: t('Değer'), render: (l) => valueCell(l.Value) },
            { key: 'Category', label: t('Kategori'), render: (l) => l.Category ?? '' },
            { key: 'Language', label: t('Dil'), render: (l) => h('span', { class: 'mono small' }, l.Language ?? '') },
            { key: 'tr', label: t('Çeviri'), num: true, value: (l) => (byLabel.get(String(l.Id).slice(0, 15)) ?? []).length, render: (l) => String((byLabel.get(String(l.Id).slice(0, 15)) ?? []).length || '') },
            { key: 'IsProtected', label: t('Korumalı'), value: (l) => (l.IsProtected ? 1 : 0), render: (l) => (l.IsProtected ? pill(t('Korumalı'), 'info') : '') },
            { key: 'LastModifiedDate', label: t('Son değişiklik'), render: (l) => h('span', { class: 'small' }, formatDate(l.LastModifiedDate), h('br'), h('span', { class: 'muted' }, l.LastModifiedBy?.Name ?? '')) },
            { key: 'copy', label: t('Kopyala'), value: () => '', render: (l) => copyChips(l) },
          ],
        }) : emptyState('search', state.q ? t('Eşleşen label yok') : t('Bu org\'da custom label yok'), state.q ? t('Ad, değer, kategori, dil veya çeviri metninde aranır.') : ''));
      };
      const countEl = h('span', { class: 'muted small' });
      body.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, searchInput(t('Ad, değer, kategori, çeviri…'), (v) => { state.q = v; params(); draw(); }, { value: state.q }), countEl),
          h('div', { class: 'row' },
            button('CSV', { iconName: 'download', onClick: () => exportLabels(searchLabels(labels, state.q, byLabel), byLabel) }))),
        tableHost));
      draw();
      body.querySelector('.search input')?.focus();
    }

    function copyChips(l) {
      const s = Object.fromEntries(snippets(qualifiedName(l)).map((x) => [x.id, x]));
      return h('div', { class: 'lb-chips' }, ['apex', 'vf', 'lwc', 'aura'].map((k) =>
        h('button', { class: 'chip', type: 'button', title: s[k].text, onclick: () => copyText(s[k].text, t('{label}: kopyalandı', { label: s[k].label })) }, s[k].label.split(' ')[0])));
    }

    function exportLabels(rows, byLabel) {
      const langs = [...new Set(state.data.locs.map((l) => l.Language))].sort();
      downloadText(`custom-labels-${stamp()}.csv`, toDelimited(rows.map((l) => {
        const tr = new Map((byLabel.get(String(l.Id).slice(0, 15)) ?? []).map((x) => [x.Language, x.Value]));
        return {
          Name: qualifiedName(l), ShortDescription: l.MasterLabel ?? '', Value: l.Value ?? '', Category: l.Category ?? '', Language: l.Language ?? '',
          IsProtected: l.IsProtected ? 'true' : 'false', LastModifiedDate: l.LastModifiedDate ?? '', LastModifiedBy: l.LastModifiedBy?.Name ?? '',
          ...Object.fromEntries(langs.map((x) => [`Translation (${x})`, tr.get(x) ?? ''])),
        };
      })));
    }

    function openLabel(l) {
      const tr = (locsByLabel(state.data.locs).get(String(l.Id).slice(0, 15)) ?? []).sort((a, b) => a.Language.localeCompare(b.Language, locale()));
      drawer(qualifiedName(l), l.MasterLabel ?? '', h('div', { class: 'stack' },
        h('div', { class: 'card card-pad' }, h('dl', { class: 'kv' },
          h('dt', {}, t('Değer')), h('dd', { class: 'lb-full' }, showWs(l.Value)),
          h('dt', {}, t('Kategori')), h('dd', {}, l.Category || h('span', { class: 'muted' }, '—')),
          h('dt', {}, t('Dil')), h('dd', {}, `${langName(l.Language)} (${l.Language})`),
          h('dt', {}, t('Korumalı')), h('dd', {}, l.IsProtected ? t('Evet') : t('Hayır')),
          h('dt', {}, t('Paket')), h('dd', {}, l.NamespacePrefix ? `${l.NamespacePrefix} · ${l.ManageableState}` : t('Yerel')),
          h('dt', {}, t('Oluşturma')), h('dd', {}, `${formatDate(l.CreatedDate)} · ${l.CreatedBy?.Name ?? ''}`),
          h('dt', {}, t('Değişiklik')), h('dd', {}, `${formatDate(l.LastModifiedDate)} · ${l.LastModifiedBy?.Name ?? ''}`))),
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, t('Kodda kullanım'))),
          h('div', { class: 'card-pad stack lb-snips' }, snippets(qualifiedName(l)).map((s) => h('div', { class: 'lb-snip' },
            h('span', { class: 'muted small' }, s.label), h('code', { class: 'mono small' }, s.text), iconButton('copy', t('Kopyala'), () => copyText(s.text)))))),
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, t('Çeviriler ({n})', { n: tr.length }))),
          tr.length ? h('div', { class: 'card-pad stack' }, tr.map((x) => {
            const mm = placeholderMismatch(l.Value, x.Value);
            return h('div', { class: 'lb-snip' }, h('span', { class: 'mono small' }, x.Language), h('span', {}, showWs(x.Value)), mm ? pill(t('Yer tutucu uyumsuz'), 'danger') : '');
          })) : h('p', { class: 'card-pad muted' }, t('Çeviri yok.'))),
        h('div', { class: 'row' },
          h('a', { class: 'btn2 secondary', href: `#/whereUsed?type=CustomLabel&id=${encodeURIComponent(l.Id)}` }, icon('link', 16), h('span', {}, t('Nerede kullanılıyor'))),
          h('a', { class: 'btn2 secondary', href: client.orgUrl(setupPath('CustomLabel', l.Id) ?? '/lightning/setup/ExternalStrings/home'), target: '_blank', rel: 'noopener' }, icon('external', 16), h('span', {}, t('Setup\'ta aç'))))), { wide: true });
    }

    // --- 2. Translations -----------------------------------------------------------------------------
    function renderTranslations() {
      const { labels, locs, translations, defaultLanguage, languageOptions } = state.data;
      const langs = orgLanguages({ translations, locs, extra: state.extraLangs, defaultLanguage });
      if (state.lang && !langs.includes(state.lang)) state.lang = '';
      const matrix = translationMatrix(labels, locs, langs);
      const shownLangs = state.lang ? [state.lang] : langs;
      const tableHost = h('div', {});
      let q = '';
      const draw = () => {
        let rows = matrix.rows;
        if (state.onlyMissing) rows = rows.filter((r) => shownLangs.some((x) => ['missing', 'same'].includes(r.cells[x].status)));
        if (q) {
          const words = fold(q).split(/\s+/);
          rows = rows.filter((r) => { const hay = fold(`${r.name} ${r.label.Value} ${r.label.Category ?? ''}`); return words.every((w) => hay.includes(w)); });
        }
        const cellCol = (lang) => ({
          key: `l_${lang}`, label: lang, value: (r) => r.cells[lang].status,
          render: (r) => {
            const c = r.cells[lang];
            const meta = CELL[c.status];
            if (state.lang) return h('div', { class: 'lb-tcell' }, pill(t(meta.text), meta.tone), c.value ? valueCell(c.value, 120) : '');
            return h('span', { class: `pill ${meta.tone} lb-dot`, title: `${t(meta.title)}${c.value ? `: ${c.value}` : ''}` }, t(meta.text));
          },
        });
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 200,
          columns: [
            { key: 'name', label: 'Label', render: (r) => nameCell(r.label) },
            { key: 'master', label: t('Ana metin'), value: (r) => r.label.Value, render: (r) => valueCell(r.label.Value, state.lang ? 120 : 80) },
            ...shownLangs.map(cellCol),
          ],
        }) : emptyState('check', langs.length ? t('Gösterilecek satır yok') : t('Çeviri dili yok'), langs.length ? '' : t('Translation Workbench\'te etkin dil yok; aşağıdan dil ekleyerek eksikleri listeleyebilirsin.')));
      };
      const langSelect = h('select', { class: 'select', 'aria-label': t('Dil'), onchange: (e) => { state.lang = e.target.value; params(); renderTranslations(); } },
        h('option', { value: '' }, t('Tüm diller')), langs.map((x) => h('option', { value: x, selected: x === state.lang }, `${langName(x)} (${x})`)));
      const addable = languageOptions.filter((o) => o.value !== defaultLanguage && !langs.includes(o.value));
      const addSelect = h('select', { class: 'select', 'aria-label': t('Dil ekle'), onchange: (e) => {
        if (!e.target.value) return;
        state.extraLangs = [...new Set([...state.extraLangs, e.target.value])];
        writeLangs(state.extraLangs);
        renderTranslations();
      } }, h('option', { value: '' }, t('+ Dil ekle…')), addable.map((o) => h('option', { value: o.value }, `${o.label} (${o.value})`)));
      const active = new Set(translations.filter((x) => x.IsActive).map((x) => x.Language));
      const exportMissing = (sep) => {
        const rows = missingTranslations(matrix, shownLangs, { includeSame: state.includeSame });
        if (!rows.length) return toast(t('Eksik çeviri yok.'));
        downloadText(`label-ceviri-eksik-${state.lang || 'tum'}-${stamp()}.${sep === '\t' ? 'tsv' : 'csv'}`,
          toDelimited(rows, { sep }), sep === '\t' ? 'text/tab-separated-values' : 'text/csv');
      };
      body.replaceChildren(
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, t('Dil bazında tamamlanma')),
            h('div', { class: 'row' }, addSelect, state.extraLangs.length ? button(t('Eklenen dilleri temizle'), { kind: 'ghost', onClick: () => { state.extraLangs = []; writeLangs([]); renderTranslations(); } }) : '')),
          h('div', { class: 'card-pad' }, langs.length ? h('div', { class: 'lb-langs' }, langs.map((x) => {
            const s = matrix.stats[x];
            return h('button', { type: 'button', class: `lb-lang${state.lang === x ? ' active' : ''}`, onclick: () => { state.lang = state.lang === x ? '' : x; params(); renderTranslations(); } },
              h('div', { class: 'row-between' }, h('strong', {}, `${langName(x)}`), h('span', { class: 'mono small muted' }, x)),
              h('div', { class: `progress ${s.pct >= 1 ? 'ok' : s.pct >= 0.5 ? 'warn' : 'danger'}` }, h('i', { style: `width:${Math.round(s.pct * 100)}%` })),
              h('div', { class: 'small muted' }, t('{pct} · {filled} çevrili, {same} aynı, {missing} eksik', { pct: pct(s.pct), filled: fmt(s.filled), same: fmt(s.same), missing: fmt(s.missing) })),
              active.has(x) ? '' : h('div', { class: 'small muted' }, t('Workbench\'te etkin değil')));
          })) : h('p', { class: 'muted' }, t('Henüz çeviri dili yok.')))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'row' }, searchInput(t('Label ara…'), (v) => { q = v; draw(); }), langSelect,
              toggle(t('Yalnızca eksik'), state.onlyMissing, (v) => { state.onlyMissing = v; params(); draw(); })),
            h('div', { class: 'row' },
              toggle(t('"Aynı" olanları da eksik say'), state.includeSame, (v) => { state.includeSame = v; }),
              button(t('Eksikler CSV'), { iconName: 'download', onClick: () => exportMissing(',') }),
              button(t('Eksikler TSV'), { iconName: 'download', onClick: () => exportMissing('\t') }))),
          h('div', { class: 'card-pad lb-legend small muted' },
            Object.values(CELL).map((c) => h('span', {}, pill(t(c.text), c.tone), ` ${t(c.title)}`)),
            h('span', {}, t('Çevirmen dosyası "Çeviri yükle" sekmesinden geri yüklenebilir.'))),
          tableHost));
      draw();
    }

    // --- 3. Usage ------------------------------------------------------------------------------------
    async function loadUsage() {
      const ids = state.data.labels.map((l) => l.Id);
      const queries = usageQueries(ids);
      let done = 0;
      const progress = h('span', {}, t('Bağımlılıklar sorgulanıyor… {done}/{total}', { done: 0, total: queries.length }));
      body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'loading' }, h('span', { class: 'spinner' }), progress)));
      const parts = await mapLimit(queries, 4, async (q) => {
        const r = await client.query(q, { tooling: true });
        progress.textContent = t('Bağımlılıklar sorgulanıyor… {done}/{total}', { done: ++done, total: queries.length });
        return r;
      });
      const records = parts.flat();
      state.usage = { map: usageMap(records), truncated: parts.some((x) => x.length >= 2000) };
    }

    async function renderUsage() {
      if (!state.usage) {
        try { await loadUsage(); } catch (err) { body.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, () => renderUsage()))); return; }
        if (state.tab !== 'usage') return;
      }
      const { labels } = state.data;
      const { map, truncated } = state.usage;
      const usesOf = (l) => map.get(String(l.Id).slice(0, 15)) ?? [];
      const used = labels.filter((l) => usesOf(l).length);
      const unused = labels.filter((l) => !usesOf(l).length);
      const rows = state.usageFilter === 'used' ? used : state.usageFilter === 'unused' ? unused : labels;
      const setFilter = (f) => { state.usageFilter = state.usageFilter === f ? 'all' : f; params(); renderUsage(); };
      const summary = (l) => {
        const counts = new Map();
        for (const u of usesOf(l)) counts.set(u.type, (counts.get(u.type) ?? 0) + 1);
        return h('div', { class: 'lb-chips' }, [...counts].map(([type, c]) => pill(`${typeLabel(type)} ${c}`, 'info')));
      };
      body.replaceChildren(
        h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {},
          h('strong', {}, t('Referans yok ≠ silinebilir. ')),
          t('Bağımlılık API\'si Apex, LWC, Aura, Visualforce ve flow referanslarını raporlar; dinamik erişim (System.Label.get / Label.get(ns, ad)), formül alanları, e-posta şablonları, paketler ve org dışı kullanımlar (entegrasyonlar, mobil) görünmeyebilir.'))),
        truncated ? h('div', { class: 'callout danger' }, t('Bazı sorgular 2000 satır sınırına ulaştı; sonuçlar eksik olabilir.')) : '',
        h('div', { class: 'stats' },
          stat(fmt(labels.length), t('label'), { active: state.usageFilter === 'all', onClick: () => { state.usageFilter = 'all'; params(); renderUsage(); } }),
          stat(fmt(used.length), t('kullanılıyor'), { tone: 'ok', active: state.usageFilter === 'used', onClick: () => setFilter('used') }),
          stat(fmt(unused.length), t('referans yok'), { tone: unused.length ? 'warn' : '', active: state.usageFilter === 'unused', onClick: () => setFilter('unused') })),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, state.usageFilter === 'unused' ? t('Referansı bulunmayan label\'lar') : state.usageFilter === 'used' ? t('Kullanılan label\'lar') : t('Tüm label\'lar')),
            h('div', { class: 'row' },
              button(t('Yeniden tara'), { iconName: 'history', onClick: () => { state.usage = null; renderUsage(); } }),
              button('CSV', { iconName: 'download', onClick: () => downloadText(`label-kullanim-${stamp()}.csv`, toDelimited(rows.map((l) => ({
                Name: qualifiedName(l), Value: l.Value ?? '', Category: l.Category ?? '', References: usesOf(l).length,
                UsedBy: usesOf(l).map((u) => `${u.type}:${u.name}`).join('; '),
              })))) }))),
          rows.length ? dataTable({
            rows,
            pageSize: 200,
            columns: [
              { key: 'Name', label: 'Label', value: qualifiedName, render: nameCell },
              { key: 'Value', label: t('Değer'), render: (l) => valueCell(l.Value, 90) },
              { key: 'n', label: t('Referans'), num: true, value: (l) => usesOf(l).length, render: (l) => String(usesOf(l).length) },
              { key: 'types', label: t('Kullanan türler'), value: (l) => usesOf(l).map((u) => u.type).join(' '), render: summary },
              { key: 'go', label: '', value: () => '', render: (l) => h('div', { class: 'row nowrap' }, usesOf(l).length ? button('', { kind: 'ghost', iconName: 'search', title: t('Kullananları göster'), onClick: () => openUsage(l, usesOf(l)) }) : '', whereUsedLink(l), setupLink(l)) },
            ],
          }) : emptyState('check', t('Satır yok'))));
    }

    function openUsage(l, uses) {
      drawer(qualifiedName(l), t('{n} referans', { n: uses.length }), h('div', { class: 'card' }, dataTable({
        rows: uses,
        columns: [
          { key: 'type', label: t('Tür'), value: (u) => typeLabel(u.type) },
          { key: 'name', label: t('Bileşen'), render: (u) => {
            const path = setupPath(u.type, u.id);
            return path ? h('a', { class: 'setup-link', href: client.orgUrl(path), target: '_blank', rel: 'noopener' }, u.name) : u.name;
          } },
          { key: 'namespace', label: t('Paket') },
        ],
      })));
    }

    // --- 4. Quality ------------------------------------------------------------------------------------
    function renderQuality() {
      const { labels, locs } = state.data;
      const issues = qualityIssues(labels, locs, { namingPattern: state.pattern || null });
      let patternOk = true;
      try { if (state.pattern) new RegExp(state.pattern); } catch { patternOk = false; }
      const counts = {};
      for (const i of issues) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
      const rows = state.kind ? issues.filter((i) => i.kind === state.kind) : issues;
      const patternInput = h('input', { class: 'input mono', type: 'text', value: state.pattern, placeholder: t('örn. {example}', { example: '^[A-Z][A-Za-z0-9]*(_[A-Za-z0-9]+)*$' }), 'aria-label': t('Ad kuralı (regex)') });
      patternInput.addEventListener('change', () => { state.pattern = patternInput.value.trim(); params(); renderQuality(); });
      body.replaceChildren(
        h('div', { class: 'stats lb-qstats' }, Object.entries(QUALITY_KINDS).map(([k, meta]) =>
          stat(fmt(counts[k] ?? 0), t(meta.label), { tone: counts[k] ? meta.tone : '', active: state.kind === k, onClick: () => { state.kind = state.kind === k ? '' : k; params(); renderQuality(); } }))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'row' }, h('span', { class: 'muted small' }, t('Ad kuralı (isteğe bağlı regex)')), patternInput,
              !patternOk ? pill(t('Geçersiz regex'), 'danger') : ''),
            h('div', { class: 'row' },
              h('span', { class: 'muted small' }, t('{n} bulgu', { n: fmt(rows.length) })),
              button('CSV', { iconName: 'download', onClick: () => downloadText(`label-kalite-${stamp()}.csv`, toDelimited(rows.map((i) => ({
                Kind: t(QUALITY_KINDS[i.kind].label), Name: i.name, Language: i.lang ?? '', Message: i.message, Value: i.label.Value ?? '',
              })))) }))),
          rows.length ? dataTable({
            rows,
            pageSize: 200,
            columns: [
              { key: 'kind', label: t('Tür'), value: (i) => t(QUALITY_KINDS[i.kind].label), render: (i) => pill(t(QUALITY_KINDS[i.kind].label), QUALITY_KINDS[i.kind].tone) },
              { key: 'name', label: 'Label', render: (i) => nameCell(i.label) },
              { key: 'lang', label: t('Dil'), render: (i) => h('span', { class: 'mono small' }, i.lang ?? '') },
              { key: 'message', label: t('Açıklama') },
              { key: 'value', label: t('Değer'), value: (i) => i.label.Value, render: (i) => valueCell(i.label.Value, 80) },
            ],
          }) : emptyState('check', t('Bulgu yok'), state.kind ? t('Bu türde sorun bulunmadı.') : t('Label\'lar temiz görünüyor.'))));
    }

    // --- 5. Compare ---------------------------------------------------------------------------------------
    async function renderCompare() {
      body.replaceChildren(h('div', { class: 'card' }, loading(t('Oturumlar alınıyor…'))));
      const orgs = await ctx.loadOrgs();
      if (state.tab !== 'compare') return;
      if (orgs.length < 2) {
        body.replaceChildren(h('div', { class: 'card' }, emptyState('compare', t('İkinci bir org gerekiyor'), t('Karşılaştırmak için başka bir Salesforce org\'unda da oturum açın.'))));
        return;
      }
      if (!orgs.some((o) => o.apiHost === state.a)) state.a = ctx.session?.apiHost && orgs.some((o) => o.apiHost === ctx.session.apiHost) ? ctx.session.apiHost : orgs[0].apiHost;
      if (!orgs.some((o) => o.apiHost === state.b) || state.b === state.a) state.b = orgs.find((o) => o.apiHost !== state.a).apiHost;
      const resultHost = h('div', { class: 'stack' });
      const orgName = (host) => {
        const o = orgs.find((x) => x.apiHost === host);
        const other = orgs.find((x) => x.apiHost === (host === state.a ? state.b : state.a));
        const name = o?.org?.Name ?? host.split('.')[0];
        return other?.org?.Name === name ? `${name} · ${host.split('.')[0]}` : name;
      };
      const run = async () => {
        if (state.a === state.b) return toast(t('İki farklı org seçin.'), 'error');
        params();
        resultHost.replaceChildren(h('div', { class: 'card' }, loading(t('İki org\'un label\'ları alınıyor…'))));
        try {
          const [da, db] = await Promise.all([state.a, state.b].map((host) => loadLabels(ctx.clientFor(host))));
          state.compare = { a: state.a, b: state.b, rows: compareLabels(da.labels, db.labels, da.locs, db.locs) };
          state.cmpFilter = '';
          drawCompare();
        } catch (err) {
          resultHost.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, run)));
        }
      };
      const drawCompare = () => {
        const c = state.compare;
        if (!c || c.a !== state.a || c.b !== state.b) return resultHost.replaceChildren(h('div', { class: 'card' }, emptyState('compare', t('Org\'ları seçip karşılaştırın'), t('Eksik label\'lar, farklı değerler ve farklı çeviriler listelenir.'))));
        const counts = {};
        for (const r of c.rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
        const diff = c.rows.filter((r) => r.status !== 'same');
        const rows = state.cmpFilter ? c.rows.filter((r) => r.status === state.cmpFilter) : diff;
        const pkg = (dir) => {
          const own = dir === 'ab' ? 'onlyA' : 'onlyB';
          const list = c.rows.filter((r) => r.status === own || r.status === 'value' || r.status === 'translation');
          if (!list.length) return toast(t('Taşınacak fark yok.'));
          const langs = [...new Set(list.flatMap((r) => r.langs))];
          downloadText(`package-labels-${dir === 'ab' ? 'A-to-B' : 'B-to-A'}.xml`, packageXml(list.map((r) => r.name), { languages: langs }), 'application/xml');
        };
        const diffText = (r) => (r.status === 'onlyA' || r.status === 'onlyB'
          ? valueCell((r.a ?? r.b).Value, 100)
          : h('div', { class: 'lb-diffs' }, r.diffs.map((d) => h('div', {}, h('span', { class: 'muted small' }, `${d.field}: `),
            h('span', { class: 'lb-old' }, showWs(clip(d.a, 80)) || '∅'), ' → ', h('span', { class: 'lb-new' }, showWs(clip(d.b, 80)) || '∅')))));
        resultHost.replaceChildren(
          h('div', { class: 'stats' }, Object.entries(CMP).map(([k, meta]) => stat(fmt(counts[k] ?? 0), k === 'onlyA' ? t('Yalnızca A ({org})', { org: orgName(c.a) }) : k === 'onlyB' ? t('Yalnızca B ({org})', { org: orgName(c.b) }) : t(meta.label),
            { tone: counts[k] && k !== 'same' ? meta.tone : '', active: state.cmpFilter === k, onClick: () => { state.cmpFilter = state.cmpFilter === k ? '' : k; drawCompare(); } }))),
          h('div', { class: 'card' },
            h('div', { class: 'card-head' }, h('h3', {}, state.cmpFilter ? t(CMP[state.cmpFilter].label) : t('Farklar')),
              h('div', { class: 'row' },
                button('package.xml (A → B)', { iconName: 'download', title: t('A\'da olup B\'de olmayan + farklı olanlar (çeviriler için Translations dahil)'), onClick: () => pkg('ab') }),
                button('package.xml (B → A)', { iconName: 'download', onClick: () => pkg('ba') }),
                button('CSV', { iconName: 'download', onClick: () => downloadText(`label-karsilastirma-${stamp()}.csv`, toDelimited(rows.map((r) => ({
                  Name: r.name, Status: t(CMP[r.status].label), ValueA: r.a?.Value ?? '', ValueB: r.b?.Value ?? '',
                  Differences: r.diffs.map((d) => `${d.field}: ${d.a} → ${d.b}`).join(' | '),
                })))) }))),
            rows.length ? dataTable({
              rows,
              pageSize: 200,
              columns: [
                { key: 'name', label: 'Label', render: (r) => h('span', { class: 'mono' }, r.name) },
                { key: 'status', label: t('Durum'), value: (r) => t(CMP[r.status].label), render: (r) => pill(t(CMP[r.status].label), CMP[r.status].tone) },
                { key: 'diff', label: t('Fark (A → B)'), value: (r) => r.diffs.length, render: diffText },
              ],
            }) : emptyState('check', t('Fark yok'), t('İki org\'daki label\'lar aynı.'))));
      };
      body.replaceChildren(
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, t('Org karşılaştırma'))),
          h('div', { class: 'card-pad row lb-cmp' },
            h('label', { class: 'row nowrap' }, h('strong', {}, 'A'), orgSelect(orgs, state.a, (v) => { state.a = v; drawCompare(); })),
            iconButton('swap', t('Yer değiştir'), () => { [state.a, state.b] = [state.b, state.a]; renderCompare(); }),
            h('label', { class: 'row nowrap' }, h('strong', {}, 'B'), orgSelect(orgs, state.b, (v) => { state.b = v; drawCompare(); })),
            button(t('Karşılaştır'), { kind: 'primary', iconName: 'compare', onClick: run }))),
        resultHost);
      drawCompare();
    }

    // --- 7/8. Bulk create/update & translation import (WRITE, İstisna 7) ------------------------------------
    const IMPORT = {
      import: {
        title: tk('Toplu label oluştur / güncelle'),
        sobject: 'ExternalString',
        hint: tk('Sütunlar: Name, Value, ShortDescription (MasterLabel), Category, Language, IsProtected. Boş hücre mevcut değeri değiştirmez; dil sonradan değiştirilemez.'),
        template: () => toDelimited([{ Name: 'Ornek_Label', Value: t('Merhaba {0}'), ShortDescription: t('Örnek label'), Category: 'Ornek', Language: state.data.defaultLanguage, IsProtected: 'false' }]),
        build: (parsed) => buildLabelPlan(parsed, state.data.labels, { languageOptions: state.data.languageOptions, defaultLanguage: state.data.defaultLanguage }),
      },
      translate: {
        title: tk('Çeviri yükle'),
        sobject: 'ExternalStringLocalization',
        hint: tk('Çeviriler sekmesindeki çevirmen dosyası: Name, Language, Translation (Master Value ve Category yok sayılır). Boş çeviriler atlanır.'),
        template: () => toDelimited([{ Name: state.data.labels[0] ? qualifiedName(state.data.labels[0]) : 'Ornek_Label', 'Master Value': state.data.labels[0]?.Value ?? 'Hello', Category: '', Language: 'de', Translation: '' }]),
        build: (parsed) => buildTranslationPlan(parsed, state.data.labels, state.data.locs, { languageOptions: state.data.languageOptions }),
      },
    };

    function renderImport(kind) {
      const cfg = IMPORT[kind];
      const textarea = h('textarea', {
        class: 'code imp-paste lb-paste', spellcheck: false, 'aria-label': t('CSV verisi'),
        placeholder: t('CSV içeriğini veya Excel\'den kopyaladığın hücreleri (başlık satırıyla) buraya yapıştır, ya da dosyayı bu alana sürükle.'),
      });
      textarea.value = state.text[kind];
      const fileInput = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', hidden: true });
      const info = h('span', { class: 'muted small' });
      const planHost = h('div', {});
      let timer;
      const parse = () => {
        state.text[kind] = textarea.value;
        state.outcome[kind] = null;
        state.actionFilter[kind] = '';
        const parsed = textarea.value.trim() ? parseDelimited(textarea.value) : null;
        state.plan[kind] = parsed ? { parsed, ...cfg.build(parsed) } : null;
        info.textContent = parsed ? t('{rows} satır · {cols} sütun', { rows: fmt(parsed.rows.length), cols: parsed.columns.length }) : '';
        renderPlan(kind, planHost);
      };
      textarea.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(parse, 250); });
      const readFile = async (file) => { if (file) { textarea.value = await file.text(); parse(); } };
      fileInput.addEventListener('change', () => readFile(fileInput.files[0]).finally(() => (fileInput.value = '')));
      textarea.addEventListener('dragover', (e) => { e.preventDefault(); textarea.classList.add('drag'); });
      textarea.addEventListener('dragleave', () => textarea.classList.remove('drag'));
      textarea.addEventListener('drop', (e) => { e.preventDefault(); textarea.classList.remove('drag'); readFile(e.dataTransfer.files[0]); });
      body.replaceChildren(
        strict() ? h('div', { class: 'callout danger' }, h('strong', {}, env() === 'prod' ? t('Production org. ') : t('Org türü bilinmiyor. ')),
          t('Bu sekme org\'daki label\'ları değiştirir; onay için org adı istenir.')) : '',
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, t(cfg.title)), h('div', { class: 'row' }, envBadge(org), h('span', { class: 'muted small' }, org?.Name ?? ctx.session?.apiHost ?? ''))),
          h('div', { class: 'card-pad stack' },
            h('p', { class: 'muted small lb-hint' }, t(cfg.hint)),
            textarea,
            h('div', { class: 'row' },
              button(t('Dosya seç'), { iconName: 'upload', onClick: () => fileInput.click() }), fileInput,
              button(t('Şablon indir'), { iconName: 'download', onClick: () => downloadText(`${kind === 'import' ? 'label-sablon' : 'ceviri-sablon'}.csv`, cfg.template()) }),
              info, h('span', { class: 'spacer' }),
              button(t('Temizle'), { iconName: 'close', onClick: () => { textarea.value = ''; parse(); } })))),
        planHost);
      if (state.text[kind] && !state.plan[kind] && !state.outcome[kind]) parse();
      else {
        const pl = state.plan[kind];
        info.textContent = pl ? t('{rows} satır · {cols} sütun', { rows: fmt(pl.parsed.rows.length), cols: pl.parsed.columns.length }) : '';
        renderPlan(kind, planHost);
      }
    }

    function renderPlan(kind, host) {
      const plan = state.plan[kind];
      if (state.outcome[kind]) return renderOutcome(kind, host);
      if (!plan) return host.replaceChildren();
      if (plan.errors.length) return host.replaceChildren(h('div', { class: 'callout danger' }, plan.errors.map((e) => h('div', {}, e))));
      const counts = planCounts(plan.rows);
      const ops = planOps(plan.rows, IMPORT[kind].sobject);
      const filter = state.actionFilter[kind];
      const rows = filter ? plan.rows.filter((r) => r.action === filter) : plan.rows;
      const setFilter = (a) => { state.actionFilter[kind] = filter === a ? '' : a; renderPlan(kind, host); };
      const isT = kind === 'translate';
      const changeCell = (r) => {
        if (isT) {
          return h('div', { class: 'lb-diffs' },
            r.action === 'update' ? h('div', {}, h('span', { class: 'lb-old' }, showWs(clip(r.old, 100))), ' → ', h('span', { class: 'lb-new' }, showWs(clip(r.value, 100))))
              : valueCell(r.value, 100),
            r.warning ? h('div', { class: 'small lb-warn' }, r.warning) : '');
        }
        if (r.action === 'update') {
          return h('div', { class: 'lb-diffs' }, r.changes.map((c) => h('div', {}, h('span', { class: 'muted small' }, `${c.field}: `),
            h('span', { class: 'lb-old' }, showWs(clip(String(c.old), 100)) || '∅'), ' → ', h('span', { class: 'lb-new' }, showWs(clip(String(c.new), 100)) || '∅'))));
        }
        if (r.action === 'create') return h('div', { class: 'lb-diffs' }, valueCell(r.body.Value, 100), h('div', { class: 'muted small' }, [r.body.MasterLabel, r.body.Category, r.body.Language, r.body.IsProtected ? t('korumalı') : ''].filter(Boolean).join(' · ')));
        return '';
      };
      host.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Önizleme')), h('span', { class: 'muted small' }, t('{sobject} · Tooling API · {n} paralel istek', { sobject: IMPORT[kind].sobject, n: WRITE_CONCURRENCY }))),
        h('div', { class: 'card-pad stack' },
          h('div', { class: 'stats' }, Object.entries(ACTIONS).filter(([a]) => a !== 'skip' || counts.skip).map(([a, meta]) =>
            stat(fmt(counts[a]), t(meta.label), { tone: counts[a] ? meta.tone : '', active: filter === a, onClick: () => setFilter(a) }))),
          dataTable({
            rows,
            pageSize: 200,
            columns: [
              { key: 'row', label: t('Satır'), num: true, value: (r) => r.row + 1, render: (r) => String(r.row + 1) },
              { key: 'action', label: t('İşlem'), value: (r) => t(ACTIONS[r.action].label), render: (r) => pill(t(ACTIONS[r.action].label), ACTIONS[r.action].tone) },
              { key: 'name', label: 'Label', render: (r) => h('span', { class: 'mono' }, r.name || '—') },
              ...(isT ? [{ key: 'lang', label: t('Dil'), render: (r) => h('span', { class: 'mono small' }, r.lang ?? '') }] : []),
              { key: 'change', label: isT ? t('Çeviri') : t('Değişiklik'), value: (r) => r.value ?? r.body?.Value ?? '', render: changeCell },
              { key: 'message', label: t('Not'), render: (r) => (r.message ? h('span', { class: r.action === 'error' ? 'imp-err' : 'muted small' }, r.message) : '') },
            ],
          }),
          h('div', { class: 'row' },
            h('span', { class: 'muted small' }, counts.error ? t('{n} hatalı satır gönderilmeyecek.', { n: fmt(counts.error) }) : ''),
            h('span', { class: 'spacer' }),
            button(t('{n} değişikliği uygula…', { n: fmt(ops.length) }), { kind: strict() ? 'danger' : 'primary', iconName: 'upload', disabled: !ops.length, onClick: () => confirmWrite(kind, host, ops) })))));
    }

    function confirmWrite(kind, host, ops) {
      const plan = state.plan[kind];
      const counts = planCounts(plan.rows);
      const orgName = org?.Name ?? ctx.session?.apiHost ?? '';
      const typed = h('input', { class: 'input', type: 'text', placeholder: orgName, autocomplete: 'off', 'aria-label': t('Org adı') });
      const go = button(t('{n} değişikliği uygula', { n: fmt(ops.length) }), {
        kind: strict() ? 'danger' : 'primary', iconName: 'upload', disabled: strict(),
        onClick: () => { panel.close(); startWrite(kind, host, ops); },
      });
      typed.addEventListener('input', () => (go.disabled = typed.value.trim() !== orgName));
      const panel = drawer(kind === 'import' ? t('Label değişikliklerini onayla') : t('Çevirileri onayla'), IMPORT[kind].sobject, h('div', { class: 'stack' },
        h('div', { class: 'card card-pad' }, h('dl', { class: 'kv' },
          h('dt', {}, 'Org'), h('dd', {}, h('strong', {}, orgName), ' ', envBadge(org)),
          h('dt', {}, t('Nesne')), h('dd', { class: 'mono' }, IMPORT[kind].sobject),
          h('dt', {}, t('Yeni')), h('dd', {}, kind === 'import' ? t('{n} label oluşturulacak', { n: fmt(counts.create) }) : t('{n} çeviri eklenecek', { n: fmt(counts.create) })),
          h('dt', {}, t('Güncelleme')), h('dd', {}, kind === 'import' ? t('{n} label güncellenecek', { n: fmt(counts.update) }) : t('{n} çeviri güncellenecek', { n: fmt(counts.update) })),
          h('dt', {}, t('Atlanan')), h('dd', {}, t('{same} değişiklik yok, {error} hatalı', { same: fmt(counts.same + counts.skip), error: fmt(counts.error) })))),
        kind === 'translate' && plan.rows.some((r) => r.warning && (r.action === 'create' || r.action === 'update'))
          ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('Bazı çevirilerde yer tutucular ({0}…) ana metinle uyuşmuyor.'))) : '',
        strict() ? h('div', { class: 'callout danger stack' },
          h('div', {}, h('strong', {}, t('Production org. ')), t('Devam etmek için org adını aynen yazın: '), h('strong', {}, orgName)), typed) : '',
        h('p', { class: 'muted small' }, t('Değişiklikler Setup Audit Trail\'e düşer ve geri alınmaz; değiştirilen label\'lar kullanıcıların gördüğü metni hemen değiştirir. Başarısız satırlar diğerlerini durdurmaz; sonuçları CSV olarak indirebilirsin.')),
        h('div', { class: 'row' }, go, button(t('Vazgeç'), { onClick: () => panel.close() }))));
      if (strict()) typed.focus();
    }

    async function startWrite(kind, host, ops) {
      const plan = state.plan[kind];
      const signal = { stopped: false };
      state.running = kind;
      const bar = h('i', { style: 'width:0%' });
      const label = h('span', {}, t('Başlatılıyor…'));
      const stopBtn = button(t('Durdur'), { iconName: 'close', onClick: () => { signal.stopped = true; stopBtn.disabled = true; label.textContent = t('Durduruluyor…'); } });
      host.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Yazılıyor…')), stopBtn),
        h('div', { class: 'card-pad stack' }, h('div', { class: 'progress' }, bar), label)));
      let results = {};
      let error = null;
      try {
        results = await runLabelWrites(client, ops, {
          signal,
          onProgress: (d, total) => { bar.style.width = `${Math.round((d / total) * 100)}%`; label.textContent = t('{done}/{total} işlem', { done: fmt(d), total: fmt(total) }); },
        });
      } catch (err) {
        error = err;
      }
      state.running = null;
      state.outcome[kind] = { plan, results, error };
      const ok = Object.values(results).filter((r) => r.status === 'ok').length;
      const failed = Object.values(results).filter((r) => r.status === 'error').length;
      toast(error ? error.message : t('{ok} başarılı, {failed} hatalı', { ok: fmt(ok), failed: fmt(failed) }), error || failed ? 'error' : 'ok');
      if (ok) await reload({ quiet: true });
      if (state.tab === kind) renderOutcome(kind, host);
    }

    function renderOutcome(kind, host) {
      const { plan, results, error } = state.outcome[kind];
      const opRows = plan.rows.filter((r) => r.action === 'create' || r.action === 'update');
      const ok = opRows.filter((r) => results[r.row]?.status === 'ok').length;
      const failedRows = opRows.filter((r) => results[r.row]?.status === 'error');
      const notRun = opRows.filter((r) => !results[r.row]);
      const base = `${kind === 'import' ? 'label-yukleme' : 'ceviri-yukleme'}-${stamp()}`;
      host.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Sonuç')),
          h('div', { class: 'row' },
            button(t('Sonuçları indir'), { iconName: 'download', onClick: () => downloadText(`${base}.csv`, writeResultsCsv(plan.rows, results, { lang: kind === 'translate' })) }),
            button(t('Yeni yükleme'), { iconName: 'back', onClick: () => { state.outcome[kind] = null; state.text[kind] = ''; state.plan[kind] = null; render(); } }))),
        h('div', { class: 'card-pad stack' },
          error ? h('div', { class: 'callout danger' }, h('strong', {}, t('İşlem yarıda kaldı. ')), error.message) : '',
          h('div', { class: 'stats' },
            stat(fmt(ok), t('başarılı'), { tone: 'ok' }),
            stat(fmt(failedRows.length), t('hatalı'), { tone: failedRows.length ? 'danger' : '' }),
            stat(fmt(notRun.length), t('işlenmedi')),
            stat(fmt(plan.rows.length - opRows.length), t('gönderilmedi (değişiklik yok / hata)'))),
          failedRows.length || notRun.length ? dataTable({
            rows: [...failedRows, ...notRun],
            columns: [
              { key: 'row', label: t('Satır'), num: true, value: (r) => r.row + 1, render: (r) => String(r.row + 1) },
              { key: 'name', label: 'Label', render: (r) => h('span', { class: 'mono' }, r.name) },
              ...(kind === 'translate' ? [{ key: 'lang', label: t('Dil') }] : []),
              { key: 'action', label: t('İşlem'), value: (r) => t(ACTIONS[r.action].label), render: (r) => t(ACTIONS[r.action].label) },
              { key: 'msg', label: t('Hata'), value: (r) => results[r.row]?.message ?? t('İşlenmedi'), render: (r) => h('span', { class: 'imp-err' }, results[r.row]?.message ?? t('İşlenmedi')) },
            ],
          }) : '')));
    }

    // --- Boot -------------------------------------------------------------------------------------------------
    const beforeUnload = (e) => { if (state.running) e.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    renderTabs();
    await reload();
    return () => window.removeEventListener('beforeunload', beforeUnload);
  },
};

