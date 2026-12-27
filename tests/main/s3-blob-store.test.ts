import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { storageRegistry } from '@mempengy/core/storage';
import { startFakeS3 } from '../support/fake-s3';

let fake: Awaited<ReturnType<typeof startFakeS3>>;

before(async () => {
  process.env.AWS_ACCESS_KEY_ID = 'test';
  process.env.AWS_SECRET_ACCESS_KEY = 'test';
  fake = await startFakeS3('pengy');
});
after(async () => fake.close());

const open = (prefix = 'hub') => storageRegistry.openBlobStore(`s3://pengy/${prefix}?endpoint=${fake.endpoint}&region=eu-west-1`);

test('an s3 address must name a bucket', async () => {
  await assert.rejects(() => storageRegistry.openBlobStore('s3:///no-bucket'), /s3:\/\/bucket/);
});

test('an object keeps its bytes, its type, its owner and its file name', async () => {
  const store = await open();
  const bytes = new Uint8Array([1, 2, 3, 250]);
  const key = await store.put(bytes, { ownerId: 'hub:alice', contentType: 'application/pdf', filename: 'Résumé #1.pdf' });
  assert.deepEqual(await store.get(key), bytes);
  const record = await store.meta(key);
  assert.equal(record?.ownerId, 'hub:alice');
  assert.equal(record?.contentType, 'application/pdf');
  assert.equal(record?.filename, 'Résumé #1.pdf');
  assert.equal(record?.size, 4);
  const streamed = await store.stream(key);
  assert.deepEqual(new Uint8Array(await new Response(streamed).arrayBuffer()), bytes);
  await store.delete(key);
  assert.equal(await store.get(key), null);
  assert.equal(await store.meta(key), null);
  assert.equal(await store.stream(key), null);
});

test('a key that is not one of ours, or not there, is a miss and never reaches the bucket', async () => {
  const store = await open();
  assert.equal(await store.get('../etc/passwd'), null);
  assert.equal(await store.meta('00000000-0000-0000-0000-000000000000'), null);
  await store.delete('../x');
});

test('a scope is a folder of its own, and its size and clearing stay inside it', async () => {
  const root = await open('scopes');
  const attachments = root.scope('attachments');
  const documents = root.scope('contrib:visuals');
  const inAttachments = await attachments.put(new Uint8Array(10), { ownerId: 'a', contentType: 'x/y' });
  for (let index = 0; index < 5; index += 1) {
    await documents.put(new Uint8Array(100), { ownerId: 'a', contentType: 'x/y' });
  }

  assert.equal(await documents.get(inAttachments), null, 'a key from another scope is not found');
  assert.equal(await attachments.size(), 10);
  assert.equal(await documents.size(), 500, 'more than one page of the listing is counted');
  assert.equal(await root.size(), 510);
  await documents.clear();
  assert.equal(await documents.size(), 0);
  assert.equal(await attachments.size(), 10);
  assert.throws(() => root.scope('../escape'), /Invalid blob namespace/);
});

// Against a real store (MinIO, R2, GCS or S3), when one is named: PENGY_TEST_S3_URL=s3://bucket/test-prefix?endpoint=http://localhost:9000
// with the credentials in AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY. The prefix is emptied at the end.
test('a real S3-compatible store keeps, lists and removes what is saved', { skip: !process.env.PENGY_TEST_S3_URL }, async () => {
  const root = await storageRegistry.openBlobStore(process.env.PENGY_TEST_S3_URL!);
  const store = root.scope('contract-test');
  try {
    const bytes = new Uint8Array([9, 8, 7]);
    const key = await store.put(bytes, { ownerId: 'hub:alice', contentType: 'text/plain', filename: 'a b.txt' });
    assert.deepEqual(await store.get(key), bytes);
    const record = await store.meta(key);
    assert.equal(record?.filename, 'a b.txt');
    assert.equal(await store.size(), 3);
    await store.delete(key);
    assert.equal(await store.get(key), null);
  } finally {
    await store.clear();
  }
});
