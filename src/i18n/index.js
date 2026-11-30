// UI language. Pure (no chrome.*): lib code, the panel, the background and Node tests all use it.
//
// Keys are the Turkish source text, so code stays readable and Turkish needs no dictionary:
//   t('Kayıt bulunamadı')                 → 'Record not found' in English
//   t('{n} kayıt yüklendi', { n: 3 })     → '3 records loaded'
// A dictionary value can be a function of the params (plurals, word order):
//   '{n} kayıt yüklendi': (p) => `${p.n} record${p.n === 1 ? '' : 's'} loaded`
// The same Turkish word can need different English per screen ('Satır' = row / line): prefix the
// key with a context, '@row:Satır'. Turkish shows the text without the prefix.
// Missing keys fall back to the Turkish text. Adding a language = a dictionary under src/i18n/<code>/
// + an entry in LANGUAGES; tests/i18n.test.js checks every t()/tk() key has a translation.
//
// Never call t() while a module is being evaluated (top-level constants): the language is loaded
// asynchronously and the panel switches language without reloading. Keep the Turkish text in the
// constant (wrap it in tk() so the key checker sees it) and call t() where it is displayed.

import en from './en/index.js';

export const DEFAULT_LANG = 'tr';
export const LANGUAGES = [
  { code: 'tr', label: 'Türkçe', locale: 'tr-TR' },
  { code: 'en', label: 'English', locale: 'en-US' },
];
const DICTS = { en };

let lang = DEFAULT_LANG;
const listeners = new Set();

export const getLang = () => lang;
export const isLang = (code) => LANGUAGES.some((l) => l.code === code);

/** Switches the language; returns true when it changed. */
export function setLang(code) {
  const next = isLang(code) ? code : DEFAULT_LANG;
  if (next === lang) return false;
  lang = next;
  for (const fn of listeners) {
    try { fn(lang); } catch (err) { console.warn('[SF Toolkit] i18n listener', err); }
  }
  return true;
}

/** Called after every language change; returns an unsubscribe function. */
export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** BCP 47 locale for Intl / toLocale*() / localeCompare in the current language. */
export const locale = () => LANGUAGES.find((l) => l.code === lang)?.locale ?? 'tr-TR';

const fill = (text, params) => (params
  ? String(text).replace(/\{(\w+)\}/g, (m, k) => (params[k] === undefined || params[k] === null ? m : String(params[k])))
  : String(text));

/** Translates Turkish source text into the current language, filling {name} placeholders. */
const CONTEXT = /^@[\w-]+:/;
export function t(tr, params) {
  const value = lang === DEFAULT_LANG ? undefined : DICTS[lang]?.[tr];
  if (typeof value === 'function') return String(value(params ?? {}));
  return fill(value ?? String(tr).replace(CONTEXT, ''), params);
}

/** Marks Turkish text in a constant as a translation key without translating it (identity). */
export const tk = (tr) => tr;

/** Dictionary lookup for tests and the key checker. */
export const dictionary = (code) => DICTS[code] ?? {};

/** Number formatting in the current language. */
export const fmtNumber = (n, opts) => (typeof n === 'number' ? n.toLocaleString(locale(), opts) : String(n ?? ''));

/** Translates static markup: data-i18n (text), data-i18n-title, data-i18n-placeholder, data-i18n-aria-label. */
export function translateDom(root) {
  if (!root?.querySelectorAll) return;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    const data = `i18n${attr.replace(/(^|-)(\w)/g, (m, d, c) => c.toUpperCase())}`;
    for (const el of root.querySelectorAll(`[data-i18n-${attr}]`)) el.setAttribute(attr, t(el.dataset[data]));
  }
}
