import { BrowserWindow, dialog, shell } from 'electron'
import type { Deps, Handlers } from './types'
import { copy } from '../../themes/active'

/** The `extensions` channels. */
export const extensionsHandlers = ({ mcp, skills, plugins, rootIfAny }: Deps) =>
  ({
    'mcp:list': () => mcp.list(),
    'mcp:add': (_e, name, input) => mcp.save(name, input),
    'mcp:remove': (_e, name) => mcp.remove(name),
    'mcp:signin': (_e, name) => mcp.signIn(name),
    'mcp:cancelsignin': (_e, name) => mcp.cancelSignIn(name),
    'mcp:signout': (_e, name) => mcp.signOut(name),
    'mcp:reload': async () => {
      await mcp.reload()
      return mcp.list()
    },
    'plugins:state': () => plugins.snapshot(),
    'plugins:addMarketplace': (_e, input) => plugins.addMarketplace(input),
    'plugins:refreshMarketplace': (_e, name) => plugins.refreshMarketplace(name),
    'plugins:removeMarketplace': (_e, name) => plugins.removeMarketplace(name),
    'plugins:inspect': (_e, key) => plugins.inspect(key),
    'plugins:install': async (_e, key, fp) => {
      const r = await plugins.install(key, fp)
      await mcp.reload()
      return r
    },
    'plugins:discard': (_e, key) => plugins.discard(key),
    'plugins:toggle': async (_e, key, on) => {
      const r = plugins.toggle(key, on)
      await mcp.reload()
      return r
    },
    'plugins:uninstall': async (_e, key) => {
      const r = plugins.uninstall(key)
      await mcp.reload()
      return r
    },
    'skills:list': (_e, threadId) => skills.list(rootIfAny(threadId)),
    'skills:toggle': (_e, id, on) => skills.toggle(id, on),
    'skills:read': (_e, id) => skills.read(id),
    'skills:import': async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const r = await dialog.showOpenDialog(win!, { title: copy.system.skills.chooseTitle, message: copy.system.skills.chooseMessage, properties: ['openDirectory'] })
      if (r.canceled || !r.filePaths[0]) return null
      return skills.importFolder(r.filePaths[0])
    },
    'skills:previewGithub': (_e, repo, ref, path) => skills.previewGithub(repo, ref, path),
    'skills:installGithub': (_e, key, fingerprint) => skills.installGithub(key, fingerprint),
    'skills:discardGithub': (_e, key) => skills.discardGithub(key),
    'skills:create': (_e, name, description, body, where) => skills.create(name, description, body, where),
    'skills:remove': (_e, id) => skills.remove(id),
    'skills:reveal': () => void shell.openPath(skills.userDir)
  }) satisfies Partial<Handlers>
