// The keys Desktops lent for the turns under way, by user and chat, in this server's memory only. A key comes with a window's call that
// can use a model, and is let go when its chat stops running, or does not start. It is never stored and never sent to another server.
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { ProviderKey } from './provider-secrets';

/** How long a key waits for its chat to start, which takes a new container a while. */
const UNSTARTED_MS = 10 * 60_000;
/** How far up the chats that started a chat are asked. */
const MAX_STARTERS = 5;

interface Lent {
  lend: ModelLend;
  chatId: string;
  isStarted: boolean;
  expiry: NodeJS.Timeout;
}

export class LentKeys {
  private readonly users = new Map<string, Map<string, Lent>>();

  constructor(
    /** The chat that started a chat, if one did. */
    private readonly starterOf: (ownerId: string, chatId: string) => Promise<string | undefined> = async () => undefined,
    private readonly unstartedMs = UNSTARTED_MS
  ) {}

  grant(ownerId: string, chatId: string, lend: ModelLend): void {
    const chats = this.users.get(ownerId) ?? new Map<string, Lent>();
    this.users.set(ownerId, chats);
    clearTimeout(chats.get(chatId)?.expiry);
    const expiry = setTimeout(() => this.release(ownerId, chatId), this.unstartedMs);
    expiry.unref();
    chats.set(chatId, { lend, chatId, isStarted: false, expiry });
  }

  /** The key for a provider on a request of a chat: its own, or that of the chat that started it, for as long as its own runs. */
  async keyOf(ownerId: string, chatId: string, providerId: string): Promise<ProviderKey | undefined> {
    let lent = this.users.get(ownerId)?.get(chatId);
    let starter: string | undefined = chatId;
    for (let steps = 0; !lent && steps < MAX_STARTERS; steps++) {
      starter = await this.starterOf(ownerId, starter);
      if (!starter) {
        break;
      }

      const theirs = this.users.get(ownerId)?.get(starter);
      if (theirs) {
        this.grant(ownerId, chatId, theirs.lend);
        lent = this.users.get(ownerId)!.get(chatId);
      }
    }

    return lent?.lend.providerId === providerId ? { key: lent.lend.key, kind: lent.lend.kind } : undefined;
  }

  /** Told which of the user's chats are running: a key whose chat ran and no longer does is let go. */
  takeRunning(ownerId: string, runningChats: readonly string[]): void {
    for (const lent of this.users.get(ownerId)?.values() ?? []) {
      if (runningChats.includes(lent.chatId)) {
        lent.isStarted = true;
        clearTimeout(lent.expiry);
      } else if (lent.isStarted) {
        this.release(ownerId, lent.chatId);
      }
    }
  }

  release(ownerId: string, chatId: string): void {
    const chats = this.users.get(ownerId);
    clearTimeout(chats?.get(chatId)?.expiry);
    chats?.delete(chatId);
    if (!chats?.size) {
      this.users.delete(ownerId);
    }
  }

  clear(): void {
    for (const [ownerId, chats] of this.users) {
      for (const chatId of chats.keys()) {
        this.release(ownerId, chatId);
      }
    }
  }
}
