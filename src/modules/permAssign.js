import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import {
  button, searchInput, segmented, toggle, errorBox, emptyState, loading, pill, stat, drawer, toast, downloadText, envOf, envBadge,
} from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { fold } from '../content/panelData.js';
import {
  userSearchQuery, userLookupQueries, allUsersQuery, profileCountQuery, profileCounts, parseUserList, matchUsers, PERMSET_QUERY, PERMSET_QUERY_FALLBACK, GROUP_QUERY,
  assignmentQueries, buildTargets, buildPlan, removalPlan, runPlan, resultRows, resultCsv, targetKeyOf, id15, CELL,
} from '../lib/permAssign.js';
import { t, tk, locale, fmtNumber } from '../i18n/index.js';

// İstisna 6: PermissionSetAssignment create / delete only. Every run shows a preview matrix
// and a confirmation with org and counts; production (or unknown) asks for the org name.

const fmt = (n) => fmtNumber(n);
// "force" is Salesforce's own namespace (standard permission sets); others are managed packages.
const nsPill = (ns) => (ns === 'force' ? h('span', { class: 'pill', title: t('Salesforce standart (force)') }, t('Standart')) : h('span', { class: 'pill warn', title: t('Yönetilen paket') }, ns));

export default {
  id: 'permAssign',
  title: tk('Yetki Atama'),
  icon: 'key',
  description: tk('Kullanıcılara toplu permission set / grup atayın veya kaldırın.'),
  async mount(el, ctx) {
    const org = ctx.session.org ?? await ctx.client.orgInfo().catch(() => null);
    const env = envOf(org);
    const strict = env === 'prod' || env === 'unknown';
    const orgName = org?.Name ?? ctx.session.apiHost;
    const state = {
      users: new Map(), // Id -> user, in selection order
      targets: [], // all assignable targets
      byKey: new Map(),
      selected: new Set(), // target keys
      assignments: new Map(), // userId -> assignment rows
      action: ctx.params.get('action') === 'remove' ? 'remove' : 'assign',
      userMode: 'search',
      userTerm: '',
      allStandardOnly: true, // "all users" mode: internal (Standard) users only
      allProfiles: null, // [{ id, name, count }] for the current allStandardOnly
      allExcluded: new Set(), // profile Ids left out
      targetTerm: '',
      targetKind: 'all',
      onlySelected: false,
      running: false,
      outcome: null,
    };
    let disposed = false;

    const userHost = h('div', { class: 'card' });
    const targetHost = h('div', { class: 'card' });
    const quickHost = h('div', {});
    const planHost = h('div', {});
    el.append(h('div', { class: 'stack' },
      strict ? h('div', { class: 'callout danger' }, h('strong', {}, env === 'prod' ? t('Production org. ') : t('Org türü bilinmiyor. ')),
        t('Atama ve kaldırma kullanıcıların erişimini hemen değiştirir; onay için org adı istenir.')) : '',
      h('div', { class: 'pa-top' }, userHost, targetHost),
      quickHost,
      planHost));

    const setParams = () => {
      const ids = [...state.users.keys()];
      const ps = state.targets.length ? [...state.selected].map((k) => state.byKey.get(k)?.id).filter(Boolean) : null;
      ctx.setParams?.({
        ...(ids.length && ids.length <= 30 ? { user: ids.join(',') } : {}),
        ...(ps?.length && ps.length <= 30 ? { ps: ps.join(',') } : {}),
        ...(state.action === 'remove' ? { action: 'remove' } : {}),
      });
    };

    // --- Users ------------------------------------------------------------------------
    const userList = h('div', { class: 'pa-list', role: 'group', 'aria-label': t('Kullanıcı sonuçları') });
    const pasteArea = h('textarea', {
      class: 'code pa-paste', spellcheck: false, 'aria-label': t('Kullanıcı listesi'),
      placeholder: t('Kullanıcı adı, e-posta veya kullanıcı Id\'si; her satıra bir tane ya da virgülle ayrılmış.'),
    });
    const pasteReport = h('div', {});
    const chipsHost = h('div', {});
    const modeBody = h('div', { class: 'stack' });
    let searchSeq = 0;
    let lastResults = [];

    function renderUserCard() {
      userHost.replaceChildren(
        h('div', { class: 'card-head' },
          h('h3', {}, t('1. Kullanıcılar')),
          segmented([{ value: 'search', label: t('Ara') }, { value: 'paste', label: t('Liste yapıştır') }, { value: 'all', label: t('Tüm kullanıcılar') }], state.userMode, (v) => { state.userMode = v; renderUserMode(); })),
        h('div', { class: 'card-pad stack' }, chipsHost, modeBody));
      renderUserMode();
      renderChips();
    }

    function renderUserMode() {
      if (state.userMode === 'search') {
        modeBody.replaceChildren(
          searchInput(t('Ad, kullanıcı adı, e-posta veya profil…'), (v) => { state.userTerm = v; searchUsers(); }, { delay: 300, value: state.userTerm }),
          userList);
        if (!lastResults.length) searchUsers(); else renderUserList();
      } else if (state.userMode === 'all') {
        renderAllMode();
      } else {
        modeBody.replaceChildren(pasteArea,
          h('div', { class: 'row' }, button(t('Eşleştir ve ekle'), { kind: 'primary', iconName: 'user', onClick: matchPasted }),
            h('span', { class: 'muted small' }, t('Pasif kullanıcılar da bulunur ve işaretlenir.'))),
          pasteReport);
      }
    }

    async function searchUsers() {
      const mine = ++searchSeq;
      userList.replaceChildren(loading(t('Kullanıcılar aranıyor…')));
      try {
        const rows = await ctx.client.query(userSearchQuery(state.userTerm));
        if (mine !== searchSeq || disposed) return;
        lastResults = rows;
        renderUserList();
      } catch (err) {
        if (mine === searchSeq) userList.replaceChildren(errorBox(err, searchUsers));
      }
    }

    function renderUserList() {
      if (!lastResults.length) return userList.replaceChildren(h('div', { class: 'muted small pa-empty' }, t('Eşleşen aktif kullanıcı yok.')));
      const all = lastResults.every((u) => state.users.has(u.Id));
      userList.replaceChildren(
        h('label', { class: 'pa-item pa-all' },
          h('input', { type: 'checkbox', checked: all, onchange: (e) => { lastResults.forEach((u) => (e.target.checked ? state.users.set(u.Id, u) : state.users.delete(u.Id))); usersChanged(); } }),
          h('span', { class: 'muted small' }, t('Listelenen {n} kullanıcının tümü', { n: fmt(lastResults.length) }))),
        ...lastResults.map((u) => h('label', { class: 'pa-item' },
          h('input', { type: 'checkbox', 'data-id': u.Id, checked: state.users.has(u.Id), onchange: (e) => { if (e.target.checked) state.users.set(u.Id, u); else state.users.delete(u.Id); usersChanged(); } }),
          h('span', { class: 'cell-2' }, h('strong', {}, u.Name), h('small', { class: 'muted mono' }, u.Username)),
          h('span', { class: 'spacer' }),
          h('small', { class: 'muted' }, u.Profile?.Name ?? ''))));
    }

    async function lookupUsers(tokens) {
      const found = new Map();
      for (const q of userLookupQueries(tokens)) for (const u of await ctx.client.query(q)) found.set(u.Id, u);
      return matchUsers(tokens, [...found.values()]);
    }

    async function matchPasted() {
      const tokens = parseUserList(pasteArea.value);
      if (!tokens.length) return toast(t('Önce bir liste yapıştırın.'), 'error');
      pasteReport.replaceChildren(loading(t('{n} giriş eşleştiriliyor…', { n: fmt(tokens.length) })));
      try {
        const r = await lookupUsers(tokens);
        r.matched.forEach((m) => state.users.set(m.user.Id, m.user));
        const inactive = r.matched.filter((m) => !m.user.IsActive);
        pasteReport.replaceChildren(h('div', { class: 'stack pa-report' },
          h('div', { class: 'row' },
            pill(t('{n} eşleşti', { n: fmt(r.matched.length) }), 'ok'),
            r.unmatched.length ? pill(t('{n} bulunamadı', { n: fmt(r.unmatched.length) }), 'danger') : '',
            r.ambiguous.length ? pill(t('{n} belirsiz', { n: fmt(r.ambiguous.length) }), 'warn') : '',
            inactive.length ? pill(t('{n} pasif', { n: fmt(inactive.length) }), 'warn') : ''),
          r.unmatched.length ? h('div', { class: 'small' }, h('strong', {}, `${t('Bulunamadı:')} `), h('span', { class: 'mono' }, r.unmatched.join(', '))) : '',
          r.ambiguous.length ? h('div', { class: 'small' }, h('strong', {}, `${t('Birden çok kullanıcıda aynı e-posta (eklenmedi):')} `),
            r.ambiguous.map((a, i) => h('span', { class: 'mono' }, `${i ? ', ' : ''}${a.token} → ${a.users.map((u) => u.Username).join(' / ')}`))) : '',
          inactive.length ? h('div', { class: 'small muted' }, `${t('Pasif:')} `, inactive.map((m) => m.user.Username).join(', ')) : ''));
        usersChanged();
      } catch (err) {
        pasteReport.replaceChildren(errorBox(err, matchPasted));
      }
    }

    // "All users": every active user, internal ones only by default, profiles can be left out.
    const allBody = h('div', { class: 'stack' });
    let allSeq = 0;

    function renderAllMode() {
      modeBody.replaceChildren(
        toggle(t('Yalnızca dahili kullanıcılar (Standard; portal, topluluk ve Chatter hariç)'), state.allStandardOnly, (v) => {
          state.allStandardOnly = v; state.allProfiles = null; state.allExcluded.clear(); renderAllMode();
        }),
        allBody);
      if (state.allProfiles) renderAllProfiles(); else loadAllProfiles();
    }

    async function loadAllProfiles() {
      const mine = ++allSeq;
      allBody.replaceChildren(loading(t('Profiller sayılıyor…')));
      try {
        const rows = profileCounts(await ctx.client.query(profileCountQuery({ standardOnly: state.allStandardOnly })));
        if (mine !== allSeq || disposed) return;
        state.allProfiles = rows;
        renderAllProfiles();
      } catch (err) {
        if (mine === allSeq) allBody.replaceChildren(errorBox(err, loadAllProfiles));
      }
    }

    function renderAllProfiles() {
      const profiles = state.allProfiles;
      if (!profiles.length) return allBody.replaceChildren(h('div', { class: 'muted small pa-empty' }, t('Eşleşen aktif kullanıcı yok.')));
      const included = profiles.filter((p) => !state.allExcluded.has(p.id));
      const total = included.reduce((n, p) => n + p.count, 0);
      const all = included.length === profiles.length;
      const toggleProfile = (id, on) => { if (on) state.allExcluded.delete(id); else state.allExcluded.add(id); renderAllProfiles(); };
      allBody.replaceChildren(
        h('div', { class: 'pa-list' },
          h('label', { class: 'pa-item pa-all' },
            h('input', { type: 'checkbox', checked: all, onchange: (e) => { if (e.target.checked) state.allExcluded.clear(); else profiles.forEach((p) => state.allExcluded.add(p.id)); renderAllProfiles(); } }),
            h('span', { class: 'muted small' }, t('Tüm profiller ({n})', { n: fmt(profiles.length) }))),
          ...profiles.map((p) => h('label', { class: 'pa-item' },
            h('input', { type: 'checkbox', checked: !state.allExcluded.has(p.id), onchange: (e) => toggleProfile(p.id, e.target.checked) }),
            h('span', {}, p.name),
            h('span', { class: 'spacer' }),
            h('small', { class: 'muted' }, t('{n} kullanıcı', { n: fmt(p.count) }))))),
        h('div', { class: 'row' },
          button(t('{n} kullanıcıyı seç', { n: fmt(total) }), { kind: 'primary', iconName: 'user', disabled: !total, onClick: () => pickAll(included.map((p) => p.id), [...state.allExcluded]) }),
          h('span', { class: 'muted small' }, t('Yalnızca aktif kullanıcılar. Lisansı uymayanlar önizlemede ayrılır.'))));
    }

    async function pickAll(included, excluded) {
      // The shorter list goes into the query (keeps the GET URL short).
      const filter = !excluded.length ? {} : excluded.length <= included.length ? { excludeProfileIds: excluded } : { profileIds: included };
      const status = h('span', {}, t('Kullanıcılar alınıyor…'));
      allBody.append(h('div', { class: 'row muted small' }, status));
      try {
        const users = await ctx.client.query(allUsersQuery({ standardOnly: state.allStandardOnly, ...filter }), {
          onPage: (n, total) => (status.textContent = t('{done}/{total} kullanıcı alındı', { done: fmt(n), total: fmt(total) })),
        });
        if (disposed) return;
        users.forEach((u) => state.users.set(u.Id, u));
        toast(t('{n} kullanıcı eklendi', { n: fmt(users.length) }), 'ok');
        renderAllProfiles();
        usersChanged();
      } catch (err) {
        allBody.replaceChildren(errorBox(err, renderAllProfiles));
      }
    }

    function renderChips() {
      const list = [...state.users.values()];
      chipsHost.replaceChildren(list.length
        ? h('div', { class: 'pa-chips' },
          h('span', { class: 'muted small' }, t('{n} kullanıcı seçili:', { n: fmt(list.length) })),
          list.slice(0, 40).map((u) => h('span', { class: 'chip-static', title: u.Username },
            u.Name, u.IsActive ? '' : h('small', {}, t('pasif')),
            h('button', { class: 'icon-btn pa-x', type: 'button', 'aria-label': t('{name} çıkar', { name: u.Name }), onclick: () => { state.users.delete(u.Id); usersChanged(); } }, icon('close', 12)))),
          list.length > 40 ? h('span', { class: 'muted small' }, `+${fmt(list.length - 40)}`) : '',
          button(t('Temizle'), { kind: 'ghost', onClick: () => { state.users.clear(); usersChanged(); } }))
        : h('span', { class: 'muted small' }, t('Henüz kullanıcı seçilmedi.')));
    }

    // Toggling a checkbox only updates check states, so the list keeps its scroll position.
    function syncUserChecks() {
      userList.querySelectorAll('input[data-id]').forEach((i) => (i.checked = state.users.has(i.dataset.id)));
      const all = userList.querySelector('.pa-all input');
      if (all) all.checked = lastResults.length > 0 && lastResults.every((u) => state.users.has(u.Id));
    }

    function usersChanged() {
      state.outcome = null;
      renderChips();
      syncUserChecks();
      setParams();
      loadAssignments();
    }

    // --- Targets ----------------------------------------------------------------------------
    const targetList = h('div', { class: 'pa-list pa-list-tall', role: 'group', 'aria-label': t('Permission set ve gruplar') });
    const targetChips = h('div', {});

    function renderTargetCard() {
      const count = (k) => state.targets.filter((tg) => k === 'all' || tg.kind === k).length;
      targetHost.replaceChildren(
        h('div', { class: 'card-head' },
          h('h3', {}, t('2. Permission set ve gruplar')),
          segmented([
            { value: 'all', label: t('Tümü'), count: count('all') },
            { value: 'permset', label: 'Permission set', count: count('permset') },
            { value: 'group', label: t('Grup'), count: count('group') },
          ], state.targetKind, (v) => { state.targetKind = v; renderTargetList(); })),
        h('div', { class: 'card-pad stack' },
          targetChips,
          h('div', { class: 'row' },
            searchInput(t('Etiket, API adı veya lisans…'), (v) => { state.targetTerm = v; renderTargetList(); }, { value: state.targetTerm }),
            toggle(t('Yalnızca seçililer'), state.onlySelected, (v) => { state.onlySelected = v; renderTargetList(); })),
          targetList));
      renderTargetList();
      renderTargetChips();
    }

    function renderTargetList() {
      const q = fold(state.targetTerm);
      const rows = state.targets.filter((tg) => (state.targetKind === 'all' || tg.kind === state.targetKind)
        && (!state.onlySelected || state.selected.has(tg.key))
        && (!q || [tg.label, tg.apiName, tg.license, tg.namespace].some((s) => fold(s).includes(q))))
        .sort((a, b) => Boolean(a.namespace) - Boolean(b.namespace)); // own permission sets first
      if (!rows.length) return targetList.replaceChildren(h('div', { class: 'muted small pa-empty' }, t('Eşleşen permission set veya grup yok.')));
      targetList.replaceChildren(...rows.slice(0, 300).map((tg) => h('label', { class: 'pa-item', title: tg.description || undefined },
        h('input', { type: 'checkbox', 'data-key': tg.key, checked: state.selected.has(tg.key), onchange: (e) => { if (e.target.checked) state.selected.add(tg.key); else state.selected.delete(tg.key); targetsChanged(); } }),
        h('span', { class: 'cell-2' }, h('strong', {}, tg.label), h('small', { class: 'muted mono' }, tg.apiName)),
        h('span', { class: 'spacer' }),
        tg.kind === 'group' ? pill(t('Grup'), 'info') : '',
        tg.session ? pill(t('Oturum'), 'warn') : '',
        tg.namespace ? nsPill(tg.namespace) : '',
        tg.license ? h('small', { class: 'muted pa-license', title: t('Lisans') }, tg.license) : '')),
      rows.length > 300 ? h('div', { class: 'muted small pa-empty' }, t('{n} sonuç daha; aramayı daraltın.', { n: fmt(rows.length - 300) })) : '');
    }

    function renderTargetChips() {
      const list = [...state.selected].map((k) => state.byKey.get(k)).filter(Boolean);
      targetChips.replaceChildren(list.length
        ? h('div', { class: 'pa-chips' },
          h('span', { class: 'muted small' }, t('{n} seçili:', { n: fmt(list.length) })),
          list.map((tg) => h('span', { class: 'chip-static', title: tg.apiName }, tg.label, tg.kind === 'group' ? h('small', {}, t('grup')) : '',
            h('button', { class: 'icon-btn pa-x', type: 'button', 'aria-label': t('{name} çıkar', { name: tg.label }), onclick: () => { state.selected.delete(tg.key); targetsChanged(); } }, icon('close', 12)))),
          button(t('Temizle'), { kind: 'ghost', onClick: () => { state.selected.clear(); targetsChanged(); } }))
        : h('span', { class: 'muted small' }, t('Henüz permission set veya grup seçilmedi.')));
    }

    function targetsChanged() {
      state.outcome = null;
      renderTargetChips();
      if (state.onlySelected) renderTargetList();
      else targetList.querySelectorAll('input[data-key]').forEach((i) => (i.checked = state.selected.has(i.dataset.key)));
      setParams();
      renderPlan();
    }

    async function loadTargets() {
      targetHost.replaceChildren(h('div', { class: 'card-head' }, h('h3', {}, t('2. Permission set ve gruplar'))), loading(t('Permission set\'ler alınıyor…')));
      try {
        const [permsets, groups] = await Promise.all([
          ctx.client.query(PERMSET_QUERY).catch(() => ctx.client.query(PERMSET_QUERY_FALLBACK)),
          ctx.client.query(GROUP_QUERY).catch(() => []),
        ]);
        state.targets = buildTargets(permsets, groups);
        state.byKey = new Map(state.targets.map((tg) => [tg.key, tg]));
        const wanted = (ctx.params.get('ps') ?? '').split(',').filter(Boolean).map(id15);
        for (const tg of state.targets) if (wanted.includes(id15(tg.id))) state.selected.add(tg.key);
        renderTargetCard();
      } catch (err) {
        targetHost.replaceChildren(errorBox(err, loadTargets));
      }
    }

    // --- Assignments ---------------------------------------------------------------------
    let loadSeq = 0;
    async function loadAssignments(force = false) {
      if (force) state.assignments.clear();
      const missing = [...state.users.keys()].filter((id) => !state.assignments.has(id));
      const mine = ++loadSeq;
      if (missing.length) {
        if (!state.outcome) planHost.replaceChildren(h('div', { class: 'card' }, loading(missing.length > 150
          ? t('{n} kullanıcının mevcut atamaları alınıyor…', { n: fmt(missing.length) }) : t('Mevcut atamalar alınıyor…'))));
        try {
          const rows = [];
          for (const q of assignmentQueries(missing)) rows.push(...await ctx.client.query(q));
          missing.forEach((id) => state.assignments.set(id, []));
          for (const a of rows) state.assignments.get(a.AssigneeId)?.push(a);
        } catch (err) {
          if (mine === loadSeq) planHost.replaceChildren(errorBox(err, () => loadAssignments()));
          return;
        }
      }
      if (mine !== loadSeq || disposed) return;
      renderQuick();
      renderPlan();
    }

    const currentAssignments = () => [...state.users.keys()].flatMap((id) => state.assignments.get(id) ?? []);

    // --- Single-user quick view ----------------------------------------------------------
    function renderQuick() {
      const users = [...state.users.values()];
      if (users.length !== 1 || !state.targets.length) return quickHost.replaceChildren();
      const user = users[0];
      const rows = (state.assignments.get(user.Id) ?? []).map((a) => ({ a, t: state.byKey.get(targetKeyOf(a)) }))
        .sort((x, y) => (x.t?.label ?? '').localeCompare(y.t?.label ?? '', locale()));
      const picked = new Set();
      const removeBtn = button(t('Seçilenleri kaldır…'), { kind: 'danger', iconName: 'trash', disabled: true, onClick: () => {
        const picks = rows.filter((r) => picked.has(r.a.Id)).map((r) => ({ assignment: r.a, target: r.t ?? fallbackTarget(r.a) }));
        confirmRun(removalPlan(user, picks));
      } });
      const sync = () => { removeBtn.disabled = !picked.size; removeBtn.querySelector('span').textContent = picked.size ? t('Seçilenleri kaldır ({n})…', { n: picked.size }) : t('Seçilenleri kaldır…'); };
      quickHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('{name} · mevcut atamalar', { name: user.Name })), pill(fmt(rows.length))),
          removeBtn),
        rows.length ? dataTable({
          rows,
          pageSize: 200,
          columns: [
            { key: 'pick', label: '', render: (r) => h('input', { type: 'checkbox', 'aria-label': t('{name} seç', { name: r.t?.label ?? r.a.PermissionSetId }), onchange: (e) => { if (e.target.checked) picked.add(r.a.Id); else picked.delete(r.a.Id); sync(); } }) },
            { key: 'label', label: t('Permission set / grup'), value: (r) => r.t?.label, render: (r) => h('span', { class: 'cell-2' }, h('strong', {}, r.t?.label ?? r.a.PermissionSetId), h('small', { class: 'muted mono' }, r.t?.apiName ?? '')) },
            { key: 'kind', label: t('Tür'), value: (r) => (r.a.PermissionSetGroupId ? t('Grup') : 'Permission set'), render: (r) => (r.a.PermissionSetGroupId ? pill(t('Grup'), 'info') : pill('Permission set')) },
            { key: 'license', label: t('Lisans'), value: (r) => r.t?.license ?? '', render: (r) => r.t?.license ?? '' },
            { key: 'ns', label: t('Paket'), value: (r) => r.t?.namespace ?? '', render: (r) => (r.t?.namespace ? nsPill(r.t.namespace) : '') },
            { key: 'exp', label: t('Bitiş'), value: (r) => r.a.ExpirationDate, render: (r) => (r.a.ExpirationDate ? new Date(r.a.ExpirationDate).toLocaleString(locale()) : '') },
          ],
        }) : emptyState('key', t('Atama yok'), t('Bu kullanıcıda profil dışında permission set veya grup ataması yok.'))));
    }

    const fallbackTarget = (a) => ({ label: a.PermissionSetGroupId ?? a.PermissionSetId, apiName: '', kind: a.PermissionSetGroupId ? 'group' : 'permset' });

    // --- Plan / matrix ------------------------------------------------------------------------
    function renderPlan() {
      if (state.running) return;
      if (state.outcome) return renderOutcome();
      const users = [...state.users.values()];
      const targets = [...state.selected].map((k) => state.byKey.get(k)).filter(Boolean);
      const head = h('div', { class: 'card-head' },
        h('h3', {}, t('3. İşlem ve önizleme')),
        segmented([{ value: 'assign', label: t('Ata') }, { value: 'remove', label: t('Kaldır') }], state.action, (v) => { state.action = v; setParams(); renderPlan(); }));
      if (!users.length || !targets.length) {
        return planHost.replaceChildren(h('div', { class: 'card' }, head,
          emptyState('key', t('Kullanıcı ve permission set seçin'), t('Seçimlerinize göre kimde ne olduğunu ve neyin değişeceğini burada görürsünüz.'))));
      }
      if (users.some((u) => !state.assignments.has(u.Id))) return;
      const plan = buildPlan({ users, targets, assignments: currentAssignments(), action: state.action });
      const assign = state.action === 'assign';
      planHost.replaceChildren(h('div', { class: 'card' }, head,
        h('div', { class: 'card-pad stack' },
          h('div', { class: 'stats' },
            assign ? stat(fmt(plan.counts.add), t('atanacak'), { tone: plan.counts.add ? 'info' : '' }) : stat(fmt(plan.counts.remove), t('kaldırılacak'), { tone: plan.counts.remove ? 'danger' : '' }),
            assign ? stat(fmt(plan.counts.has), t('zaten var (atlanır)')) : stat(fmt(plan.counts.none), t('zaten yok (atlanır)')),
            assign && plan.counts.license ? stat(fmt(plan.counts.license), t('lisans uyumsuz (atlanır)'), { tone: 'warn' }) : '',
            stat(fmt(users.length), t('kullanıcı')),
            stat(fmt(targets.length), t('permission set / grup'))),
          assign && users.some((u) => !u.IsActive) ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('Seçimde pasif kullanıcılar var; atama yine de yapılır.'))) : '',
          assign && plan.counts.license ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('Permission set\'in kullanıcı lisansı, bazı kullanıcıların profil lisansıyla uyuşmuyor; Salesforce bu atamaları reddedeceği için gönderilmez.'))) : ''),
        h('div', { class: 'pa-matrix' }, dataTable({
          rows: plan.rows,
          pageSize: 100,
          columns: [
            { key: 'user', label: t('Kullanıcı'), value: (r) => r.user.Name, render: (r) => h('span', { class: 'cell-2' }, h('strong', {}, r.user.Name), h('small', { class: 'muted mono' }, r.user.Username)) },
            ...targets.map((tg, i) => ({
              key: `t${i}`, label: tg.label, value: (r) => r.cells[i].state,
              render: (r) => {
                const s = r.cells[i].state;
                return s === 'none' ? h('span', { class: 'muted' }, '—') : pill(t(CELL[s].label), s === 'has' ? 'ok' : CELL[s].tone);
              },
            })),
          ],
        })),
        h('div', { class: 'card-foot row' },
          h('span', { class: 'muted small' }, assign ? t('Var olan atamalar atlanır. Profil yetkileri değişmez.') : t('Yalnızca var olan permission set / grup atamaları silinir; profil yetkilerine dokunulmaz.')),
          h('span', { class: 'spacer' }),
          button(assign ? t('Ata: {n} atama…', { n: fmt(plan.items.length) }) : t('Kaldır: {n} atama…', { n: fmt(plan.items.length) }), {
            kind: !assign || strict ? 'danger' : 'primary', iconName: assign ? 'plus' : 'trash',
            disabled: !plan.items.length, onClick: () => confirmRun(plan),
          }))));
    }

    function confirmRun(plan) {
      const assign = plan.action === 'assign';
      const users = new Set(plan.items.map((i) => i.user.Id));
      const targets = [...new Map(plan.items.map((i) => [i.target.label, i.target])).values()];
      const typed = h('input', { class: 'input', type: 'text', placeholder: orgName, autocomplete: 'off', 'aria-label': t('Org adı') });
      const go = button(assign ? t('Ata: {n} atama', { n: fmt(plan.items.length) }) : t('Kaldır: {n} atama', { n: fmt(plan.items.length) }), {
        kind: strict || !assign ? 'danger' : 'primary', iconName: assign ? 'plus' : 'trash', disabled: strict,
        onClick: () => { panel.close(); start(plan); },
      });
      typed.addEventListener('input', () => (go.disabled = typed.value.trim() !== orgName));
      const panel = drawer(assign ? t('Yetki atamayı onayla') : t('Yetki kaldırmayı onayla'), `PermissionSetAssignment · ${assign ? t('oluştur') : t('sil')}`, h('div', { class: 'stack' },
        h('div', { class: 'card card-pad' },
          h('dl', { class: 'kv' },
            h('dt', {}, 'Org'), h('dd', {}, h('strong', {}, orgName), ' ', envBadge(org)),
            h('dt', {}, t('İşlem')), h('dd', {}, assign ? t('Ata (yeni atama oluştur)') : t('Kaldır (atamayı sil)')),
            h('dt', {}, t('Kullanıcı')), h('dd', {}, h('strong', {}, fmt(users.size))),
            h('dt', {}, t('Yetki')), h('dd', { class: 'pa-dd-list' }, targets.slice(0, 12).map((tg) => pill(tg.label, tg.kind === 'group' ? 'info' : '')),
              targets.length > 12 ? h('span', { class: 'muted small' }, `+${targets.length - 12}`) : ''),
            h('dt', {}, t('Atama')), h('dd', {}, assign ? t('{n} oluşturulacak', { n: fmt(plan.items.length) }) : t('{n} silinecek', { n: fmt(plan.items.length) })))),
        strict ? h('div', { class: 'callout danger stack' },
          h('div', {}, h('strong', {}, env === 'prod' ? t('Production org. ') : t('Org türü bilinmiyor. ')), `${t('Devam etmek için org adını aynen yazın:')} `, h('strong', {}, orgName)),
          typed) : '',
        h('p', { class: 'muted small' },
          assign ? t('Lisansı uymayan kullanıcılar için Salesforce atamayı reddeder; diğerleri etkilenmez.') : t('Silinen atamalar Geri Dönüşüm Kutusu\'na gitmez; geri almak için yeniden atayın.'),
          ' ', t('Değişiklik Setup Audit Trail\'e kaydedilir. Sonuçları CSV olarak indirebilirsin.')),
        h('div', { class: 'row' }, go, button(t('Vazgeç'), { onClick: () => panel.close() }))));
      if (strict) typed.focus();
    }

    async function start(plan) {
      state.running = true;
      const total = plan.items.length;
      const bar = h('i', { style: 'width:0%' });
      const label = h('span', {}, t('Başlatılıyor…'));
      const signal = { stopped: false };
      const stopBtn = button(t('Durdur'), { iconName: 'close', onClick: () => { signal.stopped = true; stopBtn.disabled = true; label.textContent = t('Durduruluyor…'); } });
      planHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, plan.action === 'assign' ? t('Atanıyor…') : t('Kaldırılıyor…')), stopBtn),
        h('div', { class: 'card-pad stack' }, h('div', { class: 'progress' }, bar), label)));
      let results = {};
      let error = null;
      try {
        results = await runPlan(ctx.client, plan, {
          signal,
          onProgress: (d) => { bar.style.width = `${Math.round((d / total) * 100)}%`; label.textContent = t('{done}/{total} atama gönderildi', { done: fmt(d), total: fmt(total) }); },
        });
      } catch (err) {
        error = err;
      }
      state.running = false;
      const rows = resultRows(plan, results);
      state.outcome = { plan, rows, error };
      const ok = rows.filter((r) => r.status === 'ok').length;
      const bad = rows.filter((r) => r.status === 'error').length;
      toast(error ? error.message : t('{ok} başarılı, {bad} hatalı', { ok: fmt(ok), bad: fmt(bad) }), error || bad ? 'error' : 'ok');
      loadAssignments(true); // refreshes the quick view; the plan card keeps showing the outcome
    }

    function renderOutcome() {
      const { plan, rows, error } = state.outcome;
      const count = (s) => rows.filter((r) => r.status === s).length;
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const base = `yetki-${plan.action === 'assign' ? 'atama' : 'kaldirma'}-${stamp}`;
      const STATUS = { ok: [t('Başarılı'), 'ok'], error: [t('Hatalı'), 'danger'], skipped: [t('İşlenmedi'), ''] };
      const failed = rows.filter((r) => r.status !== 'ok');
      planHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, t('Sonuç')),
          h('div', { class: 'row' },
            button(t('Sonuçları indir'), { iconName: 'download', onClick: () => downloadText(`${base}.csv`, resultCsv(rows)) }),
            failed.length ? button(t('Yalnızca hatalar'), { iconName: 'download', onClick: () => downloadText(`${base}-hatalar.csv`, resultCsv(failed)) }) : '',
            button(t('Yeni işlem'), { iconName: 'back', onClick: () => { state.outcome = null; renderPlan(); } }))),
        h('div', { class: 'card-pad stack' },
          error ? h('div', { class: 'callout danger' }, h('strong', {}, `${t('İşlem yarıda kaldı.')} `), error.message) : '',
          h('div', { class: 'stats' },
            stat(fmt(count('ok')), plan.action === 'assign' ? t('atandı') : t('kaldırıldı'), { tone: 'ok' }),
            stat(fmt(count('error')), t('hatalı'), { tone: count('error') ? 'danger' : '' }),
            stat(fmt(count('skipped')), t('işlenmedi')))),
        dataTable({
          rows: [...rows].sort((a, b) => (a.status === 'ok') - (b.status === 'ok')),
          pageSize: 200,
          columns: [
            { key: 'status', label: t('Sonuç'), render: (r) => pill(...STATUS[r.status]) },
            { key: 'user', label: t('Kullanıcı'), render: (r) => h('span', { class: 'cell-2' }, h('strong', {}, r.user), h('small', { class: 'muted mono' }, r.username)) },
            { key: 'target', label: t('Permission set / grup'), render: (r) => h('span', { class: 'cell-2' }, h('span', {}, r.target), h('small', { class: 'muted' }, r.kind)) },
            { key: 'message', label: t('Hata'), render: (r) => (r.message ? h('span', { class: 'cell-2' }, h('span', { class: 'imp-err' }, r.message), r.hint ? h('small', { class: 'muted' }, r.hint) : '') : '') },
          ],
        })));
    }

    // --- Boot ---------------------------------------------------------------------------------
    const beforeUnload = (e) => { if (state.running) e.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    renderUserCard();
    renderPlan();
    const preset = (ctx.params.get('user') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    await loadTargets();
    if (preset.length) {
      try {
        const r = await lookupUsers(preset);
        r.matched.forEach((m) => state.users.set(m.user.Id, m.user));
        if (r.unmatched.length) toast(t('Bulunamadı: {list}', { list: r.unmatched.join(', ') }), 'error');
      } catch (err) {
        toast(err.message, 'error');
      }
      usersChanged();
    } else {
      renderPlan();
    }
    return () => { disposed = true; window.removeEventListener('beforeunload', beforeUnload); };
  },
};
