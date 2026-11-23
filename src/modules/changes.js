import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, errorBox, loading, pill, toggle, downloadText, emptyState, combobox, stat, toast, copyText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import {
  PRESET_DAYS, AUDIT_RETENTION_DAYS, changeRange, rangeLabel, scanMetadata, loadAudit, auditItem, filterMeta, filterAuditItems,
  groupByType, groupBySection, groupByUser, summarize, setupPath, toolkitLinks, CSV_COLUMNS, csvRows, buildPackageXml, buildMarkdown, id15,
} from '../lib/changes.js';

const RANGE_OPTIONS = [...PRESET_DAYS.map((d) => ({ value: String(d), label: d === 1 ? 'Son 1 gün' : `${d} gün` })), { value: 'custom', label: 'Özel' }];
const KIND = { login: { label: 'Login-as', tone: 'warn' }, delegate: { label: 'Başkası adına', tone: 'info' } };
const DAY = 86400000;
const n = (x) => x.toLocaleString('tr-TR');

export default {
  id: 'changes',
  title: 'Değişiklik Özeti',
  icon: 'history',
  description: "Son N günde org'da ne değişti: metadata, yetkiler, flow'lar; rapor olarak dışa aktarın.",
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
    const fromInput = h('input', { type: 'date', class: 'input', value: state.from, title: 'Başlangıç', onchange: (e) => { state.from = e.target.value; load(); } });
    const toInput = h('input', { type: 'date', class: 'input', value: state.to, title: 'Bitiş (dahil)', onchange: (e) => { state.to = e.target.value; load(); } });
    const customHost = h('div', { class: 'row nowrap chg-custom' }, fromInput, h('span', { class: 'muted' }, '–'), toInput);
    const syncCustom = () => { customHost.hidden = state.range !== 'custom'; };
    syncCustom();
    const rangeText = h('span', { class: 'muted small chg-range' });
    const userHost = h('div', { class: 'row nowrap chg-user' });
    const summaryHost = h('div', { class: 'chg-summary' });
    const noticeHost = h('div', { class: 'stack chg-notices' });
    const tabsHost = h('div', {});
    const filterChips = h('div', { class: 'row chg-chips' });
    const bodyHost = h('div', {}, loading('Değişiklikler alınıyor…'));

    const exportBtns = [
      button('CSV', { iconName: 'download', title: 'Görünen kayıtları CSV olarak indir', onClick: () => exportCsv() }),
      button('Markdown', { iconName: 'copy', title: 'Okunabilir raporu (sprint / sürüm notu) panoya kopyala', onClick: () => exportMarkdown(false) }),
      button('.md', { iconName: 'download', title: 'Markdown raporunu indir', onClick: () => exportMarkdown(true) }),
      button('package.xml', { iconName: 'code', title: 'Görünen metadata bileşenlerini package.xml olarak indir', onClick: () => exportPackage() }),
    ];
    const setExportsEnabled = (on) => exportBtns.forEach((b) => { b.disabled = !on; });

    el.append(h('div', { class: 'stack chg-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head chg-filters' },
          h('div', { class: 'row' },
            segmented(RANGE_OPTIONS, state.range, (v) => { state.range = v; syncCustom(); if (v !== 'custom' || state.from || state.to) load(); }),
            customHost, rangeText),
          h('div', { class: 'row nowrap' }, button('', { iconName: 'history', title: 'Yenile', onClick: () => load() }))),
        h('div', { class: 'card-head chg-filters' },
          h('div', { class: 'row' }, userHost,
            toggle('Yönetilen paketleri gizle', state.hideManaged, (v) => { state.hideManaged = v; load(); })),
          h('div', { class: 'row chg-exports' }, exportBtns)),
        summaryHost),
      noticeHost,
      h('div', { class: 'card' },
        h('div', { class: 'card-head chg-filters' },
          h('div', { class: 'row' }, tabsHost,
            searchInput('Ad, tür, kullanıcı, açıklama…', (v) => { state.q = v; render(); }, { value: state.q }),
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
        bodyHost.replaceChildren(emptyState('calendar', 'Tarih aralığı seçin', 'Başlangıç ve bitiş günlerini girin (bitiş dahil).'));
        return;
      }
      bodyHost.replaceChildren(loading('Metadata bileşenleri ve Setup Audit Trail taranıyor…'));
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
        .map((u) => ({ value: u.id, label: u.label, sub: `${n(u.metadata)} metadata · ${n(u.audit)} audit` }));
      const box = combobox({ items, value: state.user, placeholder: 'Değiştiren kullanıcı…', onSelect: (u) => { state.user = u.value; render(); } });
      const current = items.find((i) => id15(i.value) === id15(state.user));
      if (state.user) box.querySelector('input').value = current?.label ?? state.user;
      userHost.replaceChildren(box, state.user
        ? h('button', { class: 'icon-btn', type: 'button', title: 'Kullanıcı filtresini kaldır', onclick: () => { state.user = ''; render(); } }, icon('close', 14)) : '');
    }

    function renderChips() {
      const chip = (label, onClear) => h('span', { class: 'chip-static' }, label,
        h('button', { class: 'icon-btn', type: 'button', title: 'Filtreyi kaldır', onclick: onClear }, icon('close', 12)));
      const typeLabel = state.meta.find((i) => i.prefix === state.type)?.type ?? state.type;
      filterChips.replaceChildren(
        state.type ? chip(`Tür: ${typeLabel}`, () => { state.type = ''; render(); }) : '',
        state.section ? chip(`Bölüm: ${state.section === '-' ? '(bölümsüz)' : state.section}`, () => { state.section = ''; render(); }) : '');
    }

    function bars(title, items, activeKey, onPick, valueOf = (i) => i.count, subOf = null) {
      const top = items.slice(0, 7);
      const max = Math.max(1, ...top.map(valueOf));
      return h('div', { class: 'chg-bars' },
        h('div', { class: 'chg-bars-head' }, h('strong', {}, title), items.length > top.length ? h('small', { class: 'muted' }, `ilk ${top.length} / ${items.length}`) : ''),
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
          stat(n(s.metadata), 'Metadata bileşeni', { active: state.tab === 'metadata', onClick: () => { state.tab = 'metadata'; render(); } }),
          stat(n(s.created), 'Yeni oluşturulan', { tone: s.created ? 'ok' : '' }),
          stat(n(s.modified), 'Değiştirilen'),
          stat(n(s.audit), 'Audit Trail kaydı', { active: state.tab === 'audit', onClick: () => { state.tab = 'audit'; render(); } }),
          stat(n(s.loginAs), 'Login-as / başkası adına', { tone: s.loginAs ? 'warn' : '' }),
          stat(n(s.users), 'Kullanıcı')),
        h('div', { class: 'chg-bars-grid' },
          bars('Türe göre (metadata)', groupByType(meta), state.type, (i) => setType(i.key)),
          bars('Kullanıcıya göre', groupByUser(meta, audit), state.user ? id15(state.user) : '', (i) => (i.id ? setUser(i.id) : null),
            (i) => i.count, (i) => `${i.metadata} metadata, ${i.audit} audit`),
          bars('Audit Trail bölümleri', groupBySection(audit), state.section, (i) => setSection(i.key))));
    }

    function renderNotices() {
      const notes = [];
      if (state.errors.length) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, 'Bazı türler okunamadı: '), state.errors.map((e) => `${e.type} (${e.message})`).join(' · '))));
      }
      if (state.truncated.length) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, 'Liste kısaltıldı: '), `${state.truncated.join(', ')} için yalnızca en yeni 500 bileşen gösteriliyor. Aralığı daraltın.`)));
      }
      if (state.auditError) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, 'Setup Audit Trail okunamadı: '), state.auditError.message)));
      }
      if (state.auditTruncated) {
        notes.push(h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {},
          h('strong', {}, 'Audit Trail kısaltıldı: '), `En yeni ${n(state.audit.length)} kayıt yüklendi. Daha eski kayıtlar için aralığı daraltın veya Audit Trail modülünü kullanın.`)));
      }
      if (state.bounds && Date.now() - state.bounds.from.getTime() > AUDIT_RETENTION_DAYS * DAY) {
        notes.push(h('div', { class: 'callout' }, `Salesforce Setup Audit Trail kayıtlarını ${AUDIT_RETENTION_DAYS} gün saklar; daha eski günler için yalnızca metadata tarihleri vardır.`));
      }
      if (state.user && state.meta.some((i) => !i.byId)) {
        notes.push(h('div', { class: 'callout' }, 'Lightning sayfalarında (FlexiPage) değiştiren bilgisi yok; kullanıcı filtresi açıkken listelenmezler.'));
      }
      noticeHost.replaceChildren(...notes);
    }

    function renderMeta(items) {
      if (!items.length) {
        return emptyState('history', state.meta.length ? 'Filtreye uyan bileşen yok' : 'Bu aralıkta değişen metadata yok',
          state.meta.length ? 'Arama, tür veya kullanıcı filtresini değiştirin.' : 'Tarih aralığını genişletin veya "Yönetilen paketleri gizle" seçeneğini kapatın.');
      }
      const groups = groupByType(items);
      return h('div', { class: 'chg-groups' },
        h('p', { class: 'muted small chg-source' }, icon('code', 14),
          ' Kaynak: bileşenlerin LastModifiedDate alanı. Her bileşen bir kez listelenir; "Son değiştiren" aralıktaki son değişikliği yapandır. Flow\'larda en yeni sürümün tarihi de sayılır.'),
        groups.map((g) => h('section', { class: 'chg-group' },
          h('div', { class: 'chg-group-head' },
            h('h3', {}, g.label), h('span', { class: 'seg-count' }, n(g.count)),
            g.created ? pill(`${g.created} yeni`, 'ok') : '', g.modified ? pill(`${g.modified} değişen`, '') : ''),
          dataTable({
            rows: g.items,
            pageSize: 100,
            columns: [
              { key: 'name', label: 'Ad', render: (r) => h('div', { class: 'cell-2' },
                h('span', { class: 'mono chg-name' }, r.name),
                r.namespace ? h('small', { class: 'muted' }, `paket: ${r.namespace}`) : '') },
              { key: 'isNew', label: 'Durum', value: (r) => (r.isNew ? 'Yeni' : 'Değişti'), render: (r) => (r.isNew ? pill('Yeni', 'ok') : pill('Değişti', 'info')) },
              { key: 'by', label: 'Son değiştiren', render: (r) => (r.byId
                ? h('button', { class: 'linkish chg-link', type: 'button', title: 'Bu kullanıcıya göre filtrele', onclick: () => setUser(r.byId) }, r.by ?? r.byId)
                : h('span', { class: 'muted' }, r.by ?? '—')) },
              { key: 'modified', label: 'Tarih', class: 'nowrap', render: (r) => h('span', { title: r.created ? `Oluşturma: ${formatDate(r.created)}` : '' }, formatDate(r.modified)) },
              { key: 'links', label: '', value: () => '', class: 'nowrap', render: (r) => h('div', { class: 'row nowrap chg-links' },
                toolkitLinks(r).map((l) => h('a', { class: 'icon-btn', href: l.hash, title: l.label, 'aria-label': l.label }, icon(l.icon, 15))),
                h('a', { class: 'icon-btn', href: ctx.client.orgUrl(setupPath(r)), target: '_blank', rel: 'noopener', title: 'Setup\'ta aç', 'aria-label': 'Setup\'ta aç' }, icon('external', 15))) },
            ],
          }))));
    }

    function renderAudit(items) {
      if (state.auditError) return h('div', { class: 'card-pad' }, errorBox(state.auditError, load));
      if (!items.length) {
        return emptyState('clock', state.audit.length ? 'Filtreye uyan kayıt yok' : 'Bu aralıkta Audit Trail kaydı yok',
          state.audit.length ? 'Arama, bölüm veya kullanıcı filtresini değiştirin.' : 'Tarih aralığını genişletin.');
      }
      const groups = groupBySection(items);
      const openAll = groups.length <= 3;
      return h('div', { class: 'chg-groups' },
        h('p', { class: 'muted small chg-source' }, icon('clock', 14),
          ' Kaynak: Setup Audit Trail (kullanıcı, yetki, login-as ve diğer Setup değişiklikleri). Tüm kayıtlar ', h('a', { href: '#/auditTrail' }, 'Audit Trail'), ' modülünde.'),
        groups.map((g, i) => h('details', { class: 'chg-section', open: openAll || i < 2 || state.section === g.key },
          h('summary', {}, h('strong', {}, g.label), h('span', { class: 'seg-count' }, n(g.count)),
            g.loginAs ? pill(`${g.loginAs} login-as`, 'warn') : ''),
          dataTable({
            rows: g.items,
            pageSize: 50,
            rowClass: (r) => (r.kind ? `chg-${r.kind}` : ''),
            columns: [
              { key: 'modified', label: 'Tarih', class: 'nowrap', render: (r) => formatDate(r.modified) },
              { key: 'by', label: 'Kullanıcı', render: (r) => h('div', { class: 'cell-2' },
                r.byId ? h('button', { class: 'linkish chg-link', type: 'button', title: 'Bu kullanıcıya göre filtrele', onclick: () => setUser(r.byId) }, r.by) : r.by,
                r.delegate ? h('small', { class: 'muted' }, `Temsilci: ${r.delegate}`) : '') },
              { key: 'display', label: 'Değişiklik', render: (r) => h('div', { class: 'cell-2 chg-display' },
                h('span', {}, r.display), h('small', { class: 'mono muted' }, [r.action, r.namespace ? `paket: ${r.namespace}` : ''].filter(Boolean).join(' · '))) },
              { key: 'kind', label: '', render: (r) => (KIND[r.kind] ? pill(KIND[r.kind].label, KIND[r.kind].tone) : '') },
            ],
          }))));
    }

    // --- Export ----------------------------------------------------------------------------------
    const stamp = () => new Date().toISOString().slice(0, 10);
    const userLabel = () => (state.user ? groupByUser(state.meta, state.audit).find((u) => u.key === id15(state.user))?.label ?? state.user : '');

    function exportCsv() {
      const rows = csvRows(visibleMeta(), visibleAudit());
      if (rows.length) downloadText(`degisiklik-ozeti-${stamp()}.csv`, toDelimited(CSV_COLUMNS, rows));
    }

    function markdown() {
      const notes = [];
      if (state.type || state.section || state.q) notes.push(`Filtre: ${[state.type ? `tür ${state.meta.find((i) => i.prefix === state.type)?.type ?? state.type}` : '', state.section ? `bölüm ${state.section}` : '', state.q ? `arama "${state.q}"` : ''].filter(Boolean).join(', ')}.`);
      if (state.truncated.length) notes.push(`Kısaltılan türler (en yeni 500): ${state.truncated.join(', ')}.`);
      if (state.auditTruncated) notes.push(`Audit Trail en yeni ${state.audit.length} kayıtla sınırlandı.`);
      return buildMarkdown({ orgName, host: ctx.client.apiHost, range: state.bounds, userLabel: userLabel(), meta: visibleMeta(), audit: visibleAudit(), notes });
    }

    async function exportMarkdown(download) {
      const md = markdown();
      if (download) downloadText(`degisiklik-ozeti-${stamp()}.md`, md, 'text/markdown');
      else await copyText(md, 'Markdown raporu panoya kopyalandı').catch((err) => toast(err.message, 'error'));
    }

    function exportPackage() {
      const { xml, count, skipped } = buildPackageXml(visibleMeta());
      if (!count) { toast('package.xml için uygun bileşen yok', 'error'); return; }
      downloadText(`package-${stamp()}.xml`, xml, 'application/xml');
      toast(skipped.length ? `${count} bileşen; ${skipped.length} bileşen adla dağıtılamadığı için atlandı` : `${count} bileşen package.xml'e yazıldı`);
    }

    renderUserPicker();
    setExportsEnabled(false);
    load();
    return () => { seq++; };
  },
};
