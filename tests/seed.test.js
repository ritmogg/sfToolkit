import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  orderObjects, dataEdges, fieldPlan, transformRecord, maskValue, detectMask, maskPlan, detectSandboxSuffix, userCandidates, mapUsers,
  assertSafeTargetOrg, isSafeTarget, flattenTree, clampCap, childRelationships, buildPlan, rootQuery, checkClause, fieldGroups,
  recordKey, mapByKey, rtKey, includeParent, modeOf, hash,
} from '../src/lib/seed.js';
import { executeSeed, rollbackRun, targetGuard, saveRun, loadRuns, saveRecipe, loadRecipes } from '../src/lib/seedRun.js';

const ref = (name, to, extra = {}) => ({ name, type: 'reference', referenceTo: [to], createable: true, nillable: true, ...extra });
const str = (name, extra = {}) => ({ name, type: 'string', createable: true, nillable: true, length: 80, ...extra });
const describe = (name, fields) => ({ name, fields: [{ name: 'Id', type: 'id', createable: false }, ...fields] });

const ACCOUNT = describe('Account', [str('Name', { nillable: false }), ref('ParentId', 'Account'), ref('OwnerId', 'User', { nillable: false, defaultedOnCreate: true }),
  { name: 'BillingAddress', type: 'address', createable: false }, str('BillingStreet', { type: 'textarea' }), { name: 'Formula__c', type: 'string', createable: false, calculated: true },
  { name: 'Num__c', type: 'string', createable: false, autoNumber: true }, { name: 'CreatedDate', type: 'datetime', createable: false }, str('Old__c')]);
const CONTACT = describe('Contact', [str('LastName', { nillable: false }), str('FirstName'), { name: 'Email', type: 'email', createable: true, nillable: true, length: 80 },
  { name: 'Phone', type: 'phone', createable: true, nillable: true, length: 40 }, ref('AccountId', 'Account'), ref('ReportsToId', 'Contact')]);

test('topological order: parents first, self reference and 2-object cycle deferred', () => {
  const edges = [
    { from: 'Contact', to: 'Account', field: 'AccountId', canOmit: true },
    { from: 'Account', to: 'Account', field: 'ParentId', canOmit: true },
    { from: 'X__c', to: 'Y__c', field: 'Y__c', canOmit: true },
    { from: 'Y__c', to: 'X__c', field: 'X__c', canOmit: true },
    { from: 'Opp', to: 'Account', field: 'AccountId', canOmit: true },
    { from: 'Line', to: 'Opp', field: 'OppId', canOmit: false },
  ];
  const r = orderObjects(['Line', 'Opp', 'Contact', 'Account', 'X__c', 'Y__c'], edges);
  const at = (o) => r.order.indexOf(o);
  assert.equal(r.order.length, 6);
  assert.ok(at('Account') < at('Contact') && at('Account') < at('Opp') && at('Opp') < at('Line'));
  assert.deepEqual(r.deferred.map((d) => `${d.from}.${d.field}`).sort(), ['Account.ParentId', 'X__c.Y__c']);
  assert.equal(r.blocking.length, 0);
  // Required fields in a cycle are blocking.
  const b = orderObjects(['A', 'B'], [{ from: 'A', to: 'B', field: 'B', canOmit: false }, { from: 'B', to: 'A', field: 'A', canOmit: false }]);
  assert.equal(b.order.length, 2);
  assert.equal(b.blocking.length, 1);
});

test('field plan drops non-createable / calculated / compound / system fields and reports target gaps', () => {
  const tgt = describe('Account', ACCOUNT.fields.filter((f) => f.name !== 'Old__c' && f.name !== 'Id').concat([str('Must__c', { nillable: false })]));
  const fp = fieldPlan(ACCOUNT, tgt);
  assert.deepEqual(fp.fields.map((f) => f.name), ['Name', 'ParentId', 'OwnerId', 'BillingStreet']);
  assert.deepEqual(fp.dropped, [{ name: 'Old__c', reason: 'Hedefte yok' }]);
  assert.deepEqual(fp.required, ['Must__c']);
  const addr = fieldPlan(describe('Account', [str('BillingState'), str('BillingStateCode'), str('BillingCountry'), str('BillingCountryCode'), str('ShippingState')]));
  assert.deepEqual(addr.fields.map((f) => f.name), ['BillingStateCode', 'BillingCountryCode', 'ShippingState']);
});

test('record transform rewrites ids, defers, nulls, skips children of failed parents, drops non-createable', () => {
  const fields = fieldPlan(CONTACT).fields;
  const inSet = new Map([['001A', {}], ['003B', {}]]);
  const idMap = new Map([['001A', '001NEW'], ['005U', '005T']]);
  const rec = { Id: '003C', LastName: 'Yılmaz', FirstName: 'Ayşe', AccountId: '001A', ReportsToId: '003B', Email: 'a@b.com', Formula: 'x', CreatedDate: 'y' };
  const t = transformRecord({ rec, via: 'AccountId' }, { fields, deferred: new Set(['ReportsToId']), masks: new Map([['Email', 'email']]), idMap, inSet, failed: new Map() });
  assert.equal(t.record.AccountId, '001NEW');
  assert.equal(t.record.ReportsToId, undefined);
  assert.deepEqual(t.second, [{ field: 'ReportsToId', ref: '003B' }]);
  assert.match(t.record.Email, /^seed\.[0-9a-z]{6}@example\.invalid$/);
  assert.ok(!('CreatedDate' in t.record) && !('Id' in t.record) && !('Formula' in t.record));
  // Lookup to something neither copied nor mapped → null on a nillable field.
  const n = transformRecord({ rec: { LastName: 'x', AccountId: '001Z' } }, { fields, idMap, inSet, failed: new Map() });
  assert.deepEqual(n.nulled, ['AccountId']);
  // Parent failed → child skipped.
  const s = transformRecord({ rec: { LastName: 'x', AccountId: '001A' }, via: 'AccountId' }, { fields, idMap: new Map(), inSet, failed: new Map([['001A', 'err']]) });
  assert.match(s.skip, /Üst kayıt/);
  // Same-org deep clone keeps lookups to records that were not copied.
  const k = transformRecord({ rec: { LastName: 'x', AccountId: '001Z' } }, { fields, idMap, inSet, failed: new Map(), sameOrg: true });
  assert.equal(k.record.AccountId, '001Z');
});

test('masking is deterministic and keeps formats', () => {
  assert.equal(maskValue('email', 'a@b.com'), maskValue('email', 'a@b.com'));
  assert.notEqual(maskValue('email', 'a@b.com'), maskValue('email', 'c@b.com'));
  const p = maskValue('phone', '+90 (532) 111-22-33');
  assert.match(p, /^\+90 \(\d{3}\) \d{3}-\d{2}-\d{2}$/);
  assert.notEqual(p, '+90 (532) 111-22-33');
  assert.equal(p, maskValue('phone', '+90 (532) 111-22-33'));
  assert.match(maskValue('name', 'Ayşe'), /^Test [0-9a-z]{6}$/);
  assert.equal(maskValue('name', 'Ayşe', 4).length, 4);
  assert.equal(hash('x'), hash('x'));
  assert.equal(detectMask('Contact', { name: 'FirstName', type: 'string' }).kind, 'name');
  assert.equal(detectMask('Account', { name: 'Name', type: 'string' }).on, false);
  assert.equal(detectMask('Opportunity', { name: 'Name', type: 'string' }), null);
  assert.equal(detectMask('Account', { name: 'Description', type: 'textarea' }).on, false);
  const mp = maskPlan({ masks: { 'Contact.Email': false } }, 'Contact', fieldPlan(CONTACT).fields);
  assert.deepEqual(mp.map((m) => [m.field, m.on]), [['LastName', true], ['FirstName', true], ['Email', false], ['Phone', true]]);
});

test('user mapping: sandbox suffix, email ignoring .invalid, fallback', () => {
  assert.equal(detectSandboxSuffix('admin@acme.com.uat', { isSandbox: true, sourceUsernames: ['admin@acme.com'] }), 'uat');
  assert.equal(detectSandboxSuffix('someone@acme.com.qa', { isSandbox: true }), 'qa');
  assert.equal(detectSandboxSuffix('dev@me.com', { isSandbox: false }), '');
  const src = [
    { Id: 'S1', Username: 'ali@acme.com', Email: 'ali@acme.com' },
    { Id: 'S2', Username: 'veli@acme.com', Email: 'veli@acme.com' },
    { Id: 'S3', Username: 'gone@acme.com', Email: 'gone@acme.com' },
  ];
  const c = userCandidates(src, 'uat');
  assert.ok(c.usernames.includes('ali@acme.com.uat') && c.emails.includes('veli@acme.com.invalid'));
  const tgt = [
    { Id: 'T1', Username: 'ali@acme.com.uat', Email: 'ali@acme.com.invalid' },
    { Id: 'T2', Username: 'v@other.uat', Email: 'veli@acme.com.invalid' },
    { Id: 'T9', Username: 'gone@acme.com.uat', Email: 'x@y.z', IsActive: false },
  ];
  const m = mapUsers(src, tgt, { suffix: 'uat', fallbackId: 'ME' });
  assert.deepEqual([...m].map(([k, v]) => [k, v.id, v.via]), [['S1', 'T1', 'username'], ['S2', 'T2', 'email'], ['S3', 'ME', 'fallback']]);
  // Record types by SobjectType + DeveloperName
  const rt = mapByKey([{ Id: 'r1', SobjectType: 'Account', DeveloperName: 'Kurumsal' }], [{ Id: 't1', SobjectType: 'Account', DeveloperName: 'Kurumsal' }], rtKey);
  assert.equal(rt.get('r1'), 't1');
  assert.equal(recordKey('Pricebook2', ['Name'], { IsStandard: true, Name: 'Standard Price Book' }), recordKey('Pricebook2', ['Name'], { IsStandard: true, Name: 'Standart Fiyat' }));
  assert.equal(recordKey('PricebookEntry', ['Pricebook2Id', 'Product2Id'], { Pricebook2Id: '01sAAAAAAAAAAAAAAA', Product2Id: '01tAAAAAAAAAAAAAAA' }, () => null), null);
});

test('target guard refuses production and unknown orgs', () => {
  assert.throws(() => assertSafeTargetOrg({ Name: 'Canlı', IsSandbox: false, OrganizationType: 'Enterprise Edition' }), /production/);
  assert.throws(() => assertSafeTargetOrg(null), /doğrulanamadı/);
  assert.equal(assertSafeTargetOrg({ IsSandbox: true, OrganizationType: 'Enterprise Edition' }), 'sandbox');
  assert.equal(assertSafeTargetOrg({ IsSandbox: false, OrganizationType: 'Developer Edition' }), 'dev');
  assert.equal(isSafeTarget({ IsSandbox: false, OrganizationType: 'Unlimited Edition' }), false);
});

test('children tree: depth limit, caps, child relationship filter, parent policy', () => {
  const config = { root: { sobject: 'Account' }, children: [{ sobject: 'Contact', field: 'AccountId', relationshipName: 'Contacts', cap: 99999, children: [
    { sobject: 'Case', field: 'ContactId', relationshipName: 'Cases', children: [{ sobject: 'CaseComment', field: 'ParentId', relationshipName: 'CaseComments', children: [{ sobject: 'Deep', field: 'P', relationshipName: 'Deeps' }] }] }] }] };
  const flat = flattenTree(config);
  assert.deepEqual(flat.map((n) => n.depth), [1, 2, 3]);
  assert.equal(flat[0].cap, 2000);
  assert.equal(flat[1].cap, 200);
  assert.equal(clampCap(5), 5);
  const global = new Map([['Contact', { createable: true, queryable: true }], ['AccountHistory', { createable: false, queryable: true }], ['Opportunity', { createable: true, queryable: true }], ['Profile', { createable: false }]]);
  const rels = childRelationships({ childRelationships: [
    { childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' },
    { childSObject: 'AccountHistory', field: 'AccountId', relationshipName: 'Histories' },
    { childSObject: 'AccountShare', field: 'AccountId', relationshipName: 'Shares' },
    { childSObject: 'Opportunity', field: 'AccountId', relationshipName: null },
  ] }, global);
  assert.deepEqual(rels.map((r) => r.relationshipName), ['Contacts']);
  const md = ref('OppId', 'Opportunity', { nillable: false, relationshipOrder: 0, cascadeDelete: true });
  assert.equal(includeParent({}, 'Line', md), true);
  assert.equal(includeParent({}, 'Contact', ref('AccountId', 'Account')), false);
  assert.equal(includeParent({ parents: { 'Contact.AccountId': true } }, 'Contact', ref('AccountId', 'Account')), true);
  assert.equal(includeParent({}, 'Account', ref('OwnerId', 'User', { nillable: false })), false);
  assert.equal(modeOf(config, 'Contact', global), 'copy');
  assert.equal(modeOf(config, 'Product2', global), 'map');
  assert.equal(modeOf(config, 'Profile', global), 'map');
  assert.equal(modeOf({ ...config, modes: { Product2: { mode: 'copy' } } }, 'Product2', global), 'copy');
});

test('root query and clause checks, field groups', () => {
  assert.equal(rootQuery({ sobject: 'Account', where: "Name LIKE 'A%'", orderBy: 'Name', limit: 9999 }), "SELECT Id FROM Account WHERE Name LIKE 'A%' ORDER BY Name LIMIT 500");
  assert.equal(rootQuery({ sobject: 'Account', where: '', orderBy: 'Name' }, 'COUNT()'), 'SELECT COUNT() FROM Account');
  assert.throws(() => checkClause('Id != null; DELETE'), /;/);
  assert.throws(() => checkClause('Id != null LIMIT 5'), /LIMIT/);
  assert.equal(checkClause("Name = 'limit 5'"), "Name = 'limit 5'");
  const groups = fieldGroups(Array.from({ length: 300 }, (_, i) => `Field_${i}__c`), 1000);
  assert.ok(groups.length > 1 && groups.every((g) => g.join(',').length <= 1000));
});

// --- Runner with stubbed fetch -------------------------------------------------------------

function fixture() {
  const records = new Map([
    ['001A', { sobject: 'Account', rec: { Id: '001A', Name: 'Ana', ParentId: '001B', OwnerId: '005U' }, node: 'root' }],
    ['001B', { sobject: 'Account', rec: { Id: '001B', Name: 'Üst', OwnerId: '005U' }, node: 'parent' }],
    ['003A', { sobject: 'Contact', rec: { Id: '003A', LastName: 'Bir', AccountId: '001A', ReportsToId: '003B' }, via: 'AccountId' }],
    ['003B', { sobject: 'Contact', rec: { Id: '003B', LastName: 'İki', AccountId: '001A' }, via: 'AccountId' }],
  ]);
  const data = { records, describes: { Account: ACCOUNT, Contact: CONTACT }, nodes: [] };
  const mapping = { idMap: new Map([['005U', '005T']]), targetDescribes: { Account: ACCOUNT, Contact: CONTACT } };
  return { data, mapping };
}

function stubTarget(org = { Id: '00DT', Name: 'Test SB', IsSandbox: true, OrganizationType: 'Enterprise Edition' }) {
  const calls = [];
  let n = 0;
  const client = { base: 'https://t', sid: 'x', cache: new Map(), query: async () => [org] };
  globalThis.fetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, url, body });
    let res;
    if (init.method === 'POST') res = body.records.map((r) => ((r.LastName === 'Bad' || r.Name === 'Bad') ? { success: false, errors: [{ message: 'nope' }] } : { success: true, id: `${r.attributes.type.slice(0, 3)}NEW${++n}` }));
    else if (init.method === 'PATCH') res = body.records.map((r) => ({ success: true, id: r.Id }));
    else res = new URL(url).searchParams.get('ids').split(',').map((id) => ({ success: true, id }));
    return { ok: true, status: 200, json: async () => res };
  };
  return { client, calls };
}

test('runner: insert order, id rewrite, second pass, rollback in reverse order', async () => {
  const { data, mapping } = fixture();
  const plan = buildPlan({ root: { sobject: 'Account' } }, data, mapping);
  assert.deepEqual(plan.order, ['Account', 'Contact']);
  assert.deepEqual(plan.objects.map((o) => o.deferred), [['ParentId'], ['ReportsToId']]);
  const { client, calls } = stubTarget();
  const log = await executeSeed(client, plan, data, mapping, { meta: { source: 's' } });
  const posts = calls.filter((c) => c.method === 'POST');
  assert.deepEqual(posts.map((p) => p.body.records[0].attributes.type), ['Account', 'Contact']);
  const accIds = log.objects[0].ids;
  assert.equal(posts[0].body.records[0].OwnerId, '005T');
  assert.ok(!('ParentId' in posts[0].body.records[0]));
  assert.equal(posts[1].body.records[0].AccountId, log.idMap['001A']);
  const patches = calls.filter((c) => c.method === 'PATCH');
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[0].body.records[0], { attributes: { type: 'Account' }, Id: log.idMap['001A'], ParentId: log.idMap['001B'] });
  assert.deepEqual(patches[1].body.records[0], { attributes: { type: 'Contact' }, Id: log.idMap['003A'], ReportsToId: log.idMap['003B'] });
  assert.equal(log.second.ok, 2);
  assert.equal(accIds.length, 2);

  const rb = await rollbackRun(client, log);
  const dels = calls.filter((c) => c.method === 'DELETE').map((c) => new URL(c.url).searchParams.get('ids'));
  assert.deepEqual(dels, [log.objects[1].ids.join(','), log.objects[0].ids.join(',')]);
  assert.equal(rb.deleted, 4);
});

test('runner: failed parent skips its children; production target refused before any write', async () => {
  const { data, mapping } = fixture();
  data.records.set('003B', { ...data.records.get('003B'), rec: { ...data.records.get('003B').rec, LastName: 'Bad' } });
  data.records.set('003C', { sobject: 'Contact', rec: { Id: '003C', LastName: 'Üç', AccountId: '001A', ReportsToId: '003B' }, via: 'AccountId' });
  data.records.set('001C', { sobject: 'Account', rec: { Id: '001C', Name: 'Bad' }, node: 'root' });
  data.records.set('003D', { sobject: 'Contact', rec: { Id: '003D', LastName: 'Dört', AccountId: '001C' }, via: 'AccountId' });
  const plan = buildPlan({ masks: { 'Contact.LastName': false } }, data, mapping);
  const { client } = stubTarget();
  const log = await executeSeed(client, plan, data, mapping);
  const byId = Object.fromEntries(log.results.map((r) => [r.sourceId, r.status]));
  assert.equal(byId['003B'], 'error');
  assert.equal(byId['003C'], 'ok'); // ReportsToId is optional: only the link is lost
  assert.equal(byId['001C'], 'error');
  assert.equal(byId['003D'], 'skipped'); // collected through the failed account

  const prod = stubTarget({ Id: '00DP', Name: 'Canlı', IsSandbox: false, OrganizationType: 'Enterprise Edition' });
  await assert.rejects(() => executeSeed(prod.client, plan, data, mapping), /production/);
  await assert.rejects(() => rollbackRun(prod.client, { objects: [] }), /production/);
  assert.equal(prod.calls.length, 0);
  const other = stubTarget();
  await assert.rejects(() => rollbackRun(other.client, { targetOrgId: '00DX', objects: [] }), /başka bir org/);
  assert.equal((await targetGuard(other.client)).Id, '00DT');
});

test('runs and recipes persist per org', () => {
  const mem = new Map();
  const s = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  saveRun('00DT00000000001AAA', { id: 'r1', objects: [{ sobject: 'Account', ids: ['1'] }], results: [1, 2, 3] }, s);
  assert.deepEqual(loadRuns('00DT00000000001', s).map((r) => [r.id, r.results]), [['r1', undefined]]);
  saveRecipe('demo', { root: { sobject: 'Account' } }, s);
  assert.equal(loadRecipes(s).demo.root.sobject, 'Account');
  assert.deepEqual(loadRuns('x', { getItem: () => { throw new Error('blocked'); } }), []);
});

test('plan: data edges only for records in the set', () => {
  const { data } = fixture();
  const fieldsBy = { Account: fieldPlan(ACCOUNT).fields, Contact: fieldPlan(CONTACT).fields };
  const e = dataEdges(data.records, fieldsBy, () => null).map((x) => `${x.from}.${x.field}>${x.to}`).sort();
  assert.deepEqual(e, ['Account.ParentId>Account', 'Contact.AccountId>Account', 'Contact.ReportsToId>Contact']);
});
