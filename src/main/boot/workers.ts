import { copy } from '../../themes/active';
import type { TurnOutcome } from '../run-hooks';
import type { ThreadHooks } from '../thread-hooks';
import { workerBrief } from '../workers/tools';
import { workerModelOf } from '../workers/build-model';
import type { Models } from './models';
import { notifyWhenAway } from './services';
import type { Stores } from './stores';

export interface WorkerParts {
  models: Models;
  stores: Stores;
  startRun: (threadId: string, text: string) => void;
}

/** A worker is a code chat of its own, working in its worktree. It is started on its task straight away. */
export function workerStarter({ models, stores, startRun }: WorkerParts) {
  const { threads, settings } = models;

  return (parent: string, name: string, wt: { branch: string; path: string; baseCommit: string; deps: boolean }, task: string): string => {
    const parentThread = threads.get(parent);
    if (!parentThread) {
      throw new Error(copy.system.notifications.workerParentGone);
    }

    const child = threads.create(null, workerModelOf(settings.orchestrator) ?? settings.activeModel, {
      title: copy.system.notifications.workerTitle(name),
      projectId: parentThread.projectId,
      parentId: parent,
      workspaceId: parentThread.workspaceId,
      mode: 'code',
      permission: parentThread.permission ?? settings.permissionMode
    });
    stores.workers.register({ threadId: child.id, parentThreadId: parent, name, branch: wt.branch, path: wt.path, baseCommit: wt.baseCommit });
    startRun(child.id, workerBrief(name, wt.branch, task, wt.deps));

    return child.id;
  };
}

/** A worker's run ended: its work is saved as a commit on its branch, and the user hears of it if they are elsewhere. Does nothing for other chats. */
export async function finishWorker({ workers }: Stores, threadId: string, outcome: TurnOutcome, text: string) {
  const worker = await workers.finish(threadId, outcome, text);
  if (worker) {
    notifyWhenAway(() => copy.system.notifications.worker(outcome === 'done' ? 'finished' : outcome), worker.name);
  }

  return worker;
}

export function workerThreadHooks({ workers, rootOfThread }: Stores): ThreadHooks {
  return {
    ownedChats: (id) => workers.list(id).map((worker) => worker.threadId),
    // A worker's worktree is outside the database, so it is removed with its chat.
    onDelete: async (id) => {
      const worker = workers.get(id);
      if (worker && worker.status !== 'merged' && worker.status !== 'discarded') {
        await workers.remove(rootOfThread(worker.parentThreadId) ?? '', worker, 'discarded');
      }
    }
  };
}
