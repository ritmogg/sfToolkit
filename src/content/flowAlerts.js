// Flow Builder: "Email şablonları (n)" button + popover listing the flow's email alerts with
// links to each alert and the template it sends (data from lib/flowEmailAlerts.js). Styles: panel.css.
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';

/** @param {object[]} alerts joinAlerts() rows */
export function flowAlertBox(alerts) {
  const pop = h('div', { class: 'alertpop hidden', role: 'dialog', 'aria-label': 'Flow\'daki email alert\'ler' },
    h('div', { class: 'alertpop-head' }, icon('mail', 15), h('strong', {}, `Email alert'ler (${alerts.length})`),
      h('button', { class: 'alertpop-close', type: 'button', 'aria-label': 'Kapat', onclick: () => pop.classList.add('hidden') }, icon('close', 14))),
    h('ul', {}, alerts.map((a) => h('li', {},
      h('div', { class: 'ap-el' }, a.label, h('code', {}, a.actionName)),
      a.template && a.links.template
        ? h('a', { class: 'ap-tpl', href: a.links.template, target: '_blank', rel: 'noopener', title: 'Şablonu yeni sekmede aç' },
          icon('mail', 14), h('span', {}, a.template.name), a.template.folder ? h('small', {}, a.template.folder) : '', icon('external', 12))
        : h('div', { class: 'ap-missing' }, a.alertId ? 'Alert\'in şablonu bulunamadı' : 'Alert org\'da bulunamadı'),
      a.links.alert ? h('a', { class: 'ap-alert', href: a.links.alert, target: '_blank', rel: 'noopener' }, 'Email alert\'i aç', icon('external', 11)) : ''))));
  const btn = h('button', { class: 'alertbtn', type: 'button', title: 'Bu flow\'daki email alert\'lerin şablonları', onclick: () => pop.classList.toggle('hidden') },
    icon('mail', 16), `Email şablonları (${alerts.length})`);
  return h('div', { class: 'alertbox' }, pop, btn);
}
