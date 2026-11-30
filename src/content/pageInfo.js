// Which Lightning record page (FlexiPage) and page layout a record page uses, and
// the component tree of that FlexiPage. Pure — unit tested in Node.
import { tk, t } from '../i18n/index.js';

export const MASTER_RECORD_TYPE = '012000000000000AAA';

const KNOWN = {
  'force:highlightsPanel': 'Highlights Panel',
  'force:detailPanel': 'Record Detail',
  'force:relatedListContainer': 'Related Lists',
  'force:relatedListSingleContainer': 'Related List – Single',
  'lst:dynamicRelatedList': 'Dynamic Related List',
  'force:recordDetailPanelMobile': tk('Record Detail (mobil)'),
  'flexipage:tabset': 'Tabs',
  'flexipage:tab': 'Tab',
  'flexipage:accordion': 'Accordion',
  'flexipage:accordionSection': 'Accordion Section',
  'flexipage:fieldSection': 'Field Section',
  'flexipage:column': 'Column',
  'flexipage:richText': 'Rich Text',
  'flexipage:reportChart': 'Report Chart',
  'flexipage:filterListCard': 'List View',
  'flexipage:visualforcePage': 'Visualforce',
  'runtime_sales_activities:activityPanel': 'Activities',
  'forceChatter:recordFeedContainer': 'Chatter',
  'forceChatter:feed': 'Chatter Feed',
  'flowruntime:interview': 'Flow',
  'runtime_sales_pathassistant:pathAssistant': 'Path',
  'console:historyRelatedList': 'Field History',
  'force:recordPathAssistant': 'Path',
};

/** "account_record_page_sheet" from forcegenerated-flexipage_account_record_page_sheet_account__view_js___lmt___123. */
export function flexipageKeyFromTag(tag, sobject) {
  const m = String(tag).toLowerCase().match(/^forcegenerated-flexipage_(.+?)__view_js/);
  if (!m) return null;
  const suffix = `_${String(sobject).toLowerCase()}`;
  return m[1].endsWith(suffix) ? m[1].slice(0, -suffix.length) : m[1];
}

export function matchFlexiPage(pages, key) {
  if (!key) return null;
  return pages.find((p) => (p.NamespacePrefix ? `${p.NamespacePrefix}__${p.DeveloperName}` : p.DeveloperName).toLowerCase() === key) ?? null;
}

export function prettyComponent(name) {
  if (KNOWN[name]) return t(KNOWN[name]);
  const local = String(name).split(':').pop();
  return local.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}

const isCustom = (name) => /^c:/.test(name) || (/^\w+:/.test(name) && !/^(force|flexipage|forceChatter|runtime_\w+|lst|flowruntime|console|forceCommunity|wave|analytics|record_flexipage)\b/.test(name));

const TAB_TITLES = { 'Standard.Tab.details': 'Details', 'Standard.Tab.relatedLists': 'Related', 'Standard.Tab.activity': 'Activity', 'Standard.Tab.feed': 'Chatter', 'Standard.Tab.collaborate': 'Collaborate', 'Standard.Tab.news': 'News' };

/**
 * Region → component tree, nesting facets (tab bodies, accordion sections…) under the component that references them.
 * @returns {{name: string, items: object[]}[]}
 */
export function componentTree(metadata) {
  const regions = metadata?.flexiPageRegions ?? [];
  const byName = new Map(regions.map((r) => [r.name, r]));
  const used = new Set();

  const build = (region, seen) => (region.itemInstances ?? []).map((it) => {
    if (it.fieldInstance) {
      const f = it.fieldInstance;
      return { kind: 'field', identifier: f.identifier, name: f.fieldItem?.replace(/^Record\./, ''), label: f.fieldItem?.replace(/^Record\./, ''), hasRule: Boolean(f.visibilityRule), rule: f.visibilityRule ?? null, children: [] };
    }
    const c = it.componentInstance ?? {};
    const props = Object.fromEntries((c.componentInstanceProperties ?? []).map((p) => [p.name, p.value]));
    const children = [];
    for (const [prop, value] of Object.entries(props)) {
      const facet = byName.get(value);
      if (facet && facet.type === 'Facet' && !seen.has(value)) {
        used.add(value);
        children.push({ prop, name: value, items: build(facet, new Set([...seen, value])) });
      }
    }
    const title = props.title ?? props.label ?? props.sectionTitle ?? null;
    return {
      kind: 'component',
      identifier: c.identifier ?? null,
      name: c.componentName,
      label: prettyComponent(c.componentName),
      title: title ? TAB_TITLES[title] ?? title : null,
      custom: isCustom(c.componentName ?? ''),
      hasRule: Boolean(c.visibilityRule),
      rule: c.visibilityRule ?? null,
      children,
    };
  });

  const top = regions.filter((r) => r.type !== 'Facet').map((r) => ({ name: r.name, items: build(r, new Set()) }));
  return top;
}

/** Flat list of every component node (for counts and identifier lookups). */
export function flattenTree(tree) {
  const out = [];
  const walk = (items) => items.forEach((n) => { out.push(n); n.children.forEach((g) => walk(g.items)); });
  tree.forEach((r) => walk(r.items));
  return out;
}

/** Readable name from a DOM data-component-id (force_highlightsPanel → Highlights Panel). */
export function labelFromComponentId(id) {
  const m = String(id).match(/^([a-zA-Z]+(?:_[a-z]+)?)_([a-zA-Z]\w*)$/);
  if (!m) return id;
  const name = `${m[1]}:${m[2]}`;
  return prettyComponent(name);
}

// --- Visibility rules ------------------------------------------------------------

const OPERATORS = {
  EQUAL: tk('eşittir'), NE: tk('eşit değil'), GT: tk('büyüktür'), GE: tk('büyük veya eşit'), LT: tk('küçüktür'), LE: tk('küçük veya eşit'),
  CONTAINS: tk('içerir'), NOT_CONTAINS: tk('içermez'), STARTS_WITH: tk('ile başlar'),
};
const SCOPES = [
  // The scope text doubles as a logic value ('Kayıt'); views show it with t().
  [/^Record\./, tk('Kayıt')],
  [/^\$User\./, tk('Kullanıcı')],
  [/^\$Permission\.CustomPermission\./, tk('Özel yetki')],
  [/^\$Permission\.StandardPermission\./, tk('Standart yetki')],
  [/^\$Permission\./, tk('Yetki')],
  [/^\$Client\./, tk('Cihaz')],
];
export const FORM_FACTORS = { Large: tk('Masaüstü'), Medium: tk('Tablet'), Small: tk('Telefon') };

/** {!Record.Status} → { raw: 'Record.Status', scope: 'Kayıt', path: 'Status' } */
export function ruleOperand(value) {
  const raw = String(value ?? '').replace(/^\{!\s*|\s*\}$/g, '');
  const hit = SCOPES.find(([re]) => re.test(raw));
  return { raw, scope: hit ? hit[1] : null, path: hit ? raw.replace(hit[0], '') : raw };
}

/** Readable rule: logic label + one line per condition (numbered like booleanFilter). */
export function describeRule(rule) {
  const criteria = rule?.criteria ?? [];
  const filter = rule?.booleanFilter?.trim() || null;
  let logic;
  if (!filter) logic = criteria.length > 1 ? t('Tüm koşullar sağlanmalı (VE)') : t('Koşul sağlanmalı');
  else if (/^[\d\s]+(OR[\d\s]+)+$/i.test(filter)) logic = t('Koşullardan biri yeterli (VEYA)');
  else if (/^[\d\s]+(AND[\d\s]+)+$/i.test(filter)) logic = t('Tüm koşullar sağlanmalı (VE)');
  else logic = t('Özel mantık: {logic}', { logic: filter.replace(/\bAND\b/gi, t('VE')).replace(/\bOR\b/gi, t('VEYA')).replace(/\bNOT\b/gi, t('DEĞİL')) });
  return {
    logic,
    filter,
    conditions: criteria.map((c, i) => {
      const left = ruleOperand(c.leftValue);
      const right = c.rightValue ?? '';
      return {
        n: i + 1,
        left,
        operator: OPERATORS[c.operator] ? t(OPERATORS[c.operator]) : c.operator,
        right: left.raw === '$Client.formFactor' ? (FORM_FACTORS[right] ? t(FORM_FACTORS[right]) : right) : right,
      };
    }),
  };
}

const num = (v) => (v !== '' && v !== null && v !== undefined && !Number.isNaN(Number(v)) ? Number(v) : null);

/** true / false / null (unknown) for one condition against the known context. */
export function evaluateCondition(c, { record, formFactor } = {}) {
  const left = ruleOperand(c.leftValue);
  let actual;
  if (left.scope === 'Kayıt' && record && !left.path.includes('.')) { // i18n-ignore (logic value)
    const key = Object.keys(record).find((k) => k.toLowerCase() === left.path.toLowerCase());
    if (!key) return { result: null };
    actual = record[key];
  } else if (left.raw === '$Client.formFactor' && formFactor) {
    actual = formFactor;
  } else {
    return { result: null };
  }
  const expected = c.rightValue ?? '';
  const a = actual === null || actual === undefined ? '' : String(actual);
  const e = String(expected);
  const [na, ne] = [num(a), num(e)];
  const cmp = () => {
    if (na !== null && ne !== null) return Math.sign(na - ne);
    const [da, de] = [Date.parse(a), Date.parse(e)];
    if (!Number.isNaN(da) && !Number.isNaN(de) && /\d{4}-\d{2}-\d{2}/.test(a + e)) return Math.sign(da - de);
    return null;
  };
  const eq = na !== null && ne !== null ? na === ne : a.toLowerCase() === e.toLowerCase();
  let result;
  switch (c.operator) {
    case 'EQUAL': result = eq; break;
    case 'NE': result = !eq; break;
    case 'CONTAINS': result = a.toLowerCase().includes(e.toLowerCase()); break;
    case 'NOT_CONTAINS': result = !a.toLowerCase().includes(e.toLowerCase()); break;
    case 'STARTS_WITH': result = a.toLowerCase().startsWith(e.toLowerCase()); break;
    case 'GT': case 'GE': case 'LT': case 'LE': {
      const d = a === '' ? null : cmp();
      result = d === null ? null : { GT: d > 0, GE: d >= 0, LT: d < 0, LE: d <= 0 }[c.operator];
      break;
    }
    default: result = null;
  }
  return { result, actual: a };
}

/** Three-valued AND/OR/NOT over condition results, following booleanFilter (default: all AND). */
export function evaluateRule(rule, ctx) {
  const results = (rule?.criteria ?? []).map((c) => evaluateCondition(c, ctx));
  const filter = rule?.booleanFilter?.trim() || results.map((_, i) => i + 1).join(' AND ');
  const tokens = filter.match(/\d+|\(|\)|AND|OR|NOT/gi) ?? [];
  let pos = 0;
  const and3 = (x, y) => (x === false || y === false ? false : x === null || y === null ? null : true);
  const or3 = (x, y) => (x === true || y === true ? true : x === null || y === null ? null : false);
  const peek = () => tokens[pos]?.toUpperCase();
  const atom = () => {
    const tok = tokens[pos++];
    if (tok === '(') { const v = orExpr(); pos++; return v; }
    if (tok?.toUpperCase() === 'NOT') { const v = atom(); return v === null ? null : !v; }
    return results[Number(tok) - 1]?.result ?? null;
  };
  const andExpr = () => { let v = atom(); while (peek() === 'AND') { pos++; v = and3(v, atom()); } return v; };
  function orExpr() { let v = andExpr(); while (peek() === 'OR') { pos++; v = or3(v, andExpr()); } return v; }
  return { visible: results.length ? orExpr() : null, results };
}

export const appBuilderUrl = (flexiPageId) => `/visualEditor/appBuilder.app?id=${flexiPageId}`;
export const layoutUrl = (sobject, layoutId) => `/lightning/setup/ObjectManager/${sobject}/PageLayouts/${layoutId}/view`;
