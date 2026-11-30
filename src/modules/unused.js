import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, toggle, stat, pill, errorBox, emptyState, loading, downloadText, toast } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { mapLimit } from '../lib/sfApi.js';
import { toDelimited } from '../lib/records.js';
import { fold } from '../content/panelData.js';
import {
  dependencyQueries, isTruncated, MCD_ROW_CAP, setupPath, customFieldsQuery, joinCustomFields, withReferences,
  filledCountQuery, FLOW_DEFINITIONS_QUERY, inactiveFlows, PERMSETS_QUERY, PERMSET_GROUPS_QUERY,
  assignmentCountQueries, countMap, unassignedPermissionSets, ownPermissionSets, typeLabel,
} from '../lib/dependencies.js';
import { foldCombo, objectItems, objectDurableId } from './whereUsed.js';
import { t, tk, fmtNumber } from '../i18n/index.js';

const TABS = [
  { value: 'fields', label: tk('Alanlar') },
  { value: 'flows', label: tk('Pasif flow\'lar') },
  { value: 'permsets', label: tk('Atanmamış permission set\'ler') },
];

const PROCESS_TYPES = {
  Flow: tk('Ekran Flow'),
  AutoLaunchedFlow: tk('Otomatik / Kayıt Tetiklemeli'),
  Workflow: 'Process Builder',
  InvocableProcess: 'Process Builder',
  CustomEvent: tk('Process Builder (Olay)'),
  Orchestrator: tk('Orkestrasyon'),
  RoutingFlow: tk('Yönlendirme'),
  FieldServiceMobile: 'Field Service',
  TransactionSecurityFlow: tk('İşlem Güvenliği'),
};
const FLOW_STATUS = { Active: tk('Aktif'), Obsolete: tk('Eski'), Draft: tk('Taslak'), InvalidDraft: tk('Geçersiz taslak') };
const PS_KIND = { permset: tk('Permission set'), group: tk('Permission set grubu'), session: tk('Oturum tabanlı') };
const label = (map, key) => (map[key] ? t(map[key]) : key);
// CSV rows are keyed by the Turkish column names; headers are translated on export.
const csvText = (cols, rows) => toDelimited(cols.map((c) => t(c)), rows.map((r) => Object.fromEntries(cols.map((c) => [t(c), r[c]]))));

const dateCell = (iso, by) => (iso ? h('div', { class: 'cell-2' }, h('span', {}, formatDate(iso)), by ? h('small', { class: 'muted' }, by) : '') : '');
const dateOnly = (iso) => (iso ? iso.slice(0, 10) : '');
const extLink = (ctx, path, label, title) => (path ? h('a', { class: 'btn2 ghost un-link', href: ctx.client.orgUrl(path), target: '_blank', rel: 'noopener', title }, icon('external', 14), h('span', {}, label)) : '');
const hashLink = (href, iconName, label, title) => h('a', { class: 'btn2 ghost un-link', href, title }, icon(iconName, 14), h('span', {}, label));

export default {
  id: 'unused',
  title: tk('Kullanılmayan Metadata'),
  icon: 'filter',
  description: tk('Hiçbir yerde referans verilmeyen alanlar, pasif flow\'lar, atanmamış permission set\'ler.'),
  async mount(el, ctx) {
    const state = {
      tab: TABS.some((tab) => tab.value === ctx.params.get('tab')) ? ctx.params.get('tab') : 'fields',
      obj: ctx.params.get('obj') ?? '',
      q: '',
      showAll: false,
      cache: {},
    };
    let alive = true;
    const body = h('div', { class: 'stack' });
    el.append(h('div', { class: 'stack un' },
      h('div', { class: 'row' }, segmented(TABS.map((tab) => ({ ...tab, label: t(tab.label) })), state.tab, (v) => { state.tab = v; state.q = ''; saveParams(); render(); })),
      body));

    function saveParams() {
      ctx.setParams({ tab: state.tab === 'fields' ? '' : state.tab, obj: state.tab === 'fields' ? state.obj : '' });
    }

    function render() {
      if (state.tab === 'fields') renderFields();
      else if (state.tab === 'flows') renderFlows();
      else renderPermsets();
    }

    // --- Custom fields ---------------------------------------------------------
    function renderFields() {
      const objHost = h('div', { class: 'un-obj' }, loading(t('Nesneler…')));
      const content = h('div', {});
      body.replaceChildren(
        h('div', { class: 'callout warn' }, icon('alert', 18), h('div', {},
          h('strong', {}, t('Referans olmaması silmenin güvenli olduğu anlamına gelmez. ')),
          t('Bağımlılık API\'si (beta) raporları, list view\'ları, e-posta şablonu içeriklerini, dinamik Apex/SOQL\'i, dış entegrasyonları ve veri yüklemelerini kapsamaz. Silmeden önce "dolu kayıt sayısı"na ve bu kaynaklara bakın.'))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t('Nesne')), objHost)),
          content));
      objectItems(ctx.client).then((items) => {
        objHost.replaceChildren(foldCombo({ items, placeholder: t('Nesne seç…'), value: state.obj, onSelect: (it) => {
          state.obj = it.value;
          state.q = '';
          saveParams();
          loadFields(content);
        } }));
      }).catch((err) => objHost.replaceChildren(errorBox(err)));
      if (state.obj) loadFields(content);
      else content.replaceChildren(emptyState('filter', t('Bir nesne seçin'), t('Seçilen nesnenin özel alanları, bağımlılık API\'sinde hiçbir referansı olmayanlar öne çıkacak şekilde listelenir.')));
    }

    async function loadFields(content) {
      const obj = state.obj;
      const key = `fields:${obj}`;
      content.replaceChildren(loading(t('Alanlar ve bağımlılıklar alınıyor…')));
      try {
        if (!state.cache[key]) {
          const [describe, durable] = await Promise.all([ctx.client.describe(obj), objectDurableId(ctx.client, obj)]);
          const tooling = await ctx.client.toolingQuery(customFieldsQuery(durable));
          const all = joinCustomFields(describe.fields, tooling).filter((f) => f.id);
          const own = all.filter((f) => !f.managed);
          const pages = await mapLimit(dependencyQueries('usedBy', own.map((f) => f.id)), 3, (q) => ctx.client.toolingQuery(q));
          state.cache[key] = { obj, fields: withReferences(own, pages.flat()), managedCount: all.length - own.length, truncated: pages.some(isTruncated) };
        }
        if (!alive || state.obj !== obj || state.tab !== 'fields') return;
        renderFieldTable(content, state.cache[key]);
      } catch (err) {
        if (state.obj === obj) content.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, () => loadFields(content))));
      }
    }

    function renderFieldTable(content, data) {
      const tableHost = h('div', {});
      const unusedCount = data.fields.filter((f) => !f.refCount).length;
      const rowsFor = () => {
        const q = fold(state.q);
        return data.fields.filter((f) => (state.showAll || !f.refCount) && (!q || fold(`${f.label} ${f.name} ${f.type}`).includes(q)));
      };
      const countBtn = button(t('Dolu kayıtları say'), { iconName: 'gauge', title: t('Görünen alanların her biri için COUNT() sorgusu (en fazla 3 paralel)'), onClick: () => countAll() });

      const filledCell = (f) => {
        if (!f.filterable) return h('span', { class: 'muted small', title: t('Bu alan türü filtrelenemiyor (ör. uzun metin); COUNT() ile sayılamaz.') }, t('sayılamaz'));
        if (f.filled === 'loading') return h('span', { class: 'spinner' });
        if (f.filled instanceof Error) return h('span', { class: 'muted small', title: f.filled.message }, t('hata'));
        if (typeof f.filled === 'number') return f.filled ? h('strong', {}, fmtNumber(f.filled)) : pill('0', 'warn');
        return button(t('Say'), { kind: 'ghost', onClick: (e) => { e.stopPropagation(); countOne(f).then(renderTable); } });
      };

      const countOne = async (f) => {
        const q = filledCountQuery(data.obj, f);
        if (!q || typeof f.filled === 'number') return;
        f.filled = 'loading';
        renderTable();
        try {
          const res = await ctx.client.rest(`/query/?q=${encodeURIComponent(q)}`);
          f.filled = res.totalSize;
        } catch (err) {
          f.filled = err;
        }
      };

      const countAll = async () => {
        countBtn.disabled = true;
        const todo = rowsFor().filter((f) => f.filterable && typeof f.filled !== 'number');
        await mapLimit(todo, 3, async (f) => { await countOne(f); if (alive) renderTable(); });
        countBtn.disabled = false;
        if (alive && todo.length) toast(t('{n} alan sayıldı', { n: todo.length }));
      };

      function renderTable() {
        const rows = rowsFor();
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 200,
          columns: [
            { key: 'label', label: t('Alan'), render: (f) => h('div', { class: 'cell-2' }, h('strong', {}, f.label), h('small', { class: 'mono muted' }, f.name)) },
            { key: 'type', label: t('Tür'), render: (f) => h('span', { class: 'mono small' }, f.type) },
            { key: 'refCount', label: t('Referans'), num: true, render: (f) => (f.refCount
              ? h('a', { class: 'setup-link', href: `#/whereUsed?type=CustomField&id=${f.id}&obj=${encodeURIComponent(data.obj)}`,
                title: f.refs.slice(0, 10).map((r) => `${typeLabel(r.type)}: ${r.name}`).join('\n') }, String(f.refCount))
              : pill(t('Yok'), 'warn')) },
            { key: 'created', label: t('Oluşturma'), value: (f) => f.created, render: (f) => dateCell(f.created, f.createdBy) },
            { key: 'modified', label: t('Son değişiklik'), value: (f) => f.modified, render: (f) => dateCell(f.modified, f.modifiedBy) },
            { key: 'filled', label: t('Dolu kayıt'), num: true, value: (f) => (typeof f.filled === 'number' ? f.filled : null), render: filledCell },
            { key: 'open', label: '', render: (f) => h('div', { class: 'row nowrap un-actions' },
              hashLink(`#/whereUsed?type=CustomField&id=${f.id}&obj=${encodeURIComponent(data.obj)}`, 'link', t('Bağımlılık'), t('Nerede Kullanılıyor\'da aç')),
              extLink(ctx, setupPath('CustomField', f.id, { object: data.obj }), 'Setup', t('Alanı Setup\'ta aç'))) },
          ],
        }) : emptyState(data.fields.length ? 'check' : 'filter',
          !data.fields.length ? t('Bu nesnede özel alan yok') : state.q ? t('Eşleşen alan yok') : t('Referanssız alan yok'),
          !data.fields.length ? (data.managedCount ? t('{n} paket alanı hariç tutuldu.', { n: data.managedCount }) : '') : state.q ? t('Aramayı değiştirin.') : t('Tüm özel alanlar en az bir metadata tarafından kullanılıyor. "Referanslıları da göster" ile tüm alanları görün.')));
      }

      const exportCsv = () => {
        const cols = [tk('Etiket'), tk('API adı'), tk('Tür'), tk('Referans'), tk('Oluşturma'), tk('Oluşturan'), tk('Son değişiklik'), tk('Değiştiren'), tk('Dolu kayıt'), 'Id'];
        downloadText(`kullanilmayan-alanlar-${data.obj}.csv`, csvText(cols, rowsFor().map((f) => ({
          'Etiket': f.label, 'API adı': f.name, 'Tür': f.type, 'Referans': f.refCount, 'Oluşturma': dateOnly(f.created), 'Oluşturan': f.createdBy ?? '', // i18n-ignore (Turkish CSV keys, translated by csvText)
          'Son değişiklik': dateOnly(f.modified), 'Değiştiren': f.modifiedBy ?? '', 'Dolu kayıt': typeof f.filled === 'number' ? f.filled : '', 'Id': f.id, // i18n-ignore (Turkish CSV keys, translated by csvText)
        }))));
      };

      content.replaceChildren(
        h('div', { class: 'card-pad un-summary' }, h('div', { class: 'stats' },
          stat(data.fields.length, t('Özel alan')),
          stat(unusedCount, t('Referanssız'), { tone: unusedCount ? 'warn' : 'ok' }),
          stat(data.fields.length - unusedCount, t('Referanslı'), { tone: 'info' }),
          data.managedCount ? stat(data.managedCount, t('Paket alanı (hariç)')) : '')),
        data.truncated ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 18), h('div', {},
          t('Bağımlılık sorgularından biri {n} satır sınırına ulaştı; bazı referanslar eksik olabilir, "referanssız" görünen alanları ayrıca doğrulayın.', { n: fmtNumber(MCD_ROW_CAP) })))) : '',
        h('div', { class: 'card-head un-tools' },
          h('div', { class: 'row' },
            searchInput(t('Alan ara…'), (v) => { state.q = v; renderTable(); }, { value: state.q }),
            toggle(t('Referanslıları da göster'), state.showAll, (v) => { state.showAll = v; renderTable(); })),
          h('div', { class: 'row' }, countBtn, button('CSV', { iconName: 'download', onClick: exportCsv }))),
        tableHost);
      renderTable();
    }

    // --- Inactive flows ----------------------------------------------------------
    async function renderFlows() {
      body.replaceChildren(h('div', { class: 'card' }, loading(t('Flow tanımları alınıyor…'))));
      try {
        state.cache.flows ??= inactiveFlows(await ctx.client.toolingQuery(FLOW_DEFINITIONS_QUERY));
        if (!alive || state.tab !== 'flows') return;
      } catch (err) {
        body.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, renderFlows)));
        return;
      }
      const flows = state.cache.flows;
      const tableHost = h('div', {});
      const rowsFor = () => flows.filter((f) => !state.q || fold(`${f.label} ${f.name} ${f.processType ?? ''}`).includes(fold(state.q)));
      const renderTable = () => {
        const rows = rowsFor();
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 200,
          columns: [
            { key: 'label', label: 'Flow', render: (f) => h('div', { class: 'cell-2' }, h('strong', {}, f.label), h('small', { class: 'mono muted' }, f.name)) },
            { key: 'processType', label: t('Tür'), render: (f) => pill(f.processType ? label(PROCESS_TYPES, f.processType) : '—') },
            { key: 'version', label: t('Son versiyon'), num: true, render: (f) => (f.version ? `v${f.version}` : '') },
            { key: 'status', label: t('Son versiyon durumu'), render: (f) => (f.status ? pill(label(FLOW_STATUS, f.status), f.status === 'Draft' ? 'info' : '') : '') },
            { key: 'modified', label: t('Son değişiklik'), value: (f) => f.modified, render: (f) => dateCell(f.modified, f.modifiedBy) },
            { key: 'open', label: '', render: (f) => h('div', { class: 'row nowrap un-actions' },
              hashLink(`#/flowDiff?id=${f.id}`, 'flow', t('Versiyonlar'), t('Toolkit\'te versiyon karşılaştırması')),
              hashLink(`#/whereUsed?type=Flow&id=${f.id}`, 'link', t('Bağımlılık'), t('Nerede Kullanılıyor\'da aç')),
              extLink(ctx, setupPath('Flow', f.id, { versionId: f.latestVersionId }), 'Builder', t('Flow Builder\'da aç'))) },
          ],
        }) : emptyState('check', flows.length ? t('Eşleşen flow yok') : t('Pasif flow yok'), flows.length ? t('Aramayı değiştirin.') : t('Paket dışı tüm flow\'ların aktif bir versiyonu var.')));
      };
      const exportCsv = () => {
        const cols = [tk('Etiket'), tk('API adı'), tk('Tür'), tk('Son versiyon'), tk('Durum'), tk('Son değişiklik'), tk('Değiştiren'), 'Id'];
        downloadText('pasif-flowlar.csv', csvText(cols, rowsFor().map((f) => ({
          'Etiket': f.label, 'API adı': f.name, 'Tür': f.processType ? label(PROCESS_TYPES, f.processType) : '', 'Son versiyon': f.version ?? '', // i18n-ignore (Turkish CSV keys, translated by csvText)
          'Durum': f.status ? label(FLOW_STATUS, f.status) : '', 'Son değişiklik': dateOnly(f.modified), 'Değiştiren': f.modifiedBy ?? '', 'Id': f.id, // i18n-ignore (Turkish CSV keys, translated by csvText)
        }))));
      };
      body.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('Aktif versiyonu olmayan flow\'lar')), pill(String(flows.length), flows.length ? 'warn' : 'ok'),
            searchInput(t('Flow ara…'), (v) => { state.q = v; renderTable(); }, { value: state.q })),
          button('CSV', { iconName: 'download', onClick: exportCsv, disabled: !flows.length })),
        h('p', { class: 'muted small card-pad un-hint' }, t('Yönetilen paket flow\'ları hariç. Pasif bir flow hâlâ başka bir flow\'dan subflow olarak veya Apex\'ten çağrılabilir; "Bağımlılık" ile kontrol edin.')),
        tableHost));
      renderTable();
    }

    // --- Unassigned permission sets ---------------------------------------------
    async function renderPermsets() {
      body.replaceChildren(h('div', { class: 'card' }, loading(t('Permission set\'ler ve atamalar alınıyor…'))));
      try {
        if (!state.cache.permsets) {
          const [permsets, groups] = await Promise.all([ctx.client.query(PERMSETS_QUERY), ctx.client.query(PERMSET_GROUPS_QUERY)]);
          const counts = await mapLimit(assignmentCountQueries(permsets.map((p) => p.Id)), 3,
            async (q) => Promise.all([ctx.client.query(q.all), ctx.client.query(q.active)]));
          const all = countMap(counts.flatMap((c) => c[0]));
          const active = countMap(counts.flatMap((c) => c[1]));
          state.cache.permsets = { rows: unassignedPermissionSets(permsets, groups, all, active), total: ownPermissionSets(permsets, groups).length };
        }
        if (!alive || state.tab !== 'permsets') return;
      } catch (err) {
        body.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, renderPermsets)));
        return;
      }
      const { rows: list } = state.cache.permsets;
      const none = list.filter((r) => !r.assignments).length;
      const tableHost = h('div', {});
      const rowsFor = () => list.filter((r) => !state.q || fold(`${r.label} ${r.name} ${r.description}`).includes(fold(state.q)));
      const renderTable = () => {
        const rows = rowsFor();
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 200,
          columns: [
            { key: 'label', label: t('Ad'), render: (r) => h('div', { class: 'cell-2' }, h('strong', {}, r.label), h('small', { class: 'mono muted' }, r.name)) },
            { key: 'kind', label: t('Tür'), value: (r) => label(PS_KIND, r.kind), render: (r) => pill(label(PS_KIND, r.kind), r.kind === 'group' ? 'info' : '') },
            { key: 'assignments', label: t('Durum'), num: true, render: (r) => (r.assignments
              ? pill(t('Yalnızca pasif kullanıcılar ({n})', { n: r.assignments }), 'warn')
              : pill(t('Atama yok'), 'danger')) },
            { key: 'created', label: t('Oluşturma'), value: (r) => r.created, render: (r) => dateCell(r.created) },
            { key: 'modified', label: t('Son değişiklik'), value: (r) => r.modified, render: (r) => dateCell(r.modified, r.modifiedBy) },
            { key: 'open', label: '', render: (r) => h('div', { class: 'row nowrap un-actions' },
              extLink(ctx, setupPath(r.kind === 'group' ? 'PermissionSetGroup' : 'PermissionSet', r.id), 'Setup', t('Setup\'ta aç'))) },
          ],
        }) : emptyState('check', list.length ? t('Eşleşen kayıt yok') : t('Atanmamış permission set yok'), list.length ? t('Aramayı değiştirin.') : t('Paket dışı tüm permission set\'ler en az bir aktif kullanıcıya atanmış.')));
      };
      const exportCsv = () => {
        const cols = [tk('Etiket'), tk('API adı'), tk('Tür'), tk('Atama (tümü)'), tk('Açıklama'), tk('Oluşturma'), tk('Son değişiklik'), tk('Değiştiren'), 'Id'];
        downloadText('atanmamis-permission-setler.csv', csvText(cols, rowsFor().map((r) => ({
          'Etiket': r.label, 'API adı': r.name, 'Tür': label(PS_KIND, r.kind), 'Atama (tümü)': r.assignments, 'Açıklama': r.description, // i18n-ignore (Turkish CSV keys, translated by csvText)
          'Oluşturma': dateOnly(r.created), 'Son değişiklik': dateOnly(r.modified), 'Değiştiren': r.modifiedBy ?? '', 'Id': r.id, // i18n-ignore (Turkish CSV keys, translated by csvText)
        }))));
      };
      body.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-pad un-summary' }, h('div', { class: 'stats' },
          stat(state.cache.permsets.total, t('Paket dışı permission set / grup')),
          stat(none, t('Hiç ataması yok'), { tone: none ? 'danger' : 'ok' }),
          stat(list.length - none, t('Yalnızca pasif kullanıcılarda'), { tone: list.length - none ? 'warn' : 'ok' }))),
        h('div', { class: 'card-head un-tools' },
          h('div', { class: 'row' }, searchInput(t('Ara…'), (v) => { state.q = v; renderTable(); }, { value: state.q })),
          button('CSV', { iconName: 'download', onClick: exportCsv, disabled: !list.length })),
        h('p', { class: 'muted small card-pad un-hint' }, t('Profil sahipli ve yönetilen paket permission set\'leri hariç. Gruplara verilen atamalar grubun kendi satırında sayılır; bir grubun içindeki permission set ayrıca atanmamış görünebilir.')),
        tableHost));
      renderTable();
    }

    render();
    return () => { alive = false; };
  },
};
