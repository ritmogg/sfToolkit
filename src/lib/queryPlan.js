// SOQL query plan (REST `query/?explain=`) formatting with Turkish explanations. Pure functions.

export const OPERATION_LABELS = {
  Index: 'Index',
  TableScan: 'Tablo taraması',
  Sharing: 'Paylaşım indeksi',
  Other: 'Diğer (iç optimizasyon)',
};

const nf = (n) => (Number.isFinite(n) ? n.toLocaleString('tr-TR') : '—');

/** Turkish verdict for one plan's relativeCost (< 1 selective, > 1 risk of a full scan). */
export function costVerdict(cost) {
  if (!Number.isFinite(cost)) return { tone: '', label: 'Bilinmiyor', text: 'Maliyet bilgisi yok.' };
  if (cost < 1) return { tone: 'ok', label: 'Seçici', text: 'Seçici: maliyet 1\'in altında, Salesforce bu planı verimli buluyor (genelde index kullanılır).' };
  if (cost === 1) return { tone: 'warn', label: 'Sınırda', text: 'Sınırda: seçicilik eşiğinde; veri büyüdükçe tablo taramasına dönebilir.' };
  return { tone: 'danger', label: 'Seçici değil', text: 'Seçici değil: tablo taraması riski. Büyük nesnelerde yavaş çalışır, trigger içinde "non-selective query" hatası verebilir.' };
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
      operationLabel: OPERATION_LABELS[p.leadingOperationType] ?? p.leadingOperationType ?? '—',
      sobject: p.sobjectType ?? '',
      cost,
      costText: Number.isFinite(cost) ? cost.toLocaleString('tr-TR', { maximumFractionDigits: 3 }) : '—',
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
  if (!rows.length) return { tone: '', title: 'Plan dönmedi', text: 'Salesforce bu sorgu için plan döndürmedi.' };
  const best = rows[0];
  const pct = best.ratio == null ? '' : ` Tahmini ${nf(best.cardinality)} kayıt; nesnedeki ${nf(best.sObjectCardinality)} kaydın yüzde ${(best.ratio * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} kadarı.`;
  const how = best.operation === 'Index'
    ? `Index kullanılıyor${best.fields.length ? ` (${best.fields.join(', ')})` : ''}.`
    : best.operation === 'TableScan' ? 'Index kullanılamıyor; tüm tablo taranıyor.'
      : best.operation === 'Sharing' ? 'Kullanıcının paylaşım (sharing) kayıtları üzerinden gidiliyor.'
        : `Önde gelen işlem: ${best.operationLabel}.`;
  // Small objects: a full scan can still cost < 1 — say so instead of claiming an index.
  const verdict = best.operation === 'TableScan' && best.cost < 1
    ? 'Nesnedeki kayıt az olduğu için tarama şimdilik ucuz; veri büyüdükçe index\'li bir filtre (seçici WHERE) gerekebilir.'
    : best.verdict.text;
  return { tone: best.verdict.tone, title: `${best.verdict.label} · maliyet ${best.costText}`, text: `${how}${pct} ${verdict}` };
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
  'relativeCost < 1: sorgu seçici, index kullanılabilir.',
  'relativeCost > 1: seçici değil, tablo taraması riski (WHERE\'e index\'li alan ekleyin: Id, Name, OwnerId, CreatedDate, SystemModstamp, lookup alanları, External ID / unique alanlar).',
  'Kardinalite: Salesforce\'un döneceğini tahmin ettiği kayıt sayısı; sObject kardinalitesi: nesnedeki toplam kayıt.',
  'Plan sorguyu çalıştırmaz; istatistikler Salesforce\'un tahminidir.',
];
