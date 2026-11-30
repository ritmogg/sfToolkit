import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import {
  button, combobox, searchInput, segmented, errorBox, emptyState, loading, pill, downloadText, drawer,
} from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { mapLimit } from '../lib/sfApi.js';
import { ORG_DEFAULTS_QUERY, id15, inQueries, rolesMap, toCsv, roleChain } from '../lib/access.js';
import {
  OWD_QUERY, owdFilters, owdRows, filterOwd, owdShort, owdCsv, shareAccessFields, ruleShareQuery, normalizeRuleShares,
  describeTarget, ruleSharesByTarget, distinctTargets, ruleSharesCsv, accessLabel, causeLabel,
  ROLES_QUERY, ROLES_QUERY_BASIC, ROLE_USER_COUNT_QUERY, roleUsersQuery, isPortalRole, countsMap, buildRoleTree, filterTree, flattenTree,
  GROUPS_QUERY, GROUP_MEMBER_COUNT_QUERY, QUEUE_SOBJECT_QUERY, groupMembersQuery, GROUP_LOOKUP_HEAD, USER_LOOKUP_HEAD,
  queueObjects, memberRows, filterGroups, SETUP,
} from '../lib/sharing.js';
import { readSharingRules, sharingRulesCsv } from '../lib/metadataRead.js';
import { t, tk, fmtNumber } from '../i18n/index.js';

// Paylaşım Kuralları — read-only. Every call is a GET query, except the rule definitions, which come
// from the Metadata API `readMetadata` (SOAP POST, read-only, see lib/metadataRead.js). Nothing is written.

const TABS = [
  { value: 'owd', label: tk('Varsayılan erişim (OWD)') },
  { value: 'rules', label: tk('Kural paylaşımları') },
  { value: 'roles', label: tk('Rol hiyerarşisi') },
  { value: 'groups', label: tk('Gruplar ve kuyruklar') },
];
const fmt = (n) => fmtNumber(Number(n ?? 0));
const OWD_TONE = { Private: 'danger', Read: 'warn', ReadWrite: 'ok', ReadWriteTransfer: 'ok', FullAccess: 'ok' };
const owdPill = (o) => (o ? pill(owdShort(o), OWD_TONE[o.key] ?? '') : '');
const RULE_API_NOTE = tk('Kural tanımları (kriter, kimin kayıtları, kime) Metadata API readMetadata ile okunur; bu çağrı salt-okunurdur, org\'da hiçbir şey değiştirmez. Altındaki tablo ise kuralların oluşturduğu paylaşım satırlarıdır (<Nesne>Share, RowCause = Rule): kime, hangi erişimle, kaç kayda.');
const RULE_TONE = { criteria: 'info', owner: '', guest: 'warn', territory: '' };

export default {
  id: 'sharing',
  title: tk('Paylaşım Kuralları'),
  icon: 'lock',
  description: tk("Nesne bazında OWD, sharing rule'lar, rol hiyerarşisi ve gruplar tek sayfada."),
  mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const state = {
      tab: TABS.some((x) => x.value === p.get('tab')) ? p.get('tab') : 'owd',
      obj: p.get('obj') ?? '', role: p.get('role') ?? '', group: p.get('group') ?? '',
      owdQuery: '', owdBucket: 'all', roleQuery: '', portal: false, groupQuery: '', groupType: 'all',
    };
    let disposed = false;
    const cache = {};
    const once = (key, fn) => (cache[key] ??= fn().catch((e) => { delete cache[key]; throw e; }));
    const ruleShares = new Map(); // obj → normalised list | Error
    const ruleDefs = new Map(); // obj → rule definitions (Metadata API) | Error
    const groupsById = new Map();
    const usersById = new Map();
    let scan = null; // { done, total, running }

    const syncParams = () => ctx.setParams({
      tab: state.tab, obj: state.tab === 'rules' ? state.obj : '', role: state.tab === 'roles' ? state.role : '', group: state.tab === 'groups' ? state.group : '',
    });
    const extLink = (path, label, kind = 'secondary') => h('a', { class: `btn2 ${kind}`, href: client.orgUrl(path), target: '_blank', rel: 'noopener', title: t('Salesforce Setup\'ta aç') }, icon('external', 16), h('span', {}, label));

    // --- Data ---------------------------------------------------------------------------------------
    const loadOwd = () => once('owd', async () => {
      const [defs, [org], global] = await Promise.all([client.query(OWD_QUERY), client.query(ORG_DEFAULTS_QUERY).catch(() => [{}]), client.describeGlobal()]);
      return owdRows(defs, org ?? {}, new Set((Array.isArray(global) ? global : global?.sobjects ?? []).map((s) => s.name)));
    });
    const loadRoles = () => once('roles', async () => {
      const [roles, counts] = await Promise.all([client.query(ROLES_QUERY).catch(() => client.query(ROLES_QUERY_BASIC)), client.query(ROLE_USER_COUNT_QUERY).catch(() => [])]);
      return { roles, rolesById: rolesMap(roles), counts: countsMap(counts, 'UserRoleId') };
    });
    const loadGroups = () => once('groups', async () => {
      const [groups, counts, queues] = await Promise.all([client.query(GROUPS_QUERY), client.query(GROUP_MEMBER_COUNT_QUERY).catch(() => []), client.query(QUEUE_SOBJECT_QUERY).catch(() => [])]);
      for (const g of groups) groupsById.set(id15(g.Id), g);
      return { groups, counts: countsMap(counts, 'GroupId'), queues: queueObjects(queues) };
    });
    /** Fills groupsById/usersById for the given UserOrGroupIds (chunked IN lists). */
    async function resolveIds(ids) {
      const groupIds = ids.filter((i) => /^00G/.test(i) && !groupsById.has(id15(i)));
      const userIds = ids.filter((i) => /^005/.test(i) && !usersById.has(id15(i)));
      await Promise.all([
        ...inQueries(GROUP_LOOKUP_HEAD, 'Id', groupIds).map((q) => client.query(q).then((rows) => rows.forEach((g) => groupsById.set(id15(g.Id), g)))),
        ...inQueries(USER_LOOKUP_HEAD, 'Id', userIds).map((q) => client.query(q).then((rows) => rows.forEach((u) => usersById.set(id15(u.Id), u)))),
      ]);
    }
    const lookups = (rolesById) => ({ groupsById, usersById, rolesById });

    async function loadRuleShares(obj) {
      if (ruleShares.has(obj)) {
        const v = ruleShares.get(obj);
        if (v instanceof Error) throw v;
        return v;
      }
      try {
        const row = (await loadOwd()).find((r) => r.name === obj);
        const shareObject = row?.shareObject;
        const fields = shareObject && row.hasShare ? shareAccessFields(obj, await client.describe(shareObject)) : null;
        const list = fields ? normalizeRuleShares(await client.query(ruleShareQuery(shareObject, fields)), fields) : [];
        ruleShares.set(obj, list);
        return list;
      } catch (err) {
        ruleShares.set(obj, err);
        throw err;
      }
    }
    /** Reads SharingRules metadata for the objects not cached yet (10 per SOAP call). */
    async function loadRuleDefs(objs) {
      const todo = objs.filter((o) => !ruleDefs.has(o));
      if (todo.length) {
        try {
          const rules = await readSharingRules(client, todo);
          for (const o of todo) ruleDefs.set(o, rules.filter((r) => r.object === o));
        } catch (err) {
          for (const o of todo) ruleDefs.set(o, err);
        }
      }
      return objs.map((o) => ruleDefs.get(o));
    }
    async function scanAll(onTick) {
      const rows = (await loadOwd()).filter((r) => r.rulesPossible);
      scan = { done: 0, total: rows.length, running: true };
      onTick();
      await mapLimit(rows, 6, async (r) => {
        if (disposed) return;
        await loadRuleShares(r.name).catch(() => null);
        scan.done++;
        onTick();
      });
      await loadRuleDefs(rows.map((r) => r.name));
      scan.running = false;
      const ids = [...ruleShares.values()].filter(Array.isArray).flat().map((s) => s.targetId);
      await resolveIds(ids).catch(() => null);
      onTick();
    }
    const ruleCounts = () => new Map([...ruleShares].filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, distinctTargets(v)]));

    // --- Layout ---------------------------------------------------------------------------------------
    const body = h('div', { class: 'stack' });
    const tabs = h('div', {});
    el.append(h('div', { class: 'stack sh-page' },
      h('div', { class: 'row' }, tabs, h('span', { class: 'spacer' }),
        h('span', { class: 'muted small row nowrap' }, icon('lock', 14), t('Salt okunur: yalnızca okuma yapılır.'))),
      body));
    const switchTab = (tab, patch = {}) => { Object.assign(state, { tab }, patch); syncParams(); render(); };
    const render = () => {
      tabs.replaceChildren(segmented(TABS.map((x) => ({ ...x, label: t(x.label) })), state.tab, (v) => switchTab(v)));
      ({ owd: renderOwd, rules: renderRules, roles: renderRoles, groups: renderGroups })[state.tab]();
    };
    const guard = async (host, fn) => {
      host.replaceChildren(loading());
      try { await fn(); } catch (err) { if (!disposed) host.replaceChildren(errorBox(err, () => guard(host, fn))); }
    };

    // --- 1. OWD -----------------------------------------------------------------------------------------
    function renderOwd() {
      const tableHost = h('div', {});
      const scanHost = h('span', { class: 'muted small' });
      const card = h('section', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' },
            searchInput(t('Nesne ara…'), (v) => { state.owdQuery = v; draw(); }, { value: state.owdQuery }),
            segmented(owdFilters(), state.owdBucket, (v) => { state.owdBucket = v; draw(); })),
          h('div', { class: 'row' }, scanHost,
            button(t('Kural paylaşımlarını say'), { iconName: 'search', title: t('Özel/salt okunur nesnelerin Share tablolarında RowCause = Rule satırlarını sayar'), onClick: () => runScan() }),
            button('CSV', { iconName: 'download', onClick: async () => downloadText('owd.csv', toCsv(...splitCsv(owdCsv(filterOwd(await loadOwd(), { query: state.owdQuery, bucket: state.owdBucket }), ruleCounts())))) }),
            extLink(SETUP.sharing, t('Paylaşım Ayarları')))),
        h('div', { class: 'card-pad stack' },
          h('p', { class: 'muted small sh-note' }, icon('alert', 14),
            ` ${t('Standart nesnelerde dahili varsayılan Organization.Default*Access alanından okunur (EntityDefinition örn. Contact\'ı yanlış raporlar). Özel nesnelerde "Grant Access Using Hierarchies" API\'de yok: "Bilinmiyor" gösterilir. Satıra tıklayınca nesnenin kural paylaşımları açılır.')}`),
          tableHost));
      body.replaceChildren(card);
      const runScan = () => scanAll(() => { if (!disposed) { drawScan(); if (!scan.running) draw(); } }).catch((e) => scanHost.replaceChildren(String(e.message)));
      const drawScan = () => scanHost.replaceChildren(scan ? (scan.running ? h('span', { class: 'row nowrap' }, h('span', { class: 'spinner sm' }), t('{done}/{total} nesne', { done: scan.done, total: scan.total })) : t('{n} nesne tarandı', { n: scan.total })) : '');
      let rows = [];
      const draw = () => {
        const counts = ruleCounts();
        const shown = filterOwd(rows, { query: state.owdQuery, bucket: state.owdBucket });
        tableHost.replaceChildren(shown.length ? dataTable({
          rows: shown,
          onRowClick: (r) => switchTab('rules', { obj: r.name }),
          columns: [
            { key: 'label', label: t('Nesne'), render: (r) => h('div', { class: 'sh-obj' }, h('strong', {}, r.label), h('span', { class: 'mono muted' }, r.name)) },
            { key: 'internal', label: t('Dahili'), value: (r) => r.internal?.rank, render: (r) => owdPill(r.internal) },
            { key: 'external', label: t('Harici'), value: (r) => r.external?.rank, render: (r) => owdPill(r.external) },
            { key: 'hierarchy', label: t('Hiyerarşi ile erişim'), value: (r) => r.hierarchy.label, render: (r) => h('span', { class: r.hierarchy.key === 'unknown' ? 'muted' : '' }, r.hierarchy.label) },
            { key: 'rules', label: t('Kural paylaşımı'), num: true, value: (r) => (counts.has(r.name) ? counts.get(r.name) : -1),
              render: (r) => {
                if (!r.rulesPossible) return h('span', { class: 'muted small', title: t('Varsayılan erişim zaten açık ya da üst kayıt belirliyor') }, t('gerekmez'));
                const v = ruleShares.get(r.name);
                if (v instanceof Error) return h('span', { class: 'muted small', title: v.message }, t('okunamadı'));
                return counts.has(r.name) ? (counts.get(r.name) ? pill(t('{n} hedef', { n: counts.get(r.name) }), 'info') : h('span', { class: 'muted' }, '0')) : h('span', { class: 'muted small' }, '—');
              } },
          ],
        }) : emptyState('search', t('Eşleşen nesne yok'), t('Aramayı veya filtreyi değiştirin.')));
      };
      drawScan();
      guard(tableHost, async () => { rows = await loadOwd(); if (!disposed) draw(); });
    }
    const splitCsv = (rows) => [rows[0], rows.slice(1)];

    // --- 2. Rule shares --------------------------------------------------------------------------------
    function renderRules() {
      const picker = h('div', { class: 'sh-picker' });
      const result = h('div', { class: 'stack' });
      body.replaceChildren(
        h('div', { class: 'callout info' }, icon('lock', 16),
          h('div', { class: 'grow small' }, t(RULE_API_NOTE)),
          extLink(SETUP.sharing, t('Paylaşım Ayarları'))),
        h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t('Nesne')), picker),
            h('div', { class: 'row' }, button(t('Erişim Analizi'), { kind: 'ghost', iconName: 'shield', onClick: () => ctx.navigate('access', { tab: 'record' }) }))),
          h('div', { class: 'card-pad' }, result)));
      guard(picker, async () => {
        const rows = await loadOwd();
        if (disposed) return;
        const possible = t('Kural olabilir (Özel / Salt okunur)');
        const items = rows.map((r) => ({ value: r.name, label: r.label, sub: `${r.name} · ${owdShort(r.internal)}`, group: r.rulesPossible ? possible : t('Kural gerekmez') }))
          .sort((a, b) => (a.group === b.group ? 0 : a.group === possible ? -1 : 1));
        picker.replaceChildren(combobox({ items, value: state.obj, placeholder: t('Nesne seçin…'), onSelect: (i) => { state.obj = i.value; syncParams(); showObj(); } }));
        showObj();
      });
      function showObj() {
        if (!state.obj) return showAll();
        guard(result, async () => {
          const rows = await loadOwd();
          const row = rows.find((r) => r.name === state.obj);
          if (!row) { result.replaceChildren(emptyState('alert', t('Nesne bulunamadı'), t('{object} paylaşım modeli olan nesneler arasında yok.', { object: state.obj }))); return; }
          const [list, { rolesById }, [defs]] = await Promise.all([loadRuleShares(row.name), loadRoles().catch(() => ({ rolesById: new Map() })),
            row.rulesPossible ? loadRuleDefs([row.name]) : [[]]]);
          await resolveIds(list.map((s) => s.targetId));
          if (disposed || state.obj !== row.name) return;
          const summary = h('div', { class: 'row sh-summary' },
            h('span', {}, `${t('Dahili:')} `, owdPill(row.internal)), h('span', {}, `${t('Harici:')} `, owdPill(row.external)),
            h('span', { class: 'muted small' }, t('Hiyerarşi: {value}', { value: row.hierarchy.label })), h('span', { class: 'spacer' }),
            list.length ? button(t('Satırlar CSV'), { iconName: 'download', onClick: () => downloadText(`${row.name}-kural-paylasimlari.csv`, toCsv(...splitCsv(ruleSharesCsv(list.map((s) => ({ ...s, obj: row.name, target: describeTarget(s.targetId, lookups(rolesById)) })))))) }) : '');
          if (!row.rulesPossible) {
            result.replaceChildren(summary, emptyState('check', t('Bu nesnede sharing rule olamaz'),
              row.internal?.parent ? t('Erişimi üst kayıt belirliyor (Controlled by Parent).') : row.hasShare ? t('Varsayılan erişim zaten herkese açık; kural yalnızca Özel/Salt okunur nesnelerde tanımlanır.') : t('Bu nesnenin Share tablosu yok.')));
            return;
          }
          result.replaceChildren(summary, defsSection(defs, row.name, false),
            h('h3', { class: 'sh-sub' }, t('Oluşan paylaşım satırları ({n})', { n: list.length })),
            list.length ? ruleTable(list.map((s) => ({ ...s, obj: row.name })), rolesById, false)
              : emptyState('lock', t('Kural kaynaklı paylaşım yok'), t('{object} tablosunda RowCause = Rule satırı bulunmadı. Kural tanımlı olsa bile henüz kayıt eşleşmemiş olabilir.', { object: row.shareObject })));
        });
      }
      function showAll() {
        const scanned = [...ruleShares].filter(([, v]) => Array.isArray(v) && v.length);
        const defs = [...ruleDefs].filter(([, v]) => !Array.isArray(v) || v.length);
        const defErr = defs.find(([, v]) => v instanceof Error)?.[1];
        const allDefs = defErr ?? defs.flatMap(([, v]) => v);
        if (!scanned.length && !defs.length && !(scan && !scan.running)) {
          result.replaceChildren(emptyState('lock', t('Bir nesne seçin'), t('Ya da tüm Özel/Salt okunur nesnelerin kural paylaşımlarını tek seferde tarayın.'),
            button(scan?.running ? t('Taranıyor…') : t('Tüm nesneleri tara'), { kind: 'primary', iconName: 'search', disabled: scan?.running, onClick: () => guard(result, async () => { await scanAll(() => {}); if (!disposed && !state.obj) showAll(); }) })));
          return;
        }
        guard(result, async () => {
          const { rolesById } = await loadRoles().catch(() => ({ rolesById: new Map() }));
          if (disposed || state.obj) return;
          result.replaceChildren(h('p', { class: 'muted small' }, defErr
            ? t('{n} nesne tarandı; {withShares} nesnede kural kaynaklı paylaşım var.', { n: scan?.total ?? scanned.length, withShares: scanned.length })
            : t('{n} nesne tarandı; {defs} kural tanımı, {withShares} nesnede kural kaynaklı paylaşım var.', { n: scan?.total ?? scanned.length, defs: allDefs.length, withShares: scanned.length })),
            defsSection(allDefs, 'tum-nesneler', true),
            h('h3', { class: 'sh-sub' }, t('Oluşan paylaşım satırları')),
            scanned.length ? ruleTable(scanned.flatMap(([obj, list]) => list.map((s) => ({ ...s, obj }))), rolesById, true)
              : h('p', { class: 'muted small' }, t('Hiçbir Share tablosunda RowCause = Rule satırı yok.')));
        });
      }
    }
    function defsSection(defs, fileKey, withObj) {
      const head = (n) => h('div', { class: 'row' }, h('h3', { class: 'sh-sub grow' }, n == null ? t('Kural tanımları') : t('Kural tanımları ({n})', { n })),
        n ? button(t('Kurallar CSV'), { iconName: 'download', onClick: () => downloadText(`${fileKey}-paylasim-kurallari.csv`, toCsv(...splitCsv(sharingRulesCsv(defs)))) }) : '');
      if (defs instanceof Error) {
        return h('div', { class: 'stack' }, head(null), h('div', { class: 'callout warn' }, icon('alert', 16),
          h('div', { class: 'grow small' }, h('strong', {}, `${t('Kural tanımları okunamadı:')} `), defs.message,
            ` ${t('(Metadata API için "Modify All Data" veya "Customize Application" yetkisi gerekir.)')}`)));
      }
      if (!defs.length) return h('div', { class: 'stack' }, head(0), h('p', { class: 'muted small' }, t('Bu nesnede tanımlı sharing rule yok.')));
      return h('div', { class: 'stack' }, head(defs.length), dataTable({
        rows: defs,
        columns: [
          withObj ? { key: 'object', label: t('Nesne'), render: (r) => h('a', { class: 'setup-link', href: '#', onclick: (e) => { e.preventDefault(); state.obj = r.object; syncParams(); render(); } }, r.object) } : null,
          { key: 'label', label: t('Kural'), render: (r) => h('div', { class: 'sh-obj' }, h('strong', {}, r.label), h('span', { class: 'mono muted' }, r.name),
            r.description ? h('span', { class: 'muted small' }, r.description) : '') },
          { key: 'typeLabel', label: t('Tür'), render: (r) => pill(r.typeLabel, RULE_TONE[r.type] ?? '') },
          { key: 'source', label: t('Kimin kayıtları / Kriter'), render: (r) => h('div', { class: 'sh-crit small' },
            r.type === 'owner' ? t('Sahibi: {source}', { source: r.source }) : r.source || h('span', { class: 'muted' }, '—'),
            r.includeAll ? h('div', { class: 'muted' }, t('Tüm kullanıcıların kayıtları dahil')) : '') },
          { key: 'target', label: t('Kime'), render: (r) => h('span', { class: 'small' }, r.target) },
          { key: 'accessLevel', label: t('Erişim'), value: (r) => accessLabel(r.accessLevel), render: (r) => pill(accessLabel(r.accessLevel), r.accessLevel === 'Read' ? 'info' : 'ok') },
          defs.some((r) => r.extra.length) ? { key: 'extra', label: 'Contact / Opportunity / Case', value: (r) => r.extra.map((e) => e.value).join(' '),
            render: (r) => h('span', { class: 'small' }, r.extra.map((e) => `${e.label}: ${accessLabel(e.value)}`).join(' · ')) } : null,
        ].filter(Boolean),
      }));
    }
    function ruleTable(rows, rolesById, withObj) {
      const look = lookups(rolesById);
      const data = rows.map((r) => ({ ...r, target: describeTarget(r.targetId, look) }));
      return dataTable({
        rows: data,
        columns: [
          withObj ? { key: 'obj', label: t('Nesne'), render: (r) => h('a', { class: 'setup-link', href: '#', onclick: (e) => { e.preventDefault(); state.obj = r.obj; syncParams(); render(); } }, r.obj) } : null,
          { key: 'target', label: t('Paylaşılan'), value: (r) => r.target.name, render: (r) => targetCell(r.target) },
          { key: 'cause', label: t('Kaynak'), value: (r) => causeLabel(r.cause), render: (r) => causeLabel(r.cause) },
          { key: 'access', label: t('Erişim'), value: (r) => accessLabel(r.access), render: (r) => pill(accessLabel(r.access), r.access === 'Read' ? 'info' : 'ok') },
          data.some((r) => r.extra.length) ? { key: 'extra', label: 'Contact / Opportunity / Case', value: (r) => r.extra.map((e) => e.value).join(' '),
            render: (r) => h('span', { class: 'small' }, r.extra.map((e) => `${e.label}: ${accessLabel(e.value)}`).join(' · ')) } : null,
          { key: 'records', label: t('Kayıt'), num: true, render: (r) => fmt(r.records) },
        ].filter(Boolean),
      });
    }
    function targetCell(tg) {
      const link = tg.groupId && /^(Regular|Queue)$/.test(tg.kind)
        ? h('a', { class: 'setup-link', href: '#', onclick: (e) => { e.preventDefault(); switchTab('groups', { group: tg.groupId }); } }, tg.name)
        : tg.roleId ? h('a', { class: 'setup-link', href: '#', onclick: (e) => { e.preventDefault(); switchTab('roles', { role: tg.roleId }); } }, tg.name)
          : h('span', {}, tg.name);
      return h('div', { class: 'sh-target' }, link, h('span', { class: 'muted small' }, tg.type));
    }

    // --- 3. Roles ------------------------------------------------------------------------------------------
    function renderRoles() {
      const treeHost = h('div', { class: 'sh-tree' });
      const portalHost = h('span', {});
      const collapsed = new Set();
      let expandAll = false;
      let data = null;
      body.replaceChildren(h('section', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' },
            searchInput(t('Rol ara…'), (v) => { state.roleQuery = v; draw(); }, { value: state.roleQuery }), portalHost),
          h('div', { class: 'row' },
            button(t('Tümünü aç'), { kind: 'ghost', onClick: () => { collapsed.clear(); draw(); } }),
            button(t('Tümünü kapat'), { kind: 'ghost', onClick: () => { data && data.roles.forEach((r) => collapsed.add(id15(r.Id))); draw(); } }),
            extLink(SETUP.roles, t('Roller')))),
        treeHost));
      const draw = () => {
        if (!data) return;
        const roles = data.roles.filter((r) => isPortalRole(r) === state.portal);
        const portalCount = data.roles.filter(isPortalRole).length;
        portalHost.replaceChildren(segmented([{ value: 'internal', label: t('Dahili'), count: data.roles.length - portalCount }, { value: 'portal', label: t('Portal / topluluk'), count: portalCount }],
          state.portal ? 'portal' : 'internal', (v) => { state.portal = v === 'portal'; draw(); }));
        const tree = filterTree(buildRoleTree(roles, data.counts), state.roleQuery);
        expandAll = Boolean(state.roleQuery);
        const flat = flattenTree(tree, collapsed, { expandAll });
        if (!flat.length) {
          treeHost.replaceChildren(h('div', { class: 'card-pad' }, emptyState('user', state.roleQuery ? t('Eşleşen rol yok') : t('Rol yok'), state.portal ? t('Bu org\'da portal/topluluk rolü yok.') : '')));
          return;
        }
        treeHost.replaceChildren(h('ul', { class: 'sh-roles', role: 'tree' }, flat.map((n) => {
          const key = id15(n.role.Id);
          const open = expandAll || !collapsed.has(key);
          return h('li', { class: `sh-role${n.matched ? ' matched' : ''}${id15(state.role) === key ? ' active' : ''}`, role: 'treeitem', style: `--depth:${n.depth}`, 'aria-expanded': n.children.length ? String(open) : undefined },
            n.children.length ? h('button', { class: `sh-twisty${open ? ' open' : ''}`, type: 'button', title: open ? t('Kapat') : t('Aç'), 'aria-label': open ? t('Kapat') : t('Aç'), onclick: () => { if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key); draw(); } }, icon('chevron', 14)) : h('span', { class: 'sh-twisty' }),
            h('button', { class: 'sh-role-name', type: 'button', onclick: () => { state.role = n.role.Id; syncParams(); draw(); openRole(n.role, data); } },
              h('span', {}, n.role.Name)),
            h('span', { class: 'sh-count', title: t('Doğrudan bu roldeki aktif kullanıcı') }, icon('user', 12), fmt(n.users)),
            n.children.length ? h('span', { class: 'muted small sh-total', title: t('Alt rollerle birlikte aktif kullanıcı') }, t('toplam {n}', { n: fmt(n.total) })) : '');
        })));
      };
      guard(treeHost, async () => {
        data = await loadRoles();
        if (disposed) return;
        if (data.roles.length > 300) data.roles.forEach((r) => { if (r.ParentRoleId) collapsed.add(id15(r.Id)); });
        const pre = state.role && data.rolesById.get(id15(state.role));
        if (pre) {
          state.portal = isPortalRole(pre);
          roleChain(pre.Id, data.rolesById).forEach((rid) => collapsed.delete(id15(rid)));
          openRole(pre, data);
        }
        draw();
      });
    }
    function openRole(role, data) {
      const content = h('div', { class: 'stack' });
      const chain = roleChain(role.Id, data.rolesById).map((rid) => data.rolesById.get(id15(rid))?.Name ?? rid).reverse();
      drawer(role.Name, chain.length > 1 ? chain.join(' › ') : t('En üst rol'), content, { wide: true });
      guard(content, async () => {
        const users = await client.query(roleUsersQuery(role.Id));
        content.replaceChildren(
          h('div', { class: 'row' }, extLink(SETUP.role(role.Id), t('Setup\'ta aç')), h('span', { class: 'muted small' }, t('API adı: {name}', { name: role.DeveloperName }))),
          users.length ? dataTable({
            rows: users,
            columns: [
              { key: 'Name', label: t('Kullanıcı'), render: (u) => h('div', { class: 'sh-target' }, h('a', { class: 'setup-link', href: client.orgUrl(SETUP.user(u.Id)), target: '_blank', rel: 'noopener' }, u.Name), h('span', { class: 'muted small' }, u.Username)) },
              { key: 'Profile', label: t('Profil'), value: (u) => u.Profile?.Name, render: (u) => u.Profile?.Name ?? '' },
              { key: 'IsActive', label: t('Durum'), render: (u) => (u.IsActive ? pill(t('Aktif'), 'ok') : pill(t('Pasif'))) },
              { key: 'act', label: '', render: (u) => button(t('Erişim Analizi'), { kind: 'ghost', iconName: 'shield', onClick: () => ctx.navigate('access', { tab: 'record', user: u.Id }) }) },
            ],
          }) : emptyState('user', t('Bu rolde kullanıcı yok'), ''));
      });
    }

    // --- 4. Groups & queues ----------------------------------------------------------------------------------
    function renderGroups() {
      const tableHost = h('div', {});
      const typeHost = h('span', {});
      let data = null;
      body.replaceChildren(h('section', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, searchInput(t('Grup / kuyruk ara…'), (v) => { state.groupQuery = v; draw(); }, { value: state.groupQuery }), typeHost),
          h('div', { class: 'row' }, extLink(SETUP.groups, t('Public group\'lar')), extLink(SETUP.queues, t('Kuyruklar')))),
        tableHost));
      const draw = () => {
        if (!data) return;
        const count = (type) => data.groups.filter((g) => g.Type === type).length;
        typeHost.replaceChildren(segmented([{ value: 'all', label: t('Tümü'), count: data.groups.length }, { value: 'Regular', label: 'Public group', count: count('Regular') }, { value: 'Queue', label: t('Kuyruk'), count: count('Queue') }],
          state.groupType, (v) => { state.groupType = v; draw(); }));
        const shown = filterGroups(data.groups, { query: state.groupQuery, type: state.groupType });
        const refs = ruleSharesByTarget(ruleShares);
        tableHost.replaceChildren(shown.length ? dataTable({
          rows: shown,
          onRowClick: (g) => { state.group = g.Id; syncParams(); openGroup(g, data); },
          rowClass: (g) => (id15(g.Id) === id15(state.group) ? 'sh-active' : ''),
          columns: [
            { key: 'Name', label: t('Ad'), render: (g) => h('div', { class: 'sh-obj' }, h('strong', {}, g.Name), h('span', { class: 'mono muted' }, g.DeveloperName)) },
            { key: 'Type', label: t('Tür'), render: (g) => pill(g.Type === 'Queue' ? t('Kuyruk') : 'Public group', g.Type === 'Queue' ? 'warn' : 'info') },
            { key: 'members', label: t('Üye'), num: true, value: (g) => data.counts.get(id15(g.Id)) ?? 0, render: (g) => fmt(data.counts.get(id15(g.Id)) ?? 0) },
            { key: 'objs', label: t('Kuyruk nesneleri'), value: (g) => (data.queues.get(id15(g.Id)) ?? []).join(', '), render: (g) => h('span', { class: 'small' }, (data.queues.get(id15(g.Id)) ?? []).join(', ')) },
            { key: 'refs', label: t('Kural paylaşımı'), num: true, value: (g) => refs.get(id15(g.Id))?.length ?? (scan ? 0 : -1),
              render: (g) => (refs.get(id15(g.Id))?.length ? pill(t('{n} nesne', { n: new Set(refs.get(id15(g.Id)).map((x) => x.obj)).size }), 'info') : h('span', { class: 'muted small' }, scan && !scan.running ? '0' : '—')) },
          ],
        }) : h('div', { class: 'card-pad' }, emptyState('user', data.groups.length ? t('Eşleşen grup yok') : t('Public group veya kuyruk yok'), data.groups.length ? t('Aramayı değiştirin.') : t('Bu org\'da Type = Regular/Queue grup bulunmadı.'))));
      };
      guard(tableHost, async () => {
        data = await loadGroups();
        if (disposed) return;
        draw();
        const pre = state.group && data.groups.find((g) => id15(g.Id) === id15(state.group));
        if (pre) openGroup(pre, data);
      });
    }
    function openGroup(g, data) {
      const content = h('div', { class: 'stack' });
      const objs = data.queues.get(id15(g.Id)) ?? [];
      drawer(g.Name, `${g.Type === 'Queue' ? t('Kuyruk') : 'Public group'} · ${g.DeveloperName}`, content, { wide: true });
      guard(content, async () => {
        const [members, { rolesById }] = await Promise.all([client.query(groupMembersQuery(g.Id)), loadRoles().catch(() => ({ rolesById: new Map() }))]);
        await resolveIds(members.map((m) => m.UserOrGroupId));
        if (disposed) return;
        const rows = memberRows(members, lookups(rolesById));
        const refsHost = h('div', {});
        const drawRefs = () => {
          const refs = ruleSharesByTarget(ruleShares).get(id15(g.Id)) ?? [];
          if (!scan || scan.running) {
            refsHost.replaceChildren(h('div', { class: 'row' }, h('span', { class: 'muted small grow' }, scan?.running ? t('Taranıyor… {done}/{total}', { done: scan.done, total: scan.total }) : t('Hangi nesnelerde kural paylaşımı aldığını görmek için Özel/Salt okunur nesneleri tarayın.')),
              scan?.running ? '' : button(t('Nesneleri tara'), { iconName: 'search', onClick: () => scanAll(drawRefs) })));
            return;
          }
          refsHost.replaceChildren(refs.length ? dataTable({
            rows: refs,
            columns: [
              { key: 'obj', label: t('Nesne'), render: (r) => h('a', { class: 'setup-link', href: '#', onclick: (e) => { e.preventDefault(); document.querySelector('.drawer-backdrop')?.remove(); switchTab('rules', { obj: r.obj }); } }, r.obj) },
              { key: 'cause', label: t('Kaynak'), render: (r) => causeLabel(r.cause) },
              { key: 'access', label: t('Erişim'), render: (r) => accessLabel(r.access) },
              { key: 'records', label: t('Kayıt'), num: true, render: (r) => fmt(r.records) },
            ],
          }) : h('p', { class: 'muted small' }, t('Bu grup hiçbir nesnede kural kaynaklı paylaşım almıyor.')));
        };
        drawRefs();
        content.replaceChildren(
          h('div', { class: 'row' }, extLink(g.Type === 'Queue' ? SETUP.queue(g.Id) : SETUP.group(g.Id), t('Setup\'ta aç')),
            g.Email ? h('span', { class: 'muted small' }, g.Email) : '',
            g.Type === 'Regular' ? h('span', { class: 'muted small' }, g.DoesIncludeBosses ? t('Hiyerarşiyle erişim: açık') : t('Hiyerarşiyle erişim: kapalı')) : ''),
          objs.length ? h('p', { class: 'small' }, h('strong', {}, `${t('Kuyruk nesneleri:')} `), objs.join(', ')) : '',
          h('h4', { class: 'sh-h4' }, t('Üyeler ({n})', { n: fmt(rows.length) })),
          rows.length ? dataTable({
            rows,
            columns: [
              { key: 'name', label: t('Üye'), render: (m) => h('div', { class: 'sh-target' },
                m.kind === 'user' ? h('a', { class: 'setup-link', href: client.orgUrl(SETUP.user(m.id)), target: '_blank', rel: 'noopener' }, m.name)
                  : m.groupId && /^(Regular|Queue)$/.test(m.kind) ? h('a', { class: 'setup-link', href: '#', onclick: (e) => { e.preventDefault(); const sub = data.groups.find((x) => id15(x.Id) === id15(m.groupId)); if (sub) { state.group = sub.Id; syncParams(); openGroup(sub, data); } } }, m.name)
                    : h('span', {}, m.name),
                m.sub ? h('span', { class: 'muted small' }, m.sub) : '') },
              { key: 'type', label: t('Tür'), render: (m) => h('span', {}, m.type, m.inactive ? ' ' : '', m.inactive ? pill(t('Pasif')) : '') },
            ],
          }) : emptyState('user', t('Üye yok'), ''),
          h('h4', { class: 'sh-h4' }, t('Kural paylaşımları')),
          refsHost);
      });
    }

    render();
    return () => { disposed = true; document.querySelector('.drawer-backdrop')?.remove(); };
  },
};
