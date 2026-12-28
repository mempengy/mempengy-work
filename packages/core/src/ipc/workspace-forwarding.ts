import { currentOwnerId } from '../ownership';
import { answerRemoteCalls } from './remote-calls';
import { decodeBytes, encodeBytes } from '../cluster/bytes';
import { serverOfChat } from './chat-steering';
import type { Deps } from './types';

/**
 * What a window asks about the files and repository a chat works in, and where its thread id is among the arguments. The files are on
 * the owner's computer, which is connected to one server; a request that lands on another server is passed to that one.
 */
const WORKSPACE_CHANNELS: Readonly<Record<string, { threadAt: number; runningFirst?: boolean }>> = {
  'files:read': { threadAt: 1 },
  'files:upload': { threadAt: 2 },
  'files:delete': { threadAt: 1 },
  'files:tree': { threadAt: 0 },
  'files:changes': { threadAt: 0 },
  'files:turnChange': { threadAt: 0 },
  'files:search': { threadAt: 2 },
  'git:state': { threadAt: 0 },
  'git:changes': { threadAt: 0 },
  // A command's jobs are kept by the server that ran it, which is the one running the chat if one is.
  'jobs:list': { threadAt: 0, runningFirst: true },
  'jobs:clear': { threadAt: 0, runningFirst: true }
};

const PREFIX = 'workspace:';

/** Files travel as text between servers: past this a read or an upload is refused rather than filling the database. */
const MAX_BYTES = 24 * 1024 * 1024;

/** Whether a call from another server is for one of these channels. */
export function isWorkspaceCall(method: string): boolean {
  return method.startsWith(PREFIX) && method.slice(PREFIX.length) in WORKSPACE_CHANNELS;
}

type Handler = (senderId: string, ...args: unknown[]) => unknown;

/**
 * With several servers on one database, replaces each workspace channel in `handlers` by one that goes to the server the owner's computer
 * is connected to when that is not this one, and answers calls from other servers for the same channels. Does nothing without a cluster.
 */
export function forwardWorkspaceChannels(deps: Deps, handlers: Record<string, Handler>): void {
  const { cluster, leases } = deps;
  if (!cluster || !leases) {
    return;
  }

  const local = { ...handlers };
  answerRemoteCalls(deps, {
    accepts: (method) => method.startsWith(PREFIX) && method.slice(PREFIX.length) in local,
    handle: async (method, args) => encodeBytes(await local[method.slice(PREFIX.length)]('', ...(decodeBytes(args) as unknown[])))
  });

  for (const [channel, { threadAt, runningFirst }] of Object.entries(WORKSPACE_CHANNELS)) {
    const own = local[channel];
    if (!own) {
      continue;
    }

    handlers[channel] = async (senderId, ...args) => {
      const threadId = args[threadAt];
      const server = typeof threadId === 'string' && threadId ? await serverOfChat(deps, threadId, { isRunningCounted: !!runningFirst }) : undefined;
      if (!server) {
        return own(senderId, ...args);
      }

      const encoded = JSON.stringify(encodeBytes(args));
      if (encoded.length > MAX_BYTES * 1.4) {
        throw new Error('This file is too large to pass between servers.');
      }

      return decodeBytes(await cluster.call(server, `${PREFIX}${channel}`, JSON.parse(encoded) as unknown[], currentOwnerId()));
    };
  }
}
