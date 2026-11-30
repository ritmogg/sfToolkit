import { h, formatDate } from '../ui/dom.js';
import { searchInput, segmented, errorBox, emptyState, loading, pill } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { t, tk } from '../i18n/index.js';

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

export default {
  id: 'flows',
  title: tk('Flow\'lar'),
  icon: 'flow',
  description: tk('Flow\'ları arayın, versiyonları arasındaki farkları diyagram üzerinde görün.'),
  async mount(el, ctx) {
    const state = { term: ctx.params.get('q') ?? '', status: 'all', flows: [] };
    const tableHost = h('div', {}, loading(t('Flow\'lar getiriliyor…')));
    el.append(h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'row' },
          searchInput(t('API adıyla ara…'), (v) => { state.term = v; ctx.setParams({ q: v }); load(); }, { delay: 300, value: state.term }),
          segmented([
            { value: 'all', label: t('Tümü') },
            { value: 'active', label: t('Aktif') },
            { value: 'inactive', label: t('Pasif') },
          ], 'all', (v) => { state.status = v; render(); })),
        h('span', { class: 'muted' }, t('Bir satıra tıklayınca versiyon karşılaştırması açılır'))),
      tableHost));

    let seq = 0;
    async function load() {
      const mine = ++seq;
      tableHost.replaceChildren(loading(t('Flow\'lar getiriliyor…')));
      try {
        const flows = await ctx.client.searchFlows(state.term);
        if (mine !== seq) return;
        state.flows = flows;
        render();
      } catch (err) {
        if (mine === seq) tableHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, load)));
      }
    }

    function render() {
      const rows = state.flows.filter((f) => state.status === 'all' || (state.status === 'active') === Boolean(f.ActiveVersion));
      if (!rows.length) {
        tableHost.replaceChildren(emptyState('flow', t('Flow bulunamadı'), state.term ? t('Farklı bir arama deneyin.') : t('Bu org\'da flow yok.')));
        return;
      }
      tableHost.replaceChildren(dataTable({
        rows,
        onRowClick: (f) => ctx.navigate('flowDiff', { id: f.Id }),
        columns: [
          { key: 'label', label: 'Flow', value: (f) => f.MasterLabel || f.LatestVersion?.MasterLabel || f.DeveloperName,
            render: (f) => h('div', { class: 'cell-2' }, h('strong', {}, f.MasterLabel || f.LatestVersion?.MasterLabel || f.DeveloperName),
              h('small', { class: 'mono muted' }, [f.NamespacePrefix, f.DeveloperName].filter(Boolean).join('__'))) },
          { key: 'type', label: t('Tip'), value: (f) => f.LatestVersion?.ProcessType, render: (f) => pill(PROCESS_TYPES[f.LatestVersion?.ProcessType] ? t(PROCESS_TYPES[f.LatestVersion.ProcessType]) : f.LatestVersion?.ProcessType ?? '—') },
          { key: 'latest', label: t('Son versiyon'), num: true, value: (f) => f.LatestVersion?.VersionNumber, render: (f) => `v${f.LatestVersion?.VersionNumber ?? '?'}` },
          { key: 'active', label: t('Durum'), value: (f) => f.ActiveVersion?.VersionNumber ?? -1,
            render: (f) => (f.ActiveVersion ? pill(t('Aktif · v{n}', { n: f.ActiveVersion.VersionNumber }), 'ok') : pill(t('Pasif'))) },
          { key: 'modified', label: t('Son değişiklik'), value: (f) => f.LastModifiedDate, render: (f) => formatDate(f.LastModifiedDate) },
        ],
      }));
    }

    load();
  },
};
