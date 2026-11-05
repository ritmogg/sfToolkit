import { isSalesforceHost, extractFlowId, extractRecordId } from './lib/sfApi.js';
import { h } from './ui/dom.js';
import { icon } from './ui/icons.js';

const TOOLS = [
  ['query', 'query', 'Veri Sorgula', 'SOQL ve Tooling sorguları'],
  ['flows', 'flow', 'Flow\'lar', 'Versiyon farkları ve diyagram'],
  ['formulas', 'fx', 'Formüller', 'Validation rule ve formül editörü'],
  ['logs', 'bug', 'Debug Loglar', 'Canlı log izleme ve analiz'],
  ['perms', 'shield', 'Yetki Karşılaştırma', 'Profil ve permission set\'ler'],
  ['orgCompare', 'compare', 'Org Karşılaştırma', 'Sandbox ↔ prod farkları'],
  ['users', 'user', 'Kullanıcılar', 'Gizli pencerede kullanıcı olarak giriş'],
  ['limits', 'gauge', 'Org Limitleri', 'API ve depolama kullanımı'],
  ['api', 'code', 'REST Explorer', 'API uç noktalarını gezin'],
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
  if (flowId) context.push(item('flow', 'Flow versiyonlarını karşılaştır', 'Açık flow', () => open('flowDiff', { id: flowId }), true));
  if (recordId) context.push(item('record', 'Bu kaydın tüm alanları', recordId, () => open('record', { id: recordId }), true));
}
if (context.length) document.getElementById('context').append(h('div', { class: 'title' }, 'Bu sayfa'), ...context);

document.getElementById('tools').append(
  ...TOOLS.map(([route, iconName, label, sub]) => item(iconName, label, sub, () => open(route))),
  item('home', 'Ana sayfa', 'Tüm araçlar ve org bilgisi', () => open('home')),
);
