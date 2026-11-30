import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, stat, pill, errorBox, emptyState, loading, downloadText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { escapeSoql, mapLimit } from '../lib/sfApi.js';
import { toDelimited } from '../lib/records.js';
import { fold } from '../content/panelData.js';
import {
  PICKER_TYPES, pickerType, filterItems, dependencyQueries, dependencyRows, groupByType, isTruncated, MCD_ROW_CAP,
  setupPath, isRecordId, typeLabel, ownerQueries, OWNER_LOOKUPS, ownerName, customObjectApiName, fieldApiName,
  entityDefinitionQuery, id15,
} from '../lib/dependencies.js';
import { t, tk, locale, fmtNumber } from '../i18n/index.js';

const DIRECTIONS = [
  { value: 'usedBy', label: tk('Bunu kullananlar') },
  { value: 'uses', label: tk('Bunun kullandıkları') },
];

/** Searchable dropdown with Turkish-safe matching (items: {value, label, sub?, name?, group?}). */
export function foldCombo({ items, placeholder = t('Ara…'), value, onSelect }) {
  const input = h('input', { type: 'text', placeholder, autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false', 'aria-label': placeholder });
  const list = h('div', { class: 'combo-list', role: 'listbox', hidden: true });
  const root = h('div', { class: 'combo' }, icon('search', 16), input, list);
  let shown = [];
  let active = 0;
  const selected = items.find((i) => i.value === value);
  if (selected) input.value = selected.label;

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const choose = (item) => { input.value = item.label; close(); onSelect(item); };
  const open = () => {
    const exact = items.find((i) => i.label === input.value);
    shown = exact ? items.slice(0, 300) : filterItems(items, input.value, 300);
    active = Math.max(0, shown.indexOf(exact));
    const nodes = [];
    let group = null;
    shown.forEach((item, idx) => {
      if (item.group && item.group !== group) {
        group = item.group;
        nodes.push(h('div', { class: 'combo-group' }, group));
      }
      nodes.push(h('div', {
        class: `combo-item${idx === active ? ' active' : ''}`,
        role: 'option',
        onmousedown: (e) => { e.preventDefault(); choose(item); },
      }, h('span', {}, item.label), item.sub ? h('small', { class: 'muted' }, item.sub) : ''));
    });
    list.replaceChildren(...(nodes.length ? nodes : [h('div', { class: 'combo-empty muted' }, t('Sonuç yok'))]));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const move = (d) => {
    active = Math.max(0, Math.min(shown.length - 1, active + d));
    const opts = list.querySelectorAll('.combo-item');
    opts.forEach((o, i) => o.classList.toggle('active', i === active));
    opts[active]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('focus', () => { input.select(); open(); });
  input.addEventListener('input', open);
  input.addEventListener('blur', () => setTimeout(close, 100));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') e.preventDefault(), move(1);
    else if (e.key === 'ArrowUp') e.preventDefault(), move(-1);
    else if (e.key === 'Enter' && shown[active]) e.preventDefault(), choose(shown[active]);
    else if (e.key === 'Escape') close();
  });
  return root;
}

/** Object picker items from describeGlobal (custom first). */
export async function objectItems(client) {
  const sobjects = (await client.describeGlobal()).filter((o) => o.queryable && o.layoutable && !o.deprecatedAndHidden);
  return sobjects.map((o) => ({ value: o.name, label: o.label, sub: o.name, name: o.name, group: o.custom ? 'Custom' : t('Standart') }))
    .sort((a, b) => (a.group === b.group ? a.label.localeCompare(b.label, locale()) : a.group === 'Custom' ? -1 : 1));
}

/** Durable id (01I… for custom objects, name for standard) that CustomField.TableEnumOrId uses. */
export function objectDurableId(client, sobject) {
  return client.cached(`deps:entity:${sobject}`, async () => {
    const [row] = await client.toolingQuery(entityDefinitionQuery(sobject));
    if (!row) throw new Error(t('{sobject} nesnesi bulunamadı.', { sobject }));
    return row.DurableId;
  });
}

export function customObjectsList(client) {
  return client.cached('deps:customObjects', () => client.toolingQuery('SELECT Id, DeveloperName, NamespacePrefix FROM CustomObject'));
}

function pickerList(client, typeId) {
  const pt = pickerType(typeId);
  return client.cached(`deps:list:${typeId}`, async () => {
    const rows = await client.toolingQuery(pt.query);
    let items = rows.map(pt.item);
    if (typeId === 'CustomObject') {
      const global = await client.describeGlobal();
      const byName = new Map(global.map((o) => [o.name, o]));
      items = items.map((it) => {
        const api = customObjectApiName({ DeveloperName: it.label, NamespacePrefix: it.ns }, [...byName.keys()]);
        return { ...it, name: api, label: byName.get(api)?.label ?? it.label, sub: api };
      });
    }
    return items.map((it) => ({ ...it, value: it.id, sub: [it.sub || (it.name !== it.label ? it.name : ''), it.ns ? `(${it.ns})` : ''].filter(Boolean).join(' '), group: it.ns ? t('Paket') : undefined }))
      .sort((a, b) => (a.ns ? 1 : 0) - (b.ns ? 1 : 0) || a.label.localeCompare(b.label, locale()));
  });
}

/** Custom fields of an object: describe labels + Tooling ids. */
async function objectFields(client, sobject) {
  const [describe, durable] = await Promise.all([client.describe(sobject), objectDurableId(client, sobject)]);
  const tooling = await client.cached(`deps:fields:${sobject}`, () => client.toolingQuery(
    `SELECT Id, DeveloperName, NamespacePrefix FROM CustomField WHERE TableEnumOrId = '${escapeSoql(durable)}'`));
  const byName = new Map(tooling.map((r) => [fieldApiName(r.DeveloperName, r.NamespacePrefix).toLowerCase(), r]));
  return {
    durable,
    custom: describe.fields.filter((f) => f.custom).map((f) => {
      const row = byName.get(f.name.toLowerCase());
      return { value: row?.Id ?? f.name, id: row?.Id ?? null, label: f.label, name: f.name, sub: `${f.name} · ${f.type}`, ns: row?.NamespacePrefix ?? null };
    }).filter((f) => f.id).sort((a, b) => a.label.localeCompare(b.label, locale())),
    standardCount: describe.fields.filter((f) => !f.custom).length,
  };
}

/** Component the module is showing: {type, id, name, label, object?, ids: {usedBy[], uses[]}, versionId?} */
async function resolveComponent(client, params) {
  const type = pickerType(params.type) ? params.type : 'CustomField';
  let id = params.id;
  if (type === 'CustomField') {
    let obj = params.obj;
    let api;
    if (id) {
      const [row] = await client.toolingQuery(`SELECT Id, DeveloperName, NamespacePrefix, TableEnumOrId FROM CustomField WHERE Id = '${escapeSoql(id)}'`);
      if (!row) throw new Error(t('Alan bulunamadı.'));
      const global = await client.describeGlobal();
      obj = ownerName(row.TableEnumOrId, await customObjectsList(client), global.map((o) => o.name)) ?? obj;
      api = fieldApiName(row.DeveloperName, row.NamespacePrefix);
      id = row.Id;
    } else if (obj && params.field) {
      const { custom } = await objectFields(client, obj);
      const f = custom.find((c) => fold(c.name) === fold(params.field));
      if (!f) throw new Error(t('{field} özel alanı bulunamadı. Standart alanlar bağımlılık API\'sinde desteklenmez.', { field: `${obj}.${params.field}` }));
      api = f.name;
      id = f.id;
    } else return null;
    let label = api;
    if (obj) label = (await client.describe(obj).then((d) => d.fields.find((f) => f.name.toLowerCase() === api.toLowerCase())?.label).catch(() => null)) ?? api;
    return { type, id, name: obj ? `${obj}.${api}` : api, label, object: obj, ids: { usedBy: [id], uses: [id] } };
  }
  const items = await pickerList(client, type);
  if (type === 'Flow' && id?.startsWith('301')) id = await client.resolveDefinitionId(id);
  const item = id ? items.find((i) => id15(i.id) === id15(id)) : items.find((i) => fold(i.name) === fold(params.name ?? '') || fold(i.label) === fold(params.name ?? ''));
  if (!item) {
    if (id || params.name) throw new Error(t('{type} bulunamadı: {name}', { type: typeLabel(type), name: id ?? params.name }));
    return null;
  }
  const comp = { type, id: item.id, name: item.name, label: item.label, object: item.object, ids: { usedBy: [item.id], uses: [item.id] } };
  if (type === 'Flow') {
    const versions = await client.toolingQuery(`SELECT Id FROM Flow WHERE DefinitionId = '${escapeSoql(item.id)}'`);
    const current = item.activeVersionId ?? item.latestVersionId;
    comp.versionId = current;
    comp.versionCount = versions.length;
    comp.ids = { usedBy: [item.id, ...versions.map((v) => v.Id)], uses: [item.id, current].filter(Boolean) };
  }
  return comp;
}

/** Runs the (chunked) dependency queries; returns {rows, truncated}. */
async function loadDependencies(client, direction, ids) {
  const pages = await mapLimit(dependencyQueries(direction, ids), 3, (q) => client.toolingQuery(q));
  return { rows: dependencyRows(pages.flat(), direction), truncated: pages.some(isTruncated) };
}

/** Adds the owning object to field / layout / validation rule rows (best effort). */
async function addOwners(client, rows) {
  const types = [...new Set(rows.map((r) => r.type))].filter((t) => OWNER_LOOKUPS[t]);
  if (!types.length) return;
  const [customObjects, global] = await Promise.all([customObjectsList(client), client.describeGlobal()]);
  const names = global.map((o) => o.name);
  for (const type of types) {
    const ids = rows.filter((r) => r.type === type && isRecordId(r.id)).map((r) => r.id);
    if (ids.length > 600) continue;
    const found = (await mapLimit(ownerQueries(type, ids), 3, (q) => client.toolingQuery(q).catch(() => []))).flat();
    const byId = new Map(found.map((f) => [id15(f.Id), f]));
    for (const r of rows.filter((x) => x.type === type)) {
      const f = byId.get(id15(r.id));
      if (!f) continue;
      const owner = OWNER_LOOKUPS[type].owner(f);
      r.object = ownerName(owner, customObjects, names);
      r.objectKey = owner;
      if (type === 'CustomField') r.name = `${r.object ?? '?'}.${fieldApiName(f.DeveloperName, f.NamespacePrefix)}`;
    }
  }
}

function setupLink(ctx, row) {
  const path = setupPath(row.type, row.id, { object: row.objectKey ?? row.object, versionId: row.versionId });
  if (!path) return '';
  return h('a', { class: 'btn2 ghost wu-link', href: ctx.client.orgUrl(path), target: '_blank', rel: 'noopener',
    title: t('Salesforce\'ta aç'), onclick: (e) => e.stopPropagation() }, icon('external', 14), h('span', {}, t('Aç')));
}

export default {
  id: 'whereUsed',
  title: tk('Nerede Kullanılıyor'),
  icon: 'link',
  description: tk('Bir alanın veya bileşenin hangi flow, Apex, layout ve kurallarda geçtiğini bulun.'),
  async mount(el, ctx) {
    const p = ctx.params;
    const state = {
      type: pickerType(p.get('type')) ? p.get('type') : 'CustomField',
      obj: p.get('obj') ?? '',
      dir: p.get('dir') === 'uses' ? 'uses' : 'usedBy',
      comp: null,
      results: {},
      filterType: '',
      q: '',
    };
    let seq = 0;

    const typeSelect = h('select', { class: 'select', 'aria-label': t('Bileşen türü'), onchange: (e) => {
      state.type = e.target.value;
      state.comp = null;
      ctx.setParams({ type: state.type, obj: state.type === 'CustomField' ? state.obj : '' });
      renderPicker();
      renderResults();
    } }, PICKER_TYPES.map((pt) => h('option', { value: pt.id, selected: pt.id === state.type }, t(pt.label))));
    const pickerHost = h('div', { class: 'wu-pickers' });
    const noteHost = h('div', {});
    const results = h('div', {});

    el.append(h('div', { class: 'stack wu' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, t('Bileşen seç')),
          h('span', { class: 'muted small' }, 'Tooling API · MetadataComponentDependency (beta)')),
        h('div', { class: 'card-pad stack wu-pick' },
          h('div', { class: 'row wu-pick-row' }, h('label', { class: 'wu-type' }, h('span', { class: 'muted small' }, t('Tür')), typeSelect), pickerHost),
          noteHost)),
      results));

    function renderPicker() {
      noteHost.replaceChildren(state.type === 'CustomField'
        ? h('p', { class: 'muted small wu-note' }, icon('alert', 14),
          t('Yalnızca özel alanlar (__c) desteklenir; standart alanlar (ör. Account.Name) bağımlılık API\'sinde yer almaz.'))
        : '');
      if (state.type === 'CustomField') {
        const objHost = h('div', { class: 'wu-obj' }, loading(t('Nesneler…')));
        const fieldHost = h('div', { class: 'wu-field' });
        pickerHost.replaceChildren(objHost, fieldHost);
        objectItems(ctx.client).then((items) => {
          objHost.replaceChildren(foldCombo({ items, placeholder: t('Nesne seç…'), value: state.obj, onSelect: (it) => {
            state.obj = it.value;
            ctx.setParams({ type: state.type, obj: state.obj });
            renderFieldPicker(fieldHost);
          } }));
          if (state.obj) renderFieldPicker(fieldHost);
        }).catch((err) => objHost.replaceChildren(errorBox(err)));
        return;
      }
      const host = h('div', { class: 'wu-item' }, loading(t('{type} listesi alınıyor…', { type: t(pickerType(state.type).label) })));
      pickerHost.replaceChildren(host);
      const type = state.type;
      pickerList(ctx.client, type).then((items) => {
        if (state.type !== type) return;
        host.replaceChildren(items.length
          ? foldCombo({ items, placeholder: t('{type} ara…', { type: t(pickerType(type).label) }), value: state.comp?.type === type ? state.comp.id : null,
            onSelect: (it) => select({ type, id: it.id, fromPicker: true }) })
          : h('span', { class: 'muted' }, t('Bu org\'da bu türde bileşen yok.')));
      }).catch((err) => host.replaceChildren(errorBox(err)));
    }

    function renderFieldPicker(host) {
      host.replaceChildren(loading(t('Alanlar…')));
      const obj = state.obj;
      objectFields(ctx.client, obj).then(({ custom }) => {
        if (state.obj !== obj) return;
        host.replaceChildren(custom.length
          ? foldCombo({ items: custom, placeholder: t('Özel alan seç…'), value: state.comp?.object === obj ? state.comp.id : null,
            onSelect: (it) => select({ type: 'CustomField', id: it.id, obj, fromPicker: true }) })
          : h('span', { class: 'muted' }, t('Bu nesnede özel alan yok.')));
      }).catch((err) => host.replaceChildren(errorBox(err)));
    }

    async function select(params) {
      const mine = ++seq;
      state.filterType = '';
      results.replaceChildren(h('div', { class: 'card' }, loading(t('Bileşen çözülüyor…'))));
      try {
        const comp = await resolveComponent(ctx.client, params);
        if (mine !== seq) return;
        state.comp = comp;
        state.results = {};
        if (!comp) { renderResults(); return; }
        if (!params.fromPicker || comp.type !== state.type) {
          state.type = comp.type;
          state.obj = comp.object ?? state.obj;
          typeSelect.value = state.type;
          renderPicker();
        }
        ctx.setParams({ type: comp.type, id: comp.id, obj: comp.type === 'CustomField' ? comp.object : '', dir: state.dir === 'uses' ? 'uses' : '' });
        await loadDirection(state.dir, mine);
      } catch (err) {
        if (mine === seq) results.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, () => select(params))));
      }
    }

    async function loadDirection(dir, mine = seq) {
      const comp = state.comp;
      if (!state.results[dir]) {
        results.replaceChildren(h('div', { class: 'card' }, loading(t('Bağımlılıklar sorgulanıyor…'))));
        const res = await loadDependencies(ctx.client, dir, comp.ids[dir]);
        // Flow versions reference each other's definition; don't list the flow itself.
        const own = new Set(comp.ids.usedBy.concat(comp.ids.uses).map(id15));
        res.rows = res.rows.filter((r) => !own.has(id15(r.id)));
        await addOwners(ctx.client, res.rows).catch(() => {});
        if (mine !== seq) return;
        state.results[dir] = res;
      }
      renderResults();
    }

    function visibleRows() {
      const res = state.results[state.dir];
      if (!res) return [];
      const q = fold(state.q);
      return res.rows.filter((r) => (!state.filterType || r.type === state.filterType)
        && (!q || fold(`${r.name} ${r.object ?? ''} ${typeLabel(r.type)} ${r.namespace ?? ''}`).includes(q)));
    }

    function renderResults() {
      const comp = state.comp;
      if (!comp) {
        results.replaceChildren(h('div', { class: 'card' }, emptyState('link', t('Bir bileşen seçin'),
          t('Bir özel alan, Apex sınıfı, flow veya başka bir bileşen seçin; onu kullanan ve onun kullandığı metadata listelenecek.'))));
        return;
      }
      const res = state.results[state.dir];
      if (!res) return;
      const groups = groupByType(res.rows);
      const tableHost = h('div', {});
      const compLink = setupPath(comp.type, comp.id, { object: comp.object, versionId: comp.versionId });

      const renderTable = () => {
        const rows = visibleRows();
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 200,
          onRowClick: (r) => drill(r),
          rowClass: (r) => (drillable(r) ? '' : 'wu-static'),
          columns: [
            { key: 'type', label: t('Tür'), value: (r) => typeLabel(r.type), render: (r) => pill(typeLabel(r.type)) },
            { key: 'name', label: t('Ad'), render: (r) => h('div', { class: 'cell-2' },
              h('strong', {}, r.namespace ? `${r.namespace}__${r.name}` : r.name),
              h('small', { class: 'mono muted' }, [r.object && r.type !== 'CustomField' ? r.object : '', r.namespace ? t('paket: {ns}', { ns: r.namespace }) : ''].filter(Boolean).join(' · '))) },
            { key: 'id', label: 'Id', class: 'mono small muted', value: (r) => (isRecordId(r.id) ? r.id : ''), render: (r) => (isRecordId(r.id) ? r.id : '') },
            { key: 'links', label: '', render: (r) => h('div', { class: 'row nowrap wu-actions' },
              r.type === 'Flow' && isRecordId(r.id) ? h('a', { class: 'btn2 ghost wu-link', href: `#/flowDiff?id=${encodeURIComponent(r.id)}`, title: t('Toolkit\'te flow versiyonları'), onclick: (e) => e.stopPropagation() }, icon('flow', 14), h('span', {}, 'Flow')) : '',
              setupLink(ctx, r)) },
          ],
        }) : emptyState(res.rows.length ? 'search' : 'check', res.rows.length ? t('Eşleşen satır yok') : (state.dir === 'usedBy' ? t('Referans bulunamadı') : t('Bağımlılık bulunamadı')),
          res.rows.length ? t('Aramayı veya tür filtresini değiştirin.') : (state.dir === 'usedBy'
            ? t('Bağımlılık API\'si bu bileşeni kullanan bir metadata bildirmedi. Bu, kullanılmadığı anlamına gelmez (raporlar, list view\'lar, entegrasyonlar ve dinamik referanslar kapsanmaz).')
            : t('Bağımlılık API\'si bu bileşenin kullandığı bir metadata bildirmedi.'))));
      };

      const filterChips = groups.length > 1 ? h('div', { class: 'stats wu-stats' },
        stat(res.rows.length, t('Tümü'), { active: !state.filterType, onClick: () => { state.filterType = ''; renderResults(); } }),
        groups.map((g) => stat(g.count, g.label, { active: state.filterType === g.type, onClick: () => { state.filterType = state.filterType === g.type ? '' : g.type; renderResults(); } }))) : '';

      results.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'card card-pad wu-head' },
          h('div', { class: 'row-between' },
            h('div', { class: 'cell-2' },
              h('div', { class: 'row' }, pill(typeLabel(comp.type), 'info'), h('strong', { class: 'wu-title' }, comp.label)),
              h('small', { class: 'mono muted' }, [comp.name, comp.type === 'Flow' && comp.versionCount ? t('{n} versiyon', { n: comp.versionCount }) : ''].filter(Boolean).join(' · '))),
            h('div', { class: 'row' },
              comp.type === 'Flow' ? button(t('Flow versiyonları'), { iconName: 'flow', onClick: () => ctx.navigate('flowDiff', { id: comp.id }) }) : '',
              compLink ? h('a', { class: 'btn2 secondary', href: ctx.client.orgUrl(compLink), target: '_blank', rel: 'noopener' }, icon('external', 16), h('span', {}, t('Setup\'ta aç'))) : ''))),
        res.truncated ? h('div', { class: 'callout warn' }, icon('alert', 18), h('div', {},
          h('strong', {}, t('Sonuçlar kesilmiş olabilir. ')),
          t('Bağımlılık API\'si sorgu başına en fazla {n} satır döndürür; bu sınıra ulaşıldı, liste eksik olabilir.', { n: fmtNumber(MCD_ROW_CAP) }))) : '',
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'row' },
              segmented(DIRECTIONS.map((d) => ({ ...d, label: t(d.label), count: state.results[d.value]?.rows.length })), state.dir, (v) => {
                state.dir = v;
                state.filterType = '';
                ctx.setParams({ type: comp.type, id: comp.id, obj: comp.type === 'CustomField' ? comp.object : '', dir: v === 'uses' ? 'uses' : '' });
                loadDirection(v).catch((err) => results.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, () => loadDirection(v)))));
              }),
              searchInput(t('Sonuçlarda ara…'), (v) => { state.q = v; renderTable(); }, { value: state.q })),
            button('CSV', { iconName: 'download', onClick: exportCsv, disabled: !res.rows.length, title: t('Görünen satırları CSV indir') })),
          filterChips ? h('div', { class: 'card-pad wu-filter' }, filterChips) : '',
          tableHost),
        h('p', { class: 'muted small wu-foot' },
          t('Kaynak: MetadataComponentDependency (beta). Raporlar, list view\'lar, e-posta şablonu içerikleri, dinamik Apex/SOQL ve dış entegrasyonlar her zaman yer almaz. Bir satıra tıklayınca o bileşenin bağımlılıklarına geçilir.'))));
      renderTable();
    }

    function drillable(r) {
      return isRecordId(r.id) && pickerType(r.type);
    }

    function drill(r) {
      if (!drillable(r)) return;
      state.q = '';
      select({ type: r.type, id: r.id });
    }

    function exportCsv() {
      const cols = [t('Yön'), t('Tür'), t('Ad'), t('Nesne'), 'Namespace', 'Id'];
      const dir = t(DIRECTIONS.find((d) => d.value === state.dir).label);
      const rows = visibleRows().map((r) => Object.fromEntries([dir, typeLabel(r.type), r.name, r.object ?? '', r.namespace ?? '', isRecordId(r.id) ? r.id : ''].map((v, i) => [cols[i], v])));
      downloadText(`bagimlilik-${state.comp.name.replace(/[^\w.-]+/g, '_')}-${state.dir}.csv`, toDelimited(cols, rows));
    }

    renderPicker();
    const initial = { type: state.type, id: p.get('id'), obj: state.obj, field: p.get('field'), name: p.get('name') };
    if (initial.id || (initial.type === 'CustomField' && initial.obj && initial.field) || initial.name) select(initial);
    else renderResults();
  },
};

