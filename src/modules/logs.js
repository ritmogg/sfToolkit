import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, segmented, errorBox, loading, button, pill, toggle, toast, copyText, downloadText, emptyState, combobox, envOf } from '../ui/components.js';
import { parseLog, groupQueries, selfTime, formatNs, formatBytes } from '../lib/apexLog.js';
import { flameLayout, timeTicks, analyzeLog, KIND_LABELS, LOOP_THRESHOLD } from '../lib/logTimeline.js';
import { t, tk, locale, fmtNumber } from '../i18n/index.js';
import { listTraceFlags, minutesLeft, flagFor, startLogging, stopLogging, deleteLogs } from '../lib/traceFlags.js';

const POLL_MS = 5000;
const RAW_CHUNK = 2000; // rows appended per frame so long logs don't freeze the page
const CATEGORIES = [
  ['error', tk('Hata')], ['debug', 'Debug'], ['soql', 'SOQL'], ['dml', 'DML'], ['unit', 'Code unit'], ['method', tk('Metot')],
  ['automation', tk('Flow/Kural')], ['callout', 'Callout'], ['limit', 'Limit'], ['system', tk('Sistem')], ['other', tk('Diğer')],
];
const DURATIONS = [{ value: 30, label: tk('30 dk') }, { value: 60, label: tk('1 sa') }, { value: 240, label: tk('4 sa') }];
// apexLog names DML nodes "Update Contact (2 satır)" (data; logTimeline groups by it): translate on display.
const nodeName = (name) => String(name ?? '').replace(/\((\d+|\?) satır\)$/, (m, n) => t('({n} satır)', { n }));
const time = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export default {
  id: 'logs',
  title: tk('Debug Loglar'),
  icon: 'bug',
  description: tk('Log kaydını aç, logları canlı izle; SOQL, DML, debug satırları ve zaman çizelgesiyle analiz et.'),
  async mount(el, ctx) {
    const state = {
      logs: [], flags: [], me: null, selected: ctx.params.get('id'), live: true, q: '', user: '', onlyErrors: false,
      seen: new Set(), fresh: new Set(), duration: 30,
    };
    let timer = null;
    let alive = true;

    const flagHost = h('div', { class: 'card log-flags' }, loading(t('Log kaydı durumu alınıyor…')));
    const listHost = h('div', { class: 'log-list-body' });
    const listMeta = h('span', { class: 'muted small' });
    const emptyViewer = () => emptyState('bug', t('Bir log seçin'), t('Soldan bir log seçin; özet, SOQL, debug satırları ve zaman çizelgesi burada görünür.'));
    const viewer = h('section', { class: 'card log-viewer' }, emptyViewer());
    const clearBtn = button(t('Temizle'), { iconName: 'trash', title: t('Listedeki logları org\'dan sil'), onClick: () => clearLogs() });
    const userSelect = h('select', { class: 'log-user', onchange: (e) => { state.user = e.target.value; renderList(); } });

    el.append(flagHost, h('div', { class: 'log-layout' },
      h('aside', { class: 'card log-list' },
        h('div', { class: 'log-list-head' },
          searchInput(t('İşlem, kullanıcı, durum…'), (v) => { state.q = v.trim().toLocaleLowerCase('tr'); renderList(); }),
          h('div', { class: 'row nowrap' }, userSelect,
            toggle(t('Hatalı'), false, (v) => { state.onlyErrors = v; renderList(); }),
            toggle(t('Canlı'), true, (v) => { state.live = v; schedule(); }))),
        listHost,
        h('div', { class: 'log-list-foot' }, listMeta, h('div', { class: 'row nowrap' }, clearBtn, button('', { iconName: 'history', title: t('Yenile'), onClick: () => refresh() })))),
      viewer));

    // --- Trace flags ------------------------------------------------------------
    async function loadFlags() {
      try {
        const [flags, me] = await Promise.all([listTraceFlags(ctx.client), state.me ?? ctx.client.currentUser()]);
        state.flags = flags;
        state.me = me;
        renderFlags();
      } catch (err) {
        flagHost.replaceChildren(errorBox(err, loadFlags));
      }
    }

    function renderFlags() {
      const myId = state.me?.user_id;
      const mine = flagFor(state.flags, myId);
      const left = minutesLeft(mine);
      const others = state.flags.filter((f) => f.TracedEntityId !== myId && minutesLeft(f) > 0);
      const isProd = envOf(ctx.session.org) === 'prod';
      const run = async (label, fn) => {
        try {
          await fn();
          toast(label);
          await loadFlags();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      flagHost.replaceChildren(
        h('div', { class: `log-flag-status ${left ? 'on' : ''}` },
          h('span', { class: 'log-rec' }),
          h('div', {},
            h('strong', {}, left ? t('Log kaydı açık') : t('Log kaydı kapalı')),
            h('p', { class: 'muted small' }, left
              ? (state.me?.name ? t('{name} için · {left} dk kaldı · {level} seviyesi', { name: state.me.name, left, level: mine.DebugLevel?.MasterLabel ?? '' }) : t('Senin için · {left} dk kaldı · {level} seviyesi', { left, level: mine.DebugLevel?.MasterLabel ?? '' }))
              : t('Kendi işlemlerinin loglanması için kaydı başlat.')))),
        h('div', { class: 'row' },
          segmented(DURATIONS.map((d) => ({ ...d, label: t(d.label) })), state.duration, (v) => { state.duration = v; }),
          button(left ? t('Süreyi uzat') : t('Benim için başlat'), { kind: 'primary', iconName: 'play', onClick: () => run(t('Log kaydı başlatıldı'), () => startLogging(ctx.client, myId, state.duration, state.flags)) }),
          left ? button(t('Durdur'), { onClick: () => run(t('Log kaydı durduruldu'), () => stopLogging(ctx.client, mine.Id)) }) : '',
          h('div', { class: 'log-other-user' }, userPicker((u) => {
            if (isProd && !confirm(t('{user} için production org\'da log kaydı başlatılsın mı?', { user: u.label }))) return;
            run(t('{user} için log kaydı başlatıldı', { user: u.label }), () => startLogging(ctx.client, u.value, state.duration, state.flags));
          }))),
        others.length ? h('div', { class: 'log-flag-others' }, h('span', { class: 'muted small' }, t('Diğer açık kayıtlar:')),
          others.map((f) => h('span', { class: 'chip-static' }, f.name, h('small', {}, t('{n} dk', { n: minutesLeft(f) })),
            h('button', { class: 'icon-btn tiny', title: t('Durdur'), onclick: () => run(t('{user} için kayıt durduruldu', { user: f.name }), () => stopLogging(ctx.client, f.Id)) }, icon('close', 12))))) : '');
    }

    let usersPromise = null;
    function userPicker(onSelect) {
      const host = h('div', { class: 'log-user-picker' }, button(t('Başka kullanıcı…'), { iconName: 'user', onClick: async () => {
        usersPromise ??= ctx.client.query("SELECT Id, Name, Username FROM User WHERE IsActive = true AND UserType = 'Standard' ORDER BY Name LIMIT 500");
        const users = await usersPromise;
        const box = combobox({ items: users.map((u) => ({ value: u.Id, label: u.Name, sub: u.Username })), placeholder: t('Kullanıcı ara…'), onSelect });
        host.replaceChildren(box);
        box.querySelector('input').focus();
      } }));
      return host;
    }

    // --- Log list -------------------------------------------------------------------
    async function refresh() {
      try {
        const logs = await ctx.client.listLogs(200);
        if (!alive) return;
        const first = !state.logs.length && !state.seen.size;
        state.fresh = new Set(first ? [] : logs.filter((l) => !state.seen.has(l.Id)).map((l) => l.Id));
        logs.forEach((l) => state.seen.add(l.Id));
        state.logs = logs;
        const users = [...new Map(logs.map((l) => [l.LogUserId, l.LogUser?.Name ?? l.LogUserId])).entries()];
        userSelect.replaceChildren(h('option', { value: '' }, t('Tüm kullanıcılar')), ...users.map(([id, name]) => h('option', { value: id, selected: id === state.user }, name)));
        renderList();
        if (state.selected && !viewer.dataset.id) openLog(state.selected);
      } catch (err) {
        listHost.replaceChildren(errorBox(err, refresh));
      }
      schedule();
    }

    function schedule() {
      clearTimeout(timer);
      if (state.live && alive) timer = setTimeout(() => { if (!document.hidden) refresh(); else schedule(); }, POLL_MS);
    }

    const visibleLogs = () => state.logs.filter((l) => (!state.user || l.LogUserId === state.user)
      && (!state.onlyErrors || l.Status !== 'Success')
      && (!state.q || `${l.Operation} ${l.LogUser?.Name} ${l.Status} ${l.Request} ${l.Location}`.toLocaleLowerCase('tr').includes(state.q)));

    // Deletes the logs currently shown (filters apply). The only data the module removes.
    async function clearLogs() {
      const rows = visibleLogs();
      if (!rows.length) return;
      const org = ctx.session.org;
      const isProd = envOf(org) === 'prod';
      const filtered = rows.length !== state.logs.length;
      const msg = [
        isProd ? '⚠️ PRODUCTION ORG' : '',
        filtered ? t('{n} log (yalnızca filtreye uyanlar) silinecek.', { n: rows.length }) : t('{n} log silinecek.', { n: rows.length }),
        `Org: ${org?.Name ?? ctx.session.host ?? ''}`,
        t('Bu işlem geri alınamaz. Devam edilsin mi?'),
      ].filter(Boolean).join('\n\n');
      if (!confirm(msg)) return;
      clearBtn.disabled = true;
      listMeta.textContent = t('{n} log siliniyor…', { n: rows.length });
      try {
        const { deleted, failed } = await deleteLogs(ctx.client, rows.map((l) => l.Id));
        const gone = new Set(deleted);
        state.logs = state.logs.filter((l) => !gone.has(l.Id));
        if (gone.has(state.selected)) {
          state.selected = null;
          delete viewer.dataset.id;
          ctx.setParams({});
          viewer.replaceChildren(emptyViewer());
        }
        if (failed.length) toast(t('{deleted} log silindi, {failed} silinemedi: {error}', { deleted: deleted.length, failed: failed.length, error: failed[0].message }), 'error');
        else toast(t('{n} log silindi', { n: deleted.length }));
      } finally {
        clearBtn.disabled = false;
        renderList();
      }
    }

    function renderList() {
      const rows = visibleLogs();
      clearBtn.disabled = !rows.length;
      listMeta.textContent = state.live ? t('{n} / {total} log · canlı', { n: rows.length, total: state.logs.length }) : t('{n} / {total} log', { n: rows.length, total: state.logs.length });
      if (!rows.length) {
        listHost.replaceChildren(h('div', { class: 'log-empty muted small' }, state.logs.length ? t('Filtreye uyan log yok.') : t('Henüz log yok. Kaydı başlatıp Salesforce\'ta bir işlem yapın; loglar burada canlı belirir.')));
        return;
      }
      listHost.replaceChildren(...rows.map((l) => {
        const failed = l.Status !== 'Success';
        return h('button', { class: `log-row${state.selected === l.Id ? ' active' : ''}${state.fresh.has(l.Id) ? ' fresh' : ''}${failed ? ' failed' : ''}`, onclick: () => openLog(l.Id) },
          h('div', { class: 'log-row-top' },
            h('strong', {}, l.Operation?.replace(/^\/(services|apex)\//, '') || l.Request),
            h('span', { class: 'mono small' }, time(l.StartTime))),
          h('div', { class: 'log-row-meta' },
            h('span', {}, l.LogUser?.Name ?? ''),
            h('span', {}, `${l.DurationMilliseconds} ms`),
            h('span', {}, formatBytes(l.LogLength)),
            failed ? h('span', { class: 'log-status', title: l.Status }, l.Status) : ''));
      }));
    }

    // --- Viewer -----------------------------------------------------------------------
    async function openLog(id) {
      state.selected = id;
      viewer.dataset.id = id;
      ctx.setParams({ id });
      renderList();
      const meta = state.logs.find((l) => l.Id === id);
      viewer.replaceChildren(loading(t('Log indiriliyor…')));
      try {
        const body = await ctx.client.logBody(id);
        if (state.selected !== id) return;
        renderViewer(meta, body, parseLog(body));
      } catch (err) {
        viewer.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, () => openLog(id))));
      }
    }

    function renderViewer(meta, body, log) {
      let tab = 'summary';
      const tabHost = h('div', { class: 'log-tab' });
      const repeated = groupQueries(log.soql).filter((g) => g.count > 1);
      const issues = analyzeLog(log);
      let focus = null; // node the timeline zooms to when opened from "Sorunlar"
      const tabs = [
        { value: 'summary', label: t('Özet') },
        { value: 'debug', label: 'Debug', count: log.debug.length },
        { value: 'soql', label: 'SOQL', count: log.soql.length },
        { value: 'dml', label: 'DML', count: log.dml.length },
        { value: 'timeline', label: t('Zaman çizelgesi') },
        { value: 'issues', label: t('Sorunlar'), count: issues.count },
        { value: 'tree', label: t('Çağrı ağacı') },
        { value: 'raw', label: t('Ham log'), count: log.events.length },
      ];
      let rawJump = null;
      const show = (next, jump) => { tab = next; rawJump = jump ?? null; tabsEl.replaceWith(tabsEl = segmented(tabs, tab, (v) => show(v))); render(); };
      const jumpTo = (line) => show('raw', line);
      let tabsEl = segmented(tabs, tab, (v) => show(v));

      const render = () => {
        if (tab === 'summary') tabHost.replaceChildren(summary());
        if (tab === 'debug') tabHost.replaceChildren(debugTab());
        if (tab === 'soql') tabHost.replaceChildren(soqlTab());
        if (tab === 'dml') tabHost.replaceChildren(dmlTab());
        if (tab === 'tree') tabHost.replaceChildren(treeTab());
        if (tab === 'timeline') tabHost.replaceChildren(timelineTab());
        if (tab === 'issues') tabHost.replaceChildren(issuesTab());
        if (tab === 'raw') tabHost.replaceChildren(rawTab(rawJump));
      };
      const lineLink = (line) => h('button', { class: 'log-line-link mono', title: t('Ham logda göster'), onclick: () => jumpTo(line) }, `#${line}`);

      function summary() {
        const failed = meta && meta.Status !== 'Success';
        const limitItems = log.limits.flatMap((l) => l.items.map((i) => ({ ...i, ns: l.ns }))).filter((i) => i.max > 0 && (i.used > 0 || /SOQL|DML|CPU|heap/i.test(i.name)));
        return h('div', { class: 'stack' },
          h('div', { class: 'log-stats' },
            stat(formatNs(log.duration), t('Toplam süre')),
            stat(log.soql.length, 'SOQL', repeated.length ? 'warn' : ''),
            stat(log.dml.length, 'DML'),
            stat(log.debug.length, t('Debug satırı')),
            stat(log.errors.length, t('Hata'), log.errors.length ? 'danger' : '')),
          failed || log.errors.length ? h('div', { class: 'log-errors' }, log.errors.length ? log.errors.map((e) => h('div', { class: 'log-error' },
            h('div', { class: 'row' }, icon('alert', 16), h('strong', {}, e.type), lineLink(e.line)),
            h('pre', {}, e.message))) : h('div', { class: 'log-error' }, h('strong', {}, meta.Status))) : '',
          repeated.length ? h('div', { class: 'callout warn' }, icon('alert', 16),
            h('div', {}, h('strong', {}, t('{n} sorgu tekrar ediyor', { n: repeated.length })), t(' — döngü içinde sorgu (N+1) olabilir. '),
              h('button', { class: 'linkish', onclick: () => show('soql') }, t('SOQL sekmesinde gör')))) : '',
          limitItems.length ? h('div', { class: 'log-limits' }, h('h4', {}, t('Governor limitleri')),
            limitItems.map((i) => {
              const pct = i.used / i.max;
              return h('div', { class: 'log-limit' },
                h('span', {}, i.name, i.ns !== '(default)' ? h('small', { class: 'muted' }, ` · ${i.ns}`) : ''),
                h('div', { class: `progress ${pct >= 0.9 ? 'danger' : pct >= 0.7 ? 'warn' : 'ok'}` }, h('i', { style: `width:${Math.max(1, Math.min(100, pct * 100))}%` })),
                h('span', { class: 'mono small' }, `${fmtNumber(i.used)} / ${fmtNumber(i.max)}`));
            })) : h('p', { class: 'muted small' }, t('Bu logda limit özeti yok (log seviyesi düşük ya da log kesilmiş olabilir).')),
          h('p', { class: 'muted small' }, t('Log seviyeleri: '), Object.entries(log.header.levels).map(([k, v]) => `${k}=${v}`).join(' · ') || '—'));
      }

      function stat(value, label, tone = '') {
        return h('div', { class: `log-stat ${tone}` }, h('strong', {}, String(value)), h('span', {}, label));
      }

      function debugTab() {
        let q = '';
        const list = h('div', { class: 'log-debug-list' });
        const paint = () => {
          const rows = log.debug.filter((d) => !q || d.message.toLocaleLowerCase('tr').includes(q));
          list.replaceChildren(...(rows.length ? rows.map((d) => h('div', { class: `log-debug lvl-${d.level.toLowerCase()}` },
            h('div', { class: 'log-debug-head' }, pill(d.level, d.level === 'ERROR' ? 'danger' : d.level === 'WARN' ? 'warn' : ''),
              d.src ? h('span', { class: 'muted small mono' }, t('satır {n}', { n: d.src })) : '', lineLink(d.line),
              h('button', { class: 'icon-btn tiny', title: t('Kopyala'), onclick: () => copyText(d.message) }, icon('copy', 13))),
            h('pre', {}, d.message))) : [h('p', { class: 'muted pad' }, log.debug.length ? t('Eşleşen satır yok.') : t('Bu logda USER_DEBUG yok.'))]));
        };
        paint();
        return h('div', { class: 'stack' }, searchInput(t('Debug mesajlarında ara…'), (v) => { q = v.toLocaleLowerCase('tr'); paint(); }), list);
      }

      function soqlTab() {
        let grouped = repeated.length > 0;
        const host = h('div', {});
        const paint = () => host.replaceChildren(grouped
          ? table([t('Adet'), t('Satır'), t('Süre'), t('Sorgu')], groupQueries(log.soql).map((g) => [
            h('span', { class: g.count > 1 ? 'log-count warn' : 'log-count' }, `${g.count}×`), g.rows, formatNs(g.duration),
            h('div', {}, h('code', { class: 'log-query' }, g.signature), h('div', { class: 'row' }, g.lines.slice(0, 8).map(lineLink), g.lines.length > 8 ? '…' : ''))]))
          : table(['#', t('Satır'), t('Süre'), t('Sorgu')], log.soql.map((q, i) => [i + 1, Number.isFinite(q.rows) ? q.rows : '?', formatNs(q.duration),
            h('div', {}, h('code', { class: 'log-query' }, q.query), h('div', { class: 'row' }, q.src ? h('span', { class: 'muted small' }, t('kod satırı {n}', { n: q.src })) : '', lineLink(q.line)))])));
        paint();
        if (!log.soql.length) return h('p', { class: 'muted pad' }, t('Bu logda SOQL yok.'));
        return h('div', { class: 'stack' }, h('div', { class: 'row' }, segmented([{ value: true, label: t('Gruplu') }, { value: false, label: t('Tek tek') }], grouped, (v) => { grouped = v; paint(); })), host);
      }

      function dmlTab() {
        if (!log.dml.length) return h('p', { class: 'muted pad' }, t('Bu logda DML yok.'));
        return table(['#', t('İşlem'), t('Süre'), ''], log.dml.map((d, i) => [i + 1, nodeName(d.name), formatNs(d.duration), h('div', { class: 'row' }, d.src ? h('span', { class: 'muted small' }, t('kod satırı {n}', { n: d.src })) : '', lineLink(d.line))]));
      }

      function table(head, rows) {
        return h('div', { class: 'log-table' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))),
          h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
      }

      function treeTab() {
        const total = Math.max(1, log.duration);
        let minMs = 0;
        const toggled = new Map(); // node key -> open, overriding the default (open above depth 4)
        const host = h('div', { class: 'log-tree' });
        const KIND_LABEL = { execution: 'EXEC', unit: 'UNIT', method: t('METOT'), soql: 'SOQL', dml: 'DML', callout: 'HTTP', flow: 'FLOW', 'flow-element': 'ELEM', validation: t('KURAL') };
        const paint = () => {
          const rows = [];
          const walk = (node, depth, id) => {
            node.children.forEach((c, i) => {
              const key = `${id}.${i}`;
              const dur = c.end - c.start;
              if (dur < minMs * 1e6 && c.kind === 'method') return;
              if (rows.length > 3000) return;
              const open = toggled.get(key) ?? depth < 4;
              rows.push(h('div', { class: `log-node k-${c.kind}`, style: `--d:${depth}` },
                h('button', { class: 'log-node-toggle', disabled: !c.children.length, onclick: () => { toggled.set(key, !open); paint(); } },
                  c.children.length ? icon('chevron', 12) : ''),
                h('span', { class: 'log-kind' }, KIND_LABEL[c.kind] ?? c.kind),
                h('span', { class: 'log-node-name', title: nodeName(c.name) }, nodeName(c.name)),
                h('span', { class: 'log-badge' }, c.soql ? `${c.soql} SOQL` : ''),
                h('span', { class: 'log-badge' }, c.dml ? `${c.dml} DML` : ''),
                h('span', { class: 'log-bar' }, h('i', { style: `left:${((c.start - log.tree.start) / total) * 100}%;width:${Math.max(0.3, (dur / total) * 100)}%` })),
                h('span', { class: 'log-dur mono', title: t('Kendi süresi: {d}', { d: formatNs(selfTime(c)) }) }, formatNs(dur)),
                lineLink(c.line)));
              if (open && c.children.length) walk(c, depth + 1, key);
              else if (c.children.length) rows.at(-1).classList.add('closed');
            });
          };
          walk(log.tree, 0, 'r');
          host.replaceChildren(...(rows.length ? rows : [h('p', { class: 'muted pad' }, t('Zaman çizelgesi için olay yok.'))]));
        };
        paint();
        return h('div', { class: 'stack' },
          h('div', { class: 'row' }, h('span', { class: 'muted small' }, t('Metot filtresi:')),
            segmented([{ value: 0, label: t('Tümü') }, { value: 1, label: '≥ 1 ms' }, { value: 10, label: '≥ 10 ms' }], minMs, (v) => { minMs = v; paint(); })),
          host);
      }

      const kindLabel = (k) => t(KIND_LABELS[k] ?? k);
      const truncNotice = () => (log.truncated || log.orphanEnds ? h('div', { class: 'callout warn' }, icon('alert', 16),
        h('div', {}, h('strong', {}, log.truncated ? t('Log eksik ya da kesilmiş') : t('Log başı eksik')),
          log.truncated ? t(' — Salesforce log boyut sınırını aşan kısmı atmış ya da log yarıda bitmiş. Kapanmayan adımlar logun sonuna kadar sürmüş gibi gösterilir (kesikli kenar).') : '',
          log.orphanEnds ? t(' {n} bitiş olayının başlangıcı logda yok; bunlar atlandı.', { n: log.orphanEnds }) : '')) : '');

      function timelineTab() {
        const ROW = 22;
        const full = { from: log.tree.start, to: log.tree.end };
        const zoomStack = [];
        let win = full;
        let selected = null;
        const chart = h('div', { class: 'fl-chart' });
        const axis = h('div', { class: 'fl-axis' });
        const tip = h('div', { class: 'fl-tip', hidden: true });
        const scroller = h('div', { class: 'fl-scroll', onscroll: () => { tip.hidden = true; } }, axis, chart);
        const info = h('span', { class: 'muted small' });
        const detail = h('div', { class: 'fl-detail' });
        const backBtn = button(t('Geri'), { iconName: 'back', title: t('Önceki yakınlaştırma'), onClick: () => { win = zoomStack.pop() ?? full; paint(); } });
        const resetBtn = button(t('Tümü'), { title: t('Tüm logu göster'), onClick: () => { zoomStack.length = 0; win = full; paint(); } });
        const rel = (ns) => formatNs(ns - log.tree.start);
        const zoomTo = (node) => {
          const end = node.end ?? node.start;
          if (end - node.start <= 0) return paint();
          const pad = (end - node.start) * 0.02;
          zoomStack.push(win);
          win = { from: Math.max(full.from, node.start - pad), to: Math.min(full.to, end + pad) };
          paint();
        };
        const showDetail = (n) => {
          selected = n;
          detail.replaceChildren(h('div', { class: `fl-detail-card k-${n.kind}` },
            h('span', { class: 'fl-swatch' }),
            h('div', { class: 'fl-detail-main' },
              h('div', { class: 'row nowrap' }, h('strong', {}, kindLabel(n.kind)), n.unclosed ? pill(t('kapanmadı'), 'warn') : ''),
              h('code', { class: 'log-query' }, nodeName(n.name))),
            h('div', { class: 'fl-detail-meta' },
              h('span', {}, t('Süre {d}', { d: formatNs(n.end - n.start) })), h('span', {}, t('Kendi {d}', { d: formatNs(selfTime(n)) })),
              h('span', {}, t('Başlangıç +{d}', { d: rel(n.start) })), n.src ? h('span', {}, t('kod satırı {n}', { n: n.src })) : '',
              n.soql ? h('span', {}, `${n.soql} SOQL`) : '', n.dml ? h('span', {}, `${n.dml} DML`) : '',
              lineLink(n.line))));
        };
        const moveTip = (e, b) => {
          const n = b.node;
          tip.replaceChildren(
            h('strong', {}, nodeName(n.name)),
            h('div', { class: 'fl-tip-meta' }, h('span', { class: `fl-kind k-${n.kind}` }, kindLabel(n.kind)),
              h('span', {}, t('Süre {d}', { d: formatNs(b.duration) })), h('span', {}, t('Kendi {d}', { d: formatNs(selfTime(n)) }))),
            h('div', { class: 'muted' }, [`+${rel(n.start)}`, t('log satırı {n}', { n: n.line }), n.src ? t('kod satırı {n}', { n: n.src }) : '', n.unclosed ? t('kapanmadı (log kesik)') : ''].filter(Boolean).join(' · ')));
          tip.hidden = false;
          // Fixed to the viewport so the scroll box never clips it.
          const left = Math.max(8, Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8));
          const below = e.clientY + 18;
          tip.style.left = `${left}px`;
          tip.style.top = `${below + tip.offsetHeight > window.innerHeight - 8 ? e.clientY - tip.offsetHeight - 10 : below}px`;
        };
        const paint = () => {
          let layout = flameLayout(log.tree, win);
          // Keep the DOM light on huge logs: hide more of the tiniest bars.
          for (let f = 0.006; layout.bars.length > 4000 && f < 0.1; f *= 2) layout = flameLayout(log.tree, { ...win, minFraction: f });
          const base = log.tree.start;
          axis.replaceChildren(...timeTicks(win.from - base, win.to - base).map((tick) => h('span', { class: `fl-tick${tick.x > 0.9 ? ' end' : ''}`, style: `left:${tick.x * 100}%` }, tick.at ? `+${formatNs(tick.at)}` : '0')));
          chart.style.height = `${Math.max(1, layout.depth) * ROW + 4}px`;
          tip.hidden = true;
          chart.replaceChildren(...(layout.bars.length ? layout.bars.map((b) => h('div', {
            class: `fl-bar k-${b.kind}${b.unclosed ? ' unclosed' : ''}${b.node === selected ? ' sel' : ''}`,
            style: `left:${b.x * 100}%;width:${b.w * 100}%;top:${b.depth * ROW}px`,
            onclick: () => { showDetail(b.node); zoomTo(b.node); },
            onmousemove: (e) => moveTip(e, b),
            onmouseleave: () => { tip.hidden = true; },
          }, b.w > 0.025 ? h('span', {}, nodeName(b.name)) : '')) : [h('p', { class: 'muted pad' }, t('Bu aralıkta zamanlı olay yok.'))]));
          info.textContent = t('Görünen aralık: +{from} – +{to} ({d})', { from: rel(win.from), to: rel(win.to), d: formatNs(win.to - win.from) })
            + (layout.hidden ? ` · ${t('{n} kısa adım gizli, yakınlaştırınca görünür', { n: fmtNumber(layout.hidden) })}` : '');
          backBtn.disabled = !zoomStack.length;
          resetBtn.disabled = win === full;
        };
        if (!log.tree.children.length) return h('div', { class: 'stack' }, truncNotice(), h('p', { class: 'muted pad' }, t('Zaman çizelgesi için zamanlı olay yok (log seviyesi düşük olabilir).')));
        const kinds = [...new Set(flameLayout(log.tree, { minFraction: 0 }).bars.map((b) => b.kind))];
        if (focus) {
          const node = focus;
          focus = null;
          showDetail(node);
          zoomTo(node);
        } else paint();
        return h('div', { class: 'stack' },
          truncNotice(),
          h('div', { class: 'fl-legend' }, kinds.map((k) => h('span', { class: `fl-kind k-${k}` }, kindLabel(k)))),
          h('div', { class: 'row-between fl-toolbar' }, info, h('div', { class: 'row nowrap' }, backBtn, resetBtn)),
          scroller,
          tip,
          h('p', { class: 'muted small' }, t('Bir çubuğa tıklayınca o adıma yakınlaşır. Genişlik süreyi, alt sıralar iç içe çağrıları gösterir.')),
          detail);
      }

      function issuesTab() {
        const showNode = (node) => { focus = node; show('timeline'); };
        const loops = issues.loops.length
          ? h('div', { class: 'li-loops' }, issues.loops.map((g) => h('div', { class: 'li-loop' },
            h('div', { class: 'row' }, pill(g.kind === 'soql' ? 'SOQL' : 'DML', g.kind === 'soql' ? 'info' : 'warn'),
              h('strong', {}, g.kind === 'soql' ? t('{n}× aynı sorgu', { n: g.count }) : t('{n}× aynı DML', { n: g.count })),
              h('span', { class: 'muted small' }, [t(g.unit), t('toplam {d}', { d: formatNs(g.duration) }), g.srcLines.length ? t('kod satırı {n}', { n: g.srcLines.join(', ') }) : ''].filter(Boolean).join(' · '))),
            h('code', { class: 'log-query' }, g.signature),
            h('div', { class: 'row' }, h('span', { class: 'muted small' }, t('Log satırları:')), g.lines.slice(0, 10).map(lineLink), g.lines.length > 10 ? '…' : ''))))
          : h('p', { class: 'muted small' }, t('Döngü şüphesi yok: hiçbir sorgu ya da DML bir code unit içinde {n}+ kez tekrarlanmadı.', { n: LOOP_THRESHOLD }));
        const slow = issues.slowest.length
          ? table(['#', t('Tür'), t('Adım'), t('Kendi süresi'), t('Toplam'), ''], issues.slowest.map((s, i) => [i + 1,
            h('span', { class: `fl-kind k-${s.kind}` }, kindLabel(s.kind)),
            h('code', { class: 'log-query' }, nodeName(s.name)),
            formatNs(s.self), formatNs(s.duration),
            h('div', { class: 'row nowrap' }, h('button', { class: 'linkish small', type: 'button', onclick: () => showNode(s.node) }, t('Çizelgede göster')), lineLink(s.line))]))
          : h('p', { class: 'muted small' }, t('Zamanlı adım yok.'));
        const limits = issues.limits.length
          ? issues.limits.map((l) => h('div', { class: 'log-limits' },
            issues.limits.length > 1 || l.ns !== '(default)' ? h('h5', {}, l.ns === '(default)' ? t('Varsayılan namespace') : `Namespace: ${l.ns}`) : '',
            l.rows.map((r) => h('div', { class: 'li-limit' },
              h('span', { title: r.name }, t(r.label)),
              h('div', { class: `progress ${r.tone}` }, h('i', { style: `width:${Math.max(1, Math.min(100, r.pct * 100))}%` })),
              h('span', { class: `mono small li-pct ${r.tone}` }, t('%{p}', { p: Math.round(r.pct * 100) })),
              h('span', { class: 'mono small' }, `${fmtNumber(r.used)} / ${fmtNumber(r.max)}`)))))
          : h('p', { class: 'muted small' }, t('Logda limit özeti (CUMULATIVE_LIMIT_USAGE) yok: log kesilmiş ya da APEX_PROFILING seviyesi düşük olabilir.'));
        return h('div', { class: 'stack li-page' },
          truncNotice(),
          log.errors.length ? h('div', { class: 'callout danger' }, icon('alert', 16), h('div', {}, h('strong', {}, t('{n} hata', { n: log.errors.length })), t(' — ayrıntılar Özet sekmesinde. '),
            h('button', { class: 'linkish', type: 'button', onclick: () => show('summary') }, t('Özete git')))) : '',
          h('section', { class: 'li-section' }, h('h4', {}, t('Döngüde SOQL / DML (aynı code unit içinde {n}+ kez)', { n: LOOP_THRESHOLD })), loops),
          h('section', { class: 'li-section' }, h('h4', {}, t('En yavaş 10 adım (kendi süresine göre)')), slow),
          h('section', { class: 'li-section' }, h('h4', {}, t('Limit kullanımı')), limits,
            issues.hotLimits.length ? h('p', { class: 'small li-hot' }, t('%70 üzerindeki limitler: {list}', { list: issues.hotLimits.map((r) => `${t(r.label)} ${t('%{p}', { p: Math.round(r.pct * 100) })}`).join(', ') })) : ''));
      }

      function rawTab(jump) {
        const active = new Set(CATEGORIES.map(([c]) => c));
        let q = '';
        let gen = 0;
        const list = h('div', { class: 'log-raw' });
        const counts = {};
        log.events.forEach((e) => { counts[e.category] = (counts[e.category] ?? 0) + 1; });
        const row = (e) => h('div', { class: `log-ev c-${e.category}${e.line === jump ? ' hit' : ''}`, 'data-line': e.line, style: `--d:${Math.min(e.depth ?? 0, 12)}` },
          h('span', { class: 'ln' }, e.line), h('span', { class: 'ts' }, formatNs(e.ns - log.tree.start)),
          h('span', { class: 'ty' }, e.type), h('span', { class: 'tx' }, e.text));
        // The whole log, appended in chunks; offscreen rows skip layout (content-visibility).
        const paint = () => {
          const my = ++gen;
          const rows = log.events.filter((e) => active.has(e.category) && (!q || `${e.type}|${e.text}`.toLocaleLowerCase('tr').includes(q)));
          const hitAt = jump ? rows.findIndex((e) => e.line >= jump) : -1;
          list.replaceChildren(rows.length ? '' : h('p', { class: 'muted pad' }, t('Filtreye uyan satır yok.')));
          let i = 0;
          const step = () => {
            if (my !== gen) return;
            const end = Math.max(Math.min(rows.length, i + RAW_CHUNK), hitAt + 1);
            const frag = document.createDocumentFragment();
            for (; i < end; i++) frag.append(row(rows[i]));
            list.append(frag);
            if (hitAt >= 0 && i === end && end > hitAt && !list.dataset.jumped) {
              list.dataset.jumped = '1';
              requestAnimationFrame(() => list.children[hitAt]?.scrollIntoView({ block: 'center' }));
            }
            if (i < rows.length) requestAnimationFrame(step);
          };
          delete list.dataset.jumped;
          step();
        };
        const chips = h('div', { class: 'log-cats' }, CATEGORIES.filter(([c]) => counts[c]).map(([c, label]) => {
          const chip = h('button', { class: `log-cat c-${c} on`, onclick: () => { active.has(c) ? active.delete(c) : active.add(c); chip.classList.toggle('on'); jump = null; paint(); } }, t(label), h('span', {}, counts[c]));
          return chip;
        }));
        paint();
        return h('div', { class: 'stack' },
          h('div', { class: 'row nowrap' }, searchInput(t('Ham logda ara…'), (v) => { q = v.toLocaleLowerCase('tr'); jump = null; paint(); }),
            button(t('Sadece hata + debug'), { onClick: () => { active.clear(); active.add('error'); active.add('debug'); chips.querySelectorAll('.log-cat').forEach((ch) => ch.classList.toggle('on', /c-(error|debug)\b/.test(ch.className))); paint(); } })),
          chips, list);
      }

      viewer.replaceChildren(
        h('div', { class: 'log-head' },
          h('div', {},
            h('div', { class: 'row' }, h('h2', {}, meta?.Operation ?? 'Log'), meta ? pill(meta.Status === 'Success' ? t('Başarılı') : t('Hatalı'), meta.Status === 'Success' ? 'ok' : 'danger') : ''),
            h('p', { class: 'muted small' }, meta ? `${meta.LogUser?.Name ?? ''} · ${formatDate(meta.StartTime)} · ${meta.DurationMilliseconds} ms · ${formatBytes(meta.LogLength)} · ${meta.Request}` : '')),
          h('div', { class: 'row nowrap' },
            button('', { iconName: 'copy', title: t('Logu kopyala'), onClick: () => copyText(body, t('Log kopyalandı')) }),
            button('', { iconName: 'download', title: t('İndir'), onClick: () => downloadText(`${meta?.Id ?? 'apex'}.log`, body, 'text/plain') }))),
        h('div', { class: 'log-tabs' }, tabsEl),
        tabHost);
      render();
    }

    loadFlags();
    refresh();
    const onVisible = () => { if (!document.hidden && state.live) refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  },
};
