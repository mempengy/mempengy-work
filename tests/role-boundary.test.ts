import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');

/** The file a static import names, when it is one of ours; null for packages and for what is not code. */
function resolveImport(from: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith('.')) {
    base = join(dirname(from), specifier);
  } else if (specifier.startsWith('@mempengy/core/')) {
    base = join(root, 'packages/core/src', specifier.slice('@mempengy/core/'.length));
  } else if (specifier.startsWith('@mempengy/server/')) {
    base = join(root, 'apps/server/src', specifier.slice('@mempengy/server/'.length));
  }

  if (!base) {
    return null;
  }

  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base].find((candidate) => existsSync(candidate) && /\.tsx?$/.test(candidate)) ?? null;
}

/** Everything a file loads when it starts: its static imports, followed. A dynamic `import()` is a later load and does not count. */
function loadedBy(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [join(root, entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) {
      continue;
    }

    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^']+)'|^\s*import\s+'([^']+)'/gm)) {
      const next = resolveImport(file, match[1] ?? match[2]);
      if (next) {
        queue.push(next);
      }
    }
  }

  return seen;
}

/** What only the control role may load: the stores, sign-in, the HTTP API, the loop and its run bookkeeping. */
const CONTROL_ONLY = [
  'apps/server/src/control.ts',
  'apps/server/src/boot-core.ts',
  'apps/server/src/http-server.ts',
  'apps/server/src/hub/',
  'packages/core/src/boot/',
  'packages/core/src/domains/',
  'packages/core/src/compute-store.ts',
  'packages/core/src/run-leases.ts',
  'packages/core/src/sessions.ts',
  'packages/core/src/transcript-store.ts',
  'packages/core/src/runs.ts',
  'packages/core/src/agent/service.ts',
  'packages/core/src/storage/'
];

const violationsIn = (entry: string) =>
  [...loadedBy(entry)]
    .map((file) => relative(root, file))
    .filter((file) => CONTROL_ONLY.some((forbidden) => file === forbidden || (forbidden.endsWith('/') && file.startsWith(forbidden))));

test('a compute process starts without loading anything of the control role', () => {
  assert.deepEqual(violationsIn('apps/server/src/index.ts'), [], 'the server entry loads only the roles it is asked to run');
  assert.deepEqual(violationsIn('packages/core/src/workspace/remote/join.ts'), [], 'joining and serving a workspace needs no stores');
});

test('the control role is loaded by the entry only on demand', () => {
  assert.ok(loadedBy('apps/server/src/control.ts').has(join(root, 'apps/server/src/boot-core.ts')), 'the control entry does reach the stores');
});
