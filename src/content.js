// Content scripts can't be ES modules, so this only boots the real modules, which are
// listed in web_accessible_resources: the in-page panel (src/content/panel.js) and the
// colored tab icon (src/content/favicon.js) in the top frame, and the change set helper
// (src/content/changeSet.js) wherever a change set page is shown — in Lightning Setup
// that is an iframe. Also the Classic Email Templates list (/00X).
(() => {
  const load = (path, label) => import(chrome.runtime.getURL(path))
    .then((m) => m.start())
    .catch((err) => console.warn(`[SF Toolkit] ${label} yüklenemedi:`, err));
  // Same helper on Setup → Classic Email Templates (/00X list): sort by last modified, search, compare.
  if (/\/p\/mfpkg\/AddToPackageFromChangeMgmtUi|\/changemgmt\/(outbound|inbound)ChangeSetDetailPage|^\/00X\/?$/i.test(location.pathname)) {
    load('src/content/changeSet.js', 'change set yardımcısı');
  }
  if (window.top !== window || /visualforce\.com$|\.vf\.force\.com$/.test(location.hostname) || document.getElementById('sf-toolkit-root')) return;
  load('src/content/favicon.js', 'sekme ikonu');
  load('src/content/panel.js', 'panel');
})();
