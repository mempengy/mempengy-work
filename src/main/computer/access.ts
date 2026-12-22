/**
 * Which chats may use the computer. The setting decides for all of them; with "ask", the user's answer to the access card does,
 * for one turn or for the chat. No Electron here, so it can be tested.
 */
import { REQUEST_ACCESS, type AccessScope, type ComputerMode } from '../../shared/computer';
import type { Decision } from '../../shared/events';

/** `ask`: a card may be shown. `denied`: the user said no in this turn. `off`: the setting is "never". */
export type AccessState = 'allowed' | 'ask' | 'denied' | 'off';

export interface AccessDeps {
  mode: () => ComputerMode;
  /** Switches the setting to "always". */
  allowAlways: () => void;
  isAllowedInChat: (threadId: string) => boolean;
  allowInChat: (threadId: string) => void;
  /** Background workers run unattended, so they are never asked about. */
  isWorker: (threadId: string) => boolean;
}

export class ComputerAccess {
  private allowedForTurn = new Set<string>();
  private denied = new Set<string>();
  /** The calls of each chat that were shown a card, by call id. */
  private held = new Map<string, Set<string>>();

  constructor(private deps: AccessDeps) {}

  state(threadId: string): AccessState {
    const mode = this.deps.mode();
    if (mode === 'never') {
      return 'off';
    }

    if (mode === 'always' || this.allowedForTurn.has(threadId) || this.deps.isAllowedInChat(threadId)) {
      return 'allowed';
    }

    return this.denied.has(threadId) ? 'denied' : 'ask';
  }

  /**
   * Whether this request for access waits for the user. A held call does even once answered: the approval check runs again when
   * the run resumes, and must pick the same calls as before, or the user's decisions no longer line up with them.
   */
  needsCard(threadId: string | undefined, callId: string | undefined): boolean {
    if (!threadId || this.deps.isWorker(threadId)) {
      return false;
    }

    return this.state(threadId) === 'ask' || (!!callId && !!this.held.get(threadId)?.has(callId));
  }

  hold(threadId: string | undefined, callId: string | undefined): void {
    if (!threadId || !callId) {
      return;
    }

    const calls = this.held.get(threadId) ?? new Set<string>();
    calls.add(callId);
    this.held.set(threadId, calls);
  }

  allow(threadId: string, scope: AccessScope): void {
    this.denied.delete(threadId);
    if (scope === 'always') {
      this.deps.allowAlways();
    } else if (scope === 'chat') {
      this.deps.allowInChat(threadId);
    } else {
      this.allowedForTurn.add(threadId);
    }
  }

  deny(threadId: string): void {
    this.denied.add(threadId);
  }

  /** A turn ended for good: what was allowed or denied for it no longer counts. */
  endTurn(threadId: string): void {
    this.allowedForTurn.delete(threadId);
    this.denied.delete(threadId);
    this.held.delete(threadId);
  }
}

/** The user's answers to the requests a run was waiting on, recorded before it goes on. Answers are in the order of the requests. */
export function recordAccessAnswers(
  access: Pick<ComputerAccess, 'hold' | 'allow' | 'deny'> | undefined,
  { threadId, requests, decisions }: { threadId: string; requests: { call: { id: string; name: string } }[]; decisions: Decision[] }
): void {
  requests.forEach(({ call }, i) => {
    const decision = decisions[i];
    if (!access || call.name !== REQUEST_ACCESS || !decision) {
      return;
    }

    // Held again here: after a restart the app no longer remembers showing the card.
    access.hold(threadId, call.id);
    if (decision.type === 'reject') {
      access.deny(threadId);
    } else {
      access.allow(threadId, (decision.type === 'approve' && decision.computer) || 'turn');
    }
  });
}
