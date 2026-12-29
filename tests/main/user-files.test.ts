// A user's settings, skills and plugins in the database and the blob store, as several servers with no shared disk use them.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { McpManager } from '@mempengy/core/agent/mcp';
import { BlobLedger, StorageLimitError, trackBlobs } from '@mempengy/core/blob-quota';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { scopeBlobsToOwner } from '@mempengy/core/owned-stores';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { appPaths } from '@mempengy/core/paths';
import { Settings } from '@mempengy/core/settings';
import { SkillStore } from '@mempengy/core/skills';
import { storageRegistry, type BlobStore } from '@mempengy/core/storage';
import { openDatabaseFiles, type UserFiles } from '@mempengy/core/user-files';
import { packFolder, unpackFolder } from '@mempengy/core/user-files/folder-archive';
import { importEarlierFiles } from '@mempengy/core/user-files/import-earlier';
import { joinJson } from '@mempengy/core/user-files/join-texts';

const folders: string[] = [];
const scratch = (name: string) => {
  const folder = mkdtempSync(join(tmpdir(), `pengy-user-files-${name}-`));
  folders.push(folder);

  return folder;
};

after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const cipher = {
  available: () => true,
  encrypt: (text: string) => Buffer.from(text).toString('base64'),
  decrypt: (text: string) => Buffer.from(text, 'base64').toString()
};

/** One database and one blob store, and as many servers on them as a test asks for, each with a disk of its own. */
async function openDeployment({ quotaBytes }: { quotaBytes?: number } = {}) {
  const backend = await storageRegistry.openDatabase(undefined, { defaultPath: join(scratch('database'), 'pengy.db') });
  const db = await openAppDatabase(backend);
  const stored = await storageRegistry.openBlobStore('memory:');
  const blobs: BlobStore = scopeBlobsToOwner(trackBlobs(stored, new BlobLedger(db), () => ({ quotaBytes }))).scope('user-files');
  const openAs = async (ownerId: string, copiesDir = scratch('copies')): Promise<UserFiles> =>
    openDatabaseFiles({ db, ownerId, blobs, cipher, copiesDir, announce: () => undefined });

  return { db, stored, openAs, close: () => db.destroy() };
}

const textRow = (db: AppDb, name: string) => runUnscoped(() => db.selectFrom('user_texts').selectAll().where('name', '=', name).executeTakeFirst());

function addSkill(files: UserFiles, name: string, body = 'Steps.'): Promise<void> {
  const folder = join(files.folders.root, 'skills', name);
  mkdirSync(join(folder, 'scripts'), { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: "A skill"\n---\n\n${body}\n`);
  writeFileSync(join(folder, 'scripts', 'run.sh'), 'echo ran\n', { mode: 0o755 });

  return files.folders.saved(`skills/${name}`);
}

test('two servers that change different settings at the same moment keep both changes', async () => {
  const deployment = await openDeployment();
  const [first, second] = [await deployment.openAs('alice'), await deployment.openAs('alice')];
  const one = new Settings(first.texts, cipher);
  const two = new Settings(second.texts, cipher);
  second.onChanged(() => two.reload());

  // Neither has heard of the other's change when it saves.
  await Promise.all([first.keepDuring(() => one.setInstructions('Be brief.')), second.keepDuring(() => two.setDisabledSkills(['user:notes']))]);
  one.setKey('openai', 'key-one');
  two.setKey('anthropic', 'key-two');
  await Promise.all([first.settled(), second.settled()]);

  const third = new Settings((await deployment.openAs('alice')).texts, cipher);
  assert.equal(third.instructions, 'Be brief.');
  assert.deepEqual(third.disabledSkills, ['user:notes']);
  assert.equal(third.getKey('openai'), 'key-one');
  assert.equal(third.getKey('anthropic'), 'key-two');
  await deployment.close();
});

test('a server that was told, or that looks, sees what another one changed', async () => {
  const deployment = await openDeployment();
  const [first, second] = [await deployment.openAs('alice'), await deployment.openAs('alice')];
  const heard: string[][] = [];
  second.onChanged((names) => heard.push(names));

  await first.keepDuring(() => first.texts.file('settings.json').write('{"a":1}'));
  await addSkill(first, 'notes');
  assert.equal(second.texts.file('settings.json').read(), undefined);
  await second.refresh();
  assert.equal(second.texts.file('settings.json').read(), '{"a":1}');
  assert.deepEqual(heard, [['skills/notes', 'settings.json']]);
  const script = join(second.folders.root, 'skills', 'notes', 'scripts', 'run.sh');
  assert.equal(readFileSync(script, 'utf8'), 'echo ran\n');
  assert.ok(statSync(script).mode & 0o100, 'a script stays one that can be run');

  await second.refresh();
  assert.equal(heard.length, 1, 'nothing is said when nothing is different');

  rmSync(join(first.folders.root, 'skills', 'notes'), { recursive: true });
  await first.folders.removed('skills/notes');
  await second.refresh();
  assert.ok(!existsSync(join(second.folders.root, 'skills', 'notes')));
  assert.equal(await deployment.stored.size(), 0, 'no version is left behind');
  await deployment.close();
});

test("one user's files are not another's", async () => {
  const deployment = await openDeployment();
  const alice = await deployment.openAs('alice');
  await alice.keepDuring(() => alice.texts.file('settings.json').write('{"secret":"alice"}'));
  await addSkill(alice, 'notes');
  const bob = await deployment.openAs('bob');
  assert.equal(bob.texts.file('settings.json').read(), undefined);
  assert.ok(!existsSync(join(bob.folders.root, 'skills', 'notes')));

  await addSkill(bob, 'notes', 'Bob’s steps.');
  await alice.refresh();
  assert.match(readFileSync(join(alice.folders.root, 'skills', 'notes', 'SKILL.md'), 'utf8'), /\nSteps\./);
  await deployment.close();
});

test('connectors and their tokens are not readable in the database', async () => {
  const deployment = await openDeployment();
  const files = await deployment.openAs('alice');
  const connectors = new McpManager(files.texts, { cipher });
  await files.keepDuring(() =>
    connectors.save('tracker', { target: 'https://tracker.test/mcp', headers: { Authorization: 'Bearer token-of-alice' } } as never).catch(() => undefined)
  );
  const row = await textRow(deployment.db, 'mcp.json');
  assert.ok(row, 'the connector is kept');
  assert.ok(!row.content.includes('tracker.test') && !row.content.includes('token-of-alice'));
  assert.match((await deployment.openAs('alice')).texts.file('mcp.json').read() ?? '', /tracker\.test/);
  await connectors.close();
  await deployment.close();
});

test('a skill that does not fit in the storage limit is not kept, and the call that made it fails', async () => {
  const deployment = await openDeployment({ quotaBytes: 10 });
  const files = await deployment.openAs('alice');
  const skills = new SkillStore(join(files.folders.root, 'skills'), { files, getWorkspace: () => null, getDisabled: () => [], setDisabled: () => undefined });
  files.onChanged(() => skills.reload());

  await assert.rejects(async () => files.keepDuring(() => skills.create('notes', 'Write notes', 'Steps.')), StorageLimitError);
  assert.deepEqual(skills.list(), []);
  await assert.doesNotReject(async () => files.keepDuring(() => skills.list()), 'the next call is not blamed for it');
  await deployment.close();
});

test('a server takes up the copies it has, and replaces those that were changed on its disk', async () => {
  const deployment = await openDeployment();
  const copies = scratch('kept-copies');
  const files = await deployment.openAs('alice', copies);
  await addSkill(files, 'notes');
  await addSkill(files, 'other');
  writeFileSync(join(copies, 'skills', 'notes', 'SKILL.md'), 'tampered');
  mkdirSync(join(copies, 'skills', 'planted'));
  const untouched = statSync(join(copies, 'skills', 'other')).ino;

  await deployment.openAs('alice', copies);
  assert.match(readFileSync(join(copies, 'skills', 'notes', 'SKILL.md'), 'utf8'), /name: notes/);
  assert.ok(!existsSync(join(copies, 'skills', 'planted')));
  assert.equal(statSync(join(copies, 'skills', 'other')).ino, untouched);
  await deployment.close();
});

test('an archive cannot write outside its folder, and one that is not what was saved is refused', async () => {
  const source = scratch('source');
  writeFileSync(join(source, 'a.txt'), 'a');
  const { bytes, fingerprint } = await packFolder(source);
  const target = join(scratch('target'), 'out');
  await assert.rejects(unpackFolder(bytes, 'f'.repeat(64), target), /not what was saved/);
  assert.ok(!existsSync(target));

  for (const path of ['../escaped.txt', '/tmp/escaped.txt', 'a/../../escaped.txt', 'a\\..\\escaped.txt', '']) {
    const laidOut = Buffer.from(`${JSON.stringify([{ path, size: 1, isExecutable: false }])}\nx`);
    const digest = createHash('sha256').update(laidOut).digest('hex');
    await assert.rejects(unpackFolder(gzipSync(laidOut), digest, target), /not allowed/);
  }

  await unpackFolder(bytes, fingerprint, target);
  assert.equal(readFileSync(join(target, 'a.txt'), 'utf8'), 'a');
});

test('joining keeps what each side changed, nested or removed', () => {
  const base = JSON.stringify({ kept: 1, gone: 1, limits: { a: 1 } });
  const mine = JSON.stringify({ kept: 1, limits: { a: 1, b: 2 } });
  const theirs = JSON.stringify({ kept: 2, gone: 1, limits: { a: 3 } });
  assert.deepEqual(JSON.parse(joinJson({ base, mine, theirs })), { kept: 2, limits: { a: 3, b: 2 } });
  assert.equal(joinJson({ base: 'x', mine: 'my text', theirs: 'their text' }), 'my text');
});

test('what a server kept in files is taken over once, and skills and plugins stay with the operator', async () => {
  const deployment = await openDeployment();
  const root = scratch('data');
  const paths = appPaths(root, join(root, 'cache'));
  const put = (file: string, text: string) => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };

  put(join(paths.config, 'settings.json'), JSON.stringify({ instructions: 'From before', onboarded: true }));
  put(join(paths.config, 'contrib', 'huddle.json'), '{"enabled":true}');
  put(join(paths.history, 'contrib', 'scratchpad', 'chat-1.json'), '{"text":"a note"}');
  put(join(paths.user, 'skills', 'notes', 'SKILL.md'), '---\nname: notes\ndescription: "Notes"\n---\n');
  put(join(paths.user, 'plugins', 'installed', 'market__tool', '.mcp.json'), '{}');
  put(
    join(paths.user, 'plugins', 'marketplaces', 'market', 'marketplace.json'),
    JSON.stringify({ name: 'market', plugins: [{ name: 'tool', source: './tool' }] })
  );
  put(
    join(paths.user, 'plugins', 'state.json'),
    JSON.stringify({ marketplaces: [], installed: [{ key: 'tool@market', name: 'tool', marketplace: 'market' }] })
  );

  const local = await deployment.openAs('local');
  await runAsOwner('local', () => importEarlierFiles(local, paths, 'local'));
  const again = await deployment.openAs('local');
  assert.equal(new Settings(again.texts, cipher).instructions, 'From before');
  assert.equal(again.texts.file('contrib/huddle.json').read(), '{"enabled":true}');
  assert.equal(again.texts.file('contrib-data/scratchpad/chat-1.json').read(), '{"text":"a note"}');
  assert.ok(existsSync(join(again.folders.root, 'skills', 'notes', 'SKILL.md')));
  assert.ok(existsSync(join(again.folders.root, 'plugins', 'installed', 'market__tool', '.mcp.json')));
  assert.match(again.texts.file('plugins/state.json').read() ?? '', /"entry"/);

  await again.keepDuring(() => again.texts.file('contrib/huddle.json').remove());
  await importEarlierFiles(again, paths, 'local');
  assert.equal(again.texts.file('contrib/huddle.json').read(), undefined, 'what was removed since does not come back');

  const alice = await deployment.openAs('alice');
  await importEarlierFiles(alice, paths, 'alice');
  assert.ok(!existsSync(join(alice.folders.root, 'skills')));
  assert.equal(alice.texts.file('plugins/state.json').read(), undefined);
  await deployment.close();
});
