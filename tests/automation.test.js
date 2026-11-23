import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlan, planCount, normalizeTriggers, normalizeFlows, normalizeWorkflow, normalizeProcesses, normalizeValidation,
  normalizeDuplicate, normalizeRules, flowCriteria, compareFlowOrder, loadAutomation, apiRunner, isFlowVersionId,
} from '../src/lib/automation.js';
import { soqlContext, rank, fieldCandidates, valueCandidates, keywordCandidates, resolvePath, childObject, maskStrings } from '../src/lib/soqlComplete.js';

// --- Fixtures ---------------------------------------------------------------

const trig = (name, usage, status = 'Active') => ({
  Id: `01q${name}`, Name: name, Status: status, NamespacePrefix: null,
  UsageBeforeInsert: usage.includes('bi'), UsageAfterInsert: usage.includes('ai'), UsageBeforeUpdate: usage.includes('bu'),
  UsageAfterUpdate: usage.includes('au'), UsageBeforeDelete: usage.includes('bd'), UsageAfterDelete: usage.includes('ad'),
  UsageAfterUndelete: usage.includes('ud'),
});
const flow = (api, triggerType, recordTriggerType, extra = {}) => ({
  DurableId: `300${api}`, ApiName: api, Label: api.replace(/_/g, ' '), TriggerType: triggerType, RecordTriggerType: recordTriggerType,
  IsActive: true, TriggerOrder: null, HasAsyncAfterCommitPath: false, ActiveVersionId: '301000000000001AAA', LatestVersionId: '301000000000001AAA',
  NamespacePrefix: null, ...extra,
});

function sources() {
  return {
    triggers: normalizeTriggers([trig('AccTrigger', 'bi ai bu au bd ad ud'), trig('AccAfter', 'ai au'), trig('OldTrigger', 'bi', 'Inactive')]),
    flows: normalizeFlows([
      flow('Before_B', 'RecordBeforeSave', 'CreateAndUpdate', { TriggerOrder: 20 }),
      flow('Before_A', 'RecordBeforeSave', 'Create', { TriggerOrder: 10 }),
      flow('After_NoOrder', 'RecordAfterSave', 'Update'),
      flow('After_Late', 'RecordAfterSave', 'CreateAndUpdate', { TriggerOrder: 1500 }),
      flow('After_Early', 'RecordAfterSave', 'CreateAndUpdate', { TriggerOrder: 5, HasAsyncAfterCommitPath: true }),
      flow('Del_Flow', 'RecordBeforeDelete', 'Delete'),
      flow('Inactive_Flow', 'RecordAfterSave', 'Create', { IsActive: false }),
    ]),
    validation: normalizeValidation([{ Id: '03d1', ValidationName: 'Need_Name', Active: true }, { Id: '03d2', ValidationName: 'Off', Active: false }], 'Account'),
    duplicate: normalizeDuplicate([{ Id: '0Bm1', MasterLabel: 'Std Dup', IsActive: true }]),
    workflow: normalizeWorkflow([{ Id: '01Q1', Name: 'WF_Create' }, { Id: '01Q2', Name: 'WF_All' }], {
      '01Q1': { active: true, triggerType: 'onCreateOnly', criteriaItems: [{ field: 'Account.Type', operation: 'equals', value: 'Prospect' }] },
      '01Q2': { active: true, triggerType: 'onAllChanges', formula: 'ISCHANGED(Name)' },
    }),
    process: [],
  };
}

const ids = (plan) => plan.steps.map((s) => s.id);
const names = (plan, step) => plan.steps.find((s) => s.id === step)?.items.map((i) => i.name);

// --- Ordering ---------------------------------------------------------------

test('insert plan follows the order of execution', () => {
  const plan = buildPlan('Account', 'insert', sources());
  assert.deepEqual(ids(plan), ['load', 'beforeSaveFlow', 'beforeTrigger', 'validation', 'duplicate', 'save', 'afterTrigger',
    'workflow', 'process', 'afterSaveFlow', 'rollup', 'sharing', 'commit', 'async']);
  assert.deepEqual(names(plan, 'beforeSaveFlow'), ['Before A', 'Before B']);
  assert.deepEqual(names(plan, 'beforeTrigger'), ['AccTrigger']);
  assert.deepEqual(names(plan, 'afterTrigger'), ['AccAfter', 'AccTrigger']);
  assert.deepEqual(names(plan, 'afterSaveFlow'), ['After Early', 'After Late']);
  assert.deepEqual(names(plan, 'validation'), ['Need_Name']);
  assert.deepEqual(names(plan, 'workflow'), ['WF_All', 'WF_Create']);
  assert.deepEqual(names(plan, 'async'), ['After Early → Async path']);
});

test('update plan: create-only items drop out, trigger order bands respected', () => {
  const plan = buildPlan('Account', 'update', sources());
  assert.deepEqual(names(plan, 'beforeSaveFlow'), ['Before B']);
  assert.deepEqual(names(plan, 'afterSaveFlow'), ['After Early', 'After NoOrder', 'After Late']);
  assert.deepEqual(names(plan, 'workflow'), ['WF_All']);
});

test('delete and undelete plans', () => {
  const del = buildPlan('Account', 'delete', sources());
  assert.deepEqual(ids(del), ['beforeDeleteFlow', 'beforeTrigger', 'save', 'afterTrigger', 'rollup', 'commit', 'async']);
  assert.deepEqual(names(del, 'beforeDeleteFlow'), ['Del Flow']);
  const und = buildPlan('Account', 'undelete', sources());
  assert.deepEqual(ids(und), ['save', 'afterTrigger', 'rollup', 'commit', 'async']);
  assert.deepEqual(names(und, 'afterTrigger'), ['AccTrigger']);
});

test('inactive items hidden by default and counted', () => {
  const s = sources();
  const plan = buildPlan('Account', 'insert', s);
  assert.equal(plan.steps.find((x) => x.id === 'validation').hidden, 1);
  assert.equal(plan.steps.find((x) => x.id === 'beforeTrigger').hidden, 1);
  const all = buildPlan('Account', 'insert', s, { showInactive: true });
  assert.deepEqual(names(all, 'validation'), ['Need_Name', 'Off']);
  assert.ok(names(all, 'afterSaveFlow').includes('Inactive Flow'));
  assert.equal(planCount(plan), 11);
});

test('object-specific steps only for Case / Lead', () => {
  const lead = buildPlan('Lead', 'insert', { assignment: normalizeRules('assignment', [{ Id: '01Q', Name: 'Standard', Active: true }], 'Lead') });
  assert.ok(ids(lead).includes('assignment') && ids(lead).includes('autoResponse') && !ids(lead).includes('escalation'));
  assert.match(lead.steps.find((s) => s.id === 'assignment').items[0].links[0].setup, /LeadRules/);
  const kase = buildPlan('Case', 'update', {});
  assert.ok(ids(kase).includes('escalation') && ids(kase).includes('entitlement') && !ids(kase).includes('autoResponse'));
  assert.equal(kase.steps.find((s) => s.id === 'validation').unavailable, true);
  assert.ok(!ids(buildPlan('Account', 'insert', {}, { showSystem: false })).includes('commit'));
});

test('flow trigger order: 1-1000, then unordered, then 1001-2000', () => {
  const list = [{ order: 1500, apiName: 'c' }, { order: null, apiName: 'b' }, { order: null, apiName: 'a' }, { order: 3, apiName: 'z' }];
  assert.deepEqual(list.sort(compareFlowOrder).map((f) => f.apiName), ['z', 'a', 'b', 'c']);
});

// --- Normalisation ----------------------------------------------------------

test('flows: criteria, scheduled paths, links, managed pseudo ids', () => {
  const [f] = normalizeFlows([flow('F', 'RecordAfterSave', 'Update')], {
    '300F': { start: {
      filterLogic: '1 OR 2', doesRequireRecordChangedToMeetCriteria: true,
      filters: [{ field: 'Status', operator: 'EqualTo', value: { stringValue: 'Closed' } }, { field: 'Amount', operator: 'GreaterThan', value: { numberValue: 100 } }],
      scheduledPaths: [{ label: '3 gün', pathType: null, offsetNumber: 3, offsetUnit: 'Days', timeSource: 'RecordTriggerEvent' }],
    } },
  });
  assert.equal(f.criteria, "(Status = 'Closed') VEYA (Amount > 100)");
  assert.equal(f.onlyWhenChanged, true);
  assert.deepEqual(f.scheduled, [{ label: '3 gün', async: false, when: 'tetiklenme 3 gün sonrası' }]);
  assert.match(f.links[0].setup, /flowBuilder\.app\?flowId=301/);
  assert.deepEqual(f.links[1], { label: 'Flow\'lar', route: 'flows', params: { q: 'F' } });
  const [m] = normalizeFlows([flow('M', 'RecordAfterSave', 'Update', { ActiveVersionId: 'ns__M-1', LatestVersionId: 'ns__M-1', NamespacePrefix: 'ns' })]);
  assert.equal(m.versionId, null);
  assert.equal(m.managed, true);
  assert.equal(m.links.length, 1);
  assert.equal(isFlowVersionId('301gK00001qUTm6QAG'), true);
  assert.equal(isFlowVersionId('ns__M-1'), false);
  assert.equal(flowCriteria({ filterFormula: 'ISCHANGED({!$Record.Name})' }), 'ISCHANGED({!$Record.Name})');
  assert.equal(flowCriteria({}), '');
});

test('workflow without metadata has unknown active state and stays visible', () => {
  const [w] = normalizeWorkflow([{ Id: '01Q9', Name: 'X' }]);
  assert.equal(w.active, null);
  assert.deepEqual(names(buildPlan('Account', 'update', { workflow: [w] }), 'workflow'), ['X']);
  const [c] = normalizeWorkflow([{ Id: '01Q8', Name: 'Y' }], { '01Q8': { active: false, triggerType: 'onCreateOrTriggeringUpdate', booleanFilter: '1 AND 2',
    criteriaItems: [{ field: 'A.B', operation: 'equals', value: '1' }, { field: 'A.C', operation: 'notEqual', value: '2' }] } });
  assert.equal(c.criteria, '(A.B = 1) VE (A.C ≠ 2)');
  assert.equal(c.onlyWhenChanged, true);
});

test('process builder: object from processMetadataValues', () => {
  const rows = [flow('PB_Acc', null, null, { ProcessType: 'Workflow' }), flow('PB_Opp', null, null, { ProcessType: 'Workflow' })];
  const meta = {
    '300PB_Acc': { processMetadataValues: [{ name: 'ObjectType', value: { stringValue: 'Account' } }, { name: 'TriggerType', value: { stringValue: 'onCreateOnly' } }] },
    '300PB_Opp': { processMetadataValues: [{ name: 'ObjectType', value: { stringValue: 'Opportunity' } }] },
  };
  const out = normalizeProcesses(rows, meta, 'account');
  assert.deepEqual(out.map((p) => [p.apiName, p.events]), [['PB_Acc', ['insert']]]);
});

test('loader: one failing source does not hide others; panel runner lacks tooling', async () => {
  const calls = [];
  const api = async (method, soql) => {
    calls.push(soql);
    if (/FROM ApexTrigger/.test(soql)) return [trig('T', 'bi')];
    if (/FROM DuplicateRule/.test(soql)) throw new Error('boom');
    if (/FROM EntityDefinition/.test(soql)) return [{ DurableId: '01Ixx' }];
    return [];
  };
  const res = await loadAutomation(apiRunner(api), 'Book__c');
  assert.equal(res.sources.triggers.length, 1);
  assert.equal(res.sources.duplicate, undefined);
  assert.deepEqual(res.warnings.map((w) => w.source).sort(), ['duplicate', 'validation', 'workflow']);
  assert.ok(calls.some((q) => /TableEnumOrId IN \('Book__c', '01Ixx'\)/.test(q)));
  assert.deepEqual(res.warnings.filter((w) => w.toolingOnly).map((w) => w.source).sort(), ['validation', 'workflow']);
  const plan = buildPlan('Book__c', 'insert', res.sources);
  assert.equal(plan.steps.find((s) => s.id === 'duplicate').unavailable, true);
});

test('loader: Process Builder object needs tooling metadata (panel gets a tooling-only note)', async () => {
  const api = async (method, soql) => (/ProcessType = 'Workflow'/.test(soql) ? [flow('PB', null, null, { ProcessType: 'Workflow' })] : []);
  const res = await loadAutomation(apiRunner(api), 'Account');
  const pb = res.warnings.find((w) => w.source === 'process');
  assert.equal(pb.toolingOnly, true);
  assert.equal(res.sources.process, undefined);
  assert.equal(buildPlan('Account', 'update', res.sources).steps.find((s) => s.id === 'process').unavailable, true);
});

test('loader with tooling runner fetches workflow + flow metadata', async () => {
  const runner = {
    query: async (soql) => {
      if (/FROM FlowDefinitionView\s+WHERE TriggerObjectOrEventId/.test(soql)) return [flow('F1', 'RecordBeforeSave', 'Create')];
      if (/ProcessType = 'Workflow'/.test(soql)) return [];
      return [];
    },
    tooling: async (soql) => (/FROM WorkflowRule/.test(soql) ? [{ Id: '01Q1', Name: 'W' }] : []),
    toolingRecord: async (type, id) => (type === 'WorkflowRule'
      ? { Metadata: { active: false, triggerType: 'onAllChanges' } }
      : { Metadata: { start: { filters: [{ field: 'Name', operator: 'IsNull', value: { booleanValue: false } }], filterLogic: 'and' } } }),
  };
  const res = await loadAutomation(runner, "O'Brien");
  assert.deepEqual(res.warnings, []);
  assert.equal(res.sources.workflow[0].active, false);
  assert.equal(res.sources.flows[0].criteria, 'Name boş mu FALSE');
});

// --- SOQL autocomplete ------------------------------------------------------

const at = (src) => {
  const caret = src.indexOf('|');
  return soqlContext(src.replace('|', ''), caret);
};

test('context: object after FROM', () => {
  const c = at('SELECT Id FROM Acc|');
  assert.equal(c.kind, 'object');
  assert.equal(c.prefix, 'Acc');
  assert.equal(c.start, 15);
  assert.equal(at('SELECT Id FROM |').kind, 'object');
  assert.equal(at('SELECT Id FROM Account |').kind, 'keyword');
});

test('context: fields in SELECT / WHERE / ORDER BY / GROUP BY with the FROM object after the caret', () => {
  const c = at('SELECT Id, Na| FROM Account');
  assert.deepEqual([c.kind, c.clause, c.prefix, c.object], ['field', 'select', 'Na', 'Account']);
  assert.equal(at('SELECT Id FROM Account WHERE Ty|').clause, 'where');
  assert.equal(at('SELECT Id FROM Account ORDER BY Cre|').clause, 'orderby');
  assert.equal(at('SELECT Type, COUNT(Id) FROM Account GROUP BY Ty|').clause, 'groupby');
  assert.equal(at('SEL|').kind, 'keyword');
  assert.equal(at('SELECT Id FROM Account LIMIT 1|').kind, 'keyword');
});

test('context: relationship traversal', () => {
  const c = at('SELECT Account.Owner.Na| FROM Contact');
  assert.deepEqual([c.kind, c.path, c.prefix, c.object], ['field', ['Account', 'Owner'], 'Na', 'Contact']);
  const d = at('SELECT Owner.| FROM Account');
  assert.deepEqual([d.path, d.prefix], [['Owner'], '']);
});

test('context: picklist value after Field = \' and inside IN lists', () => {
  const c = at("SELECT Id FROM Account WHERE Type = 'Cust|' LIMIT 5");
  assert.deepEqual([c.kind, c.field, c.quoted, c.prefix, c.object], ['value', 'Type', true, 'Cust', 'Account']);
  assert.equal(c.end, c.start + 4);
  const d = at("SELECT Id FROM Account WHERE Industry IN ('Banking', '|')");
  assert.deepEqual([d.kind, d.field, d.prefix], ['value', 'Industry', '']);
  const e = at('SELECT Id FROM Account WHERE IsDeleted = |');
  assert.deepEqual([e.kind, e.field, e.quoted], ['value', 'IsDeleted', false]);
  assert.equal(at("SELECT Id FROM Account WHERE Name = 'x' AND Ty|").kind, 'field');
  assert.equal(at("SELECT Id FROM Account WHERE Name = 'it''s FROM x' AND Ty|").object, 'Account');
});

test('context: sub-queries resolve their own level', () => {
  const c = at('SELECT Id, (SELECT La| FROM Contacts) FROM Account');
  assert.deepEqual([c.kind, c.object, c.parentObject, c.subquery], ['field', 'Contacts', 'Account', true]);
  const d = at('SELECT Id, (SELECT Id FROM Con|) FROM Account');
  assert.deepEqual([d.kind, d.parentObject], ['object', 'Account']);
  assert.equal(at('SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Contact) AND Na|').object, 'Account');
  assert.equal(at('SELECT COUNT(Id) FROM Account WHERE Na|').object, 'Account');
});

test('maskStrings keeps offsets and reports open quote', () => {
  assert.deepEqual(maskStrings("a = 'b\\'c' AND d = 'e"), { text: "a = '    ' AND d = ' ", open: 19 });
});

test('rank: prefix before word part before substring, Turkish-safe', () => {
  const c = [{ value: 'CreatedDate', label: 'Oluşturma' }, { value: 'LastModifiedDate', label: 'Son Değişiklik' }, { value: 'Date__c', label: 'Tarih' },
    { value: 'Industry', label: 'Sektör' }, { value: 'IsDeleted', label: 'Silindi' }];
  assert.deepEqual(rank(c, 'date').map((x) => x.value), ['Date__c', 'CreatedDate', 'LastModifiedDate']);
  assert.deepEqual(rank(c, 'INDUS').map((x) => x.value), ['Industry']); // 'I' folds to 'i', not 'ı'
  assert.deepEqual(rank(c, 'ISDEL').map((x) => x.value), ['IsDeleted']);
  assert.deepEqual(rank(c, 'sektör').map((x) => x.value), ['Industry']);
  assert.equal(rank(c, '').length, 5);
});

test('candidates: fields, relationships, child relationships, values, keywords', () => {
  const describe = {
    fields: [
      { name: 'OwnerId', label: 'Owner ID', type: 'reference', relationshipName: 'Owner', referenceTo: ['User'] },
      { name: 'Type', label: 'Type', type: 'picklist', picklistValues: [{ value: 'Customer', label: 'Müşteri', active: true }, { value: 'Old', label: 'Old', active: false }] },
      { name: 'IsDeleted', label: 'Deleted', type: 'boolean' },
    ],
    childRelationships: [{ relationshipName: 'Contacts', childSObject: 'Contact' }, { relationshipName: null, childSObject: 'X' }],
  };
  const f = fieldCandidates(describe);
  assert.deepEqual(f.map((x) => x.value), ['OwnerId', 'Owner', 'Type', 'IsDeleted', 'Contacts']);
  assert.equal(f[1].insert, 'Owner.');
  assert.equal(fieldCandidates(describe, { clause: 'where' }).some((x) => x.kind === 'child'), false);
  assert.deepEqual(valueCandidates(describe.fields[1], true).map((x) => x.insert), ['Customer']);
  assert.deepEqual(valueCandidates(describe.fields[1], false).map((x) => x.insert), ["'Customer'"]);
  assert.deepEqual(valueCandidates(describe.fields[2], false).map((x) => x.value), ['TRUE', 'FALSE']);
  assert.ok(keywordCandidates({ clause: 'orderby' }).some((k) => k.value === 'DESC'));
  assert.equal(childObject(describe, 'contacts'), 'Contact');
});

test('resolvePath follows relationshipName/referenceTo', async () => {
  const d = {
    Contact: { fields: [{ name: 'AccountId', type: 'reference', relationshipName: 'Account', referenceTo: ['Account'] }] },
    Account: { fields: [{ name: 'OwnerId', type: 'reference', relationshipName: 'Owner', referenceTo: ['User'] }] },
  };
  const describeOf = async (o) => d[o];
  assert.equal(await resolvePath(describeOf, 'Contact', ['account', 'Owner']), 'User');
  assert.equal(await resolvePath(describeOf, 'Contact', ['Nope']), null);
  assert.equal(await resolvePath(describeOf, 'Contact', []), 'Contact');
});
