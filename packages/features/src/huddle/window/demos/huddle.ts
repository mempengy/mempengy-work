import type { AgentEvent } from '@mempengy/shared/feature-api/shared';
import { stream, words } from '@mempengy/feature-api/renderer';
import type { HuddleEvent } from '@mempengy/shared/features/huddle/common/events';

/** What a demo plays: the app's events, and the huddle's own, which are sent as the huddle sends them. */
export type DemoEvent = AgentEvent | HuddleEvent;
export type Steps = [number, DemoEvent][];

import { fakeCfo } from './questions';

export function playHuddle(threadId: string): Steps {
  const member = (doing: string, status = 'running') => ({
    threadId: 'm1',
    hatId: 'critic',
    name: 'Critic',
    initials: 'Cr',
    color: 0,
    status,
    doing,
    avatar: { headwear: 'none', eyewear: 'glasses', outfit: 'scarf', prop: 'magnifier' }
  });
  const state = (activity: string, phase: string, used: number): DemoEvent => ({
    type: 'huddle_state',
    huddle: {
      id: 'hd',
      threadId,
      goal: 'Tighten the pricing brief',
      status: 'running',
      usedTokens: used,
      budgetTokens: 400000,
      budgetReached: false,
      claims: [],
      questions: [],
      members: [member(activity), fakeCfo(phase)]
    } as never
  });
  const MEMBER = 'agent:m1';
  const post =
    'The brief leans on **one survey**, so the 12% churn figure is thin:\n\n- no margin data behind it\n- the sample skews to enterprise\n\n@CFO can you check the `margin` assumption?';
  const draft = words(post).map((word, i): [number, DemoEvent] => [
    i === 0 ? 100 : 70,
    {
      type: 'huddle_draft',
      from: MEMBER,
      name: 'Critic',
      text: post
        .split(' ')
        .slice(0, i + 1)
        .join(' '),
      to: 'CFO'
    }
  ]);

  return [
    [200, { type: 'run_start', threadId }],
    [100, { type: 'huddle_marker', at: 'start', huddleId: 'hd', goal: 'Tighten the pricing brief', ts: Date.now() - 360000 }],
    [100, state('reading "Pricing brief"', 'reading "Pricing brief"', 60000)],
    [1200, state('thinking', 'checking margins', 71000)],
    [900, { type: 'huddle_draft', from: MEMBER, name: 'Critic', text: '' }],
    [900, state('writing a post', 'checking margins', 78000)],
    ...draft,
    [250, { type: 'huddle_post', from: MEMBER, name: 'Critic', text: post, mentions: ['CFO'] }],
    [200, state('waiting on CFO', 'editing "Pricing brief"', 96000)],
    [500, { type: 'huddle_post', from: MEMBER, name: 'Critic', text: 'Also, the sample skews to enterprise accounts.', mentions: [] }],
    [
      900,
      {
        type: 'huddle_post',
        from: 'agent:m2',
        name: 'CFO',
        text: 'Margins check out at 38%, but the churn input needs a second source. Full numbers in [[doc:1|Margin review]]. Critic, can you look at section 2?',
        mentions: ['Critic']
      }
    ],
    [400, { type: 'thought', ns: [], text: 'The Critic doubts the survey. I should look at the margin numbers before deciding. ' }],
    [500, { type: 'tool_start', ns: [], call: { id: 'hd1', name: 'artifact_read', args: { artifact_id: 1 } } }],
    [700, { type: 'tool_end', ns: [], id: 'hd1', name: 'artifact_read', output: 'Pricing brief, 4 sections' }],
    ...stream('Noted. I will wait for the CFO before changing the brief. '),
    [200, { type: 'huddle_marker', at: 'end', huddleId: 'hd', ts: Date.now() }],
    [1500, { type: 'run_end', threadId, reason: 'done' }]
  ];
}
