import { ChatLends, currentLend } from '@mempengy/core/chat-lends';
import type { ModelLend } from '@mempengy/shared/model-lend';

export { carryingLend, chatAccessFor, NO_LENT_KEY } from '@mempengy/core/chat-lends';

/** The whole lend the request being handled brought, with its key. */
export function currentKeyLend(): ModelLend | undefined {
  const lend = currentLend();

  return lend && 'key' in lend && 'kind' in lend ? (lend as ModelLend) : undefined;
}

/** The keys people lent for the turns under way. */
export class TurnKeys extends ChatLends<ModelLend> {
  /** The key the chat holds for a provider, to put on a request of its turn. */
  keyOf(threadId: string | undefined, providerId: string): { key: string; kind: 'apiKey' | 'oauth' } | undefined {
    const lend = this.lendOf(threadId);

    return lend?.providerId === providerId ? { key: lend.key, kind: lend.kind } : undefined;
  }
}
