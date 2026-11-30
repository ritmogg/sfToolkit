// "Login as" another user, optionally in an incognito window so the admin's own
// session in the normal window stays untouched.

import { t } from '../i18n/index.js';

/** Salesforce's login-as servlet path (relative, so it can be a frontdoor retURL). */
export function loginAsPath({ orgId, userId, retPath = '/lightning/setup/ManageUsers/home', target = '/lightning/page/home' }) {
  const q = new URLSearchParams({ oid: orgId.slice(0, 15), suorgadminid: userId, retURL: retPath, targetURL: target });
  return `/servlet/servlet.su?${q}`;
}

/** frontdoor.jsp turns an existing session id into a browser session, then redirects. */
export function frontdoorUrl(apiHost, sid, retPath) {
  return `https://${apiHost}/secur/frontdoor.jsp?sid=${encodeURIComponent(sid)}&retURL=${encodeURIComponent(retPath)}`;
}

/**
 * @param {{orgId: string, apiHost: string, sid: string}} session admin session
 * @param {string} userId
 * @param {{incognito?: boolean}} opts
 */
export async function openLoginAs(session, userId, { incognito = true } = {}) {
  const path = loginAsPath({ orgId: session.orgId, userId });
  if (!incognito) {
    await chrome.tabs.create({ url: `https://${session.apiHost}${path}` });
    return;
  }
  try {
    await chrome.windows.create({ url: frontdoorUrl(session.apiHost, session.sid, path), incognito: true, focused: true });
  } catch (err) {
    throw new Error(t('Gizli pencere açılamadı ({error}). Gizli mod tarayıcıda kapalı olabilir; "Yeni sekmede" seçeneğini deneyin.', { error: err.message }));
  }
}
