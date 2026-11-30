import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, loading, pill, stat } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { mapLimit } from '../lib/sfApi.js';
import { t, tk, locale } from '../i18n/index.js';
import { cronJobTypeLabel, describeCron } from '../lib/jobs.js';
import {
  LEVELS, SETUP_PATHS, parseSfHost, orgCheck, deliverabilityCheck, endpointRows, endpointCheck, CRON_WAITING_QUERY, jobRows, jobsCheck,
  REAL_USER_COUNT_QUERY, REAL_USER_SAMPLE_QUERY, usersCheck, personalDataQueries, personalDataCheck, OUTBOUND_LIST_QUERY, OUTBOUND_DETAIL_MAX,
  outboundFromMetadata, levelCounts,
} from '../lib/refreshCheck.js';

const n = (x) => Number(x ?? 0).toLocaleString(locale());
const userPage = (id) => `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1`)}`;

export default {
  id: 'refreshCheck',
  title: tk('Sandbox Refresh Kontrolü'),
  icon: 'swap',
  description: tk("Refresh sonrası sandbox'ta prod'a giden entegrasyonları, zamanlanmış işleri, gerçek e-postaları ve maskelenmemiş veriyi kontrol eder."),
  mount(el, ctx) {
    const client = ctx.client;
    let seq = 0;
    let alive = true;
    const results = new Map(); // id → {level, summary}

    const setupLink = (path, label) => h('a', { class: 'btn2 secondary', href: client.orgUrl(path), target: '_blank', rel: 'noopener', title: t('Salesforce Setup\'ta aç') }, icon('external', 16), h('span', {}, label));

    const prodHost = h('div', {});
    const tilesHost = h('div', { class: 'stats rfc-tiles' });
    const stampHost = h('span', { class: 'muted small' });
    const listHost = h('div', { class: 'rfc-list' });

    const CHECKS = [
      { id: 'org', title: t('Org bilgisi'), iconName: 'cloud', link: [SETUP_PATHS.company, t('Şirket bilgileri')], run: orgRun },
      { id: 'email', title: t('E-posta teslim ayarı'), iconName: 'mail', link: [SETUP_PATHS.deliverability, 'Deliverability'], run: async () => deliverabilityCheck() },
      { id: 'endpoints', title: t('Entegrasyon adresleri'), iconName: 'link', link: [SETUP_PATHS.namedCredentials, 'Named Credentials'], extra: [[SETUP_PATHS.remoteSites, 'Remote Site'], [SETUP_PATHS.outboundMessages, 'Outbound Messages']], run: endpointsRun },
      { id: 'jobs', title: t('Zamanlanmış işler'), iconName: 'calendar', link: [SETUP_PATHS.scheduledJobs, 'Scheduled Jobs'], run: jobsRun },
      { id: 'users', title: t('Gerçek e-postalı kullanıcılar'), iconName: 'user', link: [SETUP_PATHS.users, t('Kullanıcılar')], run: usersRun },
      { id: 'pii', title: t('Maskelenmemiş kişisel veri'), iconName: 'lock', run: piiRun },
    ];
    const cards = new Map(CHECKS.map((c) => [c.id, makeCard(c)]));

    el.append(h('div', { class: 'stack rfc-page' },
      prodHost,
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('Özet')), stampHost),
          button(t('Yeniden çalıştır'), { iconName: 'history', onClick: () => runAll() })),
        h('div', { class: 'card-pad' }, tilesHost,
          h('p', { class: 'muted small rfc-hint' }, t('Kontroller salt-okunurdur; hiçbir ayar değiştirilmez. Her kontrol bağımsız çalışır, biri başarısız olursa diğerleri etkilenmez.')))),
      listHost));
    listHost.append(...[...cards.values()].map((c) => c.root));

    function makeCard(c) {
      const dot = h('span', { class: 'rfc-dot' });
      const status = h('span', {});
      const summary = h('p', { class: 'rfc-summary' });
      const detail = h('div', { class: 'rfc-detail' });
      const links = [c.link, ...(c.extra ?? [])].filter(Boolean).map(([path, label]) => setupLink(path, label));
      const root = h('section', { class: 'card rfc-card', id: `rfc-${c.id}` },
        h('div', { class: 'rfc-head' }, dot,
          h('div', { class: 'rfc-main' },
            h('div', { class: 'row' }, icon(c.iconName, 16), h('h3', {}, c.title), status),
            summary),
          links.length ? h('div', { class: 'row rfc-links' }, links) : ''),
        detail);
      const set = (level, text, body) => {
        root.className = `card rfc-card ${LEVELS[level]?.tone ?? ''}`;
        status.replaceChildren(LEVELS[level] ? pill(t(LEVELS[level].label), LEVELS[level].tone) : '');
        summary.textContent = text;
        detail.replaceChildren(body ?? '');
      };
      return { root, set, busy: () => { root.className = 'card rfc-card'; status.replaceChildren(h('span', { class: 'spinner sm' })); summary.textContent = t('Kontrol ediliyor…'); detail.replaceChildren(); } };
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

    // --- Checks (each returns {level, summary, body?}) -------------------------------------------
    let orgPromise;
    const orgData = () => (orgPromise ??= Promise.all([client.orgInfo(), client.currentUser().catch(() => null)]).then(([org, user]) => ({ org, user })));

    async function orgRun() {
      const { org, user } = await orgData();
      const r = orgCheck(org, { host: client.apiHost, username: user?.preferred_username ?? '' });
      prodHost.replaceChildren(r.production ? h('div', { class: 'callout danger rfc-prod' }, icon('alert', 18),
        h('div', {}, h('strong', {}, t('Production org\'dasınız.')), ' ', t('Bu sayfa sandbox refresh sonrası kontrol içindir; aşağıdaki "sorunlar" prod\'da normaldir.'))) : '');
      return { ...r, body: h('dl', { class: 'rfc-facts' }, r.facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v || '—')])) };
    }

    async function endpointsRun() {
      const { org } = await orgData();
      const parsed = parseSfHost(client.apiHost);
      const prodHosts = org?.IsSandbox && parsed.prodHost ? [parsed.prodHost] : [];
      const errors = [];
      const safe = (label, p) => p.catch((err) => { errors.push(`${label}: ${err.message}`); return []; });
      const [namedCredentials, remoteSites, outList] = await Promise.all([
        safe('Named Credential', client.toolingQuery('SELECT Id, DeveloperName, MasterLabel, Endpoint, NamespacePrefix FROM NamedCredential ORDER BY DeveloperName LIMIT 500')),
        safe('Remote Site', client.toolingQuery('SELECT Id, SiteName, EndpointUrl, IsActive, NamespacePrefix FROM RemoteProxy ORDER BY SiteName LIMIT 500')),
        safe('Outbound Message', client.toolingQuery(OUTBOUND_LIST_QUERY)),
      ]);
      if (errors.length === 3) throw new Error(errors.join(' · '));
      // Outbound message endpoints are only in Metadata (one GET each).
      const outbound = (await mapLimit(outList.slice(0, OUTBOUND_DETAIL_MAX), 4, (o) => client.toolingRecord('WorkflowOutboundMessage', o.Id)
        .then((r) => outboundFromMetadata(o, r.Metadata), () => outboundFromMetadata(o, null))));
      const rows = endpointRows({ namedCredentials, remoteSites, outbound }, { prodHosts });
      const chk = endpointCheck(rows);
      const notes = [
        prodHosts.length ? t('Production adresi olarak {hosts} kabul edildi.', { hosts: prodHosts.join(', ') }) : '',
        outList.length > OUTBOUND_DETAIL_MAX ? t("{n} outbound message'ın yalnızca ilk {max} tanesinin adresi okundu.", { n: outList.length, max: OUTBOUND_DETAIL_MAX }) : '',
        errors.length ? t('Okunamayanlar: {list}', { list: errors.join(' · ') }) : '',
        t('Adres sınıflandırması tahmindir: adında test/sandbox/uat/dev… geçmeyen her adres "dikkat" olarak işaretlenir.'),
      ].filter(Boolean);
      return {
        level: errors.length && chk.level === 'ok' ? 'manual' : chk.level,
        summary: chk.summary,
        body: h('div', {},
          rows.length ? dataTable({
            rows, pageSize: 100, rowClass: (r) => `rfc-row-${r.level}`,
            columns: [
              { key: 'level', label: t('Durum'), value: (r) => LEVELS[r.level].rank, render: (r) => pill(t(LEVELS[r.level].label), LEVELS[r.level].tone) },
              { key: 'kind', label: t('Tür') },
              { key: 'name', label: t('Ad'), class: 'mono' },
              { key: 'url', label: t('Adres'), class: 'mono rfc-url' },
              { key: 'reason', label: t('Neden') },
            ],
          }) : '',
          notes.map((note) => h('p', { class: 'muted small rfc-note' }, note))),
      };
    }

    async function jobsRun() {
      const rows = jobRows(await client.query(CRON_WAITING_QUERY));
      const chk = jobsCheck(rows);
      return {
        ...chk,
        body: rows.length ? h('div', {}, dataTable({
          rows, pageSize: 50, rowClass: (r) => (r.callout ? 'rfc-row-fail' : ''),
          columns: [
            { key: 'name', label: t('İş'), render: (r) => h('span', { class: 'row nowrap' }, r.callout ? pill(t('Entegrasyon?'), 'danger') : '', h('span', {}, r.name)) },
            { key: 'type', label: t('Tür'), render: (r) => cronJobTypeLabel(r.type) },
            { key: 'cron', label: t('Zamanlama'), render: (r) => h('span', { title: r.cron }, describeCron(r.cron) ?? r.cron) },
            { key: 'next', label: t('Sonraki çalışma'), value: (r) => Date.parse(r.next) || Infinity, render: (r) => (r.next ? formatDate(r.next) : '—') },
            { key: 'by', label: t('Oluşturan') },
          ],
        }), h('p', { class: 'muted small rfc-note' }, t('Ad tahmini: callout, sync, export, mail, API… geçen işler işaretlenir. Gerekmeyenleri Scheduled Jobs sayfasından silin.'), ' ',
          h('a', { href: '#/jobs' }, t('Zamanlanmış İşler modülünde ayrıntı var.')))) : '',
      };
    }

    async function usersRun() {
      const [{ user }, count, sample] = await Promise.all([
        orgData(),
        client.rest(`/query/?q=${encodeURIComponent(REAL_USER_COUNT_QUERY)}`).then((r) => r.totalSize),
        client.query(REAL_USER_SAMPLE_QUERY),
      ]);
      const chk = usersCheck(count, { currentUserId: user?.user_id ?? '' }, sample);
      return {
        ...chk,
        body: sample.length ? h('div', {}, dataTable({
          rows: sample, pageSize: 10,
          columns: [
            { key: 'Name', label: t('Kullanıcı'), render: (u) => h('a', { href: client.orgUrl(userPage(u.Id)), target: '_blank', rel: 'noopener' }, u.Name) },
            { key: 'Email', label: t('E-posta'), class: 'mono' },
            { key: 'Profile', label: t('Profil'), value: (u) => u.Profile?.Name ?? '', render: (u) => u.Profile?.Name ?? '' },
            { key: 'LastLoginDate', label: t('Son giriş'), render: (u) => (u.LastLoginDate ? formatDate(u.LastLoginDate) : '—') },
          ],
        }), count > sample.length ? h('p', { class: 'muted small rfc-note' }, t('İlk {n} kullanıcı gösteriliyor (toplam {total}).', { n: sample.length, total: n(count) })) : '') : '',
      };
    }

    async function piiRun() {
      const qs = personalDataQueries();
      const res = await mapLimit(qs, 4, (q) => client.rest(`/query/?q=${encodeURIComponent(q.soql)}`)
        .then((r) => ({ ...q, count: r.totalSize }), (err) => ({ ...q, count: null, error: err.message })));
      if (res.every((r) => r.count === null)) throw new Error(res.map((r) => `${r.label}: ${r.error}`).join(' · '));
      const chk = personalDataCheck(res);
      return {
        ...chk,
        body: h('div', {},
          h('div', { class: 'stats rfc-counts' }, res.map((r) => stat(r.count === null ? '—' : n(r.count), r.count === null ? t('{label} (alınamadı)', { label: r.label }) : r.label, {
            tone: r.count ? (r.field === 'Email' ? 'danger' : 'warn') : r.count === 0 ? 'ok' : '',
          }))),
          h('p', { class: 'muted small rfc-note' }, t('E-posta: boş olmayan ve .invalid ile bitmeyen adresler. Telefon: dolu Phone alanı. Diğer nesne / alanlar sayılmaz; tam maskeleme için Data Mask gibi bir araç kullanın.'))),
      };
    }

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
      const mine = ++seq;
      orgPromise = null;
      results.clear();
      renderTiles();
      stampHost.textContent = '';
      await mapLimit(CHECKS, 3, (c) => runOne(c, mine));
      if (mine === seq && alive) stampHost.textContent = t('Son çalıştırma: {date}', { date: formatDate(new Date().toISOString()) });
    }

    renderTiles();
    runAll();
    return () => { alive = false; seq++; };
  },
};
