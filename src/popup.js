import { isSalesforceHost, extractFlowId, extractRecordId } from './lib/sfApi.js';
import { h } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { t, tk, getLang, translateDom, LANGUAGES } from './i18n/index.js';
import { loadLang, saveLang } from './i18n/store.js';

await loadLang();
document.documentElement.lang = getLang();
translateDom(document);

const TOOLS = [
  ['query', 'query', tk('Veri Sorgula'), tk('SOQL ve Tooling sorguları')],
  ['flows', 'flow', tk('Flow\'lar'), tk('Versiyon farkları ve diyagram')],
  ['formulas', 'fx', tk('Formüller'), tk('Validation rule ve formül editörü')],
  ['logs', 'bug', tk('Debug Loglar'), tk('Canlı log izleme ve analiz')],
  ['perms', 'shield', tk('Yetki Karşılaştırma'), tk('Profil ve permission set\'ler')],
  ['orgCompare', 'compare', tk('Org Karşılaştırma'), tk('Sandbox ↔ prod farkları')],
  ['users', 'user', tk('Kullanıcılar'), tk('Gizli pencerede kullanıcı olarak giriş')],
  ['limits', 'gauge', tk('Org Limitleri'), tk('API ve depolama kullanımı')],
  ['api', 'code', tk('REST Explorer'), tk('API uç noktalarını gezin')],
];

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const url = tab?.url ? new URL(tab.url) : null;
const onSalesforce = url && isSalesforceHost(url.host);
if (onSalesforce) document.getElementById('org').textContent = url.host;

function open(route, params = {}) {
  const qs = new URLSearchParams(params).toString();
  const host = onSalesforce ? `?host=${encodeURIComponent(url.host)}` : '';
  chrome.tabs.create({ url: chrome.runtime.getURL(`src/app.html${host}#/${route}${qs ? `?${qs}` : ''}`) });
  window.close();
}

const item = (iconName, label, sub, onclick, primary) =>
  h('button', { type: 'button', class: `item${primary ? ' primary' : ''}`, onclick },
    icon(iconName, 18), h('span', {}, h('strong', {}, label), h('small', {}, sub)));

const context = [];
if (onSalesforce) {
  const flowId = extractFlowId(tab.url);
  const recordId = !flowId && extractRecordId(tab.url);
  if (flowId) context.push(item('flow', t('Flow versiyonlarını karşılaştır'), t('Açık flow'), () => open('flowDiff', { id: flowId }), true));
  if (recordId) context.push(item('record', t('Bu kaydın tüm alanları'), recordId, () => open('record', { id: recordId }), true));
}
if (context.length) document.getElementById('context').append(h('div', { class: 'title' }, t('Bu sayfa')), ...context);

document.getElementById('tools').append(
  ...TOOLS.map(([route, iconName, label, sub]) => item(iconName, t(label), t(sub), () => open(route))),
  item('home', t('Ana sayfa'), t('Tüm araçlar ve org bilgisi'), () => open('home')),
);

// UI language for the whole toolkit; reopening the popup shows it in the new language.
document.getElementById('lang').append(h('select', {
  'aria-label': 'Dil / Language',
  title: 'Dil / Language',
  onchange: (e) => saveLang(e.target.value).then(() => location.reload()),
}, LANGUAGES.map((l) => h('option', { value: l.code, selected: l.code === getLang() }, l.label))));
