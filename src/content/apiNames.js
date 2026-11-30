// Shows field API names next to field labels on Lightning record pages.
// Loaded by the content script via dynamic import; label matching is pure and unit tested.
import { t } from '../i18n/index.js';

const STYLE_ID = 'sft-api-style';
const MARK = 'data-sft-api';
const LABEL_SELECTORS = [
  '.test-id__field-label',
  'label.slds-form-element__label',
  'span.slds-form-element__label',
  'records-highlights-details-item p[title]',
];

export function normalizeLabel(text) {
  return String(text ?? '')
    .replace(/^\s*\*\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('tr');
}

/**
 * label -> [apiName], also indexing reference fields without their trailing " ID"
 * and as "<Object> <Label>" (layouts show OwnerId as "Account Owner").
 */
/** Label shown on the page layout → field API names (layouts rename fields, e.g. Case SuppliedName is "Web Name"). */
export function layoutLabels(layout) {
  const out = [];
  for (const section of layout?.sections ?? []) {
    for (const row of section.layoutRows ?? []) {
      for (const item of row.layoutItems ?? []) {
        const names = (item.layoutComponents ?? []).filter((c) => c.componentType === 'Field' && c.apiName).map((c) => c.apiName);
        if (item.label && names.length) out.push({ label: item.label, names });
      }
    }
  }
  return out;
}

export function buildLabelIndex(fields, objectLabel = '', layout = null) {
  const index = new Map();
  // The record's own layout is authoritative for the labels it shows; describe fills in the rest.
  const fromLayout = new Map();
  for (const { label, names } of layoutLabels(layout)) {
    const key = normalizeLabel(label);
    fromLayout.set(key, [...new Set([...(fromLayout.get(key) ?? []), ...names])]);
  }
  const add = (label, name) => {
    const key = normalizeLabel(label);
    if (!key) return;
    if (!index.has(key)) index.set(key, []);
    if (!index.get(key).includes(name)) index.get(key).push(name);
  };
  for (const f of fields) add(f.label, f.name);
  for (const f of fields) {
    if (f.type === 'reference' && / ID$/i.test(f.label)) {
      const short = normalizeLabel(f.label.replace(/ ID$/i, ''));
      if (!index.has(short)) add(f.label.replace(/ ID$/i, ''), f.name);
      const prefixed = `${objectLabel} ${f.label.replace(/ ID$/i, '')}`;
      if (objectLabel && !index.has(normalizeLabel(prefixed))) add(prefixed, f.name);
    }
  }
  for (const [key, names] of fromLayout) index.set(key, names);
  return index;
}

export function lookup(index, labelText) {
  return index.get(normalizeLabel(labelText)) ?? null;
}

function labelTextOf(el) {
  if (el.matches('p[title]')) return el.getAttribute('title');
  // Skip required markers and help-text buttons rendered inside the label.
  const clone = el.cloneNode(true);
  clone.querySelectorAll('abbr, button, .slds-assistive-text, [data-sft-badge]').forEach((n) => n.remove());
  return clone.textContent;
}

function ensureStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    [data-sft-badge] {
      display: inline-block; margin-left: 6px; padding: 0 5px; border-radius: 4px;
      font: 500 10.5px/16px ui-monospace, SFMono-Regular, Menlo, monospace;
      background: #e8f2fd; color: #0b5cab; border: 1px solid #b6d4f5;
      cursor: copy; vertical-align: middle; white-space: nowrap; text-transform: none; letter-spacing: 0;
    }
    [data-sft-badge].below { display: table; margin: 1px 0 2px; }
    [data-sft-badge]:hover { background: #0176d3; color: #fff; border-color: #0176d3; }
    [data-sft-badge].copied { background: #2e844a; color: #fff; border-color: #2e844a; }`;
  doc.head.append(style);
}

/** Adds badges to every not-yet-processed label. Returns how many were added. */
export function annotate(doc, index) {
  ensureStyle(doc);
  let added = 0;
  for (const el of doc.querySelectorAll(LABEL_SELECTORS.join(','))) {
    if (el.hasAttribute(MARK)) continue;
    el.setAttribute(MARK, '');
    const names = lookup(index, labelTextOf(el));
    if (!names) continue;
    const badge = doc.createElement('span');
    badge.setAttribute('data-sft-badge', '');
    badge.textContent = names.join(' | ');
    badge.title = t('API adı · kopyalamak için tıklayın');
    badge.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      navigator.clipboard.writeText(names[0]).then(() => {
        badge.classList.add('copied');
        setTimeout(() => badge.classList.remove('copied'), 900);
      });
    });
    // Highlights-panel labels are fixed-width with ellipsis; put the badge under them instead.
    if (el.matches('p[title]')) {
      badge.classList.add('below');
      el.after(badge);
    } else {
      el.append(badge);
    }
    added++;
  }
  return added;
}

export function clear(doc) {
  doc.querySelectorAll('[data-sft-badge]').forEach((b) => b.remove());
  doc.querySelectorAll(`[${MARK}]`).forEach((el) => el.removeAttribute(MARK));
}
