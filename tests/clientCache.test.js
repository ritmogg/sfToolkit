import test from 'node:test';
import assert from 'node:assert/strict';
import { SalesforceClient, CACHE_TTL_MS } from '../src/lib/sfApi.js';

const client = () => new SalesforceClient({ apiHost: 'x.my.salesforce.com', sid: 's' });

test('cached: aynı anahtar süre dolmadan yeniden çekilmez', async () => {
  const c = client();
  let calls = 0;
  const fn = () => Promise.resolve(++calls);
  assert.equal(await c.cached('describe:false:Account', fn, 1000), 1);
  assert.equal(await c.cached('describe:false:Account', fn, 1001), 1);
});

test('cached: süresi dolan kayıt yeniden çekilir (Setup değişiklikleri görünsün)', async () => {
  const c = client();
  let calls = 0;
  const fn = () => Promise.resolve(++calls);
  await c.cached('describe:false:Account', fn, 1000);
  assert.equal(await c.cached('describe:false:Account', fn, 1000 + CACHE_TTL_MS + 1), 2);
});

test('cached: değişmeyen veriler (log gövdesi, org, kullanıcı) süresiz kalır', async () => {
  const c = client();
  let calls = 0;
  const fn = () => Promise.resolve(++calls);
  for (const key of ['log:07L000000000001', 'org', 'user']) {
    await c.cached(key, fn, 0);
    await c.cached(key, fn, 10 * CACHE_TTL_MS);
  }
  assert.equal(calls, 3);
});

test('clearCache: tüm önbelleği boşaltır', async () => {
  const c = client();
  let calls = 0;
  const fn = () => Promise.resolve(++calls);
  await c.cached('describe:false:Account', fn);
  assert.equal(c.clearCache(), true);
  assert.equal(await c.cached('describe:false:Account', fn), 2);
});

test('cached: hata önbellekte kalmaz', async () => {
  const c = client();
  await assert.rejects(c.cached('k', () => Promise.reject(new Error('x'))));
  assert.equal(await c.cached('k', () => Promise.resolve(1)), 1);
});
