import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, segmented, errorBox, loading, button, pill, downloadText, emptyState, stat, toggle } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import {
  SOURCES, LEVELS, LEVEL_ORDER, RETIRED_MAX, OLD_RELEASES_BEHIND, RELEASES_PER_YEAR, latestVersion, releaseName, formatVersion,
  loadSource, sortRows, scopeRows, filterRows, summarize, typeLabel, statusLabel, csvColumns, csvRows,
} from '../lib/apiVersions.js';
import { t, tk, fmtNumber } from '../i18n/index.js';

const n = (x) => fmtNumber(Number(x ?? 0));
const LEVEL_FILTERS = [{ value: '', label: tk('Tümü') }, ...LEVEL_ORDER.map((l) => ({ value: l, label: LEVELS[l].label }))];

export default {
  id: 'apiVersions',
  title: tk('API Sürümü Denetimi'),
  icon: 'code',
  description: tk("Eski API sürümündeki Apex, trigger, Visualforce, Lightning bileşenleri ve flow'ları listeler."),
  mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const state = {
      q: p.get('q') ?? '',
      type: SOURCES.some((s) => s.type === p.get('type')) ? p.get('type') : '',
      level: LEVELS[p.get('level')] ? p.get('level') : '',
      managed: p.get('managed') === '1',
      current: null, currentFromOrg: false,
      src: new Map(), // type → { status: 'loading'|'ok'|'error', rows, error }
    };
    let seq = 0;
    const saveParams = () => ctx.setParams({ q: state.q, type: state.type, level: state.level, managed: state.managed ? '1' : '' });
    const run = (soql, { tooling }) => (tooling ? client.toolingQuery(soql) : client.query(soql));

    const versionHost = h('span', { class: 'muted small' });
    const statsHost = h('div', {});
    const notesHost = h('div', {});
    const srcHost = h('div', { class: 'apv-sources' });
    const breakdownHost = h('div', { class: 'apv-breakdown' });
    const chartHost = h('div', { class: 'apv-chart' });
    const tableHost = h('div', {}, loading(t('Bileşenler alınıyor…')));
    const csvBtn = button('CSV', { iconName: 'download', title: t('Görünen satırları CSV indir'), onClick: () => {
      const rows = visible();
      if (rows.length) downloadText(`api-surumleri-${new Date().toISOString().slice(0, 10)}.csv`, toDelimited(csvColumns(), csvRows(rows)));
    } });
    const typeSelect = h('select', { class: 'select apv-type', 'aria-label': t('Tür'), onchange: (e) => { state.type = e.target.value; render(); } });
    const levelOpts = () => LEVEL_FILTERS.map((o) => ({ ...o, label: t(o.label) }));
    const levelHost = h('span', {});
    const setLevelCtl = () => levelHost.replaceChildren(segmented(levelOpts(), state.level, (v) => { state.level = v; render(); }));
    setLevelCtl();

    el.append(h('div', { class: 'stack apv-page' },
      h('div', { class: 'row-between apv-top' },
        h('p', { class: 'muted small' }, icon('code', 14), ' ',
          t('Bileşenlerin kaydedildiği API sürümü org\'un güncel sürümüyle karşılaştırılır. Salt-okunurdur; sürüm yükseltme burada yapılmaz.')),
        h('div', { class: 'row nowrap' }, versionHost,
          button('', { iconName: 'history', title: t('Yenile'), onClick: () => load() }))),
      statsHost,
      notesHost,
      srcHost,
      h('div', { class: 'apv-grid' },
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, t('Türe göre'))), breakdownHost),
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, t('Sürüm dağılımı'))), chartHost)),
      h('section', { class: 'card' },
        h('div', { class: 'card-head apv-filters' },
          h('div', { class: 'row' },
            searchInput(t('Ad, nesne, sürüm, değiştiren…'), (v) => { state.q = v; render(); }, { value: state.q }),
            typeSelect,
            levelHost,
            toggle(t('Paket bileşenleri'), state.managed, (v) => { state.managed = v; render(); })),
          csvBtn),
        tableHost),
      h('section', { class: 'card card-pad apv-notes' },
        h('h3', {}, t('Notlar')),
        h('ul', {},
          h('li', {}, t('Emekli aralığı: Salesforce 7.0–20.0 sürümlerini daha önce, 21.0–30.0 sürümlerini Summer \'25 ile emekliye ayırdı. Emeklilik bu sürümlerle yapılan API çağrılarını kapsar; bu sürümlerde kaydedilmiş bileşenler emekli bir sürümdedir, yükseltilip yeniden test edilmeleri önerilir.')),
          h('li', {}, t('Eski: org\'un güncel sürümünün {n} sürümden fazla gerisinde (yılda {r} sürüm, yaklaşık 3 yıl).', { n: OLD_RELEASES_BEHIND, r: RELEASES_PER_YEAR })),
          h('li', {}, t('Flow\'un API sürümü çalışma zamanı davranışını değiştirir. Yükseltmek için Flow Builder\'da sürüm özelliklerinden API sürümünü değiştirip yeni sürüm olarak kaydedin ve test edin. Aktif sürüm ve (farklıysa) en yeni sürüm listelenir.')),
          h('li', {}, t('Bu araç dış entegrasyonların hangi API sürümünü çağırdığını göremez; bunun için Event Monitoring (API Total Usage olay günlüğü) gerekir.')),
          h('li', {}, t('Yalnızca Visualforce e-posta şablonlarının API sürümü vardır. Yönetilen paket bileşenleri varsayılan olarak gizlidir; paket sürümünü paket sağlayıcısı yükseltir.'))))));

    function renderTypeSelect() {
      typeSelect.replaceChildren(
        h('option', { value: '' }, t('Tüm türler')),
        ...SOURCES.map((s) => h('option', { value: s.type, selected: s.type === state.type }, t(s.label))));
      typeSelect.value = state.type;
    }
    renderTypeSelect();

    async function load() {
      const mine = ++seq;
      state.src = new Map(SOURCES.map((s) => [s.type, { status: 'loading', rows: [] }]));
      tableHost.replaceChildren(loading(t('Bileşenler alınıyor…')));
      versionHost.textContent = '';
      const list = await client.request('/services/data/').catch(() => null);
      if (mine !== seq) return;
      state.current = latestVersion(list);
      state.currentFromOrg = Array.isArray(list) && list.length > 0;
      render();
      for (const s of SOURCES) start(s, mine);
    }

    function start(s, mine) {
      loadSource(s, run, state.current).then(
        (rows) => { if (mine === seq) { state.src.set(s.type, { status: 'ok', rows }); render(); } },
        (error) => { if (mine === seq) { state.src.set(s.type, { status: 'error', rows: [], error }); render(); } });
    }

    const allRows = () => sortRows([...state.src.values()].flatMap((x) => x.rows));
    const visible = () => filterRows(allRows(), state);

    function render() {
      saveParams();
      const cur = state.current;
      versionHost.textContent = cur == null ? '' : state.currentFromOrg
        ? t('Org\'un güncel API sürümü: {v} ({release})', { v: formatVersion(cur), release: releaseName(cur) })
        : t('Org sürümü okunamadı, {v} varsayıldı', { v: formatVersion(cur) });
      const all = allRows();
      const scoped = scopeRows(all, state);
      const hiddenManaged = all.length - scoped.length;
      const sum = summarize(scoped);
      const pending = [...state.src.values()].filter((x) => x.status === 'loading').length;

      const pickLevel = (l) => { state.level = state.level === l ? '' : l; setLevelCtl(); render(); };
      statsHost.replaceChildren(h('div', { class: 'stats apv-stats' },
        stat(n(sum.totals.total), state.managed ? t('Bileşen (paketler dahil)') : t('Bileşen (paketler hariç)'), { active: !state.level, onClick: () => pickLevel('') }),
        stat(n(sum.totals.retired), t('Emekli aralığı (≤ {v})', { v: formatVersion(RETIRED_MAX) }), { tone: sum.totals.retired ? 'danger' : 'ok', active: state.level === 'retired', onClick: () => pickLevel('retired') }),
        stat(n(sum.totals.old), cur == null ? t('@apv:Eski') : t('Eski (< {v})', { v: formatVersion(cur - OLD_RELEASES_BEHIND) }), { tone: sum.totals.old ? 'warn' : 'ok', active: state.level === 'old', onClick: () => pickLevel('old') }),
        stat(n(sum.totals.current), t('Güncel'), { tone: 'ok', active: state.level === 'current', onClick: () => pickLevel('current') }),
        sum.totals.unknown ? stat(n(sum.totals.unknown), t('Sürüm yok'), { active: state.level === 'unknown', onClick: () => pickLevel('unknown') }) : ''));

      notesHost.replaceChildren(
        sum.totals.retired ? h('div', { class: 'callout danger apv-callout' }, icon('alert', 16), h('div', {},
          h('strong', {}, t('{n} bileşen emekli API sürümünde', { n: n(sum.totals.retired) })),
          t(' — 30.0 ve altı sürümler Summer \'25 ile emekliye ayrıldı. Bu bileşenleri güncel bir sürüme yükseltip yeniden test edin.'))) : '',
        !state.managed && hiddenManaged ? h('p', { class: 'muted small' }, t('{n} yönetilen paket bileşeni gizli. Görmek için "Paket bileşenleri"ni açın.', { n: n(hiddenManaged) })) : '');

      srcHost.replaceChildren(...SOURCES.map((s) => {
        const x = state.src.get(s.type) ?? { status: 'loading', rows: [] };
        const count = scopeRows(x.rows, state).length;
        return h('span', { class: `apv-src ${x.status}`, title: x.error?.message ?? '' },
          x.status === 'error' ? icon('alert', 12) : x.status === 'loading' ? h('span', { class: 'apv-spin' }) : '',
          h('span', {}, t(s.label)),
          h('b', {}, x.status === 'ok' ? n(count) : x.status === 'error' ? t('hata') : '…'));
      }));
      const errors = SOURCES.filter((s) => state.src.get(s.type)?.status === 'error');
      if (errors.length) {
        srcHost.append(h('div', { class: 'apv-errors' }, errors.map((s) => h('div', {},
          h('strong', {}, t(s.label)), errorBox(state.src.get(s.type).error, () => retry(s))))));
      }

      renderBreakdown(sum);
      renderChart(sum);

      const rows = visible();
      csvBtn.disabled = !rows.length;
      if (!rows.length) {
        tableHost.replaceChildren(pending ? loading(t('Bileşenler alınıyor…'))
          : emptyState('check', scoped.length ? t('Filtreye uyan bileşen yok') : t('Bileşen bulunamadı'),
            scoped.length ? t('Aramayı veya filtreyi değiştirin.') : t('Listelenecek bileşen yok ya da kaynaklar okunamadı.')));
        return;
      }
      tableHost.replaceChildren(dataTable({
        rows, pageSize: 300,
        rowClass: (r) => `apv-${r.level}`,
        columns: [
          { key: 'type', label: t('Tür'), value: (r) => t(typeLabel(r.type)), render: (r) => h('span', { class: 'apv-type-cell' }, t(typeLabel(r.type))) },
          { key: 'name', label: t('Ad'), render: (r) => h('div', { class: 'cell-2' },
            r.path ? h('a', { class: 'mono apv-name', href: client.orgUrl(r.path), target: '_blank', rel: 'noopener', title: t('Salesforce\'ta aç') }, r.name)
              : h('span', { class: 'mono apv-name' }, r.name),
            r.detail || r.namespace || r.processType ? h('small', { class: 'muted' }, [r.namespace && `${r.namespace}__`, r.detail, r.processType].filter(Boolean).join(' · ')) : '') },
          { key: 'version', label: t('API sürümü'), num: true, render: (r) => (r.version == null ? '—' : h('div', { class: 'cell-2 apv-ver' },
            h('span', { class: `apv-v ${LEVELS[r.level].tone}` }, formatVersion(r.version)), h('small', { class: 'muted' }, releaseName(r.version)))) },
          { key: 'behind', label: t('Geride'), num: true, render: (r) => (r.behind == null ? '' : n(r.behind)) },
          { key: 'level', label: t('Seviye'), value: (r) => LEVEL_ORDER.indexOf(r.level), render: (r) => pill(t(LEVELS[r.level].label), LEVELS[r.level].tone) },
          { key: 'status', label: t('Durum'), value: (r) => statusLabel(r), render: (r) => h('span', { class: 'small' }, statusLabel(r)) },
          { key: 'lastModified', label: t('Son değişiklik'), render: (r) => h('div', { class: 'cell-2' },
            h('span', { class: 'small' }, formatDate(r.lastModified)), r.lastModifiedBy ? h('small', { class: 'muted' }, r.lastModifiedBy) : '') },
        ],
      }));
    }

    function renderBreakdown(sum) {
      if (!sum.byType.length) { breakdownHost.replaceChildren(h('p', { class: 'muted small card-pad' }, t('Henüz veri yok.'))); return; }
      const cell = (v, tone) => h('td', { class: `num${v && tone ? ` apv-${tone}-txt` : ''}` }, v ? n(v) : '·');
      breakdownHost.replaceChildren(h('table', { class: 'grid apv-bt' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Tür')), h('th', { class: 'num' }, t('Toplam')), h('th', { class: 'num' }, t('Emekli')),
          h('th', { class: 'num' }, t('@apv:Eski')), h('th', { class: 'num' }, t('Güncel')), h('th', { class: 'num' }, t('En eski')))),
        h('tbody', {}, sum.byType.map((x) => h('tr', {
          class: `clickable${state.type === x.type ? ' apv-sel' : ''}`,
          title: t('Tabloyu bu türe göre süz'),
          onclick: () => { state.type = state.type === x.type ? '' : x.type; typeSelect.value = state.type; render(); },
        }, h('td', {}, t(typeLabel(x.type))), h('td', { class: 'num' }, n(x.total)), cell(x.retired, 'danger'), cell(x.old, 'warn'), cell(x.current, ''),
        h('td', { class: 'num mono' }, x.min == null ? '—' : formatVersion(x.min)))))));
    }

    function renderChart(sum) {
      if (!sum.byVersion.length) { chartHost.replaceChildren(h('p', { class: 'muted small card-pad' }, t('Henüz veri yok.'))); return; }
      const max = Math.max(...sum.byVersion.map((v) => v.count));
      chartHost.replaceChildren(h('div', { class: 'apv-bars' }, [...sum.byVersion].reverse().map((v) => h('div', {
        class: 'apv-bar-row', title: t('{v} ({release}): {n} bileşen — {level}', { v: formatVersion(v.version), release: releaseName(v.version), n: n(v.count), level: t(LEVELS[v.level].label) }),
      },
      h('span', { class: 'apv-bar-label mono' }, formatVersion(v.version)),
      h('span', { class: 'apv-bar-track' }, h('i', { class: `apv-bar ${LEVELS[v.level].tone}`, style: `width:${Math.max(2, (v.count / max) * 100)}%` })),
      h('span', { class: 'apv-bar-count' }, n(v.count))))),
      h('div', { class: 'apv-legend' }, ['retired', 'old', 'current'].map((l) => h('span', {}, h('i', { class: `apv-dot ${LEVELS[l].tone}` }), t(LEVELS[l].label)))));
    }

    function retry(s) {
      state.src.set(s.type, { status: 'loading', rows: [] });
      render();
      start(s, seq);
    }

    load();
    return () => { seq++; };
  },
};
