// Sortable, incrementally rendered table.

import { h } from './dom.js';
import { t, locale, fmtNumber } from '../i18n/index.js';

/**
 * @param {{
 *   columns: {key: string, label: string, render?: (row) => any, value?: (row) => any, class?: string, num?: boolean}[],
 *   rows: object[], rowNumbers?: boolean, pageSize?: number, onRowClick?: (row) => void,
 *   rowClass?: (row) => string,
 * }} opts
 */
export function dataTable({ columns, rows, rowNumbers = false, pageSize = 300, onRowClick, rowClass }) {
  let sortKey = null;
  let sortDir = 1;
  let limit = pageSize;
  const wrap = h('div', { class: 'table-wrap' });
  const foot = h('div', { class: 'table-foot' });
  const root = h('div', {}, wrap, foot);

  const valueOf = (col, row) => (col.value ? col.value(row) : row[col.key]);
  const sorted = () => {
    if (!sortKey) return rows;
    const col = columns.find((c) => c.key === sortKey);
    return [...rows].sort((a, b) => {
      const x = valueOf(col, a);
      const y = valueOf(col, b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), locale(), { numeric: true })) * sortDir;
    });
  };

  const render = () => {
    const data = sorted();
    const head = h('tr', {},
      rowNumbers ? h('th', { class: 'num' }, '#') : null,
      columns.map((c) => h('th', {
        class: `sortable${c.num ? ' num' : ''}`,
        'aria-sort': sortKey === c.key ? (sortDir > 0 ? 'ascending' : 'descending') : undefined,
        onclick: () => {
          sortDir = sortKey === c.key ? -sortDir : 1;
          sortKey = c.key;
          render();
        },
      }, c.label, sortKey === c.key ? h('span', { class: 'sort' }, sortDir > 0 ? '▲' : '▼') : null)));
    const body = data.slice(0, limit).map((row, i) => h('tr', {
      class: [onRowClick ? 'clickable' : '', rowClass?.(row) ?? ''].join(' ').trim() || undefined,
      onclick: onRowClick ? (e) => { if (!e.target.closest('a,button')) onRowClick(row); } : undefined,
    },
    rowNumbers ? h('td', { class: 'rownum' }, i + 1) : null,
    columns.map((c) => {
      const content = c.render ? c.render(row) : row[c.key];
      const empty = content === null || content === undefined || content === '';
      return h('td', { class: [c.class, c.num ? 'num' : '', empty ? 'null' : ''].filter(Boolean).join(' ') || undefined }, empty ? '' : content);
    })));
    wrap.replaceChildren(h('table', { class: 'grid' }, h('thead', {}, head), h('tbody', {}, body)));
    const more = data.length > limit;
    foot.replaceChildren(
      h('span', {}, more ? t('{shown} / {total} satır gösteriliyor', { shown: fmtNumber(limit), total: fmtNumber(data.length) }) : t('{n} satır', { n: fmtNumber(data.length), count: data.length })),
      more ? h('button', { class: 'btn2 ghost', type: 'button', onclick: () => { limit += pageSize * 3; render(); } }, t('Daha fazla göster')) : '',
    );
    foot.hidden = !data.length;
  };
  render();
  return root;
}
