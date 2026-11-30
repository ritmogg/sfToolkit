// "Sayfa ağırlığı" card in the panel's "Sayfa yapısı" view: FlexiPage components, page layout
// fields and related lists, approximate load timing; heavy metrics flagged with advice.
// Read-only (Tooling Layout record / UI API layout through the background bridge).
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { t } from '../i18n/index.js';
import { countComponents, layoutSummary, uiLayoutFieldCount, timingSummary, scoreWeight, formatMs, LEVEL_LABELS } from './pageWeightData.js';

const CSS = `
.pw { border: 1px solid var(--border); border-radius: 12px; background: var(--surface); padding: 12px; display: grid; gap: 8px; }
.pw-head { display: flex; align-items: center; gap: 6px; }
.pw-head strong { font-size: 13px; }
.pw-level { margin-left: auto; font-size: 11px; font-weight: 700; padding: 1px 8px; border-radius: 999px; background: var(--surface-2); color: var(--muted); }
.pw-level.ok { background: #e6f4ee; color: #1f7a4c; }
.pw-level.warn { background: var(--warn-soft); color: var(--warn); }
.pw-level.heavy { background: var(--danger-soft); color: var(--danger); }
.pw-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.pw-m { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; min-width: 0; }
.pw-m b { display: block; font-size: 16px; font-variant-numeric: tabular-nums; }
.pw-m small { display: block; color: var(--muted); font-size: 10.5px; line-height: 1.25; }
.pw-m i { font-style: normal; color: var(--muted); font-size: 10.5px; }
.pw-m.warn { border-color: var(--warn); }
.pw-m.warn b { color: var(--warn); }
.pw-m.heavy { border-color: var(--danger); }
.pw-m.heavy b { color: var(--danger); }
.pw-sub { color: var(--muted); font-size: 11.5px; word-break: break-word; }
.pw-flag { display: grid; gap: 2px; font-size: 12px; padding: 6px 8px; border-radius: 8px; background: var(--warn-soft); }
.pw-flag.heavy { background: var(--danger-soft); }
.pw-flag strong { font-size: 12px; }
.pw-note { color: var(--muted); font-size: 11px; }
@media (prefers-color-scheme: dark) { .pw-level.ok { background: #17352a; color: #7fd3a6; } }
`;

function ensureStyle(root) {
  if (!root || root.querySelector?.('style[data-pw]')) return;
  (root instanceof Document ? root.head : root).append(h('style', { 'data-pw': '' }, CSS));
}

/**
 * @param {object} o
 * @param {Function} o.api           background bridge
 * @param {object[]} o.tree          pageInfo.componentTree() of the active FlexiPage ([] if none)
 * @param {string|null} o.layoutId   page layout of this record for the current user
 * @param {string} o.recordId
 * @param {boolean} o.onThisPage     timing is only meaningful for the open page
 * @param {ShadowRoot|Document} o.root  where to put the stylesheet
 */
export function pageWeightCard({ api, tree, layoutId, recordId, onThisPage, root }) {
  ensureStyle(root);
  const comps = countComponents(tree);
  const timing = onThisPage && typeof performance !== 'undefined' ? timingSummary({
    navigation: performance.getEntriesByType('navigation')[0] ?? null,
    resources: performance.getEntriesByType('resource'),
  }) : null;
  const card = h('div', { class: 'pw', role: 'region', 'aria-label': t('Sayfa ağırlığı') });
  const draw = (layout, layoutNote) => {
    const score = scoreWeight({
      components: tree.length ? comps.total : null, relatedLists: layout?.relatedLists ?? null,
      layoutFields: layout?.fields ?? null, flexiFields: comps.fields, timing,
    });
    const metric = (it) => h('div', { class: `pw-m ${it.status}`, title: it.status === 'unknown' ? t('Alınamadı') : t('Eşik: {n}', { n: `${it.limit}${it.unit ? ` ${it.unit}` : ''}` }) },
      h('b', {}, it.value == null ? '—' : it.unit === 'ms' ? formatMs(it.value) : String(it.value)),
      h('small', {}, t(it.label)), h('i', {}, t('eşik {n}', { n: it.unit === 'ms' ? formatMs(it.limit) : it.limit })));
    const tabs = comps.tabs.filter((tb) => tb.count);
    card.replaceChildren(
      h('div', { class: 'pw-head' }, icon('gauge', 15), h('strong', {}, t('Sayfa ağırlığı')), h('span', { class: `pw-level ${score.level}` }, t(LEVEL_LABELS[score.level]))),
      h('div', { class: 'pw-grid' }, score.items.map(metric)),
      tree.length > 1 || tabs.length ? h('div', { class: 'pw-sub' },
        comps.regions.length ? t('Bölgeler: {list}', { list: comps.regions.map((r) => `${r.name} ${r.count}`).join(' · ') }) : '',
        tabs.length ? [h('br', {}), t('Sekmeler: {list}', { list: tabs.map((tb) => `${tb.title} ${tb.count}`).join(' · ') })] : '') : '',
      ...score.flagged.map((it) => h('div', { class: `pw-flag ${it.status}` },
        h('strong', {}, `${t(it.label)}: ${it.unit === 'ms' ? formatMs(it.value) : it.value} ${it.status === 'heavy' ? t('(eşiğin üstünde)') : t('(eşiğe yakın)')}`), h('span', {}, t(it.hint)))),
      timing ? h('div', { class: 'pw-note' },
        timing.burst ? `${t('Son istek dalgası: {n} aura/UI API isteği, {ms}, ~{kb} KB.', { n: timing.burst.requests, ms: formatMs(timing.burst.ms), kb: timing.burst.kb })} ` : '',
        timing.pageLoadMs != null ? `${t('İlk sayfa yüklemesi: {ms}.', { ms: formatMs(timing.pageLoadMs) })} ` : '',
        t('Süreler yaklaşıktır (Lightning EPT değeri dışarı açık değil); sayfayı yeniledikten sonra ölçün.')) : '',
      layoutNote ? h('div', { class: 'pw-note' }, layoutNote) : '');
  };
  draw(null, t('Layout bilgisi alınıyor…'));
  (async () => {
    if (layoutId) {
      try {
        const rec = await api('toolingRecord', 'Layout', layoutId);
        const s = layoutSummary(rec?.Metadata);
        return draw({ fields: s.fields.length, relatedLists: s.relatedLists }, t('Layout: {name} · {n} bölüm.', { name: rec?.Name ?? layoutId, n: s.sections }));
      } catch { /* fall back to the UI API layout below */ }
    }
    const ui = await api('recordLayout', recordId).catch(() => null);
    draw(ui ? { fields: uiLayoutFieldCount(ui), relatedLists: null } : null, ui ? t('Related list sayısı alınamadı (Tooling Layout okunamadı).') : t('Layout okunamadı.'));
  })();
  return card;
}
