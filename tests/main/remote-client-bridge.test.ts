import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type WebSocket from 'ws';
import { RemoteClientBridge, type RegisteredBridgeFeature } from '@mempengy/core/remote/client-bridge';
import { RemoteHosts } from '@mempengy/core/remote/hosts';
import { packToolResult, unpackToolResult } from '@mempengy/core/agent/tools/tool-helpers';
import { resolveBrowserTarget } from '@mempengy/features/browser/main';
import { decodeValue, encodeValue } from '@mempengy/core/data/wire';
import type { BridgeClientFrame, BridgeServerFrame } from '@mempengy/core/container/protocol';
import type { SecretStore } from '@mempengy/core/settings/secrets';

class FakeBridgeWebSocket extends EventEmitter {
  readyState = 1;
  readonly sent: BridgeClientFrame[] = [];

  send(raw: string): void {
    this.sent.push(JSON.parse(raw) as BridgeClientFrame);
  }

  close(): void {
    if (this.readyState === 3) {
      return;
    }

    this.readyState = 3;
    this.emit('close', 1000);
  }

  terminate(): void {
    this.close();
  }

  open(): void {
    this.emit('open');
  }

  deliver(frame: BridgeServerFrame): void {
    this.emit('message', JSON.stringify(frame));
  }
}

function fakeSecrets(): SecretStore {
  const map = new Map<string, string>();

  return {
    key: (name: string) => map.get(name),
    setKey: (name: string, value: string) => void map.set(name, value),
    remove: (name: string) => void map.delete(name)
  } as unknown as SecretStore;
}

describe('RemoteHosts bridge capabilities', () => {
  it('persists per-cloud and per-thread bridge capabilities with default empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-hosts-bridge-'));
    try {
      const file = join(dir, 'remote-hosts.json');
      const secrets = fakeSecrets();
      const hosts = new RemoteHosts(file, secrets);
      const added = hosts.add(
        'https://cloud.example.com',
        { name: 'Test Cloud', mode: 'server', auth: 'token', version: '0.1.0', capabilities: ['clientBridge'] },
        'secret-token'
      );

      assert.deepEqual(added.bridgeCapabilities, []);
      assert.deepEqual(hosts.threadBridgeCapabilities(added.id), {});

      assert.deepEqual(hosts.setBridgeCapabilities(added.id, ['localBrowser', 'computer', 'computer']), ['computer', 'localBrowser']);
      assert.deepEqual(hosts.setThreadBridgeCapabilities(added.id, 'thread-1', ['localBrowser']), ['localBrowser']);

      // Reload from disk to verify persistence.
      const reloaded = new RemoteHosts(file, secrets);
      assert.deepEqual(reloaded.list()[0].bridgeCapabilities, ['computer', 'localBrowser']);
      assert.deepEqual(reloaded.threadBridgeCapabilities(added.id), { 'thread-1': ['localBrowser'] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RemoteClientBridge', () => {
  it('advertises only opted capabilities, enforces per-thread opt-in, and scopes threadId', async () => {
    const socket = new FakeBridgeWebSocket();
    let opted: string[] = ['computer', 'localBrowser'];
    let threadOpted: Record<string, string[]> = { 't-local': ['localBrowser'] };
    const receivedCalls: { threadId: string; args: unknown[]; signal: AbortSignal }[] = [];
    let isAlways = false;

    const bridge = new RemoteClientBridge({
      placeId: 'place-1',
      openSocket: () => socket as unknown as WebSocket,
      optedCapabilities: () => opted,
      optedThreadCapabilities: () => threadOpted,
      handlers: (): RegisteredBridgeFeature[] => [
        {
          feature: 'computer',
          bridge: {
            capability: 'computer',
            extraCapabilities: () => (isAlways ? ['computer:always'] : []),
            handlers: {
              tool: ({ scopedThreadId, signal }, ...args) => {
                receivedCalls.push({ threadId: scopedThreadId, args, signal });

                return packToolResult([[{ type: 'text', text: 'ran-computer' }], undefined], true);
              },
              slow: ({ signal }) =>
                new Promise<string>((_resolve, reject) => {
                  signal.addEventListener('abort', () => reject(new Error('Aborted on Desktop')), { once: true });
                })
            }
          }
        },
        {
          feature: 'browser',
          bridge: {
            capability: 'localBrowser',
            isPerThread: true,
            handlers: {
              tool: ({ scopedThreadId, signal }, ...args) => {
                receivedCalls.push({ threadId: scopedThreadId, args, signal });

                return 'ran-browser';
              }
            }
          }
        }
      ]
    });

    bridge.start();
    socket.open();

    // First frame registers global 'computer' and per-thread 'localBrowser' for t-local only.
    assert.deepEqual(socket.sent[0], {
      type: 'register',
      capabilities: ['computer'],
      threadCapabilities: { 't-local': ['localBrowser'] }
    });

    // Updating extraCapabilities (e.g. 'always' mode) re-advertises on syncCapabilities().
    isAlways = true;
    bridge.syncCapabilities();
    assert.deepEqual(socket.sent[1], {
      type: 'register',
      capabilities: ['computer', 'computer:always'],
      threadCapabilities: { 't-local': ['localBrowser'] }
    });

    // Global computer call succeeds with scopedThreadId and live AbortSignal.
    socket.deliver({ type: 'call', id: 'c1', feature: 'computer', method: 'tool', threadId: 't-any', args: [encodeValue('computer_list')] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(receivedCalls[0].threadId, 'pengy-place:place-1:t-any');
    assert.equal(receivedCalls[0].signal.aborted, false);
    const answer1 = socket.sent.find((frame) => frame.type === 'answer' && frame.id === 'c1');
    assert.equal(answer1?.type === 'answer' && answer1.isOk, true);

    // Cancel frame aborts the AbortSignal passed into the local Desktop handler.
    socket.deliver({ type: 'call', id: 'c-slow', feature: 'computer', method: 'slow', threadId: 't-any', args: [] });
    socket.deliver({ type: 'cancel', id: 'c-slow' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const answerSlow = socket.sent.find((frame) => frame.type === 'answer' && frame.id === 'c-slow');
    assert.equal(answerSlow?.type === 'answer' && answerSlow.isOk, false);

    // Per-thread browser call succeeds for t-local, but is refused for t-cloud.
    socket.deliver({ type: 'call', id: 'c2', feature: 'browser', method: 'tool', threadId: 't-local', args: [encodeValue('browser_list_tabs')] });
    socket.deliver({ type: 'call', id: 'c3', feature: 'browser', method: 'tool', threadId: 't-cloud', args: [encodeValue('browser_list_tabs')] });
    await new Promise((resolve) => setTimeout(resolve, 10));

    const answer2 = socket.sent.find((frame) => frame.type === 'answer' && frame.id === 'c2');
    const answer3 = socket.sent.find((frame) => frame.type === 'answer' && frame.id === 'c3');
    assert.equal(answer2?.type === 'answer' && answer2.isOk, true);
    assert.equal(answer3?.type === 'answer' && answer3.isOk, false);

    // Removing computer from opted capabilities re-registers without it and refuses further calls.
    opted = ['localBrowser'];
    threadOpted = {};
    bridge.syncCapabilities();
    const lastRegister = [...socket.sent].reverse().find((frame) => frame.type === 'register');
    assert.deepEqual(lastRegister, { type: 'register', capabilities: [], threadCapabilities: {} });

    bridge.close();
  });
});

describe('resolveBrowserTarget', () => {
  it('defaults to local when connected, respects explicit browser: cloud, and follows tab ownership', () => {
    const last = new Map<string, 'local' | 'cloud'>();

    // Default: local when connected.
    assert.equal(resolveBrowserTarget({ input: {}, threadId: 't1', hasLocal: true, headlessTabs: [], lastBrowserByThread: last }), 'local');

    // Explicit cloud override.
    assert.equal(resolveBrowserTarget({ input: { browser: 'cloud' }, threadId: 't1', hasLocal: true, headlessTabs: [], lastBrowserByThread: last }), 'cloud');

    // Targeting an existing cloud tab routes to cloud even without browser param.
    assert.equal(
      resolveBrowserTarget({ input: { tab: 'cloud-tab-1' }, threadId: 't1', hasLocal: true, headlessTabs: [{ id: 'cloud-tab-1' }], lastBrowserByThread: last }),
      'cloud'
    );

    // Targeting a local tab routes to local.
    assert.equal(
      resolveBrowserTarget({ input: { tab: 'local-tab-1' }, threadId: 't1', hasLocal: true, headlessTabs: [{ id: 'cloud-tab-1' }], lastBrowserByThread: last }),
      'local'
    );

    // Remembers last browser used in the thread, and allows switching back explicitly.
    last.set('t1', 'cloud');
    assert.equal(resolveBrowserTarget({ input: {}, threadId: 't1', hasLocal: true, headlessTabs: [], lastBrowserByThread: last }), 'cloud');
    assert.equal(resolveBrowserTarget({ input: { browser: 'local' }, threadId: 't1', hasLocal: true, headlessTabs: [], lastBrowserByThread: last }), 'local');

    // Without local connected, defaults to cloud.
    assert.equal(resolveBrowserTarget({ input: {}, threadId: 't2', hasLocal: false, headlessTabs: [], lastBrowserByThread: last }), 'cloud');
  });
});

describe('packToolResult / unpackToolResult', () => {
  it('round-trips [content, undefined] and [content, artifact] cleanly through wire.ts', () => {
    const withoutArtifact = packToolResult([[{ type: 'text', text: 'ok' }], undefined], true);
    const wireWithout = decodeValue(encodeValue(withoutArtifact)) as typeof withoutArtifact;
    assert.deepEqual(unpackToolResult(wireWithout, true), [[{ type: 'text', text: 'ok' }], undefined]);

    const withArtifact = packToolResult([[{ type: 'text', text: 'pic' }], { thumbnail: 'data:image/jpeg;base64,abc' }], true);
    const wireWith = decodeValue(encodeValue(withArtifact)) as typeof withArtifact;
    assert.deepEqual(unpackToolResult(wireWith, true), [[{ type: 'text', text: 'pic' }], { thumbnail: 'data:image/jpeg;base64,abc' }]);

    const plainText = packToolResult('hello', false);
    const wirePlain = decodeValue(encodeValue(plainText)) as typeof plainText;
    assert.equal(unpackToolResult(wirePlain, false), 'hello');
  });
});
