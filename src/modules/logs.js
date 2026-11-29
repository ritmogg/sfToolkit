import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, segmented, errorBox, loading, button, pill, toggle, toast, copyText, downloadText, emptyState, combobox, envOf } from '../ui/components.js';
import { parseLog, groupQueries, selfTime, formatNs, formatBytes } from '../lib/apexLog.js';
import { flameLayout, timeTicks, analyzeLog, KIND_LABELS, LOOP_THRESHOLD } from '../lib/logTimeline.js';
import { listTraceFlags, minutesLeft, flagFor, startLogging, stopLogging, deleteLogs } from '../lib/traceFlags.js';

const POLL_MS = 5000;
const RAW_CHUNK = 2000; // rows appended per frame so long logs don't freeze the page
const CATEGORIES = [
  ['error', 'Hata'], ['debug', 'Debug'], ['soql', 'SOQL'], ['dml', 'DML'], ['unit', 'Code unit'], ['method', 'Metot'],
  ['automation', 'Flow/Kural'], ['callout', 'Callout'], ['limit', 'Limit'], ['system', 'Sistem'], ['other', 'Diğer'],
];
const DURATIONS = [{ value: 30, label: '30 dk' }, { value: 60, label: '1 sa' }, { value: 240, label: '4 sa' }];
const time = (iso) => new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export default {
  id: 'logs',
  title: 'Debug Loglar',
  icon: 'bug',
  description: 'Log kaydını aç, logları canlı izle; SOQL, DML, debug satırları ve zaman çizelgesiyle analiz et.',
  async mount(el, ctx) {
    const state = {
      logs: [], flags: [], me: null, selected: ctx.params.get('id'), live: true, q: '', user: '', onlyErrors: false,
      seen: new Set(), fresh: new Set(), duration: 30,
    };
    let timer = null;
    let alive = true;

    const flagHost = h('div', { class: 'card log-flags' }, loading('Log kaydı durumu alınıyor…'));
    const listHost = h('div', { class: 'log-list-body' });
    const listMeta = h('span', { class: 'muted small' });
    const emptyViewer = () => emptyState('bug', 'Bir log seçin', 'Soldan bir log seçin; özet, SOQL, debug satırları ve zaman çizelgesi burada görünür.');
    const viewer = h('section', { class: 'card log-viewer' }, emptyViewer());
    const clearBtn = button('Temizle', { iconName: 'trash', title: 'Listedeki logları org\'dan sil', onClick: () => clearLogs() });
    const userSelect = h('select', { class: 'log-user', onchange: (e) => { state.user = e.target.value; renderList(); } });

    el.append(flagHost, h('div', { class: 'log-layout' },
      h('aside', { class: 'card log-list' },
        h('div', { class: 'log-list-head' },
          searchInput('İşlem, kullanıcı, durum…', (v) => { state.q = v.trim().toLocaleLowerCase('tr'); renderList(); }),
          h('div', { class: 'row nowrap' }, userSelect,
            toggle('Hatalı', false, (v) => { state.onlyErrors = v; renderList(); }),
            toggle('Canlı', true, (v) => { state.live = v; schedule(); }))),
        listHost,
        h('div', { class: 'log-list-foot' }, listMeta, h('div', { class: 'row nowrap' }, clearBtn, button('', { iconName: 'history', title: 'Yenile', onClick: () => refresh() })))),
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
            h('strong', {}, left ? 'Log kaydı açık' : 'Log kaydı kapalı'),
            h('p', { class: 'muted small' }, left
              ? `${state.me?.name ?? 'Senin'} için · ${left} dk kaldı · ${mine.DebugLevel?.MasterLabel ?? ''} seviyesi`
              : 'Kendi işlemlerinin loglanması için kaydı başlat.'))),
        h('div', { class: 'row' },
          segmented(DURATIONS, state.duration, (v) => { state.duration = v; }),
          button(left ? 'Süreyi uzat' : 'Benim için başlat', { kind: 'primary', iconName: 'play', onClick: () => run('Log kaydı başlatıldı', () => startLogging(ctx.client, myId, state.duration, state.flags)) }),
          left ? button('Durdur', { onClick: () => run('Log kaydı durduruldu', () => stopLogging(ctx.client, mine.Id)) }) : '',
          h('div', { class: 'log-other-user' }, userPicker((u) => {
            if (isProd && !confirm(`${u.label} için production org'da log kaydı başlatılsın mı?`)) return;
            run(`${u.label} için log kaydı başlatıldı`, () => startLogging(ctx.client, u.value, state.duration, state.flags));
          }))),
        others.length ? h('div', { class: 'log-flag-others' }, h('span', { class: 'muted small' }, 'Diğer açık kayıtlar:'),
          others.map((f) => h('span', { class: 'chip-static' }, f.name, h('small', {}, `${minutesLeft(f)} dk`),
            h('button', { class: 'icon-btn tiny', title: 'Durdur', onclick: () => run(`${f.name} için kayıt durduruldu`, () => stopLogging(ctx.client, f.Id)) }, icon('close', 12))))) : '');
    }

    let usersPromise = null;
    function userPicker(onSelect) {
      const host = h('div', { class: 'log-user-picker' }, button('Başka kullanıcı…', { iconName: 'user', onClick: async () => {
        usersPromise ??= ctx.client.query("SELECT Id, Name, Username FROM User WHERE IsActive = true AND UserType = 'Standard' ORDER BY Name LIMIT 500");
        const users = await usersPromise;
        const box = combobox({ items: users.map((u) => ({ value: u.Id, label: u.Name, sub: u.Username })), placeholder: 'Kullanıcı ara…', onSelect });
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
        userSelect.replaceChildren(h('option', { value: '' }, 'Tüm kullanıcılar'), ...users.map(([id, name]) => h('option', { value: id, selected: id === state.user }, name)));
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
        `${rows.length} log${filtered ? ' (yalnızca filtreye uyanlar)' : ''} silinecek.`,
        `Org: ${org?.Name ?? ctx.session.host ?? ''}`,
        'Bu işlem geri alınamaz. Devam edilsin mi?',
      ].filter(Boolean).join('\n\n');
      if (!confirm(msg)) return;
      clearBtn.disabled = true;
      listMeta.textContent = `${rows.length} log siliniyor…`;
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
        if (failed.length) toast(`${deleted.length} log silindi, ${failed.length} silinemedi: ${failed[0].message}`, 'error');
        else toast(`${deleted.length} log silindi`);
      } finally {
        clearBtn.disabled = false;
        renderList();
      }
    }

    function renderList() {
      const rows = visibleLogs();
      clearBtn.disabled = !rows.length;
      listMeta.textContent = `${rows.length} / ${state.logs.length} log${state.live ? ' · canlı' : ''}`;
      if (!rows.length) {
        listHost.replaceChildren(h('div', { class: 'log-empty muted small' }, state.logs.length ? 'Filtreye uyan log yok.' : 'Henüz log yok. Kaydı başlatıp Salesforce\'ta bir işlem yapın; loglar burada canlı belirir.'));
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
      viewer.replaceChildren(loading('Log indiriliyor…'));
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
        { value: 'summary', label: 'Özet' },
        { value: 'debug', label: 'Debug', count: log.debug.length },
        { value: 'soql', label: 'SOQL', count: log.soql.length },
        { value: 'dml', label: 'DML', count: log.dml.length },
        { value: 'timeline', label: 'Zaman çizelgesi' },
        { value: 'issues', label: 'Sorunlar', count: issues.count },
        { value: 'tree', label: 'Çağrı ağacı' },
        { value: 'raw', label: 'Ham log', count: log.events.length },
      ];
      let rawJump = null;
      const show = (t, jump) => { tab = t; rawJump = jump ?? null; tabsEl.replaceWith(tabsEl = segmented(tabs, tab, (v) => show(v))); render(); };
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
      const lineLink = (line) => h('button', { class: 'log-line-link mono', title: 'Ham logda göster', onclick: () => jumpTo(line) }, `#${line}`);

      function summary() {
        const failed = meta && meta.Status !== 'Success';
        const limitItems = log.limits.flatMap((l) => l.items.map((i) => ({ ...i, ns: l.ns }))).filter((i) => i.max > 0 && (i.used > 0 || /SOQL|DML|CPU|heap/i.test(i.name)));
        return h('div', { class: 'stack' },
          h('div', { class: 'log-stats' },
            stat(formatNs(log.duration), 'Toplam süre'),
            stat(log.soql.length, 'SOQL', repeated.length ? 'warn' : ''),
            stat(log.dml.length, 'DML'),
            stat(log.debug.length, 'Debug satırı'),
            stat(log.errors.length, 'Hata', log.errors.length ? 'danger' : '')),
          failed || log.errors.length ? h('div', { class: 'log-errors' }, log.errors.length ? log.errors.map((e) => h('div', { class: 'log-error' },
            h('div', { class: 'row' }, icon('alert', 16), h('strong', {}, e.type), lineLink(e.line)),
            h('pre', {}, e.message))) : h('div', { class: 'log-error' }, h('strong', {}, meta.Status))) : '',
          repeated.length ? h('div', { class: 'callout warn' }, icon('alert', 16),
            h('div', {}, h('strong', {}, `${repeated.length} sorgu tekrar ediyor`), ' — döngü içinde sorgu (N+1) olabilir. ',
              h('button', { class: 'linkish', onclick: () => show('soql') }, 'SOQL sekmesinde gör'))) : '',
          limitItems.length ? h('div', { class: 'log-limits' }, h('h4', {}, 'Governor limitleri'),
            limitItems.map((i) => {
              const pct = i.used / i.max;
              return h('div', { class: 'log-limit' },
                h('span', {}, i.name, i.ns !== '(default)' ? h('small', { class: 'muted' }, ` · ${i.ns}`) : ''),
                h('div', { class: `progress ${pct >= 0.9 ? 'danger' : pct >= 0.7 ? 'warn' : 'ok'}` }, h('i', { style: `width:${Math.max(1, Math.min(100, pct * 100))}%` })),
                h('span', { class: 'mono small' }, `${i.used.toLocaleString('tr-TR')} / ${i.max.toLocaleString('tr-TR')}`));
            })) : h('p', { class: 'muted small' }, 'Bu logda limit özeti yok (log seviyesi düşük ya da log kesilmiş olabilir).'),
          h('p', { class: 'muted small' }, 'Log seviyeleri: ', Object.entries(log.header.levels).map(([k, v]) => `${k}=${v}`).join(' · ') || '—'));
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
              d.src ? h('span', { class: 'muted small mono' }, `satır ${d.src}`) : '', lineLink(d.line),
              h('button', { class: 'icon-btn tiny', title: 'Kopyala', onclick: () => copyText(d.message) }, icon('copy', 13))),
            h('pre', {}, d.message))) : [h('p', { class: 'muted pad' }, log.debug.length ? 'Eşleşen satır yok.' : 'Bu logda USER_DEBUG yok.')]));
        };
        paint();
        return h('div', { class: 'stack' }, searchInput('Debug mesajlarında ara…', (v) => { q = v.toLocaleLowerCase('tr'); paint(); }), list);
      }

      function soqlTab() {
        let grouped = repeated.length > 0;
        const host = h('div', {});
        const paint = () => host.replaceChildren(grouped
          ? table(['Adet', 'Satır', 'Süre', 'Sorgu'], groupQueries(log.soql).map((g) => [
            h('span', { class: g.count > 1 ? 'log-count warn' : 'log-count' }, `${g.count}×`), g.rows, formatNs(g.duration),
            h('div', {}, h('code', { class: 'log-query' }, g.signature), h('div', { class: 'row' }, g.lines.slice(0, 8).map(lineLink), g.lines.length > 8 ? '…' : ''))]))
          : table(['#', 'Satır', 'Süre', 'Sorgu'], log.soql.map((q, i) => [i + 1, Number.isFinite(q.rows) ? q.rows : '?', formatNs(q.duration),
            h('div', {}, h('code', { class: 'log-query' }, q.query), h('div', { class: 'row' }, q.src ? h('span', { class: 'muted small' }, `kod satırı ${q.src}`) : '', lineLink(q.line)))])));
        paint();
        if (!log.soql.length) return h('p', { class: 'muted pad' }, 'Bu logda SOQL yok.');
        return h('div', { class: 'stack' }, h('div', { class: 'row' }, segmented([{ value: true, label: 'Gruplu' }, { value: false, label: 'Tek tek' }], grouped, (v) => { grouped = v; paint(); })), host);
      }

      function dmlTab() {
        if (!log.dml.length) return h('p', { class: 'muted pad' }, 'Bu logda DML yok.');
        return table(['#', 'İşlem', 'Süre', ''], log.dml.map((d, i) => [i + 1, d.name, formatNs(d.duration), h('div', { class: 'row' }, d.src ? h('span', { class: 'muted small' }, `kod satırı ${d.src}`) : '', lineLink(d.line))]));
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
        const KIND_LABEL = { execution: 'EXEC', unit: 'UNIT', method: 'METOT', soql: 'SOQL', dml: 'DML', callout: 'HTTP', flow: 'FLOW', 'flow-element': 'ELEM', validation: 'KURAL' };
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
                h('span', { class: 'log-node-name', title: c.name }, c.name),
                h('span', { class: 'log-badge' }, c.soql ? `${c.soql} SOQL` : ''),
                h('span', { class: 'log-badge' }, c.dml ? `${c.dml} DML` : ''),
                h('span', { class: 'log-bar' }, h('i', { style: `left:${((c.start - log.tree.start) / total) * 100}%;width:${Math.max(0.3, (dur / total) * 100)}%` })),
                h('span', { class: 'log-dur mono', title: `Kendi süresi: ${formatNs(selfTime(c))}` }, formatNs(dur)),
                lineLink(c.line)));
              if (open && c.children.length) walk(c, depth + 1, key);
              else if (c.children.length) rows.at(-1).classList.add('closed');
            });
          };
          walk(log.tree, 0, 'r');
          host.replaceChildren(...(rows.length ? rows : [h('p', { class: 'muted pad' }, 'Zaman çizelgesi için olay yok.')]));
        };
        paint();
        return h('div', { class: 'stack' },
          h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Metot filtresi:'),
            segmented([{ value: 0, label: 'Tümü' }, { value: 1, label: '≥ 1 ms' }, { value: 10, label: '≥ 10 ms' }], minMs, (v) => { minMs = v; paint(); })),
          host);
      }

      const kindLabel = (k) => KIND_LABELS[k] ?? k;
      const truncNotice = () => (log.truncated || log.orphanEnds ? h('div', { class: 'callout warn' }, icon('alert', 16),
        h('div', {}, h('strong', {}, log.truncated ? 'Log eksik ya da kesilmiş' : 'Log başı eksik'),
          log.truncated ? ' — Salesforce log boyut sınırını aşan kısmı atmış ya da log yarıda bitmiş. Kapanmayan adımlar logun sonuna kadar sürmüş gibi gösterilir (kesikli kenar).' : '',
          log.orphanEnds ? ` ${log.orphanEnds} bitiş olayının başlangıcı logda yok; bunlar atlandı.` : '')) : '');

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
        const backBtn = button('Geri', { iconName: 'back', title: 'Önceki yakınlaştırma', onClick: () => { win = zoomStack.pop() ?? full; paint(); } });
        const resetBtn = button('Tümü', { title: 'Tüm logu göster', onClick: () => { zoomStack.length = 0; win = full; paint(); } });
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
              h('div', { class: 'row nowrap' }, h('strong', {}, kindLabel(n.kind)), n.unclosed ? pill('kapanmadı', 'warn') : ''),
              h('code', { class: 'log-query' }, n.name)),
            h('div', { class: 'fl-detail-meta' },
              h('span', {}, `Süre ${formatNs(n.end - n.start)}`), h('span', {}, `Kendi ${formatNs(selfTime(n))}`),
              h('span', {}, `Başlangıç +${rel(n.start)}`), n.src ? h('span', {}, `kod satırı ${n.src}`) : '',
              n.soql ? h('span', {}, `${n.soql} SOQL`) : '', n.dml ? h('span', {}, `${n.dml} DML`) : '',
              lineLink(n.line))));
        };
        const moveTip = (e, b) => {
          const n = b.node;
          tip.replaceChildren(
            h('strong', {}, n.name),
            h('div', { class: 'fl-tip-meta' }, h('span', { class: `fl-kind k-${n.kind}` }, kindLabel(n.kind)),
              h('span', {}, `Süre ${formatNs(b.duration)}`), h('span', {}, `Kendi ${formatNs(selfTime(n))}`)),
            h('div', { class: 'muted' }, `+${rel(n.start)} · log satırı ${n.line}${n.src ? ` · kod satırı ${n.src}` : ''}${n.unclosed ? ' · kapanmadı (log kesik)' : ''}`));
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
          axis.replaceChildren(...timeTicks(win.from - base, win.to - base).map((t) => h('span', { class: `fl-tick${t.x > 0.9 ? ' end' : ''}`, style: `left:${t.x * 100}%` }, t.at ? `+${formatNs(t.at)}` : '0')));
          chart.style.height = `${Math.max(1, layout.depth) * ROW + 4}px`;
          tip.hidden = true;
          chart.replaceChildren(...(layout.bars.length ? layout.bars.map((b) => h('div', {
            class: `fl-bar k-${b.kind}${b.unclosed ? ' unclosed' : ''}${b.node === selected ? ' sel' : ''}`,
            style: `left:${b.x * 100}%;width:${b.w * 100}%;top:${b.depth * ROW}px`,
            onclick: () => { showDetail(b.node); zoomTo(b.node); },
            onmousemove: (e) => moveTip(e, b),
            onmouseleave: () => { tip.hidden = true; },
          }, b.w > 0.025 ? h('span', {}, b.name) : '')) : [h('p', { class: 'muted pad' }, 'Bu aralıkta zamanlı olay yok.')]));
          info.textContent = `Görünen aralık: +${rel(win.from)} – +${rel(win.to)} (${formatNs(win.to - win.from)})${layout.hidden ? ` · ${layout.hidden.toLocaleString('tr-TR')} kısa adım gizli, yakınlaştırınca görünür` : ''}`;
          backBtn.disabled = !zoomStack.length;
          resetBtn.disabled = win === full;
        };
        if (!log.tree.children.length) return h('div', { class: 'stack' }, truncNotice(), h('p', { class: 'muted pad' }, 'Zaman çizelgesi için zamanlı olay yok (log seviyesi düşük olabilir).'));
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
          h('p', { class: 'muted small' }, 'Bir çubuğa tıklayınca o adıma yakınlaşır. Genişlik süreyi, alt sıralar iç içe çağrıları gösterir.'),
          detail);
      }

      function issuesTab() {
        const showNode = (node) => { focus = node; show('timeline'); };
        const loops = issues.loops.length
          ? h('div', { class: 'li-loops' }, issues.loops.map((g) => h('div', { class: 'li-loop' },
            h('div', { class: 'row' }, pill(g.kind === 'soql' ? 'SOQL' : 'DML', g.kind === 'soql' ? 'info' : 'warn'),
              h('strong', {}, `${g.count}× aynı ${g.kind === 'soql' ? 'sorgu' : 'DML'}`),
              h('span', { class: 'muted small' }, `${g.unit} · toplam ${formatNs(g.duration)}${g.srcLines.length ? ` · kod satırı ${g.srcLines.join(', ')}` : ''}`)),
            h('code', { class: 'log-query' }, g.signature),
            h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Log satırları:'), g.lines.slice(0, 10).map(lineLink), g.lines.length > 10 ? '…' : ''))))
          : h('p', { class: 'muted small' }, `Döngü şüphesi yok: hiçbir sorgu ya da DML bir code unit içinde ${LOOP_THRESHOLD}+ kez tekrarlanmadı.`);
        const slow = issues.slowest.length
          ? table(['#', 'Tür', 'Adım', 'Kendi süresi', 'Toplam', ''], issues.slowest.map((s, i) => [i + 1,
            h('span', { class: `fl-kind k-${s.kind}` }, kindLabel(s.kind)),
            h('code', { class: 'log-query' }, s.name),
            formatNs(s.self), formatNs(s.duration),
            h('div', { class: 'row nowrap' }, h('button', { class: 'linkish small', type: 'button', onclick: () => showNode(s.node) }, 'Çizelgede göster'), lineLink(s.line))]))
          : h('p', { class: 'muted small' }, 'Zamanlı adım yok.');
        const limits = issues.limits.length
          ? issues.limits.map((l) => h('div', { class: 'log-limits' },
            issues.limits.length > 1 || l.ns !== '(default)' ? h('h5', {}, l.ns === '(default)' ? 'Varsayılan namespace' : `Namespace: ${l.ns}`) : '',
            l.rows.map((r) => h('div', { class: 'li-limit' },
              h('span', { title: r.name }, r.label),
              h('div', { class: `progress ${r.tone}` }, h('i', { style: `width:${Math.max(1, Math.min(100, r.pct * 100))}%` })),
              h('span', { class: `mono small li-pct ${r.tone}` }, `%${Math.round(r.pct * 100)}`),
              h('span', { class: 'mono small' }, `${r.used.toLocaleString('tr-TR')} / ${r.max.toLocaleString('tr-TR')}`)))))
          : h('p', { class: 'muted small' }, 'Logda limit özeti (CUMULATIVE_LIMIT_USAGE) yok: log kesilmiş ya da APEX_PROFILING seviyesi düşük olabilir.');
        return h('div', { class: 'stack li-page' },
          truncNotice(),
          log.errors.length ? h('div', { class: 'callout danger' }, icon('alert', 16), h('div', {}, h('strong', {}, `${log.errors.length} hata`), ' — ayrıntılar Özet sekmesinde. ',
            h('button', { class: 'linkish', type: 'button', onclick: () => show('summary') }, 'Özete git'))) : '',
          h('section', { class: 'li-section' }, h('h4', {}, `Döngüde SOQL / DML (aynı code unit içinde ${LOOP_THRESHOLD}+ kez)`), loops),
          h('section', { class: 'li-section' }, h('h4', {}, 'En yavaş 10 adım (kendi süresine göre)'), slow),
          h('section', { class: 'li-section' }, h('h4', {}, 'Limit kullanımı'), limits,
            issues.hotLimits.length ? h('p', { class: 'small li-hot' }, `%70 üzerindeki limitler: ${issues.hotLimits.map((r) => `${r.label} %${Math.round(r.pct * 100)}`).join(', ')}`) : ''));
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
          list.replaceChildren(rows.length ? '' : h('p', { class: 'muted pad' }, 'Filtreye uyan satır yok.'));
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
          const chip = h('button', { class: `log-cat c-${c} on`, onclick: () => { active.has(c) ? active.delete(c) : active.add(c); chip.classList.toggle('on'); jump = null; paint(); } }, label, h('span', {}, counts[c]));
          return chip;
        }));
        paint();
        return h('div', { class: 'stack' },
          h('div', { class: 'row nowrap' }, searchInput('Ham logda ara…', (v) => { q = v.toLocaleLowerCase('tr'); jump = null; paint(); }),
            button('Sadece hata + debug', { onClick: () => { active.clear(); active.add('error'); active.add('debug'); chips.querySelectorAll('.log-cat').forEach((ch) => ch.classList.toggle('on', /c-(error|debug)\b/.test(ch.className))); paint(); } })),
          chips, list);
      }

      viewer.replaceChildren(
        h('div', { class: 'log-head' },
          h('div', {},
            h('div', { class: 'row' }, h('h2', {}, meta?.Operation ?? 'Log'), meta ? pill(meta.Status === 'Success' ? 'Başarılı' : 'Hatalı', meta.Status === 'Success' ? 'ok' : 'danger') : ''),
            h('p', { class: 'muted small' }, meta ? `${meta.LogUser?.Name ?? ''} · ${formatDate(meta.StartTime)} · ${meta.DurationMilliseconds} ms · ${formatBytes(meta.LogLength)} · ${meta.Request}` : '')),
          h('div', { class: 'row nowrap' },
            button('', { iconName: 'copy', title: 'Logu kopyala', onClick: () => copyText(body, 'Log kopyalandı') }),
            button('', { iconName: 'download', title: 'İndir', onClick: () => downloadText(`${meta?.Id ?? 'apex'}.log`, body, 'text/plain') }))),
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
