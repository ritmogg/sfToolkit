// "Kullanıcı gözüyle" view of the panel's record page: pick an active user and see this record
// as they would — record access (UserRecordAccess), field access (profile + permission sets +
// groups, lib/access.js) and their page layout (Tooling ProfileLayout + Layout metadata).
// Read-only: SELECTs and Tooling GETs through the background bridge.
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { userQuery } from '../lib/users.js';
import { ASSIGNED_PS_QUERY, userFieldPermsQuery, entityParticleQuery, inQueries, id15, LEVEL_LABEL } from '../lib/access.js';
import { escapeSoql } from '../lib/sfApi.js';
import { recordAccessQuery, profileLayoutQuery, pickLayout, userLensRows, filterLensRows, STATUS_LABELS } from './userViewData.js';
import { layoutSummary } from './pageWeightData.js';
import { layoutUrl } from './pageInfo.js';
import { fold, initials } from './panelData.js';
import { t } from '../i18n/index.js';

const CSS = `
.ul { display: grid; gap: 10px; }
.ul-pick { position: relative; }
.ul-input { width: 100%; height: 34px; border: 1px solid var(--border); border-radius: 8px; padding: 0 10px; background: var(--bg); color: var(--text); font: inherit; }
.ul-input:focus { outline: 2px solid var(--brand); outline-offset: -1px; }
.ul-results { display: grid; margin-top: 4px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--bg); }
.ul-results:empty { display: none; }
.ul-user { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 0; border-top: 1px solid var(--border); background: none; cursor: pointer; text-align: left; min-width: 0; }
.ul-user:first-child { border-top: 0; }
.ul-user:hover, .ul-user:focus-visible { background: var(--surface); }
.ul-av { width: 26px; height: 26px; flex: none; border-radius: 50%; display: grid; place-items: center; background: var(--brand-soft); color: var(--brand); font-size: 10.5px; font-weight: 700; }
.ul-ut { display: grid; min-width: 0; }
.ul-ut strong, .ul-ut small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ul-ut small { color: var(--muted); font-size: 11px; }
.ul-card { border: 1px solid var(--border); border-radius: 12px; background: var(--surface); padding: 10px 12px; display: grid; gap: 8px; }
.ul-who { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ul-who .ul-ut { flex: 1; }
.ul-badges { display: flex; gap: 6px; flex-wrap: wrap; }
.ul-b { font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 999px; display: inline-flex; gap: 4px; align-items: center; }
.ul-b.yes { background: #e6f4ee; color: #1f7a4c; }
.ul-b.no { background: var(--danger-soft); color: var(--danger); }
.ul-b.info { background: var(--surface-2); color: var(--muted); }
.ul-layout { display: flex; align-items: center; gap: 6px; font-size: 12px; min-width: 0; flex-wrap: wrap; }
.ul-layout a { color: var(--brand); text-decoration: none; display: inline-flex; gap: 3px; align-items: center; }
.ul-layout a:hover { text-decoration: underline; }
.ul-muted { color: var(--muted); font-size: 11.5px; }
.ul-seg { display: flex; gap: 2px; padding: 3px; background: var(--surface); border-radius: 9px; }
.ul-seg button { flex: 1; border: 0; background: none; border-radius: 7px; height: 28px; cursor: pointer; font-size: 12px; font-weight: 600; color: var(--muted); white-space: nowrap; }
.ul-seg button span { font-weight: 500; margin-left: 4px; opacity: .8; }
.ul-seg button.active { background: var(--bg); color: var(--text); box-shadow: 0 1px 3px rgba(0, 0, 0, .1); }
.ul-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ul-bar .ul-input { flex: 1; width: auto; min-width: 140px; height: 30px; }
.ul-check { display: inline-flex; gap: 5px; align-items: center; font-size: 12px; color: var(--muted); cursor: pointer; }
.ul-rows { border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
.ul-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1px 8px; padding: 6px 10px; border-top: 1px solid var(--border); }
.ul-row:first-child { border-top: 0; }
.ul-row .lbl { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ul-row code { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ul-row .why { grid-column: 1 / -1; color: var(--muted); font-size: 11px; }
.ul-st { font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 999px; white-space: nowrap; align-self: center; grid-row: span 2; }
.ul-st.edit { background: #e6f4ee; color: #1f7a4c; }
.ul-st.read { background: var(--brand-soft); color: var(--brand); }
.ul-st.none { background: var(--danger-soft); color: var(--danger); }
.ul-lay { font-size: 10px; color: var(--muted); border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; margin-left: 4px; font-weight: 500; }
.ul-warn { color: var(--warn); font-size: 12px; display: flex; gap: 5px; }
.ul-empty { color: var(--muted); padding: 10px; font-size: 12px; }
@media (prefers-color-scheme: dark) {
  .ul-b.yes, .ul-st.edit { background: #17352a; color: #7fd3a6; }
}
`;

function ensureStyle(root) {
  if (!root || root.querySelector?.('style[data-ul]')) return;
  (root instanceof Document ? root.head : root).append(h('style', { 'data-ul': '' }, CSS));
}

// Last picked user and filters survive panel re-renders.
const memory = { user: null, status: 'all', layoutOnly: false, term: '' };

/**
 * @param {object} o  { api, openApp, sobject, describe, record, root, go }
 */
export function userLensView({ api, openApp, sobject, describe, record, root, go }) {
  ensureStyle(root);
  const results = h('div', { class: 'ul-results', role: 'listbox' });
  const out = h('div', { class: 'ul' });
  let timer;
  let seq = 0;
  const input = h('input', {
    class: 'ul-input', type: 'search', placeholder: t('Kullanıcı ara: ad, kullanıcı adı, profil…'), 'aria-label': t('Kullanıcı ara'), spellcheck: 'false', autocomplete: 'off',
    oninput: () => { clearTimeout(timer); timer = setTimeout(search, 250); },
    onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') search(); },
  });
  const view = h('div', { class: 'ul' },
    h('div', { class: 'ul-pick' }, input, results),
    out);

  async function search() {
    const term = input.value.trim();
    const mine = ++seq;
    if (!term) return results.replaceChildren();
    try {
      const users = await api('query', userQuery(term, 'active', { limit: 8 }));
      if (mine !== seq) return;
      results.replaceChildren(...(users.length ? users.map((u) => h('button', { class: 'ul-user', role: 'option', onclick: () => pick(u) },
        h('span', { class: 'ul-av' }, initials(u.Name)),
        h('span', { class: 'ul-ut' }, h('strong', {}, u.Name), h('small', {}, [u.Profile?.Name, u.UserRole?.Name].filter(Boolean).join(' · ') || u.Username))))
        : [h('div', { class: 'ul-empty' }, t('Eşleşen aktif kullanıcı yok.'))]));
    } catch (err) {
      if (mine === seq) results.replaceChildren(h('div', { class: 'ul-empty' }, err.message));
    }
  }

  function pick(u) {
    memory.user = u;
    input.value = '';
    results.replaceChildren();
    load(u);
  }

  async function load(u) {
    const mine = ++seq;
    out.replaceChildren(h('div', { class: 'ul-empty' }, t('{name} için yetkiler alınıyor…', { name: u.Name })));
    const q = (soql) => api('query', soql);
    try {
      const [accessRows, permSets, fieldPerms, particles, entity] = await Promise.all([
        q(recordAccessQuery(u.Id, record.Id)).catch(() => null),
        q(ASSIGNED_PS_QUERY(u.Id)),
        q(userFieldPermsQuery(u.Id, sobject)),
        q(entityParticleQuery(sobject)),
        q(`SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = '${escapeSoql(sobject)}'`).then((r) => r[0]?.DurableId).catch(() => null),
      ]);
      const groupIds = permSets.map((p) => p.PermissionSetGroupId).filter(Boolean);
      const groupNames = new Map();
      for (const soql of inQueries('SELECT Id, MasterLabel, DeveloperName FROM PermissionSetGroup WHERE', 'Id', groupIds)) {
        for (const g of await q(soql).catch(() => [])) groupNames.set(id15(g.Id), g.MasterLabel || g.DeveloperName);
      }
      let layout = null;
      let layoutFields = null;
      let layoutError = null;
      try {
        const rows = await api('toolingQuery', profileLayoutQuery([...new Set([sobject, entity].filter(Boolean))], u.ProfileId));
        layout = pickLayout(rows, record.RecordTypeId);
        if (layout?.LayoutId) layoutFields = layoutSummary((await api('toolingRecord', 'Layout', layout.LayoutId))?.Metadata).fields;
      } catch (err) {
        layoutError = err.message;
      }
      if (mine !== seq) return;
      const access = accessRows?.[0] ?? null;
      const lens = userLensRows({ sobject, particles, permSets, fieldPerms, groupNames, describeFields: describe.fields, layoutFields, access });
      draw(u, { access, accessFailed: !accessRows, layout, layoutFields, layoutError, lens, permSets });
    } catch (err) {
      if (mine === seq) out.replaceChildren(h('div', { class: 'ul-warn' }, icon('alert', 14), err.message));
    }
  }

  function draw(u, d) {
    const { access, lens } = d;
    const badge = (ok, yes, no) => h('span', { class: `ul-b ${ok ? 'yes' : 'no'}` }, icon(ok ? 'check' : 'close', 12), ok ? yes : no);
    const list = h('div', { class: 'ul-rows' });
    const seg = h('div', { class: 'ul-seg', role: 'group', 'aria-label': t('Alan erişimi') });
    const layoutOnly = h('input', { type: 'checkbox', checked: memory.layoutOnly, disabled: !d.layoutFields,
      onchange: (e) => { memory.layoutOnly = e.target.checked; paint(); } });
    const filter = h('input', { class: 'ul-input', type: 'search', placeholder: t('Alan ara…'), value: memory.term, 'aria-label': t('Alan ara'),
      oninput: (e) => { memory.term = e.target.value; paint(); }, onkeydown: (e) => e.stopPropagation() });
    function paint() {
      seg.replaceChildren(...[['all', t('Tümü'), lens.rows.length], ['edit', t('Düzenler'), lens.counts.edit], ['read', t('Görür'), lens.counts.read], ['none', t('Göremez'), lens.counts.none]]
        .map(([k, label, n]) => h('button', { class: memory.status === k ? 'active' : '', 'aria-pressed': String(memory.status === k), onclick: () => { memory.status = k; paint(); } }, label, h('span', {}, String(n)))));
      const rows = filterLensRows(lens.rows, { status: memory.status, layoutOnly: memory.layoutOnly && Boolean(d.layoutFields), term: memory.term, fold });
      list.replaceChildren(...(rows.length ? rows.map((r) => h('div', { class: 'ul-row', title: [...r.sources, ...r.readOnlySources.map((s) => t('{source} (okuma)', { source: s }))].join('\n') },
        h('span', { class: 'lbl' }, r.label, r.onLayout ? h('span', { class: 'ul-lay', title: r.behavior ? `Layout: ${r.behavior}` : t('Layout\'ta') }, 'layout') : ''),
        h('span', { class: `ul-st ${r.status}` }, t(STATUS_LABELS[r.status])),
        h('code', {}, r.field),
        r.reason ? h('span', { class: 'why' }, t(r.reason)) : '')) : [h('div', { class: 'ul-empty' }, t('Bu filtrede alan yok.'))]));
    }
    paint();
    out.replaceChildren(
      h('div', { class: 'ul-card' },
        h('div', { class: 'ul-who' }, h('span', { class: 'ul-av' }, initials(u.Name)),
          h('span', { class: 'ul-ut' }, h('strong', {}, u.Name), h('small', {}, [u.Profile?.Name, u.UserRole?.Name].filter(Boolean).join(' · '))),
          h('button', { class: 'btn small-auto', title: t('Erişim Analizi: adım adım açıklama'), onclick: () => openApp('access', { tab: 'record', user: u.Id, id: record.Id }) }, icon('shield', 14), t('Neden?'))),
        access ? h('div', { class: 'ul-badges' },
          badge(access.HasReadAccess, t('Kaydı görür'), t('Kaydı göremez')),
          badge(access.HasEditAccess, t('Düzenler'), t('Düzenleyemez')),
          h('span', { class: 'ul-b info', title: 'UserRecordAccess.MaxAccessLevel' }, (LEVEL_LABEL[access.MaxAccessLevel] ? t(LEVEL_LABEL[access.MaxAccessLevel]) : null) ?? access.MaxAccessLevel ?? '—'))
          : h('div', { class: 'ul-warn' }, icon('alert', 14), d.accessFailed ? t('Kayıt erişimi okunamadı (UserRecordAccess).') : t('Kayıt erişimi bulunamadı.')),
        h('div', { class: 'ul-layout' }, icon('record', 14), t('Page layout: '),
          d.layout ? h('a', { href: layoutUrl(sobject, d.layout.LayoutId), onclick: (e) => { e.preventDefault(); go(layoutUrl(sobject, d.layout.LayoutId), e.metaKey || e.ctrlKey); } },
            h('strong', {}, d.layout.Layout?.Name ?? d.layout.LayoutId), icon('external', 11))
            : h('span', { class: 'ul-muted' }, d.layoutError ? t('okunamadı: {error}', { error: d.layoutError }) : t('atama bulunamadı')),
          d.layout ? h('span', { class: 'ul-muted' }, record.RecordTypeId && d.layout.RecordTypeId ? t('· kayıt tipine göre') : t('· profil ataması')) : ''),
        h('div', { class: 'ul-muted' }, t('{n} yetki kaynağı (profil, permission set, grup). Lightning sayfası ataması (App Builder) hesaba katılmaz.', { n: d.permSets.length }))),
      seg,
      h('div', { class: 'ul-bar' }, filter, h('label', { class: 'ul-check', title: d.layoutFields ? '' : t('Layout okunamadı') }, layoutOnly, t('Yalnızca layout\'takiler'))),
      list);
  }

  if (memory.user) load(memory.user);
  else out.replaceChildren(h('div', { class: 'ul-empty' }, t('Bir kullanıcı seçin: bu kaydı görüp düzenleyebiliyor mu, hangi alanları görüyor ve hangi layout\'u alıyor, gösterilir.')));
  return view;
}
