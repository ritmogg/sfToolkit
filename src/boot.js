// App page entry: load the UI language before any module is evaluated (modules may build
// labels while loading), translate the static markup, then start the app. A language change
// made elsewhere (popup, panel, another app tab) reloads the page.
import { loadLang, watchLang } from './i18n/store.js';
import { getLang, translateDom } from './i18n/index.js';

await loadLang();
document.documentElement.lang = getLang();
translateDom(document);
watchLang(() => location.reload());
await import('./app.js');
