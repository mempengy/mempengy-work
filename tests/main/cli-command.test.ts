// The `mempengy` command: the link Settings makes, and the script it points to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliCommand, type CliCommandOptions } from '@mempengy/core/cli-command';
import { fromRoot, packagePath } from '../support/repo-paths';

const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'pengy-cli-')));

function command(overrides: Partial<CliCommandOptions> = {}) {
  const root = scratch();
  const link = join(root, 'bin', 'mempengy');
  const source = '/Applications/Mempengy Work.app/Contents/Resources/bin/mempengy';

  return { link, source, cli: new CliCommand({ source, link, platform: 'darwin', isPackaged: true, ...overrides }) };
}

test('install makes the link, and uninstall removes it', async () => {
  const { cli, link, source } = command();
  assert.equal(cli.status().state, 'missing');
  const installedResult = await cli.install();
  assert.equal(installedResult.state, 'installed');
  assert.equal(readlinkSync(link), source);
  const missingResult = await cli.uninstall();
  assert.equal(missingResult.state, 'missing');
});

test('a link to something else is replaced only by install', async () => {
  const { cli, link, source } = command();
  mkdirSync(join(link, '..'), { recursive: true });
  symlinkSync('/somewhere/else', link);
  assert.equal(cli.status().state, 'elsewhere');
  await cli.uninstall();
  assert.equal(readlinkSync(link), '/somewhere/else');
  await cli.install();
  assert.equal(readlinkSync(link), source);
});

test('a file in the way is never overwritten', async () => {
  const { cli, link } = command();
  mkdirSync(join(link, '..'), { recursive: true });
  writeFileSync(link, 'mine');
  const blockedResult = await cli.install();
  assert.equal(blockedResult.state, 'blocked');
  await cli.uninstall();
  assert.equal(readFileSync(link, 'utf8'), 'mine');
  assert.ok(lstatSync(link).isFile());
});

test('it cannot be installed from a development build, a disk image or a quarantined copy', async () => {
  for (const overrides of [{ isPackaged: false }, { source: '/Volumes/Mempengy Work/x' }, { source: '/private/var/AppTranslocation/A/x' }]) {
    const { cli, link } = command(overrides);
    const unavailableResult = await cli.install();
    assert.equal(unavailableResult.state, 'unavailable');
    assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined);
  }

  assert.equal(command({ platform: 'linux' }).cli.status().state, 'unsupported');
});

test('the password is asked for only when the folder refuses the user', { skip: process.getuid?.() === 0 }, async () => {
  const root = scratch();
  const asked: string[][] = [];
  chmodSync(root, 0o500);
  const { cli, source } = command({
    link: join(root, 'mempengy'),
    runAsAdmin: async (_script, args) => void asked.push(args)
  });
  await cli.install();
  assert.deepEqual(asked, [[source, join(root, 'mempengy')]]);
  chmodSync(root, 0o700);
});

/** A copy of the script inside a stand-in app, with an `open` that only says what it was given. */
function installedScript() {
  const root = scratch();
  const app = join(root, 'Mempengy Work.app');
  const bin = join(app, 'Contents', 'Resources', 'bin');
  mkdirSync(bin, { recursive: true });
  copyFileSync(fromRoot(`${packagePath('desktop')}/build/bin/mempengy`), join(bin, 'mempengy'));
  chmodSync(join(bin, 'mempengy'), 0o755);
  const tools = join(root, 'tools');
  mkdirSync(tools);
  writeFileSync(join(tools, 'open'), '#!/bin/sh\nprintf \'%s\\n\' "$@"\n', { mode: 0o755 });
  // Run through a link, as from the PATH.
  const link = join(root, 'mempengy');
  symlinkSync(join(bin, 'mempengy'), link);
  const env = { ...process.env, PATH: `${tools}:${process.env['PATH']}` };

  return { root, app, link, env };
}

test('the script opens the current folder, or the one given, with its own app', () => {
  const { root, app, link, env } = installedScript();
  const folder = join(root, 'my project');
  mkdirSync(folder);
  symlinkSync(folder, join(root, 'shortcut'));
  const run = (args: string[], cwd: string) => execFileSync(link, args, { cwd, env, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(run([], folder), ['-a', app, folder]);
  assert.deepEqual(run(['my project'], root), ['-a', app, folder]);
  assert.deepEqual(run(['shortcut'], root), ['-a', app, folder]);
});

test('the script refuses what it cannot open', () => {
  const { root, link, env } = installedScript();
  writeFileSync(join(root, 'file'), '');
  for (const args of [['nowhere'], ['file'], ['--wait'], ['.', '.']]) {
    const result = spawnSync(link, args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /^mempengy: /);
    assert.equal(result.stdout, '');
  }
});
