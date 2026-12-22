import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CodeGraphService, loadGraphLib, MAX_ANSWER_CHARS, type GraphHandle, type GraphLib } from '../../src/main/codegraph/service';
import { codegraphTools } from '../../src/main/agent/tools/codegraph-tools';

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

test('the first question starts the index and says so; the next one is answered', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { lib, calls, handle } = fakeLib();
  lib.init = async () => ({
    ...handle,
    indexAll: async () => {
      await gate;
    }
  });
  const svc = new CodeGraphService(() => lib);
  assert.match(await svc.explore('/p', 'q'), /still building the index/);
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
  await svc.explore('/p', 'q');
  await settle();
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
