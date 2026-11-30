import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, toggle, combobox, errorBox, emptyState, loading, pill, stat, drawer, toast, downloadText, envOf, envBadge, orgSelect } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { fold } from '../content/panelData.js';
import {
  DEFAULT_LIMIT, MAX_ROOTS, MAX_DEPTH, DEFAULT_CAP, DEFAULT_MODES, MASK_LABELS, childRelationships, parentFields, includeParent,
  treeObjects, fieldPlan, maskPlan, isSpecialObject, mapKeyOf, maskSummary, resultsCsv, checkClause, isSafeTarget, buildPlan,
} from '../lib/seed.js';
import {
  countRoots, collect, resolveTarget, automationSummary, executeSeed, rollbackRun, loadRuns, saveRun, removeRun,
  loadRecipes, saveRecipe, deleteRecipe,
} from '../lib/seedRun.js';
import { t, tk, locale } from '../i18n/index.js';

// Sandbox Seed is İstisna 8 to the read-only rule: it writes records, but only into a
// sandbox / Developer Edition target (checked again in lib/seedRun.js before each write).
// The source org is only read.

const fmt = (n) => Number(n ?? 0).toLocaleString(locale());
const VIA = { username: tk('Kullanıcı adı'), email: tk('E-posta'), fallback: tk('Çalıştıran kullanıcı') };
const LEVEL = { block: 'danger', warn: 'warn', info: '' };
const emptyConfig = () => ({ version: 1, root: { sobject: '', where: '', orderBy: '', limit: DEFAULT_LIMIT }, children: [], parents: {}, modes: {}, masks: {} });

export default {
  id: 'seed',
  title: tk('Sandbox Seed'),
  icon: 'cloud',
  description: tk('Canlıdaki belirli kayıtları alt kayıtlarıyla birlikte sandbox\'a kopyalayın; maskeleme, kuru çalıştırma, geri alma.'),
  async mount(el, ctx) {
    const orgs = await ctx.loadOrgs();
    const p = ctx.params;
    const safe = (o) => isSafeTarget(o?.org);
    const state = {
      source: orgs.some((o) => o.apiHost === p.get('src')) ? p.get('src') : ctx.session.apiHost,
      target: p.get('tgt') ?? '',
      config: emptyConfig(),
      global: null,
      relFilter: {},
      dry: null,
      busy: false,
    };
    if (!orgs.some((o) => o.apiHost === state.target)) {
      state.target = (orgs.find((o) => o.apiHost !== state.source && safe(o)) ?? orgs.find(safe) ?? orgs.find((o) => o.apiHost !== state.source) ?? orgs[0])?.apiHost ?? '';
    }
    const orgOf = (host) => orgs.find((o) => o.apiHost === host);
    const nameOf = (host) => orgOf(host)?.org?.Name ?? host;
    const src = () => ctx.clientFor(state.source);
    const tgt = () => ctx.clientFor(state.target);
    let alive = true;

    const orgHost = h('div', {});
    const recipeHost = h('div', { class: 'row' });
    const rootHost = h('div', {});
    const relHost = h('div', {});
    const parentHost = h('div', {});
    const modeHost = h('div', {});
    const maskHost = h('div', {});
    const planHost = h('div', {});
    const runsHost = h('div', {});
    const countPill = h('span', {});
    const dryBtn = button(t('Kuru çalıştırma'), { kind: 'primary', iconName: 'play', onClick: () => dryRun() });

    el.append(h('div', { class: 'stack seed' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('1. Kaynak ve hedef')), recipeHost),
        h('div', { class: 'card-pad' }, orgHost)),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('2. Kök kayıtlar')), countPill),
        h('div', { class: 'card-pad' }, rootHost)),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('3. Alt kayıtlar')), h('span', { class: 'muted small' }, t('En fazla {n} seviye; her ilişki için ek WHERE ve üst sınır.', { n: MAX_DEPTH }))),
        h('div', { class: 'card-pad' }, relHost)),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('4. Üst kayıtlar ve eşleme')), h('span', { class: 'muted small' }, t('Kullanıcı, kayıt tipi ve kuyruklar hedefte her zaman eşlenir.'))),
        h('div', { class: 'card-pad stack' }, parentHost, modeHost)),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('5. Maskeleme')), h('span', { class: 'muted small' }, t('Aynı kaynak değer her zaman aynı maskeye dönüşür.'))),
        h('div', { class: 'card-pad' }, maskHost)),
      h('div', { class: 'row' }, dryBtn, h('span', { class: 'muted small' }, t('Önce kuru çalıştırma: hiçbir şey yazılmaz, tam plan gösterilir.'))),
      planHost,
      runsHost));

    // --- Orgs -----------------------------------------------------------------------------
    function renderOrgs() {
      const tOrg = orgOf(state.target);
      const same = state.source === state.target;
      orgHost.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'seed-orgs' },
          h('div', { class: 'seed-org' }, h('span', { class: 'muted small' }, t('Kaynak (yalnızca okunur)')),
            h('div', { class: 'row nowrap' }, orgSelect(orgs, state.source, (v) => { state.source = v; onOrgsChanged(true); }), envBadge(orgOf(state.source)?.org))),
          h('span', { class: 'seed-arrow' }, icon('chevron', 18)),
          h('div', { class: 'seed-org' }, h('span', { class: 'muted small' }, t('Hedef (sandbox / Developer Edition)')),
            h('div', { class: 'row nowrap' }, orgSelect(orgs, state.target, (v) => { state.target = v; onOrgsChanged(false); }), envBadge(tOrg?.org)))),
        !safe(tOrg) ? h('div', { class: 'callout danger' }, h('strong', {}, envOf(tOrg?.org) === 'prod' ? t('Hedef production. ') : t('Hedef org türü bilinmiyor. ')),
          t('Sandbox Seed yalnızca sandbox veya Developer Edition org\'a yazar; kuru çalıştırma yapılabilir, kopyalama kapalı.')) : '',
        same && safe(tOrg) ? h('div', { class: 'callout' }, h('strong', {}, t('Aynı org: ')), t('derin kopya yapılır. Kopyalanmayan kayıtlara giden lookup\'lar orijinal kayıtları göstermeye devam eder.')) : ''));
    }

    async function onOrgsChanged(sourceChanged) {
      ctx.setParams?.({ src: state.source, tgt: state.target });
      state.dry = null;
      planHost.replaceChildren();
      renderOrgs();
      renderRuns();
      if (sourceChanged) {
        state.global = null;
        await loadGlobal();
        renderAll();
      }
    }

    // --- Recipes ----------------------------------------------------------------------------
    function renderRecipes() {
      const all = loadRecipes();
      const names = Object.keys(all).sort((a, b) => a.localeCompare(b, locale()));
      const sel = h('select', { class: 'select', 'aria-label': t('Tarif') }, h('option', { value: '' }, names.length ? t('Tarif seç…') : t('Kayıtlı tarif yok')), names.map((n) => h('option', { value: n }, n)));
      const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
      fileInput.addEventListener('change', async () => {
        try {
          const cfg = JSON.parse(await fileInput.files[0].text());
          applyConfig(cfg.config ?? cfg);
          toast(t('Tarif içe aktarıldı'));
        } catch (err) { toast(t('Geçersiz tarif: {error}', { error: err.message }), 'error'); }
        fileInput.value = '';
      });
      recipeHost.replaceChildren(
        sel,
        button(t('Yükle'), { iconName: 'download', onClick: () => { if (sel.value && all[sel.value]) { applyConfig(all[sel.value]); toast(t('"{name}" yüklendi', { name: sel.value })); } } }),
        button(t('Kaydet'), { iconName: 'check', onClick: () => {
          const name = window.prompt(t('Tarif adı'), sel.value || state.config.root.sobject);
          if (!name) return;
          toast(saveRecipe(name.trim(), state.config) ? t('Tarif kaydedildi') : t('Kaydedilemedi (tarayıcı depolaması kapalı)'), 'ok');
          renderRecipes();
        } }),
        button('', { iconName: 'trash', title: t('Seçili tarifi sil'), onClick: () => { if (sel.value && window.confirm(t('"{name}" silinsin mi?', { name: sel.value }))) { deleteRecipe(sel.value); renderRecipes(); } } }),
        button(t('Dışa aktar'), { iconName: 'download', onClick: () => downloadText(t('seed-tarif-{name}.json', { name: state.config.root.sobject || t('yeni') }), JSON.stringify(state.config, null, 2), 'application/json') }),
        button(t('İçe aktar'), { iconName: 'upload', onClick: () => fileInput.click() }), fileInput);
    }

    function applyConfig(cfg) {
      if (!cfg?.root) throw new Error(t('root eksik'));
      state.config = { ...emptyConfig(), ...cfg, root: { ...emptyConfig().root, ...cfg.root } };
      state.dry = null;
      planHost.replaceChildren();
      renderAll();
    }

    // --- Root ---------------------------------------------------------------------------------
    async function loadGlobal() {
      rootHost.replaceChildren(loading(t('Nesneler alınıyor…')));
      try {
        const list = await src().describeGlobal();
        state.global = new Map(list.map((g) => [g.name, g]));
      } catch (err) {
        rootHost.replaceChildren(errorBox(err, () => loadGlobal().then(renderAll)));
      }
    }

    function renderRoot() {
      if (!state.global) return;
      const r = state.config.root;
      const standard = t('Standart nesneler');
      const items = [...state.global.values()].filter((g) => g.queryable && g.createable && !isSpecialObject(g.name) && !/__(e|mdt|x|b|hd|Share|History|Feed)$|ChangeEvent$/.test(g.name))
        .map((g) => ({ value: g.name, label: g.label, sub: g.name, group: g.custom ? t('Özel nesneler') : standard }))
        .sort((a, b) => (a.group === b.group ? a.label.localeCompare(b.label, locale()) : a.group === standard ? -1 : 1));
      const where = h('textarea', { class: 'code seed-where', spellcheck: false, placeholder: t('Örn. Type = \'Customer\' AND CreatedDate = LAST_N_DAYS:30'), 'aria-label': 'WHERE' });
      where.value = r.where ?? '';
      where.addEventListener('input', () => { r.where = where.value; countPill.replaceChildren(); });
      const order = h('input', { class: 'input', type: 'text', placeholder: t('Örn. CreatedDate DESC'), value: r.orderBy ?? '', 'aria-label': 'ORDER BY' });
      order.addEventListener('input', () => { r.orderBy = order.value; });
      const limit = h('input', { class: 'input seed-num', type: 'number', min: 1, max: MAX_ROOTS, value: String(r.limit ?? DEFAULT_LIMIT), 'aria-label': 'LIMIT' });
      limit.addEventListener('input', () => { r.limit = Math.min(MAX_ROOTS, Math.max(1, Number(limit.value) || DEFAULT_LIMIT)); });
      rootHost.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'row' },
          h('label', { class: 'seed-field grow' }, h('span', { class: 'muted small' }, t('Nesne')),
            combobox({ items, value: r.sobject, placeholder: t('Nesne seç…'), onSelect: (it) => selectRoot(it.value) }))),
        h('label', { class: 'seed-field' }, h('span', { class: 'muted small' }, 'WHERE'), where),
        h('div', { class: 'row' },
          h('label', { class: 'seed-field grow' }, h('span', { class: 'muted small' }, 'ORDER BY'), order),
          h('label', { class: 'seed-field' }, h('span', { class: 'muted small' }, t('LIMIT (en fazla {n})', { n: MAX_ROOTS })), limit),
          h('span', { class: 'spacer' }),
          button(t('Kaç kayıt?'), { iconName: 'search', disabled: !r.sobject, onClick: () => count() }))));
    }

    async function count() {
      const r = state.config.root;
      countPill.replaceChildren(loading(t('Sayılıyor…')));
      try {
        const n = await countRoots(src(), r);
        countPill.replaceChildren(pill(n > r.limit ? t('{n} kayıt eşleşiyor · ilk {limit} alınır', { n: fmt(n), limit: fmt(r.limit) }) : t('{n} kayıt eşleşiyor', { n: fmt(n) }), n ? 'info' : 'warn'));
      } catch (err) {
        countPill.replaceChildren(pill(err.message, 'danger'));
      }
    }

    async function selectRoot(name) {
      if (state.config.root.sobject === name) return;
      state.config = { ...emptyConfig(), root: { ...state.config.root, sobject: name, where: '', orderBy: '' } };
      state.dry = null;
      planHost.replaceChildren();
      countPill.replaceChildren();
      renderAll();
    }

    // --- Describes ----------------------------------------------------------------------------
    const describes = new Map();
    async function describe(name) {
      const key = `${state.source}:${name}`;
      if (!describes.has(key)) describes.set(key, await src().describe(name));
      return describes.get(key);
    }
    const described = (name) => describes.get(`${state.source}:${name}`);
    async function ensureDescribes() {
      const names = [...treeObjects(state.config)];
      await Promise.all(names.map((n) => describe(n).catch(() => null)));
      // Parent objects of included relationships (for the eşle / kopyala section).
      const refs = new Set();
      for (const n of names) for (const f of parentFields(described(n) ?? { fields: [] })) {
        if (f.special) continue;
        const on = includeParent(state.config, n, { name: f.field, referenceTo: f.referenceTo, type: 'reference', nillable: !f.required, relationshipOrder: f.masterDetail ? 0 : null });
        for (const o of f.referenceTo) if ((on || DEFAULT_MODES[o]) && state.global?.has(o) && !isSpecialObject(o)) refs.add(o);
      }
      await Promise.all([...refs].map((n) => describe(n).catch(() => null)));
      return refs;
    }

    // --- Children ---------------------------------------------------------------------------
    function relLevel(parentObj, nodes, depth, key) {
      const d = described(parentObj);
      if (!d) return loading();
      const rels = childRelationships(d, state.global);
      const chosen = new Set(nodes.map((n) => `${n.sobject}.${n.field}`));
      const search = h('input', { class: 'input', type: 'search', placeholder: t('{object} alt ilişkilerinde ara ({n})', { object: parentObj, n: rels.length }), value: state.relFilter[key] ?? '', 'aria-label': t('İlişki ara') });
      const list = h('div', { class: 'seed-rels' });
      const renderList = () => {
        const qq = fold(search.value);
        const shown = rels.filter((r) => !chosen.has(`${r.sobject}.${r.field}`) && (!qq || fold(`${r.relationshipName} ${r.sobject} ${r.field}`).includes(qq)));
        list.replaceChildren(...shown.slice(0, 24).map((r) => h('button', {
          type: 'button', class: 'chip', title: `${r.sobject}.${r.field}`,
          onclick: async () => {
            nodes.push({ sobject: r.sobject, field: r.field, relationshipName: r.relationshipName, where: '', cap: DEFAULT_CAP, children: [] });
            await describe(r.sobject).catch(() => null);
            renderAll();
          },
        }, icon('plus', 12), ` ${r.relationshipName}`, h('small', { class: 'muted' }, ` ${r.sobject}`))),
        shown.length > 24 ? h('span', { class: 'muted small' }, t('+{n} ilişki daha; aramayı daraltın.', { n: shown.length - 24 })) : '',
        !shown.length ? h('span', { class: 'muted small' }, t('Eklenebilecek ilişki yok.')) : '');
      };
      search.addEventListener('input', () => { state.relFilter[key] = search.value; renderList(); });
      renderList();
      return h('div', { class: 'seed-level' },
        nodes.map((n, i) => {
          const where = h('input', { class: 'input grow', type: 'text', value: n.where ?? '', placeholder: t('Ek WHERE (isteğe bağlı)'), 'aria-label': t('Ek WHERE') });
          where.addEventListener('input', () => { n.where = where.value; });
          const cap = h('input', { class: 'input seed-num', type: 'number', min: 1, value: String(n.cap ?? DEFAULT_CAP), 'aria-label': t('Üst sınır'), title: t('Bu ilişki için en fazla kayıt') });
          cap.addEventListener('input', () => { n.cap = Number(cap.value) || DEFAULT_CAP; });
          return h('div', { class: 'seed-node' },
            h('div', { class: 'row' },
              icon('chevron', 14), h('strong', {}, n.relationshipName), h('span', { class: 'muted small mono' }, `${n.sobject}.${n.field}`),
              h('span', { class: 'spacer' }),
              h('span', { class: 'muted small' }, t('en fazla')), cap,
              button('', { iconName: 'close', title: t('İlişkiyi çıkar'), onClick: () => { nodes.splice(i, 1); renderAll(); } })),
            h('div', { class: 'row' }, where),
            depth < MAX_DEPTH ? relLevel(n.sobject, n.children ??= [], depth + 1, `${key}/${n.relationshipName}`) : '');
        }),
        depth === 1 ? h('div', { class: 'seed-add' }, search, list)
          : h('details', { class: 'seed-add', open: Boolean(state.relFilter[key]) || undefined }, h('summary', { class: 'muted small' }, t('{object} altına ilişki ekle', { object: parentObj })), search, list));
    }

    function renderRelations() {
      const root = state.config.root.sobject;
      if (!root) { relHost.replaceChildren(h('p', { class: 'muted' }, t('Önce kök nesneyi seçin.'))); return; }
      relHost.replaceChildren(relLevel(root, state.config.children, 1, 'root'));
    }

    // --- Parents / modes ------------------------------------------------------------------------
    function renderParents(refs) {
      const rows = [];
      for (const o of treeObjects(state.config)) {
        for (const f of parentFields(described(o) ?? { fields: [] })) if (!f.special) rows.push(f);
      }
      if (!rows.length) { parentHost.replaceChildren(h('p', { class: 'muted' }, t('Seçilen nesnelerde lookup yok.'))); return; }
      parentHost.replaceChildren(h('div', { class: 'stack' },
        h('p', { class: 'muted small' }, t('Seçili kayıtların gösterdiği üst kayıtlar kopyalansın mı? Master-detail ve zorunlu lookup\'lar varsayılan olarak açık. Kapalıysa ve kayıt kopyada yoksa alan boş bırakılır.')),
        dataTable({
          rows,
          pageSize: 80,
          columns: [
            { key: 'field', label: t('Alan'), value: (r) => `${r.sobject}.${r.field}`, render: (r) => h('span', { class: 'mono small' }, `${r.sobject}.${r.field}`) },
            { key: 'to', label: t('Hedef nesne'), value: (r) => r.referenceTo.join(', '), render: (r) => r.referenceTo.join(', ') },
            { key: 'kind', label: t('Tür'), value: (r) => (r.masterDetail ? 'Master-detail' : r.required ? t('Zorunlu') : t('İsteğe bağlı')), render: (r) => pill(r.masterDetail ? 'Master-detail' : r.required ? t('Zorunlu') : t('İsteğe bağlı'), r.masterDetail || r.required ? 'warn' : '') },
            { key: 'on', label: t('Üst kaydı kopyala'), render: (r) => {
              const k = `${r.sobject}.${r.field}`;
              const on = typeof state.config.parents[k] === 'boolean' ? state.config.parents[k] : r.defaultInclude;
              return toggle('', on, (v) => { state.config.parents[k] = v; renderModes(); });
            } },
          ],
        })));
      renderModes(refs);
    }

    async function renderModes(refsIn) {
      const refs = refsIn ?? await ensureDescribes();
      const tree = treeObjects(state.config);
      const objs = [...refs].filter((o) => !tree.has(o)).sort();
      if (!objs.length) { modeHost.replaceChildren(); return; }
      modeHost.replaceChildren(h('div', { class: 'stack' },
        h('h4', { class: 'seed-sub' }, t('Referans verisi: eşle veya kopyala')),
        h('p', { class: 'muted small' }, t('Eşle: hedefte seçilen anahtarla bulunur, kopyalanmaz (Partial sandbox\'taki ürün, fiyat listesi gibi kayıtlar tekrar oluşmaz). Kopyala: üst kayıt olarak eklenir.')),
        h('div', { class: 'seed-modes' }, objs.map((o) => {
          const d = described(o);
          const createable = state.global.get(o)?.createable;
          const cur = state.config.modes[o] ?? {};
          const mode = cur.mode ?? DEFAULT_MODES[o]?.mode ?? (createable ? 'copy' : 'map');
          const keys = mapKeyOf(state.config, o, d);
          const keyOptions = [...new Set([keys.join('+'), ...(d?.fields ?? []).filter((f) => f.externalId || f.name === 'Name' || f.name === 'DeveloperName' || f.name === 'ProductCode').map((f) => f.name)])];
          return h('div', { class: 'seed-mode' },
            h('strong', {}, o),
            h('select', { class: 'select', 'aria-label': t('{object} modu', { object: o }), disabled: !createable, onchange: (e) => { state.config.modes[o] = { ...cur, mode: e.target.value }; renderModes(); } },
              h('option', { value: 'map', selected: mode === 'map' }, t('Eşle')), h('option', { value: 'copy', selected: mode === 'copy' }, t('Kopyala'))),
            mode === 'map' ? h('select', { class: 'select', 'aria-label': t('{object} anahtarı', { object: o }), onchange: (e) => { state.config.modes[o] = { mode, key: e.target.value.split('+') }; } },
              keyOptions.map((k) => h('option', { value: k, selected: k === keys.join('+') }, t('anahtar: {key}', { key: k })))) : '',
            o === 'Pricebook2' && mode === 'map' ? h('span', { class: 'muted small' }, t('Standart fiyat listesi IsStandard ile')) : '');
        }))));
    }

    // --- Masks ------------------------------------------------------------------------------------
    function renderMasks() {
      const blocks = [];
      for (const o of treeObjects(state.config)) {
        const d = described(o);
        if (!d) continue;
        const masks = maskPlan(state.config, o, fieldPlan(d).fields);
        if (!masks.length) continue;
        blocks.push(h('div', { class: 'seed-maskobj' }, h('strong', {}, o),
          h('div', { class: 'seed-masks' }, masks.map((m) => h('div', { class: 'seed-mask' },
            toggle(m.label, m.on, (v) => { state.config.masks[`${o}.${m.field}`] = v; }),
            h('span', { class: 'muted small mono' }, m.field), pill(MASK_LABELS[m.kind] ? t(MASK_LABELS[m.kind]) : m.kind))))));
      }
      maskHost.replaceChildren(...(blocks.length ? blocks : [h('p', { class: 'muted' }, t('Maskelenecek kişisel veri alanı bulunmadı.'))]));
    }

    async function renderAll() {
      renderRoot();
      renderRecipes();
      const r = state.config.root.sobject;
      dryBtn.disabled = !r;
      if (!r || !state.global) { renderRelations(); parentHost.replaceChildren(); modeHost.replaceChildren(); maskHost.replaceChildren(h('p', { class: 'muted' }, t('Önce kök nesneyi seçin.'))); return; }
      relHost.replaceChildren(loading(t('İlişkiler alınıyor…')));
      try {
        const refs = await ensureDescribes();
        if (!alive) return;
        renderRelations();
        renderParents(refs);
        renderMasks();
      } catch (err) {
        relHost.replaceChildren(errorBox(err));
      }
    }

    // --- Dry run -----------------------------------------------------------------------------------
    async function dryRun() {
      if (state.busy) return;
      const config = structuredClone(state.config);
      try { checkClause(config.root.where); checkClause(config.root.orderBy, 'ORDER BY'); } catch (err) { toast(err.message, 'error'); return; }
      state.busy = true;
      dryBtn.disabled = true;
      const label = h('span', {}, t('Başlatılıyor…'));
      planHost.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'card-pad' }, h('div', { class: 'loading' }, h('span', { class: 'spinner' }), label))));
      try {
        const progress = (text) => (label.textContent = text);
        const data = await collect(src(), config, { onProgress: progress });
        progress(t('Hedef org\'da eşleme yapılıyor…'));
        const mapping = await resolveTarget(tgt(), data, config, { onProgress: progress });
        const plan = buildPlan(config, data, mapping);
        progress(t('Hedefte çalışacak otomasyonlar okunuyor…'));
        const auto = await automationSummary(tgt(), plan.order);
        if (!alive) return;
        state.dry = { config, data, mapping, plan, auto, source: state.source, target: state.target };
        renderPlan();
      } catch (err) {
        planHost.replaceChildren(errorBox(err, () => dryRun()));
      } finally {
        state.busy = false;
        dryBtn.disabled = false;
      }
    }

    function renderPlan() {
      const { data, mapping, plan, auto, target, source } = state.dry;
      const blocks = plan.issues.filter((i) => i.level === 'block');
      const tOrg = orgOf(target);
      const canRun = safe(tOrg) && plan.total > 0;
      const autoCount = auto.reduce((n, a) => n + a.items.length, 0);
      const objRows = plan.objects.map((o, i) => ({ ...o, step: i + 1 }));
      planHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, t('Plan (kuru çalıştırma)')),
          h('div', { class: 'row' },
            button(t('Planı indir'), { iconName: 'download', onClick: () => downloadText(`seed-plan-${stamp()}.json`, JSON.stringify(planJson(), null, 2), 'application/json') }),
            button(t('Hedefe kopyala: {n} kayıt', { n: fmt(plan.total) }), { kind: 'primary', iconName: 'upload', disabled: !canRun, onClick: () => confirmRun() }))),
        h('div', { class: 'card-pad stack' },
          h('div', { class: 'row small' }, h('strong', {}, nameOf(source)), envBadge(orgOf(source)?.org), icon('chevron', 14), h('strong', {}, nameOf(target)), envBadge(tOrg?.org)),
          h('div', { class: 'stats' },
            stat(fmt(plan.total), t('kayıt kopyalanacak')),
            stat(fmt(plan.objects.length), t('nesne')),
            stat(fmt(mapping.userStats.username + mapping.userStats.email), t('kullanıcı eşlendi'), { tone: 'ok' }),
            stat(fmt(mapping.userStats.fallback), t('kullanıcı yedeğe düştü'), { tone: mapping.userStats.fallback ? 'warn' : '' }),
            stat(fmt(blocks.length), t('engelleyen sorun'), { tone: blocks.length ? 'danger' : '' }),
            stat(fmt(autoCount), t('otomasyon çalışacak'), { tone: autoCount ? 'warn' : '' })),
          h('div', { class: 'seed-tree' }, data.nodes.map((n) => h('div', { class: `seed-tree-row d${n.depth}` },
            h('span', {}, n.depth ? '└ ' : '', h('strong', {}, n.label), n.field ? h('span', { class: 'muted small mono' }, ` ${n.sobject}.${n.field}`) : ''),
            pill(fmt(n.count), n.count ? 'info' : ''), n.capped ? pill(t('sınıra ulaştı'), 'warn') : ''))),
          plan.issues.length ? h('div', { class: 'stack seed-issues' }, plan.issues.slice(0, 40).map((i) => h('div', { class: `callout ${LEVEL[i.level]}` },
            icon(i.level === 'info' ? 'filter' : 'alert', 16), h('span', {}, i.message)))) : h('div', { class: 'callout' }, icon('check', 16), t(' Engelleyen sorun yok.')),
          h('h4', { class: 'seed-sub' }, t('Nesneler (ekleme sırası)')),
          dataTable({
            rows: objRows,
            columns: [
              { key: 'step', label: t('Sıra'), num: true },
              { key: 'sobject', label: t('Nesne') },
              { key: 'count', label: t('Kayıt'), num: true, render: (r) => fmt(r.count) },
              { key: 'fields', label: t('Alan'), num: true, value: (r) => r.fields.length, render: (r) => r.fields.length },
              { key: 'masks', label: t('Maskelenen'), value: (r) => r.masks.filter((m) => m.on).map((m) => m.field).join(', '), render: (r) => r.masks.filter((m) => m.on).map((m) => m.field).join(', '), class: 'small' },
              { key: 'deferred', label: t('2. geçiş'), value: (r) => r.deferred.join(', '), render: (r) => r.deferred.join(', '), class: 'small mono' },
              { key: 'dropped', label: t('Düşen alanlar'), value: (r) => r.dropped.map((d) => `${d.name} (${d.reason})`).join(', '), render: (r) => r.dropped.map((d) => `${d.name} (${d.reason})`).join(', '), class: 'small' },
              { key: 'blocked', label: t('Engelli'), num: true, render: (r) => (r.blocked ? pill(fmt(r.blocked), 'danger') : '0') },
            ],
          }),
          h('h4', { class: 'seed-sub' }, t('Eşleme')),
          h('dl', { class: 'kv seed-kv' },
            h('dt', {}, t('Kullanıcılar')), h('dd', {}, t('{username} kullanıcı adıyla, {email} e-postayla, {fallback} yedek', { username: fmt(mapping.userStats.username), email: fmt(mapping.userStats.email), fallback: fmt(mapping.userStats.fallback) })),
            h('dt', {}, t('Sandbox eki')), h('dd', { class: 'mono' }, mapping.suffix ? `.${mapping.suffix}` : '—'),
            h('dt', {}, t('Yedek kullanıcı')), h('dd', {}, mapping.runningUser ? `${mapping.runningUser.Name} (${mapping.runningUser.Username})` : '—'),
            h('dt', {}, t('Eşlenemeyen')), h('dd', {}, Object.keys(mapping.unmatched).length ? Object.entries(mapping.unmatched).map(([o, n]) => `${o}: ${n}`).join(', ') : '—')),
          mapping.fallbacks.length ? h('details', {}, h('summary', {}, t('Yedeğe düşen kullanıcılar ({n})', { n: mapping.fallbacks.length })),
            h('ul', { class: 'small' }, mapping.fallbacks.map((u) => h('li', {}, `${u.name ?? ''} · ${u.username}`)))) : '',
          h('h4', { class: 'seed-sub' }, t('Neler çalışır? (hedefte ekleme)')),
          autoCount ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('Bu otomasyonlar kopyalanan her kayıt için çalışır: e-posta gönderebilir, kayıt oluşturabilir veya ekleme hatasına yol açabilir.'))) : '',
          h('div', { class: 'seed-auto' }, auto.map((a) => h('div', {},
            h('strong', {}, a.sobject), ' ', pill(fmt(a.items.length), a.items.length ? 'warn' : ''),
            a.items.length ? h('ul', { class: 'small' }, a.items.slice(0, 15).map((i) => h('li', {}, h('span', { class: 'muted' }, `${i.step}: `), i.name)), a.items.length > 15 ? h('li', { class: 'muted' }, `+${a.items.length - 15}`) : '') : '',
            a.warnings.length ? h('p', { class: 'muted small' }, a.warnings.join(' · ')) : ''))))));
    }

    const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    function planJson() {
      const { config, plan, mapping, source, target } = state.dry;
      return {
        source, target, config,
        objects: plan.objects.map((o) => ({ sobject: o.sobject, count: o.count, fields: o.fields.map((f) => f.name), dropped: o.dropped, masks: o.masks.filter((m) => m.on).map((m) => m.field), deferred: o.deferred, nulled: o.nulled, blocked: o.blocked })),
        issues: plan.issues, users: mapping.userStats, suffix: mapping.suffix, unmatched: mapping.unmatched,
      };
    }

    // --- Run ----------------------------------------------------------------------------------------
    function confirmRun() {
      const { plan, auto, source, target } = state.dry;
      const blocks = plan.issues.filter((i) => i.level === 'block').length;
      const masks = maskSummary(plan);
      const go = button(t('Kopyala: {n} kayıt', { n: fmt(plan.total) }), { kind: 'primary', iconName: 'upload', onClick: () => { panel.close(); start(); } });
      const panel = drawer(t('Sandbox Seed\'i onayla'), `${nameOf(source)} → ${nameOf(target)}`, h('div', { class: 'stack' },
        h('div', { class: 'card card-pad' }, h('dl', { class: 'kv' },
          h('dt', {}, t('Kaynak')), h('dd', {}, h('strong', {}, nameOf(source)), envBadge(orgOf(source)?.org), h('span', { class: 'muted small' }, t('yalnızca okunur'))),
          h('dt', {}, t('Hedef')), h('dd', {}, h('strong', {}, nameOf(target)), envBadge(orgOf(target)?.org)),
          h('dt', {}, t('Kayıtlar')), h('dd', { class: 'seed-dd-list' }, plan.objects.map((o) => h('span', {}, `${o.sobject}: ${fmt(o.count)}`))),
          h('dt', {}, t('Maskeleme')), h('dd', { class: 'seed-dd-list small' }, masks.length ? masks.map((m) => h('span', {}, `${m.sobject}: ${m.fields.join(', ')}`)) : h('span', { class: 'muted' }, t('kapalı'))),
          h('dt', {}, t('Otomasyon')), h('dd', {}, t('{n} öğe çalışacak', { n: fmt(auto.reduce((n, a) => n + a.items.length, 0)) })))),
        blocks ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('{n} engelleyen sorun var; ilgili kayıtlar atlanır.', { n: blocks }))) : '',
        h('p', { class: 'muted small' }, t('Hedef türü yazmadan hemen önce tekrar kontrol edilir (production\'a yazılmaz). Hatalı kayıtlar diğerlerini durdurmaz; başarısız üst kaydın alt kayıtları atlanır. Oluşturulan kayıtlar "Geri al" için bu tarayıcıda saklanır.')),
        h('div', { class: 'row' }, go, button(t('Vazgeç'), { onClick: () => panel.close() }))));
    }

    async function start() {
      const dry = state.dry;
      const signal = { stopped: false };
      const bar = h('i', { style: 'width:0%' });
      const label = h('span', {}, t('Hedef org kontrol ediliyor…'));
      const stopBtn = button(t('Durdur'), { iconName: 'close', onClick: () => { signal.stopped = true; stopBtn.disabled = true; label.textContent = t('Durduruluyor…'); } });
      planHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Kopyalanıyor…')), stopBtn),
        h('div', { class: 'card-pad stack' }, h('div', { class: 'progress' }, bar), label)));
      state.busy = true;
      const orgId = orgOf(dry.target)?.org?.Id;
      let log = null;
      let error = null;
      try {
        log = await executeSeed(tgt(), dry.plan, dry.data, dry.mapping, {
          signal,
          meta: { source: nameOf(dry.source), sourceHost: dry.source, target: nameOf(dry.target), targetHost: dry.target, root: dry.config.root.sobject },
          onProgress: ({ sobject, done, total }) => {
            bar.style.width = `${Math.min(100, Math.round((done / Math.max(1, total)) * 100))}%`;
            label.textContent = `${sobject} · ${fmt(done)}/${fmt(total)}`;
          },
          onCreated: (l) => saveRun(l.targetOrgId ?? orgId, l),
        });
        saveRun(log.targetOrgId, log);
      } catch (err) {
        error = err;
      }
      state.busy = false;
      renderResult(log, error);
      renderRuns();
    }

    function renderResult(log, error) {
      if (!log) { planHost.replaceChildren(errorBox(error)); return; }
      const s = { ok: 0, error: 0, skipped: 0 };
      log.results.forEach((r) => (s[r.status] = (s[r.status] ?? 0) + 1));
      const bad = log.results.filter((r) => r.status !== 'ok');
      planHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Sonuç')),
          h('div', { class: 'row' },
            button(t('Sonuçları indir'), { iconName: 'download', onClick: () => downloadText(t('seed-sonuc-{date}.csv', { date: stamp() }), resultsCsv(log.results)) }),
            button(t('Çalıştırma kaydı (JSON)'), { iconName: 'download', onClick: () => downloadText(`seed-log-${log.id}.json`, JSON.stringify(log, null, 2), 'application/json') }),
            log.objects.length ? button(t('Geri al'), { kind: 'danger', iconName: 'history', onClick: () => confirmRollback(log) }) : '',
            button(t('Plana dön'), { iconName: 'back', onClick: () => (state.dry ? renderPlan() : planHost.replaceChildren()) }))),
        h('div', { class: 'card-pad stack' },
          error ? h('div', { class: 'callout danger' }, h('strong', {}, t('İşlem yarıda kaldı. ')), error.message) : '',
          log.stopped ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('Kullanıcı tarafından durduruldu.'))) : '',
          h('div', { class: 'stats' },
            stat(fmt(s.ok), t('oluşturuldu'), { tone: 'ok' }),
            stat(fmt(s.error), t('hatalı'), { tone: s.error ? 'danger' : '' }),
            stat(fmt(s.skipped), t('atlandı'), { tone: s.skipped ? 'warn' : '' }),
            stat(`${fmt(log.second.ok)}/${fmt(log.second.ok + log.second.error)}`, t('2. geçiş (lookup)'))),
          h('div', { class: 'seed-tree' }, log.objects.map((o) => h('div', { class: 'seed-tree-row' }, h('strong', {}, o.sobject), pill(t('{n} yeni', { n: fmt(o.ids.length) }), 'ok')))),
          bad.length ? dataTable({
            rows: bad,
            pageSize: 200,
            columns: [
              { key: 'sobject', label: t('Nesne') },
              { key: 'sourceId', label: t('Kaynak Id'), class: 'mono small' },
              { key: 'status', label: t('Sonuç'), render: (r) => pill(r.status === 'error' ? t('Hatalı') : t('Atlandı'), r.status === 'error' ? 'danger' : 'warn') },
              { key: 'message', label: t('Mesaj'), class: 'small' },
            ],
          }) : h('div', { class: 'callout' }, icon('check', 16), t(' Tüm kayıtlar oluşturuldu.')))));
      toast(error ? error.message : s.error ? t('{ok} kayıt oluşturuldu, {error} hatalı', { ok: fmt(s.ok), error: fmt(s.error) }) : t('{ok} kayıt oluşturuldu', { ok: fmt(s.ok) }), error || s.error ? 'error' : 'ok');
    }

    // --- Rollback -----------------------------------------------------------------------------------
    function renderRuns() {
      const tOrg = orgOf(state.target);
      const orgId = tOrg?.org?.Id;
      const runs = orgId ? loadRuns(orgId) : [];
      if (!runs.length) { runsHost.replaceChildren(); return; }
      runsHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Önceki çalıştırmalar · {org}', { org: nameOf(state.target) })), h('span', { class: 'muted small' }, t('Bu tarayıcıda saklanır; geri alma yalnızca oluşturulan kayıtları siler.'))),
        dataTable({
          rows: runs,
          columns: [
            { key: 'at', label: t('Tarih'), render: (r) => formatDate(r.at) },
            { key: 'source', label: t('Kaynak'), value: (r) => r.source ?? '', render: (r) => r.source ?? '' },
            { key: 'root', label: t('Kök'), value: (r) => r.root ?? '', render: (r) => r.root ?? '' },
            { key: 'objects', label: t('Oluşturulan'), value: (r) => r.objects.map((o) => `${o.sobject}: ${o.ids.length}`).join(', '), render: (r) => r.objects.map((o) => `${o.sobject}: ${o.ids.length}`).join(', '), class: 'small' },
            { key: 'act', label: '', render: (r) => h('div', { class: 'row nowrap' },
              button(t('Geri al'), { kind: 'danger', iconName: 'history', disabled: !r.objects.length, onClick: () => confirmRollback(r) }),
              button('', { iconName: 'download', title: 'JSON', onClick: () => downloadText(`seed-run-${r.id}.json`, JSON.stringify(r, null, 2), 'application/json') }),
              button('', { iconName: 'trash', title: t('Kaydı unut (kayıtlar silinmez)'), onClick: () => { removeRun(orgId, r.id); renderRuns(); } })) },
          ],
        })));
    }

    function confirmRollback(run) {
      const total = run.objects.reduce((n, o) => n + o.ids.length, 0);
      const go = button(t('Geri al: {n} kaydı sil', { n: fmt(total) }), { kind: 'danger', iconName: 'trash', onClick: () => { panel.close(); doRollback(run); } });
      const panel = drawer(t('Çalıştırmayı geri al'), `${run.targetName ?? run.target ?? ''} · ${formatDate(run.at)}`, h('div', { class: 'stack' },
        h('div', { class: 'callout danger' }, h('strong', {}, t('Silme. ')), t('Bu çalıştırmada oluşturulan kayıtlar, alt kayıtlardan başlanarak silinir (Geri Dönüşüm Kutusu\'na gider). Başka kayıtlara dokunulmaz.')),
        h('div', { class: 'card card-pad' }, h('dl', { class: 'kv' },
          h('dt', {}, t('Hedef')), h('dd', {}, run.targetName ?? run.target ?? ''),
          h('dt', {}, t('Sıra')), h('dd', { class: 'seed-dd-list' }, [...run.objects].reverse().map((o) => h('span', {}, `${o.sobject}: ${fmt(o.ids.length)}`))))),
        h('div', { class: 'row' }, go, button(t('Vazgeç'), { onClick: () => panel.close() }))));
    }

    async function doRollback(run) {
      const host = run.targetHost && orgOf(run.targetHost) ? run.targetHost : state.target;
      const client = ctx.clientFor(host);
      const label = h('span', {}, t('Hedef org kontrol ediliyor…'));
      planHost.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'card-pad' }, h('div', { class: 'loading' }, h('span', { class: 'spinner' }), label))));
      try {
        const res = await rollbackRun(client, run, { onProgress: (o) => (label.textContent = t('{object} siliniyor…', { object: o })) });
        const failedIds = new Set(res.failed.map((f) => f.id));
        if (!res.failed.length) removeRun(run.targetOrgId, run.id);
        else saveRun(run.targetOrgId, { ...run, objects: run.objects.map((o) => ({ ...o, ids: o.ids.filter((id) => failedIds.has(id)) })).filter((o) => o.ids.length) });
        planHost.replaceChildren(h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, t('Geri alındı')), button(t('Plana dön'), { iconName: 'back', onClick: () => (state.dry ? renderPlan() : planHost.replaceChildren()) })),
          h('div', { class: 'card-pad stack' },
            h('div', { class: 'stats' }, stat(fmt(res.deleted), t('silindi'), { tone: 'ok' }), stat(fmt(res.failed.length), t('silinemedi'), { tone: res.failed.length ? 'danger' : '' })),
            res.failed.length ? dataTable({ rows: res.failed, columns: [{ key: 'sobject', label: t('Nesne') }, { key: 'id', label: 'Id', class: 'mono small' }, { key: 'message', label: t('Mesaj'), class: 'small' }] }) : '')));
        toast(res.failed.length ? t('{n} kayıt silinemedi', { n: fmt(res.failed.length) }) : t('{n} kayıt silindi', { n: fmt(res.deleted) }), res.failed.length ? 'error' : 'ok');
      } catch (err) {
        planHost.replaceChildren(errorBox(err));
      }
      renderRuns();
    }

    // --- Boot ---------------------------------------------------------------------------------------
    const beforeUnload = (e) => { if (state.busy) e.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    renderOrgs();
    renderRecipes();
    renderRuns();
    if (!orgs.length) {
      el.replaceChildren(h('div', { class: 'card' }, emptyState('cloud', t('Org bulunamadı'), t('Kaynak ve hedef org\'a giriş yapın.'))));
      return undefined;
    }
    await loadGlobal();
    if (p.get('obj') && state.global?.has(p.get('obj'))) state.config.root.sobject = p.get('obj');
    renderAll();
    return () => { alive = false; window.removeEventListener('beforeunload', beforeUnload); };
  },
};
