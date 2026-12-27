import type { HostDiscovery } from '@mempengy/shared/transport';
import type { ServerAuth } from '../auth';
import { serverUser } from '../identity';
import type { ModelAuthorizerUser } from '../model-authorizer';
import type { PairingEntry } from '../state/pairing-store';
import type { SessionRecord } from '../state/session-store';
import type { HubAuth } from './hub-auth';

/** What the HTTP server needs from sessions, whether or not a Hub is in front of it. In single-user mode every method is the old behaviour. */
export class SessionGate {
  constructor(
    private readonly auth: ServerAuth,
    readonly hub?: HubAuth
  ) {}

  /** Discovery fields that change in Hub mode. */
  describe(base: Pick<HostDiscovery, 'mode' | 'auth'>): Pick<HostDiscovery, 'mode' | 'auth'> & Pick<HostDiscovery, 'authenticators'> {
    return this.hub ? { mode: 'hub', auth: 'hub', authenticators: this.hub.providers() } : base;
  }

  /** The live session, refreshed with its module first in Hub mode. Undefined when there is none or the Hub ended it. */
  current(sessionId: string | undefined): Promise<SessionRecord | undefined> {
    return this.hub ? this.hub.fresh(sessionId) : this.auth.getSession(sessionId);
  }

  /** Whether a request without a live session must be refused. In single-user mode the access token path decides that, not this. */
  refuses(session: SessionRecord | undefined): boolean {
    return Boolean(this.hub) && !session;
  }

  userOf(session: SessionRecord | undefined): ModelAuthorizerUser {
    return (session && this.hub?.userOf(session)) || serverUser(session?.generation);
  }

  /** Ends a session. In Hub mode the module may name a single-logout address. */
  async end(sessionId: string | undefined): Promise<string | undefined> {
    if (this.hub && sessionId) {
      const outcome = await this.hub.logout(sessionId);

      return outcome.redirectUrl;
    }

    await this.auth.deleteSession(sessionId);

    return undefined;
  }

  /**
   * A new session for a paired device. In Hub mode it is the user of the session that made the code; a code whose session has since
   * ended pairs nothing. Returns undefined when the pairing must be refused.
   */
  async pairedSession(redeemed: PairingEntry | undefined): Promise<string | undefined> {
    if (!redeemed) {
      return undefined;
    }

    if (!this.hub) {
      return this.auth.createSession();
    }

    const owner = await this.auth.getSession(redeemed.sessionId);

    return owner ? this.auth.createSession({ user: owner.user, sealed: owner.sealed, refreshedAt: owner.refreshedAt, expiresAt: owner.expiresAt }) : undefined;
  }
}
