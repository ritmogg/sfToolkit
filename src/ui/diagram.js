// SVG flow diagram with pan/zoom. Nodes are coloured by diff status; click selects.

import { NODE_W, NODE_H } from '../lib/flowGraph.js';
import { ELEMENT_TYPES } from '../lib/flowDiff.js';
import { t } from '../i18n/index.js';

const NS = 'http://www.w3.org/2000/svg';
const STATUSES = ['unchanged', 'added', 'removed', 'modified'];
const BADGES = { added: '+', removed: '−', modified: '~' };
const GLYPHS = {
  start: '▶', screens: '▭', decisions: '◆', assignments: '=', loops: '↻',
  recordLookups: '⌕', recordCreates: '+', recordUpdates: '✎', recordDeletes: '✕', recordRollbacks: '↶',
  actionCalls: '⚡', apexPluginCalls: '{ }', subflows: '⧉', waits: '⏱', collectionProcessors: '⇅',
  transforms: '⇄', customErrors: '!',
};

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const truncate = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function bezier(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return u ** 3 * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t ** 3 * p3;
}

// Vertical S-curve between two points.
const curve = (x1, y1, x2, y2) => {
  const my = y1 + Math.min(y2 - y1, 160) / 2;
  return { seg: ` C${x1},${my} ${x2},${my} ${x2},${y2}`, my };
};

// Orthogonal polyline with rounded corners.
function rounded(pts, r = 8) {
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1];
    const [cx, cy] = pts[i];
    const [nx, ny] = pts[i + 1];
    const d1 = Math.hypot(cx - px, cy - py);
    const d2 = Math.hypot(nx - cx, ny - cy);
    if (!d1 || !d2) continue;
    const k = Math.min(r, d1 / 2, d2 / 2);
    d += ` L${cx - ((cx - px) / d1) * k},${cy - ((cy - py) / d1) * k}`
      + ` Q${cx},${cy} ${cx + ((nx - cx) / d2) * k},${cy + ((ny - cy) / d2) * k}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return `${d} L${lx},${ly}`;
}

const CHANNEL = 16;
const ROW = 22;

function edgeGeometry(e, a, b, loopX, lanes = []) {
  if (loopX !== undefined) {
    // Leave the source on its left, run through the row gaps and the left channel,
    // and enter the loop element from its left side.
    const sL = a.x - NODE_W / 2;
    const tL = b.x - NODE_W / 2;
    const rowBelow = a.y + NODE_H + ROW;
    const rowAbove = b.y - ROW;
    const pts = [
      [sL, a.y + NODE_H / 2], [sL - CHANNEL, a.y + NODE_H / 2], [sL - CHANNEL, rowBelow],
      [loopX, rowBelow], [loopX, rowAbove], [tL - CHANNEL, rowAbove],
      [tL - CHANNEL, b.y + NODE_H / 2], [tL, b.y + NODE_H / 2],
    ];
    return { d: rounded(pts), lx: (sL - CHANNEL + loopX) / 2, ly: rowBelow };
  }
  // Source bottom → through each lane slot (top to bottom) → target top.
  const points = [{ x: a.x, y: a.y + NODE_H }];
  for (const p of lanes) points.push({ x: p.x, y: p.y }, { x: p.x, y: p.y + NODE_H });
  points.push({ x: b.x, y: b.y });

  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1];
    const q = points[i];
    d += p.x === q.x && i % 2 === 0 ? ` L${q.x},${q.y}` : curve(p.x, p.y, q.x, q.y).seg;
  }
  // Label sits late on the first curve, where sibling branches have already fanned out.
  const [p, q] = points;
  const { my } = curve(p.x, p.y, q.x, q.y);
  return { d, lx: bezier(p.x, p.x, q.x, q.x, 0.78), ly: bezier(p.y, my, my, q.y, 0.78) };
}

function renderEdge(e, positions, loopX, lanes) {
  const { d, lx, ly } = edgeGeometry(e, positions.get(e.from), positions.get(e.to), loopX, lanes);
  const cls = `edge ${e.status}${e.fault ? ' fault' : ''}`;
  const g = s('g', { class: cls, 'data-from': e.from, 'data-to': e.to },
    s('path', { d, 'marker-end': `url(#sffd-arrow-${e.status})` }));
  if (e.label) {
    const text = truncate(e.label, 26);
    const w = text.length * 6.4 + 14;
    g.append(s('g', { class: 'edge-label', transform: `translate(${lx},${ly})` },
      s('rect', { x: -w / 2, y: -10, width: w, height: 20, rx: 10 }),
      s('text', { 'text-anchor': 'middle', y: 4 }, text),
      s('title', {}, e.label)));
  }
  return g;
}

function renderNode(n, pos) {
  const typeLabel = n.type === 'start' ? t('Başlangıç') : (ELEMENT_TYPES[n.type]?.label ? t(ELEMENT_TYPES[n.type].label) : n.type);
  const g = s('g', {
    class: `node ${n.status} kind-${n.kind}`,
    transform: `translate(${pos.x - NODE_W / 2},${pos.y})`,
    'data-id': n.id,
    tabindex: 0,
    role: 'button',
    'aria-label': `${typeLabel}: ${n.label}`,
  },
  s('title', {}, `${n.label} (${n.id})`),
  s('rect', { class: 'card', width: NODE_W, height: NODE_H, rx: 10 }),
  s('circle', { class: 'icon-bg', cx: 28, cy: NODE_H / 2, r: 16 }),
  s('text', { class: 'icon', x: 28, y: NODE_H / 2 + 5, 'text-anchor': 'middle' }, GLYPHS[n.type] ?? '•'),
  s('text', { class: 't-type', x: 54, y: 24 }, typeLabel),
  s('text', { class: 't-label', x: 54, y: 43 }, truncate(n.label, 24)));
  if (BADGES[n.status]) {
    g.append(s('g', { class: 'badge-dot', transform: `translate(${NODE_W - 4},4)` },
      s('circle', { r: 11 }), s('text', { 'text-anchor': 'middle', y: 5 }, BADGES[n.status])));
  }
  return g;
}

/**
 * @param {HTMLElement} container
 * @param {{nodes: object[], edges: object[]}} graph
 * @param {{positions: Map, back: Set}} layout
 * @param {{onSelect: (id: string|null) => void}} opts
 */
export function createDiagram(container, graph, layout, { onSelect }) {
  const { positions, routes, loopX } = layout;
  const viewport = s('g', { class: 'viewport' });
  const defs = s('defs', {}, STATUSES.map((st) =>
    s('marker', { id: `sffd-arrow-${st}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
      s('path', { d: 'M0,0 L10,5 L0,10 z', class: `arrow ${st}` }))));
  const svg = s('svg', { class: 'diagram-svg', role: 'img', 'aria-label': t('Flow diyagramı') }, defs, viewport);

  // Removed edges first so current paths draw on top.
  const order = { removed: 0, unchanged: 1, added: 2 };
  const edges = [...graph.edges].sort((a, b) => order[a.status] - order[b.status]);
  viewport.append(
    s('g', { class: 'edges' }, edges.map((e) => renderEdge(e, positions, loopX.get(e), routes.get(e)))),
    s('g', { class: 'nodes' }, graph.nodes.map((n) => renderNode(n, positions.get(n.id)))),
  );

  const controls = document.createElement('div');
  controls.className = 'zoom-controls';
  const btn = (label, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', fn);
    controls.append(b);
  };
  container.replaceChildren(svg, controls);

  let view = { k: 1, tx: 0, ty: 0 };
  const apply = () => viewport.setAttribute('transform', `translate(${view.tx},${view.ty}) scale(${view.k})`);

  const bounds = () => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const lx of loopX.values()) minX = Math.min(minX, lx - 10);
    for (const p of positions.values()) {
      minX = Math.min(minX, p.x - NODE_W / 2);
      maxX = Math.max(maxX, p.x + NODE_W / 2);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y + NODE_H);
    }
    return { minX, minY, maxX, maxY };
  };

  const fit = () => {
    const { width, height } = svg.getBoundingClientRect();
    if (!width || !height || !positions.size) return;
    const b = bounds();
    const pad = 40;
    const k = Math.min((width - pad * 2) / (b.maxX - b.minX), (height - pad * 2) / (b.maxY - b.minY), 1);
    view = {
      k,
      tx: width / 2 - ((b.minX + b.maxX) / 2) * k,
      ty: Math.max(pad, height / 2 - ((b.minY + b.maxY) / 2) * k),
    };
    apply();
  };

  const zoomAt = (factor, cx, cy) => {
    const k = Math.min(2.5, Math.max(0.15, view.k * factor));
    view = { k, tx: cx - ((cx - view.tx) * k) / view.k, ty: cy - ((cy - view.ty) * k) / view.k };
    apply();
  };
  const zoomCenter = (f) => {
    const r = svg.getBoundingClientRect();
    zoomAt(f, r.width / 2, r.height / 2);
  };

  btn('+', t('Yakınlaştır'), () => zoomCenter(1.25));
  btn('−', t('Uzaklaştır'), () => zoomCenter(0.8));
  btn('⤢', t('Ekrana sığdır'), fit);

  svg.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomAt(Math.exp(-ev.deltaY * 0.0015), ev.clientX - r.left, ev.clientY - r.top);
  }, { passive: false });

  let drag = null;
  svg.addEventListener('pointerdown', (ev) => {
    drag = { x: ev.clientX, y: ev.clientY, tx: view.tx, ty: view.ty, moved: false };
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x;
    const dy = ev.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!drag.moved) svg.setPointerCapture(ev.pointerId);
    drag.moved = true;
    svg.classList.add('panning');
    view = { ...view, tx: drag.tx + dx, ty: drag.ty + dy };
    apply();
  });
  svg.addEventListener('pointerup', (ev) => {
    const wasDrag = drag?.moved;
    drag = null;
    svg.classList.remove('panning');
    if (wasDrag) return;
    const nodeEl = ev.target.closest?.('.node');
    onSelect(nodeEl ? nodeEl.dataset.id : null);
  });
  svg.addEventListener('keydown', (ev) => {
    const nodeEl = ev.target.closest?.('.node');
    if (nodeEl && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      onSelect(nodeEl.dataset.id);
    }
  });

  requestAnimationFrame(fit);

  return {
    fit,
    /** @param {{selected: string|null, dimmed: Set<string>}} st */
    update({ selected, dimmed }) {
      for (const el of viewport.querySelectorAll('.node')) {
        el.classList.toggle('selected', el.dataset.id === selected);
        el.classList.toggle('dimmed', dimmed.has(el.dataset.id));
      }
      for (const el of viewport.querySelectorAll('.edge')) {
        const touches = selected && (el.dataset.from === selected || el.dataset.to === selected);
        el.classList.toggle('focus', Boolean(touches));
        el.classList.toggle('dimmed', dimmed.has(el.dataset.from) && dimmed.has(el.dataset.to));
      }
    },
  };
}
