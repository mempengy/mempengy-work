// Which package may import which. The repository is a set of workspace packages (`packages/*`, `apps/*`, `modules/*`); a package reaches
// another only by its name (`@mempengy/<name>/...`), and only along the arrows below. A package that is meant to run in the window or on
// any host (shared, ui, themes, hub-sdk) also imports nothing from Node or Electron, and the engine (core) and the features import
// Electron only from the files listed here. This test is the guardrail of the repository reorganization: see
// docs/repo-reorganization-plan.md. The two lists of accepted debt (KNOWN_VIOLATIONS and ELECTRON_IN_*) may only shrink.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from '@babel/parser';
import { filesUnder, fromRoot, workspacePackages } from './support/repo-paths';

/** What each package may import from this repository. A package may always import itself. `modules` stands for every package in `modules/`. */
export const ALLOWED_IMPORTS: Record<string, readonly string[]> = {
  shared: ['themes'],
  themes: [],
  core: ['shared', 'themes', 'hub-sdk'],
  ui: ['shared', 'themes'],
  'feature-api': ['shared', 'themes', 'core', 'ui'],
  features: ['shared', 'themes', 'core', 'ui', 'feature-api'],
  web: ['shared', 'themes', 'ui', 'features', 'feature-api', 'core'],
  server: ['shared', 'themes', 'core', 'features', 'feature-api', 'hub-sdk', 'modules'],
  desktop: ['shared', 'themes', 'core', 'features', 'feature-api', 'server', 'hub-sdk', 'modules'],
  cli: ['shared', 'themes', 'core', 'features', 'feature-api'],
  'hub-sdk': [],
  modules: ['hub-sdk']
};

/** Packages that run in the window or on any host: they import no Node module and no Electron. */
const PORTABLE_PACKAGES = ['shared', 'ui', 'themes', 'hub-sdk'];
/** Packages that hold Node-only code, which a portable package must not import either. */
const NODE_ONLY_PACKAGES = ['electron', 'better-sqlite3', 'node-pty', 'pg', 'mysql2', 'chokidar', '@napi-rs/canvas'];

/**
 * Files of the engine that import Electron at run time. The engine is meant to run without Electron, so the list may only shrink:
 * remove a file when it stops importing Electron (the test fails until you do). Importing Electron's types (`import type`) is fine.
 */
export const ELECTRON_IN_CORE: readonly string[] = [
  'packages/core/src/drag-indicator.ts',
  'packages/core/src/open-folder.ts',
  'packages/core/src/platform/electron-platform.ts',
  'packages/core/src/thumbnail.ts',
  'packages/core/src/window.ts'
];

/** The same for the features. A feature gets its native views and screen control from the host through `FeatureContext`. */
export const ELECTRON_IN_FEATURES: readonly string[] = [
  'packages/features/src/browser/dev/actions-spike.ts',
  'packages/features/src/browser/dev/spike.ts',
  'packages/features/src/browser/dev/tabs-spike.ts',
  'packages/features/src/browser/server/manager.ts',
  'packages/features/src/browser/server/service.ts',
  'packages/features/src/browser/server/shot.ts',
  'packages/features/src/computer/server/cursor-window.ts',
  'packages/features/src/computer/server/feature.ts',
  'packages/features/src/computer/server/floating.ts',
  'packages/features/src/computer/server/overlay.ts'
];

/** The packages whose files may import Electron at run time only where listed. */
const ELECTRON_LISTS: Record<string, readonly string[]> = { core: ELECTRON_IN_CORE, features: ELECTRON_IN_FEATURES };

/**
 * Violations of the rules above that exist today, each as `<rule>: <file> -> <what it imports>`. Being on this list is a debt, not a
 * permission: the list may only shrink, and the test fails when an entry stops being a violation, so it gets cleaned up.
 */
export const KNOWN_VIOLATIONS: readonly string[] = [
  // The Office engine (the slides and sheets code) sits in the shared package but reads files and draws with a native canvas: it belongs in
  // the office feature's server half, with the window calling it through the IPC contract.
  'portable: packages/shared/src/features/office/common/engine/office-create.ts -> node:fs',
  'portable: packages/shared/src/features/office/common/engine/office-edit.ts -> node:fs',
  'portable: packages/shared/src/features/office/common/engine/office.ts -> @napi-rs/canvas',
  'portable: packages/shared/src/features/office/common/engine/pptx-icons.ts -> @napi-rs/canvas',
  'portable: packages/shared/src/features/office/common/engine/pptx-parts.ts -> node:path',
  'portable: packages/shared/src/features/office/common/engine/pptx-replace.ts -> @napi-rs/canvas',
  // The theme's HTML helper reads index.html with node:fs for the Vite build.
  'portable: packages/themes/src/active-html.ts -> node:fs'
];

export interface ImportedSpecifier {
  specifier: string;
  /** Whether the import brings only types, and so leaves nothing behind at run time. */
  isTypeOnly: boolean;
}

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';
const isTypeKind = (kind: unknown) => kind === 'type';

const isDeclarationWithSource = (node: Node) =>
  (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && isNode(node['source']);
const isLoadCall = (callee: Node) => callee.type === 'Import' || (callee.type === 'Identifier' && /^(?:node)?require$/i.test(String(callee['name'])));

/** The module one syntax node asks for, if it asks for one. */
function importOf(node: Node): ImportedSpecifier | undefined {
  if (isDeclarationWithSource(node)) {
    const kind = node.type === 'ImportDeclaration' ? node['importKind'] : node['exportKind'];
    const specifiers = (node['specifiers'] as Node[] | undefined) ?? [];
    const isTypeOnly =
      isTypeKind(kind) || (specifiers.length > 0 && specifiers.every((specifier) => isTypeKind(specifier['importKind'] ?? specifier['exportKind'])));

    return { specifier: String((node['source'] as Node)['value']), isTypeOnly };
  }

  if (node.type === 'CallExpression') {
    const [argument] = node['arguments'] as Node[];

    return isLoadCall(node['callee'] as Node) && argument?.type === 'StringLiteral' ? { specifier: String(argument['value']), isTypeOnly: false } : undefined;
  }

  const reference = node['argument'] ?? node['expression'];
  if ((node.type === 'TSImportType' || node.type === 'TSExternalModuleReference') && isNode(reference) && reference.type === 'StringLiteral') {
    return { specifier: String(reference['value']), isTypeOnly: node.type === 'TSImportType' };
  }

  return undefined;
}

/** Every module a file asks for: static imports, `export ... from`, dynamic `import()`, `require()` and `import('x').T` types. */
export function importsIn(source: string, fileName = 'file.ts'): ImportedSpecifier[] {
  const found: ImportedSpecifier[] = [];
  const visit = (node: Node) => {
    const imported = importOf(node);
    if (imported) {
      found.push(imported);
    }

    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isNode(child)) {
          visit(child);
        }
      }
    }
  };

  visit(parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'], sourceFilename: fileName }).program as unknown as Node);

  return found;
}

export interface SourceFile {
  /** Root-relative path with forward slashes. */
  path: string;
  source: string;
}

const workspace = () => workspacePackages();

/** The package name of a root-relative path (`packages/core/...` is `core`), or undefined for a file outside the workspace. */
export const packageOfPath = (path: string, packages = workspace()): string | undefined => packages.find((entry) => path.startsWith(`${entry.folder}/`))?.name;

/** The rule table row of a package: the modules share one. */
const ruleKey = (name: string, packages = workspace()): string =>
  packages.find((entry) => entry.name === name)?.folder.startsWith('modules/') ? 'modules' : name;

/** The workspace package an import lands in, or undefined for an import of an npm package or a file of the same package. */
export function packageOfImport(file: string, specifier: string, packages = workspace()): string | undefined {
  const own = packageOfPath(file, packages);
  if (specifier.startsWith('@/')) {
    return own !== 'ui' && packages.some((entry) => entry.name === 'ui') ? 'ui' : undefined;
  }

  const named = /^@mempengy\/([^/]+)/.exec(specifier)?.[1];
  if (named && packages.some((entry) => entry.name === named)) {
    return named === own ? undefined : named;
  }

  if (specifier.startsWith('.')) {
    const target = packageOfPath(`${join(dirname(file), specifier).split('\\').join('/')}/`, packages);

    return target && target !== own ? target : undefined;
  }

  return undefined;
}

const isNodeModule = (specifier: string) => specifier.startsWith('node:') || builtinModules.includes(specifier.split('/')[0] ?? '');
const isNodeOnly = (specifier: string) => NODE_ONLY_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
const isTestFile = (path: string) => /\.test\.tsx?$/.test(path) || path.split('/').includes('__tests__');

export interface Violation {
  /** `<rule>: <file> -> <what it imports>`; a rule is `layer`, `relative`, `portable` or `electron`. */
  key: string;
  message: string;
}

/** What one import of a file breaks, if anything: the rule and the message of each break. */
function breaksOf(path: string, own: string, { specifier, isTypeOnly }: ImportedSpecifier, packages: { name: string; folder: string }[]): Violation[] {
  const broken: Violation[] = [];
  const rules = ALLOWED_IMPORTS[ruleKey(own, packages)];
  const target = packageOfImport(path, specifier, packages);
  if (target && rules && !rules.includes(ruleKey(target, packages))) {
    broken.push({ key: `layer: ${path} -> ${target}`, message: `${own} may not import ${target} (${specifier})` });
  }

  if (specifier.startsWith('.') && target) {
    broken.push({
      key: `relative: ${path} -> ${specifier}`,
      message: `reach ${target} by its name (@mempengy/${target}/...), not by a relative path (${specifier})`
    });
  }

  if (PORTABLE_PACKAGES.includes(own) && (isNodeModule(specifier) || isNodeOnly(specifier))) {
    broken.push({ key: `portable: ${path} -> ${specifier}`, message: `${own} runs in the window and on any host: it may not import ${specifier}` });
  }

  const listed = ELECTRON_LISTS[own];
  const isAllowedHere = isTypeOnly || listed?.includes(path);
  if (specifier === 'electron' && ((listed && !isAllowedHere) || ruleKey(own, packages) === 'modules')) {
    broken.push({ key: `electron: ${path} -> electron`, message: `${own} may not import electron at run time (import type is fine in core and features)` });
  }

  return broken;
}

/** Every violation of the rules in the given files, without those on the lists of accepted debt. Pure: it reads nothing but its argument. */
export function findViolations(sourceFiles: SourceFile[], packages = workspace()): Violation[] {
  const violations = new Map<string, Violation>();
  for (const { path, source } of sourceFiles) {
    const own = packageOfPath(path, packages);
    if (!own || isTestFile(path)) {
      continue;
    }

    if (!ALLOWED_IMPORTS[ruleKey(own, packages)]) {
      violations.set(`layer: ${path} -> ${own}`, { key: `layer: ${path} -> ${own}`, message: `${own} has no row in ALLOWED_IMPORTS: add it` });
    }

    for (const imported of importsIn(source, path)) {
      for (const broken of breaksOf(path, own, imported, packages)) {
        violations.set(broken.key, broken);
      }
    }
  }

  return [...violations.values()];
}

/** Files of the electron lists that no longer import electron at run time, or no longer exist. */
export function staleElectronEntries(sourceFiles: SourceFile[], list: readonly string[]): string[] {
  return list.filter((path) => {
    const file = sourceFiles.find((candidate) => candidate.path === path);

    return !file || !importsIn(file.source, path).some((entry) => entry.specifier === 'electron' && !entry.isTypeOnly);
  });
}

const allSourceFiles = (): SourceFile[] =>
  workspace()
    .flatMap((entry) => filesUnder(entry.folder, /\.tsx?$/, ['node_modules', 'dist', 'out', 'build']))
    .filter((path) => !path.endsWith('.d.ts'))
    .map((path) => ({ path, source: readFileSync(fromRoot(path), 'utf8') }));

const files = allSourceFiles();

test('the scan finds the packages and their files', () => {
  const names = workspace().map((entry) => entry.name);
  for (const name of ['shared', 'core', 'ui', 'themes', 'features', 'feature-api', 'desktop', 'server', 'web', 'cli']) {
    assert.ok(names.includes(name), `package ${name}`);
  }

  assert.ok(files.length > 1000, 'the files were found');
  assert.ok(files.some((file) => packageOfPath(file.path) === 'core'));
});

test('imports are read in every form', () => {
  const found = importsIn(`
    import a from 'a';
    import type { B } from 'b';
    import { type C, type D } from 'c';
    import { e, type F } from 'e';
    import 'side-effect';
    export { g } from 'g';
    export type { H } from 'h';
    export * from 'i';
    const j = await import('j');
    const k = require('k');
    const m = nodeRequire('m');
    type L = import('l').L;
    // import 'in-a-comment';
    const text = "from 'in-a-string'";
  `);
  assert.deepEqual(
    found.map((entry) => `${entry.specifier}${entry.isTypeOnly ? ':type' : ''}`),
    ['a', 'b:type', 'c:type', 'e', 'side-effect', 'g', 'h:type', 'i', 'j', 'k', 'm', 'l:type']
  );
});

test('the checker names a planted violation', () => {
  const planted: SourceFile[] = [
    { path: 'packages/core/src/a.ts', source: "import { x } from '@mempengy/features/main';" },
    { path: 'packages/core/src/b.ts', source: "export { y } from '../../ui/src/y';" },
    { path: 'packages/shared/src/c.ts', source: "import { readFileSync } from 'node:fs'; import path from 'path'; import('electron');" },
    { path: 'packages/ui/src/d.ts', source: "import type { App } from 'electron'; import { z } from '@mempengy/core/z';" },
    { path: 'packages/core/src/e.ts', source: "import { app } from 'electron';" },
    { path: 'packages/core/src/f.ts', source: "import type { App } from 'electron';" },
    { path: 'packages/shared/src/g.test.ts', source: "import fs from 'node:fs';" },
    { path: 'packages/core/src/h.ts', source: "import { s } from '@mempengy/shared/s'; import { t } from './t';" }
  ];
  assert.deepEqual(
    findViolations(planted).map((violation) => violation.key),
    [
      'layer: packages/core/src/a.ts -> features',
      'layer: packages/core/src/b.ts -> ui',
      'relative: packages/core/src/b.ts -> ../../ui/src/y',
      'portable: packages/shared/src/c.ts -> node:fs',
      'portable: packages/shared/src/c.ts -> path',
      'portable: packages/shared/src/c.ts -> electron',
      'portable: packages/ui/src/d.ts -> electron',
      'layer: packages/ui/src/d.ts -> core',
      'electron: packages/core/src/e.ts -> electron'
    ]
  );
});

test('a listed file may import electron, and a listed file that no longer does is stale', () => {
  const listed = ELECTRON_IN_CORE[0] ?? 'packages/core/src/window.ts';
  assert.deepEqual(findViolations([{ path: listed, source: "import { app } from 'electron';" }]), []);
  assert.deepEqual(staleElectronEntries([{ path: listed, source: "import type { App } from 'electron';" }], [listed]), [listed]);
  assert.deepEqual(staleElectronEntries([{ path: listed, source: "const { app } = nodeRequire('electron');" }], [listed]), []);
});

test('the packages import each other only along the allowed arrows', () => {
  const found = findViolations(files)
    .filter((violation) => /^(layer|relative):/.test(violation.key))
    .map((violation) => violation.key);
  const unexpected = found.filter((key) => !KNOWN_VIOLATIONS.includes(key));
  assert.deepEqual(unexpected, [], 'Import the package by its name, along the arrows in ALLOWED_IMPORTS, or move the code.');
});

test('shared, ui, themes and hub-sdk import no Node module and no Electron', () => {
  const found = findViolations(files)
    .filter((violation) => violation.key.startsWith('portable:'))
    .map((violation) => violation.key);
  const unexpected = found.filter((key) => !KNOWN_VIOLATIONS.includes(key));
  assert.deepEqual(unexpected, [], 'Move the Node code into core, or an app, and give this code a port it can call.');
});

test('the engine and the features import Electron only from the listed files', () => {
  const found = findViolations(files)
    .filter((violation) => violation.key.startsWith('electron:') && /: (packages\/core|packages\/features)\//.test(violation.key))
    .map((violation) => violation.key);
  const unexpected = found.filter((key) => !KNOWN_VIOLATIONS.includes(key));
  assert.deepEqual(unexpected, [], 'Reach Electron through a port the host passes in, or add the file to its list in this test (the list may only shrink).');
});

test('the electron lists hold only files that still import electron at run time', () => {
  assert.deepEqual(staleElectronEntries(files, ELECTRON_IN_CORE), [], 'Take these off ELECTRON_IN_CORE.');
  assert.deepEqual(staleElectronEntries(files, ELECTRON_IN_FEATURES), [], 'Take these off ELECTRON_IN_FEATURES.');
});

test('every known violation is still a violation', () => {
  const current = new Set(findViolations(files).map((violation) => violation.key));
  assert.deepEqual(
    KNOWN_VIOLATIONS.filter((key) => !current.has(key)),
    [],
    'Fixed: take these off KNOWN_VIOLATIONS.'
  );
});
