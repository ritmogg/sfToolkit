// Flow version diff: two versions of one flow, or the same flow in two orgs.

import { diffFlows, CATEGORY_LABELS } from '../lib/flowDiff.js';
import { diffWords } from '../lib/textDiff.js';
import { buildGraph, layoutGraph } from '../lib/flowGraph.js';
import { h, statusLabel, formatDate } from '../ui/dom.js';
import { createDiagram } from '../ui/diagram.js';
import { envBadge } from '../ui/components.js';

const STATUS_TEXT = { added: 'Eklendi', removed: 'Silindi', modified: 'Değişti' };
const INLINE_DIFF_MIN = 40;

const TEMPLATE = `
  <div class="page-head">
    <div class="page-head-text">
      <span class="eyebrow">Flow Versiyon Farkları</span>
      <h2 id="flowLabel">Yükleniyor…</h2>
      <code id="flowApiName" class="muted"></code>
    </div>
    <div class="page-head-actions"><a id="openBuilder" class="btn2" target="_blank" rel="noopener" hidden>Flow Builder'da aç ↗</a></div>
  </div>
  <section class="compare" aria-label="Versiyon seçimi">
    <div class="version-pick side-a">
      <label for="selA">Baz versiyon</label>
      <div id="orgA" class="side-org"></div>
      <select id="selA"></select>
      <div class="vmeta" id="metaA"></div>
    </div>
    <button id="swap" class="swap" title="Versiyonların yerini değiştir" aria-label="Versiyonların yerini değiştir">⇄</button>
    <div class="version-pick side-b">
      <label for="selB">Karşılaştırılan versiyon</label>
      <div id="orgB" class="side-org"></div>
      <select id="selB"></select>
      <div class="vmeta" id="metaB"></div>
    </div>
  </section>
  <div id="status" class="status" role="status"></div>
  <section id="summary" class="summary" aria-label="Özet" hidden></section>
  <section id="toolbar" class="toolbar" hidden>
    <div class="view-tabs" role="tablist" aria-label="Görünüm">
      <button role="tab" data-view="diagram">◇ Diyagram</button>
      <button role="tab" data-view="list">☰ Liste</button>
    </div>
    <input id="search" type="search" placeholder="Eleman, alan veya değer ara…" aria-label="Ara" />
    <label class="check"><input id="ignoreLayout" type="checkbox" checked /> Konum (canvas) değişikliklerini gizle</label>
    <div class="toolbar-actions">
      <button id="expandAll" class="btn ghost list-only">Tümünü aç</button>
      <button id="collapseAll" class="btn ghost list-only">Tümünü kapat</button>
      <button id="copyMd" class="btn">Özeti kopyala</button>
    </div>
  </section>
  <section id="paths" class="paths" hidden></section>
  <div id="results"></div>`;

export default {
  id: 'flowDiff',
  title: 'Flow Versiyon Farkları',
  icon: 'flow',
  navParent: 'flows',
  async mount(el, ctx) {
    el.innerHTML = TEMPLATE; // static markup only; all data is added via textContent
    await run(el, ctx);
  },
};

function readView() {
  try {
    return localStorage.getItem('sffd.view') === 'list' ? 'list' : 'diagram';
  } catch {
    return 'diagram';
  }
}

async function run(root, ctx) {
  const $ = (id) => root.querySelector(`#${id}`);
  const params = ctx.params;
  const crossOrg = params.has('aOrg') && params.has('bOrg');

  const state = {
    sides: { a: null, b: null },
    a: null,
    b: null,
    ignoreLayout: true,
    filter: 'all',
    query: '',
    result: null,
    metaA: null,
    metaB: null,
    view: readView(),
    selected: null,
    diagram: null,
    diagramEl: null,
  };

  async function loadSide(client, versionOrDefId) {
    const definitionId = await client.resolveDefinitionId(versionOrDefId);
    const [definition, versions] = await Promise.all([client.getDefinition(definitionId), client.listVersions(definitionId)]);
    return { client, definition, versions, org: await client.orgInfo().catch(() => null) };
  }

  async function init() {
    setStatus('Flow versiyonları getiriliyor…');
    if (params.has('demo')) {
      const demo = await import('../demo/sampleFlow.js');
      const side = await loadSide(demo.demoClient(), 'demo');
      state.sides = { a: side, b: side };
    } else if (crossOrg) {
      const ca = ctx.clientFor(params.get('aOrg'));
      const cb = ctx.clientFor(params.get('bOrg'));
      if (!ca || !cb) throw new Error('Karşılaştırılan org\'lardan birinin oturumu kapalı.');
      const [sa, sb] = await Promise.all([loadSide(ca, params.get('aId')), loadSide(cb, params.get('bId'))]);
      state.sides = { a: sa, b: sb };
    } else {
      if (!params.get('id')) throw new Error('Bir flow seçilmedi. Flow\'lar sayfasından seçin.');
      const side = await loadSide(ctx.client, params.get('id'));
      state.sides = { a: side, b: side };
    }

    const { definition, versions } = state.sides.b;
    const latest = versions[0];
    $('flowLabel').textContent = definition.MasterLabel || latest?.MasterLabel || definition.DeveloperName;
    $('flowApiName').textContent = [definition.NamespacePrefix, definition.DeveloperName].filter(Boolean).join('__');

    if (crossOrg) {
      for (const [key, side] of [['orgA', state.sides.a], ['orgB', state.sides.b]]) {
        $(key).replaceChildren(side.org ? envBadge(side.org) : '', ' ', side.org?.Name ?? side.client.apiHost);
      }
    }

    const byIdA = new Map(state.sides.a.versions.map((v) => [v.Id, v]));
    const byIdB = new Map(versions.map((v) => [v.Id, v]));
    if (crossOrg) {
      state.a = byIdA.get(params.get('aId'))?.Id ?? state.sides.a.versions[0].Id;
      state.b = byIdB.get(params.get('bId'))?.Id ?? latest.Id;
    } else {
      if (versions.length < 2) {
        setStatus('');
        renderEmpty('Karşılaştırılacak versiyon yok', 'Bu flow\'un yalnızca tek bir versiyonu var.');
        return;
      }
      // Default: the opened version (or latest) against the version right before it.
      const focus = byIdB.get(params.get('b')) ?? byIdB.get(params.get('id')) ?? latest;
      const prev = versions[versions.indexOf(focus) + 1] ?? versions[versions.indexOf(focus) - 1];
      state.b = focus.Id;
      state.a = byIdA.get(params.get('a'))?.Id ?? prev.Id;
    }

    fillSelect($('selA'), state.sides.a.versions);
    fillSelect($('selB'), versions);
    bindControls();
    await compare();
  }

  function fillSelect(select, versions) {
    select.replaceChildren(...versions.map((v) =>
      h('option', { value: v.Id }, `v${v.VersionNumber} · ${statusLabel(v.Status)} · ${formatDate(v.LastModifiedDate)}`)));
  }

  function bindControls() {
    $('selA').addEventListener('change', (e) => { state.a = e.target.value; compare(); });
    $('selB').addEventListener('change', (e) => { state.b = e.target.value; compare(); });
    $('swap').addEventListener('click', () => {
      [state.a, state.b] = [state.b, state.a];
      if (crossOrg) {
        [state.sides.a, state.sides.b] = [state.sides.b, state.sides.a];
        fillSelect($('selA'), state.sides.a.versions);
        fillSelect($('selB'), state.sides.b.versions);
        for (const [key, side] of [['orgA', state.sides.a], ['orgB', state.sides.b]]) {
          $(key).replaceChildren(side.org ? envBadge(side.org) : '', ' ', side.org?.Name ?? side.client.apiHost);
        }
      }
      compare();
    });
    $('ignoreLayout').addEventListener('change', (e) => { state.ignoreLayout = e.target.checked; compare(); });
    let t;
    $('search').addEventListener('input', (e) => {
      clearTimeout(t);
      t = setTimeout(() => { state.query = e.target.value.trim().toLowerCase(); render(); }, 150);
    });
    $('expandAll').addEventListener('click', () => root.querySelectorAll('.item').forEach((d) => (d.open = true)));
    $('collapseAll').addEventListener('click', () => root.querySelectorAll('.item').forEach((d) => (d.open = false)));
    $('copyMd').addEventListener('click', copyMarkdown);
    for (const tab of root.querySelectorAll('.view-tabs [data-view]')) {
      tab.addEventListener('click', () => {
        state.view = tab.dataset.view;
        try { localStorage.setItem('sffd.view', state.view); } catch { /* per-viewer convenience only */ }
        render();
      });
    }
  }

  const version = (id) => state.sides.a.versions.find((v) => v.Id === id) ?? state.sides.b.versions.find((v) => v.Id === id);
  const sideLabel = (side, v) => (crossOrg ? `${side.org?.Name ?? side.client.apiHost} v${v.VersionNumber}` : `v${v.VersionNumber}`);

  async function compare() {
    $('selA').value = state.a;
    $('selB').value = state.b;
    renderVersionMeta($('metaA'), version(state.a));
    renderVersionMeta($('metaB'), version(state.b));
    if (!params.has('demo')) {
      const builder = $('openBuilder');
      builder.href = state.sides.b.client.orgUrl(`/builder_platform_interaction/flowBuilder.app?flowId=${state.b}`);
      builder.hidden = false;
    }
    if (crossOrg) {
      ctx.setParams({ aOrg: state.sides.a.client.apiHost, aId: state.a, bOrg: state.sides.b.client.apiHost, bId: state.b });
    } else {
      ctx.setParams({ id: params.get('id'), a: state.a, b: state.b, demo: params.get('demo') });
    }
    state.diagram = null;
    state.diagramEl = null;

    if (state.a === state.b && !crossOrg) {
      state.result = null;
      setStatus('');
      renderEmpty('Aynı versiyon seçildi', 'Karşılaştırmak için iki farklı versiyon seçin.');
      return;
    }

    setStatus('Metadata getiriliyor…');
    try {
      const [ma, mb] = await Promise.all([
        state.sides.a.client.getFlowMetadata(state.a),
        state.sides.b.client.getFlowMetadata(state.b),
      ]);
      state.result = diffFlows(ma, mb, { ignoreLayout: state.ignoreLayout });
      state.metaA = ma;
      state.metaB = mb;
      setStatus('');
      render();
    } catch (err) {
      showError(err);
    }
  }

  function renderVersionMeta(el, v) {
    if (!v) return el.replaceChildren();
    el.replaceChildren(
      h('div', {}, h('span', { class: `badge ${v.Status}` }, statusLabel(v.Status)), ' ', v.ProcessType ?? ''),
      h('div', {}, `Son değişiklik: ${formatDate(v.LastModifiedDate)}`, v.LastModifiedBy?.Name ? ` · ${v.LastModifiedBy.Name}` : ''),
      ...(v.Description ? [h('div', { class: 'desc' }, v.Description)] : []),
    );
  }

  function render() {
    const { result } = state;
    if (!result) return;
    $('toolbar').hidden = false;
    $('toolbar').dataset.view = state.view;
    for (const tab of root.querySelectorAll('.view-tabs [data-view]')) {
      tab.setAttribute('aria-selected', String(tab.dataset.view === state.view));
    }
    renderSummary(result.summary);

    if (state.view === 'diagram') {
      $('paths').hidden = true;
      renderDiagramView();
      return;
    }

    if (!result.groups.length) {
      $('paths').hidden = true;
      renderEmpty('Fark bulunamadı', state.ignoreLayout
        ? 'Bu iki versiyon içerik olarak aynı. Konum değişikliklerini görmek için filtreyi kapatın.'
        : 'Bu iki versiyon aynı.');
      return;
    }

    const items = visibleItems();
    renderPaths(items);

    const nodes = [];
    let category = null;
    for (const { group, item } of items) {
      if (group.category !== category) {
        category = group.category;
        nodes.push(h('h2', { class: 'category' }, CATEGORY_LABELS[category]));
      }
      nodes.push(renderItem(group, item, items.length <= 8));
    }
    if (!nodes.length) {
      renderEmpty('Eşleşen değişiklik yok', 'Filtreyi veya arama terimini değiştirin.');
      return;
    }
    $('results').replaceChildren(...nodes);
  }

  function matches(group, item) {
    if (state.filter !== 'all' && item.status !== state.filter) return false;
    if (!state.query) return true;
    const hay = [group.label, item.name, item.label, ...item.changes.flatMap((c) => [c.label, c.before, c.after])]
      .filter((x) => x !== undefined)
      .join('\n')
      .toLowerCase();
    return hay.includes(state.query);
  }

  function visibleItems() {
    return state.result.groups.flatMap((group) =>
      group.items.filter((item) => matches(group, item)).map((item) => ({ group, item })));
  }

  function itemsByName() {
    const map = new Map();
    for (const group of state.result.groups) {
      if (group.category === 'element') for (const item of group.items) map.set(item.name, { group, item });
    }
    return map;
  }

  function renderDiagramView() {
    if (!state.diagramEl) {
      const graph = buildGraph(state.metaA, state.metaB, state.result);
      const canvas = h('div', { class: 'diagram-canvas' });
      state.diagramEl = h('div', { class: 'diagram-view' },
        h('div', { class: 'diagram-wrap' }, canvas, renderLegend()),
        h('aside', { class: 'node-panel', id: 'nodePanel', 'aria-live': 'polite' }));
      $('results').replaceChildren(state.diagramEl);
      if (state.selected && !graph.nodes.some((n) => n.id === state.selected)) state.selected = null;
      state.diagram = createDiagram(canvas, graph, layoutGraph(graph), {
        onSelect: (id) => { state.selected = id; updateDiagram(); },
      });
    } else if (!$('results').contains(state.diagramEl)) {
      $('results').replaceChildren(state.diagramEl);
      requestAnimationFrame(() => state.diagram.fit());
    }
    updateDiagram();
  }

  function updateDiagram() {
    const byName = itemsByName();
    const filtering = state.filter !== 'all' || state.query;
    const dimmed = new Set();
    if (filtering) {
      for (const el of state.diagramEl.querySelectorAll('.node')) {
        const entry = byName.get(el.dataset.id);
        if (!entry || !matches(entry.group, entry.item)) dimmed.add(el.dataset.id);
      }
    }
    state.diagram.update({ selected: state.selected, dimmed });
    renderNodePanel(byName);
  }

  function renderLegend() {
    const item = (cls, label) => h('span', { class: `legend-item ${cls}` }, h('i'), label);
    return h('div', { class: 'legend' },
      item('added', 'Eklendi'), item('removed', 'Silindi'), item('modified', 'Değişti'), item('unchanged', 'Aynı'),
      h('span', { class: 'muted hint' }, 'Sürükle: kaydır · Tekerlek: yakınlaştır · Tıkla: detay'));
  }

  function tableHead() {
    return h('thead', {}, h('tr', {},
      h('th', {}, 'Özellik'),
      h('th', {}, sideLabel(state.sides.a, version(state.a))),
      h('th', {}, sideLabel(state.sides.b, version(state.b)))));
  }

  function renderNodePanel(byName) {
    const panel = root.querySelector('#nodePanel');
    const node = state.selected && state.diagramEl.querySelector(`.node[data-id="${CSS.escape(state.selected)}"]`);
    if (!node) {
      const others = state.result.groups.filter((g) => g.category !== 'element');
      panel.replaceChildren(
        h('h3', {}, 'Eleman detayı'),
        h('p', { class: 'muted' }, state.result.groups.length
          ? 'Değişiklikleri görmek için diyagramda bir elemana tıklayın.'
          : 'Bu iki versiyon arasında içerik farkı yok.'),
        ...others.map((g) => h('div', { class: 'panel-note' },
          h('strong', {}, g.label), `: ${g.items.length} değişiklik `,
          h('button', { class: 'linkish', onclick: () => { state.view = 'list'; render(); } }, 'Listede gör'))));
      return;
    }
    const entry = byName.get(state.selected);
    const title = node.querySelector('title')?.textContent ?? state.selected;
    const typeLabel = node.querySelector('.t-type')?.textContent ?? '';
    panel.replaceChildren(
      h('div', { class: 'panel-head' },
        h('span', { class: 'type' }, typeLabel),
        entry ? h('span', { class: `badge ${entry.item.status}` }, STATUS_TEXT[entry.item.status]) : h('span', { class: 'badge' }, 'Değişmedi'),
        h('button', { class: 'close', 'aria-label': 'Kapat', onclick: () => { state.selected = null; updateDiagram(); } }, '×')),
      h('h3', {}, entry?.item.label ?? title.replace(/ \([^)]*\)$/, '')),
      h('code', { class: 'muted' }, state.selected),
      entry
        ? h('table', { class: 'changes' }, tableHead(), h('tbody', {}, entry.item.changes.map(renderChange)))
        : h('p', { class: 'muted' }, 'Bu elemanda iki versiyon arasında değişiklik yok.'));
  }

  function renderSummary(s) {
    const card = (key, n, label) =>
      h('button', {
        class: `stat ${key}${state.filter === key ? ' active' : ''}`,
        disabled: key === 'unchanged',
        onclick: () => { state.filter = state.filter === key ? 'all' : key; render(); },
        title: key === 'unchanged' ? '' : 'Bu türe göre filtrele',
      }, h('span', { class: 'n' }, n), h('span', { class: 'l' }, label));

    $('summary').hidden = false;
    $('summary').replaceChildren(
      card('added', s.added, 'Eklenen eleman'),
      card('removed', s.removed, 'Silinen eleman'),
      card('modified', s.modified, 'Değişen eleman'),
      card('unchanged', s.unchanged, 'Değişmeyen eleman'));
  }

  function renderPaths(items) {
    const rows = items.flatMap(({ item }) => item.changes.filter((c) => c.connector).map((c) => ({ item, c })));
    $('paths').hidden = !rows.length;
    if (!rows.length) return;
    $('paths').replaceChildren(
      h('h2', {}, `Akış yolu değişiklikleri (${rows.length})`),
      h('ul', {}, rows.map(({ item, c }) =>
        h('li', {},
          h('strong', {}, item.label), h('span', { class: 'muted' }, `${c.label}:`),
          c.before !== undefined ? h('span', { class: 'from mono' }, c.before) : h('span', { class: 'muted' }, '(yok)'),
          '→',
          c.after !== undefined ? h('span', { class: 'to mono' }, c.after) : h('span', { class: 'muted' }, '(kaldırıldı)')))));
  }

  function renderItem(group, item, open) {
    return h('details', { class: `item ${item.status}`, open },
      h('summary', {},
        h('span', { class: `badge ${item.status}` }, STATUS_TEXT[item.status]),
        h('span', { class: 'type' }, group.label),
        h('span', { class: 'name' }, highlight(item.label)),
        item.label !== item.name ? h('code', { class: 'muted' }, item.name) : null,
        h('span', { class: 'count' }, `${item.changes.length} özellik`)),
      h('table', { class: 'changes' }, tableHead(), h('tbody', {}, item.changes.map(renderChange))));
  }

  function renderChange(c) {
    const prop = h('td', { class: `prop${c.connector ? ' connector' : ''}`, title: c.path }, highlight(c.label));
    const isLongText = typeof c.before === 'string' && typeof c.after === 'string'
      && (c.before.length + c.after.length > INLINE_DIFF_MIN || /\n/.test(c.before + c.after));
    if (isLongText) {
      const parts = diffWords(c.before, c.after).map((p) =>
        p.op === 'eq' ? p.text : h('span', { class: p.op === 'add' ? 'w-add' : 'w-del' }, p.text));
      return h('tr', {}, prop, h('td', { class: 'val inline', colSpan: 2 }, parts));
    }
    const cell = (v, side) =>
      v === undefined
        ? h('td', { class: `val ${side} empty` }, '—')
        : h('td', { class: `val ${side} has` }, highlight(String(v)));
    return h('tr', {}, prop, cell(c.before, 'before'), cell(c.after, 'after'));
  }

  function highlight(text) {
    const q = state.query;
    const s = String(text);
    if (!q) return s;
    const i = s.toLowerCase().indexOf(q);
    if (i < 0) return s;
    return [s.slice(0, i), h('mark', {}, s.slice(i, i + q.length)), s.slice(i + q.length)];
  }

  function renderEmpty(title, text) {
    $('paths').hidden = true;
    $('results').replaceChildren(h('div', { class: 'empty-state' }, h('strong', {}, title), text));
  }

  function setStatus(text) {
    const el = $('status');
    el.classList.remove('error');
    el.textContent = text;
  }

  function showError(err) {
    const el = $('status');
    el.classList.add('error');
    el.textContent = err?.message ?? String(err);
  }

  async function copyMarkdown() {
    const { result } = state;
    if (!result) return;
    const fmt = (v) => (v === undefined ? '—' : `\`${String(v).replace(/\n/g, ' ')}\``);
    const lines = [
      `## ${$('flowLabel').textContent}: ${sideLabel(state.sides.a, version(state.a))} → ${sideLabel(state.sides.b, version(state.b))}`,
      '',
      `Eklenen: ${result.summary.added} · Silinen: ${result.summary.removed} · Değişen: ${result.summary.modified}`,
      '',
    ];
    for (const { group, item } of visibleItems()) {
      lines.push(`### ${STATUS_TEXT[item.status]} – ${group.label}: ${item.label}`);
      for (const c of item.changes) lines.push(`- ${c.label}: ${fmt(c.before)} → ${fmt(c.after)}`);
      lines.push('');
    }
    await navigator.clipboard.writeText(lines.join('\n'));
    const btn = $('copyMd');
    btn.textContent = 'Kopyalandı ✓';
    setTimeout(() => (btn.textContent = 'Özeti kopyala'), 1500);
  }

  // Started last: the helpers above are `const` and must be initialised first.
  try {
    await init();
  } catch (err) {
    showError(err);
  }
}
