import { join } from 'node:path';
import { Synced } from '../cluster';
import { ownerDirectory } from '../owned-stores';
import { LOCAL_OWNER_ID } from '../ownership';
import { McpManager } from '../agent/mcp';
import type { OAuthCallbackHub } from '../agent/mcp-auth';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import { PluginManager } from '../plugins';
import type { ProjectStore } from '../projects';
import type { Shutdown } from '../shutdown';
import { broadcast } from '../push';
import { SkillMirror } from '../skill-mirror';
import { SkillStore } from '../skills';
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

/** What is installed on disk for everyone: plugins and skills, and the copy of the skills that shell commands read. */
export function createProcessExtensions(
  paths: AppPaths,
  { cluster }: Pick<Models, 'cluster'>,
  shutdown: Shutdown,
  platform: ExtensionsPlatform = defaultExtensionsPlatform()
) {
  const plugins = new PluginManager(join(paths.user, 'plugins'));
  shutdown.add('plugins', () => plugins.dispose());
  shutdown.add(
    'marketplaces',
    plugins.marketplacesAdded.on(() => broadcast('plugins:marketplacesAdded', null))
  );
  // Shipped beside app.asar when packaged (see electron-builder.yml), so that a shell and a plain copy can read them.
  const builtinDir = join(platform.isPackaged ? process.resourcesPath : platform.appPath, 'skills');
  // Which skills are on, and the open folder, are one user's: this store is only ever read through a user's view of it.
  const needsUser = (): never => {
    throw new Error('Read skills through a user’s view of them.');
  };

  const sharedSkills = new SkillStore(join(paths.user, 'skills'), {
    builtinDir,
    getWorkspace: needsUser,
    getDisabled: needsUser,
    setDisabled: needsUser,
    plugins: () => ({ items: plugins.skillItems(), enabled: (folder) => plugins.isEnabled(folder) })
  });
  const skillMirror = new SkillMirror(paths.skillsMirror, { builtin: builtinDir, user: sharedSkills.userDir, plugins: plugins.installedRoot });

  // With several servers on shared files: what one changes, the others read again. Skills are read from disk on each use, so they need
  // only the rebuild of what is made from them.
  if (cluster) {
    for (const [topic, store, refresh] of [
      ['plugins', plugins, () => plugins.reload()],
      ['skills', sharedSkills, () => sharedSkills.changed.emit()]
    ] as const) {
      const synced = new Synced(cluster, topic);
      store.changed.on(() => synced.announce());
      shutdown.add(`${topic} sync`, synced.listen(refresh));
    }
  }

  return { plugins, sharedSkills, skillMirror, platform };
}

export type ProcessExtensions = ReturnType<typeof createProcessExtensions>;

/** One user's connectors, and their view of the installed skills. */
export function createUserExtensions(
  paths: AppPaths,
  { plugins, sharedSkills, skillMirror, platform }: ProcessExtensions,
  { settings, cipher }: Pick<Models, 'settings' | 'cipher'>,
  { ownerId, projects, cleanup }: { ownerId: string; projects: ProjectStore; cleanup: Shutdown }
) {
  const isFolderHere = (folder: string) => projects.isHere(folder);
  const skills = sharedSkills.forUser({
    getWorkspace: () => settings.workspace,
    isFolderHere,
    getDisabled: () => settings.disabledSkills,
    setDisabled: (ids) => settings.setDisabledSkills(ids)
  });
  /** The enabled skills for work in a folder, with the shell's copy brought up to date first. A failed copy must not stop a run. */
  const skillSources = async (workspace: string | null) => {
    const sources = skills.sources(workspace);
    try {
      await skillMirror.sync(sources);
    } catch (e) {
      console.warn('[skills] Could not update the copy the shell reads:', e);
    }

    return sources;
  };

  // Each user's connectors, with their own sign-in tokens, live in their own directory.
  const mcp = new McpManager(join(ownerDirectory(paths.config, ownerId), 'mcp.json'), {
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

  return { skills, skillSources, mcp };
}

export type Extensions = ProcessExtensions & ReturnType<typeof createUserExtensions>;
