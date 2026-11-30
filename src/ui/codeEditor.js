// Lightweight formula editor: a transparent <textarea> over a highlighted <pre>,
// with line numbers, bracket matching, auto-indent and auto-closing pairs.
import { h } from './dom.js';
import { t } from '../i18n/index.js';
import { tokenize, matchParen, lint } from '../lib/formula.js';

const PAIRS = { '(': ')', '"': '"', "'": "'" };
const INDENT = '    ';

/**
 * @param {{value?: string, readOnly?: boolean, onChange?: (v: string) => void, onSave?: () => void, onFormat?: () => void, onCursor?: (index: number) => void}} opts
 */
export function createCodeEditor({ value = '', readOnly = false, onChange, onSave, onFormat, onCursor } = {}) {
  const gutter = h('div', { class: 'ce-gutter', 'aria-hidden': 'true' });
  const pre = h('pre', { class: 'ce-highlight', 'aria-hidden': 'true' });
  const ta = h('textarea', { class: 'ce-input', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', readOnly, 'aria-label': t('Formül') });
  const el = h('div', { class: `code-editor${readOnly ? ' readonly' : ''}` }, gutter, h('div', { class: 'ce-scroll' }, pre, ta));
  ta.value = value;

  let errors = [];
  function paint() {
    const text = ta.value;
    const caret = ta.selectionStart === ta.selectionEnd ? ta.selectionStart : -1;
    // Match the paren right before or at the caret.
    let match = [];
    for (const at of [caret - 1, caret]) {
      if (at >= 0 && (text[at] === '(' || text[at] === ')')) {
        const other = matchParen(text, at);
        match = other === -1 ? [at] : [at, other];
        break;
      }
    }
    const errorAt = new Set(errors.map((e) => e.index));
    const nodes = tokenize(text).map((t) => {
      const cls = [`t-${t.type}`];
      if (match.includes(t.start)) cls.push(match.length === 2 ? 'match' : 'nomatch');
      if (errorAt.has(t.start)) cls.push('t-err');
      return t.type === 'ws' ? t.text : h('span', { class: cls.join(' ') }, t.text);
    });
    // A trailing newline needs a character after it to get its own line height.
    pre.replaceChildren(...nodes, '\n');
    const lines = text.split('\n').length;
    const errLines = new Set(errors.map((e) => text.slice(0, e.index).split('\n').length));
    if (gutter.childElementCount !== lines || errors.length || gutter.dataset.err) {
      gutter.replaceChildren(...Array.from({ length: lines }, (_, i) => h('span', { class: errLines.has(i + 1) ? 'err' : '' }, String(i + 1))));
      gutter.dataset.err = errors.length ? '1' : '';
    }
  }

  function syncScroll() {
    pre.scrollTop = ta.scrollTop;
    pre.scrollLeft = ta.scrollLeft;
    gutter.scrollTop = ta.scrollTop;
  }

  function changed() {
    errors = lint(ta.value);
    paint();
    onChange?.(ta.value);
  }

  /** Replaces the selection; keeps native undo by using execCommand where available. */
  function replaceSelection(text, caretOffset = text.length) {
    const start = ta.selectionStart;
    ta.focus();
    if (!document.execCommand?.('insertText', false, text)) {
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
    }
    ta.setSelectionRange(start + caretOffset, start + caretOffset);
    changed();
  }

  ta.addEventListener('input', changed);
  ta.addEventListener('scroll', syncScroll);
  for (const ev of ['keyup', 'click', 'select', 'focus']) {
    ta.addEventListener(ev, () => { paint(); onCursor?.(ta.selectionStart); });
  }
  ta.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); onSave?.(); return; }
    if (e.shiftKey && e.altKey && e.code === 'KeyF') { e.preventDefault(); onFormat?.(); return; }
    if (readOnly) return;
    const { selectionStart: s, selectionEnd: end, value: v } = ta;
    if (e.key === 'Tab') {
      e.preventDefault();
      if (s === end && !e.shiftKey) return replaceSelection(INDENT);
      // Indent / outdent every selected line.
      const lineStart = v.lastIndexOf('\n', s - 1) + 1;
      const block = v.slice(lineStart, end);
      const next = e.shiftKey ? block.replace(/^ {1,4}/gm, '') : block.replace(/^/gm, INDENT);
      ta.setSelectionRange(lineStart, end);
      replaceSelection(next);
      ta.setSelectionRange(lineStart, lineStart + next.length);
      return;
    }
    if (e.key === 'Enter' && !mod) {
      e.preventDefault();
      const lineStart = v.lastIndexOf('\n', s - 1) + 1;
      const indent = v.slice(lineStart).match(/^ */)[0];
      const before = v[s - 1];
      const after = v[s];
      if (before === '(' && after === ')') return replaceSelection(`\n${indent}${INDENT}\n${indent}`, indent.length + INDENT.length + 1);
      return replaceSelection(`\n${indent}${before === '(' ? INDENT : ''}`);
    }
    if (PAIRS[e.key] && s === end && !mod) {
      const next = v[s];
      if ((e.key === '"' || e.key === "'") && next === e.key) { e.preventDefault(); ta.setSelectionRange(s + 1, s + 1); paint(); return; }
      if (!next || /[\s),]/.test(next)) { e.preventDefault(); replaceSelection(e.key + PAIRS[e.key], 1); return; }
    }
    if (e.key === ')' && v[s] === ')' && s === end) { e.preventDefault(); ta.setSelectionRange(s + 1, s + 1); paint(); return; }
    if (e.key === 'Backspace' && s === end && PAIRS[v[s - 1]] && PAIRS[v[s - 1]] === v[s]) {
      e.preventDefault();
      ta.setSelectionRange(s - 1, s + 1);
      replaceSelection('');
    }
  });

  errors = lint(value);
  paint();

  return {
    el,
    get value() { return ta.value; },
    get errors() { return errors; },
    setValue(v, { keepUndo = true } = {}) {
      if (keepUndo) {
        ta.focus();
        ta.select();
        replaceSelection(v, 0);
      } else {
        ta.value = v;
        changed();
      }
    },
    insert(text) { replaceSelection(text); },
    focus() { ta.focus(); },
    /** Puts the caret at a character index and scrolls it into view. */
    reveal(index) {
      ta.focus();
      ta.setSelectionRange(index, index);
      const line = ta.value.slice(0, index).split('\n').length;
      ta.scrollTop = Math.max(0, (line - 4) * parseFloat(getComputedStyle(ta).lineHeight));
      paint();
    },
  };
}
