// Alan Doluluk Oranı: for one object, how filled each field is (cleanup helper). Read-only.
import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, toggle, stat, pill, errorBox, emptyState, loading, downloadText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { mapLimit } from '../lib/sfApi.js';
import { toDelimited } from '../lib/records.js';
import { fold } from '../content/panelData.js';
import { customFieldsQuery, joinCustomFields, dependencyQueries, withReferences, isTruncated, typeLabel } from '../lib/dependencies.js';
import {
  fillFields, normalizeWhere, totalQuery, runFull, runSample, sampleOrder, buildRows, sortRows, summary, inBucket,
  pctText, ageDays, csvRows, SAMPLE_SIZES, DEFAULT_SAMPLE, BOOL_CAP,
} from '../lib/fieldFill.js';
import { foldCombo, objectItems, objectDurableId } from './whereUsed.js';
import { t, tk, fmtNumber, locale } from '../i18n/index.js';

const MODES = [
  { value: 'full', label: tk('Tam sayım') },
  { value: 'sample', label: tk('Örnek (son kayıtlar)') },
];
const BUCKETS = [
  { value: 'all', label: tk('Tümü') },
  { value: 'empty', label: tk('Boş (%0)') },
  { value: 'lt5', label: tk('%5 altı') },
  { value: 'lt25', label: tk('%25 altı') },
];
const REASONS = {
  longText: tk('Uzun / zengin metin alanları COUNT() ile sayılamaz; örnek modunu kullanın.'),
  notAggregatable: tk('Bu alan türü COUNT() desteklemiyor; örnek modunu kullanın.'),
  boolNotFilterable: tk('Bu onay kutusu filtrelenemiyor; örnek modunu kullanın.'),
  base64: tk('Dosya (base64) alanları toplu sorguda okunamaz.'),
};
const WHERE_ERRORS = {
  semicolon: tk('Filtrede ; kullanılamaz.'),
  clause: tk('Yalnızca WHERE koşulunu yazın (LIMIT, ORDER BY, GROUP BY ve alt sorgu olmadan).'),
  quotes: tk('Tırnaklar kapanmamış.'),
  parens: tk('Parantezler dengeli değil.'),
};
const CSV_COLS = [
  ['label', tk('Etiket')], ['name', tk('API adı')], ['type', tk('Tür')], ['custom', tk('Özel')], ['required', tk('Zorunlu')],
  ['system', tk('Sistem')], ['filled', tk('Dolu')], ['total', tk('Toplam')], ['pct', tk('Doluluk %')], ['status', tk('Durum')],
  ['refCount', tk('Referans')], ['created', tk('Oluşturma')], ['error', tk('Not')],
];
const NEW_FIELD_DAYS = 30;

export default {
  id: 'fieldFill',
  title: tk('Alan Doluluk Oranı'),
  icon: 'gauge',
  description: tk('Bir nesnenin alanlarının ne kadar dolu olduğunu gösterir; boş ve hiç kullanılmayan alanları bulur.'),
  mount(el, ctx) {
    const p = ctx.params;
    const state = {
      obj: p.get('obj') ?? '',
      mode: p.get('mode') === 'sample' ? 'sample' : 'full',
      q: p.get('q') ?? '',
      where: p.get('where') ?? '',
      n: SAMPLE_SIZES.includes(Number(p.get('n'))) ? Number(p.get('n')) : DEFAULT_SAMPLE,
      bucket: BUCKETS.some((b) => b.value === p.get('bucket')) ? p.get('bucket') : 'all',
      sys: p.get('sys') === '1',
      cache: new Map(),
      run: 0,
    };
    let alive = true;

    const objHost = h('div', { class: 'ffl-obj' }, loading(t('Nesneler…')));
    const modeHost = h('div', {});
    const sizeHost = h('div', {});
    const whereInput = h('input', { type: 'text', class: 'ffl-where-input mono', placeholder: 'CreatedDate = LAST_N_DAYS:365', value: state.where, 'aria-label': t('Filtre (WHERE)'),
      onkeydown: (e) => { if (e.key === 'Enter') applyWhere(); } });
    const whereMsg = h('small', { class: 'ffl-where-msg' });
    const content = h('div', { class: 'ffl-content' });

    el.append(h('div', { class: 'stack ffl' },
      h('div', { class: 'callout warn' }, icon('alert', 18), h('div', {},
        h('strong', {}, t('Boş olması silinebileceği anlamına gelmez. ')),
        t('Entegrasyonlar, raporlar, list view\'lar ya da yeni eklenmiş bir süreç alanı doldurabilir; silmeden önce "Nerede Kullanılıyor"a ve Audit Trail\'e bakın.'))),
      h('div', { class: 'card' },
        h('div', { class: 'card-head ffl-controls' },
          h('div', { class: 'row' }, h('h3', {}, t('Nesne')), objHost),
          h('div', { class: 'row' }, modeHost, sizeHost)),
        h('div', { class: 'card-pad ffl-where' },
          h('label', { class: 'ffl-where-label' }, 'WHERE'), whereInput,
          button(t('Uygula'), { onClick: () => applyWhere() }),
          button(t('Yenile'), { kind: 'ghost', iconName: 'history', title: t('Sayımı yeniden çalıştır'), onClick: () => { state.cache.delete(cacheKey()); load(); } }),
          whereMsg),
        content)));

    function saveParams() {
      ctx.setParams({
        obj: state.obj,
        mode: state.mode === 'sample' ? 'sample' : '',
        n: state.mode === 'sample' && state.n !== DEFAULT_SAMPLE ? state.n : '',
        where: state.where,
        bucket: state.bucket === 'all' ? '' : state.bucket,
        sys: state.sys ? '1' : '',
        q: state.q,
      });
    }

    function renderModes() {
      modeHost.replaceChildren(segmented(MODES.map((m) => ({ ...m, label: t(m.label) })), state.mode, (v) => {
        state.mode = v;
        renderModes();
        saveParams();
        load();
      }));
      sizeHost.replaceChildren(state.mode === 'sample'
        ? h('select', { class: 'ffl-size', 'aria-label': t('Örnek büyüklüğü'), onchange: (e) => { state.n = Number(e.target.value); saveParams(); load(); } },
          SAMPLE_SIZES.map((n) => h('option', { value: String(n), selected: n === state.n }, t('Son {n} kayıt', { n: fmtNumber(n) }))))
        : '');
    }

    function applyWhere() {
      const res = normalizeWhere(whereInput.value);
      if (res.error) {
        whereMsg.textContent = t(WHERE_ERRORS[res.error]);
        whereMsg.className = 'ffl-where-msg error';
        return;
      }
      whereMsg.textContent = '';
      state.where = res.where;
      whereInput.value = res.where;
      saveParams();
      load();
    }

    const cacheKey = () => [state.obj, state.mode, state.mode === 'sample' ? state.n : '', state.where].join('|');

    // Custom field ids/dates and dependency counts; independent of counting, failures only warn.
    async function loadMeta(obj, describeFields) {
      const durable = await objectDurableId(ctx.client, obj);
      const tooling = await ctx.client.toolingQuery(customFieldsQuery(durable));
      const joined = joinCustomFields(describeFields, tooling).filter((f) => f.id);
      const pages = await mapLimit(dependencyQueries('usedBy', joined.map((f) => f.id)), 3, (q) => ctx.client.toolingQuery(q));
      const fields = withReferences(joined, pages.flat());
      return {
        meta: new Map(fields.map((f) => [f.name.toLowerCase(), { id: f.id, created: f.created, createdBy: f.createdBy, managed: f.managed, refCount: f.refCount, refs: f.refs }])),
        truncated: pages.some(isTruncated),
      };
    }

    async function load() {
      if (!state.obj) {
        content.replaceChildren(emptyState('gauge', t('Bir nesne seçin'), t('Her alanın kaç kayıtta dolu olduğu sayılır; boş ve az kullanılan alanlar öne çıkar.')));
        return;
      }
      const key = cacheKey();
      const runId = ++state.run;
      const current = () => alive && runId === state.run;
      const progress = (text) => { if (current()) content.replaceChildren(loading(text)); };
      if (state.cache.has(key)) return renderResult(state.cache.get(key));
      progress(t('Alanlar alınıyor…'));
      const { obj, mode, where, n } = state;
      try {
        const describe = await ctx.client.describe(obj);
        const fields = fillFields(describe.fields);
        const metaP = loadMeta(obj, describe.fields).catch((err) => ({ error: err }));
        const count = (soql) => ctx.client.rest(`/query/?q=${encodeURIComponent(soql)}`).then((r) => r.totalSize);
        const run = (soql) => ctx.client.query(soql);
        progress(t('Kayıtlar sayılıyor…'));
        let total = null;
        let totalError = null;
        try {
          total = await count(totalQuery(obj, where));
        } catch (err) {
          if (mode === 'full') throw err;
          totalError = err;
        }
        let res;
        if (mode === 'full') {
          res = total ? await runFull({ obj, fields, where, total, run, count, onProgress: (d, all) => progress(t('Sayılıyor… {done}/{all} sorgu', { done: d, all })) })
            : { results: new Map(), timedOut: false };
        } else {
          res = await runSample({ obj, fields, where, size: n, order: sampleOrder(describe.fields), run, onProgress: (d, all) => progress(t('Örnek okunuyor… {done}/{all} sorgu', { done: d, all })) });
        }
        progress(t('Alan bilgileri ve bağımlılıklar alınıyor…'));
        const meta = await metaP;
        const data = {
          obj, mode, where, n, total, totalError, sampled: res.sampled ?? null, timedOut: Boolean(res.timedOut),
          rows: sortRows(buildRows(fields, res.results, meta.meta ?? new Map(), mode)),
          metaError: meta.error ?? null, truncated: Boolean(meta.truncated),
        };
        if (!data.timedOut) state.cache.set(key, data);
        if (current()) renderResult(data);
      } catch (err) {
        if (!current()) return;
        const timeout = /QUERY_TIMEOUT|too long/i.test(String(err?.code ?? '') + String(err?.message ?? ''));
        content.replaceChildren(h('div', { class: 'card-pad stack' }, errorBox(err, load),
          timeout && state.mode === 'full' ? sampleHint() : ''));
      }
    }

    function sampleHint() {
      return h('div', { class: 'callout warn' }, icon('alert', 18), h('div', { class: 'stack ffl-hint' },
        h('span', {}, t('Sorgu zaman aşımına uğradı. Büyük nesnelerde örnek modunu (son kayıtlar) ya da bir filtre (ör. CreatedDate = LAST_N_DAYS:90) kullanın.')),
        h('div', {}, button(t('Örnek moduna geç'), { onClick: () => { state.mode = 'sample'; renderModes(); saveParams(); load(); } }))));
    }

    function statusCell(r) {
      if (r.pct !== null) {
        const width = Math.max(r.filled ? 1 : 0, Math.round(r.pct * 100));
        const tone = r.filled === 0 ? 'empty' : r.pct < 0.05 ? 'low' : r.pct < 0.25 ? 'mid' : 'ok';
        return h('div', { class: 'ffl-fill', title: `${fmtNumber(r.filled)} / ${fmtNumber(r.total)}` },
          h('div', { class: 'ffl-bar' }, h('span', { class: `ffl-bar-${tone}`, style: `width:${width}%` })),
          h('span', { class: 'ffl-pct' }, t('%{v}', { v: pctText(r.pct, locale()) })));
      }
      if (r.status === 'uncountable') return h('span', { class: 'muted small', title: r.reason ? t(REASONS[r.reason]) : '' }, t('sayılamaz'));
      if (r.status === 'timeout') return h('span', { class: 'muted small', title: r.error ?? '' }, t('zaman aşımı'));
      if (r.status === 'skipped') return h('span', { class: 'muted small', title: t('Onay kutusu sınırı ({n}) aşıldı; örnek modunu kullanın.', { n: BOOL_CAP }) }, t('sınır'));
      if (r.status === 'error') return h('span', { class: 'muted small', title: r.error ?? '' }, t('sayılamaz'));
      return h('span', { class: 'muted small', title: t('Örnek modunda bu alan okunamadı.') }, '—');
    }

    function labelCell(r, obj) {
      const age = ageDays(r.created);
      return h('div', { class: 'cell-2' },
        h('div', { class: 'row nowrap ffl-name' }, h('strong', {}, r.label),
          r.custom ? pill(r.managed ? t('Paket') : t('Özel'), 'info') : '',
          r.required ? pill(t('Zorunlu')) : '',
          r.calculated ? pill(t('Formül')) : '',
          r.system ? pill(t('Sistem')) : '',
          age !== null && age <= NEW_FIELD_DAYS ? pill(t('Yeni alan'), 'ok') : ''),
        h('small', { class: 'mono muted' }, r.id
          ? h('a', { class: 'setup-link', href: `#/whereUsed?type=CustomField&id=${r.id}&obj=${encodeURIComponent(obj)}`, title: t('Nerede Kullanılıyor\'da aç') }, r.name)
          : r.name));
    }

    function refCell(r, obj) {
      if (!r.custom || r.refCount === null) return '';
      if (!r.refCount) return pill(t('Referans yok'), 'warn');
      return h('a', { class: 'setup-link', href: `#/whereUsed?type=CustomField&id=${r.id}&obj=${encodeURIComponent(obj)}`,
        title: r.refs.slice(0, 10).map((x) => `${typeLabel(x.type)}: ${x.name}`).join('\n') }, String(r.refCount));
    }

    function renderResult(data) {
      const visible = () => data.rows.filter((r) => state.sys || !r.system);
      const rowsFor = () => {
        const q = fold(state.q);
        return visible().filter((r) => inBucket(r, state.bucket) && (!q || fold(`${r.label} ${r.name} ${r.type}`).includes(q)));
      };
      const tableHost = h('div', {});
      const statsHost = h('div', { class: 'stats' });
      const bucketHost = h('div', {});

      const setBucket = (b) => { state.bucket = b; saveParams(); renderAll(); };
      const renderStats = () => {
        const s = summary(visible());
        statsHost.replaceChildren(
          stat(fmtNumber(s.fields), t('Alan'), { active: state.bucket === 'all', onClick: () => setBucket('all') }),
          stat(fmtNumber(s.empty), t('Boş (%0)'), { tone: s.empty ? 'danger' : 'ok', active: state.bucket === 'empty', onClick: () => setBucket('empty') }),
          stat(fmtNumber(s.lt5), t('%5 altı'), { tone: s.lt5 ? 'warn' : 'ok', active: state.bucket === 'lt5', onClick: () => setBucket('lt5') }),
          stat(fmtNumber(s.lt25), t('%25 altı'), { active: state.bucket === 'lt25', onClick: () => setBucket('lt25') }),
          s.uncounted ? stat(fmtNumber(s.uncounted), t('Sayılamayan'), { tone: 'info' }) : '',
          data.metaError ? '' : stat(fmtNumber(s.noRefs), t('Referanssız özel alan'), { tone: s.noRefs ? 'warn' : 'ok' }));
        bucketHost.replaceChildren(segmented(BUCKETS.map((b) => ({ ...b, label: t(b.label) })), state.bucket, setBucket));
      };
      const renderTable = () => {
        const rows = rowsFor();
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 300,
          rowClass: (r) => (r.system ? 'ffl-system' : ''),
          columns: [
            { key: 'label', label: t('Alan'), render: (r) => labelCell(r, data.obj) },
            { key: 'type', label: t('Tür'), render: (r) => h('span', { class: 'mono small' }, r.extraType === 'richtextarea' ? 'richtextarea' : r.type) },
            { key: 'filled', label: t('Dolu'), num: true, value: (r) => r.filled, render: (r) => (typeof r.filled === 'number' ? h('span', {}, fmtNumber(r.filled)) : '') },
            { key: 'pct', label: t('Doluluk'), num: true, value: (r) => r.pct, render: statusCell },
            { key: 'refCount', label: t('Referans'), num: true, value: (r) => r.refCount, render: (r) => refCell(r, data.obj) },
            { key: 'created', label: t('Oluşturma'), value: (r) => r.created, render: (r) => (r.created ? h('div', { class: 'cell-2' }, h('span', {}, formatDate(r.created)), r.createdBy ? h('small', { class: 'muted' }, r.createdBy) : '') : '') },
          ],
        }) : emptyState(state.bucket === 'all' && !state.q ? 'filter' : 'check',
          state.q ? t('Eşleşen alan yok') : state.bucket === 'all' ? t('Gösterilecek alan yok') : t('Bu grupta alan yok'),
          state.q ? t('Aramayı değiştirin.') : ''));
      };
      const renderAll = () => { renderStats(); renderTable(); };

      const exportCsv = () => {
        const rows = csvRows(rowsFor()).map((r) => ({ ...r, error: REASONS[r.error] ? t(REASONS[r.error]) : r.error }));
        const headers = CSV_COLS.map(([, label]) => t(label));
        downloadText(`doluluk-${data.obj}.csv`, toDelimited(headers, rows.map((r) => Object.fromEntries(CSV_COLS.map(([k, label]) => [t(label), r[k]])))));
      };

      const scope = data.mode === 'full'
        ? t('Tam sayım: {n} kayıt', { n: fmtNumber(data.total ?? 0) })
        : t('Örnek: son {n} kayıt (toplam {total})', { n: fmtNumber(data.sampled ?? 0), total: data.total === null ? '?' : fmtNumber(data.total) });
      const noRecords = data.mode === 'full' ? data.total === 0 : data.sampled === 0;

      content.replaceChildren(
        h('div', { class: 'card-pad ffl-scope' },
          h('span', { class: 'row' }, icon('gauge', 16), h('strong', {}, scope)),
          data.where ? h('span', { class: 'mono small muted' }, `WHERE ${data.where}`) : ''),
        data.timedOut ? h('div', { class: 'card-pad' }, sampleHint()) : '',
        data.metaError ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 18),
          h('div', {}, t('Özel alan bilgileri / bağımlılıklar alınamadı: {msg}', { msg: data.metaError.message ?? String(data.metaError) })))) : '',
        data.truncated ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 18),
          h('div', {}, t('Bağımlılık sorgularından biri satır sınırına ulaştı; bazı referanslar eksik olabilir.')))) : '',
        noRecords ? h('div', { class: 'card-pad' }, emptyState('filter', t('Kayıt yok'), t('Bu nesnede (filtreyle) kayıt bulunamadı; doluluk hesaplanamaz.'))) : '',
        noRecords ? '' : h('div', { class: 'card-pad ffl-summary' }, statsHost),
        noRecords ? '' : h('div', { class: 'card-head ffl-tools' },
          h('div', { class: 'row' },
            bucketHost,
            searchInput(t('Alan ara…'), (v) => { state.q = v; saveParams(); renderTable(); }, { value: state.q }),
            toggle(t('Sistem alanlarını göster'), state.sys, (v) => { state.sys = v; saveParams(); renderAll(); })),
          button('CSV', { iconName: 'download', onClick: exportCsv })),
        noRecords ? '' : h('p', { class: 'muted small card-pad ffl-note' }, data.mode === 'full'
          ? t('Onay kutularında "dolu" = işaretli (true) kayıt sayısı. Uzun metin alanları tam sayımda sayılamaz; örnek modunda okunur.')
          : t('Örnek modu en yeni kayıtları okur; eski kayıtlarda dolu olan alanlar burada boş görünebilir.')),
        noRecords ? '' : tableHost);
      if (!noRecords) renderAll();
    }

    objectItems(ctx.client).then((items) => {
      if (!alive) return;
      objHost.replaceChildren(foldCombo({ items, placeholder: t('Nesne seç…'), value: state.obj, onSelect: (it) => {
        state.obj = it.value;
        state.q = '';
        state.bucket = 'all';
        saveParams();
        load();
      } }));
    }).catch((err) => objHost.replaceChildren(errorBox(err)));
    renderModes();
    load();
    return () => { alive = false; };
  },
};
