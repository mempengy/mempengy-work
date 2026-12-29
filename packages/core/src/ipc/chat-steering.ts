import { currentOwnerId } from '../ownership';
import { answerRemoteCalls } from './remote-calls';
import type { Deps } from './types';

/** The chat actions that must run where the chat is being run: they steer a run, its queue or its approvals. */
export const CHAT_ACTIONS = [
  'chat:submit',
  'agent:send',
  'agent:resume',
  'agent:answer',
  'agent:stop',
  'queue:remove',
  'queue:sendNow',
  'queue:clear',
  'queue:release',
  'queue:resume',
  'subagent:steer',
  'agent:resumeLost',
  'agent:compact'
] as const;

export type ChatAction = (typeof CHAT_ACTIONS)[number];

/** Whether a call from another server is one of these: the app that serves the cluster asks before any user's handlers exist. */
export function isChatCall(method: string): boolean {
  return method === 'chat:snapshot' || (CHAT_ACTIONS as readonly string[]).includes(method);
}

/** What can start a run, and so needs the server that holds the owner's computer. */
const STARTS: ReadonlySet<string> = new Set(['chat:submit', 'agent:send', 'agent:resumeLost', 'agent:compact']);

export type LocalActions = Record<ChatAction | 'chat:snapshot', (event: unknown, ...args: unknown[]) => unknown>;

/**
 * With several servers on one database, a request that steers a chat's run must be carried out by the server that runs it. Registers how
 * this server answers such a request from another, and returns each action as one that goes where it must: here, or to that server.
 * With no cluster the actions are returned as they are.
 */
export function steerChatActions(deps: Deps, local: LocalActions): Record<ChatAction, (event: unknown, ...args: unknown[]) => unknown> {
  const { cluster, leases } = deps;
  if (!cluster || !leases) {
    return Object.fromEntries(CHAT_ACTIONS.map((name) => [name, local[name]])) as Record<ChatAction, LocalActions[ChatAction]>;
  }

  // Another server asks this one; it runs the action as the same person.
  answerRemoteCalls(deps, {
    accepts: (method) => method in local,
    handle: async (method, args) => local[method as ChatAction | 'chat:snapshot']({ sender: '' }, ...args)
  });

  return Object.fromEntries(
    CHAT_ACTIONS.map((name) => [
      name,
      async (event: unknown, threadId: string, ...rest: unknown[]) => {
        const server = await serverOfChat(deps, threadId, { isRunningCounted: true, isStart: STARTS.has(name) });

        return server ? cluster.call(server, name, [threadId, ...rest], currentOwnerId()) : local[name](event, threadId, ...rest);
      }
    ])
  ) as Record<ChatAction, LocalActions[ChatAction]>;
}

/**
 * The server a request about a chat must go to, when it is not this one: the one running the chat (when `isRunningCounted`), else for
 * something that starts a run or reads the chat's files, the one the owner's computer is connected to.
 */
export async function serverOfChat(
  deps: Deps,
  threadId: string,
  { isRunningCounted, isStart = true }: { isRunningCounted: boolean; isStart?: boolean }
): Promise<string | undefined> {
  const running = isRunningCounted ? await deps.leases?.holderElsewhere(threadId) : undefined;
  if (running || !isStart) {
    return running;
  }

  const thread = await deps.threads.get(threadId);

  return deps.runtimes.nodeFor(currentOwnerId(), thread?.workspaceId ?? '');
}
