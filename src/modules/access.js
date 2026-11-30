import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import {
  button, combobox, searchInput, segmented, errorBox, emptyState, loading, pill, stat, downloadText, toast,
} from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { fold } from '../content/panelData.js';
import { listPermissionSets } from '../lib/permissions.js';
import { t, tk, locale, fmtNumber } from '../i18n/index.js';
import {
  parseRecordInput, loadRecordAccess, explainRecordAccess, userSearchQuery, USER_FIELDS, levelLabel, ID_RE,
  fieldPermsQuery, userFieldPermsQuery, entityParticleQuery, ASSIGNED_PS_QUERY, fieldMatrix, userFieldAccess,
  accessLabel, toCsv, groupPath, groupTypeLabel, groupLabel, id15, inQueries,
} from '../lib/access.js';

// Erişim Analizi — read-only. Every call is a GET query; nothing is written to the org.

const STATUS = {
  ok: { glyph: '✓', label: tk('Erişim veriyor') },
  no: { glyph: '✗', label: tk('Erişim vermiyor') },
  info: { glyph: 'i', label: tk('Bilgi') },
  na: { glyph: '–', label: tk('Uygulanmaz') },
  warn: { glyph: '!', label: tk('Dikkat') },
};
const ACCESS_TONE = { edit: 'ok', read: 'info', none: '', notPermissionable: '' };
const LIMITATIONS = [
  tk('Territory yönetimi, örtük paylaşım (alt kayıtların sahibi olmak üst Account\'u okuma verir), portal paylaşım setleri ve yönetici grupları hesaplanmaz; Salesforce\'un sonucu (UserRecordAccess) her zaman esas alınır.'),
  tk('Özel nesnelerde "Grant Access Using Hierarchies" ayarı API\'den okunamıyor; açık varsayılır.'),
  tk('Restriction rule ve muting permission set etkisi ayrıca gösterilmez; fark varsa uyarı çıkar.'),
  tk('İlk 500 paylaşım satırı ve en fazla 2000 grup (8 seviye iç içe) incelenir.'),
];
const fmt = (n) => fmtNumber(Number(n));

/** Searchable user picker backed by server-side search (orgs may have many users). */
function userPicker(ctx, { value, placeholder = t('Kullanıcı ara (ad, kullanıcı adı, e-posta, profil)…'), onSelect }) {
  const input = h('input', { type: 'text', placeholder, autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false', 'aria-label': t('Kullanıcı') });
  const list = h('div', { class: 'combo-list', role: 'listbox', hidden: true });
  const root = h('div', { class: 'combo ac-user' }, icon('user', 16), input, list);
  let seq = 0;
  let timer;
  let shown = [];
  let active = 0;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const choose = (u) => { input.value = u.Name; close(); onSelect(u); };
  const render = () => {
    list.replaceChildren(...(shown.length ? shown.map((u, i) => h('div', {
      class: `combo-item${i === active ? ' active' : ''}`, role: 'option',
      onmousedown: (e) => { e.preventDefault(); choose(u); },
    }, h('span', {}, u.Name, u.IsActive ? '' : h('span', { class: 'pill ac-inline' }, t('Pasif'))),
    h('small', { class: 'muted' }, `${u.Username} · ${u.Profile?.Name ?? u.UserType}`))) : [h('div', { class: 'combo-empty muted' }, t('Sonuç yok'))]));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const search = () => {
    const mine = ++seq;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const rows = await ctx.client.query(userSearchQuery(input.value.trim(), { limit: 50 }));
        if (mine !== seq) return;
        shown = rows;
        active = 0;
        render();
      } catch (err) {
        if (mine === seq) list.replaceChildren(h('div', { class: 'combo-empty muted' }, err.message));
      }
    }, 250);
  };
  input.addEventListener('focus', () => { input.select(); search(); });
  input.addEventListener('input', search);
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = Math.max(0, Math.min(shown.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
      render();
    } else if (e.key === 'Enter' && shown[active] && !list.hidden) { e.preventDefault(); choose(shown[active]); } else if (e.key === 'Escape') close();
  });
  if (value && ID_RE.test(value)) {
    ctx.client.query(`SELECT ${USER_FIELDS} FROM User WHERE Id = '${value}'`).then(([u]) => {
      if (u && !input.value) { input.value = u.Name; onSelect(u, { initial: true }); }
    }).catch(() => {});
  }
  return root;
}

function statusMark(status) {
  const s = STATUS[status] ?? STATUS.info;
  return h('span', { class: `ac-mark is-${status}`, title: t(s.label), 'aria-label': t(s.label) }, s.glyph);
}

function accessChips(a) {
  const items = [['HasReadAccess', t('Okuma')], ['HasEditAccess', t('Düzenleme')], ['HasDeleteAccess', t('Silme')], ['HasTransferAccess', t('Devretme')], ['HasAllAccess', t('Tam erişim')]];
  return h('div', { class: 'ac-chips' }, items.map(([k, label]) => h('span', { class: `ac-chip${a?.[k] ? ' on' : ''}` }, a?.[k] ? '✓ ' : '✗ ', label)));
}

export default {
  id: 'access',
  title: tk('Erişim Analizi'),
  icon: 'shield',
  description: tk('Bir kullanıcı bir kaydı neden görüyor/göremiyor; bir alana kim erişebiliyor.'),
  async mount(el, ctx) {
    const p = ctx.params;
    const state = {
      tab: p.get('tab') === 'field' ? 'field' : 'record',
      user: null, userId: p.get('user') ?? '', recordInput: p.get('id') ?? '',
      obj: p.get('obj') ?? '', field: p.get('field') ?? '', mode: p.get('mode') === 'user' ? 'user' : 'all',
      fUserId: p.get('fuser') ?? '', fUser: null,
    };
    let disposed = false;
    const body = h('div', { class: 'stack' });

    const syncParams = () => ctx.setParams(state.tab === 'record'
      ? { tab: 'record', user: state.user?.Id ?? state.userId, id: parseRecordInput(state.recordInput) ?? '' }
      : { tab: 'field', obj: state.obj, field: state.mode === 'all' ? state.field : '', mode: state.mode === 'user' ? 'user' : '', fuser: state.mode === 'user' ? state.fUser?.Id ?? state.fUserId : '' });

    el.append(h('div', { class: 'stack ac' },
      h('div', { class: 'row' },
        segmented([{ value: 'record', label: t('Kayıt erişimi') }, { value: 'field', label: t('Alan erişimi') }], state.tab, (v) => { state.tab = v; syncParams(); render(); }),
        h('span', { class: 'spacer' }),
        h('span', { class: 'muted small row nowrap' }, icon('lock', 14), t('Salt okunur: yalnızca sorgu çalıştırılır.'))),
      body));

    const render = () => (state.tab === 'record' ? renderRecordTab() : renderFieldTab());

    // --- Kayıt erişimi ------------------------------------------------------------------------------
    function renderRecordTab() {
      const result = h('div', { class: 'stack' });
      const recordInput = h('input', { class: 'input ac-id', value: state.recordInput, placeholder: t('Kayıt Id\'si veya Salesforce URL\'si'), 'aria-label': t('Kayıt Id veya URL'), spellcheck: false });
      const run = () => {
        state.recordInput = recordInput.value.trim();
        analyse(result);
      };
      recordInput.addEventListener('keydown', (e) => e.key === 'Enter' && run());
      const picker = userPicker(ctx, {
        value: state.user?.Id ?? state.userId,
        onSelect: (u, { initial } = {}) => { state.user = u; state.userId = u.Id; if (!initial) syncParams(); else if (state.recordInput) run(); },
      });
      if (state.user) picker.querySelector('input').value = state.user.Name;
      body.replaceChildren(
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, t('Bu kullanıcı bu kaydı neden görüyor / göremiyor?'))),
          h('div', { class: 'card-pad ac-form' },
            h('label', { class: 'ac-field' }, h('span', { class: 'muted small' }, t('Kullanıcı')), picker),
            h('label', { class: 'ac-field' }, h('span', { class: 'muted small' }, t('Kayıt')), recordInput),
            button(t('Analiz et'), { kind: 'primary', iconName: 'search', onClick: run }))),
        result);
      if (!state.recordInput || !(state.user || state.userId)) {
        result.replaceChildren(h('div', { class: 'card' }, emptyState('shield', t('Kullanıcı ve kayıt seçin'),
          t('Salesforce\'un gerçek sonucunu (UserRecordAccess) alır, ardından nesne yetkisi, OWD, sahiplik, rol hiyerarşisi, paylaşım kayıtları ve üst kayıt üzerinden adım adım açıklar.'))));
      } else if (state.user) run();
    }

    let analyseSeq = 0;
    async function analyse(result) {
      const userId = state.user?.Id ?? state.userId;
      const recordId = parseRecordInput(state.recordInput);
      if (!userId) return toast(t('Önce bir kullanıcı seçin.'), 'error');
      if (!recordId) return toast(t('Geçerli bir kayıt Id\'si veya kayıt URL\'si girin.'), 'error');
      syncParams();
      const mine = ++analyseSeq;
      const step = h('span', {}, t('Başlıyor…'));
      result.replaceChildren(h('div', { class: 'card card-pad' }, h('div', { class: 'loading' }, h('span', { class: 'spinner' }), step)));
      try {
        const data = await loadRecordAccess(ctx.client, { userId, recordId }, (s) => { if (mine === analyseSeq) step.textContent = s; });
        if (mine !== analyseSeq || disposed) return;
        renderAnalysis(result, data, explainRecordAccess(data));
      } catch (err) {
        if (mine === analyseSeq) result.replaceChildren(errorBox(err, () => analyse(result)));
      }
    }

    function renderAnalysis(result, data, ex) {
      const a = data.access;
      const actualLevel = a?.MaxAccessLevel ?? null;
      const tone = !a ? 'warn' : a.HasReadAccess ? 'ok' : 'danger';
      const recordName = data.record.name ?? data.record.Id;
      const verdictBox = h('div', { class: `ac-verdict ${ex.verdict.agree === false ? 'warn' : ex.verdict.tone}`, role: 'status' },
        icon(ex.verdict.agree === false ? 'alert' : 'check', 18), h('span', {}, ex.verdict.message));
      const summary = h('div', { class: 'card card-pad ac-summary' },
        h('div', { class: 'ac-sum-main' },
          h('div', { class: 'eyebrow' }, data.objectLabel && data.objectLabel !== data.sobject ? `${data.objectLabel} · ${data.sobject}` : data.sobject),
          h('h3', { class: 'ac-title' }, recordName),
          h('div', { class: 'row small muted' },
            h('span', { class: 'mono' }, data.record.Id),
            data.owner ? h('span', {}, `· ${t('Sahibi:')} `, data.owner.Name) : '',
            h('span', {}, `· ${t('Kullanıcı:')} `, h('strong', {}, data.user.Name))),
          h('div', { class: 'row ac-links' },
            button(t('Kaydı aç'), { kind: 'ghost', iconName: 'record', onClick: () => ctx.navigate('record', { id: data.record.Id }) }),
            h('a', { class: 'btn2 ghost', href: ctx.client.orgUrl(`/${data.record.Id}`), target: '_blank', rel: 'noopener' }, icon('external', 16), h('span', {}, t('Salesforce\'ta aç'))),
            button(t('Yetki atamaları'), { kind: 'ghost', iconName: 'key', onClick: () => ctx.navigate('permAssign', { user: data.user.Id }) }),
            button(t('Alan erişimi'), { kind: 'ghost', iconName: 'columns', onClick: () => ctx.navigate('access', { tab: 'field', obj: data.sobject, mode: 'user', fuser: data.user.Id }) }))),
        h('div', { class: 'ac-sum-side' },
          h('div', { class: 'muted small' }, t('Salesforce sonucu (UserRecordAccess)')),
          h('div', { class: `ac-level ${tone}` }, a ? levelLabel(actualLevel) : t('Bilinmiyor')),
          a ? accessChips(a) : '',
          h('div', { class: 'muted small' }, `${t('Hesaplanan:')} `, h('strong', {}, levelLabel(ex.computed.level))))
      );

      const checklist = h('ol', { class: 'ac-checks' }, ex.checks.map((c) => h('li', { class: `ac-check is-${c.status}` },
        statusMark(c.status),
        h('div', { class: 'ac-check-body' },
          h('div', { class: 'ac-check-title' }, c.title),
          h('div', { class: 'ac-check-detail' }, c.detail),
          c.sources.length ? h('ul', { class: 'ac-sources' }, c.sources.map((s) => h('li', {}, s))) : '',
          c.others?.length ? h('details', { class: 'ac-others' },
            h('summary', {}, t('Bu kullanıcıyı kapsamayan {n} paylaşım', { n: fmt(c.others.length) })),
            h('ul', { class: 'ac-sources' }, c.others.slice(0, 200).map((s) => h('li', {}, s)))) : '',
          c.action ? h('div', { class: 'row' },
            button(t('Üst kaydı analiz et ({object})', { object: c.action.sobject }), { iconName: 'search', onClick: () => ctx.navigate('access', { tab: 'record', user: data.user.Id, id: c.action.id }) })) : ''))));

      const groupList = data.groups ? [...data.groups.values()] : [];
      const groupsCard = h('details', { class: 'card ac-groups' },
        h('summary', { class: 'card-head' }, h('h3', {}, t('Kullanıcının grupları')), pill(fmt(groupList.length)),
          data.groupsTruncated ? pill(t('Kısaltıldı'), 'warn') : ''),
        groupList.length
          ? dataTable({
            rows: groupList,
            pageSize: 100,
            columns: [
              { key: 'Name', label: t('Grup'), value: (g) => groupLabel(g), render: (g) => groupLabel(g) },
              { key: 'Type', label: t('Tür'), value: (g) => groupTypeLabel(g.Type), render: (g) => groupTypeLabel(g.Type) },
              { key: 'path', label: t('Üyelik yolu'), value: (g) => groupPath(g.Id, data.groups), render: (g) => h('span', { class: 'small' }, groupPath(g.Id, data.groups)) },
            ],
          })
          : h('div', { class: 'card-pad muted small' }, t('Kullanıcı hiçbir gruba üye değil.')));

      result.replaceChildren(
        summary,
        verdictBox,
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, t('Açıklama')), h('span', { class: 'muted small' }, t('Her satır bir erişim kaynağı; ✓ erişim veriyor, ✗ vermiyor'))), checklist),
        groupsCard,
        h('details', { class: 'card ac-limits' },
          h('summary', { class: 'card-head' }, h('h3', {}, t('Sınırlamalar'))),
          h('ul', { class: 'card-pad small muted' }, LIMITATIONS.map((l) => h('li', {}, t(l))))));
    }

    // --- Alan erişimi ---------------------------------------------------------------------------------
    let objectsCache = null;
    async function objectItems() {
      if (!objectsCache) {
        const all = await ctx.client.describeGlobal();
        objectsCache = all.filter((o) => o.queryable && o.layoutable && !o.deprecatedAndHidden && !/(Share|History|Feed|ChangeEvent|__mdt)$/.test(o.name))
          .map((o) => ({ value: o.name, label: o.label, sub: o.name }))
          .sort((a, b) => a.label.localeCompare(b.label, locale()));
      }
      return objectsCache;
    }

    const particleCache = new Map();
    function particles(obj) {
      if (!particleCache.has(obj)) {
        const pr = ctx.client.query(entityParticleQuery(obj));
        pr.catch(() => particleCache.delete(obj));
        particleCache.set(obj, pr);
      }
      return particleCache.get(obj);
    }

    function renderFieldTab() {
      const objHost = h('div', { class: 'ac-field' }, h('span', { class: 'muted small' }, t('Nesne')), loading(t('Nesneler…')));
      const secondHost = h('div', { class: 'ac-field' });
      const result = h('div', {});
      const modeSeg = segmented([{ value: 'all', label: t('Tüm profil / permission set\'ler') }, { value: 'user', label: t('Kullanıcıya göre') }], state.mode,
        (v) => { state.mode = v; syncParams(); renderSecond(); refresh(); });
      body.replaceChildren(
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, t('Alana kim erişebiliyor?')), modeSeg),
          h('div', { class: 'card-pad ac-form' }, objHost, secondHost)),
        result);

      objectItems().then((items) => {
        objHost.replaceChildren(h('span', { class: 'muted small' }, t('Nesne')), combobox({
          items, value: state.obj, placeholder: t('Nesne ara…'),
          onSelect: (it) => { state.obj = it.value; state.field = ''; syncParams(); renderSecond(); refresh(); },
        }));
      }).catch((err) => objHost.replaceChildren(errorBox(err)));

      function renderSecond() {
        if (state.mode === 'user') {
          const picker = userPicker(ctx, {
            value: state.fUser?.Id ?? state.fUserId,
            onSelect: (u, { initial } = {}) => { state.fUser = u; state.fUserId = u.Id; if (!initial) syncParams(); refresh(); },
          });
          if (state.fUser) picker.querySelector('input').value = state.fUser.Name;
          secondHost.replaceChildren(h('span', { class: 'muted small' }, t('Kullanıcı')), picker);
          return;
        }
        if (!state.obj) { secondHost.replaceChildren(h('span', { class: 'muted small' }, t('Alan')), h('div', { class: 'muted small ac-hint' }, t('Önce nesne seçin.'))); return; }
        secondHost.replaceChildren(h('span', { class: 'muted small' }, t('Alan')), loading(t('Alanlar…')));
        const obj = state.obj;
        particles(obj).then((rows) => {
          if (obj !== state.obj || state.mode !== 'all') return;
          const items = rows.filter((f) => !f.IsCompound)
            .map((f) => ({ value: f.QualifiedApiName, label: f.Label, sub: `${f.QualifiedApiName}${f.IsPermissionable ? '' : ` · ${t('FLS dışı')}`}` }))
            .sort((a, b) => a.label.localeCompare(b.label, locale()));
          secondHost.replaceChildren(h('span', { class: 'muted small' }, t('Alan')), combobox({
            items, value: state.field, placeholder: t('Alan ara…'),
            onSelect: (it) => { state.field = it.value; syncParams(); refresh(); },
          }));
        }).catch((err) => secondHost.replaceChildren(errorBox(err)));
      }

      let seq = 0;
      async function refresh() {
        const mine = ++seq;
        if (state.mode === 'all' && !(state.obj && state.field)) {
          result.replaceChildren(h('div', { class: 'card' }, emptyState('lock', t('Nesne ve alan seçin'),
            t('Seçilen alanın tüm profil, permission set ve permission set gruplarındaki okuma / düzenleme yetkisini listeler.'))));
          return;
        }
        if (state.mode === 'user' && !(state.obj && (state.fUser || state.fUserId))) {
          result.replaceChildren(h('div', { class: 'card' }, emptyState('user', t('Nesne ve kullanıcı seçin'),
            t('Kullanıcının o nesnedeki her alana etkin erişimini ve yetkiyi veren profil / permission set\'i gösterir.'))));
          return;
        }
        if (state.mode === 'user' && !state.fUser) return; // picker resolves the user from the hash, then calls refresh
        result.replaceChildren(h('div', { class: 'card card-pad' }, loading(t('Alan yetkileri alınıyor…'))));
        try {
          if (state.mode === 'all') {
            const [permSets, fieldPerms, groupNames, parts] = await Promise.all([
              listPermissionSets(ctx.client), ctx.client.query(fieldPermsQuery(state.obj, state.field)), loadGroupNames(), particles(state.obj),
            ]);
            if (mine !== seq || disposed) return;
            const particle = parts.find((f) => f.QualifiedApiName === state.field);
            renderMatrix(result, fieldMatrix(permSets, fieldPerms, groupNames), particle);
          } else {
            const uid = state.fUser.Id;
            const [permSets, fieldPerms, parts] = await Promise.all([
              ctx.client.query(ASSIGNED_PS_QUERY(uid)), ctx.client.query(userFieldPermsQuery(uid, state.obj)), particles(state.obj),
            ]);
            const groupNames = await loadGroupNames(permSets.map((ps) => ps.PermissionSetGroupId).filter(Boolean));
            if (mine !== seq || disposed) return;
            renderUserFields(result, userFieldAccess(state.obj, parts, permSets, fieldPerms, groupNames), permSets);
          }
        } catch (err) {
          if (mine === seq) result.replaceChildren(errorBox(err, refresh));
        }
      }

      renderSecond();
      refresh();
    }

    async function loadGroupNames(ids) {
      const names = new Map();
      const queries = ids ? inQueries('SELECT Id, MasterLabel, DeveloperName FROM PermissionSetGroup WHERE', 'Id', ids)
        : ['SELECT Id, MasterLabel, DeveloperName FROM PermissionSetGroup'];
      for (const soql of queries) {
        for (const g of await ctx.client.query(soql).catch(() => [])) names.set(id15(g.Id), g.MasterLabel || g.DeveloperName);
      }
      return names;
    }

    function filterBar({ counts, labels, value, onFilter, onSearch, onCsv, term }) {
      return h('div', { class: 'card-head ac-filter' },
        h('div', { class: 'stats ac-stats' }, Object.entries(labels).map(([k, label]) =>
          stat(fmt(k === 'all' ? Object.values(counts).reduce((x, y) => x + y, 0) : counts[k] ?? 0), label, {
            tone: k === 'edit' ? 'ok' : k === 'read' ? 'info' : '', active: value === k, onClick: () => onFilter(k),
          }))),
        h('div', { class: 'row' }, searchInput(t('Ara…'), onSearch, { value: term }), button('CSV', { iconName: 'download', onClick: onCsv })));
    }

    function renderMatrix(host, { rows, counts }, particle) {
      let filter = 'all';
      let term = '';
      const tableHost = h('div', {});
      const visible = () => rows.filter((r) => (filter === 'all' || r.access === filter) && (!term || fold(`${r.name} ${r.apiName} ${r.kindLabel}`).includes(fold(term))));
      const draw = () => {
        const list = visible();
        tableHost.replaceChildren(list.length ? dataTable({
          rows: list, pageSize: 200,
          columns: [
            { key: 'name', label: t('Profil / permission set'), render: (r) => h('div', { class: 'cell-2' }, h('span', {}, r.name), r.apiName ? h('small', { class: 'mono muted' }, r.apiName) : null) },
            { key: 'kindLabel', label: t('Tür'), render: (r) => pill(r.kindLabel, r.kind === 'profile' ? 'info' : '') },
            { key: 'access', label: t('Erişim'), value: (r) => ({ edit: 0, read: 1, none: 2 })[r.access], render: (r) => pill(accessLabel(r.access), ACCESS_TONE[r.access]) },
          ],
        }) : emptyState('search', t('Eşleşen satır yok'), t('Filtreyi veya aramayı değiştirin.')));
        bar.querySelectorAll('.stat2').forEach((b, i) => b.classList.toggle('active', Object.keys(labels)[i] === filter));
      };
      const labels = { all: t('Tümü'), edit: t('Düzenleme'), read: t('Yalnız okuma'), none: t('Yok') };
      const bar = filterBar({
        counts, labels, value: filter, term,
        onFilter: (k) => { filter = k; draw(); },
        onSearch: (v) => { term = v; draw(); },
        onCsv: () => downloadText(`alan-erisimi-${state.obj}.${state.field}.csv`, toCsv([t('Ad'), t('API adı'), t('Tür'), t('Erişim')], visible().map((r) => [r.name, r.apiName, r.kindLabel, accessLabel(r.access)]))),
      });
      if (particle && !particle.IsPermissionable) {
        host.replaceChildren(h('div', { class: 'card' }, emptyState('lock', t('{label} ({field}) FLS dışı', { label: particle.Label, field: `${state.obj}.${state.field}` }),
          t('Bu alan alan düzeyi güvenliğe tabi değil (sistem veya zorunlu alan); profil / permission set ile kısıtlanamaz. Nesneyi okuyabilen herkes görür, düzenleme nesne yetkisine bağlıdır.'))));
        return;
      }
      host.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'card' }, bar,
          h('div', { class: 'ac-table-note muted small' }, `${state.obj}.${state.field} — ${particle?.Label ?? ''}. ${t('Permission set grupları toplam (aggregate) yetkiyle gösterilir; kullanıcıya göre görünüm için "Kullanıcıya göre" sekmesini kullanın.')}`),
          tableHost)));
      draw();
    }

    function renderUserFields(host, rows, permSets) {
      let filter = 'all';
      let term = '';
      const counts = { edit: 0, read: 0, none: 0, notPermissionable: 0 };
      rows.forEach((r) => counts[r.access]++);
      const tableHost = h('div', {});
      const visible = () => rows.filter((r) => (filter === 'all' || r.access === filter) && (!term || fold(`${r.label} ${r.field} ${r.sources.join(' ')}`).includes(fold(term))));
      const labels = { all: t('Tümü'), edit: t('Düzenleme'), read: t('Yalnız okuma'), none: t('Yok'), notPermissionable: t('FLS dışı') };
      const draw = () => {
        const list = visible();
        tableHost.replaceChildren(list.length ? dataTable({
          rows: list, pageSize: 300,
          columns: [
            { key: 'label', label: t('Alan'), render: (r) => h('div', { class: 'cell-2' }, h('span', {}, r.label), h('small', { class: 'mono muted' }, r.field)) },
            { key: 'type', label: t('Tür'), render: (r) => h('span', { class: 'small muted' }, r.type ?? '') },
            { key: 'access', label: t('Erişim'), value: (r) => ({ edit: 0, read: 1, none: 2, notPermissionable: 3 })[r.access], render: (r) => pill(accessLabel(r.access), ACCESS_TONE[r.access]) },
            { key: 'sources', label: t('Veren'), value: (r) => r.sources.join(', '), render: (r) => h('div', { class: 'ac-src-cell small' },
              r.sources.map((s) => h('div', {}, s)),
              r.readOnlySources.length ? h('div', { class: 'muted' }, `${t('Yalnız okuma:')} `, r.readOnlySources.join(', ')) : null,
              r.note ? h('div', { class: 'muted' }, r.note) : null) },
          ],
        }) : emptyState('search', t('Eşleşen alan yok'), t('Filtreyi veya aramayı değiştirin.')));
        bar.querySelectorAll('.stat2').forEach((b, i) => b.classList.toggle('active', Object.keys(labels)[i] === filter));
      };
      const bar = filterBar({
        counts, labels, value: filter, term,
        onFilter: (k) => { filter = k; draw(); },
        onSearch: (v) => { term = v; draw(); },
        onCsv: () => downloadText(`alan-erisimi-${state.obj}-${state.fUser.Username}.csv`, toCsv([t('Alan'), t('API adı'), t('Erişim'), t('Veren'), t('Yalnız okuma veren')],
          visible().map((r) => [r.label, r.field, accessLabel(r.access), r.sources.join('; '), r.readOnlySources.join('; ')]))),
      });
      host.replaceChildren(h('div', { class: 'card' }, bar,
        h('div', { class: 'ac-table-note muted small' },
          t('{user} · {object} · {n} profil / permission set incelendi. Alan yetkisi nesne yetkisini aşamaz: nesnede okuma yoksa alan görünmez, düzenleme yoksa alan düzenlenemez.', { user: state.fUser.Name, object: state.obj, n: fmt(permSets.length) })),
        tableHost));
      draw();
    }

    render();
    return () => { disposed = true; };
  },
};
