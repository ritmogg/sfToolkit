import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, toggle, loading, pill, stat, downloadText, emptyState } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import { t, tk, fmtNumber } from '../i18n/index.js';
import { mapLimit } from '../lib/sfApi.js';
import {
  RISK_LEVELS, availablePerms, permSetQueries, mutingQueries, GROUP_QUERY, profileUserQueries, assignmentQueries, mergeById,
  mutedByGroup, buildSources, sourceSetupUrl, userSetupUrl, sourceKindLabel, riskLevelLabel, resolveRisk, filterUsers, byPermission, bySource,
  unusedSources, riskFindings, csvRows, csvColumns, isSystemUser, STALE_DAYS, BROAD_ASSIGNMENT, daysSince,
} from '../lib/permRisk.js';

// Yetki Riski — read-only. Every call is a GET query; nothing is written to the org.

const VIEWS = [
  { value: 'perm', label: tk('Yetkiye göre') },
  { value: 'user', label: tk('Kullanıcıya göre') },
  { value: 'source', label: tk('Kaynaklar') },
];
const FINDING_TONE = { critical: 'danger', warning: 'warn', info: 'info' };
const FINDING_LABEL = { critical: tk('Kritik'), warning: tk('Uyarı'), info: tk('Bilgi') };
const n = (x) => fmtNumber(Number(x ?? 0));

export default {
  id: 'permRisk',
  title: tk('Yetki Riski'),
  icon: 'shield',
  description: tk('Güçlü sistem yetkilerine (Modify All Data, Author Apex…) sahip kullanıcılar ve yetkinin hangi profil, permission set ya da gruptan geldiği.'),
  mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const state = {
      view: VIEWS.some((v) => v.value === p.get('view')) ? p.get('view') : 'perm',
      includeInactive: p.get('inactive') === '1',
      excludeSystem: p.get('system') === '0',
      search: p.get('q') ?? '',
      data: null, // {perms, sources, users, findings}
    };
    let seq = 0;
    let disposed = false;

    const sync = () => ctx.setParams?.({
      view: state.view === 'perm' ? '' : state.view,
      inactive: state.includeInactive ? '1' : '',
      system: state.excludeSystem ? '0' : '',
      q: state.search,
    });

    const orgLink = (path, text, cls = 'setup-link', title = t('Salesforce Setup\'ta aç')) => (path
      ? h('a', { class: cls, href: client.orgUrl(path), target: '_blank', rel: 'noopener', title }, text)
      : h('span', {}, text));

    // --- Layout -------------------------------------------------------------------------------
    const tilesHost = h('div', { class: 'stats prk-tiles' });
    const findingsHost = h('div', { class: 'prk-findings' });
    const errorsHost = h('div', { class: 'prk-errors' });
    const bodyHost = h('div', { class: 'prk-body' }, loading(t('Yetkiler taranıyor…')));
    const countHost = h('span', { class: 'muted small' });

    el.append(h('div', { class: 'stack prk' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('Özet')), h('span', { class: 'muted small row nowrap' }, icon('lock', 14), t('Salt okunur: yalnızca sorgu çalıştırılır.'))),
          button(t('Yenile'), { iconName: 'history', onClick: () => load() })),
        h('div', { class: 'prk-summary' }, tilesHost, errorsHost, findingsHost)),
      h('div', { class: 'card' },
        h('div', { class: 'card-head prk-toolbar' },
          h('div', { class: 'row nowrap' },
            segmented(VIEWS.map((v) => ({ ...v, label: t(v.label) })), state.view, (v) => { state.view = v; sync(); render(); }),
            countHost),
          button('CSV', { iconName: 'download', title: t('Kullanıcı × yetki satırlarını CSV indir'), onClick: exportCsv })),
        h('div', { class: 'row prk-filters' },
          searchInput(t('Kullanıcı, profil, yetki, kaynak ara…'), (v) => { state.search = v; sync(); render(); }, { value: state.search }),
          toggle(t('Pasif kullanıcıları dahil et'), state.includeInactive, (v) => { state.includeInactive = v; sync(); render(); }),
          toggle(t('Entegrasyon/sistem kullanıcılarını gizle'), state.excludeSystem, (v) => { state.excludeSystem = v; sync(); render(); })),
        bodyHost)));

    // --- Loading -------------------------------------------------------------------------------
    const errors = new Map(); // step → {label, message}
    const showErrors = () => errorsHost.replaceChildren(...[...errors.values()].map((e) => h('div', { class: 'callout warn' }, icon('alert', 16),
      h('div', { class: 'grow' }, h('strong', {}, t('{label} alınamadı. ', { label: t(e.label) })), e.message, e.effect ? h('div', { class: 'small' }, t(e.effect)) : ''),
      button(t('Tekrar dene'), { onClick: () => load() }))));
    const step = async (id, label, effect, fn, fallback) => {
      try {
        return await fn();
      } catch (err) {
        errors.set(id, { label, effect, message: err?.message ?? String(err) });
        return fallback;
      }
    };
    const runAll = (queries) => mapLimit(queries, 4, (q) => client.query(q));

    async function load() {
      const mine = ++seq;
      const stale = () => disposed || mine !== seq;
      errors.clear();
      showErrors();
      state.data = null;
      tilesHost.replaceChildren(stat('…', t('Riskli yetkili kullanıcı')));
      findingsHost.replaceChildren('');
      bodyHost.replaceChildren(loading(t('Yetkiler taranıyor…')));

      const describe = await step('describe', tk('PermissionSet alan listesi'), tk('Riskli yetki listesi belirlenemedi.'), () => client.describe('PermissionSet'), null);
      if (stale()) return;
      if (!describe) { showErrors(); bodyHost.replaceChildren(''); tilesHost.replaceChildren(''); return; }
      const perms = availablePerms(describe.fields.map((f) => f.name));

      const [permSets, groups, components] = await Promise.all([
        step('permSets', tk('Profil ve permission set yetkileri'), tk('Kaynaklar okunamadığı için kullanıcılar hesaplanamadı.'), async () => mergeById(await runAll(permSetQueries(perms))), null),
        step('groups', tk('Permission set grupları'), tk('Grup adları yerine iç adlar gösteriliyor; grup durumu kontrol edilmedi.'), () => client.query(GROUP_QUERY), []),
        step('muting', tk('Muting permission set\'leri'), tk('Gruplardaki susturulmuş (muting) yetkiler düşülmedi; grup kaynakları fazla görünebilir.'), async () => (await runAll(mutingQueries(perms))).flat(), []),
      ]);
      if (stale()) return;
      if (!permSets) { showErrors(); bodyHost.replaceChildren(''); tilesHost.replaceChildren(''); return; }
      const sources = buildSources(permSets, perms, { groups, muting: mutedByGroup(components, perms) });
      const granting = [...sources.values()].filter((s) => s.fields.length);
      const profileIds = granting.filter((s) => s.kind === 'profile').map((s) => s.profileId);
      const psIds = granting.filter((s) => s.kind !== 'profile').map((s) => s.psId);

      const [users, assignments] = await Promise.all([
        step('users', tk('Profil kullanıcıları'), tk('Profilden gelen yetkiler eksik; yalnızca atamalar gösteriliyor.'), async () => (await runAll(profileUserQueries(profileIds))).flat(), []),
        step('assign', tk('Permission set atamaları'), tk('Permission set ve gruplardan gelen yetkiler eksik; yalnızca profiller gösteriliyor.'), async () => (await runAll(assignmentQueries(psIds))).flat(), []),
      ]);
      if (stale()) return;
      const resolved = resolveRisk({ perms, sources, users, assignments });
      state.data = { perms, sources, users: resolved.users, findings: riskFindings(resolved.users, sources) };
      showErrors();
      render();
    }

    // --- Rendering ------------------------------------------------------------------------------
    const visible = () => filterUsers(state.data.users, state);

    const sevPill = (sev) => pill(riskLevelLabel(sev), RISK_LEVELS[sev].tone);
    const sourceChip = (s, { muted = false } = {}) => h('a', {
      class: `prk-src prk-src-${s.kind}${muted ? ' prk-muted' : ''}`,
      href: client.orgUrl(sourceSetupUrl(s)), target: '_blank', rel: 'noopener',
      title: s.namespace ? t('{kind} (paket: {ns}) — Setup\'ta aç', { kind: sourceKindLabel(s.kind), ns: s.namespace }) : t('{kind} — Setup\'ta aç', { kind: sourceKindLabel(s.kind) }),
    }, h('small', {}, sourceKindLabel(s.kind)), h('span', {}, s.name));
    const permChip = (perm, sources) => h('span', {
      class: `prk-perm ${RISK_LEVELS[perm.severity].tone}`,
      title: `${t(perm.why)}\n${t('Kaynak: {source}', { source: sources.map((s) => `${sourceKindLabel(s.kind)}: ${s.name}`).join(', ') })}`,
    }, perm.label);
    const userCell = (u) => h('div', { class: 'prk-user' },
      h('div', { class: 'row nowrap prk-user-name' },
        orgLink(userSetupUrl(u.id), u.name, 'setup-link prk-ellipsis', t('Kullanıcıyı Setup\'ta aç')),
        u.isActive ? '' : pill(t('Pasif')),
        isSystemUser(u) ? pill(t('Sistem'), 'info') : ''),
      h('span', { class: 'muted small prk-ellipsis' }, u.username));
    const lastLogin = (u) => {
      const d = daysSince(u.lastLogin);
      if (d == null) return h('span', { class: 'muted' }, t('Hiç'));
      return h('span', { class: d >= STALE_DAYS ? 'prk-stale' : '', title: formatDate(u.lastLogin) }, d === 0 ? t('Bugün') : t('{n} gün önce', { n: n(d) }));
    };
    const assignLink = (u) => h('a', { class: 'icon-btn', href: `#/permAssign?user=${u.id}`, title: t('Yetki atamalarını aç (Yetki Atama)') }, icon('key', 16));

    function renderSummary(users) {
      const { perms, findings } = state.data;
      const count = (field) => users.filter((u) => u.perms.some((g) => g.field === field)).length;
      const has = (field) => perms.some((x) => x.field === field);
      const critical = users.filter((u) => u.top === 'critical').length;
      tilesHost.replaceChildren(
        stat(n(users.length), t('Riskli yetkili kullanıcı')),
        stat(n(critical), t('Kritik yetkili'), { tone: critical ? 'danger' : 'ok' }),
        has('PermissionsModifyAllData') ? stat(n(count('PermissionsModifyAllData')), 'Modify All Data', { tone: 'danger' }) : '',
        has('PermissionsViewAllData') ? stat(n(count('PermissionsViewAllData')), 'View All Data', { tone: 'warn' }) : '',
        has('PermissionsAuthorApex') ? stat(n(count('PermissionsAuthorApex')), 'Author Apex') : '',
        stat(n(bySource(users, state.data.sources).length), t('Yetki veren kaynak'), { onClick: () => el.querySelector('.prk-toolbar .segmented button:nth-child(3)')?.click() }));
      const filtered = findings.filter((f) => !f.userId || users.some((u) => u.id === f.userId));
      findingsHost.replaceChildren(
        h('div', { class: 'row prk-findings-head' },
          h('strong', {}, t('Dikkat gerektirenler')),
          h('span', { class: 'muted small' }, t('{days}+ gün giriş yapmamış Modify All Data sahipleri, {max}\'ten fazla kullanıcıya atanmış Modify All Data set\'leri, güncel olmayan gruplar', { days: STALE_DAYS, max: BROAD_ASSIGNMENT }))),
        filtered.length
          ? h('ul', { class: 'prk-list' }, filtered.map((f) => h('li', { class: `prk-item ${FINDING_TONE[f.severity]}` },
            pill(t(FINDING_LABEL[f.severity]), FINDING_TONE[f.severity]),
            h('span', { class: 'prk-item-title' }, f.title),
            h('span', { class: 'muted small prk-ellipsis' }, f.detail),
            f.userId ? orgLink(userSetupUrl(f.userId), icon('external', 14), 'icon-btn', t('Kullanıcıyı Setup\'ta aç'))
              : f.sourceKey ? orgLink(sourceSetupUrl(state.data.sources.get(f.sourceKey)), icon('external', 14), 'icon-btn') : '')))
          : h('div', { class: 'prk-ok' }, icon('check', 16), h('span', {}, t('Bu filtrede işaretlenen bir durum yok.'))));
    }

    function render() {
      if (!state.data) return;
      const users = visible();
      renderSummary(users);
      const total = state.data.users.length;
      countHost.textContent = t('{shown} / {total} kullanıcı', { shown: n(users.length), total: n(total) });
      if (!total) {
        bodyHost.replaceChildren(emptyState('shield', t('Riskli yetkiye sahip kullanıcı bulunamadı'), t('Taranan yetkiler hiçbir kullanıcıya verilmemiş.')));
        return;
      }
      bodyHost.replaceChildren(state.view === 'user' ? renderUsers(users) : state.view === 'source' ? renderSources(users) : renderPerms(users));
    }

    function renderPerms(users) {
      const rows = byPermission(users, state.data.perms);
      return h('div', { class: 'prk-perms' }, rows.map(({ perm, users: holders }) => {
        const det = h('details', { class: 'prk-perm-row', open: holders.length && holders.length <= 3 && perm.severity === 'critical' ? true : undefined },
          h('summary', {},
            icon('chevron', 14),
            sevPill(perm.severity),
            h('div', { class: 'prk-perm-text' }, h('strong', {}, perm.label), h('span', { class: 'muted small prk-ellipsis' }, t(perm.why))),
            h('span', { class: `prk-count${holders.length ? '' : ' zero'}` }, n(holders.length), h('small', {}, ` ${t('kullanıcı')}`))),
          holders.length
            ? h('ul', { class: 'prk-holders' }, holders.map(({ user: u, sources }) => h('li', {},
              userCell(u),
              h('span', { class: 'muted small prk-ellipsis prk-profile' }, u.profileName),
              h('div', { class: 'prk-chips' }, sources.map((s) => sourceChip(s))),
              assignLink(u))))
            : h('p', { class: 'muted small prk-none' }, t('Bu filtrede bu yetkiye sahip kullanıcı yok.')));
        return det;
      }));
    }

    function renderUsers(users) {
      return dataTable({
        rows: users,
        pageSize: 100,
        rowClass: (u) => `prk-row-${u.top}`,
        columns: [
          { key: 'name', label: t('Kullanıcı'), class: 'prk-col-user', render: userCell },
          { key: 'profileName', label: t('Profil'), class: 'prk-col-profile' },
          { key: 'score', label: t('Risk puanı'), num: true, render: (u) => h('span', { class: 'row nowrap prk-score' }, u.top ? sevPill(u.top) : '', h('strong', {}, n(u.score))) },
          { key: 'perms', label: t('Riskli yetkiler'), class: 'prk-col-perms', value: (u) => u.perms.length, render: (u) => h('div', { class: 'prk-chips' }, u.perms.map((g) => permChip(g.perm, g.sources))) },
          { key: 'sources', label: t('Kaynaklar'), value: (u) => uniqueSources(u).length, render: (u) => h('div', { class: 'prk-chips' }, uniqueSources(u).map((s) => sourceChip(s))) },
          { key: 'lastLogin', label: t('Son giriş'), value: (u) => u.lastLogin ?? '', render: lastLogin },
          { key: 'actions', label: '', value: () => '', render: assignLink },
        ],
      });
    }
    const uniqueSources = (u) => [...new Map(u.perms.flatMap((g) => g.sources).map((s) => [s.key, s])).values()];

    function renderSources(users) {
      const rows = bySource(users, state.data.sources);
      const permOf = new Map(state.data.perms.map((x) => [x.field, x]));
      const unused = unusedSources(state.data.sources, rows);
      return h('div', {},
        h('p', { class: 'muted small prk-hint' }, t('Yetkiyi azaltmak için düzeltilecek yer burası: bir profili ya da set\'i daraltmak, satırdaki tüm kullanıcıları etkiler. Sıralama: puan × kullanıcı sayısı.')),
        dataTable({
          rows,
          pageSize: 100,
          columns: [
            { key: 'name', label: t('Kaynak'), class: 'prk-col-user', value: (r) => r.source.name, render: (r) => h('div', { class: 'prk-user' },
              orgLink(sourceSetupUrl(r.source), r.source.name, 'setup-link prk-src-name'),
              h('span', { class: 'muted small' }, r.source.namespace ? t('Paket: {ns}', { ns: r.source.namespace }) : '')) },
            { key: 'kind', label: t('Tür'), value: (r) => sourceKindLabel(r.source.kind), render: (r) => h('span', { class: `prk-kind prk-src-${r.source.kind}` }, sourceKindLabel(r.source.kind)) },
            { key: 'perms', label: t('Verdiği riskli yetkiler'), value: (r) => r.source.fields.length, render: (r) => h('div', { class: 'prk-chips' },
              r.source.fields.map((f) => permChip(permOf.get(f), [r.source])),
              r.source.muted.map((f) => h('span', { class: 'prk-perm prk-muted', title: t('Grupta muting permission set ile susturulmuş') }, t('{perm} (susturuldu)', { perm: permOf.get(f).label })))) },
            { key: 'userCount', label: t('Kullanıcı'), num: true, render: (r) => n(r.userCount) },
            { key: 'score', label: t('Puan'), num: true, render: (r) => n(r.score) },
          ],
        }),
        unused.length ? h('details', { class: 'prk-unused' },
          h('summary', { class: 'muted small' }, t('Bu filtrede hiçbir kullanıcıya ulaşmayan {n} kaynak da riskli yetki veriyor (atanmamış ya da yalnızca pasif/gizlenen kullanıcılarda)', { n: n(unused.length) })),
          h('div', { class: 'prk-chips prk-unused-list' }, unused.map((s) => sourceChip(s)))) : '');
    }

    function exportCsv() {
      if (!state.data) return;
      downloadText(`yetki-riski-${new Date().toISOString().slice(0, 10)}.csv`, toDelimited(csvColumns(), csvRows(visible())));
    }

    load();
    return () => { disposed = true; };
  },
};
