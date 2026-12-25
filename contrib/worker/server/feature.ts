import type { DatabaseSync } from 'node:sqlite';
import type { FinishedWork } from '../../../src/shared/events';
import type { FirstPartyStartDeps } from '../../../src/main/first-party';
import type { ThreadStore } from '../../../src/main/db';
import type { Settings } from '../../../src/main/settings';
import type { FeatureContext, FeatureRuntime } from '../../../src/main/contrib-host/types';
import { implement } from '../../../src/main/contrib-host/types';
import { workerContract } from '../common/ipc';
import { workerCopy } from '../copy';
import { workerModelHooks, workerModelOf } from './build-model';
import { WorkerStore } from './store';
import { workerBrief, workerTools } from './tools';

interface WorkerDeps {
  context: FeatureContext;
  database: DatabaseSync;
  threads: ThreadStore;
  settings: Settings;
  notifyWhenAway: (title: () => string, body: string) => void;
  /** Where the workers' worktrees are kept: outside the chats' history, so "Clear data" and an export leave them alone. */
  worktreesDir: string;
}

/** The background workers as a feature: tools, the chats' folder and model, and telling the parent when one ends. */
export function createWorker({ context, database, threads, settings, worktreesDir, notifyWhenAway }: WorkerDeps): FeatureRuntime {
  const workers = new WorkerStore(database, worktreesDir);
  let started: FirstPartyStartDeps | undefined;

  const startChat = (parent: string, name: string, worktree: { branch: string; path: string; baseCommit: string; deps: boolean }, task: string): string => {
    const parentThread = threads.get(parent);
    if (!parentThread) {
      throw new Error(workerCopy.parentGone);
    }

    if (!started) {
      throw new Error('The workers are not ready yet.');
    }

    const child = threads.create(null, workerModelOf(settings.orchestrator) ?? settings.activeModel, {
      title: workerCopy.chatTitle(name),
      projectId: parentThread.projectId,
      parentId: parent,
      workspaceId: parentThread.workspaceId,
      mode: 'code',
      permission: parentThread.permission ?? settings.permissionMode
    });
    threads.setKind(child.id, 'worker');
    workers.register({ threadId: child.id, parentThreadId: parent, name, branch: worktree.branch, path: worktree.path, baseCommit: worktree.baseCommit });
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

  const rootOf = (threadId: string) => context.rootOf(threadId);

  return {
    tools: () =>
      workerTools({
        workers,
        rootOf,
        stop: (threadId) => started?.runs.stop(threadId),
        startChat
      }),
    privileged: {
      workspaceOf: (threadId) => workers.pathOf(threadId),
      hooks: {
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
      listen: (bus) => void bus.on('turnEnded', ({ threadId, text, outcome }) => void finish(threadId, outcome, text)),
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
            await workers.remove(rootOf(worker.parentThreadId) ?? '', worker, 'discarded');
          }
        },
        onDeleted: (threadId) => workers.forget(threadId)
      },
      describeChat: (threadId) => {
        const worker = workers.get(threadId);

        return worker ? `worker:${worker.name} (${worker.branch}) [${worker.status}]` : undefined;
      }
    },
    search: (query, limit) => workers.search(query, limit),
    sweepOrphans: (liveChatIds) => {
      for (const row of database.prepare('SELECT thread_id FROM workers').all() as { thread_id: string }[]) {
        if (!liveChatIds.has(row.thread_id)) {
          workers.forget(row.thread_id);
        }
      }
    }
  };
}
