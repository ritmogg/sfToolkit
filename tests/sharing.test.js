import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  owdRows, filterOwd, owdBucket, owdShort, owdCsv, hierarchyInfo, shareAccessFields, ruleShareQuery, normalizeRuleShares,
  describeTarget, ruleSharesByTarget, distinctTargets, buildRoleTree, filterTree, flattenTree, countsMap, isPortalRole,
  queueObjects, memberRows, filterGroups, accessLabel, causeLabel, roleUsersQuery, groupMembersQuery, ruleSharesCsv,
} from '../src/lib/sharing.js';
import { rolesMap } from '../src/lib/access.js';

const DEFS = [
  { QualifiedApiName: 'Account', Label: 'Account', InternalSharingModel: 'ReadWrite', ExternalSharingModel: 'Private' },
  { QualifiedApiName: 'Contact', Label: 'Contact', InternalSharingModel: 'ReadWrite', ExternalSharingModel: 'Private' },
  { QualifiedApiName: 'Book__c', Label: 'Kitap', InternalSharingModel: 'Private', ExternalSharingModel: 'Private' },
  { QualifiedApiName: 'Line__c', Label: 'Satır', InternalSharingModel: 'ControlledByParent', ExternalSharingModel: 'ControlledByParent' },
  { QualifiedApiName: 'Idea', Label: 'Idea', InternalSharingModel: 'None', ExternalSharingModel: 'None' },
];
const ORG = { DefaultAccountAccess: 'Read', DefaultContactAccess: 'ControlledByParent' };
const NAMES = new Set(['AccountShare', 'Book__Share', 'ContactShare']);

test('owdRows: Organization wins for standard objects, None dropped, share objects detected', () => {
  const rows = owdRows(DEFS, ORG, NAMES);
  assert.deepEqual(rows.map((r) => r.name), ['Account', 'Contact', 'Book__c', 'Line__c']);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(by.Account.internal.key, 'Read');
  assert.equal(by.Account.source, 'Organization.DefaultAccountAccess');
  assert.equal(by.Contact.internal.key, 'ControlledByParent');
  assert.equal(by.Contact.rulesPossible, true, 'external Private still allows rules');
  assert.equal(by.Book__c.hierarchy.key, 'unknown');
  assert.equal(by.Account.hierarchy.key, 'always');
  assert.equal(by.Line__c.hierarchy.key, 'parent');
  assert.equal(by.Line__c.hasShare, false);
  assert.equal(by.Line__c.rulesPossible, false);
});

test('owdBucket / filterOwd / owdShort', () => {
  const rows = owdRows(DEFS, ORG, NAMES);
  assert.equal(owdBucket(rows[0].internal), 'Read');
  assert.deepEqual(filterOwd(rows, { bucket: 'ControlledByParent' }).map((r) => r.name), ['Contact', 'Line__c']);
  assert.deepEqual(filterOwd(rows, { bucket: 'Private' }).map((r) => r.name), ['Account', 'Contact', 'Book__c'], 'matches external too');
  assert.deepEqual(filterOwd(rows, { query: 'KİTAP' }).map((r) => r.name), ['Book__c']);
  assert.deepEqual(filterOwd(rows, { query: 'line__C' }).map((r) => r.name), ['Line__c'], 'fold handles I/ı');
  assert.equal(owdShort(rows[2].internal), 'Özel');
  assert.equal(hierarchyInfo('Foo__c', null).label, 'Bilinmiyor');
  const csv = owdCsv(rows, new Map([['Book__c', 3]]));
  assert.equal(csv[0].length, csv[3].length);
  assert.equal(csv[3][5], 3);
});

test('shareAccessFields + ruleShareQuery', () => {
  const acc = { fields: ['Id', 'AccountId', 'UserOrGroupId', 'RowCause', 'AccountAccessLevel', 'ContactAccessLevel', 'OpportunityAccessLevel', 'CaseAccessLevel'].map((name) => ({ name })) };
  const fields = shareAccessFields('Account', acc);
  assert.deepEqual(fields, ['AccountAccessLevel', 'ContactAccessLevel', 'OpportunityAccessLevel', 'CaseAccessLevel']);
  const custom = { fields: ['ParentId', 'UserOrGroupId', 'RowCause', 'AccessLevel'].map((name) => ({ name })) };
  assert.deepEqual(shareAccessFields('Book__c', custom), ['AccessLevel']);
  assert.equal(shareAccessFields('X__c', { fields: [{ name: 'AccessLevel' }] }), null);
  const q = ruleShareQuery('Book__Share', ['AccessLevel']);
  assert.match(q, /^SELECT UserOrGroupId, RowCause, AccessLevel, COUNT\(Id\) n FROM Book__Share WHERE RowCause IN \('Rule','CriteriaBasedRule','GuestRule'\) GROUP BY UserOrGroupId, RowCause, AccessLevel LIMIT 2000$/);
});

const GROUPS = new Map([
  ['00G000000000001', { Id: '00G000000000001AAA', Type: 'Role', RelatedId: '00E000000000002AAA' }],
  ['00G000000000002', { Id: '00G000000000002AAA', Type: 'RoleAndSubordinates', RelatedId: '00E000000000001AAA' }],
  ['00G000000000003', { Id: '00G000000000003AAA', Type: 'Regular', Name: 'Satış Ekibi' }],
  ['00G000000000004', { Id: '00G000000000004AAA', Type: 'Organization' }],
]);
const ROLES = [
  { Id: '00E000000000001AAA', Name: 'CEO', DeveloperName: 'CEO', ParentRoleId: null, PortalType: 'None' },
  { Id: '00E000000000002AAA', Name: 'VP Sales', DeveloperName: 'VP_Sales', ParentRoleId: '00E000000000001AAA', PortalType: 'None' },
  { Id: '00E000000000003AAA', Name: 'Ankara Satış', DeveloperName: 'Ankara', ParentRoleId: '00E000000000002AAA', PortalType: 'None' },
  { Id: '00E000000000004AAA', Name: 'Destek', DeveloperName: 'Support', ParentRoleId: '00E000000000001AAA', PortalType: 'None' },
  { Id: '00E000000000005AAA', Name: 'Acme Partner User', DeveloperName: 'AcmePU', ParentRoleId: '00E000000000003AAA', PortalType: 'Partner' },
];
const LOOKUPS = {
  groupsById: GROUPS, rolesById: rolesMap(ROLES),
  usersById: new Map([['005000000000001', { Id: '005000000000001AAA', Name: 'Ayşe', Username: 'ayse@x', IsActive: false, Profile: { Name: 'Satış' } }]]),
};

test('describeTarget resolves roles, role+subordinates, groups, org and users', () => {
  assert.deepEqual([describeTarget('00G000000000001AAA', LOOKUPS)].map((t) => [t.type, t.name]), [['Rol', 'VP Sales']]);
  assert.equal(describeTarget('00G000000000002AAA', LOOKUPS).type, 'Rol ve astları');
  assert.equal(describeTarget('00G000000000002AAA', LOOKUPS).name, 'CEO');
  assert.equal(describeTarget('00G000000000003AAA', LOOKUPS).name, 'Satış Ekibi');
  assert.equal(describeTarget('00G000000000004AAA', LOOKUPS).name, 'Tüm dahili kullanıcılar');
  assert.equal(describeTarget('005000000000001AAA', LOOKUPS).name, 'Ayşe');
  assert.equal(describeTarget('00G00000000000XAAA', LOOKUPS).kind, 'unknown');
});

test('normalizeRuleShares, ruleSharesByTarget, distinctTargets, csv', () => {
  const rows = [
    { UserOrGroupId: '00G000000000003AAA', RowCause: 'Rule', AccountAccessLevel: 'Read', ContactAccessLevel: 'None', n: 5 },
    { UserOrGroupId: '00G000000000002AAA', RowCause: 'CriteriaBasedRule', AccountAccessLevel: 'Edit', ContactAccessLevel: 'Read', n: 40 },
    { UserOrGroupId: '00G000000000003AAA', RowCause: 'Rule', AccountAccessLevel: 'Edit', ContactAccessLevel: 'None', expr0: 2 },
  ];
  const list = normalizeRuleShares(rows, ['AccountAccessLevel', 'ContactAccessLevel']);
  assert.deepEqual(list.map((s) => s.records), [40, 5, 2]);
  assert.deepEqual(list[0].extra, [{ label: 'Contact', value: 'Read' }]);
  assert.equal(distinctTargets(list), 2);
  const byTarget = ruleSharesByTarget(new Map([['Account', list], ['Book__c', [{ targetId: '00G000000000003AAA', cause: 'Rule', access: 'Read', records: 1 }]]]));
  assert.equal(byTarget.get('00G000000000003').length, 3);
  assert.equal(accessLabel('Edit'), 'Okuma/Yazma');
  assert.equal(causeLabel('GuestRule'), 'Misafir kullanıcı kuralı');
  const csv = ruleSharesCsv(list.map((s) => ({ ...s, obj: 'Account', target: describeTarget(s.targetId, LOOKUPS) })));
  assert.deepEqual(csv[1], ['Account', 'Kriter tabanlı kural', 'CEO', 'Rol ve astları', 'Okuma/Yazma', 'Contact: Okuma', 40]);
});

test('buildRoleTree: nesting, subtree totals, cycle-safe, filter and flatten', () => {
  const counts = countsMap([{ UserRoleId: '00E000000000003AAA', n: 4 }, { UserRoleId: '00E000000000001AAA', n: 1 }, { UserRoleId: null, n: 9 }], 'UserRoleId');
  const internal = ROLES.filter((r) => !isPortalRole(r));
  const roots = buildRoleTree(internal, counts);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].total, 5);
  assert.deepEqual(roots[0].children.map((c) => c.role.Name), ['Destek', 'VP Sales']);
  assert.equal(roots[0].children[1].children[0].depth, 2);
  const portal = buildRoleTree(ROLES.filter(isPortalRole));
  assert.equal(portal.length, 1, 'portal role with parent outside the set is a root');
  const cyc = buildRoleTree([{ Id: '00E00000000000AAAA', Name: 'A', ParentRoleId: '00E00000000000BAAA' }, { Id: '00E00000000000BAAA', Name: 'B', ParentRoleId: '00E00000000000AAAA' }]);
  assert.equal(cyc.length, 0, 'pure cycle has no root; must not hang');
  const filtered = filterTree(roots, 'ankara');
  assert.deepEqual(flattenTree(filtered).map((n) => n.role.Name), ['CEO', 'VP Sales', 'Ankara Satış']);
  assert.equal(flattenTree(filtered).at(-1).matched, true);
  assert.deepEqual(flattenTree(roots, new Set(['00E000000000002'])).map((n) => n.role.Name), ['CEO', 'Destek', 'VP Sales']);
  assert.equal(flattenTree(roots, new Set(['00E000000000001']), { expandAll: true }).length, 4);
});

test('queues, members and group filtering', () => {
  const q = queueObjects([{ QueueId: '00G000000000009AAA', SobjectType: 'Lead' }, { QueueId: '00G000000000009AAA', SobjectType: 'Case' }]);
  assert.deepEqual(q.get('00G000000000009'), ['Case', 'Lead']);
  const members = memberRows([{ UserOrGroupId: '00G000000000003AAA' }, { UserOrGroupId: '005000000000001AAA' }, { UserOrGroupId: '00G000000000001AAA' }], LOOKUPS);
  assert.deepEqual(members.map((m) => m.name), ['Ayşe', 'VP Sales', 'Satış Ekibi']);
  assert.equal(members[0].inactive, true);
  assert.equal(members[0].sub, 'ayse@x · Satış');
  const groups = [{ Name: 'Satış Ekibi', DeveloperName: 'Sales', Type: 'Regular' }, { Name: 'Destek Kuyruğu', DeveloperName: 'Support_Q', Type: 'Queue' }];
  assert.deepEqual(filterGroups(groups, { type: 'Queue' }).map((g) => g.Name), ['Destek Kuyruğu']);
  assert.deepEqual(filterGroups(groups, { query: 'SALES' }).map((g) => g.Name), ['Satış Ekibi']);
});

test('queries escape ids', () => {
  assert.match(roleUsersQuery("00E'x"), /UserRoleId = '00E\\'x'/);
  assert.match(groupMembersQuery('00G1'), /GroupId = '00G1' LIMIT 2000/);
});
