import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LspClient, type LspTransport } from '../../src/main/lsp/client';
import { LspService, findSymbol } from '../../src/main/lsp/service';
import { serverCommand } from '../../src/main/lsp/servers';
import { SandboxManager, scrubbedEnv } from '../../src/main/sandbox';

const frame = (o: object) => {
  const b = JSON.stringify(o);

  return Buffer.from(`Content-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}`);
};

/** A server that answers from a script, so the client can be tested without a real one. */
function fake() {
  const sent: any[] = [];
  let push: (c: Buffer) => void = () => {};
  let close: () => void = () => {};
  const t: LspTransport = {
    write: (s) => {
      sent.push(JSON.parse(s.slice(s.indexOf('\r\n\r\n') + 4)));
    },
    onData: (cb) => (push = cb),
    onClose: (cb) => (close = cb),
    kill: () => close()
  };

  return { t, sent, push: (o: object) => push(frame(o)), raw: (b: Buffer) => push(b), stop: () => close() };
}

test('a response is matched to its request, even when it arrives in pieces and with another message glued on', async () => {
  const f = fake();
  const c = new LspClient(f.t);
  const p = c.request('x/y', { a: 1 });
  assert.equal(f.sent[0].method, 'x/y');
  const msg = Buffer.concat([
    frame({ jsonrpc: '2.0', method: 'window/logMessage', params: {} }),
    frame({ jsonrpc: '2.0', id: f.sent[0].id, result: { ok: true } })
  ]);
  f.raw(msg.subarray(0, 20));
  f.raw(msg.subarray(20));
  assert.deepEqual(await p, { ok: true });
});

test('requests from the server are answered, and an error response rejects', async () => {
  const f = fake();
  const c = new LspClient(f.t);
  f.push({ jsonrpc: '2.0', id: 99, method: 'client/registerCapability', params: {} });
  assert.deepEqual(f.sent.at(-1), { jsonrpc: '2.0', id: 99, result: null });
  const p = c.request('bad', {});
  f.push({ jsonrpc: '2.0', id: f.sent.at(-1).id, error: { message: 'nope' } });
  await assert.rejects(p, /nope/);
});

test('a request times out, and every waiting request fails when the server stops', async () => {
  const f = fake();
  const c = new LspClient(f.t);
  await assert.rejects(c.request('slow', {}, 20), /did not answer slow/);
  const p = c.request('hang', {});
  f.stop();
  await assert.rejects(p, /stopped/);
  await assert.rejects(c.request('after', {}), /stopped/);
});

test('a symbol is found as a whole word, on the given line or the first one', () => {
  const text = 'const fooBar = 1\nfoo(fooBar)\nlet foo = 2';
  assert.deepEqual(findSymbol(text, 'foo'), { line: 1, character: 0 });
  assert.deepEqual(findSymbol(text, 'foo', 3), { line: 2, character: 4 });
  assert.equal(findSymbol(text, 'foo', 1), null);
  assert.deepEqual(findSymbol(text, 'fooBar', 2), { line: 1, character: 4 });
  assert.equal(findSymbol(text, 'missing'), null);
});

const hasServer = !!serverCommand('ts', process.cwd());
test('a real TypeScript server finds symbols, definitions and references', { skip: !hasServer, timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lsp-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler' }, include: ['src'] })
  );
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(
    join(root, 'src/greet.ts'),
    'export function greet(name: string) {\n  return `hi ${name}`\n}\nexport class Greeter {\n  run() {\n    return greet("a")\n  }\n}\n'
  );
  writeFileSync(join(root, 'src/main.ts'), 'import { greet, Greeter } from "./greet"\nconsole.log(greet("x"), new Greeter().run())\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  const sandbox = new SandboxManager();
  const svc = new LspService({
    spawn: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { enabled: false, network: false })
  });
  try {
    const outline = await svc.symbols(root, { path: 'src/greet.ts' });
    assert.ok(Array.isArray(outline));
    assert.deepEqual(
      (outline as any[]).map((x) => x.name.trim()),
      ['greet', 'Greeter', 'run']
    );
    assert.equal((outline as any[])[2].name, '  run');
    const found = await svc.symbols(root, { query: 'Greeter' });
    assert.ok(Array.isArray(found) && found.some((x) => x.path === 'src/greet.ts' && x.name === 'Greeter'), JSON.stringify(found));
    const def = await svc.locate(root, 'definition', { symbol: 'greet', path: 'src/main.ts', line: 2 });
    assert.ok(Array.isArray(def) && def[0].path === 'src/greet.ts' && def[0].line === 1, JSON.stringify(def));
    const refs = await svc.locate(root, 'references', { symbol: 'greet', path: 'src/greet.ts', line: 1 });
    assert.ok(Array.isArray(refs));
    assert.deepEqual((refs as any[]).map((x) => `${x.path}:${x.line}`).sort(), ['src/greet.ts:1', 'src/greet.ts:6', 'src/main.ts:1', 'src/main.ts:2']);
    // An edit on disk is seen by the next question.
    writeFileSync(join(root, 'src/main.ts'), 'import { greet } from "./greet"\n\n\nconsole.log(greet("x"))\n');
    const after = await svc.locate(root, 'references', { symbol: 'greet', path: 'src/greet.ts', line: 1 });
    assert.deepEqual((after as any[]).map((x) => `${x.path}:${x.line}`).sort(), ['src/greet.ts:1', 'src/greet.ts:6', 'src/main.ts:1', 'src/main.ts:4']);
    assert.match(String(await svc.locate(root, 'definition', { symbol: 'nope', path: 'src/main.ts' })), /was not found/);
  } finally {
    svc.dispose();
  }
});
