import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRejectedRequestFetch, KEEP_REJECTED } from '@mempengy/core/agent/providers/rejected-requests';

const answer = (status: number) => (async () => new Response('bad body', { status })) as typeof fetch;
const send = (fetchImpl: typeof fetch, body: string) =>
  fetchImpl('https://x.test/v1/chat?key=secret', { method: 'POST', headers: { authorization: 'Bearer secret' }, body });

test('saves a request rejected with 400, without secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rejected-'));
  const sentResponse = await send(createRejectedRequestFetch(dir, answer(400)), '{"a":1}');
  assert.equal(await sentResponse.text(), 'bad body');
  const files = await readdir(dir);
  const [request, response] = files.sort();
  assert.equal(await readFile(join(dir, request), 'utf8'), '{"a":1}');
  const contents = await readFile(join(dir, response), 'utf8');
  assert.equal(JSON.parse(contents).response, 'bad body');
  assert.ok(!contents.includes('secret'));
});

test('saves nothing for other statuses and keeps only the newest few', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rejected-'));
  await send(createRejectedRequestFetch(dir, answer(500)), '{}');
  assert.deepEqual(await readdir(dir), []);
  const fetchImpl = createRejectedRequestFetch(dir, answer(400));
  for (let i = 0; i < KEEP_REJECTED + 2; i++) {
    await send(fetchImpl, String(i));
    await new Promise((index) => setTimeout(index, 3));
  }

  const files = await readdir(dir);
  assert.equal(files.length, KEEP_REJECTED * 2);
});

test('a failure to save does not fail the request', async () => {
  const response = await send(createRejectedRequestFetch('/dev/null/nope', answer(400)), '{}');
  assert.equal(response.status, 400);
});
