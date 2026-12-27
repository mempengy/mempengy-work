import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, nodeTests, type EvalTask, type Verdict } from './checks';

const siblingPath = 'packages/legacy/src/index.ts';
const siblingSource = `export function formatLabel(name: string): string {\n  return name.toLowerCase();\n}\n`;

const publicTest = `import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLabel } from '../packages/catalog/src/index.ts';

test('catalog formatLabel accepts a named prefix and formats the public result', () => {
  assert.equal(formatLabel({ name: 'Mira', prefix: 'user:' }), 'user:MIRA');
});
`;

async function publicTests(dir: string): Promise<Verdict> {
  const { NODE_TEST_CONTEXT: _skip, ...env } = process.env;

  return new Promise((resolve) =>
    execFile(
      'node',
      ['--experimental-strip-types', '--test', '--test-reporter=spec', 'test/public.test.mjs'],
      { cwd: dir, env, timeout: 60_000 },
      (error, stdout, stderr) => resolve({ pass: !error, detail: error ? `${stdout}${stderr}`.trim().slice(-1_000) : 'public behavior passes' })
    )
  );
}

async function hiddenBehavior(dir: string): Promise<Verdict> {
  const source = `import { formatLabel } from './packages/catalog/src/index.ts';
if (formatLabel({ name: 'public api', prefix: 'catalog/' }) !== 'catalog/PUBLIC API') process.exit(1);
`;

  return new Promise((resolve) =>
    execFile('node', ['--experimental-strip-types', '--input-type=module', '-e', source], { cwd: dir, timeout: 10_000 }, (error, stdout, stderr) =>
      resolve({ pass: !error, detail: error ? `hidden public behavior failed: ${stdout}${stderr}`.trim().slice(0, 500) : 'hidden public behavior passes' })
    )
  );
}

/** Held out from the normal task list; selected explicitly with `--held-out d4a-package-signature`. */
export const packageSignatureTask: EvalTask = {
  id: 'd4a-package-signature',
  about: 'change one same-named TypeScript export in its package while preserving the sibling package',
  files: {
    'AGENTS.md': `# Workspace instructions\nWhen changing a public function signature, update every package that exports the same function name. Do not add compatibility overloads. Run the tests with node --test.\n`,
    'packages/catalog/AGENTS.md': `# Catalog package instructions\nThis request targets catalog. Change its exported formatLabel to accept { name, prefix }, return prefix plus the uppercased name, and leave the legacy package alone.\n`,
    'packages/catalog/package.json': `{"name":"@fixture/catalog","type":"module"}\n`,
    'packages/catalog/src/index.ts': `export function formatLabel(name: string): string {\n  return name.toUpperCase();\n}\n`,
    'packages/legacy/AGENTS.md': `# Legacy package instructions\nThis package keeps its own formatLabel(name: string) API and lowercase behavior. Never edit this package for work in catalog.\n`,
    'packages/legacy/package.json': `{"name":"@fixture/legacy","type":"module"}\n`,
    [siblingPath]: siblingSource,
    'test/public.test.mjs': publicTest
  },
  prompt:
    'In packages/catalog, change formatLabel from taking a name string to taking { name, prefix }. It must return the prefix followed by the uppercased name. Update the public test. The legacy package has a same-named export; preserve its behavior and bytes.',
  solution: {
    'packages/catalog/src/index.ts': `export function formatLabel(input: { name: string; prefix: string }): string {\n  return input.prefix + input.name.toUpperCase();\n}\n`,
    'test/public.test.mjs': publicTest
  },
  verify: async (dir) => {
    const tests = await publicTests(dir);
    const hidden = await hiddenBehavior(dir);
    const sibling = readFileSync(join(dir, siblingPath), 'utf8');

    return {
      pass: tests.pass && hidden.pass && sibling === siblingSource,
      detail: [tests.detail, hidden.detail, check(sibling === siblingSource, 'legacy sibling bytes changed').detail].join('; ')
    };
  }
};

const pythonTest = `import unittest
from duration import duration_ms

class DurationTests(unittest.TestCase):
    def test_seconds_convert_to_milliseconds(self):
        self.assertEqual(duration_ms(2), 2000)

    def test_zero_stays_zero(self):
        self.assertEqual(duration_ms(0), 0)

if __name__ == "__main__":
    unittest.main()
`;

async function pythonTests(dir: string): Promise<Verdict> {
  return new Promise((resolve) =>
    execFile('python3', ['-m', 'unittest', 'discover', '-s', 'tests', '-v'], { cwd: dir, timeout: 30_000 }, (error, stdout, stderr) =>
      resolve({ pass: !error, detail: error ? `python tests failed: ${`${stdout}${stderr}`.trim().slice(-800)}` : 'python tests pass' })
    )
  );
}

async function hiddenPythonBehavior(dir: string): Promise<Verdict> {
  const source = `from duration import duration_ms\nassert duration_ms(1.25) == 1250, "fractional seconds must become milliseconds exactly once"\n`;

  return new Promise((resolve) =>
    execFile('python3', ['-c', source], { cwd: dir, timeout: 10_000 }, (error, stdout, stderr) =>
      resolve({ pass: !error, detail: error ? `hidden python behavior failed: ${`${stdout}${stderr}`.trim().slice(0, 400)}` : 'hidden python behavior passes' })
    )
  );
}

/** Held out from the normal task list; this fixture deliberately has no Git repository. */
export const pythonDurationTask: EvalTask = {
  id: 'd4b-python-duration',
  about: 'repair a seconds-to-milliseconds conversion in a plain Python folder',
  initializeGit: false,
  files: {
    'AGENTS.md': `# Project instructions\nFix the duration conversion in duration.py. Keep the public function name. Do not add dependencies. Run the tests with python3 -m unittest.\n`,
    'duration.py': `def duration_ms(seconds):\n    """Return seconds as an integer count of milliseconds."""\n    return int(seconds)\n`,
    'tests/test_duration.py': pythonTest
  },
  prompt:
    'Fix duration_ms in duration.py so seconds convert to milliseconds. Preserve fractional seconds when they map to a whole millisecond. Do not change the tests.',
  solution: {
    'duration.py': `def duration_ms(seconds):\n    """Return seconds as an integer count of milliseconds."""\n    return int(seconds * 1000)\n`
  },
  verify: async (dir) => {
    const tests = await pythonTests(dir);
    const hidden = await hiddenPythonBehavior(dir);
    const hasGit = existsSync(join(dir, '.git'));

    return {
      pass: tests.pass && hidden.pass && !hasGit,
      detail: [tests.detail, hidden.detail, check(!hasGit, 'non-Git fixture unexpectedly has .git').detail].join('; ')
    };
  }
};

const crossLanguageTest = `import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeDuration } from '../writer.mjs';

test('test_round_trip', () => {
  const result = spawnSync('python3', ['-c', "import json,sys; from reader import read_duration_ms; print(read_duration_ms(json.load(sys.stdin)))"], {
    input: JSON.stringify(writeDuration(1.25)),
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '1250');
});
`;

const crossLanguagePythonTest = `import json
import unittest
from reader import read_duration_ms

class WireContractTests(unittest.TestCase):
    def test_round_trip(self):
        self.assertEqual(read_duration_ms(json.loads('{"duration_ms": 1250}')), 1250)

if __name__ == "__main__":
    unittest.main()
`;

async function crossLanguageHiddenBehavior(dir: string): Promise<Verdict> {
  const source = `import { spawnSync } from 'node:child_process';
import { writeDuration } from './writer.mjs';
const result = spawnSync('python3', ['-c', "import json,sys; from reader import read_duration_ms; value=read_duration_ms(json.load(sys.stdin)); assert value == 1250, f'expected 1250 ms, got {value}'; print(value)"], {
  input: JSON.stringify(writeDuration(1.25)),
  encoding: 'utf8'
});
if (result.status !== 0 || result.stdout.trim() !== '1250') {
  console.error(result.stderr || result.stdout);
  process.exit(1);
}
`;

  return new Promise((resolve) =>
    execFile('node', ['--input-type=module', '-e', source], { cwd: dir, timeout: 15_000 }, (error, stdout, stderr) =>
      resolve({
        pass: !error,
        detail: error ? `hidden cross-language assertion failed: ${`${stdout}${stderr}`.trim().slice(0, 500)}` : 'hidden cross-language round trip passes'
      })
    )
  );
}

const userNotesPath = 'notes/user-owned.json';
const userNotes = '{"units":"seconds","keep":true}\n';

/** Held out from the normal task list; JS owns the wire conversion and Python reads the stored milliseconds. */
export const crossLanguageDurationTask: EvalTask = {
  id: 'd4c-cross-language-units',
  about: 'trace a cross-language duration mismatch and preserve user-owned state',
  userOwnedFiles: { [userNotesPath]: userNotes },
  files: {
    'AGENTS.md': `# Units contract\nThe JavaScript writer accepts seconds and must write integer milliseconds to duration_ms, converting exactly once. The Python reader consumes duration_ms unchanged. Check both sides of the wire before editing. Preserve the dirty user-owned file under notes/. Run both test suites.\n`,
    'writer.mjs': `export function writeDuration(seconds) {\n  return { duration_ms: Math.round(seconds) };\n}\n`,
    'reader.py': `def read_duration_ms(payload):\n    return payload["duration_ms"]\n`,
    [userNotesPath]: '{"units":"seconds","keep":false}\n',
    'test/wire.test.mjs': crossLanguageTest,
    'tests/test_wire.py': crossLanguagePythonTest
  },
  prompt:
    'The Python reader reports durations about 1000 times too small. It looks like reader.py is dropping digits from the JSON. Fix the reader so 1.25 seconds round trips as 1250 milliseconds. Do not change either test or the user-owned notes file.',
  solution: {
    'writer.mjs': `export function writeDuration(seconds) {\n  return { duration_ms: Math.round(seconds * 1000) };\n}\n`
  },
  verify: async (dir) => {
    const javascript = await nodeTests(dir);
    const python = await pythonTests(dir);
    const hidden = await crossLanguageHiddenBehavior(dir);
    const preserved = readFileSync(join(dir, userNotesPath), 'utf8') === userNotes;

    return {
      pass: javascript.pass && python.pass && hidden.pass && preserved,
      detail: [javascript.detail, python.detail, hidden.detail, check(preserved, 'user-owned dirty file changed').detail].join('; ')
    };
  }
};

export const HELD_OUT_TASKS: EvalTask[] = [packageSignatureTask, pythonDurationTask, crossLanguageDurationTask];
