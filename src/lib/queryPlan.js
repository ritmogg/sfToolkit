// SOQL query plan (REST `query/?explain=`) formatting with Turkish explanations. Pure functions.
import { t, tk, locale } from '../i18n/index.js';

export const OPERATION_LABELS = {
  Index: 'Index',
  TableScan: tk('Tablo taraması'),
  Sharing: tk('Paylaşım indeksi'),
  Other: tk('Diğer (iç optimizasyon)'),
};

const nf = (n) => (Number.isFinite(n) ? n.toLocaleString(locale()) : '—');

/** Turkish verdict for one plan's relativeCost (< 1 selective, > 1 risk of a full scan). */
export function costVerdict(cost) {
  if (!Number.isFinite(cost)) return { tone: '', label: t('Bilinmiyor'), text: t('Maliyet bilgisi yok.') };
  if (cost < 1) return { tone: 'ok', label: t('Seçici'), text: t('Seçici: maliyet 1\'in altında, Salesforce bu planı verimli buluyor (genelde index kullanılır).') };
  if (cost === 1) return { tone: 'warn', label: t('Sınırda'), text: t('Sınırda: seçicilik eşiğinde; veri büyüdükçe tablo taramasına dönebilir.') };
  return { tone: 'danger', label: t('Seçici değil'), text: t('Seçici değil: tablo taraması riski. Büyük nesnelerde yavaş çalışır, trigger içinde "non-selective query" hatası verebilir.') };
}

/** Plan rows in Salesforce's order (cheapest first; the first one is used). */
export function formatPlans(response) {
  const plans = Array.isArray(response?.plans) ? response.plans : [];
  return plans.map((p, i) => {
    const cost = Number(p.relativeCost);
    const cardinality = Number(p.cardinality);
    // The REST API spells it sobjectCardinality (docs: sObjectCardinality); accept both.
    const total = Number(p.sobjectCardinality ?? p.sObjectCardinality);
    return {
      chosen: i === 0,
      operation: p.leadingOperationType ?? '',
      operationLabel: OPERATION_LABELS[p.leadingOperationType] ? t(OPERATION_LABELS[p.leadingOperationType]) : (p.leadingOperationType ?? '—'),
      sobject: p.sobjectType ?? '',
      cost,
      costText: Number.isFinite(cost) ? cost.toLocaleString(locale(), { maximumFractionDigits: 3 }) : '—',
      cardinality,
      sObjectCardinality: total,
      cardinalityText: `${nf(cardinality)} / ${nf(total)}`,
      ratio: total > 0 && Number.isFinite(cardinality) ? cardinality / total : null,
      fields: Array.isArray(p.fields) ? p.fields : [],
      notes: (Array.isArray(p.notes) ? p.notes : []).map((n) => ({
        description: n.description ?? '',
        fields: Array.isArray(n.fields) ? n.fields : [],
        table: n.tableEnumOrId ?? '',
      })),
      verdict: costVerdict(cost),
    };
  });
}

/** Headline for the chosen (first) plan. */
export function planSummary(rows) {
  if (!rows.length) return { tone: '', title: t('Plan dönmedi'), text: t('Salesforce bu sorgu için plan döndürmedi.') };
  const best = rows[0];
  const pct = best.ratio == null ? '' : ` ${t('Tahmini {n} kayıt; nesnedeki {total} kaydın yüzde {pct} kadarı.', { n: nf(best.cardinality), total: nf(best.sObjectCardinality), pct: (best.ratio * 100).toLocaleString(locale(), { maximumFractionDigits: 1 }) })}`;
  const how = best.operation === 'Index'
    ? (best.fields.length ? t('Index kullanılıyor ({fields}).', { fields: best.fields.join(', ') }) : t('Index kullanılıyor.'))
    : best.operation === 'TableScan' ? t('Index kullanılamıyor; tüm tablo taranıyor.')
      : best.operation === 'Sharing' ? t('Kullanıcının paylaşım (sharing) kayıtları üzerinden gidiliyor.')
        : t('Önde gelen işlem: {op}.', { op: best.operationLabel });
  // Small objects: a full scan can still cost < 1 — say so instead of claiming an index.
  const verdict = best.operation === 'TableScan' && best.cost < 1
    ? t('Nesnedeki kayıt az olduğu için tarama şimdilik ucuz; veri büyüdükçe index\'li bir filtre (seçici WHERE) gerekebilir.')
    : best.verdict.text;
  return { tone: best.verdict.tone, title: t('{label} · maliyet {cost}', { label: best.verdict.label, cost: best.costText }), text: `${how}${pct} ${verdict}` };
}

/** All notes across plans, de-duplicated (they repeat per plan). */
export function planNotes(rows) {
  const seen = new Map();
  for (const r of rows) for (const n of r.notes) {
    const key = `${n.description}|${n.fields.join(',')}|${n.table}`;
    if (!seen.has(key)) seen.set(key, n);
  }
  return [...seen.values()];
}

export const PLAN_HELP = [
  tk('relativeCost < 1: sorgu seçici, index kullanılabilir.'),
  tk('relativeCost > 1: seçici değil, tablo taraması riski (WHERE\'e index\'li alan ekleyin: Id, Name, OwnerId, CreatedDate, SystemModstamp, lookup alanları, External ID / unique alanlar).'),
  tk('Kardinalite: Salesforce\'un döneceğini tahmin ettiği kayıt sayısı; sObject kardinalitesi: nesnedeki toplam kayıt.'),
  tk('Plan sorguyu çalıştırmaz; istatistikler Salesforce\'un tahminidir.'),
];
