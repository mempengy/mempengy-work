import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { LocalBlobStore } from '../../src/main/persistence';
import { EventHub } from '../../src/main/platform';
import { startHttpServer } from '../../src/main/server/http-server';
import type { EventFrame, HostDiscovery, RpcResponse, WebBootstrap } from '../../src/shared/transport';

describe('HTTP + WebSocket transport server', () => {
  it('serves discovery, bootstrap, auth-protected RPC, binary blobs, and WebSocket events', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-http-'));
    const events = new EventHub();
    const blobs = new LocalBlobStore(dir);
    const token = 'stage-0-test-token';

    const running = await startHttpServer(
      {
        token,
        events,
        blobs,
        handlers: {
          'test:echo': (senderId, message) => ({ senderId, message }),
          'contrib:demo:add': (_sender, a, b) => Number(a) + Number(b),
          'test:fail': () => {
            throw new Error('bad input');
          }
        },
        host: { name: 'Test Cloud', mode: 'server', auth: 'token', version: '0.1.0', capabilities: ['livestreamBrowser'] }
      },
      0,
      '127.0.0.1'
    );

    try {
      // Discovery (public)
      const discovery = (await (await fetch(`${running.url}/.well-known/mempengy`)).json()) as HostDiscovery;
      assert.equal(discovery.name, 'Test Cloud');
      assert.equal(discovery.mode, 'server');
      assert.deepEqual(discovery.capabilities, ['livestreamBrowser']);

      // Bootstrap (public)
      const bootstrap = (await (await fetch(`${running.url}/api/bootstrap`)).json()) as WebBootstrap;
      assert.equal(bootstrap.surface, 'web');

      // Unauthorized RPC rejected
      const unauth = await fetch(`${running.url}/api/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'test:echo', args: ['hi'] })
      });
      assert.equal(unauth.status, 401);

      // Authorized RPC (core + contrib)
      const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-pengy-client-id': 'win-42' };
      const echo = (await (
        await fetch(`${running.url}/api/rpc`, { method: 'POST', headers, body: JSON.stringify({ channel: 'test:echo', args: ['hello'] }) })
      ).json()) as RpcResponse;
      assert.deepEqual(echo, { ok: true, result: { senderId: 'win-42', message: 'hello' } });

      const add = (await (
        await fetch(`${running.url}/api/rpc`, { method: 'POST', headers, body: JSON.stringify({ channel: 'contrib:demo:add', args: [2, 3] }) })
      ).json()) as RpcResponse;
      assert.deepEqual(add, { ok: true, result: 5 });

      const failed = (await (
        await fetch(`${running.url}/api/rpc`, { method: 'POST', headers, body: JSON.stringify({ channel: 'test:fail', args: [] }) })
      ).json()) as RpcResponse;
      assert.deepEqual(failed, { ok: false, error: 'bad input' });

      // Binary blob upload & download streaming
      const payload = new Uint8Array([10, 20, 30, 40, 50]);
      const upload = (await (
        await fetch(`${running.url}/api/blobs`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-pengy-filename': 'sample.bin' },
          body: payload
        })
      ).json()) as { ok: boolean; blobKey: string };
      assert.equal(upload.ok, true);

      const downloaded = new Uint8Array(await (await fetch(`${running.url}/api/blobs/${upload.blobKey}`, { headers: { authorization: `Bearer ${token}` } })).arrayBuffer());
      assert.deepEqual(downloaded, payload);

      // WebSocket event stream
      const wsUrl = running.url.replace(/^http:/, 'ws:') + `/api/events?token=${token}&clientId=ws-1`;
      const received = await new Promise<EventFrame>((resolveEvent, rejectEvent) => {
        const ws = new WebSocket(wsUrl);
        ws.on('open', () => {
          events.broadcast('library:changed', null);
        });
        ws.on('message', (raw) => {
          ws.close();
          resolveEvent(JSON.parse(String(raw)) as EventFrame);
        });
        ws.on('error', rejectEvent);
      });
      assert.deepEqual(received, { channel: 'library:changed', payload: null });
    } finally {
      await running.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
