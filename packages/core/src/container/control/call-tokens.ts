// What goes with a window's call to a container: the key a Desktop lent, as an encrypted token for that container alone. On its way to
// the server that holds the container, a lent key is encrypted as well.
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { AccessTokens } from './access-tokens';
import type { WindowCall } from './hub-parts';
import type { ContainerIdentity } from './leases';

export interface CarriedWithCall {
  lentKey?: string;
}

export class CallTokens {
  constructor(private readonly tokens: AccessTokens) {}

  async forContainer(identity: ContainerIdentity, { lend, lentChatId }: WindowCall): Promise<CarriedWithCall> {
    const { ownerId, containerId, epoch } = identity;
    const lentKey = lend && lentChatId ? await this.tokens.sealLentKey({ ownerId, containerId, epoch, chatId: lentChatId }, lend) : undefined;

    return lentKey ? { lentKey } : {};
  }

  /** The call's lend, for another server to open. */
  async passLend({ ownerId, lend, lentChatId }: WindowCall): Promise<string | null> {
    return lend && lentChatId ? this.tokens.sealLend({ ownerId, chatId: lentChatId, lend }) : null;
  }

  async takeLend(ownerId: string, passed: string): Promise<{ lend: ModelLend; lentChatId: string } | undefined> {
    const opened = await this.tokens.openLend(passed);

    return opened?.ownerId === ownerId ? { lend: opened.lend, lentChatId: opened.chatId } : undefined;
  }
}
