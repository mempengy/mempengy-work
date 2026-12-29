import { join } from 'node:path';
import { LOCAL_OWNER_ID, runAsOwner } from '../ownership';
import { McpManager } from '../agent/mcp';
import type { OAuthCallbackHub } from '../agent/mcp-auth';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import { placeInUserFiles, PluginManager, realNet, type OperatorPlugins } from '../plugins';
import type { ProjectStore } from '../projects';
import type { Shutdown } from '../shutdown';
import { broadcast } from '../push';
import type { Settings } from '../settings';
import { SkillMirror } from '../skill-mirror';
import { SkillStore } from '../skills';
import { skillCopyDirectory } from '../tool-setup';
import type { UserFiles } from '../user-files';
import { SKILL_FOLDERS } from '../user-files/names';
import type { Models } from './models';

export interface ExtensionsPlatform {
  isPackaged: boolean;
  appPath: string;
  openExternal(url: string): void;
  oauthCallbackUrl?: string;
  oauthCallbackHub?: OAuthCallbackHub;
}

function defaultExtensionsPlatform(): ExtensionsPlatform {
  const electron = tryElectron();
  if (!electron) {
    return { isPackaged: false, appPath: process.cwd(), openExternal: () => undefined };
  }

  return {
    isPackaged: electron.app.isPackaged,
    appPath: electron.app.getAppPath(),
    openExternal: (url: string) => void electron.shell.openExternal(url)
  };
}

/** What extensions need of the machine, the same for every user: who opens a sign-in page, and the skills that ship with the app. */
export function createProcessExtensions(platform: ExtensionsPlatform = defaultExtensionsPlatform()) {
  // Shipped beside app.asar when packaged (see electron-builder.yml), so that a shell and a plain copy can read them.
  const builtinDir = join(platform.isPackaged ? process.resourcesPath : platform.appPath, 'skills');

  return { platform, builtinDir };
}

export type ProcessExtensions = ReturnType<typeof createProcessExtensions>;

export interface UserExtensionsOptions {
  ownerId: string;
  files: UserFiles;
  projects: ProjectStore;
  /** What the operator of a server installed for everyone. */
  operatorPlugins?: () => OperatorPlugins | undefined;
  cleanup: Shutdown;
}

/** One user's plugins, skills and connectors. */
export function createUserExtensions(
  paths: AppPaths,
  { platform, builtinDir }: ProcessExtensions,
  { settings, cipher }: Pick<Models, 'settings' | 'cipher'>,
  { ownerId, files, projects, operatorPlugins, cleanup }: UserExtensionsOptions
) {
  const plugins = new PluginManager(
    files.isInDatabase ? placeInUserFiles(files, paths.catalogs) : join(files.folders.root, 'plugins'),
    realNet,
    operatorPlugins
  );
  cleanup.add('plugins', () => plugins.dispose());
  cleanup.add(
    'marketplaces',
    plugins.marketplacesAdded.on(() => runAsOwner(ownerId, () => broadcast('plugins:marketplacesAdded', null)))
  );
  const skills = new SkillStore(join(files.folders.root, SKILL_FOLDERS), {
    builtinDir,
    files,
    getWorkspace: () => settings.workspace,
    isFolderHere: (folder) => projects.isHere(folder),
    getDisabled: () => settings.disabledSkills,
    setDisabled: (ids) => settings.setDisabledSkills(ids),
    plugins: () => ({ items: plugins.skillItems(), enabled: (folder) => plugins.isEnabled(folder) })
  });
  const skillCopy = new SkillMirror(skillCopyDirectory(paths, ownerId), { builtin: builtinDir, user: skills.userDir, plugins: plugins.installedRoot });
  /** The enabled skills for work in a folder, with the shell's copy brought up to date first. A failed copy must not stop a run. */
  const skillSources = async (workspace: string | null) => {
    const sources = skills.sources(workspace);
    try {
      await skillCopy.sync(sources);
    } catch (e) {
      console.warn('[skills] Could not update the copy the shell reads:', e);
    }

    return sources;
  };

  for (const changed of [skills.changed, plugins.changed]) {
    cleanup.add(
      'skills copy',
      changed.on(() => void skillSources(null).catch((error: unknown) => console.warn('[skills]', error)))
    );
  }

  const mcp = new McpManager(files.texts, {
    cipher,
    open: platform.openExternal,
    callbackUrl: platform.oauthCallbackUrl,
    callbackHub: platform.oauthCallbackHub,
    extra: () => plugins.connectors(),
    canRunCommands: ownerId === LOCAL_OWNER_ID
  });
  cleanup.add('connectors', () => mcp.close());
  cleanup.add(
    'plugin connectors',
    plugins.changed.on(() => void mcp.reload()) // a plugin brings connectors
  );

  return { files, plugins, skills, skillSources, mcp };
}

/** What another server changed is on this one now: whoever holds something made from it reads it again. */
export function followUserChanges(
  { files, plugins, skills, mcp }: Pick<Extensions, 'files' | 'plugins' | 'skills' | 'mcp'>,
  settings: Pick<Settings, 'reload'>,
  cleanup: Shutdown
): void {
  cleanup.add(
    'user files',
    files.onChanged((names) => {
      const hasAny = (...prefixes: string[]) => names.some((name) => prefixes.some((prefix) => name.startsWith(prefix)));
      if (hasAny('settings.json', 'secrets.json')) {
        settings.reload();
      }

      if (hasAny('plugins/')) {
        plugins.reload();
      }

      if (hasAny(`${SKILL_FOLDERS}/`)) {
        skills.reload();
      }

      if (hasAny('mcp')) {
        void mcp.reload();
      }
    })
  );
}

export type Extensions = ProcessExtensions & ReturnType<typeof createUserExtensions>;
