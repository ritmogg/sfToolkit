import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, segmented, toggle, searchInput, errorBox, emptyState, loading, pill, copyText, downloadText, iconButton, toast } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toTable, toDelimited, cellText, looksLikeId } from '../lib/records.js';
import { formatPlans, planSummary, planNotes, PLAN_HELP } from '../lib/queryPlan.js';
import { t, tk, locale } from '../i18n/index.js';
import { soqlContext, rank, fold, fieldCandidates, keywordCandidates, valueCandidates, resolvePath, childObject } from '../lib/soqlComplete.js';

const HISTORY_KEY = 'sft.queryHistory';
const DEFAULT_SOQL = 'SELECT Id, Name, Owner.Name, LastModifiedDate\nFROM Account\nORDER BY LastModifiedDate DESC\nLIMIT 50';

function readHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY)) ?? [];
  } catch {
    return [];
  }
}

function saveHistory(entry) {
  const list = [entry, ...readHistory().filter((e) => e.soql !== entry.soql)].slice(0, 50);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch { /* convenience only */ }
}

const fromObject = (soql) => soql.match(/\bFROM\s+([A-Za-z0-9_]+)/i)?.[1] ?? null;

// --- Saved queries (per org, localStorage: convenience data) -------------------
const SAVED_PREFIX = 'sft.savedQueries:';

function readSaved(key) {
  try {
    const list = JSON.parse(localStorage.getItem(key));
    return Array.isArray(list) ? list.filter(validSaved) : [];
  } catch {
    return [];
  }
}
function writeSaved(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)); return true; } catch { return false; }
}
const validSaved = (q) => q && typeof q.name === 'string' && q.name.trim() && typeof q.soql === 'string' && q.soql.trim();
const cleanSaved = (q) => ({ name: q.name.trim().slice(0, 200), soql: q.soql, tooling: Boolean(q.tooling), saved: q.saved ?? new Date().toISOString() });

/** Merges imported queries: same name is replaced. Returns { list, added, replaced }. */
function mergeSaved(list, incoming) {
  const out = [...list];
  let added = 0;
  let replaced = 0;
  for (const q of incoming.filter(validSaved).map(cleanSaved)) {
    const i = out.findIndex((x) => x.name === q.name);
    if (i >= 0) { out[i] = q; replaced++; } else { out.push(q); added++; }
  }
  return { list: out, added, replaced };
}

// --- Autocomplete ------------------------------------------------------------

const CARET_PROPS = ['boxSizing', 'width', 'height', 'overflowX', 'overflowY', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'lineHeight',
  'fontFamily', 'textAlign', 'textTransform', 'textIndent', 'letterSpacing', 'wordSpacing', 'tabSize'];

/** Caret position inside a textarea (mirror-div technique), relative to the textarea's padding box origin. */
function caretCoords(ta, pos) {
  const cs = getComputedStyle(ta);
  const div = document.createElement('div');
  for (const p of CARET_PROPS) div.style[p] = cs[p];
  Object.assign(div.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  div.textContent = ta.value.slice(0, pos);
  const mark = document.createElement('span');
  mark.textContent = ta.value.slice(pos) || '.';
  div.append(mark);
  document.body.append(div);
  const out = { top: mark.offsetTop - ta.scrollTop, left: mark.offsetLeft - ta.scrollLeft, height: parseFloat(cs.lineHeight) || 20 };
  div.remove();
  return out;
}

const KIND_LABEL = { field: '', relation: tk('ilişki'), child: tk('alt sorgu'), keyword: tk('anahtar kelime'), object: tk('nesne'), value: tk('değer') };

/**
 * SOQL autocomplete on a textarea.
 * src: { objects(): [{name,label}], describe(name): Promise<describe> }
 */
function attachAutocomplete(ta, wrap, src) {
  const pop = h('div', { class: 'ac-pop', role: 'listbox', hidden: true });
  wrap.append(pop);
  let items = [];
  let active = 0;
  let ctx = null;
  let seq = 0;

  const isOpen = () => !pop.hidden;
  const close = () => { pop.hidden = true; items = []; seq++; };

  const realName = (name) => src.objects().find((o) => fold(o.name) === fold(name))?.name ?? null;
  const describeOf = async (name) => {
    const real = realName(name);
    return real ? src.describe(real).catch(() => null) : null;
  };

  async function baseObject(c) {
    if (!c.object) return null;
    if (c.subquery) {
      const parent = await describeOf(c.parentObject ?? '');
      return childObject(parent, c.object);
    }
    return realName(c.object);
  }

  async function candidates(c) {
    if (c.kind === 'object') {
      if (c.subquery) {
        const parent = await describeOf(c.parentObject ?? '');
        return (parent?.childRelationships ?? []).filter((r) => r.relationshipName)
          .map((r) => ({ value: r.relationshipName, label: r.childSObject, kind: 'child' }));
      }
      return src.objects().map((o) => ({ value: o.name, label: o.label, kind: 'object' }));
    }
    if (c.kind === 'keyword') return keywordCandidates(c);
    const obj = await baseObject(c);
    if (c.kind === 'value') {
      if (!obj) return [];
      const parts = c.field.split('.');
      const fieldName = parts.pop();
      const target = await resolvePath(describeOf, obj, parts);
      const d = target && await describeOf(target);
      return valueCandidates(d?.fields?.find((f) => fold(f.name) === fold(fieldName)), c.quoted);
    }
    // field
    if (!obj) return c.path.length ? [] : keywordCandidates(c);
    const target = await resolvePath(describeOf, obj, c.path);
    const d = target && await describeOf(target);
    if (!d) return [];
    const fields = fieldCandidates(d, { clause: c.clause, subquery: c.subquery || c.path.length > 0 });
    if (c.path.length) return fields.filter((f) => f.kind !== 'child');
    return [...fields, ...keywordCandidates(c)];
  }

  async function update(manual) {
    const pos = ta.selectionStart;
    if (pos !== ta.selectionEnd) return close();
    const c = soqlContext(ta.value, pos);
    const typedDot = ta.value[pos - 1] === '.';
    const auto = c.prefix.length > 0 || typedDot || (c.kind === 'value' && c.quoted) || (c.kind === 'object' && /\s$/.test(ta.value.slice(0, pos)));
    if (c.kind === 'none' || (!manual && !auto)) return close();
    const my = ++seq;
    ctx = c;
    // Describes of related objects may take a moment: show that something is coming.
    const slow = setTimeout(() => {
      if (my !== seq) return;
      items = [];
      pop.replaceChildren(h('div', { class: 'ac-loading muted' }, h('span', { class: 'spinner' }), t('Alanlar alınıyor…')));
      pop.hidden = false;
      position();
    }, 250);
    let list;
    try {
      list = rank(await candidates(c), c.prefix);
    } catch {
      list = [];
    } finally {
      clearTimeout(slow);
    }
    if (my !== seq) return;
    // Nothing more to add when the only match is exactly what was typed.
    if (!list.length || (!manual && list.length === 1 && list[0].value === c.prefix && !list[0].insert)) return close();
    ctx = c;
    items = list;
    active = 0;
    render();
    position();
  }

  function render() {
    pop.replaceChildren(...items.map((it, i) => h('div', {
      class: `ac-item${i === active ? ' active' : ''}`, role: 'option', 'aria-selected': String(i === active),
      onmousedown: (e) => { e.preventDefault(); active = i; accept(); },
    },
    h('span', { class: `ac-name k-${it.kind}` }, it.value),
    it.label ? h('span', { class: 'ac-label' }, it.label) : '',
    h('span', { class: 'ac-type' }, it.type ?? (KIND_LABEL[it.kind] ? t(KIND_LABEL[it.kind]) : '')))));
    pop.hidden = false;
  }

  function position() {
    // Align with the start of the word being completed.
    const c = caretCoords(ta, ctx && ctx.start <= ta.selectionStart ? ctx.start : ta.selectionStart);
    const top = ta.offsetTop + c.top + c.height + 2;
    const maxLeft = Math.max(0, wrap.clientWidth - pop.offsetWidth - 4);
    pop.style.top = `${top}px`;
    pop.style.left = `${Math.min(ta.offsetLeft + c.left, maxLeft)}px`;
  }

  function move(d) {
    active = (active + d + items.length) % items.length;
    pop.querySelectorAll('.ac-item').forEach((el, i) => {
      el.classList.toggle('active', i === active);
      el.setAttribute('aria-selected', String(i === active));
      if (i === active) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function accept() {
    const it = items[active];
    if (!it || !ctx) return close();
    let text = it.insert ?? it.value;
    let { start, end } = ctx;
    if (ctx.kind === 'value' && ctx.quoted) {
      if (ta.value[end] === "'") end++;
      text += "'";
    }
    ta.focus();
    ta.setSelectionRange(start, end);
    suppress = true;
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, start, end, 'end');
      ta.dispatchEvent(new Event('input'));
    }
    suppress = false;
    close();
    if (text.endsWith('.')) update(true);
  }

  ta.addEventListener('keydown', (e) => {
    if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault();
      update(true);
      return;
    }
    if (!isOpen()) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      accept();
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  let pending = false;
  let suppress = false; // the input event caused by accept() itself
  ta.addEventListener('input', (e) => {
    if (suppress) { suppress = false; return; }
    if (e.inputType === 'deleteContentBackward' && !isOpen()) return;
    if (pending) return;
    pending = true;
    queueMicrotask(() => { pending = false; update(false); });
  });
  ta.addEventListener('blur', () => setTimeout(close, 120));
  ta.addEventListener('click', () => isOpen() && update(false));
  ta.addEventListener('scroll', () => isOpen() && position());
  return { close, update };
}

export default {
  id: 'query',
  title: tk('Veri Sorgula'),
  icon: 'query',
  description: tk('SOQL ve Tooling sorguları, sonuçları CSV/Excel olarak dışa aktarma.'),
  mount(el, ctx) {
    const state = { tooling: ctx.params.get('tooling') === '1', all: false, table: null, filter: '', object: null };
    const textarea = h('textarea', { class: 'code soql', spellcheck: false, autocomplete: 'off', 'aria-label': t('SOQL sorgusu'), 'aria-autocomplete': 'list' });
    const editor = h('div', { class: 'soql-wrap' }, textarea);
    textarea.value = ctx.params.get('q') ?? readHistory()[0]?.soql ?? DEFAULT_SOQL;

    const results = h('div', { class: 'results-body compact-cells' }, emptyState('query', t('Sorgu çalıştırın'), t('Çalıştırmak için ⌘/Ctrl + Enter.')));
    const meta = h('div', { class: 'row' });
    const exportBar = h('div', { class: 'row nowrap export-bar', hidden: true },
      searchInput(t('Sonuçlarda ara…'), (v) => { state.filter = v.toLowerCase(); renderTable(); }),
      button(t('CSV kopyala'), { iconName: 'copy', onClick: () => exportAs('csv') }),
      button(t('Excel\'e kopyala'), { iconName: 'copy', onClick: () => exportAs('tsv'), title: t('Sekmeyle ayrılmış; Excel\'e doğrudan yapıştırılır') }),
      iconButton('download', t('CSV indir'), () => exportAs('file')));

    const historyMenu = h('div', { class: 'popover', hidden: true });
    const historyBtn = button(t('Geçmiş'), {
      iconName: 'history',
      onClick: (e) => {
        e.stopPropagation();
        const list = readHistory();
        historyMenu.replaceChildren(list.length
          ? h('div', {}, list.map((item) => h('button', {
            type: 'button', class: 'history-item',
            onclick: () => { textarea.value = item.soql; state.tooling = item.tooling; modeCtl.replaceWith(modeCtl = mode()); historyMenu.hidden = true; run(); },
          }, h('span', { class: 'mono' }, item.soql.replace(/\s+/g, ' ')), item.tooling ? pill('Tooling', 'info') : '')))
          : h('div', { class: 'muted pad' }, t('Henüz sorgu yok.')));
        historyMenu.hidden = !historyMenu.hidden;
        savedMenu.hidden = true;
      },
    });
    // Saved queries (per org)
    let savedKey = null;
    const savedMenu = h('div', { class: 'popover saved-pop', hidden: true, onclick: (e) => e.stopPropagation() });
    const savedBtn = button(t('Kayıtlı'), {
      iconName: 'record',
      title: t('Bu org için kaydedilmiş sorgular'),
      onClick: (e) => {
        e.stopPropagation();
        historyMenu.hidden = true;
        savedMenu.hidden = !savedMenu.hidden;
        if (!savedMenu.hidden) renderSaved();
      },
    });
    const savedState = { q: '', renaming: null, deleting: null, nameDraft: '' };
    ctx.client.orgInfo().then((org) => { savedKey = SAVED_PREFIX + (org?.Id ?? ctx.client.apiHost); }, () => { savedKey = SAVED_PREFIX + ctx.client.apiHost; });

    function renderSaved(focusName = false) {
      if (!savedKey) {
        savedMenu.replaceChildren(loading());
        return;
      }
      const list = readSaved(savedKey);
      const current = textarea.value.trim();
      const nameInput = h('input', {
        class: 'input', type: 'text', placeholder: t('Sorgu adı'), 'aria-label': t('Sorgu adı'), value: savedState.nameDraft,
        oninput: (e) => { savedState.nameDraft = e.target.value; },
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); saveCurrent(); } else if (e.key === 'Escape') savedMenu.hidden = true; },
      });
      const q = fold(savedState.q);
      const shown = list.filter((x) => !q || fold(`${x.name} ${x.soql}`).includes(q));
      const search = h('input', {
        class: 'input', type: 'search', placeholder: t('Kayıtlı sorgularda ara…'), 'aria-label': t('Kayıtlı sorgularda ara'), value: savedState.q,
        oninput: (e) => { savedState.q = e.target.value; renderSaved(); const el = savedMenu.querySelector('.saved-search'); el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); },
      });
      search.classList.add('saved-search');
      const fileInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: (e) => importFile(e.target.files?.[0]) });
      savedMenu.replaceChildren(
        h('div', { class: 'saved-head' },
          h('div', { class: 'row nowrap' }, nameInput,
            h('label', { class: 'saved-flag', title: t('Tooling API sorgusu olarak kaydet') }, h('input', { type: 'checkbox', checked: savedState.toolingDraft ?? state.tooling, onchange: (e) => (savedState.toolingDraft = e.target.checked) }), 'Tooling'),
            button(t('Kaydet'), { kind: 'primary', iconName: 'plus', disabled: !current, onClick: saveCurrent })),
          list.length > 4 ? search : ''),
        shown.length
          ? h('div', { class: 'saved-list' }, shown.map((item) => savedRow(item)))
          : h('div', { class: 'muted pad small' }, list.length ? t('Eşleşen kayıtlı sorgu yok.') : t('Henüz kayıtlı sorgu yok. Yukarıdan bu sorguya bir ad verip kaydedin.')),
        h('div', { class: 'saved-foot row' },
          h('span', { class: 'muted small' }, t('{n} sorgu · bu org', { n: list.length })),
          h('span', { class: 'spacer' }),
          button(t('İçe aktar'), { kind: 'ghost', iconName: 'upload', onClick: () => fileInput.click() }),
          button(t('Dışa aktar'), { kind: 'ghost', iconName: 'download', disabled: !list.length, onClick: exportSaved }),
          fileInput));
      if (focusName) nameInput.focus();
    }

    function savedRow(item) {
      if (savedState.renaming === item.name) {
        const input = h('input', { class: 'input', type: 'text', value: item.name, 'aria-label': t('Yeni ad'),
          onkeydown: (e) => {
            if (e.key === 'Enter') { e.preventDefault(); renameSaved(item.name, input.value); }
            if (e.key === 'Escape') { e.preventDefault(); savedState.renaming = null; renderSaved(); }
          } });
        queueMicrotask(() => { input.focus(); input.select(); });
        return h('div', { class: 'saved-item editing' }, input,
          iconButton('check', t('Adı kaydet'), () => renameSaved(item.name, input.value)),
          iconButton('close', t('Vazgeç'), () => { savedState.renaming = null; renderSaved(); }));
      }
      const confirming = savedState.deleting === item.name;
      return h('div', { class: 'saved-item' },
        h('button', { type: 'button', class: 'saved-run', title: t('Çalıştır'), onclick: () => runSaved(item) },
          h('span', { class: 'saved-name' }, item.name, item.tooling ? pill('Tooling', 'info') : ''),
          h('span', { class: 'mono muted saved-soql' }, item.soql.replace(/\s+/g, ' '))),
        iconButton('swap', t('Yeniden adlandır'), () => { savedState.renaming = item.name; savedState.deleting = null; renderSaved(); }),
        confirming
          ? h('button', { type: 'button', class: 'btn2 danger saved-del', onclick: () => deleteSaved(item.name) }, t('Sil?'))
          : iconButton('trash', t('Sil'), () => { savedState.deleting = item.name; renderSaved(); }));
    }

    function saveCurrent() {
      const soql = textarea.value.trim();
      const name = savedState.nameDraft.trim() || soql.replace(/\s+/g, ' ').slice(0, 60);
      if (!soql || !savedKey) return;
      const tooling = savedState.toolingDraft ?? state.tooling;
      const { list, replaced } = mergeSaved(readSaved(savedKey), [{ name, soql, tooling }]);
      if (!writeSaved(savedKey, list)) return toast(t('Tarayıcı depolaması kullanılamıyor'), 'error');
      savedState.nameDraft = '';
      savedState.toolingDraft = undefined;
      toast(replaced ? t('"{name}" güncellendi', { name }) : t('"{name}" kaydedildi', { name }));
      renderSaved();
    }
    function renameSaved(oldName, value) {
      const name = value.trim();
      const list = readSaved(savedKey);
      if (name && name !== oldName) {
        if (list.some((x) => x.name === name)) return toast(t('Bu adla bir sorgu zaten var'), 'error');
        writeSaved(savedKey, list.map((x) => (x.name === oldName ? { ...x, name } : x)));
      }
      savedState.renaming = null;
      renderSaved();
    }
    function deleteSaved(name) {
      writeSaved(savedKey, readSaved(savedKey).filter((x) => x.name !== name));
      savedState.deleting = null;
      renderSaved();
    }
    function runSaved(item) {
      textarea.value = item.soql;
      if (item.tooling !== state.tooling) { state.tooling = item.tooling; modeCtl.replaceWith(modeCtl = mode()); loadObjects(); }
      savedMenu.hidden = true;
      run();
    }
    function exportSaved() {
      const org = savedKey.slice(SAVED_PREFIX.length);
      downloadText(t('soql-sorgulari-{org}.json', { org }), JSON.stringify({ type: 'sf-toolkit.savedQueries', version: 1, org, queries: readSaved(savedKey) }, null, 2), 'application/json');
    }
    async function importFile(file) {
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const incoming = Array.isArray(data) ? data : data?.queries;
        if (!Array.isArray(incoming)) throw new Error(t('Dosyada sorgu listesi yok.'));
        const { list, added, replaced } = mergeSaved(readSaved(savedKey), incoming);
        if (!added && !replaced) throw new Error(t('Geçerli sorgu bulunamadı (her kayıtta name ve soql olmalı).'));
        writeSaved(savedKey, list);
        toast(replaced ? t('{added} sorgu eklendi, {replaced} güncellendi', { added, replaced }) : t('{added} sorgu eklendi', { added }));
      } catch (err) {
        toast(t('İçe aktarılamadı: {error}', { error: err.message }), 'error');
      }
      renderSaved();
    }

    const closeMenu = () => { historyMenu.hidden = true; savedMenu.hidden = true; savedState.deleting = null; };
    document.addEventListener('click', closeMenu);

    const mode = () => segmented([{ value: false, label: 'SOQL' }, { value: true, label: 'Tooling API' }], state.tooling, (v) => {
      state.tooling = v;
      loadObjects();
    });
    let modeCtl = mode();
    const runBtn = button(t('Çalıştır'), { kind: 'primary', iconName: 'play', onClick: () => run() });
    const planBtn = button('Plan', { iconName: 'gauge', title: t('Sorgu planı: Salesforce sorguyu nasıl çalıştırır (index / tablo taraması). Sorgu çalıştırılmaz.'), onClick: () => explainPlan() });

    // Schema helper
    const objSearch = h('input', { class: 'input', type: 'search', placeholder: t('Nesne ara…'), 'aria-label': t('Nesne ara') });
    const objList = h('div', { class: 'schema-list' }, loading());
    const fieldSearch = h('input', { class: 'input', type: 'search', placeholder: t('Alan ara…'), 'aria-label': t('Alan ara'), hidden: true });
    const schemaTitle = h('div', { class: 'schema-title' }, t('Nesneler'));
    const backBtn = iconButton('back', t('Nesne listesine dön'), () => showObjects());
    backBtn.hidden = true;
    const panel = h('aside', { class: 'card schema-panel' },
      h('div', { class: 'card-head' }, h('div', { class: 'row' }, backBtn, schemaTitle)),
      h('div', { class: 'schema-search' }, objSearch, fieldSearch),
      objList);

    el.append(h('div', { class: 'query-layout' },
      h('section', { class: 'stack query-main' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, modeCtl, toggle(t('Silinmiş kayıtları dahil et'), state.all, (v) => (state.all = v)))),
          editor,
          h('div', { class: 'card-foot row' },
            h('span', { class: 'muted kbd-hint' }, h('kbd', {}, '⌘'), h('kbd', {}, '↵'), t(' çalıştırır')),
            h('span', { class: 'muted kbd-hint', title: t('Mac\'te Control + Boşluk (⌘ + Boşluk Spotlight\'tır)') }, h('kbd', {}, 'Ctrl'), h('kbd', {}, 'Space'), t(' öneriler')),
            h('span', { class: 'spacer' }),
            h('div', { class: 'popover-anchor saved-anchor' }, savedBtn, savedMenu),
            h('div', { class: 'popover-anchor' }, historyBtn, historyMenu), planBtn, runBtn)),
        h('div', { class: 'card results-card' },
          h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('h3', {}, t('Sorgu sonuçları')), meta), exportBar),
          results)),
      panel));

    const complete = attachAutocomplete(textarea, editor, {
      objects: () => objects,
      describe: (name) => ctx.client.describe(name, state.tooling),
    });

    textarea.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        complete.close();
        e.preventDefault();
        run();
      }
    });
    let detectTimer;
    textarea.addEventListener('input', () => {
      clearTimeout(detectTimer);
      detectTimer = setTimeout(() => {
        const obj = fromObject(textarea.value);
        if (obj && obj.toLowerCase() !== state.object?.toLowerCase()) showFields(obj);
      }, 500);
    });

    function insert(text) {
      const { selectionStart: s, selectionEnd: e, value } = textarea;
      const before = value.slice(0, s);
      const sep = /[\s,(]$/.test(before) || !before ? '' : ', ';
      textarea.value = before + sep + text + value.slice(e);
      textarea.focus();
      textarea.selectionStart = textarea.selectionEnd = s + sep.length + text.length;
    }

    let objects = [];
    async function loadObjects() {
      objList.replaceChildren(loading());
      try {
        objects = (await ctx.client.describeGlobal(state.tooling)).filter((o) => o.queryable);
        showObjects();
        const obj = fromObject(textarea.value);
        if (obj) showFields(obj);
      } catch (err) {
        objList.replaceChildren(errorBox(err));
      }
    }

    function showObjects() {
      state.object = null;
      backBtn.hidden = true;
      objSearch.hidden = false;
      fieldSearch.hidden = true;
      schemaTitle.textContent = t('Nesneler ({n})', { n: objects.length });
      const q = objSearch.value.trim().toLowerCase();
      const shown = objects.filter((o) => !q || o.name.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)).slice(0, 300);
      objList.replaceChildren(...shown.map((o) => h('button', { type: 'button', class: 'schema-item', onclick: () => showFields(o.name) },
        h('span', {}, o.label), h('small', { class: 'mono muted' }, o.name))));
    }
    objSearch.addEventListener('input', showObjects);

    let fields = [];
    async function showFields(name) {
      const obj = objects.find((o) => o.name.toLowerCase() === name.toLowerCase());
      if (!obj) return;
      state.object = obj.name;
      backBtn.hidden = false;
      objSearch.hidden = true;
      fieldSearch.hidden = false;
      fieldSearch.value = '';
      schemaTitle.textContent = obj.label;
      objList.replaceChildren(loading());
      try {
        fields = (await ctx.client.describe(obj.name, state.tooling)).fields;
        renderFields();
      } catch (err) {
        objList.replaceChildren(errorBox(err));
      }
    }
    function renderFields() {
      const q = fieldSearch.value.trim().toLowerCase();
      const shown = fields.filter((f) => !q || f.name.toLowerCase().includes(q) || f.label.toLowerCase().includes(q));
      objList.replaceChildren(
        h('button', { type: 'button', class: 'btn2 schema-build', onclick: () => {
          const pick = ['Id', 'Name', 'CreatedDate', 'LastModifiedDate'].filter((n) => fields.some((f) => f.name === n));
          textarea.value = `SELECT ${pick.join(', ')}\nFROM ${state.object}\nORDER BY ${pick.includes('LastModifiedDate') ? 'LastModifiedDate DESC' : 'Id'}\nLIMIT 100`;
          textarea.focus();
        } }, icon('plus', 14), t('Bu nesne için sorgu oluştur')),
        ...shown.map((f) => h('button', {
          type: 'button', class: 'schema-item', title: t('Sorguya ekle'),
          onclick: () => insert(f.relationshipName && f.type === 'reference' ? `${f.relationshipName}.Name` : f.name),
        },
        h('span', { class: 'row-between' }, h('span', {}, f.label), pill(f.type === 'reference' ? `→ ${f.referenceTo?.[0] ?? ''}` : f.type)),
        h('small', { class: 'mono muted' }, f.name))));
    }
    fieldSearch.addEventListener('input', renderFields);

    async function run() {
      const soql = textarea.value.trim();
      if (!soql) return;
      ctx.setParams({ q: soql, tooling: state.tooling ? '1' : '' });
      runBtn.disabled = true;
      exportBar.hidden = true;
      meta.replaceChildren();
      const progress = h('span', {}, t('Çalışıyor…'));
      results.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), progress));
      const t0 = performance.now();
      try {
        const records = await ctx.client.query(soql, {
          tooling: state.tooling,
          all: state.all,
          onPage: (n, total) => { progress.textContent = t('{n} / {total} kayıt alındı…', { n: n.toLocaleString(locale()), total: total.toLocaleString(locale()) }); },
        });
        saveHistory({ soql, tooling: state.tooling });
        state.table = toTable(records);
        meta.replaceChildren(pill(t('{n} kayıt', { n: records.length.toLocaleString(locale()) }), 'info'), h('span', { class: 'muted' }, `${Math.round(performance.now() - t0)} ms`));
        exportBar.hidden = !records.length;
        renderTable();
      } catch (err) {
        state.table = null;
        results.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err)));
      } finally {
        runBtn.disabled = false;
      }
    }

    // Query plan (GET ?explain=): data API only, the query itself is not run.
    async function explainPlan() {
      const soql = textarea.value.trim();
      if (!soql) return;
      if (state.tooling) {
        toast(t('Sorgu planı yalnızca SOQL (veri) sorgularında kullanılabilir'), 'error');
        return;
      }
      planBtn.disabled = true;
      state.table = null;
      exportBar.hidden = true;
      meta.replaceChildren();
      results.replaceChildren(loading(t('Sorgu planı alınıyor…')));
      try {
        const rows = formatPlans(await ctx.client.explain(soql));
        const sum = planSummary(rows);
        const notes = planNotes(rows);
        meta.replaceChildren(pill(t('Sorgu planı'), 'info'), h('span', { class: 'muted' }, t('{n} plan', { n: rows.length })));
        results.replaceChildren(h('div', { class: 'qp' },
          h('div', { class: `qp-summary ${sum.tone}` }, icon(sum.tone === 'ok' ? 'check' : 'alert', 18),
            h('div', {}, h('strong', {}, sum.title), h('p', {}, sum.text))),
          rows.length ? dataTable({
            rows, pageSize: 50,
            rowClass: (r) => (r.chosen ? 'qp-chosen' : ''),
            columns: [
              { key: 'operation', label: t('Önde gelen işlem'), value: (r) => r.operationLabel, render: (r) => h('div', { class: 'cell-2' },
                h('span', {}, r.operationLabel, r.chosen ? h('small', { class: 'qp-used' }, t(' · kullanılan')) : ''), h('small', { class: 'mono muted' }, r.operation)) },
              { key: 'cost', label: t('Göreli maliyet'), num: true, render: (r) => h('span', { class: `qp-cost ${r.verdict.tone}` }, r.costText) },
              { key: 'verdict', label: t('Değerlendirme'), value: (r) => r.verdict.label, render: (r) => pill(r.verdict.label, r.verdict.tone) },
              { key: 'cardinality', label: t('Kardinalite'), num: true, render: (r) => (Number.isFinite(r.cardinality) ? r.cardinality.toLocaleString(locale()) : '—') },
              { key: 'sObjectCardinality', label: t('sObject kardinalitesi'), num: true, render: (r) => (Number.isFinite(r.sObjectCardinality) ? r.sObjectCardinality.toLocaleString(locale()) : '—') },
              { key: 'sobject', label: t('Nesne'), render: (r) => h('span', { class: 'mono' }, r.sobject) },
              { key: 'fields', label: t('Index alanları'), value: (r) => r.fields.join(', '), render: (r) => (r.fields.length ? h('span', { class: 'mono' }, r.fields.join(', ')) : '') },
            ],
          }) : '',
          notes.length ? h('div', { class: 'qp-notes' }, h('h4', {}, t('Salesforce notları')),
            h('ul', {}, notes.map((n) => h('li', {}, h('span', {}, n.description),
              n.fields.length || n.table ? h('small', { class: 'mono muted' }, ` — ${[n.table, n.fields.join(', ')].filter(Boolean).join(': ')}`) : '')))) : '',
          h('ul', { class: 'qp-help muted small' }, PLAN_HELP.map((line) => h('li', {}, t(line))))));
      } catch (err) {
        results.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err)));
      } finally {
        planBtn.disabled = false;
      }
    }

    function filteredRows() {
      const { rows, columns } = state.table;
      if (!state.filter) return rows;
      return rows.filter((r) => columns.some((c) => cellText(r[c]).toLowerCase().includes(state.filter)));
    }

    function renderTable() {
      if (!state.table) return;
      const { columns } = state.table;
      const rows = filteredRows();
      if (!rows.length) {
        results.replaceChildren(emptyState('search', state.filter ? t('Eşleşen satır yok') : t('Kayıt bulunamadı'), state.filter ? t('Arama terimini değiştirin.') : t('Sorgu boş sonuç döndürdü.')));
        return;
      }
      results.replaceChildren(dataTable({
        rowNumbers: true,
        rows,
        columns: columns.map((c) => ({
          key: c,
          label: c,
          value: (r) => r[c],
          render: (r) => {
            const v = r[c];
            if (v && typeof v === 'object' && v.subquery) return pill(t('{n} kayıt', { n: v.totalSize }));
            if (looksLikeId(v) && !state.tooling) return h('a', { class: 'idlink', href: `#/record?id=${v}` }, v);
            if (typeof v === 'boolean') return v ? '✓' : '✗';
            return cellText(v);
          },
        })),
      }));
    }

    async function exportAs(kind) {
      const { columns } = state.table;
      const rows = filteredRows();
      if (kind === 'tsv') return copyText(toDelimited(columns, rows, '\t'), t('Excel için kopyalandı'));
      const csv = toDelimited(columns, rows, ',');
      if (kind === 'csv') return copyText(csv, t('CSV kopyalandı'));
      downloadText(`${fromObject(textarea.value) ?? t('sorgu')}.csv`, csv);
    }

    loadObjects();
    if (ctx.params.get('q') && ctx.params.get('plan') === '1') explainPlan();
    else if (ctx.params.get('q')) run();
    return () => document.removeEventListener('click', closeMenu);
  },
};
