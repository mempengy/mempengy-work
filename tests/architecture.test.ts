// Where the features live, and which code may know about them. A feature (huddle, side chats, sub-agents) keeps its code in its own
// folder; the core reaches it through one seam (RunHooks on the main side, the tab maps on the renderer side).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(join(root, dir)).flatMap((n) => {
    const p = join(dir, n);

    return statSync(join(root, p)).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
const importsOf = (f: string) => [...readFileSync(join(root, f), 'utf8').matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
const offenders = (list: string[], bad: (spec: string) => boolean) => list.filter((f) => importsOf(f).some(bad)).map((f) => relative('.', f));

test('the run coordinator and the agent do not import the huddle: it joins through RunHooks', () => {
  const core = ['src/main/runs.ts', ...files('src/main/agent')];
  // shared/huddle (constants and types) is fine: only the main-process huddle folder is off limits.
  assert.deepEqual(
    offenders(core, (s) => /^\.\.?\/(\.\.\/)*huddle\//.test(s)),
    []
  );
});

// The Jobs tab lists sub-agents and workers, so it shows their sections.
test('only the tab maps of the right pane import the features that add tabs', () => {
  const pane = [...files('src/renderer/src/components/rightpane'), 'src/renderer/src/components/RightPane.tsx'].filter(
    (f) => !/(tab-labels\.ts|TabBody\.tsx|JobsTab\.tsx)$/.test(f)
  );
  assert.deepEqual(
    offenders(pane, (s) => /^@\/(huddle|side-chats|subagents)\//.test(s) || /\/(huddle|side-chats|subagents)\//.test(s)),
    []
  );
});

test('huddle code lives in huddle folders, not loose beside unrelated files', () => {
  const loose = ['src/main', 'src/shared', 'src/renderer/src'].flatMap((d) =>
    readdirSync(join(root, d))
      .filter((n) => /^(huddle|hat)[-.]/.test(n))
      .map((n) => join(d, n))
  );
  assert.deepEqual(loose, []);
});

// ---- contrib/ ----

/** The three files the core may import: each lists the features for one side. */
const SEAMS = ['contrib/main', 'contrib/renderer', 'contrib/shared'];
const features = readdirSync(join(root, 'contrib'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);
/** Where a relative import lands, from the repository root; a package or `@/` alias stays as written. */
const target = (file: string, spec: string) => (spec.startsWith('.') ? join(dirname(file), spec) : spec.replace(/^@\//, 'src/renderer/src/'));
const reaches = (list: string[], bad: (file: string, to: string) => boolean) =>
  list.flatMap((f) =>
    importsOf(f)
      .map((s) => target(f, s))
      .filter((to) => bad(f, to))
      .map((to) => `${f}: ${to}`)
  );
const featureOf = (path: string) => features.find((n) => path === `contrib/${n}` || path.startsWith(`contrib/${n}/`));

test('the core reaches contrib only through its three registry files', () => {
  assert.deepEqual(
    reaches(files('src'), (_, to) => to.startsWith('contrib/') && !SEAMS.includes(to)),
    []
  );
});

test('a contrib feature does not import another one, or the registries', () => {
  const own = features.flatMap((n) => files(`contrib/${n}`));
  assert.deepEqual(
    reaches(own, (f, to) => to.startsWith('contrib/') && featureOf(to) !== featureOf(f)),
    []
  );
});

test('each side of a contrib feature stays on its side', () => {
  const sides = {
    'main.ts': /^(src\/renderer|contrib\/[^/]+\/(renderer|state)$)/,
    'renderer.ts': /^(src\/main|contrib\/[^/]+\/(main|store|tools)$)/,
    'shared.ts': /^(src\/(main|renderer)|contrib\/[^/]+\/(main|renderer)$)/
  };
  for (const [name, bad] of Object.entries(sides)) {
    const entry = features.map((n) => join('contrib', n, name)).filter((f) => files(dirname(f)).includes(f));
    assert.deepEqual(
      reaches(entry, (_, to) => bad.test(to)),
      [],
      name
    );
  }

  const views = features.flatMap((n) => files(`contrib/${n}`)).filter((f) => f.endsWith('.tsx'));
  assert.deepEqual(
    reaches(views, (_, to) => to.startsWith('src/main')),
    []
  );
});

test('the registries hold nothing but features', () => {
  const registries = SEAMS.map((s) => `${s}.ts`);
  assert.deepEqual(
    reaches(
      registries,
      (_, to) => !featureOf(to) && !to.endsWith('contrib') && !/^src\/(shared\/contrib|main\/contrib-host\/types|renderer\/src\/contrib-host\/types)$/.test(to)
    ),
    []
  );
});

/**
 * The core modules a feature may import. A core refactor has to keep these working, so add to the list deliberately.
 * A folder ends with a slash. Packages are free.
 */
const OPEN_TO_CONTRIB = [
  'src/shared/contrib',
  'src/shared/events',
  'src/themes/active',
  'src/main/contrib-host/types',
  'src/main/agent/providers',
  'src/main/agent/profiles',
  'src/main/agent/tools/tool-helpers',
  'src/main/json-file',
  'src/renderer/src/contrib-host/',
  'src/renderer/src/components/rightpane/tab-def',
  'src/renderer/src/components/ui/',
  'src/renderer/src/lib/utils',
  'src/renderer/src/tabs'
];

test('a contrib feature imports only the core modules that are open to it', () => {
  const open = (to: string) => OPEN_TO_CONTRIB.some((m) => (m.endsWith('/') ? to.startsWith(m) : to === m));
  assert.deepEqual(
    reaches(
      features.flatMap((n) => files(`contrib/${n}`)),
      (_, to) => to.startsWith('src/') && !open(to)
    ),
    []
  );
});

test('every half of a feature is listed in its registry', () => {
  const missing = features.flatMap((n) =>
    ['main', 'renderer', 'shared']
      .filter((side) => files(`contrib/${n}`).includes(join('contrib', n, `${side}.ts`)) && !importsOf(`contrib/${side}.ts`).includes(`./${n}/${side}`))
      .map((side) => `contrib/${n}/${side}.ts is not listed in contrib/${side}.ts`)
  );
  assert.deepEqual(missing, []);
});

test('a capitalized file exports the component it is named after', () => {
  const misnamed = [...files('src/renderer'), ...files('contrib')].filter((f) => {
    const name = f.match(/([A-Z]\w*)\.tsx$/)?.[1];

    return name && !new RegExp(`^export (default )?(function|const) ${name}\\b`, 'm').test(readFileSync(join(root, f), 'utf8'));
  });
  assert.deepEqual(misnamed, []);
});

test('the window state files do not import each other in a circle', () => {
  const state = files('src/renderer/src/state');
  const next = (f: string) =>
    importsOf(f)
      .filter((i) => i.startsWith('./'))
      .map((i) => join('src/renderer/src/state', `${i.slice(2)}.ts`));
  const circles: string[] = [];
  const walk = (f: string, path: string[]) => {
    if (path.includes(f)) {
      return void circles.push([...path, f].join(' -> '));
    }

    for (const n of next(f)) {
      walk(n, [...path, f]);
    }
  };

  for (const f of state) {
    walk(f, []);
  }

  assert.ok(
    state.some((f) => next(f).length > 1),
    'the imports were found'
  );
  assert.deepEqual(circles, []);
});

test('what main tells the windows goes through the typed push helper, and only the preload listens', () => {
  const sends = files('src/main').filter(
    (f) => f !== join('src/main', 'push.ts') && /\b(webContents|wc|contents)\??\.send\(/.test(readFileSync(join(root, f), 'utf8'))
  );
  assert.deepEqual(sends, []);
  const listens = [...files('src'), ...files('contrib')].filter(
    (f) => f !== join('src/preload', 'index.ts') && /ipcRenderer/.test(readFileSync(join(root, f), 'utf8'))
  );
  assert.deepEqual(listens, []);
});
