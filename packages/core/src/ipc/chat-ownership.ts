// A chat id comes from the window, so it is held to its owner before anything is done with it. The database already narrows what is
// stored; what is kept in memory (runs, queues, open documents, the chat cache) does not, so the call is refused before its handler.
import type { ThreadStore } from '../threads';
import type { Channel } from '@mempengy/shared/ipc';
import type { Handlers } from './types';

/** Which argument of each channel names a chat. The channels of jobs and of runs check their own, since they also serve other servers. */
const CHAT_ARGUMENTS: Partial<Record<Channel, number>> = {
  'artifacts:delete': 0,
  'artifacts:exportDocx': 0,
  'artifacts:exportPdf': 0,
  'artifacts:get': 0,
  'artifacts:getBytes': 0,
  'artifacts:holdCursor': 0,
  'artifacts:list': 0,
  'artifacts:new': 0,
  'artifacts:rename': 0,
  'artifacts:restore': 0,
  'artifacts:save': 0,
  'artifacts:saveBlocks': 0,
  'artifacts:saveBytes': 0,
  'artifacts:versions': 0,
  'comments:add': 0,
  'comments:anchor': 0,
  'comments:ask': 0,
  'comments:delete': 0,
  'comments:list': 0,
  'comments:pin': 0,
  'comments:reply': 0,
  'comments:resolve': 0,
  'files:changes': 0,
  'files:delete': 1,
  'files:open': 1,
  'files:read': 1,
  'files:reveal': 1,
  'files:search': 2,
  'files:tree': 0,
  'files:turnChange': 0,
  'files:upload': 2,
  'folder:details': 0,
  'folder:openIn': 0,
  'folder:openRepository': 0,
  'folder:reveal': 0,
  'git:changes': 0,
  'git:state': 0,
  'instructions:draft': 0,
  'mcp:pending': 0,
  'sideChats:list': 0,
  'skills:list': 0,
  'threads:createSideChat': 0,
  'threads:delete': 0,
  'threads:environment': 0,
  'threads:export': 0,
  'threads:exportMarkdown': 0,
  'threads:fork': 0,
  'threads:load': 0,
  'threads:move': 0,
  'threads:moveWorkspace': 0,
  'threads:rename': 0,
  'threads:rewind': 0,
  'threads:rewindPreview': 0,
  'threads:setMode': 0,
  'threads:setPermission': 0,
  'threads:setPlan': 0,
  'threads:setSandbox': 0,
  'usage:chat': 0
};

/** The instructions channels name a chat inside their target. */
const INSTRUCTION_TARGETS: Partial<Record<Channel, number>> = { 'instructions:project': 0, 'instructions:saveProject': 1 };

type Handler = (e: unknown, ...args: unknown[]) => unknown;

/**
 * Returns the handlers, each refusing a chat that is known to be someone else's as one that does not exist. A chat nobody knows of is
 * left to the handler: there is nothing of anyone's behind it.
 */
export function refuseOtherChats(handlers: Handlers, threads: Pick<ThreadStore, 'ownerOf' | 'isVisibleToCaller'>): Handlers {
  const assertNotOthers = (threadId: unknown) => {
    if (typeof threadId === 'string' && threads.ownerOf(threadId) !== undefined && !threads.isVisibleToCaller(threadId)) {
      throw new Error('Chat not found');
    }
  };

  const guarded: Record<string, Handler> = { ...(handlers as unknown as Record<string, Handler>) };
  const guard = (channel: string, chatOf: (args: unknown[]) => unknown) => {
    const handle = guarded[channel];
    if (handle) {
      guarded[channel] = (e, ...args) => {
        assertNotOthers(chatOf(args));

        return handle(e, ...args);
      };
    }
  };

  for (const [channel, position] of Object.entries(CHAT_ARGUMENTS)) {
    guard(channel, (args) => args[position]);
  }

  for (const [channel, position] of Object.entries(INSTRUCTION_TARGETS)) {
    guard(channel, (args) => (args[position] as { threadId?: unknown } | undefined)?.threadId);
  }

  return guarded as unknown as Handlers;
}
