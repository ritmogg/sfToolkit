import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, segmented, errorBox, loading, pill, downloadText, emptyState, stat, toast, copyText, envBadge } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import { componentInfo, changedBetween } from '../lib/changeSet.js';
import {
  LEVELS, CHECKS, parseIdList, parsePackageXml, packageSpecs, resolvePackage, classifyFls, summarizeChecks, verdict,
  csvRows, csvColumns, buildMarkdown, rowSetupPath,
  runDependencyCheck, runOverwriteCheck, runCoverageCheck, runFlowCheck, runTargetCheck,
} from '../lib/deployCheck.js';
import { t, tk, fmtNumber } from '../i18n/index.js';

const MODES = [
  { value: 'ids', label: tk('Id listesi') },
  { value: 'package', label: 'package.xml' },
  { value: 'changes', label: tk('Değişiklik Özeti\'nden') },
];
const DAYS = [{ value: '1', label: tk('Son 1 gün') }, { value: '7', label: tk('7 gün') }, { value: '14', label: tk('14 gün') }, { value: '30', label: tk('30 gün') }];
const DAY = 86400000;
const n = (x) => fmtNumber(Number(x ?? 0));
const levelPill = (level) => pill(t(LEVELS[level]?.label ?? level), LEVELS[level]?.tone ?? '');
const opts = (list) => list.map((o) => ({ ...o, label: t(o.label) }));
const typeCol = () => ({ key: 'type', label: t('Tür'), value: (r) => t(r.type ?? ''), render: (r) => t(r.type ?? '') });

export default {
  id: 'deployCheck',
  title: tk('Deploy Öncesi Kontrol'),
  icon: 'shield',
  description: tk('Bu bileşenleri hedef org\'a taşırsam ne olur? Eksik bağımlılık, üzerine yazma, test kapsamı, flow, FLS ve hedef org kontrolü.'),
  async mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const orgs = await ctx.loadOrgs();
    const others = orgs.filter((o) => o.apiHost !== ctx.session.apiHost);
    const paramIds = (p.get('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const state = {
      mode: MODES.some((m) => m.value === p.get('mode')) ? p.get('mode') : 'ids',
      idsText: paramIds.join('\n'),
      pkgText: '',
      days: '7',
      target: others.some((o) => o.apiHost === p.get('target')) ? p.get('target') : (others[0]?.apiHost ?? ''),
      scan: null, scanPick: new Set(),
      items: [], profiles: [], inputNotes: [], checks: {}, done: false,
    };
    let seq = 0;
    let scanSeq = 0;

    // --- Input -----------------------------------------------------------------------------
    const idsArea = h('textarea', {
      class: 'code dpc-area', spellcheck: 'false', placeholder: t('Bileşen Id\'leri — virgül, boşluk ya da satırla ayırın (01p…, 300…, 00N…). URL de yapıştırabilirsiniz.'),
      'aria-label': t('Bileşen Id\'leri'), oninput: (e) => { state.idsText = e.target.value; },
    });
    idsArea.value = state.idsText;
    const pkgArea = h('textarea', {
      class: 'code dpc-area', spellcheck: 'false', placeholder: '<?xml version="1.0"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n    <types>\n        <members>MyClass</members>\n        <name>ApexClass</name>\n    </types>\n</Package>',
      'aria-label': 'package.xml', oninput: (e) => { state.pkgText = e.target.value; },
    });
    const scanHost = h('div', { class: 'dpc-scan' });
    const inputHost = h('div', { class: 'dpc-input' });
    const runBtn = button(t('Kontrol et'), { kind: 'primary', iconName: 'play', onClick: () => run() });
    const targetHost = h('div', { class: 'row nowrap dpc-target' });
    const results = h('div', { class: 'stack dpc-results' });

    function renderTarget() {
      if (!others.length) {
        targetHost.replaceChildren(h('span', { class: 'muted small' }, t('Başka org oturumu yok — hedefe bağlı kontroller atlanır.')));
        return;
      }
      const sel = h('select', { class: 'select', 'aria-label': t('Hedef org'), onchange: (e) => { state.target = e.target.value; renderTarget(); } },
        h('option', { value: '', selected: !state.target }, t('— hedef yok —')),
        others.map((o) => h('option', { value: o.apiHost, selected: o.apiHost === state.target },
          `${o.org?.Name ?? o.apiHost} — ${o.apiHost.split('.')[0]}`)));
      const cur = others.find((o) => o.apiHost === state.target);
      targetHost.replaceChildren(h('span', { class: 'muted small' }, t('Hedef org')), sel, cur?.org ? envBadge(cur.org) : '');
    }

    function renderInput() {
      if (state.mode === 'ids') inputHost.replaceChildren(idsArea);
      else if (state.mode === 'package') {
        inputHost.replaceChildren(pkgArea, h('p', { class: 'muted small dpc-hint' },
          t('Üyeler kaynak org\'da (geçerli org) ada göre aranır. Joker (*), standart nesne/alan ve change set\'in taşıyamadığı türler raporda ayrıca listelenir; Profile üyeleri FLS kontrolünde sayılır.')));
      } else {
        inputHost.replaceChildren(h('div', { class: 'row dpc-scan-bar' },
          segmented(opts(DAYS), state.days, (v) => { state.days = v; }),
          button(t('Tara'), { iconName: 'history', title: t('Bu aralıkta değişen bileşenleri listele'), onClick: () => scan() }),
          h('a', { class: 'muted small', href: '#/changes' }, t('Değişiklik Özeti\'ni aç'))), scanHost);
        renderScan();
      }
    }

    async function scan() {
      const mine = ++scanSeq;
      scanHost.replaceChildren(loading(t('Değişen bileşenler taranıyor…')));
      const to = new Date();
      const from = new Date(to.getTime() - Number(state.days) * DAY);
      try {
        const r = await changedBetween(client, { from: from.toISOString(), to: to.toISOString() });
        if (mine !== scanSeq) return;
        state.scan = r;
        state.scanPick = new Set(r.items.map((i) => i.id));
        renderScan();
      } catch (err) {
        if (mine === scanSeq) scanHost.replaceChildren(errorBox(err, scan));
      }
    }

    function renderScan() {
      const s = state.scan;
      if (!s) { scanHost.replaceChildren(h('p', { class: 'muted small' }, t('Bir aralık seçip "Tara"ya basın; değişen bileşenlerden kontrol edilecekleri seçin.'))); return; }
      if (!s.items.length) { scanHost.replaceChildren(emptyState('history', t('Bu aralıkta değişen bileşen yok'), t('Aralığı genişletin.'))); return; }
      const count = h('span', { class: 'muted small' });
      const sync = () => { count.textContent = t('{n} / {total} seçili', { n: n(state.scanPick.size), total: n(s.items.length) }); };
      const boxes = [];
      const all = (on) => { s.items.forEach((i) => (on ? state.scanPick.add(i.id) : state.scanPick.delete(i.id))); boxes.forEach((b) => { b.checked = on; }); sync(); };
      sync();
      scanHost.replaceChildren(
        h('div', { class: 'row dpc-scan-bar' }, count,
          button(t('Tümünü seç'), { onClick: () => all(true) }), button(t('Temizle'), { onClick: () => all(false) })),
        s.errors.length ? h('p', { class: 'muted small' }, t('Okunamayan türler: {types}', { types: s.errors.map((e) => t(e.type)).join(', ') })) : '',
        dataTable({
          rows: s.items, pageSize: 200,
          columns: [
            { key: 'pick', label: '', value: (r) => (state.scanPick.has(r.id) ? 0 : 1), render: (r) => {
              const b = h('input', { type: 'checkbox', checked: state.scanPick.has(r.id), 'aria-label': t('{name} seç', { name: r.name }), onchange: (e) => { if (e.target.checked) state.scanPick.add(r.id); else state.scanPick.delete(r.id); sync(); } });
              boxes.push(b);
              return b;
            } },
            typeCol(),
            { key: 'name', label: t('Ad'), render: (r) => h('span', { class: 'mono dpc-name' }, r.name) },
            { key: 'by', label: t('Son değiştiren') },
            { key: 'modified', label: t('Tarih'), class: 'nowrap', render: (r) => formatDate(r.modified) },
          ],
        }));
    }

    el.append(h('div', { class: 'stack dpc-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('Bileşenler')), segmented(opts(MODES), state.mode, (v) => { state.mode = v; renderInput(); })),
          h('span', { class: 'muted small' }, t('Kaynak: geçerli org · yalnızca okuma, deploy/validate yapılmaz'))),
        h('div', { class: 'card-pad stack dpc-form' },
          inputHost,
          h('div', { class: 'row dpc-actions' }, targetHost, h('span', { class: 'spacer' }), runBtn))),
      results));
    renderTarget();
    renderInput();
    if (paramIds.length && p.get('target') && p.get('target') === state.target) run();
    else results.replaceChildren(h('div', { class: 'card' }, emptyState('shield', t('Kontrole hazır'),
      t('Bileşenleri girin (Id, package.xml ya da Değişiklik Özeti), hedef org\'u seçip "Kontrol et"e basın.'))));

    // --- Run ---------------------------------------------------------------------------------
    async function collect() {
      const notes = [];
      if (state.mode === 'package') {
        const specs = packageSpecs(parsePackageXml(state.pkgText));
        if (!specs.length) throw new Error(t('package.xml\'de üye yok'));
        const r = await resolvePackage(client, specs);
        if (r.notFound.length) notes.push({ tone: 'warn', text: t('Kaynak org\'da bulunamadı ({n}): {list}', { n: r.notFound.length, list: r.notFound.map((s) => `${s.type}:${s.member}`).join(', ') }) });
        if (r.unsupported.length) notes.push({ tone: '', text: t('Kontrol edilemeyen üyeler ({n}): {list}', { n: r.unsupported.length, list: r.unsupported.map((s) => `${s.type}:${s.member} (${s.error})`).join(', ') }) });
        r.errors.forEach((e) => notes.push({ tone: 'warn', text: t('{type} aranamadı: {error}', { type: t(e.type), error: e.message }) }));
        return { ids: r.ids, profiles: r.profiles, notes };
      }
      if (state.mode === 'changes') {
        if (!state.scan) throw new Error(t('Önce "Tara" ile değişen bileşenleri listeleyin'));
        return { ids: [...state.scanPick], profiles: [], notes };
      }
      const r = parseIdList(state.idsText);
      if (r.unknown.length) notes.push({ tone: '', text: t('Desteklenmeyen Id önekleri atlandı ({n}): {list}', { n: r.unknown.length, list: [...new Set(r.unknown.map((id) => id.slice(0, 3)))].join(', ') }) });
      return { ids: r.ids, profiles: r.profiles, notes };
    }

    async function run() {
      const mine = ++seq;
      runBtn.disabled = true;
      results.replaceChildren(h('div', { class: 'card' }, loading(t('Bileşenler okunuyor…'))));
      try {
        const input = await collect();
        if (mine !== seq) return;
        if (!input.ids.length) {
          results.replaceChildren(h('div', { class: 'card' }, emptyState('shield', t('Kontrol edilecek bileşen yok'), t('Desteklenen bir bileşen Id\'si ya da package.xml üyesi girin.'))));
          return;
        }
        const info = await componentInfo(client, input.ids);
        if (mine !== seq) return;
        const found = new Set(info.items.map((i) => i.id.slice(0, 15)));
        const lost = input.ids.filter((id) => !found.has(id.slice(0, 15)));
        if (lost.length) input.notes.push({ tone: 'warn', text: t('Kaynak org\'da bulunamayan Id\'ler ({n}): {list}', { n: lost.length, list: `${lost.slice(0, 10).join(', ')}${lost.length > 10 ? '…' : ''}` }) });
        info.errors.forEach((e) => input.notes.push({ tone: 'warn', text: t('{type} okunamadı: {error}', { type: t(e.type), error: e.message }) }));
        Object.assign(state, { items: info.items, profiles: input.profiles, inputNotes: input.notes, checks: {}, done: false });
        ctx.setParams({ ids: info.items.map((i) => i.id).join(','), target: state.target, mode: state.mode === 'ids' ? '' : state.mode });
        renderResults();
        if (!info.items.length) return;
        await runChecks(mine);
      } catch (err) {
        if (mine === seq) results.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, run)));
      } finally {
        if (mine === seq) runBtn.disabled = false;
      }
    }

    async function runChecks(mine) {
      const target = state.target ? ctx.clientFor(state.target) : null;
      const ids = state.items.map((i) => i.id);
      const set = (id, check) => {
        if (mine !== seq) return;
        state.checks[id] = { ...CHECKS.find((c) => c.id === id), ...check };
        renderResults();
      };
      const guard = (id, promise) => promise.then((c) => set(id, c), (err) => set(id, { level: 'hata', summary: err.message, rows: [], notes: [] }));
      const targetCheck = runTargetCheck(target);
      await Promise.all([
        guard('target', targetCheck),
        guard('deps', runDependencyCheck(client, target, ids)),
        guard('overwrite', target ? runOverwriteCheck(client, target, state.items)
          : Promise.resolve({ level: 'atlandi', summary: t('Hedef org seçilmedi.'), rows: [], notes: [] })),
        guard('coverage', targetCheck.then((tc) => runCoverageCheck(client, state.items, { target, targetEnv: tc.env }))),
        guard('flows', runFlowCheck(client, target, state.items)),
        guard('fls', Promise.resolve(classifyFls(state.items, { profiles: state.profiles }))),
      ]);
      if (mine !== seq) return;
      state.done = true;
      renderResults();
    }

    // --- Render --------------------------------------------------------------------------------
    const exportBtns = [
      button('Markdown', { iconName: 'copy', title: t('Deploy kontrol listesini panoya kopyala (ticket\'a yapıştırmak için)'), onClick: () => exportMarkdown(false) }),
      button('.md', { iconName: 'download', title: t('Markdown raporunu indir'), onClick: () => exportMarkdown(true) }),
      button('CSV', { iconName: 'download', title: t('Tüm kontrol satırlarını CSV indir'), onClick: () => exportCsv() }),
    ];

    const checkList = () => CHECKS.map((c) => state.checks[c.id]).filter(Boolean);
    const targetOrg = () => others.find((o) => o.apiHost === state.target) ?? null;

    function renderResults() {
      exportBtns.forEach((b) => { b.disabled = !state.done; });
      const checks = checkList();
      const parts = [];
      const tc = state.checks.target;
      if (tc?.env === 'prod') {
        parts.push(h('div', { class: 'callout danger dpc-prod' }, icon('alert', 18), h('div', {},
          h('strong', {}, t('Hedef PRODUCTION: {org}', { org: targetOrg()?.org?.Name ?? state.target })),
          h('p', {}, t('Deploy etmeden önce change set\'i hedefte "Validate" ile doğrulayın; Apex testleri çalışır (org geneli %75, her trigger için kapsam). Doğrulama başarılıysa Quick Deploy kullanılabilir.')))));
      }
      if (state.done) {
        const v = verdict(checks);
        parts.push(h('div', { class: `callout dpc-verdict ${LEVELS[v.level].tone}` }, icon(v.level === 'tamam' ? 'check' : 'alert', 18),
          h('div', {}, h('strong', {}, t('Sonuç: {level}', { level: t(LEVELS[v.level].label) })), ' — ', v.text)));
      }
      const s = summarizeChecks(checks);
      parts.push(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('Özet')),
            state.done ? '' : h('span', { class: 'muted small row nowrap' }, h('span', { class: 'spinner' }), t('{n} / {total} kontrol tamamlandı', { n: checks.length, total: CHECKS.length }))),
          h('div', { class: 'row' }, exportBtns)),
        h('div', { class: 'card-pad' }, h('div', { class: 'stats dpc-stats' },
          stat(n(state.items.length), t('Bileşen')),
          stat(n(s.rows.sorun), t('Sorun · {n} kontrolde', { n: n(s.checks.sorun) }), { tone: s.rows.sorun ? 'danger' : '' }),
          stat(n(s.rows.dikkat), t('Dikkat · {n} kontrolde', { n: n(s.checks.dikkat) }), { tone: s.rows.dikkat ? 'warn' : '' }),
          stat(n(s.rows.tamam), t('Tamam'), { tone: s.rows.tamam ? 'ok' : '' }),
          stat(n(s.checks.hata), t('Çalışmayan kontrol'), { tone: s.checks.hata ? 'danger' : '' }))),
        h('div', { class: 'dpc-checklist' }, CHECKS.map((c) => {
          const r = state.checks[c.id];
          return h('a', { class: 'dpc-check-line', href: `#dpc-${c.id}`, onclick: (e) => { e.preventDefault(); el.querySelector(`#dpc-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
            r ? levelPill(r.level) : h('span', { class: 'spinner' }),
            h('strong', {}, t(c.title)),
            h('span', { class: 'muted' }, r?.summary ?? t('Kontrol ediliyor…')));
        }))));
      state.inputNotes.forEach((note) => parts.push(h('div', { class: `callout ${note.tone}` }, note.tone ? icon('alert', 16) : '', h('div', {}, note.text))));
      if (!state.items.length) {
        parts.push(h('div', { class: 'card' }, emptyState('shield', t('Bileşen bulunamadı'), t('Girilen Id\'ler kaynak org\'da yok ya da okunamadı.'))));
        results.replaceChildren(...parts);
        return;
      }
      CHECKS.forEach((c) => parts.push(renderCheck(c)));
      parts.push(renderComponents());
      results.replaceChildren(...parts);
    }

    function renderCheck(c) {
      const r = state.checks[c.id];
      const head = h('div', { class: 'card-head dpc-check-head' },
        h('div', { class: 'row' }, h('h3', {}, t(c.title)), r ? levelPill(r.level) : ''),
        r?.rows?.length ? h('span', { class: 'muted small' }, t('{n} satır', { n: n(r.rows.length) })) : '');
      if (!r) return h('section', { class: 'card', id: `dpc-${c.id}` }, head, loading(t('Kontrol ediliyor…')));
      const targetClient = state.target ? ctx.clientFor(state.target) : null;
      const rows = [...r.rows].sort((a, b) => (LEVELS[b.level]?.rank ?? 0) - (LEVELS[a.level]?.rank ?? 0));
      const link = (path, cl, title) => (path && cl ? h('a', { class: 'icon-btn', href: cl.orgUrl(path), target: '_blank', rel: 'noopener', title, 'aria-label': title }, icon('external', 15)) : '');
      return h('section', { class: `card dpc-check dpc-${r.level}`, id: `dpc-${c.id}` }, head,
        h('div', { class: 'card-pad dpc-check-body' },
          h('p', { class: 'dpc-summary' }, r.summary),
          r.notes?.length ? h('ul', { class: 'muted small dpc-notes' }, r.notes.map((note) => h('li', {}, note))) : ''),
        rows.length ? dataTable({
          rows, pageSize: 200,
          rowClass: (x) => `dpc-row-${x.level}`,
          columns: [
            { key: 'level', label: t('Durum'), value: (x) => -(LEVELS[x.level]?.rank ?? 0), render: (x) => levelPill(x.level) },
            { key: 'name', label: t('Bileşen'), render: (x) => h('div', { class: 'cell-2' }, h('span', { class: 'mono dpc-name' }, x.name), h('small', { class: 'muted' }, t(x.type ?? ''))) },
            { key: 'extra', label: c.id === 'coverage' ? t('Kapsam') : c.id === 'deps' ? t('Kullanan') : t('Ayrıntı'), render: (x) => (x.extra ? h('span', { class: 'small dpc-extra' }, x.extra) : '') },
            { key: 'detail', label: t('Açıklama'), render: (x) => h('span', { class: 'dpc-detail' }, x.detail) },
            { key: 'links', label: '', value: () => '', class: 'nowrap', render: (x) => h('div', { class: 'row nowrap dpc-links' },
              link(rowSetupPath(x), client, t('Kaynak org\'da aç')),
              link(rowSetupPath(x, { target: true }), targetClient, t('Hedef org\'da aç'))) },
          ],
        }) : '');
    }

    function renderComponents() {
      return h('details', { class: 'card dpc-components' },
        h('summary', {}, h('strong', {}, t('Kontrol edilen bileşenler')), h('span', { class: 'seg-count' }, n(state.items.length))),
        dataTable({
          rows: state.items, pageSize: 300,
          columns: [
            typeCol(),
            { key: 'name', label: t('Ad'), render: (x) => h('span', { class: 'mono dpc-name' }, x.name) },
            { key: 'by', label: t('Son değiştiren') },
            { key: 'modified', label: t('Tarih'), class: 'nowrap', render: (x) => formatDate(x.modified) },
          ],
        }));
    }

    // --- Export ----------------------------------------------------------------------------------
    const stamp = () => new Date().toISOString().slice(0, 10);
    function markdown() {
      const to = targetOrg();
      return buildMarkdown({
        source: { name: ctx.session.org?.Name ?? '', host: ctx.session.apiHost },
        target: to ? { name: to.org?.Name ?? '', host: to.apiHost, env: state.checks.target?.env ?? null } : null,
        items: state.items, checks: checkList(),
        notes: state.inputNotes.map((x) => x.text),
      });
    }
    async function exportMarkdown(download) {
      const md = markdown();
      if (download) downloadText(`deploy-kontrol-${stamp()}.md`, md, 'text/markdown');
      else await copyText(md, t('Deploy kontrol listesi panoya kopyalandı')).catch((err) => toast(err.message, 'error'));
    }
    function exportCsv() {
      downloadText(`deploy-kontrol-${stamp()}.csv`, toDelimited(csvColumns(), csvRows(checkList())));
    }

    return () => { seq++; scanSeq++; };
  },
};
