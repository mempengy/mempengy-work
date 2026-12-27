import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ToolMessage } from 'langchain';
import { showEditedLines } from '@mempengy/core/agent/edit-windows';
import { RunnableLambda } from '@langchain/core/runnables';
import { RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { startHub } from '../support/compute-hub';
import { makeRemoteWorkspace } from '../support/workspace-suite';

const inChat = <Result>(chatId: string, work: () => Promise<Result>) => RunnableLambda.from(work).invoke({}, { configurable: { thread_id: chatId } });

test('what a chat has read is kept on compute per chat: another chat is not told its edit is stale', async () => {
  const remote = makeRemoteWorkspace();
  try {
    writeFileSync(join(remote.folder, 'f.txt'), 'one\ntwo\n');
    const files = remote.workspace.files({ workspace: remote.folder });
    await inChat('chat-a', () => files.read('/f.txt'));
    writeFileSync(join(remote.folder, 'f.txt'), 'one\nfresh text\n');

    const staleForA = await inChat('chat-a', () => files.edit('/f.txt', 'one', '1', false));
    const freshForB = await inChat('chat-b', () => files.edit('/f.txt', 'one', '1', false));

    assert.match(JSON.stringify(staleForA), /changed since you last read it/);
    assert.equal((freshForB as { error?: string }).error, undefined);
    assert.equal(readFileSync(join(remote.folder, 'f.txt'), 'utf8'), '1\nfresh text\n');
  } finally {
    remote.close();
  }
});

async function startComputeProcess(url: string, credential: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'tests/support/compute-process.ts'], {
    env: { ...process.env, TEST_HUB_URL: url, TEST_CREDENTIAL: credential, TEST_DATA_DIR: mkdtempSync(join(tmpdir(), 'compute-data-')) },
    stdio: 'ignore'
  });

  return child;
}

test('a copy left behind by a killed process is swept by the next write to that file', async () => {
  const remote = makeRemoteWorkspace();
  try {
    const leftover = join(remote.folder, '.pengy-dead-note.txt');
    writeFileSync(leftover, 'partial');
    const old = new Date(Date.now() - 120_000);
    utimesSync(leftover, old, old);
    const fresh = join(remote.folder, '.pengy-live-note.txt');
    writeFileSync(fresh, 'in use');
    await remote.workspace.files({ workspace: remote.folder }).write('/note.txt', 'hello');

    assert.deepEqual(readdirSync(remote.folder).sort(), ['.pengy-live-note.txt', 'note.txt']);
  } finally {
    remote.close();
  }
});

test('a compute process killed in the middle of a write leaves the file whole, and the next process serves it', async () => {
  const registry = new RuntimeRegistry({ graceMs: 200, connectTimeoutMs: 20_000 });
  const hub = await startHub(registry);
  const { credential } = await registry.issue('alice', 'killed');
  const folder = mkdtempSync(join(tmpdir(), 'kill-'));
  const size = 8_000_000;
  const before = 'a'.repeat(size);
  const after = 'b'.repeat(size);
  const target = join(folder, 'big.txt');
  writeFileSync(target, before);
  const children: ChildProcess[] = [];
  try {
    for (let round = 0; round < 4; round++) {
      const child = await startComputeProcess(hub.url, credential);
      children.push(child);
      for (let i = 0; i < 200 && !registry.list('alice')[0].isConnected; i++) {
        await sleep(100);
      }

      const runtime = registry.runtimeFor('alice')!;
      assert.equal(runtime.isConnected, true, 'compute connected');
      const files = runtime.workspace.files({ workspace: folder });
      const writing = files.write('/big.txt', round % 2 === 0 ? after : before).catch((error: unknown) => error);
      await sleep(5 + round * 25);
      child.kill('SIGKILL');
      await writing;
      await sleep(300);

      const text = readFileSync(target, 'utf8');
      assert.ok(text === before || text === after, `round ${round}: the file is whole (${text.length} bytes)`);
      writeFileSync(target, before);
    }
  } finally {
    children.forEach((child) => child.kill('SIGKILL'));
    hub.close();
  }
});

test('the changed lines are read back from compute, where the edit was made', async () => {
  const remote = makeRemoteWorkspace();
  try {
    writeFileSync(join(remote.folder, 'a.ts'), 'const a = 1;\nconst b = 2;\n');
    const files = remote.workspace.files({ workspace: remote.folder });
    await files.edit('/a.ts', 'const b = 2;', 'const b = 20;', false);
    const middleware = showEditedLines(remote.workspace.files) as unknown as {
      wrapToolCall: (request: unknown, handler: () => Promise<ToolMessage>) => Promise<ToolMessage>;
    };
    const answered = await middleware.wrapToolCall(
      {
        toolCall: { id: 'call', name: 'edit_file', args: { file_path: '/a.ts', old_string: 'const b = 2;', new_string: 'const b = 20;' } },
        runtime: { configurable: { workspace: remote.folder } }
      },
      async () => new ToolMessage({ content: "Successfully replaced 1 instance(s) of the string in '/a.ts'", tool_call_id: 'call', name: 'edit_file' })
    );

    assert.match(String(answered.content), /The changed lines now read:[\s\S]*const b = 20;/);
  } finally {
    remote.close();
  }
});
