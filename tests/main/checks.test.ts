import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectChecks } from '../../src/main/checks/detect'
import { parseFailures, tailLines } from '../../src/main/checks/parse'
import { checkTools } from '../../src/main/agent/check-tools'
import { interruptFor } from '../../src/main/agent/permissions'

const dir = () => mkdtempSync(join(tmpdir(), 'checks-'))
const write = (root: string, file: string, text: string) => {
  mkdirSync(join(root, file, '..'), { recursive: true })
  writeFileSync(join(root, file), text)
}

test('a node project gets typecheck, lint and test from its scripts, with its package manager', () => {
  const d = dir()
  write(d, 'package.json', JSON.stringify({ scripts: { typecheck: 'tsc', lint: 'eslint .', test: 'vitest run', build: 'x' } }))
  write(d, 'pnpm-lock.yaml', '')
  assert.deepEqual(detectChecks(d), [{ name: 'typecheck', command: 'pnpm run typecheck' }, { name: 'lint', command: 'pnpm run lint' }, { name: 'test', command: 'pnpm run test' }])
})

test('the default npm test script is not a check', () => {
  const d = dir()
  write(d, 'package.json', JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }))
  assert.deepEqual(detectChecks(d), [])
})

test('python, rust and go projects are recognized', () => {
  const py = dir()
  write(py, 'pyproject.toml', '[tool.ruff]\n[tool.pytest.ini_options]\n')
  assert.deepEqual(detectChecks(py).map((c) => c.name), ['lint', 'test'])
  const rs = dir()
  write(rs, 'Cargo.toml', '')
  assert.deepEqual(detectChecks(rs).map((c) => c.command), ['cargo check --all-targets', 'cargo test'])
  const go = dir()
  write(go, 'go.mod', 'module x')
  assert.deepEqual(detectChecks(go).map((c) => c.command), ['go vet ./...', 'go test ./...'])
})

test('.pengy/checks.json replaces detection', () => {
  const d = dir()
  write(d, 'package.json', JSON.stringify({ scripts: { test: 'jest' } }))
  write(d, '.pengy/checks.json', JSON.stringify({ checks: [{ name: 'verify', command: 'make verify' }, { name: '', command: '' }, 7] }))
  assert.deepEqual(detectChecks(d), [{ name: 'verify', command: 'make verify' }])
})

test('failures are pulled out of the usual tools\' output', () => {
  const out = [
    'src/a.ts(10,5): error TS2322: Type string is not assignable to number.',
    'FAILED tests/test_x.py::test_a - AssertionError',
    '--- FAIL: TestThing (0.00s)',
    'error[E0308]: mismatched types',
    'noise line',
    'src/a.ts(10,5): error TS2322: Type string is not assignable to number.'
  ].join('\n')
  assert.deepEqual(parseFailures(out), ['src/a.ts(10,5): error TS2322: Type string is not assignable to number.', 'FAILED tests/test_x.py::test_a - AssertionError', '--- FAIL: TestThing (0.00s)', 'error[E0308]: mismatched types'])
  assert.deepEqual(parseFailures('src/b.ts\n  3:7  error  Unexpected any  no-explicit-any\n'), ['src/b.ts:3:7  error  Unexpected any  no-explicit-any'])
  assert.equal(tailLines('a\nb\nc', 2), 'b\nc')
})

function deps(results: Record<string, { code: number | null; output: string }>) {
  const ran: string[] = []
  return {
    ran,
    d: {
      sandboxManager: {
        execute: async (req: { command: string }) => {
          ran.push(req.command)
          const r = results[req.command] ?? { code: 0, output: '' }
          return { output: r.output, exitCode: r.code, truncated: false, sandboxed: true }
        }
      },
      getSandboxSettings: () => ({ enabled: true, network: false }),
      rootOf: () => null
    }
  }
}
const invoke = (t: unknown, input: unknown, workspace: string) => (t as { invoke: (i: unknown, c: unknown) => Promise<string> }).invoke(input, { configurable: { workspace } })

test('run_checks reports what passed and what failed', async () => {
  const d = dir()
  write(d, '.pengy/checks.json', JSON.stringify({ checks: [{ name: 'typecheck', command: 'tc' }, { name: 'test', command: 'tt' }] }))
  const { d: dp, ran } = deps({ tc: { code: 2, output: 'src/a.ts(1,1): error TS1005: ; expected.' }, tt: { code: 0, output: '' } })
  const out = await invoke(checkTools(dp)[0], {}, d)
  assert.deepEqual(ran, ['tc', 'tt'])
  assert.match(out, /^1 of 2 checks failed: ✖ typecheck \([\d.]+s, exit 2\), ✔ test/)
  assert.match(out, /--- typecheck: tc\nsrc\/a\.ts\(1,1\): error TS1005/)
})

test('run_checks runs a subset, says so when nothing matches, and when nothing is detected', async () => {
  const d = dir()
  write(d, '.pengy/checks.json', JSON.stringify({ checks: [{ name: 'test', command: 'tt' }] }))
  const { d: dp, ran } = deps({})
  assert.match(await invoke(checkTools(dp)[0], { only: ['test'] }, d), /^All 1 checks passed/)
  assert.deepEqual(ran, ['tt'])
  assert.match(await invoke(checkTools(dp)[0], { only: ['lint'] }, d), /No check named lint\. Available: test/)
  assert.match(await invoke(checkTools(dp)[0], {}, dir()), /^No checks found/)
})

test('an unrecognized failure shows the end of the output; a stop is reported as one', async () => {
  const d = dir()
  write(d, '.pengy/checks.json', JSON.stringify({ checks: [{ name: 'build', command: 'bb' }] }))
  const out = await invoke(checkTools(deps({ bb: { code: null, output: 'one\ntwo\nboom' } }).d)[0], {}, d)
  assert.match(out, /timed out or was stopped/)
  assert.match(out, /last lines of output\)\none\ntwo\nboom/)
})

test('run_checks waits for approval like a command', () => {
  assert.ok(interruptFor('ask').run_checks)
  assert.equal(typeof interruptFor('edits').run_checks.when, 'function')
  assert.equal(interruptFor('auto').run_checks, undefined)
})

test('maven and gradle projects are recognized, offline, using the wrapper when there is one', () => {
  const m = dir()
  write(m, 'pom.xml', '<project/>')
  assert.deepEqual(detectChecks(m), [{ name: 'test', command: 'mvn -B -o -q test' }])
  write(m, 'mvnw', '#!/bin/sh')
  assert.deepEqual(detectChecks(m), [{ name: 'test', command: './mvnw -B -o -q test' }])
  const g = dir()
  write(g, 'build.gradle.kts', '')
  assert.deepEqual(detectChecks(g), [{ name: 'test', command: 'gradle --offline --console=plain test' }])
  write(g, 'gradlew', '')
  assert.equal(detectChecks(g)[0].command, './gradlew --offline --console=plain test')
})

test('maven and gradle failures are picked out of the output', () => {
  const out = [
    '[INFO] Compiling 12 source files',
    '[ERROR] /w/src/main/java/a/B.java:[51,48] cannot find symbol',
    '[ERROR]   symbol:   method getEvidences()',
    '[ERROR] Tests run: 10, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 1.0 s <<< FAILURE!',
    '[ERROR] Failures: ',
    '[ERROR]   FooTest.bar:42 expected: <1> but was: <2>',
    '[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0',
    'FooTest > bar() FAILED'
  ].join('\n')
  const found = parseFailures(out)
  assert.ok(found.some((l) => l.includes('B.java:[51,48] cannot find symbol')))
  assert.ok(found.some((l) => l.includes('Failures: 1')))
  assert.ok(found.some((l) => l.includes('FooTest.bar:42')))
  assert.ok(found.some((l) => l === 'FooTest > bar() FAILED'))
  assert.ok(!found.some((l) => l.includes('Failures: 0')))
})
