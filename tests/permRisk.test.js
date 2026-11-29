import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RISKY_PERMS, availablePerms, permSetQueries, mutingQueries, profileUserQueries, assignmentQueries, mergeById,
  mutedByGroup, buildSources, sourceSetupUrl, userSetupUrl, sourceLabel, resolveRisk, riskScore, topSeverity,
  isSystemUser, filterUsers, byPermission, bySource, unusedSources, daysSince, riskFindings, csvRows, CSV_COLUMNS,
} from '../src/lib/permRisk.js';
import { toDelimited } from '../src/lib/records.js';

const NOW = new Date('2026-11-30T12:00:00Z');
const P = (field) => RISKY_PERMS.find((p) => p.field === field);
const PERMS = availablePerms(['PermissionsModifyAllData', 'PermissionsViewAllData', 'PermissionsAuthorApex', 'PermissionsApiEnabled', 'PermissionsExportReport']);

const PROFILE_ADMIN = { Id: '0PSadmin000000AAA', Name: 'X00e', IsOwnedByProfile: true, ProfileId: '00eADMIN00000AAAA', Profile: { Name: 'System Administrator' }, Type: 'Profile', PermissionsModifyAllData: true, PermissionsViewAllData: true, PermissionsAuthorApex: true, PermissionsApiEnabled: true };
const PROFILE_STD = { Id: '0PSstd00000000AAA', Name: 'X00e2', IsOwnedByProfile: true, ProfileId: '00eSTD000000AAAAA', Profile: { Name: 'Standard User' }, Type: 'Profile', PermissionsApiEnabled: true, PermissionsExportReport: true };
const PS_MAD = { Id: '0PSmad00000000AAA', Name: 'Data_Admin', Label: 'Data Admin', IsOwnedByProfile: false, Type: 'Regular', PermissionsModifyAllData: true };
const PS_SESSION = { Id: '0PSses00000000AAA', Name: 'Break_Glass', Label: 'Break Glass', IsOwnedByProfile: false, Type: 'Session', PermissionsViewAllData: true };
const PS_GROUP = { Id: '0PSgrp00000000AAA', Name: 'Ops', Label: 'Ops', IsOwnedByProfile: false, Type: 'Group', PermissionSetGroupId: '0PGops00000000AAA', PermissionsViewAllData: true, PermissionsAuthorApex: true };
const PS_MUTE = { Id: '0PSmut00000000AAA', Name: 'Mute', IsOwnedByProfile: false, Type: 'Muting', PermissionsAuthorApex: true };
const GROUPS = [{ Id: '0PGops00000000AAA', MasterLabel: 'Operasyon', DeveloperName: 'Ops', Status: 'Updated' }];
const COMPONENTS = [{ Id: '0PCx', PermissionSetGroupId: '0PGops00000000AAA', PermissionSetId: '0PSmut00000000AAA', PermissionSet: { PermissionsAuthorApex: true, PermissionsViewAllData: false } }];

const user = (id, name, extra = {}) => ({ Id: id, Name: name, Username: `${name.toLowerCase().replace(/\s/g, '.')}@x.com`, IsActive: true, UserType: 'Standard', LastLoginDate: '2026-11-29T10:00:00.000+0000', ...extra });

function fixture() {
  const sources = buildSources([PROFILE_ADMIN, PROFILE_STD, PS_MAD, PS_SESSION, PS_GROUP, PS_MUTE], PERMS, { groups: GROUPS, muting: mutedByGroup(COMPONENTS, PERMS) });
  const users = [
    user('005ADMIN0000001AAA', 'Ayşe Admin', { ProfileId: '00eADMIN00000AAAA', Profile: { Name: 'System Administrator' } }),
    user('005STD000000001AAA', 'Can Satış', { ProfileId: '00eSTD000000AAAAA', Profile: { Name: 'Standard User' } }),
    user('005OLD000000001AAA', 'Eski Admin', { ProfileId: '00eADMIN00000AAAA', Profile: { Name: 'System Administrator' }, IsActive: false }),
    user('005INT000000001AAA', 'Integration User', { ProfileId: '00eADMIN00000AAAA', Profile: { Name: 'System Administrator' }, LastLoginDate: null }),
  ];
  const assignments = [
    { AssigneeId: '005STD000000001AAA', PermissionSetId: '0PSmad00000000AAA', Assignee: { Name: 'Can Satış', Username: 'can@x.com', IsActive: true, ProfileId: '00eSTD000000AAAAA', Profile: { Name: 'Standard User' } } },
    { AssigneeId: '005STD000000001AAA', PermissionSetId: '0PSgrp00000000AAA', PermissionSetGroupId: '0PGops00000000AAA', Assignee: { Name: 'Can Satış', IsActive: true } },
    { AssigneeId: '005ADMIN0000001AAA', PermissionSetId: '0PSses00000000AAA', Assignee: { Name: 'Ayşe Admin', IsActive: true } },
    // Profile permission set assignment rows are accepted and merged with the profile source.
    { AssigneeId: '005ADMIN0000001AAA', PermissionSetId: '0PSadmin000000AAA', Assignee: { Name: 'Ayşe Admin', IsActive: true } },
    // Unknown permission set: ignored.
    { AssigneeId: '005ZZZ000000001AAA', PermissionSetId: '0PSunknown0000AAA', Assignee: { Name: 'Kimse' } },
  ];
  return { sources, ...resolveRisk({ perms: PERMS, sources, users, assignments }) };
}

test('availablePerms keeps catalog order and skips fields missing from describe', () => {
  assert.deepEqual(PERMS.map((p) => p.field), ['PermissionsModifyAllData', 'PermissionsViewAllData', 'PermissionsAuthorApex', 'PermissionsExportReport', 'PermissionsApiEnabled']);
  assert.equal(availablePerms(null).length, 0);
  for (const p of RISKY_PERMS) {
    assert.ok(p.label && p.why, p.field);
    assert.ok(['critical', 'high', 'medium', 'info'].includes(p.severity), p.field);
  }
  assert.equal(P('PermissionsApiEnabled').severity, 'info');
});

test('permSetQueries chunks the field list and filters on any granted field', () => {
  const qs = permSetQueries(RISKY_PERMS, 8);
  assert.equal(qs.length, Math.ceil(RISKY_PERMS.length / 8));
  assert.match(qs[0], /^SELECT Id, Name, Label, Type, IsOwnedByProfile, ProfileId, Profile\.Name, PermissionSetGroupId, NamespacePrefix, PermissionsModifyAllData/);
  assert.match(qs[0], /WHERE PermissionsModifyAllData = true OR PermissionsViewAllData = true/);
  for (const q of permSetQueries(RISKY_PERMS)) assert.ok(encodeURIComponent(q).length < 4000);
  const m = mutingQueries(PERMS);
  assert.equal(m.length, 1);
  assert.match(m[0], /PermissionSet\.PermissionsModifyAllData/);
  assert.match(m[0], /FROM PermissionSetGroupComponent WHERE PermissionSet\.Type = 'Muting'$/);
});

test('user and assignment queries are chunked IN lists', () => {
  const ids = Array.from({ length: 250 }, (_, i) => `00e${String(i).padStart(12, '0')}`);
  const qs = profileUserQueries(ids);
  assert.equal(qs.length, 3);
  assert.match(qs[0], /^SELECT Id, Name, Username, IsActive, UserType, LastLoginDate, ProfileId, Profile\.Name FROM User WHERE ProfileId IN \('/);
  const a = assignmentQueries(['0PS1', '0PS1', '0PS2']);
  assert.equal(a.length, 1);
  assert.match(a[0], /Assignee\.LastLoginDate, Assignee\.ProfileId, Assignee\.Profile\.Name FROM PermissionSetAssignment WHERE PermissionSetId IN \('0PS1','0PS2'\)$/);
  assert.deepEqual(profileUserQueries([]), []);
});

test('mergeById joins chunked rows', () => {
  const rows = mergeById([[{ Id: 'a', X: true }, { Id: 'b', X: false }], [{ Id: 'a', Y: true }], null]);
  assert.deepEqual(rows, [{ Id: 'a', X: true, Y: true }, { Id: 'b', X: false }]);
});

test('buildSources: kinds, names, setup ids, muting removes permissions from groups', () => {
  const { sources } = fixture();
  assert.equal(sources.has('0PSmut00000000A'), false, 'muting sets are not sources');
  const admin = sources.get('0PSadmin000000A');
  assert.equal(admin.kind, 'profile');
  assert.equal(admin.name, 'System Administrator');
  assert.equal(admin.setupId, '00eADMIN00000AAAA');
  const grp = sources.get('0PSgrp00000000A');
  assert.equal(grp.kind, 'group');
  assert.equal(grp.name, 'Operasyon');
  assert.deepEqual(grp.fields, ['PermissionsViewAllData']);
  assert.deepEqual(grp.muted, ['PermissionsAuthorApex']);
  assert.equal(grp.status, 'Updated');
  assert.equal(sources.get('0PSses00000000A').kind, 'session');
  assert.equal(sources.get('0PSmad00000000A').name, 'Data Admin');
  assert.equal(sourceLabel(grp), 'Grup: Operasyon');
  assert.equal(sourceSetupUrl(admin), `/lightning/setup/EnhancedProfiles/page?address=${encodeURIComponent('/00eADMIN00000AAAA')}`);
  assert.equal(sourceSetupUrl(grp), `/lightning/setup/PermSetGroups/page?address=${encodeURIComponent('/0PGops00000000AAA')}`);
  assert.equal(sourceSetupUrl(sources.get('0PSmad00000000A')), `/lightning/setup/PermSets/page?address=${encodeURIComponent('/0PSmad00000000AAA')}`);
  assert.equal(sourceSetupUrl(null), null);
  assert.equal(userSetupUrl('005X'), `/lightning/setup/ManageUsers/page?address=${encodeURIComponent('/005X?noredirect=1')}`);
});

test('resolveRisk: profile users + assignments, merged sources, scores, sorting', () => {
  const { users } = fixture();
  assert.deepEqual(users.map((u) => u.name), ['Ayşe Admin', 'Eski Admin', 'Integration User', 'Can Satış']);
  const ayse = users[0];
  assert.deepEqual(ayse.perms.map((p) => p.field), ['PermissionsModifyAllData', 'PermissionsViewAllData', 'PermissionsAuthorApex', 'PermissionsApiEnabled']);
  const view = ayse.perms.find((p) => p.field === 'PermissionsViewAllData');
  assert.deepEqual(view.sources.map(sourceLabel), ['Profil: System Administrator', 'Oturum permission set: Break Glass']);
  assert.equal(ayse.perms[0].sources.length, 1, 'profile assignment row does not duplicate the profile source');
  assert.equal(ayse.score, 30);
  assert.equal(ayse.top, 'critical');
  const can = users.find((u) => u.name === 'Can Satış');
  assert.deepEqual(can.perms.map((p) => p.field), ['PermissionsModifyAllData', 'PermissionsViewAllData', 'PermissionsExportReport', 'PermissionsApiEnabled']);
  assert.equal(can.perms.find((p) => p.field === 'PermissionsAuthorApex'), undefined, 'muted in group');
  assert.equal(can.score, 22);
  assert.equal(users.some((u) => u.name === 'Kimse'), false);
});

test('resolveRisk falls back to assignee fields when the user query is missing', () => {
  const sources = buildSources([PS_MAD], PERMS);
  const { users } = resolveRisk({ perms: PERMS, sources, assignments: [{ AssigneeId: '005A', PermissionSetId: PS_MAD.Id, Assignee: { Name: 'Ali', Username: 'ali@x', IsActive: false, Profile: { Name: 'P' } } }] });
  assert.equal(users.length, 1);
  assert.equal(users[0].isActive, false);
  assert.equal(users[0].profileName, 'P');
});

test('riskScore/topSeverity', () => {
  assert.equal(riskScore([P('PermissionsApiEnabled')]), 0);
  assert.equal(riskScore([P('PermissionsExportReport'), P('PermissionsManageUsers')]), 7);
  assert.equal(topSeverity([P('PermissionsExportReport'), P('PermissionsManageUsers')]), 'high');
  assert.equal(topSeverity([]), null);
});

test('isSystemUser: type, name and integration profiles, not System Administrator', () => {
  assert.equal(isSystemUser({ name: 'Ayşe', username: 'a@x', profileName: 'System Administrator', userType: 'Standard' }), false);
  assert.equal(isSystemUser({ name: 'Integration User', username: 'i@x', profileName: 'System Administrator' }), true);
  assert.equal(isSystemUser({ name: 'Bot', username: 'b@x', profileName: 'Salesforce API Only System Integrations' }), true);
  assert.equal(isSystemUser({ name: 'Automated Process', username: 'autoproc@00d', userType: 'AutomatedProcess', profileName: '' }), true);
  assert.equal(isSystemUser({ name: 'SİSTEM HESABI', username: 's@x', profileName: '' }), true);
  assert.equal(isSystemUser({ name: 'Apinya', username: 'apinya@x', profileName: '' }), false);
});

test('filterUsers: inactive off by default, system toggle, search across perms and sources', () => {
  const { users } = fixture();
  assert.deepEqual(filterUsers(users).map((u) => u.name), ['Ayşe Admin', 'Integration User', 'Can Satış']);
  assert.equal(filterUsers(users, { includeInactive: true }).length, 4);
  assert.deepEqual(filterUsers(users, { excludeSystem: true }).map((u) => u.name), ['Ayşe Admin', 'Can Satış']);
  assert.deepEqual(filterUsers(users, { search: 'operasyon' }).map((u) => u.name), ['Can Satış']);
  assert.deepEqual(filterUsers(users, { search: 'AUTHOR APEX' }).map((u) => u.name), ['Ayşe Admin', 'Integration User']);
});

test('byPermission and bySource', () => {
  const { users, sources } = fixture();
  const active = filterUsers(users);
  const perm = byPermission(active, PERMS);
  assert.deepEqual(perm.map((r) => r.users.length), [3, 3, 2, 1, 3]);
  assert.deepEqual(perm[0].users.find((x) => x.user.name === 'Can Satış').sources.map(sourceLabel), ['Permission set: Data Admin']);
  const src = bySource(active, sources);
  assert.equal(src[0].source.name, 'System Administrator');
  assert.equal(src[0].userCount, 2);
  const names = src.map((r) => r.source.name);
  assert.ok(names.includes('Data Admin') && names.includes('Operasyon') && names.includes('Standard User'));
  assert.deepEqual(unusedSources(sources, src).map((s) => s.name), []);
  const none = bySource([], sources);
  assert.equal(unusedSources(sources, none).length, 5);
});

test('riskFindings: stale Modify All Data, broad assignments, outdated groups', () => {
  const { users, sources } = fixture();
  let f = riskFindings(users, sources, NOW);
  assert.deepEqual(f.map((x) => x.kind), ['stale']);
  assert.match(f[0].title, /Integration User: Modify All Data var, hiç giriş yapmamış/);
  const old = users.map((u) => (u.name === 'Ayşe Admin' ? { ...u, lastLogin: '2026-07-01T00:00:00.000+0000' } : u));
  f = riskFindings(old, sources, NOW);
  assert.ok(f.some((x) => /Ayşe Admin: Modify All Data var, 152 gündür giriş yok/.test(x.title)));
  assert.ok(!f.some((x) => /Eski Admin/.test(x.title)), 'inactive users are not flagged');

  const many = Array.from({ length: 6 }, (_, i) => ({ AssigneeId: `005M${i}`, PermissionSetId: PS_MAD.Id, Assignee: { Name: `U${i}`, IsActive: true, LastLoginDate: '2026-11-29T00:00:00.000+0000' } }));
  const g2 = [{ ...GROUPS[0], Status: 'Outdated' }];
  const s2 = buildSources([PS_MAD, PS_GROUP], PERMS, { groups: g2 });
  const r2 = resolveRisk({ perms: PERMS, sources: s2, assignments: many });
  f = riskFindings(r2.users, s2, NOW);
  assert.deepEqual(f.map((x) => x.kind), ['broad', 'group']);
  assert.match(f[0].title, /Permission set: Data Admin Modify All Data veriyor ve 6 aktif kullanıcıya atanmış/);
  assert.equal(f[0].severity, 'critical');
  assert.equal(f[1].severity, 'info');
  const five = resolveRisk({ perms: PERMS, sources: s2, assignments: many.slice(0, 5) });
  assert.equal(riskFindings(five.users, s2, NOW).filter((x) => x.kind === 'broad').length, 0);
});

test('daysSince', () => {
  assert.equal(daysSince(null, NOW), null);
  assert.equal(daysSince('bad', NOW), null);
  assert.equal(daysSince('2026-11-20T12:00:00.000+0000', NOW), 10);
});

test('csvRows: one row per user × permission', () => {
  const { users } = fixture();
  const rows = csvRows(users.slice(0, 1));
  assert.equal(rows.length, 4);
  assert.equal(rows[1].Kaynaklar, 'Profil: System Administrator; Oturum permission set: Break Glass');
  assert.equal(rows[0].Önem, 'Kritik');
  const csv = toDelimited(CSV_COLUMNS, rows);
  assert.match(csv.split('\r\n')[0], /^Kullanıcı,Kullanıcı adı,Aktif,Profil,Son giriş,Risk puanı,Yetki,Önem,Kaynaklar$/);
});
