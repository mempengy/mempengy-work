// Opt-in interoperability test against a real S3-compatible service; uses an isolated, random prefix.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storageRegistry } from '@mempengy/core/storage';

const url = process.env.PENGY_TEST_S3;

test('real object storage preserves scoped bytes and metadata across clients', { skip: !url && 'PENGY_TEST_S3 is not set' }, async () => {
  const scope = `test-${randomUUID()}`;
  const firstStore = await storageRegistry.openBlobStore(url);
  const secondStore = await storageRegistry.openBlobStore(url);
  const first = firstStore.scope(scope);
  const second = secondStore.scope(scope);
  const alice = first.scope('alice');
  const reader = second.scope('alice');
  const bob = second.scope('bob');
  const bytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
  try {
    const key = await alice.put(bytes, { ownerId: 'alice', contentType: 'application/octet-stream', filename: 'example.bin' });
    assert.deepEqual(await reader.get(key), bytes);
    assert.equal(await bob.get(key), null);
    const meta = await reader.meta(key);
    assert.equal(meta?.ownerId, 'alice');
    assert.equal(meta?.contentType, 'application/octet-stream');
    assert.equal(meta?.filename, 'example.bin');
    assert.equal(meta?.size, bytes.byteLength);
    await reader.delete(key);
    assert.equal(await alice.get(key), null);
  } finally {
    await first.clear();
  }
});
