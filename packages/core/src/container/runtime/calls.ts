// The window calls a container answers, made from the same handlers as the server's. This is the one place that says which handlers
// those are, so that `placement.ts` and the split handlers are joined here.
import type { Deps, Handlers } from '../../ipc/types';
import { chatHandlers } from '../../ipc/chat';
import { extensionsHandlers } from '../../ipc/extensions';
import { filesHandlers } from '../../ipc/files';
import { settingsHandlers } from '../../ipc/settings';
import { threadsHandlers } from '../../ipc/threads';
import { refuseOtherChats } from '../../ipc/chat-ownership';
import type { Sink } from '../../sessions';

export type CallDeps = Pick<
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
  | 'agent'
  | 'settings'
>;

/** Of the groups whose other calls are the control plane's, those that need the chat's folder. */
const OF_SETTINGS = ['instructions:project', 'instructions:saveProject', 'instructions:draft'] as const;
const OF_THREADS = ['projects:activate', 'projects:missingFolders'] as const;

const pick = <Group, Name extends keyof Group>(handlers: Group, names: readonly Name[]) =>
  Object.fromEntries(names.map((name) => [name, handlers[name]])) as Pick<Group, Name>;

export type Call = (senderId: string, ...args: unknown[]) => unknown;

export function createCalls(base: CallDeps, sinkFor: (senderId: string) => Sink): Record<string, Call> {
  // The handlers below take no more than these from `Deps`.
  const deps = {
    ...base,
    rootIfAny: (threadId?: string) => base.files.root(threadId),
    sinkFor: (sender: unknown) => sinkFor(String(sender))
  } as unknown as Deps;
  const handlers = refuseOtherChats(
    {
      ...chatHandlers(deps),
      ...filesHandlers(deps),
      ...extensionsHandlers(deps),
      ...pick(settingsHandlers(deps), OF_SETTINGS),
      ...pick(threadsHandlers(deps), OF_THREADS)
    } as unknown as Handlers,
    deps.threads
  );

  return Object.fromEntries(
    Object.entries(handlers).map(([channel, handler]) => [
      channel,
      (senderId: string, ...args: unknown[]) => (handler as unknown as (e: unknown, ...rest: unknown[]) => unknown)({ sender: senderId }, ...args)
    ])
  );
}
