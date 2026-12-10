import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang } from '../src/i18n/index.js';
import {
  userFactsQuery, frozenQuery, userNotes, ownedObjectList, ownedCountQuery, openItemQueries, isSkippableCountError, ownedCheck,
  cronQuery, cronRows, cronCheck, dashboardQuery, dashboardRows, dashboardCheck, alertMatches, fieldUpdateMatch, alertsCheck,
  membershipQuery, groupSizeQuery, membershipRows, membershipCheck, pendingApprovalsQuery, reportsToQuery, reportsToRows, approvalsCheck,
  userMatcher, apexMatches, flowMatches, automationCheck, MANUAL_ITEMS, manualCheck, levelCounts,
} from '../src/lib/userImpact.js';

setLang('tr');
const ID = '005gK00008Rc8PVQAZ';
const USERNAME = 'ali.veli@acme.com';

test('sorgular: kullanıcı Id escape edilir, beklenen filtreler', () => {
  assert.match(userFactsQuery(ID), /FROM User WHERE Id = '005gK00008Rc8PVQAZ'$/);
  assert.match(userFactsQuery(ID), /Profile\.UserLicense\.Name/);
  assert.equal(frozenQuery("x'y"), "SELECT Id, IsFrozen FROM UserLogin WHERE UserId = 'x\\'y'");
  assert.equal(ownedCountQuery('Account', ID), `SELECT COUNT() FROM Account WHERE OwnerId = '${ID}'`);
  assert.match(cronQuery(ID), /\(OwnerId = '005gK00008Rc8PVQAZ' OR CreatedById = '005gK00008Rc8PVQAZ'\) AND State NOT IN \('COMPLETE', 'DELETED'\)/);
  assert.match(dashboardQuery(ID), /WHERE RunningUserId = '005gK00008Rc8PVQAZ'/);
  assert.match(membershipQuery(ID), /FROM GroupMember WHERE UserOrGroupId = /);
  assert.equal(groupSizeQuery(['00G1', '00G2']), "SELECT GroupId, COUNT(Id) n FROM GroupMember WHERE GroupId IN ('00G1', '00G2') GROUP BY GroupId");
  assert.match(pendingApprovalsQuery(ID), /FROM ProcessInstanceWorkitem WHERE ActorId = /);
  assert.match(reportsToQuery(ID), /IsActive = true AND \(ManagerId = '005gK00008Rc8PVQAZ' OR DelegatedApproverId = '005gK00008Rc8PVQAZ'\)/);
  const open = openItemQueries(ID);
  assert.deepEqual(open.map((o) => o.key), ['Case', 'Opportunity', 'Task', 'Lead']);
  assert.match(open[3].soql, /IsConverted = false/);
});

test('userNotes: kendi kullanıcın, pasif, dondurulmuş, sistem kullanıcısı', () => {
  const u = { Id: ID, IsActive: false, UserType: 'AutomatedProcess' };
  const notes = userNotes(u, { frozen: true, myUserId: '005gK00008Rc8PV' });
  assert.deepEqual(notes.map((n) => n.tone), ['danger', 'warn', 'info', 'info']);
  assert.deepEqual(userNotes({ Id: ID, IsActive: true, UserType: 'Standard' }, { myUserId: '005000000000001' }), []);
  assert.deepEqual(userNotes(null), []);
});

test('ownedObjectList: standart + özel, custom setting / mdt / sorgulanamayan hariç, üst sınır', () => {
  const sobjects = [
    { name: 'Account', label: 'Account', queryable: true },
    { name: 'Case', label: 'Case', queryable: true },
    { name: 'Lead', label: 'Lead', queryable: false },
    { name: 'Zeta__c', label: 'Zeta', custom: true, queryable: true },
    { name: 'Alpha__c', label: 'Alpha', custom: true, queryable: true },
    { name: 'Setting__c', label: 'S', custom: true, customSetting: true, queryable: true },
    { name: 'Type__mdt', label: 'T', custom: true, queryable: true },
    { name: 'Alpha__Share', label: 'AS', custom: true, queryable: true },
    { name: 'Hidden__c', label: 'H', custom: true, queryable: false },
  ];
  const r = ownedObjectList(sobjects);
  assert.deepEqual(r.objects, ['Account', 'Case', 'Alpha__c', 'Zeta__c']);
  assert.equal(r.capped, false);
  const c = ownedObjectList(sobjects, { max: 3 });
  assert.deepEqual(c.objects, ['Account', 'Case', 'Alpha__c']);
  assert.equal(c.capped, true);
  assert.equal(c.total, 4);
});

test('isSkippableCountError: OwnerId olmayan nesne sessizce atlanır', () => {
  assert.equal(isSkippableCountError({ code: 'INVALID_FIELD', message: "No such column 'OwnerId'" }), true);
  assert.equal(isSkippableCountError({ code: 'INVALID_TYPE' }), true);
  assert.equal(isSkippableCountError({ message: 'Salesforce API hatası (500)' }), false);
});

test('ownedCheck: kayıt yok / kayıt var / açık işler / üst sınır notu', () => {
  assert.equal(ownedCheck([{ object: 'Account', count: 0 }], []).level, 'ok');
  assert.equal(ownedCheck([], [], { failed: 2 }).level, 'manual');
  const r = ownedCheck([{ object: 'Account', count: 25 }, { object: 'Contact', count: 3 }], [{ key: 'Case', count: 0 }]);
  assert.equal(r.level, 'warn');
  assert.match(r.summary, /2 nesnede 28 kaydın sahibi\. Kayıtlar/);
  const o = ownedCheck([{ object: 'Case', count: 4 }], [{ key: 'Case', count: 2 }, { key: 'Task', count: null }], { capped: true, total: 200, max: 150 });
  assert.match(o.summary, /2 açık iş/);
  assert.match(o.notes[0], /ilk 150 nesne.*toplam 200/);
});

test('cronRows / cronCheck: sahibi = sorun, yalnızca oluşturan = dikkat', () => {
  const rows = cronRows([
    { Id: '08e1', CronJobDetail: { Name: 'B', JobType: '7' }, OwnerId: '005000000000002AAA', NextFireTime: '2026-12-10T01:00:00.000+0000' },
    { Id: '08e2', CronJobDetail: { Name: 'A', JobType: '7' }, OwnerId: ID, NextFireTime: '2026-12-11T01:00:00.000+0000' },
  ], ID);
  assert.deepEqual(rows.map((r) => [r.name, r.level]), [['A', 'fail'], ['B', 'warn']]);
  assert.equal(cronCheck(rows).level, 'fail');
  assert.match(cronCheck(rows).summary, /^1 zamanlanmış iş/);
  assert.equal(cronCheck(rows.filter((r) => !r.owner)).level, 'warn');
  assert.equal(cronCheck([]).level, 'ok');
});

test('dashboardRows / dashboardCheck: SpecifiedUser sorun, dinamik dikkat', () => {
  const rows = dashboardRows([{ Id: '01Z1', Title: 'Dyn', Type: 'LoggedInUser' }, { Id: '01Z2', Title: 'Fixed', Type: 'SpecifiedUser', FolderName: 'F' }]);
  assert.deepEqual(rows.map((r) => r.title), ['Fixed', 'Dyn']);
  assert.equal(dashboardCheck(rows).level, 'fail');
  assert.equal(dashboardCheck(rows.slice(1)).level, 'warn');
  assert.equal(dashboardCheck([]).level, 'ok');
});

test('alertMatches / fieldUpdateMatch: kullanıcı adı alıcı, cc e-posta, lookup atama', () => {
  const meta = {
    recipients: [{ type: 'owner', recipient: null }, { type: 'user', recipient: 'Ali.Veli@acme.com' }, { type: 'user', recipient: 'other@acme.com' }, { type: 'role', recipient: 'CEO' }],
    ccEmails: ['ali@acme.com', 'x@y.com'],
  };
  assert.deepEqual(alertMatches(meta, { username: USERNAME, email: 'ALI@acme.com' }).map((m) => [m.how, m.level]), [['recipient', 'fail'], ['cc', 'warn']]);
  assert.deepEqual(alertMatches(null, { username: USERNAME }), []);
  assert.deepEqual(alertMatches({ recipients: [{ type: 'user', recipient: 'x' }] }, { username: '' }), []);
  assert.deepEqual(fieldUpdateMatch({ field: 'OwnerId', lookupValue: USERNAME, lookupValueType: 'User', operation: 'LookupValue' }, { username: USERNAME }), { field: 'OwnerId', value: USERNAME, level: 'fail' });
  assert.equal(fieldUpdateMatch({ field: 'OwnerId', lookupValue: 'Support', lookupValueType: 'Queue' }, { username: 'Support' }), null);
  assert.equal(fieldUpdateMatch({ field: 'Priority', literalValue: 'High', lookupValue: null }, { username: USERNAME }), null);
});

test('alertsCheck: sonuç, üst sınır ve okunamayanlar', () => {
  assert.equal(alertsCheck([], { alertsTotal: 2, alertsRead: 2, updatesTotal: 1, updatesRead: 1 }).level, 'ok');
  const capped = alertsCheck([], { alertsTotal: 300, alertsRead: 200 });
  assert.equal(capped.level, 'manual');
  assert.match(capped.notes[0], /300 email alert'in yalnızca ilk 200/);
  const r = alertsCheck([{ kind: 'alert', id: '01W1', level: 'fail' }, { kind: 'alert', id: '01W1', level: 'warn' }, { kind: 'fieldUpdate', id: '04Y1', level: 'fail' }], { alertsTotal: 1, alertsRead: 1 });
  assert.equal(r.level, 'fail');
  assert.match(r.summary, /^1 email alert ve 1 field update/);
});

test('membershipRows / membershipCheck: tek üyeli kuyruk önce', () => {
  const rows = membershipRows([
    { GroupId: '00G1', Group: { Name: 'Sales', Type: 'Regular' } },
    { GroupId: '00G2', Group: { Name: 'Support', Type: 'Queue' } },
    { GroupId: '00G3', Group: { Name: 'Alone', Type: 'Queue' } },
  ], { '00G1': 5, '00G2': 3, '00G3': 1 });
  assert.deepEqual(rows.map((r) => r.name), ['Alone', 'Support', 'Sales']);
  assert.equal(rows[0].sole, true);
  const c = membershipCheck(rows);
  assert.equal(c.level, 'warn');
  assert.match(c.summary, /1 kuyruğun tek üyesi/);
  assert.match(membershipCheck(rows.slice(1)).summary, /2 grup \/ kuyruk üyeliği \(1 kuyruk\)/);
  assert.equal(membershipCheck([]).level, 'ok');
});

test('reportsToRows / approvalsCheck', () => {
  const rows = reportsToRows([{ Id: '0051', Name: 'A', ManagerId: ID }, { Id: '0052', Name: 'B', DelegatedApproverId: ID.slice(0, 15) }], ID);
  assert.deepEqual(rows.map((r) => [r.manager, r.delegate]), [[true, false], [false, true]]);
  assert.equal(approvalsCheck([], []).level, 'ok');
  const c = approvalsCheck([{ Id: '04i1' }], rows);
  assert.equal(c.level, 'warn');
  assert.match(c.summary, /^1 onay bu kullanıcıyı bekliyor, 1 aktif kullanıcının yöneticisi, 1 aktif kullanıcının vekil onaylayıcısı\./);
});

test('userMatcher: 15/18 Id büyük-küçük harf duyarlı, kullanıcı adı duyarsız, sınırlar', () => {
  const m = userMatcher({ id: ID, username: USERNAME });
  assert.deepEqual(m(`x = '${ID}';`).map((x) => x.kind), ['id']);
  assert.deepEqual(m(`x = '${ID.slice(0, 15)}';`).map((x) => x.kind), ['id']);
  assert.deepEqual(m(`x = '${ID.slice(0, 15).toLowerCase()}';`), []);
  assert.deepEqual(m(`x = 'A${ID}';`), []);
  assert.deepEqual(m(`u = 'ALI.VELI@acme.com'`).map((x) => x.kind), ['username']);
  assert.deepEqual(m('u = ali.veli@acme.com.uat'), []);
  assert.deepEqual(m('u = xali.veli@acme.com'), []);
  assert.deepEqual(m('u = ali.veli@acme.com.'), [{ kind: 'username', match: 'ali.veli@acme.com', index: 4 }]);
  assert.deepEqual(userMatcher({})('anything'), []);
});

test('apexMatches: satır numarası, yorumlar sayılmaz, gizli gövde', () => {
  const body = [
    'public class X {',
    `  // owner '${ID}'`,
    `  Id owner = '${ID}';`,
    '  /* ali.veli@acme.com */',
    "  String u = 'ali.veli@acme.com';",
    '}',
  ].join('\n');
  const r = apexMatches(body, userMatcher({ id: ID, username: USERNAME }));
  assert.deepEqual(r.map((x) => [x.line, x.kind]), [[3, 'id'], [5, 'username']]);
  assert.equal(r[0].text, `Id owner = '${ID}';`);
  assert.deepEqual(apexMatches('(hidden)', userMatcher({ id: ID })), []);
});

test('flowMatches: öğe türü, adı ve yol', () => {
  const meta = {
    label: 'F',
    recordUpdates: [{ name: 'Set_Owner', inputAssignments: [{ field: 'OwnerId', value: { stringValue: ID, elementReference: null } }] }],
    decisions: [{ name: 'Is_Ali', rules: [{ conditions: [{ rightValue: { stringValue: 'ali.veli@acme.com' } }] }] }],
    start: { filters: [{ value: { stringValue: ID.slice(0, 15) } }] },
    variables: [{ name: 'v', value: null }],
  };
  const r = flowMatches(meta, userMatcher({ id: ID, username: USERNAME }));
  assert.deepEqual(r.map((x) => [x.elementType, x.element, x.path, x.kind]), [
    ['recordUpdates', 'Set_Owner', 'inputAssignments[0].value.stringValue', 'id'],
    ['decisions', 'Is_Ali', 'rules[0].conditions[0].rightValue.stringValue', 'username'],
    ['start', 'start', 'filters[0].value.stringValue', 'id'],
  ]);
  assert.deepEqual(flowMatches(null, () => []), []);
});

test('automationCheck: bulgu, üst sınır, okunamayan', () => {
  assert.equal(automationCheck({}, { flowsTotal: 2, flowsRead: 2 }).level, 'ok');
  assert.equal(automationCheck({}, { flowsTotal: 200, flowsRead: 150 }).level, 'manual');
  const r = automationCheck({ flows: [{ flow: 'A' }, { flow: 'A' }], apex: [{ name: 'X' }, { name: 'Y' }] }, { flowsTotal: 1, flowsRead: 1, flowsFailed: 1 });
  assert.equal(r.level, 'fail');
  assert.match(r.summary, /^1 flow ve 2 Apex/);
  assert.equal(r.notes.length, 2);
});

test('manualCheck ve levelCounts', () => {
  assert.equal(manualCheck().level, 'manual');
  assert.ok(MANUAL_ITEMS.length >= 8 && MANUAL_ITEMS.every((i) => i.label));
  assert.deepEqual(levelCounts([{ level: 'fail' }, { level: 'warn' }, { level: 'fail' }, { level: 'ok' }]), { fail: 2, warn: 1, manual: 0, ok: 1 });
});
