import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { sessionAccount } from '@mempengy/server/account-identity';
import { RemoteTransport } from '@mempengy/core/remote/transport';

test('session identity exposes only bounded public account fields', () => {
  assert.deepEqual(
    sessionAccount({
      expiresAt: 1,
      generation: 'generation',
      sealed: 'secret',
      user: {
        id: 'sso:123',
        subject: '123',
        authenticatorId: 'sso',
        name: 'Ada Lovelace',
        email: ' ada@example.com ',
        groups: ['private-group'],
        attributes: { username: 'ada', private: 'private-claim' },
        role: 'member'
      }
    }),
    { name: 'Ada Lovelace', email: 'ada@example.com', username: 'ada', id: 'sso:123' }
  );
  assert.equal(sessionAccount(undefined), undefined);
});

test('desktop reads authenticated account fields and supports older servers', async () => {
  let payload: unknown = { authenticated: true, account: { name: 'Ada Lovelace', email: 'ada@example.com', username: 'ada', id: 'sso:123', secret: 'hidden' } };
  const server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const remote = new RemoteTransport(`http://127.0.0.1:${address.port}`, () => 'credential');
  try {
    assert.deepEqual(await remote.account(), { name: 'Ada Lovelace', email: 'ada@example.com', username: 'ada', id: 'sso:123' });
    payload = { authenticated: true, displayName: 'Ada' };
    assert.deepEqual(await remote.account(), { name: 'Ada', email: undefined, username: undefined, id: undefined });
    payload = { authenticated: false, account: { id: 'sso:123' } };
    assert.equal(await remote.account(), undefined);
  } finally {
    remote.close();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
