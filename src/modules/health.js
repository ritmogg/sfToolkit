import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, errorBox, loading, button, pill, toggle, downloadText, stat } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { limitRows, toDelimited } from '../lib/records.js';
import { escapeSoql } from '../lib/sfApi.js';
import { fold } from '../content/panelData.js';
import {
  SEVERITY, LIMIT_WARN, STORAGE_LIMITS, pctTone, sortFindings, severityCounts, limitFindings, recordCountRows, licenseRows, licenseFindings,
  CERT_QUERY, certRows, certFindings, trialFinding, loginAggQuery, loginWindows, failedLoginRows, failedLoginTotals, loginFindings,
  NEVER_LOGGED_IN_QUERY, FROZEN_QUERY, userFindings, API_STORE_KEY, recordApiSnapshot, apiTrend, expiryText, daysUntil,
} from '../lib/health.js';

const SETUP = {
  storage: '/lightning/setup/CompanyResourceDisk/home',
  company: '/lightning/setup/CompanyProfileInfo/home',
  certs: '/lightning/setup/CertificatesAndKeysManagement/home',
  loginHistory: '/lightning/setup/OrgLoginHistory/home',
  users: '/lightning/setup/ManageUsers/home',
};
const userPage = (id) => `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1`)}`;
const TOP_N = 15;
const TREND_DAYS = 14;

const n = (x) => Number(x ?? 0).toLocaleString('tr-TR');
const pctLabel = (p) => `%${Math.round(p * 100)}`;
const bar = (pct) => h('div', { class: `progress ${pctTone(pct)}` }, h('i', { style: `width:${Math.min(100, pct * 100)}%` }));
const usage = (pct) => h('div', { class: 'hl-usage' }, bar(pct), h('span', { class: 'small' }, pctLabel(pct)));

function readStore() {
  try { return JSON.parse(localStorage.getItem(API_STORE_KEY) ?? '{}') ?? {}; } catch { return {}; }
}
function writeStore(store) {
  try { localStorage.setItem(API_STORE_KEY, JSON.stringify(store)); } catch { /* convenience data only */ }
}

export default {
  id: 'health',
  title: 'Org Sağlığı',
  icon: 'heart',
  description: "Depolamayı en çok kullanan nesneler, API kullanımı, süresi dolacak sertifikalar ve limit uyarıları.",
  mount(el, ctx) {
    const client = ctx.client;
    let seq = 0;
    const findings = new Map(); // check id → findings[]
    const failures = new Map(); // check id → label of a check that could not run
    const tiles = {};

    const setupLink = (path, label, iconName = 'external') => h('a', { class: 'btn2 secondary', href: client.orgUrl(path), target: '_blank', rel: 'noopener', title: 'Salesforce Setup\'ta aç' }, icon(iconName, 16), h('span', {}, label));
    const extLink = (path, text, title) => h('a', { class: 'setup-link', href: client.orgUrl(path), target: '_blank', rel: 'noopener', title }, text);

    // --- Layout -------------------------------------------------------------------------
    const tilesHost = h('div', { class: 'stats hl-tiles' });
    const findingsHost = h('div', { class: 'hl-findings' }, loading('Kontroller çalışıyor…'));
    const stampHost = h('span', { class: 'muted small' });
    const section = (id, title, iconName, ...actions) => {
      const body = h('div', { class: 'hl-body' }, loading());
      const card = h('section', { class: 'card hl-card', id: `hl-${id}` },
        h('div', { class: 'card-head' }, h('h3', { class: 'row nowrap' }, icon(iconName, 16), title), actions.length ? h('div', { class: 'row nowrap' }, actions) : ''),
        body);
      return { card, body };
    };
    const storage = section('storage', 'Depolama', 'cloud', setupLink(SETUP.storage, 'Depolama kullanımı'));
    const api = section('api', 'API kullanımı', 'bolt');
    const limits = section('limits', `%${Math.round(LIMIT_WARN * 100)} üzerindeki limitler`, 'gauge',
      h('a', { class: 'btn2 secondary', href: '#/limits' }, icon('gauge', 16), h('span', {}, 'Org Limitleri')));
    const licenses = section('licenses', 'Lisanslar', 'key', setupLink(SETUP.company, 'Şirket bilgileri'));
    const expiring = section('expiring', 'Süresi dolacaklar', 'calendar', setupLink(SETUP.certs, 'Sertifikalar'));
    const security = section('security', 'Güvenlik sinyalleri', 'shield', setupLink(SETUP.loginHistory, 'Giriş geçmişi'));

    el.append(h('div', { class: 'stack hl-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, 'Özet'), stampHost),
          button('Yenile', { iconName: 'history', onClick: () => run() })),
        h('div', { class: 'hl-summary' }, tilesHost, findingsHost)),
      h('div', { class: 'hl-grid' }, storage.card, api.card),
      limits.card,
      licenses.card,
      expiring.card,
      security.card));

    // --- Summary --------------------------------------------------------------------------
    const TILE_ORDER = ['data', 'file', 'api', 'limits', 'licenses', 'expiring', 'logins'];
    function setTile(key, node) { tiles[key] = node; renderTiles(); }
    function renderTiles() {
      tilesHost.replaceChildren(...TILE_ORDER.map((k) => tiles[k] ?? stat('…', tileLabel(k))));
    }
    const tileLabel = (k) => ({ data: 'Veri depolama', file: 'Dosya depolama', api: 'API (son 24 saat)', limits: 'Limit %80+', licenses: 'Dolmak üzere lisans', expiring: '90 günde dolacak', logins: 'Başarısız giriş (24 sa)' })[k];
    const jump = (id) => () => document.getElementById(`hl-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    function setFindings(check, list) { findings.set(check, list); renderFindings(); }
    const TILES_OF = { storage: ['data', 'file'], api: ['api'], limits: ['limits'], licenses: ['licenses'], expiring: ['expiring'], security: ['logins'] };
    function fail(check, label, body, err, retry) {
      failures.set(check, label);
      for (const k of TILES_OF[check] ?? []) tiles[k] = stat('—', `${tileLabel(k)} (alınamadı)`);
      renderTiles();
      findings.delete(check);
      body.replaceChildren(h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16),
        h('div', { class: 'grow' }, h('strong', {}, `${label} alınamadı. `), err?.message ?? String(err)),
        retry ? button('Tekrar dene', { onClick: retry }) : '')));
      renderFindings();
    }
    let pending = 0;
    function renderFindings() {
      const all = sortFindings([...findings.values()].flat());
      const c = severityCounts(all);
      const head = h('div', { class: 'hl-findings-head' },
        h('strong', {}, 'Dikkat gerektirenler'),
        c.critical ? pill(`${c.critical} kritik`, 'danger') : '',
        c.warning ? pill(`${c.warning} uyarı`, 'warn') : '',
        c.info ? pill(`${c.info} bilgi`, 'info') : '',
        pending ? h('span', { class: 'muted small row nowrap' }, h('span', { class: 'spinner sm' }), `${pending} kontrol sürüyor`) : '');
      const failed = failures.size ? h('p', { class: 'muted small hl-failed' }, icon('alert', 14),
        ` Çalıştırılamayan kontroller: ${[...failures.values()].join(', ')}. Diğer sonuçlar geçerli.`) : '';
      if (!all.length) {
        findingsHost.replaceChildren(head, pending ? '' : h('div', { class: 'hl-ok' }, icon('check', 16), h('span', {}, 'Şu an dikkat gerektiren bir şey yok.')), failed);
        return;
      }
      findingsHost.replaceChildren(head, h('ul', { class: 'hl-list' }, all.map((f) => h('li', { class: `hl-item ${SEVERITY[f.severity].tone}` },
        h('span', { class: 'hl-dot' }),
        pill(SEVERITY[f.severity].label, SEVERITY[f.severity].tone),
        h('span', { class: 'hl-area muted small' }, f.area),
        h('span', { class: 'hl-title' }, f.title),
        h('span', { class: 'hl-detail muted small' }, f.detail),
        f.href ? h('a', { class: 'icon-btn', href: f.href, title: 'Ayrıntı' }, icon('chevron', 14)) : ''))), failed);
    }

    // Runs one check; a failure only affects its own card.
    async function check(id, label, body, fn) {
      const mine = seq;
      pending++;
      body.replaceChildren(loading());
      renderFindings();
      try {
        await fn(() => mine !== seq);
        failures.delete(id);
      } catch (err) {
        if (mine === seq) fail(id, label, body, err, () => check(id, label, body, fn));
      } finally {
        if (mine === seq) { pending--; renderFindings(); }
      }
    }

    // --- Limits, storage and API (one /limits call) ----------------------------------------
    let limitsPromise;
    const getLimits = () => (limitsPromise ??= client.limits().then(limitRows));

    async function storageCheck(stale) {
      const rows = await getLimits();
      if (stale()) return;
      const byName = new Map(rows.map((r) => [r.name, r]));
      const blocks = STORAGE_LIMITS.filter(([k]) => byName.has(k)).map(([k, label]) => {
        const r = byName.get(k);
        setTile(k === 'DataStorageMB' ? 'data' : 'file', stat(pctLabel(r.pct), `${label} · ${n(r.used)} / ${n(r.max)} MB`, { tone: pctTone(r.pct), onClick: jump('storage') }));
        return h('div', { class: 'hl-meter' }, h('div', { class: 'row-between' }, h('strong', {}, label), h('span', { class: 'muted small' }, `${n(r.used)} / ${n(r.max)} MB · ${pctLabel(r.pct)}`)), bar(r.pct));
      });
      const countsHost = h('div', {}, loading('Kayıt sayıları alınıyor…'));
      storage.body.replaceChildren(h('div', { class: 'card-pad hl-meters' }, blocks), countsHost);
      try {
        const counts = recordCountRows(await client.rest('/limits/recordCount'));
        if (!stale()) renderCounts(countsHost, counts);
      } catch (err) {
        if (!stale()) countsHost.replaceChildren(h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, h('strong', {}, 'Kayıt sayıları alınamadı. '), err.message))));
      }
    }

    function renderCounts(host, counts) {
      let q = '';
      let showTable = false;
      const chartHost = h('div', { class: 'hl-bars' });
      const tableHost = h('div', {});
      const toggleBtn = button('Tüm nesneler', { iconName: 'columns', onClick: () => { showTable = !showTable; draw(); } });
      const total = counts.reduce((s, r) => s + r.count, 0);
      const draw = () => {
        const f = fold(q);
        const rows = counts.filter((r) => !f || fold(r.name).includes(f));
        const top = rows.slice(0, TOP_N);
        const max = Math.max(1, ...top.map((r) => r.count));
        chartHost.replaceChildren(...(top.length ? top.map((r) => h('div', { class: 'hl-bar', title: `${r.name}: ${n(r.count)} kayıt` },
          h('a', { class: 'hl-bar-label mono', href: `#/query?q=${encodeURIComponent(`SELECT Id FROM ${r.name} LIMIT 200`)}`, title: 'Sorgu modülünde aç' }, r.name),
          h('span', { class: 'hl-bar-track' }, h('i', { style: `width:${(r.count / max) * 100}%` })),
          h('span', { class: 'hl-bar-count' }, n(r.count)))) : [h('p', { class: 'muted small' }, 'Eşleşen nesne yok.')]));
        toggleBtn.querySelector('span').textContent = showTable ? 'Tabloyu gizle' : `Tüm nesneler (${n(rows.length)})`;
        tableHost.replaceChildren(showTable ? dataTable({
          rows, pageSize: 50,
          columns: [
            { key: 'name', label: 'Nesne', class: 'mono' },
            { key: 'count', label: 'Kayıt', num: true, render: (r) => n(r.count) },
            { key: 'share', label: 'Pay', num: true, value: (r) => r.count, render: (r) => (total ? `%${((r.count / total) * 100).toFixed(1)}` : '') },
          ],
        }) : '');
      };
      host.replaceChildren(
        h('div', { class: 'card-head hl-sub' },
          h('div', { class: 'row' }, h('strong', {}, `En çok kayıt (ilk ${TOP_N})`), h('span', { class: 'muted small' }, `${n(counts.length)} nesne · ${n(total)} kayıt`)),
          h('div', { class: 'row nowrap' },
            searchInput('Nesne ara…', (v) => { q = v; draw(); }),
            toggleBtn,
            button('CSV', { iconName: 'download', title: 'Kayıt sayılarını CSV indir', onClick: () => downloadText(`kayit-sayilari-${new Date().toISOString().slice(0, 10)}.csv`, toDelimited(['Nesne', 'Kayıt'], counts.map((r) => ({ Nesne: r.name, Kayıt: r.count })))) }))),
        h('div', { class: 'card-pad' }, chartHost,
          h('p', { class: 'muted small hl-note' }, 'Kaynak: /limits/recordCount (Salesforce\'un periyodik kayıt sayımı; anlık olmayabilir, depolama MB\'ı değil kayıt adedidir).')),
        tableHost);
      draw();
    }

    async function apiCheck(stale) {
      const rows = await getLimits();
      if (stale()) return;
      const r = rows.find((x) => x.name === 'DailyApiRequests');
      if (!r) { api.body.replaceChildren(h('p', { class: 'card-pad muted' }, 'DailyApiRequests limiti bu org\'da yok.')); return; }
      setTile('api', stat(pctLabel(r.pct), `API (son 24 saat) · ${n(r.used)} / ${n(r.max)}`, { tone: pctTone(r.pct), onClick: jump('api') }));
      const orgId = (ctx.session?.orgId ?? client.apiHost).slice(0, 15);
      const store = recordApiSnapshot(readStore(), orgId, r);
      writeStore(store);
      const trend = apiTrend(store, orgId, TREND_DAYS);
      const recorded = trend.filter((d) => d.used != null).length;
      api.body.replaceChildren(h('div', { class: 'card-pad stack hl-api' },
        h('div', { class: 'hl-meter' },
          h('div', { class: 'row-between' }, h('strong', { class: 'hl-big' }, n(r.used)), h('span', { class: 'muted small' }, `/ ${n(r.max)} · kalan ${n(r.remaining)}`)),
          bar(r.pct)),
        h('div', {},
          h('div', { class: 'row-between' }, h('strong', { class: 'small' }, `Son ${TREND_DAYS} gün`), h('span', { class: 'muted small' }, `${recorded} gün kayıtlı`)),
          h('div', { class: 'hl-trend', role: 'img', 'aria-label': 'Günlük API kullanımı' }, trend.map((d) => h('div', {
            class: `hl-col ${d.used == null ? 'hl-none' : pctTone(d.pct)}`,
            title: d.used == null ? `${d.day}: kayıt yok` : `${d.day}: ${n(d.used)} / ${n(d.max)} (${pctLabel(d.pct)})`,
          }, h('div', { class: 'hl-col-track' }, h('i', { style: `height:${d.used == null ? 100 : Math.max(2, Math.min(100, d.pct * 100))}%` })), h('span', {}, d.day.slice(8))))),
          h('p', { class: 'muted small hl-note' }, 'Eğilim yalnızca bu sayfanın açıldığı günleri içerir: her açılışta o günün en yüksek değeri bu tarayıcıya kaydedilir. DailyApiRequests son 24 saatin kayan toplamıdır.')),
      ));
    }

    async function limitsCheck(stale) {
      const rows = await getLimits();
      if (stale()) return;
      setFindings('limits', limitFindings(rows));
      const hot = rows.filter((r) => r.max > 0 && r.pct >= LIMIT_WARN);
      setTile('limits', stat(n(hot.length), `Limit %${Math.round(LIMIT_WARN * 100)}+ · ${n(rows.length)} limitten`, { tone: hot.some((r) => r.pct >= 0.95) ? 'danger' : hot.length ? 'warn' : 'ok', onClick: jump('limits') }));
      limits.body.replaceChildren(hot.length ? dataTable({
        rows: hot, pageSize: 100,
        columns: [
          { key: 'name', label: 'Limit', class: 'mono' },
          { key: 'used', label: 'Kullanılan', num: true, render: (r) => n(r.used) },
          { key: 'max', label: 'Üst sınır', num: true, render: (r) => n(r.max) },
          { key: 'pct', label: 'Kullanım', render: (r) => usage(r.pct) },
        ],
      }) : h('div', { class: 'hl-ok card-pad' }, icon('check', 16), h('span', {}, `${n(rows.length)} limitin hiçbiri %${Math.round(LIMIT_WARN * 100)}'in üzerinde değil.`)));
    }

    // --- Licenses ----------------------------------------------------------------------------------
    async function licenseCheck(stale) {
      const [ul, psl] = await Promise.all([
        client.query('SELECT Id, Name, LicenseDefinitionKey, Status, TotalLicenses, UsedLicenses FROM UserLicense'),
        client.query('SELECT Id, MasterLabel, DeveloperName, Status, TotalLicenses, UsedLicenses, ExpirationDate FROM PermissionSetLicense').catch(() => null),
      ]);
      if (stale()) return;
      const rows = licenseRows(ul, psl ?? []);
      const found = licenseFindings(rows);
      setFindings('licenses', found.filter((f) => f.area === 'Lisans'));
      setFindings('pslExpiry', found.filter((f) => f.area === 'Süre'));
      const near = rows.filter((r) => r.status === 'Active' && r.total > 0 && r.used > 0 && r.pct >= LIMIT_WARN);
      setTile('licenses', stat(n(near.length), 'Dolmak üzere lisans (%80+)', { tone: near.some((r) => r.free <= 0) ? 'danger' : near.length ? 'warn' : 'ok', onClick: jump('licenses') }));
      let all = false;
      const tableHost = h('div', {});
      const draw = () => {
        const list = all ? rows.filter((r) => r.total > 0) : near;
        tableHost.replaceChildren(list.length ? dataTable({
          rows: list, pageSize: 100,
          columns: [
            { key: 'kind', label: 'Tür', render: (r) => pill(r.kind === 'user' ? 'Kullanıcı' : 'İzin seti', r.kind === 'user' ? 'info' : '') },
            { key: 'label', label: 'Lisans', render: (r) => h('div', { class: 'cell-2' }, h('span', {}, r.label), r.key ? h('small', { class: 'mono muted' }, r.key) : '') },
            { key: 'used', label: 'Kullanılan', num: true, render: (r) => n(r.used) },
            { key: 'total', label: 'Toplam', num: true, render: (r) => n(r.total) },
            { key: 'free', label: 'Boş', num: true, render: (r) => n(r.free) },
            { key: 'pct', label: 'Kullanım', render: (r) => usage(r.pct) },
            { key: 'expires', label: 'Bitiş', render: (r) => (r.expires ? h('span', { title: expiryText(daysUntil(r.expires)) }, r.expires) : '') },
          ],
        }) : h('div', { class: 'hl-ok card-pad' }, icon('check', 16), h('span', {}, 'Kapasitesi %80\'in üzerinde olan lisans yok.')));
      };
      licenses.body.replaceChildren(
        h('div', { class: 'card-head hl-sub' },
          h('span', { class: 'muted small' }, `${n(ul.length)} kullanıcı lisansı, ${psl ? `${n(psl.length)} izin seti lisansı` : 'izin seti lisansları alınamadı'}`),
          toggle('Tümünü göster', all, (v) => { all = v; draw(); })),
        tableHost);
      draw();
    }

    // --- Expiring items -----------------------------------------------------------------------------
    async function expiringCheck(stale) {
      const [certs, org] = await Promise.all([
        client.toolingQuery(CERT_QUERY),
        client.query('SELECT Id, TrialExpirationDate FROM Organization').then((r) => r[0]).catch(() => null),
      ]);
      if (stale()) return;
      const rows = certRows(certs);
      setFindings('certs', [...certFindings(rows), ...trialFinding(org)]);
      const soon = rows.filter((r) => r.severity);
      setTile('expiring', stat(n(soon.length), `90 günde dolacak sertifika · ${n(rows.length)} sertifikadan`, { tone: soon.some((r) => r.severity === 'critical') ? 'danger' : soon.length ? 'warn' : 'ok', onClick: jump('expiring') }));
      const trialDays = daysUntil(org?.TrialExpirationDate);
      expiring.body.replaceChildren(
        rows.length ? dataTable({
          rows, pageSize: 100,
          rowClass: (r) => (r.severity ? `hl-row-${r.severity}` : ''),
          columns: [
            { key: 'label', label: 'Sertifika', render: (r) => h('div', { class: 'cell-2' }, h('span', {}, r.label), h('small', { class: 'mono muted' }, r.name)) },
            { key: 'expires', label: 'Bitiş', class: 'nowrap', value: (r) => r.days, render: (r) => formatDate(r.expires) },
            { key: 'days', label: 'Kalan', value: (r) => r.days, render: (r) => (r.severity ? pill(expiryText(r.days), SEVERITY[r.severity].tone) : h('span', { class: 'muted' }, expiryText(r.days))) },
            { key: 'caSigned', label: 'İmza', render: (r) => (r.caSigned ? 'CA imzalı' : 'Self-signed') },
            { key: 'keySize', label: 'Anahtar', num: true },
          ],
        }) : h('p', { class: 'card-pad muted' }, 'Org\'da sertifika yok (Setup → Certificate and Key Management).'),
        h('p', { class: 'card-pad muted small hl-note' },
          org?.TrialExpirationDate ? `Org deneme süresi: ${formatDate(org.TrialExpirationDate)} (${expiryText(trialDays)}). ` : '',
          'İzin seti lisanslarının bitiş tarihleri Lisanslar bölümünde; 90 gün içinde dolanlar yukarıdaki listeye eklenir.'));
    }

    // --- Security -------------------------------------------------------------------------------------
    const secLogins = h('div', {}, loading());
    const secNever = h('div', {}, loading());
    const secFrozen = h('div', {}, loading());
    const secTiles = h('div', { class: 'stats hl-sec-tiles' });
    const secStats = {};
    const renderSecTiles = () => secTiles.replaceChildren(
      stat(secStats.day ?? '…', 'Başarısız giriş · 24 saat', { tone: secStats.day && secStats.day !== '0' && secStats.day !== '—' ? 'warn' : '' }),
      stat(secStats.week ?? '…', 'Başarısız giriş · 7 gün'),
      stat(secStats.users ?? '…', 'Başarısız denemesi olan kullanıcı'),
      stat(secStats.never ?? '…', 'Hiç giriş yapmamış aktif kullanıcı', { tone: secStats.never && secStats.never !== '0' ? 'info' : '' }),
      stat(secStats.frozen ?? '…', 'Dondurulmuş aktif kullanıcı', { tone: secStats.frozen && secStats.frozen !== '0' ? 'info' : '' }));
    const userCell = (id, name, sub) => h('div', { class: 'cell-2' }, id ? extLink(userPage(id), name ?? id, 'Kullanıcıyı Setup\'ta aç') : (name ?? '—'), sub ? h('small', { class: 'muted' }, sub) : '');
    const subHead = (title, note) => h('div', { class: 'hl-subhead' }, h('strong', {}, title), note ? h('span', { class: 'muted small' }, note) : '');
    const subFail = (host, label, err) => (failures.set(`sec:${label}`, label), renderFindings(), host.replaceChildren(h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, h('strong', {}, `${label} alınamadı. `), err.message)))));

    async function securityCheck(stale) {
      secStats.day = secStats.week = secStats.users = secStats.never = secStats.frozen = undefined;
      renderSecTiles();
      security.body.replaceChildren(h('div', { class: 'card-pad' }, secTiles), secLogins, secNever, secFrozen);
      const parts = await Promise.allSettled([loginsPart(stale), neverPart(stale), frozenPart(stale)]);
      const errs = parts.filter((p) => p.status === 'rejected');
      if (errs.length === parts.length) throw errs[0].reason;
    }

    async function loginsPart(stale) {
      secLogins.replaceChildren(loading('Giriş geçmişi alınıyor…'));
      try {
        const w = loginWindows();
        const [day, week] = await Promise.all([client.query(loginAggQuery(w.day)), client.query(loginAggQuery(w.week))]);
        const rows = failedLoginRows(day, week);
        const ids = [...new Set(rows.map((r) => r.userId).filter(Boolean))];
        const names = new Map();
        for (let i = 0; i < ids.length; i += 200) {
          const users = await client.query(`SELECT Id, Name, Username, IsActive FROM User WHERE Id IN (${ids.slice(i, i + 200).map((x) => `'${escapeSoql(x)}'`).join(',')})`).catch(() => []);
          for (const u of users) names.set(u.Id, u);
        }
        if (stale()) return;
        const totals = failedLoginTotals(rows);
        Object.assign(secStats, { day: n(totals.day), week: n(totals.week), users: n(totals.users) });
        renderSecTiles();
        setTile('logins', stat(n(totals.day), `Başarısız giriş (24 sa) · 7 günde ${n(totals.week)}`, { tone: totals.day ? 'warn' : 'ok', onClick: jump('security') }));
        setFindings('logins', loginFindings(rows, new Map([...names].map(([id, u]) => [id, u.Name]))));
        secLogins.replaceChildren(subHead('Başarısız girişler', 'kullanıcı ve duruma göre, son 7 gün'), rows.length ? dataTable({
          rows, pageSize: 50,
          rowClass: (r) => (r.day ? 'hl-row-warning' : ''),
          columns: [
            { key: 'user', label: 'Kullanıcı', value: (r) => names.get(r.userId)?.Name ?? r.userId, render: (r) => userCell(r.userId, names.get(r.userId)?.Name, names.get(r.userId)?.Username) },
            { key: 'status', label: 'Durum' },
            { key: 'day', label: '24 saat', num: true, render: (r) => n(r.day) },
            { key: 'week', label: '7 gün', num: true, render: (r) => n(r.week) },
            { key: 'lastAt', label: 'Son deneme', class: 'nowrap', render: (r) => formatDate(r.lastAt) },
          ],
        }) : h('div', { class: 'hl-ok card-pad' }, icon('check', 16), h('span', {}, 'Son 7 günde başarısız giriş yok.')));
      } catch (err) {
        if (!stale()) { subFail(secLogins, 'Giriş geçmişi', err); Object.assign(secStats, { day: '—', week: '—', users: '—' }); renderSecTiles(); setTile('logins', stat('—', 'Başarısız giriş (alınamadı)')); }
        throw err;
      }
    }

    async function neverPart(stale) {
      secNever.replaceChildren(loading());
      try {
        const rows = await client.query(NEVER_LOGGED_IN_QUERY);
        if (stale()) return;
        secStats.never = n(rows.length);
        renderSecTiles();
        setFindings('never', userFindings({ neverLoggedIn: rows }));
        secNever.replaceChildren(subHead('Hiç giriş yapmamış aktif kullanıcılar', 'sistem kullanıcıları hariç'), rows.length ? dataTable({
          rows, pageSize: 50,
          columns: [
            { key: 'Name', label: 'Kullanıcı', render: (r) => userCell(r.Id, r.Name, r.Username) },
            { key: 'profile', label: 'Profil', value: (r) => r.Profile?.Name ?? '', render: (r) => r.Profile?.Name ?? '' },
            { key: 'UserType', label: 'Tür', class: 'mono' },
            { key: 'CreatedDate', label: 'Oluşturulma', class: 'nowrap', render: (r) => formatDate(r.CreatedDate) },
          ],
        }) : h('div', { class: 'hl-ok card-pad' }, icon('check', 16), h('span', {}, 'Hepsi en az bir kez giriş yapmış.')));
      } catch (err) {
        if (!stale()) { subFail(secNever, 'Hiç giriş yapmayan kullanıcılar', err); secStats.never = '—'; renderSecTiles(); }
        throw err;
      }
    }

    async function frozenPart(stale) {
      secFrozen.replaceChildren(loading());
      try {
        const rows = await client.query(FROZEN_QUERY);
        if (stale()) return;
        secStats.frozen = n(rows.length);
        renderSecTiles();
        setFindings('frozen', userFindings({ frozen: rows }));
        secFrozen.replaceChildren(subHead('Dondurulmuş kullanıcılar', 'UserLogin.IsFrozen, aktif hesaplar'), rows.length ? dataTable({
          rows, pageSize: 50,
          columns: [
            { key: 'Name', label: 'Kullanıcı', render: (r) => userCell(r.Id, r.Name, r.Username) },
            { key: 'profile', label: 'Profil', value: (r) => r.Profile?.Name ?? '', render: (r) => r.Profile?.Name ?? '' },
            { key: 'LastLoginDate', label: 'Son giriş', class: 'nowrap', render: (r) => formatDate(r.LastLoginDate) },
          ],
        }) : h('p', { class: 'card-pad muted small' }, 'Dondurulmuş aktif kullanıcı yok.'));
      } catch (err) {
        if (!stale()) { subFail(secFrozen, 'Dondurulmuş kullanıcılar', err); secStats.frozen = '—'; renderSecTiles(); }
        throw err;
      }
    }

    // --- Run --------------------------------------------------------------------------------------------
    function run() {
      seq++;
      pending = 0;
      limitsPromise = null;
      findings.clear();
      failures.clear();
      for (const k of Object.keys(tiles)) delete tiles[k];
      renderTiles();
      stampHost.textContent = `${formatDate(new Date().toISOString())} itibarıyla`;
      check('storage', 'Depolama', storage.body, storageCheck);
      check('api', 'API kullanımı', api.body, apiCheck);
      check('limits', 'Limitler', limits.body, limitsCheck);
      check('licenses', 'Lisanslar', licenses.body, licenseCheck);
      check('expiring', 'Sertifikalar', expiring.body, expiringCheck);
      check('security', 'Güvenlik sinyalleri', security.body, securityCheck);
    }

    run();
    return () => { seq++; };
  },
};

