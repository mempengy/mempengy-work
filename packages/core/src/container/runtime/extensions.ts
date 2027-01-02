// The user's skills, plugins and connectors in the container, as the control plane lists them.
import { join } from 'node:path';
import type { McpServerConfig } from '../../agent/mcp/mcp';
import type { AppPaths } from '../../paths';
import { PluginManager } from '../../plugins';
import type { ProjectStore } from '../../projects';
import type { Shutdown } from '../../shutdown';
import { SkillMirror } from '../../skill-mirror';
import { SkillStore } from '../../skills';
import { gatewayUrl, type ContainerConnector, type ContainerData, type ContainerSetup } from '../protocol';
import { ArchiveSync } from './archives';
import { ContainerConnectors, type KeptConnectors } from './connectors';
import type { ControlSession } from './session';
import { PLACEHOLDERS, type ContainerSettings } from './settings';

/** The connectors as `mcp.json` would hold them: those reached over HTTP go through the gateway, those that run a command run here. */
export function connectorServers(session: ControlSession, connectors: ContainerConnector[]): Record<string, McpServerConfig> {
  return Object.fromEntries(
    connectors
      .filter((connector) => connector.isEnabled)
      .map((connector): [string, McpServerConfig] => [
        connector.name,
        connector.kind === 'command'
          ? { command: connector.command, args: connector.args, env: connector.env }
          : { url: gatewayUrl(session.serverUrl, 'connector', connector.id, connector.url), headers: { authorization: session.authorization } }
      ])
  );
}

interface ExtensionParts {
  paths: AppPaths;
  builtinSkillsDir: string;
  settings: ContainerSettings;
  projects: ProjectStore;
  setup: () => ContainerSetup;
  /** Where a connector the agent adds or removes is kept. */
  connectors: KeptConnectors;
  cleanup: Shutdown;
}

export async function openExtensions(
  session: ControlSession,
  containerData: ContainerData,
  { paths, builtinSkillsDir, settings, projects, setup, connectors, cleanup }: ExtensionParts
) {
  const pluginsDir = join(paths.user, 'plugins');
  const skillsDir = join(paths.user, 'skills');
  const archives = new ArchiveSync(session, containerData, { skills: skillsDir, plugins: pluginsDir });
  await archives.apply(setup().archives, setup().addedBuiltins);
  const plugins = new PluginManager(pluginsDir);
  cleanup.add('plugins', () => plugins.dispose());
  // The built-in marketplaces are added in the background, after the call that started it was answered.
  cleanup.add(
    'marketplaces added',
    plugins.marketplacesAdded.on(() => void archives.sendChanges().catch((error: unknown) => console.warn(`[container] ${(error as Error).message}`)))
  );
  const sharedSkills = new SkillStore(skillsDir, {
    builtinDir: builtinSkillsDir,
    getWorkspace: () => null,
    getDisabled: () => [],
    setDisabled: () => undefined,
    plugins: () => ({ items: plugins.skillItems(), enabled: (folder) => plugins.isEnabled(folder) })
  });
  const skills = sharedSkills.forUser({
    getWorkspace: () => settings.workspace,
    isFolderHere: (folder) => projects.isHere(folder),
    getDisabled: () => settings.disabledSkills,
    setDisabled: (ids) => settings.setDisabledSkills(ids)
  });
  const mirror = new SkillMirror(paths.skillsMirror, { builtin: builtinSkillsDir, user: skillsDir, plugins: plugins.installedRoot });
  const skillSources = async (folder: string | null) => {
    const sources = skills.sources(folder);
    try {
      await mirror.sync(sources);
    } catch (error) {
      console.warn('[skills] Could not update the copy the shell reads:', error);
    }

    return sources;
  };

  const mcp = new ContainerConnectors(
    join(paths.config, 'mcp.json'),
    {
      cipher: PLACEHOLDERS,
      open: () => undefined,
      servers: () => connectorServers(session, setup().connectors),
      extra: () => plugins.connectors(),
      canRunCommands: true
    },
    connectors
  );
  cleanup.add('connectors', () => mcp.close());
  cleanup.add(
    'plugin connectors',
    plugins.changed.on(() => void mcp.reload())
  );

  return {
    archives,
    extensions: { skills, plugins, mcp, skillSources },
    /** Takes up what the setup now lists. */
    async refresh(): Promise<void> {
      await archives.apply(setup().archives, setup().addedBuiltins);
      plugins.reload();
      sharedSkills.changed.emit();
      await mcp.reload();
    }
  };
}
