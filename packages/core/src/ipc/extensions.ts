import type { PluginPreview, PluginsState, SkillInfo } from '@mempengy/shared/ipc';
import type { McpManager } from '../agent/mcp/mcp';
import type { SkillStore } from '../skills';
import type { Deps, Handlers } from './types';
import { copy } from '@mempengy/themes/active';
import { requireDesktop, tryElectron } from './electron-ui';

type Awaitable<Value> = Value | Promise<Value>;

/** What is done with skills by the channels that run nothing: `SkillStore` over folders, or the control plane over archives. */
export interface SkillsAtRest {
  list(workspace?: string | null): Awaitable<SkillInfo[]>;
  toggle(id: string, isEnabled: boolean): Awaitable<SkillInfo[]>;
  read(id: string): Awaitable<string>;
  create(name: string, description: string, body: string, where: 'user' | 'project'): Awaitable<SkillInfo[]>;
  remove(id: string): Awaitable<SkillInfo[]>;
  save(id: string, text: string): Awaitable<SkillInfo[]>;
  importFile(fileName: string, bytes: Uint8Array): Awaitable<SkillInfo[]>;
  discardGithub(key: string): void;
  stagedGithubSkill(key: string): ReturnType<SkillStore['stagedGithubSkill']>;
}

export interface PluginsAtRest {
  snapshot(): Awaitable<PluginsState>;
  toggle(key: string, isEnabled: boolean): Awaitable<PluginsState>;
  uninstall(key: string): Awaitable<PluginsState>;
  addMarketplace(input: string): Awaitable<PluginsState>;
  refreshMarketplace(name: string): Awaitable<PluginsState>;
  removeMarketplace(name: string): Awaitable<PluginsState>;
  prepareMarketplaces(): Promise<unknown>;
  discard(key: string): void;
  stagedPreview(key: string): PluginPreview | null;
}

export interface ExtensionsAtRest {
  mcp: Pick<McpManager, 'configured' | 'save' | 'remove' | 'signIn' | 'cancelSignIn' | 'signOut' | 'waitingFor' | 'list'>;
  plugins: PluginsAtRest;
  skills: SkillsAtRest;
}

/** The `extensions` channels that change what the user has: connectors with their sign-ins, and which plugins and skills are on. */
export const extensionsDataHandlers = ({ mcp, skills, plugins, rootIfAny }: ExtensionsAtRest & Pick<Deps, 'rootIfAny'>) =>
  ({
    'mcp:configured': () => mcp.configured(),
    'mcp:add': (_e, name, input) => mcp.save(name, input),
    'mcp:remove': (_e, name) => mcp.remove(name),
    'mcp:signin': (_e, name) => mcp.signIn(name),
    'mcp:cancelsignin': (_e, name) => mcp.cancelSignIn(name),
    'mcp:signout': (_e, name) => mcp.signOut(name),
    'plugins:toggle': (_e, key, on) => plugins.toggle(key, on),
    'plugins:uninstall': (_e, key) => plugins.uninstall(key),
    'skills:list': async (_e, threadId) => skills.list(await rootIfAny(threadId)),
    'skills:toggle': (_e, id, on) => skills.toggle(id, on),
    'skills:read': (_e, id) => skills.read(id),
    'skills:create': (_e, ...[name, description, body, where]) => skills.create(name, description, body, where),
    'skills:remove': (_e, id) => skills.remove(id),
    'skills:save': (_e, id, text) => skills.save(id, text),
    'skills:importFile': (_e, fileName, bytes) => skills.importFile(fileName, bytes),
    'plugins:addMarketplace': (_e, input) => plugins.addMarketplace(input),
    'plugins:refreshMarketplace': (_e, name) => plugins.refreshMarketplace(name),
    'plugins:removeMarketplace': (_e, name) => plugins.removeMarketplace(name)
  }) satisfies Partial<Handlers>;

/** What is waiting where the agent is: what was fetched and not yet installed, and what the connectors report. */
export const extensionsLiveHandlers = ({ mcp, skills, plugins }: ExtensionsAtRest) =>
  ({
    'mcp:pending': (_e, threadId) => mcp.waitingFor(threadId),
    'mcp:list': () => mcp.list(),
    'plugins:state': () => {
      void plugins.prepareMarketplaces();

      return plugins.snapshot();
    },
    'plugins:discard': (_e, key) => plugins.discard(key),
    'plugins:staged': (_e, key) => plugins.stagedPreview(key),
    'skills:discardGithub': (_e, key) => skills.discardGithub(key),
    'skills:stagedGithub': (_e, key) => skills.stagedGithubSkill(key)
  }) satisfies Partial<Handlers>;

/** The `extensions` channels that fetch or run things. */
export const extensionsWorkingHandlers = ({ mcp, skills, plugins }: Pick<Deps, 'mcp' | 'skills' | 'plugins'>) =>
  ({
    'mcp:reload': async () => {
      await mcp.reconnect();

      return mcp.list();
    },
    'plugins:inspect': (_e, key) => plugins.inspect(key),
    'plugins:install': (_e, key, fp) => plugins.install(key, fp),
    'skills:previewGithub': (_e, repo, ref, path) => skills.previewGithub(repo, ref, path),
    'skills:installGithub': (_e, key, fingerprint) => skills.installGithub(key, fingerprint)
  }) satisfies Partial<Handlers>;

/** The `extensions` channels that open something on this computer. */
export const extensionsDesktopHandlers = ({ skills }: Pick<Deps, 'skills'>) =>
  ({
    'skills:import': async (e) => {
      const { BrowserWindow, dialog } = requireDesktop('Skill import dialog');
      const win = BrowserWindow.fromWebContents(e.sender);
      const choice = await dialog.showOpenDialog(win!, {
        title: copy.system.skills.chooseTitle,
        message: copy.system.skills.chooseMessage,
        properties: ['openDirectory']
      });
      if (choice.canceled || !choice.filePaths[0]) {
        return null;
      }

      return skills.importFolder(choice.filePaths[0]);
    },
    'skills:reveal': () => void tryElectron()?.shell.openPath(skills.userDir)
  }) satisfies Partial<Handlers>;
