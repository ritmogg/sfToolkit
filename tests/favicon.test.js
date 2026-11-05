import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENV_COLORS, PALETTE, sandboxName, envFromHost, envFor, defaultLabel, cleanSetting, cleanLabel,
  resolveIcon, inkFor, settingKey, cacheKey, cacheEntry, isFresh, CACHE_TTL_MS, isTabIconRel,
} from '../src/content/faviconData.js';

test('sandboxName reads the sandbox part of My Domain hosts', () => {
  assert.equal(sandboxName('acme--uat.sandbox.my.salesforce.com'), 'uat');
  assert.equal(sandboxName('acme--uat.sandbox.lightning.force.com'), 'uat');
  assert.equal(sandboxName('my-co--Dev2.sandbox.my.salesforce-setup.com'), 'dev2');
  assert.equal(sandboxName('acme--qa--c.sandbox.vf.force.com'), 'qa');
  assert.equal(sandboxName('acme.my.salesforce.com'), null);
  assert.equal(sandboxName('orgfarm-1-dev-ed.develop.lightning.force.com'), null);
  assert.equal(sandboxName(undefined), null);
});

test('envFromHost recognises sandbox and developer hosts only', () => {
  assert.equal(envFromHost('acme--uat.sandbox.lightning.force.com'), 'sandbox');
  assert.equal(envFromHost('orgfarm-1-dev-ed.develop.lightning.force.com'), 'dev');
  assert.equal(envFromHost('fun-scratch-123.scratch.my.salesforce.com'), 'dev');
  assert.equal(envFromHost('acme.lightning.force.com'), null);
});

test('envFor prefers org info, but scratch/dev hosts are never prod', () => {
  assert.equal(envFor({ IsSandbox: false, OrganizationType: 'Enterprise Edition' }, 'acme.my.salesforce.com'), 'prod');
  assert.equal(envFor({ IsSandbox: true, OrganizationType: 'Enterprise Edition' }, 'acme--uat.sandbox.my.salesforce.com'), 'sandbox');
  assert.equal(envFor({ IsSandbox: false, OrganizationType: 'Enterprise Edition' }, 'x.scratch.my.salesforce.com'), 'dev');
  assert.equal(envFor({ IsSandbox: false, OrganizationType: 'Developer Edition' }, 'acme.my.salesforce.com'), 'dev');
  assert.equal(envFor(null, 'acme--uat.sandbox.my.salesforce.com'), 'sandbox');
  assert.equal(envFor(null, 'acme.my.salesforce.com'), 'unknown');
});

test('defaultLabel: 1–2 letters of the sandbox name, empty for other orgs', () => {
  assert.equal(defaultLabel('acme--uat.sandbox.my.salesforce.com', 'sandbox'), 'UA');
  assert.equal(defaultLabel('acme--dev2.sandbox.my.salesforce.com', 'sandbox'), 'D2');
  assert.equal(defaultLabel('acme--q.sandbox.my.salesforce.com', 'sandbox'), 'Q');
  assert.equal(defaultLabel('acme.my.salesforce.com', 'sandbox'), '');
  assert.equal(defaultLabel('acme--uat.sandbox.my.salesforce.com', 'prod'), '');
});

test('cleanSetting keeps a valid color and a short label only', () => {
  assert.deepEqual(cleanSetting({ color: '#0176D3', label: ' qa ' }), { color: '#0176d3', label: 'QA' });
  assert.deepEqual(cleanSetting({ color: 'red', label: 'prod' }), { label: 'PR' });
  assert.equal(cleanSetting({ color: 'javascript:x', label: '' }), null);
  assert.equal(cleanSetting(null), null);
  assert.equal(cleanSetting('x'), null);
  assert.equal(cleanLabel('ü x y'), 'ÜX');
});

test('resolveIcon: override wins, else env color + default label', () => {
  const host = 'acme--uat.sandbox.my.salesforce.com';
  assert.deepEqual(resolveIcon({ env: 'sandbox', host, setting: null }), { color: ENV_COLORS.sandbox, label: 'UA' });
  assert.deepEqual(resolveIcon({ env: 'sandbox', host, setting: { color: '#7f3fbf' } }), { color: '#7f3fbf', label: 'UA' });
  assert.deepEqual(resolveIcon({ env: 'sandbox', host, setting: { label: 'x' } }), { color: ENV_COLORS.sandbox, label: 'X' });
  assert.deepEqual(resolveIcon({ env: 'prod', host: 'acme.my.salesforce.com' }), { color: ENV_COLORS.prod, label: '' });
  assert.deepEqual(resolveIcon({ env: 'weird', host: 'x' }), { color: ENV_COLORS.unknown, label: '' });
});

test('inkFor picks readable text on every swatch', () => {
  assert.equal(inkFor('#d1344a'), '#ffffff');
  assert.equal(inkFor('#ffffff'), '#16181b');
  assert.equal(inkFor('#e4a201'), '#16181b');
  assert.equal(inkFor('nope'), '#ffffff');
  PALETTE.forEach(([c]) => assert.match(inkFor(c), /^#(ffffff|16181b)$/));
});

test('storage keys and org cache freshness', () => {
  assert.equal(settingKey('00DgK000000abcdEAA'), 'favicon:00DgK000000abcd');
  assert.equal(settingKey('00DgK000000abcd'), settingKey('00DgK000000abcdEAA'));
  assert.equal(cacheKey('acme.lightning.force.com'), 'faviconOrg:acme.lightning.force.com');
  const entry = cacheEntry({ Id: '00D1', Name: 'Acme', IsSandbox: true }, 'acme--uat.sandbox.my.salesforce.com', 1000);
  assert.deepEqual(entry, { id: '00D1', name: 'Acme', env: 'sandbox', at: 1000 });
  assert.ok(isFresh(entry, 1000 + CACHE_TTL_MS - 1));
  assert.ok(!isFresh(entry, 1000 + CACHE_TTL_MS));
  assert.ok(!isFresh(null));
});

test('isTabIconRel: only links that set the tab icon (Lightning has just apple-touch-icon)', () => {
  assert.equal(isTabIconRel('icon'), true);
  assert.equal(isTabIconRel('shortcut icon'), true);
  assert.equal(isTabIconRel('Shortcut Icon'), true);
  assert.equal(isTabIconRel('apple-touch-icon'), false);
  assert.equal(isTabIconRel('apple-touch-icon-precomposed'), false);
  assert.equal(isTabIconRel('mask-icon'), false);
  assert.equal(isTabIconRel(null), false);
});
