import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as qs from '../src/lib/quickSearch.js';
import { detectPlatform, matches, keyOf, comboLabel, comboParts, chromeShortcutLabel, shortcutFor, isTypingTarget, SHORTCUTS } from '../src/lib/shortcuts.js';

const SOBJECTS = [
  { name: 'Account', label: 'Account', keyPrefix: '001', queryable: true, layoutable: true },
  { name: 'AccountHistory', label: 'Account History', keyPrefix: null, queryable: true, layoutable: false },
  { name: 'Invoice__c', label: 'Invoice', keyPrefix: 'a01', queryable: true, layoutable: true, custom: true },
  { name: 'Contact', label: 'Contact', keyPrefix: '003', queryable: true, layoutable: true },
  { name: 'Setting__mdt', label: 'Setting', keyPrefix: 'm00', queryable: true, layoutable: false, custom: true },
];
const objects = qs.normalizeObjects(SOBJECTS);
const ids = (items) => items.map((i) => i.id);

test('setup catalogue: 80+ unique Lightning Setup pages with Turkish aliases', () => {
  assert.ok(qs.SETUP_PAGES.length >= 80, `only ${qs.SETUP_PAGES.length}`);
  const nodes = qs.SETUP_PAGES.map(([n]) => n);
  assert.equal(new Set(nodes).size, nodes.length);
  for (const [node, title, tr] of qs.SETUP_PAGES) {
    assert.match(node, /^\w+$/);
    assert.ok(title && tr, node);
  }
  assert.equal(qs.setupItems().find((i) => i.id === 'setup:ManageUsers').url, '/lightning/setup/ManageUsers/home');
});

test('norm folds Turkish case and letters', () => {
  assert.equal(qs.norm('KULLANICILAR'), 'kullanicilar');
  assert.equal(qs.norm('İzin Kümeleri'), 'izin kumeleri');
  assert.equal(qs.norm('INVOICE'), 'invoice');
  assert.equal(qs.norm('Şirket Çeviri Ağ Öz'), 'sirket ceviri ag oz');
});

test('fold matching: "INVOICE" finds Invoice, "kullanici" finds Kullanıcılar, "izin kumesi" finds Permission Sets', () => {
  const items = [...qs.setupItems(), ...qs.objectItems(objects)];
  assert.equal(qs.rank(items, 'INVOICE')[0].id, 'object:Invoice__c');
  assert.equal(qs.rank(items, 'kullanici')[0].id, 'setup:ManageUsers');
  assert.equal(qs.rank(items, 'kullanıcılar')[0].id, 'setup:ManageUsers');
  assert.equal(qs.rank(items, 'profiller')[0].id, 'setup:EnhancedProfiles');
  assert.equal(qs.rank(items, 'izin kümeleri')[0].id, 'setup:PermSets');
  assert.equal(qs.rank(items, 'paused flows')[0].id, 'setup:Pausedflows');
  assert.equal(qs.rank(items, 'remote site')[0].id, 'setup:SecurityRemoteProxy');
  assert.equal(qs.rank(items, 'giden change')[0].id, 'setup:OutboundChangeSet');
});

test('ranking: exact > prefix > word start > substring; recent boost', () => {
  const mk = (id, title) => ({ id, source: 'setup', filter: 'setup', title, keys: [title] });
  const items = [mk('sub', 'Custom Flowchart'), mk('word', 'Paused Flows'), mk('prefix', 'Flows Settings'), mk('exact', 'Flows')];
  assert.deepEqual(ids(qs.rank(items, 'flows')), ['exact', 'prefix', 'word']);
  assert.deepEqual(ids(qs.rank(items, 'flow')).slice(0, 3), ['exact', 'prefix', 'word']);
  assert.ok(qs.tokenScore('Custom Flowchart', 'owch') > 0);
  assert.equal(qs.rank(items, 'flows', { recent: ['word'] })[0].id, 'word');
  // camelCase word starts and acronyms
  assert.equal(qs.tokenScore('OutboundChangeSet', 'change'), 60);
  assert.equal(qs.tokenScore('Permission Set Groups', 'psg'), 45);
});

test('rank with empty query returns recents in order; filters restrict sources', () => {
  const items = [...qs.setupItems(), ...qs.moduleItems()];
  assert.deepEqual(ids(qs.rank(items, '', { recent: ['setup:Flows', 'toolkit:query'] })), ['setup:Flows', 'toolkit:query']);
  const onlyToolkit = qs.rank(items, 'veri', { filter: 'toolkit' });
  assert.ok(onlyToolkit.length && onlyToolkit.every((i) => i.source === 'toolkit'));
  assert.equal(qs.rank(items, 'veri yükle')[0].id, 'toolkit:dataImport');
  assert.deepEqual(ids(qs.rank(items, 'audit trail')).slice(0, 2).sort(), ['setup:SecurityEvents', 'toolkit:auditTrail']);
});

test('objects: describeGlobal normalised, sub-pages found by "object page" queries', () => {
  assert.deepEqual(objects.map((o) => o.name), ['Account', 'Invoice__c', 'Contact']);
  const acc = objects[0];
  const sub = qs.objectSubItems(acc);
  assert.equal(qs.rank(sub, 'account val')[0].url, '/lightning/setup/ObjectManager/Account/ValidationRules/view');
  assert.equal(qs.rank(sub, 'doğrulama')[0].id, 'objpage:Account:ValidationRules');
  assert.equal(sub.find((i) => i.id === 'objpage:Account:list').url, '/lightning/o/Account/list');
  assert.deepEqual(sub.find((i) => i.id === 'objtool:Account:query').params, { q: 'SELECT Id FROM Account ORDER BY LastModifiedDate DESC LIMIT 50' });
  // "account" alone ranks the object above its pages
  const all = [...qs.objectItems(objects), ...sub];
  assert.equal(qs.rank(all, 'account')[0].id, 'object:Account');
});

test('parseQuery / findObject for "Account." field search', () => {
  assert.deepEqual(qs.parseQuery('Account.Na'), { object: 'Account', rest: 'Na' });
  assert.deepEqual(qs.parseQuery('account.'), { object: 'account', rest: '' });
  assert.deepEqual(qs.parseQuery('flows'), { object: null, rest: 'flows' });
  assert.equal(qs.findObject(objects, 'ACCOUNT').name, 'Account');
  assert.equal(qs.findObject(objects, 'invoice__c').name, 'Invoice__c');
  assert.equal(qs.findObject(objects, 'Invoice').name, 'Invoice__c');
  const fields = qs.fieldItems(objects[0], [
    { QualifiedApiName: 'Name', Label: 'Account Name', DataType: 'Name', DurableId: 'Account.Name' },
    { QualifiedApiName: 'Region__c', Label: 'Bölge', DataType: 'Picklist', DurableId: 'Account.00N5g00000AbCdE' },
  ]);
  assert.equal(qs.rank(fields, 'bolge')[0].url, '/lightning/setup/ObjectManager/Account/FieldsAndRelationships/00N5g00000AbCdE/view');
  assert.equal(qs.rank(fields, 'name')[0].url, '/lightning/setup/ObjectManager/Account/FieldsAndRelationships/Name/view');
  assert.equal(qs.fieldUrl('Book__c', '01IgK000007mgqX.00NgK00000Abc'), '/lightning/setup/ObjectManager/Book__c/FieldsAndRelationships/00NgK00000Abc/view');
});

test('URL builders for flows, Apex, security, users, labels', () => {
  const [flow, managed] = qs.flowItems([
    { ApiName: 'My_Flow', Label: 'My Flow', DurableId: '300gK00001XG7JnQAL', LatestVersionId: '301gK00001qUTm6QAG', ProcessType: 'Flow', IsActive: true },
    { ApiName: 'AddCaseComment', Label: 'Add Case Comment', DurableId: 'ns__AddCaseComment', LatestVersionId: 'ns__AddCaseComment-1', ProcessType: 'AutoLaunchedFlow', NamespacePrefix: 'ns', IsActive: true },
  ]);
  assert.equal(flow.url, '/builder_platform_interaction/flowBuilder.app?flowId=301gK00001qUTm6QAG');
  assert.deepEqual(flow.alt, { label: 'SF Toolkit\'te versiyonlar', route: 'flowDiff', params: { id: '300gK00001XG7JnQAL' } });
  assert.equal(managed.url, '/lightning/setup/Flows/home');
  assert.equal(managed.alt, null);
  const [cls, trg] = qs.apexItems([{ Id: '01pgK00000HbClBQAV', Name: 'Utils', NamespacePrefix: 'devedapp' }], [{ Id: '01qgK000006UwO5QAK', Name: 'BookTrigger', TableEnumOrId: 'Book__c' }]);
  assert.equal(cls.title, 'devedapp.Utils');
  assert.equal(cls.url, '/lightning/setup/ApexClasses/page?address=%2F01pgK00000HbClBQAV');
  assert.equal(trg.url, '/lightning/setup/ApexTriggers/page?address=%2F01qgK000006UwO5QAK');
  const [prof, ps] = qs.securityItems([{ Id: '00e1', Name: 'System Administrator' }], [{ Id: '0PS1', Name: 'X', Label: 'X Access' }], []);
  assert.equal(prof.url, '/lightning/setup/EnhancedProfiles/page?address=%2F00e1');
  assert.equal(ps.url, '/lightning/setup/PermSets/page?address=%2F0PS1');
  assert.match(qs.userItems([{ Id: '005A', Name: 'Ada', Username: 'ada@x.com' }])[0].url, /^\/lightning\/setup\/ManageUsers\/page\?address=/);
  const [label, cmdt] = qs.labelItems([{ Id: '101A', Name: 'Greeting', Value: 'Merhaba' }], [{ DurableId: '01IgK000008WPEs', QualifiedApiName: 'Setting__mdt', Label: 'Setting', KeyPrefix: 'm00' }]);
  assert.equal(label.url, '/lightning/setup/ExternalStrings/page?address=%2F101A');
  assert.equal(cmdt.url, '/lightning/setup/CustomMetadata/page?address=%2F01IgK000008WPEs');
  assert.equal(cmdt.alt.url, '/lightning/setup/CustomMetadata/page?address=%2Fm00');
});

test('loadSource is GET-only SOQL and escapes user search terms', async () => {
  const calls = [];
  const client = {
    describeGlobal: async () => SOBJECTS,
    query: async (soql) => { calls.push(soql); return []; },
    toolingQuery: async (soql) => { calls.push(`T:${soql}`); return []; },
  };
  assert.deepEqual((await qs.loadSource(client, 'objects')).map((o) => o.name), ['Account', 'Invoice__c', 'Contact']);
  await qs.loadSource(client, 'users', "o'brien_%");
  assert.match(calls.at(-1), /LIKE '%o\\'brien\\_\\%%'/);
  assert.deepEqual(await qs.loadSource(client, 'users', 'a'), []);
  await assert.rejects(qs.loadSource(client, 'fields', "Account' OR"), /Geçersiz/);
  await assert.rejects(qs.loadSource(client, 'nope'), /Bilinmeyen/);
  for (const name of ['flows', 'code', 'security', 'labels']) await qs.loadSource(client, name);
  assert.ok(calls.every((c) => /^(T:)?SELECT /.test(c)));
});

test('pushRecent keeps newest first, unique, capped', () => {
  let list = [];
  for (let i = 0; i < 25; i++) list = qs.pushRecent(list, { id: `x${i % 22}`, title: 't', keys: ['t'] });
  assert.equal(list.length, 20);
  assert.equal(list[0].id, 'x2');
  assert.equal(new Set(list.map((r) => r.id)).size, 20);
});

// --- Shortcuts --------------------------------------------------------------------------------
const key = (o) => ({ key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, getModifierState: () => false, ...o });

test('detectPlatform from userAgentData or navigator.platform', () => {
  assert.equal(detectPlatform({ userAgentData: { platform: 'macOS' } }), 'mac');
  assert.equal(detectPlatform({ platform: 'MacIntel' }), 'mac');
  assert.equal(detectPlatform({ userAgentData: { platform: 'Windows' } }), 'win');
  assert.equal(detectPlatform({ platform: 'Win32' }), 'win');
  assert.equal(detectPlatform({ platform: 'Linux x86_64' }), 'linux');
});

test('Mod+K: ⌘K on Mac, Ctrl+K on Windows — not the other way round', () => {
  const combo = { mod: true, key: 'K' };
  assert.ok(matches(key({ key: 'k', code: 'KeyK', metaKey: true }), combo, 'mac'));
  assert.ok(!matches(key({ key: 'k', code: 'KeyK', ctrlKey: true }), combo, 'mac'));
  assert.ok(matches(key({ key: 'k', code: 'KeyK', ctrlKey: true }), combo, 'win'));
  assert.ok(!matches(key({ key: 'k', code: 'KeyK', metaKey: true }), combo, 'win'));
  assert.ok(matches(key({ key: 'k', code: 'KeyK', ctrlKey: true }), combo, 'linux'));
  // Extra modifiers do not match (Ctrl+Shift+K is a different shortcut)
  assert.ok(!matches(key({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true }), combo, 'win'));
});

test('Option on Mac changes e.key; the physical key still matches', () => {
  // ⌥⇧O on a US Mac layout gives "Ø"
  assert.ok(matches(key({ key: 'Ø', code: 'KeyO', altKey: true, shiftKey: true }), { alt: true, shift: true, key: 'O' }, 'mac'));
  assert.equal(keyOf({ key: 'Í', code: 'KeyS' }), 'S');
  // Turkish F layout on Windows: the letter printed on the key wins over its QWERTY position
  assert.equal(keyOf({ key: 'O', code: 'KeyR' }), 'O');
  // Non-Latin layout falls back to the position
  assert.equal(keyOf({ key: 'щ', code: 'KeyO' }), 'O');
});

test('AltGr (Ctrl+Alt) on Turkish Windows layouts never triggers a shortcut', () => {
  const altGrQ = key({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' });
  assert.equal(shortcutFor(altGrQ, { platform: 'win', scope: 'page' }), null);
  const ctrlAltShiftO = key({ key: 'O', code: 'KeyO', ctrlKey: true, altKey: true, shiftKey: true });
  assert.equal(shortcutFor(ctrlAltShiftO, { platform: 'win', scope: 'page' }), null);
  assert.ok(SHORTCUTS.every((s) => !(s.combo.mod && s.combo.alt)), 'no Ctrl+Alt combos');
});

test('shortcutFor: scope and typing rules', () => {
  const altShiftO = key({ key: 'O', code: 'KeyO', altKey: true, shiftKey: true });
  assert.equal(shortcutFor(altShiftO, { platform: 'win', scope: 'page' }).id, 'objectManager');
  assert.equal(shortcutFor(altShiftO, { platform: 'win', scope: 'app' }), null);
  assert.equal(shortcutFor(altShiftO, { platform: 'win', scope: 'page', typing: true }), null);
  const question = key({ key: '?', code: 'Minus', shiftKey: true }); // Turkish Q: Shift + "*" key
  assert.equal(shortcutFor(question, { platform: 'win', scope: 'page' }).id, 'help');
  assert.equal(shortcutFor(question, { platform: 'win', scope: 'page', typing: true }), null);
  const modK = key({ key: 'k', code: 'KeyK', metaKey: true });
  assert.equal(shortcutFor(modK, { platform: 'mac', scope: 'app', typing: true }).id, 'palette');
  // Salesforce's own Mod+/ (shortcut list) is left alone
  assert.equal(shortcutFor(key({ key: '/', code: 'Slash', ctrlKey: true }), { platform: 'win', scope: 'page' }), null);
  assert.equal(shortcutFor(key({ key: 'e', code: 'KeyE' }), { platform: 'win', scope: 'page' }), null);
});

test('labels: Mac symbols vs Windows names', () => {
  assert.equal(comboLabel({ mod: true, key: 'K' }, 'mac'), '⌘K');
  assert.equal(comboLabel({ mod: true, key: 'K' }, 'win'), 'Ctrl+K');
  assert.equal(comboLabel({ alt: true, shift: true, key: 'S' }, 'mac'), '⌥⇧S');
  assert.equal(comboLabel({ alt: true, shift: true, key: 'S' }, 'win'), 'Alt+Shift+S');
  assert.deepEqual(comboParts({ mod: true, key: 'Enter' }, 'mac'), ['⌘', '↩']);
  assert.deepEqual(comboParts({ mod: true, key: 'Enter' }, 'linux'), ['Ctrl', 'Enter']);
  assert.equal(chromeShortcutLabel('Command+Shift+K', 'mac'), '⇧⌘K');
  assert.equal(chromeShortcutLabel('Ctrl+Shift+K', 'win'), 'Ctrl+Shift+K');
  assert.equal(chromeShortcutLabel('⇧⌘K', 'mac'), '⇧⌘K');
  assert.equal(chromeShortcutLabel('', 'win'), '');
});

test('isTypingTarget', () => {
  assert.ok(isTypingTarget({ localName: 'input', type: 'search' }));
  assert.ok(!isTypingTarget({ localName: 'input', type: 'checkbox' }));
  assert.ok(isTypingTarget({ localName: 'div', isContentEditable: true }));
  assert.ok(!isTypingTarget({ localName: 'button', getAttribute: () => null }));
  assert.ok(!isTypingTarget(null));
});

test('İngilizce: modül ve Setup alt başlıkları çevrilir, Türkçe adlar aranabilir kalır', async () => {
  const { setLang } = await import('../src/i18n/index.js');
  setLang('en');
  try {
    const mod = qs.moduleItems().find((it) => it.id === 'toolkit:query');
    assert.equal(mod.title, 'Data Query');
    assert.ok(mod.keys.includes('Veri Sorgula'));
    const users = qs.setupItems().find((it) => it.id === 'setup:ManageUsers');
    assert.equal(users.subtitle, 'Setup · Users');
    assert.equal(qs.rank(qs.moduleItems(), 'veri sorgula')[0].id, 'toolkit:query');
  } finally {
    setLang('tr');
  }
  assert.equal(qs.setupItems().find((it) => it.id === 'setup:ManageUsers').subtitle, 'Setup · Kullanıcılar · Kullanıcılar');
});
