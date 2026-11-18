import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailAlertCalls, joinAlerts, alertLinks, flowEmailAlerts } from '../src/lib/flowEmailAlerts.js';

const META = {
  actionCalls: [
    { name: 'Send_Welcome', label: 'Hoş geldin e-postası', actionName: 'Account.Welcome_Alert', actionType: 'emailAlert' },
    { name: 'Post', label: 'Chatter', actionName: 'chatterPost', actionType: 'chatterPost' },
    { name: 'Notify_Owner', label: 'Sahibe bildir', actionName: 'Case.acme__Owner_Alert', actionType: 'emailAlert' },
    { name: 'Missing', label: 'Silinmiş alert', actionName: 'Lead.Gone', actionType: 'emailAlert' },
  ],
};
const ALERTS = [
  { Id: '01WA00000000001AAA', DeveloperName: 'Welcome_Alert', NamespacePrefix: null, EntityDefinition: { QualifiedApiName: 'Account' }, TemplateId: '00XA00000000001AAA', Description: 'Yeni müşteri' },
  { Id: '01WA00000000002AAA', DeveloperName: 'Owner_Alert', NamespacePrefix: 'acme', EntityDefinition: { QualifiedApiName: 'Case' }, TemplateId: '00XA00000000002', Description: null },
  // Same name on another object must not match.
  { Id: '01WA00000000003AAA', DeveloperName: 'Welcome_Alert', NamespacePrefix: null, EntityDefinition: { QualifiedApiName: 'Contact' }, TemplateId: '00XA00000000009AAA' },
];
const TEMPLATES = [
  { Id: '00XA00000000001AAA', Name: 'Hoş Geldin', DeveloperName: 'Welcome', FolderName: 'Satış', UiType: 'Aloha' },
  { Id: '00XA00000000002AAA', Name: 'Sahip Bildirimi', DeveloperName: 'Owner_Notice', FolderName: null, UiType: 'SFX' },
];

test('emailAlertCalls keeps only email alert actions and splits object/name', () => {
  const calls = emailAlertCalls(META);
  assert.deepEqual(calls.map((c) => [c.element, c.object, c.alert]), [['Send_Welcome', 'Account', 'Welcome_Alert'], ['Notify_Owner', 'Case', 'acme__Owner_Alert'], ['Missing', 'Lead', 'Gone']]);
  assert.deepEqual(emailAlertCalls({}), []);
});

test('joinAlerts matches alert by object + name and finds its template', () => {
  const out = joinAlerts(emailAlertCalls(META), ALERTS, TEMPLATES);
  assert.equal(out[0].alertId, '01WA00000000001AAA');
  assert.equal(out[0].template.name, 'Hoş Geldin');
  assert.equal(out[0].links.template, '/lightning/setup/CommunicationTemplatesEmail/page?address=%2F00XA00000000001AAA');
  assert.equal(out[0].links.alert, '/lightning/setup/WorkflowEmails/page?address=%2F01WA00000000001AAA');
  // Namespaced alert, 15-char TemplateId, Lightning template.
  assert.equal(out[1].template.name, 'Sahip Bildirimi');
  assert.equal(out[1].links.template, '/lightning/r/EmailTemplate/00XA00000000002AAA/view');
  assert.equal(out[2].alertId, null);
  assert.deepEqual(out[2].links, { alert: null, template: null });
});

test('alertLinks never builds links from bad ids', () => {
  assert.deepEqual(alertLinks({ alertId: 'javascript:x', template: { id: '"><x', lightning: false } }), { alert: null, template: null });
});

test('flowEmailAlerts resolves a definition id and queries alerts and templates', async () => {
  const calls = [];
  const client = {
    getDefinition: async () => ({ LatestVersionId: '301A00000000001', ActiveVersionId: null }),
    getFlowMetadata: async (id) => { calls.push(`meta ${id}`); return META; },
    toolingQuery: async (soql) => { calls.push(soql); return ALERTS; },
    query: async (soql) => { calls.push(soql); return TEMPLATES; },
  };
  const out = await flowEmailAlerts(client, '300A00000000001');
  assert.equal(calls[0], 'meta 301A00000000001');
  assert.match(calls[1], /FROM WorkflowAlert WHERE DeveloperName IN \('Welcome_Alert','Owner_Alert','Gone'\)/);
  assert.match(calls[2], /FROM EmailTemplate WHERE Id IN/);
  assert.equal(out.length, 3);
  const none = await flowEmailAlerts({ ...client, getFlowMetadata: async () => ({ actionCalls: [] }) }, '301A00000000001');
  assert.deepEqual(none, []);
});
