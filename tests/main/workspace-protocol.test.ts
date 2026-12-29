import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  API_VERSION,
  ComputeRuntime,
  ComputeUnavailableError,
  createLinkPair,
  InterruptedError,
  RemoteError,
  RemoteRuntime
} from '@mempengy/core/workspace/remote';
import { makeRemoteWorkspace, UNSANDBOXED } from '../support/workspace-suite';

const run = (workspace: ReturnType<typeof makeRemoteWorkspace>['workspace'], folder: string, command: string, signal?: AbortSignal) =>
  workspace.exec.execute({ command, cwd: folder, env: { PATH: process.env.PATH ?? '' }, timeoutSec: 20, signal }, folder, UNSANDBOXED);

const countOf = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0);

test('an error raised on compute arrives with its message and code', async () => {
  const remote = makeRemoteWorkspace();
  try {
    const files = remote.workspace.files({ workspace: remote.folder });

    await assert.rejects(
      files.uploadFiles([['/../x', new Uint8Array([1])]]).then((results) => results[0].error && Promise.reject(new Error(results[0].error))),
      /./
    );
    const failure = await remote.workspace.panel.readBytes(join(remote.folder, 'missing')).catch((error: unknown) => error);

    assert.ok(failure instanceof RemoteError);
    assert.equal(failure.code, 'ENOENT');
    assert.match(failure.message, /no such file/);
  } finally {
    remote.close();
  }
});

test('binary content goes both ways and arrives unchanged', async () => {
  const remote = makeRemoteWorkspace();
  try {
    const bytes = new Uint8Array(2_000_000).map((_, i) => (i * 31) % 256);
    const files = remote.workspace.files({ workspace: remote.folder });
    const [stored] = await files.uploadFiles([['/blob.bin', bytes]]);
    assert.equal(stored.error, null);
    const [back] = await files.downloadFiles(['/blob.bin']);

    assert.ok(back.content instanceof Uint8Array);
    assert.equal(Buffer.compare(Buffer.from(back.content), Buffer.from(bytes)), 0);
  } finally {
    remote.close();
  }
});

test('aborting a command sends a cancel, and the command ends', async () => {
  const remote = makeRemoteWorkspace();
  try {
    const abort = new AbortController();
    const started = Date.now();
    const pending = run(remote.workspace, remote.folder, 'sleep 30', abort.signal);
    await sleep(300);
    abort.abort();
    const result = await pending;

    assert.equal(result.exitCode, null);
    assert.ok(Date.now() - started < 10_000);
  } finally {
    remote.close();
  }
});

test('a command keeps running through a dropped connection, and its result arrives after the reconnect, without running twice', async () => {
  const remote = makeRemoteWorkspace({ graceMs: 5000 });
  try {
    const counter = join(remote.folder, 'count.txt');
    const pending = run(remote.workspace, remote.folder, `echo run >> ${counter}; sleep 1; echo finished`);
    await sleep(300);
    remote.drop();
    await sleep(200);
    remote.reconnect();
    const result = await pending;

    assert.equal(result.exitCode, 0);
    assert.match(result.output, /finished/);
    assert.equal(countOf(counter), 1);
  } finally {
    remote.close();
  }
});

test('past the grace window a command that changes things is reported as interrupted, and is not sent again', async () => {
  const remote = makeRemoteWorkspace({ graceMs: 150 });
  try {
    const counter = join(remote.folder, 'count.txt');
    const pending = run(remote.workspace, remote.folder, `echo run >> ${counter}; sleep 2`);
    await sleep(300);
    remote.drop();

    await assert.rejects(pending, (error: unknown) => error instanceof InterruptedError && /unknown whether it finished/.test(error.message));
    remote.reconnect();
    await sleep(300);
    assert.equal(countOf(counter), 1);
  } finally {
    remote.close();
  }
});

test('after compute restarts, a read is sent again and a write is reported as interrupted', async () => {
  const remote = makeRemoteWorkspace({ graceMs: 5000 });
  try {
    writeFileSync(join(remote.folder, 'a.txt'), 'hello');
    const files = remote.workspace.files({ workspace: remote.folder });
    const slowWrite = run(remote.workspace, remote.folder, 'sleep 2; echo late > late.txt').catch((error: unknown) => error);
    const read = files.read('/a.txt');
    // Compute goes away with the requests unanswered and comes back with no memory of them.
    remote.compute.stop();
    await sleep(100);
    const [control, compute] = createLinkPair();
    const restarted = new ComputeRuntime(remote.local, { runtimeId: 'restarted' });
    remote.runtime.attach(control);
    restarted.attach(compute);

    assert.match(JSON.stringify(await read), /hello/);
    assert.ok((await slowWrite) instanceof InterruptedError);
    restarted.stop();
  } finally {
    remote.close();
  }
});

test('a request with no compute connected fails in plain words, with a code the tools can act on', async () => {
  const runtime = new RemoteRuntime({ connectTimeoutMs: 100 });
  const failure = await runtime.workspace.panel.stat('/x').catch((error: unknown) => error);

  assert.ok(failure instanceof ComputeUnavailableError);
  assert.equal(failure.code, 'no_compute');
  assert.match(failure.message, /No compute is connected/);
});

test('a runtime that speaks another protocol version is refused, and says why', async () => {
  const runtime = new RemoteRuntime({ connectTimeoutMs: 100 });
  const [control, compute] = createLinkPair();
  let reason = '';
  compute.onMessage((text) => {
    const frame = JSON.parse(text) as { type: string; reason?: string };
    if (frame.type === 'refused') {
      reason = frame.reason ?? '';
    }
  });
  runtime.attach(control);
  compute.send(JSON.stringify({ type: 'hello', apiVersion: API_VERSION + 1, runtimeId: 'old', families: [] }));
  await sleep(100);

  assert.match(reason, new RegExp(`speaks version ${API_VERSION + 1} of the workspace protocol`));
  assert.equal(runtime.isConnected, false);
});

test('compute refuses an operation that is not in the table', async () => {
  const remote = makeRemoteWorkspace();
  try {
    const [control, compute] = createLinkPair();
    const seen: unknown[] = [];
    control.onMessage((text) => void seen.push(JSON.parse(text)));
    new ComputeRuntime(remote.local, { runtimeId: 'probe' }).attach(compute);
    control.send(JSON.stringify({ type: 'request', id: 'x1', op: 'exec.rmEverything', args: [] }));
    await sleep(100);
    const answer = seen.find((frame) => (frame as { id?: string }).id === 'x1') as { ok: boolean; error: { message: string } };

    assert.equal(answer.ok, false);
    assert.match(answer.error.message, /no operation named exec\.rmEverything/);
  } finally {
    remote.close();
  }
});
