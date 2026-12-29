import type { Deps, Handlers } from './types';
import { copy } from '@mempengy/themes/active';
import { requireDesktop, tryElectron } from './electron-ui';

/** The `extensions` channels. */
export const extensionsHandlers = ({ mcp, skills, plugins, rootIfAny }: Deps) =>
  ({
    'mcp:pending': (_e, threadId) => mcp.waitingFor(threadId),
    'mcp:list': () => mcp.list(),
    'mcp:configured': () => mcp.configured(),
    'mcp:add': (_e, name, input) => mcp.save(name, input),
    'mcp:remove': (_e, name) => mcp.remove(name),
    'mcp:signin': (_e, name) => mcp.signIn(name),
    'mcp:cancelsignin': (_e, name) => mcp.cancelSignIn(name),
    'mcp:signout': (_e, name) => mcp.signOut(name),
    'mcp:reload': async () => {
      await mcp.reconnect();

      return mcp.list();
    },
    'plugins:state': () => {
      void plugins.prepareMarketplaces();

      return plugins.snapshot();
    },
    'plugins:addMarketplace': (_e, input) => plugins.addMarketplace(input),
    'plugins:refreshMarketplace': (_e, name) => plugins.refreshMarketplace(name),
    'plugins:removeMarketplace': (_e, name) => plugins.removeMarketplace(name),
    'plugins:inspect': (_e, key) => plugins.inspect(key),
    'plugins:install': (_e, key, fp) => plugins.install(key, fp),
    'plugins:discard': (_e, key) => plugins.discard(key),
    'plugins:staged': (_e, key) => plugins.stagedPreview(key),
    'plugins:toggle': (_e, key, on) => plugins.toggle(key, on),
    'plugins:uninstall': (_e, key) => plugins.uninstall(key),
    'skills:list': async (_e, threadId) => skills.list(await rootIfAny(threadId)),
    'skills:toggle': (_e, id, on) => skills.toggle(id, on),
    'skills:read': (_e, id) => skills.read(id),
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
    'skills:previewGithub': (_e, repo, ref, path) => skills.previewGithub(repo, ref, path),
    'skills:installGithub': (_e, key, fingerprint) => skills.installGithub(key, fingerprint),
    'skills:discardGithub': (_e, key) => skills.discardGithub(key),
    'skills:stagedGithub': (_e, key) => skills.stagedGithubSkill(key),
    'skills:create': (_e, ...[name, description, body, where]) => skills.create(name, description, body, where),
    'skills:remove': (_e, id) => skills.remove(id),
    'skills:reveal': () => void tryElectron()?.shell.openPath(skills.userDir)
  }) satisfies Partial<Handlers>;
