import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataProgress } from '../../src/shared/ipc';
import { ArtifactStore } from '../../src/main/artifacts';
import { ThreadStore } from '../../src/main/db';
import { MemoryStore } from '../../src/main/memory';
import { appPaths } from '../../src/main/paths';
import { DataTransfer } from '../../src/main/transfer/service';

function library() {
  const top = mkdtempSync(join(tmpdir(), 'pengy-transfer-'));
  const paths = appPaths(join(top, 'data'), join(top, 'cache'));
  const threads = new ThreadStore(join(top, 'pengy.db'));
  const artifacts = new ArtifactStore(threads.db);
  const seen: DataProgress[] = [];
  const transfer = new DataTransfer({
    threads,
    artifacts,
    memory: new MemoryStore(join(top, 'memory.json')),
    paths,
    appVersion: '1.0.0',
    onProgress: (p) => seen.push(p)
  });

  return { top, threads, artifacts, transfer, seen };
}

test('what one library exports another brings in, once the file was looked at', async () => {
  const from = library();
  const chat = from.threads.create(null, 'm');
  from.artifacts.create(chat.id, 'Plan', '# Plan', 'doc', { actor: 'user' });
  assert.deepEqual(
    from.artifacts.allDocuments().map((d) => [d.title, d.markdown]),
    [['Plan', '# Plan']]
  );
  const out = join(from.top, 'out.zip');
  const running = from.transfer.export(out);
  assert.equal(from.transfer.busy, true);
  assert.throws(() => from.transfer.scheduleClear(), 'nothing is cleared while an export runs');
  await assert.rejects(from.transfer.preview(out), 'no file is looked at while an export runs');
  assert.equal((await running).stage, 'done');
  assert.equal(from.seen.at(-1)?.stage, 'done');
  assert.ok(existsSync(out));

  const to = library();
  await assert.rejects(to.transfer.import(), 'a file must be chosen first');
  assert.equal((await to.transfer.preview(out)).counts.chats, 1);
  assert.equal((await to.transfer.import()).stage, 'done');
  assert.equal(to.transfer.usage().chats, 1);
});

test('a file that is not an export is refused, and is not remembered', async () => {
  const { top, transfer } = library();
  const bad = join(top, 'bad.zip');
  writeFileSync(bad, 'nope');
  await assert.rejects(transfer.preview(bad));
  await assert.rejects(transfer.import());
  assert.equal(transfer.busy, false);
});
