import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRejectedRequestFetch, KEEP_REJECTED } from '../../src/main/agent/providers/rejected-requests';

const answer = (status: number) => (async () => new Response('bad body', { status })) as typeof fetch;
const send = (f: typeof fetch, body: string) => f('https://x.test/v1/chat?key=secret', { method: 'POST', headers: { authorization: 'Bearer secret' }, body });

test('saves a request rejected with 400, without secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rejected-'));
  const res = await send(createRejectedRequestFetch(dir, answer(400)), '{"a":1}');
  assert.equal(await res.text(), 'bad body');
  const [request, response] = (await readdir(dir)).sort();
  assert.equal(await readFile(join(dir, request), 'utf8'), '{"a":1}');
  const info = await readFile(join(dir, response), 'utf8');
  assert.equal(JSON.parse(info).response, 'bad body');
  assert.ok(!info.includes('secret'));
});

test('saves nothing for other statuses and keeps only the newest few', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rejected-'));
  await send(createRejectedRequestFetch(dir, answer(500)), '{}');
  assert.deepEqual(await readdir(dir), []);
  const f = createRejectedRequestFetch(dir, answer(400));
  for (let i = 0; i < KEEP_REJECTED + 2; i++) {
    await send(f, String(i));
    await new Promise((r) => setTimeout(r, 3));
  }

  assert.equal((await readdir(dir)).length, KEEP_REJECTED * 2);
});

test('a failure to save does not fail the request', async () => {
  const res = await send(createRejectedRequestFetch('/dev/null/nope', answer(400)), '{}');
  assert.equal(res.status, 400);
});
