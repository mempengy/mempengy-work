// Where the features live, and which code may know about them. A feature (huddle, side chats, sub-agents) keeps its code in its own
// folders (`packages/features/src/<id>` and `packages/shared/src/features/<id>`); the core reaches it through one seam (RunHooks on the
// main side, the tab maps on the renderer side). Which package may import which is checked in `package-boundaries.test.ts`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  coreSource,
  coreSourceFiles,
  desktopSource,
  facadeFolders,
  featureApiSource,
  featureIds,
  featureRegistries,
  featuresSource,
  isFacadeFile,
  isFeatureFile,
  packageNames,
  packagePath,
  productSourceFiles,
  repoRoot,
  serverSource,
  sharedFeaturesSource,
  sharedSource,
  sourceFilesUnder,
  sourceRoots,
  uiSource,
  webSource
} from './support/repo-paths';

const root = repoRoot;
const files = (dir: string): string[] => sourceFilesUnder(dir, { includeDeclarations: true });
const importsOf = (file: string) => [...readFileSync(join(root, file), 'utf8').matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
/** The code of the main process: the engine, the desktop shell and the server. */
const mainProcessFiles = (): string[] => [...files(coreSource), ...files(desktopSource), ...files(serverSource)];
/** The shared package without the halves of features and the facade's contract: plain code both sides use. */
const sharedPlainFiles = (): string[] => files(sharedSource).filter((file) => !isFeatureFile(file) && !isFacadeFile(file));
const isDevFile = (file: string): boolean => file.split('/').includes('dev');
const offenders = (list: string[], bad: (spec: string) => boolean) => list.filter((file) => importsOf(file).some(bad)).map((file) => relative('.', file));

test('the run coordinator and the agent do not import the huddle: it joins through RunHooks', () => {
  const core = [`${coreSource}/runs.ts`, ...files(`${coreSource}/agent`)];
  assert.deepEqual(
    offenders(core, (source) => /(^|\/)huddle\//.test(source)),
    []
  );
});

test('the run, agent and thread code does not name the huddle', () => {
  const core = ['message-submission', 'run-hooks', 'run-turns', 'runs', 'thread-hooks', 'thread-service', 'turn-recorder'].map(
    (name) => `${coreSource}/${name}.ts`
  );
  // A tool's description may tell the model about huddle members: that is wording, not wiring.
  const agent = files(`${coreSource}/agent`).filter((file) => !file.startsWith(`${coreSource}/agent/tools/`));
  // Comments may give the huddle as an example.
  const code = (file: string) => readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
  assert.deepEqual(
    [...core, ...agent].filter((file) => /huddle|\bhats?\b/i.test(code(file))),
    []
  );
});

// The Jobs tab lists sub-agents and workers, so it shows their sections.
test('only the tab maps of the right pane import the features that add tabs', () => {
  const pane = [...files(`${uiSource}/components/rightpane`), `${uiSource}/components/RightPane.tsx`].filter(
    (file) => !/(tab-labels\.ts|TabBody\.tsx|JobsTab\.tsx)$/.test(file)
  );
  assert.deepEqual(
    offenders(pane, (source) => /^@\/(huddle|side-chats|subagents)\//.test(source) || /\/(huddle|side-chats|subagents)\//.test(source)),
    []
  );
});

test('the window reaches the huddle only through its registration and the tab maps', () => {
  const seams = [`${webSource}/main.tsx`, `${uiSource}/components/rightpane/TabBody.tsx`, `${uiSource}/components/rightpane/tab-labels.ts`];
  // The preview's stand-in for the main process answers for the huddle too.
  const core = [...files(uiSource), ...files(webSource)].filter((file) => !isDevFile(file) && !seams.includes(file));
  assert.deepEqual(
    offenders(core, (source) => /(^|\/)huddle\//.test(source)),
    []
  );
});

test('huddle code lives in huddle folders, not loose beside unrelated files', () => {
  const loose = [coreSource, sharedSource, uiSource].flatMap((entry) =>
    readdirSync(join(root, entry))
      .filter((entry) => /^(huddle|hat)[-.]/.test(entry))
      .map((directoryName) => join(entry, directoryName))
  );
  assert.deepEqual(loose, []);
});

// ---- features ----

/** The three files the core may import: each lists the features for one side. */
const SEAMS = [`${featuresSource}/main`, `${featuresSource}/renderer`, `${sharedFeaturesSource}/registry`];
const features = featureIds();
/** Every file of a feature: its own folder in the features package, and its manifest, common code and copy in the shared package. */
const filesOfFeature = (feature: string): string[] => [...files(`${featuresSource}/${feature}`), ...files(`${sharedFeaturesSource}/${feature}`)];
/** The `@mempengy/<name>/` aliases of the workspace, each with the source folder it stands for. */
const ALIASES = packageNames().map((name) => ({ prefix: `@mempengy/${name}/`, folder: `${packagePath(name)}/src/` }));
/** Where an import lands, from the repository root; a package that is not in the workspace stays as written. */
const target = (file: string, spec: string) => {
  if (spec.startsWith('.')) {
    return join(dirname(file), spec);
  }

  if (spec.startsWith('@/')) {
    return spec.replace(/^@\//, `${uiSource}/`);
  }

  const alias = ALIASES.find((entry) => spec.startsWith(entry.prefix));

  return alias ? `${alias.folder}${spec.slice(alias.prefix.length)}` : spec;
};

const reaches = (list: string[], bad: (file: string, to: string) => boolean) =>
  list.flatMap((file) =>
    importsOf(file)
      .map((source) => target(file, source))
      .filter((to) => bad(file, to))
      .map((to) => `${file}: ${to}`)
  );
/** The feature a path belongs to, whether it sits in the features package or in the shared package. */
const featureOf = (path: string) =>
  features.find((feature) =>
    [featuresSource, sharedFeaturesSource].some((folder) => path === `${folder}/${feature}` || path.startsWith(`${folder}/${feature}/`))
  );
const isFeaturePath = (path: string) => path.startsWith(`${featuresSource}/`) || path.startsWith(`${sharedFeaturesSource}/`);

test('the core reaches the features only through their three registry files', () => {
  assert.deepEqual(
    // The dev fixtures and checks use a feature's own code; they are not shipped.
    reaches(coreSourceFiles(), (file, to) => isFeaturePath(to) && !SEAMS.includes(to) && !isDevFile(file)),
    []
  );
});

test('a feature does not import another one, or the registries', () => {
  const own = features.flatMap(filesOfFeature);
  assert.deepEqual(
    reaches(own, (importer, to) => isFeaturePath(to) && featureOf(to) !== featureOf(importer)),
    []
  );
});

test('each side of a feature stays on its side', () => {
  const engineAndShells = `(?:${[coreSource, desktopSource, serverSource, `${packagePath('cli')}/src`].map((folder) => folder.replaceAll('/', '\\/')).join('|')})`;
  const windowAndPage = `(?:${[uiSource, webSource].map((folder) => folder.replaceAll('/', '\\/')).join('|')})`;
  const own = (sides: string) => `${featuresSource.replaceAll('/', '\\/')}\\/[^/]+\\/(?:${sides})$`;
  const sides = {
    main: { entry: (feature: string) => `${featuresSource}/${feature}/main.ts`, bad: new RegExp(`^(?:${windowAndPage}|${own('renderer|state')})`) },
    renderer: { entry: (feature: string) => `${featuresSource}/${feature}/renderer.ts`, bad: new RegExp(`^(?:${engineAndShells}|${own('main|store|tools')})`) },
    shared: {
      entry: (feature: string) => `${sharedFeaturesSource}/${feature}/shared.ts`,
      bad: new RegExp(`^(?:${engineAndShells}|${windowAndPage}|${own('main|renderer')})`)
    }
  };
  for (const [name, { entry, bad }] of Object.entries(sides)) {
    const entries = features.map(entry).filter((file) => files(dirname(file)).includes(file));
    assert.ok(entries.length > 0, `${name} entries were found`);
    assert.deepEqual(
      reaches(entries, (_, to) => bad.test(to)),
      [],
      name
    );
  }

  const views = features.flatMap(filesOfFeature).filter((file) => file.endsWith('.tsx'));
  assert.deepEqual(
    reaches(views, (_, to) => new RegExp(`^${engineAndShells}`).test(to)),
    []
  );
});

test('the registries hold nothing but features', () => {
  const registries = SEAMS.map((seam) => `${seam}.ts`);
  const registryTypes = [`${sharedSource}/contrib`, `${coreSource}/contrib-host/types`, `${uiSource}/contrib-host/types`];
  assert.deepEqual(
    reaches(registries, (_, to) => !featureOf(to) && !registryTypes.includes(to)),
    []
  );
});

/**
 * What a feature may import from the packages around it: the facade (`packages/feature-api`, which only re-exports, and the shared
 * package's `feature-api` folder) and the design system's parts. A core refactor has to keep the facade's names working and nothing else,
 * so add to it deliberately, one name at a time. Packages from npm are free.
 */
const OPEN_TO_FEATURES = [...facadeFolders, `${uiSource}/components/ui/`];

test('a feature imports only the facade and the design system from the core', () => {
  const open = (to: string) => OPEN_TO_FEATURES.some((openPath) => to.startsWith(openPath));
  const isWorkspaceSource = (to: string) => sourceRoots().some((folder) => to.startsWith(`${folder}/`));
  assert.deepEqual(
    reaches(features.flatMap(filesOfFeature), (_, to) => isWorkspaceSource(to) && !isFeaturePath(to) && !open(to)),
    []
  );
});

test('the facade only re-exports, so the core stays free to move what is behind it', () => {
  const logic = files(featureApiSource).filter((file) => {
    const code = readFileSync(join(root, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+'[^']+';/g, '');

    return code.trim() !== '';
  });
  assert.deepEqual(logic, []);
});

test('every half of a feature is listed in its registry', () => {
  const halves = [
    { side: 'main', file: (feature: string) => `${featuresSource}/${feature}/main.ts`, registry: featureRegistries.main },
    { side: 'renderer', file: (feature: string) => `${featuresSource}/${feature}/renderer.ts`, registry: featureRegistries.renderer },
    { side: 'shared', file: (feature: string) => `${sharedFeaturesSource}/${feature}/shared.ts`, registry: featureRegistries.shared }
  ];
  const missing = features.flatMap((feature) =>
    halves
      .filter(({ file, registry, side }) => filesOfFeature(feature).includes(file(feature)) && !importsOf(registry).includes(`./${feature}/${side}`))
      .map(({ file, registry }) => `${file(feature)} is not listed in ${registry}`)
  );
  assert.deepEqual(missing, []);
});

test('a capitalized file exports the component it is named after', () => {
  const misnamed = [...files(uiSource), ...files(webSource), ...features.flatMap(filesOfFeature)].filter((file) => {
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
  const all = productSourceFiles();
  const known = new Set(all);
  const next = new Map(all.map((file) => [file, loadsFirst(file, known)]));
  assert.ok(next.get(`${desktopSource}/bootstrap.ts`)?.includes(`${coreSource}/boot/agent.ts`), 'the imports were found');
  assert.deepEqual(importCircles(next), []);
});

test('what main tells the windows goes through the typed push helper, and only the preload listens', () => {
  const sends = mainProcessFiles().filter(
    (file) => file !== `${coreSource}/push.ts` && /\b(webContents|wc|contents)\??\.send\(/.test(readFileSync(join(root, file), 'utf8'))
  );
  assert.deepEqual(sends, []);
  const listens = productSourceFiles().filter(
    (file) => file !== `${desktopSource}/preload/index.ts` && /ipcRenderer/.test(readFileSync(join(root, file), 'utf8'))
  );
  assert.deepEqual(listens, []);
});

test('the window handlers ask the stores: no SQL, no table definitions and no database of their own', () => {
  const handlers = [...files(`${coreSource}/ipc`), ...mainProcessFiles().filter((file) => file.endsWith('/ipc.ts'))];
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
    ...files(`${uiSource}/components/rightpane`),
    ...files(`${uiSource}/components/artifact-editor`),
    ...['ArtifactEditor', 'FilePreview'].map((name) => `${uiSource}/components/${name}.tsx`),
    `${featuresSource}/office/window/OfficeEditor.tsx`,
    `${featuresSource}/flow/window/FlowEditor.tsx`,
    `${featuresSource}/flow/window/FlowLinkCard.tsx`,
    `${featuresSource}/a2ui/window/A2UIEditor.tsx`,
    `${featuresSource}/a2ui/window/A2UILinkCard.tsx`,
    `${featuresSource}/html/window/HtmlPreview.tsx`,
    `${featuresSource}/html/window/HtmlLinkCard.tsx`,
    `${uiSource}/components/ArtifactLinkCard.tsx`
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
  `${featuresSource}/flow/server/tools.ts`,
  `${featuresSource}/html/server/tools.ts`,
  `${featuresSource}/flow/window/FlowLinkCard.tsx`,
  `${featuresSource}/a2ui/window/A2UILinkCard.tsx`,
  `${featuresSource}/a2ui/server/tools.ts`,
  `${featuresSource}/html/window/HtmlLinkCard.tsx`
];

test('code outside the kind tables does not branch on a kind of artifact by name', () => {
  const branching = [...mainProcessFiles(), ...sharedPlainFiles(), ...files(`${uiSource}/components`), ...files(`${uiSource}/state`), `${uiSource}/tabs.ts`]
    .filter((file) => !ONLY_FOR_ONE_KIND.includes(file) && !isDevFile(file))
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
  const naming = [...mainProcessFiles(), ...sharedPlainFiles(), ...files(uiSource), ...files(webSource)]
    .filter((file) => !isDevFile(file))
    .filter((file) => FEATURE_KIND_NAMES.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(naming, []);
});

// The browser's tab, cards and tools are the feature's: the window asks the tab, chat and tool slots, and a layout saved before the
// browser became a feature is migrated in the one file that reads layouts.
test('the window does not name the browser or its tools, nor the computer tools', () => {
  const naming = [...files(uiSource), ...files(webSource), ...sharedPlainFiles()]
    .filter((file) => !isDevFile(file) && file !== `${uiSource}/tabs.ts`)
    .filter((file) =>
      /'browser'|contrib:browser|\bbrowser_[a-z]|\bcomputer_[a-z]|\bBrowserTab\b|\bbrowserInfo\b|\bworkingTabs\b|\bcomputerSession\b|\bComputerStatus\b/.test(
        readFileSync(join(root, file), 'utf8')
      )
    );
  assert.deepEqual(naming, []);
});

test('the main process asks the manifests, not the names of the browser and computer tools', () => {
  const naming = [...mainProcessFiles(), ...sharedPlainFiles()]
    .filter((file) => !isDevFile(file))
    .filter((file) => /(?:startsWith|test)\(['/^(]*(?:browser|computer)/.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(naming, []);
});

test('a channel is declared in the file of its area, not in the joined contract', () => {
  const declaring = sharedPlainFiles().filter((file) => /^\s+'[a-zA-Z]+:[a-zA-Z]+':\s*\(/m.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(
    declaring.filter((file) => !/-channels\.ts$/.test(file)),
    []
  );
});

// A first-party feature hands the window's handlers over as `Partial<Handlers>`, so the compiler no longer proves that every channel has
// one. This does: a channel that is declared and handled nowhere is a call from the window that never gets an answer.
test('every channel the window can call has a handler in the main process', () => {
  const declared = files(`${sharedSource}/ipc`)
    .filter((file) => /(-channels|ipc)\.ts$/.test(file))
    .flatMap((file) => [...readFileSync(join(root, file), 'utf8').matchAll(/^\s+'([a-zA-Z]+:[a-zA-Z]+)'\s*:/gm)].map((match) => match[1]));
  const handled = mainProcessFiles()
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
  const outside = mainProcessFiles();
  assert.deepEqual(
    offenders(outside, (source) => /(^|\/)features\/huddle\//.test(source)),
    []
  );
});

// The huddle keeps its tables in a database of its own (packages/features/src/huddle/server/migrations/): the core's schema and its export do not name them.
test('the core does not name the huddle tables', () => {
  const naming = mainProcessFiles().filter((file) =>
    /\b(huddles|huddleMembers|huddleMessages|huddleQuestions|huddleInbox|huddleTeams|chatHats|huddle_[a-z]+|chat_hats)\b/.test(
      readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
    )
  );
  assert.deepEqual(naming, []);
});

// The huddle is a feature like any other: nothing outside the features names it, bar the two places that must. One says which feature may hold
// capabilities, and one reads layouts saved before the huddle's tabs became a feature's.
test('the core does not name the huddle', () => {
  const allowed = [`${coreSource}/contrib-host/privileged.ts`, `${uiSource}/tabs.ts`];
  const naming = coreSourceFiles().filter(
    (file) =>
      /\.(ts|tsx|css|html|json)$/.test(file) &&
      !allowed.includes(file) &&
      /huddle/i.test(readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, ''))
  );
  assert.deepEqual(naming, []);
});

test('headless persistence, server, boot, ipc, and node platform layers do not import electron at runtime', () => {
  const allowed = [`${coreSource}/ipc/electron-ui.ts`];
  const headlessFiles = [
    ...files(`${coreSource}/storage`),
    ...files(`${coreSource}/domains`),
    ...files(serverSource),
    ...files(`${coreSource}/boot`),
    ...files(`${coreSource}/ipc`),
    ...files(`${coreSource}/platform`).filter((file) => !file.endsWith('electron-platform.ts'))
  ].filter((file) => !allowed.includes(file));
  const runtimeImports = (file: string) =>
    [...readFileSync(join(root, file), 'utf8').matchAll(/^\s*import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  assert.deepEqual(
    headlessFiles.filter((file) => runtimeImports(file).some((source) => source === 'electron')),
    []
  );
});

test('no file of a feature imports node:sqlite or references DatabaseSync', () => {
  const offending = features.flatMap(filesOfFeature).filter((file) => /node:sqlite|\bDatabaseSync\b/.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(offending, []);
});

test('tests import the database driver only through tests/support/db-fixture.ts', () => {
  const importsDirectDriver = (file: string) => /^\s*import\s+(?:type\s+)?[^;]*?from\s+['"]node:sqlite['"]/m.test(readFileSync(join(root, file), 'utf8'));
  const offending = files('tests').filter((file) => file !== 'tests/support/db-fixture.ts' && importsDirectDriver(file));
  assert.deepEqual(offending, []);
});
