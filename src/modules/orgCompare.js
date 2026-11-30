import { h, formatDate } from '../ui/dom.js';
import { button, orgSelect, segmented, searchInput, stat, errorBox, emptyState, loading, pill, drawer, toggle } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { COMPARE_TYPES, mergeInventory, countStatuses } from '../lib/orgCompare.js';
import { diffValues, normalize } from '../lib/flowDiff.js';
import { diffLines, withContext } from '../lib/textDiff.js';
import { mapLimit } from '../lib/sfApi.js';
import { t, tk } from '../i18n/index.js';

const STATUS = {
  pending: { label: tk('Kontrol ediliyor'), tone: '' },
  same: { label: tk('Aynı'), tone: 'ok' },
  different: { label: tk('Farklı'), tone: 'warn' },
  onlyA: { label: tk('Sadece A\'da'), tone: 'danger' },
  onlyB: { label: tk('Sadece B\'de'), tone: 'info' },
  error: { label: tk('Hata'), tone: 'danger' },
};

export default {
  id: 'orgCompare',
  title: tk('Org Karşılaştırma'),
  icon: 'compare',
  description: tk('İki org arasında Flow, Apex, Validation Rule, profil ve permission set farklarını bulun.'),
  async mount(el, ctx) {
    const orgs = await ctx.loadOrgs();
    if (orgs.length < 2) {
      el.append(h('div', { class: 'card' }, emptyState('compare', t('İkinci bir org gerekli'),
        t('Karşılaştırma için bu tarayıcıda en az iki Salesforce org\'una giriş yapmış olmalısınız (ör. sandbox ve prod).'))));
      return;
    }
    const p = ctx.params;
    const state = {
      a: p.get('a') ?? ctx.session.apiHost,
      b: p.get('b') ?? orgs.find((o) => o.apiHost !== (p.get('a') ?? ctx.session.apiHost)).apiHost,
      type: COMPARE_TYPES[p.get('type')] ? p.get('type') : 'flow',
      rows: [],
      // q comes from the change set page's "Fark" link, which points at one component.
      filter: p.get('q') ? 'all' : 'changed',
      q: (p.get('q') ?? '').toLowerCase(),
      run: 0,
    };
    let alive = true;

    // Show the My Domain prefix too when two orgs share a name (common for sandboxes).
    const orgLabel = (host) => {
      const name = orgs.find((o) => o.apiHost === host)?.org?.Name ?? host;
      const twins = orgs.filter((o) => o.org?.Name === name).length > 1;
      return twins ? `${name} (${host.split('.')[0]})` : name;
    };
    const controls = h('div', {});
    const results = h('div', {});
    el.append(h('div', { class: 'stack' }, h('div', { class: 'card' }, controls), results));
    renderControls();
    if (p.get('run') === '1') compare();
    else results.replaceChildren(h('div', { class: 'card' }, emptyState('compare', t('Karşılaştırmaya hazır'),
      t('İki org ve bir metadata tipi seçip "Karşılaştır"a basın.'))));

    function renderControls() {
      const side = (key, letter) => h('div', { class: 'org-side' },
        h('span', { class: `letter l${letter === 'A' ? 0 : 1}` }, letter),
        orgSelect(orgs, state[key], (v) => { state[key] = v; renderControls(); }));
      controls.replaceChildren(
        h('div', { class: 'card-pad stack' },
          h('div', { class: 'org-pair' },
            side('a', 'A'),
            button('', { iconName: 'swap', title: t('Org\'ların yerini değiştir'), onClick: () => { [state.a, state.b] = [state.b, state.a]; renderControls(); } }),
            side('b', 'B')),
          h('div', { class: 'row' },
            segmented(Object.entries(COMPARE_TYPES).map(([value, ct]) => ({ value, label: t(ct.label) })), state.type, (v) => { state.type = v; }),
            h('span', { class: 'spacer' }),
            button(t('Karşılaştır'), { kind: 'primary', iconName: 'compare', onClick: () => compare(), disabled: state.a === state.b }))),
        state.a === state.b ? h('p', { class: 'muted card-pad' }, t('İki farklı org seçin.')) : '');
    }

    async function compare() {
      const run = ++state.run;
      ctx.setParams({ a: state.a, b: state.b, type: state.type, run: '1' });
      const type = COMPARE_TYPES[state.type];
      const ca = ctx.clientFor(state.a);
      const cb = ctx.clientFor(state.b);
      results.replaceChildren(h('div', { class: 'card' }, loading(t('{type} listeleri iki org\'dan alınıyor…', { type: t(type.label) }))));
      try {
        const [la, lb] = await Promise.all([type.list(ca), type.list(cb)]);
        if (run !== state.run || !alive) return;
        state.rows = mergeInventory(la, lb);
        renderResults();
        const pending = state.rows.filter((r) => r.status === 'pending');
        await mapLimit(pending, 4, async (row) => {
          if (run !== state.run || !alive) return;
          try {
            const [x, y] = await Promise.all([type.content(ca, row.a), type.content(cb, row.b)]);
            row.status = type.same(x, y) ? 'same' : 'different';
          } catch (err) {
            row.status = 'error';
            row.error = err.message;
          }
          if (run === state.run) scheduleRender();
        });
      } catch (err) {
        if (run === state.run) results.replaceChildren(errorBox(err, compare));
      }
    }

    let renderQueued = false;
    function scheduleRender() {
      if (renderQueued) return;
      renderQueued = true;
      setTimeout(() => { renderQueued = false; if (alive) renderResults(); }, 250);
    }

    function renderResults() {
      const counts = countStatuses(state.rows);
      const done = state.rows.length - counts.pending;
      const type = COMPARE_TYPES[state.type];
      const filterBtn = (key, value, label, tone) => stat(value, label, {
        tone, active: state.filter === key,
        onClick: () => { state.filter = state.filter === key ? 'all' : key; renderResults(); },
      });
      const rows = state.rows.filter((r) => {
        if (state.filter === 'changed' && !['different', 'onlyA', 'onlyB', 'error'].includes(r.status)) return false;
        if (!['all', 'changed'].includes(state.filter) && r.status !== state.filter) return false;
        return !state.q || `${r.key} ${r.label}`.toLowerCase().includes(state.q);
      });

      const sideCell = (item) => (item
        ? h('div', { class: 'cell-2' }, h('span', {}, item.extra || ''), h('small', { class: 'muted' }, [item.modified ? formatDate(item.modified) : '', item.by].filter(Boolean).join(' · ')))
        : h('span', { class: 'none' }, '—'));

      const header = h('div', { class: 'stack' },
        h('div', { class: 'stats' },
          filterBtn('changed', counts.different + counts.onlyA + counts.onlyB, t('Toplam fark'), 'warn'),
          filterBtn('different', counts.different, t('İçeriği farklı'), 'warn'),
          filterBtn('onlyA', counts.onlyA, t('Sadece A\'da var'), 'danger'),
          filterBtn('onlyB', counts.onlyB, t('Sadece B\'de var'), 'info'),
          filterBtn('same', counts.same, t('Aynı'), 'ok')),
        counts.pending ? h('div', { class: 'row' },
          h('div', { class: 'progress grow' }, h('i', { style: `width:${(done / state.rows.length) * 100}%` })),
          h('span', { class: 'muted small' }, t('{done} / {total} içerik karşılaştırıldı', { done, total: state.rows.length }))) : null);

      const tableHost = h('div', {}, rows.length ? dataTable({
        rows,
        onRowClick: openDetail,
        rowClass: (r) => `st-${r.status}`,
        columns: [
          { key: 'label', label: t(type.label), render: (r) => h('div', { class: 'cell-2' }, h('strong', {}, r.label), r.key !== r.label ? h('small', { class: 'mono muted' }, r.key) : null) },
          { key: 'status', label: t('Durum'), value: (r) => t(STATUS[r.status].label),
            render: (r) => (r.status === 'pending' ? h('span', { class: 'row small muted' }, h('span', { class: 'spinner sm' }), t('Kontrol')) : pill(t(STATUS[r.status].label), STATUS[r.status].tone)) },
          { key: 'a', label: `A · ${orgLabel(state.a)}`, value: (r) => r.a?.modified, render: (r) => sideCell(r.a) },
          { key: 'b', label: `B · ${orgLabel(state.b)}`, value: (r) => r.b?.modified, render: (r) => sideCell(r.b) },
        ],
      }) : emptyState(state.filter === 'changed' && !counts.pending ? 'check' : 'search',
        state.filter === 'changed' && !counts.pending && !state.q ? t('Fark yok') : t('Eşleşen kayıt yok'),
        state.filter === 'changed' && !counts.pending && !state.q ? t('{n} {type} iki org\'da da aynı.', { n: state.rows.length, type: t(type.label).toLowerCase() }) : t('Filtreyi veya aramayı değiştirin.')));

      const search = searchInput(t('Ada göre ara…'), (v) => { state.q = v.toLowerCase(); renderResults(); }, { value: state.q });
      results.replaceChildren(h('div', { class: 'stack' }, header,
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, search, h('span', { class: 'muted small' }, t('Detay için satıra tıklayın'))),
          tableHost)));
      if (state.q) {
        const input = search.querySelector('input');
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }

    async function openDetail(row) {
      const ca = ctx.clientFor(state.a);
      const cb = ctx.clientFor(state.b);
      const type = COMPARE_TYPES[state.type];
      if (state.type === 'flow' && row.a && row.b) {
        ctx.navigate('flowDiff', { aOrg: state.a, aId: row.a.versionId, bOrg: state.b, bId: row.b.versionId });
        return;
      }
      if ((state.type === 'permissionSet' || state.type === 'profile') && row.a && row.b) {
        ctx.navigate('perms', { c: `${state.a}|${row.a.id},${state.b}|${row.b.id}` });
        return;
      }
      const subtitle = `${t(STATUS[row.status].label)} · A: ${orgLabel(state.a)} · B: ${orgLabel(state.b)}`;
      const body = h('div', {}, loading());
      drawer(row.label, subtitle, body, { wide: state.type.startsWith('apex') });
      try {
        const [x, y] = await Promise.all([row.a ? type.content(ca, row.a) : null, row.b ? type.content(cb, row.b) : null]);
        if (state.type.startsWith('apex') && (!row.a || !row.b)) body.replaceChildren(codeView(x ?? y ?? '', row.a ? 'A' : 'B'));
        else if (state.type.startsWith('apex')) body.replaceChildren(codeDiff(x ?? '', y ?? ''));
        else if (state.type === 'validationRule') body.replaceChildren(propDiff(x, y));
        else body.replaceChildren(h('p', { class: 'muted' }, row.a ? t('Bu öğe yalnızca A org\'unda var.') : t('Bu öğe yalnızca B org\'unda var.')));
      } catch (err) {
        body.replaceChildren(errorBox(err));
      }
    }

    function codeDiff(a, b) {
      const lines = diffLines(a, b);
      const added = lines.filter((l) => l.op === 'add').length;
      const removed = lines.filter((l) => l.op === 'del').length;
      const host = h('div', {});
      const draw = (full) => {
        const shown = full ? lines : withContext(lines, 3);
        host.replaceChildren(h('div', { class: 'codediff' }, h('table', {}, h('tbody', {}, shown.map((l) => (l.op === 'skip'
          ? h('tr', { class: 'skip' }, h('td', { colSpan: 4 }, t('⋯ {n} değişmeyen satır', { n: l.count })))
          : h('tr', { class: l.op }, h('td', { class: 'ln' }, l.a ?? ''), h('td', { class: 'ln' }, l.b ?? ''), h('td', { class: 'sign' }), h('td', {}, l.text))))))));
      };
      draw(false);
      return h('div', { class: 'stack' },
        h('div', { class: 'row' }, pill(t('+{n} satır', { n: added }), 'ok'), pill(t('−{n} satır', { n: removed }), 'danger'),
          h('span', { class: 'spacer' }), toggle(t('Tüm dosyayı göster'), false, draw)),
        added + removed ? host : emptyState('check', t('Kod aynı'), t('Yalnızca boşluk veya satır sonu farkı var.')));
    }

    function codeView(text, letter) {
      const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
      return h('div', { class: 'stack' },
        h('p', { class: 'muted' }, t('Bu sınıf yalnızca {letter} org\'unda ({org}) var.', { letter, org: orgLabel(letter === 'A' ? state.a : state.b) })),
        h('div', { class: 'codediff' }, h('table', {}, h('tbody', {}, lines.map((l, i) =>
          h('tr', {}, h('td', { class: 'ln' }, i + 1), h('td', {}, l)))))));
    }

    function propDiff(a, b) {
      const changes = diffValues(normalize(a), normalize(b));
      if (!changes.length) return emptyState('check', t('Fark yok'));
      return h('table', { class: 'changes' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Özellik')), h('th', {}, `A · ${orgLabel(state.a)}`), h('th', {}, `B · ${orgLabel(state.b)}`))),
        h('tbody', {}, changes.map((c) => h('tr', {},
          h('td', { class: 'prop', title: c.path }, c.label),
          h('td', { class: `val before ${c.before === undefined ? 'empty' : 'has'}` }, c.before === undefined ? '—' : String(c.before)),
          h('td', { class: `val after ${c.after === undefined ? 'empty' : 'has'}` }, c.after === undefined ? '—' : String(c.after))))));
    }

    return () => { alive = false; };
  },
};

