/**
 * Which chats may use the computer. The setting decides for all of them; with "ask", the user's answer to the access card does,
 * for one turn or for the chat. A high-risk app needs an Allow of its own on top, whatever the setting. No Electron here, so it can be tested.
 */
import { highRiskApps, isHighRiskApp, REQUEST_ACCESS, type AccessScope, type ComputerMode } from '@mempengy/shared/features/computer/common/rules';
import type { Decision } from '@mempengy/shared/feature-api/shared';

/** `ask`: a card may be shown. `denied`: the user said no in this turn. `off`: the setting is "never". */
export type AccessState = 'allowed' | 'ask' | 'denied' | 'off';

export interface AccessDeps {
  mode: () => ComputerMode;
  /** Switches the setting to "always". */
  allowAlways: () => void;
  isAllowedInChat: (threadId: string) => boolean;
  allowInChat: (threadId: string) => void;
  /** The high-risk apps the chat was allowed for good. */
  appsAllowedInChat: (threadId: string) => string[];
  allowAppsInChat: (threadId: string, apps: string[]) => void;
  /** Background workers run unattended, so they are never asked about. */
  worksAlone: (threadId: string) => boolean;
}

export class ComputerAccess {
  private allowedForTurn = new Set<string>();
  private denied = new Set<string>();
  /** The high-risk apps allowed, and denied, in each chat's turn. */
  private appsForTurn = new Map<string, Set<string>>();
  private deniedApps = new Map<string, Set<string>>();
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

  /** Whether the chat may use this app, given that it may use the computer at all. */
  allowsApp(threadId: string, app: string): boolean {
    return !isHighRiskApp(app) || !!this.appsForTurn.get(threadId)?.has(app) || this.deps.appsAllowedInChat(threadId).includes(app);
  }

  /**
   * Whether this request for access waits for the user. A held call does even once answered: the approval check runs again when
   * the run resumes, and must pick the same calls as before, or the user's decisions no longer line up with them.
   */
  needsCard(threadId: string | undefined, callId: string | undefined, apps: string[] = []): boolean {
    if (!threadId || this.deps.worksAlone(threadId)) {
      return false;
    }

    return (!!callId && !!this.held.get(threadId)?.has(callId)) || this.isUnanswered(threadId, apps);
  }

  /** Whether the user still has something to say about the computer, or about one of these apps. */
  private isUnanswered(threadId: string, apps: string[]): boolean {
    const state = this.state(threadId);
    if (state !== 'allowed') {
      return state === 'ask';
    }

    return apps.some((app) => !this.allowsApp(threadId, app) && !this.deniedApps.get(threadId)?.has(app));
  }

  hold(threadId: string | undefined, callId: string | undefined): void {
    if (!threadId || !callId) {
      return;
    }

    const calls = this.held.get(threadId) ?? new Set<string>();
    calls.add(callId);
    this.held.set(threadId, calls);
  }

  allow(threadId: string, scope: AccessScope, apps: string[] = []): void {
    const risky = apps.filter(isHighRiskApp);
    // A high-risk app is never allowed for every chat, whatever the answer says.
    const kept = scope === 'always' && risky.length ? 'turn' : scope;
    this.denied.delete(threadId);
    risky.forEach((app) => this.deniedApps.get(threadId)?.delete(app));
    if (kept === 'always') {
      this.deps.allowAlways();
    } else if (kept === 'chat') {
      this.allowForChat(threadId, risky);
    } else {
      this.allowForTurn(threadId, risky);
    }
  }

  private allowForChat(threadId: string, risky: string[]): void {
    // With the setting on "always", only the apps are news.
    if (this.deps.mode() !== 'always') {
      this.deps.allowInChat(threadId);
    }

    if (risky.length) {
      this.deps.allowAppsInChat(threadId, risky);
    }
  }

  private allowForTurn(threadId: string, risky: string[]): void {
    this.allowedForTurn.add(threadId);
    if (risky.length) {
      this.appsForTurn.set(threadId, new Set([...(this.appsForTurn.get(threadId) ?? []), ...risky]));
    }
  }

  deny(threadId: string, apps: string[] = []): void {
    this.denied.add(threadId);
    this.deniedApps.set(threadId, new Set([...(this.deniedApps.get(threadId) ?? []), ...apps.filter(isHighRiskApp)]));
  }

  /** A turn ended for good: what was allowed or denied for it no longer counts. */
  endTurn(threadId: string): void {
    this.allowedForTurn.delete(threadId);
    this.denied.delete(threadId);
    this.appsForTurn.delete(threadId);
    this.deniedApps.delete(threadId);
    this.held.delete(threadId);
  }
}

/** The user's answers to the requests a run was waiting on, recorded before it goes on. Answers are in the order of the requests. */
/** How long the user allowed access for: the access card's answer, checked here, and this turn when there is none. */
function answeredScope(decision: Decision): AccessScope {
  const value = decision.type === 'approve' && decision.answer?.feature === 'computer' ? decision.answer.value : undefined;

  return value === 'chat' || value === 'always' ? value : 'turn';
}

export function recordAccessAnswers(
  access: Pick<ComputerAccess, 'hold' | 'allow' | 'deny'> | undefined,
  {
    threadId,
    requests,
    decisions
  }: { threadId: string; requests: { call: { id: string; name: string; args?: Record<string, unknown> } }[]; decisions: Decision[] }
): void {
  requests.forEach(({ call }, i) => {
    const decision = decisions[i];
    if (!access || call.name !== REQUEST_ACCESS || !decision) {
      return;
    }

    // Held again here: after a restart the app no longer remembers showing the card.
    access.hold(threadId, call.id);
    const apps = highRiskApps(call.args?.high_risk_apps);
    if (decision.type === 'reject') {
      access.deny(threadId, apps);
    } else {
      access.allow(threadId, answeredScope(decision), apps);
    }
  });
}
