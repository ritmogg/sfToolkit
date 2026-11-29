import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, segmented, errorBox, loading, button, pill, downloadText, emptyState, stat, drawer, toggle } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import {
  AGGREGATE_QUERY, ORG_WIDE_QUERY, TRIGGER_QUERY, SETUP_TEST_EXECUTION, COVERAGE_TARGET, setupUrlFor,
  coverageRows, sortCoverage, coverageTotals, orgWidePercent, filterCoverage, FILTERS, formatPct, STATUS_INFO,
  CSV_COLUMNS, csvRows, coverageDetailQuery, bodyQuery, annotateLines, uncoveredRanges,
} from '../lib/coverage.js';

const n = (x) => Number(x ?? 0).toLocaleString('tr-TR');
const TYPES = [{ value: '', label: 'Tümü' }, { value: 'class', label: 'Sınıf' }, { value: 'trigger', label: 'Trigger' }];

export default {
  id: 'coverage',
  title: 'Test Kapsamı',
  icon: 'check',
  description: 'Apex sınıf ve trigger kod kapsamı (son test çalıştırması), %75 altı ve deploy engelleri, kapsanmayan satırlar.',
  mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const state = {
      q: p.get('q') ?? '', type: TYPES.some((t) => t.value === p.get('type')) ? p.get('type') : '',
      filter: FILTERS.some((f) => f.value === p.get('filter')) ? p.get('filter') : 'all',
      rows: [], orgPct: null, triggerError: null,
    };
    let seq = 0;
    const saveParams = () => ctx.setParams({ q: state.q, type: state.type, filter: state.filter === 'all' ? '' : state.filter });
    const setupLink = (path, label) => h('a', { class: 'btn2 secondary', href: client.orgUrl(path), target: '_blank', rel: 'noopener', title: 'Salesforce Setup\'ta aç' }, icon('external', 16), h('span', {}, label));

    const statsHost = h('div', {});
    const notice = h('div', {});
    const tableHost = h('div', {}, loading('Kod kapsamı alınıyor…'));
    const csvBtn = button('CSV', { iconName: 'download', title: 'Görünen satırları CSV indir', onClick: () => {
      const rows = visible();
      if (rows.length) downloadText(`test-kapsami-${new Date().toISOString().slice(0, 10)}.csv`, toDelimited(CSV_COLUMNS, csvRows(rows)));
    } });
    let filterCtl = segmented(FILTERS, state.filter, (v) => { state.filter = v; render(); });

    el.append(h('div', { class: 'stack cv-page' },
      h('div', { class: 'row-between cv-top' },
        h('p', { class: 'muted small' }, icon('clock', 14), ' Veriler org\'daki son test çalıştırmasından gelir (ApexCodeCoverageAggregate). Testler burada çalıştırılmaz; güncel kapsam için Setup\'tan testleri çalıştırın.'),
        h('div', { class: 'row nowrap' },
          setupLink(SETUP_TEST_EXECUTION, 'Apex Test Execution'),
          button('', { iconName: 'history', title: 'Yenile', onClick: () => load() }))),
      statsHost,
      notice,
      h('section', { class: 'card' },
        h('div', { class: 'card-head cv-filters' },
          h('div', { class: 'row' },
            searchInput('Sınıf, trigger, nesne…', (v) => { state.q = v; render(); }, { value: state.q }),
            segmented(TYPES, state.type, (v) => { state.type = v; render(); }),
            h('span', { class: 'cv-filter-host' }, filterCtl)),
          csvBtn),
        tableHost)));

    async function load() {
      const mine = ++seq;
      tableHost.replaceChildren(loading('Kod kapsamı alınıyor…'));
      statsHost.replaceChildren();
      notice.replaceChildren();
      csvBtn.disabled = true;
      try {
        const [agg, org, triggers] = await Promise.all([
          client.toolingQuery(AGGREGATE_QUERY),
          client.toolingQuery(ORG_WIDE_QUERY).catch(() => []),
          client.query(TRIGGER_QUERY).catch((err) => { state.triggerError = err; return []; }),
        ]);
        if (mine !== seq) return;
        state.rows = sortCoverage(coverageRows(agg, triggers));
        state.orgPct = orgWidePercent(org);
        render();
      } catch (err) {
        if (mine === seq) tableHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, load)));
      }
    }

    const visible = () => filterCoverage(state.rows, state);

    function render() {
      saveParams();
      const t = coverageTotals(state.rows);
      const pick = (f) => {
        state.filter = state.filter === f ? 'all' : f;
        filterCtl.replaceWith(filterCtl = segmented(FILTERS, state.filter, (v) => { state.filter = v; render(); }));
        render();
      };
      const orgTone = state.orgPct == null ? '' : state.orgPct >= COVERAGE_TARGET * 100 ? 'ok' : 'danger';
      statsHost.replaceChildren(h('div', { class: 'stats cv-stats' },
        stat(state.orgPct == null ? '—' : `%${n(state.orgPct)}`, 'Org geneli kapsam (ApexOrgWideCoverage)', { tone: orgTone }),
        stat(formatPct(t.pct), `Satır kapsamı · ${n(t.covered)} / ${n(t.total)} satır`, { tone: t.pct == null ? '' : t.pct >= COVERAGE_TARGET ? 'ok' : 'warn' }),
        stat(n(t.count), `${n(t.classes)} sınıf · ${n(t.triggers)} trigger`),
        stat(n(t.low), '%75 altı', { tone: t.low ? 'warn' : '', active: state.filter === 'problems', onClick: () => pick('problems') }),
        stat(n(t.zero), '%0 / test edilmemiş', { tone: t.zero ? 'danger' : '', active: state.filter === 'zero', onClick: () => pick('zero') }),
        stat(n(t.blockers), 'Deploy engeli (kapsanmayan trigger)', { tone: t.blockers ? 'danger' : 'ok', active: state.filter === 'blockers', onClick: () => pick('blockers') })));
      const blockers = state.rows.filter((r) => r.blocker);
      notice.replaceChildren(
        blockers.length ? h('div', { class: 'callout danger cv-callout' }, icon('alert', 16), h('div', {},
          h('strong', {}, `${blockers.length} trigger hiç kapsanmıyor`), ' — production\'a deploy için her aktif trigger\'ın en az bir satırı testle çalışmalı: ',
          blockers.slice(0, 8).map((r) => r.name).join(', '), blockers.length > 8 ? '…' : '')) : '',
        state.orgPct != null && state.orgPct < COVERAGE_TARGET * 100 ? h('div', { class: 'callout warn' }, icon('alert', 16),
          h('div', {}, h('strong', {}, `Org geneli kapsam %${n(state.orgPct)}`), ' — production deploy için en az %75 gerekir.')) : '',
        state.triggerError ? h('p', { class: 'muted small' }, `Trigger listesi alınamadı (${state.triggerError.message}); hiç test edilmemiş trigger'lar listede olmayabilir.`) : '');

      const rows = visible();
      csvBtn.disabled = !rows.length;
      if (!rows.length) {
        tableHost.replaceChildren(emptyState('check', state.rows.length ? 'Filtreye uyan satır yok' : 'Kapsam verisi yok',
          state.rows.length ? 'Aramayı veya filtreyi değiştirin.' : 'Bu org\'da henüz test çalıştırılmamış ya da kapsam verisi temizlenmiş. Setup → Apex Test Execution\'dan testleri çalıştırın.'));
        return;
      }
      tableHost.replaceChildren(dataTable({
        rows, pageSize: 300,
        onRowClick: openDetail,
        rowClass: (r) => `cv-${r.status}${r.blocker ? ' cv-blocker' : ''}`,
        columns: [
          { key: 'name', label: 'Ad', render: (r) => h('div', { class: 'cell-2' },
            h('span', { class: 'mono cv-name' }, r.name),
            h('small', { class: 'muted' }, [r.type === 'trigger' ? 'Trigger' : 'Sınıf', r.object].filter(Boolean).join(' · '))) },
          { key: 'pct', label: 'Kapsam', num: true, render: (r) => h('div', { class: 'cv-bar-cell' },
            h('div', { class: `progress ${STATUS_INFO[r.status]?.tone || 'ok'}` }, h('i', { style: `width:${Math.max(r.pct ? 1 : 0, (r.pct ?? 0) * 100)}%` })),
            h('span', { class: `cv-pct ${STATUS_INFO[r.status]?.tone ?? ''}` }, formatPct(r.pct))) },
          { key: 'covered', label: 'Kapsanan', num: true, render: (r) => n(r.covered) },
          { key: 'uncovered', label: 'Kapsanmayan', num: true, render: (r) => (r.uncovered ? h('span', { class: 'cv-unc' }, n(r.uncovered)) : '0') },
          { key: 'total', label: 'Satır', num: true, render: (r) => n(r.total) },
          { key: 'status', label: 'Durum', value: (r) => STATUS_INFO[r.status]?.label, render: (r) => h('div', { class: 'row nowrap' },
            pill(STATUS_INFO[r.status]?.label ?? r.status, STATUS_INFO[r.status]?.tone ?? ''), r.blocker ? pill('Deploy engeli', 'danger') : '') },
        ],
      }));
    }

    async function openDetail(row) {
      const body = h('div', { class: 'cv-detail' }, loading('Kaynak kod ve kapsam alınıyor…'));
      drawer(row.name, `${row.type === 'trigger' ? 'Trigger' : 'Sınıf'} · ${formatPct(row.pct)} · ${n(row.covered)} / ${n(row.total)} satır kapsanıyor`, body, { wide: true });
      try {
        const [cov, src] = await Promise.all([
          row.noData ? [] : client.toolingQuery(coverageDetailQuery(row.id)),
          client.toolingQuery(bodyQuery(row.id)),
        ]);
        const coverage = cov[0]?.Coverage ?? null;
        const text = src[0]?.Body;
        if (text == null || text === '(hidden)') {
          body.replaceChildren(emptyState('lock', 'Kaynak kod okunamadı', 'Yönetilen paket kodu gizlidir ya da erişim yok.'));
          return;
        }
        const lines = annotateLines(text, coverage);
        const ranges = uncoveredRanges(lines);
        const code = h('div', { class: 'cv-code' }, lines.map((l) => h('div', { class: `cv-line${l.state ? ` ${l.state}` : ''}`, 'data-n': l.n },
          h('span', { class: 'cv-ln' }, l.n), h('span', { class: 'cv-mark' }, l.state === 'uncovered' ? '✗' : l.state === 'covered' ? '✓' : ''),
          h('span', { class: 'cv-src' }, l.text || ' '))));
        let at = -1;
        const jump = (d) => {
          if (!ranges.length) return;
          at = (at + d + ranges.length) % ranges.length;
          code.querySelector(`[data-n="${ranges[at][0]}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          pos.textContent = `${at + 1} / ${ranges.length}`;
        };
        const pos = h('span', { class: 'muted small mono' }, ranges.length ? `— / ${ranges.length}` : '');
        let onlyUnc = false;
        body.replaceChildren(
          h('div', { class: 'row-between cv-detail-head' },
            h('div', { class: 'row' },
              h('span', { class: 'cv-legend covered' }, `✓ ${n(lines.filter((l) => l.state === 'covered').length)} kapsanan`),
              h('span', { class: 'cv-legend uncovered' }, `✗ ${n(lines.filter((l) => l.state === 'uncovered').length)} kapsanmayan`),
              h('span', { class: 'muted small' }, 'Renksiz satırlar çalıştırılabilir kod değildir (yorum, bildirim, parantez).')),
            h('div', { class: 'row nowrap' },
              toggle('Yalnızca kapsanmayan', false, (v) => { onlyUnc = v; code.classList.toggle('only-unc', onlyUnc); }),
              button('', { iconName: 'back', title: 'Önceki kapsanmayan blok', disabled: !ranges.length, onClick: () => jump(-1) }),
              pos,
              button('Sonraki kapsanmayan', { disabled: !ranges.length, onClick: () => jump(1) }),
              h('a', { class: 'btn2 secondary', href: client.orgUrl(setupUrlFor(row)), target: '_blank', rel: 'noopener' }, icon('external', 16), h('span', {}, 'Setup')))),
          coverage?.coveredLines?.length || coverage?.uncoveredLines?.length ? '' : h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
            row.total ? `Salesforce satır listesini boş döndürdü; yalnızca toplam sayılar var (${n(row.covered)} kapsanan, ${n(row.uncovered)} kapsanmayan). Testler yeniden çalıştırılınca satırlar dolar.`
              : 'Bu sınıf/trigger için satır bazında kapsam verisi yok; hiçbir test çalıştırmamış olabilir.')),
          code);
      } catch (err) {
        body.replaceChildren(errorBox(err, () => openDetail(row)));
      }
    }

    load();
    return () => { seq++; };
  },
};
