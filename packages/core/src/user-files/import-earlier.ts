import { cpSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson, readJson, readText } from '../json-file';
import { ownerDirectory } from '../owned-stores';
import { LOCAL_OWNER_ID } from '../ownership';
import type { AppPaths } from '../paths';
import type { CatalogEntry } from '../plugins/catalog';
import type { StateFile } from '../plugins/records';
import { FEATURE_TEXTS, PLUGIN_FOLDERS, SKILL_FOLDERS } from './names';
import type { UserFiles } from './types';

/** Says that a user's earlier files were taken over, so that one they delete since does not come back. */
const MARKER = 'imported';

const namesIn = (dir: string, isWanted: (entry: { name: string; isDirectory(): boolean }) => boolean): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter(isWanted)
        .map((entry) => entry.name)
    : [];

const foldersIn = (dir: string) => namesIn(dir, (entry) => entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.endsWith('.new'));
const jsonIn = (dir: string) => namesIn(dir, (entry) => !entry.isDirectory() && entry.name.endsWith('.json'));

/** The small files a server kept for this user, by the name they have now. */
function earlierTexts(paths: AppPaths, ownerId: string): Map<string, string> {
  const config = ownerDirectory(paths.config, ownerId);
  const found = new Map(['settings.json', 'secrets.json', 'mcp.json', 'mcp-oauth.json'].map((name) => [name, join(config, name)]));
  const featureSettings = ownerDirectory(join(paths.config, 'contrib'), ownerId);
  for (const name of jsonIn(featureSettings)) {
    found.set(`contrib/${name}`, join(featureSettings, name));
  }

  const scratchpad = ownerDirectory(join(paths.history, 'contrib', 'scratchpad'), ownerId);
  for (const name of jsonIn(scratchpad)) {
    found.set(`${FEATURE_TEXTS}scratchpad/${name}`, join(scratchpad, name));
  }

  if (ownerId === LOCAL_OWNER_ID) {
    found.set('skills/github-sources.json', join(paths.user, 'skills', 'github-sources.json'));
  }

  return found;
}

/** What was installed, each with what its marketplace said of it, which the new place no longer has beside it. */
function earlierPlugins(dir: string): string | undefined {
  const text = readText(join(dir, 'state.json'));
  const state = parseJson<StateFile | undefined>(text, undefined);
  if (!state) {
    return undefined;
  }

  const installed = (state.installed ?? []).map((record) => {
    const listed = readJson<{ plugins?: CatalogEntry[] }>(join(dir, 'marketplaces', record.marketplace, 'marketplace.json'), {});

    return { ...record, entry: record.entry ?? listed.plugins?.find((entry) => entry.name === record.name) };
  });

  return JSON.stringify({ ...state, installed }, null, 2);
}

/** The operator's skills and plugins were the whole server's. They stay the operator's; everyone else starts with none. */
async function importFolders(files: UserFiles, paths: AppPaths): Promise<void> {
  const skills = join(paths.user, 'skills');
  const names = [
    ...foldersIn(skills)
      .filter((name) => name !== 'github')
      .map((name) => [`${SKILL_FOLDERS}/${name}`, join(skills, name)] as const),
    ...foldersIn(join(skills, 'github')).map((name) => [`${SKILL_FOLDERS}/github/${name}`, join(skills, 'github', name)] as const),
    ...foldersIn(join(paths.user, PLUGIN_FOLDERS)).map((name) => [`${PLUGIN_FOLDERS}/${name}`, join(paths.user, PLUGIN_FOLDERS, name)] as const)
  ];
  for (const [name, from] of names) {
    const to = join(files.folders.root, name);
    if (!existsSync(to)) {
      cpSync(from, to, { recursive: true });
      await files.folders.saved(name).catch((error: unknown) => console.warn(`[user files] Left ${from} where it was:`, error));
    }
  }

  const state = files.texts.file('plugins/state.json');
  const earlier = earlierPlugins(join(paths.user, 'plugins'));
  if (state.read() === undefined && earlier !== undefined) {
    state.write(earlier);
  }
}

/** Takes over, once, what a server kept in files before these were in the database. The files themselves are left as they are. */
export async function importEarlierFiles(files: UserFiles, paths: AppPaths, ownerId: string): Promise<void> {
  const marker = files.texts.file(MARKER);
  if (marker.read() !== undefined) {
    return;
  }

  await files.keepDuring(async () => {
    for (const [name, path] of earlierTexts(paths, ownerId)) {
      const content = readText(path);
      const file = files.texts.file(name, { isPrivate: name.startsWith('mcp') || name === 'secrets.json' });
      if (content !== undefined && file.read() === undefined) {
        file.write(content);
      }
    }

    if (ownerId === LOCAL_OWNER_ID) {
      await importFolders(files, paths);
    }
  });
  await files.keepDuring(() => marker.write(new Date().toISOString()));
}
