import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { ClientBridgeBroker } from '@mempengy/core/container/control/client-bridge';
import { ContainerClientBridge } from '@mempengy/core/container/runtime/client-bridge';
import { encodeValue } from '@mempengy/core/data/wire';
import type { BridgeClientFrame, BridgeServerFrame } from '@mempengy/core/container/protocol';
import type { ContainerSocket } from '@mempengy/core/container/control/hub-parts';

class FakeSocket extends EventEmitter implements ContainerSocket {
  readyState = 1;
  readonly sent: string[] = [];

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    if (this.readyState === 3) {
      return;
    }

    this.readyState = 3;
    this.emit('close');
  }

  receive(frame: BridgeClientFrame | string): void {
    this.emit('message', typeof frame === 'string' ? frame : JSON.stringify(frame));
  }
}

describe('ClientBridgeBroker', () => {
  it('tracks capabilities, routes to preferred clientId, and falls back to most active device', async () => {
    let clock = 1000;
    const snapshots: unknown[] = [];
    const broker = new ClientBridgeBroker({
      now: () => clock,
      onCapabilitiesChanged: (_ownerId, snapshot) => snapshots.push(snapshot)
    });

    const laptopA = new FakeSocket();
    const laptopB = new FakeSocket();
    broker.attach(laptopA, { ownerId: 'user-1', clientId: 'client-a' });
    laptopA.receive({ type: 'register', capabilities: ['computer'], threadCapabilities: { 't-1': ['localBrowser'] } });

    clock = 2000;
    broker.attach(laptopB, { ownerId: 'user-1', clientId: 'client-b' });
    laptopB.receive({ type: 'register', capabilities: ['computer'] });

    assert.deepEqual(broker.snapshot('user-1'), {
      capabilities: ['computer'],
      threadCapabilities: { 't-1': ['localBrowser'] }
    });

    // Prefer client-a for thread t-1 because client-a submitted the turn.
    broker.noteWindowSender('user-1', 't-1', 'client-a');
    const pendingA = broker.call('user-1', { id: 'c1', feature: 'browser', method: 'tool', threadId: 't-1', args: ['browser_list_tabs', {}] });
    assert.equal(laptopA.sent.length, 1);
    assert.equal(laptopB.sent.length, 0);
    const frameA = JSON.parse(laptopA.sent[0]) as BridgeServerFrame;
    assert.equal(frameA.type, 'call');
    laptopA.receive({ type: 'answer', id: 'c1', isOk: true, value: encodeValue('ok-a') });
    assert.deepEqual(await pendingA, { isOk: true, value: 'ok-a' });

    // Advance clock and record activity on laptopB so laptopB is strictly the most recently active client.
    clock = 3000;
    laptopB.receive({ type: 'register', capabilities: ['computer'] });

    // For thread t-2 (no sender recorded), route to the most recently active client (laptopB at t=3000).
    const pendingB = broker.call('user-1', { id: 'c2', feature: 'computer', method: 'tool', threadId: 't-2', args: ['computer_list', {}] });
    assert.equal(laptopB.sent.length, 1);
    laptopB.receive({ type: 'answer', id: 'c2', isOk: true, value: encodeValue('ok-b') });
    assert.deepEqual(await pendingB, { isOk: true, value: 'ok-b' });

    // Disconnecting laptopA removes its per-thread capabilities and notifies listeners.
    laptopA.close();
    assert.deepEqual(broker.snapshot('user-1'), { capabilities: ['computer'], threadCapabilities: {} });
    assert.ok(snapshots.length >= 3);

    broker.close();
  });

  it('enforces per-user socket cap, in-flight call cap, and fails pending calls on disconnect', async () => {
    const broker = new ClientBridgeBroker({ maxSocketsPerUser: 1, maxInFlightPerUser: 1 });
    const first = new FakeSocket();
    const second = new FakeSocket();

    broker.attach(first, { ownerId: 'user-1', clientId: 'c1' });
    first.receive({ type: 'register', capabilities: ['computer'] });

    // Second distinct client exceeds maxSocketsPerUser=1 and is closed immediately.
    broker.attach(second, { ownerId: 'user-1', clientId: 'c2' });
    assert.equal(second.readyState, 3);

    // First call stays in-flight; second concurrent call is rejected by maxInFlightPerUser=1.
    const firstCall = broker.call('user-1', { id: 'req-1', feature: 'computer', method: 'tool', threadId: 't-1', args: [] });
    const overflow = await broker.call('user-1', { id: 'req-2', feature: 'computer', method: 'tool', threadId: 't-1', args: [] });
    assert.equal(overflow.isOk, false);

    // Closing Desktop fails the in-flight call cleanly.
    first.close();
    const failed = await firstCall;
    assert.equal(failed.isOk, false);

    broker.close();
  });

  it('isolates users so one user cannot call another user’s Desktop bridge', async () => {
    const broker = new ClientBridgeBroker();
    const alice = new FakeSocket();
    broker.attach(alice, { ownerId: 'alice', clientId: 'alice-mac' });
    alice.receive({ type: 'register', capabilities: ['computer'] });

    const bobResult = await broker.call('bob', { id: 'bob-1', feature: 'computer', method: 'tool', threadId: 't-1', args: [] });
    assert.equal(bobResult.isOk, false);
    assert.equal(alice.sent.length, 0);

    broker.close();
  });

  it('propagates cancellation to the target Desktop client', async () => {
    const broker = new ClientBridgeBroker();
    const socket = new FakeSocket();
    broker.attach(socket, { ownerId: 'user-1', clientId: 'c1' });
    socket.receive({ type: 'register', capabilities: ['computer'] });

    const pending = broker.call('user-1', { id: 'req-cancel', feature: 'computer', method: 'tool', threadId: 't-1', args: [] });
    broker.cancel('user-1', 'req-cancel');

    const result = await pending;
    assert.equal(result.isOk, false);
    assert.ok(socket.sent.some((raw) => (JSON.parse(raw) as BridgeServerFrame).type === 'cancel'));

    broker.close();
  });

  it('converges peer presence when a second replica starts after Desktop connected', async () => {
    const noticeListeners = new Map<string, ((body: unknown) => void)[]>();
    const handlersByNode = new Map<string, (method: string, args: unknown[], ownerId: string) => Promise<unknown>>();
    const makeCluster = (nodeId: string) => ({
      nodeId,
      serve: (handler: (method: string, args: unknown[], ownerId: string) => Promise<unknown>) => {
        handlersByNode.set(nodeId, handler);
      },
      call: async (targetServerId: string, method: string, args: unknown[], options: string | { ownerId: string }) => {
        const ownerId = typeof options === 'string' ? options : options.ownerId;

        return handlersByNode.get(targetServerId)!(method, args, ownerId);
      },
      onNotice: (topic: string, listener: (body: unknown) => void) => {
        const current = noticeListeners.get(topic) ?? [];
        current.push(listener);
        noticeListeners.set(topic, current);
      },
      publishNotice: (topic: string, body: unknown) => {
        for (const listener of noticeListeners.get(topic) ?? []) {
          listener(body);
        }
      }
    });

    const replicaA = new ClientBridgeBroker({ cluster: makeCluster('replica-a') as never });
    const desktopSocket = new FakeSocket();
    replicaA.attach(desktopSocket, { ownerId: 'user-1', clientId: 'mac-1' });
    desktopSocket.receive({ type: 'register', capabilities: ['computer'], threadCapabilities: { 't-1': ['localBrowser'] } });

    // Replica B boots AFTER Desktop already connected to Replica A and immediately learns its capabilities via syncRequest.
    const replicaB = new ClientBridgeBroker({ cluster: makeCluster('replica-b') as never });
    assert.deepEqual(replicaB.snapshot('user-1'), {
      capabilities: ['computer'],
      threadCapabilities: { 't-1': ['localBrowser'] }
    });

    // Replica B forwards calls to Replica A, which delivers to Desktop and returns the answer.
    const pending = replicaB.call('user-1', { id: 'ha-1', feature: 'computer', method: 'tool', threadId: 't-1', args: ['computer_list'] });
    assert.equal(desktopSocket.sent.length, 1);
    desktopSocket.receive({ type: 'answer', id: 'ha-1', isOk: true, value: encodeValue('ha-ok') });
    assert.deepEqual(await pending, { isOk: true, value: 'ha-ok' });

    // Closing Replica A clears its presence on Replica B.
    replicaA.close();
    assert.deepEqual(replicaB.snapshot('user-1'), { capabilities: [], threadCapabilities: {} });
    replicaB.close();
  });
});

describe('ContainerClientBridge', () => {
  it('checks global and per-thread capabilities, notifies listeners, and cancels on AbortSignal', async () => {
    const sentCalls: { id: string; feature: string; method: string; threadId: string; args: unknown[] }[] = [];
    const cancelled: string[] = [];
    const bridge = new ContainerClientBridge({
      sendClientCall: (call) => {
        sentCalls.push(call);

        return true;
      },
      sendClientCancel: (id) => {
        cancelled.push(id);
      }
    });

    let changeCount = 0;
    bridge.onChange(() => {
      changeCount += 1;
    });
    bridge.applySnapshot({ capabilities: ['computer'], threadCapabilities: { 't-local': ['localBrowser'] } });

    assert.equal(changeCount, 1);
    assert.equal(bridge.has('computer'), true);
    assert.equal(bridge.has('localBrowser'), false);
    assert.equal(bridge.has('localBrowser', 't-local'), true);
    assert.equal(bridge.has('localBrowser', 't-cloud'), false);

    const controller = new AbortController();
    const aborted = bridge.call({ feature: 'computer', method: 'tool', threadId: 't-local', args: ['computer_list', {}], signal: controller.signal });
    assert.equal(sentCalls.length, 1);
    controller.abort();
    await assert.rejects(aborted, /cancelled/i);
    assert.deepEqual(cancelled, [sentCalls[0].id]);

    const pending = bridge.call<string>({ feature: 'browser', method: 'tool', threadId: 't-local', args: ['browser_list_tabs', {}] });
    bridge.receiveAnswer({ type: 'clientAnswer', id: sentCalls[1].id, isOk: true, value: encodeValue('tab-1') });
    assert.equal(await pending, 'tab-1');
  });
});
