// "Sayfa ağırlığı": how heavy a Lightning record page is — FlexiPage components, related
// lists and fields on the page layout, and an approximate load timing. Pure (Node-tested).
import { tk, t, locale } from '../i18n/index.js';

export const THRESHOLDS = { components: 25, relatedLists: 12, layoutFields: 150, flexiFields: 100, burstMs: 4000, burstRequests: 40 };
const WARN_RATIO = 0.8;

/**
 * Component counts of a FlexiPage tree (pageInfo.componentTree): total, per region and per tab.
 * Dynamic Forms fields are counted separately (`fields`).
 */
export function countComponents(tree) {
  const tabs = [];
  let fields = 0;
  const count = (items, inTab) => {
    let n = 0;
    for (const it of items ?? []) {
      if (it.kind === 'field') { fields++; continue; }
      const isTab = it.name === 'flexipage:tab';
      let inner = 0;
      for (const g of it.children ?? []) inner += count(g.items, inTab || isTab);
      if (isTab) tabs.push({ title: it.title || it.label || t('Sekme'), count: inner });
      // Structural wrappers (tab, accordion section, column) are not counted as components.
      n += (/^flexipage:(tab|accordionSection|column|fieldSection)$/.test(it.name) ? 0 : 1) + inner;
    }
    return n;
  };
  const regions = (tree ?? []).map((r) => ({ name: r.name, count: count(r.items, false) }));
  return { total: regions.reduce((a, r) => a + r.count, 0), regions, tabs, fields };
}

/** Fields (with behavior) and related lists of a page layout's Tooling Metadata. */
export function layoutSummary(meta) {
  const fields = [];
  const seen = new Set();
  for (const s of meta?.layoutSections ?? []) {
    for (const c of s.layoutColumns ?? []) {
      for (const it of c.layoutItems ?? []) {
        if (!it.field || seen.has(it.field)) continue;
        seen.add(it.field);
        fields.push({ field: it.field, behavior: it.behavior ?? null });
      }
    }
  }
  return { fields, sections: (meta?.layoutSections ?? []).length, relatedLists: (meta?.relatedLists ?? []).length };
}

/** Field count of a UI API record-ui layout (fallback when Tooling Layout metadata is unavailable). */
export function uiLayoutFieldCount(layout) {
  const names = new Set();
  for (const s of layout?.sections ?? []) {
    for (const row of s.layoutRows ?? []) {
      for (const it of row.layoutItems ?? []) {
        for (const c of it.layoutComponents ?? []) if (c.componentType === 'Field' && c.apiName) names.add(c.apiName);
      }
    }
  }
  return names.size;
}

const API_RE = /\/aura\b|\/ui-api\/|\/webruntime\/api\/|\/services\/data\//;

/**
 * Approximate timing from Performance entries. Lightning is a single-page app, so the
 * record page's own load is the last "burst" of aura / UI API requests: requests that
 * start less than `gapMs` after the previous one ended.
 * @param {{navigation?: object, resources?: object[], gapMs?: number}} input
 */
export function timingSummary({ navigation = null, resources = [], gapMs = 2000 } = {}) {
  const api = resources.filter((r) => API_RE.test(r.name ?? '')).sort((a, b) => a.startTime - b.startTime);
  let burst = [];
  let end = -Infinity;
  for (const r of api) {
    if (burst.length && r.startTime - end > gapMs) { burst = []; end = -Infinity; }
    burst.push(r);
    end = Math.max(end, r.responseEnd || r.startTime);
  }
  const bytes = burst.reduce((a, r) => a + (r.transferSize ?? 0), 0);
  const nav = navigation && navigation.loadEventEnd > 0 ? Math.round(navigation.loadEventEnd) : null;
  return {
    pageLoadMs: nav,
    domReadyMs: navigation?.domContentLoadedEventEnd > 0 ? Math.round(navigation.domContentLoadedEventEnd) : null,
    apiRequests: api.length,
    burst: burst.length ? {
      requests: burst.length,
      ms: Math.round(end - burst[0].startTime),
      kb: Math.round(bytes / 1024),
      startedMs: Math.round(burst[0].startTime),
    } : null,
  };
}

const status = (value, limit) => (value == null ? 'unknown' : value > limit ? 'heavy' : value > limit * WARN_RATIO ? 'warn' : 'ok');
const RANK = { ok: 0, unknown: 0, warn: 1, heavy: 2 };

export const LEVEL_LABELS = { ok: tk('Hafif'), warn: tk('Orta'), heavy: tk('Ağır') };

/**
 * Scores the page. Each metric: {id, label, value, limit, status, hint}; `level` is the worst status.
 * @param {{components?: number, relatedLists?: number|null, layoutFields?: number|null, flexiFields?: number, timing?: object|null}} m
 */
export function scoreWeight(m, th = THRESHOLDS) {
  const items = [
    { id: 'components', label: tk('Bileşen (FlexiPage)'), value: m.components ?? null, limit: th.components,
      hint: tk('Her bileşen ayrı yüklenir ve çizilir. Az kullanılanları kaldırın ya da varsayılan olmayan bir sekmeye taşıyın: Lightning açık olmayan sekmeleri ilk açılışta yüklemez.') },
    { id: 'relatedLists', label: tk('Related list'), value: m.relatedLists ?? null, limit: th.relatedLists,
      hint: tk('Her related list ayrı bir sorgu demek. Gereksizleri layout\'tan kaldırın; gerekenleri "Related" sekmesine ya da Related List – Single bileşenine alın.') },
    { id: 'layoutFields', label: tk('Layout alanı'), value: m.layoutFields ?? null, limit: th.layoutFields,
      hint: tk('Çok alan ilk çizimi yavaşlatır. Nadir kullanılan alanları ayrı bir bölüme/sekmeye taşıyın ya da Dynamic Forms ile görünürlük kuralı verin.') },
  ];
  if (m.flexiFields) {
    items.push({ id: 'flexiFields', label: tk('Dynamic Forms alanı'), value: m.flexiFields, limit: th.flexiFields,
      hint: tk('Dynamic Forms alanları da tek tek çizilir. Sekmelere ve görünürlük kurallarına bölün.') });
  }
  if (m.timing?.burst) {
    items.push({ id: 'burst', label: tk('Son yükleme (yaklaşık)'), value: m.timing.burst.ms, limit: th.burstMs, unit: 'ms',
      hint: tk('Sayfanın son aura / UI API istek dalgası uzun sürdü. Bileşen ve related list sayısını azaltmak, ağır özel bileşenleri sekmeye almak genelde en çok kazandırır.') });
    items.push({ id: 'requests', label: tk('İstek (son dalga)'), value: m.timing.burst.requests, limit: th.burstRequests,
      hint: tk('Çok sayıda sunucu isteği: her bileşen ve related list kendi verisini ister.') });
  }
  for (const it of items) it.status = status(it.value, it.limit);
  const level = items.reduce((w, it) => (RANK[it.status] > RANK[w] ? it.status : w), 'ok');
  return { level, items, flagged: items.filter((it) => it.status === 'heavy' || it.status === 'warn') };
}

export const formatMs = (ms) => (ms == null ? '—' : ms >= 1000 ? t('{n} sn', { n: (ms / 1000).toLocaleString(locale(), { maximumFractionDigits: 1 }) }) : `${ms} ms`);
