import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataProgress } from '../../src/shared/ipc';
import { ArtifactStore } from '../../src/main/artifacts';
import { openStores } from '../support/stores';
import { appPaths } from '../../src/main/paths';
import { DataTransfer } from '../../src/main/transfer/service';

function library() {
  const top = mkdtempSync(join(tmpdir(), 'pengy-transfer-'));
  const paths = appPaths(join(top, 'data'), join(top, 'cache'));
  const { db, threads, transcripts } = openStores(join(top, 'pengy.db'));
  const artifacts = new ArtifactStore(wrapSqliteDatabase(db));
  const seen: DataProgress[] = [];
  const transfer = new DataTransfer({
    db,
    threads,
    transcripts,
    artifacts,
    paths,
    appVersion: '1.0.0',
    features: { exportData: () => ({}), importData: () => undefined },
    onProgress: (progress) => seen.push(progress)
  });

  return { top, threads, artifacts, transfer, seen };
}

test('what one library exports another brings in, once the file was looked at', async () => {
  const from = library();
  const chat = await from.threads.create(null, 'm');
  (await from.artifacts.create(chat.id, 'Plan', '# Plan', { kind: 'doc', actor: 'user' }));
  assert.deepEqual(
    (await from.artifacts.allDocuments()).map((document) => [document.title, document.markdown]),
    [['Plan', '# Plan\n']]
  );
  const out = join(from.top, 'out.zip');
  const running = from.transfer.export(out);
  assert.equal(from.transfer.busy, true);
  assert.throws(() => from.transfer.scheduleClear(), 'nothing is cleared while an export runs');
  await assert.rejects(from.transfer.preview(out), 'no file is looked at while an export runs');
  const finished = await running;
  assert.equal(finished.stage, 'done');
  assert.equal(from.seen.at(-1)?.stage, 'done');
  assert.ok(existsSync(out));

  const to = library();
  await assert.rejects(to.transfer.import(), 'a file must be chosen first');
  const preview = await to.transfer.preview(out);
  assert.equal(preview.counts.chats, 1);
  const imported = await to.transfer.import();
  assert.equal(imported.stage, 'done');
  assert.equal((await to.transfer.usage()).chats, 1);
});

test('a file that is not an export is refused, and is not remembered', async () => {
  const { top, transfer } = library();
  const bad = join(top, 'bad.zip');
  writeFileSync(bad, 'nope');
  await assert.rejects(transfer.preview(bad));
  await assert.rejects(transfer.import());
  assert.equal(transfer.busy, false);
});

test('a sandbox choice stays on the machine it was made on', async () => {
  const from = library();
  const chat = await from.threads.create(null, 'm');
  await from.threads.setSandbox(chat.id, false);
  const out = join(from.top, 'out.zip');
  await from.transfer.export(out);

  const to = library();
  await to.transfer.preview(out);
  await to.transfer.import();
  assert.equal((await to.threads.get(chat.id))?.sandbox, null);
});
