import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, segmented, toggle, combobox, errorBox, emptyState, loading, pill, stat, drawer, toast, downloadText, envOf, envBadge } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import {
  OPERATIONS, BULK_THRESHOLD, parseDelimited, objectsFor, eligibleFields, externalIdFields, autoMapping, buildRecords,
  chooseApi, runRest, runBulk, resultsCsv, summarize,
} from '../lib/dataImport.js';
import { t, tk, locale } from '../i18n/index.js';

// Data import is İstisna 4 to the read-only rule: it writes business records. Every run is
// confirmed with org / object / count; production asks for the org name and never deletes.

const SEP_LABEL = { '\t': tk('sekme'), ';': tk('noktalı virgül'), ',': tk('virgül') };
const STATUS_LABEL = { Open: tk('Açık'), UploadComplete: tk('Yüklendi'), InProgress: tk('İşleniyor'), JobComplete: tk('Tamamlandı'), Failed: tk('Başarısız'), Aborted: tk('Durduruldu') };
const fmt = (n) => n.toLocaleString(locale());
const jobState = (state) => (STATUS_LABEL[state] ? t(STATUS_LABEL[state]) : state);

export default {
  id: 'dataImport',
  title: tk('Veri Yükle'),
  icon: 'upload',
  description: tk('CSV veya Excel\'den yapıştırılan verilerle kayıt ekle, güncelle, upsert et ya da sil.'),
  async mount(el, ctx) {
    const org = ctx.session.org ?? await ctx.client.orgInfo().catch(() => null);
    const env = envOf(org);
    const strict = env === 'prod' || env === 'unknown';
    const state = {
      op: OPERATIONS[ctx.params.get('op')] ? ctx.params.get('op') : 'insert',
      sobject: ctx.params.get('obj') ?? '',
      describe: null,
      parsed: null,
      fileName: '',
      mapping: [],
      extIdField: '',
      blankToNull: false,
      api: 'auto',
      running: null,
      outcome: null,
    };
    let sobjects = [];

    const opHost = h('div', {});
    const objHost = h('div', { class: 'imp-obj' });
    const extHost = h('div', { class: 'imp-obj' });
    const textarea = h('textarea', {
      class: 'code imp-paste', spellcheck: false, 'aria-label': t('CSV verisi'),
      placeholder: t('CSV içeriğini veya Excel\'den kopyaladığın hücreleri (başlık satırıyla) buraya yapıştır, ya da bir dosyayı bu alana sürükle.'),
    });
    const fileInput = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', hidden: true });
    const sourceInfo = h('span', { class: 'muted small' });
    const mapHost = h('div', {});
    const runHost = h('div', {});

    el.append(h('div', { class: 'stack' },
      strict ? h('div', { class: 'callout danger' }, h('strong', {}, env === 'prod' ? t('Production org. ') : t('Org türü bilinmiyor. ')),
        t('Yazılan kayıtlar gerçek veriyi değiştirir; silme kapalıdır, onay için org adı istenir.')) : '',
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('1. İşlem ve veri')), h('div', { class: 'row' }, envBadge(org), h('span', { class: 'muted small' }, org?.Name ?? ctx.session.apiHost))),
        h('div', { class: 'card-pad stack' },
          h('div', { class: 'row imp-controls' }, opHost, objHost, extHost),
          textarea,
          h('div', { class: 'row' },
            button(t('Dosya seç'), { iconName: 'upload', onClick: () => fileInput.click() }), fileInput,
            sourceInfo, h('span', { class: 'spacer' }),
            button(t('Temizle'), { iconName: 'close', onClick: () => { textarea.value = ''; state.fileName = ''; parse(); } })))),
      mapHost,
      runHost));

    // --- Source --------------------------------------------------------------
    let parseTimer;
    textarea.addEventListener('input', () => {
      state.fileName = '';
      clearTimeout(parseTimer);
      parseTimer = setTimeout(parse, 250);
    });
    const readFile = async (file) => {
      if (!file) return;
      textarea.value = await file.text();
      state.fileName = file.name;
      parse();
    };
    fileInput.addEventListener('change', () => readFile(fileInput.files[0]).finally(() => (fileInput.value = '')));
    textarea.addEventListener('dragover', (e) => { e.preventDefault(); textarea.classList.add('drag'); });
    textarea.addEventListener('dragleave', () => textarea.classList.remove('drag'));
    textarea.addEventListener('drop', (e) => {
      e.preventDefault();
      textarea.classList.remove('drag');
      readFile(e.dataTransfer.files[0]);
    });

    function parse() {
      const text = textarea.value;
      state.parsed = text.trim() ? parseDelimited(text) : null;
      const p = state.parsed;
      sourceInfo.textContent = p
        ? `${state.fileName ? `${state.fileName} · ` : ''}${t('{rows} satır · {cols} sütun · ayraç: {sep}', { rows: fmt(p.rows.length), cols: p.columns.length, sep: SEP_LABEL[p.sep] ? t(SEP_LABEL[p.sep]) : p.sep })}`
        : '';
      remap();
    }

    // --- Operation / object ----------------------------------------------------
    function renderOp() {
      opHost.replaceChildren(segmented(Object.entries(OPERATIONS).map(([value, o]) => ({ value, label: t(o.label) })), state.op, (v) => {
        state.op = v;
        ctx.setParams?.({ op: v, obj: state.sobject });
        renderObjects();
        remap();
      }));
    }

    function renderObjects() {
      const list = objectsFor(sobjects, state.op);
      if (state.sobject && !list.some((o) => o.name === state.sobject)) {
        toast(t('{object} bu işlem için uygun değil.', { object: state.sobject }), 'error');
        state.sobject = '';
        state.describe = null;
      }
      const standard = t('Standart nesneler');
      objHost.replaceChildren(combobox({
        items: list.map((o) => ({ value: o.name, label: o.label, sub: o.name, group: o.custom ? t('Özel nesneler') : standard }))
          .sort((a, b) => (a.group === b.group ? a.label.localeCompare(b.label, locale()) : a.group === standard ? -1 : 1)),
        placeholder: t('Nesne seç…'),
        value: state.sobject,
        onSelect: (item) => selectObject(item.value),
      }));
    }

    async function selectObject(name) {
      state.sobject = name;
      state.describe = null;
      ctx.setParams?.({ op: state.op, obj: name });
      mapHost.replaceChildren(h('div', { class: 'card card-pad' }, loading(t('{object} alanları alınıyor…', { object: name }))));
      try {
        state.describe = await ctx.client.describe(name);
      } catch (err) {
        mapHost.replaceChildren(errorBox(err, () => selectObject(name)));
        return;
      }
      if (state.sobject !== name) return;
      remap();
    }

    // --- Mapping -------------------------------------------------------------------
    function remap() {
      if (!state.running) state.outcome = null;
      const fields = state.describe ? eligibleFields(state.describe.fields, state.op) : [];
      state.mapping = state.parsed ? autoMapping(state.parsed.columns, fields) : [];
      const ext = state.describe ? externalIdFields(state.describe.fields) : [];
      if (!ext.some((f) => f.name === state.extIdField)) state.extIdField = ext[0]?.name ?? '';
      renderExt(ext);
      renderMapping();
    }

    function renderExt(ext) {
      if (state.op !== 'upsert' || !state.describe) return extHost.replaceChildren();
      extHost.replaceChildren(ext.length
        ? h('label', { class: 'row nowrap' }, h('span', { class: 'muted small' }, t('Eşleşme alanı')),
          h('select', { class: 'select', onchange: (e) => { state.extIdField = e.target.value; renderMapping(); } },
            ext.map((f) => h('option', { value: f.name, selected: f.name === state.extIdField }, `${f.label} (${f.name})`))))
        : pill(t('Bu nesnede External ID alanı yok'), 'danger'));
    }

    function renderMapping() {
      if (!state.sobject) {
        mapHost.replaceChildren(h('div', { class: 'card' }, emptyState('upload', t('Nesne seçin'), t('Hangi nesneye yükleneceğini seçince sütunlar alanlarla eşlenir.'))));
        return renderRun();
      }
      if (!state.describe) return;
      if (!state.parsed?.rows.length) {
        mapHost.replaceChildren(h('div', { class: 'card' }, emptyState('upload', t('Veri bekleniyor'), t('İlk satırı başlık olan bir CSV yapıştırın veya dosya seçin.'))));
        return renderRun();
      }
      const fields = eligibleFields(state.describe.fields, state.op).sort((a, b) => a.label.localeCompare(b.label, locale()));
      const { columns, rows } = state.parsed;
      const sample = (i) => rows.slice(0, 3).map((r) => r[i]).filter((v) => v !== '').join(' · ');
      const fieldSelect = (i) => h('select', {
        class: 'select', 'aria-label': t('{column} sütununun alanı', { column: columns[i] }),
        onchange: (e) => { state.mapping[i] = e.target.value; state.outcome = null; renderMapping(); },
      },
      h('option', { value: '' }, t('— Atla —')),
      fields.map((f) => h('option', { value: f.name, selected: state.mapping[i] === f.name }, `${f.label} (${f.name}) · ${f.type}`)));

      const mappedCount = state.mapping.filter(Boolean).length;
      mapHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, t('2. Sütun → alan eşleme')),
          h('div', { class: 'row' },
            h('span', { class: 'muted small' }, t('{mapped}/{total} sütun eşlendi', { mapped: mappedCount, total: columns.length })),
            state.op === 'update' || state.op === 'upsert'
              ? toggle(t('Boş hücre alanı temizlesin'), state.blankToNull, (v) => { state.blankToNull = v; state.outcome = null; renderRun(); })
              : '',
            segmented([{ value: 'auto', label: t('Otomatik') }, { value: 'rest', label: 'REST' }, { value: 'bulk', label: 'Bulk API' }], state.api, (v) => { state.api = v; renderRun(); }))),
        dataTable({
          rows: columns.map((c, i) => ({ i, c })),
          pageSize: 500,
          columns: [
            { key: 'c', label: t('Sütun'), render: (r) => h('strong', {}, r.c || h('span', { class: 'muted' }, t('(boş başlık {n})', { n: r.i + 1 }))) },
            { key: 'sample', label: t('Örnek değerler'), value: (r) => sample(r.i), render: (r) => h('span', { class: 'muted small imp-sample' }, sample(r.i)) },
            { key: 'field', label: t('Salesforce alanı'), value: (r) => state.mapping[r.i], render: (r) => fieldSelect(r.i) },
          ],
        })));
      renderRun();
    }

    // --- Check & run -------------------------------------------------------------------
    const currentPlan = () => {
      const built = buildRecords({
        rows: state.parsed.rows, mapping: state.mapping, fields: state.describe.fields,
        op: state.op, extIdField: state.extIdField, blankToNull: state.blankToNull,
      });
      return { ...built, op: state.op, sobject: state.sobject, extIdField: state.extIdField, api: chooseApi(built.items.length, state.api) };
    };

    function renderRun() {
      if (state.running) return;
      if (!state.describe || !state.parsed?.rows.length) return runHost.replaceChildren();
      if (state.outcome) return renderOutcome();
      const plan = currentPlan();
      const blocking = plan.errors.filter((e) => e.row < 0);
      const rowErrors = plan.errors.filter((e) => e.row >= 0);
      const deleteBlocked = state.op === 'delete' && strict;
      const total = state.parsed.rows.length;
      runHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('3. Kontrol ve yükleme')),
          h('span', { class: 'muted small' }, plan.api === 'bulk' ? t('Bulk API 2.0 ({n} satır üstü otomatik)', { n: fmt(BULK_THRESHOLD) }) : t('REST · 200\'lük gruplar'))),
        h('div', { class: 'card-pad stack' },
          blocking.length ? h('div', { class: 'callout danger' }, blocking.map((e) => h('div', {}, e.message))) : '',
          deleteBlocked ? h('div', { class: 'callout danger' }, t('Production (veya türü bilinmeyen) org\'da silme kapalı.')) : '',
          blocking.length ? '' : h('div', { class: 'stats' },
            stat(fmt(plan.items.length), t('kayıt {verb}', { verb: t(OPERATIONS[state.op].verb) }), { tone: 'ok' }),
            stat(fmt(rowErrors.length), t('satır hatalı (gönderilmeyecek)'), { tone: rowErrors.length ? 'danger' : '' }),
            stat(fmt(total), t('toplam satır'))),
          rowErrors.length ? errorTable(rowErrors.map((e) => ({ row: e.row, message: e.message }))) : '',
          h('div', { class: 'row' },
            h('span', { class: 'spacer' }),
            button(t('{op}: {n} kayıt…', { op: t(OPERATIONS[state.op].label), n: fmt(plan.items.length) }), {
              kind: state.op === 'delete' || strict ? 'danger' : 'primary', iconName: state.op === 'delete' ? 'trash' : 'upload',
              disabled: Boolean(blocking.length || !plan.items.length || deleteBlocked),
              onClick: () => confirmRun(plan),
            })))));
    }

    function errorTable(list, parsed = state.parsed) {
      const cols = parsed.columns.slice(0, 3);
      return dataTable({
        rows: list,
        pageSize: 100,
        columns: [
          { key: 'row', label: t('Satır'), num: true, value: (r) => r.row + 1, render: (r) => String(r.row + 1) },
          { key: 'message', label: t('Hata'), render: (r) => h('span', { class: 'imp-err' }, r.message) },
          ...cols.map((c, i) => ({ key: `c${i}`, label: c, value: (r) => parsed.rows[r.row][i], render: (r) => parsed.rows[r.row][i] })),
        ],
      });
    }

    function confirmRun(plan) {
      const orgName = org?.Name ?? ctx.session.apiHost;
      const typed = h('input', { class: 'input', type: 'text', placeholder: orgName, autocomplete: 'off', 'aria-label': t('Org adı') });
      const go = button(t('{op}: {n} kayıt', { op: t(OPERATIONS[plan.op].label), n: fmt(plan.items.length) }), {
        kind: strict || plan.op === 'delete' ? 'danger' : 'primary', iconName: plan.op === 'delete' ? 'trash' : 'upload',
        disabled: strict,
        onClick: () => { panel.close(); start(plan); },
      });
      typed.addEventListener('input', () => (go.disabled = typed.value.trim() !== orgName));
      const fieldList = plan.fieldNames.join(', ');
      const panel = drawer(t('Veri yüklemeyi onayla'), `${plan.sobject} · ${t(OPERATIONS[plan.op].label)}`, h('div', { class: 'stack' },
        h('div', { class: 'card card-pad' },
          h('dl', { class: 'kv' },
            h('dt', {}, 'Org'), h('dd', {}, h('strong', {}, orgName), ' ', envBadge(org)),
            h('dt', {}, t('İşlem')), h('dd', {}, t(OPERATIONS[plan.op].label), plan.op === 'upsert' ? t(' · eşleşme: {field}', { field: plan.extIdField }) : ''),
            h('dt', {}, t('Nesne')), h('dd', {}, plan.sobject),
            h('dt', {}, t('Kayıt')), h('dd', {}, h('strong', {}, fmt(plan.items.length)), ` ${t(OPERATIONS[plan.op].verb)}`),
            h('dt', {}, t('Alanlar')), h('dd', { class: 'mono small' }, fieldList),
            h('dt', {}, 'API'), h('dd', {}, plan.api === 'bulk' ? 'Bulk API 2.0' : 'REST (sObject Collections)'))),
        plan.op === 'delete' ? h('div', { class: 'callout danger' }, h('strong', {}, t('Silme. ')), t('Kayıtlar Geri Dönüşüm Kutusu\'na gider; ilişkili alt kayıtlar da silinebilir.')) : '',
        state.blankToNull && plan.op !== 'delete' ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, t('Boş hücreler eşlenen alanların mevcut değerlerini silecek.'))) : '',
        strict ? h('div', { class: 'callout danger stack' },
          h('div', {}, h('strong', {}, env === 'prod' ? t('Production org. ') : t('Org türü bilinmiyor. ')), t('Devam etmek için org adını aynen yazın: '), h('strong', {}, orgName)),
          typed) : '',
        h('p', { class: 'muted small' }, t('Trigger, flow ve validation rule\'lar her kayıt için çalışır. Başarısız kayıtlar diğerlerini durdurmaz; sonuçları CSV olarak indirebilirsin.')),
        h('div', { class: 'row' }, go, button(t('Vazgeç'), { onClick: () => panel.close() }))));
      if (strict) typed.focus();
    }

    async function start(plan) {
      const parsed = state.parsed; // the rows this run was built from, even if the text changes meanwhile
      const run = { plan, done: 0, job: null, signal: { stopped: false } };
      state.running = run;
      textarea.disabled = true;
      const bar = h('i', { style: 'width:0%' });
      const label = h('span', {}, t('Başlatılıyor…'));
      const stopBtn = button(t('Durdur'), { iconName: 'close', onClick: () => { run.signal.stopped = true; stopBtn.disabled = true; label.textContent = t('Durduruluyor…'); } });
      runHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', {}, t('Yükleniyor…')), stopBtn),
        h('div', { class: 'card-pad stack' }, h('div', { class: 'progress' }, bar), label)));
      const total = plan.items.length;
      const show = (done, text) => {
        bar.style.width = `${Math.round((done / total) * 100)}%`;
        label.textContent = text;
      };
      let results = {};
      let job = null;
      let error = null;
      try {
        if (plan.api === 'bulk') {
          ({ results, job } = await runBulk(ctx.client, plan, {
            signal: run.signal,
            onStatus: (j) => {
              job = j;
              const done = (j.numberRecordsProcessed ?? 0);
              show(done, j.numberRecordsFailed
                ? t('Bulk iş {id} · {state} · {done}/{total} işlendi · {failed} hatalı', { id: j.id, state: jobState(j.state), done: fmt(done), total: fmt(total), failed: fmt(j.numberRecordsFailed) })
                : t('Bulk iş {id} · {state} · {done}/{total} işlendi', { id: j.id, state: jobState(j.state), done: fmt(done), total: fmt(total) }));
            },
          }));
        } else {
          results = await runRest(ctx.client, plan, { signal: run.signal, onProgress: (d) => show(d, t('{done}/{total} kayıt gönderildi', { done: fmt(d), total: fmt(total) })) });
        }
      } catch (err) {
        error = err;
      }
      // Rows that failed local checks are reported too, so the download covers every input row.
      for (const e of plan.errors) if (e.row >= 0) results[e.row] = { status: 'error', message: t('Gönderilmedi: {message}', { message: e.message }) };
      state.running = null;
      textarea.disabled = false;
      state.outcome = { plan, results, job, error, parsed };
      renderOutcome();
      const s = summarize(results, parsed.rows.length);
      toast(error ? error.message : t('{ok} başarılı, {error} hatalı', { ok: fmt(s.ok), error: fmt(s.error) }), error || s.error ? 'error' : 'ok');
    }

    function renderOutcome() {
      const { plan, results, job, error, parsed } = state.outcome;
      const { columns, rows } = parsed;
      const s = summarize(results, rows.length);
      const failed = Object.entries(results).filter(([, r]) => r.status !== 'ok').map(([row, r]) => ({ row: Number(row), message: r.message ?? '' }))
        .concat(rows.map((_, i) => i).filter((i) => !results[i]).map((row) => ({ row, message: t('İşlenmedi') })))
        .sort((a, b) => a.row - b.row);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const base = `${plan.sobject}-${plan.op}-${stamp}`;
      runHost.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', {}, t('Sonuç')),
          h('div', { class: 'row' },
            job ? h('a', { class: 'btn2', href: ctx.client.orgUrl(`/lightning/setup/AsyncApiJobStatus/page?address=${encodeURIComponent(`/${job.id}`)}`), target: '_blank', rel: 'noopener' },
              icon('external', 16), t('Bulk iş {id}', { id: job.id })) : '',
            button(t('Sonuçları indir'), { iconName: 'download', onClick: () => downloadText(`${base}.csv`, resultsCsv(columns, rows, results)) }),
            failed.length ? button(t('Yalnızca hatalar'), { iconName: 'download', onClick: () => downloadText(t('{base}-hatalar.csv', { base }), resultsCsv(columns, rows, results, { onlyFailed: true })) }) : '',
            button(t('Yeni yükleme'), { iconName: 'back', onClick: () => { state.outcome = null; renderRun(); } }))),
        h('div', { class: 'card-pad stack' },
          error ? h('div', { class: 'callout danger' }, h('strong', {}, t('İşlem yarıda kaldı. ')), error.message) : '',
          job && job.state !== 'JobComplete' ? h('div', { class: 'callout warn' }, icon('alert', 16), h('span', {}, `${t('Bulk iş durumu: {state}', { state: jobState(job.state) })}${job.errorMessage ? ` · ${job.errorMessage}` : ''}`)) : '',
          h('div', { class: 'stats' },
            stat(fmt(s.ok), t('başarılı'), { tone: 'ok' }),
            plan.op === 'upsert' ? stat(fmt(s.created), t('yeni oluşturuldu')) : '',
            stat(fmt(s.error), t('hatalı'), { tone: s.error ? 'danger' : '' }),
            stat(fmt(s.skipped), t('işlenmedi'))),
          failed.length ? errorTable(failed, parsed) : '')));
    }

    // --- Boot ------------------------------------------------------------------------------
    const beforeUnload = (e) => { if (state.running) e.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    renderOp();
    objHost.replaceChildren(loading(t('Nesneler alınıyor…')));
    renderMapping();
    try {
      sobjects = await ctx.client.describeGlobal();
      renderObjects();
      if (state.sobject) selectObject(state.sobject);
    } catch (err) {
      objHost.replaceChildren(errorBox(err));
    }
    return () => window.removeEventListener('beforeunload', beforeUnload);
  },
};
