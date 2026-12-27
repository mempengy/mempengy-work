import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exec } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ToolMessage } from 'langchain';
import { describeDiagnostics, pickPython, pickTsc } from '@mempengy/core/diagnostics';
import { diagnosticsPlan } from '@mempengy/core/diagnostics/plan';
import { diagnosticsMiddleware } from '@mempengy/core/agent/diagnostics-middleware';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

const project = () => {
  const dir = mkdtempSync(join(tmpdir(), 'diag-'));
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler' }, include: ['src'] })
  );
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/a.ts'), 'export const n: number = 1\n');
  writeFileSync(join(dir, 'src/b.ts'), 'export const s: string = 2\n');
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(resolve('node_modules/.bin'), join(dir, 'node_modules/.bin'));
  symlinkSync(resolve('node_modules/typescript'), join(dir, 'node_modules/typescript'));

  return dir;
};

test('a plan exists for TypeScript with a local tsc, and Python; nothing for other files', () => {
  const dir = project();
  assert.match(diagnosticsPlan(dir, '/src/a.ts')!.command, /^node_modules\/\.bin\/tsc --noEmit --pretty false -p 'tsconfig\.json'$/);
  assert.equal(diagnosticsPlan(dir, 'README.md'), null);
  assert.match(diagnosticsPlan(dir, 'x/y.py')!.command, /py_compile 'x\/y\.py'/);
  assert.equal(diagnosticsPlan(mkdtempSync(join(tmpdir(), 'bare-')), 'a.ts'), null, 'no tsconfig, no tsc');
});

test('tsc output is cut down to the edited file, and the rest is counted', () => {
  const out = [
    "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
    '  Detail line.',
    "src/b.ts(1,1): error TS1005: ';' expected.",
    'src/b.ts(2,1): error TS1005: x'
  ].join('\n');
  const result = pickTsc(out, 'src/a.ts');
  assert.deepEqual(result.lines, ["src/a.ts:3:5 TS2322 Type 'string' is not assignable to type 'number'.", '  Detail line.']);
  assert.equal(result.elsewhere, 2);
  const plan = diagnosticsPlan(project(), 'src/a.ts')!;
  assert.match(describeDiagnostics(plan, out, 'src/a.ts')!, /1 problem in src\/a\.ts[\s\S]*2 more problems in other files/);
  assert.equal(describeDiagnostics(plan, '', 'src/a.ts'), null);
  assert.match(describeDiagnostics(plan, out, 'src/zzz.ts')!, /no problems in src\/zzz\.ts/);
});

test('a python syntax error is reported with its line', () => {
  const out = '  File "m.py", line 3\n    def (:\n        ^\nSyntaxError: invalid syntax\n';
  assert.deepEqual(pickPython(out, 'm.py').lines, ['m.py:3 SyntaxError: invalid syntax']);
});

const sandbox = {
  execute: (req: { command: string; cwd: string }) =>
    new Promise<{ exitCode: number | string; output: string }>((done) =>
      exec(req.command, { cwd: req.cwd }, (err, stdout, stderr) => done({ exitCode: err ? (err.code ?? 1) : 0, output: stdout + stderr }))
    )
};
const call = (name: string, args: object, dir: string) =>
  ({ toolCall: { id: 'c', name, args }, tool: undefined, state: {}, runtime: { configurable: { workspace: dir, thread_id: 'T' } } }) as never;
const ok = async () => new ToolMessage({ content: 'Updated file /src/b.ts', tool_call_id: 'c', name: 'edit_file' });

test("after an edit the real tsc runs and the edited file's errors are appended", async () => {
  const dir = project();
  const mw = diagnosticsMiddleware({
    exec: sandbox as never,
    getSandboxSettings: () => ({ enabled: true, network: false }) as never,
    allowed: () => true
  }) as unknown as Middleware;
  const bad = await mw.wrapToolCall(call('edit_file', { file_path: '/src/b.ts' }, dir), ok);
  assert.match(String(bad.content), /Updated file[\s\S]*\[tsc: 1 problem in src\/b\.ts\nsrc\/b\.ts:1:14 TS2322/);
  const clean = await mw.wrapToolCall(call('edit_file', { file_path: '/src/a.ts' }, dir), ok);
  assert.match(String(clean.content), /no problems in src\/a\.ts[\s\S]*1 more problem in other files/);
});

test('no check runs when the chat may not run commands unasked, the sandbox is off, or the edit failed', async () => {
  const dir = project();
  let ran = 0;
  const spy = {
    execute: async () => {
      ran++;

      return { exitCode: 0, output: '' };
    }
  };
  const make = (allowed: boolean, enabled = true) =>
    diagnosticsMiddleware({
      exec: spy as never,
      getSandboxSettings: () => ({ enabled, network: false }) as never,
      allowed: () => allowed
    }) as unknown as Middleware;
  await make(false).wrapToolCall(call('edit_file', { file_path: 'src/a.ts' }, dir), ok);
  await make(true, false).wrapToolCall(call('edit_file', { file_path: 'src/a.ts' }, dir), ok);
  await make(true).wrapToolCall(call('read_file', { file_path: 'src/a.ts' }, dir), ok);
  await make(true).wrapToolCall(
    call('edit_file', { file_path: 'src/a.ts' }, dir),
    async () => new ToolMessage({ content: 'Error: nope', tool_call_id: 'c', status: 'error' })
  );
  assert.equal(ran, 0);
  await make(true).wrapToolCall(call('edit_file', { file_path: 'src/a.ts' }, dir), ok);
  assert.equal(ran, 1);
});

test('parallel edits in the same workspace coalesce into a single diagnostic run', async () => {
  const dir = project();
  let ran = 0;
  const spy = {
    execute: () =>
      new Promise((done) => {
        ran++;
        setTimeout(() => done({ exitCode: 1, output: "src/b.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'." }), 25);
      })
  };
  const mw = diagnosticsMiddleware({
    exec: spy as never,
    getSandboxSettings: () => ({ enabled: true, network: false }) as never,
    allowed: () => true
  }) as unknown as Middleware;
  const [r1, r2] = await Promise.all([
    mw.wrapToolCall(call('edit_file', { file_path: '/src/a.ts' }, dir), ok),
    mw.wrapToolCall(call('edit_file', { file_path: '/src/b.ts' }, dir), ok)
  ]);
  assert.equal(ran, 1);
  assert.match(String(r1.content), /no problems in src\/a\.ts/);
  assert.match(String(r2.content), /1 problem in src\/b\.ts/);
});

test('JSON, plain JS, and shell files get instant syntax diagnostics', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'diag-syntax-'));
  writeFileSync(join(dir, 'bad.json'), '{"a": 1,}\n');
  writeFileSync(join(dir, 'ok.json'), '{"a": 1}\n');
  writeFileSync(join(dir, 'bad.js'), 'function broken( {\n}\n');
  writeFileSync(join(dir, 'ok.js'), 'function fine() { return 1 }\n');
  writeFileSync(join(dir, 'bad.sh'), 'if [ 1 -eq 1 ]; then\n  echo hi\n');
  const mw = diagnosticsMiddleware({
    exec: sandbox as never,
    getSandboxSettings: () => ({ enabled: true, network: false }) as never,
    allowed: () => true
  }) as unknown as Middleware;

  const badJson = await mw.wrapToolCall(call('edit_file', { file_path: '/bad.json' }, dir), ok);
  assert.match(String(badJson.content), /\[json: syntax error in bad\.json/);
  const okJson = await mw.wrapToolCall(call('edit_file', { file_path: '/ok.json' }, dir), ok);
  assert.doesNotMatch(String(okJson.content), /\[json:/);

  const badJs = await mw.wrapToolCall(call('edit_file', { file_path: '/bad.js' }, dir), ok);
  assert.match(String(badJs.content), /\[node: 1 problem in bad\.js[\s\S]*SyntaxError/);
  const okJs = await mw.wrapToolCall(call('edit_file', { file_path: '/ok.js' }, dir), ok);
  assert.doesNotMatch(String(okJs.content), /\[node:/);

  const badSh = await mw.wrapToolCall(call('edit_file', { file_path: '/bad.sh' }, dir), ok);
  assert.match(String(badSh.content), /\[sh: 1 problem in bad\.sh/);
});
