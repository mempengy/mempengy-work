import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ModelAuthorizationCache, validateModelHeaders, type ModelAuthorizationInput } from '../../src/main/server/model-authorizer';

const input = (id: string): Omit<ModelAuthorizationInput, 'signal'> => ({
  user: { issuer: 'test', id, sessionGeneration: '1', claims: {} },
  provider: { id: 'provider', name: 'Provider' },
  model: { id: 'model', upstreamModel: 'upstream', name: 'Model' }
});

describe('model authorizer cache', () => {
  it('coalesces requests, isolates users, caps TTL, and clears cached decisions', async () => {
    let calls = 0;
    let now = 1000;
    const cache = new ModelAuthorizationCache(
      { authorize: async ({ user }) => ({ allowed: true, headers: { Authorization: `Bearer ${user.id}-${++calls}` }, cacheTtlSeconds: 60 }) },
      { maxTtlSeconds: 2, timeoutMs: 1000, maxEntries: 10, now: () => now }
    );
    const [first, second] = await Promise.all([cache.authorize(input('a')), cache.authorize(input('a'))]);
    assert.deepEqual(first, second);
    assert.equal(calls, 1);
    assert.notDeepEqual(await cache.authorize(input('b')), first);
    assert.equal(calls, 2);
    now += 2000;
    await cache.authorize(input('a'));
    assert.equal(calls, 3);
    cache.clear();
    await cache.authorize(input('a'));
    assert.equal(calls, 4);
  });

  it('does not cache failures or expose their details', async () => {
    let calls = 0;
    const cache = new ModelAuthorizationCache(
      {
        authorize: async () => {
          calls++;
          throw new Error('secret token');
        }
      },
      { maxTtlSeconds: 30, timeoutMs: 1000, maxEntries: 10 }
    );
    await assert.rejects(cache.authorize(input('a')), /^Error: Model authorization failed$/);
    await assert.rejects(cache.authorize(input('a')), /^Error: Model authorization failed$/);
    assert.equal(calls, 2);
  });

  it('aborts a slow hook and never caches its result', async () => {
    let attempts = 0;
    let signal: AbortSignal | undefined;
    const cache = new ModelAuthorizationCache(
      {
        authorize: (request) => {
          signal = request.signal;
          attempts++;

          return new Promise(() => {});
        }
      },
      { maxTtlSeconds: 30, timeoutMs: 10, maxEntries: 5 }
    );
    await assert.rejects(cache.authorize(input('a')), /Model authorization failed/);
    assert.ok(signal?.aborted);
    await assert.rejects(cache.authorize(input('a')), /Model authorization failed/);
    assert.equal(attempts, 2);
  });

  it('rejects transport-controlled and malformed headers', () => {
    assert.deepEqual(validateModelHeaders({ Authorization: 'Bearer test' }), { authorization: 'Bearer test' });
    assert.throws(() => validateModelHeaders({ Host: 'example.org' }));
    assert.throws(() => validateModelHeaders({ 'X-Test': 'value\r\nInjected: yes' }));
  });

  it('rejects an in-flight decision after the session cache is cleared', async () => {
    let finish!: (value: { allowed: false; cacheTtlSeconds: number }) => void;
    const cache = new ModelAuthorizationCache(
      { authorize: () => new Promise((resolve) => (finish = resolve)) },
      { maxTtlSeconds: 30, timeoutMs: 1000, maxEntries: 10 }
    );
    const pending = cache.authorize(input('a'));
    cache.clear();
    finish({ allowed: false, cacheTtlSeconds: 30 });
    await assert.rejects(pending, /Model authorization expired/);
  });
});
