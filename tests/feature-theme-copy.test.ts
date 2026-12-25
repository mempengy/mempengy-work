// A ratchet on feature words kept in the core's theme. A feature's words belong in its own `copy.ts` (a theme rewords them with
// `featureCopy`). This finds each `copy.<section>.<key>` that a feature reads from the theme and that no file of the core reads: those are
// the feature's words, kept in the wrong place. The list may only shrink: run `UPDATE_FEATURE_BASELINE=1 npm test` after moving some.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const baselineFile = join(import.meta.dirname, 'feature-theme-copy-baseline.json');

/** Words any part of the app may share, such as Stop or Undo: a feature may use them from the theme. */
const SHARED_SECTIONS = new Set(['common']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const entryPath = join(dir, entry);
    if (statSync(entryPath).isDirectory()) {
      return sources(entryPath);
    }

    return /\.tsx?$/.test(entry) && !entry.endsWith('.d.ts') ? [entryPath] : [];
  });
}

const PATH = /\bcopy((?:\.[a-zA-Z_]+)+)/g;
// A file that renames the theme's words (`copy as sharedCopy`) keeps `copy` for its own.
const themeImport = /import\s*(?:type\s*)?\{[^}]*\bcopy\b(?!\s+as\b)[^}]*\}\s*from\s*'[^']*(?:feature-api\/(?:shared|renderer|main)|themes\/active)'/;

/** Each `copy.a.b.c` read, as `a.b.c`, up to four parts deep (what follows is the words' own fields and calls). */
const pathsIn = (text: string) =>
  new Set([...text.matchAll(PATH)].map((match) => match[1].slice(1).split('.').slice(0, 4).join('.')).filter((path) => path.includes('.')));

/** Whether the core reads these words: the same path, a part of them, or the object they sit in. */
const isCoreRead = (path: string) =>
  [...coreReads].some((read) => read === path || read.startsWith(`${path}.`) || (path.startsWith(`${read}.`) && read.includes('.')));

const coreReads = new Set(
  sources(join(root, 'src'))
    .filter((file) => !relative(root, file).startsWith('src/themes/') && !relative(root, file).startsWith('src/feature-api/'))
    .flatMap((file) => [...pathsIn(readFileSync(file, 'utf8'))])
);

const featureOnly = new Set(
  sources(join(root, 'contrib'))
    .map((file) => readFileSync(file, 'utf8'))
    .filter((text) => themeImport.test(text))
    .flatMap((text) => [...pathsIn(text)])
    .filter((path) => !SHARED_SECTIONS.has(path.split('.')[0]) && !isCoreRead(path))
);

test('no feature words are added to the core theme', () => {
  const now = [...featureOnly].sort();
  if (process.env['UPDATE_FEATURE_BASELINE']) {
    writeFileSync(baselineFile, `${JSON.stringify(now, null, 2)}\n`);

    return;
  }

  const allowed = new Set<string>(JSON.parse(readFileSync(baselineFile, 'utf8')));
  assert.deepEqual(
    now.filter((path) => !allowed.has(path)),
    [],
    "Only a feature reads these words: put them in the feature's copy.ts, not the theme."
  );
  assert.deepEqual(
    [...allowed].filter((path) => !featureOnly.has(path)),
    [],
    'Run UPDATE_FEATURE_BASELINE=1 npm test to lower the baseline.'
  );
});
