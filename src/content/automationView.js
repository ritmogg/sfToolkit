// "Neler Çalışır?" list: the automation of one object in order of execution.
// Used by the in-page panel (compact, through the background api bridge) and by
// the app module (src/modules/automation.js), which renders the same plan.
// Styles are injected into the container's root (document or the panel's shadow root).
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { EVENTS, EVENT_LABELS, TYPE_LABELS, SOURCE_LABELS, STEP_SOURCE, buildPlan, planCount, loadAutomation, apiRunner } from '../lib/automation.js';
import { t } from '../i18n/index.js';

const CSS = `
.au-plan { list-style: none; margin: 0; padding: 0; display: grid; gap: 0; counter-reset: au; }
.au-step { position: relative; padding: 0 0 14px 34px; }
.au-step::before { counter-increment: au; content: counter(au); position: absolute; left: 0; top: 0; width: 22px; height: 22px; border-radius: 50%;
  display: grid; place-items: center; font-size: 11px; font-weight: 700; background: var(--brand-soft); color: var(--brand); }
.au-step::after { content: ''; position: absolute; left: 10.5px; top: 24px; bottom: 2px; width: 1px; background: var(--border); }
.au-step:last-child::after { display: none; }
.au-step.au-sys::before { background: var(--surface-2); color: var(--muted); }
.au-step.au-empty::before { background: var(--surface-2); color: var(--muted); }
.au-step-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; min-height: 22px; }
.au-step-title { font-weight: 600; }
.au-step.au-sys .au-step-title, .au-step.au-empty .au-step-title { font-weight: 500; color: var(--muted); }
.au-count { font-size: 11px; font-weight: 700; padding: 0 7px; border-radius: 999px; background: var(--brand); color: var(--brand-ink, #fff); }
.au-note { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
.au-items { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; }
.au-item { border: 1px solid var(--border); border-radius: 8px; padding: 7px 10px; background: var(--bg); display: grid; gap: 3px; }
.au-item.off { opacity: .62; }
.au-item-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.au-name { font-weight: 600; word-break: break-word; }
.au-badge { font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 999px; white-space: nowrap; background: var(--surface-2); color: var(--muted); }
.au-badge.t-trigger { background: #efe7fb; color: #6b3fb3; }
.au-badge.t-flow, .au-badge.t-path, .au-badge.t-process { background: #e6f4ee; color: #1f7a4c; }
.au-badge.t-validation { background: #fdecea; color: #b3261e; }
.au-badge.t-workflow { background: #fff2dc; color: #9a5b00; }
.au-badge.t-duplicate, .au-badge.t-assignment, .au-badge.t-autoResponse, .au-badge.t-escalation { background: #e7f0fb; color: #1d5fae; }
.au-tag { font-size: 10.5px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; }
.au-tag.off { color: var(--danger, var(--del)); border-color: currentColor; }
.au-tag.order { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.au-detail { font-size: 12px; color: var(--muted); }
.au-crit { font: 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text); background: var(--surface); border-radius: 6px; padding: 3px 7px; word-break: break-word; white-space: pre-wrap; }
.au-links { display: flex; gap: 4px; margin-left: auto; }
.au-links a { font-size: 11.5px; text-decoration: none; color: var(--brand); padding: 1px 6px; border-radius: 5px; display: inline-flex; align-items: center; gap: 3px; cursor: pointer; }
.au-links a:hover { background: var(--brand-soft); }
.au-none { font-size: 12px; color: var(--muted); }
.au-empty .au-note { font-size: 11.5px; opacity: .8; }
.au-empty { padding-bottom: 10px; }
.au-warn-line { font-size: 12px; color: var(--warn, var(--mod)); margin-top: 2px; }
.au-tooling { font-style: italic; margin-top: 2px; }
.au-more { font-size: 11px; color: var(--muted); border: 1px dashed var(--border); border-radius: 999px; padding: 0 7px; }
.au-warnings { display: flex; gap: 8px; align-items: flex-start; padding: 8px 10px; border-radius: 8px; font-size: 12px;
  background: var(--warn-soft, var(--mod-bg)); color: var(--warn, var(--mod)); }
.au-warnings ul { margin: 2px 0 0; padding-left: 16px; }
@media (prefers-color-scheme: dark) {
  .au-badge.t-trigger { background: #2f2445; color: #c8a9f5; }
  .au-badge.t-flow, .au-badge.t-path, .au-badge.t-process { background: #17352a; color: #7fd3a6; }
  .au-badge.t-validation { background: #3d1d1b; color: #f4a19a; }
  .au-badge.t-workflow { background: #3a2c12; color: #f0c071; }
  .au-badge.t-duplicate, .au-badge.t-assignment, .au-badge.t-autoResponse, .au-badge.t-escalation { background: #1a2c45; color: #91bdf2; }
}
/* compact (panel) */
.au-compact .au-step { padding-left: 28px; padding-bottom: 10px; }
.au-compact .au-step::before { width: 18px; height: 18px; font-size: 10px; }
.au-compact .au-step::after { left: 8.5px; top: 20px; }
.au-compact .au-item { padding: 5px 8px; }
.au-compact .au-note { display: none; }
.au-pview { display: grid; gap: 10px; }
.au-pbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.au-seg { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.au-seg button { border: 0; background: none; padding: 4px 9px; font-size: 12px; cursor: pointer; color: var(--muted); }
.au-seg button[aria-pressed="true"] { background: var(--brand); color: var(--brand-ink, #fff); }
.au-check { display: inline-flex; gap: 4px; align-items: center; font-size: 12px; color: var(--muted); cursor: pointer; }
.au-sum { font-size: 12px; color: var(--muted); }
`;

/** Adds the stylesheet once to the document or shadow root that holds `container`. */
export function ensureStyle(container) {
  const root = container.getRootNode?.() ?? document;
  const target = root instanceof Document ? root.head : root;
  if (!target || target.querySelector?.('style[data-au]')) return;
  target.append(h('style', { 'data-au': '' }, CSS));
}

/**
 * Renders a plan (from lib/automation.buildPlan) as a numbered list.
 * linkProps(link) -> attributes for an <a> ({ href, target, onclick, title }).
 */
export function renderPlan(plan, { linkProps, compact = false, warnings = [] } = {}) {
  const reason = (step) => warnings.find((w) => w.source === STEP_SOURCE[step.id]);
  return h('ol', { class: `au-plan${compact ? ' au-compact' : ''}` }, plan.steps.map((s) => {
    const items = s.items;
    const empty = !s.system && !items.length;
    return h('li', { class: `au-step${s.system ? ' au-sys' : ''}${empty && !s.unavailable ? ' au-empty' : ''}` },
      h('div', { class: 'au-step-head' },
        h('span', { class: 'au-step-title' }, s.title),
        items.length && s.id !== 'escalation' ? h('span', { class: 'au-count' }, String(items.length)) : '',
        empty && !s.unavailable ? h('span', { class: 'au-none' }, t('— bu nesnede yok')) : '',
        s.hidden ? h('span', { class: 'au-more' }, t('+{n} pasif gizli', { n: s.hidden })) : ''),
      s.note ? h('p', { class: 'au-note' }, s.note) : '',
      items.length ? h('ul', { class: 'au-items' }, items.map((i) => itemRow(i, linkProps))) : '',
      s.unavailable ? unavailableLine(reason(s)) : '');
  }));
}

function unavailableLine(w) {
  if (w?.toolingOnly) return h('div', { class: 'au-none au-tooling' }, w.message);
  return h('div', { class: 'au-warn-line' }, w?.message ? t('Bu kaynak okunamadı: {message}', { message: w.message }) : t('Bu kaynak okunamadı.'));
}

function itemRow(i, linkProps) {
  return h('li', { class: `au-item${i.active === false ? ' off' : ''}` },
    h('div', { class: 'au-item-line' },
      h('span', { class: `au-badge t-${i.type}` }, TYPE_LABELS[i.type] ? t(TYPE_LABELS[i.type]) : i.type),
      i.order != null ? h('span', { class: 'au-tag order', title: 'Trigger Order' }, `#${i.order}`) : '',
      h('span', { class: 'au-name', title: i.apiName ?? i.name }, i.name),
      i.active === false ? h('span', { class: 'au-tag off' }, t('Pasif')) : '',
      i.active === null && i.type === 'workflow' ? h('span', { class: 'au-tag', title: t('Metadata okunamadı') }, t('durum ?')) : '',
      i.managed ? h('span', { class: 'au-tag', title: t('Yönetilen paket') }, t('Paket')) : '',
      i.onlyWhenChanged ? h('span', { class: 'au-tag', title: t('Yalnızca kayıt kriteri yeni sağladığında') }, t('değişince')) : '',
      linkProps && i.links?.length ? h('span', { class: 'au-links' }, i.links.map((l) => h('a', linkProps(l), icon('external', 11), l.label))) : ''),
    i.detail ? h('div', { class: 'au-detail' }, i.detail) : '',
    i.criteria ? h('div', { class: 'au-crit', title: t('Giriş kriteri') }, i.criteria) : '');
}

export function warningsBox(all) {
  const warnings = (all ?? []).filter((w) => !w.toolingOnly);
  if (!warnings.length) return '';
  return h('div', { class: 'au-warnings', role: 'status' }, icon('alert', 15),
    h('div', {}, h('strong', {}, t('Bazı kaynaklar okunamadı')),
      h('ul', {}, warnings.map((w) => h('li', {}, h('b', {}, SOURCE_LABELS[w.source] ? t(SOURCE_LABELS[w.source]) : w.source), ': ', w.message)))));
}

/**
 * Panel view: renders the automation of `sobject` into `container`.
 * opts: { api, openApp, sobject, event?, origin? }
 *   api(method, ...args): the panel's background bridge (only 'query' is used).
 *   openApp(route, params): opens a toolkit page (full screen).
 *   origin: base for Setup / Flow Builder links (default location.origin).
 */
export function automationView(container, { api, openApp, sobject, event = 'update', origin = location.origin }) {
  ensureStyle(container);
  const state = { event, showInactive: false, data: null };
  const body = h('div', {});
  const sum = h('span', { class: 'au-sum' });
  const seg = h('div', { class: 'au-seg', role: 'group', 'aria-label': t('Olay') });
  const renderSeg = () => seg.replaceChildren(...EVENTS.map((ev) => h('button', {
    type: 'button', 'aria-pressed': String(ev === state.event), onclick: () => { state.event = ev; renderSeg(); render(); },
  }, t(EVENT_LABELS[ev]))));
  renderSeg();
  const inactive = h('input', { type: 'checkbox', onchange: (e) => { state.showInactive = e.target.checked; render(); } });
  container.replaceChildren(h('div', { class: 'au-pview' },
    h('div', { class: 'au-pbar' }, seg, h('label', { class: 'au-check' }, inactive, t('Pasifler')),
      h('a', { class: 'au-check', href: '#', title: t('Tam ekranda aç (validation ve workflow rule\'lar dahil)'), onclick: (e) => { e.preventDefault(); openApp('automation', { obj: sobject, event: state.event }); } },
        icon('external', 12), t('Tam ekran'))),
    sum, body));

  const linkProps = (l) => (l.route
    ? { href: '#', title: t('SF Toolkit\'te aç'), onclick: (e) => { e.preventDefault(); openApp(l.route, l.params ?? {}); } }
    : { href: origin + l.setup, target: '_blank', rel: 'noopener', title: t('Salesforce\'ta aç') });

  function render() {
    if (!state.data) return;
    const plan = buildPlan(sobject, state.event, state.data.sources, { showInactive: state.showInactive, showSystem: false });
    sum.textContent = t('{obj} · {event}: {n} otomasyon, çalışma sırasıyla', { obj: sobject, event: t(EVENT_LABELS[state.event]), n: planCount(plan) });
    body.replaceChildren(warningsBox(state.data.warnings), renderPlan(plan, { linkProps, compact: true, warnings: state.data.warnings }));
  }

  body.replaceChildren(h('div', { class: 'au-sum' }, t('Yükleniyor…')));
  loadAutomation(apiRunner(api, { tooling: true }), sobject).then((data) => {
    state.data = data;
    render();
  }, (err) => {
    body.replaceChildren(h('div', { class: 'au-warnings' }, icon('alert', 15), err?.message ?? String(err)));
  });
}
