import { h, formatDate } from '../ui/dom.js';
import { searchInput, segmented, errorBox, emptyState, loading, pill } from '../ui/components.js';
import { dataTable } from '../ui/table.js';

const PROCESS_TYPES = {
  Flow: 'Ekran Flow',
  AutoLaunchedFlow: 'Otomatik / Kayıt Tetiklemeli',
  Workflow: 'Process Builder',
  InvocableProcess: 'Process Builder',
  CustomEvent: 'Process Builder (Olay)',
  Orchestrator: 'Orkestrasyon',
  RoutingFlow: 'Yönlendirme',
  FieldServiceMobile: 'Field Service',
  TransactionSecurityFlow: 'İşlem Güvenliği',
};

export default {
  id: 'flows',
  title: 'Flow\'lar',
  icon: 'flow',
  description: 'Flow\'ları arayın, versiyonları arasındaki farkları diyagram üzerinde görün.',
  async mount(el, ctx) {
    const state = { term: ctx.params.get('q') ?? '', status: 'all', flows: [] };
    const tableHost = h('div', {}, loading('Flow\'lar getiriliyor…'));
    el.append(h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'row' },
          searchInput('API adıyla ara…', (v) => { state.term = v; ctx.setParams({ q: v }); load(); }, { delay: 300, value: state.term }),
          segmented([
            { value: 'all', label: 'Tümü' },
            { value: 'active', label: 'Aktif' },
            { value: 'inactive', label: 'Pasif' },
          ], 'all', (v) => { state.status = v; render(); })),
        h('span', { class: 'muted' }, 'Bir satıra tıklayınca versiyon karşılaştırması açılır')),
      tableHost));

    let seq = 0;
    async function load() {
      const mine = ++seq;
      tableHost.replaceChildren(loading('Flow\'lar getiriliyor…'));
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
        tableHost.replaceChildren(emptyState('flow', 'Flow bulunamadı', state.term ? 'Farklı bir arama deneyin.' : 'Bu org\'da flow yok.'));
        return;
      }
      tableHost.replaceChildren(dataTable({
        rows,
        onRowClick: (f) => ctx.navigate('flowDiff', { id: f.Id }),
        columns: [
          { key: 'label', label: 'Flow', value: (f) => f.MasterLabel || f.LatestVersion?.MasterLabel || f.DeveloperName,
            render: (f) => h('div', { class: 'cell-2' }, h('strong', {}, f.MasterLabel || f.LatestVersion?.MasterLabel || f.DeveloperName),
              h('small', { class: 'mono muted' }, [f.NamespacePrefix, f.DeveloperName].filter(Boolean).join('__'))) },
          { key: 'type', label: 'Tip', value: (f) => f.LatestVersion?.ProcessType, render: (f) => pill(PROCESS_TYPES[f.LatestVersion?.ProcessType] ?? f.LatestVersion?.ProcessType ?? '—') },
          { key: 'latest', label: 'Son versiyon', num: true, value: (f) => f.LatestVersion?.VersionNumber, render: (f) => `v${f.LatestVersion?.VersionNumber ?? '?'}` },
          { key: 'active', label: 'Durum', value: (f) => f.ActiveVersion?.VersionNumber ?? -1,
            render: (f) => (f.ActiveVersion ? pill(`Aktif · v${f.ActiveVersion.VersionNumber}`, 'ok') : pill('Pasif')) },
          { key: 'modified', label: 'Son değişiklik', value: (f) => f.LastModifiedDate, render: (f) => formatDate(f.LastModifiedDate) },
        ],
      }));
    }

    load();
  },
};
