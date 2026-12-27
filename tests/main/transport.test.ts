import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { storageRegistry } from '../../src/main/storage';
import { connectorCallbackUrl, OAuthCallbackHub } from '../../src/main/agent/mcp-auth';
import { createHeadlessFrameServer } from '../../src/main/frame-scheme';
import { EventHub } from '../../src/main/platform';
import { startHttpServer } from '../../src/main/server/http-server';
import type { EventFrame, HostDiscovery, RpcResponse, WebBootstrap } from '../../src/shared/transport';

describe('HTTP + WebSocket transport server', () => {
  it('serves discovery, bootstrap, auth-protected RPC, binary blobs, headless frames, and WebSocket events', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-http-'));
    const events = new EventHub();
    const blobs = storageRegistry.createLazyBlobStore(`file:${dir}`);
    const frames = createHeadlessFrameServer();
    frames.serve(() => new Response('<h1>sandbox</h1>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const oauthHub = new OAuthCallbackHub();
    const token = 'stage-0-test-token';

    const running = await startHttpServer(
      {
        token,
        events,
        blobs,
        handleFrameRequest: frames.handleRequest,
        handleOAuthCallback: (callbackUrl) => oauthHub.handleCallback(callbackUrl),
        handlers: {
          'test:echo': (senderId, message) => ({ senderId, message }),
          'contrib:demo:add': (_sender, a, b) => Number(a) + Number(b),
          'test:binEcho': (_sender, bytes: unknown) => bytes,
          'test:binNull': () => null,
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

      // Bootstrap (public; reports authenticated: false without credentials)
      const bootstrap = (await (await fetch(`${running.url}/api/bootstrap`)).json()) as WebBootstrap;
      assert.equal(bootstrap.surface, 'web');
      assert.equal(bootstrap.authenticated, false);
      assert.equal(bootstrap.host.name, 'Test Cloud');

      // Cookie-based login -> session cookie works for RPC, bootstrap, WebSocket, and logout invalidates it
      const badLogin = await fetch(`${running.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'wrong-token' })
      });
      assert.equal(badLogin.status, 401);

      const goodLogin = await fetch(`${running.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({ token })
      });
      assert.equal(goodLogin.status, 200);
      const setCookie = goodLogin.headers.get('set-cookie') ?? '';
      assert.match(setCookie, /pengy_session=/);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Lax/);
      assert.match(setCookie, /Secure/);
      const cookieHeader = setCookie.split(';')[0];

      const authedBoot = (await (await fetch(`${running.url}/api/bootstrap`, { headers: { cookie: cookieHeader } })).json()) as WebBootstrap;
      assert.equal(authedBoot.authenticated, true);

      const cookieRpc = (await (
        await fetch(`${running.url}/api/rpc`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: cookieHeader, 'x-pengy-client-id': 'browser-1' },
          body: JSON.stringify({ channel: 'test:echo', args: ['via-cookie'] })
        })
      ).json()) as RpcResponse;
      assert.deepEqual(cookieRpc, { ok: true, result: { senderId: 'browser-1', message: 'via-cookie' } });

      // Logout revokes the session cookie
      const logoutRes = await fetch(`${running.url}/api/auth/logout`, { method: 'POST', headers: { cookie: cookieHeader } });
      assert.equal(logoutRes.status, 200);
      const afterLogout = await fetch(`${running.url}/api/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieHeader },
        body: JSON.stringify({ channel: 'test:echo', args: ['revoked'] })
      });
      assert.equal(afterLogout.status, 401);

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

      const downloaded = new Uint8Array(
        await (await fetch(`${running.url}/api/blobs/${upload.blobKey}`, { headers: { authorization: `Bearer ${token}` } })).arrayBuffer()
      );
      assert.deepEqual(downloaded, payload);

      // Binary RPC round-trip (staging blob arg resolved & cleaned up, binary response streamed)
      const binRes = await fetch(`${running.url}/api/rpc/binary`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ channel: 'test:binEcho', args: [{ __pengyBlobKey: upload.blobKey }] })
      });
      assert.equal(binRes.status, 200);
      assert.deepEqual(new Uint8Array(await binRes.arrayBuffer()), payload);
      assert.equal(await blobs.get(upload.blobKey), null, 'staging blob should be cleaned up after RPC');

      const nullRes = await fetch(`${running.url}/api/rpc/binary`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ channel: 'test:binNull', args: [] })
      });
      assert.equal(nullRes.status, 204);

      // Headless sandboxed frame route requires authentication
      const unauthFrameRes = await fetch(`${running.url}/frames/demo/index.html`);
      assert.equal(unauthFrameRes.status, 401);

      const frameRes = await fetch(`${running.url}/frames/demo/index.html`, { headers });
      assert.equal(frameRes.status, 200);
      assert.match(frameRes.headers.get('content-security-policy') ?? '', /connect-src 'none'/);
      assert.equal(await frameRes.text(), '<h1>sandbox</h1>');

      // HTTPS requirement for remote OAuth connectors + /oauth/connectors/callback hub
      assert.equal(connectorCallbackUrl('https://pengy.example.com/'), 'https://pengy.example.com/oauth/connectors/callback');
      assert.throws(() => connectorCallbackUrl('http://192.168.1.50:47800'), /https:\/\//);

      const pendingOAuth = oauthHub.waitForCallback(() => 'expected-state-123');
      const badState = await fetch(`${running.url}/oauth/connectors/callback?state=wrong&code=abc`);
      assert.equal(badState.status, 400);

      const goodCallback = await fetch(`${running.url}/oauth/connectors/callback?state=expected-state-123&code=auth-code-99&iss=https://idp.example`);
      assert.equal(goodCallback.status, 200);
      assert.deepEqual(await pendingOAuth.result, { code: 'auth-code-99', iss: 'https://idp.example' });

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
