// What the other windows are told after a call that changed something, for a process whose windows are reached through the event hub.
import type { Channel } from '@mempengy/shared/ipc';
import { coreRouting } from '@mempengy/shared/ipc/routing';
import { getEventHub } from '../push';
import type { Call } from './call';

/** The user's own saves of a document. Another window showing it reloads it, or says it changed when it has unsaved edits. */
export const DOC_SAVES = new Set<Channel>(['artifacts:save', 'artifacts:saveBlocks', 'artifacts:saveBytes']);

/** What the other windows are told after a call, if anything. */
export function changeOf(channel: Channel) {
  const { changes } = coreRouting[channel];
  if (changes === 'library') {
    return 'library:changed';
  }

  return changes === 'settings' ? 'settings:changed' : null;
}

/** The call, followed by the notice it owes the other windows. */
export function withWindowNotices(channel: Channel, call: Call): Call {
  const change = changeOf(channel);
  if (DOC_SAVES.has(channel)) {
    return async (senderId, ...args) => {
      const result = await call(senderId, ...args);
      if (typeof args[0] === 'string' && typeof args[1] === 'number') {
        getEventHub()?.broadcastExcept(senderId, 'artifact:saved', { threadId: args[0], docId: args[1] });
      }

      return result;
    };
  }

  if (!change) {
    return call;
  }

  return async (senderId, ...args) => {
    const result = await call(senderId, ...args);
    getEventHub()?.broadcastExcept(senderId, change, null);

    return result;
  };
}
