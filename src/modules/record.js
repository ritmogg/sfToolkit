import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, toggle, errorBox, emptyState, loading, pill, copyText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { looksLikeId } from '../lib/records.js';
import { fold } from '../content/panelData.js';
import {
  resolveHistoryObject, historyParentField, isFieldHistoryDescribe, historyQuery, trackedFieldsQuery, fieldLabelMap,
  normalizeHistory, groupTransactions, formatHistoryValue, HISTORY_LIMIT,
} from '../lib/fieldHistory.js';

function formatValue(field, v) {
  if (v === null || v === undefined || v === '') return null;
  if (field.type === 'boolean') return v ? '✓ Evet' : '✗ Hayır';
  if (field.type === 'reference' && looksLikeId(v)) return h('a', { class: 'idlink', href: `#/record?id=${v}` }, v);
  if (field.type === 'datetime') return h('span', { title: v }, formatDate(v));
  if (field.type === 'address' && typeof v === 'object') {
    return [v.street, [v.postalCode, v.city].filter(Boolean).join(' '), v.state, v.country].filter(Boolean).join(', ');
  }
  if (typeof v === 'object') return h('span', { class: 'mono' }, JSON.stringify(v));
  if (field.type === 'textarea' || String(v).length > 120) return h('div', { class: 'longtext' }, String(v));
  return String(v);
}

function typeLabel(f) {
  if (f.type === 'reference') return `→ ${f.referenceTo?.join(', ') ?? ''}`;
  if (f.calculated) return `${f.type} · formül`;
  if (['string', 'textarea'].includes(f.type)) return `${f.type}(${f.length})`;
  return f.type;
}

export default {
  id: 'record',
  title: 'Kayıt Detayı',
  icon: 'record',
  description: 'Bir kaydın tüm alanlarını etiket, API adı, tip ve değerleriyle görün.',
  async mount(el, ctx) {
    const id = ctx.params.get('id') ?? '';
    const input = h('input', { class: 'input id-input', value: id, placeholder: 'Kayıt Id (15 veya 18 karakter)', 'aria-label': 'Kayıt Id' });
    const open = () => {
      const v = input.value.trim();
      if (v) ctx.navigate('record', { id: v });
    };
    input.addEventListener('keydown', (e) => e.key === 'Enter' && open());
    const body = h('div', { class: 'stack' });
    el.append(h('div', { class: 'stack' },
      h('div', { class: 'card card-pad row' }, icon('record', 18), input, button('Göster', { kind: 'primary', onClick: open })),
      body));

    if (!id) {
      body.append(h('div', { class: 'card' }, emptyState('record', 'Bir kayıt Id\'si girin',
        'Salesforce\'ta bir kayıt sayfasındayken sağ kenardaki sekmeden "Kaydın tüm alanları"nı seçerek de açabilirsiniz.')));
      return;
    }

    body.append(h('div', { class: 'card' }, loading('Kayıt getiriliyor…')));
    try {
      const sobject = await ctx.client.sobjectForId(id);
      if (!sobject) throw new Error('Bu Id hiçbir nesneye ait değil ya da erişiminiz yok.');
      const [describe, rec] = await Promise.all([ctx.client.describe(sobject), ctx.client.getRecord(sobject, id)]);
      render(sobject, describe, rec);
    } catch (err) {
      body.replaceChildren(errorBox(err));
    }

    function render(sobject, describe, rec) {
      const state = { q: '', hideEmpty: false, kind: 'all', tab: ctx.params.get('tab') === 'history' ? 'history' : 'fields' };
      const nameField = describe.fields.find((f) => f.nameField)?.name;
      const filled = describe.fields.filter((f) => rec[f.name] !== null && rec[f.name] !== undefined && rec[f.name] !== '').length;
      const tableHost = h('div', {});

      body.replaceChildren(
        h('div', { class: 'card card-pad record-head' },
          h('div', { class: 'row' }, pill(describe.label, 'info'), describe.custom ? pill('Özel nesne') : null),
          h('h2', {}, (nameField && rec[nameField]) || rec.Id),
          h('div', { class: 'row muted' },
            h('span', { class: 'mono' }, rec.Id),
            rec.LastModifiedDate ? h('span', {}, `· Son değişiklik ${formatDate(rec.LastModifiedDate)}`) : null,
            h('span', { class: 'spacer' }),
            button('Id kopyala', { iconName: 'copy', onClick: () => copyText(rec.Id) }),
            h('a', { class: 'btn2', href: `#/recordCompare?a=${encodeURIComponent(`${ctx.session.apiHost}|${rec.Id}`)}`, title: 'Bu kaydı başka bir kayıtla (aynı ya da başka org) karşılaştır' }, icon('compare', 16), 'Karşılaştır'),
            h('a', { class: 'btn2', href: `#/similar?id=${rec.Id}`, title: 'Bu kaydın olası kopyalarını bul' }, icon('search', 16), 'Benzer kayıtlar'),
            h('a', { class: 'btn2', href: ctx.client.orgUrl(`/${rec.Id}`), target: '_blank', rel: 'noopener' }, icon('external', 16), 'Salesforce\'ta aç')),
          h('div', { class: 'stats' },
            h('div', { class: 'mini-stat' }, h('strong', {}, describe.fields.length), h('span', { class: 'muted' }, 'alan')),
            h('div', { class: 'mini-stat' }, h('strong', {}, filled), h('span', { class: 'muted' }, 'dolu')),
            h('div', { class: 'mini-stat' }, h('strong', {}, describe.fields.filter((f) => f.custom).length), h('span', { class: 'muted' }, 'özel alan')))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'row' },
              searchInput('Alan adı veya değer ara…', (v) => { state.q = v.toLowerCase(); renderTable(); }),
              segmented([{ value: 'all', label: 'Tümü' }, { value: 'standard', label: 'Standart' }, { value: 'custom', label: 'Özel' }], 'all', (v) => { state.kind = v; renderTable(); })),
            toggle('Boş alanları gizle', false, (v) => { state.hideEmpty = v; renderTable(); })),
          tableHost));
      const fieldsCard = body.lastChild;
      const historyHost = h('div', { class: 'card', hidden: true });
      let historyLoaded = false;
      const showTab = (tab) => {
        state.tab = tab;
        ctx.setParams?.(tab === 'history' ? { id: rec.Id, tab } : { id: rec.Id });
        fieldsCard.hidden = tab !== 'fields';
        historyHost.hidden = tab !== 'history';
        if (tab === 'history' && !historyLoaded) {
          historyLoaded = true;
          loadHistory(ctx, historyHost, sobject, describe, rec.Id);
        }
      };
      fieldsCard.before(h('div', { class: 'row' }, segmented([
        { value: 'fields', label: 'Alanlar', count: describe.fields.length },
        { value: 'history', label: 'Alan geçmişi' },
      ], state.tab, showTab)));
      fieldsCard.after(historyHost);
      if (state.tab === 'history') showTab('history');

      function renderTable() {
        const rows = describe.fields.filter((f) => {
          const v = rec[f.name];
          if (state.hideEmpty && (v === null || v === undefined || v === '')) return false;
          if (state.kind === 'custom' && !f.custom) return false;
          if (state.kind === 'standard' && f.custom) return false;
          if (!state.q) return true;
          return `${f.label} ${f.name} ${typeof v === 'object' ? JSON.stringify(v) : v ?? ''}`.toLowerCase().includes(state.q);
        });
        tableHost.replaceChildren(rows.length ? dataTable({
          rows,
          pageSize: 1000,
          columns: [
            { key: 'label', label: 'Etiket', render: (f) => h('span', {}, f.label, f.custom ? h('span', { class: 'dot', title: 'Özel alan' }) : null) },
            { key: 'name', label: 'API Adı', class: 'mono' },
            { key: 'type', label: 'Tip', render: (f) => pill(typeLabel(f)) },
            { key: 'value', label: 'Değer', value: (f) => rec[f.name], render: (f) => formatValue(f, rec[f.name]) },
          ],
        }) : emptyState('search', 'Eşleşen alan yok', 'Filtreleri değiştirin.'));
      }
      renderTable();
    }
  },
};

// --- Field history (read-only) -------------------------------------------------------------

function historyValue(v, dataType, refId) {
  const text = formatHistoryValue(v, dataType);
  const id = refId ?? (dataType === 'EntityId' && looksLikeId(v) ? v : null);
  // Salesforce keeps no values for long text areas: the row only says the field changed.
  if (!text && !id) return h('span', { class: 'muted' }, /Clob|LongText|RichText|TextArea/i.test(dataType) ? 'değer tutulmaz' : 'boş');
  if (id) return h('a', { class: 'idlink', href: `#/record?id=${id}`, title: id }, text || id);
  return text.length > 120 ? h('div', { class: 'longtext' }, text) : text;
}

const notTracked = (describe) => emptyState('history', 'Alan geçmişi izlenmiyor',
  `${describe.label} (${describe.name}) nesnesinde izlenen alan yok. Setup → Object Manager → ${describe.label} → Fields & Relationships → Set History Tracking ile açılır.`);

async function loadHistory(ctx, host, sobject, describe, recordId) {
  const head = (...extra) => h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, 'Alan geçmişi'), ...extra));
  host.replaceChildren(head(), loading('Alan geçmişi alınıyor…'));
  try {
    const historyObject = resolveHistoryObject(sobject, await ctx.client.describeGlobal());
    const historyDescribe = historyObject ? await ctx.client.describe(historyObject).catch(() => null) : null;
    const parentField = historyDescribe && isFieldHistoryDescribe(historyDescribe) ? historyParentField(historyDescribe, sobject) : null;
    if (!parentField) {
      host.replaceChildren(head(), notTracked(describe));
      return;
    }
    const opts = { historyObject, parentField, recordId };
    const [rows, tracked] = await Promise.all([
      ctx.client.query(historyQuery(opts)).catch(() => ctx.client.query(historyQuery({ ...opts, withDataType: false }))),
      ctx.client.query(trackedFieldsQuery(sobject)).then((r) => r.map((f) => f.QualifiedApiName)).catch(() => null),
    ]);
    renderHistory(host, head, { historyObject, describe, historyDescribe, rows, tracked });
  } catch (err) {
    host.replaceChildren(head(), errorBox(err, () => loadHistory(ctx, host, sobject, describe, recordId)));
  }
}

function renderHistory(host, head, { historyObject, describe, historyDescribe, rows, tracked }) {
  const labels = fieldLabelMap(describe, historyDescribe);
  const entries = normalizeHistory(rows, labels);
  const trackedLabels = (tracked ?? []).map((n) => describe.fields.find((f) => f.name === n)?.label ?? n).sort((a, b) => a.localeCompare(b, 'tr'));
  const tableHost = h('div', {});
  let q = '';
  if (!entries.length && tracked?.length === 0) {
    host.replaceChildren(head(h('span', { class: 'muted small mono' }, historyObject)), notTracked(describe));
    return;
  }

  const trackedLine = tracked === null ? ''
    : tracked.length
      ? h('div', { class: 'card-pad small muted' }, h('strong', {}, `İzlenen alanlar (${tracked.length}): `), trackedLabels.join(', '))
      : h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16),
        h('span', {}, 'Bu nesnede şu an izlenen alan yok; aşağıdakiler izleme kapatılmadan önce kaydedilmiş olabilir.')));

  const renderTable = () => {
    const shown = q ? entries.filter((e) => [e.label, e.field, e.userName, formatHistoryValue(e.oldValue, e.dataType), formatHistoryValue(e.newValue, e.dataType)]
      .some((s) => fold(s).includes(q))) : entries;
    if (!shown.length) {
      tableHost.replaceChildren(entries.length
        ? emptyState('search', 'Eşleşen değişiklik yok', 'Aramayı değiştirin.')
        : emptyState('history', 'Kayıtlı değişiklik yok', tracked?.length ? 'Bu kayıtta izlenen alanlar henüz değişmemiş.' : 'Bu kayıt için geçmiş kaydı bulunamadı.'));
      return;
    }
    const body = [];
    for (const g of groupTransactions(shown)) {
      g.entries.forEach((e, i) => body.push(h('tr', {},
        i === 0 ? h('td', { rowspan: g.entries.length, title: e.date }, formatDate(g.date)) : '',
        i === 0 ? h('td', { rowspan: g.entries.length }, g.userName || h('span', { class: 'muted' }, '-')) : '',
        h('td', {}, e.special ? pill(e.label, 'info') : h('span', { class: 'cell-2' }, h('span', {}, e.label), e.label !== e.field ? h('small', { class: 'muted mono' }, e.field) : '')),
        h('td', {}, e.special || (/Clob|LongText|RichText|TextArea/i.test(e.dataType) && e.oldValue == null && e.newValue == null) ? '' : historyValue(e.oldValue, e.dataType, e.oldId)),
        h('td', {}, e.special ? '' : historyValue(e.newValue, e.dataType, e.newId)))));
    }
    tableHost.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'grid history-grid' },
      h('thead', {}, h('tr', {}, ['Tarih', 'Değiştiren', 'Alan', 'Eski değer', 'Yeni değer'].map((t) => h('th', {}, t)))),
      h('tbody', {}, body))));
  };

  host.replaceChildren(
    head(pill(`${entries.length.toLocaleString('tr-TR')} değişiklik`), h('span', { class: 'muted small mono' }, historyObject),
      rows.length >= HISTORY_LIMIT ? pill(`Son ${HISTORY_LIMIT} kayıt`, 'warn') : ''),
    entries.length ? h('div', { class: 'card-pad row' }, searchInput('Alan, değer veya kullanıcı ara…', (v) => { q = fold(v); renderTable(); })) : '',
    trackedLine,
    tableHost);
  renderTable();
}
