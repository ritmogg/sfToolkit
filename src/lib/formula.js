// Salesforce formula language helpers: tokenizer (for highlighting), lint and formatter.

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
  for (const t of tokenize(s)) {
    if (t.type === 'string' && (t.text.length < 2 || t.text.at(-1) !== t.text[0])) errors.push({ index: t.start, message: 'Kapanmamış metin (tırnak)' });
    if (t.type === 'comment' && !t.text.endsWith('*/')) errors.push({ index: t.start, message: 'Kapanmamış yorum (/* … */)' });
    if (t.text === '(') stack.push(t.start);
    if (t.text === ')') {
      if (stack.length) stack.pop();
      else errors.push({ index: t.start, message: 'Fazladan kapanan parantez' });
    }
    if (t.type === 'other') errors.push({ index: t.start, message: `Beklenmeyen karakter: ${t.text}` });
  }
  for (const idx of stack) errors.push({ index: idx, message: 'Kapanmamış parantez' });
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
  ['Mantık', 'IF', 'IF(koşul, doğruysa, yanlışsa)'],
  ['Mantık', 'AND', 'AND(koşul1, koşul2, …)'],
  ['Mantık', 'OR', 'OR(koşul1, koşul2, …)'],
  ['Mantık', 'NOT', 'NOT(koşul)'],
  ['Mantık', 'CASE', 'CASE(ifade, değer1, sonuç1, …, varsayılan)'],
  ['Mantık', 'ISBLANK', 'ISBLANK(alan)'],
  ['Mantık', 'ISNULL', 'ISNULL(alan)'],
  ['Mantık', 'BLANKVALUE', 'BLANKVALUE(alan, yerine)'],
  ['Mantık', 'NULLVALUE', 'NULLVALUE(alan, yerine)'],
  ['Mantık', 'ISCHANGED', 'ISCHANGED(alan)'],
  ['Mantık', 'ISNEW', 'ISNEW()'],
  ['Mantık', 'PRIORVALUE', 'PRIORVALUE(alan)'],
  ['Mantık', 'ISNUMBER', 'ISNUMBER(metin)'],
  ['Mantık', 'ISCLONE', 'ISCLONE()'],
  ['Picklist', 'ISPICKVAL', 'ISPICKVAL(picklist, "değer")'],
  ['Picklist', 'TEXT', 'TEXT(picklist veya değer)'],
  ['Picklist', 'INCLUDES', 'INCLUDES(çoklu_picklist, "değer")'],
  ['Picklist', 'PICKLISTCOUNT', 'PICKLISTCOUNT(çoklu_picklist)'],
  ['Metin', 'LEN', 'LEN(metin)'],
  ['Metin', 'LEFT', 'LEFT(metin, adet)'],
  ['Metin', 'RIGHT', 'RIGHT(metin, adet)'],
  ['Metin', 'MID', 'MID(metin, başlangıç, adet)'],
  ['Metin', 'FIND', 'FIND(aranan, metin, [başlangıç])'],
  ['Metin', 'CONTAINS', 'CONTAINS(metin, aranan)'],
  ['Metin', 'BEGINS', 'BEGINS(metin, başlangıç)'],
  ['Metin', 'SUBSTITUTE', 'SUBSTITUTE(metin, eski, yeni)'],
  ['Metin', 'TRIM', 'TRIM(metin)'],
  ['Metin', 'UPPER', 'UPPER(metin)'],
  ['Metin', 'LOWER', 'LOWER(metin)'],
  ['Metin', 'LPAD', 'LPAD(metin, uzunluk, [dolgu])'],
  ['Metin', 'RPAD', 'RPAD(metin, uzunluk, [dolgu])'],
  ['Metin', 'REGEX', 'REGEX(metin, "desen")'],
  ['Metin', 'VALUE', 'VALUE(metin)'],
  ['Metin', 'HYPERLINK', 'HYPERLINK(url, etiket, [hedef])'],
  ['Metin', 'IMAGE', 'IMAGE(url, alternatif, [yükseklik, genişlik])'],
  ['Metin', 'BR', 'BR()'],
  ['Tarih', 'TODAY', 'TODAY()'],
  ['Tarih', 'NOW', 'NOW()'],
  ['Tarih', 'DATE', 'DATE(yıl, ay, gün)'],
  ['Tarih', 'DATEVALUE', 'DATEVALUE(tarih_saat veya metin)'],
  ['Tarih', 'DATETIMEVALUE', 'DATETIMEVALUE(metin)'],
  ['Tarih', 'YEAR', 'YEAR(tarih)'],
  ['Tarih', 'MONTH', 'MONTH(tarih)'],
  ['Tarih', 'DAY', 'DAY(tarih)'],
  ['Tarih', 'WEEKDAY', 'WEEKDAY(tarih)'],
  ['Tarih', 'ADDMONTHS', 'ADDMONTHS(tarih, ay)'],
  ['Tarih', 'HOUR', 'HOUR(saat)'],
  ['Tarih', 'TIMEVALUE', 'TIMEVALUE(tarih_saat)'],
  ['Matematik', 'ABS', 'ABS(sayı)'],
  ['Matematik', 'ROUND', 'ROUND(sayı, basamak)'],
  ['Matematik', 'CEILING', 'CEILING(sayı)'],
  ['Matematik', 'FLOOR', 'FLOOR(sayı)'],
  ['Matematik', 'MAX', 'MAX(sayı1, sayı2, …)'],
  ['Matematik', 'MIN', 'MIN(sayı1, sayı2, …)'],
  ['Matematik', 'MOD', 'MOD(sayı, bölen)'],
  ['Matematik', 'SQRT', 'SQRT(sayı)'],
  ['Gelişmiş', 'VLOOKUP', 'VLOOKUP(alan, lookup_alanı, anahtar)'],
  ['Gelişmiş', 'REGEX', 'REGEX(metin, "desen")'],
  ['Gelişmiş', 'GETRECORDIDS', 'GETRECORDIDS(nesne)'],
  ['Gelişmiş', 'CASESAFEID', 'CASESAFEID(id)'],
  ['Gelişmiş', 'ISCHANGED', 'ISCHANGED(alan)'],
].filter(([, name], idx, all) => all.findIndex(([, n]) => n === name) === idx);

export const GLOBALS = ['$User.Id', '$User.Username', '$User.ProfileId', '$Profile.Name', '$UserRole.Name', '$Permission.', '$Setup.', '$CustomMetadata.', '$Label.', '$Organization.Id', '$RecordType.DeveloperName'];
