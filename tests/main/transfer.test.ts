import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import yazl from 'yazl';
import { migrateDatabase } from '../../src/main/migrations';
import { NOT_EXPORTED, TABLES } from '../../src/main/transfer/format';
import { exportAll } from '../../src/main/transfer/export';
import { applyImport, ImportError, previewImport, shiftArtifactRefs } from '../../src/main/transfer/import';

function freshDb() {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.exec('PRAGMA foreign_keys = ON');

  return db;
}

/** A small but complete library: one chat that links a document, with a version, a comment, a checkpoint and usage. */
function seed(db: DatabaseSync, id = 't1') {
  db.prepare("INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES ('w1', 'Personal', 1)").run();
  db.prepare("INSERT OR IGNORE INTO projects (id, workspace_id, name, created_at) VALUES ('p1', 'w1', 'Notes', 1)").run();
  db.prepare(
    "INSERT INTO threads (id, title, model, created_at, updated_at, project_id, workspace_id, workspace) VALUES (?, 'Plan', 'm', 1, 2, 'p1', 'w1', ?)"
  ).run(id, `/old/root/${id}`);
  const artifactRow = db
    .prepare("INSERT INTO artifacts (thread_id, title, markdown, version, updated_at, bytes) VALUES (?, 'Doc', '# hi', 1, 3, ?)")
    .run(id, Buffer.from([0, 1, 2, 255])).lastInsertRowid;
  db.prepare("INSERT INTO artifact_versions (doc_id, version, title, markdown, at) VALUES (?, 1, 'Doc', '# hi', 3)").run(artifactRow);
  db.prepare("INSERT INTO comments (thread_id, body, author, created_at, doc_id) VALUES (?, 'nice', 'user', 4, ?)").run(id, artifactRow);
  db.prepare("INSERT INTO items (thread_id, kind, json, at) VALUES (?, 'user', ?, 5)").run(id, JSON.stringify({ text: 'hello' }));
  db.prepare("INSERT INTO items (thread_id, kind, json, at) VALUES (?, 'event', ?, 6)").run(
    id,
    JSON.stringify({ type: 'token', text: `See [[doc:${artifactRow}|Doc]] now` })
  );
  db.prepare("INSERT INTO lg_checkpoints (thread, ns, id, checkpoint, metadata) VALUES (?, '', 'c1', ?, ?)").run(id, Buffer.from('cp'), Buffer.from('md'));
  db.prepare(
    "INSERT INTO token_usage (at, thread_id, provider, model, input, output, cache_read, cache_write, reported) VALUES (7, ?, 'p', 'm', 10, 5, 0, 0, 1)"
  ).run(id);
}

const dump = (db: DatabaseSync, sql: string) =>
  JSON.parse(JSON.stringify(db.prepare(sql).all(), (_k, value) => (value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value)));

function folders() {
  const root = mkdtempSync(join(tmpdir(), 'xfer-'));
  const dir = join(root, 'pengy');
  mkdirSync(join(dir, 'attachments'), { recursive: true });
  mkdirSync(`${dir}-workspaces/p1`, { recursive: true });

  return { root, dir, workspaceRoot: `${dir}-workspaces` };
}

async function exportOf(db: DatabaseSync, paths: ReturnType<typeof folders>) {
  const out = join(paths.root, 'out.zip');
  await exportAll({
    db,
    dir: paths.dir,
    workspaceRoot: paths.workspaceRoot,
    appVersion: 'test',
    memory: [{ id: 1, text: 'likes tea', at: 1 }],
    out,
    readable: () => [{ path: 'readable/a.md', content: '# a' }]
  });

  return out;
}

test('an export imports into an empty app as the same library', async () => {
  const source = freshDb();
  seed(source);
  const sourcePaths = folders();
  writeFileSync(join(sourcePaths.dir, 'attachments', 'x.json'), '{}');
  mkdirSync(join(sourcePaths.dir, 'contrib', 'scratchpad'), { recursive: true });
  writeFileSync(join(sourcePaths.dir, 'contrib', 'scratchpad', 't1.json'), '{"text":"note"}');
  writeFileSync(join(sourcePaths.workspaceRoot, 'p1', 'file.txt'), 'hello');
  const zip = await exportOf(source, sourcePaths);

  const targetDb = freshDb();
  const targetPaths = folders();
  const notes: string[] = [];
  const result = await applyImport({
    path: zip,
    db: targetDb,
    dir: targetPaths.dir,
    workspaceRoot: targetPaths.workspaceRoot,
    memory: { add: (note) => notes.push(note) }
  });
  assert.equal(result.chats, 1);
  assert.equal(result.artifacts, 1);
  assert.deepEqual(notes, ['likes tea']);
  assert.equal(readFileSync(join(targetPaths.dir, 'contrib', 'scratchpad', 't1.json'), 'utf8'), '{"text":"note"}', "features' files travel too");
  assert.equal(result.attachments, 0, 'and are not counted as attachments');
  assert.equal(readFileSync(join(targetPaths.workspaceRoot, 'p1', 'file.txt'), 'utf8'), 'hello');
  for (const sql of [
    'SELECT * FROM artifacts',
    'SELECT version, title, markdown FROM artifact_versions',
    'SELECT * FROM comments',
    'SELECT thread_id, kind, json, at FROM items ORDER BY id',
    'SELECT * FROM lg_checkpoints',
    'SELECT * FROM projects'
  ]) {
    assert.deepEqual(dump(targetDb, sql), dump(source, sql), sql);
  }

  assert.equal(
    (dump(targetDb, 'SELECT workspace FROM threads')[0] as { workspace: string }).workspace,
    '/old/root/t1',
    'paths outside the old workspace root stay as they were'
  );
});

test('importing the same file twice adds nothing the second time', async () => {
  const source = freshDb();
  seed(source);
  const sourcePaths = folders();
  const zip = await exportOf(source, sourcePaths);
  const targetDb = freshDb();
  const targetPaths = folders();
  const opts = { path: zip, db: targetDb, dir: targetPaths.dir, workspaceRoot: targetPaths.workspaceRoot, memory: { add: () => {} } };
  await applyImport(opts);
  const before = dump(targetDb, 'SELECT (SELECT COUNT(*) FROM items) i, (SELECT COUNT(*) FROM token_usage) u, (SELECT COUNT(*) FROM artifacts) a');
  const preview = await previewImport(zip, targetDb);
  assert.equal(preview.existingChats, 1);
  const result = await applyImport(opts);
  assert.equal(result.chats, 0);
  assert.equal(result.skippedChats, 1);
  assert.deepEqual(dump(targetDb, 'SELECT (SELECT COUNT(*) FROM items) i, (SELECT COUNT(*) FROM token_usage) u, (SELECT COUNT(*) FROM artifacts) a'), before);
});

test('into an app that has its own documents, ids shift and links follow', async () => {
  const source = freshDb();
  seed(source);
  const sourcePaths = folders();
  const zip = await exportOf(source, sourcePaths);
  const targetDb = freshDb();
  seed(targetDb, 'other');
  seed(targetDb, 'other2');
  const targetPaths = folders();
  await applyImport({ path: zip, db: targetDb, dir: targetPaths.dir, workspaceRoot: targetPaths.workspaceRoot, memory: { add: () => {} } });
  const art = dump(targetDb, "SELECT id FROM artifacts WHERE thread_id = 't1'")[0] as { id: number };
  assert.equal(art.id, 3);
  const cm = dump(targetDb, "SELECT doc_id FROM comments WHERE thread_id = 't1'")[0] as { doc_id: number };
  assert.equal(cm.doc_id, 3);
  const ev = dump(targetDb, "SELECT json FROM items WHERE thread_id = 't1' AND kind = 'event'")[0] as { json: string };
  assert.match(ev.json, /\[\[doc:3\|Doc\]\]/);
  assert.equal((dump(targetDb, 'SELECT COUNT(*) n FROM artifact_versions WHERE doc_id = 3')[0] as { n: number }).n, 1);
});

test('a damaged export is refused before anything changes', async () => {
  const source = freshDb();
  seed(source);
  const sourcePaths = folders();
  const zip = await exportOf(source, sourcePaths);
  const bytes = readFileSync(zip);
  // Flip a byte inside the first part's data; the central directory at the end stays readable.
  const bad = Buffer.from(bytes);
  bad[60] ^= 0xff;
  const badPath = join(sourcePaths.root, 'bad.zip');
  writeFileSync(badPath, bad);
  const targetDb = freshDb();
  const targetPaths = folders();
  await assert.rejects(
    () => applyImport({ path: badPath, db: targetDb, dir: targetPaths.dir, workspaceRoot: targetPaths.workspaceRoot, memory: { add: () => {} } }),
    (e) => e instanceof Error
  );
  assert.equal((dump(targetDb, 'SELECT COUNT(*) n FROM threads')[0] as { n: number }).n, 0);
});

test('a file from a newer Pengy, or not from Pengy, says so', async () => {
  const make = (name: string, manifest: unknown) =>
    new Promise<string>((resolve) => {
      const zipPath = join(mkdtempSync(join(tmpdir(), 'xfer-')), name);
      const zip = new yazl.ZipFile();
      zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json');
      zip.end();
      zip.outputStream.pipe(createWriteStream(zipPath)).on('finish', () => resolve(zipPath));
    });
  const db = freshDb();
  const newer = await make('n.zip', { format: 'pengy-export', formatVersion: 99, dbSchemaVersion: 1, counts: {}, files: {} });
  await assert.rejects(() => previewImport(newer, db), /newer version/);
  const other = await make('o.zip', { hello: 1 });
  await assert.rejects(() => previewImport(other, db), ImportError);
  const text = join(mkdtempSync(join(tmpdir(), 'xfer-')), 't.zip');
  writeFileSync(text, 'not a zip');
  await assert.rejects(() => previewImport(text, db), /not a Pengy export/);
});

test('a cancelled export leaves no file behind', async () => {
  const source = freshDb();
  seed(source);
  const sourcePaths = folders();
  const ctl = new AbortController();
  ctl.abort();
  const out = join(sourcePaths.root, 'out.zip');
  await assert.rejects(
    () => exportAll({ db: source, dir: sourcePaths.dir, workspaceRoot: sourcePaths.workspaceRoot, appVersion: 't', memory: [], out, signal: ctl.signal }),
    /cancelled/
  );
  assert.ok(!existsSync(out) && !existsSync(`${out}.part`));
});

test('paths inside the old workspace folder follow to the new one', async () => {
  const source = freshDb();
  seed(source);
  const sourcePaths = folders();
  source.prepare('UPDATE threads SET workspace = ?').run(join(sourcePaths.workspaceRoot, 'p1'));
  const zip = await exportOf(source, sourcePaths);
  const targetDb = freshDb();
  const targetPaths = folders();
  await applyImport({ path: zip, db: targetDb, dir: targetPaths.dir, workspaceRoot: targetPaths.workspaceRoot, memory: { add: () => {} } });
  assert.equal((dump(targetDb, 'SELECT workspace FROM threads')[0] as { workspace: string }).workspace, join(targetPaths.workspaceRoot, 'p1'));
});

test('document links shift by the offset and nothing else changes', () => {
  assert.equal(shiftArtifactRefs('a [[doc:2|T]] b [[flow:7]] "artifactId":4 id 9', 10), 'a [[doc:12|T]] b [[flow:17]] "artifactId":14 id 9');
  assert.equal(shiftArtifactRefs('x [[doc:2]]', 0), 'x [[doc:2]]');
});

test('every table is exported, or listed as left out', () => {
  const rows = freshDb()
    .prepare(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations'"
    )
    .all() as { name: string }[];
  assert.deepEqual(rows.map((row) => row.name).sort(), [...TABLES, ...NOT_EXPORTED].sort());
});
