import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, errorBox, loading, pill, toggle, downloadText, emptyState, stat, toast, copyText, envOf, envBadge } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { t, tk, locale, fmtNumber } from '../i18n/index.js';
import { toDelimited } from '../lib/records.js';
import {
  SNAPSHOT_TYPES, KEEP_PER_ORG, STALE_HOURS, TYPE_LIMIT, takeSnapshot, buildSnapshot, diffSnapshots, filterDiff, statusLabel, STATUS_TONE,
  showValue, diffCsvRows, diffCsvColumns, diffMarkdown, latestFor, isStale, ageText, formatBytes, typeCounts,
} from '../lib/snapshots.js';
import { listSnapshots, getSnapshot, saveSnapshot, deleteSnapshots } from '../lib/snapshotStore.js';

const n = (x) => fmtNumber(Number(x ?? 0));
const id15 = (id) => String(id ?? '').slice(0, 15);
const typeLabel = (p) => (SNAPSHOT_TYPES[p]?.label ? t(SNAPSHOT_TYPES[p].label) : p);
/** Snapshot times with seconds: two snapshots in the same minute must be told apart. */
const fmtSnap = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'medium' }) : '');
const ENV_LABEL = { prod: 'PROD', sandbox: 'SANDBOX', dev: 'DEV', unknown: '…' };
const ENV_TONE = { prod: 'danger', sandbox: 'warn', dev: 'info', unknown: '' };

export default {
  id: 'snapshots',
  title: tk('Org Fotoğrafı'),
  icon: 'camera',
  description: tk("Org'un metadata fotoğrafını alın; iki fotoğrafı, canlı org'u ya da iki sandbox'ı karşılaştırın."),
  mount(el, ctx) {
    const p = ctx.params;
    const state = {
      tab: p.get('tab') === 'compare' ? 'compare' : 'list',
      a: p.get('a') ?? '', b: p.get('b') ?? '',
      status: '', prefix: '', q: '',
      hideManaged: true, allOrgs: false,
      metas: [], storeError: null, orgs: [], busy: false,
      diff: null, left: null, right: null,
    };
    const live = new Map(); // apiHost → Promise<snapshot>
    let alive = true;
    let seq = 0;
    const current = ctx.session;

    const saveParams = () => ctx.setParams({ tab: state.tab === 'compare' ? 'compare' : '', a: state.tab === 'compare' ? state.a : '', b: state.tab === 'compare' ? state.b : '' });

    // --- Layout ---------------------------------------------------------------------------------
    const orgHost = h('div', { class: 'row sn-org' });
    const progressHost = h('div', { class: 'sn-progress', hidden: true });
    const noticeHost = h('div', { class: 'sn-notice' });
    const takeBtn = button(t('Fotoğraf al'), { kind: 'primary', iconName: 'camera', onClick: () => take() });
    const tabsHost = h('div', {});
    const storeInfo = h('span', { class: 'muted small' });
    const bodyHost = h('div', { class: 'sn-body' }, loading());

    el.append(h('div', { class: 'stack sn-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, orgHost,
          h('div', { class: 'row nowrap' },
            toggle(t('Yönetilen paketleri dahil et'), !state.hideManaged, (v) => { state.hideManaged = !v; }),
            takeBtn)),
        progressHost, noticeHost),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', { class: 'row' }, tabsHost), storeInfo),
        bodyHost)));

    // --- Data -------------------------------------------------------------------------------------
    async function refreshMetas() {
      try {
        state.metas = await listSnapshots();
        state.storeError = null;
      } catch (err) {
        state.metas = [];
        state.storeError = err;
      }
    }

    const orgOf = (s) => s?.org ?? null;
    const curOrg = () => orgOf(state.orgs.find((o) => o.apiHost === current.apiHost)) ?? current.org;
    const orgLabelOf = (meta) => meta.orgName || meta.apiHost?.split('.')[0] || meta.orgId;

    function renderOrg() {
      const org = curOrg();
      const last = org ? latestFor(state.metas, org.Id) : null;
      orgHost.replaceChildren(
        org ? envBadge(org) : '',
        h('strong', {}, org?.Name ?? current.apiHost),
        h('span', { class: 'muted small' }, last ? t('Son fotoğraf: {date} ({age})', { date: fmtSnap(last.takenAt), age: ageText(last.takenAt) }) : t('Bu org için kayıtlı fotoğraf yok')));
      const stale = org && !state.storeError && isStale(last);
      noticeHost.replaceChildren(
        state.storeError ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16),
          h('div', {}, h('strong', {}, t('Fotoğraflar tarayıcıda saklanamıyor. ')), state.storeError.message, ` ${t('Canlı karşılaştırma yine çalışır.')}`))) : '',
        stale && !state.busy ? h('div', { class: 'card-pad' }, h('div', { class: 'callout sn-stale' }, icon('history', 16),
          h('div', { class: 'grow' }, last
            ? t('Bu org\'un son fotoğrafı {age} alındı ({hours} saatten eski).', { age: ageText(last.takenAt), hours: STALE_HOURS })
            : t('Bu org\'un henüz fotoğrafı yok. İlk fotoğraf sonraki değişiklikleri görmek için temel olur.')),
          button(t('Şimdi al'), { kind: 'primary', iconName: 'camera', onClick: () => take() }))) : '');
      const mine = org ? state.metas.filter((m) => id15(m.orgId) === id15(org.Id)) : [];
      const total = state.metas.reduce((s, m) => s + (m.size ?? 0), 0);
      storeInfo.textContent = state.storeError ? '' : t('{n} fotoğraf · {size} (org başına en fazla {keep}; bu org: {mine})', { n: n(state.metas.length), size: formatBytes(total), keep: KEEP_PER_ORG, mine: mine.length });
    }

    function setProgress(done, total, label) {
      progressHost.hidden = false;
      const pct = total ? Math.round((done / total) * 100) : 0;
      progressHost.replaceChildren(
        h('div', { class: 'row-between small' }, h('span', {}, label ? t('{done} / {total} tür · {type}', { done, total, type: t(label) }) : t('{done} / {total} tür', { done, total })), h('span', { class: 'muted' }, t('%{p}', { p: pct }))),
        h('div', { class: 'progress' }, h('i', { style: `width:${pct}%` })));
    }

    /** Lists the org's metadata; progress shown in the top card. */
    async function capture(session) {
      const org = session.org ?? await session.client.orgInfo();
      setProgress(0, Object.keys(SNAPSHOT_TYPES).length, '');
      const result = await takeSnapshot(session.client, {
        hideManaged: state.hideManaged,
        onProgress: (d, total, label) => { if (alive) setProgress(d, total, label); },
      });
      return buildSnapshot({ org, apiHost: session.apiHost, env: envOf(org), hideManaged: state.hideManaged, result });
    }

    async function take() {
      if (state.busy) return;
      state.busy = true;
      takeBtn.disabled = true;
      renderOrg();
      try {
        const snap = await capture(current);
        if (!alive) return;
        live.set(current.apiHost, Promise.resolve(snap));
        try {
          const { removed } = await saveSnapshot(snap);
          toast(removed.length
            ? t('Fotoğraf kaydedildi: {n} bileşen · {removed} eski fotoğraf silindi', { n: n(snap.count), removed: removed.length })
            : t('Fotoğraf kaydedildi: {n} bileşen', { n: n(snap.count) }));
        } catch (err) {
          toast(t('Kaydedilemedi: {message}', { message: err.message }), 'error');
        }
        if (snap.errors.length) toast(t('{n} tür alınamadı (ayrıntı listede)', { n: snap.errors.length }), 'error');
        await refreshMetas();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        state.busy = false;
        takeBtn.disabled = false;
        progressHost.hidden = true;
        if (alive) { renderOrg(); renderTabs(); render(); }
      }
    }

    // --- Tabs -------------------------------------------------------------------------------------
    function renderTabs() {
      tabsHost.replaceChildren(segmented([
        { value: 'list', label: t('Fotoğraflar'), count: state.metas.length },
        { value: 'compare', label: t('Karşılaştır') },
      ], state.tab, (v) => { state.tab = v; saveParams(); render(); }));
    }

    function render() {
      if (state.tab === 'compare') renderCompare();
      else renderList();
    }

    // --- List ---------------------------------------------------------------------------------------
    function renderList() {
      const org = curOrg();
      const rows = state.allOrgs || !org ? state.metas : state.metas.filter((m) => id15(m.orgId) === id15(org.Id));
      const head = h('div', { class: 'card-head sn-sub' },
        h('div', { class: 'row' }, toggle(t('Tüm org\'ların fotoğrafları'), state.allOrgs, (v) => { state.allOrgs = v; renderList(); })),
        h('span', { class: 'muted small' }, t('Fotoğraflar yalnızca bu tarayıcıda saklanır.')));
      if (!rows.length) {
        bodyHost.replaceChildren(head, emptyState('camera', t('Fotoğraf yok'),
          t('Org\'un bileşen listesini (ad, son değişiklik, Apex CRC, flow sürümleri…) kaydetmek için "Fotoğraf al"a basın.'),
          button(t('Fotoğraf al'), { kind: 'primary', iconName: 'camera', onClick: () => take() })));
        return;
      }
      const previousOf = (m) => state.metas.filter((x) => id15(x.orgId) === id15(m.orgId) && Date.parse(x.takenAt) < Date.parse(m.takenAt))
        .sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt))[0] ?? null;
      const liveSession = (m) => state.orgs.find((o) => id15(o.org?.Id) === id15(m.orgId));
      bodyHost.replaceChildren(head, dataTable({
        rows,
        pageSize: 100,
        columns: [
          { key: 'takenAt', label: t('Tarih'), value: (m) => Date.parse(m.takenAt), render: (m) => h('div', { class: 'sn-when' }, h('span', {}, fmtSnap(m.takenAt)), h('span', { class: 'muted small' }, ageText(m.takenAt))) },
          { key: 'orgName', label: 'Org', value: (m) => orgLabelOf(m), render: (m) => h('span', { class: 'row nowrap' }, pill(ENV_LABEL[m.env] ?? '…', ENV_TONE[m.env] ?? ''), h('span', {}, orgLabelOf(m))) },
          { key: 'count', label: t('Bileşen'), num: true, render: (m) => n(m.count) },
          { key: 'errors', label: t('Alınamayan tür'), value: (m) => m.errors?.length ?? 0, render: (m) => (m.errors?.length
            ? h('span', { class: 'pill warn', title: m.errors.map((e) => `${t(e.type)}: ${e.message}`).join('\n') }, t('{n} tür', { n: m.errors.length }))
            : h('span', { class: 'muted small' }, '—')) },
          { key: 'managed', label: t('Paketler'), value: (m) => (m.options?.hideManaged === false ? 1 : 0), render: (m) => h('span', { class: 'small' }, m.options?.hideManaged === false ? t('Dahil') : t('Hariç')) },
          { key: 'size', label: t('Boyut'), num: true, render: (m) => formatBytes(m.size) },
          { key: 'actions', label: '', value: () => 0, render: (m) => {
            const prev = previousOf(m);
            const ls = liveSession(m);
            return h('div', { class: 'row nowrap sn-actions' },
              button(t('Öncekiyle'), { iconName: 'compare', disabled: !prev, title: prev ? t('{date} fotoğrafıyla karşılaştır', { date: fmtSnap(prev.takenAt) }) : t('Bu org\'un daha eski fotoğrafı yok'), onClick: () => openCompare(`snap:${prev.id}`, `snap:${m.id}`) }),
              button(t('Canlıyla'), { iconName: 'cloud', disabled: !ls, title: ls ? t('Org\'un şu anki hâliyle karşılaştır') : t('Bu org\'a açık oturum yok'), onClick: () => openCompare(`snap:${m.id}`, `live:${ls.apiHost}`) }),
              h('button', { class: 'icon-btn', type: 'button', title: t('JSON indir'), 'aria-label': t('JSON indir'), onclick: () => downloadJson(m) }, icon('download', 16)),
              h('button', { class: 'icon-btn', type: 'button', title: t('Sil (yalnızca bu tarayıcıdan)'), 'aria-label': t('Sil'), onclick: () => remove(m) }, icon('trash', 16)));
          } },
        ],
      }));
    }

    async function downloadJson(m) {
      try {
        const snap = await getSnapshot(m.id);
        downloadText(`org-fotografi-${(m.orgName || m.orgId).replace(/\W+/g, '-')}-${m.takenAt.slice(0, 16).replace(/[:T]/g, '-')}.json`, JSON.stringify(snap, null, 1), 'application/json');
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    async function remove(m) {
      if (!window.confirm(t('{date} tarihli fotoğraf bu tarayıcıdan silinsin mi? (Org\'a dokunulmaz.)', { date: fmtSnap(m.takenAt) }))) return;
      try {
        await deleteSnapshots([m.id]);
        await refreshMetas();
        renderOrg(); renderTabs(); render();
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    function openCompare(a, b) {
      Object.assign(state, { tab: 'compare', a, b, status: '', prefix: '', q: '', diff: null });
      saveParams();
      renderTabs();
      render();
      runCompare();
    }

    // --- Compare ------------------------------------------------------------------------------------
    const compareHead = h('div', { class: 'card-head sn-sub sn-pick' });
    const resultHost = h('div', {});

    function sourceSelect(value, onChange) {
      const groups = new Map();
      for (const o of state.orgs) {
        const key = id15(o.org?.Id) || o.apiHost;
        if (!groups.has(key)) groups.set(key, { label: o.org?.Name ?? o.apiHost, env: o.org ? envOf(o.org) : 'unknown', options: [] });
        groups.get(key).options.push({ value: `live:${o.apiHost}`, label: t('Canlı · şu an ({host})', { host: o.apiHost.split('.')[0] }) });
      }
      for (const m of state.metas) {
        const key = id15(m.orgId);
        if (!groups.has(key)) groups.set(key, { label: orgLabelOf(m), env: m.env, options: [] });
        groups.get(key).options.push({ value: `snap:${m.id}`, label: t('{date} · {n} bileşen', { date: fmtSnap(m.takenAt), n: n(m.count) }) });
      }
      return h('select', { class: 'select', onchange: (e) => onChange(e.target.value) },
        h('option', { value: '', selected: !value }, t('Seçin…')),
        [...groups.values()].map((g) => h('optgroup', { label: `[${ENV_LABEL[g.env] ?? '…'}] ${g.label}` },
          g.options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)))));
    }

    function defaults() {
      const org = curOrg();
      if (!state.b) state.b = `live:${current.apiHost}`;
      if (!state.a && org) {
        const last = latestFor(state.metas, org.Id);
        if (last) state.a = `snap:${last.id}`;
      }
    }

    function renderCompare() {
      defaults();
      const run = button(t('Karşılaştır'), { kind: 'primary', iconName: 'compare', onClick: () => runCompare() });
      compareHead.replaceChildren(
        h('div', { class: 'row sn-sides' },
          h('label', { class: 'sn-side' }, h('span', { class: 'muted small' }, t('Önce / sol (A)')), sourceSelect(state.a, (v) => { state.a = v; saveParams(); })),
          h('button', { class: 'icon-btn sn-swap', type: 'button', title: t('Tarafları değiştir'), 'aria-label': t('Tarafları değiştir'), onclick: () => { [state.a, state.b] = [state.b, state.a]; saveParams(); renderCompare(); if (state.diff) runCompare(); } }, icon('swap', 16)),
          h('label', { class: 'sn-side' }, h('span', { class: 'muted small' }, t('Sonra / sağ (B)')), sourceSelect(state.b, (v) => { state.b = v; saveParams(); }))),
        run);
      if (!state.diff && !resultHost.childNodes.length) {
        resultHost.replaceChildren(emptyState('compare', t('İki taraf seçin'),
          t('Aynı org\'un iki fotoğrafı ya da fotoğraf ↔ canlı org: eklenen, silinen ve değişen bileşenler. Farklı org\'lar (ör. iki sandbox): ada göre eşleştirilip içerik farkları (sandbox sapması).')));
      }
      bodyHost.replaceChildren(compareHead, resultHost);
    }

    async function resolveSide(ref) {
      const [kind, ...rest] = String(ref).split(':');
      const value = rest.join(':');
      if (kind === 'snap') {
        const snap = await getSnapshot(value);
        if (!snap) throw new Error(t('Fotoğraf bulunamadı (silinmiş olabilir).'));
        return { snap, label: `${snap.orgName || 'Org'} (${String(snap.apiHost).split('.')[0]}) · ${fmtSnap(snap.takenAt)}`, short: `${snap.orgName || 'Org'} (${fmtSnap(snap.takenAt)})`, live: false };
      }
      if (kind === 'live') {
        const session = state.orgs.find((o) => o.apiHost === value) ?? (value === current.apiHost ? current : null);
        if (!session) throw new Error(t('Bu org\'a açık oturum yok: {host}', { host: value }));
        if (!live.has(value)) {
          const pr = capture(session);
          live.set(value, pr);
          pr.catch(() => live.delete(value)).finally(() => { progressHost.hidden = true; });
        }
        const snap = await live.get(value);
        return {
          snap,
          label: t('{org} ({host}) · canlı, {date}', { org: snap.orgName || 'Org', host: value.split('.')[0], date: fmtSnap(snap.takenAt) }),
          short: t('{org} (canlı)', { org: snap.orgName || value }),
          live: true,
        };
      }
      throw new Error(t('Karşılaştırılacak iki taraf seçin.'));
    }

    async function runCompare() {
      const mine = ++seq;
      if (!state.a || !state.b) { toast(t('İki taraf seçin'), 'error'); return; }
      if (state.a === state.b) { toast(t('İki taraf aynı'), 'error'); return; }
      resultHost.replaceChildren(loading(state.a.startsWith('live:') || state.b.startsWith('live:') ? t('Canlı org taranıyor…') : t('Karşılaştırılıyor…')));
      try {
        // Sequential: two live scans at once would double the parallel queries.
        const left = await resolveSide(state.a);
        const right = await resolveSide(state.b);
        if (mine !== seq || !alive) return;
        Object.assign(state, { left, right, diff: diffSnapshots(left.snap, right.snap) });
        renderResult();
      } catch (err) {
        if (mine === seq && alive) resultHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, runCompare)));
      }
    }

    function renderResult() {
      const { diff, left, right } = state;
      const opts = { crossOrg: diff.crossOrg, left: left.short, right: right.short };
      const s = diff.summary;
      const tile = (status, value) => stat(n(value), statusLabel(status, { ...opts, left: 'A', right: 'B' }), {
        tone: STATUS_TONE[status], active: state.status === status,
        onClick: () => { state.status = state.status === status ? '' : status; renderResult(); },
      });
      const tiles = h('div', { class: 'stats sn-stats' },
        tile('added', s.added), tile('removed', s.removed), tile('changed', s.changed), tile('same', s.same),
        diff.crossOrg ? tile('exists', s.exists) : '');

      const notes = [];
      if (diff.crossOrg) {
        notes.push(['info', t('Farklı org\'lar: bileşenler tür + ada göre eşleştirildi. Id, tarih ve kullanıcı her org\'da farklı olduğundan yalnızca içerik alanları (Apex CRC/uzunluk, flow\'un aktif sürümü, validation rule mesajı, label değeri, endpoint…) karşılaştırılır; içerik alanı olmayan türler "İkisinde de var" sayılır.')]);
      }
      if (diff.skipped.length) notes.push(['warn', t('Bir tarafta alınamayan türler karşılaştırılmadı: {types}.', { types: diff.skipped.map(typeLabel).join(', ') })]);
      if (diff.truncated.length) notes.push(['warn', t('{limit} kayıt sınırına takılan türlerde eklenen/silinen listesi eksik olabilir: {types}.', { limit: n(TYPE_LIMIT), types: diff.truncated.map(typeLabel).join(', ') })]);
      if (diff.unnamed) notes.push(['warn', t('Adı API\'de olmayan {n} bileşen (ör. özel nesne sekmeleri) org\'lar arasında eşleştirilemediği için atlandı.', { n: n(diff.unnamed) })]);
      if (diff.optionsDiffer) notes.push(['warn', t('Fotoğraflardan biri yönetilen paket bileşenlerini içeriyor, diğeri içermiyor; paket bileşenleri eklendi/silindi görünebilir.')]);
      const liveSide = [left, right].find((x) => x.live);
      const saveLive = liveSide && !state.storeError
        ? button(t('Canlı fotoğrafı kaydet'), { iconName: 'camera', title: t('Bu karşılaştırma için alınan canlı fotoğrafı listeye ekle'), onClick: async (e) => {
          e.currentTarget.disabled = true;
          try {
            await saveSnapshot(liveSide.snap);
            await refreshMetas();
            toast(t('Fotoğraf kaydedildi'));
            renderOrg(); renderTabs();
          } catch (err) { toast(err.message, 'error'); }
        } })
        : '';

      const types = typeCounts(diff.rows.filter((r) => r.status !== 'same' && r.status !== 'exists'));
      const typeSel = h('select', { class: 'select sn-type', onchange: (e) => { state.prefix = e.target.value; drawTable(); } },
        h('option', { value: '' }, t('Tüm türler')),
        types.map((tc) => h('option', { value: tc.prefix, selected: tc.prefix === state.prefix }, `${tc.label} (${tc.count})`)));
      const statusSeg = segmented([
        { value: '', label: t('Farklar') },
        { value: 'all', label: t('Tümü') },
      ], state.status === 'all' ? 'all' : '', (v) => { state.status = v; renderResult(); });
      const tableHost = h('div', {});
      const visible = () => filterDiff(diff.rows, { status: state.status, prefix: state.prefix, q: state.q });

      const exportCsv = () => downloadText(`org-farki-${new Date().toISOString().slice(0, 10)}.csv`, toDelimited(diffCsvColumns(), diffCsvRows(visible(), opts)));
      const md = () => diffMarkdown({ ...diff, rows: visible() }, { left: left.label, right: right.label });

      function drawTable() {
        const rows = visible();
        if (!rows.length) {
          tableHost.replaceChildren(emptyState('check', diff.rows.some((r) => r.status !== 'same' && r.status !== 'exists') ? t('Filtreye uyan satır yok') : t('Fark yok'),
            diff.crossOrg ? t('Karşılaştırılan içerik alanlarında iki org aynı.') : t('İki taraf arasında eklenen, silinen ya da değişen bileşen yok.')));
          return;
        }
        tableHost.replaceChildren(dataTable({
          rows,
          pageSize: 200,
          rowClass: (r) => `sn-row-${r.status}`,
          columns: [
            { key: 'status', label: t('Durum'), render: (r) => pill(statusLabel(r.status, { crossOrg: diff.crossOrg, left: 'A', right: 'B' }), STATUS_TONE[r.status]) },
            { key: 'type', label: t('Tür') },
            { key: 'name', label: t('Ad'), class: 'mono sn-name' },
            { key: 'changes', label: t('Değişenler'), value: (r) => r.changes.length, render: (r) => (r.changes.length
              ? h('ul', { class: 'sn-changes' }, r.changes.map((c) => h('li', {},
                h('span', { class: 'muted' }, `${c.label}: `),
                h('span', { class: 'sn-before' }, showChange(c, c.before)), ' → ',
                h('span', { class: 'sn-after' }, showChange(c, c.after)))))
              : '') },
            { key: 'modified', label: t('Son değişiklik'), value: (r) => Date.parse((r.after ?? r.before)?.modified) || 0, render: (r) => {
              const it = r.after ?? r.before;
              return it?.modified ? h('div', { class: 'sn-when' }, h('span', {}, formatDate(it.modified)), it.by ? h('span', { class: 'muted small' }, it.by) : '') : '';
            } },
          ],
        }));
      }

      resultHost.replaceChildren(
        h('div', { class: 'sn-result' },
          h('div', { class: 'sn-sides-label small' },
            h('span', {}, h('strong', {}, 'A: '), left.label), h('span', { class: 'muted' }, '→'), h('span', {}, h('strong', {}, 'B: '), right.label)),
          tiles,
          notes.length ? h('div', { class: 'stack sn-notes' }, notes.map(([tone, text]) => h('div', { class: `callout ${tone === 'warn' ? 'warn' : 'sn-info'}` }, icon(tone === 'warn' ? 'alert' : 'compare', 16), h('div', {}, text)))) : ''),
        h('div', { class: 'card-head sn-sub sn-filters' },
          h('div', { class: 'row' }, statusSeg, typeSel, searchInput(t('Ad, tür, kullanıcı…'), (v) => { state.q = v; drawTable(); }, { value: state.q })),
          h('div', { class: 'row nowrap' }, saveLive,
            button('CSV', { iconName: 'download', title: t('Görünen satırları CSV indir'), onClick: exportCsv }),
            button('Markdown', { iconName: 'copy', title: t('Farkları Markdown olarak panoya kopyala'), onClick: () => copyText(md(), t('Markdown panoya kopyalandı')) }),
            button('.md', { iconName: 'download', title: t('Markdown raporunu indir'), onClick: () => downloadText(`org-farki-${new Date().toISOString().slice(0, 10)}.md`, md(), 'text/markdown') }))),
        tableHost);
      drawTable();
    }

    function showChange(c, v) {
      if (c.field === 'modified') return v ? formatDate(v) : '—';
      return showValue(v);
    }

    // --- Boot ---------------------------------------------------------------------------------------
    (async () => {
      await refreshMetas();
      state.orgs = await ctx.loadOrgs().catch(() => []);
      if (!alive) return;
      renderOrg();
      renderTabs();
      render();
      if (state.tab === 'compare' && state.a && state.b) runCompare();
    })().catch((err) => bodyHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err))));

    return () => { alive = false; seq++; };
  },
};
