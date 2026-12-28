import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cloudFetch } from '@mempengy/core/remote/cloud-fetch';

test('a cloud that is not there is reported in words, not as "fetch failed"', async () => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address() as { port: number };
  await new Promise((resolve) => closed.close(resolve));
  await assert.rejects(cloudFetch(`http://127.0.0.1:${port}/api/rpc`), (error: Error) => {
    assert.match(error.message, /^Can't reach 127\.0\.0\.1:\d+\. It may be offline/);
    assert.doesNotMatch(error.message, /fetch failed/);
    assert.ok(error.cause);

    return true;
  });
});

test('a cloud that does not answer in time says so', async () => {
  const slow = createServer(() => undefined);
  await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
  const { port } = slow.address() as { port: number };
  try {
    await assert.rejects(cloudFetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(100) }), /took too long to answer/);
  } finally {
    slow.closeAllConnections();
    slow.close();
  }
});

test('a failure that is not about the network keeps its own words', async () => {
  await assert.rejects(cloudFetch('not a url'), (error: Error) => !/Can't reach/.test(error.message));
});
