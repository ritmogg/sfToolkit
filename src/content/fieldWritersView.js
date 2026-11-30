// "Bu alanı ne değiştiriyor?" box under a field row of the panel (Sayfa → Alanlar).
// Read-only: everything comes from lib/fieldWriters.loadFieldWriters through the background bridge.
// Styles are injected into the panel's shadow root once (<style data-fw>).
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { loadFieldWriters, panelRunner, writerCount, WRITE_KIND_LABELS, SOURCE_LABELS, APEX_DEPTH, APEX_CLASS_LIMIT } from '../lib/fieldWriters.js';
import { formatHistoryValue } from '../lib/fieldHistory.js';
import { t } from '../i18n/index.js';

const CSS = `
.fw { margin-top: 6px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); padding: 10px; display: grid; gap: 10px; font-size: 12px; }
.fw-head { display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: 12.5px; }
.fw-head .fw-sum { margin-left: auto; font-weight: 500; color: var(--muted); font-size: 11.5px; }
.fw-sec { display: grid; gap: 5px; }
.fw-title { font-size: 11.5px; font-weight: 700; color: var(--muted); display: flex; gap: 6px; align-items: center; }
.fw-title .fw-n { background: var(--surface-2); color: var(--text); border-radius: 999px; padding: 0 6px; letter-spacing: 0; }
.fw-none { color: var(--muted); }
.fw-item { border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; display: grid; gap: 3px; background: var(--surface); min-width: 0; }
.fw-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.fw-name { font-weight: 600; word-break: break-word; min-width: 0; }
.fw-badge { font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 999px; white-space: nowrap; background: var(--brand-soft); color: var(--brand); }
.fw-badge.trig { background: #efe7fb; color: #6b3fb3; }
.fw-badge.wf { background: #fff2dc; color: #9a5b00; }
.fw-badge.ref { background: var(--surface-2); color: var(--muted); }
.fw-badge.off { background: var(--danger-soft); color: var(--danger); }
.fw-link { margin-left: auto; font-size: 11.5px; color: var(--brand); text-decoration: none; display: inline-flex; gap: 3px; align-items: center; white-space: nowrap; }
.fw-link:hover { text-decoration: underline; }
.fw-write { color: var(--muted); word-break: break-word; }
.fw-write b { color: var(--text); font-weight: 600; }
.fw-code { font: 11px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--bg); border-radius: 5px; padding: 3px 6px; white-space: pre-wrap; word-break: break-word; }
.fw-code i { color: var(--muted); font-style: normal; margin-right: 6px; }
.fw-hist { display: grid; gap: 3px; }
.fw-hrow { display: grid; grid-template-columns: auto 1fr; gap: 1px 8px; padding: 4px 0; border-top: 1px dashed var(--border); }
.fw-hrow:first-child { border-top: 0; }
.fw-when { color: var(--muted); font-size: 11px; white-space: nowrap; }
.fw-who { color: var(--muted); font-size: 11px; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fw-change { grid-column: 1 / -1; word-break: break-word; }
.fw-change .from { color: var(--danger); text-decoration: line-through; opacity: .8; }
.fw-change .to { color: var(--ok); font-weight: 600; }
.fw-note { color: var(--muted); font-size: 11px; }
.fw-warn { color: var(--warn); font-size: 11.5px; display: flex; gap: 5px; align-items: flex-start; }
@media (prefers-color-scheme: dark) {
  .fw-badge.trig { background: #2f2445; color: #c8a9f5; }
  .fw-badge.wf { background: #3a2c12; color: #f0c071; }
}
`;

function ensureStyle(container) {
  const root = container.getRootNode?.() ?? document;
  const target = root instanceof Document ? root.head : root;
  if (!target || target.querySelector?.('style[data-fw]')) return;
  target.append(h('style', { 'data-fw': '' }, CSS));
}

const sec = (title, count, ...kids) => h('div', { class: 'fw-sec' },
  h('div', { class: 'fw-title' }, title, count == null ? '' : h('span', { class: 'fw-n' }, String(count))), ...kids);
const none = (text) => h('div', { class: 'fw-none' }, text);
const val = (v, type) => { const s = formatHistoryValue(v, type); return s === '' ? '—' : s; };

/**
 * Renders the writers of one field into `container`.
 * opts: { api, sobject, field (describe field), recordId, describe, origin }
 */
export function fieldWritersView(container, { api, sobject, field, recordId, describe, origin = location.origin }) {
  ensureStyle(container);
  const link = (path, label) => h('a', { class: 'fw-link', href: origin + path, target: '_blank', rel: 'noopener', title: t('Salesforce\'ta aç') }, icon('external', 11), label);
  const sum = h('span', { class: 'fw-sum' }, t('Taranıyor…'));
  const body = h('div', { class: 'fw-sec' }, h('div', { class: 'fw-none' }, t('Geçmiş, flow\'lar, workflow, trigger\'lar ve Apex sınıfları taranıyor…')));
  const box = h('div', { class: 'fw', role: 'region', 'aria-label': t('{field} alanını değiştirenler', { field: field.label }) },
    h('div', { class: 'fw-head' }, icon('bolt', 14), t('Bu alanı ne değiştiriyor?'), sum), body);
  container.replaceChildren(box);

  loadFieldWriters(panelRunner(api), { sobject, field, recordId, describe }).then((res) => {
    const n = writerCount(res);
    sum.textContent = n ? t('{n} otomasyon yazıyor', { n }) : t('Otomasyon bulunamadı');
    body.replaceWith(...render(res));
  }, (err) => {
    sum.textContent = '';
    body.replaceChildren(h('div', { class: 'fw-warn' }, icon('alert', 13), err?.message ?? String(err)));
  });

  function render(res) {
    const failed = new Map(res.warnings.map((w) => [w.source, w.message]));
    const failLine = (src) => h('div', { class: 'fw-warn' }, icon('alert', 13), t('{source} okunamadı: {message}', { source: t(SOURCE_LABELS[src]), message: failed.get(src) }));
    const out = [];

    // History of this record
    const hst = res.history;
    out.push(sec(t('Son değişiklikler · bu kayıt'), hst?.entries?.length ?? null,
      failed.has('history') ? failLine('history')
        : !hst ? none(t('Kayıt yok.'))
          : hst.status === 'untracked' ? none(t('Bu alan için geçmiş izleme (field history) açık değil.'))
            : hst.status === 'noHistory' ? none(t('Bu nesnede alan geçmişi yok.'))
              : hst.status === 'empty' ? none(t('Bu kayıtta bu alan için değişiklik kaydı yok.'))
                : h('div', { class: 'fw-hist' }, hst.entries.map((e) => h('div', { class: 'fw-hrow' },
                  h('span', { class: 'fw-when' }, val(e.date)),
                  h('span', { class: 'fw-who', title: e.userName }, e.userName || e.userId),
                  h('span', { class: 'fw-change' }, h('span', { class: 'from' }, val(e.oldValue, e.dataType)), ' → ', h('span', { class: 'to' }, val(e.newValue, e.dataType)))))),
    ));

    // Flows (and Process Builder)
    const fl = res.flows;
    out.push(sec(t('Flow\'lar ve Process Builder'), fl ? fl.items.length : null,
      failed.has('flows') ? failLine('flows') : '',
      fl && !fl.items.length ? none(t('Aktif flow\'larda bu alana yazan öğe yok.')) : '',
      ...(fl?.items ?? []).map((f) => h('div', { class: 'fw-item' },
        h('div', { class: 'fw-line' },
          h('span', { class: 'fw-badge' }, f.process ? 'Process Builder' : f.trigger ? `Flow · ${t(f.trigger)}` : 'Flow'),
          h('span', { class: 'fw-name', title: f.apiName }, f.name),
          link(f.setup, 'Flow Builder')),
        f.writes.map((w) => h('div', { class: 'fw-write' }, h('b', {}, WRITE_KIND_LABELS[w.kind] ? t(WRITE_KIND_LABELS[w.kind]) : w.kind), ' · ', w.label,
          w.target && w.target !== sobject ? ` (${w.target})` : '', w.value ? [' = ', h('code', {}, w.value)] : '')))),
      fl ? h('div', { class: 'fw-note' }, t('{n} aktif flow tarandı', { n: fl.scanned }),
        fl.total > fl.scanned ? t(' (toplam {n}; önce bu nesnede tetiklenenler)', { n: fl.total }) : '',
        fl.skipped ? t(' · {n} yönetilen paket flow\'u okunamaz', { n: fl.skipped }) : '',
        fl.failed ? t(' · {n} flow\'un metadata\'sı alınamadı', { n: fl.failed }) : '', '.') : '',
    ));

    // Workflow field updates
    const fu = res.fieldUpdates;
    out.push(sec(t('Workflow alan güncellemeleri'), fu ? fu.length : null,
      failed.has('fieldUpdates') ? failLine('fieldUpdates') : '',
      fu && !fu.length ? none(t('Bu alanı güncelleyen workflow field update yok.')) : '',
      ...(fu ?? []).map((u) => h('div', { class: 'fw-item' },
        h('div', { class: 'fw-line' }, h('span', { class: 'fw-badge wf' }, 'Field Update'), h('span', { class: 'fw-name' }, u.name), link(u.setup, 'Setup')),
        u.operation ? h('div', { class: 'fw-write' }, h('b', {}, t(u.operation)), u.value ? [' · ', h('code', {}, String(u.value))] : '',
          u.reevaluate ? t(' · değişince kuralları yeniden değerlendirir') : '') : '')),
      fu?.length ? h('div', { class: 'fw-note' }, t('Yalnızca aktif bir workflow rule\'a bağlıysa çalışır.')) : '',
    ));

    // Apex triggers
    const tr = res.triggers;
    out.push(sec(t('Apex trigger\'lar'), tr ? tr.length : null,
      failed.has('triggers') ? failLine('triggers') : '',
      tr && !tr.length ? none(t('Bu nesnenin trigger\'larında alan adı geçmiyor.')) : '',
      ...(tr ?? []).map((tg) => h('div', { class: 'fw-item' },
        h('div', { class: 'fw-line' },
          h('span', { class: `fw-badge ${tg.assigns ? 'trig' : 'ref'}`, title: tg.assigns ? t('Kodda atama var (x.Alan = …)') : t('Yalnızca okunuyor / karşılaştırılıyor olabilir') }, tg.assigns ? t('Atama') : t('Geçiyor')),
          h('span', { class: 'fw-name' }, tg.name),
          tg.active ? '' : h('span', { class: 'fw-badge off' }, t('Pasif')),
          link(tg.setup, 'Setup')),
        tg.hidden ? none(t('Kod gizli (yönetilen paket).')) : h('div', { class: 'fw-code' }, tg.lines.map((l) => h('div', {}, h('i', {}, String(l.n)), l.text))),
        tg.count > tg.lines.length ? h('div', { class: 'fw-note' }, t('+{n} satır daha', { n: tg.count - tg.lines.length })) : '')),
    ));

    // Apex classes: handler / helper / utility classes the triggers call, plus classes that reference the field
    const ax = res.apex;
    const code = (c) => (c.hidden ? none(t('Kod gizli (yönetilen paket).'))
      : h('div', { class: 'fw-code' }, c.lines.map((l) => h('div', {}, h('i', {}, String(l.n)), l.text))));
    out.push(sec(t('Apex sınıfları'), ax ? ax.classes.length : null,
      failed.has('apex') ? failLine('apex') : '',
      ax && !ax.classes.length ? none(t('Trigger\'ların çağırdığı sınıflarda alan adı geçmiyor.')) : '',
      ...(ax?.classes ?? []).map((c) => h('div', { class: 'fw-item' },
        h('div', { class: 'fw-line' },
          h('span', { class: `fw-badge ${c.assigns ? 'trig' : 'ref'}`, title: c.assigns ? t('Kodda atama var (x.Alan = …)') : t('Yalnızca okunuyor / karşılaştırılıyor olabilir') }, c.assigns ? t('Atama') : t('Geçiyor')),
          h('span', { class: 'fw-name' }, c.name),
          link(c.setup, 'Setup')),
        h('div', { class: 'fw-write', title: c.path.join(' → ') }, c.viaTrigger
          ? [h('b', {}, t('Çağrı yolu')), ' · ', c.path.join(' → ')]
          : t('Trigger\'dan çağrılmıyor; alana doğrudan referans veriyor (batch, queueable, invocable…).')),
        code(c),
        c.count > c.lines.length ? h('div', { class: 'fw-note' }, t('+{n} satır daha', { n: c.count - c.lines.length })) : '')),
      ax ? h('div', { class: 'fw-note' }, t('{n} sınıf tarandı (trigger\'lardan en fazla {depth} seviye)', { n: ax.scanned, depth: APEX_DEPTH }),
        ax.truncated ? t(' · {n} sınıf sınırına ulaşıldı', { n: APEX_CLASS_LIMIT }) : '',
        ax.depthLimited ? t(' · daha derin çağrılar izlenmedi') : '',
        ax.hidden ? t(' · {n} yönetilen paket sınıfı okunamaz', { n: ax.hidden }) : '',
        ax.tests ? t(' · {n} test sınıfı atlandı', { n: ax.tests }) : '',
        ax.readers ? t(' · trigger dışında {n} sınıf alanı yalnızca okuyor', { n: ax.readers }) : '',
        ax.refError ? t(' · alan referansları alınamadı: {message}', { message: ax.refError }) : '', '.') : '',
    ));

    out.push(h('div', { class: 'fw-note' }, t('Entegrasyonlar ve kullanıcı düzenlemeleri taranmaz; onları alan geçmişinde görürsünüz. Apex araması metin eşleşmesidir: dinamik çağrılar (ör. özel metadata ile seçilen handler\'lar) ve sınıf adını değişkende tutan kod gözden kaçabilir.')));
    return out;
  }
}
