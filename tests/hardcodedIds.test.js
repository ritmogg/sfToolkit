import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  idChecksum, to18, isValid18, checkCandidate, findIds, prefixMap, stripComments, langOf, isTestClass,
  scanCode, scanText, scanFlow, scanRecord, makeFindings, snippetAt, parseTypes, SOURCE_IDS,
  cmdtTypes, settingTypes, formulaObjects, describeFormulas, textFieldsQuery,
  resolveFields, displayName, idQueries, groupByObject, rowsById,
  usernameBase, usernameCandidates, counterpartQueries, matchCounterpart, assess, targetStatus,
  buildRows, summarize, isPlaceholderId, sortRows, csvRows, CSV_COLUMNS,
} from '../src/lib/hardcodedIds.js';

const prefixes = prefixMap([
  { name: 'Account', keyPrefix: '001' },
  { name: 'Profile', keyPrefix: '00e' },
  { name: 'RecordType', keyPrefix: '012' },
  { name: 'Book__c', keyPrefix: 'a01' },
], [{ name: 'CustomField', keyPrefix: '00N' }, { name: 'Account', keyPrefix: '001' }]);

test('checksum matches real 18-char ids', () => {
  assert.equal(to18('00egK00000DUz9p'), '00egK00000DUz9pQAD');
  assert.equal(to18('005gK00008G6qDH'), '005gK00008G6qDHQAZ');
  assert.equal(idChecksum('012000000000000'), 'AAA');
  assert.ok(isValid18('005gK00008G6qDHQAZ'));
  assert.ok(isValid18('005gK00008G6qDHqaz'), 'suffix is case-insensitive');
  assert.ok(!isValid18('005gK00008G6qDHQAA'));
  assert.equal(to18('00egK00000DUz9pQAD'), '00egK00000DUz9pQAD');
});

test('prefixMap: standard first, tooling-only flagged, well-known fallback', () => {
  assert.deepEqual(prefixes.get('001'), { object: 'Account', tooling: false });
  assert.deepEqual(prefixes.get('00N'), { object: 'CustomField', tooling: true });
  assert.equal(prefixes.get('005').object, 'User');
  assert.equal(prefixes.get('005').guessed, true);
});

test('checkCandidate', () => {
  assert.equal(checkCandidate('00egK00000DUz9p', prefixes).id15, '00egK00000DUz9p');
  assert.equal(checkCandidate('00egK00000DUz9pQAD', prefixes).prefix, '00e');
  assert.equal(checkCandidate('00egK00000DUz9pQAA', prefixes), null, 'bad checksum');
  assert.equal(checkCandidate('zzzgK00000DUz9p', prefixes), null, '15-char unknown prefix');
  assert.ok(checkCandidate(to18('zzzgK00000DUz9p'), prefixes), '18-char valid checksum, unknown prefix');
  assert.equal(checkCandidate('001234567890123', prefixes), null, 'all digits');
  assert.equal(checkCandidate('AccountTriggers', prefixes), null);
  assert.equal(checkCandidate('001abcdefghijkl', prefixes), null, 'no digit at reserved position');
  assert.equal(checkCandidate('001000000000000', prefixes), null, 'all-zero constant');
  assert.deepEqual(checkCandidate('012000000000000AAA', prefixes), { id: '012000000000000AAA', id15: '012000000000000', prefix: '012', harmless: true });
  assert.equal(checkCandidate('012000000000000', prefixes).harmless, true);
  assert.equal(checkCandidate('00egK00000DUz9pQ', prefixes), null, '16 chars');
});

test('findIds: word boundaries, underscores, 16/19-char tokens', () => {
  const text = "x = '00egK00000DUz9p'; url='/lightning/r/Account/001gK00000AbCdEQAQ/view'; a01gK00000XyZ12_x 00egK00000DUz9pQADx";
  const ids = findIds(text, prefixes).map((m) => m.id);
  assert.ok(ids.includes('00egK00000DUz9p'));
  assert.equal(ids.length, 1 + (isValid18('001gK00000AbCdEQAQ') ? 1 : 0));
  const acc = to18('001gK00000AbCdE');
  assert.deepEqual(findIds(`/${acc}/view`, prefixes).map((m) => m.id), [acc]);
  assert.equal(findIds('abc00egK00000DUz9p', prefixes).length, 0);
});

test('stripComments keeps offsets, respects strings', () => {
  const apex = "String a = '//not comment 00egK00000DUz9p'; // 001gK00000AbCdE\n/* 00egK00000DUz9q\n */ Id b = '012000000000000';";
  const s = stripComments(apex, 'apex');
  assert.equal(s.length, apex.length);
  assert.ok(s.includes("'//not comment 00egK00000DUz9p'"));
  assert.ok(!s.includes('001gK00000AbCdE'));
  assert.ok(!s.includes('00egK00000DUz9q'));
  assert.equal(s.split('\n').length, apex.split('\n').length);
  const js = 'const u = "http://x/001gK00000AbCdE"; // 00egK00000DUz9p\nconst t = `a//b`;';
  const sj = stripComments(js, 'js');
  assert.ok(sj.includes('001gK00000AbCdE'));
  assert.ok(!sj.includes('00egK00000DUz9p'));
  assert.ok(sj.includes('`a//b`'));
  const html = '<div><!-- 00egK00000DUz9p --><a href="/001gK00000AbCdE"></a></div>';
  const sh = stripComments(html, 'markup');
  assert.ok(!sh.includes('00egK00000DUz9p'));
  assert.ok(sh.includes('001gK00000AbCdE'));
  assert.ok(!stripComments("RecordTypeId = '012' /* 00egK00000DUz9p */", 'formula').includes('00egK'));
});

test('langOf / isTestClass', () => {
  assert.equal(langOf({ filePath: 'lwc/a/a.js' }), 'js');
  assert.equal(langOf({ filePath: 'lwc/a/a.html' }), 'markup');
  assert.equal(langOf({ filePath: 'lwc/a/a.css' }), 'css');
  assert.equal(langOf({ defType: 'HELPER' }), 'js');
  assert.equal(langOf({ defType: 'COMPONENT' }), 'markup');
  assert.ok(isTestClass('@isTest\nprivate class X {}'));
  assert.ok(isTestClass('@IsTest(SeeAllData=false) class X {}'));
  assert.ok(!isTestClass('// @isTest\npublic class X {}'));
});

test('scanCode: line numbers and snippet from original text', () => {
  const body = "public class A {\n  // old: 00egK00000DUz9p\n  static final Id P = '00egK00000DUz9p';\n}";
  const r = scanCode(body, prefixes, 'apex');
  assert.equal(r.length, 1);
  assert.equal(r[0].line, 3);
  assert.equal(r[0].snippet, "static final Id P = '00egK00000DUz9p';");
});

test('snippetAt trims long lines around the match', () => {
  const long = `${'x'.repeat(300)} 00egK00000DUz9p ${'y'.repeat(300)}`;
  const s = snippetAt(long, 301, 15);
  assert.ok(s.includes('00egK00000DUz9p'));
  assert.ok(s.startsWith('…') && s.endsWith('…'));
  assert.ok(s.length <= 162);
});

test('scanText / scanRecord', () => {
  const f = scanText("AND(RecordTypeId = '012gK000001AbCd', /* 00egK00000DUz9p */ true)", prefixes, 'formula');
  assert.deepEqual(f.map((m) => m.id), ['012gK000001AbCd']);
  const rec = scanRecord({ Id: 'm00', Value__c: 'owner=00egK00000DUz9p', Num__c: 5 }, ['Value__c', 'Num__c', 'Missing__c'], prefixes);
  assert.deepEqual(rec.map((m) => [m.field, m.id]), [['Value__c', '00egK00000DUz9p']]);
});

test('scanFlow reports element and path', () => {
  const meta = {
    label: 'X',
    decisions: [{ name: 'Is_Admin', rules: [{ conditions: [{ leftValueReference: '$Record.ProfileId', rightValue: { stringValue: '00egK00000DUz9p' } }] }] }],
    start: { object: 'Account', filters: [{ field: 'RecordTypeId', value: { stringValue: '012000000000000AAA' } }] },
    description: 'see 00egK00000DUz9pQAD',
  };
  const r = scanFlow(meta, prefixes);
  const dec = r.find((m) => m.element === 'decisions › Is_Admin');
  assert.equal(dec.path, 'rules › conditions › rightValue › stringValue');
  assert.equal(r.find((m) => m.element === 'start').harmless, true);
  assert.equal(r.find((m) => m.element === 'description').id, '00egK00000DUz9pQAD');
});

test('makeFindings dedupes per component + id15', () => {
  const comp = { id: '01p1', name: 'A' };
  const m = [{ id: '00egK00000DUz9p', id15: '00egK00000DUz9p', prefix: '00e', line: 3, snippet: 's1' },
    { id: '00egK00000DUz9pQAD', id15: '00egK00000DUz9p', prefix: '00e', line: 9, snippet: 's2' },
    { id: '012gK000001AbCd', id15: '012gK000001AbCd', prefix: '012', line: 9, snippet: 's3' }];
  const f = makeFindings('apex', comp, m, (x) => `L${x.line}`);
  assert.equal(f.length, 2);
  assert.equal(f[0].count, 2);
  assert.deepEqual(f[0].locations, ['L3', 'L9']);
  assert.equal(f[0].key, 'apex|01p1|00egK00000DUz9p');
});

test('isPlaceholderId', () => {
  assert.ok(isPlaceholderId('a00000000000001'));
  assert.ok(isPlaceholderId('001000000000000AA'));
  assert.ok(isPlaceholderId('005xx000001Sv6L'));
  assert.ok(!isPlaceholderId('00egK00000DUz9p'));
  assert.ok(!isPlaceholderId('00D300000000aBc'));
});

test('parseTypes', () => {
  assert.deepEqual(parseTypes(''), SOURCE_IDS);
  assert.deepEqual(parseTypes('apex, flow,bogus,apex'), ['apex', 'flow']);
  assert.deepEqual(parseTypes('bogus'), SOURCE_IDS);
});

test('describeGlobal helpers', () => {
  const sobjects = [
    { name: 'Account', custom: false }, { name: 'Book__c', custom: true }, { name: 'ns__Thing__c', custom: true },
    { name: 'Cfg__mdt', custom: true }, { name: 'ns__Cfg__mdt', custom: true }, { name: 'Settings__c', custom: true, customSetting: true },
  ];
  assert.deepEqual(cmdtTypes(sobjects), ['Cfg__mdt']);
  assert.deepEqual(settingTypes(sobjects), ['Settings__c']);
  assert.deepEqual(formulaObjects(sobjects, [{ TableEnumOrId: 'Account' }, { TableEnumOrId: '01IgK000000abcd' }, { TableEnumOrId: 'Nope' }]), ['Account', 'Book__c']);
  const d = { name: 'Book__c', fields: [
    { name: 'F__c', custom: true, calculatedFormula: "IF(OwnerId='005gK00008G6qDH',1,0)", label: 'F' },
    { name: 'D__c', custom: true, defaultValueFormula: "'x'", label: 'D' },
    { name: 'Name', custom: false, calculatedFormula: 'x' },
    { name: 'ns__G__c', custom: true, calculatedFormula: 'x' },
  ] };
  assert.deepEqual(describeFormulas(d).map((f) => [f.field, f.kind]), [['F__c', 'formula'], ['D__c', 'default']]);
  const q = textFieldsQuery({ name: 'Cfg__mdt', fields: [{ name: 'Value__c', custom: true, type: 'string' }, { name: 'N__c', custom: true, type: 'double' }, { name: 'Label', custom: false, type: 'string' }] }, 'cmdt');
  assert.deepEqual(q.fields, ['Value__c']);
  assert.match(q.soql, /^SELECT Id, DeveloperName, Value__c FROM Cfg__mdt LIMIT 2000$/);
  assert.equal(textFieldsQuery({ name: 'X__c', fields: [] }, 'setting'), null);
});

test('resolution helpers', () => {
  assert.deepEqual(resolveFields('RecordType', 'Name'), ['Id', 'DeveloperName', 'SobjectType', 'Name']);
  assert.deepEqual(resolveFields('Book__c', 'Name'), ['Id', 'Name']);
  assert.equal(displayName('RecordType', { SobjectType: 'Account', DeveloperName: 'Partner' }), 'Account.Partner');
  assert.equal(displayName('Group', { DeveloperName: 'Support', Type: 'Queue' }), 'Support (Queue)');
  assert.equal(displayName('User', { Name: 'Ali', Username: 'ali@x.com', IsActive: false }), 'Ali <ali@x.com> ✕');
  assert.equal(displayName('Book__c', { Title__c: 'T' }, 'Title__c'), 'T');
  const ids = Array.from({ length: 200 }, (_, i) => `001gK00000A${String(i).padStart(4, '0')}`);
  const qs = idQueries('Account', ids, ['Id', 'Name']);
  assert.equal(qs.length, 2);
  assert.match(qs[0], /^SELECT Id, Name FROM Account WHERE Id IN \('001gK00000A0000', /);
  const g = groupByObject(['00egK00000DUz9p', '00egK00000DUz9p', '00NgK00004vVlPZ', 'zzzgK00000DUz9p'], prefixes);
  assert.deepEqual([...g.keys()], ['Profile', 'CustomField', '']);
  assert.equal(g.get('CustomField').tooling, true);
  assert.equal(g.get('Profile').ids.length, 1);
  assert.ok(rowsById([{ Id: '00egK00000DUz9pQAD' }]).has('00egK00000DUz9p'));
});

test('usernames and counterparts', () => {
  assert.equal(usernameBase('ali@acme.com.uat', 'uat'), 'ali@acme.com');
  assert.equal(usernameBase('ali@acme.com', 'uat'), 'ali@acme.com');
  assert.deepEqual(usernameCandidates('ali@acme.com.uat', { sourceSandbox: 'uat', targetSandbox: 'qa' }), ['ali@acme.com', 'ali@acme.com.qa', 'ali@acme.com.uat']);
  const q = counterpartQueries('RecordType', [{ DeveloperName: 'Partner', SobjectType: 'Account' }, { DeveloperName: "O'Brien", SobjectType: 'Case' }]);
  assert.equal(q.length, 1);
  assert.match(q[0], /FROM RecordType WHERE DeveloperName IN \('Partner', 'O\\'Brien'\)/);
  assert.deepEqual(counterpartQueries('Book__c', [{ Name: 'x' }]), []);
  const uq = counterpartQueries('User', [{ Username: 'ali@acme.com.uat' }], { sourceSandbox: 'uat' });
  assert.match(uq[0], /Username IN \('ali@acme.com', 'ali@acme.com.uat'\)/);
  const tRows = [{ Id: '012B', DeveloperName: 'Partner', SobjectType: 'Case' }, { Id: '012A', DeveloperName: 'partner', SobjectType: 'Account' }];
  assert.equal(matchCounterpart('RecordType', { DeveloperName: 'Partner', SobjectType: 'Account' }, tRows).Id, '012A');
  assert.equal(matchCounterpart('Profile', { Name: 'X' }, [{ Id: '1', Name: 'Y' }]), null);
  assert.equal(matchCounterpart('User', { Username: 'ali@acme.com.uat' }, [{ Id: '005P', Username: 'ali@acme.com' }], { sourceSandbox: 'uat' }).Id, '005P');
});

test('targetStatus', () => {
  const byId = rowsById([{ Id: '00egK00000DUz9pQAD' }]);
  assert.deepEqual(targetStatus({ object: 'Profile', id15: '00egK00000DUz9p', targetById: byId }), { status: 'same' });
  const r = targetStatus({ object: 'Profile', id15: '00egK00000DUz9q', sourceRow: { Name: 'System Administrator' }, targetById: byId, counterparts: [{ Id: '00eaj00000TAXMzAAP', Name: 'System Administrator' }] });
  assert.equal(r.status, 'different');
  assert.equal(r.targetId, '00eaj00000TAXMzAAP');
  assert.deepEqual(targetStatus({ object: 'Account', id15: '001x', targetById: new Map() }), { status: 'missing' });
  assert.equal(targetStatus({ object: 'Organization', id15: '00DgK00000bh57B', targetOrgId: '00Daj00001Au6xJEAR' }).targetId, '00Daj00001Au6xJEAR');
  assert.equal(targetStatus({ object: 'Account', error: 'boom' }).status, 'error');
});

test('assess levels', () => {
  assert.equal(assess({ harmless: true }).level, 'ok');
  assert.equal(assess({ source: { status: 'missing' } }).level, 'fail');
  assert.equal(assess({ source: { status: 'missing' }, placeholder: true }).level, 'ok');
  assert.equal(assess({ source: { status: 'missing' }, test: true }).level, 'warn');
  assert.equal(assess({ source: { status: 'found' }, test: true }).level, 'warn');
  assert.equal(assess({ source: { status: 'unknown' } }).level, 'manual');
  assert.equal(assess({ source: { status: 'error', error: 'x' } }).params.error, 'x');
  assert.equal(assess({ source: { status: 'found' }, target: null }).level, 'warn');
  assert.equal(assess({ source: { status: 'found' }, target: { status: 'same' } }).level, 'warn');
  assert.equal(assess({ source: { status: 'found' }, target: { status: 'missing' } }).level, 'fail');
  const d = assess({ source: { status: 'found' }, target: { status: 'different', targetId: '00eB' } });
  assert.equal(d.level, 'fail');
  assert.equal(d.params.id, '00eB');
  assert.equal(assess({ source: { status: 'found' }, target: { status: 'error', error: 'e' } }).level, 'manual');
});

test('buildRows / summarize / sortRows / csvRows', () => {
  const comp = { id: '01p1', name: 'A' };
  const f1 = makeFindings('apex', comp, [{ id: '00egK00000DUz9p', id15: '00egK00000DUz9p', prefix: '00e', snippet: 's' }], () => 'satır 1');
  const f2 = makeFindings('flow', { id: '301', name: 'F' }, [{ id: '012000000000000AAA', id15: '012000000000000', prefix: '012', harmless: true, snippet: 's' }], () => 'start');
  const f3 = makeFindings('label', { id: '101', name: 'L' }, [{ id: '001gK00000AbCdE', id15: '001gK00000AbCdE', prefix: '001', snippet: 's' }], () => 'Value');
  const info = new Map([
    ['00egK00000DUz9p', { object: 'Profile', name: 'System Administrator', source: { status: 'found' }, target: { status: 'different', targetId: '00eB' } }],
    ['012000000000000', { object: 'RecordType', name: 'Master', source: { status: 'found' } }],
  ]);
  const rows = buildRows([...f2, ...f3, ...f1], info);
  assert.deepEqual(rows.map((r) => r.level), ['ok', 'manual', 'fail']);
  const sorted = sortRows(rows);
  assert.deepEqual(sorted.map((r) => r.source), ['apex', 'label', 'flow']);
  const s = summarize(rows);
  assert.equal(s.fail, 1);
  assert.equal(s.ok, 1);
  assert.equal(s.ids, 3);
  assert.equal(s.components, 3);
  assert.equal(s.bySource.apex, 1);
  const csv = csvRows(sorted);
  assert.deepEqual(Object.keys(csv[0]), CSV_COLUMNS);
  assert.equal(csv[0].targetId, '00eB');
  assert.equal(csv[0].reason, 'Hedefte farklı Id: {id}');
});
