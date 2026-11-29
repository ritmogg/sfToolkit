import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalize, normalizeWithMap, tokens, compileTemplate, scoreTemplate, bestMatch, highlightSegments, parseError,
  apexLiterals, apexMessages, apexLabelRefs, indexApex, flowMessages, flowLabelRefs, indexFlow, indexLabels,
  matchValidationRules, matchLabels, matchFlows, matchApex, resolveFrames, duplicateRuleUrl, MIN_SCORE,
} from '../src/lib/errorFinder.js';

const hl = (text, ranges) => highlightSegments(text, ranges).filter((s) => s.hit).map((s) => s.text);

test('normalize folds Turkish, diacritics, quotes, whitespace and edge punctuation', () => {
  assert.equal(normalize('  VERGİ   No ZORUNLU. '), 'vergi no zorunlu');
  assert.equal(normalize('Şirket “ünvanı” boş olamaz!'), 'sirket "unvani" bos olamaz');
  assert.equal(normalize('Id : 5'), 'id: 5');
  assert.equal(normalize('ISLEM'), 'islem');
  const { text, map } = normalizeWithMap('  Ab  c.');
  assert.equal(text, 'ab c');
  assert.deepEqual(map, [2, 3, 4, 6]);
});

test('tokens drop stopwords and short words', () => {
  assert.deepEqual(tokens(normalize('bu kayıt ve vergi no için zorunlu')), ['kayit', 'vergi', 'zorunlu']);
});

test('exact and parameterised matches', () => {
  assert.equal(scoreTemplate('vergi no zorunlu', 'Vergi No zorunlu.').kind, 'exact');
  assert.equal(scoreTemplate('vergi no zorunlu', 'Vergi No zorunlu.').score, 100);
  const p = scoreTemplate(normalize('Hesap ACME Ltd kilitli'), 'Hesap {0} kilitli');
  assert.equal(p.kind, 'pattern');
  assert.equal(p.score, 96);
  assert.equal(scoreTemplate(normalize('Merhaba Ayşe, tutar 500 TL'), 'Merhaba {!Contact.FirstName}, tutar {!amount} TL').kind, 'pattern');
  assert.equal(scoreTemplate(normalize('X kilitli'), '{*} kilitli').kind, 'pattern');
});

test('template inside a longer pasted message', () => {
  const m = scoreTemplate(normalize('Kayıt kaydedilemedi çünkü vergi numarası zorunludur ve boş bırakılamaz'), 'Vergi numarası zorunludur');
  assert.equal(m.kind, 'inMessage');
  assert.ok(m.score >= 70 && m.score < 96);
  // A single short word never matches as "inside the message".
  assert.equal(scoreTemplate(normalize('Opportunity kaydedilemez, aşama kapalı iken tutar değişemez'), 'Opportunity')?.kind ?? null, null);
});

test('pasted fragment of a template, with highlight in the original text', () => {
  const tpl = 'Lütfen Vergi Numarasını girin ve tekrar deneyin.';
  const m = scoreTemplate(normalize('vergi numarasini girin'), tpl);
  assert.equal(m.kind, 'partial');
  assert.ok(m.score >= 60 && m.score <= 89);
  assert.deepEqual(hl(tpl, m.ranges), ['Vergi Numarasını girin']);
});

test('word overlap with Turkish suffix tolerance', () => {
  const tpl = 'Fatura adresi olmadan sipariş onaylanamaz';
  const m = scoreTemplate(normalize('siparis fatura adresi yok onaylanamadi'), tpl);
  assert.equal(m.kind, 'tokens');
  assert.ok(m.score >= MIN_SCORE && m.score <= 55);
  assert.ok(hl(tpl, m.ranges).includes('Fatura'));
  assert.equal(scoreTemplate(normalize('tamamen alakasız bir metin'), tpl), null);
});

test('bestMatch picks the best candidate message; ranking exact > pattern > inMessage > partial > tokens', () => {
  const m = bestMatch(['alakasiz metin', 'vergi no zorunlu'], 'Vergi no zorunlu');
  assert.equal(m.kind, 'exact');
  const scores = [
    scoreTemplate('vergi no zorunlu', 'Vergi no zorunlu').score,
    scoreTemplate('vergi 5 zorunlu', 'Vergi {0} zorunlu').score,
    scoreTemplate(normalize('hata: vergi no zorunlu alanı kontrol edin lütfen'), 'Vergi no zorunlu').score,
    scoreTemplate('vergi no zorunlu', 'Vergi no zorunlu, lütfen girin ve kaydedin').score,
    scoreTemplate(normalize('vergi zorunlu olmalı'), 'Vergi numarası zorunlu alandır').score,
  ];
  assert.deepEqual([...scores].sort((a, b) => b - a), scores);
});

test('highlightSegments splits text', () => {
  assert.deepEqual(highlightSegments('abcdef', [[1, 3], [2, 4]]), [{ text: 'a', hit: false }, { text: 'bcd', hit: true }, { text: 'ef', hit: false }]);
  assert.deepEqual(highlightSegments('abc', []), [{ text: 'abc', hit: false }]);
});

test('parseError strips DML prefixes, codes and field lists', () => {
  const p = parseError('Insert failed. First exception on row 0; first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, Vergi no zorunlu: [Tax_Number__c, Name]');
  assert.deepEqual(p.codes, ['FIELD_CUSTOM_VALIDATION_EXCEPTION']);
  assert.deepEqual(p.fields, ['Tax_Number__c', 'Name']);
  assert.equal(p.messages[0], 'vergi no zorunlu');
  assert.ok(p.hints.some((x) => x.code === 'FIELD_CUSTOM_VALIDATION_EXCEPTION'));
});

test('parseError handles Apex stack traces and exceptions', () => {
  const p = parseError(`System.DmlException: Update failed. First exception on row 0 with id 001000000000001AAA; first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, Hesap kilitli: []
Class.AccountService.validate: line 42, column 1
Class.AccountService.Inner.run: line 7, column 5
Trigger.AccountTrigger: line 5, column 1`);
  assert.equal(p.messages[0], 'hesap kilitli');
  assert.deepEqual(p.frames.map((f) => [f.kind, f.name, f.method, f.line]), [
    ['ApexClass', 'AccountService', 'validate', 42], ['ApexClass', 'AccountService', 'Inner.run', 7], ['ApexTrigger', 'AccountTrigger', null, 5]]);
  assert.ok(p.exceptions.includes('System.DmlException'));
  assert.ok(!p.messages.some((m) => m.includes('line 42')));
});

test('parseError handles flow fault emails, UI noise and duplicates', () => {
  const p = parseError(`We hit a snag.
Review the errors on this page.
Error Occurred: The flow tried to update these records: null. This error occurred: FIELD_CUSTOM_VALIDATION_EXCEPTION: Bölge seçilmeli. You can look up ExceptionCode values in the SOAP API Developer Guide.
Flow API Name: Account_Update`);
  assert.ok(p.messages.includes('bolge secilmeli'));
  assert.ok(!p.messages.some((m) => m.startsWith('we hit')));
  assert.deepEqual(p.flowNames, ['Account_Update']);
  assert.ok(parseError('The flow "Opp Kontrol" failed').flowNames.includes('Opp Kontrol'));
  assert.equal(parseError('DUPLICATES_DETECTED, Use one of these records?').duplicate, true);
  assert.deepEqual(parseError('Bu hesap kilitli: ACME\nDUPLICATES_DETECTED').messages, ['bu hesap kilitli: acme']);
  assert.ok(parseError('System.LimitException: Too many SOQL queries: 101').hints.length);
  assert.deepEqual(parseError('').messages, []);
});

test('apexLiterals skips comments, decodes escapes and tracks lines', () => {
  const body = "// 'not this'\n/* 'nor\n this' */\nString a = 'It\\'s ok';\nString b = '\\u0041B';";
  assert.deepEqual(apexLiterals(body).map((l) => [l.text, l.line]), [["It's ok", 4], ['AB', 5]]);
});

test('apexMessages merges concatenations, tags context, skips SOQL and identifiers', () => {
  const body = `public class X {
  void v(Account a) {
    a.addError('Hesap ' + a.Name + ' kilitli, lütfen bekleyin');
    throw new MyException('Toplam ' + 'tutar aşıldı');
    List<Account> l = [SELECT Id FROM Account];
    String q = 'SELECT Id FROM Contact WHERE Name = \\'x\\'';
    String f = 'Account.Name';
  }
}`;
  const msgs = apexMessages(body);
  assert.deepEqual(msgs.map((m) => [m.text, m.line, m.context]), [
    ['Hesap {*} kilitli, lütfen bekleyin', 3, 'addError'],
    ['Toplam tutar aşıldı', 4, 'throw'],
  ]);
  assert.match(msgs[0].snippet, /addError/);
});

test('apexLabelRefs finds Label.X and System.Label.X with lines', () => {
  const refs = apexLabelRefs("x;\nthrow new E(System.Label.Tax_Required);\nString s = Label.ns__Other + Label.Tax_Required;\nmyLabel.Fake;");
  assert.deepEqual(refs.get('tax_required'), [2, 3]);
  assert.deepEqual(refs.get('ns__other'), [3]);
  assert.equal(refs.has('fake'), false);
});

test('flowMessages and flowLabelRefs read custom errors and screen validations', () => {
  const meta = {
    customErrors: [{ name: 'Err1', label: 'Hata 1', customErrorMessages: [{ errorMessage: 'Bölge {!$Record.Region__c} geçersiz', fieldSelection: 'Region__c' }, { errorMessage: '{!$Label.Tax_Required}' }] }],
    screens: [{ name: 'S1', label: 'Ekran', fields: [{ name: 'Sec', fields: [{ name: 'Age', validationRule: { errorMessage: 'Yaş 18+ olmalı' } }] }] }],
  };
  const msgs = flowMessages(meta);
  assert.deepEqual(msgs.map((m) => [m.kind, m.element, m.text]), [
    ['customError', 'Err1', 'Bölge {!$Record.Region__c} geçersiz'],
    ['customError', 'Err1', '{!$Label.Tax_Required}'],
    ['screenValidation', 'S1 › Age', 'Yaş 18+ olmalı'],
  ]);
  assert.deepEqual(flowLabelRefs(meta), ['tax_required']);
  assert.deepEqual(flowMessages(null), []);
});

const VR = [
  { Id: '03d000000000001AAA', ValidationName: 'Tax_Required', ErrorMessage: 'Vergi no zorunlu', Active: true, EntityDefinition: { QualifiedApiName: 'Account' }, ErrorDisplayField: 'Tax__c' },
  { Id: '03d000000000002AAA', ValidationName: 'Other', ErrorMessage: 'Başka bir mesaj', Active: false, EntityDefinition: { QualifiedApiName: 'Contact' } },
  { Id: '03d000000000003AAA', ValidationName: 'NoMsg', ErrorMessage: null },
];

test('matchValidationRules returns scored rules with Setup URL', () => {
  const r = matchValidationRules(parseError('FIELD_CUSTOM_VALIDATION_EXCEPTION, Vergi no zorunlu: [Tax__c]').messages, VR);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'Tax_Required');
  assert.equal(r[0].score, 100);
  assert.equal(r[0].url, '/lightning/setup/ObjectManager/Account/ValidationRules/03d000000000001AAA/view');
});

const LABELS = indexLabels(
  [{ Id: '101000000000001AAA', Name: 'Tax_Required', Value: 'Tax number is required', Language: 'en_US' },
    { Id: '101000000000002AAA', Name: 'Locked', Value: 'Record {0} is locked', Language: 'en_US', NamespacePrefix: 'acme' }],
  [{ ExternalStringId: '101000000000001AAA', Language: 'tr', Value: 'Vergi numarası zorunludur' }],
);

test('matchLabels matches master values and translations', () => {
  const tr = matchLabels(['vergi numarasi zorunludur'], LABELS);
  assert.equal(tr[0].name, 'Tax_Required');
  assert.equal(tr[0].language, 'tr');
  assert.equal(tr[0].master, false);
  const en = matchLabels([normalize('Record 001ABC is locked')], LABELS);
  assert.equal(en[0].name, 'acme__Locked');
  assert.equal(en[0].kind, 'pattern');
  assert.match(en[0].url, /ExternalStrings/);
});

test('matchApex finds literals and label references; resolveFrames links stack frames', () => {
  const apex = [
    indexApex({ Id: '01p000000000001AAA', Name: 'AccountService', Body: "a.addError('Hesap ' + a.Name + ' kilitli');\nthrow new E(Label.Tax_Required);" }, 'ApexClass'),
    indexApex({ Id: '01q000000000001AAA', Name: 'AccountTrigger', Body: "trigger AccountTrigger on Account (before insert) {}", TableEnumOrId: 'Account' }, 'ApexTrigger'),
  ];
  const r = matchApex([normalize('Hesap ACME kilitli')], apex);
  assert.equal(r.length, 1);
  assert.equal(r[0].line, 1);
  assert.equal(r[0].context, 'addError');
  assert.equal(r[0].score, 98);
  assert.match(r[0].url, /ApexClasses/);
  const q = ['vergi numarasi zorunludur'];
  const viaLabel = matchApex(q, apex, matchLabels(q, LABELS));
  assert.equal(viaLabel[0].kind, 'label');
  assert.equal(viaLabel[0].line, 2);
  const frames = resolveFrames(parseError('Trigger.accounttrigger: line 5, column 1\nClass.Missing.x: line 1, column 1').frames, apex);
  assert.equal(frames[0].id, '01q000000000001AAA');
  assert.match(frames[0].url, /ApexTriggers/);
  assert.equal(frames[1].url, null);
});

test('matchFlows: custom errors and label references, flow builder URL', () => {
  const flows = [indexFlow({ Id: '300000000000001AAA', DeveloperName: 'Acc_Check', MasterLabel: 'Acc Check', ActiveVersionId: '301000000000001AAA' },
    { customErrors: [{ name: 'E', label: 'E', customErrorMessages: [{ errorMessage: 'Bölge {!$Record.Region__c} geçersiz' }, { errorMessage: '{!$Label.Tax_Required}' }] }] })];
  const r = matchFlows([normalize('Bölge Marmara geçersiz')], flows);
  assert.equal(r[0].kind, 'pattern');
  assert.equal(r[0].element, 'E');
  assert.equal(r[0].url, '/builder_platform_interaction/flowBuilder.app?flowId=301000000000001AAA');
  const q = ['vergi numarasi zorunludur'];
  assert.equal(matchFlows(q, flows, matchLabels(q, LABELS))[0].kind, 'label');
  assert.deepEqual(matchFlows(['alakasiz'], flows), []);
});

test('duplicateRuleUrl', () => {
  assert.equal(duplicateRuleUrl('0Bm000000000001'), '/lightning/setup/DuplicateRules/page?address=%2F0Bm000000000001');
});
