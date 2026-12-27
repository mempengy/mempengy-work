// Where the features live, and which code may know about them. A feature (huddle, side chats, sub-agents) keeps its code in its own
// folder; the core reaches it through one seam (RunHooks on the main side, the tab maps on the renderer side).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(join(root, dir)).flatMap((entry) => {
    const entryPath = join(dir, entry);

    if (statSync(join(root, entryPath)).isDirectory()) {
      return files(entryPath);
    }

    return /\.tsx?$/.test(entry) ? [entryPath] : [];
  });
const importsOf = (file: string) => [...readFileSync(join(root, file), 'utf8').matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
const offenders = (list: string[], bad: (spec: string) => boolean) => list.filter((file) => importsOf(file).some(bad)).map((file) => relative('.', file));

test('the run coordinator and the agent do not import the huddle: it joins through RunHooks', () => {
  const core = ['src/main/runs.ts', ...files('src/main/agent')];
  assert.deepEqual(
    offenders(core, (source) => /(^|\/)huddle\//.test(source)),
    []
  );
});

test('the run, agent and thread code does not name the huddle', () => {
  const core = ['message-submission', 'run-hooks', 'run-turns', 'runs', 'thread-hooks', 'thread-service', 'turn-recorder'].map((name) => `src/main/${name}.ts`);
  // A tool's description may tell the model about huddle members: that is wording, not wiring.
  const agent = files('src/main/agent').filter((file) => !file.startsWith('src/main/agent/tools/'));
  // Comments may give the huddle as an example.
  const code = (file: string) => readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
  assert.deepEqual(
    [...core, ...agent].filter((file) => /huddle|\bhats?\b/i.test(code(file))),
    []
  );
});

// The Jobs tab lists sub-agents and workers, so it shows their sections.
test('only the tab maps of the right pane import the features that add tabs', () => {
  const pane = [...files('src/renderer/src/components/rightpane'), 'src/renderer/src/components/RightPane.tsx'].filter(
    (file) => !/(tab-labels\.ts|TabBody\.tsx|JobsTab\.tsx)$/.test(file)
  );
  assert.deepEqual(
    offenders(pane, (source) => /^@\/(huddle|side-chats|subagents)\//.test(source) || /\/(huddle|side-chats|subagents)\//.test(source)),
    []
  );
});

test('the window reaches the huddle only through its registration and the tab maps', () => {
  const seams = ['src/renderer/src/main.tsx', 'src/renderer/src/components/rightpane/TabBody.tsx', 'src/renderer/src/components/rightpane/tab-labels.ts'];
  // The preview's stand-in for the main process answers for the huddle too.
  const core = files('src/renderer/src').filter((file) => !/^src\/renderer\/src\/(huddle|dev)\//.test(file) && !seams.includes(file));
  assert.deepEqual(
    offenders(core, (source) => /(^|\/)huddle\//.test(source)),
    []
  );
});

test('huddle code lives in huddle folders, not loose beside unrelated files', () => {
  const loose = ['src/main', 'src/shared', 'src/renderer/src'].flatMap((entry) =>
    readdirSync(join(root, entry))
      .filter((entry) => /^(huddle|hat)[-.]/.test(entry))
      .map((directoryName) => join(entry, directoryName))
  );
  assert.deepEqual(loose, []);
});

// ---- contrib/ ----

/** The three files the core may import: each lists the features for one side. */
const SEAMS = ['contrib/main', 'contrib/renderer', 'contrib/shared'];
const features = readdirSync(join(root, 'contrib'), { withFileTypes: true })
  .filter((directory) => directory.isDirectory())
  .map((entry) => entry.name);
/** Where a relative import lands, from the repository root; a package or `@/` alias stays as written. */
const target = (file: string, spec: string) => (spec.startsWith('.') ? join(dirname(file), spec) : spec.replace(/^@\//, 'src/renderer/src/'));
const reaches = (list: string[], bad: (file: string, to: string) => boolean) =>
  list.flatMap((file) =>
    importsOf(file)
      .map((source) => target(file, source))
      .filter((to) => bad(file, to))
      .map((to) => `${file}: ${to}`)
  );
const featureOf = (path: string) => features.find((feature) => path === `contrib/${feature}` || path.startsWith(`contrib/${feature}/`));

test('the core reaches contrib only through its three registry files', () => {
  assert.deepEqual(
    // The dev fixtures and checks use a feature's own code; they are not shipped.
    reaches(
      files('src'),
      (file, to) => to.startsWith('contrib/') && !SEAMS.includes(to) && !file.startsWith('src/renderer/src/dev/') && !file.startsWith('src/main/dev/')
    ),
    []
  );
});

test('a contrib feature does not import another one, or the registries', () => {
  const own = features.flatMap((feature) => files(`contrib/${feature}`));
  assert.deepEqual(
    reaches(own, (importer, to) => to.startsWith('contrib/') && featureOf(to) !== featureOf(importer)),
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
    const entry = features.map((feature) => join('contrib', feature, name)).filter((file) => files(dirname(file)).includes(file));
    assert.deepEqual(
      reaches(entry, (_, to) => bad.test(to)),
      [],
      name
    );
  }

  const views = features.flatMap((feature) => files(`contrib/${feature}`)).filter((file) => file.endsWith('.tsx'));
  assert.deepEqual(
    reaches(views, (_, to) => to.startsWith('src/main')),
    []
  );
});

test('the registries hold nothing but features', () => {
  const registries = SEAMS.map((seam) => `${seam}.ts`);
  assert.deepEqual(
    reaches(
      registries,
      (_, to) => !featureOf(to) && !to.endsWith('contrib') && !/^src\/(shared\/contrib|main\/contrib-host\/types|renderer\/src\/contrib-host\/types)$/.test(to)
    ),
    []
  );
});

/**
 * What a feature may import from `src/`: the facade (`src/feature-api/`, which only re-exports) and the design system's parts. A core
 * refactor has to keep the facade's names working and nothing else, so add to it deliberately, one name at a time. Packages are free.
 */
const OPEN_TO_CONTRIB = ['src/feature-api/', 'src/renderer/src/components/ui/'];

test('a contrib feature imports only the facade and the design system from the core', () => {
  const open = (to: string) => OPEN_TO_CONTRIB.some((openPath) => to.startsWith(openPath));
  assert.deepEqual(
    reaches(
      features.flatMap((feature) => files(`contrib/${feature}`)),
      (_, to) => to.startsWith('src/') && !open(to)
    ),
    []
  );
});

test('the facade only re-exports, so the core stays free to move what is behind it', () => {
  const logic = files('src/feature-api').filter((file) => {
    const code = readFileSync(join(root, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+'[^']+';/g, '');

    return code.trim() !== '';
  });
  assert.deepEqual(logic, []);
});

test('every half of a feature is listed in its registry', () => {
  const missing = features.flatMap((feature) =>
    ['main', 'renderer', 'shared']
      .filter(
        (side) =>
          files(`contrib/${feature}`).includes(join('contrib', feature, `${side}.ts`)) && !importsOf(`contrib/${side}.ts`).includes(`./${feature}/${side}`)
      )
      .map((side) => `contrib/${feature}/${side}.ts is not listed in contrib/${side}.ts`)
  );
  assert.deepEqual(missing, []);
});

test('a capitalized file exports the component it is named after', () => {
  const misnamed = [...files('src/renderer'), ...files('contrib')].filter((file) => {
    const name = file.match(/([A-Z]\w*)\.tsx$/)?.[1];

    return name && !new RegExp(`^export (default )?(function|const) ${name}\\b`, 'm').test(readFileSync(join(root, file), 'utf8'));
  });
  assert.deepEqual(misnamed, []);
});

/** The files a file needs to be loaded first: its static imports, without those that bring only types. */
function loadsFirst(file: string, known: Set<string>): string[] {
  const statements = readFileSync(join(root, file), 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)([^'";]*?\bfrom\s*)?['"]([^'"]+)['"]/gm);

  return [...statements].flatMap(([, names = '', spec]) => {
    const listed = names
      .match(/^\{([^}]*)\}/)?.[1]
      .split(',')
      .filter((name) => name.trim());
    const bringsOnlyTypes = !!listed?.length && listed.every((name) => /^\s*type\s/.test(name));
    const path = target(file, spec);
    const found = bringsOnlyTypes
      ? undefined
      : [path, `${path}.ts`, `${path}.tsx`, join(path, 'index.ts'), join(path, 'index.tsx')].find((name) => known.has(name));

    return found ? [found] : [];
  });
}

/** One circle for each place where following the imports comes back to a file on the way. */
function importCircles(next: Map<string, string[]>): string[] {
  const circles: string[] = [];
  const finished = new Set<string>();
  const visit = (file: string, path: string[]) => {
    if (path.includes(file)) {
      return void circles.push([...path.slice(path.indexOf(file)), file].join(' -> '));
    }

    if (finished.has(file)) {
      return;
    }

    for (const nextFile of next.get(file) ?? []) {
      visit(nextFile, [...path, file]);
    }

    finished.add(file);
  };

  for (const file of next.keys()) {
    visit(file, []);
  }

  return circles;
}

test('no files import each other in a circle', () => {
  assert.deepEqual(
    importCircles(
      new Map([
        ['a', ['b']],
        ['b', ['c']],
        ['c', ['b']]
      ])
    ),
    ['b -> c -> b'],
    'a circle is found'
  );
  const all = [...files('src'), ...files('contrib')];
  const known = new Set(all);
  const next = new Map(all.map((file) => [file, loadsFirst(file, known)]));
  assert.ok(next.get('src/main/bootstrap.ts')?.includes('src/main/boot/agent.ts'), 'the imports were found');
  assert.deepEqual(importCircles(next), []);
});

test('what main tells the windows goes through the typed push helper, and only the preload listens', () => {
  const sends = files('src/main').filter(
    (file) => file !== join('src/main', 'push.ts') && /\b(webContents|wc|contents)\??\.send\(/.test(readFileSync(join(root, file), 'utf8'))
  );
  assert.deepEqual(sends, []);
  const listens = [...files('src'), ...files('contrib')].filter(
    (file) => file !== join('src/preload', 'index.ts') && /ipcRenderer/.test(readFileSync(join(root, file), 'utf8'))
  );
  assert.deepEqual(listens, []);
});

test('the window handlers ask the stores: no SQL, no table definitions and no database of their own', () => {
  const handlers = [...files('src/main/ipc'), ...files('src/main').filter((file) => file.endsWith('/ipc.ts'))];
  assert.ok(handlers.length > 5, 'the handlers were found');
  assert.deepEqual(
    offenders(handlers, (source) => /(^|\/)(schema|migrations)$/.test(source) || /^(node:sqlite|drizzle-orm)/.test(source)),
    []
  );
  assert.deepEqual(
    handlers.filter((file) => /\.prepare\(|\.db\b/.test(readFileSync(join(root, file), 'utf8'))),
    []
  );
});

test('what the right pane draws belongs to its own split pane, not to the focused chat', () => {
  const drawn = [
    ...files('src/renderer/src/components/rightpane'),
    ...files('src/renderer/src/components/artifact-editor'),
    ...['ArtifactEditor', 'FilePreview'].map((name) => `src/renderer/src/components/${name}.tsx`),
    'contrib/office/window/OfficeEditor.tsx',
    'contrib/flow/window/FlowEditor.tsx',
    'contrib/flow/window/FlowLinkCard.tsx',
    'contrib/a2ui/window/A2UIEditor.tsx',
    'contrib/a2ui/window/A2UILinkCard.tsx',
    'contrib/html/window/HtmlPreview.tsx',
    'contrib/html/window/HtmlLinkCard.tsx',
    'src/renderer/src/components/ArtifactLinkCard.tsx'
  ];
  assert.deepEqual(
    drawn.filter((file) => /\b(activeId|activeThread|activeProject)\b/.test(readFileSync(join(root, file), 'utf8'))),
    []
  );
});

// What differs between kinds of artifact is said in tables typed by kind (`Record<ArtifactKind, …>`), so a new kind fails the build until
// each table has a row. Code that asks "is this a flow?" in the middle of other work is how a new kind gets half-supported.
const KIND_NAMES = 'flow|a2ui|html';
const KIND_TESTS = new RegExp(`\\b[kK]ind\\s*[!=]==\\s*'(?:${KIND_NAMES})'|case\\s+'(?:${KIND_NAMES})'\\s*:`);
const ONLY_FOR_ONE_KIND = [
  // Tools and cards that exist for a single kind refuse the others.
  'contrib/flow/server/tools.ts',
  'contrib/html/server/tools.ts',
  'contrib/flow/window/FlowLinkCard.tsx',
  'contrib/a2ui/window/A2UILinkCard.tsx',
  'contrib/a2ui/server/tools.ts',
  'contrib/html/window/HtmlLinkCard.tsx'
];

test('code outside the kind tables does not branch on a kind of artifact by name', () => {
  const branching = [
    ...files('src/main'),
    ...files('src/shared'),
    ...files('src/renderer/src/components'),
    ...files('src/renderer/src/state'),
    'src/renderer/src/tabs.ts'
  ]
    .filter((file) => !ONLY_FOR_ONE_KIND.includes(file) && !file.startsWith('src/renderer/src/dev/'))
    .filter((file) => KIND_TESTS.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(
    branching,
    [],
    'Add a row to the tables typed by ArtifactKind (artifact-types.ts, claim-rules.ts PART_RULES, PaneActions.tsx CANVAS_ACTIONS) instead of branching on the kind.'
  );
});

// A feature that adds a kind of artifact says so in its manifest and registers what the kind does; the core names only the two it keeps.
const FEATURE_KIND_NAMES = /'flow'|"flow"|\bflow_[a-z]|\bhtml_(?:create|update)|\ba2ui_[a-z]/;

test('the core does not name a kind of artifact that a feature adds', () => {
  const naming = [...files('src/main'), ...files('src/shared'), ...files('src/renderer/src')]
    .filter((file) => !file.startsWith('src/renderer/src/dev/'))
    .filter((file) => FEATURE_KIND_NAMES.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(naming, []);
});

// The browser's tab, cards and tools are the feature's: the window asks the tab, chat and tool slots, and a layout saved before the
// browser became a feature is migrated in the one file that reads layouts.
test('the window does not name the browser or its tools, nor the computer tools', () => {
  const naming = [...files('src/renderer/src'), ...files('src/shared')]
    .filter((file) => !file.startsWith('src/renderer/src/dev/') && file !== 'src/renderer/src/tabs.ts')
    .filter((file) =>
      /'browser'|contrib:browser|\bbrowser_[a-z]|\bcomputer_[a-z]|\bBrowserTab\b|\bbrowserInfo\b|\bworkingTabs\b|\bcomputerSession\b|\bComputerStatus\b/.test(
        readFileSync(join(root, file), 'utf8')
      )
    );
  assert.deepEqual(naming, []);
});

test('the main process asks the manifests, not the names of the browser and computer tools', () => {
  const naming = [...files('src/main'), ...files('src/shared')]
    .filter((file) => !file.startsWith('src/main/dev/'))
    .filter((file) => /(?:startsWith|test)\(['/^(]*(?:browser|computer)/.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(naming, []);
});

test('a channel is declared in the file of its area, not in the joined contract', () => {
  const declaring = files('src/shared').filter((file) => /^\s+'[a-zA-Z]+:[a-zA-Z]+':\s*\(/m.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(
    declaring.filter((file) => !/-channels\.ts$/.test(file)),
    []
  );
});

// A first-party feature hands the window's handlers over as `Partial<Handlers>`, so the compiler no longer proves that every channel has
// one. This does: a channel that is declared and handled nowhere is a call from the window that never gets an answer.
test('every channel the window can call has a handler in the main process', () => {
  const declared = files('src/shared/ipc')
    .filter((file) => /(-channels|ipc)\.ts$/.test(file))
    .flatMap((file) => [...readFileSync(join(root, file), 'utf8').matchAll(/^\s+'([a-zA-Z]+:[a-zA-Z]+)'\s*:/gm)].map((match) => match[1]));
  const handled = files('src/main')
    .filter((file) => /(^|\/)(ipc\/[^/]+|ipc)\.ts$/.test(file))
    .map((file) => readFileSync(join(root, file), 'utf8'))
    .join('\n');
  assert.ok(declared.length > 100, 'the channels were found');
  assert.deepEqual(
    declared.filter((channel) => !handled.includes(`'${channel}'`)),
    []
  );
});

// The huddle joins through its contrib manifest and the capabilities it declares, never by name.
test('nothing in the main process imports the huddle but the huddle', () => {
  const outside = files('src/main');
  assert.deepEqual(
    offenders(outside, (source) => /(^|\/)contrib\/huddle\//.test(source)),
    []
  );
});

// The huddle keeps its tables in a database of its own (contrib/huddle/server/migrations/): the core's schema and its export do not name them.
test('the core does not name the huddle tables', () => {
  const naming = files('src/main').filter((file) =>
    /\b(huddles|huddleMembers|huddleMessages|huddleQuestions|huddleInbox|huddleTeams|chatHats|huddle_[a-z]+|chat_hats)\b/.test(
      readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
    )
  );
  assert.deepEqual(naming, []);
});

// The huddle is a feature like any other: nothing under src/ names it, bar the two places that must. One says which feature may hold
// capabilities, and one reads layouts saved before the huddle's tabs became a feature's.
test('the core does not name the huddle', () => {
  const allowed = ['src/main/contrib-host/privileged.ts', 'src/renderer/src/tabs.ts'];
  const naming = files('src').filter(
    (file) =>
      /\.(ts|tsx|css|html|json)$/.test(file) &&
      !allowed.includes(file) &&
      /huddle/i.test(readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, ''))
  );
  assert.deepEqual(naming, []);
});

test('headless persistence, server, boot, ipc, and node platform layers do not import electron at runtime', () => {
  const allowed = ['src/main/ipc/electron-ui.ts'];
  const headlessFiles = [
    ...files('src/main/storage'),
    ...files('src/main/domains'),
    ...files('src/main/server'),
    ...files('src/main/boot'),
    ...files('src/main/ipc'),
    ...files('src/main/platform').filter((file) => !file.endsWith('electron-platform.ts'))
  ].filter((file) => !allowed.includes(file));
  const runtimeImports = (file: string) =>
    [...readFileSync(join(root, file), 'utf8').matchAll(/^\s*import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  assert.deepEqual(
    headlessFiles.filter((file) => runtimeImports(file).some((source) => source === 'electron')),
    []
  );
});

test('no file in contrib/ imports node:sqlite or references DatabaseSync', () => {
  const offending = files('contrib').filter((file) => /node:sqlite|\bDatabaseSync\b/.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(offending, []);
});

test('tests import the database driver only through tests/support/db-fixture.ts', () => {
  const importsDirectDriver = (file: string) => /^\s*import\s+(?:type\s+)?[^;]*?from\s+['"]node:sqlite['"]/m.test(readFileSync(join(root, file), 'utf8'));
  const offending = files('tests').filter((file) => file !== 'tests/support/db-fixture.ts' && importsDirectDriver(file));
  assert.deepEqual(offending, []);
});
