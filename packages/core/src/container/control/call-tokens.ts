// What goes with a window's call to a container: the key a Desktop lent and the git credentials the person just approved, each as a
// token for that container alone. On its way to the server that holds the container, a lent key is encrypted as well.
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { GitApproval } from '../protocol';
import type { AccessTokens } from './access-tokens';
import type { GitApprovalRequests } from './git-approvals';
import type { WindowCall } from './hub-parts';
import type { ContainerIdentity } from './leases';

export interface CarriedWithCall {
  lentKey?: string;
  gitApprovals?: GitApproval[];
}

export class CallTokens {
  constructor(
    private readonly tokens: AccessTokens,
    private readonly gitRequests: Pick<GitApprovalRequests, 'takeCall'>
  ) {}

  async forContainer(identity: ContainerIdentity, { lend, lentChatId, channel, args }: WindowCall): Promise<CarriedWithCall> {
    const { ownerId, containerId, epoch } = identity;
    const lentKey = lend && lentChatId ? await this.tokens.sealLentKey({ ownerId, containerId, epoch, chatId: lentChatId }, lend) : undefined;
    const gitApprovals = await this.gitRequests.takeCall(identity, channel, args);

    return { ...(lentKey ? { lentKey } : {}), ...(gitApprovals.length ? { gitApprovals } : {}) };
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
