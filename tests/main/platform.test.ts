import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createNodeCipher, createNodePlatform, EventHub } from '../../src/main/platform';

describe('NodeCipher', () => {
  it('reports unavailable when no secret key is configured', () => {
    const cipher = createNodeCipher('');
    assert.equal(cipher.available(), false);
    assert.throws(() => cipher.encrypt('secret'), /not configured/);
  });

  it('encrypts and decrypts round-trip with AES-256-GCM', () => {
    const cipher = createNodeCipher('test-secret-key-for-stage-0');
    assert.equal(cipher.available(), true);
    const encoded = cipher.encrypt('sk-test-12345');
    assert.notEqual(encoded, 'sk-test-12345');
    assert.equal(cipher.decrypt(encoded), 'sk-test-12345');
  });
});

describe('EventHub & NodePlatform', () => {
  it('fans out broadcasts, supports broadcastExcept, and cleans up dead clients', () => {
    const hub = new EventHub();
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];

    const offA = hub.register({ id: 'a', send: (ch, p) => (seenA.push([ch, p]), true) });
    hub.register({ id: 'b', send: (ch, p) => (seenB.push([ch, p]), true) });
    hub.register({ id: 'dead', send: () => false });

    assert.equal(hub.size, 3);
    assert.equal(hub.broadcast('library:changed', null), 2);
    assert.equal(hub.size, 2); // dead client pruned automatically
    assert.equal(seenA.length, 1);
    assert.equal(seenB.length, 1);

    assert.equal(hub.broadcastExcept('a', 'settings:changed', null), 1);
    assert.equal(seenA.length, 1);
    assert.equal(seenB.length, 2);

    offA();
    assert.equal(hub.size, 1);
  });

  it('provides a web-surface HostPlatform without Electron', async () => {
    const { platform, events } = createNodePlatform({ appVersion: '1.2.3' });
    assert.equal(platform.surface, 'web');
    assert.equal(platform.appVersion, '1.2.3');
    const seen: string[] = [];
    events.register({ id: 'c1', send: (ch) => (seen.push(ch), true) });
    assert.equal(platform.push('c1', 'library:changed', null), true);
    assert.deepEqual(seen, ['library:changed']);
  });
});
