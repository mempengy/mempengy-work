import { writeFileSync } from 'node:fs';
import { requireDesktop } from './electron-ui';
import { exportFileName, threadToMarkdown } from '@mempengy/shared/export';
import { PERMISSION_MODES, type PermissionMode } from '@mempengy/shared/events';
import { chatModelOf } from '@mempengy/shared/ipc/settings';
import type { Deps, Handlers } from './types';
import type { FirstHalves, SecondHalves } from './split';
import { createSideChat, deleteRecords, rewindRecords } from '../thread-records';
import { hasSnapshots } from '../thread-service';
import { joinHits } from '../search-hits';
import { copy } from '@mempengy/themes/active';

async function isAnyBusy(isBusy: Deps['isBusy'], threadIds: readonly string[]): Promise<boolean> {
  const answers = await Promise.all(threadIds.map((id) => isBusy(id)));

  return answers.some(Boolean);
}

const SEARCH_LIMIT = 20;
const PERMISSIONS: string[] = PERMISSION_MODES.map((mode) => mode.id);

/** The channels for creating a chat and changing how it is set up, from the data. */
const setupHandlers = ({
  settings,
  threads,
  transcripts,
  projects,
  isBusy,
  searchFeatures
}: Pick<Deps, 'settings' | 'threads' | 'transcripts' | 'projects' | 'isBusy' | 'searchFeatures'>) =>
  ({
    'threads:list': () => threads.list(),
    'threads:page': (_e, offset, size) => threads.page(offset, size),
    'threads:titles': (_e, query, mode) => threads.searchTitles(query, mode),
    'threads:search': async (_e, query) => joinHits(await transcripts.search(query), await searchFeatures(query, SEARCH_LIMIT), SEARCH_LIMIT),
    // A chat in a project is always in the project's mode, whatever the caller says.
    'threads:create': async (_e, ...[title, projectId, workspaceId, mode, deferCodeProject, permission]) => {
      const project = projectId ? await projects.getProject(projectId) : undefined;
      const chosenMode = project?.mode ?? (mode === 'code' ? 'code' : 'work');
      // A new-chat draft may opt in to a brief projectless state while its folder-backed project is created.
      if (chosenMode === 'code' && !(project && projects.canHoldCode(project)) && !deferCodeProject) {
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
      if (await isAnyBusy(isBusy, await threads.sandboxFollowers(id))) {
        throw new Error(copy.system.chats.sandboxLocked);
      }

      await threads.setSandbox(id, !!isEnabled);
    },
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

/** The channels for workspaces and projects, from the data. */
const projectHandlers = ({ settings, projects }: Pick<Deps, 'settings' | 'projects'>) =>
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
    'projects:activate': async (_e, id) => {
      const project = id ? await projects.getProject(id) : undefined;

      return settings.setWorkspace(project?.folderPath ?? null);
    }
  }) satisfies Partial<Handlers>;

/** The channels for a chat's history and attachments, from the data. */
const historyHandlers = (deps: Pick<Deps, 'threads' | 'transcripts' | 'attachments' | 'sessions'>) => {
  const { threads, transcripts, attachments } = deps;

  return {
    'threads:rename': (_e, id, title) => threads.rename(id, title),
    'threads:load': (_e, id) => transcripts.load(id),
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
    'threads:createSideChat': (_e, id, userIndex, source) => createSideChat(deps, id, userIndex, source),
    'sideChats:list': (_e, id) => threads.sideChats(id),
    'attachments:add': (_e, name, mime, bytes) => attachments.add(name, mime, bytes),
    'attachments:data': async (_e, id) => (await attachments.dataUrl(id)) ?? null,
    'attachments:remove': (_e, id) => attachments.remove(id)
  } satisfies Partial<Handlers>;
};

/** The `threads` channels that need stored data only. */
export const threadDataHandlers = (
  deps: Pick<Deps, 'settings' | 'threads' | 'transcripts' | 'projects' | 'isBusy' | 'searchFeatures' | 'attachments' | 'sessions'>
) => ({ ...setupHandlers(deps), ...projectHandlers(deps), ...historyHandlers(deps) }) satisfies Partial<Handlers>;

/** What a chat's environment is, seen from here. `folderOf` finds the folder it works in, where this process can. */
const environmentOf = async ({ threads, isBusy }: Pick<Deps, 'threads' | 'isBusy'>, id: string, folderOf: () => Promise<string | null> | string | null) => ({
  folder: await folderOf(),
  sandbox: await threads.sandboxChoice(id),
  isSandboxLocked: await isAnyBusy(isBusy, await threads.sandboxFollowers(id))
});

/** The `threads` channels that need the agent or the chat's files. */
export const threadWorkingHandlers = ({
  threads,
  projects,
  threadService,
  rootIfAny,
  isBusy
}: Pick<Deps, 'threads' | 'projects' | 'threadService' | 'rootIfAny' | 'isBusy'>) =>
  ({
    'threads:delete': (_e, id) => threadService.delete(id),
    'threads:fork': (_e, id, userIndex) => threadService.fork(id, userIndex),
    'threads:environment': (_e, id) => environmentOf({ threads, isBusy }, id, () => rootIfAny(id)),
    'projects:missingFolders': (_e, id) => projects.missingFolders(id)
  }) satisfies Partial<Handlers>;

/** The same calls for a chat at rest, with no agent: only its data is there. */
export const threadRestHandlers = (deps: Pick<Deps, 'threads' | 'transcripts' | 'projects' | 'isBusy' | 'sessions'>) =>
  ({
    'threads:delete': (_e, id) => deleteRecords(deps, id),
    // A folder linked to the project is named as the project has it. One the app makes is only there where the agent is.
    'threads:environment': (_e, id) =>
      environmentOf(deps, id, async () => {
        const thread = await deps.threads.get(id);
        const project = thread?.projectId ? await deps.projects.getProject(thread.projectId) : undefined;

        return project?.folderPath ?? null;
      })
  }) satisfies Partial<Handlers>;

export const threadFirstHalves = (deps: Pick<Deps, 'threads' | 'transcripts' | 'sessions'>) =>
  ({
    'threads:rewindPreview': async (_e, ...[id, userIndex]) => {
      const turns = await deps.transcripts.turnsFrom(id as string, userIndex as number);

      return hasSnapshots(turns) ? { handover: { threadId: id as string, turns } } : { value: { recorded: false, files: [] } };
    },
    'threads:rewind': async (_e, ...[id, userIndex, restoreFiles]) => {
      const handover = { threadId: id as string, userIndex: userIndex as number, restoreFiles: !!restoreFiles };

      // Putting files back needs the machine they are on, so only a rewind of the chat alone can be done without one.
      return restoreFiles ? { handover } : { handover, alone: () => rewindRecords(deps, handover.threadId, handover.userIndex) };
    }
  }) satisfies Partial<FirstHalves>;

export const threadSecondHalves = ({ threadService }: Pick<Deps, 'threadService'>) =>
  ({
    'threads:rewindPreview': (_e, { threadId, turns }) => threadService.previewTurns(threadId, turns),
    'threads:rewind': (_e, { threadId, userIndex, restoreFiles }) => threadService.rewind(threadId, userIndex, restoreFiles)
  }) satisfies Partial<SecondHalves>;

/** The `threads` channels that open a window of the system's. */
export const threadDesktopHandlers = ({ threads, transcripts }: Pick<Deps, 'threads' | 'transcripts'>) =>
  ({
    'projects:pickFolder': async (e) => {
      const { BrowserWindow, dialog } = requireDesktop('Folder picker');
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = { title: copy.system.chats.addFolder, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
      const choice = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);

      return choice.canceled || !choice.filePaths[0] ? null : choice.filePaths[0];
    },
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
    }
  }) satisfies Partial<Handlers>;
