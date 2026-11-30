import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, segmented, errorBox, loading, button, pill, toggle, downloadText, emptyState, combobox, stat, toast } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import { t, tk, locale } from '../i18n/index.js';
import {
  RANGES, AUDIT_PAGE, rangeBounds, auditQuery, auditCountQuery, mergeRows, auditKind, filterAudit, auditStats, userName,
  AUDIT_CSV_COLUMNS, auditCsvRows, localizedCsv,
} from '../lib/auditTrail.js';

// Labels are i18n keys, translated where they are displayed (never at module load).
const rangeOptions = () => [...RANGES.map((r) => ({ value: r.value, label: t(r.label) })), { value: 'custom', label: t('Özel aralık') }];
const KIND = { login: { label: 'Login-as', tone: 'warn' }, delegate: { label: tk('Başkası adına'), tone: 'info' } };

export default {
  id: 'auditTrail',
  title: 'Audit Trail',
  icon: 'clock',
  description: tk('Setup Audit Trail: kim neyi ne zaman değiştirdi (son 180 gün).'),
  mount(el, ctx) {
    const p = ctx.params;
    const state = {
      range: p.get('range') || '30d', from: p.get('from') ?? '', to: p.get('to') ?? '',
      user: p.get('user') ?? '', section: p.get('section') ?? '', q: p.get('q') ?? '',
      hideManaged: p.get('managed') === '0' ? false : true, loginOnly: p.get('login') === '1',
      rows: [], total: null, users: new Map(), loadingMore: false,
    };
    let seq = 0;

    const saveParams = () => ctx.setParams({
      range: state.range, from: state.range === 'custom' ? state.from : '', to: state.range === 'custom' ? state.to : '',
      user: state.user, section: state.section, q: state.q, managed: state.hideManaged ? '' : '0', login: state.loginOnly ? '1' : '',
    });

    // --- Filter bar --------------------------------------------------------------
    const fromInput = h('input', { type: 'date', class: 'input', value: state.from, title: t('Başlangıç'), onchange: (e) => { state.from = e.target.value; load(); } });
    const toInput = h('input', { type: 'date', class: 'input', value: state.to, title: t('Bitiş (dahil)'), onchange: (e) => { state.to = e.target.value; load(); } });
    const customHost = h('div', { class: 'row nowrap at-custom' }, fromInput, h('span', { class: 'muted' }, '–'), toInput);
    const userHost = h('div', { class: 'row nowrap at-user' });
    const sectionSelect = h('select', { class: 'select at-section', 'aria-label': t('Bölüm'), onchange: (e) => { state.section = e.target.value; render(); } });
    const statsHost = h('div', { class: 'at-summary' });
    const noticeHost = h('div', {});
    const tableHost = h('div', {}, loading(t('Audit Trail alınıyor…')));
    const csvBtn = button('CSV', { iconName: 'download', title: t('Görünen satırları CSV olarak indir'), onClick: () => exportCsv() });

    const loginToggle = toggle(t('Yalnızca login-as'), state.loginOnly, (v) => { state.loginOnly = v; render(); });
    const syncCustom = () => { customHost.hidden = state.range !== 'custom'; };
    syncCustom();

    el.append(h('div', { class: 'stack at-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head at-filters' },
          h('div', { class: 'row' },
            segmented(rangeOptions(), state.range, (v) => { state.range = v; syncCustom(); if (v !== 'custom' || state.from || state.to) load(); }),
            customHost),
          h('div', { class: 'row nowrap' }, csvBtn, button('', { iconName: 'history', title: t('Yenile'), onClick: () => load() }))),
        h('div', { class: 'card-head at-filters' },
          h('div', { class: 'row' },
            searchInput(t('Açıklama, işlem, kullanıcı…'), (v) => { state.q = v; render(); }, { value: state.q }),
            userHost, sectionSelect,
            toggle(t('Yönetilen paket değişikliklerini gizle'), state.hideManaged, (v) => { state.hideManaged = v; load(); }),
            loginToggle)),
        statsHost),
      noticeHost,
      h('div', { class: 'card' }, tableHost)));

    function renderUserPicker() {
      const items = [...state.users.entries()].map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, locale()));
      const box = combobox({ items, value: state.user, placeholder: t('Kullanıcı…'), onSelect: (u) => setUser(u.value) });
      if (state.user && !items.some((i) => i.value === state.user)) box.querySelector('input').value = state.user;
      userHost.replaceChildren(box, state.user
        ? h('button', { class: 'icon-btn', type: 'button', title: t('Kullanıcı filtresini kaldır'), onclick: () => setUser('') }, icon('close', 14)) : '');
    }

    function setUser(id) {
      if (state.user === id) return;
      state.user = id;
      load();
    }

    // --- Data ----------------------------------------------------------------------
    const queryOpts = () => ({ ...rangeBounds(state.range, { from: state.from, to: state.to }), userId: state.user, hideManaged: state.hideManaged });

    async function load() {
      const mine = ++seq;
      saveParams();
      state.rows = [];
      state.total = null;
      tableHost.replaceChildren(loading(t('Audit Trail alınıyor…')));
      csvBtn.disabled = true;
      statsHost.replaceChildren();
      noticeHost.replaceChildren();
      try {
        const opts = queryOpts();
        const [rows, total] = await Promise.all([
          ctx.client.query(auditQuery(opts)),
          ctx.client.rest(`/query/?q=${encodeURIComponent(auditCountQuery(opts))}`).then((r) => r.totalSize).catch(() => null),
        ]);
        if (mine !== seq) return;
        state.rows = rows;
        state.total = total;
        remember(rows);
        render();
      } catch (err) {
        if (mine === seq) tableHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, load)));
      }
    }

    async function loadMore() {
      const last = state.rows.at(-1);
      if (!last || state.loadingMore) return;
      const mine = seq;
      state.loadingMore = true;
      renderNotice();
      try {
        const page = await ctx.client.query(auditQuery({ ...queryOpts(), before: last.CreatedDate }));
        if (mine !== seq) return;
        const before = state.rows.length;
        state.rows = mergeRows(state.rows, page);
        remember(page);
        if (state.rows.length === before) state.total = state.rows.length; // nothing older
        render();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        state.loadingMore = false;
        if (mine === seq) renderNotice();
      }
    }

    function remember(rows) {
      for (const r of rows) if (r.CreatedById) state.users.set(r.CreatedById, userName(r));
    }

    // --- Render ----------------------------------------------------------------------
    const visible = () => filterAudit(state.rows, state);

    function render() {
      saveParams();
      renderUserPicker();
      const all = auditStats(state.rows, 0);
      if (state.section && !all.allSections.some((s) => s.key === state.section)) all.allSections.push({ key: state.section, label: state.section, count: 0 });
      sectionSelect.replaceChildren(h('option', { value: '' }, t('Tüm bölümler')),
        ...all.allSections.map((s) => h('option', { value: s.key, selected: s.key === state.section }, `${s.label} (${s.count})`)));
      const rows = visible();
      csvBtn.disabled = !rows.length;
      renderStats(rows);
      renderNotice();
      if (!rows.length) {
        tableHost.replaceChildren(emptyState('clock', state.rows.length ? t('Filtreye uyan kayıt yok') : t('Bu aralıkta değişiklik yok'),
          state.rows.length ? t('Arama, bölüm veya login-as filtresini değiştirin.') : t('Tarih aralığını genişletin veya filtreleri kaldırın. Salesforce Audit Trail\'i 180 gün saklar.')));
        return;
      }
      tableHost.replaceChildren(dataTable({
        rows,
        pageSize: 200,
        rowClass: (r) => (auditKind(r) ? `at-${auditKind(r)}` : ''),
        columns: [
          { key: 'CreatedDate', label: t('Tarih'), class: 'nowrap', render: (r) => h('span', { title: r.CreatedDate }, formatDate(r.CreatedDate)) },
          { key: 'user', label: t('Kullanıcı'), value: userName, render: (r) => h('div', { class: 'cell-2' },
            h('button', { class: 'linkish at-link', type: 'button', title: t('Bu kullanıcıya göre filtrele'), onclick: () => setUser(r.CreatedById) }, userName(r)),
            r.DelegateUser ? h('small', { class: 'muted' }, t('Temsilci: {name}', { name: r.DelegateUser })) : '') },
          { key: 'Section', label: t('Bölüm'), render: (r) => (r.Section
            ? h('button', { class: 'linkish at-link', type: 'button', title: t('Bu bölüme göre filtrele'), onclick: () => { state.section = r.Section; render(); } }, r.Section)
            : h('span', { class: 'muted' }, '—')) },
          { key: 'Display', label: t('Değişiklik'), render: (r) => h('div', { class: 'cell-2 at-display' },
            h('span', {}, r.Display ?? ''),
            h('small', { class: 'mono muted' }, [r.Action, r.ResponsibleNamespacePrefix ? t('paket: {ns}', { ns: r.ResponsibleNamespacePrefix }) : ''].filter(Boolean).join(' · '))) },
          { key: 'kind', label: '', value: auditKind, render: (r) => (KIND[auditKind(r)] ? pill(t(KIND[auditKind(r)].label), KIND[auditKind(r)].tone) : '') },
        ],
      }));
    }

    function renderStats(rows) {
      const s = auditStats(rows, 6);
      const bars = (title, items, activeKey, onPick, allLabel) => {
        const max = Math.max(1, ...items.map((i) => i.count));
        return h('div', { class: 'at-bars' },
          h('div', { class: 'at-bars-head' }, h('strong', {}, title),
            activeKey ? h('button', { class: 'linkish small', type: 'button', onclick: () => onPick('') }, allLabel) : ''),
          items.length ? items.map((i) => h('button', {
            class: `at-bar${i.key === activeKey ? ' active' : ''}`, type: 'button', title: `${i.label}: ${i.count}`,
            onclick: () => onPick(i.key === activeKey ? '' : i.key),
          }, h('span', { class: 'at-bar-label' }, i.label), h('span', { class: 'at-bar-track' }, h('i', { style: `width:${(i.count / max) * 100}%` })),
          h('span', { class: 'at-bar-count' }, i.count.toLocaleString(locale())))) : h('p', { class: 'muted small' }, '—'));
      };
      const n = (x) => x.toLocaleString(locale());
      const totalLabel = [t('Değişiklik'),
        rows.length !== state.rows.length ? t('{n} yüklenenden', { n: n(state.rows.length) }) : '',
        state.total != null && state.total > state.rows.length ? t('aralıkta toplam {n}', { n: n(state.total) }) : ''].filter(Boolean).join(' · ');
      statsHost.replaceChildren(
        h('div', { class: 'stats at-stats' },
          stat(n(s.total), totalLabel),
          stat(n(s.users), t('Kullanıcı')),
          stat(n(s.loginAs), t('Login-as / başkası adına'), {
            tone: s.loginAs ? 'warn' : '', active: state.loginOnly,
            onClick: () => { state.loginOnly = !state.loginOnly; loginToggle.querySelector('input').checked = state.loginOnly; render(); },
          })),
        h('div', { class: 'at-bars-grid' },
          bars(t('En çok değiştirenler'), s.byUser, state.user, setUser, t('Tüm kullanıcılar')),
          bars(t('Bölümler'), s.bySection, state.section, (k) => { state.section = k; render(); }, t('Tüm bölümler'))));
    }

    function renderNotice() {
      const more = state.total != null ? state.total > state.rows.length : state.rows.length > 0 && state.rows.length % AUDIT_PAGE === 0;
      if (!more) { noticeHost.replaceChildren(); return; }
      const rest = state.total != null ? state.total - state.rows.length : null;
      noticeHost.replaceChildren(h('div', { class: 'callout warn at-notice' }, icon('alert', 16),
        h('div', {}, h('strong', {}, t('En yeni {n} kayıt gösteriliyor.', { n: state.rows.length.toLocaleString(locale()) })), ' ',
          rest != null
            ? t('Bu aralıkta {n} eski kayıt daha var; özet ve bölüm/arama filtreleri yalnızca yüklenenlere uygulanır.', { n: rest.toLocaleString(locale()) })
            : t('Daha eski kayıtlar olabilir.')),
        button(state.loadingMore ? t('Yükleniyor…') : t('Daha fazla yükle ({n})', { n: AUDIT_PAGE.toLocaleString(locale()) }), { disabled: state.loadingMore, onClick: loadMore })));
    }

    function exportCsv() {
      const rows = visible();
      if (!rows.length) return;
      const stamp = new Date().toISOString().slice(0, 10);
      const csv = localizedCsv(AUDIT_CSV_COLUMNS, auditCsvRows(rows));
      downloadText(`audit-trail-${stamp}.csv`, toDelimited(csv.columns, csv.rows));
    }

    renderUserPicker();
    sectionSelect.append(h('option', { value: state.section }, state.section || t('Tüm bölümler')));
    csvBtn.disabled = true;
    load();
    return () => { seq++; };
  },
};
