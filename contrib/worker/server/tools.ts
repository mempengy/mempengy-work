import { tool } from 'langchain';
import { z } from 'zod';
import { MAX_RUNNING_WORKERS, type WorkerRow, type WorkerStore } from './store';
import type { ToolConfig } from '../../../src/feature-api/main';

export interface WorkerToolDeps {
  workers: Pick<WorkerStore, 'isWorker' | 'running' | 'byName' | 'list' | 'createWorktree' | 'changes' | 'merge' | 'remove' | 'markTold'>;
  rootOf: (threadId: string) => Promise<string | null> | string | null;
  /** Creates the worker's chat in its worktree and starts it on the task. Returns the chat's id. */
  startChat: (
    parentThreadId: string,
    name: string,
    worktree: { branch: string; path: string; baseCommit: string; deps: boolean },
    task: string
  ) => string | Promise<string>;
  stop: (threadId: string) => void;
}

const threadOf = (cfg: ToolConfig): string | undefined => (cfg?.configurable?.thread_id ? String(cfg.configurable.thread_id) : undefined);
const live = (worker: WorkerRow) => worker.status !== 'merged' && worker.status !== 'discarded';

/** The first thing a worker is told: where it is, what to do, and the limits that keep it from stepping on anything. */
export const workerBrief = (name: string, branch: string, task: string, deps = false) =>
  `You are the background worker "${name}", started by the main agent. You work alone in your own git worktree on the branch ${branch}, a separate checkout of the project, so you cannot disturb the user's files or other workers. Do only this task:\n\n${task}\n\nRules: ${deps ? "the project's installed node_modules was copied into your worktree, so you can run its tests and checks; other untracked files (.env, build output) are not there." : "dependencies and other untracked files (node_modules, .env, build output) are not in your worktree; install what you need with the project's package manager only if it is necessary."} Do not start other workers, do not push, and do not switch branches. Your changes are saved as a commit on your branch automatically when you finish. End with a short report for the main agent: what you changed, what you checked and the result, and anything left undone or risky.`;

/** What every worker tool works with: the checks that the caller may use it, and finding a worker by name. */
function workerContext(deps: WorkerToolDeps) {
  const need = (cfg: ToolConfig) => {
    const id = threadOf(cfg);
    if (!id) {
      throw new Error('No chat to work from.');
    }

    if (deps.workers.isWorker(id)) {
      throw new Error('A worker cannot start or manage workers. Report back to the main agent instead.');
    }

    return id;
  };

  const guard =
    <Input>(fn: (input: Input, parent: string) => Promise<string>) =>
    async (input: Input, cfg: ToolConfig): Promise<string> => {
      try {
        return await fn(input, need(cfg));
      } catch (e) {
        return `Error: ${e instanceof Error ? e.message : String(e)}`;
      }
    };

  const find = (parent: string, name: string) => {
    const worker = deps.workers.byName(parent, name);
    if (!worker || !live(worker)) {
      throw new Error(`No worker named "${name}". Use worker_status to see them.`);
    }

    return worker;
  };

  return { deps, guard, find };
}

type WorkerContext = ReturnType<typeof workerContext>;

function spawnTool({ deps, guard }: WorkerContext) {
  return tool(
    guard(async (i: { name: string; task: string }, parent) => {
      if (deps.workers.running(parent) >= MAX_RUNNING_WORKERS) {
        return `Error: ${MAX_RUNNING_WORKERS} workers are already running. Wait for one to finish (worker_status) before starting another.`;
      }

      const existing = deps.workers.byName(parent, i.name);
      if (existing && live(existing)) {
        return `Error: A worker called "${existing.name}" already exists (${existing.status}). Pick another name, or merge or discard it first.`;
      }

      const root = await deps.rootOf(parent);
      if (!root) {
        throw new Error('This chat has no project folder.');
      }

      const wt = await deps.workers.createWorktree(root, i.name);
      try {
        await deps.startChat(parent, i.name, wt, i.task);
      } catch (e) {
        await deps.workers
          .remove(
            root,
            {
              threadId: '',
              parentThreadId: parent,
              name: i.name,
              branch: wt.branch,
              path: wt.path,
              baseCommit: wt.baseCommit,
              status: 'discarded',
              summary: '',
              createdAt: 0
            },
            'discarded'
          )
          .catch(() => undefined);
        throw e;
      }

      return `Started worker "${i.name}" on branch ${wt.branch}, working from commit ${wt.baseCommit.slice(0, 7)}. It runs in the background: it only sees committed code (not your uncommitted edits)${wt.deps ? ', with the installed dependencies copied in' : ' and starts without installed dependencies'}. You are told when it finishes: carry on with other work, or end your turn if there is none. Do not edit the files it was given.`;
    }),
    {
      name: 'worker_spawn',
      description:
        'Start a background worker: a separate agent that does one self-contained task in its own git worktree and branch, while you keep working. Use it for independent pieces that touch different files (a refactor of one module, tests for another, a documentation pass). The worker starts from the last commit, so commit anything it needs first; it never sees your uncommitted edits. Give it a complete task: files, the goal, how to verify. At most 3 run at once. When it finishes you are told, then review it (worker_status, git_diff) and bring it in with worker_merge.',
      schema: z.object({
        name: z.string().min(1).max(40).describe('A short name, e.g. "auth-tests".'),
        task: z.string().min(10).max(8000).describe('The complete task, written so someone with no other context can do it.')
      })
    }
  );
}

function statusTool({ deps, guard }: WorkerContext) {
  return tool(
    guard(async (_i: object, parent) => {
      const rows = deps.workers.list(parent).filter(live);
      if (!rows.length) {
        return 'No workers.';
      }

      await deps.workers.markTold(rows.filter((worker) => worker.status !== 'running').map((worker) => worker.threadId));
      const parts = await Promise.all(
        rows.map(async (worker) => {
          const head = `${worker.name}: ${worker.status} (branch ${worker.branch})`;
          if (worker.status === 'running') {
            return `${head}\nStill working.`;
          }

          const changes = await deps.workers.changes(worker);

          return `${head}\n${worker.summary ? `Report: ${worker.summary}\n` : ''}Changes:\n${changes}`;
        })
      );

      return parts.join('\n\n');
    }),
    {
      name: 'worker_status',
      description: 'List your background workers: whether each is running or finished, its report, and a summary of the files it changed.',
      schema: z.object({})
    }
  );
}

function mergeTool({ deps, guard, find }: WorkerContext) {
  return tool(
    guard(async (i: { name: string }, parent) => {
      const worker = find(parent, i.name);
      const root = await deps.rootOf(parent);
      if (!root) {
        throw new Error('This chat has no project folder.');
      }

      const merged = await deps.workers.merge(root, worker);

      return merged.ok
        ? `Merged "${worker.name}" into the current branch (${merged.log}). Its worktree and branch are removed. Run run_checks to confirm the combined code works.`
        : `Error: ${merged.reason}`;
    }),
    {
      name: 'worker_merge',
      description:
        "Merge a finished worker's branch into the project's current branch with a merge commit, then remove its worktree. Review its changes first. A conflict is undone and reported, so nothing is left half merged. Needs the user's approval.",
      schema: z.object({ name: z.string() })
    }
  );
}

function discardTool({ deps, guard, find }: WorkerContext) {
  return tool(
    guard(async (i: { name: string }, parent) => {
      const worker = find(parent, i.name);
      const root = await deps.rootOf(parent);
      if (!root) {
        throw new Error('This chat has no project folder.');
      }

      if (worker.status === 'running') {
        deps.stop(worker.threadId);
      }

      await deps.workers.remove(root, worker, 'discarded');

      return `Discarded "${worker.name}": its worktree and branch are deleted and its changes are gone.`;
    }),
    {
      name: 'worker_discard',
      description: "Throw a worker away: stop it if it is running, delete its worktree and branch, and drop its changes. Needs the user's approval.",
      schema: z.object({ name: z.string() })
    }
  );
}

/** Tools for a code chat to hand work to background workers and bring their results back. */
export function workerTools(deps: WorkerToolDeps) {
  const context = workerContext(deps);

  return [spawnTool(context), statusTool(context), mergeTool(context), discardTool(context)];
}
