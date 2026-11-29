import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, errorBox, loading, pill, emptyState } from '../ui/components.js';
import { mapLimit } from '../lib/sfApi.js';
import { FINDER_LABELS_QUERY, FINDER_LOCALIZATIONS_QUERY, usageQueries, usageMap } from '../lib/labels.js';
import { TYPE_LABELS, setupPath } from '../lib/dependencies.js';
import {
  VR_QUERY, FLOW_DEFS_QUERY, APEX_CLASS_QUERY, APEX_TRIGGER_QUERY, DUPLICATE_RULES_QUERY, FLOW_FETCH_PARALLEL,
  parseError, highlightSegments, indexApex, indexFlow, indexLabels, matchValidationRules, matchLabels, matchFlows, matchApex,
  resolveFrames, duplicateRuleUrl, MATCH_KINDS, scoreTone, LABEL_REF_MIN_SCORE,
} from '../lib/errorFinder.js';

const n = (x) => Number(x ?? 0).toLocaleString('tr-TR');

// Session cache: apiHost → source → { promise, progress, listeners }. Matching is local, so a new
// search reuses the loaded data; "Yenile" drops it.
const SESSION = new Map();

const LOADERS = {
  vr: async (client) => client.toolingQuery(VR_QUERY),
  labels: async (client) => {
    const [labels, locs] = await Promise.all([client.toolingQuery(FINDER_LABELS_QUERY), client.toolingQuery(FINDER_LOCALIZATIONS_QUERY).catch(() => [])]);
    return indexLabels(labels, locs);
  },
  flows: async (client, progress) => {
    const defs = await client.toolingQuery(FLOW_DEFS_QUERY);
    let done = 0;
    let failed = 0;
    progress(`Flow versiyonları okunuyor… 0 / ${n(defs.length)}`);
    const out = await mapLimit(defs, FLOW_FETCH_PARALLEL, async (d) => {
      try {
        return indexFlow(d, await client.getFlowMetadata(d.ActiveVersionId));
      } catch {
        failed++;
        return null;
      } finally {
        progress(`Flow versiyonları okunuyor… ${n(++done)} / ${n(defs.length)}`);
      }
    });
    const flows = out.filter(Boolean);
    flows.failed = failed;
    return flows;
  },
  apex: async (client, progress) => {
    const pages = (what) => (got, total) => progress(`${what} gövdeleri alınıyor… ${n(got)} / ${n(total)}`);
    const classes = await client.query(APEX_CLASS_QUERY, { onPage: pages('Apex sınıf') });
    const triggers = await client.query(APEX_TRIGGER_QUERY, { onPage: pages('Trigger') });
    progress('Metinler taranıyor…');
    return [...classes.map((r) => indexApex(r, 'ApexClass')), ...triggers.map((r) => indexApex(r, 'ApexTrigger'))];
  },
  dup: async (client) => client.query(DUPLICATE_RULES_QUERY),
};

function load(client, source, onProgress) {
  const key = client.apiHost ?? 'org';
  if (!SESSION.has(key)) SESSION.set(key, new Map());
  const org = SESSION.get(key);
  let entry = org.get(source);
  if (!entry) {
    entry = { progress: '', listeners: new Set() };
    const progress = (t) => { entry.progress = t; for (const l of entry.listeners) l(t); };
    entry.promise = LOADERS[source](client, progress);
    entry.promise.catch(() => { if (org.get(source) === entry) org.delete(source); });
    org.set(source, entry);
  }
  if (onProgress) {
    entry.listeners.add(onProgress);
    if (entry.progress) onProgress(entry.progress);
    entry.promise.finally(() => entry.listeners.delete(onProgress)).catch(() => {});
  }
  return entry.promise;
}

const EXAMPLES = [
  'FIELD_CUSTOM_VALIDATION_EXCEPTION, Vergi no zorunlu: [Tax_Number__c]',
  'Insert failed. First exception on row 0; first error: …',
  'System.NullPointerException … Class.AccountService.run: line 42, column 1',
];

export default {
  id: 'errorFinder',
  title: 'Hata Çözücü',
  icon: 'search',
  description: 'Kullanıcının gördüğü hata mesajı hangi validation rule, custom label, flow ya da Apex kodundan geliyor?',
  mount(el, ctx) {
    const client = ctx.client;
    let seq = 0;
    const link = (path, label, title = 'Salesforce\'ta aç') => (path
      ? h('a', { class: 'btn2 secondary ef-open', href: client.orgUrl(path), target: '_blank', rel: 'noopener', title }, icon('external', 14), h('span', {}, label))
      : '');

    const input = h('textarea', {
      class: 'code ef-input', rows: 6, spellcheck: 'false', 'aria-label': 'Hata mesajı',
      placeholder: 'Kullanıcının gördüğü hata mesajını, e-postadaki flow hatasını ya da Apex yığın izini buraya yapıştırın…',
      onkeydown: (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run(); } },
    });
    input.value = ctx.params.get('q') ?? '';
    const parsedHost = h('div', { class: 'ef-parsed' });
    const results = h('div', { class: 'stack ef-results' });

    el.append(h('div', { class: 'stack ef-page' },
      h('section', { class: 'card' },
        h('div', { class: 'card-pad stack ef-form' },
          h('p', { class: 'muted small' }, 'Mesaj; validation rule hata metinleri, custom label değerleri (çeviriler dahil), aktif flow\'ların Custom Error / ekran doğrulama mesajları ve Apex metinleriyle karşılaştırılır. {0}, {!Alan} ve Apex birleştirmeleri joker kabul edilir. Salt-okunur.'),
          input,
          h('div', { class: 'row-between' },
            h('div', { class: 'row ef-examples' }, h('span', { class: 'muted small' }, 'Örnek:'), EXAMPLES.map((x) => h('code', { class: 'small' }, x.length > 60 ? `${x.slice(0, 58)}…` : x))),
            h('div', { class: 'row nowrap' },
              button('Yenile', { iconName: 'history', title: 'Org verisini yeniden al (oturum önbelleğini temizler)', onClick: () => { SESSION.delete(client.apiHost ?? 'org'); run(); } }),
              button('Ara', { kind: 'primary', iconName: 'search', title: 'Ara (Ctrl/⌘+Enter)', onClick: () => run() }))))),
      parsedHost,
      results));

    // --- Group cards --------------------------------------------------------------------------
    function group(id, iconName, title, subtitle) {
      const count = h('span', { class: 'ef-count muted small' });
      const body = h('div', { class: 'ef-body' }, loading('Bekliyor…'));
      const card = h('section', { class: 'card ef-group', 'data-group': id },
        h('div', { class: 'card-head' },
          h('h3', { class: 'row nowrap' }, icon(iconName, 16), title, count),
          subtitle ? h('span', { class: 'muted small' }, subtitle) : ''),
        body);
      return {
        card,
        progress: (t) => body.replaceChildren(loading(t)),
        error: (err, retry) => { count.textContent = ''; body.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, retry))); },
        show: (rows, emptyText, note) => {
          count.textContent = rows.length ? `· ${n(rows.length)}` : '';
          body.replaceChildren(note ?? '', rows.length ? h('div', { class: 'ef-list' }, rows) : h('p', { class: 'muted small card-pad ef-empty' }, emptyText));
        },
      };
    }

    const marked = (text, ranges) => h('div', { class: 'ef-text' },
      highlightSegments(text, ranges).map((s) => (s.hit ? h('mark', {}, s.text) : s.text)));
    const scoreBadge = (r) => h('span', { class: `ef-score ${scoreTone(r.score)}`, title: `Eşleşme puanı: ${r.score}/100` }, `${r.score}`);
    const kindPill = (kind) => pill(MATCH_KINDS[kind]?.label ?? kind, MATCH_KINDS[kind]?.tone ?? '');
    const row = (r, title, meta, ...extra) => h('div', { class: 'ef-row' },
      scoreBadge(r),
      h('div', { class: 'ef-main' },
        h('div', { class: 'ef-head' }, title, kindPill(r.kind), meta),
        ...extra));

    // --- Search -------------------------------------------------------------------------------
    function run() {
      const mine = ++seq;
      const text = input.value;
      ctx.setParams({ q: text.trim() });
      const p = parseError(text);
      renderParsed(p);
      if (!p.messages.length && !p.frames.length) {
        results.replaceChildren(emptyState('search', 'Aranacak mesaj yok', 'Kullanıcının gördüğü hata metnini yapıştırıp "Ara"ya basın.'));
        return;
      }
      const q = p.messages;
      const vr = group('vr', 'fx', 'Validation rule\'lar', 'ErrorMessage');
      const lb = group('labels', 'edit', 'Custom label\'lar', 'Değer + çeviriler');
      const fl = group('flows', 'flow', 'Flow\'lar', 'Aktif versiyon: Custom Error, ekran doğrulaması');
      const ap = group('apex', 'code', 'Apex', 'Sınıf ve trigger metinleri, Label.X referansları');
      const dup = p.duplicate ? group('dup', 'filter', 'Aktif duplicate rule\'lar', 'Uyarı metni API\'de yok') : null;
      const frameHost = p.frames.length ? h('section', { class: 'card ef-group' },
        h('div', { class: 'card-head' }, h('h3', { class: 'row nowrap' }, icon('bug', 16), 'Yığın izi (stack trace)')),
        h('div', { class: 'ef-body' }, loading('Apex sınıfları alınıyor…'))) : null;
      results.replaceChildren(...[frameHost, vr.card, lb.card, fl.card, ap.card, dup?.card].filter(Boolean));

      const alive = () => mine === seq;
      const guard = (g, source, render) => {
        const go = () => {
          g.progress('Alınıyor…');
          return load(client, source, (t) => alive() && g.progress(t))
            .then((data) => alive() && render(data))
            .catch((err) => { if (alive()) g.error(err, go); });
        };
        return go();
      };

      guard(vr, 'vr', (rules) => vr.show(matchValidationRules(q, rules).map((r) => row(r,
        h('strong', { class: 'mono' }, r.name),
        h('span', { class: 'ef-meta' }, r.object ?? '', r.active ? '' : pill('Pasif', 'warn'), r.field ? h('span', { class: 'muted small' }, `alan: ${r.field}`) : ''),
        marked(r.text, r.ranges),
        h('div', { class: 'row ef-actions' }, link(r.url, 'Setup\'ta aç'), r.object ? h('a', { class: 'btn2 ghost', href: `#/formulas?obj=${encodeURIComponent(r.object)}` }, icon('fx', 14), h('span', {}, 'Formüller')) : ''))),
      `${n(rules.length)} validation rule içinde eşleşme yok. (Translation Workbench çevirileri API'de yok.)`));

      const labelsDone = load(client, 'labels').catch(() => []);
      guard(lb, 'labels', (labels) => {
        const hits = matchLabels(q, labels);
        lb.show(hits.map((r) => {
          const usage = h('div', { class: 'ef-usage' });
          if (r.score >= LABEL_REF_MIN_SCORE) labelUsage(r, usage);
          return row(r,
            h('strong', { class: 'mono' }, r.name),
            h('span', { class: 'ef-meta' }, r.language ? pill(r.master ? r.language : `${r.language} çevirisi`, '') : ''),
            marked(r.text, r.ranges),
            usage,
            h('div', { class: 'row ef-actions' }, link(r.url, 'Setup\'ta aç'),
              h('a', { class: 'btn2 ghost', href: `#/labels?q=${encodeURIComponent(r.name)}` }, icon('edit', 14), h('span', {}, 'Etiketler'))));
        }), `${n(labels.length)} label içinde eşleşme yok.`);
      });

      guard(fl, 'flows', async (flows) => {
        const labelHits = matchLabels(q, await labelsDone);
        if (!alive()) return;
        const hits = matchFlows(q, flows, labelHits);
        fl.show(hits.map((r) => row(r,
          h('strong', {}, r.label),
          h('span', { class: 'ef-meta mono muted small' }, r.name),
          ...r.hits.slice(0, 3).map((x) => h('div', { class: 'ef-sub' },
            h('small', { class: 'muted' }, x.kind === 'label' ? `Label.${x.labelName} referansı` : `${x.msgKind === 'screenValidation' ? 'Ekran doğrulaması' : 'Custom Error'}: ${x.element}${x.field ? ` · alan ${x.field}` : ''}`),
            marked(x.text, x.ranges))),
          h('div', { class: 'row ef-actions' }, link(r.url, 'Flow Builder\'da aç'),
            h('a', { class: 'btn2 ghost', href: `#/flowErrors?q=${encodeURIComponent(r.name)}` }, icon('alert', 14), h('span', {}, 'Flow hataları'))))),
        `${n(flows.length)} aktif flow içinde eşleşme yok.`,
        flows.failed ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, `${n(flows.failed)} flow versiyonu okunamadı.`))) : null);
      });

      guard(ap, 'apex', async (apex) => {
        if (frameHost) renderFrames(frameHost, resolveFrames(p.frames, apex));
        const labelHits = matchLabels(q, await labelsDone);
        if (!alive()) return;
        const hits = matchApex(q, apex, labelHits);
        ap.show(hits.map((r) => row(r,
          h('strong', { class: 'mono' }, r.name),
          h('span', { class: 'ef-meta' }, pill(TYPE_LABELS[r.type] ?? r.type, ''), r.object ? h('span', { class: 'muted small' }, r.object) : ''),
          ...r.hits.slice(0, 3).map((x) => h('div', { class: 'ef-sub' },
            h('small', { class: 'muted' }, `satır ${x.lines ? x.lines.join(', ') : x.line}${x.context === 'addError' ? ' · addError()' : x.context === 'throw' ? ' · throw' : x.context === 'label' ? ' · label referansı' : ''}`),
            x.kind === 'label' ? h('div', { class: 'ef-text mono' }, x.text) : marked(x.text, x.ranges),
            x.snippet ? h('pre', { class: 'ef-snippet' }, x.snippet) : '')),
          h('div', { class: 'row ef-actions' }, link(r.url, 'Setup\'ta aç')))),
        `${n(apex.length)} Apex sınıf / trigger içinde eşleşme yok.`);
      }).then(() => {
        if (frameHost && frameHost.querySelector('.loading')) renderFrames(frameHost, resolveFrames(p.frames, []), true);
      });

      if (dup) {
        guard(dup, 'dup', (rules) => dup.show(rules.map((r) => h('div', { class: 'ef-row' },
          h('span', { class: 'ef-score' }, '—'),
          h('div', { class: 'ef-main' },
            h('div', { class: 'ef-head' }, h('strong', {}, r.MasterLabel ?? r.DeveloperName), h('span', { class: 'muted small' }, r.SobjectType ?? '')),
            h('div', { class: 'row ef-actions' }, link(duplicateRuleUrl(r.Id), 'Setup\'ta aç'))))),
        'Aktif duplicate rule yok.',
        h('p', { class: 'muted small card-pad ef-note' }, 'Duplicate rule uyarı metni (alertText) yalnızca Metadata API\'de; mesajı bu kurallardan hangisinin verdiği burada eşleştirilemez.')));
      }
    }

    async function labelUsage(r, host) {
      const lines = [];
      try {
        const [apex, flows] = await Promise.all([load(client, 'apex').catch(() => []), load(client, 'flows').catch(() => [])]);
        const k = r.name.toLowerCase();
        for (const a of apex) if (a.labelRefs.has(k)) lines.push({ type: a.kind, name: a.name, url: setupPath(a.kind, a.id) });
        for (const f of flows) if (f.labelRefs.includes(k)) lines.push({ type: 'Flow', name: f.label, url: setupPath('Flow', f.versionId) });
        // LWC / Aura / Visualforce references via the dependency API (beta; best effort).
        const deps = [];
        for (const soql of usageQueries([r.id])) deps.push(...await client.toolingQuery(soql).catch(() => []));
        for (const u of usageMap(deps).get(String(r.id).slice(0, 15)) ?? []) {
          if (!lines.some((l) => l.name === u.name && l.type === u.type)) lines.push({ type: u.type, name: u.name, url: setupPath(u.type, u.id) });
        }
      } catch { /* usage is optional */ }
      if (!host.isConnected && !document.body.contains(host)) return;
      host.replaceChildren(lines.length
        ? h('div', { class: 'ef-uses' }, h('small', { class: 'muted' }, 'Kullanıldığı yerler:'),
          lines.slice(0, 12).map((l) => (l.url
            ? h('a', { class: 'chip-link', href: client.orgUrl(l.url), target: '_blank', rel: 'noopener', title: TYPE_LABELS[l.type] ?? l.type }, `${TYPE_LABELS[l.type] ?? l.type}: ${l.name}`)
            : h('span', { class: 'chip-link' }, `${TYPE_LABELS[l.type] ?? l.type}: ${l.name}`))))
        : '');
    }

    function renderFrames(host, frames, unloaded = false) {
      host.querySelector('.ef-body').replaceChildren(h('div', { class: 'ef-list' }, frames.map((f) => h('div', { class: 'ef-row ef-frame' },
        h('span', { class: 'ef-score' }, `${f.line}`),
        h('div', { class: 'ef-main' },
          h('div', { class: 'ef-head' }, h('strong', { class: 'mono' }, `${f.name}${f.method ? `.${f.method}` : ''}`),
            pill(TYPE_LABELS[f.kind] ?? f.kind, ''), h('span', { class: 'muted small' }, `satır ${f.line}, sütun ${f.column}`)),
          h('div', { class: 'row ef-actions' }, f.url ? link(f.url, 'Setup\'ta aç') : h('span', { class: 'muted small' }, unloaded ? 'Apex listesi alınamadı; bağlantı kurulamıyor' : 'Bu org\'da bulunamadı (paket ya da silinmiş sınıf)')))))));
    }

    function renderParsed(p) {
      const chips = [];
      for (const c of p.codes) chips.push(h('span', { class: 'ef-chip mono' }, c));
      for (const e of p.exceptions) chips.push(h('span', { class: 'ef-chip mono' }, e));
      for (const f of p.fields) chips.push(h('span', { class: 'ef-chip', title: 'Hatanın gösterildiği alan' }, `alan: ${f}`));
      for (const f of p.flowNames) chips.push(h('a', { class: 'ef-chip', href: `#/flowErrors?q=${encodeURIComponent(f)}`, title: 'Flow Hataları modülünde ara' }, `flow: ${f}`));
      if (!chips.length && !p.hints.length && p.messages.length <= 1) { parsedHost.replaceChildren(); return; }
      parsedHost.replaceChildren(h('section', { class: 'card card-pad stack ef-parsed-card' },
        h('div', { class: 'row' }, h('strong', { class: 'small' }, 'Mesajdan çıkarılanlar'), chips),
        p.messages.length ? h('div', { class: 'ef-msgs' }, h('small', { class: 'muted' }, 'Aranan metin(ler):'), p.messages.slice(0, 6).map((m) => h('code', { class: 'small' }, m))) : '',
        p.hints.map((x) => h('div', { class: 'callout ef-hint' }, icon('alert', 16), h('div', {}, x.code ? h('strong', { class: 'mono' }, `${x.code}: `) : '', x.text)))));
    }

    if (input.value.trim()) run();
    else input.focus();
    return () => { seq++; };
  },
};
