import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BlobLedger, StorageLimitError, storageUsageOf, trackBlobs, type StorageLimits } from '@mempengy/core/blob-quota';
import { scopeBlobsToOwner } from '@mempengy/core/owned-stores';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { storageRegistry } from '@mempengy/core/storage';
import { openTestDb } from '../support/db-fixture';

async function setup(limits: StorageLimits = {}) {
  const { appDb } = openTestDb();
  const raw = await storageRegistry.openBlobStore('memory:');
  const ledger = new BlobLedger(appDb);
  const blobs = scopeBlobsToOwner(trackBlobs(raw, ledger, () => limits));

  return { blobs, raw, ledger, limits };
}

const bytesOf = (size: number) => new Uint8Array(size);
const put = (blobs: Awaited<ReturnType<typeof setup>>['blobs'], user: string, size: number) =>
  runAsOwner(user, () => blobs.put(bytesOf(size), { ownerId: 'ignored', contentType: 'x/y' }));

test('a user can store up to their quota, and no more', async () => {
  const { blobs, raw } = await setup({ quotaBytes: 100 });
  await put(blobs, 'hub:alice', 60);
  await assert.rejects(
    () => put(blobs, 'hub:alice', 41),
    (error: unknown) => error instanceof StorageLimitError && error.code === 'quota_exceeded' && error.limitBytes === 100 && error.usedBytes === 60
  );
  await put(blobs, 'hub:alice', 40);
  assert.equal(await raw.size(), 100, 'the refused save was not stored');
});

test('the quota is each user’s own, and freed by deleting', async () => {
  const { blobs } = await setup({ quotaBytes: 100 });
  const first = await put(blobs, 'hub:alice', 100);
  await put(blobs, 'hub:bob', 100);
  await assert.rejects(() => put(blobs, 'hub:alice', 1), StorageLimitError);
  await runAsOwner('hub:bob', () => blobs.delete(first));
  await assert.rejects(() => put(blobs, 'hub:alice', 1), StorageLimitError, 'bob cannot free alice’s space');
  await runAsOwner('hub:alice', () => blobs.delete(first));
  await put(blobs, 'hub:alice', 100);
});

test('a file over the largest upload is refused whatever is left of the quota', async () => {
  const { blobs, raw } = await setup({ quotaBytes: 1000, maxUploadBytes: 50 });
  await assert.rejects(
    () => put(blobs, 'hub:alice', 51),
    (error: unknown) => error instanceof StorageLimitError && error.code === 'upload_too_large' && /largest the server accepts is 50 B/.test(error.message)
  );
  await put(blobs, 'hub:alice', 50);
  assert.equal(await raw.size(), 50);
});

test('with no limits nothing is refused, and nothing needs to be counted to be right', async () => {
  const { blobs, ledger } = await setup({});
  await put(blobs, 'hub:alice', 5000);
  assert.equal(await runAsOwner('hub:alice', () => ledger.usedBytes()), 5000);
});

test('a scope counts toward the owner’s total, and its size and clearing are the owner’s own', async () => {
  const { blobs, raw } = await setup({ quotaBytes: 1000 });
  const attachments = blobs.scope('attachments');
  const visuals = blobs.scope('contrib:visuals');
  const nested = attachments.scope('thumbs');
  const asAlice = <Result>(work: () => Promise<Result>) => runAsOwner('hub:alice', work);
  await asAlice(() => attachments.put(bytesOf(10), { ownerId: 'x', contentType: 'a/b' }));
  await asAlice(() => nested.put(bytesOf(5), { ownerId: 'x', contentType: 'a/b' }));
  await asAlice(() => visuals.put(bytesOf(100), { ownerId: 'x', contentType: 'a/b' }));
  await runAsOwner('hub:bob', () => visuals.put(bytesOf(7), { ownerId: 'x', contentType: 'a/b' }));

  assert.equal(await asAlice(() => attachments.size()), 15, 'a nested scope is inside its parent');
  assert.equal(await asAlice(() => nested.size()), 5);
  assert.equal(await asAlice(() => visuals.size()), 100);
  assert.equal(await runAsOwner('hub:bob', () => visuals.size()), 7);
  assert.equal(await raw.size(), 122);

  await asAlice(() => visuals.clear());
  assert.equal(await asAlice(() => visuals.size()), 0);
  assert.equal(await runAsOwner('hub:bob', () => visuals.size()), 7, 'clearing a scope leaves other users’ blobs');
  assert.equal(await asAlice(() => attachments.size()), 15);
  assert.equal(await raw.size(), 22);
});

test('the local user and system work see the whole store, as before', async () => {
  const { blobs, raw } = await setup({});
  await put(blobs, 'hub:alice', 30);
  await put(blobs, 'local', 12);
  assert.equal(await blobs.size(), 42, 'local sees everything');
  assert.equal(await runUnscoped(() => blobs.size()), 42);
  await runUnscoped(() => blobs.clear());
  assert.equal(await raw.size(), 0);
  assert.equal(await runAsOwner('hub:alice', () => blobs.size()), 0, 'the ledger followed');
});

test('the readout says what is stored and what is allowed', async () => {
  const { blobs, ledger } = await setup({ quotaBytes: 100, maxUploadBytes: 40 });
  await put(blobs, 'hub:alice', 30);
  assert.deepEqual(await runAsOwner('hub:alice', () => storageUsageOf(ledger, { quotaBytes: 100, maxUploadBytes: 40 })), {
    usedBytes: 30,
    quotaBytes: 100,
    maxUploadBytes: 40
  });
  assert.deepEqual(await runAsOwner('hub:bob', () => storageUsageOf(ledger, { quotaBytes: 100 })), { usedBytes: 0, quotaBytes: 100 });
});
