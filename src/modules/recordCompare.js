import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import {
  button, iconButton, orgSelect, searchInput, toggle, stat, errorBox, emptyState, loading, pill, envBadge, drawer,
  downloadText, copyText, toast,
} from '../ui/components.js';
import { diffWords } from '../lib/textDiff.js';
import { fold } from '../content/panelData.js';
import { looksLikeId } from '../lib/records.js';
import {
  MAX_SLOTS, SLOT_KEYS, parseRecordRef, parseSlotParam, slotParam, buildRows, countRows, filterRows, toCsv,
  matchFields, counterpartQuery, nameLookupQuery, refNamesFrom, isEmpty, displayValue,
} from '../lib/recordCompare.js';
import { t, tk } from '../i18n/index.js';

const LETTERS = ['A', 'B', 'C', 'D'];
const STATUS = {
  different: { label: tk('Farklı'), tone: 'warn' },
  same: { label: tk('Aynı'), tone: 'ok' },
  empty: { label: tk('Boş'), tone: '' },
  missing: { label: tk('Alan yok'), tone: 'danger' },
};

export default {
  id: 'recordCompare',
  title: tk('Kayıt Karşılaştırma'),
  icon: 'compare',
  description: tk('İki kaydı (aynı veya farklı org\'larda) alan alan yan yana karşılaştırın.'),
  async mount(el, ctx) {
    const orgs = await ctx.loadOrgs();
    const current = ctx.session?.apiHost ?? orgs[0]?.apiHost ?? '';
    const known = (host) => orgs.some((o) => o.apiHost === host);
    const p = ctx.params;
    const slots = SLOT_KEYS.map((k) => parseSlotParam(p.get(k))).filter(Boolean)
      .map((s) => ({ host: known(s.host) ? s.host : current, input: s.id }));
    while (slots.length < 2) slots.push({ host: current, input: '' });
    const state = {
      cols: [],
      run: 0,
      onlyDiff: p.get('all') !== '1',
      hideEmpty: true,
      onlyCustom: false,
      ignoreIds: null, // null → decided per comparison (on when the orgs differ)
      q: '',
      showSystem: false,
    };
    let alive = true;

    const orgLabel = (host) => {
      const o = orgs.find((x) => x.apiHost === host);
      const name = o?.org?.Name ?? host;
      const twins = orgs.filter((x) => x.org?.Name === name).length > 1;
      return twins ? `${name} (${host.split('.')[0]})` : name;
    };

    const controls = h('div', { class: 'card' });
    const results = h('div', { class: 'stack' });
    el.append(h('div', { class: 'stack rc' }, controls, results));
    renderControls();
    if (slots.some((s) => s.input)) compare();
    else results.replaceChildren(h('div', { class: 'card' }, emptyState('compare', t('Karşılaştırılacak kayıtları girin'),
      t('Her satıra bir kayıt Id\'si ya da Salesforce kayıt adresi (URL) yapıştırın. Farklı org\'lardaki kayıtlar için org seçin ya da "Eşini bul" ile diğer org\'da aynı kaydı External ID veya ada göre bulun.'))));

    function renderControls() {
      const rows = slots.map((s, i) => {
        const input = h('input', {
          class: 'input rc-id', value: s.input, placeholder: t('Kayıt Id veya Salesforce URL'), 'aria-label': t('Kayıt {letter}', { letter: LETTERS[i] }),
          spellcheck: 'false',
        });
        input.addEventListener('input', () => {
          s.input = input.value.trim();
          const ref = parseRecordRef(s.input);
          if (ref?.host && known(ref.host) && ref.host !== s.host) {
            s.host = ref.host;
            renderControls();
            controls.querySelectorAll('.rc-id')[i]?.focus();
          }
        });
        input.addEventListener('keydown', (e) => e.key === 'Enter' && compare());
        const ref = parseRecordRef(s.input);
        const hint = s.input && !ref ? h('span', { class: 'rc-hint danger' }, t('Id bulunamadı'))
          : ref && ref.id !== s.input ? h('span', { class: 'rc-hint mono' }, ref.id) : '';
        return h('div', { class: 'rc-slot' },
          h('span', { class: `letter l${i}` }, LETTERS[i]),
          orgs.length > 1
            ? orgSelect(orgs, s.host, (v) => { s.host = v; })
            : h('span', { class: 'rc-org muted' }, orgLabel(s.host)),
          h('div', { class: 'rc-input' }, input, hint),
          h('div', { class: 'row rc-slot-actions' },
            i > 0 ? button(t('Eşini bul'), { iconName: 'search', title: t('A kaydının bu org\'daki eşini External ID veya ada göre bul'), onClick: () => findCounterpart(i), disabled: !state.cols[0]?.record }) : '',
            slots.length > 2 ? iconButton('close', t('Bu kaydı çıkar'), () => { slots.splice(i, 1); state.cols.splice(i, 1); renderControls(); }) : ''));
      });
      controls.replaceChildren(h('div', { class: 'card-pad stack' },
        ...rows,
        h('div', { class: 'row' },
          slots.length < MAX_SLOTS ? button(t('Kayıt ekle'), { iconName: 'plus', onClick: () => { slots.push({ host: slots[slots.length - 1].host, input: '' }); renderControls(); } }) : '',
          slots.length === 2 ? button('', { iconName: 'swap', title: t('A ile B\'nin yerini değiştir'), onClick: () => { slots.reverse(); state.cols.reverse(); renderControls(); if (state.cols.length) renderResults(); } }) : '',
          h('span', { class: 'spacer' }),
          button(t('Karşılaştır'), { kind: 'primary', iconName: 'compare', onClick: () => compare() }))));
    }

    async function loadColumn(slot) {
      const ref = parseRecordRef(slot.input);
      if (!ref) return { error: new Error(t('Geçerli bir kayıt Id\'si veya URL girin.')) };
      const client = ctx.clientFor(slot.host);
      if (!client) return { error: new Error(t('Bu org\'a bağlanılamadı. Sekmesini yenileyip tekrar deneyin.')) };
      try {
        const sobject = await client.sobjectForId(ref.id);
        if (!sobject) throw new Error(t('Bu Id ({id}) bu org\'da hiçbir nesneye ait değil ya da erişiminiz yok.', { id: ref.id }));
        const [describe, record] = await Promise.all([client.describe(sobject), client.getRecord(sobject, ref.id)]);
        const soql = nameLookupQuery(sobject, record.Id, describe);
        const refNames = soql ? await client.query(soql).then((r) => refNamesFrom(r[0], describe)).catch(() => ({})) : {};
        return { host: slot.host, client, sobject, describe, record, refNames };
      } catch (error) {
        return { error, host: slot.host };
      }
    }

    async function compare() {
      const run = ++state.run;
      const filled = slots.filter((s) => s.input);
      if (filled.length < 2) {
        toast(t('En az iki kayıt girin.'), 'error');
        return;
      }
      ctx.setParams(Object.fromEntries(slots.map((s, i) => [SLOT_KEYS[i], slotParam(s.host, parseRecordRef(s.input)?.id ?? s.input)])));
      results.replaceChildren(h('div', { class: 'card' }, loading(t('Kayıtlar getiriliyor…'))));
      const cols = await Promise.all(slots.map((s) => (s.input ? loadColumn(s) : { error: new Error(t('Kayıt girilmedi.')) })));
      if (!alive || run !== state.run) return;
      state.cols = cols;
      const hosts = new Set(cols.filter((c) => c.record).map((c) => c.host));
      state.autoIgnore = hosts.size > 1;
      renderControls();
      renderResults();
    }

    function effectiveIgnore() {
      return state.ignoreIds ?? state.autoIgnore ?? false;
    }

    function colTitle(c, i) {
      const nameField = c.describe?.fields.find((f) => f.nameField)?.name;
      return (nameField && c.record?.[nameField]) || c.record?.Id || LETTERS[i];
    }

    function renderResults() {
      const cols = state.cols;
      const loaded = cols.filter((c) => c.record);
      const heads = h('div', { class: 'rc-heads', style: `--rc-cols:${cols.length}` }, cols.map((c, i) => headCard(c, i)));
      if (loaded.length < 2) {
        results.replaceChildren(heads, h('div', { class: 'card' }, emptyState('alert', t('Karşılaştırma için en az iki kayıt yüklenmeli'), t('Hatalı satırları düzeltip tekrar deneyin.'))));
        return;
      }
      const objects = [...new Set(loaded.map((c) => c.sobject))];
      const allRows = buildRows(cols.map((c) => (c.record ? c : null)), { ignoreIds: effectiveIgnore() });
      const counts = countRows(allRows);
      const q = fold(state.q);
      const shown = filterRows(allRows, { onlyDiff: state.onlyDiff, hideEmpty: state.hideEmpty, onlyCustom: state.onlyCustom, q, fold });
      const main = shown.filter((r) => !r.system).sort((a, b) => a.order - b.order);
      const system = shown.filter((r) => r.system).sort((a, b) => a.order - b.order);

      const filterStat = (key, label, tone, active, onClick) => stat(counts[key], label, { tone, active, onClick });
      const csvHeaders = cols.map((c, i) => `${LETTERS[i]} · ${orgLabel(c.host ?? '')} · ${c.record ? colTitle(c, i) : '-'}`);
      const toolbar = h('div', { class: 'card-head' },
        h('div', { class: 'row' },
          searchInput(t('Alan adı veya değer ara…'), (v) => { state.q = v; renderResults(); refocus(); }, { value: state.q }),
          toggle(t('Yalnızca farklılar'), state.onlyDiff, (v) => { state.onlyDiff = v; renderResults(); }),
          toggle(t('Boşları gizle'), state.hideEmpty, (v) => { state.hideEmpty = v; renderResults(); }),
          toggle(t('Yalnızca özel alanlar'), state.onlyCustom, (v) => { state.onlyCustom = v; renderResults(); }),
          h('span', { title: t('Farklı org\'larda aynı kaydın Id\'leri doğal olarak farklıdır. Açıkken lookup\'lar bilinen adlarına göre, ad yoksa yalnızca dolu/boş olarak karşılaştırılır.') },
            toggle(t('ID farklarını yok say'), effectiveIgnore(), (v) => { state.ignoreIds = v; renderResults(); }))),
        button('CSV', { iconName: 'download', title: t('Görünen satırları CSV olarak indir'), onClick: () => {
          const stamp = new Date().toISOString().slice(0, 10);
          downloadText(t('kayit-karsilastirma-{objects}-{date}.csv', { objects: objects.join('-'), date: stamp }), toCsv([...main, ...system], csvHeaders));
        } }));

      const table = h('table', { class: 'grid rc-grid' },
        h('colgroup', {}, h('col', { class: 'rc-col-field' }), cols.map(() => h('col', {}))),
        h('thead', {}, h('tr', {}, h('th', {}, t('Alan')), cols.map((c, i) => h('th', {},
          h('span', { class: 'row rc-th' }, h('span', { class: `letter l${i}` }, LETTERS[i]), h('span', { class: 'rc-th-name' }, c.record ? colTitle(c, i) : '—')))))),
        h('tbody', {}, main.flatMap((r) => fieldRows(r, cols))),
        system.length ? h('tbody', { class: 'rc-system' },
          h('tr', { class: 'rc-group', onclick: () => { state.showSystem = !state.showSystem; renderResults(); } },
            h('td', { colSpan: cols.length + 1 }, h('span', { class: 'row' },
              h('span', { class: `rc-chev${state.showSystem ? ' open' : ''}` }, icon('chevron', 14)),
              h('strong', {}, t('Sistem alanları ({n})', { n: system.length })),
              h('span', { class: 'muted small' }, t('Id, oluşturma/değiştirme bilgileri, SystemModstamp…'))))),
          state.showSystem ? system.flatMap((r) => fieldRows(r, cols)) : '') : '');

      results.replaceChildren(
        heads,
        objects.length > 1 ? h('div', { class: 'callout warn row' }, icon('alert', 16),
          h('span', {}, t('Farklı nesneler karşılaştırılıyor ({objects}); yalnızca aynı API adlı alanlar eşleşir.', { objects: objects.join(', ') }))) : '',
        h('div', { class: 'stats' },
          filterStat('different', t('Farklı alan'), 'warn', state.onlyDiff, () => { state.onlyDiff = !state.onlyDiff; renderResults(); }),
          filterStat('same', t('Aynı'), 'ok'),
          filterStat('empty', t('Hepsinde boş'), '', !state.hideEmpty, () => { state.hideEmpty = !state.hideEmpty; renderResults(); }),
          counts.missing ? filterStat('missing', t('Bir tarafta alan yok'), 'danger') : ''),
        h('div', { class: 'card' }, toolbar,
          main.length || system.length
            ? h('div', { class: 'table-wrap' }, table)
            : emptyState(state.onlyDiff && !q ? 'check' : 'search',
              state.onlyDiff && !q && !state.onlyCustom ? t('Fark yok') : t('Eşleşen alan yok'),
              state.onlyDiff && !q && !state.onlyCustom ? t('{n} alanın tümü aynı.', { n: allRows.length }) : t('Filtreleri veya aramayı değiştirin.'))));
    }

    function refocus() {
      const input = results.querySelector('.search input');
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }

    function headCard(c, i) {
      const org = orgs.find((o) => o.apiHost === c.host)?.org;
      if (!c.record) {
        return h('div', { class: 'card card-pad rc-head error' },
          h('div', { class: 'row' }, h('span', { class: `letter l${i}` }, LETTERS[i]), c.host ? h('span', { class: 'muted small' }, orgLabel(c.host)) : ''),
          h('p', { class: 'rc-err' }, c.error?.message ?? t('Yüklenemedi.')));
      }
      const id = c.record.Id;
      return h('div', { class: 'card card-pad rc-head' },
        h('div', { class: 'row' }, h('span', { class: `letter l${i}` }, LETTERS[i]), org ? envBadge(org) : '',
          h('span', { class: 'muted small rc-ellipsis', title: c.host }, orgLabel(c.host))),
        h('strong', { class: 'rc-title', title: colTitle(c, i) }, colTitle(c, i)),
        h('div', { class: 'row small' }, pill(c.describe.label, 'info'), h('span', { class: 'mono muted' }, id)),
        h('div', { class: 'row rc-links' },
          iconButton('copy', t('Id kopyala'), () => copyText(id)),
          h('a', { class: 'btn2', href: c.client.orgUrl(`/${id}`), target: '_blank', rel: 'noopener', title: t('Salesforce\'ta aç') }, icon('external', 16), t('Aç')),
          c.host === current ? h('a', { class: 'btn2', href: `#/record?id=${id}`, title: t('Kayıt Detayı modülünde aç') }, icon('record', 16), t('Detay')) : '',
          c.record.LastModifiedDate ? h('span', { class: 'muted small' }, t('Son değişiklik {date}', { date: formatDate(c.record.LastModifiedDate) })) : ''));
    }

    function fieldRows(r, cols) {
      const base = r.keys[0];
      const tr = h('tr', { class: `rc-${r.status}` },
        h('td', { class: 'rc-field' },
          h('div', { class: 'cell-2' },
            h('span', {}, r.label, r.custom ? h('span', { class: 'dot', title: t('Özel alan') }) : ''),
            h('small', { class: 'muted' }, h('span', { class: 'mono' }, r.name), h('span', { class: 'rc-type' }, ` · ${r.type}`)))),
        cols.map((c, i) => {
          if (!c.record) return h('td', { class: 'rc-val muted' }, '—');
          if (!r.present[i]) return h('td', { class: 'rc-val rc-absent' }, t('alan yok'));
          const differs = r.status !== 'same' && r.status !== 'empty' && i > 0 && r.keys[i] !== base;
          return h('td', { class: `rc-val${differs ? ' rc-cell-diff' : ''}${i === 0 && r.status === 'different' ? ' rc-cell-base' : ''}` },
            valueNode(r, i, c));
        }));
      if (!(r.long && r.status === 'different')) return [tr];
      const a = r.values[0];
      const pairs = cols.map((c, i) => i).filter((i) => i > 0 && cols[i].record && r.present[i] && r.keys[i] !== base && (typeof r.values[i] === 'string' || isEmpty(r.values[i])));
      if (!pairs.length || !(typeof a === 'string' || isEmpty(a))) return [tr];
      const diffRow = h('tr', { class: 'rc-textdiff' }, h('td', {}), h('td', { colSpan: cols.length },
        pairs.map((i) => h('details', {},
          h('summary', {}, t('Metin farkı: A → {letter}', { letter: LETTERS[i] })),
          h('div', { class: 'rc-wdiff' }, diffWords(String(a ?? ''), String(r.values[i] ?? '')).map((part) =>
            part.op === 'eq' ? part.text : h('span', { class: part.op === 'add' ? 'w-add' : 'w-del' }, part.text)))))));
      return [tr, diffRow];
    }

    function valueNode(r, i, c) {
      const v = r.values[i];
      const f = r.field;
      if (isEmpty(v)) return h('span', { class: 'muted' }, '—');
      if (f.type === 'boolean') return v ? t('✓ Evet') : t('✗ Hayır');
      if ((f.type === 'reference' || f.type === 'id') && looksLikeId(v)) {
        const href = c.host === current ? `#/record?id=${v}` : c.client.orgUrl(`/${v}`);
        const link = h('a', { class: 'idlink', href, target: c.host === current ? undefined : '_blank', rel: 'noopener' }, v);
        return r.names[i] ? h('div', { class: 'cell-2' }, h('span', {}, r.names[i]), link) : link;
      }
      if (f.type === 'datetime') return h('span', { title: v }, formatDate(v));
      const text = displayValue(v, f);
      if (r.long || text.length > 120) return h('div', { class: 'longtext' }, text);
      return text;
    }

    async function findCounterpart(i) {
      const a = state.cols[0];
      if (!a?.record) return;
      const slot = slots[i];
      const fields = matchFields(a.describe);
      const withValue = fields.filter((f) => !isEmpty(a.record[f.name]));
      if (!withValue.length) {
        toast(t('A kaydında eşleştirmeye uygun dolu alan yok.'), 'error');
        return;
      }
      let field = withValue[0];
      let host = slot.host;
      const out = h('div', { class: 'stack' });
      const tag = (f) => (f.externalId ? 'External ID' : f.unique ? t('Benzersiz') : f.nameField ? t('Ad') : '');
      const select = h('select', { class: 'select', onchange: (e) => { field = withValue.find((f) => f.name === e.target.value); } },
        withValue.map((f) => h('option', { value: f.name }, `${f.label} (${f.name})${tag(f) ? ` · ${tag(f)}` : ''} = ${displayValue(a.record[f.name], f).slice(0, 60)}`)));
      const search = async () => {
        out.replaceChildren(loading(t('Aranıyor…')));
        try {
          const client = ctx.clientFor(host);
          const target = await client.describe(a.sobject);
          const tf = target.fields.find((f) => f.name.toLowerCase() === field.name.toLowerCase());
          if (!tf) throw new Error(t('{field} alanı bu org\'daki {object} nesnesinde yok.', { field: field.name, object: a.sobject }));
          const nameField = target.fields.find((f) => f.nameField)?.name ?? 'Id';
          const rows = await client.query(counterpartQuery(a.sobject, tf, a.record[field.name], nameField));
          if (!rows.length) {
            out.replaceChildren(emptyState('search', t('Eşleşen kayıt yok'), t('{org} org\'unda {field} = "{value}" olan {object} bulunamadı.', { org: orgLabel(host), field: field.label, value: displayValue(a.record[field.name], field), object: a.describe.label })));
            return;
          }
          out.replaceChildren(
            rows.length > 1 ? h('p', { class: 'muted small' }, t('{n} eşleşme; doğru olanı seçin.', { n: rows.length })) : '',
            h('div', { class: 'rc-matches' }, rows.map((r) => h('button', {
              type: 'button', class: 'rc-match',
              onclick: () => { slot.host = host; slot.input = r.Id; dlg.close(); renderControls(); compare(); },
            },
            h('span', { class: 'cell-2' }, h('strong', {}, String(r[nameField] ?? r.Id)), h('small', { class: 'mono muted' }, r.Id)),
            r.LastModifiedDate ? h('small', { class: 'muted' }, formatDate(r.LastModifiedDate)) : '',
            icon('chevron', 14)))));
        } catch (err) {
          out.replaceChildren(errorBox(err, search));
        }
      };
      const content = h('div', { class: 'stack' },
        h('p', { class: 'muted small' }, t('A kaydının ({title}) seçilen alanındaki değerle {letter} org\'unda aynı {object} kaydı aranır. Salt-okunur SOQL sorgusu.', { title: colTitle(a, 0), letter: LETTERS[i], object: a.describe.label })),
        h('label', { class: 'stack rc-label' }, h('span', { class: 'small' }, 'Org'),
          orgs.length > 1 ? orgSelect(orgs, host, (v) => { host = v; }) : h('span', {}, orgLabel(host))),
        h('label', { class: 'stack rc-label' }, h('span', { class: 'small' }, t('Eşleştirme alanı')), select),
        h('div', { class: 'row' }, button(t('Ara'), { kind: 'primary', iconName: 'search', onClick: search })),
        out);
      const dlg = drawer(t('Eşini bul · {letter}', { letter: LETTERS[i] }), `${a.describe.label} · ${colTitle(a, 0)}`, content);
      if (fields.some((f) => f.externalId) || host !== a.host) search();
    }

    return () => { alive = false; };
  },
};
