import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, segmented, errorBox, loading, button, pill, downloadText, emptyState, combobox, stat } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import { mapLimit } from '../lib/sfApi.js';
import { RANGES, rangeBounds } from '../lib/auditTrail.js';
import {
  interviewQuery, flowVersionQuery, logQuery, logEntryQuery, LOG_COUNT_QUERY, chunk, normalizeRows, filterFlowRows, groupByFlow, flowKey,
  STATUS_LABELS, FLOW_ROW_LIMIT, FLOW_CSV_COLUMNS, flowCsvRows, SETUP_PAUSED_URL, SETUP_AUTOMATION_SETTINGS_URL, flowBuilderUrl,
} from '../lib/flowErrors.js';

const RANGE_OPTIONS = [...RANGES.filter((r) => r.value !== '1d').map((r) => ({ value: r.value, label: r.label })), { value: 'all', label: 'Tümü' }, { value: 'custom', label: 'Özel' }];
const STATUS_TONE = { failed: 'danger', paused: 'warn', other: '' };

export default {
  id: 'flowErrors',
  title: 'Flow Hataları',
  icon: 'alert',
  description: 'Hata veren ve bekleyen (paused) flow çalışmaları; flow bazında özet.',
  mount(el, ctx) {
    const p = ctx.params;
    const state = {
      kind: p.get('kind') || 'all', range: p.get('range') || 'all', from: p.get('from') ?? '', to: p.get('to') ?? '',
      flow: p.get('flow') ?? '', q: p.get('q') ?? '',
      rows: [], log: null, truncated: false,
    };
    let seq = 0;

    const saveParams = () => ctx.setParams({
      kind: state.kind === 'all' ? '' : state.kind, range: state.range === 'all' ? '' : state.range,
      from: state.range === 'custom' ? state.from : '', to: state.range === 'custom' ? state.to : '', flow: state.flow, q: state.q,
    });
    const setupLink = (path, label, iconName = 'external') => h('a', { class: 'btn2 secondary', href: ctx.client.orgUrl(path), target: '_blank', rel: 'noopener' }, icon(iconName, 16), h('span', {}, label));

    const fromInput = h('input', { type: 'date', class: 'input', value: state.from, title: 'Başlangıç', onchange: (e) => { state.from = e.target.value; load(); } });
    const toInput = h('input', { type: 'date', class: 'input', value: state.to, title: 'Bitiş (dahil)', onchange: (e) => { state.to = e.target.value; load(); } });
    const customHost = h('div', { class: 'row nowrap fe-custom' }, fromInput, h('span', { class: 'muted' }, '–'), toInput);
    const syncCustom = () => { customHost.hidden = state.range !== 'custom'; };
    syncCustom();
    const kindHost = h('div', {});
    const flowHost = h('div', { class: 'row nowrap fe-flow' });
    const statsHost = h('div', { class: 'fe-summary' });
    const logHost = h('div', {});
    const groupHost = h('div', {});
    const tableHost = h('div', {}, loading('Flow çalışmaları alınıyor…'));
    const csvBtn = button('CSV', { iconName: 'download', title: 'Görünen satırları CSV olarak indir', onClick: () => exportCsv() });

    el.append(h('div', { class: 'stack fe-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' },
            segmented(RANGE_OPTIONS, state.range, (v) => { state.range = v; syncCustom(); if (v !== 'custom' || state.from || state.to) load(); }),
            customHost),
          h('div', { class: 'row nowrap' },
            setupLink(SETUP_PAUSED_URL, 'Setup: Paused and Failed Flow Interviews'),
            csvBtn, button('', { iconName: 'history', title: 'Yenile', onClick: () => load() }))),
        h('div', { class: 'card-head fe-filters' },
          h('div', { class: 'row' }, kindHost,
            searchInput('Flow, öğe, hata mesajı, kullanıcı…', (v) => { state.q = v; render(); }, { value: state.q }),
            flowHost)),
        statsHost),
      logHost,
      groupHost,
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, 'Çalışmalar')), tableHost)));

    // --- Data ----------------------------------------------------------------------
    async function load() {
      const mine = ++seq;
      saveParams();
      tableHost.replaceChildren(loading('Flow çalışmaları alınıyor…'));
      groupHost.replaceChildren();
      logHost.replaceChildren();
      statsHost.replaceChildren();
      const bounds = rangeBounds(state.range, { from: state.from, to: state.to });
      try {
        const [interviews, log] = await Promise.all([ctx.client.query(interviewQuery(bounds)), loadLogs(bounds)]);
        const versionIds = [...new Set(interviews.map((i) => i.FlowVersionViewId).filter(Boolean))];
        const versions = (await mapLimit(chunk(versionIds), 3, (ids) => ctx.client.toolingQuery(flowVersionQuery(ids)).catch(() => []))).flat();
        if (mine !== seq) return;
        state.rows = normalizeRows(interviews, versions, log.logs, log.entries);
        state.log = log;
        state.truncated = interviews.length >= FLOW_ROW_LIMIT || log.logs.length >= FLOW_ROW_LIMIT;
        render();
      } catch (err) {
        if (mine === seq) tableHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, load)));
      }
    }

    // FlowInterviewLog is only filled when flow interview logging is on; any failure here is non-fatal.
    async function loadLogs(bounds) {
      try {
        const [logs, total] = await Promise.all([
          ctx.client.query(logQuery(bounds)),
          ctx.client.rest(`/query/?q=${encodeURIComponent(LOG_COUNT_QUERY)}`).then((r) => r.totalSize),
        ]);
        const entries = (await mapLimit(chunk(logs.map((l) => l.Id)), 3, (ids) => ctx.client.query(logEntryQuery(ids)).catch(() => []))).flat();
        return { available: true, total, logs, entries };
      } catch (err) {
        return { available: false, error: err.message, total: 0, logs: [], entries: [] };
      }
    }

    // --- Render ----------------------------------------------------------------------
    const scoped = () => filterFlowRows(state.rows, { kind: 'all', flow: state.flow, q: state.q });
    const visible = () => filterFlowRows(state.rows, state);
    const setFlow = (key) => { state.flow = key; render(); };

    function render() {
      saveParams();
      const base = scoped();
      const count = (k) => base.filter((r) => r.kind === k).length;
      kindHost.replaceChildren(segmented([
        { value: 'all', label: 'Tümü', count: base.length },
        { value: 'failed', label: 'Hatalı', count: count('failed') },
        { value: 'paused', label: 'Bekleyen', count: count('paused') },
      ], state.kind, (v) => { state.kind = v; render(); }));
      renderFlowPicker();
      renderLogNotice();
      const rows = visible();
      csvBtn.disabled = !rows.length;
      const flows = groupByFlow(rows);
      statsHost.replaceChildren(state.rows.length ? h('div', { class: 'stats' },
        stat(count('failed').toLocaleString('tr-TR'), 'Hatalı çalışma', { tone: count('failed') ? 'danger' : '', active: state.kind === 'failed', onClick: () => { state.kind = state.kind === 'failed' ? 'all' : 'failed'; render(); } }),
        stat(count('paused').toLocaleString('tr-TR'), 'Bekleyen çalışma', { tone: count('paused') ? 'warn' : '', active: state.kind === 'paused', onClick: () => { state.kind = state.kind === 'paused' ? 'all' : 'paused'; render(); } }),
        stat(flows.length.toLocaleString('tr-TR'), 'Flow')) : '');

      if (!state.rows.length) {
        groupHost.replaceChildren();
        tableHost.replaceChildren(emptyState('check', 'Hatalı ya da bekleyen flow çalışması yok',
          state.range === 'all' ? 'Bu org\'da duraklatılmış veya hata kaydı tutulmuş flow çalışması bulunamadı.' : 'Bu tarih aralığında kayıt yok. Aralığı genişletin.',
          setupLink(SETUP_PAUSED_URL, 'Setup\'ta Paused and Failed Flow Interviews')));
        return;
      }
      renderGroups(flows);
      if (!rows.length) {
        tableHost.replaceChildren(emptyState('filter', 'Filtreye uyan çalışma yok', 'Arama, flow veya durum filtresini değiştirin.'));
        return;
      }
      tableHost.replaceChildren(
        state.truncated ? h('div', { class: 'callout warn fe-trunc' }, icon('alert', 16), h('span', {}, `İlk ${FLOW_ROW_LIMIT.toLocaleString('tr-TR')} kayıt alındı; tarih aralığını daraltın.`)) : '',
        dataTable({
          rows,
          pageSize: 200,
          rowClass: (r) => `fe-${r.kind}`,
          columns: [
            { key: 'time', label: 'Zaman', class: 'nowrap', render: (r) => h('span', { title: r.time }, formatDate(r.time)) },
            { key: 'status', label: 'Durum', value: (r) => STATUS_LABELS[r.status] ?? r.status, render: (r) => pill(STATUS_LABELS[r.status] ?? r.status, STATUS_TONE[r.kind]) },
            { key: 'flow', label: 'Flow', value: flowKey, render: (r) => h('div', { class: 'cell-2 fe-flowcell' },
              h('button', { class: 'linkish fe-link', type: 'button', title: 'Bu flow\'a göre filtrele', onclick: () => setFlow(flowKey(r)) }, r.flowLabel || r.flowApi || '(bilinmeyen flow)'),
              h('small', { class: 'mono muted' }, [r.flowApi, r.version != null ? `v${r.version}` : ''].filter(Boolean).join(' · '))) },
            { key: 'element', label: 'Öğe', render: (r) => (r.element ? h('code', { class: 'fe-element' }, r.element) : '') },
            { key: 'message', label: 'Hata / mesaj', render: (r) => h('div', { class: 'cell-2 fe-message' },
              r.message ? h('span', { class: r.kind === 'failed' ? 'fe-error' : '' }, r.message) : h('span', { class: 'muted' }, r.source === 'log' ? 'Mesaj yok (yalnızca interview log)' : '—'),
              r.label ? h('small', { class: 'muted' }, r.label) : '') },
            { key: 'user', label: 'Kullanıcı', render: (r) => h('div', { class: 'cell-2' }, h('span', {}, r.user),
              r.owner && r.owner !== r.user ? h('small', { class: 'muted' }, `Sahip: ${r.owner}`) : '') },
            { key: 'links', label: '', render: (r) => flowLinks(r) },
          ],
        }));
    }

    function flowLinks(r) {
      return h('div', { class: 'row nowrap fe-links' },
        r.flowApi ? h('a', { class: 'icon-btn', href: `#/flows?q=${encodeURIComponent(r.flowApi.split('__').pop())}`, title: 'Toolkit\'te Flow\'lar modülünde aç' }, icon('flow', 15)) : '',
        r.definitionId ? h('a', { class: 'icon-btn', href: `#/flowDiff?id=${encodeURIComponent(r.definitionId)}`, title: 'Versiyonları karşılaştır' }, icon('compare', 15)) : '',
        r.versionId ? h('a', { class: 'icon-btn', href: ctx.client.orgUrl(flowBuilderUrl(r.versionId)), target: '_blank', rel: 'noopener', title: 'Flow Builder\'da bu versiyonu aç' }, icon('external', 15)) : '');
    }

    function renderGroups(flows) {
      if (flows.length < 2 && !state.flow) { groupHost.replaceChildren(); return; }
      groupHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, 'Flow bazında'),
          state.flow ? h('button', { class: 'linkish small', type: 'button', onclick: () => setFlow('') }, 'Tüm flow\'lar') : h('span', { class: 'muted small' }, 'Bir satıra tıklayınca o flow\'a göre filtrelenir')),
        dataTable({
          rows: flows,
          pageSize: 20,
          onRowClick: (g) => setFlow(g.key === state.flow ? '' : g.key),
          rowClass: (g) => (g.key === state.flow ? 'fe-active' : ''),
          columns: [
            { key: 'label', label: 'Flow', render: (g) => h('div', { class: 'cell-2' }, h('strong', {}, g.label), g.flowApi && g.flowApi !== g.label ? h('small', { class: 'mono muted' }, g.flowApi) : '') },
            { key: 'total', label: 'Toplam', num: true },
            { key: 'failed', label: 'Hatalı', num: true, render: (g) => (g.failed ? h('span', { class: 'fe-count danger' }, g.failed) : '0') },
            { key: 'paused', label: 'Bekleyen', num: true, render: (g) => (g.paused ? h('span', { class: 'fe-count warn' }, g.paused) : '0') },
            { key: 'last', label: 'Son', render: (g) => formatDate(g.last) },
            { key: 'links', label: '', render: (g) => flowLinks({ flowApi: g.flowApi, definitionId: g.definitionId }) },
          ],
        })));
    }

    function renderFlowPicker() {
      const items = groupByFlow(state.rows).map((g) => ({ value: g.key, label: g.label, sub: g.flowApi !== g.label ? g.flowApi : '' }));
      const box = combobox({ items, value: state.flow, placeholder: 'Flow…', onSelect: (f) => setFlow(f.value) });
      flowHost.replaceChildren(box, state.flow
        ? h('button', { class: 'icon-btn', type: 'button', title: 'Flow filtresini kaldır', onclick: () => setFlow('') }, icon('close', 14)) : '');
    }

    function renderLogNotice() {
      const log = state.log;
      if (!log || (log.available && log.total > 0)) { logHost.replaceChildren(); return; }
      logHost.replaceChildren(h('div', { class: 'callout fe-callout' }, icon('alert', 18),
        h('div', { class: 'stack fe-callout-body' },
          h('div', {},
            h('strong', {}, log.available ? 'Flow çalışma geçmişi (interview log) boş' : 'Flow çalışma geçmişi okunamadı'),
            h('p', {}, 'Bu listede şimdilik yalnızca org\'da saklanan duraklatılmış ve hatalı flow çalışmaları (FlowInterview) var. ',
              'Biten ya da hata verip silinen çalışmaların geçmişi (FlowInterviewLog) için Setup → Process Automation Settings\'te flow çalışma kaydını (interview log) açın; ',
              'kayıtlar açıldıktan sonraki çalışmalar için tutulur.'),
            log.error ? h('p', { class: 'muted small' }, `API: ${log.error}`) : ''),
          h('div', { class: 'row' },
            setupLink(SETUP_AUTOMATION_SETTINGS_URL, 'Process Automation Settings'),
            setupLink(SETUP_PAUSED_URL, 'Paused and Failed Flow Interviews')))));
    }

    function exportCsv() {
      const rows = visible();
      if (!rows.length) return;
      downloadText(`flow-hatalari-${new Date().toISOString().slice(0, 10)}.csv`, toDelimited(FLOW_CSV_COLUMNS, flowCsvRows(rows)));
    }

    csvBtn.disabled = true;
    load();
    return () => { seq++; };
  },
};
