import { join } from 'node:path';
import { Synced } from '../cluster';
import { Changed } from '../changes';
import { scopeStoreToOwner } from '../owned-stores';
import { McpManager } from '../agent/mcp';
import type { OAuthCallbackHub } from '../agent/mcp-auth';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import { PluginManager } from '../plugins';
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
  isServer?: boolean;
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

/** Plugins, skills and MCP connectors. */
export function createExtensions(
  paths: AppPaths,
  { settings, cipher, cluster }: Models,
  shutdown: Shutdown,
  platform: ExtensionsPlatform = defaultExtensionsPlatform()
) {
  const openPlugins = (dir: string) => {
    const manager = new PluginManager(join(dir, 'plugins'));
    shutdown.add('plugins', () => manager.dispose());
    shutdown.add(
      'marketplaces',
      manager.marketplacesAdded.on(() => broadcast('plugins:marketplacesAdded', null))
    );

    return manager;
  };
  const plugins = platform.isServer ? scopeStoreToOwner(paths.user, openPlugins, () => new Changed()).store : openPlugins(paths.user);
  // Shipped beside app.asar when packaged (see electron-builder.yml), so that a shell and a plain copy can read them.
  const builtinDir = join(platform.isPackaged ? process.resourcesPath : platform.appPath, 'skills');
  const openSkills = (dir: string) =>
    new SkillStore(join(dir, 'skills'), {
      builtinDir,
      getWorkspace: () => settings.workspace,
      getDisabled: () => settings.disabledSkills,
      setDisabled: (ids) => settings.setDisabledSkills(ids),
      plugins: () => ({ items: plugins.skillItems(), enabled: (folder) => plugins.isEnabled(folder) })
    });
  const skills = platform.isServer ? scopeStoreToOwner(paths.user, openSkills, () => new Changed()).store : openSkills(paths.user);
  const skillMirror = platform.isServer
    ? undefined
    : new SkillMirror(paths.skillsMirror, { builtin: builtinDir, user: skills.userDir, plugins: plugins.installedRoot });
  /** The enabled skills for work in a folder, with the shell's copy brought up to date first. A failed copy must not stop a run. */
  const skillSources = async (workspace: string | null) => {
    const sources = skills.sources(workspace);
    try {
      await skillMirror?.sync(sources);
    } catch (e) {
      console.warn('[skills] Could not update the copy the shell reads:', e);
    }

    return sources;
  };

  if (skillMirror) {
    for (const store of [skills, plugins]) {
      store.changed.on(() => void skillSources(null).catch((error) => console.warn('[skills]', error)));
    }
  }

  // Each user's connectors, with their own sign-in tokens, live in their own directory.
  const { store: mcp, all: allMcp } = scopeStoreToOwner(
    paths.config,
    (dir) =>
      new McpManager(join(dir, 'mcp.json'), {
        cipher,
        isRemoteOnly: platform.isServer,
        open: platform.openExternal,
        callbackUrl: platform.oauthCallbackUrl,
        callbackHub: platform.oauthCallbackHub,
        extra: () => plugins.connectors()
      }),
    () => new Changed(),
    cluster && { synced: new Synced(cluster, 'connectors'), refresh: (manager) => manager.reload() }
  );
  shutdown.add('connectors', () => Promise.all(allMcp().map((manager) => manager.close())));
  plugins.changed.on(() => void Promise.all(allMcp().map((manager) => manager.reload()))); // a plugin brings connectors

  // With several servers on shared files: what one changes, the others read again. Skills are read from disk on each use, so they need
  // only the rebuild of what is made from them.
  if (cluster) {
    for (const [topic, store, refresh] of [
      ['plugins', plugins, () => plugins.reload()],
      ['skills', skills, () => skills.changed.emit()]
    ] as const) {
      const synced = new Synced(cluster, topic);
      store.changed.on(() => synced.announce());
      shutdown.add(`${topic} sync`, synced.listen(refresh));
    }
  }

  return { plugins, skills, skillSources, mcp };
}

export type Extensions = ReturnType<typeof createExtensions>;
