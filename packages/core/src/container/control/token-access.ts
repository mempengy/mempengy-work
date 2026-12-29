// Whether a token may be used for a request: it was given to the container that asks, and its chat, or one that chat started, is running.
// What runs is read from the lease, so that a server that has just started knows it too.
import type { TokenBinding } from './access-tokens';
import type { ContainerIdentity, ContainerLeases } from './leases';

/** How far up the chats that started a chat are asked. */
const MAX_STARTERS = 5;
/** A turn's first request can overtake the word that its chat runs, which comes on another connection. */
const RUNNING_WAIT_MS = 2000;
const RUNNING_PAUSE_MS = 50;

export interface TokenAccessParts {
  leases: Pick<ContainerLeases, 'runningChats'>;
  /** The owner's chat of that ID and which chat started it, or nothing where the owner has no such chat. */
  chatOf: (ownerId: string, chatId: string) => Promise<{ parentId?: string | null } | undefined>;
  waitMs?: number;
}

export class TokenAccess {
  constructor(private readonly parts: TokenAccessParts) {}

  /**
   * The chat the token serves, or nothing: the one the request names, or a running one where it names none. The name is only a guide,
   * as the agent can leave it out. What limits a token is the container it was given to, and that its chat, or one it started, runs.
   */
  async chatServed(identity: ContainerIdentity, token: TokenBinding, named: string | null): Promise<string | undefined> {
    const { ownerId, containerId, epoch } = identity;
    if (token.ownerId !== ownerId || token.containerId !== containerId || token.epoch !== epoch) {
      return undefined;
    }

    if (!(await this.isStartedBy(ownerId, named ?? token.chatId, token.chatId))) {
      return undefined;
    }

    const givenUpAt = Date.now() + (this.parts.waitMs ?? RUNNING_WAIT_MS);
    for (;;) {
      const running = await this.runningChat(identity, token.chatId);
      if (running || Date.now() >= givenUpAt) {
        return running && (named ?? running);
      }

      await new Promise((resolve) => setTimeout(resolve, RUNNING_PAUSE_MS));
    }
  }

  private async runningChat(identity: ContainerIdentity, starterId: string): Promise<string | undefined> {
    const running = await this.parts.leases.runningChats(identity);
    if (running.includes(starterId)) {
      return starterId;
    }

    for (const chatId of running) {
      if (await this.isStartedBy(identity.ownerId, chatId, starterId)) {
        return chatId;
      }
    }

    return undefined;
  }

  /** Whether a chat is `starterId`, or was started by it, at some remove. */
  private async isStartedBy(ownerId: string, chatId: string, starterId: string): Promise<boolean> {
    let current: string | null | undefined = chatId;
    for (let steps = 0; current && steps <= MAX_STARTERS; steps++) {
      const chat = await this.parts.chatOf(ownerId, current);
      if (!chat) {
        return false;
      }

      if (current === starterId) {
        return true;
      }

      current = chat.parentId;
    }

    return false;
  }
}
