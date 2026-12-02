import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseUserList, matchUsers, userLookupQueries, userSearchQuery, assignmentQueries, buildTargets, buildPlan, removalPlan,
  runPlan, resultRows, resultCsv, errorHint, targetKeyOf, allUsersQuery, profileCountQuery, profileCounts, licenseMismatch,
} from '../src/lib/permAssign.js';
import {
  resolveHistoryObject, historyParentField, isFieldHistoryDescribe, historyQuery, trackedFieldsQuery, fieldLabelMap,
  normalizeHistory, groupTransactions, formatHistoryValue,
} from '../src/lib/fieldHistory.js';

const U1 = { Id: '005000000000001AAA', Name: 'Ayşe', Username: 'ayse@acme.com', Email: 'ayse@acme.com', IsActive: true };
const U2 = { Id: '005000000000002AAA', Name: 'Mehmet', Username: 'mehmet@acme.com.dev', Email: 'shared@acme.com', IsActive: true };
const U3 = { Id: '005000000000003AAA', Name: 'Test', Username: 'test@acme.com', Email: 'shared@acme.com', IsActive: false };

test('parseUserList splits lines / commas / semicolons and de-duplicates', () => {
  assert.deepEqual(parseUserList('a@x.com\nB@x.com, a@x.com;"c@x.com"\n\n005000000000001\n005000000000001AAA'),
    ['a@x.com', 'B@x.com', 'c@x.com', '005000000000001']);
  assert.deepEqual(parseUserList(''), []);
});

test('matchUsers: Id (15/18), username, unique e-mail; shared e-mail is ambiguous', () => {
  const r = matchUsers(['005000000000001', 'MEHMET@acme.com.dev', 'shared@acme.com', 'yok@acme.com', 'ayse@acme.com', '005000000000009AAA'], [U1, U2, U3]);
  assert.deepEqual(r.matched.map((m) => [m.user.Name, m.by]), [['Ayşe', 'Id'], ['Mehmet', 'Kullanıcı adı']]);
  assert.deepEqual(r.unmatched, ['yok@acme.com', '005000000000009AAA']);
  assert.equal(r.ambiguous.length, 1);
  assert.equal(r.ambiguous[0].users.length, 2);
  // the same user named twice (Id then e-mail) is matched once
  assert.equal(r.matched.filter((m) => m.user.Id === U1.Id).length, 1);
});

test('queries escape input and are chunked', () => {
  const qs = userLookupQueries(['005000000000001', "o'neil@x.com", ...Array.from({ length: 100 }, (_, i) => `u${i}@x.com`)], 80);
  assert.equal(qs.length, 3);
  assert.match(qs[0], /Id IN \('005000000000001'\)/);
  assert.match(qs[1], /o\\'neil@x\.com/);
  assert.match(qs[1], /Username IN .* OR Email IN /);
  assert.match(userSearchQuery("50%_a'"), /LIKE '%50\\%\\_a\\'%'/);
  const aq = assignmentQueries(Array.from({ length: 160 }, (_, i) => `005${String(i).padStart(12, '0')}`), 150);
  assert.equal(aq.length, 2);
  assert.match(aq[0], /PermissionSet\.IsOwnedByProfile = false/);
});

const PERMSETS = [
  { Id: '0PS000000000001AAA', Name: 'Sales', Label: 'Satış', Type: 'Regular', NamespacePrefix: null, License: { Name: 'Salesforce' } },
  { Id: '0PS000000000002AAA', Name: 'Pkg', Label: 'Paket', Type: 'Regular', NamespacePrefix: 'acme' },
  { Id: '0PS000000000003AAA', Name: 'Grp', Label: 'Grp', Type: 'Group', PermissionSetGroupId: '0PG000000000001AAA' },
  { Id: '0PS000000000004AAA', Name: 'Prof', Label: 'Prof', IsOwnedByProfile: true },
  { Id: '0PS000000000005AAA', Name: 'Sess', Label: 'Oturum', Type: 'Session' },
];
const GROUPS = [{ Id: '0PG000000000001AAA', DeveloperName: 'Grp', MasterLabel: 'Ekip Grubu', NamespacePrefix: null, Status: 'Updated' }];

test('buildTargets keeps permsets + groups, drops profile and group aggregate sets', () => {
  const t = buildTargets(PERMSETS, GROUPS);
  assert.deepEqual(t.map((x) => [x.label, x.kind]), [['Ekip Grubu', 'group'], ['Oturum', 'permset'], ['Paket', 'permset'], ['Satış', 'permset']]);
  assert.equal(t.find((x) => x.label === 'Paket').apiName, 'acme__Pkg');
  assert.equal(t.find((x) => x.label === 'Satış').license, 'Salesforce');
  assert.ok(t.find((x) => x.label === 'Oturum').session);
  assert.equal(targetKeyOf({ PermissionSetId: '0PS000000000003AAA', PermissionSetGroupId: '0PG000000000001AAA' }), 'psg:0PG000000000001');
});

test('buildPlan: assign skips existing; remove deletes only existing assignments; groups via PermissionSetGroupId', () => {
  const targets = buildTargets(PERMSETS, GROUPS).filter((x) => ['Satış', 'Ekip Grubu'].includes(x.label));
  const assignments = [
    { Id: '0Pa000000000001AAA', AssigneeId: U1.Id, PermissionSetId: '0PS000000000001AAA', PermissionSetGroupId: null },
    { Id: '0Pa000000000002AAA', AssigneeId: U2.Id, PermissionSetId: '0PS000000000003AAA', PermissionSetGroupId: '0PG000000000001AAA' },
  ];
  const a = buildPlan({ users: [U1, U2], targets, assignments, action: 'assign' });
  assert.deepEqual(a.counts, { has: 2, add: 2, remove: 0, none: 0, license: 0 });
  assert.equal(a.op, 'insert');
  assert.deepEqual(a.items.map((i) => i.record), [
    { AssigneeId: U1.Id, PermissionSetGroupId: '0PG000000000001AAA' },
    { AssigneeId: U2.Id, PermissionSetId: '0PS000000000001AAA' },
  ]);
  assert.deepEqual(a.rows[0].cells.map((c) => c.state), ['add', 'has']);

  const r = buildPlan({ users: [U1, U2], targets, assignments, action: 'remove' });
  assert.deepEqual(r.counts, { has: 0, add: 0, remove: 2, none: 2, license: 0 });
  assert.equal(r.op, 'delete');
  assert.deepEqual(r.items.map((i) => i.record), [{ Id: '0Pa000000000001AAA' }, { Id: '0Pa000000000002AAA' }]);
  assert.deepEqual(r.items.map((i) => i.row), [0, 1]);

  const q = removalPlan(U1, [{ assignment: assignments[0], target: targets[1] }]);
  assert.deepEqual(q.items.map((i) => i.record), [{ Id: '0Pa000000000001AAA' }]);
});

test('all users: internal-only by default, optional profile filter, profile counts', () => {
  assert.match(allUsersQuery(), /WHERE IsActive = true AND UserType = 'Standard' ORDER BY Name$/);
  assert.doesNotMatch(allUsersQuery({ standardOnly: false }), /UserType =/);
  assert.match(allUsersQuery({ profileIds: ['00e1', "00e'2"] }), /ProfileId IN \('00e1','00e\\'2'\)/);
  assert.match(allUsersQuery({ excludeProfileIds: ['00e3'] }), /AND ProfileId NOT IN \('00e3'\) ORDER/);
  assert.match(profileCountQuery(), /COUNT\(Id\) n FROM User WHERE IsActive = true AND UserType = 'Standard' GROUP BY ProfileId, Profile\.Name$/);
  assert.deepEqual(profileCounts([{ ProfileId: '00e2', Name: 'Zeta', n: 3 }, { ProfileId: '00e1', Profile: { Name: 'Admin' }, expr0: 2 }]),
    [{ id: '00e1', name: 'Admin', count: 2 }, { id: '00e2', name: 'Zeta', count: 3 }]);
});

test('buildPlan skips users whose user license does not match the permission set license', () => {
  const sf = { Profile: { UserLicenseId: '100000000000001AAA' } };
  const chatter = { Profile: { UserLicenseId: '100000000000002AAA' } };
  const ps = { kind: 'permset', licenseId: '100000000000001' };
  assert.equal(licenseMismatch(sf, ps), false);
  assert.equal(licenseMismatch(chatter, ps), true);
  assert.equal(licenseMismatch(chatter, { kind: 'permset', licenseId: '0PL000000000001AAA' }), false); // permission set license
  assert.equal(licenseMismatch(chatter, { kind: 'permset', licenseId: '' }), false);
  assert.equal(licenseMismatch({}, ps), false); // unknown user license
  assert.equal(licenseMismatch(chatter, { kind: 'group', licenseId: '100000000000001' }), false);

  const target = { key: 'ps:x', kind: 'permset', id: '0PS000000000001AAA', licenseId: '100000000000001AAA' };
  const plan = buildPlan({ users: [{ ...U1, ...sf }, { ...U2, ...chatter }], targets: [target], assignments: [], action: 'assign' });
  assert.deepEqual(plan.counts, { has: 0, add: 1, remove: 0, none: 0, license: 1 });
  assert.deepEqual(plan.items.map((i) => i.user.Id), [U1.Id]);
  assert.equal(plan.rows[1].cells[0].state, 'license');
});

test('errorHint separates missing references from deleted records', () => {
  assert.match(errorHint("INVALID_CROSS_REFERENCE_KEY: there's no permission set ID"), /bulunamadı/);
  assert.match(errorHint('ENTITY_IS_DELETED: entity is deleted'), /artık yok/);
});

function mockFetch(handler) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const path = url.replace(/^https:\/\/x\/services\/data\/v[\d.]+\//, '');
    calls.push({ method: opts.method ?? 'GET', path, body: opts.body ? JSON.parse(opts.body) : undefined });
    return new Response(JSON.stringify(handler(opts.method ?? 'GET', path)), { status: 200 });
  };
  return { calls, restore: () => (globalThis.fetch = real) };
}
const client = () => ({ base: 'https://x', sid: 's', cache: new Map() });

test('runPlan inserts PermissionSetAssignment records and maps license errors', async () => {
  const targets = buildTargets(PERMSETS, GROUPS);
  const plan = buildPlan({ users: [U1, U2], targets: targets.filter((t) => t.label === 'Satış'), assignments: [], action: 'assign' });
  const m = mockFetch(() => [
    { success: true, id: '0Pa00000000000XAAA' },
    { success: false, errors: [{ statusCode: 'FIELD_INTEGRITY_EXCEPTION', message: 'The user license doesn\'t match the permission set license' }] },
  ]);
  try {
    const results = await runPlan(client(), plan);
    assert.equal(m.calls.length, 1);
    assert.equal(m.calls[0].method, 'POST');
    assert.equal(m.calls[0].path, 'composite/sobjects');
    assert.equal(m.calls[0].body.allOrNone, false);
    assert.deepEqual(m.calls[0].body.records[0], { attributes: { type: 'PermissionSetAssignment' }, AssigneeId: U1.Id, PermissionSetId: '0PS000000000001AAA' });
    const rows = resultRows(plan, results);
    assert.equal(rows[0].status, 'ok');
    assert.equal(rows[1].status, 'error');
    assert.match(rows[1].hint, /lisans/);
    const csv = resultCsv(rows);
    assert.match(csv.split('\r\n')[0], /^Sonuç,Kullanıcı/);
    assert.match(csv, /Hatalı,Mehmet/);
  } finally {
    m.restore();
  }
});

test('runPlan deletes by assignment Id with allOrNone=false', async () => {
  const plan = removalPlan(U1, [{ assignment: { Id: '0Pa000000000001AAA' }, target: { label: 'X', kind: 'permset' } }]);
  const m = mockFetch(() => [{ success: true, id: '0Pa000000000001AAA' }]);
  try {
    const results = await runPlan(client(), plan);
    assert.equal(m.calls[0].method, 'DELETE');
    assert.equal(m.calls[0].path, 'composite/sobjects?ids=0Pa000000000001AAA&allOrNone=false');
    assert.equal(results[0].status, 'ok');
  } finally {
    m.restore();
  }
  assert.equal(errorHint('DUPLICATE_VALUE: duplicate value found'), 'Kullanıcıda bu atama zaten var.');
  assert.equal(errorHint('başka'), '');
});

// --- Field history -------------------------------------------------------------------------

test('resolveHistoryObject prefers associations, then naming conventions', () => {
  const withAssoc = [
    { name: 'Opportunity' }, { name: 'OpportunityHistory', associateEntityType: null },
    { name: 'OpportunityFieldHistory', associateEntityType: 'History', associateParentEntity: 'Opportunity' },
    { name: 'Foo__History', associateEntityType: 'History', associateParentEntity: 'Foo__c' },
  ];
  assert.equal(resolveHistoryObject('Opportunity', withAssoc), 'OpportunityFieldHistory');
  assert.equal(resolveHistoryObject('Foo__c', withAssoc), 'Foo__History');
  assert.equal(resolveHistoryObject('Account', withAssoc), null);
  const plain = [{ name: 'AccountHistory' }, { name: 'OpportunityHistory' }, { name: 'OpportunityFieldHistory' }, { name: 'Bar__History' }];
  assert.equal(resolveHistoryObject('Account', plain), 'AccountHistory');
  assert.equal(resolveHistoryObject('Opportunity', plain), 'OpportunityFieldHistory');
  assert.equal(resolveHistoryObject('Bar__c', plain), 'Bar__History');
  assert.equal(resolveHistoryObject('Contact', plain), null);
});

test('history parent field, describe check and queries', () => {
  const d = { fields: [{ name: 'Id' }, { name: 'CreatedById', type: 'reference', referenceTo: ['User'] }, { name: 'OpportunityId', type: 'reference', referenceTo: ['Opportunity'] }, { name: 'Field' }, { name: 'OldValue' }, { name: 'NewValue' }] };
  assert.equal(historyParentField(d, 'Opportunity'), 'OpportunityId');
  assert.equal(historyParentField({ fields: [{ name: 'ParentId', type: 'reference', referenceTo: [] }] }, 'Foo__c'), 'ParentId');
  assert.ok(isFieldHistoryDescribe(d));
  assert.ok(!isFieldHistoryDescribe({ fields: [{ name: 'StageName' }] }));
  const q = historyQuery({ historyObject: 'OpportunityFieldHistory', parentField: 'OpportunityId', recordId: "006'x" });
  assert.match(q, /FROM OpportunityFieldHistory WHERE OpportunityId = '006\\'x' ORDER BY CreatedDate DESC, Id DESC LIMIT 500/);
  assert.match(q, /DataType/);
  assert.doesNotMatch(historyQuery({ historyObject: 'X', parentField: 'P', recordId: 'a', withDataType: false }), /DataType/);
  assert.match(trackedFieldsQuery('Account'), /IsFieldHistoryTracked = true/);
});

test('normalizeHistory merges lookup Id/name pairs, labels fields; groups transactions', () => {
  const labels = fieldLabelMap(
    { fields: [{ name: 'StageName', label: 'Aşama' }, { name: 'OwnerId', label: 'Owner ID', type: 'reference', relationshipName: 'Owner' }] },
    { fields: [{ name: 'Field', picklistValues: [{ value: 'StageName', label: 'Stage' }, { value: 'created', label: 'Created.' }] }] },
  );
  assert.equal(labels.get('StageName'), 'Aşama');
  assert.equal(labels.get('Owner'), 'Owner');
  assert.equal(labels.get('created'), 'Kayıt oluşturuldu');
  const t1 = '2026-11-12T12:57:26.000+0000';
  const t0 = '2026-11-12T12:57:15.000+0000';
  const rows = [
    { Id: 'h1', Field: 'Owner', DataType: 'EntityId', OldValue: '005000000000001AAA', NewValue: '005000000000002AAA', CreatedDate: t1, CreatedById: 'u1', CreatedBy: { Name: 'Ayşe' } },
    { Id: 'h2', Field: 'StageName', DataType: 'DynamicEnum', OldValue: 'New', NewValue: 'Won', CreatedDate: t1, CreatedById: 'u1', CreatedBy: { Name: 'Ayşe' } },
    { Id: 'h3', Field: 'Owner', DataType: 'Text', OldValue: 'Ayşe', NewValue: 'Mehmet', CreatedDate: t1, CreatedById: 'u1', CreatedBy: { Name: 'Ayşe' } },
    { Id: 'h4', Field: 'created', DataType: 'Text', OldValue: null, NewValue: null, CreatedDate: t0, CreatedById: 'u1', CreatedBy: { Name: 'Ayşe' } },
  ];
  const entries = normalizeHistory(rows, labels);
  assert.equal(entries.length, 3);
  const owner = entries.find((e) => e.field === 'Owner');
  assert.deepEqual([owner.oldValue, owner.newValue, owner.oldId, owner.newId], ['Ayşe', 'Mehmet', '005000000000001AAA', '005000000000002AAA']);
  assert.ok(entries.find((e) => e.field === 'created').special);
  const groups = groupTransactions(entries);
  assert.deepEqual(groups.map((g) => g.entries.length), [2, 1]);
  assert.equal(groups[0].userName, 'Ayşe');
});

test('formatHistoryValue uses Turkish formats', () => {
  assert.equal(formatHistoryValue('2026-12-12', 'DateOnly'), '12.12.2026');
  assert.equal(formatHistoryValue(1234.5, 'Double'), '1.234,5');
  assert.equal(formatHistoryValue(true), 'Evet');
  assert.equal(formatHistoryValue('false', 'Boolean'), 'Hayır');
  assert.equal(formatHistoryValue(null), '');
  assert.match(formatHistoryValue('2026-11-12T12:57:26.000Z', 'DateTime'), /^\d{2}\.11\.2026 \d{2}:\d{2}$/);
  assert.equal(formatHistoryValue('Active'), 'Active');
});
