import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flexipageKeyFromTag, matchFlexiPage, componentTree, flattenTree, prettyComponent, labelFromComponentId } from '../src/content/pageInfo.js';

// Shape taken from a real FlexiPage (devOrg1 Account_Record_Page_Sheet).
const META = {
  flexiPageRegions: [
    { name: 'detailTabContent', type: 'Facet', itemInstances: [{ componentInstance: { componentName: 'force:detailPanel', identifier: 'force_detailPanel' } }] },
    { name: 'sheetTabContent', type: 'Facet', itemInstances: [{ componentInstance: { componentName: 'c:sheetRecordEmbed', identifier: 'c_sheetRecordEmbed', componentInstanceProperties: [{ name: 'title', value: 'Contacts' }], visibilityRule: { criteria: [] } } }] },
    { name: 'main', type: 'Region', itemInstances: [
      { componentInstance: { componentName: 'force:highlightsPanel', identifier: 'force_highlightsPanel' } },
      { componentInstance: { componentName: 'flexipage:tabset', identifier: 'flexipage_tabset', componentInstanceProperties: [{ name: 'tabs', value: 'tabs' }] } },
      { fieldInstance: { fieldItem: 'Record.Industry', identifier: 'RecordIndustryField' } },
    ] },
    { name: 'tabs', type: 'Facet', itemInstances: [
      { componentInstance: { componentName: 'flexipage:tab', identifier: 'detailTab', componentInstanceProperties: [{ name: 'body', value: 'detailTabContent' }, { name: 'title', value: 'Standard.Tab.details' }] } },
      { componentInstance: { componentName: 'flexipage:tab', identifier: 'sheetTab', componentInstanceProperties: [{ name: 'body', value: 'sheetTabContent' }, { name: 'title', value: 'Contacts sheet' }] } },
    ] },
  ],
};

test('flexipageKeyFromTag strips the object suffix and generated tail', () => {
  assert.equal(flexipageKeyFromTag('forcegenerated-flexipage_account_record_page_sheet_account__view_js___lmt___1791551391000', 'Account'), 'account_record_page_sheet');
  assert.equal(flexipageKeyFromTag('FORCEGENERATED-FLEXIPAGE_INVOICE_PAGE_INVOICE__C__VIEW_JS', 'Invoice__c'), 'invoice_page');
  assert.equal(flexipageKeyFromTag('records-record-layout', 'Account'), null);
});

test('matchFlexiPage compares developer names case-insensitively, with namespaces', () => {
  const pages = [{ DeveloperName: 'Account_Record_Page_Sheet' }, { DeveloperName: 'Page', NamespacePrefix: 'ns' }];
  assert.equal(matchFlexiPage(pages, 'account_record_page_sheet'), pages[0]);
  assert.equal(matchFlexiPage(pages, 'ns__page'), pages[1]);
  assert.equal(matchFlexiPage(pages, 'nope'), null);
});

test('componentTree nests facets under the components that use them', () => {
  const tree = componentTree(META);
  assert.deepEqual(tree.map((r) => r.name), ['main']);
  const [highlights, tabset, field] = tree[0].items;
  assert.equal(highlights.label, 'Highlights Panel');
  assert.equal(field.kind, 'field');
  assert.equal(field.name, 'Industry');
  assert.equal(tabset.children[0].prop, 'tabs');
  const [details, sheet] = tabset.children[0].items;
  assert.equal(details.title, 'Details');
  assert.equal(details.children[0].items[0].identifier, 'force_detailPanel');
  const embed = sheet.children[0].items[0];
  assert.equal(embed.custom, true);
  assert.equal(embed.hasRule, true);
  assert.equal(embed.title, 'Contacts');
  assert.equal(flattenTree(tree).length, 7);
});

test('prettyComponent', () => {
  assert.equal(prettyComponent('c:sheetRecordEmbed'), 'Sheet Record Embed');
  assert.equal(prettyComponent('force:relatedListSingleContainer'), 'Related List – Single');
});

test('labelFromComponentId turns DOM ids into readable names', () => {
  assert.equal(labelFromComponentId('force_highlightsPanel'), 'Highlights Panel');
  assert.equal(labelFromComponentId('flexipage_tabset'), 'Tabs');
  assert.equal(labelFromComponentId('c_sheetRecordEmbed'), 'Sheet Record Embed');
  assert.equal(labelFromComponentId('odd id'), 'odd id');
});

import { describeRule, evaluateRule, ruleOperand } from '../src/content/pageInfo.js';

test('componentTree keeps the visibility rule on the node', () => {
  const embed = componentTree(META)[0].items[1].children[0].items[1].children[0].items[0];
  assert.deepEqual(embed.rule, { criteria: [] });
});

const RULE = {
  booleanFilter: null,
  criteria: [
    { leftValue: '{!Record.Status}', operator: 'EQUAL', rightValue: 'Closed' },
    { leftValue: '{!Record.Amount__c}', operator: 'GT', rightValue: '1000' },
    { leftValue: '{!$User.Profile.Name}', operator: 'NE', rightValue: 'System Administrator' },
  ],
};

test('ruleOperand and describeRule give readable conditions', () => {
  assert.deepEqual(ruleOperand('{!$Permission.CustomPermission.Can_Approve}'), { raw: '$Permission.CustomPermission.Can_Approve', scope: 'Özel yetki', path: 'Can_Approve' });
  const d = describeRule(RULE);
  assert.equal(d.logic, 'Tüm koşullar sağlanmalı (VE)');
  assert.deepEqual(d.conditions.map((c) => [c.n, c.left.scope, c.left.path, c.operator, c.right]), [
    [1, 'Kayıt', 'Status', 'eşittir', 'Closed'], [2, 'Kayıt', 'Amount__c', 'büyüktür', '1000'], [3, 'Kullanıcı', 'Profile.Name', 'eşit değil', 'System Administrator'],
  ]);
  assert.equal(describeRule({ booleanFilter: '1 OR 2', criteria: [{}, {}] }).logic, 'Koşullardan biri yeterli (VEYA)');
  assert.equal(describeRule({ booleanFilter: '(1 AND 2) OR NOT 3', criteria: [] }).logic, 'Özel mantık: (1 VE 2) VEYA DEĞİL 3');
  assert.equal(describeRule({ criteria: [{ leftValue: '{!$Client.formFactor}', operator: 'EQUAL', rightValue: 'Large' }] }).conditions[0].right, 'Masaüstü');
});

test('evaluateRule: known record conditions decide, unknown ones stay unknown', () => {
  const closedBig = { Status: 'closed', Amount__c: 5000 };
  // AND with a false condition is false even when another is unknown.
  assert.equal(evaluateRule(RULE, { record: { Status: 'New', Amount__c: 5000 } }).visible, false);
  // All known ones true + one unknown → unknown.
  const r = evaluateRule(RULE, { record: closedBig });
  assert.equal(r.visible, null);
  assert.deepEqual(r.results.map((x) => x.result), [true, true, null]);
  assert.equal(r.results[0].actual, 'closed');
  assert.equal(evaluateRule({ ...RULE, booleanFilter: '1 OR 3' }, { record: closedBig }).visible, true);
  assert.equal(evaluateRule({ booleanFilter: 'NOT 1', criteria: [RULE.criteria[0]] }, { record: closedBig }).visible, false);
  assert.equal(evaluateRule({ criteria: [{ leftValue: '{!$Client.formFactor}', operator: 'EQUAL', rightValue: 'Large' }] }, { formFactor: 'Large' }).visible, true);
  // A blank value can't be ordered, and related-record fields aren't loaded: both unknown.
  assert.equal(evaluateRule({ criteria: [{ leftValue: '{!Record.Amount__c}', operator: 'GT', rightValue: '1' }] }, { record: { Amount__c: null } }).visible, null);
  assert.equal(evaluateRule({ criteria: [{ leftValue: '{!Record.Account.Industry}', operator: 'EQUAL', rightValue: 'x' }] }, { record: closedBig }).visible, null);
});
