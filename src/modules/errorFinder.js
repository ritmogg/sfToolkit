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
import { t, tk, fmtNumber } from '../i18n/index.js';

const n = (x) => fmtNumber(Number(x ?? 0));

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
    progress(t('Flow versiyonları okunuyor… {done} / {total}', { done: n(0), total: n(defs.length) }));
    const out = await mapLimit(defs, FLOW_FETCH_PARALLEL, async (d) => {
      try {
        return indexFlow(d, await client.getFlowMetadata(d.ActiveVersionId));
      } catch {
        failed++;
        return null;
      } finally {
        progress(t('Flow versiyonları okunuyor… {done} / {total}', { done: n(++done), total: n(defs.length) }));
      }
    });
    const flows = out.filter(Boolean);
    flows.failed = failed;
    return flows;
  },
  apex: async (client, progress) => {
    const pages = (msg) => (got, total) => progress(t(msg, { got: n(got), total: n(total) }));
    const classes = await client.query(APEX_CLASS_QUERY, { onPage: pages(tk('Apex sınıf gövdeleri alınıyor… {got} / {total}')) });
    const triggers = await client.query(APEX_TRIGGER_QUERY, { onPage: pages(tk('Trigger gövdeleri alınıyor… {got} / {total}')) });
    progress(t('Metinler taranıyor…'));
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
    const progress = (msg) => { entry.progress = msg; for (const l of entry.listeners) l(msg); };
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
  tk('FIELD_CUSTOM_VALIDATION_EXCEPTION, Vergi no zorunlu: [Tax_Number__c]'),
  'Insert failed. First exception on row 0; first error: …',
  'System.NullPointerException … Class.AccountService.run: line 42, column 1',
];

export default {
  id: 'errorFinder',
  title: tk('Hata Çözücü'),
  icon: 'search',
  description: tk('Kullanıcının gördüğü hata mesajı hangi validation rule, custom label, flow ya da Apex kodundan geliyor?'),
  mount(el, ctx) {
    const client = ctx.client;
    let seq = 0;
    const link = (path, label, title = t('Salesforce\'ta aç')) => (path
      ? h('a', { class: 'btn2 secondary ef-open', href: client.orgUrl(path), target: '_blank', rel: 'noopener', title }, icon('external', 14), h('span', {}, label))
      : '');

    const input = h('textarea', {
      class: 'code ef-input', rows: 6, spellcheck: 'false', 'aria-label': t('Hata mesajı'),
      placeholder: t('Kullanıcının gördüğü hata mesajını, e-postadaki flow hatasını ya da Apex yığın izini buraya yapıştırın…'),
      onkeydown: (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run(); } },
    });
    input.value = ctx.params.get('q') ?? '';
    const parsedHost = h('div', { class: 'ef-parsed' });
    const results = h('div', { class: 'stack ef-results' });

    el.append(h('div', { class: 'stack ef-page' },
      h('section', { class: 'card' },
        h('div', { class: 'card-pad stack ef-form' },
          h('p', { class: 'muted small' }, t('Mesaj; validation rule hata metinleri, custom label değerleri (çeviriler dahil), aktif flow\'ların Custom Error / ekran doğrulama mesajları ve Apex metinleriyle karşılaştırılır. {p0}, {!Alan} ve Apex birleştirmeleri joker kabul edilir. Salt-okunur.', { p0: '{0}' })),
          input,
          h('div', { class: 'row-between' },
            h('div', { class: 'row ef-examples' }, h('span', { class: 'muted small' }, t('Örnek:')), EXAMPLES.map((ex) => { const x = t(ex); return h('code', { class: 'small' }, x.length > 60 ? `${x.slice(0, 58)}…` : x); })),
            h('div', { class: 'row nowrap' },
              button(t('Yenile'), { iconName: 'history', title: t('Org verisini yeniden al (oturum önbelleğini temizler)'), onClick: () => { SESSION.delete(client.apiHost ?? 'org'); run(); } }),
              button(t('Ara'), { kind: 'primary', iconName: 'search', title: t('Ara (Ctrl/⌘+Enter)'), onClick: () => run() }))))),
      parsedHost,
      results));

    // --- Group cards --------------------------------------------------------------------------
    function group(id, iconName, title, subtitle) {
      const count = h('span', { class: 'ef-count muted small' });
      const body = h('div', { class: 'ef-body' }, loading(t('Bekliyor…')));
      const card = h('section', { class: 'card ef-group', 'data-group': id },
        h('div', { class: 'card-head' },
          h('h3', { class: 'row nowrap' }, icon(iconName, 16), title, count),
          subtitle ? h('span', { class: 'muted small' }, subtitle) : ''),
        body);
      return {
        card,
        progress: (msg) => body.replaceChildren(loading(msg)),
        error: (err, retry) => { count.textContent = ''; body.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, retry))); },
        show: (rows, emptyText, note) => {
          count.textContent = rows.length ? `· ${n(rows.length)}` : '';
          body.replaceChildren(note ?? '', rows.length ? h('div', { class: 'ef-list' }, rows) : h('p', { class: 'muted small card-pad ef-empty' }, emptyText));
        },
      };
    }

    const marked = (text, ranges) => h('div', { class: 'ef-text' },
      highlightSegments(text, ranges).map((s) => (s.hit ? h('mark', {}, s.text) : s.text)));
    const scoreBadge = (r) => h('span', { class: `ef-score ${scoreTone(r.score)}`, title: t('Eşleşme puanı: {score}/100', { score: r.score }) }, `${r.score}`);
    const kindPill = (kind) => pill(t(MATCH_KINDS[kind]?.label ?? kind), MATCH_KINDS[kind]?.tone ?? '');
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
        results.replaceChildren(emptyState('search', t('Aranacak mesaj yok'), t('Kullanıcının gördüğü hata metnini yapıştırıp "Ara"ya basın.')));
        return;
      }
      const q = p.messages;
      const vr = group('vr', 'fx', t('Validation rule\'lar'), 'ErrorMessage');
      const lb = group('labels', 'edit', t('Custom label\'lar'), t('Değer + çeviriler'));
      const fl = group('flows', 'flow', t('Flow\'lar'), t('Aktif versiyon: Custom Error, ekran doğrulaması'));
      const ap = group('apex', 'code', 'Apex', t('Sınıf ve trigger metinleri, Label.X referansları'));
      const dup = p.duplicate ? group('dup', 'filter', t('Aktif duplicate rule\'lar'), t('Uyarı metni API\'de yok')) : null;
      const frameHost = p.frames.length ? h('section', { class: 'card ef-group' },
        h('div', { class: 'card-head' }, h('h3', { class: 'row nowrap' }, icon('bug', 16), t('Yığın izi (stack trace)'))),
        h('div', { class: 'ef-body' }, loading(t('Apex sınıfları alınıyor…')))) : null;
      results.replaceChildren(...[frameHost, vr.card, lb.card, fl.card, ap.card, dup?.card].filter(Boolean));

      const alive = () => mine === seq;
      const guard = (g, source, render) => {
        const go = () => {
          g.progress(t('Alınıyor…'));
          return load(client, source, (msg) => alive() && g.progress(msg))
            .then((data) => alive() && render(data))
            .catch((err) => { if (alive()) g.error(err, go); });
        };
        return go();
      };

      guard(vr, 'vr', (rules) => vr.show(matchValidationRules(q, rules).map((r) => row(r,
        h('strong', { class: 'mono' }, r.name),
        h('span', { class: 'ef-meta' }, r.object ?? '', r.active ? '' : pill(t('Pasif'), 'warn'), r.field ? h('span', { class: 'muted small' }, t('alan: {field}', { field: r.field })) : ''),
        marked(r.text, r.ranges),
        h('div', { class: 'row ef-actions' }, link(r.url, t('Setup\'ta aç')), r.object ? h('a', { class: 'btn2 ghost', href: `#/formulas?obj=${encodeURIComponent(r.object)}` }, icon('fx', 14), h('span', {}, t('Formüller'))) : ''))),
      t('{n} validation rule içinde eşleşme yok. (Translation Workbench çevirileri API\'de yok.)', { n: n(rules.length) })));

      const labelsDone = load(client, 'labels').catch(() => []);
      guard(lb, 'labels', (labels) => {
        const hits = matchLabels(q, labels);
        lb.show(hits.map((r) => {
          const usage = h('div', { class: 'ef-usage' });
          if (r.score >= LABEL_REF_MIN_SCORE) labelUsage(r, usage);
          return row(r,
            h('strong', { class: 'mono' }, r.name),
            h('span', { class: 'ef-meta' }, r.language ? pill(r.master ? r.language : t('{lang} çevirisi', { lang: r.language }), '') : ''),
            marked(r.text, r.ranges),
            usage,
            h('div', { class: 'row ef-actions' }, link(r.url, t('Setup\'ta aç')),
              h('a', { class: 'btn2 ghost', href: `#/labels?q=${encodeURIComponent(r.name)}` }, icon('edit', 14), h('span', {}, t('Etiketler')))));
        }), t('{n} label içinde eşleşme yok.', { n: n(labels.length) }));
      });

      guard(fl, 'flows', async (flows) => {
        const labelHits = matchLabels(q, await labelsDone);
        if (!alive()) return;
        const hits = matchFlows(q, flows, labelHits);
        fl.show(hits.map((r) => row(r,
          h('strong', {}, r.label),
          h('span', { class: 'ef-meta mono muted small' }, r.name),
          ...r.hits.slice(0, 3).map((x) => h('div', { class: 'ef-sub' },
            h('small', { class: 'muted' }, x.kind === 'label' ? t('Label.{name} referansı', { name: x.labelName }) : `${x.msgKind === 'screenValidation' ? t('Ekran doğrulaması') : 'Custom Error'}: ${x.element}${x.field ? ` · ${t('alan {field}', { field: x.field })}` : ''}`),
            marked(x.text, x.ranges))),
          h('div', { class: 'row ef-actions' }, link(r.url, t('Flow Builder\'da aç')),
            h('a', { class: 'btn2 ghost', href: `#/flowErrors?q=${encodeURIComponent(r.name)}` }, icon('alert', 14), h('span', {}, t('Flow hataları')))))),
        t('{n} aktif flow içinde eşleşme yok.', { n: n(flows.length) }),
        flows.failed ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, t('{n} flow versiyonu okunamadı.', { n: n(flows.failed) })))) : null);
      });

      guard(ap, 'apex', async (apex) => {
        if (frameHost) renderFrames(frameHost, resolveFrames(p.frames, apex));
        const labelHits = matchLabels(q, await labelsDone);
        if (!alive()) return;
        const hits = matchApex(q, apex, labelHits);
        ap.show(hits.map((r) => row(r,
          h('strong', { class: 'mono' }, r.name),
          h('span', { class: 'ef-meta' }, pill(t(TYPE_LABELS[r.type] ?? r.type), ''), r.object ? h('span', { class: 'muted small' }, r.object) : ''),
          ...r.hits.slice(0, 3).map((x) => h('div', { class: 'ef-sub' },
            h('small', { class: 'muted' }, t('satır {n}', { n: x.lines ? x.lines.join(', ') : x.line }) + (x.context === 'addError' ? ' · addError()' : x.context === 'throw' ? ' · throw' : x.context === 'label' ? ` · ${t('label referansı')}` : '')),
            x.kind === 'label' ? h('div', { class: 'ef-text mono' }, x.text) : marked(x.text, x.ranges),
            x.snippet ? h('pre', { class: 'ef-snippet' }, x.snippet) : '')),
          h('div', { class: 'row ef-actions' }, link(r.url, t('Setup\'ta aç'))))),
        t('{n} Apex sınıf / trigger içinde eşleşme yok.', { n: n(apex.length) }));
      }).then(() => {
        if (frameHost && frameHost.querySelector('.loading')) renderFrames(frameHost, resolveFrames(p.frames, []), true);
      });

      if (dup) {
        guard(dup, 'dup', (rules) => dup.show(rules.map((r) => h('div', { class: 'ef-row' },
          h('span', { class: 'ef-score' }, '—'),
          h('div', { class: 'ef-main' },
            h('div', { class: 'ef-head' }, h('strong', {}, r.MasterLabel ?? r.DeveloperName), h('span', { class: 'muted small' }, r.SobjectType ?? '')),
            h('div', { class: 'row ef-actions' }, link(duplicateRuleUrl(r.Id), t('Setup\'ta aç')))))),
        t('Aktif duplicate rule yok.'),
        h('p', { class: 'muted small card-pad ef-note' }, t('Duplicate rule uyarı metni (alertText) yalnızca Metadata API\'de; mesajı bu kurallardan hangisinin verdiği burada eşleştirilemez.'))));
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
        ? h('div', { class: 'ef-uses' }, h('small', { class: 'muted' }, t('Kullanıldığı yerler:')),
          lines.slice(0, 12).map((l) => (l.url
            ? h('a', { class: 'chip-link', href: client.orgUrl(l.url), target: '_blank', rel: 'noopener', title: t(TYPE_LABELS[l.type] ?? l.type) }, `${t(TYPE_LABELS[l.type] ?? l.type)}: ${l.name}`)
            : h('span', { class: 'chip-link' }, `${t(TYPE_LABELS[l.type] ?? l.type)}: ${l.name}`))))
        : '');
    }

    function renderFrames(host, frames, unloaded = false) {
      host.querySelector('.ef-body').replaceChildren(h('div', { class: 'ef-list' }, frames.map((f) => h('div', { class: 'ef-row ef-frame' },
        h('span', { class: 'ef-score' }, `${f.line}`),
        h('div', { class: 'ef-main' },
          h('div', { class: 'ef-head' }, h('strong', { class: 'mono' }, `${f.name}${f.method ? `.${f.method}` : ''}`),
            pill(t(TYPE_LABELS[f.kind] ?? f.kind), ''), h('span', { class: 'muted small' }, t('satır {line}, sütun {column}', { line: f.line, column: f.column }))),
          h('div', { class: 'row ef-actions' }, f.url ? link(f.url, t('Setup\'ta aç')) : h('span', { class: 'muted small' }, unloaded ? t('Apex listesi alınamadı; bağlantı kurulamıyor') : t('Bu org\'da bulunamadı (paket ya da silinmiş sınıf)'))))))));
    }

    function renderParsed(p) {
      const chips = [];
      for (const c of p.codes) chips.push(h('span', { class: 'ef-chip mono' }, c));
      for (const e of p.exceptions) chips.push(h('span', { class: 'ef-chip mono' }, e));
      for (const f of p.fields) chips.push(h('span', { class: 'ef-chip', title: t('Hatanın gösterildiği alan') }, t('alan: {field}', { field: f })));
      for (const f of p.flowNames) chips.push(h('a', { class: 'ef-chip', href: `#/flowErrors?q=${encodeURIComponent(f)}`, title: t('Flow Hataları modülünde ara') }, `flow: ${f}`));
      if (!chips.length && !p.hints.length && p.messages.length <= 1) { parsedHost.replaceChildren(); return; }
      parsedHost.replaceChildren(h('section', { class: 'card card-pad stack ef-parsed-card' },
        h('div', { class: 'row' }, h('strong', { class: 'small' }, t('Mesajdan çıkarılanlar')), chips),
        p.messages.length ? h('div', { class: 'ef-msgs' }, h('small', { class: 'muted' }, t('Aranan metin(ler):')), p.messages.slice(0, 6).map((m) => h('code', { class: 'small' }, m))) : '',
        p.hints.map((x) => h('div', { class: 'callout ef-hint' }, icon('alert', 16), h('div', {}, x.code ? h('strong', { class: 'mono' }, `${x.code}: `) : '', t(x.text))))));
    }

    if (input.value.trim()) run();
    else input.focus();
    return () => { seq++; };
  },
};
