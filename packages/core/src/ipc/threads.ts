import { writeFileSync } from 'node:fs';
import { requireDesktop } from './electron-ui';
import { exportFileName, threadToMarkdown } from '@mempengy/shared/export';
import { PERMISSION_MODES, type PermissionMode } from '@mempengy/shared/events';
import { chatModelOf } from '@mempengy/shared/ipc/settings';
import type { Deps, Handlers } from './types';
import { joinHits } from '../search-hits';
import { copy } from '@mempengy/themes/active';

const SEARCH_LIMIT = 20;
const PERMISSIONS: string[] = PERMISSION_MODES.map((mode) => mode.id);

/** The channels for creating a chat and changing how it is set up. */
const setupHandlers = ({ settings, threads, transcripts, projects, runs, rootIfAny, searchFeatures }: Deps) =>
  ({
    'threads:list': () => threads.list(),
    'threads:page': (_e, offset, size) => threads.page(offset, size),
    'threads:titles': (_e, query, mode) => threads.searchTitles(query, mode),
    'threads:search': async (_e, query) => joinHits(await transcripts.search(query), searchFeatures(query, SEARCH_LIMIT), SEARCH_LIMIT),
    // A chat in a project is always in the project's mode, whatever the caller says.
    'threads:create': async (_e, ...[title, projectId, workspaceId, mode, deferCodeProject, permission]) => {
      const project = projectId ? await projects.getProject(projectId) : undefined;
      const chosenMode = project?.mode ?? (mode === 'code' ? 'code' : 'work');
      // A new-chat draft may opt in to a brief projectless state while its folder-backed project is created.
      if (chosenMode === 'code' && !project?.folderPath && !deferCodeProject) {
        throw new Error(copy.system.chats.needProject);
      }

      return threads.create(null, chatModelOf(settings, chosenMode), {
        title,
        projectId: projectId ?? null,
        parentId: null,
        workspaceId: workspaceId ?? null,
        mode: chosenMode,
        permission: PERMISSIONS.includes(permission as PermissionMode) ? (permission as PermissionMode) : settings.permissionMode
      });
    },
    'threads:setPlan': (_e, id, on) => threads.setPlan(id, !!on),
    'threads:setMode': (_e, id, feature, on) => threads.setMode(id, String(feature), !!on),
    'threads:setPermission': (_e, id, permission) => {
      if (!PERMISSIONS.includes(permission)) {
        throw new Error(copy.system.chats.unknownMode);
      }

      threads.setPermission(id, permission);
    },
    'threads:setSandbox': async (_e, id, isEnabled) => {
      if ((await threads.sandboxFollowers(id)).some((follower) => runs.isBusy(follower))) {
        throw new Error(copy.system.chats.sandboxLocked);
      }

      await threads.setSandbox(id, !!isEnabled);
    },
    'threads:environment': async (_e, id) => ({
      folder: await rootIfAny(id),
      sandbox: await threads.sandboxChoice(id),
      isSandboxLocked: (await threads.sandboxFollowers(id)).some((follower) => runs.isBusy(follower))
    }),
    'threads:move': async (_e, id, projectId) => {
      const to = projectId ? await projects.getProject(projectId) : undefined;
      const from = (await threads.get(id))?.mode;
      if (to && to.mode !== from) {
        throw new Error(copy.system.chats.wrongProject(to.mode, from));
      }

      if (from === 'code' && !to) {
        throw new Error(copy.system.chats.needProject);
      }

      return threads.move(id, projectId);
    },
    'threads:moveWorkspace': (_e, id, workspaceId) => threads.moveWorkspace(id, workspaceId)
  }) satisfies Partial<Handlers>;

/** The channels for workspaces and projects. */
const projectHandlers = ({ settings, projects }: Deps) =>
  ({
    'workspaces:list': () => projects.tree(),
    'workspaces:create': async (_e, name) => {
      const created = await projects.createWorkspace(name);

      return { ...(await projects.tree()), createdId: created.id };
    },
    'workspaces:rename': async (_e, id, name) => {
      await projects.renameWorkspace(id, name);

      return projects.tree();
    },
    'workspaces:delete': async (_e, id) => {
      await projects.deleteWorkspace(id);

      return projects.tree();
    },
    'projects:missingFolders': (_e, id) => projects.missingFolders(id),
    'projects:create': async (_e, ...[workspaceId, name, instructions, folderPath, mode, extraFolders]) => {
      const created = await projects.createProject(workspaceId, name, { instructions, folderPath, mode: mode === 'code' ? 'code' : 'work', extraFolders });

      return { ...(await projects.tree()), createdId: created.id };
    },
    'projects:update': async (_e, id, patch) => {
      await projects.updateProject(id, patch);

      return projects.tree();
    },
    'projects:delete': async (_e, id) => {
      await projects.deleteProject(id);

      return projects.tree();
    },
    'projects:pickFolder': async (e) => {
      const { BrowserWindow, dialog } = requireDesktop('Folder picker');
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = { title: copy.system.chats.addFolder, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
      const choice = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);

      return choice.canceled || !choice.filePaths[0] ? null : choice.filePaths[0];
    },
    'projects:activate': async (_e, id) => {
      const project = id ? await projects.getProject(id) : undefined;

      return settings.setWorkspace(project?.folderPath ?? null);
    }
  }) satisfies Partial<Handlers>;

/** The channels for a chat's history and attachments. */
const historyHandlers = ({ threads, transcripts, attachments, threadService }: Deps) =>
  ({
    'threads:rename': (_e, id, title) => threads.rename(id, title),
    'threads:delete': (_e, id) => threadService.delete(id),
    'threads:load': (_e, id) => transcripts.load(id),
    'threads:export': async (e, id, options) => {
      const row = await threads.get(id);
      if (!row) {
        throw new Error(copy.system.chats.notFound);
      }

      const { BrowserWindow, dialog } = requireDesktop('Export dialog');
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = {
        title: copy.system.chats.exportTitle,
        defaultPath: exportFileName(row.title),
        filters: [{ name: copy.system.chats.markdown, extensions: ['md'] }]
      };
      const choice = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (choice.canceled || !choice.filePath) {
        return null;
      }

      writeFileSync(
        choice.filePath,
        threadToMarkdown(row.title, await transcripts.load(id), { reasoning: !!options?.reasoning, toolCalls: !!options?.toolCalls }),
        'utf8'
      );

      return choice.filePath;
    },
    'threads:exportMarkdown': async (_e, id, options) => {
      const row = await threads.get(id);
      if (!row) {
        throw new Error(copy.system.chats.notFound);
      }

      return {
        filename: exportFileName(row.title),
        content: threadToMarkdown(row.title, await transcripts.load(id), { reasoning: !!options?.reasoning, toolCalls: !!options?.toolCalls })
      };
    },
    'threads:rewindPreview': (_e, id, userIndex) => threadService.rewindPreview(id, userIndex),
    'threads:rewind': (_e, id, userIndex, restoreFiles) => threadService.rewind(id, userIndex, restoreFiles),
    'threads:fork': (_e, id, userIndex) => threadService.fork(id, userIndex),
    'threads:createSideChat': (_e, id, userIndex, source) => threadService.createSideChat(id, userIndex, source),
    'sideChats:list': (_e, id) => threads.sideChats(id),
    'attachments:add': (_e, name, mime, bytes) => attachments.add(name, mime, bytes),
    'attachments:data': async (_e, id) => (await attachments.dataUrl(id)) ?? null,
    'attachments:remove': (_e, id) => attachments.remove(id)
  }) satisfies Partial<Handlers>;

/** The `threads` channels. */
export const threadsHandlers = (deps: Deps) => ({ ...setupHandlers(deps), ...projectHandlers(deps), ...historyHandlers(deps) }) satisfies Partial<Handlers>;
