/**
 * What happens to each event a cloud sends. Every event has an entry, so a new one cannot be added without deciding. Kept apart from
 * `routing.ts`' calls so the preload can read it without the features.
 */
import { scopeAttachments, scopeChatEvent, scopeQueue, scopeState, type ScopeChatBody, type ScopeId } from './routing';
import type { EventChannel, IpcEvents } from './index';

export interface EventRouting<Name extends EventChannel> {
  /** A window listening for this event hears it when a cloud sends it too, along with which host that was. */
  relayFromCloud: boolean;
  /** Gives the identifiers in a cloud's event the cloud's scope. Absent: it holds none. */
  scopeEvent?: (payload: IpcEvents[Name], scope: ScopeId, scopeChatBody?: ScopeChatBody) => IpcEvents[Name];
}

export const eventRouting: { [Name in EventChannel]: EventRouting<Name> } = {
  'mcp:waiting': { relayFromCloud: true, scopeEvent: (event, scope) => ({ ...event, threadId: scope(event.threadId) }) },
  'places:changed': { relayFromCloud: false },
  'places:status': { relayFromCloud: false },
  'places:event': { relayFromCloud: false },
  'tunnels:changed': { relayFromCloud: false },
  'app:openRequested': { relayFromCloud: false },
  'app:openExternal': { relayFromCloud: false },
  'rpc:answer': { relayFromCloud: false },
  'chat:delta': {
    relayFromCloud: true,
    scopeEvent: (event, scope, scopeChatBody) => {
      let { item } = event;
      if (item.kind === 'user') {
        item = { ...item, attachments: scopeAttachments(scope, item.attachments) };
      } else if (item.kind === 'event') {
        item = { ...item, event: scopeChatEvent(scope, item.event, scopeChatBody) };
      } else if (item.kind === 'queue') {
        item = { ...item, queue: scopeQueue(scope, item.queue) };
      } else if (item.kind === 'reset') {
        item = { ...item, state: scopeState(scope, item.state, scopeChatBody) };
      }

      return { ...event, item, threadId: scope(event.threadId) };
    }
  },
  'jobs:event': {
    relayFromCloud: true,
    scopeEvent: (event, scope) => ({ ...event, job: { ...event.job, id: scope(event.job.id), threadId: scope(event.job.threadId) } })
  },
  'data:progress': { relayFromCloud: false },
  'providers:usage': { relayFromCloud: false },
  'providers:authState': { relayFromCloud: false },
  'gitCredentials:authFlow': { relayFromCloud: true },
  'gitCredentials:changed': { relayFromCloud: true },
  'drag:active': { relayFromCloud: false },
  'library:changed': { relayFromCloud: true },
  'artifact:saved': { relayFromCloud: true, scopeEvent: (event, scope) => ({ ...event, threadId: scope(event.threadId) }) },
  'settings:changed': { relayFromCloud: true },
  'plugins:marketplacesAdded': { relayFromCloud: true },
  'pane:close': { relayFromCloud: false },
  // A feature's own events are scoped by its contract, which only the main process reads (see `scopeRemoteEvent`).
  'contrib:event': { relayFromCloud: true }
};
