import type { HuddleStatus, MemberStatus } from './store';

/** What a huddle's state holds beyond what is stored: gone when the app quits, and dropped when the huddle ends. */
export interface HuddleRuntime {
  /** It used up its budget, until the user keeps going. */
  isBudgetReached: boolean;
  /** Members whose runs a pause stopped: a resume tells them to go on. */
  stopped: readonly string[];
  /** Members sent something during a pause: a resume wakes them. */
  waiting: readonly string[];
}

export const newRuntime = (): HuddleRuntime => ({ isBudgetReached: false, stopped: [], waiting: [] });

export interface MemberState {
  threadId: string;
  status: MemberStatus;
  /** Not asked for a first take, and not called yet. */
  isOnCall: boolean;
}

export interface HuddleState extends HuddleRuntime {
  status: HuddleStatus;
  /** The members still in the huddle. */
  members: readonly MemberState[];
}

export type HuddleEvent =
  /** The user stopped it, or it used up its budget. */
  | { type: 'pause'; isOverBudget?: boolean }
  | { type: 'resume' }
  /** It is over: the members wrap up. */
  | { type: 'end' }
  /** A member reported, or its run is over. */
  | { type: 'settled' }
  /** The members had long enough to wrap up. */
  | { type: 'timeUp' }
  /** Everything stops now, with no summary. */
  | { type: 'forceStop' }
  /** The app started again: no run from before is alive. */
  | { type: 'restarted' }
  | { type: 'removed'; threadId: string }
  /** Something was queued for a member. */
  | { type: 'messaged'; threadId: string };

/** Why a member is given a status it did not report itself. */
export type StatusReason = 'notNeeded' | 'unfinished' | 'stoppedByUser';

export type HuddleEffect =
  | { type: 'setMember'; threadId: string; status: MemberStatus; reason?: StatusReason }
  | { type: 'stopRun'; threadId: string }
  | { type: 'stopFacilitator' }
  | { type: 'dropInbox'; threadId: string }
  | { type: 'askToWrapUp'; threadId: string }
  | { type: 'askToContinue'; threadId: string }
  | { type: 'wake'; threadId: string }
  | { type: 'wakeFacilitator' }
  /** `members` wrap up a few at a time, so how long they get grows with how many there are. */
  | { type: 'startTimer'; members: number }
  | { type: 'clearTimer' }
  /** Nobody is waited for any more: claims are dropped and the chat shows the end of the huddle. */
  | { type: 'close' }
  | { type: 'askSummary' };

export interface Transition {
  state: HuddleState;
  /** What to do about it, in order, once the new status is stored. */
  effects: HuddleEffect[];
}

const isFinished = (member: MemberState) => member.status === 'done' || member.status === 'blocked';
const isRunning = (member: MemberState) => member.status === 'running';

const stay = (state: HuddleState): Transition => ({ state, effects: [] });

function pause(state: HuddleState, { isOverBudget = false }: { isOverBudget?: boolean }): Transition {
  const running = state.members.filter(isRunning);

  return {
    state: {
      ...state,
      status: 'paused',
      isBudgetReached: state.isBudgetReached || isOverBudget,
      stopped: [...new Set([...state.stopped, ...running.map((member) => member.threadId)])]
    },
    effects: [
      { type: 'clearTimer' },
      ...running.flatMap(({ threadId }): HuddleEffect[] => [
        { type: 'stopRun', threadId },
        { type: 'setMember', threadId, status: 'idle' }
      ]),
      // The facilitator is part of the pause: it wakes again when the huddle resumes.
      { type: 'stopFacilitator' }
    ]
  };
}

function resume(state: HuddleState): Transition {
  const isHere = (threadId: string) => state.members.some((member) => member.threadId === threadId);
  // A member that was stopped gets its waiting messages with the request to go on.
  const waiting = state.members.filter(
    ({ threadId, status }) => (status === 'queued' || state.waiting.includes(threadId)) && !state.stopped.includes(threadId)
  );

  return {
    state: { ...state, ...newRuntime(), status: 'running' },
    effects: [
      ...state.stopped.filter(isHere).map((threadId): HuddleEffect => ({ type: 'askToContinue', threadId })),
      ...waiting.map(({ threadId }): HuddleEffect => ({ type: 'wake', threadId })),
      { type: 'wakeFacilitator' }
    ]
  };
}

/** Every member has reported: the huddle closes, and only then is the chat's own agent asked for the summary. */
const closeWithSummary = (state: HuddleState): Transition => ({
  state: { ...state, ...newRuntime(), status: 'ended' },
  effects: [{ type: 'clearTimer' }, { type: 'close' }, { type: 'askSummary' }]
});

function end(state: HuddleState): Transition {
  // An expert nobody called has nothing to wrap up, and is not woken just for that.
  const uncalled = state.members.filter((member) => member.isOnCall && member.status === 'idle');
  const live = state.members.filter((member) => !isFinished(member) && !uncalled.includes(member));
  const dismissed = uncalled.flatMap(({ threadId }): HuddleEffect[] => [
    { type: 'dropInbox', threadId },
    { type: 'setMember', threadId, status: 'done', reason: 'notNeeded' }
  ]);
  if (!live.length) {
    const closed = closeWithSummary(state);

    return { ...closed, effects: [...dismissed, ...closed.effects] };
  }

  return {
    state: { ...state, status: 'ending', stopped: [], waiting: [] },
    effects: [
      ...dismissed,
      { type: 'clearTimer' },
      { type: 'startTimer', members: live.length },
      ...live.map(({ threadId }): HuddleEffect => ({ type: 'askToWrapUp', threadId }))
    ]
  };
}

function timeUp(state: HuddleState): Transition {
  const closed = closeWithSummary(state);
  const late = state.members.filter((member) => !isFinished(member));

  return {
    ...closed,
    effects: [
      // Marked first, so that a run that ends because of the stop finds nothing left to do.
      ...late.map(({ threadId }): HuddleEffect => ({ type: 'setMember', threadId, status: 'blocked', reason: 'unfinished' })),
      ...late.filter(isRunning).map(({ threadId }): HuddleEffect => ({ type: 'stopRun', threadId })),
      ...closed.effects
    ]
  };
}

function forceStop(state: HuddleState): Transition {
  return {
    state: { ...state, ...newRuntime(), status: 'ended' },
    effects: [
      { type: 'clearTimer' },
      ...state.members.flatMap((member): HuddleEffect[] => [
        { type: 'dropInbox', threadId: member.threadId },
        ...(isFinished(member) ? [] : [{ type: 'setMember', threadId: member.threadId, status: 'blocked', reason: 'stoppedByUser' } as const]),
        // Also one that reported: its run may still be writing.
        { type: 'stopRun', threadId: member.threadId }
      ]),
      { type: 'stopFacilitator' },
      { type: 'close' }
    ]
  };
}

function restarted(state: HuddleState): Transition {
  // Which members a pause had stopped is not stored. For one that was already paused, everyone who had started and not finished goes on.
  const wasPaused = state.status === 'paused';
  const cutShort = state.members.filter(
    (member) => member.status === 'running' || member.status === 'queued' || (wasPaused && member.status === 'idle' && !member.isOnCall)
  );

  return {
    state: { ...state, ...newRuntime(), status: 'paused', stopped: cutShort.map((member) => member.threadId) },
    effects: cutShort.filter((member) => member.status !== 'idle').map(({ threadId }): HuddleEffect => ({ type: 'setMember', threadId, status: 'idle' }))
  };
}

function removed(state: HuddleState, threadId: string): Transition {
  const without = {
    ...state,
    members: state.members.filter((member) => member.threadId !== threadId),
    stopped: state.stopped.filter((stopped) => stopped !== threadId),
    waiting: state.waiting.filter((waiting) => waiting !== threadId)
  };
  const isLastToReport = state.status === 'ending' && without.members.every(isFinished);
  const next = !without.members.length || isLastToReport ? closeWithSummary(without) : stay(without);

  return {
    ...next,
    effects: [{ type: 'setMember', threadId, status: 'removed' }, { type: 'dropInbox', threadId }, { type: 'stopRun', threadId }, ...next.effects]
  };
}

function messaged(state: HuddleState, threadId: string): Transition {
  const isNew = state.status === 'paused' && !state.waiting.includes(threadId);

  return stay(isNew ? { ...state, waiting: [...state.waiting, threadId] } : state);
}

type EventOf<Type extends HuddleEvent['type']> = Extract<HuddleEvent, { type: Type }>;

/** What each event does to a huddle that has not ended. */
const HANDLERS: { [Type in HuddleEvent['type']]: (state: HuddleState, event: EventOf<Type>) => Transition } = {
  pause,
  resume: (state) => (state.status === 'paused' ? resume(state) : stay(state)),
  end: (state) => (state.status === 'ending' ? stay(state) : end(state)),
  settled: (state) => (state.status === 'ending' && state.members.every(isFinished) ? closeWithSummary(state) : stay(state)),
  timeUp: (state) => (state.status === 'ending' ? timeUp(state) : stay(state)),
  forceStop,
  restarted,
  removed: (state, { threadId }) => (state.members.some((member) => member.threadId === threadId) ? removed(state, threadId) : stay(state)),
  messaged: (state, { threadId }) => messaged(state, threadId)
};

/** What a huddle becomes, and what has to be done, when something happens to it. An event that means nothing in a state changes nothing. */
export function transition(state: HuddleState, event: HuddleEvent): Transition {
  if (state.status === 'ended') {
    return stay(state);
  }

  return (HANDLERS[event.type] as (state: HuddleState, event: HuddleEvent) => Transition)(state, event);
}
