import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSeatbeltProfile, defaultDenyReadPaths, SeatbeltProvider } from '@mempengy/core/sandbox';
import { appPaths } from '@mempengy/core/paths';

const policy = (workspace: string) => ({ workspace, network: false, denyReadPaths: [] as string[] });

test('the profile makes .git read-only after the workspace is made writable', () => {
  const prompt = buildSeatbeltProfile(policy('/work/app'), '/tmp/sb');
  const allow = prompt.indexOf('(allow file-write* (subpath "/work/app"))');
  const deny = prompt.indexOf('(deny file-write* (subpath "/work/app/.git"))');
  assert.ok(allow >= 0 && deny > allow, 'the deny must come later: the last matching rule wins');
  assert.ok(prompt.includes('(deny file-write* (regex #"^/work/app/(.*/)?\\.git(/|$)"))'), "nested .git folders and a worktree's .git file too");
});

test('credential files of common tools are hidden from commands', () => {
  const home = homedir();
  const denied = defaultDenyReadPaths();
  for (const path of [
    '.ssh',
    '.aws',
    '.git-credentials',
    '.config/gh/hosts.yml',
    '.docker/config.json',
    '.config/gcloud',
    '.azure',
    '.cargo/credentials.toml'
  ]) {
    assert.ok(denied.includes(join(home, path)), path);
  }
});

test('a sandboxed command cannot change .git, but can change the rest of the workspace', { skip: !new SeatbeltProvider().isAvailable() }, async () => {
  // A folder name with characters that mean something in a regular expression.
  const ws = realpathSync(mkdtempSync(join(tmpdir(), 'seat.a+b(c)-')));
  mkdirSync(join(ws, '.git'));
  writeFileSync(join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(ws, 'sub', '.git'), { recursive: true });
  writeFileSync(join(ws, 'sub', '.git', 'HEAD'), 'ref: x\n');
  const run = (command: string) => new SeatbeltProvider().execute({ command, cwd: ws, env: { PATH: '/usr/bin:/bin' }, timeoutSec: 20 }, policy(ws));

  const edit = await run('echo hacked > .git/HEAD');
  assert.notEqual(edit.exitCode, 0);
  assert.equal(readFileSync(join(ws, '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/main\n');
  const hookWrite = await run('echo x > .git/hooks-pre-commit');
  assert.notEqual(hookWrite.exitCode, 0);
  const gitRemoval = await run('rm -rf .git');
  assert.notEqual(gitRemoval.exitCode, 0);
  assert.ok(existsSync(join(ws, '.git', 'HEAD')));
  const nestedWrite = await run('echo x > sub/.git/HEAD');
  assert.notEqual(nestedWrite.exitCode, 0);

  const plainWrite = await run('echo ok > file.txt && cat .git/HEAD');
  assert.equal(plainWrite.exitCode, 0);
  assert.equal(readFileSync(join(ws, 'file.txt'), 'utf8'), 'ok\n');
  const lookalikeWrite = await run('mkdir .github && echo x > .github/w.yml && echo y > .gitignore');
  assert.equal(lookalikeWrite.exitCode, 0, 'names that only start with .git are fine');
});

test(
  'the app layout: a command reads and writes its workspace and reads the skills copy, and nothing private',
  { skip: !new SeatbeltProvider().isAvailable() },
  async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-sb-ws-')));
    const paths = appPaths(join(base, 'app'), join(base, 'cache'));
    const ws = join(paths.workspaces, 'scratch', 't1');
    for (const dir of [paths.history, paths.config, paths.skillsMirror, ws]) {
      mkdirSync(dir, { recursive: true });
    }

    writeFileSync(paths.db, 'secret');
    writeFileSync(join(paths.config, 'secrets.json'), 'secret');
    writeFileSync(join(paths.skillsMirror, 'SKILL.md'), 'skill');

    const run = (command: string) =>
      new SeatbeltProvider().execute(
        { command, cwd: ws, env: { PATH: '/usr/bin:/bin' }, timeoutSec: 20 },
        { workspace: ws, network: false, denyReadPaths: [paths.private] }
      );

    const ok = await run(`pwd && ls && echo hi > note.txt && cat "${join(paths.skillsMirror, 'SKILL.md')}"`);
    assert.equal(ok.exitCode, 0, ok.output);
    assert.equal(readFileSync(join(ws, 'note.txt'), 'utf8'), 'hi\n');

    for (const file of [paths.db, join(paths.config, 'secrets.json')]) {
      const denied = await run(`cat "${file}"`);
      assert.notEqual(denied.exitCode, 0, file);
    }

    const mirrorWrite = await run(`echo x > "${join(paths.skillsMirror, 'SKILL.md')}"`);
    assert.notEqual(mirrorWrite.exitCode, 0, 'the skills copy is read-only');
  }
);

test('a unix socket in the sandbox temp dir may be bound even with the network denied', () => {
  const profile = buildSeatbeltProfile(policy('/work/app'), '/tmp/sb');
  assert.ok(profile.includes('(allow network-bind (local unix-socket (subpath "/tmp/sb")))'));
  assert.ok(profile.indexOf('(deny network*)') < profile.indexOf('(allow network-bind (local unix-socket'), 'the allow comes after the deny');
});
