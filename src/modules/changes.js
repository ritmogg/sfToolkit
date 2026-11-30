import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, errorBox, loading, pill, toggle, downloadText, emptyState, combobox, stat, toast, copyText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { t, tk, fmtNumber } from '../i18n/index.js';
import { toDelimited } from '../lib/records.js';
import {
  PRESET_DAYS, AUDIT_RETENTION_DAYS, changeRange, rangeLabel, scanMetadata, loadAudit, auditItem, filterMeta, filterAuditItems,
  groupByType, groupBySection, groupByUser, summarize, setupPath, toolkitLinks, csvColumns, csvRows, buildPackageXml, buildMarkdown, id15,
} from '../lib/changes.js';

const rangeOptions = () => [...PRESET_DAYS.map((d) => ({ value: String(d), label: d === 1 ? t('Son 1 gün') : t('{n} gün', { n: d }) })), { value: 'custom', label: t('Özel') }];
const KIND = { login: { label: 'Login-as', tone: 'warn' }, delegate: { label: tk('Başkası adına'), tone: 'info' } };
const DAY = 86400000;
const n = (x) => fmtNumber(x);

export default {
  id: 'changes',
  title: tk('Değişiklik Özeti'),
  icon: 'history',
  description: tk("Son N günde org'da ne değişti: metadata, yetkiler, flow'lar; rapor olarak dışa aktarın."),
  mount(el, ctx) {
    const p = ctx.params;
    const custom = Boolean(p.get('from') || p.get('to'));
    const state = {
      range: custom ? 'custom' : (PRESET_DAYS.includes(Number(p.get('days'))) ? p.get('days') : '7'),
      from: p.get('from') ?? '', to: p.get('to') ?? '',
      user: p.get('user') ?? '', hideManaged: p.get('managed') !== '0',
      tab: p.get('tab') === 'audit' ? 'audit' : 'metadata',
      q: p.get('q') ?? '', type: p.get('type') ?? '', section: p.get('section') ?? '',
      meta: [], audit: [], errors: [], truncated: [], auditTruncated: false, auditError: null, bounds: null, loaded: false,
    };
    let seq = 0;
    let orgName = '';
    ctx.client.orgInfo().then((o) => { orgName = o?.Name ?? ''; }).catch(() => {});

    const saveParams = () => ctx.setParams({
      days: state.range === 'custom' ? '' : state.range, from: state.range === 'custom' ? state.from : '', to: state.range === 'custom' ? state.to : '',
      user: state.user, managed: state.hideManaged ? '' : '0', tab: state.tab === 'audit' ? 'audit' : '',
      q: state.q, type: state.type, section: state.section,
    });

    // --- Controls ------------------------------------------------------------------------
    const fromInput = h('input', { type: 'date', class: 'input', value: state.from, title: t('Başlangıç tarihi'), onchange: (e) => { state.from = e.target.value; load(); } });
    const toInput = h('input', { type: 'date', class: 'input', value: state.to, title: t('Bitiş (dahil)'), onchange: (e) => { state.to = e.target.value; load(); } });
    const customHost = h('div', { class: 'row nowrap chg-custom' }, fromInput, h('span', { class: 'muted' }, '–'), toInput);
    const syncCustom = () => { customHost.hidden = state.range !== 'custom'; };
    syncCustom();
    const rangeText = h('span', { class: 'muted small chg-range' });
    const userHost = h('div', { class: 'row nowrap chg-user' });
    const summaryHost = h('div', { class: 'chg-summary' });
    const noticeHost = h('div', { class: 'stack chg-notices' });
    const tabsHost = h('div', {});
    const filterChips = h('div', { class: 'row chg-chips' });
    const bodyHost = h('div', {}, loading(t('Değişiklikler alınıyor…')));

    const exportBtns = [
      button('CSV', { iconName: 'download', title: t('Görünen kayıtları CSV olarak indir'), onClick: () => exportCsv() }),
      button('Markdown', { iconName: 'copy', title: t('Okunabilir raporu (sprint / sürüm notu) panoya kopyala'), onClick: () => exportMarkdown(false) }),
      button('.md', { iconName: 'download', title: t('Markdown raporunu indir'), onClick: () => exportMarkdown(true) }),
      button('package.xml', { iconName: 'code', title: t('Görünen metadata bileşenlerini package.xml olarak indir'), onClick: () => exportPackage() }),
    ];
    const setExportsEnabled = (on) => exportBtns.forEach((b) => { b.disabled = !on; });

    el.append(h('div', { class: 'stack chg-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head chg-filters' },
          h('div', { class: 'row' },
            segmented(rangeOptions(), state.range, (v) => { state.range = v; syncCustom(); if (v !== 'custom' || state.from || state.to) load(); }),
            customHost, rangeText),
          h('div', { class: 'row nowrap' }, button('', { iconName: 'history', title: t('Yenile'), onClick: () => load() }))),
        h('div', { class: 'card-head chg-filters' },
          h('div', { class: 'row' }, userHost,
            toggle(t('Yönetilen paketleri gizle'), state.hideManaged, (v) => { state.hideManaged = v; load(); })),
          h('div', { class: 'row chg-exports' }, exportBtns)),
        summaryHost),
      noticeHost,
      h('div', { class: 'card' },
        h('div', { class: 'card-head chg-filters' },
          h('div', { class: 'row' }, tabsHost,
            searchInput(t('Ad, tür, kullanıcı, açıklama…'), (v) => { state.q = v; render(); }, { value: state.q }),
            filterChips)),
        bodyHost)));

    // --- Data ----------------------------------------------------------------------------------
    async function load() {
      const mine = ++seq;
      saveParams();
      const bounds = changeRange(state.range === 'custom' ? { from: state.from, to: state.to } : { days: state.range });
      state.bounds = bounds;
      rangeText.textContent = bounds ? rangeLabel(bounds) : '';
      summaryHost.replaceChildren();
      noticeHost.replaceChildren();
      setExportsEnabled(false);
      if (!bounds) {
        bodyHost.replaceChildren(emptyState('calendar', t('Tarih aralığı seçin'), t('Başlangıç ve bitiş günlerini girin (bitiş dahil).')));
        return;
      }
      bodyHost.replaceChildren(loading(t('Metadata bileşenleri ve Setup Audit Trail taranıyor…')));
      try {
        const [meta, audit] = await Promise.all([
          scanMetadata(ctx.client, { from: bounds.from, to: bounds.to, hideManaged: state.hideManaged }),
          loadAudit(ctx.client, { from: bounds.from, to: bounds.to, hideManaged: state.hideManaged })
            .then((r) => ({ ...r, error: null }), (err) => ({ rows: [], truncated: false, error: err })),
        ]);
        if (mine !== seq) return;
        Object.assign(state, {
          meta: meta.items, errors: meta.errors, truncated: meta.truncated,
          audit: audit.rows.map(auditItem), auditTruncated: audit.truncated, auditError: audit.error, loaded: true,
        });
        render();
      } catch (err) {
        if (mine === seq) bodyHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, load)));
      }
    }

    // --- Render ----------------------------------------------------------------------------------
    const typeName = (prefix) => { const tp = state.meta.find((i) => i.prefix === prefix)?.type; return tp ? t(tp) : prefix; };
    const visibleMeta = () => filterMeta(state.meta, { userId: state.user, type: state.type, q: state.q });
    const visibleAudit = () => filterAuditItems(state.audit, { userId: state.user, section: state.section, q: state.q });

    function setUser(id) { state.user = id && state.user && id15(id) === id15(state.user) ? '' : id; render(); }
    function setType(key) { state.type = key === state.type ? '' : key; state.tab = 'metadata'; render(); }
    function setSection(key) { state.section = key === state.section ? '' : key; state.tab = 'audit'; render(); }

    function render() {
      if (!state.loaded) return;
      saveParams();
      const meta = visibleMeta();
      const audit = visibleAudit();
      setExportsEnabled(meta.length + audit.length > 0);
      renderUserPicker();
      renderSummary(meta, audit);
      renderNotices();
      tabsHost.replaceChildren(segmented([
        { value: 'metadata', label: 'Metadata', count: n(meta.length) },
        { value: 'audit', label: 'Setup Audit Trail', count: n(audit.length) },
      ], state.tab, (v) => { state.tab = v; render(); }));
      renderChips();
      bodyHost.replaceChildren(state.tab === 'audit' ? renderAudit(audit) : renderMeta(meta));
    }

    function renderUserPicker() {
      const items = groupByUser(state.meta, state.audit).filter((u) => u.id)
        .map((u) => ({ value: u.id, label: u.label, sub: t('{metadata} metadata · {audit} audit', { metadata: n(u.metadata), audit: n(u.audit) }) }));
      const box = combobox({ items, value: state.user, placeholder: t('Değiştiren kullanıcı…'), onSelect: (u) => { state.user = u.value; render(); } });
      const current = items.find((i) => id15(i.value) === id15(state.user));
      if (state.user) box.querySelector('input').value = current?.label ?? state.user;
      userHost.replaceChildren(box, state.user
        ? h('button', { class: 'icon-btn', type: 'button', title: t('Kullanıcı filtresini kaldır'), onclick: () => { state.user = ''; render(); } }, icon('close', 14)) : '');
    }

    function renderChips() {
      const chip = (label, onClear) => h('span', { class: 'chip-static' }, label,
        h('button', { class: 'icon-btn', type: 'button', title: t('Filtreyi kaldır'), onclick: onClear }, icon('close', 12)));
      const typeLabel = typeName(state.type);
      filterChips.replaceChildren(
        state.type ? chip(t('Tür: {type}', { type: typeLabel }), () => { state.type = ''; render(); }) : '',
        state.section ? chip(t('Bölüm: {section}', { section: state.section === '-' ? t('(bölümsüz)') : state.section }), () => { state.section = ''; render(); }) : '');
    }

    function bars(title, items, activeKey, onPick, valueOf = (i) => i.count, subOf = null) {
      const top = items.slice(0, 7);
      const max = Math.max(1, ...top.map(valueOf));
      return h('div', { class: 'chg-bars' },
        h('div', { class: 'chg-bars-head' }, h('strong', {}, title), items.length > top.length ? h('small', { class: 'muted' }, t('ilk {shown} / {total}', { shown: top.length, total: items.length })) : ''),
        top.length ? top.map((i) => h('button', {
          class: `chg-bar${activeKey && i.key === activeKey ? ' active' : ''}`, type: 'button', title: `${i.label}: ${valueOf(i)}${subOf ? ` (${subOf(i)})` : ''}`,
          onclick: () => onPick(i),
        }, h('span', { class: 'chg-bar-label' }, i.label),
        h('span', { class: 'chg-bar-track' }, h('i', { style: `width:${(valueOf(i) / max) * 100}%` })),
        h('span', { class: 'chg-bar-count' }, n(valueOf(i))))) : h('p', { class: 'muted small' }, '—'));
    }

    function renderSummary(meta, audit) {
      const s = summarize(meta, audit);
      summaryHost.replaceChildren(
        h('div', { class: 'stats chg-stats' },
          stat(n(s.metadata), t('Metadata bileşeni'), { active: state.tab === 'metadata', onClick: () => { state.tab = 'metadata'; render(); } }),
          stat(n(s.created), t('Yeni oluşturulan'), { tone: s.created ? 'ok' : '' }),
          stat(n(s.modified), t('Değiştirilen')),
          stat(n(s.audit), t('Audit Trail kaydı'), { active: state.tab === 'audit', onClick: () => { state.tab = 'audit'; render(); } }),
          stat(n(s.loginAs), t('Login-as / başkası adına'), { tone: s.loginAs ? 'warn' : '' }),
          stat(n(s.users), t('Kullanıcı'))),
        h('div', { class: 'chg-bars-grid' },
          bars(t('Türe göre (metadata)'), groupByType(meta), state.type, (i) => setType(i.key)),
          bars(t('Kullanıcıya göre'), groupByUser(meta, audit), state.user ? id15(state.user) : '', (i) => (i.id ? setUser(i.id) : null),
            (i) => i.count, (i) => t('{metadata} metadata, {audit} audit', { metadata: i.metadata, audit: i.audit })),
          bars(t('Audit Trail bölümleri'), groupBySection(audit), state.section, (i) => setSection(i.key))));
    }

    function renderNotices() {
      const notes = [];
      if (state.errors.length) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, t('Bazı türler okunamadı: ')), state.errors.map((e) => `${t(e.type)} (${e.message})`).join(' · '))));
      }
      if (state.truncated.length) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, t('Liste kısaltıldı: ')), t('{types} için yalnızca en yeni 500 bileşen gösteriliyor. Aralığı daraltın.', { types: state.truncated.map((x) => t(x)).join(', ') }))));
      }
      if (state.auditError) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, t('Setup Audit Trail okunamadı: ')), state.auditError.message)));
      }
      if (state.auditTruncated) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, t('Audit Trail kısaltıldı: ')), t('En yeni {n} kayıt yüklendi. Daha eski kayıtlar için aralığı daraltın veya Audit Trail modülünü kullanın.', { n: n(state.audit.length) }))));
      }
      if (state.bounds && Date.now() - state.bounds.from.getTime() > AUDIT_RETENTION_DAYS * DAY) {
        notes.push(h('div', { class: 'callout' }, t('Salesforce Setup Audit Trail kayıtlarını {days} gün saklar; daha eski günler için yalnızca metadata tarihleri vardır.', { days: AUDIT_RETENTION_DAYS })));
      }
      if (state.user && state.meta.some((i) => !i.byId)) {
        notes.push(h('div', { class: 'callout' }, t('Lightning sayfalarında (FlexiPage) değiştiren bilgisi yok; kullanıcı filtresi açıkken listelenmezler.')));
      }
      noticeHost.replaceChildren(...notes);
    }

    function renderMeta(items) {
      if (!items.length) {
        return emptyState('history', state.meta.length ? t('Filtreye uyan bileşen yok') : t('Bu aralıkta değişen metadata yok'),
          state.meta.length ? t('Arama, tür veya kullanıcı filtresini değiştirin.') : t('Tarih aralığını genişletin veya "Yönetilen paketleri gizle" seçeneğini kapatın.'));
      }
      const groups = groupByType(items);
      return h('div', { class: 'chg-groups' },
        h('p', { class: 'muted small chg-source' }, icon('code', 14),
          ` ${t('Kaynak: bileşenlerin LastModifiedDate alanı. Her bileşen bir kez listelenir; "Son değiştiren" aralıktaki son değişikliği yapandır. Flow\'larda en yeni sürümün tarihi de sayılır.')}`),
        groups.map((g) => h('section', { class: 'chg-group' },
          h('div', { class: 'chg-group-head' },
            h('h3', {}, g.label), h('span', { class: 'seg-count' }, n(g.count)),
            g.created ? pill(t('{n} yeni', { n: g.created }), 'ok') : '', g.modified ? pill(t('{n} değişen', { n: g.modified }), '') : ''),
          dataTable({
            rows: g.items,
            pageSize: 100,
            columns: [
              { key: 'name', label: t('Ad'), render: (r) => h('div', { class: 'cell-2' },
                h('span', { class: 'mono chg-name' }, r.name),
                r.namespace ? h('small', { class: 'muted' }, t('paket: {ns}', { ns: r.namespace })) : '') },
              { key: 'isNew', label: t('Durum'), value: (r) => (r.isNew ? t('Yeni') : t('Değişti')), render: (r) => (r.isNew ? pill(t('Yeni'), 'ok') : pill(t('Değişti'), 'info')) },
              { key: 'by', label: t('Son değiştiren'), render: (r) => (r.byId
                ? h('button', { class: 'linkish chg-link', type: 'button', title: t('Bu kullanıcıya göre filtrele'), onclick: () => setUser(r.byId) }, r.by ?? r.byId)
                : h('span', { class: 'muted' }, r.by ?? '—')) },
              { key: 'modified', label: t('Tarih'), class: 'nowrap', render: (r) => h('span', { title: r.created ? t('Oluşturma: {date}', { date: formatDate(r.created) }) : '' }, formatDate(r.modified)) },
              { key: 'links', label: '', value: () => '', class: 'nowrap', render: (r) => h('div', { class: 'row nowrap chg-links' },
                toolkitLinks(r).map((l) => h('a', { class: 'icon-btn', href: l.hash, title: l.label, 'aria-label': l.label }, icon(l.icon, 15))),
                h('a', { class: 'icon-btn', href: ctx.client.orgUrl(setupPath(r)), target: '_blank', rel: 'noopener', title: t('Setup\'ta aç'), 'aria-label': t('Setup\'ta aç') }, icon('external', 15))) },
            ],
          }))));
    }

    function renderAudit(items) {
      if (state.auditError) return h('div', { class: 'card-pad' }, errorBox(state.auditError, load));
      if (!items.length) {
        return emptyState('clock', state.audit.length ? t('Filtreye uyan kayıt yok') : t('Bu aralıkta Audit Trail kaydı yok'),
          state.audit.length ? t('Arama, bölüm veya kullanıcı filtresini değiştirin.') : t('Tarih aralığını genişletin.'));
      }
      const groups = groupBySection(items);
      const openAll = groups.length <= 3;
      return h('div', { class: 'chg-groups' },
        h('p', { class: 'muted small chg-source' }, icon('clock', 14),
          ` ${t('Kaynak: Setup Audit Trail (kullanıcı, yetki, login-as ve diğer Setup değişiklikleri).')} `, h('a', { href: '#/auditTrail' }, t('Tüm kayıtlar Audit Trail modülünde.'))),
        groups.map((g, i) => h('details', { class: 'chg-section', open: openAll || i < 2 || state.section === g.key },
          h('summary', {}, h('strong', {}, g.label), h('span', { class: 'seg-count' }, n(g.count)),
            g.loginAs ? pill(t('{n} login-as', { n: g.loginAs }), 'warn') : ''),
          dataTable({
            rows: g.items,
            pageSize: 50,
            rowClass: (r) => (r.kind ? `chg-${r.kind}` : ''),
            columns: [
              { key: 'modified', label: t('Tarih'), class: 'nowrap', render: (r) => formatDate(r.modified) },
              { key: 'by', label: t('Kullanıcı'), render: (r) => h('div', { class: 'cell-2' },
                r.byId ? h('button', { class: 'linkish chg-link', type: 'button', title: t('Bu kullanıcıya göre filtrele'), onclick: () => setUser(r.byId) }, r.by) : r.by,
                r.delegate ? h('small', { class: 'muted' }, t('Temsilci: {name}', { name: r.delegate })) : '') },
              { key: 'display', label: t('Değişiklik'), render: (r) => h('div', { class: 'cell-2 chg-display' },
                h('span', {}, r.display), h('small', { class: 'mono muted' }, [r.action, r.namespace ? t('paket: {ns}', { ns: r.namespace }) : ''].filter(Boolean).join(' · '))) },
              { key: 'kind', label: '', render: (r) => (KIND[r.kind] ? pill(t(KIND[r.kind].label), KIND[r.kind].tone) : '') },
            ],
          }))));
    }

    // --- Export ----------------------------------------------------------------------------------
    const stamp = () => new Date().toISOString().slice(0, 10);
    const userLabel = () => (state.user ? groupByUser(state.meta, state.audit).find((u) => u.key === id15(state.user))?.label ?? state.user : '');

    function exportCsv() {
      const rows = csvRows(visibleMeta(), visibleAudit());
      if (rows.length) downloadText(`degisiklik-ozeti-${stamp()}.csv`, toDelimited(csvColumns(), rows));
    }

    function markdown() {
      const notes = [];
      if (state.type || state.section || state.q) {
        const parts = [
          state.type ? t('tür {type}', { type: typeName(state.type) }) : '',
          state.section ? t('bölüm {section}', { section: state.section }) : '',
          state.q ? t('arama "{q}"', { q: state.q }) : '',
        ];
        notes.push(t('Filtre: {filters}.', { filters: parts.filter(Boolean).join(', ') }));
      }
      if (state.truncated.length) notes.push(t('Kısaltılan türler (en yeni 500): {types}.', { types: state.truncated.map((x) => t(x)).join(', ') }));
      if (state.auditTruncated) notes.push(t('Audit Trail en yeni {n} kayıtla sınırlandı.', { n: state.audit.length }));
      return buildMarkdown({ orgName, host: ctx.client.apiHost, range: state.bounds, userLabel: userLabel(), meta: visibleMeta(), audit: visibleAudit(), notes });
    }

    async function exportMarkdown(download) {
      const md = markdown();
      if (download) downloadText(`degisiklik-ozeti-${stamp()}.md`, md, 'text/markdown');
      else await copyText(md, t('Markdown raporu panoya kopyalandı')).catch((err) => toast(err.message, 'error'));
    }

    function exportPackage() {
      const { xml, count, skipped } = buildPackageXml(visibleMeta());
      if (!count) { toast(t('package.xml için uygun bileşen yok'), 'error'); return; }
      downloadText(`package-${stamp()}.xml`, xml, 'application/xml');
      toast(skipped.length
        ? t('{count} bileşen; {skipped} bileşen adla dağıtılamadığı için atlandı', { count, skipped: skipped.length })
        : t('{count} bileşen package.xml\'e yazıldı', { count }));
    }

    renderUserPicker();
    setExportsEnabled(false);
    load();
    return () => { seq++; };
  },
};
