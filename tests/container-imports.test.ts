// The container's program holds no database, no cipher and no control-plane service (docs/container-contract.md). This walks everything
// its entry point imports, so that such a thing cannot come in through a file in between.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { readPathAliases } from '../tools/build/aliases';

const root = join(import.meta.dirname, '..');
const ENTRY = 'apps/server/src/container-role.ts';

const FORBIDDEN = [
  { what: 'the storage layer', pattern: /^packages\/core\/src\/storage\/(?!contracts\/|helpers\.ts$|providers\/blob\/memory\/)/ },
  { what: 'a domain', pattern: /^packages\/core\/src\/domains\// },
  { what: 'the data implementations', pattern: /^packages\/core\/src\/data\/database\// },
  { what: 'a cipher or stored credentials', pattern: /^packages\/core\/src\/(platform\/node-platform|git-credentials)\.ts$/ },
  { what: 'a provider sign-in', pattern: /^packages\/core\/src\/agent\/providers\/auth\/manager\.ts$/ },
  { what: 'the control plane', pattern: /^packages\/core\/src\/container\/control\// }
];

const aliases = readPathAliases();
/** An import or export that is there when the program runs (not one of types alone), and `import()`. */
const LOADS = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function fileOf(specifier: string, from: string): string | undefined {
  const alias = aliases.find(({ find }) => find.test(specifier));
  if (!alias && !specifier.startsWith('.')) {
    return undefined;
  }

  const base = alias ? specifier.replace(alias.find, alias.replacement) : resolve(dirname(from), specifier);

  return [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => /\.tsx?$/.test(path) && existsSync(path));
}

function loadedBy(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(LOADS)].flatMap((found) => fileOf(found[1] ?? found[2], file) ?? []);
}

test('the program of a container imports no database, cipher, sign-in or control plane', () => {
  const importedBy = new Map<string, string | null>([[join(root, ENTRY), null]]);
  for (const file of importedBy.keys()) {
    for (const next of loadedBy(file)) {
      if (!importedBy.has(next)) {
        importedBy.set(next, file);
      }
    }
  }

  const chainTo = (file: string | null): string[] => (file ? [...chainTo(importedBy.get(file)!), relative(root, file)] : []);
  const found = [...importedBy.keys()].flatMap((file) =>
    FORBIDDEN.filter(({ pattern }) => pattern.test(relative(root, file))).map(({ what }) => `${what}: ${chainTo(file).join(' -> ')}`)
  );
  assert.ok(importedBy.size > 200, `only ${importedBy.size} files were followed: the imports are not being resolved`);
  assert.deepEqual(found, []);
});
