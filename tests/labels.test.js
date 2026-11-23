import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  snippets, splitName, nameError, normalizeText, placeholders, placeholderMismatch, spacingIssue, searchLabels, locsByLabel,
  orgLanguages, translationMatrix, missingTranslations, toDelimited, packageXml, duplicateGroups, qualityIssues, compareLabels,
  mapColumns, parseBool, resolveLanguage, buildLabelPlan, buildTranslationPlan, planOps, planCounts, buildFinderIndex, findLabels,
  usageQueries, usageMap, chunkList, qualifiedName,
} from '../src/lib/labels.js';
import { runLabelWrites, writeResultsCsv } from '../src/lib/labelWrite.js';
import { createLabelFinder } from '../src/content/labelFinder.js';

const L = (Name, Value, extra = {}) => ({ Id: `101000000000${String(Name.length).padStart(3, '0')}${Name.slice(0, 3)}`, Name, Value, Language: 'en_US', Category: 'Cat', IsProtected: false, ManageableState: 'unmanaged', NamespacePrefix: null, MasterLabel: Name, ...extra });
const A = L('Greeting', 'Hello {0}', { Id: '101A00000000001AAA' });
const B = L('Save_Button', 'Save', { Id: '101A00000000002AAA', Category: '' });
const C = L('Save_Again', ' save ', { Id: '101A00000000003AAA' });
const M = L('Pkg_Label', 'Managed', { Id: '101A00000000004AAA', NamespacePrefix: 'acme', ManageableState: 'installed' });
const LANGS = [{ value: 'en_US', label: 'English' }, { value: 'de', label: 'German' }, { value: 'tr', label: 'Turkish' }, { value: 'pt_BR', label: 'Portuguese (Brazil)' }];
const LOCS = [
  { Id: '01j000000000001', ExternalStringId: '101A00000000001AAA', Language: 'de', Value: 'Hallo {0}' },
  { Id: '01j000000000002', ExternalStringId: '101A00000000002AAA', Language: 'de', Value: 'Save' },
  { Id: '01j000000000003', ExternalStringId: '101A00000000001', Language: 'tr', Value: 'Merhaba {1}' },
];

test('snippets for local and namespaced labels', () => {
  const local = Object.fromEntries(snippets('My_Label').map((s) => [s.id, s.text]));
  assert.equal(local.apex, 'System.Label.My_Label');
  assert.equal(local.apexShort, 'Label.My_Label');
  assert.equal(local.vf, '{!$Label.My_Label}');
  assert.equal(local.lwc, "import My_Label from '@salesforce/label/c.My_Label';");
  assert.equal(local.aura, '$A.get("$Label.c.My_Label")');
  const ns = Object.fromEntries(snippets('acme__My_Label').map((s) => [s.id, s.text]));
  assert.equal(ns.apex, 'System.Label.acme.My_Label');
  assert.equal(ns.vf, '{!$Label.acme__My_Label}');
  assert.equal(ns.lwc, "import My_Label from '@salesforce/label/acme.My_Label';");
  assert.equal(ns.aura, '$A.get("$Label.acme.My_Label")');
  assert.deepEqual(splitName('X', 'ns'), { ns: 'ns', name: 'X' });
  assert.equal(qualifiedName(M), 'acme__Pkg_Label');
});

test('API name validation follows the Tooling API rules', () => {
  assert.equal(nameError('Good_Name1'), '');
  assert.match(nameError('1bad'), /harfle/);
  assert.match(nameError('has space'), /yalnızca/);
  assert.match(nameError('a__b'), /iki alt/);
  assert.match(nameError('trail_'), /bitemez/);
  assert.match(nameError('x'.repeat(81)), /80/);
});

test('text helpers: normalise, placeholders, spacing', () => {
  assert.equal(normalizeText('  KAYIT   Işık '), 'kayit işik'.replace('ş', 'ş'));
  assert.deepEqual(placeholders('a {1} b {0} {1}'), ['{0}', '{1}', '{1}']);
  assert.equal(placeholderMismatch('Hi {0}', 'Selam {0}'), null);
  assert.deepEqual(placeholderMismatch('Hi {0} {1}', 'Selam {0} {2}'), { missing: ['{1}'], extra: ['{2}'] });
  assert.deepEqual(spacingIssue(' a  b '), ['başta boşluk', 'sonda boşluk', 'çift boşluk']);
  assert.deepEqual(spacingIssue('ok'), []);
});

test('search covers name, value, category and translations (Turkish-safe)', () => {
  const by = locsByLabel(LOCS);
  assert.deepEqual(searchLabels([A, B, C], 'hallo', by).map((l) => l.Name), ['Greeting']);
  assert.deepEqual(searchLabels([A, B, C], 'SAVE', by).map((l) => l.Name), ['Save_Button', 'Save_Again']);
  assert.deepEqual(searchLabels([A, B, C], 'merhaba greet', by).map((l) => l.Name), ['Greeting']);
  assert.equal(searchLabels([A, B], '').length, 2);
});

test('languages and translation matrix', () => {
  const langs = orgLanguages({ translations: [{ Language: 'fr', IsActive: true }, { Language: 'es', IsActive: false }], locs: LOCS, extra: ['en_US'], defaultLanguage: 'en_US' });
  assert.deepEqual(langs, ['de', 'fr', 'tr']);
  const m = translationMatrix([A, B, C], LOCS, langs);
  assert.equal(m.rows[0].cells.de.status, 'filled');
  assert.equal(m.rows[0].cells.tr.status, 'filled');
  assert.equal(m.rows[1].cells.de.status, 'same');
  assert.equal(m.rows[2].cells.de.status, 'missing');
  assert.deepEqual(m.stats.de, { filled: 1, same: 1, missing: 1, total: 3, pct: 1 / 3 });
  const miss = missingTranslations(m, ['de'], { includeSame: true });
  assert.deepEqual(miss.map((r) => r.Name), ['Save_Button', 'Save_Again']);
  assert.deepEqual(Object.keys(miss[0]), ['Name', 'Master Value', 'Category', 'Language', 'Translation']);
  assert.equal(missingTranslations(m, ['de'], { includeSame: false }).length, 1);
});

test('CSV quoting and package.xml', () => {
  assert.equal(toDelimited([{ a: 'x,y', b: 'q"', c: ' s' }]), 'a,b,c\r\n"x,y","q""", s"'.replace(', s"', ',\" s\"'));
  assert.equal(toDelimited([{ a: 'x,y' }], { sep: '\t' }), 'a\r\nx,y');
  const xml = packageXml(['B', 'A&B', 'B'], { languages: ['de'], version: '62.0' });
  assert.match(xml, /<members>A&amp;B<\/members>\n {8}<members>B<\/members>\n {8}<name>CustomLabel<\/name>/);
  assert.match(xml, /<members>de<\/members>\n {8}<name>Translations<\/name>/);
  assert.match(xml, /<version>62.0<\/version>/);
  assert.doesNotMatch(packageXml(['A']), /Translations/);
});

test('quality checks', () => {
  assert.deepEqual(duplicateGroups([A, B, C]).map((g) => g.map((l) => l.Name)), [['Save_Button', 'Save_Again']]);
  const long = L('Long_One', 'x'.repeat(950), { Id: '101A00000000005AAA' });
  const prot = L('Prot', 'p', { Id: '101A00000000006AAA', IsProtected: true });
  const issues = qualityIssues([A, B, C, long, prot, M], LOCS, { namingPattern: '^[A-Z][a-z]+(_[A-Z][a-z]+)*$' });
  const kinds = (name) => issues.filter((i) => i.name === name).map((i) => i.kind).sort();
  assert.deepEqual(kinds('Save_Button'), ['category', 'duplicate']);
  assert.deepEqual(kinds('Save_Again'), ['duplicate', 'spaces']);
  assert.deepEqual(kinds('Long_One'), ['length']);
  assert.deepEqual(kinds('Prot'), ['protected']);
  assert.deepEqual(kinds('acme__Pkg_Label'), []);
  assert.deepEqual(qualityIssues([L('bad_name', 'v')], [], { namingPattern: /^[A-Z]/ }).map((i) => i.kind), ['naming']);
  const ph = issues.find((i) => i.kind === 'placeholder');
  assert.equal(ph.lang, 'tr');
  assert.match(ph.message, /eksik \{0\}, fazla \{1\}/);
  assert.doesNotThrow(() => qualityIssues([A], [], { namingPattern: '(' }));
});

test('compare two orgs', () => {
  const a2 = { ...A, Id: '101B00000000001AAA', Value: 'Hello there {0}' };
  const b2 = { ...B, Id: '101B00000000002AAA' };
  const d = L('Only_B', 'b', { Id: '101B00000000009AAA' });
  const rows = compareLabels([A, B, C], [a2, b2, d], LOCS, [{ ExternalStringId: '101B00000000002AAA', Language: 'de', Value: 'Speichern' }]);
  const st = Object.fromEntries(rows.map((r) => [r.name, r.status]));
  assert.deepEqual(st, { Greeting: 'value', Only_B: 'onlyB', Save_Again: 'onlyA', Save_Button: 'translation' });
  const g = rows.find((r) => r.name === 'Greeting');
  assert.deepEqual(g.diffs.map((x) => x.field), ['Value', 'Çeviri (de)', 'Çeviri (tr)']);
  assert.deepEqual(rows.find((r) => r.name === 'Save_Button').langs, ['de']);
});

test('column mapping, bools, languages', () => {
  assert.deepEqual(mapColumns(['Full Name', 'Değer', 'Short Description', 'Kategori', 'Dil', 'Protected', 'Çeviri']),
    { name: 0, value: 1, masterLabel: 2, category: 3, language: 4, isProtected: 5, translation: 6 });
  assert.equal(parseBool('Evet'), true);
  assert.equal(parseBool('FALSE'), false);
  assert.equal(parseBool(''), null);
  assert.equal(parseBool('maybe'), undefined);
  assert.equal(resolveLanguage('pt-BR', LANGS), 'pt_BR');
  assert.equal(resolveLanguage('german', LANGS), 'de');
  assert.equal(resolveLanguage('xx', LANGS), undefined);
  assert.equal(resolveLanguage('', LANGS), null);
});

test('label import plan: create / update with diff / unchanged / errors', () => {
  const parsed = {
    columns: ['Name', 'Value', 'ShortDescription', 'Category', 'Language', 'IsProtected'],
    rows: [
      ['New_One', 'Yeni {0}', 'Yeni', 'Cat', '', 'false'],
      ['Greeting', 'Hello {0}!', '', '', '', ''],
      ['Save_Button', 'Save', 'Save_Button', '', '', ''],
      ['bad name', 'x', '', '', '', ''],
      ['acme__Pkg_Label', 'x', '', '', '', ''],
      ['Long', 'x'.repeat(1001), '', '', '', ''],
      ['New_One', 'dup', '', '', '', ''],
      ['No_Value', '', '', '', '', ''],
      ['Bad_Lang', 'v', '', '', 'Klingon', ''],
      ['Bad_Bool', 'v', '', '', '', 'maybe'],
      ['Greeting2', 'v', '', '', 'German', 'yes'],
      ['Save_Again', '', '', '', 'de', ''],
    ],
  };
  const plan = buildLabelPlan(parsed, [A, B, C, M], { languageOptions: LANGS });
  const act = plan.rows.map((r) => r.action);
  assert.deepEqual(act, ['create', 'update', 'same', 'error', 'error', 'error', 'error', 'error', 'error', 'error', 'create', 'same']);
  assert.deepEqual(plan.rows[0].body, { Name: 'New_One', Value: 'Yeni {0}', MasterLabel: 'Yeni', Language: 'en_US', Category: 'Cat', IsProtected: false });
  assert.deepEqual(plan.rows[1].body, { Value: 'Hello {0}!' });
  assert.deepEqual(plan.rows[1].changes, [{ field: 'Value', old: 'Hello {0}', new: 'Hello {0}!' }]);
  assert.match(plan.rows[4].message, /Yönetilen/);
  assert.match(plan.rows[6].message, /birden fazla/);
  assert.deepEqual(plan.rows[10].body, { Name: 'Greeting2', Value: 'v', MasterLabel: 'Greeting2', Language: 'de', IsProtected: true });
  assert.match(plan.rows[11].message, /Dil değiştirilemez/);
  assert.deepEqual(planCounts(plan.rows), { create: 2, update: 1, same: 2, skip: 0, error: 7 });
  const ops = planOps(plan.rows, 'ExternalString');
  assert.deepEqual(ops.map((o) => [o.row, o.method, o.id]), [[0, 'POST', null], [1, 'PATCH', A.Id], [10, 'POST', null]]);
  assert.deepEqual(buildLabelPlan({ columns: ['Foo'], rows: [] }, []).errors.length, 2);
});

test('translation import plan', () => {
  const parsed = {
    columns: ['Name', 'Master Value', 'Category', 'Language', 'Translation'],
    rows: [
      ['Greeting', 'Hello {0}', '', 'de', 'Hallo {0}'],
      ['Greeting', 'Hello {0}', '', 'tr', 'Merhaba {0}'],
      ['Save_Again', '', '', 'German', 'Speichern'],
      ['Save_Button', '', '', 'pt_BR', ''],
      ['Nope', '', '', 'de', 'x'],
      ['Save_Button', '', '', 'xx', 'x'],
      ['Save_Button', '', '', 'en_US', 'x'],
      ['Save_Again', '', '', 'de', 'again'],
      ['Save_Button', '', '', 'tr', 'Kaydet {0}'],
    ],
  };
  const plan = buildTranslationPlan(parsed, [A, B, C], LOCS, { languageOptions: LANGS });
  assert.deepEqual(plan.rows.map((r) => r.action), ['same', 'update', 'create', 'skip', 'error', 'error', 'error', 'error', 'create']);
  assert.deepEqual(plan.rows[1].body, { Value: 'Merhaba {0}' });
  assert.equal(plan.rows[1].old, 'Merhaba {1}');
  assert.deepEqual(plan.rows[2].body, { ExternalStringId: C.Id, Language: 'de', Value: 'Speichern' });
  assert.match(plan.rows[8].warning, /fazla \{0\}/);
  assert.deepEqual(planOps(plan.rows, 'ExternalStringLocalization').map((o) => [o.method, o.id]),
    [['PATCH', '01j000000000003'], ['POST', null], ['POST', null]]);
  assert.equal(buildTranslationPlan({ columns: ['Name'], rows: [] }, [], []).errors.length, 2);
});

test('usage queries are chunked and grouped by label', () => {
  const ids = Array.from({ length: 320 }, (_, i) => `101A0000000${String(i).padStart(4, '0')}AAA`);
  const qs = usageQueries(ids);
  assert.equal(qs.length, 3);
  assert.match(qs[0], /RefMetadataComponentType = 'CustomLabel' AND RefMetadataComponentId IN \('101A00000000000AAA'/);
  assert.equal(chunkList(['a', 'a', 'b']).length, 1);
  const map = usageMap([
    { RefMetadataComponentId: '101A00000000001AAA', MetadataComponentId: '01p1', MetadataComponentName: 'Ctrl', MetadataComponentType: 'ApexClass' },
    { RefMetadataComponentId: '101A00000000001', MetadataComponentId: '01p1', MetadataComponentName: 'Ctrl', MetadataComponentType: 'ApexClass' },
    { RefMetadataComponentId: '101A00000000001AAA', MetadataComponentId: '0Rb1', MetadataComponentName: 'cmp', MetadataComponentType: 'LightningComponentBundle' },
  ]);
  assert.equal(map.get('101A00000000001').length, 2);
});

test('finder: exact, normalised and placeholder matches incl. translations', () => {
  const idx = buildFinderIndex([A, B, C], LOCS);
  const names = (t) => findLabels(idx, t).map((m) => `${m.name}/${m.language}/${m.match}`);
  assert.deepEqual(names('Save'), ['Save_Button/en_US/exact', 'Save_Button/de/exact', 'Save_Again/en_US/normalized']);
  assert.deepEqual(names('SAVE:'), ['Save_Button/en_US/normalized', 'Save_Again/en_US/normalized', 'Save_Button/de/normalized']);
  assert.deepEqual(names('Hello Ayşe'), ['Greeting/en_US/placeholder']);
  assert.deepEqual(names('Merhaba Dünya'), ['Greeting/tr/placeholder']);
  assert.deepEqual(names(''), []);
  assert.equal(findLabels(idx, 'Save')[0].snippets[0].text, 'System.Label.Save_Button');
});

test('label finder caches per org and uses the api bridge', async () => {
  const calls = [];
  const api = async (method, soql) => {
    calls.push([method, soql.slice(0, 40)]);
    return /Localization/.test(soql) ? LOCS : [A, B];
  };
  globalThis.location ??= { host: 'x.my.salesforce.com' };
  const f = createLabelFinder(api);
  assert.equal((await f.find('Hallo Welt', 'org1'))[0].name, 'Greeting');
  await f.find('Save', 'org1');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([m]) => m === 'toolingQuery'));
  f.clear('org1');
  await f.find('Save', 'org1');
  assert.equal(calls.length, 4);
});

test('write runner goes through toolingWrite, keeps going past failures', async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push([init.method, url.replace(/^.*tooling\/sobjects\//, ''), init.body]);
    if (/Bad/.test(init.body ?? '')) return new Response(JSON.stringify([{ message: 'Name: invalid', errorCode: 'FIELD_INTEGRITY_EXCEPTION' }]), { status: 400 });
    if (init.method === 'PATCH') return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ id: '101NEW', success: true }), { status: 201 });
  };
  try {
    const client = { base: 'https://x', sid: 's', cache: new Map() };
    const ops = [
      { row: 0, method: 'POST', sobject: 'ExternalString', id: null, body: { Name: 'Bad' } },
      { row: 1, method: 'POST', sobject: 'ExternalString', id: null, body: { Name: 'Ok' } },
      { row: 2, method: 'PATCH', sobject: 'ExternalStringLocalization', id: '01jX', body: { Value: 'v' } },
    ];
    const progress = [];
    const res = await runLabelWrites(client, ops, { concurrency: 2, onProgress: (d) => progress.push(d) });
    assert.deepEqual(res[0], { status: 'error', message: 'Name: invalid' });
    assert.deepEqual(res[1], { status: 'ok', id: '101NEW' });
    assert.deepEqual(res[2], { status: 'ok', id: '01jX' });
    assert.deepEqual(progress, [1, 2, 3]);
    assert.deepEqual(seen.map((s) => s.slice(0, 2)).sort(), [['PATCH', 'ExternalStringLocalization/01jX'], ['POST', 'ExternalString/'], ['POST', 'ExternalString/']]);
    await assert.rejects(runLabelWrites(client, [{ row: 0, method: 'DELETE', sobject: 'ExternalString', id: 'x' }]).then((r) => { throw new Error(r[0].message); }), /izinli değil/);
    const stopped = await runLabelWrites(client, ops, { signal: { stopped: true } });
    assert.deepEqual(stopped, {});
    const csv = writeResultsCsv([{ row: 0, name: 'Bad', action: 'create' }, { row: 1, name: 'Ok', action: 'create' }, { row: 3, name: 'Same', action: 'same', id: '101S' }], res);
    assert.equal(csv.split('\r\n')[0], 'Satır,Name,İşlem,Sonuç,Id,Mesaj');
    assert.match(csv, /1,Bad,Yeni,Hata,,Name: invalid/);
    assert.match(csv, /4,Same,Değişiklik yok,Değişiklik yok,101S,/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
