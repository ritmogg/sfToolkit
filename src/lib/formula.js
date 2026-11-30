// Salesforce formula language helpers: tokenizer (for highlighting), lint and formatter.

import { t, tk } from '../i18n/index.js';

const OPERATORS = ['&&', '||', '<>', '!=', '==', '<=', '>=', '=', '<', '>', '+', '-', '*', '/', '^', '&', '!'];
const CONSTANTS = new Set(['TRUE', 'FALSE', 'NULL']);

/**
 * @returns {{type: 'ws'|'comment'|'string'|'number'|'func'|'field'|'global'|'const'|'op'|'paren'|'comma'|'other', text: string, start: number}[]}
 */
export function tokenize(src) {
  const s = String(src ?? '');
  const out = [];
  let i = 0;
  const push = (type, end) => { out.push({ type, text: s.slice(i, end), start: i }); i = end; };
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      push('ws', j);
    } else if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      push('comment', end === -1 ? s.length : end + 2);
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < s.length && s[j] !== c) j += s[j] === '\\' ? 2 : 1;
      push('string', Math.min(j + 1, s.length));
    } else if (/\d/.test(c) || (c === '.' && /\d/.test(s[i + 1] ?? ''))) {
      const m = s.slice(i).match(/^\d*\.?\d+(?:[eE][+-]?\d+)?/);
      push('number', i + m[0].length);
    } else if (/[A-Za-z_$]/.test(c)) {
      const m = s.slice(i).match(/^\$?[A-Za-z_][\w]*(?:\.\$?[A-Za-z_][\w]*)*/);
      const text = m[0];
      const next = s.slice(i + text.length).match(/^\s*\(/);
      const type = next && !text.includes('.') ? 'func'
        : text.startsWith('$') ? 'global'
          : CONSTANTS.has(text.toUpperCase()) ? 'const' : 'field';
      push(type, i + text.length);
    } else if (c === '(' || c === ')') {
      push('paren', i + 1);
    } else if (c === ',') {
      push('comma', i + 1);
    } else {
      const op = OPERATORS.find((o) => s.startsWith(o, i));
      push(op ? 'op' : 'other', i + (op?.length ?? 1));
    }
  }
  return out;
}

/** Structural problems Salesforce would reject; each has a character index. */
export function lint(src) {
  const s = String(src ?? '');
  const errors = [];
  const stack = [];
  for (const tok of tokenize(s)) {
    if (tok.type === 'string' && (tok.text.length < 2 || tok.text.at(-1) !== tok.text[0])) errors.push({ index: tok.start, message: t('Kapanmamış metin (tırnak)') });
    if (tok.type === 'comment' && !tok.text.endsWith('*/')) errors.push({ index: tok.start, message: t('Kapanmamış yorum (/* … */)') });
    if (tok.text === '(') stack.push(tok.start);
    if (tok.text === ')') {
      if (stack.length) stack.pop();
      else errors.push({ index: tok.start, message: t('Fazladan kapanan parantez') });
    }
    if (tok.type === 'other') errors.push({ index: tok.start, message: t('Beklenmeyen karakter: {char}', { char: tok.text }) });
  }
  for (const idx of stack) errors.push({ index: idx, message: t('Kapanmamış parantez') });
  return errors.sort((a, b) => a.index - b.index);
}

/** Index of the parenthesis matching the one at `index`, or -1. */
export function matchParen(src, index) {
  const tokens = tokenize(src).filter((t) => t.type === 'paren');
  const stack = [];
  const pairs = new Map();
  for (const t of tokens) {
    if (t.text === '(') stack.push(t.start);
    else if (stack.length) {
      const open = stack.pop();
      pairs.set(open, t.start).set(t.start, open);
    }
  }
  return pairs.get(index) ?? -1;
}

/** Name of the innermost function call the caret is inside (for signature hints). */
export function enclosingFunction(src, index) {
  const stack = [];
  let lastFunc = null;
  for (const t of tokenize(src)) {
    if (t.start >= index) break;
    if (t.type === 'func') lastFunc = t.text;
    else if (t.text === '(') stack.push(lastFunc), (lastFunc = null);
    else if (t.text === ')') stack.pop();
    else if (t.type !== 'ws') lastFunc = null;
  }
  return stack.filter(Boolean).at(-1) ?? null;
}

/** 1-based line/column for a character index. */
export function position(src, index) {
  const before = String(src).slice(0, index).split('\n');
  return { line: before.length, column: before.at(-1).length + 1 };
}

// --- Formatter -----------------------------------------------------------------

function parse(tokens) {
  let i = 0;
  function seq(stopAtComma) {
    const items = [];
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.text === ')' || (stopAtComma && t.type === 'comma')) break;
      if (t.type === 'func' && tokens[i + 1]?.text === '(') {
        i += 2;
        items.push({ kind: 'call', name: t.text, args: args() });
      } else if (t.text === '(') {
        i++;
        items.push({ kind: 'call', name: '', args: args() });
      } else {
        items.push({ kind: 'tok', tok: t });
        i++;
      }
    }
    return items;
  }
  function args() {
    const list = [];
    if (tokens[i]?.text === ')') { i++; return list; }
    for (;;) {
      list.push(seq(true));
      if (tokens[i]?.type === 'comma') { i++; continue; }
      if (tokens[i]?.text === ')') i++;
      return list;
    }
  }
  const items = [];
  while (i < tokens.length) {
    items.push(...seq(false));
    if (i < tokens.length) items.push({ kind: 'tok', tok: tokens[i++] }); // stray ')'
  }
  return items;
}

const BINARY = new Set(['&&', '||', '<>', '!=', '==', '<=', '>=', '=', '<', '>', '+', '-', '*', '/', '^', '&']);
const hasComment = (items) => items.some((n) => (n.kind === 'tok' ? n.tok.type === 'comment' : n.args.some(hasComment)));

function inline(items) {
  let out = '';
  items.forEach((n, idx) => {
    if (n.kind === 'call') {
      out += `${n.name}(${n.args.map(inline).join(', ')})`;
      return;
    }
    const { tok } = n;
    const prev = items[idx - 1];
    const unary = (tok.text === '-' || tok.text === '+') && (!prev || (prev.kind === 'tok' && prev.tok.type === 'op'));
    if (tok.type === 'op' && BINARY.has(tok.text) && !unary) out += ` ${tok.text} `;
    else out += tok.text;
  });
  return out.replace(/\s+/g, ' ').trim();
}

function block(items, indent, width) {
  const pad = '    '.repeat(indent);
  const flat = inline(items);
  if (!hasComment(items) && pad.length + flat.length <= width) return pad + flat;
  // Break long boolean chains before && / ||, then lay out each part.
  const parts = [[]];
  for (const n of items) {
    if (n.kind === 'tok' && (n.tok.text === '&&' || n.tok.text === '||') && parts.at(-1).length) parts.push([n]);
    else parts.at(-1).push(n);
  }
  const lines = [];
  for (const part of parts) {
    let line = pad;
    for (const n of part) {
      if (n.kind === 'tok' && n.tok.type === 'comment') {
        if (line.trim()) lines.push(line.trimEnd());
        lines.push(pad + n.tok.text);
        line = pad;
      } else if (n.kind === 'call' && (hasComment(n.args.flat()) || (line + inline([n])).length > width) && n.args.length) {
        lines.push(`${line}${n.name}(`);
        n.args.forEach((arg, k) => lines.push(block(arg, indent + 1, width) + (k < n.args.length - 1 ? ',' : '')));
        line = `${pad})`;
      } else {
        const text = inline([n]);
        const op = n.kind === 'tok' && n.tok.type === 'op' && BINARY.has(n.tok.text);
        line += op ? (line.trim() ? ` ${text} ` : `${text} `) : text;
      }
    }
    if (line.trim()) lines.push(line.trimEnd());
  }
  return lines.join('\n');
}

/** Pretty-prints a formula: short calls stay on one line, long ones get one argument per line. */
export function format(src, { width = 72 } = {}) {
  const tokens = tokenize(src).filter((t) => t.type !== 'ws');
  if (!tokens.length) return '';
  return block(parse(tokens), 0, width);
}

/** Token text without whitespace — formatting must never change this. */
export const signature = (src) => tokenize(src).filter((t) => t.type !== 'ws').map((t) => t.text).join('');

// --- Function reference --------------------------------------------------------

export const FUNCTIONS = [
  [tk('Mantık'), 'IF', tk('IF(koşul, doğruysa, yanlışsa)')],
  [tk('Mantık'), 'AND', tk('AND(koşul1, koşul2, …)')],
  [tk('Mantık'), 'OR', tk('OR(koşul1, koşul2, …)')],
  [tk('Mantık'), 'NOT', tk('NOT(koşul)')],
  [tk('Mantık'), 'CASE', tk('CASE(ifade, değer1, sonuç1, …, varsayılan)')],
  [tk('Mantık'), 'ISBLANK', tk('ISBLANK(alan)')],
  [tk('Mantık'), 'ISNULL', tk('ISNULL(alan)')],
  [tk('Mantık'), 'BLANKVALUE', tk('BLANKVALUE(alan, yerine)')],
  [tk('Mantık'), 'NULLVALUE', tk('NULLVALUE(alan, yerine)')],
  [tk('Mantık'), 'ISCHANGED', tk('ISCHANGED(alan)')],
  [tk('Mantık'), 'ISNEW', 'ISNEW()'],
  [tk('Mantık'), 'PRIORVALUE', tk('PRIORVALUE(alan)')],
  [tk('Mantık'), 'ISNUMBER', tk('ISNUMBER(metin)')],
  [tk('Mantık'), 'ISCLONE', 'ISCLONE()'],
  ['Picklist', 'ISPICKVAL', tk('ISPICKVAL(picklist, "değer")')],
  ['Picklist', 'TEXT', tk('TEXT(picklist veya değer)')],
  ['Picklist', 'INCLUDES', tk('INCLUDES(çoklu_picklist, "değer")')],
  ['Picklist', 'PICKLISTCOUNT', tk('PICKLISTCOUNT(çoklu_picklist)')],
  [tk('Metin'), 'LEN', tk('LEN(metin)')],
  [tk('Metin'), 'LEFT', tk('LEFT(metin, adet)')],
  [tk('Metin'), 'RIGHT', tk('RIGHT(metin, adet)')],
  [tk('Metin'), 'MID', tk('MID(metin, başlangıç, adet)')],
  [tk('Metin'), 'FIND', tk('FIND(aranan, metin, [başlangıç])')],
  [tk('Metin'), 'CONTAINS', tk('CONTAINS(metin, aranan)')],
  [tk('Metin'), 'BEGINS', tk('BEGINS(metin, başlangıç)')],
  [tk('Metin'), 'SUBSTITUTE', tk('SUBSTITUTE(metin, eski, yeni)')],
  [tk('Metin'), 'TRIM', tk('TRIM(metin)')],
  [tk('Metin'), 'UPPER', tk('UPPER(metin)')],
  [tk('Metin'), 'LOWER', tk('LOWER(metin)')],
  [tk('Metin'), 'LPAD', tk('LPAD(metin, uzunluk, [dolgu])')],
  [tk('Metin'), 'RPAD', tk('RPAD(metin, uzunluk, [dolgu])')],
  [tk('Metin'), 'REGEX', tk('REGEX(metin, "desen")')],
  [tk('Metin'), 'VALUE', tk('VALUE(metin)')],
  [tk('Metin'), 'HYPERLINK', tk('HYPERLINK(url, etiket, [hedef])')],
  [tk('Metin'), 'IMAGE', tk('IMAGE(url, alternatif, [yükseklik, genişlik])')],
  [tk('Metin'), 'BR', 'BR()'],
  [tk('Tarih'), 'TODAY', 'TODAY()'],
  [tk('Tarih'), 'NOW', 'NOW()'],
  [tk('Tarih'), 'DATE', tk('DATE(yıl, ay, gün)')],
  [tk('Tarih'), 'DATEVALUE', tk('DATEVALUE(tarih_saat veya metin)')],
  [tk('Tarih'), 'DATETIMEVALUE', tk('DATETIMEVALUE(metin)')],
  [tk('Tarih'), 'YEAR', tk('YEAR(tarih)')],
  [tk('Tarih'), 'MONTH', tk('MONTH(tarih)')],
  [tk('Tarih'), 'DAY', tk('DAY(tarih)')],
  [tk('Tarih'), 'WEEKDAY', tk('WEEKDAY(tarih)')],
  [tk('Tarih'), 'ADDMONTHS', tk('ADDMONTHS(tarih, ay)')],
  [tk('Tarih'), 'HOUR', tk('HOUR(saat)')],
  [tk('Tarih'), 'TIMEVALUE', tk('TIMEVALUE(tarih_saat)')],
  [tk('Matematik'), 'ABS', tk('ABS(sayı)')],
  [tk('Matematik'), 'ROUND', tk('ROUND(sayı, basamak)')],
  [tk('Matematik'), 'CEILING', tk('CEILING(sayı)')],
  [tk('Matematik'), 'FLOOR', tk('FLOOR(sayı)')],
  [tk('Matematik'), 'MAX', tk('MAX(sayı1, sayı2, …)')],
  [tk('Matematik'), 'MIN', tk('MIN(sayı1, sayı2, …)')],
  [tk('Matematik'), 'MOD', tk('MOD(sayı, bölen)')],
  [tk('Matematik'), 'SQRT', tk('SQRT(sayı)')],
  [tk('Gelişmiş'), 'VLOOKUP', tk('VLOOKUP(alan, lookup_alanı, anahtar)')],
  [tk('Gelişmiş'), 'REGEX', tk('REGEX(metin, "desen")')],
  [tk('Gelişmiş'), 'GETRECORDIDS', tk('GETRECORDIDS(nesne)')],
  [tk('Gelişmiş'), 'CASESAFEID', tk('CASESAFEID(id)')],
  [tk('Gelişmiş'), 'ISCHANGED', tk('ISCHANGED(alan)')],
].filter(([, name], idx, all) => all.findIndex(([, n]) => n === name) === idx);

export const GLOBALS = ['$User.Id', '$User.Username', '$User.ProfileId', '$Profile.Name', '$UserRole.Name', '$Permission.', '$Setup.', '$CustomMetadata.', '$Label.', '$Organization.Id', '$RecordType.DeveloperName'];
