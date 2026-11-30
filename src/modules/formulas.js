import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { combobox, searchInput, segmented, errorBox, loading, button, pill, toggle, drawer, toast, copyText, emptyState, envOf, envBadge } from '../ui/components.js';
import { createCodeEditor } from '../ui/codeEditor.js';
import { format, position, enclosingFunction, FUNCTIONS, GLOBALS } from '../lib/formula.js';
import { listFormulaItems, loadRule, loadFormulaField, metadataChanges, saveMetadata } from '../lib/formulaMeta.js';
import { diffLines, withContext } from '../lib/textDiff.js';
import { t, tk, locale } from '../i18n/index.js';

function codeDiff(a, b) {
  const rows = withContext(diffLines(a, b), 4).map((l) => (l.op === 'skip'
    ? h('tr', { class: 'skip' }, h('td', { class: 'ln' }), h('td', { class: 'ln' }), h('td', { class: 'sign' }), h('td', {}, t('… {n} satır aynı', { n: l.count })))
    : h('tr', { class: l.op }, h('td', { class: 'ln' }, l.a ?? ''), h('td', { class: 'ln' }, l.b ?? ''), h('td', { class: 'sign' }), h('td', {}, l.text))));
  return h('div', { class: 'codediff' }, h('table', {}, h('tbody', {}, rows)));
}

export default {
  id: 'formulas',
  title: tk('Formüller'),
  icon: 'fx',
  description: tk('Validation rule ve formül alanlarını renkli editörde görüntüle, biçimlendir ve düzenle.'),
  async mount(el, ctx) {
    const state = { sobject: ctx.params.get('obj') ?? '', itemKey: ctx.params.get('item') ?? '', filter: '', data: null, current: null, dirty: false };

    const listHost = h('div', { class: 'fx-list-body' });
    const main = h('section', { class: 'fx-main' });
    const objectHost = h('div', { class: 'fx-object' }, loading(t('Nesneler alınıyor…')));
    el.append(h('div', { class: 'fx-layout' },
      h('aside', { class: 'card fx-list' },
        h('div', { class: 'fx-list-head' }, objectHost,
          searchInput(t('Kural veya alan ara…'), (v) => { state.filter = v.trim().toLocaleLowerCase('tr'); renderList(); })),
        listHost),
      main));

    const guard = () => !state.dirty || confirm(t('Kaydedilmemiş değişiklikler kaybolacak. Devam edilsin mi?'));
    const onUnload = (e) => { if (state.dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', onUnload);

    // --- Object picker --------------------------------------------------------
    try {
      const sobjects = (await ctx.client.describeGlobal()).filter((o) => o.queryable && o.layoutable && !o.deprecatedAndHidden);
      objectHost.replaceChildren(combobox({
        items: sobjects.map((o) => ({ value: o.name, label: o.label, sub: o.name, group: o.custom ? 'Custom' : t('Standart') }))
          .sort((a, b) => (a.group === b.group ? a.label.localeCompare(b.label, locale()) : a.group === 'Custom' ? -1 : 1)),
        placeholder: t('Nesne seç…'),
        value: state.sobject,
        onSelect: (item) => {
          if (!guard()) return;
          state.sobject = item.value;
          state.itemKey = '';
          ctx.setParams({ obj: state.sobject });
          loadObject();
        },
      }));
    } catch (err) {
      objectHost.replaceChildren(errorBox(err));
    }

    async function loadObject() {
      state.dirty = false;
      state.current = null;
      if (!state.sobject) {
        listHost.replaceChildren(h('p', { class: 'muted small pad' }, t('Validation rule ve formül alanlarını görmek için bir nesne seçin.')));
        main.replaceChildren(emptyState('fx', t('Bir nesne seçin'), t('Soldan nesne seçin; kurallar ve formül alanları listelenecek.')));
        return;
      }
      listHost.replaceChildren(loading());
      main.replaceChildren();
      try {
        state.data = await listFormulaItems(ctx.client, state.sobject);
        renderList();
        const all = [...state.data.rules, ...state.data.formulas];
        const item = all.find((i) => i.key === state.itemKey) ?? all[0];
        if (item) openItem(item);
        else main.replaceChildren(emptyState('fx', t('Bu nesnede formül yok'), t('{label} için validation rule veya formül alanı bulunamadı.', { label: state.data.label })));
      } catch (err) {
        listHost.replaceChildren(errorBox(err, loadObject));
      }
    }

    function renderList() {
      if (!state.data) return;
      const match = (i) => !state.filter || `${i.name} ${i.label ?? ''} ${i.description ?? ''}`.toLocaleLowerCase('tr').includes(state.filter);
      const group = (title, items, render) => [
        h('div', { class: 'fx-group' }, title, h('span', {}, items.length)),
        items.length ? items.map(render) : h('p', { class: 'muted small fx-none' }, t('Yok')),
      ];
      const item = (i, main, sub, badge) => h('button', {
        class: `fx-item${state.itemKey === i.key ? ' active' : ''}`,
        onclick: () => { if (state.itemKey !== i.key && guard()) openItem(i); },
      }, h('span', { class: 'fx-item-text' }, h('strong', {}, main), h('small', {}, sub)), badge);
      listHost.replaceChildren(...[
        group('Validation Rules', state.data.rules.filter(match), (r) => item(r, r.name, r.description || t('Son değişiklik: {by}', { by: r.by ?? '—' }),
          h('span', { class: `dot ${r.active ? 'on' : 'off'}`, title: r.active ? t('Aktif') : t('Pasif') }))),
        group(t('Formül alanları'), state.data.formulas.filter(match), (f) => item(f, f.label, f.name, h('span', { class: 'fx-type' }, f.type))),
      ].flat(Infinity));
    }

    // --- Editor -----------------------------------------------------------------
    async function openItem(item) {
      state.itemKey = item.key;
      state.dirty = false;
      ctx.setParams({ obj: state.sobject, item: item.key });
      renderList();
      main.replaceChildren(h('div', { class: 'card' }, loading(t('Metadata alınıyor…'))));
      try {
        const loaded = item.kind === 'rule' ? await loadRule(ctx.client, item.id) : await loadFormulaField(ctx.client, state.sobject, item.name);
        if (state.itemKey !== item.key) return;
        state.current = { item, ...loaded, managed: loaded.managed || item.managed };
        renderEditor();
      } catch (err) {
        main.replaceChildren(h('div', { class: 'card card-pad' }, errorBox(err, () => openItem(item))));
      }
    }

    function renderEditor() {
      const cur = state.current;
      const isRule = cur.type === 'ValidationRule';
      const formulaKey = isRule ? 'errorConditionFormula' : 'formula';
      const draft = { ...cur.metadata };
      const readOnly = cur.managed;
      const fields = state.data.fields;

      const status = h('div', { class: 'fx-status' });
      const hint = h('div', { class: 'fx-hint mono' });
      const saveBtn = button(t('Kaydet…'), { kind: 'primary', iconName: 'check', onClick: () => confirmSave() });
      const dirtyLabel = h('span', { class: 'muted small' });

      const refresh = () => {
        const changes = metadataChanges(cur.type, cur.metadata, draft);
        state.dirty = changes.length > 0;
        dirtyLabel.textContent = state.dirty ? t('{n} değişiklik kaydedilmedi', { n: changes.length }) : t('Değişiklik yok');
        const errs = editor.errors;
        saveBtn.disabled = !state.dirty || errs.length > 0 || readOnly;
        status.replaceChildren(errs.length
          ? h('button', { class: 'fx-err', onclick: () => editor.reveal(errs[0].index) }, icon('alert', 15),
            t('{message} · satır {line}', { message: errs[0].message, line: position(editor.value, errs[0].index).line }), errs.length > 1 ? ` (+${errs.length - 1})` : '')
          : h('span', { class: 'fx-ok' }, icon('check', 15), t('Parantez ve tırnaklar dengeli')));
      };

      const editor = createCodeEditor({
        value: cur.formula,
        readOnly,
        onChange: (v) => { draft[formulaKey] = v; refresh(); },
        onSave: () => !saveBtn.disabled && confirmSave(),
        onFormat: () => doFormat(),
        onCursor: (idx) => {
          const fn = enclosingFunction(editor.value, idx);
          const sig = fn && FUNCTIONS.find(([, n]) => n === fn.toUpperCase());
          hint.textContent = sig ? t(sig[2]) : '';
        },
      });
      function doFormat() {
        if (readOnly) return;
        const next = format(editor.value);
        if (next !== editor.value) editor.setValue(next);
      }

      // Helper sidebar: fields, functions, globals — click inserts at the caret.
      let helperTab = 'fields';
      let helperQ = '';
      const helperList = h('div', { class: 'fx-helper-list' });
      const renderHelper = () => {
        const q = helperQ.toLocaleLowerCase('tr');
        const has = (...s) => !q || s.some((x) => x?.toLocaleLowerCase('tr').includes(q));
        let rows = [];
        if (helperTab === 'fields') {
          rows = fields.filter((f) => has(f.label, f.name)).sort((a, b) => a.label.localeCompare(b.label, locale())).flatMap((f) => [
            [f.name, f.label, f.type],
            f.type === 'reference' && f.relationshipName ? [`${f.relationshipName}.`, t('{label} → alanları', { label: f.label }), (f.referenceTo ?? []).join(', ')] : null,
          ]).filter(Boolean);
        } else if (helperTab === 'functions') {
          rows = FUNCTIONS.map(([cat, n, sig]) => [t(cat), n, t(sig)])
            .filter(([cat, n, sig]) => has(cat, n, sig)).map(([cat, n, sig]) => [`${n}(`, sig, cat, `${n}()`]);
        } else {
          rows = GLOBALS.filter((g) => has(g)).map((g) => [g, g, 'global']);
        }
        helperList.replaceChildren(...(rows.length ? rows.map(([insert, label, meta, display]) => h('button', {
          class: 'fx-helper-item', title: t('Ekle: {text}', { text: insert }), disabled: readOnly,
          onclick: () => editor.insert(insert),
        }, h('span', { class: 'mono' }, display ?? insert), h('small', {}, label === insert ? '' : label), meta ? h('em', {}, meta) : '')) : [h('p', { class: 'muted small pad' }, t('Sonuç yok'))]));
      };
      renderHelper();

      const propsHost = h('div', { class: 'fx-props' });
      const textProp = (key, label, rows = 2, placeholder = '') => h('label', { class: 'fx-prop' }, h('span', {}, label),
        h('textarea', { rows, placeholder, readOnly, oninput: (e) => { draft[key] = e.target.value; refresh(); } }, draft[key] ?? ''));
      if (isRule) {
        const select = h('select', { disabled: readOnly, onchange: (e) => { draft.errorDisplayField = e.target.value || null; refresh(); } },
          h('option', { value: '' }, t('Sayfanın üstü')),
          fields.filter((f) => f.updateable || f.name === draft.errorDisplayField).sort((a, b) => a.label.localeCompare(b.label, locale()))
            .map((f) => h('option', { value: f.name, selected: f.name === draft.errorDisplayField }, `${f.label} (${f.name})`)));
        propsHost.append(
          textProp('errorMessage', t('Hata mesajı'), 2, t('Kullanıcının göreceği mesaj')),
          h('div', { class: 'fx-prop-row' },
            h('label', { class: 'fx-prop' }, h('span', {}, t('Hata konumu')), select),
            h('div', { class: 'fx-prop' }, h('span', {}, t('Durum')), toggle(t('Aktif'), Boolean(draft.active), (v) => { draft.active = v; refresh(); }))),
          textProp('description', t('Açıklama'), 2));
      } else {
        propsHost.append(textProp('description', t('Açıklama'), 2), textProp('inlineHelpText', t('Yardım metni'), 2));
      }

      main.replaceChildren(h('div', { class: 'card fx-editor-card' },
        h('div', { class: 'fx-head' },
          h('div', {},
            h('div', { class: 'row' },
              h('h2', {}, isRule ? cur.item.name : cur.item.label),
              pill(isRule ? 'Validation Rule' : t('Formül · {type}', { type: cur.item.type }), 'info'),
              isRule ? pill(cur.metadata.active ? t('Aktif') : t('Pasif'), cur.metadata.active ? 'ok' : '') : '',
              readOnly ? pill(t('Managed · salt-okunur'), 'warn') : ''),
            h('p', { class: 'muted small mono' }, cur.fullName, cur.item.modified ? ` · ${formatDate(cur.item.modified)} · ${cur.item.by ?? ''}` : '')),
          h('div', { class: 'row nowrap' },
            button(t('Biçimlendir'), { iconName: 'code', title: 'Shift+Alt+F', onClick: doFormat, disabled: readOnly }),
            button('', { iconName: 'copy', title: t('Formülü kopyala'), onClick: () => copyText(editor.value, t('Formül kopyalandı')) }),
            button('', { iconName: 'history', title: t('Değişiklikleri geri al'), onClick: () => { if (state.dirty && confirm(t('Tüm değişiklikler geri alınsın mı?'))) renderEditor(); } }))),
        h('div', { class: 'fx-body' },
          h('div', { class: 'fx-code' }, editor.el, h('div', { class: 'fx-statusbar' }, status, hint)),
          h('div', { class: 'fx-helper' },
            segmented([{ value: 'fields', label: t('Alanlar') }, { value: 'functions', label: t('Fonksiyonlar') }, { value: 'globals', label: '$Global' }], helperTab,
              (v) => { helperTab = v; renderHelper(); }),
            searchInput(t('Ara…'), (v) => { helperQ = v; renderHelper(); }),
            helperList)),
        propsHost,
        h('div', { class: 'fx-foot' }, dirtyLabel, h('div', { class: 'row nowrap' },
          readOnly ? h('span', { class: 'muted small' }, t('Managed paket öğeleri düzenlenemez')) : h('span', { class: 'muted small' }, t('⌘S ile kaydet')),
          saveBtn))));
      refresh();

      function confirmSave() {
        const changes = metadataChanges(cur.type, cur.metadata, draft);
        if (!changes.length) return;
        const org = ctx.session.org;
        const isProd = envOf(org) === 'prod';
        const result = h('div', {});
        const go = button(isProd ? t('Production org\'a kaydet') : t('Org\'a kaydet'), { kind: isProd ? 'danger' : 'primary', iconName: 'check', onClick: async () => {
          go.disabled = true;
          result.replaceChildren(loading(t('Kaydediliyor…')));
          try {
            await saveMetadata(ctx.client, { type: cur.type, id: cur.id, fullName: cur.fullName, metadata: draft });
            panel.close();
            state.dirty = false;
            toast(t('Kaydedildi'));
            await loadObject(); // reopens the same item (state.itemKey) with fresh metadata
          } catch (err) {
            go.disabled = false;
            result.replaceChildren(errorBox(err));
          }
        } });
        const panel = drawer(t('Değişiklikleri kaydet'), cur.fullName, h('div', { class: 'stack' },
          h('div', { class: 'row' }, h('span', { class: 'muted' }, t('Org:')), h('strong', {}, org?.Name ?? ctx.session.apiHost), envBadge(org)),
          isProd ? h('div', { class: 'callout danger' }, h('strong', {}, t('Production org. ')), t('Bu değişiklik hemen canlıya yansır; validation rule kullanıcıların kayıt kaydetmesini engelleyebilir.')) : '',
          ...changes.map((c) => h('div', { class: 'stack' },
            h('h4', { class: 'fx-change-title' }, c.label),
            c.key === formulaKey ? codeDiff(c.before, c.after)
              : h('div', { class: 'fx-change' }, h('del', {}, String(c.before) || t('(boş)')), icon('chevron', 14), h('ins', {}, String(c.after) || t('(boş)'))))),
          result,
          h('div', { class: 'row' }, go, button(t('Vazgeç'), { onClick: () => panel.close() }))), { wide: true });
      }
    }

    loadObject();
    return () => window.removeEventListener('beforeunload', onUnload);
  },
};
