/** Background workers: separate agents that each do one task in their own git worktree while the main agent carries on. */
import { workerContract } from './common/ipc';
import type { ContribTool, FeatureManifest } from '../../feature-api/contract';

const changing: ContribTool = { effect: 'repo-change', chats: ['code'], limits: { repeat: 'guard', changes: true } };

export const worker: FeatureManifest = {
  id: 'worker',
  needsFilesHere: true,
  ipc: workerContract,
  // It starts and stops the workers' runs, hears when they end, sets their model and folder.
  capabilities: ['full-hooks', 'runs', 'core-stores'],
  // A worker's chat is the worker's own: out of the user's list, on the sandbox choice of the chat that started it, and alone with its task.
  threadKinds: { worker: { isInternal: true, inheritsSandbox: true, worksAlone: true } },
  tools: {
    worker_spawn: changing,
    worker_status: { effect: 'read', chats: ['code'], limits: { repeat: 'free' } },
    worker_merge: changing,
    worker_discard: changing
  },
  toolGroups: {
    worker: {
      summary: 'background coding workers in isolated git worktrees for independent pieces of a larger job',
      tools: ['worker_spawn', 'worker_status', 'worker_merge', 'worker_discard'],
      guide:
        'For independent pieces of a larger job that touch different files, hand one to a background worker with worker_spawn: it works in its own git worktree and branch from the last commit, so commit what it needs first. Check on it with worker_status, review its changes with git_diff, and bring them in with worker_merge (or worker_discard); do not edit the files you gave it meanwhile. Do not use workers for small or tightly coupled changes.'
    }
  }
};
