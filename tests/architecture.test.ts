// Where the features live, and which code may know about them. A feature (huddle, side chats, sub-agents) keeps its code in its own
// folder; the core reaches it through one seam (RunHooks on the main side, the tab maps on the renderer side).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = join(import.meta.dirname, '..')
const files = (dir: string): string[] =>
  readdirSync(join(root, dir)).flatMap((n) => {
    const p = join(dir, n)
    return statSync(join(root, p)).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []
  })
const importsOf = (f: string) => [...readFileSync(join(root, f), 'utf8').matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
const offenders = (list: string[], bad: (spec: string) => boolean) => list.filter((f) => importsOf(f).some(bad)).map((f) => relative('.', f))

test('the run coordinator and the agent do not import the huddle: it joins through RunHooks', () => {
  const core = ['src/main/runs.ts', ...files('src/main/agent')]
  // shared/huddle (constants and types) is fine: only the main-process huddle folder is off limits.
  assert.deepEqual(offenders(core, (s) => /^\.\.?\/(\.\.\/)*huddle\//.test(s)), [])
})

// The Jobs tab lists sub-agents and workers, so it shows their sections.
test('only the tab maps of the right pane import the features that add tabs', () => {
  const pane = [...files('src/renderer/src/components/rightpane'), 'src/renderer/src/components/RightPane.tsx'].filter((f) => !/(tab-labels\.ts|TabBody\.tsx|JobsTab\.tsx)$/.test(f))
  assert.deepEqual(offenders(pane, (s) => /^@\/(huddle|side-chats|subagents)\//.test(s) || /\/(huddle|side-chats|subagents)\//.test(s)), [])
})

test('huddle code lives in huddle folders, not loose beside unrelated files', () => {
  const loose = ['src/main', 'src/shared', 'src/renderer/src'].flatMap((d) => readdirSync(join(root, d)).filter((n) => /^(huddle|hat)[-.]/.test(n)).map((n) => join(d, n)))
  assert.deepEqual(loose, [])
})
