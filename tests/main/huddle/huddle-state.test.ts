import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newRuntime, transition, type HuddleEffect, type HuddleEvent, type HuddleState, type MemberState } from '@mempengy/features/huddle/server/state';

/** Members written as `name:status`, or `name:call` for one that is on call. */
function huddle(status: HuddleState['status'], members: string, runtime: Partial<HuddleState> = {}): HuddleState {
  return {
    status,
    ...newRuntime(),
    members: members
      .split(' ')
      .filter(Boolean)
      .map((member) => {
        const [threadId, memberStatus] = member.split(':');

        return { threadId, status: (memberStatus === 'call' ? 'idle' : memberStatus) as MemberState['status'], isOnCall: memberStatus === 'call' };
      }),
    ...runtime
  };
}

/** An effect as a few words, such as `stopRun a` or `setMember a idle`. */
const describe = (effect: HuddleEffect) =>
  [effect.type, ...Object.entries(effect).flatMap(([key, value]) => (key === 'type' ? [] : [String(value)]))].join(' ');

const CLOSE = ['clearTimer', 'close', 'askSummary'];

const table: { name: string; from: HuddleState; event: HuddleEvent; status: HuddleState['status']; effects: string[]; runtime?: Partial<HuddleState> }[] = [
  {
    name: 'a pause stops who is running, remembers them, and stops the facilitator',
    from: huddle('running', 'a:running b:idle c:queued'),
    event: { type: 'pause' },
    status: 'paused',
    effects: ['clearTimer', 'stopRun a', 'setMember a idle', 'stopFacilitator'],
    runtime: { stopped: ['a'], isBudgetReached: false }
  },
  {
    name: 'a pause for the budget says so',
    from: huddle('running', 'a:idle'),
    event: { type: 'pause', isOverBudget: true },
    status: 'paused',
    effects: ['clearTimer', 'stopFacilitator'],
    runtime: { isBudgetReached: true }
  },
  {
    name: 'a second pause keeps who the first one stopped',
    from: huddle('paused', 'a:idle', { stopped: ['a'] }),
    event: { type: 'pause' },
    status: 'paused',
    effects: ['clearTimer', 'stopFacilitator'],
    runtime: { stopped: ['a'] }
  },
  {
    name: 'a message during a pause is remembered',
    from: huddle('paused', 'a:idle'),
    event: { type: 'messaged', threadId: 'a' },
    status: 'paused',
    effects: [],
    runtime: { waiting: ['a'] }
  },
  {
    name: 'a message in a running huddle is not: it wakes its reader itself',
    from: huddle('running', 'a:idle'),
    event: { type: 'messaged', threadId: 'a' },
    status: 'running',
    effects: [],
    runtime: { waiting: [] }
  },
  {
    name: 'a resume tells the stopped to go on, wakes those with messages, and forgets both',
    from: huddle('paused', 'a:idle b:idle c:call', { stopped: ['a', 'gone'], waiting: ['a', 'b'], isBudgetReached: true }),
    event: { type: 'resume' },
    status: 'running',
    effects: ['askToContinue a', 'wake b', 'wakeFacilitator'],
    runtime: { stopped: [], waiting: [], isBudgetReached: false }
  },
  {
    name: 'a resume gives a member that was waiting for a free place its turn, also when nobody was stopped',
    from: huddle('paused', 'a:queued b:idle'),
    event: { type: 'resume' },
    status: 'running',
    effects: ['wake a', 'wakeFacilitator']
  },
  { name: 'a resume of a running huddle does nothing', from: huddle('running', 'a:idle'), event: { type: 'resume' }, status: 'running', effects: [] },
  {
    name: 'ending asks the live members to wrap up, and dismisses one that was never called',
    from: huddle('running', 'a:running b:idle c:done d:call e:queued'),
    event: { type: 'end' },
    status: 'ending',
    effects: ['dropInbox d', 'setMember d done notNeeded', 'clearTimer', 'startTimer 3', 'askToWrapUp a', 'askToWrapUp b', 'askToWrapUp e']
  },
  {
    name: 'ending with nobody left to report closes at once',
    from: huddle('running', 'a:done b:blocked c:call'),
    event: { type: 'end' },
    status: 'ended',
    effects: ['dropInbox c', 'setMember c done notNeeded', ...CLOSE]
  },
  { name: 'ending a paused huddle works the same', from: huddle('paused', 'a:done'), event: { type: 'end' }, status: 'ended', effects: CLOSE },
  { name: 'ending twice does nothing', from: huddle('ending', 'a:running'), event: { type: 'end' }, status: 'ending', effects: [] },
  { name: 'one report is not enough', from: huddle('ending', 'a:done b:running'), event: { type: 'settled' }, status: 'ending', effects: [] },
  { name: 'the last report closes the huddle', from: huddle('ending', 'a:done b:blocked'), event: { type: 'settled' }, status: 'ended', effects: CLOSE },
  { name: 'reports in a running huddle do not close it', from: huddle('running', 'a:done'), event: { type: 'settled' }, status: 'running', effects: [] },
  {
    name: 'when the time is up, the late ones are marked, then stopped, and the huddle closes',
    from: huddle('ending', 'a:done b:running c:queued'),
    event: { type: 'timeUp' },
    status: 'ended',
    effects: ['setMember b blocked unfinished', 'setMember c blocked unfinished', 'stopRun b', ...CLOSE]
  },
  { name: 'a timer that fires late does nothing', from: huddle('paused', 'a:idle'), event: { type: 'timeUp' }, status: 'paused', effects: [] },
  {
    name: 'a forced stop ends everything with no summary',
    from: huddle('ending', 'a:done b:running'),
    event: { type: 'forceStop' },
    status: 'ended',
    effects: ['clearTimer', 'dropInbox a', 'stopRun a', 'dropInbox b', 'setMember b blocked stoppedByUser', 'stopRun b', 'stopFacilitator', 'close']
  },
  {
    name: 'after a restart a running huddle is paused, and its working members go on when it resumes',
    from: huddle('running', 'a:running b:queued c:idle d:done'),
    event: { type: 'restarted' },
    status: 'paused',
    effects: ['setMember a idle', 'setMember b idle'],
    runtime: { stopped: ['a', 'b'] }
  },
  {
    name: 'after a restart a paused huddle goes on with everyone who had started',
    from: huddle('paused', 'a:idle b:call c:done'),
    event: { type: 'restarted' },
    status: 'paused',
    effects: [],
    runtime: { stopped: ['a'] }
  },
  {
    name: 'a removed member is marked first, then stopped, and forgotten',
    from: huddle('paused', 'a:idle b:idle', { stopped: ['a', 'b'], waiting: ['a'] }),
    event: { type: 'removed', threadId: 'a' },
    status: 'paused',
    effects: ['setMember a removed', 'dropInbox a', 'stopRun a'],
    runtime: { stopped: ['b'], waiting: [] }
  },
  {
    name: 'removing the last member closes the huddle',
    from: huddle('running', 'a:running'),
    event: { type: 'removed', threadId: 'a' },
    status: 'ended',
    effects: ['setMember a removed', 'dropInbox a', 'stopRun a', ...CLOSE]
  },
  {
    name: 'removing the last one still wrapping up closes it too',
    from: huddle('ending', 'a:running b:done'),
    event: { type: 'removed', threadId: 'a' },
    status: 'ended',
    effects: ['setMember a removed', 'dropInbox a', 'stopRun a', ...CLOSE]
  }
];

for (const { name, from, event, status, effects, runtime } of table) {
  test(name, () => {
    const next = transition(from, event);
    assert.equal(next.state.status, status);
    assert.deepEqual(next.effects.map(describe), effects);
    for (const [key, value] of Object.entries(runtime ?? {})) {
      assert.deepEqual(next.state[key as keyof HuddleState], value, key);
    }
  });
}

test('nothing changes a huddle that has ended', () => {
  const ended = huddle('ended', 'a:done b:running');
  const types: HuddleEvent[] = [
    { type: 'pause' },
    { type: 'resume' },
    { type: 'end' },
    { type: 'settled' },
    { type: 'timeUp' },
    { type: 'forceStop' },
    { type: 'restarted' },
    { type: 'removed', threadId: 'a' },
    { type: 'messaged', threadId: 'a' }
  ];
  for (const event of types) {
    assert.deepEqual(transition(ended, event), { state: ended, effects: [] }, event.type);
  }
});

test('every way out of a huddle clears its timer, so none fires for one that is over', () => {
  for (const { from, event } of table) {
    const { state, effects } = transition(from, event);
    if (state.status === 'ended') {
      assert.ok(
        effects.some((effect) => effect.type === 'clearTimer'),
        event.type
      );
    }
  }
});
