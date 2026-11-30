// Pure helpers for the colored tab icon (no DOM, no chrome.*) — unit tested in Node.
import { envOf } from './panelData.js';
import { tk } from '../i18n/index.js';

/** Default icon color per environment (prod/sandbox match the panel's env stripe). */
export const ENV_COLORS = { prod: '#d1344a', sandbox: '#dd7a01', dev: '#2e844a', unknown: '#8a9099' };

/** Swatches offered in the panel. */
export const PALETTE = [
  ['#d1344a', tk('Kırmızı')],
  ['#dd7a01', tk('Turuncu')],
  ['#e4a201', tk('Sarı')],
  ['#2e844a', tk('Yeşil')],
  ['#0b827c', tk('Turkuaz')],
  ['#0176d3', tk('Mavi')],
  ['#7f3fbf', tk('Mor')],
  ['#5c6670', tk('Gri')],
];

export const MAX_LABEL = 2;
/** Org info cached per host is re-fetched after this long (env/org rarely change). */
export const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export const settingKey = (orgId) => `favicon:${String(orgId ?? '').slice(0, 15)}`;
export const cacheKey = (host) => `faviconOrg:${host}`;

/** Sandbox name from a My Domain host: `acme--uat.sandbox.my.salesforce.com` → `uat`. */
export function sandboxName(host) {
  return String(host ?? '').toLowerCase().match(/^[a-z0-9-]+?--([a-z0-9]+)(?:--[a-z0-9]+)?\./)?.[1] ?? null;
}

/** Environment readable from the host alone (null when the host can't tell prod from dev). */
export function envFromHost(host) {
  const h = String(host ?? '').toLowerCase();
  if (/\.sandbox\.(my\.salesforce(-setup)?|lightning\.force)\.com$/.test(h) || sandboxName(h)) return 'sandbox';
  if (/\.(scratch|develop)\.(my\.salesforce(-setup)?|lightning\.force)\.com$/.test(h) || /-dev-ed\./.test(h)) return 'dev';
  return null;
}

/** Org environment: scratch/dev hosts win over OrganizationType (scratch orgs can be "Enterprise"). */
export function envFor(org, host) {
  const fromHost = envFromHost(host);
  if (fromHost === 'dev' && !org?.IsSandbox) return 'dev';
  return org ? envOf(org) : (fromHost ?? 'unknown');
}

/** Default label: sandboxes get 1–2 letters of their name ("uat" → "UA", "dev2" → "D2"); others none. */
export function defaultLabel(host, env) {
  if (env !== 'sandbox') return '';
  const name = sandboxName(host);
  if (!name) return '';
  const short = /\d$/.test(name) && name.length > 1 ? name[0] + name.at(-1) : name.slice(0, MAX_LABEL);
  return short.toUpperCase();
}

export const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

/** Keeps only a valid color and a 0–2 char label; returns null when nothing is overridden. */
export function cleanSetting(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (isColor(raw.color)) out.color = raw.color.toLowerCase();
  if (typeof raw.label === 'string') {
    const label = cleanLabel(raw.label);
    if (label) out.label = label;
  }
  return Object.keys(out).length ? out : null;
}

export const cleanLabel = (s) => [...String(s ?? '').replace(/\s+/g, '')].slice(0, MAX_LABEL).join('').toUpperCase();

/** What to draw: user override, else env color + default label. */
export function resolveIcon({ env, host, setting }) {
  const s = cleanSetting(setting);
  const e = ENV_COLORS[env] ? env : 'unknown';
  return { color: s?.color ?? ENV_COLORS[e], label: s?.label ?? defaultLabel(host, e) };
}

/** White or near-black text, whichever reads better on the color (WCAG relative luminance). */
export function inkFor(color) {
  if (!isColor(color)) return '#ffffff';
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (1.05 / (lum + 0.05)) >= ((lum + 0.05) / 0.05) ? '#ffffff' : '#16181b';
}

/** Cache entry for a host from orgInfo; `fresh` tells whether it needs re-fetching. */
export const cacheEntry = (org, host, now = Date.now()) => ({ id: org.Id, name: org.Name, env: envFor(org, host), at: now });
export const isFresh = (entry, now = Date.now()) => Boolean(entry?.id && entry.at && now - entry.at < CACHE_TTL_MS);

/** True for links that set the tab icon ("icon", "shortcut icon") — not apple-touch-icon, mask-icon etc. */
export const isTabIconRel = (rel) => String(rel ?? '').toLowerCase().split(/\s+/).includes('icon');
