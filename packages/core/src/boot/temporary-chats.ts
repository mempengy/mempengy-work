// What a chat on a computer the server started, whose files go when it stops, is given: a check for unsaved work and a way to keep its files.
import type { ArtifactStore } from '../artifacts';
import type { ThreadStore } from '../threads';
import { freshComputerCommand, outputsCommand, parseOutputs, publishOutputs, type OutputsPublisher } from '../outputs-sync';
import { scrubbedEnv } from '../sandbox';
import { branchOf, parseUnsavedWork, unsavedWorkCommand, type UnsavedWorkChecker } from '../unsaved-work';
import type { Workspace } from '../workspace';
import type { Services } from './services';

export type ChatScopes = Pick<ThreadStore, 'cached'>;

/** The person and workspace a chat's computer is for. */
export function scopeOfChat(threads: ChatScopes, chatId: string): { ownerId: string; workspaceId: string } | null {
  const chat = threads.cached(chatId);

  return chat ? { ownerId: chat.ownerId, workspaceId: chat.workspaceId ?? '' } : null;
}

/** Whether the chat's computer is one the server started whose files go when it stops. */
export function isTemporaryChat(chatId: string, { threads, services }: { threads: ChatScopes; services: Services }): boolean {
  const scope = scopeOfChat(threads, chatId);

  return !!scope && services.runtimes.isStartedFor(scope.ownerId, scope.workspaceId) && !services.provisioning.keepsFilesOf(scope.ownerId);
}

/**
 * Stores what a chat leaves in its outputs folder, for the same chats. The server reads each file over the computer's file access and
 * writes it as the owner, under the owner's limits; what each file was when it was stored is kept here, so a file is stored again only when it changes.
 */
export function outputsOf(
  chatId: string,
  {
    threads,
    services,
    workspace,
    artifacts,
    seen
  }: { threads: ThreadStore; services: Services; workspace: Workspace; artifacts: ArtifactStore; seen: Map<string, Map<string, string>> }
): OutputsPublisher | undefined {
  if (!isTemporaryChat(chatId, { threads, services })) {
    return undefined;
  }

  const kept = seen.get(chatId) ?? new Map<string, string>();
  seen.set(chatId, kept);

  const isCold = async (): Promise<boolean> => {
    const scope = scopeOfChat(threads, chatId);
    const root = scope && services.runtimes.workspaceRootFor(scope.ownerId, scope.workspaceId);
    if (!root) {
      return false;
    }

    const result = await workspace.exec.execute(
      { command: freshComputerCommand(root, chatId), cwd: root, env: scrubbedEnv(), timeoutSec: 30 },
      root,
      { enabled: true, network: false },
      { network: false, folders: [root] }
    );

    return result.exitCode === 0 && result.output.trim() === 'fresh';
  };

  return {
    isFreshComputer: isCold,
    publish: (folders) =>
      publishOutputs(
        {
          seen: kept,
          list: async (searched) => {
            const cwd = searched[0];
            const result = await workspace.exec.execute(
              { command: outputsCommand(searched), cwd, env: scrubbedEnv(), timeoutSec: 60 },
              cwd,
              { enabled: true, network: false },
              { network: false, folders: searched }
            );

            return result.exitCode === 0 ? parseOutputs(result.output, searched) : [];
          },
          read: (path) => workspace.panel.readBytes(path),
          store: async ({ title, format, bytes, markdown }) => {
            await artifacts.createFile(threads.cachedResourceThreadId(chatId), title, { format, bytes, markdown });
          }
        },
        folders
      )
  };
}

/**
 * What a chat's computer holds that is not saved, when that computer is one the server started and its files go when it stops. Undefined
 * for a chat on a computer that keeps its files, which is most of them, so nothing is asked of those.
 */
export function unsavedWorkOf(
  chatId: string,
  { threads, services, workspace }: { threads: ChatScopes; services: Services; workspace: Workspace }
): UnsavedWorkChecker | undefined {
  if (!isTemporaryChat(chatId, { threads, services })) {
    return undefined;
  }

  return {
    branch: branchOf(chatId, services.git.policy.pushBranchPrefix),
    find: async (folders) => {
      const cwd = folders[0];
      const result = await workspace.exec.execute(
        { command: unsavedWorkCommand(folders), cwd, env: scrubbedEnv(), timeoutSec: 60 },
        cwd,
        { enabled: true, network: false },
        { network: false, folders }
      );

      return result.exitCode === 0 ? parseUnsavedWork(result.output) : [];
    }
  };
}
