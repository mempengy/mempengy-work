import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSeatbeltProfile, defaultDenyReadPaths, SeatbeltProvider } from '../../src/main/sandbox'

const policy = (workspace: string) => ({ workspace, network: false, denyReadPaths: [] as string[] })

test('the profile makes .git read-only after the workspace is made writable', () => {
  const p = buildSeatbeltProfile(policy('/work/app'), '/tmp/sb')
  const allow = p.indexOf('(allow file-write* (subpath "/work/app"))')
  const deny = p.indexOf('(deny file-write* (subpath "/work/app/.git"))')
  assert.ok(allow >= 0 && deny > allow, 'the deny must come later: the last matching rule wins')
  assert.ok(p.includes('(deny file-write* (regex #"^/work/app/(.*/)?\\.git(/|$)"))'), 'nested .git folders and a worktree\'s .git file too')
})

test('credential files of common tools are hidden from commands', () => {
  const h = homedir()
  const denied = defaultDenyReadPaths()
  for (const p of ['.ssh', '.aws', '.git-credentials', '.config/gh/hosts.yml', '.docker/config.json', '.config/gcloud', '.azure', '.cargo/credentials.toml']) assert.ok(denied.includes(join(h, p)), p)
})

test('a sandboxed command cannot change .git, but can change the rest of the workspace', { skip: !new SeatbeltProvider().isAvailable() }, async () => {
  // A folder name with characters that mean something in a regular expression.
  const ws = realpathSync(mkdtempSync(join(tmpdir(), 'seat.a+b(c)-')))
  mkdirSync(join(ws, '.git'))
  writeFileSync(join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  mkdirSync(join(ws, 'sub', '.git'), { recursive: true })
  writeFileSync(join(ws, 'sub', '.git', 'HEAD'), 'ref: x\n')
  const run = (command: string) => new SeatbeltProvider().execute({ command, cwd: ws, env: { PATH: '/usr/bin:/bin' }, timeoutSec: 20 }, policy(ws))

  const edit = await run('echo hacked > .git/HEAD')
  assert.notEqual(edit.exitCode, 0)
  assert.equal(readFileSync(join(ws, '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/main\n')
  assert.notEqual((await run('echo x > .git/hooks-pre-commit')).exitCode, 0)
  assert.notEqual((await run('rm -rf .git')).exitCode, 0)
  assert.ok(existsSync(join(ws, '.git', 'HEAD')))
  assert.notEqual((await run('echo x > sub/.git/HEAD')).exitCode, 0)

  assert.equal((await run('echo ok > file.txt && cat .git/HEAD')).exitCode, 0)
  assert.equal(readFileSync(join(ws, 'file.txt'), 'utf8'), 'ok\n')
  assert.equal((await run('mkdir .github && echo x > .github/w.yml && echo y > .gitignore')).exitCode, 0, 'names that only start with .git are fine')
})
