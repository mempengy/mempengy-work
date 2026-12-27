import type { AgentEvent, Decision, FinishedWork, PermissionMode, RunOptions } from '@mempengy/shared/events';
import type { Block } from '@mempengy/shared/transcript';

export type TurnOutcome = 'done' | 'failed' | 'stopped';

/** What a hook changes about a chat's run. Every field is optional: a hook sets only what it cares about. */
export interface RunOverrides {
  /** The part the chat's agent plays in the feature. */
  role?: RunOptions['role'];
  model?: string;
  permission?: PermissionMode;
  /** The chat runs under no looser a mode than this, whatever else sets its permission. */
  permissionCap?: PermissionMode;
  /** Added to the system prompt. Keep it the same from turn to turn, or the prompt cache is lost. */
  promptExtra?: string;
  /** The chat works in another chat's folder, so it takes no snapshots and shows no changes of its own. */
  sharesFolder?: boolean;
}

/** What the user wrote to a chat. */
export interface UserMessage {
  text: string;
  hasAttachments: boolean;
}

/**
 * How a feature takes part in runs without the coordinator knowing the feature (the huddle, and `contrib/` features).
 * Every part is optional, so a test can run without any.
 */
export interface RunHooks {
  /** What this chat's run changes. Undefined for an ordinary chat. */
  options?: (threadId: string) => RunOverrides | undefined;
  /** Notes for the model, added to the user message that starts a turn. Not shown in the transcript. */
  notes?: (threadId: string) => string[];
  /** Messages waiting for this chat; they are taken when its run next looks at its queue, and join the run as the user's queued messages do. */
  inbox?: (threadId: string) => string[];
  /** Every event of a chat's run, as it happens. */
  onEvent?: (threadId: string, ev: AgentEvent) => void;
  /** A turn ended for good. */
  onTurnEnd?: (threadId: string, outcome: TurnOutcome) => void;
  /** Takes a message the feature's own agents answer. True when it did: the chat's agent then does not get it. */
  takeMessage?: (threadId: string, message: UserMessage) => boolean;
  /** A message is about to go to the chat's agent. Throwing refuses it. */
  beforeMessage?: (threadId: string, message: UserMessage) => void;
  /** The user wrote in the thread of a comment on one of the chat's documents. */
  onComment?: (threadId: string, commentId: number, text: string, pinned: string) => string[] | void;
  /** True for a line the feature put into the chat as a user message. It is not the user's words, so it is not the request a turn answers. */
  isInternalLine?: (text: string) => boolean;
  /** The user answered the requests a run was waiting on, before it goes on. `requests` and `decisions` are in the same order. */
  onAnswers?: (threadId: string, requests: { call: { id: string; name: string; args?: Record<string, unknown> } }[], decisions: Decision[]) => void;
  /** Work the feature ran in the background for this chat that has ended and the agent has not been told of. `told` marks it as told. */
  finishedWork?: (threadId: string) => { notes: string[]; news: FinishedWork[]; told: () => void };
  /** True for a chat the feature runs on its own: its end is the feature's business, and nobody is woken for it. */
  isBackground?: (threadId: string) => boolean;
  /** What the feature did in these blocks, as sentences for the user. Used when the agent did it and said nothing. */
  describeWork?: (blocks: Block[]) => string[];
}

const STRICTEST_FIRST: readonly PermissionMode[] = ['ask', 'edits', 'auto'];

/** The stricter of the two modes; `cap` may be left out. */
export const capped = (mode: PermissionMode, cap: PermissionMode | undefined): PermissionMode =>
  cap && STRICTEST_FIRST.indexOf(cap) < STRICTEST_FIRST.indexOf(mode) ? cap : mode;

/** Where two hooks set the same field, the earlier one wins; prompt text is joined, the strictest cap holds, and so does `sharesFolder`. */
function mergeOverrides(list: RunOverrides[]): RunOverrides | undefined {
  if (!list.length) {
    return undefined;
  }

  const promptExtra = list
    .map((overrides) => overrides.promptExtra)
    .filter(Boolean)
    .join('\n\n');
  const merged: RunOverrides = Object.assign(
    {},
    ...[...list].reverse().map((overrides) => Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)))
  );
  const permissionCap = list.reduce<PermissionMode | undefined>(
    (cap, overrides) => (overrides.permissionCap ? capped(overrides.permissionCap, cap) : cap),
    undefined
  );

  return {
    ...merged,
    ...(permissionCap ? { permissionCap } : {}),
    ...(promptExtra ? { promptExtra } : {}),
    ...(list.some((overrides) => overrides.sharesFolder) ? { sharesFolder: true } : {})
  };
}

/** Several features' hooks as one, asked in order. */
export function composeHooks(hooks: readonly RunHooks[]): RunHooks {
  return {
    options: (id) => mergeOverrides(hooks.flatMap((hooks) => hooks.options?.(id) ?? [])),
    notes: (id) => hooks.flatMap((hooks) => hooks.notes?.(id) ?? []),
    inbox: (id) => hooks.flatMap((hooks) => hooks.inbox?.(id) ?? []),
    onEvent: (id, ev) => hooks.forEach((hooks) => hooks.onEvent?.(id, ev)),
    onTurnEnd: (id, outcome) => hooks.forEach((hooks) => hooks.onTurnEnd?.(id, outcome)),
    takeMessage: (id, message) => hooks.some((hooks) => hooks.takeMessage?.(id, message)),
    beforeMessage: (id, message) => hooks.forEach((hooks) => hooks.beforeMessage?.(id, message)),
    onComment: (id, commentId, text, pinned) => hooks.flatMap((hooks) => hooks.onComment?.(id, commentId, text, pinned) ?? []),
    finishedWork: (id) => {
      const done = hooks.map((hooks) => hooks.finishedWork?.(id)).filter((work) => work !== undefined);

      return { notes: done.flatMap((work) => work.notes), news: done.flatMap((work) => work.news), told: () => done.forEach((work) => work.told()) };
    },
    onAnswers: (id, requests, decisions) => hooks.forEach((hooks) => hooks.onAnswers?.(id, requests, decisions)),
    isBackground: (id) => hooks.some((hooks) => hooks.isBackground?.(id)),
    isInternalLine: (text) => hooks.some((hooks) => hooks.isInternalLine?.(text)),
    describeWork: (blocks) => hooks.flatMap((hooks) => hooks.describeWork?.(blocks) ?? [])
  };
}
