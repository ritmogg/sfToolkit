import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVELS, worst, parseSfHost, sandboxFromUsername, orgCheck, hostOf, classifyEndpoint, endpointRows, endpointCheck, jobRows, jobsCheck,
  usersCheck, personalDataQueries, personalDataCheck, deliverabilityCheck, outboundFromMetadata, levelCounts, REAL_USER_COUNT_QUERY,
  REAL_USER_SAMPLE_QUERY, CRON_WAITING_QUERY, SETUP_PATHS,
} from '../src/lib/refreshCheck.js';

test('worst level', () => {
  assert.equal(worst(['ok', 'warn', 'manual']), 'warn');
  assert.equal(worst(['ok', 'fail', 'warn']), 'fail');
  assert.equal(worst([]), 'ok');
  assert.equal(worst(['nope']), 'ok');
  assert.ok(LEVELS.fail.rank < LEVELS.ok.rank);
});

test('parseSfHost / sandboxFromUsername', () => {
  assert.deepEqual(parseSfHost('acme--uat.sandbox.my.salesforce.com'), { myDomain: 'acme', sandbox: 'uat', prodHost: 'acme.my.salesforce.com', kind: 'sandbox' });
  assert.deepEqual(parseSfHost('acme--partial.my.salesforce.com'), { myDomain: 'acme', sandbox: 'partial', prodHost: 'acme.my.salesforce.com', kind: null });
  assert.equal(parseSfHost('ACME.my.salesforce.com').sandbox, null);
  assert.equal(parseSfHost('my-co-1.my.salesforce.com').myDomain, 'my-co-1');
  assert.equal(parseSfHost('orgfarm-1569738afc-dev-ed.develop.my.salesforce.com').kind, 'develop');
  assert.equal(parseSfHost('example.com').myDomain, null);
  assert.equal(parseSfHost(undefined).myDomain, null);
  assert.equal(sandboxFromUsername('ali@acme.com.uat'), 'uat');
  assert.equal(sandboxFromUsername('ali@acme.com'), null);
  assert.equal(sandboxFromUsername(''), null);
});

test('orgCheck: sandbox ok, developer warn, production fail', () => {
  const sb = orgCheck({ Name: 'Acme', IsSandbox: true, InstanceName: 'CS1', OrganizationType: 'Enterprise Edition' }, { host: 'acme--uat.sandbox.my.salesforce.com' });
  assert.equal(sb.level, 'ok');
  assert.equal(sb.sandbox, 'uat');
  assert.ok(sb.facts.some(([k, v]) => k === 'Prod My Domain' && v === 'acme.my.salesforce.com'));
  const byUser = orgCheck({ IsSandbox: true }, { host: 'weird.host', username: 'a@b.com.qa' });
  assert.equal(byUser.sandbox, 'qa');
  assert.equal(orgCheck({ IsSandbox: false, OrganizationType: 'Developer Edition' }).level, 'warn');
  const prod = orgCheck({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });
  assert.equal(prod.level, 'fail');
  assert.equal(prod.production, true);
  assert.equal(orgCheck(null).level, 'manual');
});

test('hostOf / classifyEndpoint', () => {
  assert.equal(hostOf('https://API.Acme.com/v1?x=1'), 'api.acme.com');
  assert.equal(hostOf('api.acme.com/path'), 'api.acme.com');
  assert.equal(hostOf(''), null);
  assert.equal(hostOf('http://'), null);
  const prodHosts = ['acme.my.salesforce.com', 'erp.acme.com'];
  const c = (u) => classifyEndpoint(u, { prodHosts }).level;
  assert.equal(c('https://erp.acme.com/api'), 'fail');
  assert.equal(c('https://x.erp.acme.com'), 'fail');
  assert.equal(c('https://acme.my.salesforce.com'), 'fail');
  assert.equal(c('https://other.my.salesforce.com'), 'fail'); // some production org
  assert.equal(c('https://acme--uat.sandbox.my.salesforce.com'), 'ok');
  assert.equal(c('https://api-uat.acme.com'), 'ok');
  assert.equal(c('https://test.payments.com'), 'ok');
  assert.equal(c('https://payments.com/sandbox'), 'warn'); // only the host counts
  assert.equal(c('https://api.staging2.acme.com'), 'ok');
  assert.equal(c('https://latest.acme.com'), 'warn'); // "test" inside a word is not a hint
  assert.equal(c('https://developer.acme.com'), 'warn');
  assert.equal(c('http://localhost:8080'), 'ok');
  assert.equal(c('https://api.acme.com'), 'warn');
  assert.equal(c('https://login.salesforce.com'), 'ok');
  assert.equal(c(''), 'manual');
});

test('endpointRows / endpointCheck', () => {
  const rows = endpointRows({
    namedCredentials: [{ DeveloperName: 'ERP', Endpoint: 'https://erp.acme.com' }],
    remoteSites: [{ SiteName: 'Old', EndpointUrl: 'https://api.acme.com', IsActive: false }, { SiteName: 'Uat', EndpointUrl: 'https://uat.acme.com', IsActive: true }],
    outbound: [outboundFromMetadata({ Id: '04k1', Name: 'Notify' }, { endpointUrl: 'https://hooks.acme.com' })],
  }, { prodHosts: ['erp.acme.com'] });
  assert.deepEqual(rows.map((r) => [r.name, r.level]), [['ERP', 'fail'], ['Notify', 'warn'], ['Old', 'ok'], ['Uat', 'ok']]);
  assert.match(rows.find((r) => r.name === 'Old').reason, /^Pasif/);
  const chk = endpointCheck(rows);
  assert.equal(chk.level, 'fail');
  assert.match(chk.summary, /4 adres, 1 production'ı gösteriyor, 1 test adresine benzemiyor/);
  assert.equal(endpointCheck([]).level, 'ok');
  assert.equal(outboundFromMetadata({ Id: 'x', Name: 'N' }, null).endpointUrl, '');
});

test('jobRows / jobsCheck', () => {
  const rows = jobRows([
    { Id: '08e1', CronJobDetail: { Name: 'Nightly cleanup', JobType: '7' }, NextFireTime: '2026-12-01T02:00:00.000+0000', State: 'WAITING' },
    { Id: '08e2', CronJobDetail: { Name: 'SAP Sync', JobType: '7' }, NextFireTime: '2026-12-02T02:00:00.000+0000', State: 'WAITING' },
    { Id: '08e3', CronJobDetail: { Name: 'Fatura gönder', JobType: '7' }, NextFireTime: null, State: 'WAITING' },
  ]);
  assert.deepEqual(rows.map((r) => [r.name, r.callout]), [['SAP Sync', true], ['Fatura gönder', true], ['Nightly cleanup', false]]);
  assert.equal(jobsCheck(rows).level, 'fail');
  assert.match(jobsCheck(rows).summary, /3 zamanlanmış iş .* 2 tanesinin/);
  assert.equal(jobsCheck(rows.filter((r) => !r.callout)).level, 'warn');
  assert.equal(jobsCheck([]).level, 'ok');
  assert.match(CRON_WAITING_QUERY, /State IN \('WAITING'/);
});

test('usersCheck: the current user does not count', () => {
  assert.equal(usersCheck(0).level, 'ok');
  assert.equal(usersCheck(1, { currentUserId: '005A00000000001AAA' }, [{ Id: '005A00000000001' }]).level, 'ok');
  assert.equal(usersCheck(2, { currentUserId: '005A00000000001' }, [{ Id: '005A00000000001' }, { Id: '005B' }]).level, 'warn');
  assert.equal(usersCheck(5).level, 'fail');
  assert.match(usersCheck(5).summary, /5 aktif kullanıcının/);
  assert.match(REAL_USER_COUNT_QUERY, /^SELECT COUNT\(\) FROM User WHERE IsActive = true AND UserType = 'Standard' AND Email != null AND \(NOT Email LIKE '%\.invalid'\)$/);
  assert.match(REAL_USER_SAMPLE_QUERY, /LIMIT 10$/);
});

test('personal data queries and check', () => {
  const qs = personalDataQueries();
  assert.deepEqual(qs.map((q) => q.label), ['Contact e-posta', 'Contact telefon', 'Lead e-posta', 'Lead telefon']);
  assert.match(qs[0].soql, /SELECT COUNT\(\) FROM Contact WHERE Email != null AND \(NOT Email LIKE '%\.invalid'\)/);
  const r = (field, count) => ({ field, count });
  assert.equal(personalDataCheck([r('Email', 0), r('Phone', 0)]).level, 'ok');
  assert.equal(personalDataCheck([r('Email', 0), r('Phone', 3)]).level, 'warn');
  assert.equal(personalDataCheck([r('Email', 1200), r('Phone', null)]).level, 'fail');
  assert.match(personalDataCheck([r('Email', 1200)]).summary, /1\.200 kayıtta/);
  assert.equal(personalDataCheck([r('Email', null)]).level, 'manual');
});

test('deliverability is manual; level counts; setup paths', () => {
  assert.equal(deliverabilityCheck().level, 'manual');
  assert.deepEqual(levelCounts([{ level: 'ok' }, { level: 'fail' }, { level: 'fail' }, { level: 'manual' }]), { fail: 2, warn: 0, manual: 1, ok: 1 });
  for (const p of Object.values(SETUP_PATHS)) assert.match(p, /^\/lightning\/setup\/\w+\/home$/);
});
