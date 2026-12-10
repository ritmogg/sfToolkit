import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, pill, stat, searchInput, segmented, downloadText, emptyState, envBadge, errorBox } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { mapLimit } from '../lib/sfApi.js';
import { toDelimited } from '../lib/records.js';
import { setupPath } from '../lib/dependencies.js';
import { parseSfHost } from '../lib/refreshCheck.js';
import { fold } from '../content/panelData.js';
import { t, tk, fmtNumber } from '../i18n/index.js';
import {
  LEVELS, SOURCES, SOURCE_IDS, sourceDef, parseTypes, FLOW_CAP, VR_CAP, FORMULA_OBJECT_CAP, CMDT_TYPE_CAP, SETTING_TYPE_CAP, RECORD_LIMIT, PARALLEL,
  APEX_CLASS_QUERY, APEX_TRIGGER_QUERY, VF_PAGE_QUERY, VF_COMPONENT_QUERY, LWC_QUERY, AURA_QUERY, FLOW_DEFS_QUERY, VR_LIST_QUERY,
  CUSTOM_FIELD_OBJECTS_QUERY, LABEL_QUERY, cmdtTypes, settingTypes, formulaObjects, describeFormulas, textFieldsQuery,
  prefixMap, scanCode, scanText, scanFlow, scanRecord, makeFindings, isTestClass, langOf, to18, MASTER_RECORD_TYPE,
  groupByObject, resolveFields, displayName, idQueries, rowsById, counterpartQueries, targetStatus, NATURAL_KEYS,
  buildRows, summarize, sortRows, csvRows, CSV_COLUMNS,
} from '../lib/hardcodedIds.js';

const n = (x) => fmtNumber(Number(x ?? 0));
const levelPill = (level) => pill(t(LEVELS[level]?.label ?? level), LEVELS[level]?.tone ?? '');
const setupPage = (section, id) => `/lightning/setup/${section}/page?address=${encodeURIComponent(`/${id}`)}`;
const LEVEL_FILTERS = [
  { value: 'all', label: tk('Tümü') },
  { value: 'fail', label: tk('Sorun') },
  { value: 'warn', label: tk('Dikkat') },
  { value: 'manual', label: tk('Elle kontrol') },
  { value: 'ok', label: tk('Zararsız') },
];

export default {
  id: 'hardcodedIds',
  title: tk('Sabit Id Taraması'),
  icon: 'search',
  description: tk("Apex, flow, formül, label ve custom metadata içinde gömülü kayıt Id'lerini bulur ve hedef org'da karşılığı olup olmadığını kontrol eder."),
  async mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const orgs = await ctx.loadOrgs();
    const others = orgs.filter((o) => o.apiHost !== ctx.session.apiHost);
    const state = {
      types: new Set(parseTypes(p.get('types'))),
      target: others.some((o) => o.apiHost === p.get('target')) ? p.get('target') : '',
      findings: new Map(), // source → findings[]
      sources: new Map(), // source → { status, scanned, notes[], error }
      info: new Map(), // id15 → { object, name, source, target }
      resolving: false, targetChecked: '', scanned: false,
      level: 'all', source: '', q: '',
    };
    let seq = 0;
    let alive = true;
    let prefixesPromise = null;

    // --- Layout ------------------------------------------------------------------------------
    const targetHost = h('div', { class: 'row nowrap hid-target' });
    const typesHost = h('div', { class: 'hid-types' });
    const scanBtn = button(t('Tara'), { kind: 'primary', iconName: 'search', onClick: () => runScan() });
    const recheckBtn = button(t('Hedefi yeniden kontrol et'), { iconName: 'swap', onClick: () => recheckTarget(), title: t('Yeniden taramadan yalnızca hedef org kontrolünü çalıştırır') });
    const progressHost = h('div', { class: 'hid-progress' });
    const tilesHost = h('div', { class: 'stats hid-tiles' });
    const resultHost = h('div', { class: 'hid-results' });
    const statusHost = h('span', { class: 'muted small' });

    el.append(h('div', { class: 'stack hid-page' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('Tarama')), statusHost),
          h('div', { class: 'row' }, recheckBtn, scanBtn)),
        h('div', { class: 'card-pad stack hid-setup' },
          targetHost, typesHost,
          h('p', { class: 'muted small hid-hint' }, t("Yalnızca yönetilen paket dışı bileşenler taranır; yorum satırlarındaki Id'ler sayılmaz. Org'a hiçbir şey yazılmaz.")))),
      progressHost, tilesHost, resultHost));

    function renderTarget() {
      if (!others.length) {
        targetHost.replaceChildren(h('span', { class: 'muted small' }, t('Başka org oturumu yok — hedef kontrolü atlanır.')));
        return;
      }
      const sel = h('select', {
        class: 'select', 'aria-label': t('Hedef org'),
        onchange: (e) => { state.target = e.target.value; renderTarget(); syncParams(); renderButtons(); },
      },
      h('option', { value: '', selected: !state.target }, t('— hedef yok —')),
      others.map((o) => h('option', { value: o.apiHost, selected: o.apiHost === state.target }, `${o.org?.Name ?? o.apiHost} — ${o.apiHost.split('.')[0]}`)));
      const cur = others.find((o) => o.apiHost === state.target);
      targetHost.replaceChildren(h('span', { class: 'muted small' }, t('Hedef org')), sel, cur?.org ? envBadge(cur.org) : '',
        h('span', { class: 'muted small' }, t("Id'ler hedefte aynı Id ile, bulunamazsa ad/kullanıcı adı gibi doğal anahtarla aranır.")));
    }

    function renderTypes() {
      const boxes = SOURCES.map((s) => h('label', { class: 'hid-chip' },
        h('input', { type: 'checkbox', checked: state.types.has(s.id), onchange: (e) => { if (e.target.checked) state.types.add(s.id); else state.types.delete(s.id); syncParams(); renderButtons(); } }),
        h('span', {}, t(s.label))));
      typesHost.replaceChildren(h('div', { class: 'row hid-chips' }, boxes,
        h('button', { type: 'button', class: 'btn2 ghost', onclick: () => { state.types = new Set(SOURCE_IDS); renderTypes(); syncParams(); renderButtons(); } }, t('Tümü')),
        h('button', { type: 'button', class: 'btn2 ghost', onclick: () => { state.types.clear(); renderTypes(); syncParams(); renderButtons(); } }, t('Hiçbiri'))));
    }

    function renderButtons() {
      const busy = [...state.sources.values()].some((s) => s.status === 'busy') || state.resolving;
      scanBtn.disabled = busy || !state.types.size;
      recheckBtn.hidden = !state.scanned;
      recheckBtn.disabled = busy || !state.target;
    }

    function syncParams() {
      const all = state.types.size === SOURCE_IDS.length;
      ctx.setParams({ target: state.target, types: all ? '' : SOURCE_IDS.filter((s) => state.types.has(s)).join(',') });
    }

    // --- Progress ------------------------------------------------------------------------------
    function renderProgress() {
      if (!state.sources.size) { progressHost.replaceChildren(); return; }
      const items = SOURCE_IDS.filter((s) => state.sources.has(s)).map((id) => {
        const s = state.sources.get(id);
        const found = state.findings.get(id)?.length ?? 0;
        const head = h('div', { class: 'row nowrap hid-src-head' },
          s.status === 'busy' ? h('span', { class: 'spinner sm' }) : icon(s.status === 'error' ? 'alert' : 'check', 16),
          h('strong', {}, t(sourceDef(id).label)),
          h('span', { class: 'muted small' }, s.status === 'busy' ? (s.progress || t('Taranıyor…'))
            : s.status === 'error' ? t('Okunamadı') : t('{n} bileşen tarandı · {found} bulgu', { n: n(s.scanned), found: n(found) })));
        return h('li', { class: `hid-src ${s.status}` }, head,
          s.status === 'error' ? h('div', { class: 'hid-src-error' }, errorBox({ message: s.error }, () => rescanSource(id))) : '',
          (s.notes ?? []).map((note) => h('p', { class: 'muted small hid-note' }, note)));
      });
      progressHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Kaynaklar'))),
        h('ul', { class: 'hid-src-list' }, items)));
    }

    // --- Scanners: each returns { findings, scanned, notes } -------------------------------------
    const prefixes = () => (prefixesPromise ??= Promise.all([
      client.describeGlobal(),
      client.describeGlobal(true).catch(() => []),
    ]).then(([std, tooling]) => ({ map: prefixMap(std, tooling), sobjects: std })));

    const line = (m) => t('satır {n}', { n: m.line });

    const SCANNERS = {
      async apex(P, progress) {
        const rows = await client.query(APEX_CLASS_QUERY, { onPage: (k, total) => progress(t('{n} / {total} sınıf okundu', { n: n(k), total: n(total) })) });
        const findings = rows.flatMap((r) => {
          const matches = scanCode(r.Body, P.map, 'apex');
          return matches.length ? makeFindings('apex', { id: r.Id, name: r.Name, test: isTestClass(r.Body), url: setupPath('ApexClass', r.Id) }, matches, line) : [];
        });
        return { findings, scanned: rows.length };
      },
      async trigger(P) {
        const rows = await client.query(APEX_TRIGGER_QUERY);
        const findings = rows.flatMap((r) => makeFindings('trigger', { id: r.Id, name: r.Name, object: r.TableEnumOrId, url: setupPath('ApexTrigger', r.Id) }, scanCode(r.Body, P.map, 'apex'), line));
        return { findings, scanned: rows.length };
      },
      async vf(P) {
        const errors = [];
        const [pages, comps] = await Promise.all([
          client.query(VF_PAGE_QUERY).catch((err) => { errors.push(`ApexPage: ${err.message}`); return null; }),
          client.query(VF_COMPONENT_QUERY).catch((err) => { errors.push(`ApexComponent: ${err.message}`); return null; }),
        ]);
        if (!pages && !comps) throw new Error(errors.join(' · '));
        const findings = [
          ...(pages ?? []).flatMap((r) => makeFindings('vf', { id: r.Id, name: r.Name, url: setupPath('ApexPage', r.Id) }, scanCode(r.Markup, P.map, 'markup'), line)),
          ...(comps ?? []).flatMap((r) => makeFindings('vf', { id: r.Id, name: `${r.Name} (component)`, url: setupPath('ApexComponent', r.Id) }, scanCode(r.Markup, P.map, 'markup'), line)),
        ];
        return { findings, scanned: (pages?.length ?? 0) + (comps?.length ?? 0), notes: errors.length ? [t('Okunamayanlar: {list}', { list: errors.join(' · ') })] : [] };
      },
      async lwc(P) {
        const rows = await client.toolingQuery(LWC_QUERY);
        const findings = rows.flatMap((r) => makeFindings('lwc', { id: r.Id, name: r.FilePath, url: setupPage('LightningComponentBundles', r.LightningComponentBundleId) },
          scanCode(r.Source, P.map, langOf({ filePath: r.FilePath })), line));
        return { findings, scanned: rows.length };
      },
      async aura(P) {
        const rows = await client.toolingQuery(AURA_QUERY);
        const findings = rows.flatMap((r) => makeFindings('aura', { id: r.Id, name: `${r.AuraDefinitionBundle?.DeveloperName ?? ''} (${r.DefType})`, url: setupPage('LightningComponentBundles', r.AuraDefinitionBundleId) },
          scanCode(r.Source, P.map, langOf({ defType: r.DefType })), line));
        return { findings, scanned: rows.length };
      },
      async flow(P, progress) {
        const defs = await client.toolingQuery(FLOW_DEFS_QUERY);
        const list = defs.slice(0, FLOW_CAP);
        let done = 0;
        let failed = 0;
        const per = await mapLimit(list, PARALLEL, async (d) => {
          try {
            const meta = await client.getFlowMetadata(d.ActiveVersionId);
            return makeFindings('flow', { id: d.ActiveVersionId, name: d.MasterLabel ? `${d.MasterLabel} (${d.DeveloperName})` : d.DeveloperName, url: setupPath('Flow', d.ActiveVersionId) },
              scanFlow(meta, P.map), (m) => [m.element, m.path].filter(Boolean).join(' — '));
          } catch {
            failed++;
            return [];
          } finally {
            progress(t("{n} / {total} flow okundu", { n: n(++done), total: n(list.length) }));
          }
        });
        const notes = [
          defs.length > FLOW_CAP ? t("{n} aktif flow'dan yalnızca ilk {max} tanesi tarandı.", { n: n(defs.length), max: FLOW_CAP }) : '',
          failed ? t('{n} flow\'un metadata\'sı okunamadı.', { n: n(failed) }) : '',
          t('Yalnızca aktif versiyonlar taranır.'),
        ].filter(Boolean);
        return { findings: per.flat(), scanned: list.length - failed, notes };
      },
      async vr(P, progress) {
        const rules = await client.toolingQuery(VR_LIST_QUERY);
        const list = rules.slice(0, VR_CAP);
        let done = 0;
        let failed = 0;
        const per = await mapLimit(list, PARALLEL, async (r) => {
          const obj = r.EntityDefinition?.QualifiedApiName ?? '';
          try {
            const rec = await client.toolingRecord('ValidationRule', r.Id);
            const formula = rec.Metadata?.errorConditionFormula ?? '';
            return makeFindings('vr', { id: r.Id, name: `${obj}.${r.ValidationName}`, inactive: !r.Active, url: setupPath('ValidationRule', r.Id, { object: obj }) },
              scanText(formula, P.map, 'formula'), () => t('Hata koşulu formülü'));
          } catch {
            failed++;
            return [];
          } finally {
            progress(t('{n} / {total} kural okundu', { n: n(++done), total: n(list.length) }));
          }
        });
        const notes = [
          rules.length > VR_CAP ? t("{n} validation rule'dan yalnızca ilk {max} tanesi tarandı (formül kural başına ayrı istekle okunur).", { n: n(rules.length), max: VR_CAP }) : '',
          failed ? t('{n} kural okunamadı.', { n: n(failed) }) : '',
        ].filter(Boolean);
        return { findings: per.flat(), scanned: list.length - failed, notes };
      },
      async formula(P, progress) {
        const fieldRows = await client.toolingQuery(CUSTOM_FIELD_OBJECTS_QUERY).catch(() => []);
        const objects = formulaObjects(P.sobjects, fieldRows);
        const list = objects.slice(0, FORMULA_OBJECT_CAP);
        let done = 0;
        let failed = 0;
        let fields = 0;
        const per = await mapLimit(list, PARALLEL, async (obj) => {
          try {
            const d = await client.describe(obj);
            const formulas = describeFormulas(d);
            fields += formulas.length;
            return formulas.flatMap((f) => makeFindings('formula', {
              id: `${obj}.${f.field}`, name: `${obj}.${f.field}`, url: `/lightning/setup/ObjectManager/${encodeURIComponent(obj)}/FieldsAndRelationships/view`,
            }, scanText(f.formula, P.map, 'formula'), () => (f.kind === 'default' ? t('Varsayılan değer formülü') : t('Formül'))));
          } catch {
            failed++;
            return [];
          } finally {
            progress(t('{n} / {total} nesne okundu', { n: n(++done), total: n(list.length) }));
          }
        });
        const notes = [
          t('{n} nesnede {fields} formül / varsayılan değer formülü tarandı.', { n: n(list.length - failed), fields: n(fields) }),
          objects.length > FORMULA_OBJECT_CAP ? t('{n} nesneden yalnızca ilk {max} tanesi tarandı.', { n: n(objects.length), max: FORMULA_OBJECT_CAP }) : '',
          failed ? t('{n} nesnenin describe\'ı okunamadı.', { n: n(failed) }) : '',
        ].filter(Boolean);
        return { findings: per.flat(), scanned: fields, notes };
      },
      async label(P) {
        const rows = await client.toolingQuery(LABEL_QUERY);
        const findings = rows.flatMap((r) => makeFindings('label', { id: r.Id, name: r.Name, url: setupPath('CustomLabel', r.Id) }, scanText(r.Value, P.map), () => t('Değer')));
        return { findings, scanned: rows.length, notes: [t('Çeviriler taranmaz.')] };
      },
      cmdt: (P, progress) => scanRecords('cmdt', cmdtTypes(P.sobjects), CMDT_TYPE_CAP, P, progress),
      setting: (P, progress) => scanRecords('setting', settingTypes(P.sobjects), SETTING_TYPE_CAP, P, progress),
    };

    async function scanRecords(kind, types, cap, P, progress) {
      const list = types.slice(0, cap);
      let done = 0;
      let records = 0;
      const errors = [];
      let limited = 0;
      const per = await mapLimit(list, PARALLEL, async (type) => {
        try {
          const q = textFieldsQuery(await client.describe(type), kind);
          if (!q) return [];
          const rows = await client.query(q.soql);
          records += rows.length;
          if (rows.length >= RECORD_LIMIT) limited++;
          return rows.flatMap((r) => {
            const name = `${type.replace(/__mdt$/, '')}.${kind === 'cmdt' ? r.DeveloperName : r.Name}`;
            return makeFindings(kind, { id: r.Id, name, url: kind === 'cmdt' ? setupPage('CustomMetadata', r.Id) : null }, scanRecord(r, q.fields, P.map), (m) => m.field);
          });
        } catch (err) {
          errors.push(`${type}: ${err.message}`);
          return [];
        } finally {
          progress(t('{n} / {total} tür okundu', { n: n(++done), total: n(list.length) }));
        }
      });
      if (list.length && errors.length === list.length) throw new Error(errors.join(' · '));
      const notes = [
        t('{types} türde {n} kayıt tarandı.', { types: n(list.length), n: n(records) }),
        types.length > cap ? t('{n} türden yalnızca ilk {max} tanesi tarandı.', { n: n(types.length), max: cap }) : '',
        limited ? t('{n} türde yalnızca ilk {max} kayıt okundu.', { n: n(limited), max: n(RECORD_LIMIT) }) : '',
        errors.length ? t('Okunamayanlar: {list}', { list: errors.join(' · ') }) : '',
      ].filter(Boolean);
      return { findings: per.flat(), scanned: records, notes };
    }

    async function scanSource(id, mine) {
      state.sources.set(id, { status: 'busy', scanned: 0, notes: [] });
      state.findings.delete(id);
      renderProgress();
      try {
        const P = await prefixes();
        const r = await SCANNERS[id](P, (text) => {
          if (mine !== seq || !alive) return;
          const s = state.sources.get(id);
          if (s) { s.progress = text; renderProgress(); }
        });
        if (mine !== seq || !alive) return;
        state.findings.set(id, r.findings);
        state.sources.set(id, { status: 'done', scanned: r.scanned, notes: r.notes ?? [] });
      } catch (err) {
        if (mine !== seq || !alive) return;
        state.sources.set(id, { status: 'error', scanned: 0, notes: [], error: err.message });
      }
      renderProgress();
      renderResults();
    }

    // --- Resolution in the source org ------------------------------------------------------------
    const allFindings = () => [...state.findings.values()].flat();

    async function resolveSource(mine) {
      const P = await prefixes();
      const ids = [...new Set(allFindings().map((f) => f.id15))].filter((id) => !state.info.has(id) || state.info.get(id).source.status === 'error');
      const masters = ids.filter((id) => id === MASTER_RECORD_TYPE);
      for (const id of masters) state.info.set(id, { object: 'RecordType', name: 'Master', source: { status: 'found' }, row: null });
      const groups = groupByObject(ids.filter((id) => id !== MASTER_RECORD_TYPE), P.map);
      await mapLimit([...groups.values()], 4, async (g) => {
        if (!g.object) {
          for (const id of g.ids) state.info.set(id, { object: '', name: '', source: { status: 'unknown' } });
          return;
        }
        try {
          let fields = ['Id'];
          let nameField = null;
          try {
            const d = await client.describe(g.object, g.tooling);
            const have = new Set(d.fields.map((f) => f.name));
            nameField = d.fields.find((f) => f.nameField)?.name ?? null;
            fields = resolveFields(g.object, nameField).filter((f) => have.has(f));
          } catch { /* not describable: Id only */ }
          const rows = (await mapLimit(idQueries(g.object, g.ids.map(to18), fields), 3, (q) => client.query(q, { tooling: g.tooling }))).flat();
          const byId = rowsById(rows);
          for (const id of g.ids) {
            const row = byId.get(id);
            state.info.set(id, { object: g.object, tooling: g.tooling, name: row ? displayName(g.object, row, nameField) : '', row, source: { status: row ? 'found' : 'missing' } });
          }
        } catch (err) {
          for (const id of g.ids) state.info.set(id, { object: g.object, tooling: g.tooling, name: '', source: { status: 'error', error: err.message } });
        }
        if (mine === seq && alive) renderResults();
      });
    }

    // --- Target check ----------------------------------------------------------------------------
    async function checkTarget(mine) {
      for (const info of state.info.values()) info.target = null;
      state.targetChecked = '';
      if (!state.target) return;
      const tc = ctx.clientFor(state.target);
      if (!tc) return;
      const sourceSandbox = parseSfHost(client.apiHost).sandbox;
      const targetSandbox = parseSfHost(state.target).sandbox;
      const targetOrg = await tc.orgInfo().catch(() => null);
      const byObject = new Map();
      for (const [id15, info] of state.info) {
        if (info.source.status !== 'found' || id15 === MASTER_RECORD_TYPE || !info.object) continue;
        if (!byObject.has(info.object)) byObject.set(info.object, { object: info.object, tooling: info.tooling, items: [] });
        byObject.get(info.object).items.push({ id15, info });
      }
      await mapLimit([...byObject.values()], 4, async (g) => {
        const setAll = (fn) => { for (const it of g.items) it.info.target = fn(it); };
        if (g.object === 'Organization') {
          setAll((it) => targetStatus({ object: 'Organization', id15: it.id15, targetOrgId: targetOrg?.Id }));
          return;
        }
        let targetById = new Map();
        let missingType = false;
        try {
          const rows = (await mapLimit(idQueries(g.object, g.items.map((it) => to18(it.id15))), 3, (q) => tc.query(q, { tooling: g.tooling }))).flat();
          targetById = rowsById(rows);
        } catch (err) {
          if (err.code === 'INVALID_TYPE') missingType = true;
          else { setAll(() => targetStatus({ error: err.message })); return; }
        }
        let counterparts = null;
        const notFound = g.items.filter((it) => !targetById.has(it.id15));
        if (!missingType && notFound.length && NATURAL_KEYS[g.object]) {
          try {
            const qs = counterpartQueries(g.object, notFound.map((it) => it.info.row).filter(Boolean), { sourceSandbox, targetSandbox });
            counterparts = (await mapLimit(qs, 3, (q) => tc.query(q, { tooling: g.tooling }))).flat();
          } catch (err) {
            for (const it of notFound) it.info.target = targetStatus({ error: err.message });
            for (const it of g.items.filter((x) => targetById.has(x.id15))) it.info.target = { status: 'same' };
            return;
          }
        }
        setAll((it) => targetStatus({ object: g.object, id15: it.id15, sourceRow: it.info.row, targetById, counterparts, opts: { sourceSandbox, targetSandbox } }));
        if (missingType) setAll(() => ({ status: 'missing', note: 'type' }));
      });
      if (mine === seq) state.targetChecked = state.target;
    }

    // --- Runs ------------------------------------------------------------------------------------
    async function runScan() {
      const mine = ++seq;
      state.findings.clear();
      state.sources.clear();
      state.info.clear();
      state.scanned = false;
      state.targetChecked = '';
      prefixesPromise = null;
      const types = SOURCE_IDS.filter((s) => state.types.has(s));
      for (const id of types) state.sources.set(id, { status: 'busy', scanned: 0, notes: [] });
      statusHost.textContent = t('Taranıyor…');
      renderButtons();
      renderProgress();
      renderResults();
      await mapLimit(types, 3, (id) => scanSource(id, mine));
      if (mine !== seq || !alive) return;
      await afterScan(mine);
    }

    async function rescanSource(id) {
      const mine = seq;
      renderButtons();
      await scanSource(id, mine);
      if (mine !== seq || !alive) return;
      await afterScan(mine);
    }

    async function afterScan(mine) {
      state.scanned = true;
      state.resolving = true;
      renderButtons();
      statusHost.textContent = t("Id'ler çözülüyor…");
      renderResults();
      try {
        await resolveSource(mine);
        if (mine !== seq || !alive) return;
        if (state.target) {
          statusHost.textContent = t('Hedef org kontrol ediliyor…');
          renderResults();
          await checkTarget(mine);
        }
      } finally {
        if (mine === seq && alive) {
          state.resolving = false;
          statusHost.textContent = '';
          renderButtons();
          renderResults();
        }
      }
    }

    async function recheckTarget() {
      const mine = ++seq;
      state.resolving = true;
      renderButtons();
      statusHost.textContent = t('Hedef org kontrol ediliyor…');
      try {
        await checkTarget(mine);
      } finally {
        if (mine === seq && alive) {
          state.resolving = false;
          statusHost.textContent = '';
          renderButtons();
          renderResults();
        }
      }
    }

    // --- Results ---------------------------------------------------------------------------------
    function currentRows() {
      return sortRows(buildRows(allFindings(), state.info));
    }

    function filtered(rows) {
      const q = fold(state.q);
      return rows.filter((r) => (state.level === 'all' || r.level === state.level)
        && (!state.source || r.source === state.source)
        && (!q || fold([r.id, r.object, r.name, r.component.name, r.snippet, r.location, r.target?.targetId ?? ''].join(' ')).includes(q)));
    }

    function renderTiles(rows) {
      const s = summarize(rows);
      const different = rows.filter((r) => r.target?.status === 'different').length;
      const tile = (level, tone) => stat(n(s[level]), t(level === 'ok' ? 'Zararsız' : LEVELS[level].label), {
        tone, active: state.level === level, onClick: () => { state.level = state.level === level ? 'all' : level; renderResults(); },
      });
      tilesHost.replaceChildren(
        tile('fail', 'danger'), tile('warn', 'warn'), tile('manual', 'info'), tile('ok', 'ok'),
        stat(n(s.ids), t('Benzersiz Id')),
        stat(n(s.components), t('Bileşen')),
        state.targetChecked ? stat(n(different), t('Hedefte farklı Id'), { tone: different ? 'danger' : '' }) : '');
    }

    function highlight(snippet, id) {
      const i = snippet.indexOf(id);
      if (i < 0) return snippet;
      return [snippet.slice(0, i), h('mark', { class: 'hid-mark' }, id), snippet.slice(i + id.length)];
    }

    function targetCell(r) {
      if (!r.target) return state.targetChecked || !state.target ? h('span', { class: 'muted' }, '—') : '';
      const tg = r.target;
      if (tg.status === 'same') return pill(t('Aynı Id var'), 'warn');
      if (tg.status === 'missing') return h('div', {}, pill(t('Yok'), 'danger'), tg.note === 'type' ? h('div', { class: 'muted small' }, t('Nesne hedefte yok')) : '');
      if (tg.status === 'different') {
        const tc = ctx.clientFor(state.targetChecked);
        return h('div', { class: 'hid-target-cell' },
          h('div', { class: 'muted small' }, t('Hedefte farklı Id:')),
          tc ? h('a', { class: 'mono', href: tc.orgUrl(`/${tg.targetId}`), target: '_blank', rel: 'noopener' }, tg.targetId) : h('span', { class: 'mono' }, tg.targetId),
          tg.targetName ? h('div', { class: 'muted small' }, tg.targetName) : '');
      }
      return h('div', { class: 'hid-target-cell' }, pill(t('Kontrol edilemedi'), 'info'), tg.error ? h('div', { class: 'muted small' }, tg.error) : '');
    }

    function whereCell(r) {
      const c = r.component;
      return h('div', { class: 'hid-where' },
        h('div', { class: 'row nowrap' },
          pill(t(sourceDef(r.source)?.short ?? r.source)),
          c.url ? h('a', { href: client.orgUrl(c.url), target: '_blank', rel: 'noopener', class: 'hid-comp' }, c.name) : h('span', { class: 'hid-comp' }, c.name),
          c.test ? pill(t('Test'), 'info') : '',
          c.inactive ? pill(t('Pasif')) : ''),
        h('div', { class: 'muted small' }, r.locations.join(' · '), r.count > 1 ? ` (×${r.count})` : ''));
    }

    function renderResults() {
      const busy = [...state.sources.values()].some((s) => s.status === 'busy');
      const rows = currentRows();
      if (!state.sources.size) {
        tilesHost.replaceChildren();
        resultHost.replaceChildren(h('div', { class: 'card' }, emptyState('search', t('Tarama başlatılmadı'),
          t('Taranacak kaynakları seçip "Tara"ya basın. Hedef org seçerseniz bulunan Id\'lerin orada karşılığı olup olmadığı da kontrol edilir.'))));
        return;
      }
      renderTiles(rows);
      if (!rows.length) {
        resultHost.replaceChildren(busy ? '' : h('div', { class: 'card' }, emptyState('check', t('Sabit Id bulunamadı'), t('Taranan kaynaklarda kayıt Id\'sine benzeyen bir değer yok.'))));
        return;
      }
      const shown = filtered(rows);
      const sourceSel = h('select', { class: 'select', 'aria-label': t('Kaynak'), onchange: (e) => { state.source = e.target.value; renderResults(); } },
        h('option', { value: '', selected: !state.source }, t('Tüm kaynaklar')),
        SOURCES.filter((s) => rows.some((r) => r.source === s.id)).map((s) => h('option', { value: s.id, selected: state.source === s.id }, `${t(s.label)} (${rows.filter((r) => r.source === s.id).length})`)));
      const search = searchInput(t('Id, nesne, bileşen ya da kod ara…'), (v) => { state.q = v; renderTable(); }, { value: state.q });
      const tableHost = h('div', {});
      const csvBtn = button(t('CSV'), { iconName: 'download', onClick: () => downloadText(`sabit-id-${client.apiHost.split('.')[0]}.csv`, toDelimited(CSV_COLUMNS, csvRows(filtered(currentRows()), t))) });
      function renderTable() {
        const list = filtered(currentRows());
        tableHost.replaceChildren(list.length ? dataTable({
          rows: list, pageSize: 200, rowClass: (r) => `hid-row-${r.level}`,
          columns: [
            { key: 'level', label: t('Durum'), value: (r) => LEVELS[r.level]?.rank ?? 9, render: (r) => h('div', { class: 'hid-status' }, r.level === 'ok' ? pill(t('Zararsız'), 'ok') : levelPill(r.level), h('div', { class: 'small' }, t(r.reason, r.params))) },
            { key: 'id', label: 'Id', class: 'mono hid-id', render: (r) => h('a', { href: client.orgUrl(`/${r.id}`), target: '_blank', rel: 'noopener', title: t("Kaynak org'da aç") }, r.id) },
            { key: 'name', label: t('Neyi gösteriyor'), value: (r) => `${r.object} ${r.name}`, render: (r) => h('div', { class: 'hid-name' }, r.name || h('span', { class: 'muted' }, '—'), h('div', { class: 'muted small' }, r.object || t('Bilinmeyen nesne'))) },
            ...(state.targetChecked ? [{ key: 'target', label: t('Hedef'), value: (r) => r.target?.status ?? '', render: targetCell }] : []),
            { key: 'where', label: t('Nerede'), value: (r) => `${r.source} ${r.component.name}`, render: whereCell },
            { key: 'snippet', label: t('Kod / değer'), class: 'mono hid-snippet', render: (r) => highlight(r.snippet, r.id) },
          ],
        }) : h('p', { class: 'muted card-pad' }, t('Filtreye uyan satır yok.')));
      }
      renderTable();
      const targetName = others.find((o) => o.apiHost === state.targetChecked)?.org?.Name ?? state.targetChecked;
      resultHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', { class: 'row' }, h('h3', {}, t('Bulunan Id\'ler')),
            state.targetChecked ? h('span', { class: 'muted small' }, t('Hedef: {org}', { org: targetName })) : h('span', { class: 'muted small' }, t('Hedef org seçilmedi'))),
          h('div', { class: 'row' }, csvBtn)),
        h('div', { class: 'card-pad row hid-filters' },
          segmented(LEVEL_FILTERS.map((o) => ({ ...o, label: t(o.label) })), state.level, (v) => { state.level = v; renderResults(); }),
          sourceSel, search),
        tableHost,
        h('p', { class: 'muted small card-pad hid-foot' }, t('Sabit Id her org\'da farklıdır: kayıt tipi, profil, kuyruk ve kullanıcılar için DeveloperName / ad ile sorgulayın ya da custom metadata / label kullanın. "Hedefte aynı Id var" yalnızca bugün çalıştığını gösterir.'))));
    }

    renderTarget();
    renderTypes();
    renderButtons();
    renderResults();
    if (p.get('target') || p.get('types') || p.get('run')) runScan();
    return () => { alive = false; seq++; };
  },
};
