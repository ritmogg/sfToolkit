import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, searchInput, segmented, toggle, errorBox, emptyState, loading, pill, copyText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { looksLikeId } from '../lib/records.js';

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
      render(describe, rec);
    } catch (err) {
      body.replaceChildren(errorBox(err));
    }

    function render(describe, rec) {
      const state = { q: '', hideEmpty: false, kind: 'all' };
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
