import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, iconButton, combobox, orgSelect, searchInput, toggle, errorBox, emptyState, loading, pill, envBadge, downloadText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { listPermissionSets, loadPermissionSet, comparePermissions, permissionSetLabel, permissionSetKind, OBJECT_FLAGS } from '../lib/permissions.js';
import { toDelimited } from '../lib/records.js';
import { t, tk, locale } from '../i18n/index.js';

const LETTERS = ['A', 'B', 'C', 'D'];
const KIND_GROUP = { profile: tk('Profiller'), permset: tk('Permission Set\'ler'), group: tk('Permission Set Grupları') };

function parseColumns(param, fallbackHost) {
  const cols = (param ?? '').split(',').filter(Boolean).map((c) => {
    const [host, id] = c.split('|');
    return { host, id };
  });
  while (cols.length < 2) cols.push({ host: fallbackHost, id: null });
  return cols.slice(0, 4);
}

function renderValue(sectionId, v, differs) {
  if (sectionId === 'objects') {
    const on = new Set(v.split(' ').filter(Boolean));
    return h('span', { class: 'flags' }, OBJECT_FLAGS.map(([, code, label]) =>
      h('span', { class: `flag${on.has(code) ? ' on' : ''}`, title: t(label) }, code)));
  }
  if (!v) return differs ? h('span', { class: 'no', title: t('Yetki yok') }, icon('close', 12)) : h('span', { class: 'none' }, '—');
  if (v === '✓') return h('span', { class: 'yes' }, icon('check', 14));
  if (v === 'Düzenleme') return pill(t('Düzenleme'), 'info');
  return pill(t(v));
}

export default {
  id: 'perms',
  title: tk('Yetki Karşılaştırma'),
  icon: 'shield',
  description: tk('Profil ve permission set\'leri yan yana karşılaştırın; farklı org\'lar arasında bile.'),
  async mount(el, ctx) {
    const orgs = await ctx.loadOrgs();
    const state = {
      columns: parseColumns(ctx.params.get('c'), ctx.session.apiHost),
      loaded: null,
      sections: [],
      section: null,
      onlyDiff: true,
      q: '',
    };

    const slots = h('div', { class: 'perm-slots' });
    const compareBtn = button(t('Karşılaştır'), { kind: 'primary', iconName: 'compare', onClick: () => compare() });
    const results = h('div', {});
    el.append(h('div', { class: 'stack' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, t('Karşılaştırılacak profil / permission set\'ler')),
          h('span', { class: 'muted' }, t('En fazla 4 · her biri farklı org\'dan olabilir'))),
        h('div', { class: 'card-pad' }, slots),
        h('div', { class: 'card-foot row' }, h('span', { class: 'spacer' }), compareBtn)),
      results));

    renderSlots();
    if (state.columns.filter((c) => c.id).length >= 2) compare();
    else results.replaceChildren(h('div', { class: 'card' }, emptyState('shield', t('En az iki seçim yapın'),
      t('Örneğin iki profili veya bir profil ile bir permission set\'i seçip "Karşılaştır"a basın.'))));

    function renderSlots() {
      slots.replaceChildren(
        ...state.columns.map((col, i) => slot(col, i)),
        state.columns.length < 4
          ? h('button', { type: 'button', class: 'slot add-slot', onclick: () => { state.columns.push({ host: ctx.session.apiHost, id: null }); renderSlots(); } },
            icon('plus', 20), h('span', {}, t('Sütun ekle')))
          : '');
      compareBtn.disabled = state.columns.filter((c) => c.id).length < 2;
    }

    function slot(col, i) {
      const pickerHost = h('div', {}, loading(t('Liste alınıyor…')));
      const client = ctx.clientFor(col.host) ?? ctx.client;
      listPermissionSets(client).then((list) => {
        const items = list
          .map((ps) => ({ value: ps.Id, label: permissionSetLabel(ps), sub: ps.IsOwnedByProfile ? t('Profil') : ps.Name, group: t(KIND_GROUP[permissionSetKind(ps)]), kind: permissionSetKind(ps) }))
          .filter((it) => it.label && !/^X00/.test(it.sub ?? ''))
          .sort((a, b) => Object.keys(KIND_GROUP).indexOf(a.kind) - Object.keys(KIND_GROUP).indexOf(b.kind) || a.label.localeCompare(b.label, locale()));
        pickerHost.replaceChildren(combobox({
          items,
          value: col.id,
          placeholder: t('Profil veya permission set ara…'),
          onSelect: (it) => { col.id = it.value; compareBtn.disabled = state.columns.filter((c) => c.id).length < 2; },
        }));
      }).catch((err) => pickerHost.replaceChildren(errorBox(err)));

      return h('div', { class: 'slot' },
        h('div', { class: 'row' },
          h('span', { class: `letter l${i}` }, LETTERS[i]),
          orgSelect(orgs, col.host, (host) => { col.host = host; col.id = null; renderSlots(); }),
          state.columns.length > 2 ? iconButton('close', t('Sütunu kaldır'), () => { state.columns.splice(i, 1); renderSlots(); }) : null),
        pickerHost);
    }

    async function compare() {
      const cols = state.columns.filter((c) => c.id);
      ctx.setParams({ c: cols.map((c) => `${c.host}|${c.id}`).join(',') });
      const status = cols.map((c, i) => h('div', { class: 'load-line' }, h('span', { class: `letter l${i}` }, LETTERS[i]), h('span', { class: 'spinner' }), h('span', { class: 'muted' }, t('Yükleniyor…'))));
      results.replaceChildren(h('div', { class: 'card card-pad' }, h('strong', {}, t('Yetkiler getiriliyor')), h('div', { class: 'stack load-lines' }, status)));
      compareBtn.disabled = true;
      try {
        state.loaded = await Promise.all(cols.map(async (c, i) => {
          const client = ctx.clientFor(c.host);
          const data = await loadPermissionSet(client, c.id);
          const org = orgs.find((o) => o.apiHost === c.host)?.org;
          status[i].replaceChildren(h('span', { class: `letter l${i}` }, LETTERS[i]), icon('check', 16), h('span', {}, permissionSetLabel(data.info)));
          return { ...data, org, host: c.host, letter: LETTERS[i] };
        }));
        state.sections = comparePermissions(state.loaded);
        state.section = state.sections.find((s) => s.diffCount)?.id ?? state.sections[0]?.id;
        renderResults();
      } catch (err) {
        results.replaceChildren(errorBox(err, compare));
      } finally {
        compareBtn.disabled = false;
      }
    }

    function renderResults() {
      const total = state.sections.reduce((n, s) => n + s.diffCount, 0);
      const multiOrg = new Set(state.loaded.map((c) => c.host)).size > 1;
      const tableHost = h('div', {});
      const nav = h('nav', { class: 'section-nav', 'aria-label': t('Bölümler') });

      results.replaceChildren(h('div', { class: 'perm-results' },
        h('div', { class: 'card perm-columns' }, state.loaded.map((c, i) => h('div', { class: 'perm-col' },
          h('span', { class: `letter l${i}` }, c.letter),
          h('div', {},
            h('strong', {}, permissionSetLabel(c.info)),
            h('div', { class: 'row muted small' },
              c.info.IsOwnedByProfile ? pill(t('Profil'), 'info') : pill('Permission Set'),
              multiOrg && c.org ? envBadge(c.org) : null,
              multiOrg ? h('span', {}, c.org?.Name ?? c.host) : null))))),
        h('div', { class: 'perm-body' },
          h('aside', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, t('Bölümler')), pill(t('{n} fark', { n: total }), total ? 'warn' : 'ok')), nav),
          h('div', { class: 'card perm-matrix' },
            h('div', { class: 'card-head' },
              h('div', { class: 'row' }, searchInput(t('Öğe ara…'), (v) => { state.q = v.toLowerCase(); renderMatrix(); })),
              h('div', { class: 'row' },
                toggle(t('Sadece farklılar'), state.onlyDiff, (v) => { state.onlyDiff = v; renderMatrix(); }),
                iconButton('download', t('Bu bölümü CSV indir'), exportCsv))),
            tableHost))));

      function renderNav() {
        nav.replaceChildren(...state.sections.map((s) => h('button', {
          type: 'button',
          class: `section-item${s.id === state.section ? ' active' : ''}`,
          onclick: () => { state.section = s.id; renderNav(); renderMatrix(); },
        }, h('span', {}, t(s.title)), h('span', { class: 'row small' },
          s.diffCount ? pill(t('{n} fark', { n: s.diffCount }), 'warn') : pill(t('aynı'), 'ok'),
          h('span', { class: 'muted' }, s.rows.length)))));
      }

      function visibleRows(sec) {
        return sec.rows.filter((r) => (!state.onlyDiff || r.differs)
          && (!state.q || `${r.label} ${r.sub ?? ''}`.toLowerCase().includes(state.q)));
      }

      function renderMatrix() {
        const sec = state.sections.find((s) => s.id === state.section);
        const rows = visibleRows(sec);
        if (!rows.length) {
          tableHost.replaceChildren(emptyState(state.onlyDiff ? 'check' : 'search',
            state.onlyDiff && !state.q ? t('Bu bölümde fark yok') : t('Eşleşen öğe yok'),
            state.onlyDiff && !state.q ? t('{n} öğenin tamamı tüm sütunlarda aynı.', { n: sec.rows.length }) : t('Aramayı veya filtreyi değiştirin.')));
          return;
        }
        tableHost.replaceChildren(dataTable({
          rows,
          rowClass: (r) => (r.differs ? 'differs' : ''),
          columns: [
            { key: 'label', label: t(sec.title), render: (r) => h('div', { class: 'cell-2' }, h('span', {}, r.label), r.sub ? h('small', { class: 'mono muted' }, r.sub) : null) },
            ...state.loaded.map((c, i) => ({
              key: `c${i}`,
              label: `${c.letter} · ${permissionSetLabel(c.info)}`,
              value: (r) => r.values[i],
              class: 'perm-cell',
              render: (r) => renderValue(sec.id, r.values[i], r.differs),
            })),
          ],
        }));
      }

      function exportCsv() {
        const sec = state.sections.find((s) => s.id === state.section);
        const item = t('Öğe');
        const cols = [item, 'API', ...state.loaded.map((c) => `${c.letter} ${permissionSetLabel(c.info)}`)];
        const rows = visibleRows(sec).map((r) => Object.fromEntries([[item, r.label], ['API', r.sub ?? r.key], ...r.values.map((v, i) => [cols[i + 2], t(v)])]));
        downloadText(`yetki-${sec.id}.csv`, toDelimited(cols, rows));
      }

      renderNav();
      renderMatrix();
    }
  },
};
