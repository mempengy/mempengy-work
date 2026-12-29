/** What a Hub user can make the server itself do: run a program, or open its own files and other people's. Nothing. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALICE_MARK, mentionsAlice, ownerIdOf, pick, TwoUsers, type User } from '../support/two-users';

let server: TwoUsers;
before(async () => {
  server = await TwoUsers.start();
});
after(() => server.close());

interface Tree {
  workspaces: { id: string }[];
  projects: { id: string; folderPath: string | null }[];
}

const treeOf = (user: User) => server.call<Tree>(user, 'workspaces:list');

async function makeProject(user: User, folder: string | null, mode: 'work' | 'code' = 'work') {
  const tree = await treeOf(user);
  const workspaceId = tree.workspaces[0]?.id ?? (await pick(server.call<{ createdId: string }>(user, 'workspaces:create', `${user} workspace`), 'createdId'));

  return server.attempt(user, 'projects:create', workspaceId, `${user} project`, '', folder, mode);
}

async function folderOfNewProject(user: User): Promise<{ projectId: string; folder: string }> {
  const outcome = await makeProject(user, null);
  assert.ok(outcome.isOk);
  const { createdId } = outcome.value as { createdId: string };
  const { projects } = await treeOf(user);
  const folder = projects.find((project) => project.id === createdId)?.folderPath;
  assert.ok(folder);

  return { projectId: createdId, folder };
}

const isAccepted = (outcome: Promise<{ isOk: boolean }>) => pick(outcome, 'isOk');

const configDirOf = (user: User) => join(server.dataDir, 'private', 'config', 'users', createHash('sha256').update(ownerIdOf(user)).digest('hex').slice(0, 32));

test('a Hub user cannot add a connector that is a command', async () => {
  const proof = join(server.folder, 'ran-by-bob');
  const outcome = await server.attempt('bob', 'mcp:add', 'program', { target: `touch ${proof}`, secrets: [] });
  assert.equal(outcome.isOk, false);
  assert.match((outcome as { error: string }).error, /does not run connector commands/);
  assert.deepEqual(await server.call('bob', 'mcp:configured'), []);
  assert.equal(existsSync(proof), false);
});

test('a command that a Hub user saved before it was refused is not run', async () => {
  const proof = join(server.folder, 'ran-from-the-file');
  mkdirSync(configDirOf('bob'), { recursive: true });
  writeFileSync(join(configDirOf('bob'), 'mcp.json'), JSON.stringify({ mcpServers: { earlier: { command: 'touch', args: [proof] } } }));
  await server.call('bob', 'mcp:reload');
  const [connector] = await server.call<{ name: string; ok: boolean; error: string }[]>('bob', 'mcp:list');
  assert.equal(connector.name, 'earlier');
  assert.equal(connector.ok, false);
  assert.match(connector.error, /does not run connector commands/);
  assert.equal(existsSync(proof), false);
  await server.call('bob', 'mcp:remove', 'earlier');
});

test('the operator, on the machine as before, can add one', async () => {
  const proof = join(server.folder, 'ran-by-local');
  await server.attempt('local', 'mcp:add', 'program', { target: `touch ${proof}`, secrets: [] });
  assert.ok(existsSync(proof));
  await server.call('local', 'mcp:remove', 'program');
});

test('a Hub user cannot make a project on the server’s folders or another user’s', async () => {
  const alice = await folderOfNewProject('alice');
  for (const folder of [server.dataDir, join(server.dataDir, 'private'), '/', '/etc', alice.folder, join(alice.folder, 'not-there')]) {
    for (const mode of ['work', 'code'] as const) {
      const outcome = await makeProject('bob', folder, mode);
      assert.equal(outcome.isOk, false, `${mode} project on ${folder}`);
      assert.match((outcome as { error: string }).error, /not a folder you can use/);
    }
  }

  const { projectId, folder } = await folderOfNewProject('bob');
  assert.equal(await isAccepted(server.attempt('bob', 'projects:update', projectId, { folderPath: alice.folder })), false);
  assert.equal(await isAccepted(server.attempt('bob', 'projects:update', projectId, { extraFolders: [alice.folder] })), false);
  // Their own folder works, and so does a folder inside it.
  mkdirSync(join(folder, 'inside'));
  assert.ok(await isAccepted(makeProject('bob', join(folder, 'inside'), 'code')));
});

test('the operator can still make a project on any folder', async () => {
  const folder = mkdtempSync(join(server.folder, 'linked-'));
  assert.ok(await isAccepted(makeProject('local', folder, 'code')));
});

test('opening a folder in the window does not open the server’s files', async () => {
  const alice = await folderOfNewProject('alice');
  writeFileSync(join(alice.folder, `${ALICE_MARK}.txt`), ALICE_MARK);
  mkdirSync(join(alice.folder, '.pengy', 'skills', 'hers'), { recursive: true });
  writeFileSync(join(alice.folder, '.pengy', 'skills', 'hers', 'SKILL.md'), `---\nname: hers\ndescription: ${ALICE_MARK}\n---\n`);
  await server.call('bob', 'workspace:set', alice.folder);
  assert.deepEqual(await server.call('bob', 'files:tree'), []);
  for (const [channel, ...args] of [
    ['files:read', `${ALICE_MARK}.txt`],
    ['files:upload', 'planted.txt', new Uint8Array([1])],
    ['files:delete', `${ALICE_MARK}.txt`],
    ['skills:create', 'planted', 'A skill', 'Body', 'project'],
    ['skills:remove', 'project:hers']
  ] as [string, ...unknown[]][]) {
    assert.equal(await isAccepted(server.attempt('bob', channel, ...args)), false, channel);
  }

  assert.equal(mentionsAlice(await server.call('bob', 'skills:list')), false);
  assert.equal(existsSync(join(alice.folder, 'planted.txt')), false);
  assert.ok(existsSync(join(alice.folder, '.pengy', 'skills', 'hers')));
  await server.call('alice', 'workspace:set', alice.folder);
  assert.equal(mentionsAlice(await server.call('alice', 'files:tree')), true, 'her own folder opens for her');
});

test('code review does not open another user’s repository', async () => {
  const { folder } = await folderOfNewProject('alice');
  execFileSync('git', ['init', '-b', `${ALICE_MARK}-branch`], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'first'], { cwd: folder });
  for (const [method, input] of [
    ['listGitRefs', folder],
    ['detectRemote', folder],
    ['loadGitDiff', { repoPath: folder, baseRef: 'HEAD', headRef: '__WORKING_TREE__' }]
  ] as const) {
    const outcome = await server.attempt('bob', `contrib:code-review:${method}`, input);
    assert.equal(outcome.isOk, false, method);
    assert.match((outcome as { error: string }).error, /not one of yours/);
  }

  assert.ok(await isAccepted(server.attempt('alice', 'contrib:code-review:listGitRefs', folder)));
});

test('project instructions are not read or written at a path that is the user’s only on their own computer', async () => {
  const { projectId, folder } = await folderOfNewProject('bob');
  await server.call('bob', 'instructions:saveProject', 'Bob’s own', { kind: 'project', projectId });
  assert.match(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), /Bob’s own/);
  const threadId = await server.createThread('bob', 'A chat', projectId);
  await server.runJobOnOwnComputer('bob', threadId, 'connected', 'by-itself');
  // From here on Bob's projects are on his computer: the same paths here are not his to name.
  for (const channel of ['instructions:project', 'instructions:draft']) {
    const outcome = await server.attempt('bob', channel, ...(channel === 'instructions:draft' ? [threadId, 'shared'] : [{ kind: 'project', projectId }]));
    assert.equal(outcome.isOk, false, channel);
  }

  assert.equal(await isAccepted(server.attempt('bob', 'instructions:saveProject', 'planted', { kind: 'project', projectId })), false);
  assert.doesNotMatch(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), /planted/);
});
