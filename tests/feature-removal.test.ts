// The proof that the core does not depend on a feature: take the feature's folder and its lines in the three registries away from a copy
// of the code, and the rest still type-checks. A feature that other code needs fails here, with what the compiler says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const SIDES = ['main', 'renderer', 'shared'];
const features = readdirSync(join(root, 'contrib'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

/** A registry's text without a feature: its import lines, and the names they brought in, where the list uses them. */
export function withoutFeature(registry: string, feature: string): string {
  const imports = [...registry.matchAll(new RegExp(`^import (?:type )?\\{([^}]*)\\} from '\\./${feature}/[^']*';\\n`, 'gm'))];
  let text = registry;
  for (const [line, names] of imports) {
    text = text.replace(line, '');
    for (const name of names.split(',').map((part) => part.trim().replace(/^type /, ''))) {
      text = text.replace(new RegExp(`^\\s*${name},?\\n`, 'm'), '');
    }
  }

  return text;
}

test('a registry without a feature no longer names it', () => {
  const registry = "import { a } from './a/main';\nimport { bMain } from './b/main';\n\nexport const list = [\n  a,\n  bMain\n];\n";
  assert.equal(withoutFeature(registry, 'b'), "import { a } from './a/main';\n\nexport const list = [\n  a,\n];\n");
});

for (const feature of features) {
  test(`the code type-checks without the ${feature} feature`, { timeout: 120_000 }, () => {
    const copyDirectory = mkdtempSync(join(tmpdir(), `without-${feature}-`));
    try {
      const keep = (source: string) => !/(^|\/)(node_modules|\.git)(\/|$)/.test(source);
      for (const folder of ['src', 'contrib']) {
        cpSync(join(root, folder), join(copyDirectory, folder), { recursive: true, filter: keep });
      }

      rmSync(join(copyDirectory, 'contrib', feature), { recursive: true });
      for (const side of SIDES) {
        const file = join(copyDirectory, 'contrib', `${side}.ts`);
        writeFileSync(file, withoutFeature(readFileSync(file, 'utf8'), feature));
      }

      symlinkSync(join(root, 'node_modules'), join(copyDirectory, 'node_modules'));
      const config = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'));
      writeFileSync(join(copyDirectory, 'tsconfig.json'), JSON.stringify({ ...config, include: ['src', 'contrib'] }));
      try {
        execFileSync(join(root, 'node_modules', '.bin', 'tsc'), ['--noEmit', '-p', copyDirectory], { encoding: 'utf8', stdio: 'pipe' });
      } catch (e) {
        const output = (e as { stdout?: string }).stdout ?? String(e);
        assert.fail(`Without ${feature}, the rest does not type-check:\n${output.split('\n').slice(0, 15).join('\n')}`);
      }
    } finally {
      rmSync(copyDirectory, { recursive: true, force: true });
    }
  });
}
