#!/usr/bin/env node
// Lists lines that still look like untranslated Turkish UI text (Turkish letters in a string,
// outside comments, on a line without t()/tk()) and t() keys missing from the English
// dictionary. Usage: node scripts/i18n-check.mjs [file-or-dir-prefix …]
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { ROOT, sourceFiles, scanKeys } from './i18n-keys.mjs';
import { dictionary } from '../src/i18n/index.js';

const filters = process.argv.slice(2);
const files = sourceFiles().filter((f) => !filters.length || filters.some((p) => relative(ROOT, f).startsWith(p)));
const TR = /[çğışöüÇĞİŞÖÜ]/;
let suspects = 0;
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split('\n');
  let inBlock = false;
  lines.forEach((raw, i) => {
    let line = raw;
    if (inBlock) { const end = line.indexOf('*/'); if (end < 0) return; line = line.slice(end + 2); inBlock = false; }
    line = line.replace(/\/\*.*?\*\//g, '');
    const open = line.indexOf('/*');
    if (open >= 0) { inBlock = true; line = line.slice(0, open); }
    line = line.replace(/(^|[^:'"`\\])\/\/.*$/, '$1');
    if (!TR.test(line) || /(?<![\w.$])tk?\(/.test(line) || /i18n-ignore/.test(raw)) return;
    if (!/['"`]/.test(line)) return;
    suspects++;
    console.log(`${relative(ROOT, file)}:${i + 1}: ${raw.trim().slice(0, 140)}`);
  });
}
const en = dictionary('en');
const missing = scanKeys(files).keys.filter((k) => en[k.key] === undefined);
for (const k of missing) console.log(`MISSING en: ${k.file}:${k.line}: ${JSON.stringify(k.key)}`);
console.log(`\n${suspects} untranslated-looking line(s), ${missing.length} missing English key(s).`);
