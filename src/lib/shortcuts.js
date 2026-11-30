// Keyboard shortcuts: platform detection, matching and labels. Pure (no DOM, no chrome.*),
// shared by the app, the in-page panel and tests.
//
// Design (see CLAUDE.md): Mod+K for the palette (⌘ on Mac, Ctrl elsewhere), Alt/Option+Shift+letter
// for page actions, "?" for help. Never Ctrl+Alt (AltGr on Turkish Q/F Windows layouts types @ # { [),
// never single letters or Shift+letter (Lightning uses /, e, n, t, u, v, Shift+W, Shift+R…),
// never Mod+/ or Mod+S (Lightning: shortcut list, save).
//
// Titles are Turkish source keys (tk); translate with t() where they are shown.

import { tk } from '../i18n/index.js';

/** 'mac' | 'win' | 'linux' | 'other' from navigator-like input. */
export function detectPlatform(nav = globalThis.navigator) {
  const p = String(nav?.userAgentData?.platform || nav?.platform || '').toLowerCase();
  if (/mac|iphone|ipad|ipod/.test(p)) return 'mac';
  if (/win/.test(p)) return 'win';
  if (/linux|x11|cros|chrome os/.test(p)) return 'linux';
  return 'other';
}

export const isMac = (platform) => platform === 'mac';

/**
 * Letter/digit a key event stands for. Prefers e.key (so Turkish F users get the letter printed on
 * the key) when it is a plain A–Z/0–9 — Option on Mac turns e.key into "˚", "Í"…, non-Latin layouts
 * give "л": then the physical key (e.code) decides.
 */
export function keyOf(e) {
  const k = String(e.key ?? '');
  if (/^[a-z0-9]$/i.test(k)) return k.toUpperCase();
  if (k === 'ı' || k === 'İ') return 'I';  // i18n-ignore
  const m = String(e.code ?? '').match(/^(?:Key([A-Z])|Digit([0-9]))$/);
  if (m) return m[1] ?? m[2];
  return k; // '?', 'Enter', 'Escape', 'ArrowUp'…
}

/**
 * Does the event match the combo? combo: { mod, alt, shift, key } where mod = ⌘ on Mac, Ctrl elsewhere.
 * Modifiers must match exactly; AltGr (Ctrl+Alt on Windows, getModifierState('AltGraph')) never matches.
 * For a printable symbol key ('?') Shift is part of the character and is not checked.
 */
export function matches(e, combo, platform) {
  if (!e || !combo) return false;
  if (typeof e.getModifierState === 'function' && e.getModifierState('AltGraph')) return false;
  const mac = isMac(platform);
  const mod = mac ? e.metaKey : e.ctrlKey;
  const other = mac ? e.ctrlKey : e.metaKey;
  if (Boolean(mod) !== Boolean(combo.mod) || other) return false;
  if (Boolean(e.altKey) !== Boolean(combo.alt)) return false;
  const symbol = combo.key.length === 1 && !/[A-Z0-9]/i.test(combo.key);
  if (!symbol && Boolean(e.shiftKey) !== Boolean(combo.shift)) return false;
  if (symbol) return e.key === combo.key;
  return keyOf(e) === combo.key.toUpperCase() || (combo.key.length > 1 && e.key === combo.key);
}

const MAC_SYMBOLS = { mod: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧' };
const KEY_NAMES = {
  mac: { Enter: '↩', Escape: 'esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Tab: '⇥', Backspace: '⌫' },
  other: { Enter: 'Enter', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Tab: 'Tab', Backspace: 'Backspace' },
};

/** Parts of a combo label, e.g. Mac ['⌥','⇧','O'], Windows ['Alt','Shift','O']. Mac order: ⌃⌥⇧⌘. */
export function comboParts(combo, platform) {
  const mac = isMac(platform);
  const names = KEY_NAMES[mac ? 'mac' : 'other'];
  const key = names[combo.key] ?? (combo.key.length === 1 ? combo.key.toUpperCase() : combo.key);
  if (mac) {
    return [combo.alt && MAC_SYMBOLS.alt, combo.shift && MAC_SYMBOLS.shift, combo.mod && MAC_SYMBOLS.mod, key].filter(Boolean);
  }
  return [combo.mod && 'Ctrl', combo.alt && 'Alt', combo.shift && 'Shift', key].filter(Boolean);
}

/** "⌘K" on Mac, "Ctrl+K" elsewhere. */
export function comboLabel(combo, platform) {
  const parts = comboParts(combo, platform);
  return isMac(platform) ? parts.join('') : parts.join('+');
}

/**
 * Chrome `commands` shortcut → display label. Manifest form is "Command+Shift+K" / "Alt+Shift+S";
 * chrome.commands.getAll() reports "⇧⌘K" on Mac and "Ctrl+Shift+K" elsewhere.
 */
export function chromeShortcutLabel(shortcut, platform) {
  if (!shortcut) return '';
  if (!shortcut.includes('+')) return shortcut; // already symbols (Mac getAll)
  const parts = shortcut.split('+');
  const key = parts.pop();
  const has = (...names) => names.some((n) => parts.includes(n));
  const mac = isMac(platform);
  return comboLabel({
    mod: mac ? has('Command') : has('Ctrl', 'Command'),
    alt: has('Alt', 'Option'),
    shift: has('Shift'),
    key,
  }, platform);
}

/** True when keys typed now go into a text field (single-key and page shortcuts stay off). */
export function isTypingTarget(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = String(el.localName ?? el.tagName ?? '').toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') {
    const type = String(el.type ?? 'text').toLowerCase();
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(type);
  }
  return el.getAttribute?.('role') === 'textbox' || el.getAttribute?.('role') === 'combobox';
}

/** Deepest focused element, through open shadow roots (Lightning nests inputs in them). */
export function deepActiveElement(doc = globalThis.document) {
  let el = doc?.activeElement ?? null;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

// scope: 'page' = Salesforce pages only, 'app' = SF Toolkit app only, 'all' = both.
// typing: true = works while focus is in a text field (modifier combos only).
export const SHORTCUTS = [
  { id: 'palette', combo: { mod: true, key: 'K' }, title: tk('Hızlı arama (Setup, nesneler, flow\'lar…)'), scope: 'all', typing: true },
  { id: 'panel', combo: { alt: true, shift: true, key: 'S' }, title: tk('Yan paneli aç / kapat'), scope: 'page', typing: true },
  { id: 'setup', combo: { alt: true, shift: true, key: 'H' }, title: tk('Setup ana sayfası'), scope: 'all' },
  { id: 'objectManager', combo: { alt: true, shift: true, key: 'O' }, title: tk('Bu sayfanın nesnesi Object Manager\'da'), scope: 'page' },
  { id: 'query', combo: { alt: true, shift: true, key: 'Q' }, title: tk('Bu nesneyi / kaydı sorgula (Veri Sorgula)'), scope: 'page' },
  { id: 'record', combo: { alt: true, shift: true, key: 'R' }, title: tk('Kaydı SF Toolkit\'te aç (Kayıt Detayı)'), scope: 'page' },
  { id: 'copyId', combo: { alt: true, shift: true, key: 'C' }, title: tk('Kayıt / flow ID\'sini kopyala'), scope: 'page' },
  { id: 'help', combo: { key: '?' }, title: tk('Kısayol listesi'), scope: 'all' },
];

// Inside the palette (listed in the help overlay).
export const PALETTE_KEYS = [
  { combo: { key: 'ArrowUp' }, alt: { key: 'ArrowDown' }, title: tk('Sonuçlar arasında gezin') },
  { combo: { key: 'Enter' }, title: tk('Aç (aynı sekmede)') },
  { combo: { mod: true, key: 'Enter' }, title: tk('Yeni sekmede aç (orta tık da olur)') },
  { combo: { shift: true, key: 'Enter' }, title: tk('İkinci eylem (ör. flow\'u SF Toolkit\'te aç)') },
  { combo: { key: 'Tab' }, title: tk('Kaynak filtresini değiştir (Shift+Tab: geri)') },
  { combo: { key: 'ArrowRight' }, title: tk('Nesneye gir: alanlar ve Object Manager sayfaları') },
  { combo: { key: 'Escape' }, title: tk('Kapat') },
];

// Chrome extension commands (manifest.json) — remappable at chrome://extensions/shortcuts.
export const CHROME_COMMANDS = {
  'open-palette': { title: tk('Hızlı arama (her sekmede)'), default: 'Ctrl+Shift+K', mac: 'Command+Shift+K' },
  'toggle-panel': { title: tk('Yan paneli aç / kapat'), default: 'Alt+Shift+S', mac: 'Alt+Shift+S' },
  'show-shortcuts': { title: tk('Kısayol listesi'), default: '', mac: '' },
  'open-app': { title: tk('SF Toolkit uygulamasını aç'), default: '', mac: '' },
};

export const SHORTCUT_SETTINGS_URL = 'chrome://extensions/shortcuts';

/** The shortcut an event triggers in a scope ('page' | 'app'), or null. */
export function shortcutFor(e, { platform, scope, typing = false }) {
  for (const s of SHORTCUTS) {
    if (s.scope !== 'all' && s.scope !== scope) continue;
    if (typing && !s.typing) continue;
    if (matches(e, s.combo, platform)) return s;
  }
  return null;
}
