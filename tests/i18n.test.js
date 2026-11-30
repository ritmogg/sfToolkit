import test from 'node:test';
import assert from 'node:assert/strict';
import { t, tk, setLang, getLang, locale, onLangChange, dictionary, LANGUAGES } from '../src/i18n/index.js';
import { AREAS } from '../src/i18n/en/index.js';
import { scanKeys, placeholders } from '../scripts/i18n-keys.mjs';

test('t: Türkçe kaynak metin, parametreler ve İngilizce sözlük', () => {
  setLang('tr');
  assert.equal(t('Merhaba {ad}', { ad: 'Ali' }), 'Merhaba Ali');
  assert.equal(t('{n} adet', { n: 0 }), '0 adet');
  assert.equal(t('Eksik {x}'), 'Eksik {x}');
  assert.equal(tk('Kayıt'), 'Kayıt');
  assert.equal(t('@row:Satır {n}', { n: 2 }), 'Satır 2');
  setLang('en');
  assert.equal(t('Sözlükte olmayan metin'), 'Sözlükte olmayan metin');
  assert.equal(locale(), 'en-US');
  setLang('tr');
  assert.equal(locale(), 'tr-TR');
});

test('setLang: bilinmeyen dil varsayılana döner, dinleyiciler çağrılır', () => {
  const seen = [];
  const off = onLangChange((l) => seen.push(l));
  setLang('en');
  setLang('en');
  setLang('xx');
  off();
  setLang('en');
  setLang('tr');
  assert.deepEqual(seen, ['en', 'tr']);
  assert.equal(getLang(), 'tr');
  assert.ok(LANGUAGES.every((l) => l.code && l.label && l.locale));
});

test('kod içindeki her t()/tk() anahtarının İngilizce karşılığı var', () => {
  const en = dictionary('en');
  const { keys, templates } = scanKeys();
  assert.deepEqual(templates.map((x) => `${x.file}:${x.line}`), [], 't() şablon metniyle çağrılmamalı, {param} kullanın');
  const missing = [...new Set(keys.filter((k) => en[k.key] === undefined).map((k) => `${k.file}:${k.line} ${JSON.stringify(k.key)}`))];
  assert.deepEqual(missing, [], 'node scripts/i18n-check.mjs eksikleri listeler');
});

test('İngilizce çevirilerde parametreler kaynaktakilerle aynı', () => {
  const bad = [];
  for (const [area, dict] of Object.entries(AREAS)) {
    for (const [key, value] of Object.entries(dict)) {
      if (typeof value === 'function') continue;
      if (typeof value !== 'string' || !value.trim()) bad.push(`${area}: ${key} → boş`);
      else if (placeholders(key).join() !== placeholders(value).join()) bad.push(`${area}: ${key} → ${value}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('aynı anahtar farklı alanlarda farklı çevrilmemiş', () => {
  const seen = new Map();
  const conflicts = [];
  for (const [area, dict] of Object.entries(AREAS)) {
    for (const [key, value] of Object.entries(dict)) {
      if (typeof value !== 'string') continue;
      const prev = seen.get(key);
      if (prev && prev.value !== value) conflicts.push(`${JSON.stringify(key)}: ${prev.area}=${JSON.stringify(prev.value)} ${area}=${JSON.stringify(value)}`);
      else seen.set(key, { area, value });
    }
  }
  assert.deepEqual(conflicts, []);
});
