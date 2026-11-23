import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rangeBounds, soqlDateTime, auditQuery, auditCountQuery, auditWhere, mergeRows, auditKind, filterAudit, auditStats, auditCsvRows, parseDay,
} from '../src/lib/auditTrail.js';
import {
  kindOf, interviewQuery, flowVersionQuery, logQuery, logEntryQuery, normalizeRows, filterFlowRows, groupByFlow, flowCsvRows, chunk, flowKey,
} from '../src/lib/flowErrors.js';

const NOW = new Date('2026-11-23T12:00:00Z');

test('rangeBounds: presets, custom inclusive days, all', () => {
  assert.equal(rangeBounds('7d', { now: NOW }).from.toISOString(), '2026-11-16T12:00:00.000Z');
  assert.equal(rangeBounds('1d', { now: NOW }).to, null);
  const c = rangeBounds('custom', { from: '2026-11-01', to: '2026-11-03' });
  assert.equal(c.from.getDate(), 1);
  assert.equal(c.to.getDate(), 4); // end day is inclusive → exclusive next midnight
  assert.deepEqual(rangeBounds('custom', { from: 'bad' }), { from: null, to: null });
  assert.deepEqual(rangeBounds('all'), { from: null, to: null });
  assert.equal(parseDay('2026-13-99'), null);
  assert.equal(parseDay('2026-02-30'), null);
  assert.equal(parseDay("2026-01-01' OR"), null);
});

test('soqlDateTime drops millis and is unquoted UTC', () => {
  assert.equal(soqlDateTime(NOW), '2026-11-23T12:00:00Z');
});

test('auditQuery builds WHERE with dates, user, managed filter and keyset paging', () => {
  const q = auditQuery({ from: NOW, userId: '005gK00008G7T4CQAV', hideManaged: true, before: '2026-11-20T00:00:00.000+0000' });
  assert.match(q, /FROM SetupAuditTrail WHERE CreatedDate >= 2026-11-23T12:00:00Z AND CreatedDate <= 2026-11-20T00:00:00Z AND CreatedById = '005gK00008G7T4CQAV' AND ResponsibleNamespacePrefix = null ORDER BY CreatedDate DESC, Id DESC LIMIT 2000$/);
  assert.equal(auditWhere({}), '');
  assert.throws(() => auditQuery({ userId: "x' OR Id != null" }), /Geçersiz/);
  assert.match(auditQuery({ limit: 99999 }), /LIMIT 2000$/);
  assert.doesNotMatch(auditCountQuery({ before: NOW, from: NOW }), /<=/);
  assert.match(auditCountQuery({ from: NOW }), /^SELECT COUNT\(\) FROM SetupAuditTrail WHERE CreatedDate >= /);
});

test('mergeRows de-duplicates the keyset boundary', () => {
  assert.deepEqual(mergeRows([{ Id: 'a' }, { Id: 'b' }], [{ Id: 'b' }, { Id: 'c' }]).map((r) => r.Id), ['a', 'b', 'c']);
});

const ROWS = [
  { Id: '1', Action: 'suOrgAdminLogin', Section: 'Manage Users', Display: 'Logged in using Login-As access for Ayşe', CreatedById: 'u1', CreatedBy: { Name: 'İsmail' }, CreatedDate: '2026-11-22T10:00:00.000+0000' },
  { Id: '2', Action: 'changedApexClass', Section: 'Apex Class', Display: 'Changed AccountService Apex Class code', CreatedById: 'u2', CreatedBy: { Name: 'Can' }, DelegateUser: 'admin@x.com', CreatedDate: '2026-11-21T10:00:00.000+0000' },
  { Id: '3', Action: 'changedApexClass', Section: 'Apex Class', Display: 'Changed INVOICE Apex Class', CreatedById: 'u2', CreatedBy: { Name: 'Can' }, CreatedDate: '2026-11-20T10:00:00.000+0000' },
  { Id: '4', Action: 'deleteScratchOrg', Section: null, Display: 'Deleted scratch org', CreatedById: 'u3', CreatedBy: { Name: 'Automated Process' }, ResponsibleNamespacePrefix: 'pkg', CreatedDate: '2026-11-19T10:00:00.000+0000' },
];

test('auditKind marks login-as and delegated changes', () => {
  assert.deepEqual(ROWS.map(auditKind), ['login', 'delegate', '', '']);
  assert.equal(auditKind({ Action: 'suNetworkAdminLogout' }), 'login');
});

test('filterAudit: section, no-section, login only, Turkish-safe search', () => {
  assert.deepEqual(filterAudit(ROWS, { section: 'Apex Class' }).map((r) => r.Id), ['2', '3']);
  assert.deepEqual(filterAudit(ROWS, { section: '-' }).map((r) => r.Id), ['4']);
  assert.deepEqual(filterAudit(ROWS, { loginOnly: true }).map((r) => r.Id), ['1', '2']);
  assert.deepEqual(filterAudit(ROWS, { q: 'invoice' }).map((r) => r.Id), ['3']); // I → i, not ı
  assert.deepEqual(filterAudit(ROWS, { q: 'ismail' }).map((r) => r.Id), ['1']);
});

test('auditStats counts by user and section', () => {
  const s = auditStats(ROWS, 2);
  assert.equal(s.total, 4);
  assert.equal(s.loginAs, 2);
  assert.equal(s.users, 3);
  assert.deepEqual(s.byUser[0], { key: 'u2', label: 'Can', count: 2 });
  assert.equal(s.byUser.length, 2);
  assert.deepEqual(s.bySection[0], { key: 'Apex Class', label: 'Apex Class', count: 2 });
  assert.ok(s.allSections.some((x) => x.key === '-' && x.label === '(bölümsüz)'));
});

test('auditCsvRows uses Turkish headers', () => {
  const [r] = auditCsvRows([ROWS[1]]);
  assert.equal(r.Kullanıcı, 'Can');
  assert.equal(r['Temsilci Kullanıcı'], 'admin@x.com');
  assert.equal(auditCsvRows([{ CreatedById: '005gK00008G7T4DQAV', CreatedBy: null }])[0].Kullanıcı, 'Sistem kullanıcısı (005gK00008G7T4D)');
});

// --- Flow errors -----------------------------------------------------------

test('kindOf groups interview statuses', () => {
  assert.equal(kindOf('Error'), 'failed');
  assert.equal(kindOf('Paused'), 'paused');
  assert.equal(kindOf('VersionPaused'), 'paused');
  assert.equal(kindOf('Running'), 'other');
});

test('flow queries: date filters, id validation, null when empty', () => {
  assert.match(interviewQuery({ from: NOW }), /FROM FlowInterview WHERE CreatedDate >= 2026-11-23T12:00:00Z ORDER BY/);
  assert.doesNotMatch(interviewQuery(), /WHERE/);
  assert.equal(flowVersionQuery([]), null);
  assert.equal(flowVersionQuery(["x' OR"]), null);
  assert.match(flowVersionQuery(['301gK00001qUTm6QAG', '301gK00001qUTm6QAG']), /WHERE Id IN \('301gK00001qUTm6QAG'\)$/);
  assert.match(logQuery({ from: NOW }), /WHERE InterviewStatus = 'Error' AND InterviewStartTimestamp >= 2026-11-23T12:00:00Z/);
  assert.match(logEntryQuery(['0Ab000000000001AAA']), /LogEntryType = 'Error'/);
  assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]]);
});

test('normalizeRows joins versions, merges logs by guid, sorts newest first', () => {
  const interviews = [
    { Id: '0Fo1', InterviewStatus: 'Error', Error: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', CurrentElement: 'Update_Account', FlowVersionViewId: '301gK00001qUTm6QAG', Guid: 'g1', CreatedDate: '2026-11-20T10:00:00.000+0000', CreatedBy: { Name: 'Can' } },
    { Id: '0Fo2', InterviewStatus: 'Paused', PauseLabel: 'Onay bekleniyor', FlowVersionViewId: '301gK00001qUTm6', Guid: 'g2', CreatedDate: '2026-11-22T10:00:00.000+0000' },
  ];
  const versions = [{ Id: '301gK00001qUTm6QAG', VersionNumber: 3, MasterLabel: 'Hesap Güncelle', DefinitionId: '300X', Definition: { DeveloperName: 'Account_Update', NamespacePrefix: null } }];
  const logs = [
    { Id: 'L1', FlowDeveloperName: 'Account_Update', FlowInterviewGuid: 'g1', InterviewStatus: 'Error' },
    { Id: 'L2', FlowDeveloperName: 'Case_Close', FlowNamespace: 'ns', FlowLabel: 'Vaka Kapat', FlowVersionNumber: 2, FlowInterviewGuid: 'g9', InterviewStatus: 'Error', InterviewStartTimestamp: '2026-11-21T10:00:00.000+0000' },
  ];
  const entries = [{ FlowInterviewLogId: 'L2', ElementApiName: 'Get_Case', ElementLabel: 'Vaka al', LogEntryTimestamp: '2026-11-21T10:00:05.000+0000' }];
  const rows = normalizeRows(interviews, versions, logs, entries);
  assert.deepEqual(rows.map((r) => r.id), ['0Fo2', 'L2', '0Fo1']);
  assert.equal(rows[0].flowApi, 'Account_Update'); // 15-char version id still resolves
  assert.equal(rows[0].message, 'Bekleme: Onay bekleniyor');
  assert.equal(rows[1].flowApi, 'ns__Case_Close');
  assert.equal(rows[1].element, 'Get_Case (Vaka al)');
  assert.equal(rows[1].time, '2026-11-21T10:00:05.000+0000');
  assert.equal(rows[2].logId, 'L1');
  assert.equal(rows[2].version, 3);

  assert.deepEqual(filterFlowRows(rows, { kind: 'failed' }).map((r) => r.id), ['L2', '0Fo1']);
  assert.deepEqual(filterFlowRows(rows, { flow: 'Account_Update' }).map((r) => r.id), ['0Fo2', '0Fo1']);
  assert.deepEqual(filterFlowRows(rows, { q: 'VALIDATION' }).map((r) => r.id), ['0Fo1']);

  const groups = groupByFlow(rows);
  assert.equal(groups[0].key, 'Account_Update');
  assert.deepEqual([groups[0].total, groups[0].failed, groups[0].paused], [2, 1, 1]);
  assert.equal(groups[0].definitionId, '300X');
  assert.equal(groups[0].last, '2026-11-22T10:00:00.000+0000');
  assert.equal(flowKey({}), '(bilinmeyen flow)');

  const [csv] = flowCsvRows([rows[2]]);
  assert.equal(csv.Durum, 'Hatalı');
  assert.equal(csv.Kaynak, 'FlowInterview');
});
