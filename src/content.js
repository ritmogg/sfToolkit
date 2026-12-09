// Content scripts can't be ES modules, so this only boots the real modules, which are
// listed in web_accessible_resources: the in-page panel (src/content/panel.js) and the
// colored tab icon (src/content/favicon.js) in the top frame, and the change set helper
// (src/content/changeSet.js) wherever a change set page is shown — in Lightning Setup
// that is an iframe. Also the Classic Email Templates (/00X) and Email Alerts (/01W) lists.
(() => {
  const load = (path, label) => import(chrome.runtime.getURL(path))
    .then((m) => m.start())
    .catch((err) => console.warn(`[SF Toolkit] ${label} could not be loaded:`, err));
  // Same helper on Setup → Classic Email Templates (/00X) and Email Alerts (/01W): sort by last modified, search, compare.
  if (/\/p\/mfpkg\/AddToPackageFromChangeMgmtUi|\/changemgmt\/(outbound|inbound)ChangeSetDetailPage|^\/(00X|01W)\/?$/i.test(location.pathname)) {
    load('src/content/changeSet.js', 'change set helper');
  }
  // Setup pages embed Classic pages in iframes, where keys never reach the top frame: relay the
  // toolkit's shortcuts (palette, panel, help…) to the top frame through the background worker.
  if (window.top !== window) {
    import(chrome.runtime.getURL('src/lib/shortcuts.js')).then((k) => {
      const platform = k.detectPlatform();
      window.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.repeat) return;
        const active = k.deepActiveElement();
        const s = k.shortcutFor(e, { platform, scope: 'page', typing: k.isTypingTarget(active) });
        if (!s || (s.id === 'palette' && active?.isContentEditable)) return;
        e.preventDefault();
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: 'relayShortcut', id: s.id }).catch(() => {});
      }, true);
    }).catch(() => {});
  }
  if (window.top !== window || /visualforce\.com$|\.vf\.force\.com$/.test(location.hostname) || document.getElementById('sf-toolkit-root')) return;
  load('src/content/favicon.js', 'tab icon');
  load('src/content/panel.js', 'panel');
})();
