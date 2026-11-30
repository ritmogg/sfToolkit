// Apex test coverage (Tooling ApexCodeCoverageAggregate / ApexOrgWideCoverage): rows, totals,
// filters, CSV and per-line annotation. Pure functions (tested in Node). Read-only: tests are
// never run from here; data is from the org's last test run.

import { fold } from '../content/panelData.js';
import { escapeSoql } from './sfApi.js';
import { t, tk, locale } from '../i18n/index.js';

/** Salesforce deploy rule: 75% org-wide, every trigger > 0%. */
export const COVERAGE_TARGET = 0.75;

export const AGGREGATE_QUERY = 'SELECT ApexClassOrTriggerId, ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate';
export const ORG_WIDE_QUERY = 'SELECT PercentCovered FROM ApexOrgWideCoverage';
// Triggers without an aggregate row have never run in a test: 0% and a deploy blocker.
export const TRIGGER_QUERY = 'SELECT Id, Name, TableEnumOrId, Status FROM ApexTrigger WHERE NamespacePrefix = null ORDER BY Name';

export const SETUP_TEST_EXECUTION = '/lightning/setup/ApexTestQueue/home';
export const setupUrlFor = (row) => `/lightning/setup/${row.type === 'trigger' ? 'ApexTriggers' : 'ApexClasses'}/page?address=${encodeURIComponent(`/${row.id}`)}`;

export const typeOfId = (id) => (String(id ?? '').startsWith('01q') ? 'trigger' : 'class');

/** Detail queries: the Coverage JSON can only be read for one row at a time; Body from Tooling. */
export function coverageDetailQuery(id) {
  return `SELECT ApexClassOrTriggerId, NumLinesCovered, NumLinesUncovered, Coverage FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '${escapeSoql(id)}'`;
}
export function bodyQuery(id) {
  return `SELECT Id, Name, Body FROM ${typeOfId(id) === 'trigger' ? 'ApexTrigger' : 'ApexClass'} WHERE Id = '${escapeSoql(id)}'`;
}

export function statusOf(row) {
  if (row.noData) return 'nodata';
  if (!row.total) return 'empty';
  if (!row.covered) return 'zero';
  if (row.pct < COVERAGE_TARGET) return 'low';
  return 'ok';
}

export const STATUS_INFO = {
  nodata: { label: tk('Test edilmemiş'), tone: 'danger' },
  zero: { label: tk('%0'), tone: 'danger' },
  low: { label: tk('%75 altı'), tone: 'warn' },
  ok: { label: tk('Yeterli'), tone: 'ok' },
  empty: { label: tk('Satır yok'), tone: '' },
};

/**
 * One row per class/trigger. `triggers` (optional) adds triggers missing from the aggregate.
 */
export function coverageRows(aggregates, triggers = []) {
  const byId = new Map();
  for (const a of aggregates ?? []) {
    const id = a.ApexClassOrTriggerId;
    if (!id) continue;
    // Several rows per id can exist briefly; keep the larger line count.
    const covered = Number(a.NumLinesCovered ?? 0);
    const uncovered = Number(a.NumLinesUncovered ?? 0);
    const prev = byId.get(id);
    if (prev && prev.total >= covered + uncovered) continue;
    byId.set(id, { id, name: a.ApexClassOrTrigger?.Name ?? id, type: typeOfId(id), covered, uncovered, total: covered + uncovered });
  }
  for (const t of triggers ?? []) {
    if (byId.has(t.Id)) {
      byId.get(t.Id).object = t.TableEnumOrId ?? '';
      continue;
    }
    if (t.Status && t.Status !== 'Active') continue;
    byId.set(t.Id, { id: t.Id, name: t.Name, type: 'trigger', covered: 0, uncovered: 0, total: 0, noData: true, object: t.TableEnumOrId ?? '' });
  }
  return [...byId.values()].map((r) => {
    const pct = r.total ? r.covered / r.total : r.noData ? 0 : null;
    const row = { ...r, pct };
    row.status = statusOf(row);
    row.blocker = row.type === 'trigger' && (row.noData || (row.total > 0 && row.covered === 0));
    return row;
  });
}

/** Lowest coverage first; rows without lines last; then by name. */
export function sortCoverage(rows) {
  return [...rows].sort((a, b) => (a.pct ?? 2) - (b.pct ?? 2) || b.uncovered - a.uncovered || a.name.localeCompare(b.name, locale()));
}

export function coverageTotals(rows) {
  const covered = rows.reduce((s, r) => s + r.covered, 0);
  const total = rows.reduce((s, r) => s + r.total, 0);
  return {
    count: rows.length,
    classes: rows.filter((r) => r.type === 'class').length,
    triggers: rows.filter((r) => r.type === 'trigger').length,
    covered,
    uncovered: total - covered,
    total,
    pct: total ? covered / total : null,
    low: rows.filter((r) => r.status === 'low').length,
    zero: rows.filter((r) => r.status === 'zero' || r.status === 'nodata').length,
    blockers: rows.filter((r) => r.blocker).length,
  };
}

/** Org-wide percent from ApexOrgWideCoverage (0–100), or null. */
export function orgWidePercent(records) {
  const v = records?.[0]?.PercentCovered;
  return v == null ? null : Number(v);
}

export const FILTERS = [
  { value: 'all', label: tk('Tümü') },
  { value: 'problems', label: tk('%75 altı') },
  { value: 'zero', label: tk('%0') },
  { value: 'blockers', label: tk('Deploy engeli') },
];

export function filterCoverage(rows, { q = '', type = '', filter = 'all' } = {}) {
  const f = fold(q.trim());
  return rows.filter((r) => (!type || r.type === type)
    && (filter === 'all'
      || (filter === 'problems' && ['low', 'zero', 'nodata'].includes(r.status))
      || (filter === 'zero' && ['zero', 'nodata'].includes(r.status))
      || (filter === 'blockers' && r.blocker))
    && (!f || fold(`${r.name} ${r.object ?? ''}`).includes(f)));
}

export const formatPct = (p) => (p == null ? '—' : t('%{p}', { p: (p * 100).toLocaleString(locale(), { maximumFractionDigits: 1 }) }));

// Turkish keys; csvColumns() / csvRows() return them in the UI language.
export const CSV_COLUMNS = [tk('Ad'), tk('Tür'), tk('Kapsam %'), tk('Kapsanan satır'), tk('Kapsanmayan satır'), tk('Toplam satır'), tk('Durum'), tk('Deploy engeli'), 'Id'];
export const csvColumns = () => CSV_COLUMNS.map((c) => t(c));
export function csvRows(rows) {
  const [ad, tur, pct, cov, unc, tot, durum, engel] = csvColumns();
  return rows.map((r) => ({
    [ad]: r.name,
    [tur]: r.type === 'trigger' ? 'Trigger' : t('Sınıf'),
    [pct]: r.pct == null ? '' : (r.pct * 100).toFixed(1),
    [cov]: r.covered,
    [unc]: r.uncovered,
    [tot]: r.total,
    [durum]: STATUS_INFO[r.status] ? t(STATUS_INFO[r.status].label) : r.status,
    [engel]: r.blocker ? t('Evet') : '',
    Id: r.id,
  }));
}

/**
 * Source lines with their coverage state from the aggregate's Coverage field
 * ({ coveredLines: [n], uncoveredLines: [n] }, 1-based).
 */
export function annotateLines(body, coverage) {
  const covered = new Set(coverage?.coveredLines ?? []);
  const uncovered = new Set(coverage?.uncoveredLines ?? []);
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  return lines.map((text, i) => {
    const n = i + 1;
    return { n, text, state: uncovered.has(n) ? 'uncovered' : covered.has(n) ? 'covered' : null };
  });
}

/** Consecutive uncovered line ranges, for "next uncovered" navigation: [[from, to]]. */
export function uncoveredRanges(lines) {
  const out = [];
  for (const l of lines) {
    if (l.state !== 'uncovered') continue;
    const last = out.at(-1);
    if (last && last[1] === l.n - 1) last[1] = l.n;
    else out.push([l.n, l.n]);
  }
  return out;
}
