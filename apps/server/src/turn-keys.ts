import { AsyncLocalStorage } from 'node:async_hooks';
import { getCurrentThreadId } from '@mempengy/core/agent/providers/thread-context';
import type { ChatAccess } from '@mempengy/core/chat-access';
import { debugKeySharing, shortId } from '@mempengy/core/debug-key-sharing';
import { currentAudience, currentOwnerId, LOCAL_OWNER_ID } from '@mempengy/core/ownership';
import type { ModelLend } from '@mempengy/shared/model-lend';

/** Said when a turn would need a key nobody sent with it, such as work that woke itself while the person was away. */
export const NO_LENT_KEY =
  'This chat uses your own model key, which the cloud only holds while it handles a message you send. Send a message from your desktop app to continue.';

/**
 * What the request being handled brought, if it brought anything. Set for every call that can use a model, even one with no key.
 * A run the request starts goes on in its context long after the call has answered, so the scope says when it is over: from then on
 * the request is no longer the one asking, and what it carried is not taken again.
 */
interface RequestScope {
  lend?: ModelLend;
  isOpen: boolean;
}

const carried = new AsyncLocalStorage<RequestScope>();

/** Handles a call that can use a model, with the key it carries (none, when the person is not lending one). */
export async function carryingLend<Result>(lend: ModelLend | undefined, work: () => Result | Promise<Result>): Promise<Result> {
  const scope: RequestScope = { lend, isOpen: true };
  try {
    return await carried.run(scope, work);
  } finally {
    scope.isOpen = false;
  }
}

const currentRequest = (): RequestScope | undefined => {
  const scope = carried.getStore();

  return scope?.isOpen ? scope : undefined;
};

/**
 * The keys people lent for the turns under way, by chat, in memory only. A key comes with the message that starts or continues a
 * turn and is let go when the chat has nothing running and nothing about to start, so it never outlives the work it was lent for, and a
 * restart, a dropped connection or another replica cannot leave a chat holding a stale one.
 */
export class TurnKeys {
  /** By chat, then by who lent: a lend serves only work done as that person, whatever chat id someone else names. */
  private readonly lends = new Map<string, Map<string, ModelLend>>();

  grant(threadId: string, lend: ModelLend): void {
    const lenders = this.lends.get(threadId) ?? new Map<string, ModelLend>();
    this.lends.set(threadId, lenders.set(currentOwnerId(), lend));
    debugKeySharing('key held for the chat', { chat: shortId(threadId), provider: lend.providerId, model: lend.model });
  }

  lendOf(threadId: string | undefined): ModelLend | undefined {
    // Work nobody is acting for is the local user's, never that of someone who signed in.
    return threadId ? this.lends.get(threadId)?.get(currentAudience()?.ownerId ?? LOCAL_OWNER_ID) : undefined;
  }

  /** The model the chat runs on while it holds a key. */
  modelOf(threadId: string | undefined): string | undefined {
    return this.lendOf(threadId)?.model;
  }

  /** The variant chosen for a model of the chat's lent provider. */
  variantOf(threadId: string | undefined, model: string): string | undefined {
    const lend = this.lendOf(threadId);

    return lend?.model === model ? lend.variant : undefined;
  }

  /** The key the chat holds for a provider, to put on a request of its turn. */
  keyOf(threadId: string | undefined, providerId: string): { key: string; kind: 'apiKey' | 'oauth' } | undefined {
    const lend = this.lendOf(threadId);

    return lend?.providerId === providerId ? { key: lend.key, kind: lend.kind } : undefined;
  }

  release(threadId: string): void {
    if (this.lends.delete(threadId)) {
      debugKeySharing('key let go: the chat has nothing running or about to start', { chat: shortId(threadId) });
    }
  }

  clear(): void {
    this.lends.clear();
  }
}

/**
 * Hands the chats of this server what the people who own them lend, through the core's seam. `isLentModel` says whether a model runs on
 * a lent key, and `lastModelOf` which model a chat last ran on.
 */
export function chatAccessFor(
  keys: TurnKeys,
  chats: { lastModelOf: (threadId: string) => string | undefined; isLentModel: (model: string) => boolean }
): ChatAccess {
  return {
    adopt(threadId) {
      const request = currentRequest();
      if (request?.lend) {
        keys.grant(threadId, request.lend);

        return;
      }

      // A chat started from inside another chat's turn (a worker, say) uses what that turn was lent, for as long as its own turn lasts.
      const starter = getCurrentThreadId();
      const inherited = starter && starter !== threadId ? keys.lendOf(starter) : undefined;
      if (inherited) {
        keys.grant(threadId, inherited);
      }
    },
    release: (threadId) => keys.release(threadId),
    refusal(threadId) {
      // A message that carries no key says the person is not lending one now; only work nobody sent is held to what the chat last used.
      if (currentRequest() || keys.lendOf(threadId)) {
        return undefined;
      }

      const last = chats.lastModelOf(threadId);

      return last && chats.isLentModel(last) ? NO_LENT_KEY : undefined;
    }
  };
}
