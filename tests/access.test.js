import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRecordInput, levelRank, rankLevel, normalizeOwd, pickOwd, roleChain, isRoleAbove, rolesMap, implicitGroupQuery,
  expandGroups, groupPath, shareObjectName, shareFields, shareQuery, rowCauseLabel, masterDetailFields, inQueries,
  explainRecordAccess, compareWithActual, fieldMatrix, userFieldAccess, fieldPermsQuery, userSearchQuery, toCsv,
  loadRecordAccess, permSetName,
} from '../src/lib/access.js';
import { setLang } from '../src/i18n/index.js';

// --- Fixtures --------------------------------------------------------------------------------------
const ROLES = rolesMap([
  { Id: '00E000000000001AAA', Name: 'CEO', ParentRoleId: null },
  { Id: '00E000000000002AAA', Name: 'VP Sales', ParentRoleId: '00E000000000001AAA' },
  { Id: '00E000000000003AAA', Name: 'Sales Rep', ParentRoleId: '00E000000000002AAA' },
  { Id: '00E000000000004AAA', Name: 'Support', ParentRoleId: '00E000000000001AAA' },
]);
const [CEO, VP, REP, SUPPORT] = ['00E000000000001AAA', '00E000000000002AAA', '00E000000000003AAA', '00E000000000004AAA'];
const USER = { Id: '005000000000001AAA', Name: 'Ayşe', IsActive: true, UserType: 'Standard', UserRoleId: VP, UserRole: { Name: 'VP Sales' }, Profile: { Name: 'Standard User', UserLicense: { Name: 'Salesforce' } } };
const OTHER = { kind: 'user', Id: '005000000000009AAA', Name: 'Mehmet', UserRoleId: REP };
const PROFILE = { Id: '0PS000000000001AAA', IsOwnedByProfile: true, Profile: { Name: 'Standard User' }, Label: 'x', Name: 'X00e' };
const PS = { Id: '0PS000000000002AAA', IsOwnedByProfile: false, Label: 'Sales Ops', Name: 'Sales_Ops', Type: 'Regular' };
const crud = (parent, flags = 'RCED') => ({
  ParentId: parent.Id, PermissionsRead: flags.includes('R'), PermissionsCreate: flags.includes('C'), PermissionsEdit: flags.includes('E'),
  PermissionsDelete: flags.includes('D'), PermissionsViewAllRecords: flags.includes('V'), PermissionsModifyAllRecords: flags.includes('M'),
});
const PRIVATE = pickOwd('Book__c', { InternalSharingModel: 'Private', ExternalSharingModel: 'Private' }, null);
const ura = (level) => ({
  HasReadAccess: levelRank(level) >= 1, HasEditAccess: levelRank(level) >= 2, HasDeleteAccess: levelRank(level) >= 3,
  HasTransferAccess: levelRank(level) >= 4, HasAllAccess: level === 'All', MaxAccessLevel: level,
});
const base = (over = {}) => ({
  user: USER, sobject: 'Book__c', customObject: true,
  record: { Id: 'a00000000000001AAA', name: 'Kitap', OwnerId: OTHER.Id },
  owner: { ...OTHER, UserRoleId: SUPPORT },
  access: ura('None'), permSets: [PROFILE, PS], objectPerms: [crud(PROFILE, 'RCED')], owd: PRIVATE, rolesById: ROLES,
  groups: new Map(), shares: [], shareTargets: new Map(), parent: null, teams: [],
  ...over,
});
const check = (res, id) => res.checks.find((c) => c.id === id);

// --- Input / helpers ----------------------------------------------------------------------------------
test('parseRecordInput: raw ids and URLs', () => {
  assert.equal(parseRecordInput(' 001gK00001ZSUrKQAX '), '001gK00001ZSUrKQAX');
  assert.equal(parseRecordInput('https://x.lightning.force.com/lightning/r/Account/001gK00001ZSUrKQAX/view'), '001gK00001ZSUrKQAX');
  assert.equal(parseRecordInput('https://x.lightning.force.com/lightning/r/001gK00001ZSUrK/view'), '001gK00001ZSUrK');
  assert.equal(parseRecordInput('https://x.my.salesforce.com/a00gK00001PHwWy'), 'a00gK00001PHwWy');
  assert.equal(parseRecordInput('https://x.my.salesforce.com/apex/Page?id=a00gK00001PHwWyQAL&x=1'), 'a00gK00001PHwWyQAL');
  assert.equal(parseRecordInput('https://x.lightning.force.com/lightning/o/AccountContactRe/list'), null);
  assert.equal(parseRecordInput(''), null);
  assert.equal(parseRecordInput('merhaba'), null);
});

test('levels and OWD normalisation', () => {
  assert.equal(levelRank('All'), 5);
  assert.equal(levelRank('Edit'), 2);
  assert.equal(levelRank('ReadEditTransfer'), 4);
  assert.equal(rankLevel(1), 'Read');
  assert.equal(normalizeOwd('Edit').key, 'ReadWrite');
  assert.equal(normalizeOwd('None').key, 'Private');
  assert.equal(normalizeOwd('ControlledByParent').parent, true);
  // Organization default wins over EntityDefinition for standard objects (Contact quirk).
  const owd = pickOwd('Contact', { InternalSharingModel: 'ReadWrite', ExternalSharingModel: 'Private' }, { DefaultContactAccess: 'ControlledByParent' });
  assert.equal(owd.internal.key, 'ControlledByParent');
  assert.equal(owd.external.key, 'Private');
  assert.equal(owd.source, 'Organization.DefaultContactAccess');
  assert.equal(pickOwd('Book__c', { InternalSharingModel: 'Read' }, {}).internal.key, 'Read');
});

test('role hierarchy walk', () => {
  assert.deepEqual(roleChain(REP, ROLES), [REP, VP, CEO]);
  assert.equal(isRoleAbove(CEO, REP, ROLES), true);
  assert.equal(isRoleAbove(VP, REP, ROLES), true);
  assert.equal(isRoleAbove(REP, VP, ROLES), false);
  assert.equal(isRoleAbove(VP, SUPPORT, ROLES), false);
  assert.equal(isRoleAbove(VP, VP, ROLES), false);
  // 15-char ids match 18-char ids; cycles terminate.
  assert.equal(isRoleAbove(CEO.slice(0, 15), REP, ROLES), true);
  const cyc = rolesMap([{ Id: '00E00000000000AAAA', ParentRoleId: '00E00000000000BAAA' }, { Id: '00E00000000000BAAA', ParentRoleId: '00E00000000000AAAA' }]);
  assert.equal(roleChain('00E00000000000AAAA', cyc).length, 2);
});

test('implicit group query covers role, role-and-subordinates of ancestors and all internal users', () => {
  const soql = implicitGroupQuery(USER, roleChain(VP, ROLES));
  assert.match(soql, /Type = 'Role' AND RelatedId = '00E000000000002AAA'/);
  assert.match(soql, /RoleAndSubordinatesInternal/);
  assert.match(soql, /RelatedId IN \('00E000000000002AAA','00E000000000001AAA'\)/);
  assert.match(soql, /Type = 'Organization'/);
  const portal = implicitGroupQuery({ ...USER, UserType: 'PowerPartner' }, [VP]);
  assert.doesNotMatch(portal, /Internal|Organization/);
  assert.equal(implicitGroupQuery({ UserType: 'CsnOnly' }, []), null);
});

test('expandGroups follows nested membership until fixpoint and keeps the path', async () => {
  const members = [
    { GroupId: '00G00000000000AAAA', Group: { Name: 'Satış', Type: 'Regular' }, UserOrGroupId: USER.Id },
    { GroupId: '00G00000000000BAAA', Group: { Name: 'Tüm Satış', Type: 'Regular' }, UserOrGroupId: '00G00000000000AAAA' },
    { GroupId: '00G00000000000CAAA', Group: { Name: 'Bölge', Type: 'Regular' }, UserOrGroupId: '00G00000000000RAAA' },
    { GroupId: '00G00000000000AAAA', Group: { Name: 'Satış', Type: 'Regular' }, UserOrGroupId: '00G00000000000BAAA' }, // cycle
  ];
  const calls = [];
  const fetchParents = async (ids) => { calls.push(ids); return members.filter((m) => ids.includes(m.UserOrGroupId)); };
  const implicit = [{ Id: '00G00000000000RAAA', Name: 'VP Sales', Type: 'RoleAndSubordinatesInternal', reason: 'Rolü: VP Sales' }];
  const { groups, truncated } = await expandGroups({ userId: USER.Id, implicit, fetchParents });
  assert.equal(truncated, false);
  assert.deepEqual([...groups.keys()].sort(), ['00G00000000000A', '00G00000000000B', '00G00000000000C', '00G00000000000R']);
  assert.equal(groupPath('00G00000000000BAAA', groups), 'Tüm Satış ← Satış');
  assert.match(groupPath('00G00000000000CAAA', groups), /^Bölge ← VP Sales \(Rol ve dahili astları\) ← Rolü: VP Sales$/);
  assert.equal(calls.length, 3);
  const limited = await expandGroups({ userId: USER.Id, implicit, fetchParents, maxDepth: 1 });
  assert.equal(limited.truncated, true);
});

test('share object naming, fields and query', () => {
  assert.equal(shareObjectName('Account'), 'AccountShare');
  assert.equal(shareObjectName('Book__c'), 'Book__Share');
  const acc = shareFields('Account', { fields: ['Id', 'AccountId', 'UserOrGroupId', 'AccountAccessLevel', 'OpportunityAccessLevel', 'RowCause'].map((name) => ({ name })) });
  assert.deepEqual(acc, { parentField: 'AccountId', accessField: 'AccountAccessLevel', hasRowCause: true });
  const custom = shareFields('Book__c', { fields: ['Id', 'ParentId', 'UserOrGroupId', 'AccessLevel', 'RowCause'].map((name) => ({ name })) });
  assert.deepEqual(custom, { parentField: 'ParentId', accessField: 'AccessLevel', hasRowCause: true });
  assert.equal(shareFields('X', { fields: [{ name: 'Id' }] }), null);
  assert.match(shareQuery('Book__Share', custom, "a00'x"), /WHERE ParentId = 'a00\\'x' LIMIT 500/);
  assert.equal(rowCauseLabel('Rule'), 'Paylaşım kuralı');
  assert.equal(rowCauseLabel('Reviewer__c'), 'Apex managed sharing (Reviewer__c)');
});

test('masterDetailFields and chunked IN queries', () => {
  const md = masterDetailFields({ fields: [
    { name: 'Book__c', type: 'reference', relationshipOrder: 0, referenceTo: ['Book__c'], label: 'Book' },
    { name: 'OwnerId', type: 'reference', relationshipOrder: null, referenceTo: ['User'] },
  ] });
  assert.deepEqual(md, [{ field: 'Book__c', sobject: 'Book__c', label: 'Book' }]);
  const ids = Array.from({ length: 250 }, (_, i) => `005${String(i).padStart(15, '0')}`);
  const qs = inQueries('SELECT Id FROM User WHERE', 'Id', [...ids, ids[0]], '', 100);
  assert.equal(qs.length, 3);
  assert.ok(qs.every((s) => s.length < 2500));
  assert.match(inQueries('SELECT Id FROM User WHERE', 'Name', ["O'Brien"])[0], /'O\\'Brien'/);
});

// --- Explanation scenarios ---------------------------------------------------------------------------------
test('owner: full access, agrees with UserRecordAccess', () => {
  const r = explainRecordAccess(base({ record: { Id: 'a0', OwnerId: USER.Id }, owner: { kind: 'user', ...USER }, access: ura('All') }));
  assert.equal(check(r, 'owner').status, 'ok');
  assert.equal(r.computed.level, 'All');
  assert.equal(r.verdict.agree, true);
});

test('owner without delete CRUD is capped at edit', () => {
  const r = explainRecordAccess(base({ record: { Id: 'a0', OwnerId: USER.Id }, owner: { kind: 'user', ...USER }, objectPerms: [crud(PROFILE, 'RE')], access: ura('Edit') }));
  assert.equal(r.computed.level, 'Edit');
  assert.equal(r.verdict.agree, true);
});

test('role hierarchy: manager above the owner', () => {
  const r = explainRecordAccess(base({ owner: OTHER, access: ura('All') }));
  const c = check(r, 'hierarchy');
  assert.equal(c.status, 'ok');
  assert.match(c.sources[0], /Sales Rep.*VP Sales/);
  assert.match(c.detail, /Grant Access Using Hierarchies/);
  assert.equal(r.computed.read, true);
  assert.equal(r.verdict.agree, true);
});

test('role hierarchy: owner in a sibling branch gives nothing', () => {
  const r = explainRecordAccess(base());
  assert.equal(check(r, 'hierarchy').status, 'no');
  assert.equal(check(r, 'owner').status, 'no');
  assert.equal(r.computed.level, 'None');
  assert.equal(r.verdict.agree, true);
});

test('share via nested group', async () => {
  const fetchParents = async (ids) => [
    { GroupId: '00G0000000000G1AAA', Group: { Name: 'Satış', Type: 'Regular' }, UserOrGroupId: USER.Id },
    { GroupId: '00G0000000000G2AAA', Group: { Name: 'Tüm Satış', Type: 'Regular' }, UserOrGroupId: '00G0000000000G1AAA' },
  ].filter((m) => ids.includes(m.UserOrGroupId));
  const { groups } = await expandGroups({ userId: USER.Id, fetchParents });
  const r = explainRecordAccess(base({
    groups,
    shares: [
      { UserOrGroupId: OTHER.Id, level: 'All', RowCause: 'Owner' },
      { UserOrGroupId: '00G0000000000G2AAA', level: 'Edit', RowCause: 'Rule' },
    ],
    shareTargets: new Map([['00G0000000000G2', { kind: 'group', Name: 'Tüm Satış', Type: 'Regular' }], ['005000000000009', { kind: 'user', Name: 'Mehmet', UserRoleId: SUPPORT }]]),
    access: ura('Edit'),
  }));
  const c = check(r, 'shares');
  assert.equal(c.status, 'ok');
  assert.equal(c.sources.length, 1);
  assert.match(c.sources[0], /Paylaşım kuralı · Edit · Tüm Satış ← Satış/);
  assert.equal(c.others.length, 1);
  assert.equal(r.computed.level, 'Edit');
  assert.equal(r.verdict.agree, true);
});

test('direct manual share to the user', () => {
  const r = explainRecordAccess(base({ shares: [{ UserOrGroupId: USER.Id, level: 'Read', RowCause: 'Manual' }], access: ura('Read') }));
  assert.equal(check(r, 'shares').status, 'ok');
  assert.match(check(r, 'shares').sources[0], /Manuel paylaşım · Read · kullanıcının kendisi/);
  assert.equal(r.computed.level, 'Read');
  assert.equal(r.verdict.agree, true);
});

test('managers inherit shares made to subordinates', () => {
  const r = explainRecordAccess(base({
    shares: [{ UserOrGroupId: OTHER.Id, level: 'Edit', RowCause: 'Manual' }],
    shareTargets: new Map([['005000000000009', { kind: 'user', Name: 'Mehmet', UserRoleId: REP }]]),
    access: ura('Edit'),
  }));
  assert.equal(check(r, 'hierarchy').status, 'ok');
  assert.match(check(r, 'hierarchy').sources.join(), /Astına yapılan paylaşım/);
  assert.equal(r.computed.level, 'Edit');
});

test('queue owner: member of the queue', () => {
  const groups = new Map([['00G0000000000Q1', { Id: '00G0000000000Q1AAA', Name: 'Destek Kuyruğu', Type: 'Queue', via: USER.Id }]]);
  const r = explainRecordAccess(base({ record: { Id: 'a0', OwnerId: '00G0000000000Q1AAA' }, owner: { kind: 'group', Id: '00G0000000000Q1AAA', Name: 'Destek Kuyruğu', Type: 'Queue' }, groups, access: ura('All') }));
  assert.equal(check(r, 'owner').status, 'ok');
  assert.match(check(r, 'owner').detail, /kuyruğuna/);
  assert.equal(r.verdict.agree, true);
});

test('OWD public read/write gives edit; read-only CRUD caps it to read', () => {
  const owd = pickOwd('Account', { InternalSharingModel: 'ReadWrite' }, { DefaultAccountAccess: 'Edit' });
  const r = explainRecordAccess(base({ sobject: 'Account', customObject: false, owd, access: ura('Edit') }));
  assert.equal(check(r, 'owd').status, 'ok');
  assert.equal(r.computed.level, 'Edit');
  assert.equal(r.verdict.agree, true);
  const ro = explainRecordAccess(base({ sobject: 'Account', owd, objectPerms: [crud(PROFILE, 'R')], access: ura('Read') }));
  assert.equal(ro.computed.level, 'Read');
  assert.equal(ro.verdict.agree, true);
});

test('external users get the external default', () => {
  const owd = pickOwd('Account', { InternalSharingModel: 'ReadWrite', ExternalSharingModel: 'Private' }, { DefaultAccountAccess: 'Edit' });
  const r = explainRecordAccess(base({ user: { ...USER, UserType: 'PowerPartner', UserRoleId: null }, owd }));
  assert.equal(check(r, 'owd').status, 'no');
  assert.match(check(r, 'owd').title, /harici/);
});

test('View All Data / object View All Records grant read; Modify All Data grants all', () => {
  const vad = explainRecordAccess(base({ permSets: [{ ...PROFILE, PermissionsViewAllData: true }, PS], objectPerms: [crud(PROFILE, 'R')], access: ura('Read') }));
  assert.equal(check(vad, 'viewAll').status, 'ok');
  assert.match(check(vad, 'viewAll').sources[0], /Profil: Standard User — View All Data/);
  assert.equal(vad.computed.level, 'Read');
  assert.equal(vad.verdict.agree, true);
  const va = explainRecordAccess(base({ objectPerms: [crud(PROFILE, 'R'), crud(PS, 'RV')], access: ura('Read') }));
  assert.match(check(va, 'viewAll').sources[0], /Permission set: Sales Ops — View All Records/);
  const mad = explainRecordAccess(base({ permSets: [{ ...PROFILE, PermissionsModifyAllData: true }], objectPerms: [], access: ura('All') }));
  assert.equal(mad.computed.level, 'All');
  assert.equal(mad.crud.read, true);
  assert.equal(mad.verdict.agree, true);
});

test('no object permission: nothing else matters', () => {
  const r = explainRecordAccess(base({ objectPerms: [], record: { Id: 'a0', OwnerId: USER.Id }, owner: { kind: 'user', ...USER }, access: ura('None') }));
  assert.equal(check(r, 'crud').status, 'no');
  assert.match(check(r, 'crud').detail, /okuma yetkisi yok/);
  assert.equal(r.computed.level, 'None');
  assert.equal(r.verdict.agree, true);
});

test('controlled by parent: explained via the parent record', () => {
  const owd = pickOwd('Sheet__c', { InternalSharingModel: 'ControlledByParent', ExternalSharingModel: 'ControlledByParent' }, null);
  const parent = { field: 'Book__c', sobject: 'Book__c', id: 'a00000000000001AAA', name: 'Kitap', access: ura('Edit') };
  const r = explainRecordAccess(base({ sobject: 'Sheet__c', owd, record: { Id: 'a04', name: 'S' }, owner: null, shares: null, shareNote: 'yok', parent, access: ura('Edit') }));
  assert.equal(check(r, 'owd').status, 'info');
  const p = check(r, 'parent');
  assert.equal(p.status, 'ok');
  assert.deepEqual(p.action, { sobject: 'Book__c', id: 'a00000000000001AAA' });
  assert.equal(check(r, 'owner').status, 'na');
  assert.equal(r.computed.level, 'Edit');
  assert.equal(r.verdict.agree, true);
  const none = explainRecordAccess(base({ sobject: 'Sheet__c', owd, record: { Id: 'a04' }, owner: null, shares: null, parent: { ...parent, access: ura('None') } }));
  assert.equal(check(none, 'parent').status, 'no');
  assert.equal(none.computed.level, 'None');
});

test('team membership grants access', () => {
  const r = explainRecordAccess(base({ teams: [{ label: 'Account ekibi', level: 'Edit', role: 'Satış' }], access: ura('Edit') }));
  assert.equal(check(r, 'teams').status, 'ok');
  assert.equal(r.computed.level, 'Edit');
});

test('disagreement: Salesforce grants access nothing here explains', () => {
  const r = explainRecordAccess(base({ access: ura('Read') }));
  assert.equal(r.computed.level, 'None');
  assert.equal(r.verdict.agree, false);
  assert.equal(r.verdict.kind, 'unexplained');
  assert.match(r.verdict.message, /Açıklanamayan erişim/);
  assert.match(r.verdict.message, /territory/);
});

test('disagreement: computed access but Salesforce denies (restriction rules etc.)', () => {
  const owd = pickOwd('Account', {}, { DefaultAccountAccess: 'Read' });
  const r = explainRecordAccess(base({ owd, access: ura('None') }));
  assert.equal(r.verdict.kind, 'unexpected');
  assert.match(r.verdict.message, /restriction rules/);
  assert.equal(compareWithActual({ read: true, edit: true, level: 'Edit' }, ura('Read')).kind, 'unexpected');
  assert.equal(compareWithActual({ read: true, edit: false, level: 'Read' }, ura('Edit')).kind, 'unexplained');
  assert.equal(compareWithActual({ read: false, edit: false }, null).agree, null);
});

// --- Field access ---------------------------------------------------------------------------------------------
test('fieldMatrix: every permission set, missing rows are "none"', () => {
  const GRP = { Id: '0PS000000000003AAA', IsOwnedByProfile: false, Label: 'agg', Name: 'agg', Type: 'Group', PermissionSetGroupId: '0PG000000000001AAA' };
  const rows = [
    { ParentId: PROFILE.Id, PermissionsRead: true, PermissionsEdit: true },
    { ParentId: GRP.Id, PermissionsRead: true, PermissionsEdit: false },
    { ParentId: '0PS000000000099AAA', PermissionsRead: true, PermissionsEdit: false, Parent: { Label: 'Gizli', Name: 'Hidden', IsOwnedByProfile: false } },
  ];
  const { rows: out, counts } = fieldMatrix([PS, GRP, PROFILE], rows, new Map([['0PG000000000001', 'Satış Paketi']]));
  assert.deepEqual(counts, { edit: 1, read: 2, none: 1 });
  assert.deepEqual(out.map((r) => [r.kind, r.name, r.access]), [
    ['profile', 'Standard User', 'edit'], ['permset', 'Gizli', 'read'], ['permset', 'Sales Ops', 'none'], ['group', 'Satış Paketi', 'read'],
  ]);
  assert.match(fieldPermsQuery('Account', 'Industry'), /Field = 'Account\.Industry'/);
  assert.equal(permSetName(GRP), 'agg');
});

test('userFieldAccess: best access with sources; non-permissionable and compound fields', () => {
  const fields = [
    { QualifiedApiName: 'Industry', Label: 'Industry', IsPermissionable: true },
    { QualifiedApiName: 'Rating', Label: 'Rating', IsPermissionable: true },
    { QualifiedApiName: 'Secret__c', Label: 'Secret', IsPermissionable: true },
    { QualifiedApiName: 'Name', Label: 'Name', IsPermissionable: false },
    { QualifiedApiName: 'BillingAddress', Label: 'Billing', IsPermissionable: true, IsCompound: true },
  ];
  const perms = [
    { Field: 'Account.Industry', ParentId: PROFILE.Id, PermissionsRead: true, PermissionsEdit: false },
    { Field: 'Account.Industry', ParentId: PS.Id, PermissionsRead: true, PermissionsEdit: true },
    { Field: 'Account.Rating', ParentId: PROFILE.Id, PermissionsRead: true, PermissionsEdit: false },
  ];
  const out = userFieldAccess('Account', fields, [PROFILE, PS], perms);
  assert.equal(out.length, 4);
  const by = Object.fromEntries(out.map((r) => [r.field, r]));
  assert.equal(by.Industry.access, 'edit');
  assert.deepEqual(by.Industry.sources, ['Permission set: Sales Ops']);
  assert.deepEqual(by.Industry.readOnlySources, ['Profil: Standard User']);
  assert.equal(by.Rating.access, 'read');
  assert.equal(by.Secret__c.access, 'none');
  assert.equal(by.Name.access, 'notPermissionable');
});

test('userSearchQuery escapes and csv quotes', () => {
  assert.match(userSearchQuery("o'b%"), /LIKE '%o\\'b\\%%'/);
  assert.equal(toCsv(['a', 'b'], [['x,y', 'q"']]), 'a,b\r\n"x,y","q"""');
});

// --- Loader with a fake client -----------------------------------------------------------------------------------
test('loadRecordAccess gathers data with GET queries and explains a private custom record', async () => {
  const seen = [];
  const answers = [
    [/FROM User WHERE Id = '005000000000001AAA'/, [USER]],
    [/FROM Book__c WHERE Id/, [{ Id: 'a00000000000001AAA', Name: 'Kitap', OwnerId: OTHER.Id }]],
    [/FROM UserRecordAccess/, [ura('All')]],
    [/FROM PermissionSet\s+WHERE Id IN \(SELECT/, [PROFILE]],
    [/FROM ObjectPermissions/, [crud(PROFILE, 'RCED')]],
    [/FROM EntityDefinition/, [{ InternalSharingModel: 'Private', ExternalSharingModel: 'Private' }]],
    [/FROM Organization/, [{}]],
    [/FROM UserRole/, [...ROLES.values()]],
    [/FROM User WHERE Id = '005000000000009AAA'/, [{ Id: OTHER.Id, Name: 'Mehmet', UserRoleId: REP }]],
    [/FROM Group WHERE \(Type = 'Role'/, [{ Id: '00G0000000000R1AAA', Name: 'VP Sales', Type: 'RoleAndSubordinatesInternal', RelatedId: VP }]],
    [/FROM GroupMember/, []],
    [/FROM Book__Share\s/, [{ UserOrGroupId: OTHER.Id, AccessLevel: 'All', RowCause: 'Owner' }]],
    [/FROM User WHERE Id IN/, [{ Id: OTHER.Id, Name: 'Mehmet', UserRoleId: REP }]],
  ];
  const client = {
    query: async (soql) => { seen.push(soql); const a = answers.find(([re]) => re.test(soql)); if (!a) throw new Error(`unexpected: ${soql}`); return a[1]; },
    describeGlobal: async () => [{ name: 'Book__c', keyPrefix: 'a00', label: 'Book' }, { name: 'Book__Share', keyPrefix: null }],
    describe: async (name) => (name === 'Book__Share'
      ? { fields: ['Id', 'ParentId', 'UserOrGroupId', 'AccessLevel', 'RowCause'].map((n) => ({ name: n })) }
      : { fields: [{ name: 'Id' }, { name: 'Name', nameField: true }, { name: 'OwnerId', type: 'reference', referenceTo: ['User'], relationshipOrder: null }] }),
  };
  const steps = [];
  const data = await loadRecordAccess(client, { userId: USER.Id, recordId: 'a00000000000001AAA' }, (s) => steps.push(s));
  assert.ok(steps.length >= 4);
  assert.equal(data.sobject, 'Book__c');
  assert.equal(data.shares.length, 1);
  assert.equal(data.groups.size, 1);
  const r = explainRecordAccess(data);
  assert.equal(check(r, 'hierarchy').status, 'ok');
  assert.equal(r.verdict.agree, true);
  assert.ok(seen.every((s) => !/\b(INSERT|UPDATE|DELETE)\b/i.test(s)));
});

test('explanation follows the UI language (English)', () => {
  setLang('en');
  try {
    const r = explainRecordAccess(base({ access: ura('Read') }));
    assert.equal(check(r, 'owner').title, 'Record ownership');
    assert.match(check(r, 'crud').detail, /^Permissions: Read, Create, Edit, Delete$/);
    assert.match(r.verdict.message, /^Unexplained access: Salesforce says the user can read the record/);
    assert.match(r.verdict.message, /Possible causes: territory management/);
    assert.equal(rowCauseLabel('Manual'), 'Manual sharing');
    assert.equal(normalizeOwd('Read').label, 'Public Read Only');
  } finally {
    setLang('tr');
  }
  assert.equal(check(explainRecordAccess(base()), 'owner').title, 'Kayıt sahipliği');
});
