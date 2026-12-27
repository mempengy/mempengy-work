// Where things live in the repository. Tests that scan or open repository files take their paths from here, so a move of a package or a
// config file is a change to this one file and not to every test.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export const repoRoot = join(import.meta.dirname, '..', '..');

export const packagesDirectory = join(repoRoot, 'packages');
export const appsDirectory = join(repoRoot, 'apps');

/** Root-relative path of a workspace package or app, for example `packagePath('core')`. */
export const packagePath = (name: string): string => (existsSync(join(appsDirectory, name)) ? `apps/${name}` : `packages/${name}`);
/** Root-relative path of the source folder of a workspace package or app. */
export const packageSourcePath = (name: string): string => `${packagePath(name)}/src`;
/** Absolute path of a root-relative path. */
export const fromRoot = (path: string): string => join(repoRoot, path);

/** The workspace names under `packages/` and `apps/`. */
export const packageNames = (): string[] => [...directories(packagesDirectory), ...directories(appsDirectory)];
/** Root-relative source folders of every workspace package and app that has one. */
export const sourceRoots = (): string[] =>
  packageNames()
    .map(packageSourcePath)
    .filter((path) => existsSync(fromRoot(path)));

function directories(directory: string): string[] {
  return existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
}

/** Root-relative paths of the files under a root-relative folder whose name matches `pattern`, sorted; folders in `skipFolders` are not entered. */
export function filesUnder(path: string, pattern: RegExp, skipFolders: string[] = []): string[] {
  const absolute = fromRoot(path);
  if (!existsSync(absolute)) {
    return [];
  }

  return readdirSync(absolute)
    .sort()
    .flatMap((entry) => {
      const entryPath = `${path}/${entry}`;

      if (statSync(fromRoot(entryPath)).isDirectory()) {
        return entry === 'node_modules' || skipFolders.includes(entry) ? [] : filesUnder(entryPath, pattern, skipFolders);
      }

      return pattern.test(entry) ? [entryPath] : [];
    });
}

/** Root-relative paths of the TypeScript sources (declaration files only when asked for) under a root-relative folder, sorted. */
export const sourceFilesUnder = (path: string, { includeDeclarations = false } = {}): string[] =>
  filesUnder(path, /\.tsx?$/).filter((file) => includeDeclarations || !file.endsWith('.d.ts'));

/** Every workspace package: the libraries in `packages/`, the apps in `apps/` and the publishable modules in `modules/`. */
export const workspacePackages = (): { name: string; folder: string }[] =>
  ['packages', 'apps', 'modules'].flatMap((parent) => directories(fromRoot(parent)).map((name) => ({ name, folder: `${parent}/${name}` })));

/** The files of a feature: its own package and the manifest/common/copy half inside the shared package. */
export const isFeatureFile = (path: string): boolean => path.startsWith(`${featuresSource}/`) || path.startsWith(`${sharedFeaturesSource}/`);
/** The product source files that belong to no feature: the platform the features plug into. */
export const coreSourceFiles = (): string[] => productSourceFiles().filter((path) => !isFeatureFile(path));
/** The product source files that belong to a feature. */
export const featureSourceFiles = (): string[] => productSourceFiles().filter(isFeatureFile);

/** Every product source file (all workspace packages and apps), root-relative. */
export const productSourceFiles = (): string[] => sourceRoots().flatMap((path) => sourceFilesUnder(path));

// Packages and apps by role. The feature code is split in two: the manifest and the code both sides share, and the feature itself.
export const sharedSource = packageSourcePath('shared');
export const themesSource = packageSourcePath('themes');
export const coreSource = packageSourcePath('core');
export const uiSource = packageSourcePath('ui');
export const featureApiSource = packageSourcePath('feature-api');
export const featuresSource = packageSourcePath('features');
export const desktopSource = packageSourcePath('desktop');
export const serverSource = packageSourcePath('server');
export const webSource = packageSourcePath('web');
export const cliSource = packageSourcePath('cli');
/** The manifest, common code and copy of each feature: `<sharedFeaturesSource>/<id>/`. */
export const sharedFeaturesSource = `${sharedSource}/features`;

/** The folders of the facade features import: its re-exporting entry points, and the shared contract and types they re-export. */
export const facadeFolders = [`${featureApiSource}/`, `${sharedSource}/feature-api/`];
export const isFacadeFile = (path: string): boolean => facadeFolders.some((folder) => path.startsWith(folder));

/** The ids of the features. */
export const featureIds = (): string[] => directories(fromRoot(featuresSource));

/** The three registry files of the features, one per side. */
export const featureRegistries = {
  main: `${featuresSource}/main.ts`,
  renderer: `${featuresSource}/renderer.ts`,
  shared: `${sharedFeaturesSource}/registry.ts`
};

export const indexHtmlPath = (): string => `${packagePath('web')}/index.html`;
export const themeFolder = (themeId: string): string => `${themesSource}/${themeId}`;
export const domainsSource = `${coreSource}/domains`;
export const storageSource = `${coreSource}/storage`;
export const evalsFolder = 'evals';
export const skillsFolder = 'skills';

/** The packaging configuration moved with the desktop app; look in the old and the new place so only this helper knows. */
export function electronBuilderPath(): string {
  const candidates = [`${packagePath('desktop')}/electron-builder.yml`, 'electron-builder.yml'];

  return candidates.find((path) => existsSync(fromRoot(path))) ?? candidates[0]!;
}

export const readRepoFile = (path: string): string => readFileSync(fromRoot(path), 'utf8');
export const repoRelative = (absolutePath: string): string => relative(repoRoot, absolutePath).split('\\').join('/');
