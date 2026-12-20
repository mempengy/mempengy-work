import { BrowserWindow, dialog } from 'electron'
import type { Deps, Handlers } from './types'

/** The `threads` channels. */
export const threadsHandlers = ({ settings, threads, attachments, projects, threadService }: Deps) =>
  ({
    'threads:list': () => threads.list(),
    'threads:search': (_e, query) => threads.search(query),
    'threads:create': (_e, title, projectId, workspaceId, mode) => threads.create(null, settings.activeModel, title, projectId ?? null, null, workspaceId ?? null, mode === 'code' ? 'code' : 'work'),
    'threads:move': (_e, id, projectId) => threads.move(id, projectId),
    'threads:moveWorkspace': (_e, id, workspaceId) => threads.moveWorkspace(id, workspaceId),
    'workspaces:list': () => projects.tree(),
    'workspaces:create': (_e, name) => (projects.createWorkspace(name), projects.tree()),
    'workspaces:rename': (_e, id, name) => (projects.renameWorkspace(id, name), projects.tree()),
    'workspaces:delete': (_e, id) => (projects.deleteWorkspace(id), projects.tree()),
    'projects:create': (_e, workspaceId, name, instructions, folderPath) => (projects.createProject(workspaceId, name, instructions, folderPath), projects.tree()),
    'projects:update': (_e, id, patch) => (projects.updateProject(id, patch), projects.tree()),
    'projects:delete': (_e, id) => (projects.deleteProject(id), projects.tree()),
    'projects:pickFolder': async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { title: 'Link a folder to this project', properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
    },
    'projects:activate': (_e, id) => {
      const p = id ? projects.getProject(id) : undefined
      return settings.setWorkspace(p?.folderPath ?? null)
    },
    'threads:rename': (_e, id, title) => threads.rename(id, title),
    'threads:delete': (_e, id) => threadService.delete(id),
    'threads:load': (_e, id) => threads.load(id),
    'threads:rewindPreview': (_e, id, userIndex) => threadService.rewindPreview(id, userIndex),
    'threads:rewind': (_e, id, userIndex, restoreFiles) => threadService.rewind(id, userIndex, restoreFiles),
    'threads:fork': (_e, id, userIndex) => threadService.fork(id, userIndex),
    'threads:createSideChat': (_e, id, userIndex, source) => threadService.createSideChat(id, userIndex, source),
    'sideChats:list': (_e, id) => threads.sideChats(id),
    'attachments:add': (_e, name, mime, bytes) => attachments.add(name, mime, bytes),
    'attachments:data': (_e, id) => attachments.dataUrl(id) ?? null,
    'attachments:remove': (_e, id) => attachments.remove(id)
  }) satisfies Partial<Handlers>
