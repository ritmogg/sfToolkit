// Shared by tests/i18n.test.js and scripts/i18n-check.mjs: finds t('…') / tk('…') keys in src.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { fileURLToPath } from 'node:url';
export const ROOT = fileURLToPath(new URL('..', import.meta.url));

export function sourceFiles(dir = join(ROOT, 'src')) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'i18n' && name !== 'demo') out.push(...sourceFiles(p));
    } else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

const CALL = /(?<![\w.$])tk?\(\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")/g;
const TEMPLATE_CALL = /(?<![\w.$])tk?\(\s*`/g;

/** [{ file, line, key }] for every literal key, plus template-literal misuse. */
export function scanKeys(files = sourceFiles()) {
  const keys = [];
  const templates = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const rel = relative(ROOT, file);
    const lineOf = (i) => text.slice(0, i).split('\n').length;
    for (const m of text.matchAll(CALL)) {
      // eslint-disable-next-line no-new-func
      keys.push({ file: rel, line: lineOf(m.index), key: new Function(`return ${m[1]}`)() });
    }
    for (const m of text.matchAll(TEMPLATE_CALL)) templates.push({ file: rel, line: lineOf(m.index) });
  }
  return { keys, templates };
}

export const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
