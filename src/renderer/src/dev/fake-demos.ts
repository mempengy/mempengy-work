// The canned runs of the stand-in agent: what each demo message plays. See fakeAgent.
import type { AgentEvent } from '../../../shared/events';
import { playBuild } from './fake-build';
import { playHatch } from './fake-hatch';
import { playHuddleQuestions } from './fake-huddle-questions';

/** Events with the pause before each, in ms. */
type Steps = [number, AgentEvent][];

/** Chats whose `computer demo` is waiting to be allowed. */
export const computerWaiting = new Set<string>();

const words = (text: string): AgentEvent[] => text.split(/(?<= )/).map((word) => ({ type: 'token', ns: [], text: word }));

export const stream = (text: string): [number, AgentEvent][] => words(text).map((word, i) => [i === 0 ? 400 : 35, word]);

function playThinking(threadId: string): Steps {
  const th = (line: string): [number, AgentEvent][] => line.split(/(?<= )/).map((word, i) => [i === 0 ? 300 : 45, { type: 'thought', ns: [], text: word }]);

  return [
    [200, { type: 'run_start', threadId }],
    ...th(
      'The user wants a quick comparison. I should check the three options, weigh price against features, and keep the answer short. Pricing first: the free tier matters most for small teams, then integrations, then support. '
    ),
    ...stream('**Short answer:** pick the middle plan. It covers integrations without the enterprise price. '),
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}

const fakeCfo = (doing: string) => ({
  threadId: 'm2',
  hatId: 'cfo',
  name: 'CFO',
  initials: 'CF',
  color: 1,
  status: 'running',
  doing,
  avatar: { headwear: 'none', outfit: 'suit-tie', prop: 'coin' }
});

function playHuddle(threadId: string): Steps {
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
  const state = (activity: string, phase: string, used: number): AgentEvent => ({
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
  const MEMBER = 'member:m1';
  const post =
    'The brief leans on **one survey**, so the 12% churn figure is thin:\n\n- no margin data behind it\n- the sample skews to enterprise\n\n@CFO can you check the `margin` assumption?';
  const draft = words(post).map((word, i): [number, AgentEvent] => [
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
        from: 'member:m2',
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

/** A huddle that used its budget, for the card above the message box. */
const playHuddleBudget = (threadId: string): Steps => [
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

function playSummary(threadId: string): Steps {
  const sm = (line: string): [number, AgentEvent][] => line.split(/(?<= )/).map((word, i) => [i === 0 ? 400 : 40, { type: 'summary_token', text: word }]);
  const summary =
    'The user is comparing three calendar apps for a team. Decisions so far: audience is executives, format is a four-section brief, tone is concise. Open items: pricing table and a recommendation.';

  return [
    [200, { type: 'run_start', threadId }],
    ...sm(summary),
    [300, { type: 'compacted', summary }],
    ...stream('Done. I kept the decisions and open items. '),
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}

function playDelegation(threadId: string, message: string): Steps {
  const sub = (task: string, ns: string, topic: string): [number, AgentEvent][] => {
    const call = { id: `w-${task}`, name: 'web_search', args: { query: `${topic} pricing 2026` } };

    return [
      [350, { type: 'thought', ns: [ns], task, text: `I should compare ${topic} on price first, then integrations. ` }],
      [250, { type: 'tool_start', ns: [ns], task, call }],
      [
        900,
        {
          type: 'tool_end',
          ns: [ns],
          task,
          id: call.id,
          name: call.name,
          output: `1. ${topic} plans and pricing\n   https://example.com/${task}\n2. ${topic} review`
        }
      ],
      ...words(`**${topic}**: the team plan is $18 per seat, with calendar sync and an API. `).map((word, i): [number, AgentEvent] => [
        i === 0 ? 300 : 30,
        { ...word, ns: [ns], task } as AgentEvent
      ])
    ];
  };

  const delegation = (id: string, topic: string) => ({
    id,
    name: 'task',
    args: { subagent_type: 'researcher', description: `Research ${topic}: pricing, integrations and support. Report three bullet points.` }
  });

  return [
    [200, { type: 'run_start', threadId }],
    ...stream("I'll hand the research to two subagents. "),
    [200, { type: 'tool_start', ns: [], call: delegation('tA', 'Acme Calendar') }],
    [50, { type: 'tool_start', ns: [], call: delegation('tB', 'Cal Pro') }],
    [50, { type: 'sub_model', task: 'tA', model: 'anthropic:claude-haiku-5-5' }],
    [0, { type: 'sub_model', task: 'tB', model: 'anthropic:claude-haiku-5-5' }],
    ...sub('tA', 'tools:a', 'Acme Calendar'),
    ...sub('tB', 'tools:b', 'Cal Pro'),
    [/slow/i.test(message) ? 60_000 : 200, { type: 'tool_end', ns: [], id: 'tA', name: 'task', output: '- $18 per seat\n- Slack and Zoom\n- Email support' }],
    [200, { type: 'tool_end', ns: [], id: 'tB', name: 'task', output: '- $22 per seat\n- Slack\n- 24/7 chat support' }],
    ...stream('Both are in. Acme is cheaper; Cal Pro has better support. '),
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}

function playComputer(threadId: string, message: string): Steps {
  computerWaiting.add(threadId);
  // "computer demo terminal" shows the card for a high-risk app.
  const args = /terminal/i.test(message)
    ? { reason: 'To run the build in Terminal.', apps: ['Terminal'], high_risk_apps: ['com.apple.Terminal'] }
    : { reason: 'To add the totals in Calculator.', apps: ['Calculator'] };
  const call = { id: 'c1', name: 'computer_request_access', args };

  return [
    [200, { type: 'run_start', threadId }],
    ...stream('I need to use Calculator. '),
    [300, { type: 'tool_start', ns: [], call }],
    [200, { type: 'interrupt', requests: [{ call, allowed: ['approve', 'edit', 'reject'] }] }],
    [50, { type: 'run_end', threadId, reason: 'interrupted' }]
  ];
}

/** The agent reads a page and takes a screenshot of it, slowly enough to watch the live card. */
function playBrowse(threadId: string): Steps {
  const page =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#fff"/><text x="20" y="40" font-size="24" fill="#222">Pricing</text><rect x="20" y="60" width="200" height="10" fill="#ddd"/><rect x="20" y="80" width="260" height="10" fill="#ddd"/></svg>';
  const args = { url: 'https://acme.com/pricing' };

  return [
    [200, { type: 'run_start', threadId }],
    ...stream("I'll open the pricing page. "),
    [300, { type: 'tool_start', ns: [], call: { id: 'b1', name: 'browser_navigate', args } }],
    [3000, { type: 'tool_end', ns: [], id: 'b1', name: 'browser_navigate', output: '[tab demo]\nNavigated.' }],
    ...stream('The page is up. Taking a picture of it. '),
    [300, { type: 'tool_start', ns: [], call: { id: 'b2', name: 'browser_screenshot', args: {} } }],
    [
      4000,
      {
        type: 'tool_end',
        ns: [],
        id: 'b2',
        name: 'browser_screenshot',
        output: '[tab demo]\nScreenshot.',
        image: `data:image/svg+xml,${encodeURIComponent(page)}`
      }
    ],
    ...stream('Acme charges $18 per seat.'),
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}

function playQuestions(threadId: string): Steps {
  return [
    [200, { type: 'run_start', threadId }],
    ...stream('Two quick questions before I start. '),
    [300, { type: 'tool_start', ns: [], call: { id: 'q1', name: 'ask_user', args: {} } }],
    [
      100,
      {
        type: 'ask',
        callId: 'q1',
        questions: [
          {
            header: 'Audience',
            question: 'Who is this brief for?',
            multiSelect: false,
            options: [
              { label: 'Executives', description: 'Short, decision-focused' },
              { label: 'Engineers', description: 'Detailed and technical' },
              { label: 'Customers' }
            ]
          },
          { header: 'Name', question: 'What should the brief be called?', multiSelect: false, options: [], placeholder: 'e.g. Q4 pricing brief' },
          {
            header: 'Sections',
            question: 'Which sections should it include?',
            multiSelect: true,
            options: [{ label: 'Pricing' }, { label: 'Risks', description: 'What could go wrong' }, { label: 'Timeline' }, { label: 'Next steps' }]
          }
        ]
      }
    ],
    [50, { type: 'run_end', threadId, reason: 'interrupted' }]
  ];
}

function playResearch(threadId: string): Steps {
  type TodoStatus = 'pending' | 'in_progress' | 'completed';
  const todo = (first: TodoStatus, second: TodoStatus, third: TodoStatus) => ({
    type: 'todos' as const,
    todos: [
      { content: 'Gather pricing pages', status: first },
      { content: 'Summarize findings', status: second },
      { content: 'Scrape the remaining vendor', status: third }
    ]
  });
  const nav = { id: 'n1', name: 'browser_navigate', args: { url: 'https://acme.com/pricing' } };
  const exec = { id: 'x1', name: 'execute', args: { command: 'python scripts/scrape.py --out research/vendors.csv' } };

  return [
    [200, { type: 'run_start', threadId }],
    ...stream("I'll gather the pricing pages first, then summarize each vendor. "),
    [200, todo('in_progress', 'pending', 'pending')],
    [500, { type: 'tool_start', ns: [], call: nav }],
    [
      1400,
      {
        type: 'tool_end',
        ns: [],
        id: 'n1',
        name: nav.name,
        output: '<untrusted_page_content>\nURL: https://acme.com/pricing\n[ref_1] heading "Pricing"\n[ref_2] text "Team $18/seat/mo"\n</untrusted_page_content>'
      }
    ],
    [200, todo('completed', 'in_progress', 'pending')],
    ...stream('Acme charges $18 per seat. I need to scrape one more vendor, which needs a shell command. '),
    [300, { type: 'tool_start', ns: [], call: exec }],
    [200, { type: 'interrupt', requests: [{ call: exec, allowed: ['approve', 'edit', 'reject'] }] }],
    [50, { type: 'run_end', threadId, reason: 'interrupted' }]
  ];
}

/** A call that waits to be allowed, to look at its approval card. */
function playApproval(threadId: string, say: string, call: { id: string; name: string; args: Record<string, unknown> }): Steps {
  return [
    [200, { type: 'run_start', threadId }],
    ...stream(say),
    [200, { type: 'tool_start', ns: [], call }],
    [200, { type: 'interrupt', requests: [{ call, allowed: ['approve', 'edit', 'reject'] }] }],
    [50, { type: 'run_end', threadId, reason: 'interrupted' }]
  ];
}

const playMemory = (threadId: string): Steps =>
  playApproval(threadId, 'Noted. ', { id: 'm1', name: 'memory_save', args: { note: 'Prefers answers in British English' } });

const playDocument = (threadId: string): Steps =>
  playApproval(threadId, 'I will save the brief. ', {
    id: 'd1',
    name: 'write_docx',
    args: { path: 'Q4 pricing brief.docx', markdown: '# Q4 pricing brief\n\n## Summary\n\nAcme is cheaper at **$18 per seat**. Cal Pro has better support.' }
  });

const playInstall = (threadId: string): Steps =>
  playApproval(threadId, 'It brings two skills and a connector. ', { id: 'i1', name: 'plugin_add', args: { key: 'postgres@official', fingerprint: 'demo' } });

/** A connector the agent added that waits for a sign-in: add one of that name in Plugins first to see its state. */
function playConnector(threadId: string): Steps {
  const call = { id: 'c1', name: 'connector_add', args: { name: 'atlassian', target: 'https://mcp.atlassian.com/v1/mcp' } };

  return [
    [200, { type: 'run_start', threadId }],
    [200, { type: 'tool_start', ns: [], call }],
    [200, { type: 'tool_end', ns: [], id: call.id, name: call.name, output: 'Added.' }],
    ...stream('I added Atlassian. Sign in with the button above.'),
    [50, { type: 'run_end', threadId, reason: 'done' }]
  ];
}

/** A plan written in plan mode, waiting to be approved. */
function playPlan(threadId: string): Steps {
  const question = {
    header: 'Plan',
    question: 'Move the session check into one middleware and cover it with tests.',
    options: [{ label: 'Approve' }, { label: 'Keep planning' }],
    multiSelect: false,
    isPlanApproval: true
  };

  return [
    [200, { type: 'run_start', threadId }],
    ...stream(
      '## Plan\n\n1. Add `requireSession` in `middleware/auth.ts`.\n2. Replace the checks in each route with it.\n3. Test the expired and missing cases.\n'
    ),
    [300, { type: 'tool_start', ns: [], call: { id: 'p1', name: 'exit_plan', args: {} } }],
    [100, { type: 'ask', callId: 'p1', questions: [question] }],
    [50, { type: 'run_end', threadId, reason: 'interrupted' }]
  ];
}

/** The demos a message can ask for. Any other message plays the research run. */
const DEMOS: [RegExp, (threadId: string, message: string) => Steps][] = [
  [/\bthink\b/i, playThinking],
  [/\bhatch demo\b/i, playHatch],
  [/\bbudget demo\b/i, playHuddleBudget],
  [/\bquestion card demo\b/i, playHuddleQuestions],
  [/\bhuddle demo\b/i, playHuddle],
  [/\bsummarize demo\b/i, playSummary],
  [/\bdelegate demo\b/i, playDelegation],
  [/\bbuild demo\b/i, playBuild],
  [/\bcomputer demo\b/i, playComputer],
  [/\bplan demo\b/i, playPlan],
  [/\bbrowse demo\b/i, playBrowse],
  [/\bask me\b/i, playQuestions],
  [/\bmemory demo\b/i, playMemory],
  [/\bdocument demo\b/i, playDocument],
  [/\binstall demo\b/i, playInstall],
  [/\bconnector demo\b/i, playConnector]
];

export function demoSteps(threadId: string, text: string): Steps {
  const demo = DEMOS.find(([pattern]) => pattern.test(text));

  return (demo?.[1] ?? playResearch)(threadId, text);
}
