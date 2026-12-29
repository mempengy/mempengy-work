import { openFeatureDatabases } from '../support/db-fixture';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CodeGraphService, loadGraphLib, MAX_ANSWER_CHARS, type GraphHandle, type GraphLib } from '@mempengy/features/codegraph/service';
import { codegraphMain } from '@mempengy/features/codegraph/main';
import { codegraphTools } from '@mempengy/features/codegraph/tools';
import { createFeatureHost, type HostDeps } from '@mempengy/core/contrib-host/host';
import { channelOf } from '@mempengy/shared/contrib';
import { limitsOf } from '@mempengy/shared/limits';
import { decide, effectOf, offeredIn, READ_ONLY_TOOLS } from '@mempengy/shared/policy';

function fakeLib(over: Partial<GraphLib> & { indexed?: boolean; answer?: string } = {}) {
  const calls: string[] = [];
  const handle: GraphHandle = {
    indexAll: async (options) => {
      options?.onProgress?.({ phase: 'parsing', current: 1, total: 2 });
      calls.push('index');
    },
    watch: () => {
      calls.push('watch');
    },
    unwatch: () => {
      calls.push('unwatch');
    },
    close: () => {
      calls.push('close');
    }
  };
  const lib: GraphLib = {
    isInitialized: () => over.indexed ?? false,
    init: async () => {
      calls.push('init');

      return handle;
    },
    open: async (_r, options) => {
      calls.push(options?.readOnly ? 'open-ro' : 'open');

      return handle;
    },
    explore: async (_cg, question) => ({ text: over.answer ?? `answer to ${question}`, isError: false })
  };
  if (over.open) {
    lib.open = over.open;
  }

  if (over.init) {
    lib.init = over.init;
  }

  return { lib, calls, handle };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('the first question waits for an index that is built in time, and is answered', async () => {
  const { lib, calls, handle } = fakeLib();
  lib.init = async () => ({
    ...handle,
    indexAll: async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  });
  const svc = new CodeGraphService(() => lib, 5_000);
  assert.equal(await svc.explore('/p', 'q'), 'answer to q');
  assert.ok(calls.includes('watch'));
  svc.dispose();
});

test('a question stops waiting for a long index, says how far it got, and the next one is answered', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { lib, calls, handle } = fakeLib();
  lib.init = async () => ({
    ...handle,
    indexAll: async (options) => {
      options?.onProgress?.({ phase: 'parsing', current: 3, total: 40 });
      await gate;
    }
  });
  const svc = new CodeGraphService(() => lib, 20);
  const started = Date.now();
  assert.match(await svc.explore('/p', 'q'), /still building the index for this project \(parsing 3\/40\).*search/);
  assert.ok(Date.now() - started >= 15, 'it waited before answering');
  release();
  await settle();
  assert.equal(await svc.explore('/p', 'q'), 'answer to q');
  assert.ok(calls.includes('watch'));
  svc.dispose();
});

test('an existing index is opened with a sync and watched', async () => {
  const { lib, calls } = fakeLib({ indexed: true });
  const svc = new CodeGraphService(() => lib);
  await svc.explore('/p', 'q');
  await settle();
  assert.equal(await svc.explore('/p', 'q'), 'answer to q');
  assert.deepEqual(calls, ['open', 'watch']);
  svc.dispose();
});

test('a locked index is read without a watcher, and the answer says it may be behind', async () => {
  const { lib, calls, handle } = fakeLib({
    indexed: true,
    open: async (_r, options) => {
      if (!options?.readOnly) {
        throw new Error('locked');
      }

      return handle;
    }
  });
  const svc = new CodeGraphService(() => lib);
  await svc.explore('/p', 'q');
  await settle();
  const text = await svc.explore('/p', 'q');
  assert.match(text, /Read-only index/);
  assert.ok(!calls.includes('watch'));
  svc.dispose();
});

test('a library that will not load is reported with a way on, and not retried at once', async () => {
  let loads = 0;
  const svc = new CodeGraphService(() => {
    loads++;
    throw new Error('no bundle');
  });
  // The failure comes while the first question waits, so that question already says so.
  assert.match(await svc.explore('/p', 'q'), /not available here: no bundle.*search/);
  assert.match(await svc.explore('/p', 'q'), /not available here: no bundle.*search/);
  await svc.explore('/p', 'q');
  assert.equal(loads, 1);
});

test('a long answer is cut and says how to narrow it', async () => {
  const { lib } = fakeLib({ indexed: true, answer: 'x'.repeat(MAX_ANSWER_CHARS + 500) });
  const svc = new CodeGraphService(() => lib);
  await svc.explore('/p', 'q');
  await settle();
  const text = await svc.explore('/p', 'q');
  assert.ok(text.length < MAX_ANSWER_CHARS + 200);
  assert.match(text, /Answer cut/);
  svc.dispose();
});

test("the tool asks about the chat's folder and needs one", async () => {
  const asked: string[] = [];
  const svc = {
    explore: async (root: string) => {
      asked.push(root);

      return 'ok';
    }
  } as unknown as CodeGraphService;
  const [tool] = codegraphTools(svc);
  const ws = mkdtempSync(join(tmpdir(), 'cg-'));
  assert.equal(await tool.invoke({ query: 'how' }, { configurable: { workspace: ws } }), 'ok');
  assert.deepEqual(asked, [ws]);
  assert.match(String(await tool.invoke({ query: 'how' }, {})), /no working folder/);
});

// The real library. It also guards the pinned version, since `ToolHandler` is not part of CodeGraph's public API.
test('the real CodeGraph indexes a project and answers from it', { timeout: 120_000 }, async (context) => {
  let lib: GraphLib;
  try {
    lib = loadGraphLib();
  } catch (e) {
    return context.skip(`CodeGraph is not installed for this platform: ${(e as Error).message}`);
  }

  const root = mkdtempSync(join(tmpdir(), 'cg-real-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.ts'), 'export function greet(name: string) { return `hi ${name}` }\n');
  writeFileSync(join(root, 'src', 'b.ts'), "import { greet } from './a'\nexport function welcome() { return greet('x') }\n");
  const svc = new CodeGraphService(() => lib);
  let text = await svc.explore(root, 'who calls greet?');
  for (let i = 0; i < 100 && /still building/.test(text); i++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    text = await svc.explore(root, 'who calls greet?');
  }

  assert.match(text, /welcome/);
  assert.ok(existsSync(join(root, '.codegraph', '.gitignore')));
  svc.dispose();
});

test('the contrib feature starts off, toggles via IPC, and declares read-only code policy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cg-contrib-'));
  let invalidated = 0;
  const deps: HostDeps = {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    openDatabase: openFeatureDatabases(join(dir, 'databases')),
    chat: () => undefined,
    resourceIdOf: (id) => id,
    rootOf: () => null,
    spawnIsolated: () => {
      throw new Error('This test starts no programs.');
    },
    astGrep: async () => null,
    invalidateAgents: () => void invalidated++,
    windowOfSender: () => undefined,
    send: () => 0
  };
  const host = await createFeatureHost([codegraphMain], deps);
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
  host.registerIpc((channel, listener) => void handlers.set(channel, listener));
  const call = (method: string, ...args: unknown[]) => handlers.get(channelOf('codegraph', method))!(null, ...args);

  assert.deepEqual(call('getSettings'), { enabled: false, dirName: '.codegraph', restartRequired: false });
  assert.deepEqual(host.tools(), []);

  call('setEnabled', true);
  assert.deepEqual(call('getSettings'), { enabled: true, dirName: '.codegraph', restartRequired: false });
  assert.equal(invalidated, 1);
  assert.deepEqual(
    host.tools().map((tool) => tool.name),
    ['codegraph_explore']
  );

  assert.deepEqual(call('setDirName', '.pengy-codegraph'), { enabled: true, dirName: '.pengy-codegraph', restartRequired: true });
  assert.throws(() => call('setDirName', '../escape'), /path separators/);
  assert.throws(() => call('setDirName', 'sub/dir'), /path separators/);
  assert.deepEqual(call('setDirName', ''), { enabled: true, dirName: '.codegraph', restartRequired: false });

  call('setEnabled', false);
  assert.deepEqual(call('getSettings'), { enabled: false, dirName: '.codegraph', restartRequired: false });
  assert.equal(invalidated, 2);
  assert.deepEqual(host.tools(), []);
  await host.dispose();

  assert.equal(effectOf('codegraph_explore'), 'read');
  assert.equal(offeredIn('codegraph_explore', 'code'), true);
  assert.equal(offeredIn('codegraph_explore', 'work'), false);
  assert.ok(READ_ONLY_TOOLS.includes('codegraph_explore'));
  assert.deepEqual(limitsOf('codegraph_explore'), { repeat: 'guard', rereadable: true });
  const ctx = {
    mode: 'ask' as const,
    planning: true,
    sandboxOn: true,
    network: false,
    unsandboxed: false,
    sensitivePath: false,
    readOnly: true,
    allowlisted: false,
    destructive: false,
    awaitsAnswer: false
  };
  assert.equal(decide('codegraph_explore', 'code', ctx), 'allow');
  assert.equal(decide('codegraph_explore', 'work', ctx), 'deny');
});

test("two users' folder names do not mix, though the library finds the folder only after it has waited", { timeout: 120_000 }, async (context) => {
  let alices: GraphLib;
  let bobs: GraphLib;
  try {
    alices = loadGraphLib('.alice-graph');
    bobs = loadGraphLib('.bob-graph');
  } catch (e) {
    return context.skip(`CodeGraph is not installed for this platform: ${(e as Error).message}`);
  }

  const project = () => {
    const root = mkdtempSync(join(tmpdir(), 'cg-names-'));
    writeFileSync(join(root, 'a.ts'), 'export const answer = 42;\n');

    return root;
  };

  const [aliceRoot, bobRoot] = [project(), project()];
  // Both are under way at once: the second starts while the first still waits.
  const [alicesGraph, bobsGraph] = await Promise.all([alices.init(aliceRoot, { index: false }), bobs.init(bobRoot, { index: false })]);
  await Promise.all([alicesGraph.indexAll(), bobsGraph.indexAll()]);

  assert.deepEqual([existsSync(join(aliceRoot, '.alice-graph')), existsSync(join(aliceRoot, '.bob-graph'))], [true, false]);
  assert.deepEqual([existsSync(join(bobRoot, '.bob-graph')), existsSync(join(bobRoot, '.alice-graph'))], [true, false]);
  assert.ok(alices.isInitialized(aliceRoot));
  assert.ok(!alices.isInitialized(bobRoot), "Bob's index is not found under Alice's name");
  alicesGraph.close();
  bobsGraph.close();
});
