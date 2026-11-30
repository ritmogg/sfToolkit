import { h, formatDate, statusLabel } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, iconButton, searchInput, toggle, errorBox, emptyState, loading, pill, stat, drawer, toast, downloadText, envOf, envBadge } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import {
  DEFAULT_KEEP, loadFlows, filterFlows, isDeletable, versionsToDelete, guardSelection, deletionPlan, activationPlan,
  backupVersions, deleteVersions, setActiveVersions, summarize, resultsCsv,
} from '../lib/flowCleanup.js';
import { t, tk, fmtNumber, locale } from '../i18n/index.js';

// Flow maintenance is İstisna 5 to the read-only rule: it deletes inactive flow versions and
// changes which version is active. Every run is confirmed; production asks for the org name.

const PROCESS_TYPES = {
  Flow: tk('Ekran Flow'), AutoLaunchedFlow: tk('Otomatik / Kayıt Tetiklemeli'), Workflow: 'Process Builder', InvocableProcess: 'Process Builder',
  CustomEvent: tk('Process Builder (Olay)'), Orchestrator: tk('Orkestrasyon'), RoutingFlow: tk('Yönlendirme'), FieldServiceMobile: 'Field Service',
  TransactionSecurityFlow: tk('İşlem Güvenliği'),
};
const STATUS_TONE = { Active: 'ok', InvalidDraft: 'danger' };
const fmt = (n) => fmtNumber(n);
const intParam = (v, def) => (v != null && /^\d+$/.test(v) ? Number(v) : def);

export default {
  id: 'flowCleanup',
  title: tk('Flow Bakımı'),
  icon: 'broom',
  description: tk("Eski flow versiyonlarını toplu silin, flow'ları toplu aktif/pasif edin."),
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
    const tableHost = h('div', { class: 'fc-table' }, loading(t('Flow\'lar ve versiyonları getiriliyor…')));
    const runHost = h('div', {});
    const numInput = (value, label, onChange) => {
      const input = h('input', { class: 'input fc-num', type: 'number', min: 0, max: 999, value: String(value), 'aria-label': label });
      input.addEventListener('input', () => { if (/^\d+$/.test(input.value)) onChange(Number(input.value)); });
      return h('label', { class: 'row nowrap fc-field' }, h('span', { class: 'muted small' }, label), input);
    };

    el.append(h('div', { class: 'stack fc-root' },
      strict ? h('div', { class: 'callout danger' }, h('strong', {}, env === 'prod' ? t('Production org. ') : t('Org türü bilinmiyor. ')),
        t('Silme ve aktif/pasif etme çalışan otomasyonları etkiler; her işlem için org adı istenir.')) : '',
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' },
            searchInput(t('Flow adı veya API adı…'), (v) => { state.q = v; saveParams(); render(); }, { value: state.q }),
            numInput(state.min, t('En az versiyon'), (v) => { state.min = v; saveParams(); render(); }),
            toggle(t('Yalnızca silinebilir versiyonu olanlar'), state.only, (v) => { state.only = v; saveParams(); render(); }))),
        h('div', { class: 'card-pad stack fc-root' },
          statsHost,
          h('div', { class: 'row fc-toolbar' },
            numInput(state.keep, t('Korunacak pasif versiyon (aktif hariç)'), (v) => { state.keep = v; saveParams(); render(); }),
            h('span', { class: 'spacer' }),
            actionsHost)),
        tableHost),
      runHost));

    // --- Data ------------------------------------------------------------------------------
    async function load() {
      tableHost.replaceChildren(loading(t('Flow\'lar ve versiyonları getiriliyor…')));
      try {
        state.flows = (await loadFlows(ctx.client)).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, locale()));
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
        stat(fmt(rows.length), rows.length === state.flows.length ? 'flow' : t('flow ({n} içinden)', { n: fmt(state.flows.length) })),
        stat(fmt(versions), t('toplam versiyon')),
        stat(fmt(deletable), t('silinebilir (pasif) versiyon'), { tone: deletable ? 'warn' : '' }),
        stat(fmt(byRule), t('kuralla silinecek (aktif + {keep} pasif korunur)', { keep: state.keep }), { tone: byRule ? 'danger' : '' }));
    }

    function renderActions() {
      const flows = selectedFlows();
      const n = flows.length;
      const toDelete = deletionPlan(flows, state.keep).length;
      const busy = state.running;
      actionsHost.replaceChildren(
        h('span', { class: 'muted small' }, n ? t('{n} flow seçili', { n: fmt(n) }) : t('Toplu işlem için flow seçin')),
        n ? button(t('Seçimi temizle'), { kind: 'ghost', onClick: () => { state.selected.clear(); syncChecks(); } }) : '',
        button(n ? t('Eski versiyonları sil ({n})…', { n: fmt(toDelete) }) : t('Eski versiyonları sil…'), {
          kind: 'danger', iconName: 'trash', disabled: busy || !toDelete, onClick: () => confirmDelete(deletionPlan(selectedFlows(), state.keep), t('Kural: aktif versiyon + en yeni {keep} pasif versiyon korunur', { keep: state.keep })),
        }),
        button(t('En son versiyonu aktif et…'), { iconName: 'power', disabled: busy || !n, onClick: () => confirmActivation('activate') }),
        button(t('Pasif et…'), { iconName: 'close', disabled: busy || !n, onClick: () => confirmActivation('deactivate') }));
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
        tableHost.replaceChildren(emptyState('flow', t('Flow yok'), t('Bu org\'da yönetilen paket dışında flow bulunamadı.')));
        return renderActions();
      }
      if (!rows.length) {
        tableHost.replaceChildren(emptyState('filter', t('Eşleşen flow yok'), t('Filtreleri gevşetmeyi deneyin.')));
        return syncChecks();
      }
      headCheck = h('input', {
        type: 'checkbox', 'aria-label': t('Görünen tüm flow\'ları seç'),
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
              type: 'checkbox', checked: state.selected.has(f.id), 'data-flow': f.id, 'aria-label': t('{label} seç', { label: f.label }),
              onchange: (e) => {
                if (e.target.checked) state.selected.add(f.id); else state.selected.delete(f.id);
                e.target.closest('tr')?.classList.toggle('fc-selected', e.target.checked);
                syncChecks();
              },
            }) },
          { key: 'label', label: 'Flow', value: (f) => f.label,
            render: (f) => h('div', { class: 'cell-2' }, h('strong', {}, f.label), h('small', { class: 'mono muted' }, f.developerName)) },
          { key: 'type', label: t('Tip'), value: (f) => f.processType, render: (f) => pill(PROCESS_TYPES[f.processType] ? t(PROCESS_TYPES[f.processType]) : (f.processType || '—')) },
          { key: 'active', label: t('Aktif'), value: (f) => f.activeNumber ?? -1, render: (f) => (f.activeNumber != null ? pill(`v${f.activeNumber}`, 'ok') : pill(t('Pasif'))) },
          { key: 'latest', label: t('En son'), num: true, value: (f) => f.latestNumber ?? -1,
            render: (f) => h('div', { class: 'cell-2 fc-latest' }, h('span', {}, `v${f.latestNumber ?? '?'}`), f.latestStatus && f.latestStatus !== 'Active' ? h('small', { class: 'muted' }, statusLabel(f.latestStatus)) : '') },
          { key: 'total', label: t('Versiyon'), num: true, value: (f) => f.total, render: (f) => h('strong', {}, fmt(f.total)) },
          { key: 'deletable', label: t('Silinebilir'), num: true, value: (f) => f.deletable, render: (f) => (f.deletable ? fmt(f.deletable) : h('span', { class: 'muted' }, '0')) },
          { key: 'rule', label: t('Kuralla silinecek'), num: true, value: (f) => versionsToDelete(f, state.keep).length,
            render: (f) => { const n = versionsToDelete(f, state.keep).length; return n ? h('span', { class: 'fc-del' }, fmt(n)) : h('span', { class: 'muted' }, '0'); } },
          { key: 'modified', label: t('Son değişiklik'), value: (f) => f.lastModified, render: (f) => h('span', { class: 'small' }, formatDate(f.lastModified)) },
          { key: 'open', label: '', render: (f) => iconButton('history', t('Versiyonları göster / tek tek sil'), () => openFlow(f)) },
        ],
      }));
      syncChecks();
    }

    // --- Single flow drawer ------------------------------------------------------------------
    function openFlow(flow) {
      const chosen = new Set(versionsToDelete(flow, state.keep).map((v) => v.id));
      const delBtn = button(t('Seçilenleri sil…'), { kind: 'danger', iconName: 'trash', disabled: state.running, onClick: () => {
        const versions = guardSelection(flow, flow.versions.filter((v) => chosen.has(v.id)));
        confirmDelete(versions.map((version) => ({ flow, version })), t('{label}: elle seçilen versiyonlar', { label: flow.label }));
      } });
      const list = h('div', { class: 'fc-versions' });
      const update = () => {
        const n = guardSelection(flow, flow.versions.filter((v) => chosen.has(v.id))).length;
        delBtn.lastChild.textContent = t('Seçilenleri sil ({n})…', { n });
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
          pill(v.id === flow.activeVersionId ? t('Aktif') : statusLabel(v.status), STATUS_TONE[v.status] ?? ''),
          h('span', { class: 'fc-vmeta muted small' }, [formatDate(v.lastModified), v.lastModifiedBy].filter(Boolean).join(' · ')),
          h('a', { class: 'fc-vlink', href: ctx.client.orgUrl(`/builder_platform_interaction/flowBuilder.app?flowId=${v.id}`), target: '_blank', rel: 'noopener', title: t('Flow Builder\'da aç') }, icon('external', 14)));
      }));
      drawer(flow.label, t('{name} · {n} versiyon', { name: flow.developerName, n: fmt(flow.total) }), h('div', { class: 'stack' },
        h('div', { class: 'row' },
          button(t('Kural: aktif + {keep} pasif koru', { keep: state.keep }), { kind: 'ghost', onClick: () => preset(versionsToDelete(flow, state.keep).map((v) => v.id)) }),
          button(t('Tüm pasifleri seç'), { kind: 'ghost', onClick: () => preset(guardSelection(flow, flow.versions).map((v) => v.id)) }),
          button(t('Hiçbiri'), { kind: 'ghost', onClick: () => preset([]) })),
        h('p', { class: 'muted small' }, t('Aktif versiyon silinemez; flow\'un tüm versiyonları silinirse flow da silineceğinden en yeni versiyon her zaman korunur.')),
        list,
        h('div', { class: 'row' }, h('span', { class: 'spacer' }), delBtn)));
      update();
    }

    // --- Confirmation ----------------------------------------------------------------------
    function guardedConfirm(title, subtitle, body, goLabel, onGo, { danger = true } = {}) {
      const typed = h('input', { class: 'input', type: 'text', placeholder: orgName, autocomplete: 'off', 'aria-label': t('Org adı') });
      const go = button(goLabel, { kind: danger || strict ? 'danger' : 'primary', iconName: danger ? 'trash' : 'power', disabled: strict, onClick: () => { panel.close(); onGo(); } });
      typed.addEventListener('input', () => (go.disabled = typed.value.trim() !== orgName));
      const panel = drawer(title, subtitle, h('div', { class: 'stack' },
        body,
        strict ? h('div', { class: 'callout danger stack' },
          h('div', {}, h('strong', {}, env === 'prod' ? t('Production org. ') : t('Org türü bilinmiyor. ')), t('Devam etmek için org adını aynen yazın: '), h('strong', {}, orgName)),
          typed) : '',
        h('div', { class: 'row' }, go, button(t('Vazgeç'), { onClick: () => panel.close() }))));
      if (strict) typed.focus();
    }

    const kv = (...pairs) => h('div', { class: 'card card-pad' }, h('dl', { class: 'kv' }, pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));

    function confirmDelete(items, ruleText) {
      if (!items.length) return toast(t('Silinecek versiyon yok.'), 'error');
      let backup = true;
      const flows = new Set(items.map((i) => i.flow.id)).size;
      guardedConfirm(t('Versiyon silmeyi onayla'), t('{n} versiyon · {flows} flow', { n: fmt(items.length), flows: fmt(flows) }), h('div', { class: 'stack' },
        kv(['Org', [h('strong', {}, orgName), ' ', envBadge(org)]], [t('İşlem'), t('Pasif flow versiyonlarını kalıcı olarak sil')], [t('Seçim'), ruleText],
          [t('Silinecek'), h('strong', {}, t('{n} versiyon ({flows} flow)', { n: fmt(items.length), flows: fmt(flows) }))]),
        h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('Silinen flow versiyonları geri alınamaz (Geri Dönüşüm Kutusu\'na gitmez). Aktif versiyonlara dokunulmaz; duraklatılmış görüşmesi olan versiyonlar Salesforce tarafından reddedilir ve atlanır.'))),
        toggle(t('Silmeden önce versiyonların metadata\'sını JSON olarak indir (yedek)'), backup, (v) => { backup = v; }),
        dataTable({
          rows: items,
          pageSize: 100,
          columns: [
            { key: 'flow', label: 'Flow', value: (i) => i.flow.label, render: (i) => h('div', { class: 'cell-2' }, h('strong', {}, i.flow.label), h('small', { class: 'mono muted' }, i.flow.developerName)) },
            { key: 'v', label: t('Versiyon'), num: true, value: (i) => i.version.number, render: (i) => `v${i.version.number}` },
            { key: 'status', label: t('Durum'), value: (i) => i.version.status, render: (i) => pill(statusLabel(i.version.status), STATUS_TONE[i.version.status] ?? '') },
            { key: 'mod', label: t('Son değişiklik'), value: (i) => i.version.lastModified, render: (i) => h('span', { class: 'small' }, [formatDate(i.version.lastModified), i.version.lastModifiedBy].filter(Boolean).join(' · ')) },
          ],
        })),
      t('{n} versiyonu sil', { n: fmt(items.length) }), () => runDelete(items, backup));
    }

    function confirmActivation(mode) {
      const { items, skipped } = activationPlan(selectedFlows(), mode);
      if (!items.length) return toast(mode === 'activate' ? t('Seçili flow\'ların en son versiyonu zaten aktif.') : t('Seçili flow\'lar zaten pasif.'), 'error');
      const invalid = items.filter((i) => i.flow.latestStatus === 'InvalidDraft' && mode === 'activate').length;
      guardedConfirm(mode === 'activate' ? t('Aktif etmeyi onayla') : t('Pasif etmeyi onayla'), `${fmt(items.length)} flow`, h('div', { class: 'stack' },
        kv(['Org', [h('strong', {}, orgName), ' ', envBadge(org)]],
          [t('İşlem'), mode === 'activate' ? t('Her flow\'un en son versiyonu aktif olur') : t('Flow\'lar pasif edilir (aktif versiyon kalmaz)')],
          ['Flow', h('strong', {}, fmt(items.length))], [t('Atlanacak'), skipped.length ? t('{n} (değişiklik gerekmiyor)', { n: fmt(skipped.length) }) : '—']),
        h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, mode === 'activate'
          ? t('Kayıt tetiklemeli ve zamanlanmış flow\'lar hemen çalışmaya başlar. Önceki aktif versiyon pasif olur.')
          : t('Pasif edilen flow\'lar artık tetiklenmez; bunlara bağlı süreçler durur.'))),
        invalid ? h('div', { class: 'callout danger' }, t('{n} flow\'un en son versiyonu geçersiz taslak; bunlar büyük olasılıkla hata verecek.', { n: fmt(invalid) })) : '',
        dataTable({
          rows: items,
          pageSize: 100,
          columns: [
            { key: 'flow', label: 'Flow', value: (i) => i.flow.label, render: (i) => h('div', { class: 'cell-2' }, h('strong', {}, i.flow.label), h('small', { class: 'mono muted' }, i.flow.developerName)) },
            { key: 'from', label: t('Şu an aktif'), value: (i) => i.from ?? -1, render: (i) => (i.from != null ? pill(`v${i.from}`, 'ok') : pill(t('Pasif'))) },
            { key: 'to', label: t('Sonra'), value: (i) => i.to, render: (i) => (i.to ? pill(`v${i.to}`, 'ok') : pill(t('Pasif'))) },
          ],
        })),
      mode === 'activate' ? t('{n} flow\'u aktif et', { n: fmt(items.length) }) : t('{n} flow\'u pasif et', { n: fmt(items.length) }), () => runActivation(items, mode), { danger: false });
    }

    // --- Run --------------------------------------------------------------------------------
    function progressCard(title) {
      const bar = h('i', { style: 'width:0%' });
      const label = h('span', {}, t('Başlatılıyor…'));
      const signal = { stopped: false };
      const stopBtn = button(t('Durdur'), { iconName: 'close', onClick: () => { signal.stopped = true; stopBtn.disabled = true; label.textContent = t('Durduruluyor…'); } });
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
      const { signal, show } = progressCard(t('Versiyonlar siliniyor…'));
      let results = [];
      let error = null;
      let backupInfo = null;
      try {
        const blocked = new Map();
        if (backup) {
          const { versions, failed } = await backupVersions(ctx.client, items, { onProgress: (d, total) => show(d, total, t('Yedek alınıyor: {done}/{total} versiyon', { done: fmt(d), total: fmt(total) })) });
          failed.forEach((msg, id) => blocked.set(id, t('Yedek alınamadı, silinmedi: {msg}', { msg })));
          if (versions.length) {
            const file = `flow-yedek-${org?.Id?.slice(0, 15) ?? 'org'}-${stamp()}.json`;
            const json = JSON.stringify({ org: { id: org?.Id ?? null, name: orgName }, exportedAt: new Date().toISOString(), versions }, null, 2);
            downloadText(file, json, 'application/json');
            backupInfo = { file, json, count: versions.length };
          }
        }
        results = await deleteVersions(ctx.client, items, { blocked, signal, onProgress: (d, total) => show(d, total, t('{done}/{total} versiyon işlendi', { done: fmt(d), total: fmt(total) })) });
      } catch (err) {
        error = err;
      }
      finish({ kind: 'delete', results, error, backupInfo });
    }

    async function runActivation(items, mode) {
      state.running = true;
      renderActions();
      const { signal, show } = progressCard(mode === 'activate' ? t('Aktif ediliyor…') : t('Pasif ediliyor…'));
      let results = [];
      let error = null;
      try {
        results = await setActiveVersions(ctx.client, items, { signal, onProgress: (d, total) => show(d, total, t('{done}/{total} flow işlendi', { done: fmt(d), total: fmt(total) })) });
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
      toast(outcome.error ? outcome.error.message : (s.skipped
        ? t('{ok} başarılı, {error} hatalı, {skipped} atlandı', { ok: fmt(s.ok), error: fmt(s.error), skipped: fmt(s.skipped) })
        : t('{ok} başarılı, {error} hatalı', { ok: fmt(s.ok), error: fmt(s.error) })), outcome.error || s.error ? 'error' : 'ok');
      load();
    }

    function renderOutcome() {
      const { kind, results, error, backupInfo } = state.outcome;
      const s = summarize(results);
      const del = kind === 'delete';
      const base = `flow-${del ? 'versiyon-silme' : kind === 'activate' ? 'aktif-etme' : 'pasif-etme'}-${stamp()}`;
      const tone = { ok: 'ok', error: 'danger', skipped: '' };
      const label = { ok: t('Başarılı'), error: t('Hata'), skipped: t('Atlandı') };
      runHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, del ? t('Silme sonucu') : kind === 'activate' ? t('Aktif etme sonucu') : t('Pasif etme sonucu')),
          h('div', { class: 'row' },
            backupInfo ? button(t('Yedeği tekrar indir ({n})', { n: fmt(backupInfo.count) }), { iconName: 'download', onClick: () => downloadText(backupInfo.file, backupInfo.json, 'application/json') }) : '',
            results.length ? button(t('Sonuçları indir (CSV)'), { iconName: 'download', onClick: () => downloadText(`${base}.csv`, resultsCsv(results)) }) : '',
            button(t('Kapat'), { iconName: 'close', onClick: () => { state.outcome = null; runHost.replaceChildren(); } }))),
        h('div', { class: 'card-pad stack' },
          error ? h('div', { class: 'callout danger' }, h('strong', {}, t('İşlem yarıda kaldı. ')), error.message) : '',
          h('div', { class: 'stats' },
            stat(fmt(s.ok), del ? t('versiyon silindi') : t('flow güncellendi'), { tone: 'ok' }),
            stat(fmt(s.error), t('hatalı'), { tone: s.error ? 'danger' : '' }),
            stat(fmt(s.skipped), t('atlandı')))),
        results.length ? dataTable({
          rows: results,
          pageSize: 200,
          rowClass: (r) => (r.status === 'error' ? 'fc-row-err' : ''),
          columns: [
            { key: 'flow', label: 'Flow', value: (r) => r.label, render: (r) => h('div', { class: 'cell-2' }, h('strong', {}, r.label), h('small', { class: 'mono muted' }, r.flow)) },
            ...(del
              ? [{ key: 'v', label: t('Versiyon'), num: true, value: (r) => r.versionNumber, render: (r) => `v${r.versionNumber}` },
                { key: 'vs', label: t('Önceki durum'), value: (r) => r.versionStatus, render: (r) => statusLabel(r.versionStatus) }]
              : [{ key: 'from', label: t('Önce'), value: (r) => r.from ?? -1, render: (r) => (r.from != null ? `v${r.from}` : t('Pasif')) },
                { key: 'to', label: t('Sonra'), value: (r) => r.to, render: (r) => (r.to ? `v${r.to}` : t('Pasif')) }]),
            { key: 'status', label: t('Sonuç'), value: (r) => r.status, render: (r) => pill(label[r.status], tone[r.status]) },
            { key: 'message', label: t('Mesaj'), render: (r) => (r.message ? h('span', { class: r.status === 'error' ? 'fc-err' : 'muted' }, r.message) : '') },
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
