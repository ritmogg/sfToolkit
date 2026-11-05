// Word-level text diff (LCS) for long string values such as formulas and templates.

const MAX_CELLS = 4_000_000;

export function tokenize(s) {
  return String(s).match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
}

function push(out, op, text) {
  const last = out[out.length - 1];
  if (last && last.op === op) last.text += text;
  else out.push({ op, text });
}

/**
 * Line diff for source code.
 * @returns {{op: 'eq'|'add'|'del', text: string, a?: number, b?: number}[]} 1-based line numbers
 */
export function diffLines(a, b) {
  const la = String(a ?? '').replace(/\r\n?/g, '\n').split('\n');
  const lb = String(b ?? '').replace(/\r\n?/g, '\n').split('\n');
  let start = 0;
  while (start < la.length && start < lb.length && la[start] === lb[start]) start++;
  let endA = la.length;
  let endB = lb.length;
  while (endA > start && endB > start && la[endA - 1] === lb[endB - 1]) endA--, endB--;

  const out = [];
  for (let i = 0; i < start; i++) out.push({ op: 'eq', text: la[i], a: i + 1, b: i + 1 });
  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_CELLS) {
    for (let i = start; i < endA; i++) out.push({ op: 'del', text: la[i], a: i + 1 });
    for (let j = start; j < endB; j++) out.push({ op: 'add', text: lb[j], b: j + 1 });
  } else {
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = la[start + i] === lb[start + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && la[start + i] === lb[start + j]) {
        out.push({ op: 'eq', text: la[start + i], a: start + i + 1, b: start + j + 1 }), i++, j++;
      } else if (j >= m || (i < n && lcs[i + 1][j] >= lcs[i][j + 1])) {
        out.push({ op: 'del', text: la[start + i], a: start + i + 1 }), i++;
      } else {
        out.push({ op: 'add', text: lb[start + j], b: start + j + 1 }), j++;
      }
    }
  }
  for (let k = 0; k < la.length - endA; k++) out.push({ op: 'eq', text: la[endA + k], a: endA + k + 1, b: endB + k + 1 });
  return out;
}

/** Collapses long unchanged runs, keeping `context` lines around each change. */
export function withContext(lines, context = 3) {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op === 'eq') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) out.push({ op: 'skip', count: skipped }), (skipped = 0);
      out.push(l);
    } else skipped++;
  });
  if (skipped) out.push({ op: 'skip', count: skipped });
  return out;
}

/** @returns {{op: 'eq'|'add'|'del', text: string}[]} */
export function diffWords(a, b) {
  const ta = tokenize(a);
  const tb = tokenize(b);
  let start = 0;
  while (start < ta.length && start < tb.length && ta[start] === tb[start]) start++;
  let endA = ta.length;
  let endB = tb.length;
  while (endA > start && endB > start && ta[endA - 1] === tb[endB - 1]) endA--, endB--;

  const out = [];
  if (start) push(out, 'eq', ta.slice(0, start).join(''));
  const ma = ta.slice(start, endA);
  const mb = tb.slice(start, endB);

  if (ma.length * mb.length > MAX_CELLS) {
    if (ma.length) push(out, 'del', ma.join(''));
    if (mb.length) push(out, 'add', mb.join(''));
  } else {
    const n = ma.length;
    const m = mb.length;
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = ma[i] === mb[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (ma[i] === mb[j]) push(out, 'eq', ma[i++]), j++;
      else if (lcs[i + 1][j] >= lcs[i][j + 1]) push(out, 'del', ma[i++]);
      else push(out, 'add', mb[j++]);
    }
    while (i < n) push(out, 'del', ma[i++]);
    while (j < m) push(out, 'add', mb[j++]);
  }

  if (endA < ta.length) push(out, 'eq', ta.slice(endA).join(''));
  return out;
}
