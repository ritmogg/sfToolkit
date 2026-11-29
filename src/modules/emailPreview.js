import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, combobox, searchInput, segmented, errorBox, emptyState, loading, pill, toast, copyText } from '../ui/components.js';
import { mapLimit } from '../lib/sfApi.js';
import { parseRecordRef } from '../lib/recordCompare.js';
import {
  TEMPLATE_LIST_SOQL, toTemplateItem, templateKind, templateBodies, uniqueTokens, contextFor, resolvePath, recordQueries,
  mergeRows, mergeValues, fillSegments, fillHtml, previewDocument, candidateObjects, recordSearchQuery, REASON_LABEL,
} from '../lib/emailPreview.js';

const CTX_LABEL = { record: 'İlgili kayıt', recipient: 'Alıcı', sender: 'Gönderen (siz)', org: 'Organizasyon' };
const STATUS = { ok: ['Dolu', 'ok'], empty: ['Boş', 'warn'], unresolved: ['Çözülemedi', 'danger'] };

export default {
  id: 'emailPreview',
  title: 'E-posta Şablonu Önizleme',
  icon: 'mail',
  description: 'Bir e-posta şablonunu seçilen kaydın verileriyle (birleştirme alanları dolu) önizleyin; gönderim yapılmaz.',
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
    const controls = h('div', { class: 'card card-pad stack ep-controls' }, loading('Şablonlar getiriliyor…'));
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

    const recordInput = h('input', { class: 'input mono ep-id', value: state.record, placeholder: 'Kayıt Id veya URL', spellcheck: 'false', 'aria-label': 'İlgili kayıt' });
    const recipientInput = h('input', { class: 'input mono ep-id', value: state.recipient, placeholder: 'İsteğe bağlı: Contact / Lead / User Id', spellcheck: 'false', 'aria-label': 'Alıcı' });
    recordInput.addEventListener('keydown', (e) => e.key === 'Enter' && preview());
    recipientInput.addEventListener('keydown', (e) => e.key === 'Enter' && preview());
    const pickerHost = h('div', { class: 'ep-picker' });
    const templateInfo = h('div', { class: 'row small muted ep-tinfo' });

    controls.replaceChildren(
      h('label', { class: 'ep-field' }, h('span', { class: 'small muted' }, `Şablon (${templates.length})`),
        combobox({
          items: templates.map((t) => ({ value: t.id, label: t.name, sub: `${t.apiName} · ${t.lightning ? 'Lightning' : 'Classic'} ${t.type ?? ''}${t.active ? '' : ' · pasif'}`, group: t.folder ?? (t.lightning ? 'Lightning şablonları' : 'Klasörsüz') }))
            .sort((a, b) => String(a.group).localeCompare(String(b.group), 'tr') || a.label.localeCompare(b.label, 'tr')),
          placeholder: 'Şablon adı ara…',
          value: state.templateId,
          onSelect: (item) => { state.templateId = item.value; loadTemplate(); },
        })),
      templateInfo,
      h('div', { class: 'ep-grid' },
        h('label', { class: 'ep-field' }, h('span', { class: 'small muted' }, 'İlgili kayıt (RelatedTo / şablonun nesnesi)'), recordInput),
        h('label', { class: 'ep-field' }, h('span', { class: 'small muted' }, 'Alıcı'), recipientInput)),
      pickerHost,
      h('div', { class: 'row' },
        h('span', { class: 'muted small' }, 'Salt-okunur: e-posta gönderilmez, yalnızca kayıt alanları okunur.'),
        h('span', { class: 'spacer' }),
        button('Önizle', { kind: 'primary', iconName: 'play', onClick: () => preview() })));

    if (state.templateId) await loadTemplate({ thenPreview: true });
    else results.replaceChildren(h('div', { class: 'card' }, emptyState('mail', 'Bir şablon seçin',
      'Şablonu seçip bir kayıt Id\'si girin (ya da aşağıdaki aramadan seçin); konu ve gövde birleştirme alanları doldurulmuş olarak gösterilir.')));

    async function loadTemplate({ thenPreview = false } = {}) {
      const run = ++state.run;
      templateInfo.replaceChildren(loading('Şablon okunuyor…'));
      try {
        const t = await ctx.client.getRecord('EmailTemplate', state.templateId);
        if (!alive || run !== state.run) return;
        state.template = t;
        const bodies = templateBodies(t);
        const tokens = uniqueTokens(t.Subject, bodies.html, bodies.text);
        templateInfo.replaceChildren(
          pill(templateKind(t), t.UiType === 'SFX' ? 'info' : ''),
          t.RelatedEntityType ? pill(`İlgili nesne: ${t.RelatedEntityType}`) : '',
          h('span', {}, `${tokens.length} birleştirme alanı`),
          t.FolderName ? h('span', {}, `· ${t.FolderName}`) : '',
          t.LastModifiedDate ? h('span', {}, `· Son değişiklik ${formatDate(t.LastModifiedDate)}`) : '',
          h('a', { class: 'small', href: ctx.client.orgUrl(`/${t.Id}`), target: '_blank', rel: 'noopener' }, 'Salesforce\'ta aç'));
        renderPicker(candidateObjects(t, tokens));
        if (thenPreview || state.record || bodies.visualforce) preview();
        else results.replaceChildren(h('div', { class: 'card' }, emptyState('record', 'Bir kayıt seçin', 'Kayıt Id\'si girin ya da yukarıdaki aramadan bir kayıt seçin. Kayıt olmadan da önizleyebilirsiniz; alanlar boş kalır.')));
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
        list.replaceChildren(loading('Kayıtlar aranıyor…'));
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
            : [h('span', { class: 'muted small' }, 'Kayıt bulunamadı.')]));
        } catch (err) {
          list.replaceChildren(h('span', { class: 'small danger' }, `${obj}: ${err.message}`));
        }
      };
      pickerHost.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'row' },
          h('span', { class: 'small muted' }, 'Kayıt ara:'),
          objects.length > 1
            ? h('select', { class: 'select', onchange: (e) => { state.object = e.target.value; search(); } },
              objects.map((o) => h('option', { value: o, selected: o === state.object }, o)))
            : pill(state.object, 'info'),
          searchInput(`${state.object} adı ara…`, (v) => { term = v; search(); })),
        list));
      search();
    }

    async function preview() {
      const t = state.template;
      if (!t) { toast('Önce bir şablon seçin.', 'error'); return; }
      const run = ++state.run;
      state.record = recordInput.value.trim();
      state.recipient = recipientInput.value.trim();
      const recRef = state.record ? parseRecordRef(state.record) : null;
      const recipRef = state.recipient ? parseRecordRef(state.recipient) : null;
      ctx.setParams({ template: t.Id, record: recRef?.id ?? state.record, recipient: recipRef?.id ?? state.recipient });
      results.replaceChildren(h('div', { class: 'card' }, loading('Birleştirme alanları dolduruluyor…')));
      try {
        if (state.record && !recRef) throw new Error('Geçerli bir kayıt Id\'si veya URL girin.');
        if (state.recipient && !recipRef) throw new Error('Geçerli bir alıcı Id\'si girin.');
        const out = await fill(t, recRef?.id, recipRef?.id);
        if (!alive || run !== state.run) return;
        renderResults(t, out);
      } catch (err) {
        if (alive && run === state.run) results.replaceChildren(errorBox(err, preview));
      }
    }

    async function fill(t, recordId, recipientId) {
      const client = ctx.client;
      const bodies = templateBodies(t);
      if (bodies.visualforce) return { bodies, tokens: [], values: new Map(), plan: new Map() };
      const tokens = uniqueTokens(t.Subject, bodies.html, bodies.text);
      const describes = new Map();
      const loadDescribe = async (name) => {
        if (!describes.has(name)) describes.set(name, await client.describe(name).catch(() => null));
        return describes.get(name);
      };
      const sobject = recordId ? await client.sobjectForId(recordId) : null;
      if (recordId && !sobject) throw new Error(`Bu Id (${recordId}) hiçbir nesneye ait değil ya da erişiminiz yok.`);
      const recipientType = recipientId ? await client.sobjectForId(recipientId) : null;
      if (recipientId && !recipientType) throw new Error(`Alıcı Id'si (${recipientId}) bulunamadı.`);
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
        return h('mark', { class: s.status === 'empty' ? 'ep-empty' : 'ep-miss', title: REASON_LABEL[s.reason] ?? '' }, s.token.raw);
      });
    }

    function renderResults(t, out) {
      const { bodies, tokens, values, plan } = out;
      if (bodies.visualforce) {
        results.replaceChildren(h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t.Name), pill(templateKind(t)))),
          h('div', { class: 'card-pad stack' },
            h('div', { class: 'callout warn row' }, icon('alert', 16), h('span', {}, 'Visualforce şablonları sunucuda işlenir, burada önizlenmez. Ham markup aşağıda.')),
            h('div', { class: 'row' }, h('span', { class: 'spacer' }), button('Kopyala', { iconName: 'copy', onClick: () => copyText(bodies.markup ?? '') })),
            h('pre', { class: 'ep-raw' }, bodies.markup || '(boş)'))));
        return;
      }
      const list = tokens.map((tok) => ({ tok, v: values.get(tok.key), p: plan.get(tok.key) }));
      const counts = { ok: 0, empty: 0, unresolved: 0 };
      for (const x of list) counts[x.v.status]++;

      const bodyHost = h('div', { class: 'ep-body' });
      const showBody = () => {
        if (state.view === 'html' && bodies.html) {
          bodyHost.replaceChildren(h('iframe', {
            class: 'ep-frame', sandbox: '', referrerpolicy: 'no-referrer', title: 'E-posta önizleme',
            srcdoc: previewDocument(fillHtml(bodies.html, values)),
          }));
        } else if (state.view === 'source') {
          bodyHost.replaceChildren(h('pre', { class: 'ep-raw' }, bodies.html ?? bodies.text ?? ''));
        } else {
          bodyHost.replaceChildren(
            bodies.textDerived ? h('p', { class: 'muted small' }, 'Şablonda metin sürümü yok; HTML\'den türetildi.') : '',
            h('div', { class: 'ep-text' }, segmentsNode(bodies.text ?? '', values)));
        }
      };
      if (!bodies.html && state.view === 'html') state.view = 'text';
      const views = [
        bodies.html ? { value: 'html', label: 'HTML' } : null,
        { value: 'text', label: 'Metin' },
        { value: 'source', label: 'Kaynak' },
      ].filter(Boolean);

      const missing = list.filter((x) => x.v.status !== 'ok');
      results.replaceChildren(
        h('div', { class: 'stats' },
          h('div', { class: 'mini-stat' }, h('strong', {}, counts.ok), h('span', { class: 'muted' }, 'alan dolu')),
          h('div', { class: 'mini-stat' }, h('strong', {}, counts.empty), h('span', { class: 'muted' }, 'kayıtta boş')),
          h('div', { class: 'mini-stat' }, h('strong', {}, counts.unresolved), h('span', { class: 'muted' }, 'çözülemedi'))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'row' }, h('h3', {}, t.Name), pill(templateKind(t), t.UiType === 'SFX' ? 'info' : '')),
            segmented(views.map((v) => ({ ...v })), state.view, (v) => { state.view = v; showBody(); })),
          h('div', { class: 'card-pad stack' },
            h('div', { class: 'ep-subject' }, h('span', { class: 'muted small' }, 'Konu'), h('strong', {}, t.Subject ? segmentsNode(t.Subject, values) : h('span', { class: 'muted' }, '(konu yok)'))),
            bodyHost)),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, 'Boş kalan alanlar'), pill(String(missing.length), missing.length ? 'warn' : 'ok'))),
          missing.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
            h('thead', {}, h('tr', {}, ['Birleştirme alanı', 'Kaynak', 'Okunan alan', 'Durum', 'Açıklama'].map((x) => h('th', {}, x)))),
            h('tbody', {}, missing.map(({ tok, v, p }) => h('tr', {},
              h('td', { class: 'mono' }, tok.raw),
              h('td', {}, p?.ctx ? CTX_LABEL[p.ctx] : h('span', { class: 'muted' }, '—')),
              h('td', { class: 'mono small' }, p?.soql ?? (p?.path?.length ? p.path.join('.') : '')),
              h('td', {}, pill(STATUS[v.status][0], STATUS[v.status][1])),
              h('td', { class: 'small' }, REASON_LABEL[v.reason] ?? v.reason ?? ''))))))
            : emptyState('check', 'Tüm birleştirme alanları dolu', tokens.length ? `${tokens.length} alanın hepsi kayıttan dolduruldu.` : 'Bu şablonda birleştirme alanı yok.')),
        list.length ? h('details', { class: 'card card-pad ep-all' },
          h('summary', {}, `Tüm birleştirme alanları (${list.length})`),
          h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
            h('thead', {}, h('tr', {}, ['Birleştirme alanı', 'Kaynak', 'Okunan alan', 'Değer'].map((x) => h('th', {}, x)))),
            h('tbody', {}, list.map(({ tok, v, p }) => h('tr', {},
              h('td', { class: 'mono' }, tok.raw),
              h('td', {}, p?.ctx ? CTX_LABEL[p.ctx] : '—'),
              h('td', { class: 'mono small' }, p?.soql ?? ''),
              h('td', {}, v.status === 'ok' ? v.value : pill(STATUS[v.status][0], STATUS[v.status][1])))))))) : '');
      showBody();
    }

    return () => { alive = false; };
  },
};
