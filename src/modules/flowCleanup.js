import { h, formatDate, statusLabel } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, iconButton, searchInput, toggle, errorBox, emptyState, loading, pill, stat, drawer, toast, downloadText, envOf, envBadge } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import {
  DEFAULT_KEEP, loadFlows, filterFlows, isDeletable, versionsToDelete, guardSelection, deletionPlan, activationPlan,
  backupVersions, deleteVersions, setActiveVersions, summarize, resultsCsv,
} from '../lib/flowCleanup.js';

// Flow maintenance is İstisna 5 to the read-only rule: it deletes inactive flow versions and
// changes which version is active. Every run is confirmed; production asks for the org name.

const PROCESS_TYPES = {
  Flow: 'Ekran Flow', AutoLaunchedFlow: 'Otomatik / Kayıt Tetiklemeli', Workflow: 'Process Builder', InvocableProcess: 'Process Builder',
  CustomEvent: 'Process Builder (Olay)', Orchestrator: 'Orkestrasyon', RoutingFlow: 'Yönlendirme', FieldServiceMobile: 'Field Service',
  TransactionSecurityFlow: 'İşlem Güvenliği',
};
const STATUS_TONE = { Active: 'ok', InvalidDraft: 'danger' };
const fmt = (n) => n.toLocaleString('tr-TR');
const intParam = (v, def) => (v != null && /^\d+$/.test(v) ? Number(v) : def);

export default {
  id: 'flowCleanup',
  title: 'Flow Bakımı',
  icon: 'broom',
  description: "Eski flow versiyonlarını toplu silin, flow'ları toplu aktif/pasif edin.",
  async mount(el, ctx) {
    const org = ctx.session?.org ?? await ctx.client.orgInfo().catch(() => null);
    const env = envOf(org);
    const strict = env === 'prod' || env === 'unknown';
    const orgName = org?.Name ?? ctx.session?.apiHost ?? ctx.client.apiHost;
    const state = {
      q: ctx.params.get('q') ?? '',
      min: intParam(ctx.params.get('min'), 0),
      only: ctx.params.get('only') === '1',
      keep: intParam(ctx.params.get('keep'), DEFAULT_KEEP),
      flows: [],
      selected: new Set(),
      running: false,
      outcome: null,
    };
    const saveParams = () => ctx.setParams?.({ q: state.q, min: state.min || '', only: state.only ? '1' : '', keep: state.keep === DEFAULT_KEEP ? '' : state.keep });

    const statsHost = h('div', { class: 'stats' });
    const actionsHost = h('div', { class: 'row fc-actions' });
    const tableHost = h('div', { class: 'fc-table' }, loading('Flow\'lar ve versiyonları getiriliyor…'));
    const runHost = h('div', {});
    const numInput = (value, label, onChange) => {
      const input = h('input', { class: 'input fc-num', type: 'number', min: 0, max: 999, value: String(value), 'aria-label': label });
      input.addEventListener('input', () => { if (/^\d+$/.test(input.value)) onChange(Number(input.value)); });
      return h('label', { class: 'row nowrap fc-field' }, h('span', { class: 'muted small' }, label), input);
    };

    el.append(h('div', { class: 'stack fc-root' },
      strict ? h('div', { class: 'callout danger' }, h('strong', {}, env === 'prod' ? 'Production org. ' : 'Org türü bilinmiyor. '),
        'Silme ve aktif/pasif etme çalışan otomasyonları etkiler; her işlem için org adı istenir.') : '',
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' },
            searchInput('Flow adı veya API adı…', (v) => { state.q = v; saveParams(); render(); }, { value: state.q }),
            numInput(state.min, 'En az versiyon', (v) => { state.min = v; saveParams(); render(); }),
            toggle('Yalnızca silinebilir versiyonu olanlar', state.only, (v) => { state.only = v; saveParams(); render(); }))),
        h('div', { class: 'card-pad stack fc-root' },
          statsHost,
          h('div', { class: 'row fc-toolbar' },
            numInput(state.keep, 'Korunacak pasif versiyon (aktif hariç)', (v) => { state.keep = v; saveParams(); render(); }),
            h('span', { class: 'spacer' }),
            actionsHost)),
        tableHost),
      runHost));

    // --- Data ------------------------------------------------------------------------------
    async function load() {
      tableHost.replaceChildren(loading('Flow\'lar ve versiyonları getiriliyor…'));
      try {
        state.flows = (await loadFlows(ctx.client)).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, 'tr'));
        const ids = new Set(state.flows.map((f) => f.id));
        state.selected.forEach((id) => { if (!ids.has(id)) state.selected.delete(id); });
        render();
      } catch (err) {
        tableHost.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, load)));
      }
    }

    const visible = () => filterFlows(state.flows, { q: state.q, minVersions: state.min, onlyDeletable: state.only });
    const selectedFlows = () => state.flows.filter((f) => state.selected.has(f.id));

    function renderStats(rows) {
      const versions = rows.reduce((s, f) => s + f.total, 0);
      const deletable = rows.reduce((s, f) => s + f.deletable, 0);
      const byRule = rows.reduce((s, f) => s + versionsToDelete(f, state.keep).length, 0);
      statsHost.replaceChildren(
        stat(fmt(rows.length), rows.length === state.flows.length ? 'flow' : `flow (${fmt(state.flows.length)} içinden)`),
        stat(fmt(versions), 'toplam versiyon'),
        stat(fmt(deletable), 'silinebilir (pasif) versiyon', { tone: deletable ? 'warn' : '' }),
        stat(fmt(byRule), `kuralla silinecek (aktif + ${state.keep} pasif korunur)`, { tone: byRule ? 'danger' : '' }));
    }

    function renderActions() {
      const flows = selectedFlows();
      const n = flows.length;
      const toDelete = deletionPlan(flows, state.keep).length;
      const busy = state.running;
      actionsHost.replaceChildren(
        h('span', { class: 'muted small' }, n ? `${fmt(n)} flow seçili` : 'Toplu işlem için flow seçin'),
        n ? button('Seçimi temizle', { kind: 'ghost', onClick: () => { state.selected.clear(); syncChecks(); } }) : '',
        button(`Eski versiyonları sil${n ? ` (${fmt(toDelete)})` : ''}…`, {
          kind: 'danger', iconName: 'trash', disabled: busy || !toDelete, onClick: () => confirmDelete(deletionPlan(selectedFlows(), state.keep), `Kural: aktif versiyon + en yeni ${state.keep} pasif versiyon korunur`),
        }),
        button('En son versiyonu aktif et…', { iconName: 'power', disabled: busy || !n, onClick: () => confirmActivation('activate') }),
        button('Pasif et…', { iconName: 'close', disabled: busy || !n, onClick: () => confirmActivation('deactivate') }));
    }

    let headCheck = null;
    function syncChecks() {
      tableHost.querySelectorAll('input[data-flow]').forEach((c) => (c.checked = state.selected.has(c.dataset.flow)));
      const rows = visible();
      const count = rows.filter((f) => state.selected.has(f.id)).length;
      if (headCheck) {
        headCheck.checked = rows.length > 0 && count === rows.length;
        headCheck.indeterminate = count > 0 && count < rows.length;
      }
      renderActions();
    }

    function render() {
      const rows = visible();
      renderStats(rows);
      if (!state.flows.length) {
        tableHost.replaceChildren(emptyState('flow', 'Flow yok', 'Bu org\'da yönetilen paket dışında flow bulunamadı.'));
        return renderActions();
      }
      if (!rows.length) {
        tableHost.replaceChildren(emptyState('filter', 'Eşleşen flow yok', 'Filtreleri gevşetmeyi deneyin.'));
        return syncChecks();
      }
      headCheck = h('input', {
        type: 'checkbox', 'aria-label': 'Görünen tüm flow\'ları seç',
        onclick: (e) => {
          e.stopPropagation();
          const on = e.target.checked;
          visible().forEach((f) => (on ? state.selected.add(f.id) : state.selected.delete(f.id)));
          syncChecks();
        },
      });
      tableHost.replaceChildren(dataTable({
        rows,
        pageSize: 200,
        rowClass: (f) => (state.selected.has(f.id) ? 'fc-selected' : ''),
        columns: [
          { key: 'sel', label: headCheck, class: 'fc-check', value: (f) => (state.selected.has(f.id) ? 0 : 1),
            render: (f) => h('input', {
              type: 'checkbox', checked: state.selected.has(f.id), 'data-flow': f.id, 'aria-label': `${f.label} seç`,
              onchange: (e) => {
                if (e.target.checked) state.selected.add(f.id); else state.selected.delete(f.id);
                e.target.closest('tr')?.classList.toggle('fc-selected', e.target.checked);
                syncChecks();
              },
            }) },
          { key: 'label', label: 'Flow', value: (f) => f.label,
            render: (f) => h('div', { class: 'cell-2' }, h('strong', {}, f.label), h('small', { class: 'mono muted' }, f.developerName)) },
          { key: 'type', label: 'Tip', value: (f) => f.processType, render: (f) => pill(PROCESS_TYPES[f.processType] ?? (f.processType || '—')) },
          { key: 'active', label: 'Aktif', value: (f) => f.activeNumber ?? -1, render: (f) => (f.activeNumber != null ? pill(`v${f.activeNumber}`, 'ok') : pill('Pasif')) },
          { key: 'latest', label: 'En son', num: true, value: (f) => f.latestNumber ?? -1,
            render: (f) => h('div', { class: 'cell-2 fc-latest' }, h('span', {}, `v${f.latestNumber ?? '?'}`), f.latestStatus && f.latestStatus !== 'Active' ? h('small', { class: 'muted' }, statusLabel(f.latestStatus)) : '') },
          { key: 'total', label: 'Versiyon', num: true, value: (f) => f.total, render: (f) => h('strong', {}, fmt(f.total)) },
          { key: 'deletable', label: 'Silinebilir', num: true, value: (f) => f.deletable, render: (f) => (f.deletable ? fmt(f.deletable) : h('span', { class: 'muted' }, '0')) },
          { key: 'rule', label: 'Kuralla silinecek', num: true, value: (f) => versionsToDelete(f, state.keep).length,
            render: (f) => { const n = versionsToDelete(f, state.keep).length; return n ? h('span', { class: 'fc-del' }, fmt(n)) : h('span', { class: 'muted' }, '0'); } },
          { key: 'modified', label: 'Son değişiklik', value: (f) => f.lastModified, render: (f) => h('span', { class: 'small' }, formatDate(f.lastModified)) },
          { key: 'open', label: '', render: (f) => iconButton('history', 'Versiyonları göster / tek tek sil', () => openFlow(f)) },
        ],
      }));
      syncChecks();
    }

    // --- Single flow drawer ------------------------------------------------------------------
    function openFlow(flow) {
      const chosen = new Set(versionsToDelete(flow, state.keep).map((v) => v.id));
      const delBtn = button('Seçilenleri sil…', { kind: 'danger', iconName: 'trash', disabled: state.running, onClick: () => {
        const versions = guardSelection(flow, flow.versions.filter((v) => chosen.has(v.id)));
        confirmDelete(versions.map((version) => ({ flow, version })), `${flow.label}: elle seçilen versiyonlar`);
      } });
      const list = h('div', { class: 'fc-versions' });
      const update = () => {
        const n = guardSelection(flow, flow.versions.filter((v) => chosen.has(v.id))).length;
        delBtn.lastChild.textContent = `Seçilenleri sil (${n})…`;
        delBtn.disabled = state.running || !n;
        list.querySelectorAll('input[data-v]').forEach((c) => (c.checked = chosen.has(c.dataset.v)));
      };
      const preset = (ids) => { chosen.clear(); ids.forEach((id) => chosen.add(id)); update(); };
      list.replaceChildren(...flow.versions.map((v) => {
        const can = isDeletable(flow, v);
        return h('label', { class: `fc-version${can ? '' : ' locked'}` },
          h('input', { type: 'checkbox', 'data-v': v.id, disabled: !can, checked: chosen.has(v.id),
            onchange: (e) => { if (e.target.checked) chosen.add(v.id); else chosen.delete(v.id); update(); } }),
          h('strong', { class: 'fc-vnum' }, `v${v.number}`),
          pill(v.id === flow.activeVersionId ? 'Aktif' : statusLabel(v.status), STATUS_TONE[v.status] ?? ''),
          h('span', { class: 'fc-vmeta muted small' }, [formatDate(v.lastModified), v.lastModifiedBy].filter(Boolean).join(' · ')),
          h('a', { class: 'fc-vlink', href: ctx.client.orgUrl(`/builder_platform_interaction/flowBuilder.app?flowId=${v.id}`), target: '_blank', rel: 'noopener', title: 'Flow Builder\'da aç' }, icon('external', 14)));
      }));
      drawer(flow.label, `${flow.developerName} · ${fmt(flow.total)} versiyon`, h('div', { class: 'stack' },
        h('div', { class: 'row' },
          button(`Kural: aktif + ${state.keep} pasif koru`, { kind: 'ghost', onClick: () => preset(versionsToDelete(flow, state.keep).map((v) => v.id)) }),
          button('Tüm pasifleri seç', { kind: 'ghost', onClick: () => preset(guardSelection(flow, flow.versions).map((v) => v.id)) }),
          button('Hiçbiri', { kind: 'ghost', onClick: () => preset([]) })),
        h('p', { class: 'muted small' }, 'Aktif versiyon silinemez; flow\'un tüm versiyonları silinirse flow da silineceğinden en yeni versiyon her zaman korunur.'),
        list,
        h('div', { class: 'row' }, h('span', { class: 'spacer' }), delBtn)));
      update();
    }

    // --- Confirmation ----------------------------------------------------------------------
    function guardedConfirm(title, subtitle, body, goLabel, onGo, { danger = true } = {}) {
      const typed = h('input', { class: 'input', type: 'text', placeholder: orgName, autocomplete: 'off', 'aria-label': 'Org adı' });
      const go = button(goLabel, { kind: danger || strict ? 'danger' : 'primary', iconName: danger ? 'trash' : 'power', disabled: strict, onClick: () => { panel.close(); onGo(); } });
      typed.addEventListener('input', () => (go.disabled = typed.value.trim() !== orgName));
      const panel = drawer(title, subtitle, h('div', { class: 'stack' },
        body,
        strict ? h('div', { class: 'callout danger stack' },
          h('div', {}, h('strong', {}, env === 'prod' ? 'Production org. ' : 'Org türü bilinmiyor. '), 'Devam etmek için org adını aynen yazın: ', h('strong', {}, orgName)),
          typed) : '',
        h('div', { class: 'row' }, go, button('Vazgeç', { onClick: () => panel.close() }))));
      if (strict) typed.focus();
    }

    const kv = (...pairs) => h('div', { class: 'card card-pad' }, h('dl', { class: 'kv' }, pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));

    function confirmDelete(items, ruleText) {
      if (!items.length) return toast('Silinecek versiyon yok.', 'error');
      let backup = true;
      const flows = new Set(items.map((i) => i.flow.id)).size;
      guardedConfirm('Versiyon silmeyi onayla', `${fmt(items.length)} versiyon · ${fmt(flows)} flow`, h('div', { class: 'stack' },
        kv(['Org', [h('strong', {}, orgName), ' ', envBadge(org)]], ['İşlem', 'Pasif flow versiyonlarını kalıcı olarak sil'], ['Seçim', ruleText],
          ['Silinecek', h('strong', {}, `${fmt(items.length)} versiyon (${fmt(flows)} flow)`)]),
        h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, 'Silinen flow versiyonları geri alınamaz (Geri Dönüşüm Kutusu\'na gitmez). Aktif versiyonlara dokunulmaz; duraklatılmış görüşmesi olan versiyonlar Salesforce tarafından reddedilir ve atlanır.')),
        toggle('Silmeden önce versiyonların metadata\'sını JSON olarak indir (yedek)', backup, (v) => { backup = v; }),
        dataTable({
          rows: items,
          pageSize: 100,
          columns: [
            { key: 'flow', label: 'Flow', value: (i) => i.flow.label, render: (i) => h('div', { class: 'cell-2' }, h('strong', {}, i.flow.label), h('small', { class: 'mono muted' }, i.flow.developerName)) },
            { key: 'v', label: 'Versiyon', num: true, value: (i) => i.version.number, render: (i) => `v${i.version.number}` },
            { key: 'status', label: 'Durum', value: (i) => i.version.status, render: (i) => pill(statusLabel(i.version.status), STATUS_TONE[i.version.status] ?? '') },
            { key: 'mod', label: 'Son değişiklik', value: (i) => i.version.lastModified, render: (i) => h('span', { class: 'small' }, [formatDate(i.version.lastModified), i.version.lastModifiedBy].filter(Boolean).join(' · ')) },
          ],
        })),
      `${fmt(items.length)} versiyonu sil`, () => runDelete(items, backup));
    }

    function confirmActivation(mode) {
      const { items, skipped } = activationPlan(selectedFlows(), mode);
      if (!items.length) return toast(mode === 'activate' ? 'Seçili flow\'ların en son versiyonu zaten aktif.' : 'Seçili flow\'lar zaten pasif.', 'error');
      const invalid = items.filter((i) => i.flow.latestStatus === 'InvalidDraft' && mode === 'activate').length;
      guardedConfirm(mode === 'activate' ? 'Aktif etmeyi onayla' : 'Pasif etmeyi onayla', `${fmt(items.length)} flow`, h('div', { class: 'stack' },
        kv(['Org', [h('strong', {}, orgName), ' ', envBadge(org)]],
          ['İşlem', mode === 'activate' ? 'Her flow\'un en son versiyonu aktif olur' : 'Flow\'lar pasif edilir (aktif versiyon kalmaz)'],
          ['Flow', h('strong', {}, fmt(items.length))], ['Atlanacak', skipped.length ? `${fmt(skipped.length)} (değişiklik gerekmiyor)` : '—']),
        h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, mode === 'activate'
          ? 'Kayıt tetiklemeli ve zamanlanmış flow\'lar hemen çalışmaya başlar. Önceki aktif versiyon pasif olur.'
          : 'Pasif edilen flow\'lar artık tetiklenmez; bunlara bağlı süreçler durur.')),
        invalid ? h('div', { class: 'callout danger' }, `${fmt(invalid)} flow'un en son versiyonu geçersiz taslak; bunlar büyük olasılıkla hata verecek.`) : '',
        dataTable({
          rows: items,
          pageSize: 100,
          columns: [
            { key: 'flow', label: 'Flow', value: (i) => i.flow.label, render: (i) => h('div', { class: 'cell-2' }, h('strong', {}, i.flow.label), h('small', { class: 'mono muted' }, i.flow.developerName)) },
            { key: 'from', label: 'Şu an aktif', value: (i) => i.from ?? -1, render: (i) => (i.from != null ? pill(`v${i.from}`, 'ok') : pill('Pasif')) },
            { key: 'to', label: 'Sonra', value: (i) => i.to, render: (i) => (i.to ? pill(`v${i.to}`, 'ok') : pill('Pasif')) },
          ],
        })),
      mode === 'activate' ? `${fmt(items.length)} flow'u aktif et` : `${fmt(items.length)} flow'u pasif et`, () => runActivation(items, mode), { danger: false });
    }

    // --- Run --------------------------------------------------------------------------------
    function progressCard(title) {
      const bar = h('i', { style: 'width:0%' });
      const label = h('span', {}, 'Başlatılıyor…');
      const signal = { stopped: false };
      const stopBtn = button('Durdur', { iconName: 'close', onClick: () => { signal.stopped = true; stopBtn.disabled = true; label.textContent = 'Durduruluyor…'; } });
      runHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, title), stopBtn),
        h('div', { class: 'card-pad stack' }, h('div', { class: 'progress' }, bar), label)));
      runHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return { signal, show: (done, total, text) => { bar.style.width = `${Math.round((done / Math.max(total, 1)) * 100)}%`; label.textContent = text; } };
    }

    const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

    async function runDelete(items, backup) {
      state.running = true;
      renderActions();
      const { signal, show } = progressCard('Versiyonlar siliniyor…');
      let results = [];
      let error = null;
      let backupInfo = null;
      try {
        const blocked = new Map();
        if (backup) {
          const { versions, failed } = await backupVersions(ctx.client, items, { onProgress: (d, t) => show(d, t, `Yedek alınıyor: ${fmt(d)}/${fmt(t)} versiyon`) });
          failed.forEach((msg, id) => blocked.set(id, `Yedek alınamadı, silinmedi: ${msg}`));
          if (versions.length) {
            const file = `flow-yedek-${org?.Id?.slice(0, 15) ?? 'org'}-${stamp()}.json`;
            const json = JSON.stringify({ org: { id: org?.Id ?? null, name: orgName }, exportedAt: new Date().toISOString(), versions }, null, 2);
            downloadText(file, json, 'application/json');
            backupInfo = { file, json, count: versions.length };
          }
        }
        results = await deleteVersions(ctx.client, items, { blocked, signal, onProgress: (d, t) => show(d, t, `${fmt(d)}/${fmt(t)} versiyon işlendi`) });
      } catch (err) {
        error = err;
      }
      finish({ kind: 'delete', results, error, backupInfo });
    }

    async function runActivation(items, mode) {
      state.running = true;
      renderActions();
      const { signal, show } = progressCard(mode === 'activate' ? 'Aktif ediliyor…' : 'Pasif ediliyor…');
      let results = [];
      let error = null;
      try {
        results = await setActiveVersions(ctx.client, items, { signal, onProgress: (d, t) => show(d, t, `${fmt(d)}/${fmt(t)} flow işlendi`) });
      } catch (err) {
        error = err;
      }
      finish({ kind: mode, results, error });
    }

    function finish(outcome) {
      state.running = false;
      state.outcome = outcome;
      renderOutcome();
      const s = summarize(outcome.results);
      toast(outcome.error ? outcome.error.message : `${fmt(s.ok)} başarılı, ${fmt(s.error)} hatalı${s.skipped ? `, ${fmt(s.skipped)} atlandı` : ''}`, outcome.error || s.error ? 'error' : 'ok');
      load();
    }

    function renderOutcome() {
      const { kind, results, error, backupInfo } = state.outcome;
      const s = summarize(results);
      const del = kind === 'delete';
      const base = `flow-${del ? 'versiyon-silme' : kind === 'activate' ? 'aktif-etme' : 'pasif-etme'}-${stamp()}`;
      const tone = { ok: 'ok', error: 'danger', skipped: '' };
      const label = { ok: 'Başarılı', error: 'Hata', skipped: 'Atlandı' };
      runHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, del ? 'Silme sonucu' : kind === 'activate' ? 'Aktif etme sonucu' : 'Pasif etme sonucu'),
          h('div', { class: 'row' },
            backupInfo ? button(`Yedeği tekrar indir (${fmt(backupInfo.count)})`, { iconName: 'download', onClick: () => downloadText(backupInfo.file, backupInfo.json, 'application/json') }) : '',
            results.length ? button('Sonuçları indir (CSV)', { iconName: 'download', onClick: () => downloadText(`${base}.csv`, resultsCsv(results)) }) : '',
            button('Kapat', { iconName: 'close', onClick: () => { state.outcome = null; runHost.replaceChildren(); } }))),
        h('div', { class: 'card-pad stack' },
          error ? h('div', { class: 'callout danger' }, h('strong', {}, 'İşlem yarıda kaldı. '), error.message) : '',
          h('div', { class: 'stats' },
            stat(fmt(s.ok), del ? 'versiyon silindi' : 'flow güncellendi', { tone: 'ok' }),
            stat(fmt(s.error), 'hatalı', { tone: s.error ? 'danger' : '' }),
            stat(fmt(s.skipped), 'atlandı'))),
        results.length ? dataTable({
          rows: results,
          pageSize: 200,
          rowClass: (r) => (r.status === 'error' ? 'fc-row-err' : ''),
          columns: [
            { key: 'flow', label: 'Flow', value: (r) => r.label, render: (r) => h('div', { class: 'cell-2' }, h('strong', {}, r.label), h('small', { class: 'mono muted' }, r.flow)) },
            ...(del
              ? [{ key: 'v', label: 'Versiyon', num: true, value: (r) => r.versionNumber, render: (r) => `v${r.versionNumber}` },
                { key: 'vs', label: 'Önceki durum', value: (r) => r.versionStatus, render: (r) => statusLabel(r.versionStatus) }]
              : [{ key: 'from', label: 'Önce', value: (r) => r.from ?? -1, render: (r) => (r.from != null ? `v${r.from}` : 'Pasif') },
                { key: 'to', label: 'Sonra', value: (r) => r.to, render: (r) => (r.to ? `v${r.to}` : 'Pasif') }]),
            { key: 'status', label: 'Sonuç', value: (r) => r.status, render: (r) => pill(label[r.status], tone[r.status]) },
            { key: 'message', label: 'Mesaj', render: (r) => (r.message ? h('span', { class: r.status === 'error' ? 'fc-err' : 'muted' }, r.message) : '') },
          ],
        }) : ''));
    }

    // --- Boot --------------------------------------------------------------------------------
    const beforeUnload = (e) => { if (state.running) e.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    renderActions();
    load();
    return () => window.removeEventListener('beforeunload', beforeUnload);
  },
};
