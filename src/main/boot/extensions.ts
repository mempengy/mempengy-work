import { app, shell } from 'electron';
import { join } from 'node:path';
import { McpManager } from '../agent/mcp';
import type { AppPaths } from '../paths';
import { PluginManager } from '../plugins';
import type { Shutdown } from '../shutdown';
import { broadcast } from '../push';
import { SkillMirror } from '../skill-mirror';
import { SkillStore } from '../skills';
import type { Models } from './models';

/** Plugins, skills and MCP connectors. */
export function createExtensions(paths: AppPaths, { settings, cipher }: Models, shutdown: Shutdown) {
  const plugins = new PluginManager(join(paths.user, 'plugins'));
  shutdown.add('plugins', () => plugins.dispose());
  shutdown.add(
    'marketplaces',
    plugins.marketplacesAdded.on(() => broadcast('plugins:marketplacesAdded', null))
  );
  // Shipped beside app.asar when packaged (see electron-builder.yml), so that a shell and a plain copy can read them.
  const builtinDir = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'skills');
  const skills = new SkillStore(join(paths.user, 'skills'), {
    builtinDir,
    getWorkspace: () => settings.workspace,
    getDisabled: () => settings.disabledSkills,
    setDisabled: (ids) => settings.setDisabledSkills(ids),
    plugins: () => ({ items: plugins.skillItems(), enabled: (folder) => plugins.isEnabled(folder) })
  });
  const skillMirror = new SkillMirror(paths.skillsMirror, { builtin: builtinDir, user: skills.userDir, plugins: plugins.installedRoot });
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

  for (const store of [skills, plugins]) {
    store.changed.on(() => void skillSources(null).catch((error) => console.warn('[skills]', error)));
  }

  const mcp = new McpManager(join(paths.config, 'mcp.json'), { cipher, open: (url) => void shell.openExternal(url), extra: () => plugins.connectors() });
  shutdown.add('connectors', () => mcp.close());
  plugins.changed.on(() => void mcp.reload()); // a plugin brings connectors

  return { plugins, skills, skillSources, mcp };
}

export type Extensions = ReturnType<typeof createExtensions>;
