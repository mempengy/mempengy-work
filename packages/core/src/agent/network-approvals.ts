import type { Decision } from '@mempengy/shared/events';

/** Which chats' shell commands may use the network or accept connections, as the user decided while the app is running. Nothing here is saved. */
export class NetworkApprovals {
  /** Chats where the user chose to keep network access on. */
  private allowed = new Set<string>();

  /** Chats where the user chose to let servers accept connections, without giving network access. */
  private listening = new Set<string>();

  /** The calls of each chat that were found to need the user's OK, by call id. */
  private held = new Map<string, Set<string>>();

  /** Asked whether `credential_access` still needs the user's yes, and told when a chat is gone. Set once the git services exist. */
  private git?: { needsApproval(threadId: string, args: { host?: string; path?: string }): boolean; forget(threadId: string): void };

  /** Whether `provision_compute` asks: the administrator's policy. Set once provisioning exists. */
  private provisionAsks: () => boolean = () => false;

  bindProvision(asks: () => boolean) {
    this.provisionAsks = asks;
  }

  needsProvisionApproval(): boolean {
    return this.provisionAsks();
  }

  bindGit(git: NonNullable<NetworkApprovals['git']>) {
    this.git = git;
  }

  /** Whether a `credential_access` call needs the user's yes: it does until the chat was allowed to use that credential, or the credential is set to not ask. */
  needsGitApproval(threadId: string | undefined, args: { host?: string; path?: string }): boolean {
    return !!threadId && !!this.git && this.git.needsApproval(threadId, args);
  }

  allow(threadId: string) {
    this.allowed.add(threadId);
  }

  isAllowed(threadId: string | undefined): boolean {
    return !!threadId && this.allowed.has(threadId);
  }

  allowListening(threadId: string) {
    this.listening.add(threadId);
  }

  /** Network access includes accepting connections. */
  canListen(threadId: string | undefined): boolean {
    return this.isAllowed(threadId) || (!!threadId && this.listening.has(threadId));
  }

  /** As `needsApproval`, for a call that only asks to accept connections. */
  needsListenApproval(threadId: string | undefined, callId: string | undefined): boolean {
    return !this.canListen(threadId) || (!!callId && !!this.held.get(threadId!)?.has(callId));
  }

  /**
   * Whether this call still needs the user's OK. A held call does even once its chat is allowed: the approval check runs again when
   * the run resumes, and must pick the same calls as before, or the user's decisions no longer line up with them.
   */
  needsApproval(threadId: string | undefined, callId: string | undefined): boolean {
    return !this.isAllowed(threadId) || (!!callId && !!this.held.get(threadId!)?.has(callId));
  }

  /** Remembers that the approval check found this call to need the user's OK. */
  hold(threadId: string | undefined, callId: string | undefined) {
    if (!threadId || !callId) {
      return;
    }

    const calls = this.held.get(threadId) ?? new Set<string>();
    calls.add(callId);
    this.held.set(threadId, calls);
  }

  /** The chat was deleted. */
  forget(threadId: string) {
    this.allowed.delete(threadId);
    this.listening.delete(threadId);
    this.held.delete(threadId);
    this.git?.forget(threadId);
  }
}

interface ChatAnswers {
  threadId: string;
  /** The calls that waited, in the order of the decisions on them. */
  requests: { call: { args: Record<string, unknown> } }[];
  decisions: Decision[];
}

/** Keeps what the user allowed for the rest of the chat: only what that call asked for, so a yes to a server does not give the network. */
export function rememberForChat(approvals: Pick<NetworkApprovals, 'allow' | 'allowListening'>, { threadId, requests, decisions }: ChatAnswers) {
  decisions.forEach((decision, i) => {
    if (decision.type === 'reject' || decision.scope !== 'chat') {
      return;
    }

    const args = decision.type === 'edit' ? decision.args : requests[i]?.call.args;
    if (args?.listen && !args.network && !args.unsandboxed) {
      approvals.allowListening(threadId);
    } else {
      approvals.allow(threadId);
    }
  });
}
