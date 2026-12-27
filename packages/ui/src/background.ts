import { stateOf } from './agent';
import { jobsOf, runningJobs } from './jobs';
import type { Block } from '@mempengy/shared/transcript';

export type Delegation = Extract<Block, { kind: 'tool' }>;

/** The sub-agents this chat has handed work to (calls of the `task` tool), newest first. Their traces are kept on the chat. */
export const delegationsOf = (thread: string | null): Delegation[] =>
  stateOf(thread)
    .blocks.filter((block): block is Delegation => block.kind === 'tool' && block.name === 'task' && !block.sub)
    .reverse();

export const isActive = (delegation: Delegation) => delegation.state === 'running' || delegation.state === 'waiting';

/** What the Background tasks tab counts: running jobs and sub-agents still working. */
export const runningBackground = (thread: string | null) => runningJobs(thread) + delegationsOf(thread).filter(isActive).length;

export const hasBackground = (thread: string | null) => jobsOf(thread).length + delegationsOf(thread).length > 0;
