import { h } from '../ui/dom.js';
import { button, errorBox, loading, pill, copyText, emptyState } from '../ui/components.js';
import { API_VERSION } from '../lib/sfApi.js';
import { t, tk } from '../i18n/index.js';

const QUICK = [
  [tk('Nesneler'), `/services/data/${API_VERSION}/sobjects/`],
  [tk('Limitler'), `/services/data/${API_VERSION}/limits/`],
  [tk('Tooling nesneleri'), `/services/data/${API_VERSION}/tooling/sobjects/`],
  [tk('Son görüntülenenler'), `/services/data/${API_VERSION}/recent/`],
  [tk('API versiyonları'), '/services/data/'],
  [tk('Kullanıcı bilgisi'), '/services/oauth2/userinfo'],
];

// Renders JSON with API paths as links that load into the explorer.
function jsonView(value, onPath, indent = 0) {
  const pad = '  '.repeat(indent);
  if (value === null) return h('span', { class: 'j-null' }, 'null');
  if (typeof value === 'string') {
    if (/^\/services\//.test(value)) return h('a', { class: 'j-link', href: '#', onclick: (e) => { e.preventDefault(); onPath(value); } }, JSON.stringify(value));
    return h('span', { class: 'j-str' }, JSON.stringify(value));
  }
  if (typeof value === 'number') return h('span', { class: 'j-num' }, String(value));
  if (typeof value === 'boolean') return h('span', { class: 'j-bool' }, String(value));
  const isArr = Array.isArray(value);
  const entries = isArr ? value.map((v, i) => [i, v]) : Object.entries(value);
  if (!entries.length) return isArr ? '[]' : '{}';
  const parts = [isArr ? '[' : '{', '\n'];
  entries.forEach(([k, v], i) => {
    parts.push(`${pad}  `);
    if (!isArr) parts.push(h('span', { class: 'j-key' }, JSON.stringify(k)), ': ');
    parts.push(jsonView(v, onPath, indent + 1));
    parts.push(i < entries.length - 1 ? ',\n' : '\n');
  });
  parts.push(pad, isArr ? ']' : '}');
  return h('span', {}, parts);
}

export default {
  id: 'api',
  title: 'REST Explorer',
  icon: 'code',
  description: tk('Salesforce REST API uç noktalarını gezin (yalnızca GET).'),
  mount(el, ctx) {
    const input = h('input', { class: 'input mono grow', value: ctx.params.get('path') ?? `/services/data/${API_VERSION}/`, 'aria-label': t('API yolu') });
    const out = h('div', {}, emptyState('code', t('Bir uç nokta seçin'), t('Yanıttaki /services/ yollarına tıklayarak gezinebilirsiniz.')));
    const meta = h('div', { class: 'row' });
    let last = null;

    const go = async (path) => {
      if (path) input.value = path;
      const p = input.value.trim();
      ctx.setParams({ path: p });
      out.replaceChildren(loading());
      meta.replaceChildren();
      const t0 = performance.now();
      try {
        last = await ctx.client.request(p);
        meta.replaceChildren(pill('200 OK', 'ok'), h('span', { class: 'muted small' }, `${Math.round(performance.now() - t0)} ms`),
          button(t('JSON kopyala'), { iconName: 'copy', onClick: () => copyText(JSON.stringify(last, null, 2)) }));
        out.replaceChildren(h('pre', { class: 'json' }, jsonView(last, go)));
      } catch (err) {
        out.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err)));
      }
    };
    input.addEventListener('keydown', (e) => e.key === 'Enter' && go());

    el.append(h('div', { class: 'stack' },
      h('div', { class: 'card card-pad stack' },
        h('div', { class: 'row' }, pill('GET', 'info'), input, button(t('Gönder'), { kind: 'primary', iconName: 'play', onClick: () => go() })),
        h('div', { class: 'row' }, h('span', { class: 'muted small' }, t('Hızlı:')),
          QUICK.map(([label, path]) => h('button', { type: 'button', class: 'chip', onclick: () => go(path) }, t(label))))),
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, t('Yanıt')), meta), out)));
    if (ctx.params.get('path')) go();
  },
};
