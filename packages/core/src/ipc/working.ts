// The side of the window calls that needs the agent, the chat's files or a feature's working half: what a user's container answers, and
// what Desktop and today's server answer in the same process as the rest. Nothing here, or imported from here, uses kept-data storage.
import { placementOf } from '../container/placement';
import type { FeatureIpc } from '../contrib-host/types';
import { asCalls, type Call } from './call';
import { chatHandlers } from './chat';
import { refuseOtherChats } from './chat-ownership';
import { extensionsLiveHandlers, extensionsWorkingHandlers } from './extensions';
import { commentSecondHalves, commentWorkingHandlers, filesWorkingHandlers } from './files';
import { settingsWorkingHandlers } from './settings';
import type { SecondHalves } from './split';
import { threadSecondHalves, threadWorkingHandlers } from './threads';
import type { Deps, Handlers } from './types';

export type WorkingDeps = Pick<
  Deps,
  | 'sessions'
  | 'runs'
  | 'submission'
  | 'commentAsks'
  | 'jobs'
  | 'files'
  | 'fileSearch'
  | 'tracker'
  | 'git'
  | 'artifacts'
  | 'comments'
  | 'projects'
  | 'threads'
  | 'mcp'
  | 'skills'
  | 'plugins'
  | 'settings'
  | 'agent'
  | 'threadService'
  | 'sinkFor'
  | 'leases'
  | 'cluster'
  | 'remoteAnswers'
>;

/** Desktop and today's server take the same handlers, without the second halves, which they run through `joinHalves`. */
export function workingHandlers(deps: WorkingDeps & Pick<Deps, 'rootIfAny' | 'isBusy'>) {
  return {
    ...chatHandlers(deps as Deps),
    ...threadWorkingHandlers(deps),
    ...filesWorkingHandlers(deps),
    ...commentWorkingHandlers(deps),
    ...settingsWorkingHandlers(deps),
    ...extensionsLiveHandlers(deps),
    ...extensionsWorkingHandlers(deps)
  } satisfies Partial<Handlers>;
}

export const secondHalves = (deps: Pick<Deps, 'threadService' | 'commentAsks'>): SecondHalves => ({
  ...threadSecondHalves(deps),
  ...commentSecondHalves(deps)
});

/** Whether a container is ever asked for the channel. */
const isForContainer = (channel: string) => ['container', 'live', 'split'].includes(placementOf(channel) ?? '');

/** The handlers of a feature's working half, as its feature host registers them. */
export type RegisterFeatureIpc = (handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => void) => void;

/**
 * Every window call a container answers. A `split` channel takes the one value its first half handed over, and the others take what the
 * window sent. `sinkFor` in `deps` is given the sender's ID.
 */
export function createWorkingHandlers(base: WorkingDeps, registerFeatureIpc?: RegisterFeatureIpc): Record<string, Call> {
  const deps = {
    ...base,
    rootIfAny: (threadId?: string) => base.files.root(threadId),
    isBusy: (threadId: string) => base.runs.isBusy(threadId)
  };
  const own = workingHandlers(deps);
  const guarded = refuseOtherChats(own as unknown as Handlers, deps.threads) as unknown as Record<string, (event: unknown, ...args: unknown[]) => unknown>;
  const calls: Record<string, Call> = asCalls({ ...guarded, ...secondHalves(deps) });
  registerFeatureIpc?.((channel, listener) => {
    calls[channel] = (senderId, ...args) => listener({ sender: senderId }, ...args);
  });

  return Object.fromEntries(Object.entries(calls).filter(([channel]) => isForContainer(channel)));
}

export type { FeatureIpc };
