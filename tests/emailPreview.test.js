import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMergeFields, uniqueTokens, relationTo, contextFor, resolvePath, recordQueries, getPath, formatMergeValue,
  mergeValues, fillSegments, fillText, fillHtml, htmlToText, previewDocument, templateBodies, candidateObjects,
  recordSearchQuery, escapeHtml, toTemplateItem, templateKind, mergeRows,
} from '../src/lib/emailPreview.js';

test('mergeRows deep-merges chunked rows', () => {
  const m = mergeRows(
    { attributes: { type: 'Case' }, Id: '1', Contact: { attributes: {}, FirstName: 'A' }, Account: null },
    { Id: '1', Contact: { Email: 'e' }, Account: { Name: 'X' }, Subject: 's' }, null);
  assert.deepEqual(m, { Id: '1', Contact: { FirstName: 'A', Email: 'e' }, Account: { Name: 'X' }, Subject: 's' });
});

const F = (name, type = 'string', extra = {}) => ({ name, type, filterable: true, ...extra });
const REF = (name, rel, to) => F(name, 'reference', { relationshipName: rel, referenceTo: [].concat(to) });

const DESCRIBES = {
  Case: { name: 'Case', fields: [F('Id', 'id'), F('CaseNumber', 'string', { nameField: true }), F('Subject'), F('Description', 'textarea'),
    REF('ContactId', 'Contact', 'Contact'), REF('AccountId', 'Account', 'Account'), REF('OwnerId', 'Owner', ['User', 'Group']),
    REF('CreatedById', 'CreatedBy', 'User'), F('IsEscalated', 'boolean'), F('ClosedDate', 'datetime')] },
  Contact: { name: 'Contact', fields: [F('Id', 'id'), F('Name', 'string', { nameField: true }), F('FirstName'), F('LastName'), F('Email', 'email'),
    REF('AccountId', 'Account', 'Account'), REF('OwnerId', 'Owner', 'User')] },
  Account: { name: 'Account', fields: [F('Id', 'id'), F('Name', 'string', { nameField: true }), REF('OwnerId', 'Owner', 'User'), F('AnnualRevenue', 'currency'),
    F('My_Date__c', 'date'), F('BillingAddress', 'address')] },
  User: { name: 'User', fields: [F('Id', 'id'), F('Name', 'string', { nameField: true }), F('FirstName'), F('Email', 'email'), F('Title'), F('Phone', 'phone')] },
  Organization: { name: 'Organization', fields: [F('Id', 'id'), F('Name', 'string', { nameField: true })] },
};
const get = (n) => DESCRIBES[n];

test('parseMergeFields: classic, lightning, formula, global, invalid', () => {
  const toks = parseMergeFields('Hi {!Contact.FirstName}, {{{ Recipient.Name }}} {!DATETIMEVALUE(Case.ClosedDate)} {!$Label.X} {!} {!Case}');
  assert.deepEqual(toks.map((t) => [t.syntax, t.kind]), [
    ['classic', 'field'], ['lightning', 'field'], ['classic', 'formula'], ['classic', 'global'], ['classic', 'invalid'], ['classic', 'invalid']]);
  assert.equal(toks[0].root, 'Contact');
  assert.deepEqual(toks[0].path, ['FirstName']);
  assert.equal(toks[1].expr, 'Recipient.Name');
  assert.deepEqual(toks[2].refs, ['Case.ClosedDate']);
  assert.equal(toks[0].index, 3);
  assert.deepEqual(parseMergeFields(null), []);
});

test('uniqueTokens dedupes across subject/body and keeps syntax apart', () => {
  const u = uniqueTokens('{!Case.Subject}', '{!Case.Subject} {{{Case.Subject}}}');
  assert.equal(u.length, 2);
});

test('relationTo prefers <Target>Id', () => {
  const d = { fields: [REF('Other__c', 'Other__r', 'Contact'), REF('ContactId', 'Contact', 'Contact')] };
  assert.equal(relationTo(d, 'Contact'), 'Contact');
  assert.equal(relationTo(d, 'contact'), 'Contact');
  assert.equal(relationTo(d, 'Lead'), null);
});

test('contextFor: classic roots', () => {
  const c = { sobject: 'Case', describe: DESCRIBES.Case };
  const [own, user, org, contact, acc, opp, recip] = parseMergeFields('{!Case.Subject}{!User.Name}{!Organization.Name}{!Contact.FirstName}{!Account.Name}{!Opportunity.Name}{!Receiving_User.Name}');
  assert.deepEqual(contextFor(own, c), { ctx: 'record', path: ['Subject'] });
  assert.equal(contextFor(user, c).ctx, 'sender');
  assert.equal(contextFor(org, c).ctx, 'org');
  assert.deepEqual(contextFor(contact, c), { ctx: 'record', path: ['Contact', 'FirstName'], via: 'Contact' });
  assert.deepEqual(contextFor(acc, c).path, ['Account', 'Name']);
  assert.equal(contextFor(opp, c).reason, 'unrelated');
  assert.equal(contextFor(recip, c).reason, 'norecipient');
  // An explicit recipient wins over the record's lookup.
  assert.deepEqual(contextFor(contact, { ...c, recipientType: 'Contact' }), { ctx: 'recipient', path: ['FirstName'] });
  assert.equal(contextFor(own, {}).reason, 'norecord');
});

test('contextFor: lightning roots', () => {
  const [rel, recip, sender, org, other] = parseMergeFields('{{{RelatedTo.Subject}}}{{{Recipient.FirstName}}}{{{Sender.Name}}}{{{Organization.Name}}}{{{Foo.Bar}}}');
  const c = { sobject: 'Case', describe: DESCRIBES.Case };
  assert.deepEqual(contextFor(rel, c), { ctx: 'record', path: ['Subject'] });
  assert.deepEqual(contextFor(recip, c), { ctx: 'record', path: ['Contact', 'FirstName'], via: 'Contact' });
  assert.deepEqual(contextFor(recip, { sobject: 'Contact', describe: DESCRIBES.Contact }), { ctx: 'record', path: ['FirstName'], via: 'self' });
  assert.equal(contextFor(recip, { ...c, recipientType: 'Lead' }).ctx, 'recipient');
  assert.equal(contextFor(recip, { sobject: 'Account', describe: DESCRIBES.Account }).reason, 'norecipient');
  assert.equal(contextFor(sender, c).ctx, 'sender');
  assert.equal(contextFor(org, c).ctx, 'org');
  assert.equal(contextFor(other, c).reason, 'unknownroot');
  assert.equal(contextFor(rel, {}).reason, 'norecord');
});

test('resolvePath: fields, lookups, aliases, specials', () => {
  assert.deepEqual(resolvePath('Case', ['subject'], get), { ok: true, soql: 'Subject', type: 'string' });
  assert.deepEqual(resolvePath('Case', ['Contact', 'Email'], get), { ok: true, soql: 'Contact.Email', type: 'email' });
  assert.deepEqual(resolvePath('Case', ['Contact', 'Account', 'Owner', 'Name'], get), { ok: true, soql: 'Contact.Account.Owner.Name', type: 'string' });
  assert.deepEqual(resolvePath('Case', ['Account'], get), { ok: true, soql: 'Account.Name', type: 'string' });
  assert.deepEqual(resolvePath('Account', ['OwnerFullName'], get), { ok: true, soql: 'Owner.Name', type: 'string' });
  assert.deepEqual(resolvePath('Account', ['OwnerEmail'], get), { ok: true, soql: 'Owner.Email', type: 'email' });
  assert.deepEqual(resolvePath('Case', ['CreatedBy'], get), { ok: true, soql: 'CreatedBy.Name', type: 'string' });
  assert.deepEqual(resolvePath('Case', ['Link'], get), { ok: true, soql: 'Id', type: 'id', special: 'link' });
  assert.deepEqual(resolvePath('Case', ['Solution_Description'], get), { ok: false, reason: 'nofield' });
  // Polymorphic owner: Name is safe, other fields are not.
  assert.deepEqual(resolvePath('Case', ['Owner', 'Name'], get), { ok: true, soql: 'Owner.Name', type: 'string' });
  assert.deepEqual(resolvePath('Case', ['Owner', 'Title'], get), { ok: false, reason: 'polymorphic' });
  // Missing describe → ask for it.
  assert.deepEqual(resolvePath('Lead', ['Name'], () => undefined), { ok: false, need: 'Lead' });
  assert.deepEqual(resolvePath('Case', ['Contact', 'Name'], (n) => (n === 'Case' ? DESCRIBES.Case : undefined)), { ok: false, need: 'Contact' });
  assert.deepEqual(resolvePath('X', ['Name'], () => null), { ok: false, reason: 'noobject' });
});

test('recordQueries chunks and sanitises the id', () => {
  const fields = Array.from({ length: 5 }, (_, i) => `F${i}__c`);
  const q = recordQueries('Case', "500x'--", fields, 3);
  assert.equal(q.length, 2);
  assert.equal(q[0], "SELECT Id, F0__c, F1__c FROM Case WHERE Id = '500x'");
  assert.ok(q[1].startsWith('SELECT Id, F2__c, F3__c'));
  assert.equal(recordQueries('Case', '500', ['Id', 'Subject'])[0], "SELECT Id, Subject FROM Case WHERE Id = '500'");
});

test('getPath is case-insensitive and null-safe', () => {
  const row = { Contact: { Account: { Owner: { Name: 'Ayşe' } } }, Subject: 'S', Account: null };
  assert.equal(getPath(row, 'contact.account.owner.name'), 'Ayşe');
  assert.equal(getPath(row, 'Account.Name'), null);
  assert.equal(getPath(row, 'Nope'), null);
});

test('formatMergeValue', () => {
  assert.equal(formatMergeValue(null), '');
  assert.equal(formatMergeValue(true, 'boolean'), 'true');
  assert.equal(formatMergeValue('2024-03-05', 'date'), '05.03.2024');
  assert.equal(formatMergeValue(1234.5, 'currency'), (1234.5).toLocaleString('tr-TR'));
  assert.equal(formatMergeValue({ street: 'Cad. 1', city: 'İstanbul', postalCode: '34000', country: 'TR' }, 'address'), 'Cad. 1, 34000 İstanbul, TR');
  assert.equal(formatMergeValue('x', 'string'), 'x');
});

function pipeline(subject, body, { sobject = 'Case', rows, recipientType } = {}) {
  const tokens = uniqueTokens(subject, body);
  const plan = new Map();
  for (const t of tokens) {
    const c = contextFor(t, { sobject, describe: DESCRIBES[sobject], recipientType });
    if (!c.ctx) { plan.set(t.key, c); continue; }
    const obj = { record: sobject, sender: 'User', org: 'Organization', recipient: recipientType }[c.ctx];
    const r = resolvePath(obj, c.path, get);
    plan.set(t.key, r.ok ? { ctx: c.ctx, ...r } : { ctx: c.ctx, reason: r.reason });
  }
  return mergeValues(tokens, plan, rows, { orgUrl: (p) => `https://x.my.salesforce.com${p}` });
}

test('mergeValues → ok / empty / unresolved with reasons', () => {
  const rows = {
    record: { Id: '500A', CaseNumber: '00001', Subject: 'Arıza', Description: null, Contact: { FirstName: 'Ali' } },
    sender: { Id: '005A', Name: 'Admin' },
    org: { Id: '00D', Name: 'GenWatt' },
  };
  const v = pipeline('Case {!Case.CaseNumber}', '{!Contact.FirstName} {!Case.Description} {!User.Name} {!Organization.Name} {!Case.Link} {!Case.Solution_Description} {!$Label.X} {!Receiving_User.Name}', { rows });
  const get2 = (expr) => v.get(`C:${expr}`);
  assert.deepEqual(get2('Case.CaseNumber'), { status: 'ok', value: '00001', source: 'record' });
  assert.equal(get2('Contact.FirstName').value, 'Ali');
  assert.deepEqual(get2('Case.Description'), { status: 'empty', value: '', reason: 'empty', source: 'record' });
  assert.equal(get2('User.Name').value, 'Admin');
  assert.equal(get2('Organization.Name').value, 'GenWatt');
  assert.equal(get2('Case.Link').value, 'https://x.my.salesforce.com/500A');
  assert.equal(get2('Case.Solution_Description').reason, 'nofield');
  assert.equal(get2('$Label.X').reason, 'global');
  assert.equal(get2('Receiving_User.Name').reason, 'norecipient');
});

test('mergeValues: missing row for a context', () => {
  const v = pipeline('', '{!Case.Subject} {!User.Name}', { rows: {} });
  assert.equal(v.get('C:Case.Subject').reason, 'norecord');
  assert.equal(v.get('C:User.Name').reason, 'noaccess');
});

test('fillSegments / fillText keep literal text and order', () => {
  const values = new Map([['C:A.B', { status: 'ok', value: 'x' }], ['L:R.N', { status: 'empty', value: '', reason: 'empty' }]]);
  const segs = fillSegments('a {!A.B} b {{{R.N}}} c {!Z.Y}', values);
  assert.deepEqual(segs.map((s) => ('text' in s ? s.text : `[${s.status}:${s.value}]`)), ['a ', '[ok:x]', ' b ', '[empty:]', ' c ', '[unresolved:]']);
  assert.equal(fillText('a {!A.B} b {{{R.N}}}', values), 'a x b ');
});

test('fillHtml escapes values, highlights misses, never marks inside tags', () => {
  const values = new Map([
    ['C:A.B', { status: 'ok', value: '<script>alert(1)</script>\nline' }],
    ['C:A.U', { status: 'ok', value: 'https://e.com/?a=1&b="2"' }],
    ['C:A.E', { status: 'empty', value: '', reason: 'empty' }],
  ]);
  const out = fillHtml('<p>{!A.B}</p><a href="{!A.U}">l</a><img alt="{!A.X}">{!A.E}{!A.X}', values);
  assert.ok(!out.includes('<script>'));
  assert.ok(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;<br>line'));
  assert.ok(out.includes('href="https://e.com/?a=1&amp;b=&quot;2&quot;"'));
  assert.ok(out.includes('alt=""'));
  assert.ok(out.includes('<mark class="sft-empty"'));
  assert.ok(out.includes('<mark class="sft-miss"'));
  assert.ok(!fillHtml('{!A.X}', values, { highlight: false }).includes('mark'));
});

test('escapeHtml', () => {
  assert.equal(escapeHtml(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
});

test('htmlToText strips head/style/script and keeps structure', () => {
  const t = htmlToText('<html><head><title>T</title><style>p{}</style></head><body><h1>Merhaba</h1><p>Satır&nbsp;1<br>Satır 2</p><ul><li>a</li></ul><script>x()</script>&amp; &#304; &#x130;</body></html>');
  assert.equal(t, 'Merhaba\nSatır 1\nSatır 2\n\n• a\n\n& İ İ');
});

test('previewDocument adds CSP and keeps content', () => {
  const d = previewDocument('<p>x</p>');
  assert.ok(d.includes("default-src 'none'"));
  assert.ok(!/script-src/.test(d));
  assert.ok(d.endsWith('<p>x</p>'));
});

test('templateBodies per type', () => {
  assert.deepEqual(templateBodies({ TemplateType: 'text', UiType: 'Aloha', Body: 'b', HtmlValue: null }), { html: null, text: 'b', textDerived: false, markup: null, visualforce: false });
  const custom = templateBodies({ TemplateType: 'custom', UiType: 'Aloha', Body: null, HtmlValue: '<p>Hi {!Contact.Name}</p>' });
  assert.equal(custom.html, '<p>Hi {!Contact.Name}</p>');
  assert.equal(custom.text, 'Hi {!Contact.Name}');
  assert.equal(custom.textDerived, true);
  const vf = templateBodies({ TemplateType: 'visualforce', Markup: '<messaging:emailTemplate/>' });
  assert.equal(vf.visualforce, true);
  assert.equal(vf.markup, '<messaging:emailTemplate/>');
  assert.equal(templateBodies({ TemplateType: 'custom', UiType: 'SFX', HtmlValue: '<b>x</b>', Body: 'x' }).text, 'x');
});

test('candidateObjects: related entity type first, then classic roots', () => {
  const toks = uniqueTokens('{!Case.Subject} {!User.Name} {!Contact.Name} {!Organization.Name} {{{Recipient.Name}}} {!case.Id}');
  assert.deepEqual(candidateObjects({ RelatedEntityType: 'Opportunity' }, toks), ['Opportunity', 'Case', 'Contact']);
  assert.deepEqual(candidateObjects({}, []), []);
});

test('recordSearchQuery escapes LIKE input and searches Case subject', () => {
  const { soql, nameField } = recordSearchQuery('Case', DESCRIBES.Case, "a'b%");
  assert.equal(nameField, 'CaseNumber');
  assert.equal(soql, "SELECT Id, CaseNumber, Subject FROM Case WHERE CaseNumber LIKE '%a\\'b\\%%' OR Subject LIKE '%a\\'b\\%%' ORDER BY LastModifiedDate DESC LIMIT 20");
  assert.equal(recordSearchQuery('Account', DESCRIBES.Account, '').soql, 'SELECT Id, Name FROM Account ORDER BY LastModifiedDate DESC LIMIT 20');
});

test('toTemplateItem / templateKind', () => {
  const t = toTemplateItem({ Id: '00X', Name: 'N', DeveloperName: 'D', NamespacePrefix: 'ns', TemplateType: 'custom', UiType: 'SFX', IsActive: false });
  assert.equal(t.apiName, 'ns__D');
  assert.equal(t.lightning, true);
  assert.equal(t.active, false);
  assert.equal(templateKind({ TemplateType: 'text', UiType: 'Aloha' }), 'Classic · Metin');
  assert.equal(templateKind(t), 'Lightning · Özel HTML');
});
