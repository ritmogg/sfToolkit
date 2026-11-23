import { h } from '../ui/dom.js';
import { combobox, segmented, toggle, errorBox, emptyState, loading, pill, button } from '../ui/components.js';
import { EVENTS, EVENT_LABELS, buildPlan, planCount, loadAutomation, clientRunner } from '../lib/automation.js';
import { renderPlan, warningsBox, ensureStyle } from '../content/automationView.js';

export default {
  id: 'automation',
  title: 'Neler Çalışır?',
  icon: 'bolt',
  description: "Bir nesnede kayıt kaydedilince çalışan trigger, flow, validation rule ve kuralları çalışma sırasıyla görün.",
  async mount(el, ctx) {
    const state = {
      obj: ctx.params.get('obj') ?? '',
      event: EVENTS.includes(ctx.params.get('event')) ? ctx.params.get('event') : 'update',
      showInactive: ctx.params.get('inactive') === '1',
      showSystem: ctx.params.get('system') !== '0',
      data: null,
      cache: new Map(),
    };
    let alive = true;
    let seq = 0;

    const objHost = h('div', { class: 'au-obj' }, loading('Nesneler…'));
    const summary = h('div', { class: 'row au-summary' });
    const body = h('div', { class: 'au-body' });
    const refresh = button('Yenile', { iconName: 'history', onClick: () => { state.cache.delete(state.obj); load(); } });
    el.append(h('div', { class: 'stack au' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head au-toolbar' },
          h('div', { class: 'row' }, h('h3', {}, 'Nesne'), objHost),
          h('div', { class: 'row' },
            segmented(EVENTS.map((v) => ({ value: v, label: EVENT_LABELS[v] })), state.event, (v) => { state.event = v; save(); render(); }),
            toggle('Pasifleri göster', state.showInactive, (v) => { state.showInactive = v; save(); render(); }),
            toggle('Sistem adımları', state.showSystem, (v) => { state.showSystem = v; save(); render(); }),
            refresh)),
        summary,
        body)));
    ensureStyle(el);

    const save = () => ctx.setParams({ obj: state.obj, event: state.event, inactive: state.showInactive ? '1' : '', system: state.showSystem ? '' : '0' });

    const linkProps = (l) => (l.route
      ? { href: `#/${l.route}?${new URLSearchParams(l.params ?? {})}`, title: 'SF Toolkit\'te aç' }
      : { href: ctx.client.orgUrl(l.setup), target: '_blank', rel: 'noopener', title: 'Salesforce\'ta aç' });

    try {
      const sobjects = (await ctx.client.describeGlobal()).filter((o) => o.queryable && o.layoutable && !o.deprecatedAndHidden);
      if (!alive) return;
      objHost.replaceChildren(combobox({
        items: sobjects.map((o) => ({ value: o.name, label: o.label, sub: o.name, group: o.custom ? 'Custom' : 'Standart' }))
          .sort((a, b) => (a.group === b.group ? a.label.localeCompare(b.label, 'tr') : a.group === 'Custom' ? -1 : 1)),
        placeholder: 'Nesne seç…',
        value: state.obj,
        onSelect: (item) => { state.obj = item.value; save(); load(); },
      }));
    } catch (err) {
      objHost.replaceChildren(errorBox(err));
    }

    async function load() {
      const my = ++seq;
      state.data = null;
      summary.replaceChildren();
      if (!state.obj) {
        body.replaceChildren(emptyState('bolt', 'Bir nesne seçin',
          'Kayıt oluşturulunca, güncellenince, silinince veya geri yüklenince çalışan trigger, flow, validation rule, workflow ve diğer kurallar Salesforce\'un çalışma sırasıyla listelenir.'));
        return;
      }
      body.replaceChildren(h('div', { class: 'card-pad' }, loading('Otomasyonlar alınıyor…')));
      try {
        if (!state.cache.has(state.obj)) state.cache.set(state.obj, loadAutomation(clientRunner(ctx.client), state.obj));
        const data = await state.cache.get(state.obj);
        if (!alive || my !== seq) return;
        state.data = data;
        render();
      } catch (err) {
        state.cache.delete(state.obj);
        if (alive && my === seq) body.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, load)));
      }
    }

    function render() {
      if (!state.data) return;
      const plan = buildPlan(state.obj, state.event, state.data.sources, { showInactive: state.showInactive, showSystem: state.showSystem });
      const hidden = plan.steps.reduce((n, s) => n + s.hidden, 0);
      summary.replaceChildren(
        pill(`${planCount(plan)} otomasyon`, 'info'),
        h('span', { class: 'muted' }, `${state.obj} · ${EVENT_LABELS[state.event]} — Salesforce çalışma sırası (Order of Execution)`),
        hidden ? pill(`${hidden} pasif gizli`) : '');
      body.replaceChildren(h('div', { class: 'card-pad stack au-content' },
        warningsBox(state.data.warnings),
        renderPlan(plan, { linkProps, warnings: state.data.warnings }),
        h('p', { class: 'muted small au-foot' },
          'Aynı adımdaki trigger\'ların ve Process Builder süreçlerinin sırası garanti edilmez. Workflow alan güncellemesi update trigger\'larını bir kez daha çalıştırır. Kaynak: Salesforce "Triggers and Order of Execution".')));
    }

    load();
    return () => { alive = false; };
  },
};
