import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, lint, format, signature, matchParen, position, enclosingFunction } from '../src/lib/formula.js';
import { metadataChanges, saveMetadata, loadFormulaField } from '../src/lib/formulaMeta.js';

const types = (src) => tokenize(src).filter((t) => t.type !== 'ws').map((t) => `${t.type}:${t.text}`);

test('tokenize classifies functions, fields, globals, constants, strings, comments', () => {
  assert.deepEqual(types('AND(ISBLANK(Account.Name), $User.Id <> "x", TRUE) /* c */'), [
    'func:AND', 'paren:(', 'func:ISBLANK', 'paren:(', 'field:Account.Name', 'paren:)', 'comma:,',
    'global:$User.Id', 'op:<>', 'string:"x"', 'comma:,', 'const:TRUE', 'paren:)', 'comment:/* c */',
  ]);
  assert.deepEqual(types('Amount__c >= 1.5e3 && !Flag__c'), ['field:Amount__c', 'op:>=', 'number:1.5e3', 'op:&&', 'op:!', 'field:Flag__c']);
});

test('tokenize joins token texts back to the source', () => {
  const src = 'IF( a__c  ,\n "b\\"c" , /* x */ 1)';
  assert.equal(tokenize(src).map((t) => t.text).join(''), src);
});

test('lint finds unbalanced parens, open strings and comments with positions', () => {
  assert.deepEqual(lint('AND(a, b)'), []);
  assert.deepEqual(lint('AND(a, OR(b)').map((e) => [e.message, e.index]), [['Kapanmamış parantez', 3]]);
  assert.deepEqual(lint('a)').map((e) => e.message), ['Fazladan kapanan parantez']);
  assert.deepEqual(lint('TEXT(x) = "abc').map((e) => e.message), ['Kapanmamış metin (tırnak)']);
  assert.deepEqual(lint('/* open').map((e) => e.message), ['Kapanmamış yorum (/* … */)']);
  assert.deepEqual(lint('a ; b').map((e) => e.message), ['Beklenmeyen karakter: ;']);
});

test('matchParen and position', () => {
  const src = 'IF(A(b), c)';
  assert.equal(matchParen(src, 2), 10);
  assert.equal(matchParen(src, 10), 2);
  assert.equal(matchParen(src, 4), 6);
  assert.equal(matchParen(src, 0), -1);
  assert.deepEqual(position('ab\ncd', 4), { line: 2, column: 2 });
});

test('format keeps short formulas on one line with spaced operators', () => {
  assert.equal(format('AND(ISBLANK(Name),Amount__c>100)'), 'AND(ISBLANK(Name), Amount__c > 100)');
  assert.equal(format('-1 * x'), '-1 * x');
  assert.equal(format('NOT(ISNEW())'), 'NOT(ISNEW())');
});

test('format breaks long calls into one argument per line', () => {
  const src = 'AND(ISPICKVAL(StageName,"Closed Won"),ISBLANK(CloseReason__c),NOT($Permission.Bypass_Validation),RecordType.DeveloperName="Enterprise")';
  assert.equal(format(src), [
    'AND(',
    '    ISPICKVAL(StageName, "Closed Won"),',
    '    ISBLANK(CloseReason__c),',
    '    NOT($Permission.Bypass_Validation),',
    '    RecordType.DeveloperName = "Enterprise"',
    ')',
  ].join('\n'));
});

test('format breaks long boolean chains and keeps comments', () => {
  const src = '/* kural */ ISBLANK(Very_Long_Field_Name_Number_One__c) && ISBLANK(Very_Long_Field_Name_Number_Two__c) || Flag__c';
  const out = format(src);
  assert.equal(out, [
    '/* kural */',
    'ISBLANK(Very_Long_Field_Name_Number_One__c)',
    '&& ISBLANK(Very_Long_Field_Name_Number_Two__c)',
    '|| Flag__c',
  ].join('\n'));
});

test('format is idempotent and never changes tokens', () => {
  const samples = [
    'IF(AND(ISPICKVAL(Status,"New"),OR(ISBLANK(Owner.Email),CONTAINS(Owner.Email,"@example.com"))),CASE(Priority,"High",1,"Medium",2,3),IF(Amount__c>1000000,10,(Amount__c/1000)*-2))',
    'a__c',
    '',
    'AND(\n /* yorum */ a, b)',
  ];
  for (const s of samples) {
    const once = format(s);
    assert.equal(signature(once), signature(s), s);
    assert.equal(format(once), once, s);
  }
});


test('metadataChanges lists only edited props, treating null as empty', () => {
  const before = { errorConditionFormula: 'a', errorMessage: 'm', active: true, description: null, errorDisplayField: null };
  const after = { ...before, errorConditionFormula: 'b', active: false, description: '' };
  assert.deepEqual(metadataChanges('ValidationRule', before, after).map((c) => [c.key, c.before, c.after]),
    [['errorConditionFormula', 'a', 'b'], ['active', true, false]]);
  assert.deepEqual(metadataChanges('CustomField', { formula: 'x' }, { formula: 'x' }), []);
});

test('saveMetadata refuses types outside the allowlist', async () => {
  await assert.rejects(saveMetadata({}, { type: 'ApexClass', id: '1' }), /düzenlenemez/);
});

test('loadFormulaField resolves namespaced and custom-object fields via EntityDefinition', async () => {
  const queries = [];
  const client = {
    toolingQuery: async (q) => {
      queries.push(q);
      if (q.includes('EntityDefinition')) return [{ DurableId: '01Ix' }];
      return [{ Id: '00Na', NamespacePrefix: 'ns' }, { Id: '00Nb', NamespacePrefix: null }];
    },
    toolingRecord: async (type, id) => ({ FullName: `Obj__c.F__c`, Metadata: { formula: `f-${id}` } }),
  };
  const own = await loadFormulaField(client, 'Obj__c', 'Score__c');
  assert.equal(own.id, '00Nb');
  assert.equal(own.formula, 'f-00Nb');
  assert.match(queries[1], /TableEnumOrId = '01Ix' AND DeveloperName = 'Score'/);
  const managed = await loadFormulaField(client, 'Obj__c', 'ns__Score__c');
  assert.equal(managed.id, '00Na');
  assert.equal(managed.managed, true);
});

test('enclosingFunction finds the innermost call around the caret', () => {
  const src = 'IF(AND(a, b), (c + 1), d)';
  assert.equal(enclosingFunction(src, 8), 'AND');
  assert.equal(enclosingFunction(src, 13), 'IF');
  assert.equal(enclosingFunction(src, 16), 'IF');
  assert.equal(enclosingFunction(src, 0), null);
});

test('lint messages and change labels follow the UI language', async () => {
  const { setLang } = await import('../src/i18n/index.js');
  setLang('en');
  try {
    assert.deepEqual(lint('a ; (').map((e) => e.message), ['Unexpected character: ;', 'Unclosed parenthesis']);
    assert.deepEqual(metadataChanges('CustomField', { formula: 'a' }, { formula: 'b' }).map((c) => c.label), ['Formula']);
  } finally {
    setLang('tr');
  }
  assert.deepEqual(lint('a ;').map((e) => e.message), ['Beklenmeyen karakter: ;']);
});
