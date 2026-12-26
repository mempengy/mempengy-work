import { localFeatureDatabases } from '../../src/main/persistence/sqlite-features';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFeatureHost } from '../../src/main/contrib-host/host';
import { lspMain } from '../../contrib/lsp/main';
import { LspClient, type LspTransport } from '../../contrib/lsp/client';
import { LspService, findSymbol } from '../../contrib/lsp/service';
import { serverCommand } from '../../contrib/lsp/servers';
import { SandboxManager, scrubbedEnv } from '../../src/main/sandbox';
import { TOOLS } from '../../src/shared/policy';

type Symbolish = { name: string };
type Reference = { path: string; line: number };

const frame = (payload: object) => {
  const body = JSON.stringify(payload);

  return Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};

/** A server that answers from a script, so the client can be tested without a real one. */
function fake() {
  const sent: { id?: number; method?: string; params?: unknown; result?: unknown; error?: unknown }[] = [];
  let push: (chunk: Buffer) => void = () => {};
  let close: () => void = () => {};
  const transport: LspTransport = {
    write: (rawMessage) => {
      sent.push(JSON.parse(rawMessage.slice(rawMessage.indexOf('\r\n\r\n') + 4)));
    },
    onData: (cb) => (push = cb),
    onClose: (cb) => (close = cb),
    kill: () => close()
  };

  return { t: transport, sent, push: (payload: object) => push(frame(payload)), raw: (bytes: Buffer) => push(bytes), stop: () => close() };
}

test('a response is matched to its request, even when it arrives in pieces and with another message glued on', async () => {
  const server = fake();
  const client = new LspClient(server.t);
  const pending = client.request('x/y', { a: 1 });
  assert.equal(server.sent[0].method, 'x/y');
  const msg = Buffer.concat([
    frame({ jsonrpc: '2.0', method: 'window/logMessage', params: {} }),
    frame({ jsonrpc: '2.0', id: server.sent[0].id, result: { ok: true } })
  ]);
  server.raw(msg.subarray(0, 20));
  server.raw(msg.subarray(20));
  assert.deepEqual(await pending, { ok: true });
});

test('requests from the server are answered, and an error response rejects', async () => {
  const server = fake();
  const client = new LspClient(server.t);
  server.push({ jsonrpc: '2.0', id: 99, method: 'client/registerCapability', params: {} });
  assert.deepEqual(server.sent.at(-1), { jsonrpc: '2.0', id: 99, result: null });
  const pending = client.request('bad', {});
  server.push({ jsonrpc: '2.0', id: server.sent.at(-1)!.id, error: { message: 'nope' } });
  await assert.rejects(pending, /nope/);
});

test('a request times out, and every waiting request fails when the server stops', async () => {
  const server = fake();
  const client = new LspClient(server.t);
  await assert.rejects(client.request('slow', {}, 20), /did not answer slow/);
  const pending = client.request('hang', {});
  server.stop();
  await assert.rejects(pending, /stopped/);
  await assert.rejects(client.request('after', {}), /stopped/);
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
      (outline as Symbolish[]).map((symbol) => symbol.name.trim()),
      ['greet', 'Greeter', 'run']
    );
    assert.equal((outline as Symbolish[])[2].name, '  run');
    const found = await svc.symbols(root, { query: 'Greeter' });
    assert.ok(Array.isArray(found) && found.some((symbol) => symbol.path === 'src/greet.ts' && symbol.name === 'Greeter'), JSON.stringify(found));
    const def = await svc.locate(root, 'definition', { symbol: 'greet', path: 'src/main.ts', line: 2 });
    assert.ok(Array.isArray(def) && def[0].path === 'src/greet.ts' && def[0].line === 1, JSON.stringify(def));
    const refs = await svc.locate(root, 'references', { symbol: 'greet', path: 'src/greet.ts', line: 1 });
    assert.ok(Array.isArray(refs));
    assert.deepEqual((refs as Reference[]).map((reference) => `${reference.path}:${reference.line}`).sort(), [
      'src/greet.ts:1',
      'src/greet.ts:6',
      'src/main.ts:1',
      'src/main.ts:2'
    ]);
    // An edit on disk is seen by the next question.
    writeFileSync(join(root, 'src/main.ts'), 'import { greet } from "./greet"\n\n\nconsole.log(greet("x"))\n');
    const after = await svc.locate(root, 'references', { symbol: 'greet', path: 'src/greet.ts', line: 1 });
    assert.deepEqual((after as Reference[]).map((reference) => `${reference.path}:${reference.line}`).sort(), [
      'src/greet.ts:1',
      'src/greet.ts:6',
      'src/main.ts:1',
      'src/main.ts:4'
    ]);
    assert.match(String(await svc.locate(root, 'definition', { symbol: 'nope', path: 'src/main.ts' })), /was not found/);
  } finally {
    svc.dispose();
  }
});

test('the language server feature offers its three tools by their prefixed names, and starts no server until one is used', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-lsp-feature-'));
  const started: string[] = [];
  const host = await createFeatureHost([lspMain], {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    openDatabase: localFeatureDatabases(join(dir, 'databases')),
    chat: () => undefined,
    resourceIdOf: (id) => id,
    rootOf: () => null,
    spawnIsolated: (_cwd, command) => {
      started.push(command);
      throw new Error('no server here');
    },
    astGrep: async () => null,
    invalidateAgents: () => undefined,
    windowOfSender: () => undefined,
    send: () => 0
  });
  assert.deepEqual(
    host
      .tools()
      .map((tool) => tool.name)
      .sort(),
    ['lsp_definition', 'lsp_references', 'lsp_symbols']
  );
  assert.match(TOOLS.lsp_symbols.codeHint ?? '', /outline a file/);
  assert.match(TOOLS.lsp_definition.codeHint ?? '', /declaration/);
  assert.match(TOOLS.lsp_references.codeHint ?? '', /renaming or changing a signature/);
  assert.notEqual(TOOLS.lsp_symbols.codeHint, TOOLS.lsp_definition.codeHint);
  assert.notEqual(TOOLS.lsp_definition.codeHint, TOOLS.lsp_references.codeHint);
  assert.deepEqual(started, []);
  await host.dispose();
});
