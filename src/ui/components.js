// Shared UI building blocks used by every module.

import { h } from './dom.js';
import { icon } from './icons.js';
import { fold } from '../content/panelData.js';
import { t } from '../i18n/index.js';

export function pageHeader(title, subtitle, ...actions) {
  return h('div', { class: 'page-head' },
    h('div', { class: 'page-head-text' }, h('h2', {}, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
    actions.length ? h('div', { class: 'page-head-actions' }, actions) : null,
  );
}

export function button(label, { kind = 'secondary', iconName, onClick, title, disabled, type = 'button' } = {}) {
  return h('button', { class: `btn2 ${kind}`, type, title, disabled, onclick: onClick },
    iconName ? icon(iconName, 16) : null, label ? h('span', {}, label) : null);
}

export function iconButton(iconName, title, onClick) {
  return h('button', { class: 'icon-btn', type: 'button', title, 'aria-label': title, onclick: onClick }, icon(iconName, 16));
}

export function emptyState(iconName, title, text, action) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon(iconName, 28)),
    h('strong', {}, title),
    text ? h('p', { class: 'muted' }, text) : null,
    action ?? null,
  );
}

export function loading(text = t('Yükleniyor…')) {
  return h('div', { class: 'loading' }, h('span', { class: 'spinner' }), h('span', {}, text));
}

export function errorBox(err, retry) {
  return h('div', { class: 'error-box', role: 'alert' },
    icon('alert', 18),
    h('div', {}, h('strong', {}, t('Bir sorun oluştu')), h('p', {}, err?.message ?? String(err))),
    retry ? button(t('Tekrar dene'), { onClick: retry }) : null,
  );
}

export function searchInput(placeholder, onInput, { delay = 150, value = '' } = {}) {
  let timer;
  const input = h('input', { type: 'search', placeholder, value, 'aria-label': placeholder });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => onInput(input.value.trim()), delay);
  });
  return h('label', { class: 'search' }, icon('search', 16), input);
}

/** Segmented control; options: [{value, label, count?}] */
export function segmented(options, value, onChange) {
  const root = h('div', { class: 'segmented', role: 'tablist' });
  const render = (current) => {
    root.replaceChildren(...options.map((o) =>
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(o.value === current),
        onclick: () => { render(o.value); onChange(o.value); },
      }, o.label, o.count !== undefined ? h('span', { class: 'seg-count' }, o.count) : null)));
  };
  render(value);
  return root;
}

export function toggle(label, checked, onChange) {
  const input = h('input', { type: 'checkbox', checked, onchange: (e) => onChange(e.target.checked) });
  return h('label', { class: 'toggle' }, input, h('span', { class: 'toggle-track' }), h('span', {}, label));
}

export function stat(value, label, { tone = '', active = false, onClick } = {}) {
  return h(onClick ? 'button' : 'div', { class: `stat2 ${tone}${active ? ' active' : ''}`, type: onClick ? 'button' : undefined, onclick: onClick },
    h('span', { class: 'stat2-value' }, value), h('span', { class: 'stat2-label' }, label));
}

export function pill(text, tone = '') {
  return h('span', { class: `pill ${tone}` }, text);
}

let toastTimer;
export function toast(message, tone = 'ok') {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status' });
    document.body.append(el);
  }
  el.className = `toast ${tone} show`;
  el.replaceChildren(icon(tone === 'error' ? 'alert' : 'check', 16), h('span', {}, message));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

export async function copyText(text, message = t('Panoya kopyalandı')) {
  await navigator.clipboard.writeText(text);
  toast(message);
}

export function downloadText(filename, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: `${type};charset=utf-8` }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Searchable dropdown.
 * items: [{value, label, sub?, group?}]
 */
export function combobox({ items, placeholder = t('Ara…'), value, onSelect }) {
  const input = h('input', { type: 'text', placeholder, autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false' });
  const list = h('div', { class: 'combo-list', role: 'listbox', hidden: true });
  const root = h('div', { class: 'combo' }, icon('search', 16), input, list);
  let active = 0;
  let shown = [];

  const selected = items.find((i) => i.value === value);
  if (selected) input.value = selected.label;

  const choose = (item) => {
    input.value = item.label;
    close();
    onSelect(item);
  };
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const open = () => {
    const q = fold(input.value.trim());
    const exact = items.find((i) => i.label === input.value);
    shown = items.filter((i) => !q || exact || fold(`${i.label} ${i.sub ?? ''}`).includes(q)).slice(0, 200);
    active = Math.max(0, shown.indexOf(exact));
    const nodes = [];
    let group = null;
    shown.forEach((item, idx) => {
      if (item.group && item.group !== group) {
        group = item.group;
        nodes.push(h('div', { class: 'combo-group' }, group));
      }
      nodes.push(h('div', {
        class: `combo-item${idx === active ? ' active' : ''}`,
        role: 'option',
        onmousedown: (e) => { e.preventDefault(); choose(item); },
      }, h('span', {}, item.label), item.sub ? h('small', { class: 'muted' }, item.sub) : null));
    });
    list.replaceChildren(...(nodes.length ? nodes : [h('div', { class: 'combo-empty muted' }, t('Sonuç yok'))]));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const move = (d) => {
    active = Math.max(0, Math.min(shown.length - 1, active + d));
    const opts = list.querySelectorAll('.combo-item');
    opts.forEach((o, i) => o.classList.toggle('active', i === active));
    opts[active]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('focus', () => { input.select(); open(); });
  input.addEventListener('input', open);
  input.addEventListener('blur', () => setTimeout(close, 100));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') e.preventDefault(), move(1);
    else if (e.key === 'ArrowUp') e.preventDefault(), move(-1);
    else if (e.key === 'Enter' && shown[active]) e.preventDefault(), choose(shown[active]);
    else if (e.key === 'Escape') close();
  });
  return root;
}

/** Slide-over panel on the right. Returns {close}. */
export function drawer(title, subtitle, content, { wide = false } = {}) {
  document.querySelector('.drawer-backdrop')?.remove();
  const close = () => {
    backdrop.classList.remove('show');
    setTimeout(() => backdrop.remove(), 200);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  const backdrop = h('div', { class: 'drawer-backdrop', onclick: (e) => e.target === backdrop && close() },
    h('aside', { class: `drawer${wide ? ' wide' : ''}`, role: 'dialog', 'aria-label': title },
      h('header', {},
        h('div', {}, h('h3', {}, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
        iconButton('close', t('Kapat'), close)),
      h('div', { class: 'drawer-body' }, content)));
  document.body.append(backdrop);
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => backdrop.classList.add('show'));
  return { close };
}

const ENV = {
  prod: { label: 'PROD', tone: 'danger' },
  sandbox: { label: 'SANDBOX', tone: 'warn' },
  dev: { label: 'DEV', tone: 'info' },
  unknown: { label: '…', tone: '' },
};

export function envOf(org) {
  if (!org) return 'unknown';
  if (org.IsSandbox) return 'sandbox';
  if (/Developer/i.test(org.OrganizationType ?? '')) return 'dev';
  return 'prod';
}

export function envBadge(org) {
  const env = ENV[envOf(org)];
  return h('span', { class: `env ${env.tone}` }, env.label);
}

/** Org dropdown used by comparison modules. */
export function orgSelect(orgs, value, onChange) {
  const select = h('select', { class: 'select', onchange: (e) => onChange(e.target.value) },
    orgs.map((o) => h('option', { value: o.apiHost, selected: o.apiHost === value },
      `${o.org ? `[${ENV[envOf(o.org)].label}] ${o.org.Name}` : o.apiHost} — ${o.apiHost.split('.')[0]}`)));
  return select;
}
