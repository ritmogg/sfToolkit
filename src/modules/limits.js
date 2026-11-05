import { h } from '../ui/dom.js';
import { searchInput, errorBox, loading, button } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { limitRows } from '../lib/records.js';

const KEY_LIMITS = [
  ['DailyApiRequests', 'Günlük API çağrısı'],
  ['DataStorageMB', 'Veri depolama (MB)'],
  ['FileStorageMB', 'Dosya depolama (MB)'],
  ['DailyAsyncApexExecutions', 'Günlük Async Apex'],
];

const tone = (pct) => (pct >= 0.9 ? 'danger' : pct >= 0.7 ? 'warn' : 'ok');
const fmt = (n) => n.toLocaleString('tr-TR');

function bar(pct) {
  return h('div', { class: `progress ${tone(pct)}` }, h('i', { style: `width:${Math.min(100, pct * 100)}%` }));
}

export default {
  id: 'limits',
  title: 'Org Limitleri',
  icon: 'gauge',
  description: 'API çağrıları, depolama ve diğer org limitlerinin anlık kullanımı.',
  async mount(el, ctx) {
    const body = h('div', { class: 'stack' }, h('div', { class: 'card' }, loading('Limitler alınıyor…')));
    el.append(body);
    const load = async () => {
      try {
        const rows = limitRows(await ctx.client.limits());
        let q = '';
        const tableHost = h('div', {});
        const renderTable = () => tableHost.replaceChildren(dataTable({
          rows: rows.filter((r) => !q || r.name.toLowerCase().includes(q)),
          pageSize: 500,
          columns: [
            { key: 'name', label: 'Limit', class: 'mono' },
            { key: 'used', label: 'Kullanılan', num: true, render: (r) => fmt(r.used) },
            { key: 'max', label: 'Üst sınır', num: true, render: (r) => fmt(r.max) },
            { key: 'pct', label: 'Kullanım', render: (r) => h('div', { class: 'usage' }, bar(r.pct), h('span', { class: 'small' }, `%${Math.round(r.pct * 100)}`)) },
          ],
        }));
        const byName = new Map(rows.map((r) => [r.name, r]));
        body.replaceChildren(
          h('div', { class: 'limit-cards' }, KEY_LIMITS.filter(([k]) => byName.has(k)).map(([k, label]) => {
            const r = byName.get(k);
            return h('div', { class: `card card-pad limit-card ${tone(r.pct)}` },
              h('span', { class: 'muted small' }, label),
              h('div', { class: 'limit-value' }, h('strong', {}, `%${Math.round(r.pct * 100)}`), h('span', { class: 'muted small' }, `${fmt(r.used)} / ${fmt(r.max)}`)),
              bar(r.pct));
          })),
          h('div', { class: 'card' },
            h('div', { class: 'card-head' },
              searchInput('Limit ara…', (v) => { q = v.toLowerCase(); renderTable(); }),
              button('Yenile', { iconName: 'history', onClick: () => { body.replaceChildren(h('div', { class: 'card' }, loading())); load(); } })),
            tableHost));
        renderTable();
      } catch (err) {
        body.replaceChildren(errorBox(err, load));
      }
    };
    load();
  },
};
