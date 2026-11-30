// Picklist Yöneticisi: read-only picklist analysis (values, usage, record types, dependencies, global value sets).

import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, segmented, stat, pill, errorBox, emptyState, loading, downloadText, searchInput, drawer, toggle } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { mapLimit, escapeSoql } from '../lib/sfApi.js';
import { toDelimited } from '../lib/records.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';
import { customFieldsQuery } from '../lib/dependencies.js';
import { foldCombo, objectItems, objectDurableId } from './whereUsed.js';
import {
  picklistFields, dependencyMatrix, mergeUsage, usageSummary, countsFromAggregate, multiSampleCounts, recordTypeMatrix,
  recordTypesOf, uiApiValues, metadataValues, valueSetNameOf, standardValueSetCandidates, standardValueSetQuery,
  customFieldMetadataQuery, GLOBAL_VALUE_SETS_QUERY, GVS_USAGE_QUERY, gvsUsage, groupByQuery, totalCountQuery, nullCountQuery,
  valueCountQuery, outsideCountQuery, multiSampleQuery, recordTypeCountQuery, csvRows, csvColumns, statusLabel,
} from '../lib/picklists.js';

const TABS = [{ value: 'fields', label: tk('Alanlar') }, { value: 'gvs', label: tk('Global değer kümeleri') }];
const STATUS_TONE = { active: 'ok', inactive: 'warn', missing: 'danger' };
const MULTI_SAMPLE = 2000;
const GRID_MAX_COLS = 40;
const n = (x) => Number(x).toLocaleString(locale());
const pct = (x, total) => (total ? t('%{p}', { p: ((x / total) * 100).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : '');
const swatch = (color) => (color ? h('span', { class: 'pk-swatch', style: `background:${/^#[0-9a-f]{3,8}$/i.test(color) ? color : 'transparent'}`, title: color }) : '');

export default {
  id: 'picklists',
  title: tk('Picklist Yöneticisi'),
  icon: 'columns',
  description: tk('Picklist değerleri, record type dağılımı, kullanım sayıları ve kullanılmayan değerler.'),
  mount(el, ctx) {
    const { client } = ctx;
    const state = {
      tab: ctx.params.get('tab') === 'gvs' ? 'gvs' : 'fields',
      obj: ctx.params.get('obj') ?? '',
      field: ctx.params.get('field') ?? '',
      view: ctx.params.get('view') ?? 'values',
      filter: 'all',
      q: '',
      fieldMeta: new Map(), // `${obj}.${field}` → {meta, values, setName, kind}
    };
    let alive = true;
    let token = 0;
    const body = h('div', { class: 'stack' });
    el.append(h('div', { class: 'stack pk' },
      h('div', { class: 'row' }, segmented(TABS.map((x) => ({ ...x, label: t(x.label) })), state.tab, (v) => { state.tab = v; save(); render(); })),
      body));

    const save = () => ctx.setParams({
      tab: state.tab === 'gvs' ? 'gvs' : '',
      obj: state.tab === 'fields' ? state.obj : '',
      field: state.tab === 'fields' ? state.field : '',
      view: state.tab === 'fields' && state.field && state.view !== 'values' ? state.view : '',
    });
    const render = () => (state.tab === 'gvs' ? renderGvs() : renderFields());

    // --- Object / field selection --------------------------------------------------------------------
    function renderFields() {
      const objHost = h('div', { class: 'pk-pick' }, loading(t('Nesneler…')));
      const fieldHost = h('div', { class: 'pk-pick' });
      const content = h('div', { class: 'stack' });
      body.replaceChildren(
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t('Nesne')), objHost, fieldHost))),
        content);
      objectItems(client).then((items) => {
        objHost.replaceChildren(foldCombo({ items, placeholder: t('Nesne seç…'), value: state.obj, onSelect: (it) => {
          state.obj = it.value;
          state.field = '';
          state.view = 'values';
          save();
          loadObject(fieldHost, content);
        } }));
      }).catch((err) => objHost.replaceChildren(errorBox(err)));
      if (state.obj) loadObject(fieldHost, content);
      else content.replaceChildren(h('div', { class: 'card' }, emptyState('columns', t('Bir nesne seçin'), t('Seçilen nesnenin picklist ve çoklu seçim alanları; değerleri, kullanım sayıları, record type ve bağımlılık matrisleriyle listelenir.'))));
    }

    async function loadObject(fieldHost, content) {
      const my = ++token;
      const obj = state.obj;
      fieldHost.replaceChildren('');
      content.replaceChildren(h('div', { class: 'card' }, loading(t('Alanlar alınıyor…'))));
      let describe;
      try {
        describe = await client.describe(obj);
      } catch (err) {
        if (my === token) content.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, () => loadObject(fieldHost, content))));
        return;
      }
      if (!alive || my !== token) return;
      const fields = picklistFields(describe);
      const pickField = (name) => {
        state.field = name;
        state.view = 'values';
        state.filter = 'all';
        save();
        loadObject(fieldHost, content);
      };
      const items = fields.map((f) => ({ value: f.name, label: f.label, sub: f.name }));
      fieldHost.replaceChildren(
        h('h3', {}, t('Alan')),
        fields.length ? foldCombo({ items, placeholder: t('Picklist alanı seç…'), value: state.field, onSelect: (it) => pickField(it.value) }) : h('span', { class: 'muted' }, t('Picklist alanı yok')),
        state.field ? button(t('Tüm alanlar'), { kind: 'ghost', iconName: 'back', onClick: () => pickField('') }) : '');
      if (!fields.length) {
        content.replaceChildren(h('div', { class: 'card' }, emptyState('columns', t('Picklist alanı yok'), t('{obj} nesnesinde erişebildiğiniz picklist veya çoklu seçim alanı bulunmuyor.', { obj }))));
        return;
      }
      const field = fields.find((f) => f.name === state.field);
      if (state.field && !field) {
        content.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(new Error(t('{field} bulunamadı veya picklist değil.', { field: `${obj}.${state.field}` })))));
        return;
      }
      if (field) renderField(content, describe, fields, field, my);
      else renderFieldList(content, describe, fields, pickField, my);
    }

    // --- Field list ----------------------------------------------------------------------------------------
    function renderFieldList(content, describe, fields, pickField, my) {
      const obj = state.obj;
      const setCell = (f) => {
        const m = state.fieldMeta.get(`${obj}.${f.name}`);
        if (!f.custom) return h('span', { class: 'muted small' }, t('standart'));
        if (!m) return h('span', { class: 'spinner sm' });
        if (m.error) return h('span', { class: 'muted small', title: m.error }, '?');
        return m.setName ? pill(m.setName, 'info') : h('span', { class: 'muted small' }, t('yerel'));
      };
      const depCell = (f) => h('div', { class: 'cell-2' },
        f.controllerName ? h('span', { class: 'small' }, `← ${f.controllerName}`) : '',
        f.dependents.length ? h('span', { class: 'small' }, `→ ${f.dependents.join(', ')}`) : '');
      const tableHost = h('div', {});
      const draw = () => tableHost.replaceChildren(dataTable({
        rows: fields,
        onRowClick: (f) => pickField(f.name),
        columns: [
          { key: 'label', label: t('Etiket'), render: (f) => h('strong', {}, f.label) },
          { key: 'name', label: t('API adı'), class: 'mono' },
          { key: 'type', label: t('Tür'), render: (f) => (f.multi ? pill(t('Çoklu seçim'), 'info') : 'Picklist'), value: (f) => (f.multi ? 1 : 0) },
          { key: 'activeCount', label: t('Değer'), num: true },
          { key: 'restricted', label: t('Kısıtlı'), render: (f) => (f.restricted ? pill(t('Kısıtlı')) : ''), value: (f) => (f.restricted ? 1 : 0) },
          { key: 'dep', label: t('Bağımlılık'), render: depCell, value: (f) => f.controllerName ?? (f.dependents.length ? '→' : null) },
          { key: 'set', label: t('Değer kümesi'), render: setCell, value: (f) => state.fieldMeta.get(`${obj}.${f.name}`)?.setName ?? null },
        ],
      }));
      draw();
      content.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t('{obj} picklist alanları', { obj: describe.label })), h('span', { class: 'muted small' }, t('{n} alan · satıra tıklayın', { n: fields.length })))),
        tableHost));
      // Global value set names for custom fields (one Tooling query per field, 3 in parallel).
      const todo = fields.filter((f) => f.custom && !state.fieldMeta.has(`${obj}.${f.name}`));
      if (!todo.length) return;
      customFieldIds(obj).then((ids) => mapLimit(todo, 3, async (f) => {
        if (!alive || my !== token) return;
        try {
          await fieldMetadata(obj, f, ids);
        } catch (err) {
          state.fieldMeta.set(`${obj}.${f.name}`, { error: err.message, values: [] });
        }
      })).catch(() => todo.forEach((f) => state.fieldMeta.set(`${obj}.${f.name}`, { error: t('Tooling erişimi yok'), values: [] })))
        .then(() => { if (alive && my === token) draw(); });
    }

    function customFieldIds(obj) {
      return client.cached(`pk:cfids:${obj}`, async () => {
        const durable = await objectDurableId(client, obj);
        const rows = await client.toolingQuery(customFieldsQuery(durable));
        return new Map(rows.map((r) => [`${r.NamespacePrefix ? `${r.NamespacePrefix}__` : ''}${r.DeveloperName}__c`.toLowerCase(), r.Id]));
      });
    }

    /** Value metadata (colors, inactive values, global value set) for a field; cached. */
    async function fieldMetadata(obj, f, ids) {
      const key = `${obj}.${f.name}`;
      if (state.fieldMeta.has(key) && !state.fieldMeta.get(key).error) return state.fieldMeta.get(key);
      let result = { meta: null, values: [], setName: null, kind: null, id: null };
      if (f.custom) {
        const id = (ids ?? await customFieldIds(obj)).get(f.name.toLowerCase());
        if (id) {
          const [row] = await client.toolingQuery(customFieldMetadataQuery(id));
          const setName = valueSetNameOf(row?.Metadata);
          result = { meta: row?.Metadata, values: metadataValues(row?.Metadata), setName, kind: setName ? 'global' : 'local', id };
          if (setName) {
            const [gvs] = await client.toolingQuery(`SELECT Id, Metadata FROM GlobalValueSet WHERE DeveloperName = '${escapeSoql(setName.replace(/^.*__(?=.)/, ''))}'`).catch(() => []);
            if (gvs) result.values = metadataValues(gvs.Metadata);
            result.gvsId = gvs?.Id ?? null;
          }
        }
      } else {
        for (const name of standardValueSetCandidates(obj, f.name)) {
          const [row] = await client.toolingQuery(standardValueSetQuery(name)).catch(() => []);
          if (row?.Metadata) {
            result = { meta: row.Metadata, values: metadataValues(row.Metadata), setName: name, kind: 'standard' };
            break;
          }
        }
      }
      state.fieldMeta.set(key, result);
      return result;
    }

    // --- Field detail -------------------------------------------------------------------------------------
    function renderField(content, describe, fields, f, my) {
      const obj = state.obj;
      const df = describe.fields.find((x) => x.name === f.name);
      const defined = df.picklistValues ?? [];
      const data = { meta: null, counts: null, nulls: null, total: null, sampled: false, error: null, countError: null, outside: null };
      const stale = () => !alive || my !== token;

      const headHost = h('div', {});
      const statsHost = h('div', { class: 'stats pk-stats' });
      const noteHost = h('div', {});
      const viewHost = h('div', {});
      const views = [{ value: 'values', label: t('Değerler') }, { value: 'rt', label: 'Record type' }];
      if (f.controllerName || f.dependents.length) views.push({ value: 'dep', label: t('Bağımlılık') });
      if (!views.some((v) => v.value === state.view)) state.view = 'values';

      const rows = () => mergeUsage(defined, data.counts, data.meta?.values ?? []);
      const csv = () => {
        const r = rows();
        downloadText(`${obj}.${f.name}-picklist.csv`, toDelimited(csvColumns(), csvRows(r, data.total ?? 0)));
      };
      const setupHref = () => {
        const id = data.meta?.id;
        return client.orgUrl(`/lightning/setup/ObjectManager/${obj}/FieldsAndRelationships/${id ?? f.name}/view`);
      };

      const drawHead = () => {
        const m = data.meta;
        headHost.replaceChildren(h('div', { class: 'card-head' },
          h('div', { class: 'row' },
            h('h3', {}, f.label), h('span', { class: 'mono muted small' }, `${obj}.${f.name}`),
            f.multi ? pill(t('Çoklu seçim'), 'info') : '',
            f.restricted ? pill(t('Kısıtlı')) : pill(t('Kısıtsız')),
            f.controllerName ? pill(t('Bağımlı ← {field}', { field: f.controllerName })) : '',
            f.dependents.length ? pill(t('Kontrol eder → {fields}', { fields: f.dependents.join(', ') })) : '',
            m?.kind === 'global' ? pill(`Global: ${m.setName}`, 'info') : '',
            m?.kind === 'standard' ? h('span', { class: 'muted small', title: 'Tooling StandardValueSet' }, t('Standart değer kümesi: {name}', { name: m.setName })) : ''),
          h('div', { class: 'row nowrap' },
            h('a', { class: 'btn2 secondary', href: setupHref(), target: '_blank', rel: 'noopener', title: t('Object Manager\'da aç') }, icon('external', 16), h('span', {}, 'Setup')),
            button('CSV', { iconName: 'download', onClick: csv, title: t('Değerler ve kayıt sayıları') }))));
      };

      const drawStats = () => {
        const s = usageSummary(rows());
        const counted = data.counts !== null;
        const v = (x) => (counted ? n(x) : '…');
        statsHost.replaceChildren(
          stat(n(s.active), t('Aktif değer')),
          stat(n(s.inactive), t('Pasif değer'), { tone: s.inactive ? 'warn' : '' }),
          stat(v(s.unused), t('Kullanılmayan (0 kayıt)'), { tone: counted && s.unused ? 'warn' : '', active: state.filter === 'unused', onClick: () => setFilter('unused') }),
          stat(v(s.missing), data.sampled ? t('Tanımda yok (örneklem)') : t('Tanımda yok'), { tone: counted && s.missing ? 'danger' : '', active: state.filter === 'problem', onClick: () => setFilter('problem') }),
          stat(data.nulls === null ? '…' : n(data.nulls), t('Boş kayıt')),
          stat(data.total === null ? '…' : n(data.total), t('Toplam kayıt')));
        const notes = [];
        if (data.countError) notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, h('strong', {}, t('Kayıt sayıları alınamadı. ')), data.countError)));
        if (counted && (s.missing || s.inactiveUsed)) {
          notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
            h('strong', {}, t('Veride tanım dışı değerler var. ')),
            [s.missing ? t('{n} değer picklist tanımında yok (silinmiş değer ya da API/veri yüklemesiyle kısıtsız alana yazılmış)', { n: s.missing }) : '',
              s.inactiveUsed ? t('{n} pasif değer hâlâ kayıtlarda kullanılıyor', { n: s.inactiveUsed }) : ''].filter(Boolean).join('; '), '.')));
        }
        if (data.sampled) notes.push(h('p', { class: 'muted small' }, t('Çoklu seçim: değer başına INCLUDES ile COUNT(); tanımda olmayan değerler ilk {n} dolu kayıttan örneklenir.', { n: n(MULTI_SAMPLE) })));
        if (data.outside) notes.push(h('p', { class: 'muted small' }, t('Bu alan gruplanamıyor: değer başına COUNT(); tanım dışı değerli {n} kayıt var (değerleri ayrıca listelenemez).', { n: n(data.outside) })));
        noteHost.replaceChildren(...(notes.length ? [h('div', { class: 'card-pad stack pk-notes' }, notes)] : ['']));
      };

      const setFilter = (v) => {
        state.filter = state.filter === v ? 'all' : v;
        if (state.view !== 'values') { state.view = 'values'; save(); }
        drawStats();
        drawView();
      };

      const drawView = () => {
        if (stale()) return;
        viewHost.replaceChildren(
          h('div', { class: 'card-head pk-viewbar' }, segmented(views, state.view, (v) => { state.view = v; save(); drawView(); })),
          state.view === 'rt' ? rtView() : state.view === 'dep' ? depView() : valuesView());
      };

      // Values + usage chart.
      const valuesView = () => {
        const all = rows();
        const total = data.total ?? 0;
        const list = all.filter((r) => (state.filter === 'unused' ? r.defined && r.status === 'active' && r.count === 0
          : state.filter === 'problem' ? r.status !== 'active' : true));
        const countCell = (r) => {
          if (r.count === null) return data.countError ? '' : h('span', { class: 'spinner sm' });
          return r.count ? h('strong', {}, n(r.count)) : pill('0', r.defined ? 'warn' : '');
        };
        const table = dataTable({
          rows: list,
          rowClass: (r) => (r.status === 'missing' ? 'pk-missing' : r.status === 'inactive' ? 'pk-inactive' : ''),
          columns: [
            { key: 'label', label: t('Etiket'), render: (r) => h('span', { class: 'row nowrap pk-label' }, swatch(r.color), h('span', {}, r.label)) },
            { key: 'value', label: t('API değeri'), class: 'mono' },
            { key: 'status', label: t('Durum'), render: (r) => pill(statusLabel(r.status), STATUS_TONE[r.status]), value: (r) => statusLabel(r.status) },
            { key: 'isDefault', label: t('Varsayılan'), render: (r) => (r.isDefault ? pill(t('Varsayılan'), 'info') : ''), value: (r) => (r.isDefault ? 1 : 0) },
            { key: 'count', label: t('Kayıt'), num: true, render: countCell },
            { key: 'pct', label: '%', num: true, render: (r) => (r.count ? pct(r.count, total) : ''), value: (r) => r.count },
          ],
        });
        const used = all.filter((r) => r.count > 0).sort((a, b) => b.count - a.count);
        const max = used[0]?.count ?? 0;
        const chart = h('div', { class: 'pk-chart card-pad' },
          h('div', { class: 'row-between' }, h('strong', { class: 'small' }, t('Dağılım')), h('span', { class: 'muted small' }, data.counts ? t('{n} değer kullanılıyor', { n: used.length }) : '')),
          data.counts === null ? (data.countError ? h('p', { class: 'muted small' }, t('Sayım yok.')) : loading(t('Sayılıyor…')))
            : used.length ? h('div', { class: 'pk-bars' }, used.slice(0, 40).map((r) => h('div', { class: `pk-bar ${r.status}`, title: t('{label} ({value}): {n} kayıt · {pct}', { label: r.label, value: r.value, n: n(r.count), pct: pct(r.count, total) }) },
              h('span', { class: 'pk-bar-label' }, r.label),
              h('span', { class: 'pk-bar-track' }, h('i', { style: `width:${(r.count / max) * 100}%${r.color && /^#[0-9a-f]{3,8}$/i.test(r.color) ? `;background:${r.color}` : ''}` })),
              h('span', { class: 'pk-bar-count' }, n(r.count)))))
              : h('p', { class: 'muted small' }, t('Bu alanda değer dolu kayıt yok.')),
          used.length > 40 ? h('p', { class: 'muted small' }, t('İlk 40 değer gösteriliyor ({n}).', { n: used.length })) : '');
        const filterNote = state.filter !== 'all'
          ? h('div', { class: 'card-pad pk-filter row' }, icon('filter', 14), h('span', { class: 'small' }, state.filter === 'unused' ? t('Yalnızca kullanılmayan aktif değerler') : t('Yalnızca pasif ve tanımda olmayan değerler')),
            button(t('Filtreyi kaldır'), { kind: 'ghost', onClick: () => setFilter(state.filter) }))
          : '';
        if (!all.length) return emptyState('columns', t('Tanımlı değer yok'), t('Bu alanın describe sonucunda (erişebildiğiniz) hiçbir değer yok.'));
        return h('div', { class: 'pk-values' }, h('div', { class: 'pk-table' }, filterNote, table), chart);
      };

      // Record type matrix.
      let rtData = null;
      const rtView = () => {
        const host = h('div', {}, loading(t('Record type değerleri alınıyor (UI API)…')));
        if (!rtData) {
          rtData = loadRecordTypes(obj, f.name, describe);
          rtData.catch(() => { rtData = null; });
        }
        rtData.then((res) => { if (!stale()) host.replaceChildren(rtTable(res)); })
          .catch((err) => { if (!stale()) host.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err))); });
        return host;
      };
      const rtTable = ({ perRt, rtCounts }) => {
        const values = defined.filter((v) => v.active !== false).map((v) => ({ value: v.value, label: v.label ?? v.value }));
        const matrix = recordTypeMatrix(values, perRt);
        const cell = (row, i) => {
          if (row.cells[i] === null) return h('span', { class: 'muted', title: perRt[i].error }, '?');
          return row.cells[i]
            ? h('span', { class: 'pk-yes' }, '✓', row.defaults[i] ? h('small', { class: 'pk-def', title: t('Bu record type\'ta varsayılan') }, t('V')) : '')
            : h('span', { class: 'pk-no' }, '—');
        };
        const onlyMaster = perRt.length === 1 && perRt[0].master;
        const nowhere = matrix.filter((r) => !r.anywhere).length;
        return h('div', {},
          h('div', { class: 'card-pad stack pk-notes' },
            onlyMaster ? h('p', { class: 'muted small' }, t('Bu nesnede aktif record type yok; yalnızca Master değerleri gösteriliyor.')) : '',
            nowhere && !onlyMaster ? h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, t('{n} aktif değer hiçbir record type\'ta seçilebilir değil.', { n: nowhere }))) : '',
            h('p', { class: 'muted small' }, t('✓ seçilebilir · — seçilemez · V record type varsayılanı. Kaynak: UI API picklist-values (yalnızca aktif değerler).'))),
          dataTable({
            rows: matrix,
            rowClass: (r) => (r.anywhere ? '' : 'pk-inactive'),
            columns: [
              { key: 'label', label: t('Değer'), render: (r) => h('div', { class: 'cell-2' }, h('span', {}, r.label), h('small', { class: 'mono muted' }, r.value)) },
              ...perRt.map((rt, i) => ({
                key: `rt${i}`,
                label: rtCounts ? `${rt.name} (${n(rtCounts.get(rt.master ? null : rt.id.slice(0, 15)) ?? 0)})` : rt.name,
                class: 'pk-c',
                render: (r) => cell(r, i),
                value: (r) => (r.cells[i] ? 1 : 0),
              })),
            ],
          }));
      };

      // Dependency matrix.
      let depSel = f.controllerName ? `ctl:${f.controllerName}` : `dep:${f.dependents[0]}`;
      const depView = () => {
        const opts = [
          ...(f.controllerName ? [{ value: `ctl:${f.controllerName}`, label: t('Kontrol eden: {field}', { field: f.controllerName }) }] : []),
          ...f.dependents.map((d) => ({ value: `dep:${d}`, label: t('Bağımlı: {field}', { field: d }) })),
        ];
        const [kind, other] = depSel.split(':');
        const ctlField = kind === 'ctl' ? describe.fields.find((x) => x.name === other) : df;
        const depField = kind === 'ctl' ? df : describe.fields.find((x) => x.name === other);
        const matrixHost = h('div', {});
        let q = '';
        let hideEmpty = true;
        let mode = null;
        const m = dependencyMatrix(ctlField, depField);
        const canGrid = m.controllers.length <= GRID_MAX_COLS;
        mode = canGrid ? 'grid' : 'list';
        const draw = () => {
          const fq = fold(q);
          const match = (x) => !fq || fold(`${x.label} ${x.value}`).includes(fq);
          if (mode === 'grid') {
            const rowsF = m.rows.filter((r) => (!hideEmpty || r.allowed.size) && (match(r) || [...r.allowed].some((i) => match(m.controllers[i]))));
            matrixHost.replaceChildren(h('div', { class: 'table-wrap pk-grid-wrap' }, h('table', { class: 'grid pk-grid' },
              h('thead', {}, h('tr', {}, h('th', { class: 'pk-sticky' }, `${depField.label} ↓ / ${ctlField.label} →`),
                m.controllers.map((c) => h('th', { class: 'pk-c', title: c.value }, c.label)))),
              h('tbody', {}, rowsF.map((r) => h('tr', { class: r.allowed.size ? '' : 'pk-inactive' },
                h('td', { class: 'pk-sticky' }, h('div', { class: 'cell-2' }, h('span', {}, r.label), h('small', { class: 'mono muted' }, r.value))),
                m.controllers.map((c, i) => h('td', { class: 'pk-c' }, r.allowed.has(i) ? h('span', { class: 'pk-yes' }, '✓') : h('span', { class: 'pk-no' }, '—')))))))));
            return;
          }
          const groups = m.byController.filter((c) => (!hideEmpty || c.values.length) && (match(c) || c.values.some(match)));
          matrixHost.replaceChildren(groups.length ? h('div', { class: 'pk-deplist' }, groups.slice(0, 400).map((c) => h('div', { class: 'pk-dep' },
            h('div', { class: 'pk-dep-head' }, h('strong', {}, c.label), h('span', { class: 'mono muted small' }, c.value), h('span', { class: 'muted small' }, t('{n} değer', { n: c.values.length }))),
            h('div', { class: 'pk-chips' }, c.values.length ? c.values.map((v) => h('span', { class: `pk-chip${fq && match(v) ? ' hit' : ''}`, title: v.value }, v.label)) : h('span', { class: 'muted small' }, t('İzin verilen değer yok')))))) : h('p', { class: 'card-pad muted' }, t('Eşleşen yok.')));
        };
        const noRules = m.rows.every((r) => !r.allowed.size);
        const tools = h('div', { class: 'card-pad row pk-deptools' },
          opts.length > 1 ? segmented(opts, depSel, (v) => { depSel = v; drawView(); }) : h('strong', { class: 'small' }, opts[0].label),
          searchInput(t('Değer ara…'), (v) => { q = v; draw(); }),
          canGrid ? segmented([{ value: 'grid', label: t('Matris') }, { value: 'list', label: t('Liste') }], mode, (v) => { mode = v; draw(); }) : '',
          toggle(t('Boş satırları gizle'), hideEmpty, (v) => { hideEmpty = v; draw(); }),
          h('span', { class: 'muted small' }, t('{c} kontrol × {d} bağımlı değer', { c: m.controllers.length, d: m.rows.length })));
        draw();
        return h('div', {}, tools,
          noRules ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, t('Describe validFor bilgisi boş: bu alan için bağımlılık kuralı tanımlanmamış görünüyor.')))) : '',
          matrixHost);
      };

      content.replaceChildren(h('div', { class: 'card' }, headHost, h('div', { class: 'card-pad' }, statsHost), noteHost), h('div', { class: 'card' }, viewHost));
      drawHead();
      drawStats();
      drawView();

      // Metadata (colors, inactive values, value set) — best effort.
      fieldMetadata(obj, f).then((m) => { if (!stale()) { data.meta = m; drawHead(); drawStats(); if (state.view === 'values') drawView(); } })
        .catch(() => {});
      // Usage counts.
      countUsage(obj, f, defined, data, () => { if (!stale()) { drawStats(); if (state.view === 'values') drawView(); } }, stale)
        .catch((err) => { data.countError = err.message; })
        .finally(() => { if (!stale()) { drawStats(); if (state.view === 'values') drawView(); } });
    }

    const countOf = async (soql) => (await client.rest(`/query/?q=${encodeURIComponent(soql)}`)).totalSize;

    async function countUsage(obj, f, defined, data, redraw, stale) {
      if (!f.filterable && !f.groupable) throw new Error(t('Bu alan filtrelenemiyor; sayım yapılamaz.'));
      if (!f.multi && f.groupable) {
        const res = countsFromAggregate(await client.query(groupByQuery(obj, f.name)));
        data.counts = res.counts;
        data.nulls = res.nulls;
        data.total = [...res.counts.values()].reduce((s, x) => s + x, res.nulls);
        return;
      }
      const [total, nulls] = await Promise.all([countOf(totalCountQuery(obj)), countOf(nullCountQuery(obj, f.name)).catch(() => null)]);
      data.total = total;
      data.nulls = nulls;
      redraw();
      const counts = new Map();
      await mapLimit(defined, 3, async (v) => {
        if (stale()) return;
        counts.set(v.value, await countOf(valueCountQuery(obj, f.name, v.value, f.multi)));
      });
      if (stale()) return;
      if (f.multi) {
        const sample = await client.query(multiSampleQuery(obj, f.name, MULTI_SAMPLE));
        const known = new Set(defined.map((v) => String(v.value).toLowerCase()));
        for (const [v, c] of multiSampleCounts(sample, f.name)) if (!known.has(v.toLowerCase())) counts.set(v, c);
        data.sampled = true;
      } else {
        data.outside = await countOf(outsideCountQuery(obj, f.name, defined.map((v) => v.value))).catch(() => null);
      }
      data.counts = counts;
    }

    async function loadRecordTypes(obj, field, describe) {
      const rts = recordTypesOf(describe);
      const hasRt = describe.fields.some((x) => x.name === 'RecordTypeId');
      const [perRt, rtRows] = await Promise.all([
        mapLimit(rts, 4, async (rt) => {
          try {
            const res = await client.rest(`/ui-api/object-info/${obj}/picklist-values/${rt.id}/${field}`);
            return { ...rt, ...uiApiValues(res) };
          } catch (err) {
            return { ...rt, values: null, defaultValue: null, error: err.message };
          }
        }),
        hasRt ? client.query(recordTypeCountQuery(obj)).catch(() => null) : null,
      ]);
      if (perRt.every((r) => r.values === null)) throw new Error(t('UI API bu nesneyi desteklemiyor olabilir: {error}', { error: perRt[0]?.error ?? '' }));
      const rtCounts = rtRows ? new Map(rtRows.map((r) => [r.r ? String(r.r).slice(0, 15) : null, Number(r.c)])) : null;
      return { perRt, rtCounts };
    }

    // --- Global value sets ------------------------------------------------------------------------------
    async function renderGvs() {
      const my = ++token;
      body.replaceChildren(h('div', { class: 'card' }, loading(t('Global değer kümeleri alınıyor…'))));
      try {
        const [sets, deps] = await Promise.all([
          client.toolingQuery(GLOBAL_VALUE_SETS_QUERY),
          client.toolingQuery(GVS_USAGE_QUERY).catch(() => null),
        ]);
        if (!alive || my !== token) return;
        const usage = deps ? gvsUsage(deps) : null;
        const rows = sets.map((s) => ({ ...s, users: usage?.get(String(s.Id).slice(0, 15)) ?? [] }));
        if (!rows.length) {
          body.replaceChildren(h('div', { class: 'card' }, emptyState('columns', t('Global değer kümesi yok'), t('Bu org\'da tanımlı GlobalValueSet bulunmuyor.'))));
          return;
        }
        body.replaceChildren(h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t('Global değer kümeleri')), h('span', { class: 'muted small' }, t('{n} küme · satıra tıklayın', { n: rows.length })))),
          deps ? '' : h('p', { class: 'card-pad muted small' }, t('Kullanan alanlar alınamadı (MetadataComponentDependency).')),
          dataTable({
            rows,
            onRowClick: openGvs,
            columns: [
              { key: 'MasterLabel', label: t('Etiket'), render: (r) => h('strong', {}, r.MasterLabel) },
              { key: 'DeveloperName', label: t('API adı'), class: 'mono', render: (r) => (r.NamespacePrefix ? `${r.NamespacePrefix}__${r.DeveloperName}` : r.DeveloperName) },
              { key: 'Description', label: t('Açıklama') },
              { key: 'users', label: t('Kullanan alanlar'), render: (r) => (usage ? (r.users.length ? h('span', { class: 'small' }, r.users.map((u) => u.name).join(', ')) : pill(t('Kullanılmıyor'), 'warn')) : ''), value: (r) => r.users.length },
              { key: 'LastModifiedDate', label: t('Son değişiklik'), render: (r) => formatDate(r.LastModifiedDate) },
            ],
          })));
      } catch (err) {
        if (alive && my === token) body.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, renderGvs)));
      }
    }

    function openGvs(set) {
      const host = h('div', {}, loading());
      drawer(set.MasterLabel, `GlobalValueSet · ${set.DeveloperName}`, host, { wide: true });
      client.toolingRecord('GlobalValueSet', set.Id).then((rec) => {
        const values = metadataValues(rec.Metadata);
        host.replaceChildren(
          set.users.length ? h('p', { class: 'small' }, h('strong', {}, t('Kullanan alanlar: ')), set.users.map((u) => u.name).join(', ')) : '',
          dataTable({
            rows: values,
            columns: [
              { key: 'label', label: t('Etiket'), render: (r) => h('span', { class: 'row nowrap pk-label' }, swatch(r.color), h('span', {}, r.label)) },
              { key: 'value', label: t('API değeri'), class: 'mono' },
              { key: 'active', label: t('Durum'), render: (r) => pill(r.active ? t('Aktif') : t('Pasif'), r.active ? 'ok' : 'warn'), value: (r) => (r.active ? 1 : 0) },
              { key: 'isDefault', label: t('Varsayılan'), render: (r) => (r.isDefault ? pill(t('Varsayılan'), 'info') : '') },
            ],
          }));
      }).catch((err) => host.replaceChildren(errorBox(err)));
    }

    render();
    return () => { alive = false; };
  },
};
