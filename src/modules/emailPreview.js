import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, combobox, searchInput, segmented, errorBox, emptyState, loading, pill, toast, copyText } from '../ui/components.js';
import { mapLimit } from '../lib/sfApi.js';
import { parseRecordRef } from '../lib/recordCompare.js';
import {
  TEMPLATE_LIST_SOQL, toTemplateItem, templateKind, templateBodies, uniqueTokens, contextFor, resolvePath, recordQueries,
  mergeRows, mergeValues, fillSegments, fillHtml, previewDocument, candidateObjects, recordSearchQuery, reasonLabel,
} from '../lib/emailPreview.js';
import { t, tk, locale } from '../i18n/index.js';

const CTX_LABEL = { record: tk('İlgili kayıt'), recipient: tk('Alıcı'), sender: tk('Gönderen (siz)'), org: tk('Organizasyon') };
const STATUS = { ok: [tk('Dolu'), 'ok'], empty: [tk('Boş'), 'warn'], unresolved: [tk('Çözülemedi'), 'danger'] };
const statusPill = (status) => pill(t(STATUS[status][0]), STATUS[status][1]);

export default {
  id: 'emailPreview',
  title: tk('E-posta Şablonu Önizleme'),
  icon: 'mail',
  description: tk('Bir e-posta şablonunu seçilen kaydın verileriyle (birleştirme alanları dolu) önizleyin; gönderim yapılmaz.'),
  async mount(el, ctx) {
    const p = ctx.params;
    const state = {
      templateId: p.get('template') ?? '',
      record: p.get('record') ?? '',
      recipient: p.get('recipient') ?? '',
      object: '',
      view: 'html',
      template: null, // full EmailTemplate row
      run: 0,
    };
    let alive = true;
    const controls = h('div', { class: 'card card-pad stack ep-controls' }, loading(t('Şablonlar getiriliyor…')));
    const results = h('div', { class: 'stack' });
    el.append(h('div', { class: 'stack ep' }, controls, results));

    let templates = [];
    try {
      templates = (await ctx.client.query(TEMPLATE_LIST_SOQL.replace(/\s+/g, ' '))).map(toTemplateItem);
    } catch (err) {
      controls.replaceChildren(errorBox(err));
      return;
    }
    if (!alive) return;

    const recordInput = h('input', { class: 'input mono ep-id', value: state.record, placeholder: t('Kayıt Id veya URL'), spellcheck: 'false', 'aria-label': t('İlgili kayıt') });
    const recipientInput = h('input', { class: 'input mono ep-id', value: state.recipient, placeholder: t('İsteğe bağlı: Contact / Lead / User Id'), spellcheck: 'false', 'aria-label': t('Alıcı') });
    recordInput.addEventListener('keydown', (e) => e.key === 'Enter' && preview());
    recipientInput.addEventListener('keydown', (e) => e.key === 'Enter' && preview());
    const pickerHost = h('div', { class: 'ep-picker' });
    const templateInfo = h('div', { class: 'row small muted ep-tinfo' });

    controls.replaceChildren(
      h('label', { class: 'ep-field' }, h('span', { class: 'small muted' }, t('Şablon ({n})', { n: templates.length })),
        combobox({
          items: templates.map((tpl) => ({ value: tpl.id, label: tpl.name, sub: `${tpl.apiName} · ${tpl.lightning ? 'Lightning' : 'Classic'} ${tpl.type ?? ''}${tpl.active ? '' : ` · ${t('pasif')}`}`, group: tpl.folder ?? (tpl.lightning ? t('Lightning şablonları') : t('Klasörsüz')) }))
            .sort((a, b) => String(a.group).localeCompare(String(b.group), locale()) || a.label.localeCompare(b.label, locale())),
          placeholder: t('Şablon adı ara…'),
          value: state.templateId,
          onSelect: (item) => { state.templateId = item.value; loadTemplate(); },
        })),
      templateInfo,
      h('div', { class: 'ep-grid' },
        h('label', { class: 'ep-field' }, h('span', { class: 'small muted' }, t('İlgili kayıt (RelatedTo / şablonun nesnesi)')), recordInput),
        h('label', { class: 'ep-field' }, h('span', { class: 'small muted' }, t('Alıcı')), recipientInput)),
      pickerHost,
      h('div', { class: 'row' },
        h('span', { class: 'muted small' }, t('Salt-okunur: e-posta gönderilmez, yalnızca kayıt alanları okunur.')),
        h('span', { class: 'spacer' }),
        button(t('Önizle'), { kind: 'primary', iconName: 'play', onClick: () => preview() })));

    if (state.templateId) await loadTemplate({ thenPreview: true });
    else results.replaceChildren(h('div', { class: 'card' }, emptyState('mail', t('Bir şablon seçin'),
      t('Şablonu seçip bir kayıt Id\'si girin (ya da aşağıdaki aramadan seçin); konu ve gövde birleştirme alanları doldurulmuş olarak gösterilir.'))));

    async function loadTemplate({ thenPreview = false } = {}) {
      const run = ++state.run;
      templateInfo.replaceChildren(loading(t('Şablon okunuyor…')));
      try {
        const tpl = await ctx.client.getRecord('EmailTemplate', state.templateId);
        if (!alive || run !== state.run) return;
        state.template = tpl;
        const bodies = templateBodies(tpl);
        const tokens = uniqueTokens(tpl.Subject, bodies.html, bodies.text);
        templateInfo.replaceChildren(
          pill(templateKind(tpl), tpl.UiType === 'SFX' ? 'info' : ''),
          tpl.RelatedEntityType ? pill(t('İlgili nesne: {obj}', { obj: tpl.RelatedEntityType })) : '',
          h('span', {}, t('{n} birleştirme alanı', { n: tokens.length })),
          tpl.FolderName ? h('span', {}, `· ${tpl.FolderName}`) : '',
          tpl.LastModifiedDate ? h('span', {}, `· ${t('Son değişiklik {date}', { date: formatDate(tpl.LastModifiedDate) })}`) : '',
          h('a', { class: 'small', href: ctx.client.orgUrl(`/${tpl.Id}`), target: '_blank', rel: 'noopener' }, t('Salesforce\'ta aç')));
        renderPicker(candidateObjects(tpl, tokens));
        if (thenPreview || state.record || bodies.visualforce) preview();
        else results.replaceChildren(h('div', { class: 'card' }, emptyState('record', t('Bir kayıt seçin'), t('Kayıt Id\'si girin ya da yukarıdaki aramadan bir kayıt seçin. Kayıt olmadan da önizleyebilirsiniz; alanlar boş kalır.'))));
      } catch (err) {
        templateInfo.replaceChildren(errorBox(err, () => loadTemplate({ thenPreview })));
      }
    }

    function renderPicker(objects) {
      if (!objects.length) { pickerHost.replaceChildren(); return; }
      if (!objects.includes(state.object)) state.object = objects[0];
      const list = h('div', { class: 'ep-results' });
      let term = '';
      const search = async () => {
        const obj = state.object;
        list.replaceChildren(loading(t('Kayıtlar aranıyor…')));
        try {
          const describe = await ctx.client.describe(obj);
          const { soql, nameField, extra } = recordSearchQuery(obj, describe, term, 12);
          const rows = await ctx.client.query(soql);
          if (obj !== state.object) return;
          list.replaceChildren(...(rows.length ? rows.map((r) => h('button', {
            type: 'button', class: 'ep-rec', title: r.Id,
            onclick: () => { recordInput.value = r.Id; preview(); },
          }, h('span', { class: 'cell-2' }, h('strong', {}, String(r[nameField] ?? r.Id)),
            h('small', { class: 'muted' }, [r.Id, ...extra.map((f) => r[f]).filter(Boolean)].join(' · ')))))
            : [h('span', { class: 'muted small' }, t('Kayıt bulunamadı.'))]));
        } catch (err) {
          list.replaceChildren(h('span', { class: 'small danger' }, `${obj}: ${err.message}`));
        }
      };
      pickerHost.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'row' },
          h('span', { class: 'small muted' }, t('Kayıt ara:')),
          objects.length > 1
            ? h('select', { class: 'select', onchange: (e) => { state.object = e.target.value; search(); } },
              objects.map((o) => h('option', { value: o, selected: o === state.object }, o)))
            : pill(state.object, 'info'),
          searchInput(t('{obj} adı ara…', { obj: state.object }), (v) => { term = v; search(); })),
        list));
      search();
    }

    async function preview() {
      const tpl = state.template;
      if (!tpl) { toast(t('Önce bir şablon seçin.'), 'error'); return; }
      const run = ++state.run;
      state.record = recordInput.value.trim();
      state.recipient = recipientInput.value.trim();
      const recRef = state.record ? parseRecordRef(state.record) : null;
      const recipRef = state.recipient ? parseRecordRef(state.recipient) : null;
      ctx.setParams({ template: tpl.Id, record: recRef?.id ?? state.record, recipient: recipRef?.id ?? state.recipient });
      results.replaceChildren(h('div', { class: 'card' }, loading(t('Birleştirme alanları dolduruluyor…'))));
      try {
        if (state.record && !recRef) throw new Error(t('Geçerli bir kayıt Id\'si veya URL girin.'));
        if (state.recipient && !recipRef) throw new Error(t('Geçerli bir alıcı Id\'si girin.'));
        const out = await fill(tpl, recRef?.id, recipRef?.id);
        if (!alive || run !== state.run) return;
        renderResults(tpl, out);
      } catch (err) {
        if (alive && run === state.run) results.replaceChildren(errorBox(err, preview));
      }
    }

    async function fill(tpl, recordId, recipientId) {
      const client = ctx.client;
      const bodies = templateBodies(tpl);
      if (bodies.visualforce) return { bodies, tokens: [], values: new Map(), plan: new Map() };
      const tokens = uniqueTokens(tpl.Subject, bodies.html, bodies.text);
      const describes = new Map();
      const loadDescribe = async (name) => {
        if (!describes.has(name)) describes.set(name, await client.describe(name).catch(() => null));
        return describes.get(name);
      };
      const sobject = recordId ? await client.sobjectForId(recordId) : null;
      if (recordId && !sobject) throw new Error(t('Bu Id ({id}) hiçbir nesneye ait değil ya da erişiminiz yok.', { id: recordId }));
      const recipientType = recipientId ? await client.sobjectForId(recipientId) : null;
      if (recipientId && !recipientType) throw new Error(t('Alıcı Id\'si ({id}) bulunamadı.', { id: recipientId }));
      const describe = sobject ? await loadDescribe(sobject) : null;
      const [user, org] = await Promise.all([
        client.currentUser().then((u) => u?.user_id ?? null).catch(() => null)
          .then((id) => id ?? client.rest('/chatter/users/me').then((u) => u.id).catch(() => null)),
        client.orgInfo().catch(() => null),
      ]);
      const ids = { record: recordId, recipient: recipientId, sender: user, org: org?.Id };
      const objects = { record: sobject, recipient: recipientType, sender: 'User', org: 'Organization' };

      const plan = new Map();
      for (const tok of tokens) {
        const c = contextFor(tok, { sobject, describe, recipientType });
        plan.set(tok.key, c.ctx ? { ...c, pending: true } : c);
      }
      for (let round = 0; round < 8; round++) {
        const needs = new Set();
        for (const [key, e] of plan) {
          if (!e.pending) continue;
          const r = resolvePath(objects[e.ctx], e.path, (n) => describes.get(n));
          if (r.need) { needs.add(r.need); continue; }
          plan.set(key, r.ok ? { ctx: e.ctx, via: e.via, soql: r.soql, type: r.type, special: r.special } : { ctx: e.ctx, reason: r.reason, path: e.path });
        }
        if (!needs.size) break;
        await Promise.all([...needs].map(loadDescribe));
      }

      const rows = {};
      const failed = new Set();
      await Promise.all(Object.keys(objects).map(async (c) => {
        const fields = [...new Set([...plan.values()].filter((e) => e.ctx === c && e.soql).map((e) => e.soql))];
        if (!ids[c] || !objects[c]) return;
        const parts = await mapLimit(recordQueries(objects[c], ids[c], fields), 3, async (q) => {
          try {
            return (await client.query(q))[0] ?? null;
          } catch {
            // One inaccessible field fails the whole query: read the chunk's fields one by one.
            const chunk = q.slice(7, q.indexOf(' FROM ')).split(', ').filter((f) => f !== 'Id');
            const single = await mapLimit(chunk, 4, (f) => client.query(recordQueries(objects[c], ids[c], [f])[0])
              .then((r) => r[0] ?? null).catch(() => { failed.add(`${c}:${f}`); return null; }));
            return mergeRows(...single);
          }
        });
        if (parts.some(Boolean)) rows[c] = mergeRows(...parts);
      }));
      for (const [key, e] of plan) if (e.soql && failed.has(`${e.ctx}:${e.soql}`)) plan.set(key, { ctx: e.ctx, reason: 'noaccess' });
      const values = mergeValues(tokens, plan, rows, { orgUrl: (path) => client.orgUrl(path) });
      return { bodies, tokens, values, plan, rows, sobject, recipientType };
    }

    function segmentsNode(text, values) {
      return fillSegments(text, values).map((s) => {
        if ('text' in s) return s.text;
        if (s.status === 'ok') return h('span', { class: 'ep-val', title: s.token.raw }, s.value);
        return h('mark', { class: s.status === 'empty' ? 'ep-empty' : 'ep-miss', title: s.reason ? reasonLabel(s.reason) : '' }, s.token.raw);
      });
    }

    function renderResults(tpl, out) {
      const { bodies, tokens, values, plan } = out;
      if (bodies.visualforce) {
        results.replaceChildren(h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, tpl.Name), pill(templateKind(tpl)))),
          h('div', { class: 'card-pad stack' },
            h('div', { class: 'callout warn row' }, icon('alert', 16), h('span', {}, t('Visualforce şablonları sunucuda işlenir, burada önizlenmez. Ham markup aşağıda.'))),
            h('div', { class: 'row' }, h('span', { class: 'spacer' }), button(t('Kopyala'), { iconName: 'copy', onClick: () => copyText(bodies.markup ?? '') })),
            h('pre', { class: 'ep-raw' }, bodies.markup || t('(boş)')))));
        return;
      }
      const list = tokens.map((tok) => ({ tok, v: values.get(tok.key), p: plan.get(tok.key) }));
      const counts = { ok: 0, empty: 0, unresolved: 0 };
      for (const x of list) counts[x.v.status]++;

      const bodyHost = h('div', { class: 'ep-body' });
      const showBody = () => {
        if (state.view === 'html' && bodies.html) {
          bodyHost.replaceChildren(h('iframe', {
            class: 'ep-frame', sandbox: '', referrerpolicy: 'no-referrer', title: t('E-posta önizleme'),
            srcdoc: previewDocument(fillHtml(bodies.html, values)),
          }));
        } else if (state.view === 'source') {
          bodyHost.replaceChildren(h('pre', { class: 'ep-raw' }, bodies.html ?? bodies.text ?? ''));
        } else {
          bodyHost.replaceChildren(
            bodies.textDerived ? h('p', { class: 'muted small' }, t('Şablonda metin sürümü yok; HTML\'den türetildi.')) : '',
            h('div', { class: 'ep-text' }, segmentsNode(bodies.text ?? '', values)));
        }
      };
      if (!bodies.html && state.view === 'html') state.view = 'text';
      const views = [
        bodies.html ? { value: 'html', label: 'HTML' } : null,
        { value: 'text', label: t('Metin') },
        { value: 'source', label: t('Kaynak') },
      ].filter(Boolean);

      const missing = list.filter((x) => x.v.status !== 'ok');
      results.replaceChildren(
        h('div', { class: 'stats' },
          h('div', { class: 'mini-stat' }, h('strong', {}, counts.ok), h('span', { class: 'muted' }, t('alan dolu'))),
          h('div', { class: 'mini-stat' }, h('strong', {}, counts.empty), h('span', { class: 'muted' }, t('kayıtta boş'))),
          h('div', { class: 'mini-stat' }, h('strong', {}, counts.unresolved), h('span', { class: 'muted' }, t('çözülemedi')))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'row' }, h('h3', {}, tpl.Name), pill(templateKind(tpl), tpl.UiType === 'SFX' ? 'info' : '')),
            segmented(views.map((v) => ({ ...v })), state.view, (v) => { state.view = v; showBody(); })),
          h('div', { class: 'card-pad stack' },
            h('div', { class: 'ep-subject' }, h('span', { class: 'muted small' }, t('Konu')), h('strong', {}, tpl.Subject ? segmentsNode(tpl.Subject, values) : h('span', { class: 'muted' }, t('(konu yok)')))),
            bodyHost)),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t('Boş kalan alanlar')), pill(String(missing.length), missing.length ? 'warn' : 'ok'))),
          missing.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
            h('thead', {}, h('tr', {}, [t('Birleştirme alanı'), t('Kaynak'), t('Okunan alan'), t('Durum'), t('Açıklama')].map((x) => h('th', {}, x)))),
            h('tbody', {}, missing.map(({ tok, v, p }) => h('tr', {},
              h('td', { class: 'mono' }, tok.raw),
              h('td', {}, p?.ctx ? t(CTX_LABEL[p.ctx]) : h('span', { class: 'muted' }, '—')),
              h('td', { class: 'mono small' }, p?.soql ?? (p?.path?.length ? p.path.join('.') : '')),
              h('td', {}, statusPill(v.status)),
              h('td', { class: 'small' }, reasonLabel(v.reason)))))))
            : emptyState('check', t('Tüm birleştirme alanları dolu'), tokens.length ? t('{n} alanın hepsi kayıttan dolduruldu.', { n: tokens.length }) : t('Bu şablonda birleştirme alanı yok.'))),
        list.length ? h('details', { class: 'card card-pad ep-all' },
          h('summary', {}, t('Tüm birleştirme alanları ({n})', { n: list.length })),
          h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
            h('thead', {}, h('tr', {}, [t('Birleştirme alanı'), t('Kaynak'), t('Okunan alan'), t('Değer')].map((x) => h('th', {}, x)))),
            h('tbody', {}, list.map(({ tok, v, p }) => h('tr', {},
              h('td', { class: 'mono' }, tok.raw),
              h('td', {}, p?.ctx ? t(CTX_LABEL[p.ctx]) : '—'),
              h('td', { class: 'mono small' }, p?.soql ?? ''),
              h('td', {}, v.status === 'ok' ? v.value : statusPill(v.status)))))))) : '');
      showBody();
    }

    return () => { alive = false; };
  },
};
