// Where the chosen UI language lives: chrome.storage.sync (follows the user's Chrome profile),
// or localStorage on the dev server (app.html?dev=1) where chrome.storage doesn't exist.
// Unset → the browser's UI language if we have a dictionary for it, else Turkish.

import { setLang, isLang, DEFAULT_LANG, getLang } from './index.js';

export const LANG_KEY = 'sf-toolkit:lang';

const syncArea = () => (typeof chrome !== 'undefined' && chrome.storage?.sync) || null;

function browserLang() {
  const ui = (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.())
    || (typeof navigator !== 'undefined' && navigator.language) || '';
  const code = String(ui).slice(0, 2).toLowerCase();
  return isLang(code) ? code : DEFAULT_LANG;
}

async function readStored() {
  const area = syncArea();
  if (area) {
    try { return (await area.get(LANG_KEY))[LANG_KEY] ?? null; } catch { return null; }
  }
  try { return JSON.parse(localStorage.getItem(LANG_KEY) ?? 'null'); } catch { return null; }
}

/** Loads the stored language (or the browser default) and applies it. */
export async function loadLang() {
  const stored = await readStored();
  setLang(isLang(stored) ? stored : browserLang());
  return getLang();
}

/** Saves and applies a language; other open toolkit pages pick it up through watchLang. */
export async function saveLang(code) {
  if (!isLang(code)) return getLang();
  setLang(code);
  const area = syncArea();
  if (area) {
    await area.set({ [LANG_KEY]: code });
  } else {
    try { localStorage.setItem(LANG_KEY, JSON.stringify(code)); } catch { /* storage blocked */ }
  }
  return code;
}

/** Applies language changes made elsewhere (popup, app, panel in another tab); cb(lang) after. */
export function watchLang(cb) {
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !changes[LANG_KEY]) return;
      const code = changes[LANG_KEY].newValue;
      if (setLang(isLang(code) ? code : browserLang())) cb?.(getLang());
    });
  } else if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key !== LANG_KEY) return;
      let code = null;
      try { code = JSON.parse(e.newValue ?? 'null'); } catch { /* ignore */ }
      if (setLang(isLang(code) ? code : browserLang())) cb?.(getLang());
    });
  }
}
