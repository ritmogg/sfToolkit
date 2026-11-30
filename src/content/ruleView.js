// Visibility rule box of the panel's page-structure view (also rendered by the UI test harness).
import { h } from '../ui/dom.js';
import * as pageInfo from './pageInfo.js';
import { t } from '../i18n/index.js';

/** Visibility rule of a component: conditions in Turkish, each checked against the open record where possible. */
export function ruleView(rule, record, depth, copy) {
  const d = pageInfo.describeRule(rule);
  const { visible, results } = pageInfo.evaluateRule(rule, { record, formFactor: 'Large' });
  const verdict = visible === true ? ['ok', t('Bu kayıtta görünür')] : visible === false ? ['no', t('Bu kayıtta gizli')] : ['unknown', t('Burada belirlenemiyor')];
  const mark = (r) => (r === true ? h('span', { class: 'rc-mark ok', title: t('Sağlanıyor') }, '✓') : r === false ? h('span', { class: 'rc-mark no', title: t('Sağlanmıyor') }, '✕') : h('span', { class: 'rc-mark unknown', title: t('Panelden bilinemiyor (kullanıcı, yetki veya ilişkili kayıt alanı)') }, '?'));
  return h('div', { class: 'rule-box', style: `--d:${depth}`, hidden: true },
    h('div', { class: 'rule-head' },
      h('span', {}, h('strong', {}, t('Görünürlük kuralı')), h('small', {}, d.logic)),
      d.conditions.length ? h('span', { class: `rule-verdict ${verdict[0]}` }, verdict[1]) : ''),
    d.conditions.length ? h('ol', { class: 'rule-list' }, d.conditions.map((c, i) => {
      const r = results[i];
      return h('li', {},
        h('span', { class: 'rc-n' }, String(c.n)),
        h('span', { class: 'rc-body' },
          h('span', { class: 'rc-left' }, c.left.scope ? h('small', {}, t(c.left.scope)) : '', h('code', { onclick: () => copy(c.left.raw), title: t('{name} · kopyala', { name: c.left.raw }) }, c.left.path)),
          h('span', { class: 'rc-op' }, c.operator, ' ', h('b', {}, c.right === '' ? t('(boş)') : c.right)),
          r.actual === undefined ? ''
            : c.left.raw === '$Client.formFactor' ? h('small', { class: 'rc-actual' }, t('Bu cihaz: '), h('b', {}, pageInfo.FORM_FACTORS[r.actual] ? t(pageInfo.FORM_FACTORS[r.actual]) : r.actual))
              : h('small', { class: 'rc-actual' }, t('Kayıtta: '), h('b', {}, r.actual === '' ? t('(boş)') : r.actual))),
        mark(r.result));
    })) : h('small', { class: 'muted' }, t('Kural tanımlı ama koşul yok.')));
}
