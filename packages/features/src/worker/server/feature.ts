import type { FinishedWork } from '@mempengy/shared/feature-api/shared';
import {
  type FeatureContext,
  type FeatureDb,
  type FeatureRuntime,
  type FirstPartyStartDeps,
  implement,
  type Settings,
  type ThreadStore
} from '@mempengy/feature-api/main';
import { workerContract } from '@mempengy/shared/features/worker/common/ipc';
import { workerCopy } from '@mempengy/shared/features/worker/copy';
import { workerModelHooks, workerModelOf } from './build-model';
import { WorkerStore, type WorkerDatabase } from './store';
import { workerBrief, workerTools } from './tools';

/** MERGE: `isBusy` is on `FeatureRuntime` once the feature host's types have it. */
export type ClosableRuntime = FeatureRuntime & { isBusy: () => boolean };

interface WorkerDeps {
  context: FeatureContext;
  database: FeatureDb<WorkerDatabase>;
  threads: ThreadStore;
  settings: Settings;
  notifyWhenAway: (title: () => string, body: string) => void;
  /** Where the workers' worktrees are kept: outside the chats' history, so "Clear data" and an export leave them alone. */
  worktreesDir: string;
  /** Whether another live process is running a chat: its workers are not interrupted. */
  isRunningElsewhere?: (threadId: string) => Promise<boolean>;
}

/** The background workers as a feature: tools, the chats' folder and model, and telling the parent when one ends. */
export async function createWorker({
  context,
  database,
  threads,
  settings,
  worktreesDir,
  notifyWhenAway,
  isRunningElsewhere
}: WorkerDeps): Promise<ClosableRuntime> {
  const workers = new WorkerStore(database, worktreesDir, isRunningElsewhere);
  await workers.whenReady();
  let started: FirstPartyStartDeps | undefined;

  const startChat = async (
    parent: string,
    name: string,
    worktree: { branch: string; path: string; baseCommit: string; deps: boolean },
    task: string
  ): Promise<string> => {
    const parentThread = await threads.get(parent);
    if (!parentThread) {
      throw new Error(workerCopy.parentGone);
    }

    if (!started) {
      throw new Error('The workers are not ready yet.');
    }

    const child = await threads.create(null, workerModelOf(settings.orchestrator) ?? settings.activeModel, {
      title: workerCopy.chatTitle(name),
      projectId: parentThread.projectId,
      parentId: parent,
      workspaceId: parentThread.workspaceId,
      mode: 'code',
      permission: parentThread.permission ?? settings.permissionMode
    });
    await threads.setKind(child.id, 'worker');
    await workers.register({ threadId: child.id, parentThreadId: parent, name, branch: worktree.branch, path: worktree.path, baseCommit: worktree.baseCommit });
    started.runs.start(child.id, workerBrief(name, worktree.branch, task, worktree.deps));

    return child.id;
  };

  /** A worker's run ended: its work is saved as a commit on its branch, the user hears of it if elsewhere, and the parent is woken. */
  const finish = async (threadId: string, outcome: 'done' | 'failed' | 'stopped', text: string) => {
    const worker = await workers.finish(threadId, outcome, text);
    if (!worker) {
      return;
    }

    notifyWhenAway(() => workerCopy.notification(outcome === 'done' ? 'finished' : outcome), worker.name);

    started?.runs.workFinished(worker.parentThreadId);
  };

  /** Runs that ended and are still being saved. */
  const finishing = new Set<Promise<void>>();
  let stopListening: (() => void) | undefined;

  const rootOf = (threadId: string) => Promise.resolve(context.rootOf(threadId));

  return {
    tools: () =>
      workerTools({
        workers,
        rootOf,
        stop: (threadId) => started?.runs.stop(threadId),
        startChat
      }),
    workspaceOf: (threadId) => workers.pathOf(threadId),
    fullHooks: {
      // While Orchestrator is on, a worker is one more builder: its chat runs on the Build model.
      ...workerModelHooks(workers, () => settings.orchestrator),
      isBackground: (threadId) => workers.isWorker(threadId),
      finishedWork: (parentThreadId) => {
        const done = workers.finished(parentThreadId);
        const news: FinishedWork[] = done
          .filter((worker) => worker.status !== 'stopped')
          .map((worker) => ({ kind: 'worker', name: worker.name, status: worker.status, label: workerCopy.wake(worker.name, worker.status) }));

        return {
          notes: done.map((worker) => `[Mempengy] Worker "${worker.name}" ${worker.status}. Review it with worker_status, then merge or discard it.`),
          news,
          told: () => workers.markTold(done.map((worker) => worker.threadId))
        };
      }
    },
    listen: (bus) => {
      stopListening = bus.on('turnEnded', ({ threadId, text, outcome }) => {
        const saving = finish(threadId, outcome, text).catch((error) => console.warn('[worker] Could not save how a worker ended:', error));
        finishing.add(saving);
        void saving.then(() => finishing.delete(saving));
      });
    },
    isBusy: () => finishing.size > 0 || workers.isBusy(),
    async onQuit() {
      stopListening?.();
      await Promise.all(finishing);
      await workers.close();
    },
    start: (deps) => {
      started = deps;

      return implement(workerContract, {
        list: (threadId) => workers.info(threadId, (workerId) => deps.sessions.snapshot(workerId).state.status === 'approval')
      });
    },
    threadHooks: {
      ownedChats: (threadId) => workers.list(threadId).map((worker) => worker.threadId),
      // A worker's worktree is outside the database, so it is removed with its chat.
      onDelete: async (threadId) => {
        const worker = workers.get(threadId);
        if (worker && worker.status !== 'merged' && worker.status !== 'discarded') {
          await workers.remove((await rootOf(worker.parentThreadId)) ?? '', worker, 'discarded');
        }
      },
      onDeleted: (threadId) => workers.forget(threadId)
    },
    describeChat: (threadId) => {
      const worker = workers.get(threadId);

      return worker ? `worker:${worker.name} (${worker.branch}) [${worker.status}]` : undefined;
    },
    search: (query, limit) => workers.search(query, limit),
    sweepOrphans: async (liveChatIds) => {
      for (const threadId of workers.allThreadIds()) {
        if (!liveChatIds.has(threadId)) {
          await workers.forget(threadId);
        }
      }
    }
  };
}
