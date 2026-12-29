// A person's yes to `credential_access`, taken here from what passes through: the card the container showed and the window's answer to
// it. The container has no call that grants anything (docs/container-contract.md, "Git").
import type { AgentEvent, Decision } from '@mempengy/shared/events';
import type { ChatDelta } from '@mempengy/shared/session';
import { normalizeGitHost, type GitCredentials } from '../../git-credentials';
import type { GitApprovals } from '../../git-egress/approvals';
import type { WindowCall } from './hub';

type Requests = Extract<AgentEvent, { type: 'interrupt' }>['requests'];

export class WindowApprovals {
  /** The calls each chat's card asks about, by user and chat, as the windows were shown them. */
  private readonly asked = new Map<string, Requests>();

  constructor(
    private readonly credentials: Pick<GitCredentials, 'find'>,
    private readonly approvals: GitApprovals
  ) {}

  /** Told what was passed on to the user's windows. */
  takeEvent(ownerId: string, channel: string, payload: unknown): void {
    if (channel !== 'chat:delta') {
      return;
    }

    const { threadId, item } = payload as ChatDelta;
    if (item?.kind !== 'event') {
      return;
    }

    if (item.event.type === 'interrupt') {
      this.asked.set(`${ownerId} ${threadId}`, item.event.requests);
    } else if (item.event.type === 'decision') {
      this.asked.delete(`${ownerId} ${threadId}`);
    }
  }

  /** Told of a window's call before the container gets it. */
  async takeCall({ ownerId, channel, args }: WindowCall): Promise<void> {
    if (channel !== 'agent:resume') {
      return;
    }

    const [threadId, decisions] = args as [string, Decision[]];
    const requests = this.asked.get(`${ownerId} ${threadId}`) ?? [];
    for (const [i, request] of requests.entries()) {
      const decision = decisions[i];
      if (request.call.name !== 'credential_access' || (decision?.type !== 'approve' && decision?.type !== 'edit')) {
        continue;
      }

      const { host, path } = (decision.type === 'edit' ? decision.args : request.call.args) as { host?: string; path?: string };
      const credential = host ? await this.credentials.find(ownerId, normalizeGitHost(host), `/${path ?? ''}`) : null;
      if (credential) {
        this.approvals.allow(threadId, credential.id);
      }
    }
  }
}
