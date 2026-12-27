import type { AgentEvent } from '@mempengy/shared/feature-api/shared';
import type { HuddleEvent } from '@mempengy/shared/features/huddle/common/events';

/** Two experts wait for the user's decisions, for the card above the message box. */
export const playHuddleQuestions = (threadId: string): [number, AgentEvent | HuddleEvent][] => [
  [200, { type: 'run_start', threadId }],
  [
    300,
    {
      type: 'huddle_state',
      huddle: {
        id: 'hd-questions',
        threadId,
        goal: 'Tighten the pricing brief',
        status: 'running',
        usedTokens: 96_000,
        budgetTokens: 0,
        budgetReached: false,
        claims: [],
        questions: [
          {
            id: 1,
            askedBy: 'agent:m2',
            name: 'CFO',
            header: 'Discount',
            question: 'How far may the annual discount go?',
            options: [
              { label: 'Up to 10%', description: 'Keeps the margin at 38%.' },
              { label: 'Up to 17%', description: 'Two months free; the margin falls to 33%.' }
            ],
            recommendation: 'Up to 10%, because the survey does not show that a deeper cut wins more customers.',
            why: 'The price table and the board summary both rest on it.'
          },
          {
            id: 2,
            askedBy: 'agent:m1',
            name: 'Critic',
            header: 'Survey',
            question: 'Who ran the churn survey?',
            options: [],
            recommendation: 'Name the source, or leave the 12% figure out.',
            why: 'The brief leans on it.'
          }
        ],
        members: []
      } as never
    }
  ],
  [200, { type: 'run_end', threadId, reason: 'done' }]
];

export const fakeCfo = (doing: string) => ({
  threadId: 'm2',
  hatId: 'cfo',
  name: 'CFO',
  initials: 'CF',
  color: 1,
  status: 'running',
  doing,
  avatar: { headwear: 'none', outfit: 'suit-tie', prop: 'coin' }
});

/** A huddle that used its budget, for the card above the message box. */
export const playHuddleBudget = (threadId: string): [number, AgentEvent | HuddleEvent][] => [
  [200, { type: 'run_start', threadId }],
  [
    300,
    {
      type: 'huddle_state',
      huddle: {
        id: 'hd-budget',
        threadId,
        goal: 'Tighten the pricing brief',
        status: 'paused',
        usedTokens: 5_012_000,
        budgetTokens: 5_000_000,
        budgetReached: true,
        claims: [],
        questions: [],
        members: [fakeCfo('checking margins')]
      } as never
    }
  ],
  [200, { type: 'run_end', threadId, reason: 'done' }]
];
