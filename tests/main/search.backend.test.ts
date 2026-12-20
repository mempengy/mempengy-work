import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeBackend } from '../../src/main/search/node'
import { bundledRipgrep, RipgrepBackend, ripgrepWorks, shape } from '../../src/main/search/ripgrep'
import { SearchService } from '../../src/main/search'

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'code-search-'))
  mkdirSync(join(dir, 'src'))
  mkdirSync(join(dir, 'node_modules'))
  mkdirSync(join(dir, '.git'))
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const alpha = 1\nexport function Beta() {}\n')
  writeFileSync(join(dir, 'src', 'b.md'), 'alpha in docs\n')
  writeFileSync(join(dir, 'node_modules', 'dep.js'), 'alpha dependency\n')
  writeFileSync(join(dir, '.git', 'config'), 'alpha git\n')
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n')
  writeFileSync(join(dir, 'ignored.txt'), 'alpha ignored\n')
  return dir
}

// The ripgrep that ships with the app, else one on the PATH.
const rgBin = bundledRipgrep() ?? 'rg'
const rg = await ripgrepWorks(rgBin)

for (const [name, make] of [['node', () => new NodeBackend()], ...(rg ? [['ripgrep', () => new RipgrepBackend(rgBin)] as const] : [])] as const) {
  test(`${name}: finds text, skips .git and node_modules, honors glob`, async () => {
    const root = project()
    const b = make()
    const all = await b.text(root, { pattern: 'alpha' })
    assert.deepEqual(all.text.split('\n').map((l) => l.split(':')[0]).sort(), name === 'node' ? ['ignored.txt', 'src/a.ts', 'src/b.md'] : ['src/a.ts', 'src/b.md'])
    const ts = await b.text(root, { pattern: 'alpha', glob: '*.ts' })
    assert.equal(ts.matches, 1)
    assert.match(ts.text, /^src\/a\.ts:1:/)
  })

  test(`${name}: regex, ignore case, fixed text, no match`, async () => {
    const root = project()
    const b = make()
    assert.equal((await b.text(root, { pattern: 'func\\w+ beta', ignoreCase: true })).matches, 1)
    assert.equal((await b.text(root, { pattern: 'a.b', fixed: true })).matches, 0)
    assert.equal((await b.text(root, { pattern: 'zzz' })).matches, 0)
  })

  test(`${name}: lists files by glob`, async () => {
    const root = project()
    const f = await make().files(root, { glob: '*.ts' })
    assert.deepEqual(f.files, ['src/a.ts'])
  })
}

test('a bad regular expression is an error, not an empty result', async () => {
  const root = project()
  await assert.rejects(new NodeBackend().text(root, { pattern: '(' }))
  if (rg) await assert.rejects(new RipgrepBackend(rgBin).text(root, { pattern: '(' }))
})

test('output is capped by matches and marked truncated', () => {
  const out = Array.from({ length: 10 }, (_, i) => `f.ts:${i + 1}:x`).join('\n')
  const r = shape(out, 3, 0)
  assert.equal(r.matches, 3)
  assert.equal(r.truncated, true)
})

test('the service falls back to the Node walk when no ripgrep runs', async () => {
  const s = new SearchService(() => ['/definitely/not/rg'])
  assert.equal((await s.backend()).name, 'node')
})

test('a ripgrep ships with the app on supported machines', () => {
  assert.ok(bundledRipgrep(), 'run npm install so @vscode/ripgrep-<platform> is present')
})
