import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, pill, stat, emptyState } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { mapLimit } from '../lib/sfApi.js';
import { userQuery } from '../lib/users.js';
import { cronJobTypeLabel, describeCron } from '../lib/jobs.js';
import { t, tk, locale } from '../i18n/index.js';
import {
  LEVELS, levelCounts, USER_ID_RE, SETUP_PATHS, PARALLEL, OWNED_OBJECT_MAX, ALERT_DETAIL_MAX, FIELD_UPDATE_DETAIL_MAX, FLOW_MAX,
  userFactsQuery, frozenQuery, userNotes, ownedObjectList, ownedCountQuery, openItemQueries, isSkippableCountError, ownedCheck,
  cronQuery, cronRows, cronCheck, dashboardQuery, dashboardRows, dashboardCheck,
  ALERT_LIST_QUERY, FIELD_UPDATE_LIST_QUERY, alertMatches, fieldUpdateMatch, alertsCheck,
  membershipQuery, groupSizeQuery, membershipRows, membershipCheck,
  pendingApprovalsQuery, reportsToQuery, reportsToRows, approvalsCheck,
  FLOW_LIST_QUERY, APEX_CLASS_QUERY, APEX_TRIGGER_QUERY, userMatcher, apexMatches, flowMatches, automationCheck,
  MANUAL_ITEMS, manualCheck,
} from '../lib/userImpact.js';

// Kullanıcı Pasifleştirme Etkisi — read-only: every call is a GET; nothing is deactivated,
// frozen or reassigned here.

const n = (x) => Number(x ?? 0).toLocaleString(locale());
const levelPill = (level) => pill(t(LEVELS[level].label), LEVELS[level].tone);

/** Server-side user search (orgs may have many users); inactive users included. */
function userPicker(ctx, { onSelect }) {
  const input = h('input', { type: 'text', placeholder: t('Kullanıcı ara (ad, kullanıcı adı, e-posta, profil)…'), autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false', 'aria-label': t('Kullanıcı') });
  const list = h('div', { class: 'combo-list', role: 'listbox', hidden: true });
  const root = h('div', { class: 'combo uim-user' }, icon('user', 16), input, list);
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
    }, h('span', {}, u.Name, u.IsActive ? '' : h('span', { class: 'pill uim-inline' }, t('Pasif'))),
    h('small', { class: 'muted' }, `${u.Username} · ${u.Profile?.Name ?? u.UserType ?? ''}`))) : [h('div', { class: 'combo-empty muted' }, t('Sonuç yok'))]));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const search = () => {
    const mine = ++seq;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const rows = await ctx.client.query(userQuery(input.value.trim(), 'all', { orderBy: 'IsActive DESC, Name', limit: 50 }));
        if (mine !== seq) return;
        shown = rows;
        active = 0;
        render();
      } catch (err) {
        if (mine === seq) { list.replaceChildren(h('div', { class: 'combo-empty muted' }, err.message)); list.hidden = false; }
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
  return { root, setName: (name) => { input.value = name; } };
}

export default {
  id: 'userImpact',
  title: tk('Kullanıcı Pasifleştirme Etkisi'),
  icon: 'user',
  description: tk("Bir kullanıcıyı pasif yapmadan önce sahip olduğu kayıtları, zamanlanmış işleri, dashboard'ları, email alert'leri ve onu anan otomasyonları listeler."),
  mount(el, ctx) {
    const client = ctx.client;
    let seq = 0;
    let alive = true;
    let user = null;
    const results = new Map();

    const orgLink = (path, label, { cls = 'btn2 secondary', title = t('Salesforce Setup\'ta aç') } = {}) => h('a', { class: cls, href: client.orgUrl(path), target: '_blank', rel: 'noopener', title },
      cls.startsWith('btn2') ? icon('external', 16) : '', h('span', {}, label));
    const textLink = (path, label) => h('a', { href: client.orgUrl(path), target: '_blank', rel: 'noopener' }, label);
    const note = (text) => h('p', { class: 'muted small uim-note' }, text);

    const picker = userPicker(ctx, { onSelect: (u) => select(u.Id) });
    const factsHost = h('div', {});
    const notesHost = h('div', { class: 'stack uim-notes' });
    const tilesHost = h('div', { class: 'stats uim-tiles' });
    const stampHost = h('span', { class: 'muted small' });
    const listHost = h('div', { class: 'uim-list' });
    const summaryCard = h('div', { class: 'card', hidden: true },
      h('div', { class: 'card-head' },
        h('div', { class: 'row' }, h('h3', {}, t('Özet')), stampHost),
        button(t('Yeniden çalıştır'), { iconName: 'history', onClick: () => runAll() })),
      h('div', { class: 'card-pad' }, tilesHost,
        h('p', { class: 'muted small uim-hint' }, t('Salt-okunur: kullanıcı pasif yapılmaz, dondurulmaz, kayıtlar devredilmez. Her kontrol bağımsız çalışır.'))));
    const emptyHost = h('div', {}, emptyState('user', t('Bir kullanıcı seçin'), t('Pasif yapılırsa nelerin bozulabileceğini görmek için kullanıcı arayın.')));

    el.append(h('div', { class: 'stack uim-page' },
      h('div', { class: 'card card-pad uim-pick' }, h('div', { class: 'row' }, h('span', { class: 'muted small' }, t('Kullanıcı')), picker.root)),
      emptyHost, factsHost, notesHost, summaryCard, listHost));

    const CHECKS = [
      { id: 'owned', title: t('Sahip olduğu kayıtlar'), iconName: 'record', run: ownedRun },
      { id: 'jobs', title: t('Zamanlanmış işler'), iconName: 'calendar', links: [[SETUP_PATHS.scheduledJobs, 'Scheduled Jobs']], run: jobsRun },
      { id: 'dashboards', title: t("Dashboard'lar (running user)"), iconName: 'gauge', run: dashboardsRun },
      { id: 'alerts', title: t('Email alert ve field update'), iconName: 'mail', links: [[SETUP_PATHS.emailAlerts, 'Email Alerts'], [SETUP_PATHS.fieldUpdates, 'Field Updates']], run: alertsRun },
      { id: 'groups', title: t('Kuyruk ve grup üyelikleri'), iconName: 'user', links: [[SETUP_PATHS.queues, t('Kuyruklar')], [SETUP_PATHS.publicGroups, 'Public Groups']], run: groupsRun },
      { id: 'approvals', title: t('Onaylar ve bağlı kullanıcılar'), iconName: 'check', links: [[SETUP_PATHS.approvals, 'Approval Processes']], run: approvalsRun },
      { id: 'automation', title: t('Kullanıcıyı anan flow ve Apex'), iconName: 'flow', links: [[SETUP_PATHS.flows, 'Flows'], [SETUP_PATHS.apexClasses, 'Apex']], run: automationRun },
      { id: 'manual', title: t('Elle kontrol edilecekler'), iconName: 'alert', run: async () => manualRun() },
    ];
    const cards = new Map(CHECKS.map((c) => [c.id, makeCard(c)]));
    listHost.append(...[...cards.values()].map((c) => c.root));
    listHost.hidden = true;

    function makeCard(c) {
      const status = h('span', {});
      const summary = h('p', { class: 'uim-summary' });
      const detail = h('div', { class: 'uim-detail' });
      const links = (c.links ?? []).map(([path, label]) => orgLink(path, label));
      const root = h('section', { class: 'card uim-card', id: `uim-${c.id}` },
        h('div', { class: 'uim-head' },
          h('div', { class: 'uim-main' },
            h('div', { class: 'row' }, icon(c.iconName, 16), h('h3', {}, c.title), status),
            summary),
          links.length ? h('div', { class: 'row uim-links' }, links) : ''),
        detail);
      const set = (level, text, body) => {
        root.className = `card uim-card ${LEVELS[level]?.tone ?? ''}`;
        status.replaceChildren(LEVELS[level] ? levelPill(level) : '');
        summary.textContent = text;
        detail.replaceChildren(body ?? '');
      };
      return { root, set, busy: () => { root.className = 'card uim-card'; status.replaceChildren(h('span', { class: 'spinner sm' })); summary.textContent = t('Kontrol ediliyor…'); detail.replaceChildren(); } };
    }

    function renderTiles() {
      const c = levelCounts([...results.values()]);
      const pending = CHECKS.length - results.size;
      tilesHost.replaceChildren(
        stat(n(c.fail), t(LEVELS.fail.label), { tone: 'danger' }),
        stat(n(c.warn), t(LEVELS.warn.label), { tone: 'warn' }),
        stat(n(c.manual), t(LEVELS.manual.label), { tone: 'info' }),
        stat(n(c.ok), t(LEVELS.ok.label), { tone: 'ok' }),
        pending ? stat(n(pending), t('Sürüyor')) : '');
    }

    const withNotes = (body, notes = []) => h('div', {}, body || '', notes.map(note));

    // --- Checks (each returns {level, summary, body?}) ---------------------------------------------

    async function ownedRun() {
      const list = ownedObjectList(await client.describeGlobal());
      const id = user.Id;
      let failed = 0;
      const count = (soql) => client.rest(`/query/?q=${encodeURIComponent(soql)}`).then((r) => r.totalSize);
      const counts = (await mapLimit(list.objects, PARALLEL, (object) => count(ownedCountQuery(object, id))
        .then((c) => ({ object, count: c }), (err) => { if (!isSkippableCountError(err)) failed++; return { object, count: null }; })));
      const open = await mapLimit(openItemQueries(id), PARALLEL, (o) => count(o.soql).then((c) => ({ ...o, count: c }), () => ({ ...o, count: null })));
      const chk = ownedCheck(counts, open, { capped: list.capped, total: list.total, max: OWNED_OBJECT_MAX, failed });
      const rows = counts.filter((c) => c.count > 0).map((c) => ({ ...c, label: list.labels[c.object] ?? c.object })).sort((a, b) => b.count - a.count);
      const openShown = open.filter((o) => o.count !== null);
      return {
        ...chk,
        body: withNotes(h('div', {},
          openShown.some((o) => o.count > 0) ? h('div', { class: 'stats uim-counts' }, openShown.map((o) => stat(n(o.count), t(o.label), { tone: o.count ? 'warn' : '' }))) : '',
          rows.length ? dataTable({
            rows, pageSize: 50,
            columns: [
              { key: 'label', label: t('Nesne') },
              { key: 'object', label: t('API adı'), class: 'mono' },
              { key: 'count', label: t('Kayıt'), class: 'num', render: (r) => n(r.count) },
            ],
          }) : ''), [...chk.notes, t('Sayım yalnızca OwnerId alanı olan nesnelerde yapılır; paylaşım, ekip ve alt kayıt sahiplikleri sayılmaz.')]),
      };
    }

    async function jobsRun() {
      const rows = cronRows(await client.query(cronQuery(user.Id)), user.Id);
      const chk = cronCheck(rows);
      return {
        ...chk,
        body: rows.length ? dataTable({
          rows, pageSize: 50, rowClass: (r) => `uim-row-${r.level}`,
          columns: [
            { key: 'level', label: t('Durum'), value: (r) => LEVELS[r.level].rank, render: (r) => levelPill(r.level) },
            { key: 'name', label: t('İş') },
            { key: 'type', label: t('Tür'), render: (r) => cronJobTypeLabel(r.type) },
            { key: 'cron', label: t('Zamanlama'), render: (r) => h('span', { title: r.cron }, describeCron(r.cron) ?? r.cron) },
            { key: 'next', label: t('Sonraki çalışma'), value: (r) => Date.parse(r.next) || Infinity, render: (r) => (r.next ? formatDate(r.next) : '—') },
            { key: 'owner', label: t('İlişki'), render: (r) => (r.owner ? t('Sahibi') : t('Oluşturan')) },
          ],
        }) : '',
      };
    }

    async function dashboardsRun() {
      const rows = dashboardRows(await client.query(dashboardQuery(user.Id)));
      const chk = dashboardCheck(rows);
      return {
        ...chk,
        body: rows.length ? dataTable({
          rows, pageSize: 50, rowClass: (r) => `uim-row-${r.level}`,
          columns: [
            { key: 'level', label: t('Durum'), value: (r) => LEVELS[r.level].rank, render: (r) => levelPill(r.level) },
            { key: 'title', label: t('Dashboard'), render: (r) => textLink(SETUP_PATHS.dashboard(r.id), r.title) },
            { key: 'folder', label: t('Klasör') },
            { key: 'type', label: t('Tür'), render: (r) => (r.type === 'SpecifiedUser' ? t('Belirli kullanıcı') : r.type === 'LoggedInUser' ? t('Görüntüleyen kullanıcı (dinamik)') : r.type) },
          ],
        }) : '',
      };
    }

    async function alertsRun() {
      const errors = [];
      const safe = (label, p) => p.catch((err) => { errors.push(`${label}: ${err.message}`); return []; });
      const [alerts, updates] = await Promise.all([
        safe('WorkflowAlert', client.toolingQuery(ALERT_LIST_QUERY)),
        safe('WorkflowFieldUpdate', client.toolingQuery(FIELD_UPDATE_LIST_QUERY)),
      ]);
      if (errors.length === 2) throw new Error(errors.join(' · '));
      const who = { username: user.Username, email: user.Email };
      let failed = 0;
      const rows = [];
      const alertSlice = alerts.slice(0, ALERT_DETAIL_MAX);
      const updateSlice = updates.slice(0, FIELD_UPDATE_DETAIL_MAX);
      await mapLimit([...alertSlice.map((a) => ['WorkflowAlert', a]), ...updateSlice.map((u) => ['WorkflowFieldUpdate', u])], PARALLEL, async ([type, rec]) => {
        const meta = await client.toolingRecord(type, rec.Id).then((r) => r.Metadata, () => { failed++; return null; });
        if (!meta) return;
        if (type === 'WorkflowAlert') {
          for (const m of alertMatches(meta, who)) {
            rows.push({ kind: 'alert', id: rec.Id, name: `${rec.EntityDefinitionId ?? ''}.${rec.DeveloperName}`, level: m.level,
              how: m.how === 'recipient' ? t('Alıcı (kullanıcı)') : t('CC e-posta'), value: m.value });
          }
        } else {
          const m = fieldUpdateMatch(meta, who);
          if (m) rows.push({ kind: 'fieldUpdate', id: rec.Id, name: `${rec.EntityDefinitionId ?? ''}: ${rec.Name}`, level: m.level, how: t('{field} alanına atanıyor', { field: m.field }), value: m.value });
        }
      });
      const chk = alertsCheck(rows, { alertsTotal: alerts.length, alertsRead: alertSlice.length, updatesTotal: updates.length, updatesRead: updateSlice.length, failed });
      rows.sort((a, b) => LEVELS[a.level].rank - LEVELS[b.level].rank || a.name.localeCompare(b.name));
      return {
        ...chk,
        level: errors.length && chk.level === 'ok' ? 'manual' : chk.level,
        body: withNotes(rows.length ? dataTable({
          rows, pageSize: 50, rowClass: (r) => `uim-row-${r.level}`,
          columns: [
            { key: 'level', label: t('Durum'), value: (r) => LEVELS[r.level].rank, render: (r) => levelPill(r.level) },
            { key: 'kind', label: t('Tür'), render: (r) => (r.kind === 'alert' ? 'Email Alert' : 'Field Update') },
            { key: 'name', label: t('Ad'), class: 'mono', render: (r) => textLink(`/${r.id}`, r.name) },
            { key: 'how', label: t('Nasıl') },
            { key: 'value', label: t('Değer'), class: 'mono' },
          ],
        }) : '', [...chk.notes, errors.length ? t('Okunamayanlar: {list}', { list: errors.join(' · ') }) : ''].filter(Boolean)),
      };
    }

    async function groupsRun() {
      const members = await client.query(membershipQuery(user.Id));
      const ids = [...new Set(members.map((m) => m.GroupId))];
      const sizes = {};
      for (let i = 0; i < ids.length; i += 200) {
        const rows = await client.query(groupSizeQuery(ids.slice(i, i + 200))).catch(() => []);
        for (const r of rows) sizes[r.GroupId] = r.n;
      }
      const rows = membershipRows(members, sizes);
      const chk = membershipCheck(rows);
      return {
        ...chk,
        body: withNotes(rows.length ? dataTable({
          rows, pageSize: 50, rowClass: (r) => (r.sole ? 'uim-row-warn' : ''),
          columns: [
            { key: 'name', label: t('Ad'), render: (r) => h('span', { class: 'row nowrap' }, r.sole ? pill(t('Tek üye'), 'warn') : '', h('span', {}, r.name)) },
            { key: 'type', label: t('Tür'), render: (r) => (r.type === 'Queue' ? t('Kuyruk') : r.type === 'Regular' ? 'Public Group' : r.type) },
            { key: 'members', label: t('Doğrudan üye'), class: 'num', render: (r) => (r.members === null ? '—' : n(r.members)) },
          ],
        }) : '', rows.length ? [t('Yalnızca doğrudan üyelikler; rol / alt grup üzerinden gelenler gösterilmez.')] : []),
      };
    }

    async function approvalsRun() {
      const [pending, reports] = await Promise.all([
        client.query(pendingApprovalsQuery(user.Id)),
        client.query(reportsToQuery(user.Id)).then((r) => reportsToRows(r, user.Id)),
      ]);
      const chk = approvalsCheck(pending, reports);
      return {
        ...chk,
        body: h('div', {},
          pending.length ? h('div', {}, h('h4', { class: 'uim-sub' }, t('Bekleyen onaylar')), dataTable({
            rows: pending, pageSize: 25,
            columns: [
              { key: 'target', label: t('Kayıt'), value: (r) => r.ProcessInstance?.TargetObject?.Name ?? '', render: (r) => textLink(SETUP_PATHS.record(r.ProcessInstance?.TargetObjectId), r.ProcessInstance?.TargetObject?.Name ?? r.ProcessInstance?.TargetObjectId ?? '') },
              { key: 'type', label: t('Nesne'), value: (r) => r.ProcessInstance?.TargetObject?.Type ?? '', render: (r) => r.ProcessInstance?.TargetObject?.Type ?? '' },
              { key: 'process', label: t('Onay süreci'), value: (r) => r.ProcessInstance?.ProcessDefinition?.Name ?? '', render: (r) => r.ProcessInstance?.ProcessDefinition?.Name ?? '' },
              { key: 'CreatedDate', label: t('Bekliyor (başlangıç)'), render: (r) => formatDate(r.CreatedDate) },
            ],
          })) : '',
          reports.length ? h('div', {}, h('h4', { class: 'uim-sub' }, t('Bu kullanıcıya bağlı aktif kullanıcılar')), dataTable({
            rows: reports, pageSize: 25,
            columns: [
              { key: 'name', label: t('Kullanıcı'), render: (r) => textLink(SETUP_PATHS.user(r.id), r.name) },
              { key: 'username', label: t('Kullanıcı adı'), class: 'mono' },
              { key: 'rel', label: t('İlişki'), render: (r) => [r.manager ? t('Yönetici') : '', r.delegate ? t('Vekil onaylayıcı') : ''].filter(Boolean).join(', ') },
            ],
          })) : ''),
      };
    }

    async function automationRun() {
      const matcher = userMatcher({ id: user.Id, username: user.Username });
      const errors = [];
      const safe = (label, p) => p.catch((err) => { errors.push(`${label}: ${err.message}`); return []; });
      const [flowList, classes, triggers] = await Promise.all([
        safe('Flow', client.query(FLOW_LIST_QUERY)),
        safe('ApexClass', client.query(APEX_CLASS_QUERY)),
        safe('ApexTrigger', client.query(APEX_TRIGGER_QUERY)),
      ]);
      if (errors.length === 3) throw new Error(errors.join(' · '));
      const scan = flowList.filter((f) => /^301/.test(f.ActiveVersionId ?? '')).slice(0, FLOW_MAX);
      let flowsFailed = 0;
      const flows = (await mapLimit(scan, PARALLEL, async (f) => {
        const meta = await client.getFlowMetadata(f.ActiveVersionId).catch(() => { flowsFailed++; return null; });
        return flowMatches(meta, matcher).map((m) => ({ ...m, flow: f.ApiName, label: f.Label ?? f.ApiName, versionId: f.ActiveVersionId }));
      })).flat();
      const apex = [
        ...classes.flatMap((c) => apexMatches(c.Body, matcher).map((m) => ({ ...m, kind: m.kind, type: 'ApexClass', id: c.Id, name: c.Name }))),
        ...triggers.flatMap((c) => apexMatches(c.Body, matcher).map((m) => ({ ...m, kind: m.kind, type: 'ApexTrigger', id: c.Id, name: c.Name }))),
      ];
      const chk = automationCheck({ flows, apex }, { flowsTotal: flowList.length, flowsRead: scan.length, flowsFailed });
      const kindLabel = (k) => k.split('+').map((x) => (x === 'id' ? 'Id' : t('Kullanıcı adı'))).join(' + ');
      return {
        ...chk,
        level: errors.length && chk.level === 'ok' ? 'manual' : chk.level,
        body: withNotes(h('div', {},
          flows.length ? h('div', {}, h('h4', { class: 'uim-sub' }, 'Flow'), dataTable({
            rows: flows, pageSize: 50,
            columns: [
              { key: 'label', label: 'Flow', render: (r) => textLink(SETUP_PATHS.flowBuilder(r.versionId), r.label) },
              { key: 'element', label: t('Öğe'), render: (r) => h('span', {}, h('span', { class: 'mono' }, r.element), h('span', { class: 'muted small' }, ` · ${r.elementType}`)) },
              { key: 'path', label: t('Yer'), class: 'mono uim-path' },
              { key: 'kind', label: t('Eşleşme'), render: (r) => kindLabel(r.kind) },
              { key: 'value', label: t('Değer'), class: 'mono uim-path' },
            ],
          })) : '',
          apex.length ? h('div', {}, h('h4', { class: 'uim-sub' }, 'Apex'), dataTable({
            rows: apex, pageSize: 50,
            columns: [
              { key: 'name', label: t('Ad'), render: (r) => textLink(r.type === 'ApexClass' ? SETUP_PATHS.apexClass(r.id) : SETUP_PATHS.apexTrigger(r.id), r.name) },
              { key: 'type', label: t('Tür'), render: (r) => (r.type === 'ApexClass' ? t('Sınıf') : 'Trigger') },
              { key: 'line', label: t('Satır'), class: 'num' },
              { key: 'kind', label: t('Eşleşme'), render: (r) => kindLabel(r.kind) },
              { key: 'text', label: t('Kod'), class: 'mono uim-path' },
            ],
          })) : ''), [...chk.notes, errors.length ? t('Okunamayanlar: {list}', { list: errors.join(' · ') }) : ''].filter(Boolean)),
      };
    }

    function manualRun() {
      return {
        ...manualCheck(),
        body: h('ul', { class: 'uim-manual' }, MANUAL_ITEMS.map((i) => h('li', {},
          h('span', {}, t(i.label)),
          i.links.length ? h('span', { class: 'row uim-mlinks' }, i.links.map(([path, label]) => orgLink(path, label, { cls: 'uim-mlink' }))) : ''))),
      };
    }

    // --- Running ------------------------------------------------------------------------------------

    async function runOne(c, mine) {
      const card = cards.get(c.id);
      card.busy();
      try {
        const r = await c.run();
        if (mine !== seq || !alive) return;
        results.set(c.id, r);
        card.set(r.level, r.summary, r.body);
      } catch (err) {
        if (mine !== seq || !alive) return;
        results.set(c.id, { level: 'manual', summary: '' });
        card.set('manual', t('Kontrol çalıştırılamadı: {error}', { error: err.message }),
          h('div', { class: 'card-pad' }, button(t('Tekrar dene'), { onClick: () => { results.delete(c.id); renderTiles(); runOne(c, seq).then(renderTiles); } })));
      }
      renderTiles();
    }

    async function runAll() {
      if (!user) return;
      const mine = ++seq;
      results.clear();
      renderTiles();
      stampHost.textContent = '';
      await mapLimit(CHECKS, 3, (c) => runOne(c, mine));
      if (mine === seq && alive) stampHost.textContent = t('Son çalıştırma: {date}', { date: formatDate(new Date().toISOString()) });
    }

    function renderFacts(u, frozen) {
      const status = [u.IsActive ? pill(t('Aktif'), 'ok') : pill(t('Pasif')), frozen ? pill(t('Dondurulmuş'), 'info') : ''];
      const facts = [
        [t('Kullanıcı adı'), h('span', { class: 'mono' }, u.Username)],
        [t('E-posta'), u.Email ?? '—'],
        [t('Profil'), u.Profile?.Name ?? '—'],
        [t('Rol'), u.UserRole?.Name ?? '—'],
        [t('Lisans'), u.Profile?.UserLicense?.Name ?? '—'],
        [t('Yönetici'), u.Manager?.Name ?? '—'],
        [t('Kullanıcı tipi'), u.UserType ?? '—'],
        [t('Son giriş'), u.LastLoginDate ? formatDate(u.LastLoginDate) : t('Hiç giriş yapmamış')],
      ];
      factsHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, icon('user', 16), h('h3', {}, u.Name), ...status),
          h('div', { class: 'row' },
            button(t('Erişim analizi'), { iconName: 'shield', onClick: () => ctx.navigate('access', { tab: 'record', user: u.Id }) }),
            orgLink(SETUP_PATHS.user(u.Id), t('Setup\'ta aç')))),
        h('dl', { class: 'uim-facts' }, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))));
    }

    async function select(id) {
      if (!USER_ID_RE.test(id ?? '')) return;
      const mine = ++seq;
      ctx.setParams?.({ user: id });
      emptyHost.hidden = true;
      factsHost.replaceChildren(h('div', { class: 'card card-pad' }, h('span', { class: 'spinner sm' }), ' ', t('Kullanıcı bilgileri alınıyor…')));
      notesHost.replaceChildren();
      try {
        const [[u], frozenRows, me] = await Promise.all([
          client.query(userFactsQuery(id)),
          client.query(frozenQuery(id)).catch(() => []),
          client.currentUser().catch(() => null),
        ]);
        if (mine !== seq || !alive) return;
        if (!u) throw new Error(t('Kullanıcı bulunamadı.'));
        user = u;
        picker.setName(u.Name);
        const frozen = frozenRows.some((r) => r.IsFrozen);
        renderFacts(u, frozen);
        notesHost.replaceChildren(...userNotes(u, { frozen, myUserId: me?.user_id ?? '' }).map((x) => h('div', { class: `callout ${x.tone}` }, x.text)));
        summaryCard.hidden = false;
        listHost.hidden = false;
        runAll();
      } catch (err) {
        if (mine !== seq || !alive) return;
        factsHost.replaceChildren(h('div', { class: 'callout danger' }, err.message));
      }
    }

    renderTiles();
    const initial = ctx.params.get('user');
    if (initial) select(initial);
    return () => { alive = false; seq++; };
  },
};
