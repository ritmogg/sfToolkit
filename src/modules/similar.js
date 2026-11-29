import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, combobox, segmented, toggle, errorBox, emptyState, loading, pill, downloadText } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { parseRecordRef } from '../lib/recordCompare.js';
import {
  profileFor, rankCandidates, candidateQuery, phoneSearch, mergeCandidates, scanQuery, findClusters, scoreTone, LEVEL_LABEL,
} from '../lib/similar.js';

const LEVEL_TONE = { exact: 'ok', similar: 'info', weak: 'warn', none: '', blank: '', missing: '' };
const SCAN_LIMIT = 2000;

export default {
  id: 'similar',
  title: 'Benzer Kayıtlar',
  icon: 'copy',
  description: 'Bir kaydın olası kopyalarını (ad, e-posta, telefon, alan adı) bulun ya da bir nesnede kopya kümelerini tarayın.',
  async mount(el, ctx) {
    const p = ctx.params;
    const state = { tab: p.get('obj') && !p.get('id') ? 'scan' : 'record', id: p.get('id') ?? '', obj: p.get('obj') ?? 'Account', min: 40, run: 0 };
    let alive = true;
    const head = h('div', { class: 'card card-pad stack' });
    const results = h('div', { class: 'stack' });
    el.append(h('div', { class: 'stack sim' }, head, results));
    const apiHost = ctx.session?.apiHost ?? '';
    const compareHref = (a, b) => `#/recordCompare?a=${encodeURIComponent(`${apiHost}|${a}`)}&b=${encodeURIComponent(`${apiHost}|${b}`)}`;

    renderHead();
    if (state.tab === 'record' && state.id) findForRecord();
    else if (state.tab === 'scan' && p.get('obj')) scan();
    else results.replaceChildren(h('div', { class: 'card' }, state.tab === 'record'
      ? emptyState('search', 'Bir kayıt Id\'si girin', 'Aynı nesnede ad, e-posta, telefon ve web sitesi/alan adına göre benzer kayıtlar aranır ve puanlanır. Salt-okunur.')
      : emptyState('search', 'Bir nesne seçin', `En son değişen ${SCAN_LIMIT} kayıt okunur ve olası kopyalar kümelenir.`)));

    function renderHead() {
      const idInput = h('input', { class: 'input mono sim-id', value: state.id, placeholder: 'Kayıt Id veya Salesforce URL', spellcheck: 'false', 'aria-label': 'Kayıt' });
      idInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { state.id = idInput.value.trim(); findForRecord(); } });
      const objHost = h('div', { class: 'sim-obj' }, h('span', { class: 'muted small' }, 'Nesneler yükleniyor…'));
      head.replaceChildren(
        segmented([{ value: 'record', label: 'Bu kayda benzeyenler' }, { value: 'scan', label: 'Nesne taraması' }], state.tab, (v) => { state.tab = v; renderHead(); }),
        state.tab === 'record'
          ? h('div', { class: 'row' }, icon('record', 18), idInput,
            button('Benzerleri bul', { kind: 'primary', iconName: 'search', onClick: () => { state.id = idInput.value.trim(); findForRecord(); } }))
          : h('div', { class: 'row' }, objHost,
            button(`Taramayı başlat`, { kind: 'primary', iconName: 'play', onClick: () => scan() }),
            h('span', { class: 'muted small' }, `En son değişen ${SCAN_LIMIT.toLocaleString('tr-TR')} kayıt; salt-okunur.`)));
      if (state.tab === 'scan') {
        ctx.client.describeGlobal().then((all) => {
          const items = all.filter((o) => o.queryable && o.searchable !== false && (o.layoutable || o.custom) && !/(__mdt|Share|History|Feed|ChangeEvent|__e)$/.test(o.name))
            .map((o) => ({ value: o.name, label: `${o.label} (${o.name})`, group: ['Account', 'Contact', 'Lead'].includes(o.name) ? 'Önerilen' : o.custom ? 'Özel nesneler' : 'Standart nesneler' }))
            .sort((a, b) => (a.group === 'Önerilen' ? -1 : 0) - (b.group === 'Önerilen' ? -1 : 0) || a.group.localeCompare(b.group, 'tr') || a.label.localeCompare(b.label, 'tr'));
          objHost.replaceChildren(combobox({ items, placeholder: 'Nesne ara…', value: state.obj, onSelect: (i) => { state.obj = i.value; } }));
        }).catch((err) => objHost.replaceChildren(h('span', { class: 'danger small' }, err.message)));
      }
    }

    async function findForRecord() {
      const run = ++state.run;
      const ref = parseRecordRef(state.id);
      if (!ref) {
        results.replaceChildren(errorBox(new Error('Geçerli bir kayıt Id\'si veya URL girin.')));
        return;
      }
      ctx.setParams({ id: ref.id });
      results.replaceChildren(h('div', { class: 'card' }, loading('Kayıt ve adaylar getiriliyor…')));
      try {
        const sobject = await ctx.client.sobjectForId(ref.id);
        if (!sobject) throw new Error('Bu Id hiçbir nesneye ait değil ya da erişiminiz yok.');
        const describe = await ctx.client.describe(sobject);
        const profile = profileFor(sobject, describe);
        if (!profile.signals.length) throw new Error(`${describe.label} nesnesinde karşılaştırılacak ad, e-posta, telefon veya web sitesi alanı yok.`);
        const [source] = await ctx.client.query(`SELECT ${profile.fields.join(', ')} FROM ${sobject} WHERE Id = '${ref.id.replace(/[^a-zA-Z0-9]/g, '')}'`);
        if (!source) throw new Error('Kayıt bulunamadı.');
        const soql = candidateQuery(source, profile);
        const sosl = phoneSearch(source, profile);
        const warnings = [];
        const [byQuery, byPhone] = await Promise.all([
          soql ? ctx.client.query(soql).catch((err) => { warnings.push(`SOQL: ${err.message}`); return []; }) : [],
          sosl ? ctx.client.rest(`/search/?q=${encodeURIComponent(sosl)}`).then((r) => r.searchRecords ?? []).catch((err) => { warnings.push(`SOSL: ${err.message}`); return []; }) : [],
        ]);
        if (!alive || run !== state.run) return;
        const candidates = mergeCandidates(byQuery, byPhone);
        renderRecord({ sobject, describe, profile, source, candidates, warnings, soql, sosl });
      } catch (err) {
        if (alive && run === state.run) results.replaceChildren(errorBox(err, findForRecord));
      }
    }

    const nameOf = (profile, r) => (profile.nameField ? r[profile.nameField] : null) || r.Id;
    const matchBadges = (matches) => h('span', { class: 'sim-badges' }, matches.filter((m) => m.level !== 'missing').map((m) =>
      h('span', { class: `pill ${LEVEL_TONE[m.level]}`, title: `${m.label}: ${m.a || '—'} ↔ ${m.b || '—'} (${Math.round(m.sim * 100)}%)` },
        `${m.label}: ${LEVEL_LABEL[m.level]}`)));
    const scoreNode = (score) => h('span', { class: `sim-score ${scoreTone(score)}`, title: `Benzerlik puanı ${score}/100` },
      h('span', { class: 'sim-bar' }, h('span', { style: `width:${score}%` })), h('strong', {}, score));
    const recLink = (profile, r) => h('div', { class: 'cell-2' },
      h('a', { href: `#/record?id=${r.Id}`, title: 'Kayıt Detayı' }, String(nameOf(profile, r))),
      h('small', { class: 'mono muted' }, r.Id));
    const detail = (profile, r) => {
      const parts = [...profile.emails, ...profile.phones, ...profile.urls, profile.company, profile.accountField ? 'Account.Name' : null, 'BillingCity']
        .filter(Boolean).map((f) => f.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : null), r)).filter((v) => v !== null && v !== undefined && v !== '');
      return h('span', { class: 'small muted' }, [...new Set(parts)].join(' · '));
    };

    function renderRecord({ describe, profile, source, candidates, warnings, soql, sosl }) {
      const ranked = rankCandidates(source, candidates, profile);
      const tableHost = h('div', {});
      const draw = () => {
        const shown = ranked.filter((r) => r.score >= state.min);
        tableHost.replaceChildren(shown.length ? dataTable({
          rows: shown,
          pageSize: 200,
          columns: [
            { key: 'score', label: 'Puan', value: (r) => r.score, render: (r) => scoreNode(r.score) },
            { key: 'name', label: 'Kayıt', value: (r) => nameOf(profile, r.record), render: (r) => recLink(profile, r.record) },
            { key: 'match', label: 'Eşleşmeler', value: (r) => r.matches.filter((m) => m.level === 'exact').length, render: (r) => matchBadges(r.matches) },
            { key: 'info', label: 'Bilgiler', value: () => '', render: (r) => detail(profile, r.record) },
            { key: 'owner', label: 'Sahip', value: (r) => r.record.Owner?.Name ?? '', render: (r) => r.record.Owner?.Name ?? '' },
            { key: 'mod', label: 'Son değişiklik', value: (r) => r.record.LastModifiedDate ?? '', render: (r) => (r.record.LastModifiedDate ? formatDate(r.record.LastModifiedDate) : '') },
            { key: 'act', label: '', value: () => '', render: (r) => h('span', { class: 'row sim-act' },
              h('a', { class: 'btn2', href: compareHref(source.Id, r.record.Id), title: 'Alan alan karşılaştır' }, icon('compare', 14), 'Karşılaştır'),
              h('a', { class: 'btn2', href: ctx.client.orgUrl(`/${r.record.Id}`), target: '_blank', rel: 'noopener', title: 'Salesforce\'ta aç' }, icon('external', 14))) },
          ],
        }) : emptyState('check', ranked.length ? 'Eşiği geçen aday yok' : 'Benzer kayıt bulunamadı',
          ranked.length ? `${ranked.length} aday var; eşiği düşürün.` : 'Ad, e-posta, telefon ve alan adına göre aday çıkmadı.'));
      };
      const sigs = profile.signals.map((s) => s.label).join(', ');
      results.replaceChildren(
        h('div', { class: 'card card-pad stack' },
          h('div', { class: 'row' }, pill(describe.label, 'info'), h('h3', { class: 'sim-title' }, String(nameOf(profile, source))),
            h('span', { class: 'mono muted small' }, source.Id), h('span', { class: 'spacer' }),
            h('a', { class: 'btn2', href: `#/record?id=${source.Id}` }, icon('record', 16), 'Kayıt Detayı'),
            h('a', { class: 'btn2', href: ctx.client.orgUrl(`/${source.Id}`), target: '_blank', rel: 'noopener' }, icon('external', 16), 'Salesforce\'ta aç')),
          detail(profile, source),
          h('p', { class: 'muted small' }, `Karşılaştırılan: ${sigs}. Kaynakta boş olan alanlar puana katılmaz. Puan bir tahmindir; birleştirmeden önce kayıtları karşılaştırın.`),
          warnings.length ? h('div', { class: 'callout warn row' }, icon('alert', 16), h('span', {}, warnings.join(' · '))) : ''),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'row' }, h('h3', {}, 'Adaylar'), pill(`${ranked.length} aday`),
              candidates.length >= 200 ? pill('İlk 200 aday', 'warn') : ''),
            h('div', { class: 'row' },
              segmented([{ value: 0, label: 'Tümü' }, { value: 40, label: '≥ 40' }, { value: 65, label: '≥ 65' }, { value: 85, label: '≥ 85' }], state.min, (v) => { state.min = v; draw(); }))),
          tableHost),
        h('details', { class: 'card card-pad sim-q' }, h('summary', { class: 'small muted' }, 'Çalıştırılan sorgular'),
          h('pre', { class: 'mono small' }, [soql, sosl].filter(Boolean).join('\n\n') || '(sorgu yok)')));
      draw();
    }

    async function scan() {
      const run = ++state.run;
      const obj = state.obj;
      ctx.setParams({ obj });
      results.replaceChildren(h('div', { class: 'card' }, loading(`${obj} kayıtları okunuyor…`)));
      try {
        const describe = await ctx.client.describe(obj);
        const profile = profileFor(obj, describe);
        if (!profile.signals.length) throw new Error(`${describe.label} nesnesinde karşılaştırılacak ad, e-posta, telefon veya web sitesi alanı yok.`);
        const rows = await ctx.client.query(scanQuery(profile, SCAN_LIMIT), { onPage: (n, total) => {
          if (run === state.run) results.replaceChildren(h('div', { class: 'card' }, loading(`${obj}: ${n.toLocaleString('tr-TR')} / ${Math.min(total, SCAN_LIMIT).toLocaleString('tr-TR')} kayıt okundu…`)));
        } });
        if (!alive || run !== state.run) return;
        renderScan(describe, profile, rows);
      } catch (err) {
        if (alive && run === state.run) results.replaceChildren(errorBox(err, scan));
      }
    }

    function renderScan(describe, profile, rows) {
      let threshold = 75;
      const host = h('div', { class: 'stack' });
      let onlyBig = false;
      const draw = () => {
        const { clusters, compared } = findClusters(rows, profile, { threshold });
        const shown = onlyBig ? clusters.filter((c) => c.records.length > 2) : clusters;
        const dupCount = clusters.reduce((n, c) => n + c.records.length, 0);
        host.replaceChildren(
          h('div', { class: 'stats' },
            h('div', { class: 'mini-stat' }, h('strong', {}, rows.length.toLocaleString('tr-TR')), h('span', { class: 'muted' }, 'kayıt tarandı')),
            h('div', { class: 'mini-stat' }, h('strong', {}, clusters.length), h('span', { class: 'muted' }, 'olası kopya kümesi')),
            h('div', { class: 'mini-stat' }, h('strong', {}, dupCount), h('span', { class: 'muted' }, 'kümelerdeki kayıt')),
            h('div', { class: 'mini-stat' }, h('strong', {}, compared.toLocaleString('tr-TR')), h('span', { class: 'muted' }, 'karşılaştırma'))),
          h('div', { class: 'card' },
            h('div', { class: 'card-head' },
              h('div', { class: 'row' }, h('h3', {}, `${describe.label}: olası kopyalar`),
                rows.length >= SCAN_LIMIT ? pill(`En son değişen ${SCAN_LIMIT.toLocaleString('tr-TR')} kayıt`, 'warn') : ''),
              h('div', { class: 'row' },
                segmented([{ value: 65, label: '≥ 65' }, { value: 75, label: '≥ 75' }, { value: 85, label: '≥ 85' }], threshold, (v) => { threshold = v; draw(); }),
                toggle('Yalnızca 3+ kayıtlı', onlyBig, (v) => { onlyBig = v; draw(); }),
                clusters.length ? button('CSV', { iconName: 'download', onClick: () => downloadText(`benzer-${profile.sobject}-${new Date().toISOString().slice(0, 10)}.csv`, clustersCsv(clusters, profile)) }) : '')),
            shown.length ? h('div', { class: 'sim-clusters' }, shown.slice(0, 300).map((c, i) => clusterCard(c, i, profile)))
              : emptyState('check', 'Olası kopya bulunamadı', `Eşik ${threshold}; ${rows.length} kayıt karşılaştırıldı.`),
            shown.length > 300 ? h('p', { class: 'card-pad muted small' }, `İlk 300 küme gösteriliyor (${shown.length}).`) : ''));
      };
      results.replaceChildren(host);
      draw();
    }

    function clusterCard(c, i, profile) {
      const base = c.records[0];
      return h('div', { class: 'sim-cluster' },
        h('div', { class: 'row' }, h('strong', {}, `Küme ${i + 1}`), pill(`${c.records.length} kayıt`), scoreNode(c.score),
          h('span', { class: 'spacer' }),
          c.records.length >= 2 ? h('a', { class: 'btn2', href: `#/recordCompare?${c.records.slice(0, 4).map((r, j) => `${'abcd'[j]}=${encodeURIComponent(`${apiHost}|${r.Id}`)}`).join('&')}` }, icon('compare', 14), 'Karşılaştır') : ''),
        h('table', { class: 'grid sim-ctable' }, h('tbody', {}, c.records.map((r) => {
          const pair = c.pairs.find((x) => (x.a === r || x.b === r) && (x.a === base || x.b === base)) ?? c.pairs.find((x) => x.a === r || x.b === r);
          return h('tr', {},
            h('td', {}, recLink(profile, r)),
            h('td', {}, detail(profile, r)),
            h('td', {}, r === base ? pill('Referans') : pair ? matchBadges(pair.matches) : ''),
            h('td', { class: 'small muted sim-date' }, r.LastModifiedDate ? formatDate(r.LastModifiedDate) : ''),
            h('td', {}, h('a', { class: 'btn2', href: ctx.client.orgUrl(`/${r.Id}`), target: '_blank', rel: 'noopener', title: 'Salesforce\'ta aç' }, icon('external', 14))));
        }))));
    }

    return () => { alive = false; };
  },
};

function clustersCsv(clusters, profile) {
  const cell = (s) => { const t = String(s ?? ''); return /[",\n\r;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const cols = profile.fields.filter((f) => f !== 'Id');
  const lines = [['Küme', 'Puan', 'Id', ...cols]];
  clusters.forEach((c, i) => c.records.forEach((r) => lines.push([i + 1, c.score, r.Id,
    ...cols.map((f) => f.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : null), r))])));
  return lines.map((l) => l.map(cell).join(',')).join('\r\n');
}
