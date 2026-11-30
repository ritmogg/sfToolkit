import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  flowFieldWrites, apexFieldMentions, historyFieldNames, fieldHistoryQuery, flowsToScan, normalizeFieldUpdates,
  loadFieldWriters, writerCount, flowValueText,
} from '../src/lib/fieldWriters.js';
import { countComponents, layoutSummary, uiLayoutFieldCount, timingSummary, scoreWeight, formatMs } from '../src/content/pageWeightData.js';
import { pickLayout, userLensRows, filterLensRows, recordAccessQuery, profileLayoutQuery } from '../src/content/userViewData.js';

// --- fieldWriters ------------------------------------------------------------------------

test('flowFieldWrites: before-save assignment to $Record', () => {
  const meta = { assignments: [{ name: 'Set_Rating', label: 'Set rating', assignmentItems: [
    { assignToReference: '$Record.Rating', operator: 'Assign', value: { stringValue: 'Hot' } },
    { assignToReference: '$Record.Industry', operator: 'Assign', value: { stringValue: 'x' } },
  ] }] };
  const w = flowFieldWrites(meta, { sobject: 'Account', field: 'rating', recordTriggered: true });
  assert.deepEqual(w, [{ element: 'Set_Rating', label: 'Set rating', kind: 'assignment', target: '$Record', value: "'Hot'" }]);
  // Not record-triggered by this object: $Record is someone else's.
  assert.equal(flowFieldWrites(meta, { sobject: 'Account', field: 'Rating', recordTriggered: false }).length, 0);
});

test('flowFieldWrites: recordUpdates by object, by $Record and through an sObject variable', () => {
  const meta = {
    variables: [{ name: 'acc', dataType: 'SObject', objectType: 'Account' }, { name: 'con', dataType: 'SObject', objectType: 'Contact' }],
    assignments: [{ name: 'A1', assignmentItems: [{ assignToReference: 'acc.Rating', value: { elementReference: 'newRating' } }] },
      { name: 'A2', assignmentItems: [{ assignToReference: 'con.Rating', value: { stringValue: 'x' } }] }],
    recordUpdates: [
      { name: 'U1', label: 'Update accounts', object: 'Account', inputAssignments: [{ field: 'Rating', value: { stringValue: 'Warm' } }] },
      { name: 'U2', inputReference: 'acc' },
      { name: 'U3', inputReference: 'con' },
      { name: 'U4', inputReference: '$Record', inputAssignments: [{ field: 'Rating', value: { booleanValue: true } }] },
      { name: 'U5', object: 'Account', inputAssignments: [{ field: 'Name', value: { stringValue: 'n' } }] },
    ],
    recordCreates: [{ name: 'C1', object: 'Account', inputAssignments: [{ field: 'RATING', value: { numberValue: 3 } }] }],
  };
  const w = flowFieldWrites(meta, { sobject: 'Account', field: 'Rating', recordTriggered: true });
  assert.deepEqual(w.map((x) => `${x.kind}:${x.element}`), ['assignment:A1', 'update:U1', 'update:U2', 'update:U4', 'create:C1']);
  assert.equal(w.find((x) => x.element === 'A1').value, '{!newRating}');
  assert.equal(w.find((x) => x.element === 'U4').value, 'TRUE');
});

test('flowFieldWrites: Get Records output counts as a record of the object', () => {
  const meta = {
    recordLookups: [{ name: 'Get_Acc', object: 'Account', storeOutputAutomatically: true }],
    assignments: [{ name: 'A', assignmentItems: [{ assignToReference: 'Get_Acc.Rating', value: { stringValue: 'Hot' } }] }],
    recordUpdates: [{ name: 'U', inputReference: 'Get_Acc' }],
  };
  assert.deepEqual(flowFieldWrites(meta, { sobject: 'Account', field: 'Rating' }).map((x) => x.element), ['A', 'U']);
  assert.deepEqual(flowFieldWrites(null, { sobject: 'Account', field: 'Rating' }), []);
  assert.equal(flowValueText({ formulaExpression: 'TODAY()' }), 'TODAY()');
});

test('apexFieldMentions: yorumlar sayılmaz, atama satırı önce gösterilir', () => {
  const body = '/** sets Flag__c */\nif (a.Flag__c == 1) {}\nx(a.Flag__c);\ny(a.Flag__c);\na.Flag__c = 2;\nnew Account(Flag__c = 3);';
  const m = apexFieldMentions(body, 'Flag__c', 2);
  assert.equal(m.count, 5);
  assert.deepEqual(m.lines.map((l) => l.n), [5, 6]);
  assert.equal(isApexTest('@IsTest\nprivate class X {}'), true);
  assert.equal(isApexTest('// @isTest\nclass X {}'), false);
});

test('apexFieldMentions: whole word, case-insensitive, assignment detection', () => {
  const body = 'trigger T on Account (before update) {\n  for (Account a : Trigger.new) {\n    if (a.rating == null) a.Rating = \'Hot\';\n    a.RatingScore__c = 1;\n  }\n  // Rating\n}';
  const m = apexFieldMentions(body, 'Rating');
  assert.equal(m.count, 1); // the "// Rating" comment no longer counts
  assert.equal(m.assigns, true);
  assert.deepEqual(m.lines.map((l) => l.n), [3]);
  const r = apexFieldMentions('if (a.Rating == \'x\') {}', 'Rating');
  assert.equal(r.assigns, false);
  assert.equal(apexFieldMentions('a.put(\'Rating\', 1);', 'Rating').assigns, true);
  assert.equal(apexFieldMentions('', 'Rating').count, 0);
});

test('historyFieldNames + fieldHistoryQuery', () => {
  assert.deepEqual(historyFieldNames({ name: 'OwnerId', type: 'reference', relationshipName: 'Owner' }), ['OwnerId', 'Owner']);
  assert.deepEqual(historyFieldNames({ name: 'Acc__c', type: 'reference', relationshipName: 'Acc__r', custom: true }), ['Acc__c']);
  const q = fieldHistoryQuery({ historyObject: 'AccountHistory', parentField: 'AccountId', recordId: '001x', names: ['Rating'] });
  assert.match(q, /FROM AccountHistory WHERE AccountId = '001x' AND Field IN \('Rating'\)/);
  assert.match(q, /LIMIT 20/);
});

test('flowsToScan: readable versions, object-triggered first, then processes, limit', () => {
  const rows = [
    { ApiName: 'other', ActiveVersionId: '301000000000003AAA', ProcessType: 'AutoLaunchedFlow', TriggerObjectOrEventId: null },
    { ApiName: 'pb', ActiveVersionId: '301000000000002AAA', ProcessType: 'Workflow' },
    { ApiName: 'mine', ActiveVersionId: '301000000000001AAA', ProcessType: 'AutoLaunchedFlow', TriggerObjectOrEventId: 'Account' },
    { ApiName: 'managed', ActiveVersionId: 'ns__x-1', ProcessType: 'AutoLaunchedFlow' },
  ];
  const s = flowsToScan(rows, ['Account']);
  assert.deepEqual(s.rows.map((r) => r.ApiName), ['mine', 'pb', 'other']);
  assert.equal(s.skipped, 1);
  assert.equal(flowsToScan(rows, ['Account'], 1).rows.length, 1);
});

test('normalizeFieldUpdates: operation from metadata or row', () => {
  const [a, b] = normalizeFieldUpdates([{ Id: '04Y1', Name: 'Set', LiteralValue: 'High' }, { Id: '04Y2', Name: 'F' }],
    { '04Y2': { operation: 'Formula', formula: 'TODAY()', reevaluateOnChange: true } });
  assert.equal(a.operation, 'Sabit değer');
  assert.equal(a.value, 'High');
  assert.equal(b.operation, 'Formül');
  assert.equal(b.value, 'TODAY()');
  assert.ok(b.reevaluate);
  assert.match(a.setup, /WorkflowFieldUpdates/);
});

test('loadFieldWriters: all sources through a fake runner; one failing source is a warning', async () => {
  const queries = [];
  const runner = {
    async query(soql) {
      queries.push(soql);
      if (/FROM EntityDefinition/.test(soql)) return [{ DurableId: 'Account' }];
      if (/IsFieldHistoryTracked/.test(soql)) return [{ QualifiedApiName: 'Rating' }];
      if (/FROM AccountHistory/.test(soql)) return [{ Id: 'h1', Field: 'Rating', DataType: 'Text', OldValue: 'Cold', NewValue: 'Hot', CreatedDate: '2026-01-01T10:00:00.000Z', CreatedById: '005a', CreatedBy: { Name: 'Ada' } }];
      if (/FROM FlowDefinitionView/.test(soql)) return [{ DurableId: '300a', ApiName: 'Acc_Before', Label: 'Acc Before', ProcessType: 'AutoLaunchedFlow', TriggerType: 'RecordBeforeSave', TriggerObjectOrEventId: 'Account', ActiveVersionId: '301000000000001AAA' }];
      if (/FROM FieldDefinition/.test(soql)) return [{ DurableId: 'Account.Rating' }];
      if (/FROM ApexTrigger/.test(soql)) return [{ Id: '01q1', Name: 'AccT', Status: 'Active', Body: 'a.Rating = 1;' }, { Id: '01q2', Name: 'Other', Status: 'Active', Body: 'nothing' }];
      if (/FROM ApexClass/.test(soql)) return [];
      throw new Error(`unexpected ${soql}`);
    },
    async tooling(soql) {
      assert.match(soql, /FieldDefinitionId = 'Account\.Rating'/);
      throw new Error('Tooling kapalı');
    },
    async toolingRecord(type, id) {
      assert.equal(type, 'Flow');
      return { Metadata: { assignments: [{ name: 'A', assignmentItems: [{ assignToReference: '$Record.Rating', value: { stringValue: 'Hot' } }] }] } };
    },
    describeGlobal: async () => [{ name: 'Account' }, { name: 'AccountHistory', associateEntityType: 'History', associateParentEntity: 'Account' }],
    describe: async () => ({ fields: [{ name: 'AccountId', type: 'reference', referenceTo: ['Account'] }, { name: 'Field' }, { name: 'OldValue' }, { name: 'NewValue' }, { name: 'DataType' }] }),
  };
  const res = await loadFieldWriters(runner, { sobject: 'Account', field: { name: 'Rating', label: 'Rating', type: 'picklist' }, recordId: '001x' });
  assert.equal(res.history.status, 'ok');
  assert.equal(res.history.entries[0].newValue, 'Hot');
  assert.equal(res.flows.items.length, 1);
  assert.equal(res.flows.items[0].trigger, 'Before-save');
  assert.equal(res.triggers.length, 1);
  assert.equal(res.triggers[0].assigns, true);
  assert.equal(res.fieldUpdates, null);
  assert.deepEqual(res.warnings.map((w) => w.source), ['fieldUpdates']);
  assert.equal(writerCount(res), 2);
  assert.ok(queries.every((q) => /^\s*SELECT/i.test(q)));
});

test('loadFieldWriters: untracked field skips the history query', async () => {
  const runner = {
    query: async (soql) => (/IsFieldHistoryTracked/.test(soql) ? [] : /FROM AccountHistory/.test(soql) ? assert.fail('no history query') : []),
    tooling: async () => [], toolingRecord: async () => ({}),
    describeGlobal: async () => [{ name: 'AccountHistory', associateEntityType: 'History', associateParentEntity: 'Account' }],
    describe: async () => ({ fields: [] }),
  };
  const res = await loadFieldWriters(runner, { sobject: 'Account', field: { name: 'Rating' }, recordId: '001x' });
  assert.equal(res.history.status, 'untracked');
  assert.deepEqual(res.flows.items, []);
});

// --- pageWeightData -----------------------------------------------------------------------

const comp = (name, extra = {}) => ({ kind: 'component', name, label: name, title: null, children: [], ...extra });

test('countComponents: totals, regions, tabs; structural wrappers and fields separate', () => {
  const tree = [
    { name: 'header', items: [comp('force:highlightsPanel')] },
    { name: 'main', items: [comp('flexipage:tabset', { children: [{ prop: 'tabs', name: 'f1', items: [
      comp('flexipage:tab', { title: 'Details', children: [{ prop: 'body', name: 'f2', items: [comp('force:detailPanel'), { kind: 'field', name: 'Name', children: [] }] }] }),
      comp('flexipage:tab', { title: 'Related', children: [{ prop: 'body', name: 'f3', items: [comp('force:relatedListContainer'), comp('c:custom')] }] }),
    ] }] })] },
  ];
  const c = countComponents(tree);
  assert.equal(c.total, 5);
  assert.deepEqual(c.regions, [{ name: 'header', count: 1 }, { name: 'main', count: 4 }]);
  assert.deepEqual(c.tabs, [{ title: 'Details', count: 1 }, { title: 'Related', count: 2 }]);
  assert.equal(c.fields, 1);
  assert.equal(countComponents(null).total, 0);
});

test('layoutSummary and uiLayoutFieldCount', () => {
  const meta = { layoutSections: [{ layoutColumns: [{ layoutItems: [{ field: 'Name', behavior: 'Required' }, { field: 'Rating', behavior: 'Readonly' }, { emptySpace: true }] },
    { layoutItems: [{ field: 'Name', behavior: 'Edit' }] }] }], relatedLists: [{}, {}] };
  assert.deepEqual(layoutSummary(meta), { fields: [{ field: 'Name', behavior: 'Required' }, { field: 'Rating', behavior: 'Readonly' }], sections: 1, relatedLists: 2 });
  assert.deepEqual(layoutSummary(null), { fields: [], sections: 0, relatedLists: 0 });
  const ui = { sections: [{ layoutRows: [{ layoutItems: [{ layoutComponents: [{ componentType: 'Field', apiName: 'A' }, { componentType: 'EmptySpace' }] }, { layoutComponents: [{ componentType: 'Field', apiName: 'A' }] }] }] }] };
  assert.equal(uiLayoutFieldCount(ui), 1);
});

test('timingSummary: last burst of aura / UI API requests', () => {
  const r = (name, startTime, responseEnd, transferSize = 1024) => ({ name, startTime, responseEnd, transferSize });
  const t = timingSummary({
    navigation: { loadEventEnd: 2100.4, domContentLoadedEventEnd: 900 },
    resources: [r('https://x/aura?r=1', 100, 500), r('https://x/img.png', 600, 700), r('https://x/aura?r=2', 10000, 10400),
      r('https://x/services/data/v62.0/ui-api/records/1', 10500, 12000), r('https://x/aura?r=3', 13000, 13500)],
  });
  assert.equal(t.pageLoadMs, 2100);
  assert.equal(t.apiRequests, 4);
  assert.deepEqual(t.burst, { requests: 3, ms: 3500, kb: 3, startedMs: 10000 });
  assert.equal(timingSummary({}).burst, null);
});

test('scoreWeight: thresholds, warn band, worst level', () => {
  const ok = scoreWeight({ components: 10, relatedLists: 5, layoutFields: 40 });
  assert.equal(ok.level, 'ok');
  assert.equal(ok.flagged.length, 0);
  const s = scoreWeight({ components: 30, relatedLists: 11, layoutFields: null, timing: { burst: { ms: 1000, requests: 5 } } });
  assert.equal(s.level, 'heavy');
  assert.deepEqual(s.flagged.map((i) => `${i.id}:${i.status}`), ['components:heavy', 'relatedLists:warn']);
  assert.equal(s.items.find((i) => i.id === 'layoutFields').status, 'unknown');
  assert.equal(formatMs(2500), '2,5 sn');
  assert.equal(formatMs(80), '80 ms');
});

// --- userViewData --------------------------------------------------------------------------

test('pickLayout: record type row, else master row', () => {
  const rows = [{ LayoutId: 'L0', RecordTypeId: null }, { LayoutId: 'L1', RecordTypeId: '012000000000001AAA' }];
  assert.equal(pickLayout(rows, '012000000000001').LayoutId, 'L1');
  assert.equal(pickLayout(rows, '012000000000009AAA').LayoutId, 'L0');
  assert.equal(pickLayout(rows, null).LayoutId, 'L0');
  assert.equal(pickLayout([], null), null);
  assert.match(recordAccessQuery('005a', '001b'), /UserId = '005a' AND RecordId = '001b'/);
  assert.match(profileLayoutQuery(['Acc__c', '01I1'], '00e1'), /TableEnumOrId IN \('Acc__c', '01I1'\) AND ProfileId = '00e1'/);
});

test('userLensRows: FLS, record access, formula fields and layout read-only', () => {
  const particles = ['Name', 'Rating', 'Score__c', 'Secret__c', 'Total__c'].map((n) => ({ QualifiedApiName: n, Label: n, IsPermissionable: n !== 'Name' }));
  const permSets = [{ Id: '0PS1', IsOwnedByProfile: true, Profile: { Name: 'Sales' } }];
  const fieldPerms = [
    { Field: 'Account.Rating', PermissionsRead: true, PermissionsEdit: true, ParentId: '0PS1' },
    { Field: 'Account.Score__c', PermissionsRead: true, PermissionsEdit: false, ParentId: '0PS1' },
    { Field: 'Account.Total__c', PermissionsRead: true, PermissionsEdit: true, ParentId: '0PS1' },
  ];
  const describeFields = [{ name: 'Name', label: 'Ad', updateable: true }, { name: 'Rating', label: 'Derece', updateable: true },
    { name: 'Score__c', label: 'Puan', updateable: true }, { name: 'Secret__c', label: 'Gizli', updateable: true }, { name: 'Total__c', label: 'Toplam', calculated: true }];
  const base = { sobject: 'Account', particles, permSets, fieldPerms, describeFields };
  const by = (res) => Object.fromEntries(res.rows.map((r) => [r.field, r.status]));

  const full = userLensRows({ ...base, access: { HasReadAccess: true, HasEditAccess: true } });
  assert.deepEqual(by(full), { Name: 'edit', Rating: 'edit', Score__c: 'read', Secret__c: 'none', Total__c: 'read' });
  assert.deepEqual(full.counts, { edit: 2, read: 2, none: 1 });
  assert.equal(full.rows.find((r) => r.field === 'Rating').sources[0], 'Profil: Sales');

  const readOnly = userLensRows({ ...base, access: { HasReadAccess: true, HasEditAccess: false }, layoutFields: [{ field: 'Rating', behavior: 'Edit' }] });
  assert.equal(by(readOnly).Rating, 'read');
  assert.equal(readOnly.rows.find((r) => r.field === 'Rating').reason, 'Kayıtta düzenleme yetkisi yok');
  assert.equal(readOnly.rows.find((r) => r.field === 'Rating').onLayout, true);
  assert.equal(readOnly.rows.find((r) => r.field === 'Name').onLayout, false);

  const layoutRo = userLensRows({ ...base, access: { HasReadAccess: true, HasEditAccess: true }, layoutFields: [{ field: 'Rating', behavior: 'Readonly' }] });
  assert.equal(layoutRo.rows.find((r) => r.field === 'Rating').reason, 'Layout\'ta salt-okunur');

  const noAccess = userLensRows({ ...base, access: { HasReadAccess: false } });
  assert.deepEqual(noAccess.counts, { edit: 0, read: 0, none: 5 });

  assert.deepEqual(filterLensRows(full.rows, { status: 'read' }).map((r) => r.field), ['Puan', 'Toplam'].map((l) => full.rows.find((r) => r.label === l).field));
  assert.deepEqual(filterLensRows(readOnly.rows, { layoutOnly: true }).map((r) => r.field), ['Rating']);
  assert.deepEqual(filterLensRows(full.rows, { term: 'gizl' }).map((r) => r.field), ['Secret__c']);
});

import { apexClassRefs, stripApexComments, isApexTest } from '../src/lib/fieldWriters.js';

test('stripApexComments: yorumlar atılır, metin içindeki // korunur', () => {
  const code = stripApexComments("a = 'http://x'; // Helper.run()\n/* Other.go(); */ b();");
  assert.match(code, /'http:\/\/x'/);
  assert.doesNotMatch(code, /Helper|Other/);
  assert.equal(code.split('\n').length, 2);
});

test('apexClassRefs: new, statik çağrı, tip bildirimi, generic ve Type.forName', () => {
  const body = `trigger AccT on Account (before update) {
    new AccountTriggerHandler().run();
    AccountService svc = AccountService.instance();
    List<AccountWrapper> ws = new List<AccountWrapper>();
    Utils.log(Trigger.new);
    System.debug(acc.put('X', 1));
    Type t = Type.forName('DynamicHandler');
    // CommentedOut.run();
    String s = 'Quoted.run()';
  }`;
  const refs = apexClassRefs(body, 'AccT');
  for (const n of ['AccountTriggerHandler', 'AccountService', 'AccountWrapper', 'Utils', 'DynamicHandler']) assert.ok(refs.includes(n), n);
  for (const n of ['System', 'Trigger', 'List', 'String', 'acc', 'CommentedOut', 'Quoted', 'AccT', 'Type']) assert.ok(!refs.includes(n), n);
});

test('loadFieldWriters: trigger → handler → helper zincirindeki sınıflarda atama bulunur', async () => {
  const classes = {
    AccountTriggerHandler: { Id: '01p1', Name: 'AccountTriggerHandler', Body: 'public class AccountTriggerHandler { public void run() { AccountHelper.setFlag(Trigger.new); } }' },
    AccountHelper: { Id: '01p2', Name: 'AccountHelper', Body: 'public class AccountHelper {\n  public static void setFlag(List<Account> rows) {\n    for (Account a : rows) a.AiWorker_HasError__c = true;\n  }\n}' },
    Unrelated: { Id: '01p3', Name: 'Unrelated', Body: 'public class Unrelated {}' },
    BatchJob: { Id: '01p4', Name: 'BatchJob', Body: 'global class BatchJob { void x(Account a) { a.put(\'AiWorker_HasError__c\', false); } }' },
    Reader: { Id: '01p5', Name: 'Reader', Body: 'public class Reader { Boolean x(Account a) { return a.AiWorker_HasError__c; } }' },
    HelperTest: { Id: '01p6', Name: 'HelperTest', Body: '@isTest private class HelperTest { static void t() { a.AiWorker_HasError__c = true; } }' },
  };
  const asked = [];
  const runner = {
    async query(soql) {
      if (/FROM EntityDefinition/.test(soql)) return [{ DurableId: 'Account' }];
      if (/FROM ApexTrigger/.test(soql)) return [{ Id: '01q1', Name: 'AccT', Status: 'Active', Body: 'trigger AccT on Account (before update) { new AccountTriggerHandler().run(); }' }];
      if (/FROM ApexClass WHERE Name IN/.test(soql)) {
        asked.push(soql);
        const names = [...soql.matchAll(/'(\w+)'/g)].map((m) => m[1].toLowerCase());
        return Object.values(classes).filter((c) => names.includes(c.Name.toLowerCase()));
      }
      if (/FROM ApexClass WHERE Id IN/.test(soql)) return [classes.BatchJob, classes.Reader, classes.HelperTest].filter((c) => soql.includes(c.Id));
      return [];
    },
    async tooling(soql) {
      if (/FROM CustomField/.test(soql)) { assert.match(soql, /DeveloperName = 'AiWorker_HasError'/); return [{ Id: '00N1' }]; }
      if (/FROM MetadataComponentDependency/.test(soql)) {
        assert.match(soql, /RefMetadataComponentId = '00N1'/);
        return ['01p2', '01p4', '01p5', '01p6'].map((id) => ({ MetadataComponentId: id }));
      }
      return [];
    },
    toolingRecord: async () => ({}),
    describeGlobal: async () => [],
    describe: async () => ({ fields: [] }),
  };
  const res = await loadFieldWriters(runner, { sobject: 'Account', field: { name: 'AiWorker_HasError__c', label: 'Has Error', type: 'boolean', custom: true } });
  assert.deepEqual(res.triggers, []);
  const byName = Object.fromEntries(res.apex.classes.map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(byName).sort(), ['AccountHelper', 'BatchJob']);
  assert.deepEqual(byName.AccountHelper.path, ['AccT', 'AccountTriggerHandler', 'AccountHelper']);
  assert.equal(byName.AccountHelper.viaTrigger, true);
  assert.equal(byName.AccountHelper.assigns, true);
  assert.deepEqual(byName.AccountHelper.lines.map((l) => l.n), [3]);
  assert.equal(byName.BatchJob.viaTrigger, false);
  assert.equal(byName.BatchJob.assigns, true);
  assert.equal(res.apex.scanned, 5);
  assert.equal(res.apex.tests, 1);
  assert.equal(res.apex.readers, 1);
  assert.equal(writerCount(res), 2);
  assert.equal(asked.length, 3); // trigger → handler → helper (helper's List<Account> yields one last empty lookup)
  assert.deepEqual(res.warnings, []);
});

test('loadFieldWriters: bağımlılık API hatası sınıf taramasını düşürmez', async () => {
  const runner = {
    async query(soql) {
      if (/FROM ApexTrigger/.test(soql)) return [{ Id: '01q1', Name: 'AccT', Status: 'Active', Body: 'AccountHelper.go();' }];
      if (/FROM ApexClass WHERE Name IN/.test(soql)) return [{ Id: '01p2', Name: 'AccountHelper', Body: 'a.Flag__c = 1;' }];
      return [];
    },
    async tooling(soql) { if (/MetadataComponentDependency|CustomField/.test(soql)) throw new Error('beta kapalı'); return []; },
    toolingRecord: async () => ({}), describeGlobal: async () => [], describe: async () => ({ fields: [] }),
  };
  const res = await loadFieldWriters(runner, { sobject: 'Account', field: { name: 'Flag__c', label: 'Flag', type: 'double', custom: true } });
  assert.equal(res.apex.classes.length, 1);
  assert.match(res.apex.refError, /beta/);
});
