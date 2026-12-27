import { it } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { startHttpServer } from '@mempengy/server/http-server';
import { PairingCodes } from '@mempengy/server/pairing';
import WebSocket from 'ws';

it('expires codes and accepts each code only once', async () => {
  let now = 0;
  const codes = new PairingCodes(() => now);
  const one = await codes.create();
  assert.equal(await codes.consume(one), true);
  assert.equal(await codes.consume(one), false);
  const two = await codes.create();
  now += 60_000;
  assert.equal(await codes.consume(two), false);
});

it('requires secure authenticated code issuance and exchanges for a revocable session', async () => {
  const server = await startHttpServer({
    token: 'master',
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    events: new EventHub(),
    handlers: { 'test:ping': () => 'ok' }
  });
  const secure = { 'x-forwarded-proto': 'https' };
  try {
    const insecure = await fetch(`${server.url}/api/pairing/code`, { method: 'POST', headers: { authorization: 'Bearer master' } });
    assert.equal(insecure.status, 403);
    const anonymous = await fetch(`${server.url}/api/pairing/code`, { method: 'POST', headers: secure });
    assert.equal(anonymous.status, 401);
    const issued = await fetch(`${server.url}/api/pairing/code`, { method: 'POST', headers: { ...secure, authorization: 'Bearer master' } });
    const { code } = (await issued.json()) as { code: string };
    const exchange = () =>
      fetch(`${server.url}/api/pairing/exchange`, {
        method: 'POST',
        headers: { ...secure, 'content-type': 'application/json' },
        body: JSON.stringify({ code })
      });
    const paired = await exchange();
    assert.equal(paired.status, 200);
    const { token } = (await paired.json()) as { token: string };
    const replay = await exchange();
    assert.equal(replay.status, 401);
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const socket = new WebSocket(`${server.url.replace('http:', 'ws:')}/api/events`, {
      headers: { authorization: `Bearer ${token}`, cookie: 'pengy_session=expired' }
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    const rpc = () => fetch(`${server.url}/api/rpc`, { method: 'POST', headers, body: JSON.stringify({ channel: 'test:ping', args: [] }) });
    const beforeLogout = await rpc();
    assert.equal(beforeLogout.status, 200);
    await fetch(`${server.url}/api/auth/logout`, { method: 'POST', headers });
    await closed;
    const afterLogout = await rpc();
    assert.equal(afterLogout.status, 401);
  } finally {
    await server.close();
  }
});
