// Colored tab icon per org (like "Salesforce Colored Favicons"): prod / sandbox / dev
// are told apart in the tab strip. Loaded by content.js in the top frame. Org id + env
// come from the background's read-only `orgInfo`, cached per host in storage.local so
// the icon is applied immediately on later page loads. Per-org overrides (color, label)
// live in storage.sync under `favicon:<orgId15>`; the panel's Org tab edits them.
import * as fav from './faviconData.js';

const ATTR = 'data-sf-toolkit-icon';
const state = { host: location.host, org: null, setting: null, href: null, observer: null };

const storage = {
  get: async (area, key) => { try { return (await chrome.storage[area].get(key))[key] ?? null; } catch { return null; } },
  set: async (area, key, value) => { try { await chrome.storage[area].set({ [key]: value }); } catch { /* extension reloaded */ } },
  remove: async (area, key) => { try { await chrome.storage[area].remove(key); } catch { /* extension reloaded */ } },
};

export const getSetting = (orgId) => storage.get('sync', fav.settingKey(orgId)).then(fav.cleanSetting);
export function saveSetting(orgId, setting) {
  const clean = fav.cleanSetting(setting);
  return clean ? storage.set('sync', fav.settingKey(orgId), clean) : storage.remove('sync', fav.settingKey(orgId));
}

/**
 * Rounded square in the org color with either a white cloud or a 1–2 letter label.
 * A flat shape with one bold glyph stays legible at 16px, unlike a tinted copy of the
 * Salesforce cloud (thin, blue-on-color, and nothing to tell two sandboxes apart).
 */
export function drawIcon({ color, label }, size = 32) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.scale(size / 32, size / 32);
  g.fillStyle = color;
  g.beginPath();
  g.roundRect(1, 1, 30, 30, 7);
  g.fill();
  const ink = fav.inkFor(color);
  g.fillStyle = ink;
  if (label) {
    const px = label.length > 1 ? 18 : 23;
    g.font = `800 ${px}px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const w = g.measureText(label).width;
    if (w > 27) g.font = `800 ${Math.floor(px * 27 / w)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif`;
    g.fillText(label, 16, 17.5);
  } else {
    // Cloud: three bumps on a flat base.
    g.beginPath();
    g.arc(10.5, 18.5, 5, 0, Math.PI * 2);
    g.arc(16.5, 14.5, 6.5, 0, Math.PI * 2);
    g.arc(22, 18, 5.5, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.roundRect(10.5, 16, 11.5, 7.5, 1);
    g.fill();
  }
  return c.toDataURL('image/png');
}

/** Points every icon link at our image; adds one if the page has none. Idempotent. */
function applyHref() {
  const href = state.href;
  if (!href || !document.head) return;
  // Only real tab-icon links: Lightning ships just an apple-touch-icon and lets the browser
  // fetch /favicon.ico, so changing every *icon* link would leave the tab untouched.
  const links = [...document.querySelectorAll('link[rel]')].filter((l) => fav.isTabIconRel(l.getAttribute('rel')));
  for (const l of links) {
    if (l.getAttribute('href') !== href) l.setAttribute('href', href);
    if (l.getAttribute('type') && l.getAttribute('type') !== 'image/png') l.setAttribute('type', 'image/png');
    l.removeAttribute('sizes');
  }
  if (!links.length) document.head.append(Object.assign(document.createElement('link'), { rel: 'icon', type: 'image/png', href }));
  links.forEach((l) => l.setAttribute(ATTR, ''));
}

function refresh() {
  const env = state.org?.env ?? fav.envFromHost(state.host);
  if (!env) return; // unknown org and host gives no hint: leave Salesforce's icon alone
  state.href = drawIcon(fav.resolveIcon({ env, host: state.host, setting: state.setting }));
  applyHref();
  // Lightning/Classic rewrite the icon on navigation; our own writes are no-ops here.
  state.observer ??= new MutationObserver(applyHref);
  state.observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'rel', 'type'] });
}

async function fetchOrg() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'api', method: 'orgInfo', args: [] });
    if (!res?.result?.Id) return null;
    const entry = fav.cacheEntry(res.result, state.host);
    await storage.set('local', fav.cacheKey(state.host), entry);
    return entry;
  } catch {
    return null;
  }
}

async function useOrg(entry) {
  state.org = entry;
  state.setting = entry ? await getSetting(entry.id) : null;
  refresh();
}

export async function start() {
  if (document.documentElement.hasAttribute(ATTR)) return;
  document.documentElement.setAttribute(ATTR, '');
  const cached = await storage.get('local', fav.cacheKey(state.host));
  await useOrg(cached?.id ? cached : null);
  if (!fav.isFresh(cached)) {
    const fresh = await fetchOrg();
    if (fresh) await useOrg(fresh);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && state.org && fav.settingKey(state.org.id) in changes) {
      state.setting = fav.cleanSetting(changes[fav.settingKey(state.org.id)].newValue);
      refresh();
    }
    const ck = fav.cacheKey(state.host);
    if (area === 'local' && ck in changes && changes[ck].newValue?.id && changes[ck].newValue.id !== state.org?.id) useOrg(changes[ck].newValue);
  });
}
