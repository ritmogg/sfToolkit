import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeCron, possessive, cronJobTypeLabel, asyncQuery, cronQuery, jobProblem, jobDuration, formatDuration, relativeTime,
  filterJobs, jobStats, jobCsvRows, sortCron, className,
} from '../src/lib/jobs.js';
import {
  usageSeverity, daysUntil, expirySeverity, expiryText, sortFindings, severityCounts, limitFindings, recordCountRows, licenseRows,
  licenseFindings, certRows, certFindings, trialFinding, loginAggQuery, failedLoginRows, failedLoginTotals, loginFindings,
  userFindings, recordApiSnapshot, apiTrend, dayKey, NEVER_LOGGED_IN_QUERY, FROZEN_QUERY,
} from '../src/lib/health.js';
import { limitRows } from '../src/lib/records.js';
import { setLang } from '../src/i18n/index.js';

const NOW = new Date('2026-11-23T12:00:00Z');

test('describeCron: common schedules', () => {
  assert.equal(describeCron('0 0 2 * * ?'), 'Her gün 02:00');
  assert.equal(describeCron('0 0 2 ? * *'), 'Her gün 02:00');
  assert.equal(describeCron('0 0 * ? * MON-FRI'), 'Hafta içi her saat başı');
  assert.equal(describeCron('0 0 * ? * 2-6'), 'Hafta içi her saat başı');
  assert.equal(describeCron('0 30 6 1 * ?'), "Her ayın 1'i 06:30");
  assert.equal(describeCron('0 59 6,11,16,23 ? * *'), 'Her gün 06:59, 11:59, 16:59 ve 23:59');
  assert.equal(describeCron('0 37 10 ? * 1,2,3,4,5,6,7'), 'Her gün 10:37');
  assert.equal(describeCron('0 0 9 ? * 1,7'), 'Hafta sonu 09:00');
  assert.equal(describeCron('0 0 8 ? * MON,WED'), 'Her Pazartesi ve Çarşamba 08:00');
  assert.equal(describeCron('0 15 * * * ?'), 'Her saat 15. dakikada');
  assert.equal(describeCron('0 0/15 * * * ?'), '15 dakikada bir');
  assert.equal(describeCron('0 0 9-17 ? * MON-FRI'), 'Hafta içi 09:00–17:59 arası her saat başı');
  assert.equal(describeCron('0 0 */4 * * ?'), '4 saatte bir (:00)');
});

test('describeCron: month days, L/W/#, months and years', () => {
  assert.equal(describeCron('0 0 0 L * ?'), 'Her ayın son günü 00:00');
  assert.equal(describeCron('0 0 18 LW * ?'), 'Her ayın son iş günü 18:00');
  assert.equal(describeCron('0 0 7 15W * ?'), 'Her ayın 15. gününe en yakın iş günü 07:00');
  assert.equal(describeCron('0 0 10 ? * 6L'), 'Her ayın son Cuma günü 10:00');
  assert.equal(describeCron('0 0 10 ? * 2#1'), 'Her ayın 1. Pazartesi günü 10:00');
  assert.equal(describeCron('0 0 3 1,15 * ?'), "Her ayın 1'i ve 15'i 03:00");
  assert.equal(describeCron('0 0 3 20 * ?'), "Her ayın 20'si 03:00");
  assert.equal(describeCron('0 0 0 1 JAN ?'), 'Her yıl 1 Ocak 00:00');
  assert.equal(describeCron('0 0 6 ? 1,7 MON'), 'Ocak ve Temmuz ayında her Pazartesi 06:00');
  assert.equal(describeCron('0 0 12 25 12 ? 2026'), 'Her yıl 25 Aralık 12:00 (yalnızca 2026)');
  assert.equal(describeCron('0 0 * * * ?'), 'Her saat başı');
  assert.equal(describeCron('30 5 4 * * ?'), 'Her gün 04:05:30');
});

test('describeCron / durations in English', () => {
  setLang('en');
  try {
    assert.equal(describeCron('0 0 2 * * ?'), 'Every day at 02:00');
    assert.equal(describeCron('0 0 * ? * MON-FRI'), 'Weekdays, every hour on the hour');
    assert.equal(describeCron('0 0 3 1,15 * ?'), 'Every month on the 1st and 15th at 03:00');
    assert.equal(describeCron('0 0 10 ? * 2#1'), 'The 1st Monday of every month at 10:00');
    assert.equal(describeCron('0 0 6 ? 1,7 MON'), 'Every Monday in January and July at 06:00');
    assert.equal(describeCron('0 0 12 25 12 ? 2026'), 'Every year on December 25 at 12:00 (only in 2026)');
    assert.equal(describeCron('0 0/15 * * * ?'), 'Every 15 minutes');
    assert.equal(relativeTime('2026-11-23T15:05:00Z', NOW), 'in 3 h 5 min');
    assert.equal(expiryText(-3), 'expired 3 days ago');
    assert.equal(cronJobTypeLabel('P'), 'System / other (P)');
  } finally {
    setLang('tr');
  }
});

test('describeCron: invalid or unsupported → null', () => {
  for (const bad of [null, '', 'foo', '0 0 2 * *', '0 0 25 * * ?', '0 61 2 * * ?', '0 0 2 * * 9', '0 0 2 32 * ?', '0 0 2 * * ? 20xx', '0 0 2 ? FOO *', '0 0 5-3 * * ?']) {
    assert.equal(describeCron(bad), null, String(bad));
  }
});

test('possessive suffixes', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 20, 23, 30, 31].map(possessive),
    ["1'i", "2'si", "3'ü", "4'ü", "5'i", "6'sı", "7'si", "8'i", "9'u", "10'u", "11'i", "20'si", "23'ü", "30'u", "31'i"]);
});

test('labels and queries', () => {
  assert.equal(cronJobTypeLabel('7'), 'Zamanlanmış Apex');
  assert.equal(cronJobTypeLabel('P'), 'Sistem / diğer (P)');
  assert.equal(cronJobTypeLabel(null), 'Bilinmiyor');
  assert.match(cronQuery(), /FROM CronTrigger/);
  const q = asyncQuery({ range: '7d', now: NOW });
  assert.match(q, /CreatedDate >= 2026-11-16T12:00:00Z/);
  assert.match(q, /JobType NOT IN \('BatchApexWorker', 'TestRequest', 'TestWorker'\)/);
  assert.doesNotMatch(asyncQuery({ includeWorkers: true, includeTests: true, now: NOW }), /NOT IN/);
  assert.match(asyncQuery({ range: 'bogus', now: NOW }), /2026-11-22T12:00:00Z/);
});

const jobs = [
  { Id: '1', JobType: 'BatchApex', ApexClass: { Name: 'Cleanup', NamespacePrefix: null }, Status: 'Completed', NumberOfErrors: 2, CreatedDate: '2026-11-23T10:00:00.000+0000', CompletedDate: '2026-11-23T10:01:05.000+0000', CreatedBy: { Name: 'Ayşe' } },
  { Id: '2', JobType: 'Queueable', ApexClass: { Name: 'Sync', NamespacePrefix: 'pkg' }, Status: 'Failed', NumberOfErrors: 0, ExtendedStatus: 'First error: Limit', CreatedDate: '2026-11-23T09:00:00.000+0000', CompletedDate: '2026-11-23T09:00:00.500+0000' },
  { Id: '3', JobType: 'Future', ApexClass: { Name: 'Cleanup' }, MethodName: 'run', Status: 'Completed', NumberOfErrors: 0, CreatedDate: '2026-11-23T08:00:00.000+0000', CompletedDate: '2026-11-23T08:00:02.000+0000' },
  { Id: '4', JobType: 'BatchApex', ApexClass: { Name: 'Iyilestir' }, Status: 'Processing', CreatedDate: '2026-11-23T11:00:00.000+0000', CompletedDate: null },
  { Id: '5', JobType: 'Queueable', ApexClass: { Name: 'Sync', NamespacePrefix: 'pkg' }, Status: 'Aborted', CreatedDate: '2026-11-23T07:00:00.000+0000', CompletedDate: '2026-11-23T07:00:01.000+0000' },
];

test('job problems, duration, formatting', () => {
  assert.deepEqual(jobs.map(jobProblem), ['errors', 'failed', '', '', 'aborted']);
  assert.equal(jobProblem({ Status: 'Completed', ExtendedStatus: 'warn' }), 'errors');
  assert.equal(className(jobs[1]), 'pkg__Sync');
  assert.equal(jobDuration(jobs[0]), 65000);
  assert.equal(jobDuration(jobs[3], NOW), 3600000);
  assert.equal(jobDuration({ Status: 'Completed', CreatedDate: '2026-11-23T08:00:00Z' }), null);
  assert.equal(formatDuration(500), '<1 sn');
  assert.equal(formatDuration(65000), '1 dk 5 sn');
  assert.equal(formatDuration(120000), '2 dk');
  assert.equal(formatDuration(3720000), '1 sa 2 dk');
  assert.equal(formatDuration(2 * 86400000 + 3600000), '2 g 1 sa');
  assert.equal(formatDuration(null), '');
  assert.equal(relativeTime('2026-11-23T15:05:00Z', NOW), '3 sa 5 dk sonra');
  assert.equal(relativeTime('2026-11-23T11:48:00Z', NOW), '12 dk önce');
  assert.equal(relativeTime('2026-11-23T12:00:10Z', NOW), 'şimdi');
});

test('filterJobs and jobStats', () => {
  assert.deepEqual(filterJobs(jobs, { type: 'Queueable' }).map((j) => j.Id), ['2', '5']);
  assert.deepEqual(filterJobs(jobs, { status: 'Failed' }).map((j) => j.Id), ['2']);
  assert.deepEqual(filterJobs(jobs, { q: 'İYİLEŞTİR'.replace('Ş', 'S') }).map((j) => j.Id), ['4']);
  assert.deepEqual(filterJobs(jobs, { q: 'limit' }).map((j) => j.Id), ['2']);
  assert.deepEqual(filterJobs(jobs, { problemsOnly: true }).map((j) => j.Id), ['1', '2', '5']);
  const s = jobStats(jobs);
  assert.equal(s.total, 5);
  assert.equal(s.problems, 3);
  assert.equal(s.failed, 1);
  assert.equal(s.running, 1);
  assert.equal(s.itemErrors, 2);
  assert.equal(s.byStatus[0].key, 'Completed');
  assert.equal(s.byStatus[0].count, 2);
  assert.deepEqual(s.byClass.map((c) => [c.key, c.count, c.problems]), [['pkg__Sync', 2, 2], ['Cleanup', 2, 1], ['Iyilestir', 1, 0]]);
  const csv = jobCsvRows(jobs);
  assert.equal(csv[0]['Süre (sn)'], 65);
  assert.equal(csv[1].Durum, 'Başarısız');
});

test('sortCron by next fire time, nulls last', () => {
  const rows = [
    { CronJobDetail: { Name: 'b' }, NextFireTime: null },
    { CronJobDetail: { Name: 'a' }, NextFireTime: '2026-11-24T00:00:00Z' },
    { CronJobDetail: { Name: 'c' }, NextFireTime: '2026-11-23T13:00:00Z' },
  ];
  assert.deepEqual(sortCron(rows).map((r) => r.CronJobDetail.Name), ['c', 'a', 'b']);
});

test('severity rules', () => {
  assert.equal(usageSeverity(0.79), null);
  assert.equal(usageSeverity(0.8), 'warning');
  assert.equal(usageSeverity(0.95), 'critical');
  assert.equal(usageSeverity(NaN), null);
  assert.equal(daysUntil('2026-12-03', NOW), 9);
  assert.equal(daysUntil('2026-11-20T00:00:00.000+0000', NOW), -4);
  assert.equal(daysUntil(null, NOW), null);
  assert.equal(expirySeverity(91), null);
  assert.equal(expirySeverity(90), 'warning');
  assert.equal(expirySeverity(30), 'critical');
  assert.equal(expirySeverity(-5), 'critical');
  assert.equal(expiryText(-3), '3 gün önce doldu');
  assert.equal(expiryText(0), 'bugün doluyor');
  const sorted = sortFindings([
    { severity: 'info', area: 'A', title: 'x' },
    { severity: 'warning', area: 'Limit', title: 'b', pct: 0.85 },
    { severity: 'critical', area: 'Sertifika', title: 'c' },
    { severity: 'warning', area: 'Limit', title: 'a', pct: 0.9 },
  ]);
  assert.deepEqual(sorted.map((f) => f.title), ['c', 'a', 'b', 'x']);
  assert.deepEqual(severityCounts(sorted), { critical: 1, warning: 2, info: 1 });
});

test('limit findings and record counts', () => {
  const rows = limitRows({
    DataStorageMB: { Max: 5, Remaining: 0 },
    DailyApiRequests: { Max: 1000, Remaining: 150 },
    HourlyODataCallout: { Max: 100, Remaining: 90 },
    Empty: { Max: 0, Remaining: 0 },
  });
  const f = limitFindings(rows);
  assert.deepEqual(f.map((x) => [x.severity, x.area, x.title]), [['critical', 'Depolama', 'Veri depolama'], ['warning', 'API', 'Günlük API çağrısı']]);
  assert.match(f[0].href, /^#\/limits\?q=DataStorageMB$/);
  assert.deepEqual(recordCountRows({ sObjects: [{ name: 'A', count: 1 }, { name: 'B', count: 9 }, { name: 'C' }, null] }), [{ name: 'B', count: 9 }, { name: 'A', count: 1 }]);
  assert.deepEqual(recordCountRows(null), []);
});

test('licenses: near capacity and expiring PSLs', () => {
  const rows = licenseRows(
    [{ Id: 'u1', Name: 'Salesforce', TotalLicenses: 4, UsedLicenses: 4, Status: 'Active' },
      { Id: 'u2', Name: 'Chatter Free', TotalLicenses: 5000, UsedLicenses: 1, Status: 'Active' },
      { Id: 'u3', Name: 'Disabled', TotalLicenses: 1, UsedLicenses: 1, Status: 'Disabled' }],
    [{ Id: 'p1', MasterLabel: 'CRM User', TotalLicenses: 10, UsedLicenses: 8, Status: 'Active', ExpirationDate: '2026-12-10' },
      { Id: 'p2', MasterLabel: 'Empty', TotalLicenses: 2, UsedLicenses: 0, Status: 'Active' }],
  );
  assert.equal(rows[0].label, 'Salesforce');
  const f = licenseFindings(rows, NOW);
  assert.deepEqual(f.map((x) => [x.severity, x.title]), [
    ['critical', 'Kullanıcı lisansı: Salesforce'],
    ['warning', 'İzin seti lisansı: CRM User'],
    ['critical', 'İzin seti lisansı: CRM User'],
  ]);
  assert.match(f[0].detail, /Boş lisans yok/);
  assert.match(f[2].detail, /16 gün kaldı/);
});

test('certificates and trial', () => {
  const rows = certRows([
    { Id: 'c1', DeveloperName: 'far', MasterLabel: 'Far', ExpirationDate: '2028-01-01T00:00:00.000+0000' },
    { Id: 'c2', DeveloperName: 'soon', MasterLabel: 'Soon', ExpirationDate: '2027-01-15T00:00:00.000+0000' },
    { Id: 'c3', DeveloperName: 'gone', MasterLabel: 'Gone', ExpirationDate: '2026-11-01T00:00:00.000+0000' },
  ], NOW);
  assert.deepEqual(rows.map((r) => [r.name, r.severity]), [['gone', 'critical'], ['soon', 'warning'], ['far', null]]);
  const f = certFindings(rows);
  assert.equal(f.length, 2);
  assert.match(f[0].detail, /Süresi doldu: 2026-11-01/);
  assert.deepEqual(trialFinding({ TrialExpirationDate: null }, NOW), []);
  assert.equal(trialFinding({ TrialExpirationDate: '2026-12-01T00:00:00.000+0000' }, NOW)[0].severity, 'critical');
});

test('failed logins: merge windows, drop successes, findings', () => {
  assert.match(loginAggQuery(NOW), /LoginTime >= 2026-11-23T12:00:00Z GROUP BY UserId, Status$/);
  const day = [{ UserId: 'u1', Status: 'Invalid Password', n: 6, lastAt: '2026-11-23T11:00:00.000+0000' }, { UserId: 'u1', Status: 'Success', n: 30 }];
  const week = [{ UserId: 'u1', Status: 'Invalid Password', n: 9, lastAt: '2026-11-23T11:00:00.000+0000' }, { UserId: 'u2', Status: 'Password Lockout', n: 1, lastAt: '2026-11-19T00:00:00.000+0000' }, { UserId: 'u2', Status: 'Success', n: 3 }];
  const rows = failedLoginRows(day, week);
  assert.deepEqual(rows.map((r) => [r.userId, r.status, r.day, r.week]), [['u1', 'Invalid Password', 6, 9], ['u2', 'Password Lockout', 0, 1]]);
  assert.deepEqual(failedLoginTotals(rows), { day: 6, week: 10, users: 2 });
  const f = loginFindings(rows, new Map([['u1', 'Ali']]));
  assert.deepEqual(f.map((x) => [x.severity, x.title]), [['warning', 'Başarısız giriş: Ali']]);
  assert.equal(loginFindings([{ userId: 'u3', day: 25 }])[0].severity, 'critical');
});

test('user findings and queries', () => {
  assert.match(NEVER_LOGGED_IN_QUERY, /LastLoginDate = null AND UserType NOT IN \('AutomatedProcess'/);
  assert.match(FROZEN_QUERY, /UserLogin WHERE IsFrozen = true/);
  const f = userFindings({ neverLoggedIn: [{ CreatedDate: '2026-11-01T00:00:00.000+0000' }, { CreatedDate: '2026-11-22T00:00:00.000+0000' }], frozen: [{}] }, NOW);
  assert.deepEqual(f.map((x) => x.title), ['1 aktif kullanıcı hiç giriş yapmadı', '1 aktif kullanıcı donduruldu']);
  assert.deepEqual(userFindings({}, NOW), []);
});

test('API usage snapshots keep daily max and trim old days', () => {
  let store = recordApiSnapshot({}, 'org1', { used: 100, max: 1000 }, NOW);
  store = recordApiSnapshot(store, 'org1', { used: 50, max: 1000 }, new Date(NOW.getTime() + 3600000));
  assert.equal(store.org1[dayKey(NOW)].used, 100);
  store = recordApiSnapshot(store, 'org1', { used: 300, max: 1000 }, new Date(NOW.getTime() + 7200000));
  assert.equal(store.org1[dayKey(NOW)].used, 300);
  store.org1['2020-01-01'] = { used: 1, max: 1 };
  store = recordApiSnapshot(store, 'org2', { used: 1, max: 10 }, NOW);
  store = recordApiSnapshot(store, 'org1', { used: 1, max: 1000 }, NOW);
  assert.equal(store.org1['2020-01-01'], undefined);
  assert.ok(store.org2);
  const trend = apiTrend(store, 'org1', 3, NOW);
  assert.equal(trend.length, 3);
  assert.equal(trend[2].day, dayKey(NOW));
  assert.equal(trend[2].pct, 0.3);
  assert.equal(trend[0].used, null);
  assert.equal(recordApiSnapshot(null, 'o', { used: 1, max: 2 }, NOW).o[dayKey(NOW)].max, 2);
});
